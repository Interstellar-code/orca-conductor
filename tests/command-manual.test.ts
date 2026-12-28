// The manual Settings command port: ManualCommands over a real CommandResults journal and a real durable
// EventLog, driven by a fake recording terminal. It covers what the runner and the API suites cannot: the
// fence before dispatch, recovery without relaunch, durable observation before publication, journal-write
// failure retried as persistence only, actual cancellation versus ambiguous acceptance, timeout/unclear
// outcomes, and exactly one start/end event pair per invocation.
import { mkdtemp, rm } from "node:fs/promises";
import { realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FactoryCommand } from "../src/shared/factory-settings";
import { CommandRefused, CommandRunner } from "../src/worker/commands";
import { ManualCommands } from "../src/worker/command-manual";
import { CommandResults } from "../src/worker/command-results";
import { EventLog } from "../src/worker/event-log";
import type { FactoryWriter } from "../src/worker/factory-writer";

const command: FactoryCommand = { id: "check", name: "Check", line: "exit 0", scope: null, timeoutMinutes: 1 };
const context = (invocationId: string) => ({ projectId: "p", invocationId, commandId: command.id,
  trigger: "manual" as const, actor: "user" as const, from: "settings" as const, resultPolicy: "configured" as const });
const snapshot = (requestId: string, beforeLaunch: () => Promise<boolean> = async () => true) =>
  ({ projectId: "p", requestId, command, cwd: "/repo", resultPath: null, beforeLaunch });

let root: string;
let ns: string;
let results: CommandResults;
let events: EventLog;
let writer: Pick<FactoryWriter, "recordOnce">;
let nowMs: number;
let logs: string[];
let changed: () => void;
let instances: ManualCommands[];
let runner: CommandRunner;

/** A recording terminal: one handle, scripted screen lines, a liveness flag the close flips off. */
interface Terminal {
  adapter: {
    runInTerminal(path: string, line: string, title: string): Promise<string>;
    readTerminal(terminalId: string, maxLines?: number, strict?: boolean): Promise<string[]>;
    terminalAlive(terminalId: string): Promise<boolean>;
    closeTerminal(terminalId: string): Promise<void>;
  };
  launched: Array<{ path: string; line: string; title: string }>;
  closed: string[];
  kill(): void;
  setLines(next: string[]): void;
  unreadable(): void;
}

function fakeTerminal(): Terminal {
  let alive = true;
  let lines: string[] = [];
  const launched: Array<{ path: string; line: string; title: string }> = [];
  const closed: string[] = [];
  const adapter = {
    runInTerminal: vi.fn(async (path: string, line: string, title: string) => { launched.push({ path, line, title }); return "T1"; }),
    readTerminal: vi.fn(async () => lines),
    terminalAlive: vi.fn(async () => alive),
    closeTerminal: vi.fn(async () => { alive = false; closed.push("T1"); }),
  };
  return { adapter, launched, closed, kill: () => { alive = false; },
    setLines: (next: string[]) => { lines = next; }, unreadable: () => { vi.mocked(adapter.readTerminal).mockRejectedValue(new Error("host lost the screen")); } };
}

let term: ReturnType<typeof fakeTerminal>;

function manual(terminal = term) {
  const instance = new ManualCommands(results, runner, writer, changed, () => nowMs, (message) => logs.push(message));
  instances.push(instance);
  return instance;
}

/** The command handle persisted for an invocation, as the journal sees it. */
async function handleOf(invocationId: string) {
  const row = (await results.executions()).find(({ context: c }) => c.invocationId === invocationId);
  if (!row?.handle) throw new Error("Missing persisted terminal handle.");
  return row.handle;
}

const commandEvents = async () => (await events.list({ limit: 200 })).events.filter((e) => e.kind === "command");
const pair = async () => (await commandEvents()).reverse().map((e) => [e.action, e.data?.outcome ?? null, e.at]);

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function expectDrainToWait(owner: ManualCommands, operation: Promise<unknown>, release: () => void) {
  owner.stop();
  let drained = false;
  const drain = owner.drain().then(() => { drained = true; });
  // Flush both the empty-drain continuation and its completion callback.
  await Promise.resolve();
  await Promise.resolve();
  const drainedBeforeRelease = drained;
  release();
  await Promise.all([operation, drain]);
  expect(drainedBeforeRelease).toBe(false);
}

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-command-manual-"));
  ns = join(root, "state");
  results = new CommandResults(ns, () => nowMs, root, undefined, { bootstrap: async () => true });
  await results.initialize();
  events = new EventLog(ns, { stateRoot: root });
  writer = { recordOnce: (key, event, at) => events.appendOnce(key, event, at) };
  nowMs = 1_000;
  logs = [];
  changed = vi.fn();
  instances = [];
  term = fakeTerminal();
  runner = new CommandRunner(term.adapter, () => nowMs);
});

