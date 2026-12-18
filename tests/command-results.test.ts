import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addPost, addTasks, createRun } from "../src/shared/collab";
import type { ItemFlow, PendingEngineEffect } from "../src/shared/item-flow";
import { workItemFile } from "../src/shared/paths";
import { CommandRunner, type CommandClaim, type CommandContext, type CommandHandle } from "../src/worker/commands";
import { ManualCommands } from "../src/worker/command-manual";
import { CommandResults } from "../src/worker/command-results";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { readFactorySettings } from "../src/worker/factory-settings";
import { createRoleStartCheck } from "../src/worker/role-start-check";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { acquireWorkLock, WorkLockBusyError } from "../src/worker/work-lock";

const base = { projectId: "repo", commandId: "verify", actor: "conductor" as const, resultPolicy: "exit-only" as const };
const context: CommandContext = { ...base, invocationId: "inv-1", trigger: "block" };
const claim = { kind: "engine" as const, itemId: "item-1", effectId: "effect-1", visit: "visit-1" };
const settings = JSON.stringify({ version: 1, commands: [{ id: "verify", name: "Verify", line: "exit 0", scope: null, timeoutMinutes: 1 }] });
const done = { exitCode: 0, timedOut: false, durationMs: 42, completedAt: "2026-03-01T10:00:00.000Z" };
let root: string;
let dir: string;
let now: number;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "conductor-results-")));
  dir = join(root, "work");
  await mkdir(join(root, ".conductor"), { recursive: true });
  await writeFile(join(root, ".conductor", "factory.json"), settings);
  now = Date.parse(done.completedAt);
});
afterEach(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

function terminal() {
  const calls: string[] = [];
  return {
    calls,
    runInTerminal: vi.fn(async () => "terminal-1"),
    readTerminal: vi.fn(async (): Promise<string[]> => { calls.push("read"); return []; }),
    terminalAlive: vi.fn(async () => { calls.push("alive"); return true; }),
    closeTerminal: vi.fn(async () => { calls.push("close"); }),
  };
}

const results = () => new CommandResults(dir, () => now, root);

async function launch(journal: CommandResults, adapter: ReturnType<typeof terminal>, id = context.invocationId) {
  const receipt = await new CommandRunner(adapter, () => now, journal)
    .start({ path: root, projectRoot: root, commandId: "verify", context: { ...context, invocationId: id }, claim });
  adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${receipt.token}] exit 0\n`]);
  return receipt;
}

it("publishes completion only after first observation is durable", async () => {
  const journal = results();
  const adapter = terminal();
  const receipt = await launch(journal, adapter);
  now += 100;
  expect(await journal.observation(context, receipt)).toBeUndefined();
  expect(await new CommandRunner(adapter, () => now, journal).poll(receipt)).toMatchObject({ exitCode: 0, durationMs: 100 });
  const restarted = results();
  expect(await restarted.observation(context, receipt)).toEqual({ exitCode: 0, timedOut: false, durationMs: 100, completedAt: new Date(now).toISOString() });
  expect(await restarted.lastResult("repo", "verify")).toMatchObject({ outcome: "passed" });
});

it("refuses an identical claim while the first command remains active", async () => {
  const journal = results();
  await journal.reserve(context, claim);
  await expect(journal.reserve({ ...context, invocationId: "inv-2" }, claim)).rejects.toThrow("already reserved");
  await journal.release(context.invocationId);
  await journal.reserve({ ...context, invocationId: "inv-2" }, { ...claim, itemId: "item-2" });
  expect(await journal.running("repo", "verify")).toEqual({ since: new Date(now).toISOString() });
});

it("prunes only after thirty full days of confirmed absence; a damaged read cannot advance pruning", async () => {
  const journal = results();
  await journal.reserve(context);
  await journal.finish(context, done, "passed");
  await journal.snapshot("repo", ["other"]);
  const file = join(dir, "command-results.json");
  const saved = await readFile(file, "utf8");
  now += 30 * 86_400_000 - 1;
  await journal.snapshot("repo", ["other"]);
  expect(await journal.lastResult("repo", "verify")).toMatchObject({ outcome: "passed" });
  now++;
  await writeFile(file, "{");
  await expect(journal.snapshot("repo", ["other"])).rejects.toThrow();
  expect(await readFile(file, "utf8")).toBe("{");
  await writeFile(file, saved);
  expect(await journal.lastResult("repo", "verify")).toMatchObject({ outcome: "passed" });
  await journal.snapshot("repo", ["other"]);
  expect(await journal.lastResult("repo", "verify")).toBeNull();
});

it.each(["block", "exit", "rolestart", "manual", "uitest"] as const)("persists %s results from the correct actor and project after restart", async trigger => {
  const journal = results();
  const actual: CommandContext = { ...base, invocationId: "saved", trigger,
    actor: trigger === "manual" ? "user" : "conductor", ...(trigger === "manual" && { from: "settings" }),
    ...(trigger === "exit" || trigger === "rolestart" ? { runId: "R00000001" } : {}) };
  await journal.reserve(actual);
  await journal.finish(actual, done, "passed");
  expect(await results().lastResult("repo", "verify")).toEqual({
    ok: true, outcome: "passed", exitCode: 0, durationMs: 42, at: done.completedAt, trigger, actor: actual.actor,
    ...(actual.from && { from: actual.from }), ...(actual.runId && { runId: actual.runId }),
  });
  expect(await results().lastResult("other", "verify")).toBeNull();
});

it("a failed first publication retries only the original observation and cannot replace a newer result", async () => {
  const a = results();
  const adapter = terminal();
  const aHandle = await launch(a, adapter);
  const runner = new CommandRunner(adapter, () => now, a);
  const publish = vi.spyOn(a, "onFinished").mockRejectedValueOnce(new Error("persist failed"));
  now += 100;
  const firstObservation = new Date(now).toISOString();
  await expect(runner.poll(aHandle)).rejects.toThrow("persist failed");
  expect(await results().observation(context, aHandle)).toMatchObject({ completedAt: firstObservation, exitCode: 0 });
  now += 200;
  const b = { ...context, invocationId: "newer" };
  const bJournal = results();
  await bJournal.reserve(b, { ...claim, itemId: "another-item" });
  const newer = new Date(now).toISOString();
  await bJournal.finish(b, { ...done, exitCode: 7, completedAt: newer }, "failed");
  now += 300;
  expect(await runner.poll(aHandle)).toMatchObject({ completedAt: firstObservation, exitCode: 0 });
  expect(publish).toHaveBeenCalledTimes(2);
  expect(await results().lastResult("repo", "verify")).toMatchObject({ at: newer, outcome: "failed", exitCode: 7 });
  expect(adapter.runInTerminal).toHaveBeenCalledTimes(1);
  expect(adapter.readTerminal).toHaveBeenCalledTimes(1);
});

it("protects pending history from legacy, live current, live foreign, and changed-revision removal intents", async () => {
  const journal = results();
  await journal.reserve(context);
  await journal.finish(context, done, "passed");
  const op = randomUUID();
  await journal.withRemoval("repo", "verify", "revision-1", op, async () => {
    await expect(results().releaseOrphans("repo", "revision-1")).rejects.toThrow("History is protected");
    await expect(results().settleRemoval("repo", "verify", true, randomUUID())).rejects.toThrow("History is protected");
  });
  await expect(results().releaseOrphans("repo", "stale")).rejects.toThrow("History is protected");
  expect(await results().pendingRemovals()).toEqual(["repo"]);
  expect(await results().lastResult("repo", "verify")).toMatchObject({ outcome: "passed" });
  await results().releaseOrphans("repo", "revision-1");
  expect(await results().pendingRemovals()).toEqual([]);
  await journal.prepareRemoval("repo", "verify", "revision-1", randomUUID());
  await replaceOwner("removals", 31_999_999);
  const kill = vi.spyOn(process, "kill").mockReturnValueOnce(true);
  await expect(results().releaseOrphans("repo", "revision-1")).rejects.toThrow("History is protected");
  kill.mockImplementationOnce(() => { throw Object.assign(new Error("denied"), { code: "EPERM" }); });
  await expect(results().releaseOrphans("repo", "revision-1")).rejects.toThrow("History is protected");
  kill.mockImplementationOnce(() => { throw Object.assign(new Error("gone"), { code: "ESRCH" }); });
  await results().releaseOrphans("repo", "revision-1");
  await results().prepareRemoval("repo", "verify", "revision-1");
  await expect(results().releaseOrphans("repo", "revision-1")).rejects.toThrow("History is protected");
  expect(await results().lastResult("repo", "verify")).toMatchObject({ outcome: "passed" });
});

async function replaceOwner(kind: "removals" | "active", owner: number) {
  const file = join(dir, "command-results.json");
  const document = JSON.parse(await readFile(file, "utf8"));
  document[kind][0].owner = owner;
  await writeFile(file, JSON.stringify(document));
}

async function deadOwner(journal: CommandResults, invocationId: string, legacy = false) {
  const deadPid = 31_999_999;
  await journal.revise(invocationId, row => {
    row.owner = deadPid;
    if (legacy) { delete row.phase; delete row.claim; }
  });
  const kill = process.kill.bind(process);
  vi.spyOn(process, "kill").mockImplementation((pid, signal) => {
    if (pid === deadPid && signal === 0) throw Object.assign(new Error("gone"), { code: "ESRCH" });
    return kill(pid, signal);
  });
}

const recoveryCases = [
  ["prepared", null, false, 0],
  ["dispatching", "interrupted", true, 0],
  ["legacy", "interrupted", true, 0],
  ["orphan", "passed", false, 1],
  ["receipt", null, true, 0],
  ["observed", "passed", true, 0],
  ["missing", null, true, 0],
  ["unreadable", null, true, 0],
] as const;

for (const trigger of ["block", "exit", "rolestart"] as const) {
  it.each(recoveryCases)(`recovers ${trigger} %s journal boundary without replay or a second receipt poller`, async (boundary, outcome, guarded, polls) => {
    const journal = results();
    const store = new Store(dir);
    await store.load();
    const items = new WorkItems(dir, { stateRoot: root });
    const runId = "R00000001";
    const command: CommandContext = { ...context, trigger, ...(trigger !== "block" && { runId }) };
    const exactReceipt = boundary === "receipt" || boundary === "observed";
    const knownHandle = exactReceipt || boundary === "orphan";
    const handle: CommandHandle = { terminalId: "terminal", token: "mark", line: "exit 0",
      startedAt: now, timeoutMinutes: 1, context: command };
    let owner: CommandClaim;
    let ownerPath: string;
    if (trigger === "rolestart") {
      owner = { kind: "role", runId, role: "tester", tries: 1, at: done.completedAt };
      ownerPath = join(dir, "runs", `${runId}.json`);
      if (boundary !== "missing") await store.create({
        ...createRun({ id: runId, mode: "team", workspaceId: "ws", leadAgentId: "lead", title: "Test", now: done.completedAt }),
        projectId: "repo", startChecks: { tester: { state: "running", tries: 1, at: owner.at,
          token: JSON.stringify({ done: [], ...(exactReceipt && { handle }) }), detail: "", boardSeq: 0 } },
      });
    } else {
      const item = await items.create({ projectId: "repo", title: "Run check", kind: "bug", source: "manual" }, done.completedAt);
      ownerPath = workItemFile(dir, item.id);
      owner = { ...claim, itemId: item.id };
      const effectId = { id: owner.effectId, visit: owner.visit, ...(exactReceipt && { started: true as const }) };
      const effect: PendingEngineEffect = trigger === "exit" ? { ...effectId, type: "evaluate-exit", runId, how: "command" }
        : { ...effectId, type: "run-command", command: "verify", line: "exit 0", source: "named", mode: "run", onFail: "stop", timeoutMin: 1 };
      const flow: ItemFlow = {
        workstream: "verify", block: "test", seq: 1, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
        sendBackBypass: null, awaiting: null, held: null, pendingHandoff: null, takenOver: null, clockFrom: done.completedAt,
        lastResult: null, workspacePath: root, visit: owner.visit, pendingEffect: effect,
      };
      if (boundary !== "missing") await items.setFlowState(item.id, flow, "working", done.completedAt, {
        expectedRevision: 0, launch: { effectId: owner.effectId, visit: owner.visit, at: done.completedAt,
          ...(exactReceipt && { receipt: { kind: "command", handle } }) },
      });
    }
    await journal.reserve(command, owner);
    if (boundary !== "prepared" && boundary !== "legacy") await journal.dispatch(command);
    if (knownHandle) await journal.accepted(command, handle);
    if (boundary === "observed") await journal.observeFinal(command, done);
    if (boundary === "unreadable") await writeFile(ownerPath, "{");
    const persistedOwner = await readFile(ownerPath, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    await deadOwner(journal, command.invocationId, boundary === "legacy");
    const adapter = terminal();
    adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${handle.token}] exit 0`]);
    adapter.terminalAlive.mockResolvedValueOnce(true).mockResolvedValue(false);
    const log = vi.fn();
    for (let restart = 0; restart < 2; restart++) {
      const reopened = results();
      const runner = new CommandRunner(adapter, () => now, reopened);
      await reopened.recoverAutomated({ items, store, runner, log });
      expect((await reopened.lastResult("repo", "verify"))?.outcome ?? null).toBe(outcome);
      expect((await reopened.running("repo", "verify")) !== null).toBe(guarded);
      if (boundary === "dispatching" || boundary === "legacy") {
        expect((await reopened.snapshot("repo")).get("verify")).toMatchObject({
          guarded: true, running: null, last: { ok: false, outcome: "interrupted" },
        });
      }
    }
    if (persistedOwner !== null) expect(await readFile(ownerPath, "utf8")).toBe(persistedOwner);
    expect(adapter.runInTerminal).not.toHaveBeenCalled();
    expect(adapter.readTerminal).toHaveBeenCalledTimes(polls);
    expect(adapter.closeTerminal).toHaveBeenCalledTimes(polls);
  });
}

it.each(["reserve", "dispatch"] as const)("role start retries %s contention without consuming an attempt or posting fallback", async boundary => {
  const runId = "R00000001";
  const location = { path: root, projectRoot: root };
  const adapter = terminal();
  adapter.terminalAlive.mockResolvedValue(false);
  const advance = vi.fn(async () => {});
  const open = async () => {
    const store = new Store(dir);
    await store.load();
    const journal = results();
    const commands = new CommandRunner(adapter, () => now, journal);
    const check = createRoleStartCheck({ store, commands, settings: readFactorySettings, advance, now: () => now });
    return { store, journal, check };
  };
  const first = await open();
  const run = createRun({ id: runId, mode: "team", workspaceId: "ws", leadAgentId: "lead", title: "Test", now: done.completedAt });
  await first.store.create({ ...addTasks(run, [{ title: "Test", role: "tester" }], "lead", done.completedAt).run,
    projectId: "repo", roleStart: { tester: { kind: "condition", text: "ready", check: "command", command: "verify" } } });
  if (boundary === "dispatch") {
    await first.check.evaluate(first.store.get(runId)!, "tester", location);
    const handle = (await first.journal.executions())[0]?.handle;
    if (!handle) throw new Error("Missing first role-check receipt.");
    adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${handle.token}] exit 7`]);
    await first.check.poll(first.store.get(runId)!, location);
    now += 60_000;
    await first.store.mutate(runId, current => addPost(current, { author: "lead", agentId: "lead", kind: "note",
      text: "Ready to retry", to: [], files: [] }, new Date(now).toISOString()).run);
    expect(first.store.get(runId)?.startChecks?.tester).toMatchObject({ state: "fail", tries: 1 });
  }
  const oldLaunchCount = boundary === "dispatch" ? 1 : 0;
  const before = first.store.get(runId)!;
  const lastResult = await first.journal.lastResult("repo", "verify");
  advance.mockClear();
  const whileLocked = async (attempt: () => Promise<void>) => {
    const lock = await acquireWorkLock(dir, { stateRoot: root });
    try { await attempt(); } finally { await lock.release(); }
  };
  if (boundary === "reserve") {
    const reserve = first.journal.reserve.bind(first.journal);
    vi.spyOn(first.journal, "reserve").mockImplementationOnce((context, claim) => whileLocked(() => reserve(context, claim)));
  } else {
    const dispatch = first.journal.dispatch.bind(first.journal);
    vi.spyOn(first.journal, "dispatch").mockImplementationOnce(context => whileLocked(() => dispatch(context)));
  }
  await first.check.evaluate(before, "tester", location);
  expect(adapter.runInTerminal).toHaveBeenCalledTimes(oldLaunchCount);
  expect(advance).not.toHaveBeenCalled();
  expect(await first.journal.lastResult("repo", "verify")).toEqual(lastResult);
  expect(await first.journal.executions()).toEqual([]);

  const restarted = await open();
  const saved = restarted.store.get(runId)!;
  expect(saved.startChecks?.tester).toEqual(before.startChecks?.tester);
  expect(saved.posts).toEqual(before.posts);
  await restarted.check.evaluate(saved, "tester", location);
  const handle = (await restarted.journal.executions())[0]?.handle;
  if (!handle) throw new Error("Missing role-check receipt after restart.");
  adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${handle.token}] exit 0`]);
  await restarted.check.poll(restarted.store.get(runId)!, location);
  await restarted.check.poll(restarted.store.get(runId)!, location);
  expect(adapter.runInTerminal).toHaveBeenCalledTimes(oldLaunchCount + 1);
  expect(restarted.store.get(runId)?.startChecks?.tester).toMatchObject({ state: "pass", tries: oldLaunchCount + 1 });
  expect(restarted.store.get(runId)?.posts).toEqual(before.posts);
  expect(await restarted.journal.lastResult("repo", "verify")).toMatchObject({ outcome: "passed", exitCode: 0 });
});