afterEach(async () => {
  for (const instance of instances) instance.stop();
  await Promise.all(instances.map((instance) => instance.drain()));
  await rm(root, { recursive: true, force: true });
});

describe("ManualCommands", () => {
  it("fences a manually prepared row before dispatch: recovery releases it without event, result or launch", async () => {
    await results.reserve(context("inv-fenced"));
    await manual().recover();
    expect(await results.executions()).toEqual([]);
    expect(await results.lastResult("p", "check")).toBeNull();
    expect(await commandEvents()).toEqual([]);
    expect(term.adapter.runInTerminal).not.toHaveBeenCalled();
  });

  it("keeps a recovered pre-call fence guarded without inventing dispatch", async () => {
    const id = "inv-fence-only";
    await results.reserve(context(id));
    await results.revise(id, entry => { entry.dispatching = true; });

    const restarted = manual();
    await restarted.recover();
    await restarted.recover();
    expect(await results.lastResult("p", "check")).toMatchObject({ ok: false, outcome: "interrupted" });
    expect((await results.executions()).map(entry => entry.context.invocationId)).toEqual([id]);
    expect((await commandEvents()).some(event => event.action === "started")).toBe(false);
    await expect(restarted.runCommandManual(snapshot("inv-fence-retry"))).rejects.toMatchObject({ code: "already-running" });
    expect(term.adapter.runInTerminal).not.toHaveBeenCalled();
  });

  it("refuses a launch cancelled before dispatch and leaves the journal clean", async () => {
    await expect(manual().runCommandManual(snapshot("inv-cancel", async () => false)))
      .rejects.toMatchObject({ code: "launch-cancelled" });
    expect(await results.executions()).toEqual([]);
    expect(await results.lastResult("p", "check")).toBeNull();
    expect(await commandEvents()).toEqual([]);
    expect(term.launched).toEqual([]);
  });

  it("refuses a duplicate request while the first manual run is still reserved", async () => {
    const owner = manual();
    await owner.runCommandManual(snapshot("inv-dupe"));
    await expect(owner.runCommandManual(snapshot("inv-dupe"))).rejects.toMatchObject({ code: "already-running" });
    await expect(owner.runCommandManual(snapshot("inv-other"))).rejects.toMatchObject({ code: "already-running" });
    expect((await results.executions()).map(({ context: c }) => c.invocationId)).toEqual(["inv-dupe"]);
  });

  it("recovers a known handle after restart: a dead terminal ends interrupted without relaunch", async () => {
    const owner = manual();
    await owner.runCommandManual(snapshot("inv-dead"));
    const handle = await handleOf("inv-dead");
    term.kill();
    // A restarted worker holds no known set: restarting recovery must poll the dead terminal, not start it again.
    await manual().recover();
    const last = await results.lastResult("p", "check");
    expect(last).toMatchObject({ ok: false, outcome: "interrupted", exitCode: null, durationMs: 0, actor: "user", trigger: "manual", from: "settings" });
    expect(await results.executions()).toEqual([]);
    expect(term.launched).toHaveLength(1);
    expect(term.closed).toEqual(["T1"]);
    expect(await pair()).toEqual([["started", null, new Date(handle.startedAt).toISOString()], ["finished", "interrupted", last!.at]]);
  });

  it("reports unclear when a live-instance poll meets a terminal that died unreadable", async () => {
    const owner = manual();
    await owner.runCommandManual(snapshot("inv-unclear"));
    term.kill();
    term.unreadable();
    await owner.recover();
    const last = await results.lastResult("p", "check");
    expect(last).toMatchObject({ ok: false, outcome: "unclear", exitCode: null });
    expect(await results.executions()).toEqual([]);
    expect(term.launched).toHaveLength(1);
    expect((await commandEvents()).map((e) => e.action)).toEqual(["finished", "started"]);
  });

  it("ends timed-out once the configured limit passes with no marker", async () => {
    const owner = manual();
    await owner.runCommandManual(snapshot("inv-timeout"));
    nowMs += 60_000;
    await owner.recover();
    const last = await results.lastResult("p", "check");
    expect(last).toMatchObject({ ok: false, outcome: "timed-out", exitCode: null, durationMs: 60_000 });
    expect(await results.executions()).toEqual([]);
    expect(term.closed).toEqual(["T1"]);
    expect((await commandEvents()).map((e) => e.action)).toEqual(["timed-out", "started"]);
  });

  it("publishes a durable observation before anything else: recovery never re-polls a finished command", async () => {
    await manual().runCommandManual(snapshot("inv-observed"));
    await results.observeFinal(context("inv-observed"), { exitCode: 0, timedOut: false, durationMs: 250, completedAt: "2026-12-18T10:00:00.250Z" });
    await manual().recover();
    expect(term.adapter.readTerminal).not.toHaveBeenCalled();
    expect(await results.lastResult("p", "check")).toMatchObject({ ok: true, outcome: "passed", exitCode: 0, at: "2026-12-18T10:00:00.250Z" });
    expect(await results.executions()).toEqual([]);
    expect((await commandEvents()).map((e) => e.action)).toEqual(["finished", "started"]);
  });

  it("retries a failed journal write as persistence only, never relaunching the command", async () => {
    const owner = manual();
    await owner.runCommandManual(snapshot("inv-flaky"));
    const original = writer.recordOnce;
    let failed = true;
    writer = { recordOnce: async (...args) => {
      if (failed) { failed = false; throw new Error("event journal unavailable"); }
      return original(...args);
    } };
    const retrying = manual();
    await retrying.recover();
    expect(logs).toContain("Command start event pending; retrying.");
    expect(term.launched).toHaveLength(1);
    writer = { recordOnce: original };
    term.setLines([`[conductor:cmd:${(await handleOf("inv-flaky")).token}] exit 3`]);
    await retrying.recover();
    const last = await results.lastResult("p", "check");
    expect(last).toMatchObject({ ok: false, outcome: "failed", exitCode: 3 });
    expect(await results.executions()).toEqual([]);
    expect(term.launched).toHaveLength(1);
    expect((await commandEvents()).map((e) => e.action)).toEqual(["finished", "started"]);
  });

  it("persists one ordered start/end pair after an ambiguous host call and journal restart", async () => {
    const id = "inv-ambiguous";
    const dispatchAt = new Date(nowMs).toISOString();
    const record = writer.recordOnce;
    writer = { recordOnce: async (key, event, at) => {
      if (event.action === "started") throw new Error("event journal unavailable");
      return record(key, event, at);
    } };
    const owner = manual();
    vi.mocked(term.adapter.runInTerminal).mockImplementationOnce(async () => {
      nowMs += 250;
      throw new Error("host down after dispatch");
    });
    await expect(owner.runCommandManual(snapshot(id))).resolves.toEqual({ invocationId: id });
    await owner.recover();
    expect(await commandEvents()).toEqual([]);
    owner.stop();

    results = new CommandResults(ns, () => nowMs, root, undefined, { bootstrap: async () => true });
    events = new EventLog(ns, { stateRoot: root });
    writer = { recordOnce: (key, event, at) => events.appendOnce(key, event, at) };
    const restarted = manual();
    await restarted.recover();
    nowMs += 365 * 86_400_000;
    await restarted.recover();
    expect((await results.snapshot("p")).rows.get("check")).toMatchObject({
      guarded: true, running: null, last: { outcome: "interrupted", ok: false },
    });
    expect(await restarted.status(id)).toMatchObject({ state: "finished",
      reason: "Launch outcome unknown. The command may still be running.",
      result: { outcome: "interrupted", ok: false } });
    const last = await results.lastResult("p", "check");
    expect(last).toMatchObject({ outcome: "interrupted", ok: false });
    expect(await pair()).toEqual([["started", null, dispatchAt], ["finished", "interrupted", last!.at]]);
    for (const event of await commandEvents()) {
      expect(event).toMatchObject({ projectId: "p", actor: "user", data: {
        trigger: "manual", from: "settings", commandId: "check", invocationId: id,
      } });
    }
    await expect(restarted.runCommandManual(snapshot(id))).rejects.toMatchObject({ code: "already-running" });
    await expect(restarted.runCommandManual(snapshot("inv-ambiguous-retry"))).rejects.toMatchObject({ code: "already-running" });
    expect((await results.executions()).map(entry => entry.context.invocationId)).toEqual([id]);
    expect(term.adapter.runInTerminal).toHaveBeenCalledTimes(1);
    expect(term.adapter.readTerminal).not.toHaveBeenCalled();
    expect(term.adapter.closeTerminal).not.toHaveBeenCalled();
  });

  it("drains a manual launch already writing its handle after stop", async () => {
    const owner = manual();
    const entered = deferred();
    const release = deferred();
    const revise = results.revise.bind(results);
    vi.spyOn(results, "revise").mockImplementation(async (id, change, ...rest) => {
      if (term.launched.length) { entered.resolve(); await release.promise; }
      return revise(id, change, ...rest);
    });
    const launch = owner.runCommandManual(snapshot("inv-drain-launch"));
    await entered.promise;
    await expectDrainToWait(owner, launch, release.resolve);
    expect(await handleOf("inv-drain-launch")).toBeDefined();
  });

  it.each([false, true])("drains confirmed cancellation writes after stop (write fails: %s)", async (fails) => {
    const owner = manual();
    await owner.runCommandManual(snapshot("inv-drain-stop"));
    term.kill();
    const entered = deferred();
    const release = deferred();
    const finish = results.finish.bind(results);
    const failure = new Error("Cancellation write failed");
    vi.spyOn(results, "finish").mockImplementation(async (...args) => {
      entered.resolve();
      await release.promise;
      if (fails) throw failure;
      return finish(...args);
    });
    const cancellation = owner.confirmedStop("inv-drain-stop");
    const settled = fails ? expect(cancellation).rejects.toBe(failure) : cancellation;
    await entered.promise;
    await expectDrainToWait(owner, settled, release.resolve);
    const last = await results.lastResult("p", "check");
    if (fails) expect(last).toBeNull();
    else expect(last).toMatchObject({ outcome: "cancelled" });
  });

  it("drains recovery writes after stop", async () => {
    const entered = deferred();
    const release = deferred();
    const record = writer.recordOnce;
    writer = { recordOnce: async (...args) => {
      entered.resolve();
      await release.promise;
      return record(...args);
    } };
    const owner = manual();
    await owner.runCommandManual(snapshot("inv-drain-recovery"));
    const recovery = owner.recover();
    await entered.promise;
    await expectDrainToWait(owner, recovery, release.resolve);
    expect((await commandEvents()).map((event) => event.action)).toContain("started");
  });

  it("establishes actual cancellation only from a host stop receipt on a dead terminal", async () => {
    const owner = manual();
    await owner.runCommandManual(snapshot("inv-stop"));
    const handle = await handleOf("inv-stop");
    await owner.confirmedStop("inv-stop");
    // The terminal was never stopped: a live host is not cancellation.
    expect(await results.lastResult("p", "check")).toBeNull();
    term.kill();
    await owner.confirmedStop("inv-stop");
    await owner.recover();
    const last = await results.lastResult("p", "check");
    expect(last).toMatchObject({ ok: false, outcome: "cancelled", exitCode: null, durationMs: Math.max(0, nowMs - handle.startedAt) });
    expect(await results.executions()).toEqual([]);
    expect(term.launched).toHaveLength(1);
    expect((await commandEvents()).map((e) => e.action)).toEqual(["finished", "started"]);
  });

  it("runs one command to a passed result with exactly one start/end pair and a stable status", async () => {
    const owner = manual();
    await owner.runCommandManual(snapshot("inv-happy"));
    expect(await owner.status("inv-happy")).toEqual({ state: "running" });
    expect(await owner.status("inv-unknown")).toBeNull();
    term.setLines([`[conductor:cmd:${(await handleOf("inv-happy")).token}] exit 0`]);
    await owner.recover();
    const last = await results.lastResult("p", "check");
    expect(last).toMatchObject({ ok: true, outcome: "passed", exitCode: 0, durationMs: 0, actor: "user", trigger: "manual", from: "settings" });
    expect(await owner.status("inv-happy")).toEqual({ state: "finished", result: last });
    expect(await results.executions()).toEqual([]);
    expect(term.launched).toHaveLength(1);
    expect(changed).toHaveBeenCalled();
    const started = (await commandEvents()).find((e) => e.action === "started")!;
    const finished = (await commandEvents()).find((e) => e.action === "finished")!;
    expect(started.data).toMatchObject({ trigger: "manual", commandId: "check", from: "settings", invocationId: "inv-happy" });
    expect(finished.data).toMatchObject({ trigger: "manual", commandId: "check", from: "settings", invocationId: "inv-happy", outcome: "passed", exitCode: 0 });
    expect(await pair()).toHaveLength(2);
  });

  it("repeated recovery is idempotent: no relaunch, no extra events, no lost result", async () => {
    const owner = manual();
    await owner.runCommandManual(snapshot("inv-repeat"));
    term.setLines([`[conductor:cmd:${(await handleOf("inv-repeat")).token}] exit 0`]);
    await owner.recover();
    const last = await results.lastResult("p", "check");
    for (let round = 0; round < 3; round++) await owner.recover();
    expect(await results.lastResult("p", "check")).toEqual(last);
    expect(await results.executions()).toEqual([]);
    expect(term.launched).toHaveLength(1);
    expect(await pair()).toHaveLength(2);
  });
});