it.each([["pass", 0], ["fail", 7], ["unclear", null]] as const)(
  "recovers persisted role state %s before terminal close without reevaluating or advancing",
  async (state, exitCode) => {
    const journal = results();
    const store = new Store(dir);
    await store.load();
    const items = new WorkItems(dir, { stateRoot: root });
    const runId = "R00000001";
    const role: CommandClaim = { kind: "role", runId, role: "tester", tries: 1, at: done.completedAt };
    const command: CommandContext = { ...context, trigger: "rolestart", runId };
    const adapter = terminal();
    const runner = new CommandRunner(adapter, () => now, journal);
    const handle = await runner.start({ path: root, projectRoot: root, commandId: "verify", context: command, claim: role });
    const observed = { ...done, exitCode };
    await journal.observeFinal(command, observed);
    await journal.onFinished(command, observed);
    await store.create({ ...createRun({ id: runId, mode: "team", workspaceId: "ws", leadAgentId: "lead", title: "Test", now: done.completedAt }),
      projectId: "repo", startChecks: { tester: { state, tries: 1, at: role.at, token: JSON.stringify({ done: [], handle }),
        detail: "Existing decision", boardSeq: 0 } } });
    const stable = await store.readReservedRun(runId);
    const expected = await results().lastResult("repo", "verify");
    expect(expected).toMatchObject({ outcome: state === "pass" ? "passed" : state === "fail" ? "failed" : "unclear", exitCode });
    await deadOwner(journal, command.invocationId);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    adapter.closeTerminal.mockRejectedValueOnce(new Error("could not terminate"));
    adapter.terminalAlive.mockRejectedValueOnce(new Error("host unavailable"));
    const recover = async () => {
      const restarted = results();
      await restarted.recoverAutomated({ items, store, runner: new CommandRunner(adapter, () => now, restarted), log: vi.fn() });
      expect(await store.readReservedRun(runId)).toEqual(stable);
      expect(await restarted.lastResult("repo", "verify")).toEqual(expected);
      expect(adapter.runInTerminal).toHaveBeenCalledTimes(1);
      expect(adapter.readTerminal).not.toHaveBeenCalled();
    };
    await recover();
    expect(await results().running("repo", "verify")).not.toBeNull();
    await recover();
    expect(await results().running("repo", "verify")).not.toBeNull();
    adapter.terminalAlive.mockResolvedValue(false);
    await recover();
    expect(await results().running("repo", "verify")).toBeNull();
    await recover();
    expect(adapter.closeTerminal).toHaveBeenCalledTimes(3);
  },
);

it.skipIf(process.platform === "win32")("dead writer leaves the actual lock fail-closed until owner-assisted namespace recovery", async () => {
  const exe = join(root, "lock-owner.cjs");
  const source = fileURLToPath(new URL("../src/worker/command-results.ts", import.meta.url));
  await build({ stdin: { contents: `
    const { writeSync } = require("node:fs");
    const { CommandResults } = require(${JSON.stringify(source)});
    const [dir, root, json] = process.argv.slice(2);
    const context = JSON.parse(json);
    const journal = new CommandResults(dir, Date.now, root);
    journal.reserve(context).then(() => journal.revise(context.invocationId, row => {
      row.dispatching = true;
      writeSync(1, "locked");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    })).catch(error => { console.error(error); process.exitCode = 1; });
  `, resolveDir: dirname(source) }, bundle: true, platform: "node", format: "cjs", outfile: exe });
  const manual = { ...context, trigger: "manual", actor: "user", from: "settings" } as const;
  const child = spawn(process.execPath, [exe, dir, root, JSON.stringify(manual)], { stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(child, "exit");
  const next = { ...manual, invocationId: "new-command" };
  try {
    await Promise.race([once(child.stdout, "data"), exited.then(value => { throw new Error(`child stopped before locking: ${value}`); })]);
    const journal = results();
    expect(JSON.parse(await readFile(join(dir, "work.lock", "owner.json"), "utf8")).pid).toBe(child.pid);
    await expect(journal.reserve(next)).rejects.toBeInstanceOf(WorkLockBusyError);
    child.kill("SIGKILL");
    await expect(exited).resolves.toEqual([null, "SIGKILL"]);
    await expect(journal.reserve(next)).rejects.toBeInstanceOf(WorkLockBusyError);
    // Only the test's named isolated lock is removed, after its owner has been observed dead.
    await rm(join(dir, "work.lock"), { recursive: true });
    const restarted = results();
    expect(await restarted.executions()).toMatchObject([{ context: manual, dispatching: false }]);
    const adapter = terminal();
    const log = new EventLog(dir, { stateRoot: root });
    const writer = new FactoryWriter(new WorkItems(dir, { stateRoot: root }), log, () => done.completedAt);
    const manualRunner = new ManualCommands(restarted, new CommandRunner(adapter, () => now, restarted), writer, vi.fn());
    try {
      await manualRunner.recover();
      await manualRunner.recover();
      expect(adapter.runInTerminal).not.toHaveBeenCalled();
      expect(await restarted.lastResult("repo", "verify")).toBeNull();
      expect((await log.list()).events).toEqual([]);
      await restarted.reserve(next);
    } finally { manualRunner.stop(); }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited.catch(() => {});
  }
});

