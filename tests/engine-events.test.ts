import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decisionsOf } from "../src/shared/archive-detail";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { FlowSchema, type Flow } from "../src/shared/workstream-flow";
import { createCommandResultFiles } from "../src/worker/command-result-file";
import { CommandResults } from "../src/worker/command-results";
import { CommandRunner, type CommandContext } from "../src/worker/commands";
import { createEngine, createStageObserver, type EngineDeps, type EngineProject, type LaunchReceipt } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { acquireWorkLock, WorkLockBusyError } from "../src/worker/work-lock";
import { WorkItems } from "../src/worker/work-items";
import { readWorkstreams } from "../src/worker/workstreams";

const initial = "2026-11-30T23:59:00.000Z";
const later = "2026-12-01T00:01:00.000Z";
const projectId = "repo";
const point = { x: 0, y: 0 };

const intake = { ...point, id: "in", kind: "start", title: "Intake", sub: "" };
const work = { ...point, id: "work", kind: "team", title: "Work", team: "builder", skills: [], exit: { by: "checks" }, reworkMax: 1 };
const ask = { ...point, id: "ask", kind: "decision", title: "Route?", question: "Code?", point: "route", by: "rules-then-jev",
  rule: { when: [{ labels: ["ui"] }], answer: "no", otherwise: "yes" } };
const cmdRun = { ...point, id: "cmd", kind: "command", title: "Check", mode: "run", oneOff: "echo ok", onFail: "warn" };
const gate = { ...point, id: "rgate", kind: "gate", title: "Release gate", who: "owner", purpose: "release", timeoutHours: 24 };
const end = { ...point, id: "done", kind: "end", title: "Shipped", sub: "" };
const link = (from: string, to: string, on: "next" | "yes" | "no" | "approved" | "changes" = "next") => ({ id: `${from}-${to}-${on}`, from, to, on });

const alphaFlow: Flow = FlowSchema.parse({
  version: 1,
  name: "Alpha",
  color: "#60a5fa",
  blocks: [intake, work, ask, cmdRun, gate, end],
  links: [
    link("in", "work"),
    link("work", "ask"),
    link("ask", "cmd", "yes"),
    link("ask", "done", "no"),
    link("cmd", "rgate"),
    link("rgate", "done", "approved"),
    link("rgate", "work", "changes"),
  ],
});

const handoffFlow: Flow = FlowSchema.parse({
  version: 1,
  name: "Handoff",
  color: "#f472b6",
  blocks: [intake, work, end],
  links: [link("in", "work"), link("work", "beta/done")],
});

const betaFlow: Flow = FlowSchema.parse({
  version: 1,
  name: "Beta",
  color: "#34d399",
  blocks: [intake, end],
  links: [link("in", "done")],
});

let root: string;
let namespace: string;
let items: WorkItems;
let state: FactoryState;
let log: EventLog;
let writer: FactoryWriter;
let now: string;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-engine-events-"));
  namespace = join(root, "state");
  items = new WorkItems(namespace, { stateRoot: root });
  state = new FactoryState(root, namespace);
  log = new EventLog(namespace, { stateRoot: root });
  now = initial;
  writer = new FactoryWriter(items, log, () => now);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function makeProject(flows: EngineProject["flows"] = { alpha: { flow: alphaFlow }, handoff: { flow: handoffFlow }, beta: { flow: betaFlow } }): EngineProject {
  return { root, settings: defaultFactorySettings(), flows };
}

async function route(workstream: string, block: string | null = null) {
  const item = await items.create({ title: "Ledger item", kind: "bug", source: "manual", projectId }, now);
  const stage = block ?? "in";
  const receipt = await items.route(item.id, { origin: "intake", operationId: `route-${item.id}`, projectId }, now, () => ({
    outcome: { outcome: "routed", target: { workstream, block }, via: "rule", reason: "Routed" },
    stage,
  }));
  await writer.recordOnce(receipt.auditKey, receipt.event, receipt.at);
  await items.acknowledgeRoute(receipt);
  return item;
}

const stageLaunch = (): LaunchReceipt => ({ kind: "stage", leadId: "lead-1", workspacePath: root, runId: "R00000001" });
const cmdLaunch = (): LaunchReceipt => ({
  kind: "command",
  handle: { terminalId: "term-1", token: "tok-1", line: "echo ok", startedAt: Date.parse(initial), timeoutMinutes: 5 },
});

async function pendingOf(itemId: string) {
  const item = await items.get(itemId);
  const effect = item?.flow?.pendingEffect;
  if (!effect) throw new Error("Expected pendingEffect");
  return { effectId: effect.id, visit: effect.visit };
}

async function eventsOf(itemId: string, kind: string, action: string) {
  return (await log.list({ itemId, limit: 100 })).events.filter((e) => e.kind === kind && e.action === action);
}

it("Settings command activity cannot consume a running stage command or move its visit", async () => {
  const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => cmdLaunch() });
  const item = await route("alpha", "cmd");
  await engine.tick();
  const before = await items.get(item.id);
  const scope = await pendingOf(item.id);
  now = later;
  for (const action of ["started", "finished"] as const) {
    await writer.recordOnce(`manual-run:${action}`, {
      kind: "command", action, actor: "user", projectId, text: "Manual command",
      data: { trigger: "manual", from: "settings", commandId: "verify", invocationId: "manual-a",
        ...(action === "finished" && { outcome: "passed", exitCode: 0, durationMs: 42 }) },
    }, now);
  }
  await engine.tick();
  expect(await items.get(item.id)).toEqual(before);
  expect(await eventsOf(item.id, "command", "finished")).toEqual([]);
  await engine.handle(item.id, { ...scope, type: "command-result", exitCode: 0, timedOut: false, durationMs: 42 });
  expect(await eventsOf(item.id, "command", "finished")).toHaveLength(1);
  expect(await items.get(item.id)).toMatchObject({ flow: { awaiting: { kind: "gate" } } });
});

it.each(["block", "exit"] as const)("resumes the actual %s branch after a newer completion and does not reread a reused terminal", async trigger => {
  const block = trigger === "block" ? { ...cmdRun, oneOff: undefined, command: "verify", onFail: "stop" }
    : { ...work, exit: { by: "command", command: "verify" } };
  const flow = FlowSchema.parse({ version: 1, name: "Restart", color: "#123456",
    blocks: [intake, block, gate, end],
    links: [link("in", block.id), link(block.id, "rgate"), link("rgate", "done", "approved"), link("rgate", block.id, "changes")] });
  const project = makeProject({ restart: { flow } });
  project.settings.commands = [{ id: "verify", name: "Verify", line: "exit 0", timeoutMinutes: 5, scope: null }];
  await mkdir(join(root, ".conductor"));
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: project.settings.commands }));
  const adapter = {
    runInTerminal: vi.fn(async () => "reused-id"),
    readTerminal: vi.fn(async (): Promise<string[]> => []),
    terminalAlive: vi.fn(async () => false),
    closeTerminal: vi.fn(async () => {}),
  };
  const reopenResults = () => new CommandResults(namespace, () => Date.parse(now), root);
  const aResults = reopenResults();
  const aRunner = new CommandRunner(adapter, () => Date.parse(now), aResults);
  const command: CommandContext = { projectId, commandId: "verify", invocationId: "original", trigger,
    actor: "conductor", resultPolicy: "exit-only", ...(trigger === "exit" && { runId: "R00000001" }) };
  const start = vi.fn<NonNullable<EngineDeps["start"]>>(async ({ item, effect }) => {
    if (effect.type === "start-stage") return stageLaunch();
    return { kind: "command", handle: await aRunner.start({ path: root, projectRoot: root, commandId: "verify", context: command,
      claim: { kind: "engine", itemId: item.id, effectId: effect.id, visit: effect.visit } }) };
  });
  const driver = createEngine({ items, state, writer, project: async () => project, clock: () => now, start });
  const item = await route("restart", block.id);
  await driver.tick();
  if (trigger === "exit") {
    await driver.handle(item.id, { ...await pendingOf(item.id), type: "stage-closed", runId: "R00000001",
      outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Done", at: now });
    await driver.tick();
  }
  const receipt = (await items.routeSnapshot(item.id))?.launch?.receipt;
  if (receipt?.kind !== "command") throw new Error("Missing original command receipt.");
  expect(receipt.handle.context).toEqual(command);
  adapter.readTerminal.mockResolvedValueOnce([`[conductor:cmd:${receipt.handle.token}] exit 0`]);
  now = later;
  expect(await aRunner.poll(receipt.handle)).toMatchObject({ exitCode: 0 });
  expect(adapter.closeTerminal).toHaveBeenCalledTimes(1);
  // Crash after the terminal closed, before the stage transition committed.
  const subsequent = { ...command, invocationId: "subsequent" };
  const bResults = reopenResults();
  const bRunner = new CommandRunner(adapter, () => Date.parse(now), bResults);
  const next = await bRunner.start({ path: root, projectRoot: root, commandId: "verify", context: subsequent });
  adapter.readTerminal.mockResolvedValueOnce([`[conductor:cmd:${next.token}] exit 7`]);
  now = "2026-12-01T00:02:00.000Z";
  expect(await bRunner.poll(next)).toMatchObject({ exitCode: 7 });
  const newest = { at: now, exitCode: 7, outcome: "failed" };
  expect(await bResults.lastResult(projectId, "verify")).toMatchObject(newest);
  adapter.readTerminal.mockRejectedValue(new Error("The ID belongs to an unrelated terminal now."));
  const recoveredResults = reopenResults();
  const recoveredItems = new WorkItems(namespace, { stateRoot: root });
  const recovered = createEngine({ items: recoveredItems, state: new FactoryState(root, namespace),
    writer: new FactoryWriter(recoveredItems, log, () => now), project: async () => project, clock: () => now, start,
    observe: createStageObserver({ runs: { allRuns: () => [], get: () => undefined, lead: () => undefined },
      terminalAlive: adapter.terminalAlive, commands: new CommandRunner(adapter, () => Date.parse(now), recoveredResults) }) });
  await recovered.tick();
  await recovered.tick();
  expect(await recoveredItems.get(item.id)).toMatchObject({ flow: { block: "rgate", awaiting: { kind: "gate" } } });
  expect(await eventsOf(item.id, "command", "finished")).toEqual([expect.objectContaining({ data: expect.objectContaining({ exitCode: 0 }) })]);
  expect(adapter.runInTerminal).toHaveBeenCalledTimes(2);
  expect(adapter.readTerminal).toHaveBeenCalledTimes(2);
  expect(adapter.closeTerminal).toHaveBeenCalledTimes(2);

  const settle = vi.fn(async (ack: Parameters<CommandResults["acknowledge"]>[0]) => {
    expect(ack).toMatchObject({ itemId: item.id, projectId, invocationId: "original", commandId: "verify" });
    await reopenResults().acknowledge(ack);
  });
  await expect(recoveredItems.replayCommandAcks(async ack => {
    await settle(ack);
    throw new Error("Crash after persisting the journal settlement");
  })).rejects.toThrow("Crash after persisting the journal settlement");
  const finalItems = new WorkItems(namespace, { stateRoot: root });
  await finalItems.replayCommandAcks(settle);
  await finalItems.replayCommandAcks(settle);
  expect(settle).toHaveBeenCalledTimes(2);
  expect(await reopenResults().observation(command, receipt.handle)).toBeUndefined();
  expect(await reopenResults().lastResult(projectId, "verify")).toMatchObject(newest);
});

for (const trigger of ["block", "exit"] as const) {
  it.each(["reserve", "target", "dispatch", "dispatch cleanup", "stale intent", "restart during cleanup", "host"] as const)(
    `${trigger} command: keeps lock contention at %s distinct from launch acceptance`,
    async boundary => {
      const stage = trigger === "exit" ? { ...work, exit: { by: "command", command: "verify" } }
        : { ...cmdRun, oneOff: undefined, command: "verify", onFail: "stop" };
      const flow = FlowSchema.parse({ version: 1, name: "Contention", color: "#123456",
        blocks: [intake, stage, gate, end],
        links: [link("in", stage.id), link(stage.id, gate.id), link(gate.id, end.id, "approved"), link(gate.id, stage.id, "changes")] });
      const project = makeProject({ contention: { flow } });
      const resultFile = boundary === "target";
      const delaysCleanup = boundary === "dispatch cleanup" || boundary === "stale intent" || boundary === "restart during cleanup";
      project.settings.commands = [{ id: "verify", name: "Verify", line: "exit 0", timeoutMinutes: 5, scope: null,
        ...(resultFile && { resultFile }) }];
      const runId = "R00000001";
      const worktree = join(root, "worktree");
      await mkdir(join(root, ".conductor"));
      await mkdir(worktree, { mode: 0o700 });
      await mkdir(namespace, { mode: 0o700 });
      await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: project.settings.commands }));
      const files = resultFile && await createCommandResultFiles({ dir: namespace, runtime: { nodeExecutable: process.execPath, supportsEval: true },
        checkouts: async () => [root], verifyRun: async (context, path) => context.runId === runId && path === worktree });
      if (resultFile && !files) throw new Error("Pinned result-file capability unavailable on the test host.");
      const adapter = {
        runInTerminal: vi.fn(async () => "verify-terminal"),
        readTerminal: vi.fn(async (): Promise<string[]> => []),
        terminalAlive: async () => true,
        closeTerminal: async () => {},
      };
      const open = () => {
        const saved = new WorkItems(namespace, { stateRoot: root });
        const journal = new CommandResults(namespace, () => Date.parse(now), root, files || undefined);
        const runner = new CommandRunner(adapter, () => Date.parse(now), journal);
        const engine = createEngine({ items: saved, state: new FactoryState(root, namespace), writer: new FactoryWriter(saved, log, () => now),
          project: async () => project, clock: () => now,
          lookup: async () => ({ status: "indeterminate" }),
          observe: createStageObserver({ runs: { allRuns: () => [], get: () => undefined, lead: () => undefined },
            terminalAlive: adapter.terminalAlive, commands: runner }),
          start: async ({ item, effect }) => {
            if (effect.type === "start-stage") return { ...stageLaunch(), workspacePath: worktree };
            const claim = { kind: "engine" as const, itemId: item.id, effectId: effect.id, visit: effect.visit };
            const context: CommandContext = { projectId, commandId: "verify", invocationId: randomUUID(), trigger,
              actor: "conductor", resultPolicy: "configured", runId };
            return { kind: "command", handle: await runner.start({ path: worktree, projectRoot: root, commandId: "verify", context, claim }) };
          },
        });
        return { saved, journal, engine };
      };
      const first = open();
      if (boundary === "host") {
        // Even a lock error received from inside runInTerminal must not become safe-to-retry.
        adapter.runInTerminal.mockRejectedValueOnce(new WorkLockBusyError(join(namespace, "work.lock"), process.pid));
      } else {
        const whileLocked = async (attempt: () => Promise<void>) => {
          const lock = await acquireWorkLock(namespace, { stateRoot: root });
          try { await attempt(); } finally { await lock.release(); }
        };
        if (boundary === "reserve") {
          const reserve = first.journal.reserve.bind(first.journal);
          vi.spyOn(first.journal, "reserve").mockImplementationOnce((context, claim) => whileLocked(() => reserve(context, claim)));
        } else if (boundary === "target") {
          const reserveTarget = first.journal.reserveTarget.bind(first.journal);
          vi.spyOn(first.journal, "reserveTarget").mockImplementationOnce((context, target) => whileLocked(() => reserveTarget(context, target)));
        } else {
          const dispatch = first.journal.dispatch.bind(first.journal);
          vi.spyOn(first.journal, "dispatch").mockImplementationOnce(context => whileLocked(() => dispatch(context)));
        }
        if (delaysCleanup) {
          const cancel = first.journal.cancelPrepared.bind(first.journal);
          vi.spyOn(first.journal, "cancelPrepared")
            .mockImplementationOnce((context, claim) => whileLocked(() => cancel(context, claim)))
            .mockImplementationOnce((context, claim) => whileLocked(() => cancel(context, claim)));
        }
      }
      const item = await route("contention", stage.id);
      if (trigger === "exit") {
        await first.engine.tick();
        await first.engine.handle(item.id, { ...await pendingOf(item.id), type: "stage-closed", runId,
          outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Done", at: now });
      }
      if (boundary === "host") await expect(first.engine.tick()).rejects.toThrow("Command launch outcome unknown");
      else await first.engine.tick();
      const pending = await pendingOf(item.id);
      expect(await eventsOf(item.id, "command", "started")).toEqual([]);
      expect(await eventsOf(item.id, "command", "finished")).toEqual([]);
      if (delaysCleanup) {
        expect((await first.saved.routeSnapshot(item.id))?.launch).toMatchObject(pending);
        expect(await first.journal.executions()).toMatchObject([{ phase: "prepared", dispatching: false }]);
      }

      if (boundary === "host") {
        const restarted = open();
        await restarted.engine.tick();
        await restarted.engine.tick();
        expect(adapter.runInTerminal).toHaveBeenCalledTimes(1);
        expect(await eventsOf(item.id, "command", "finished")).toEqual([]);
        expect((await restarted.journal.snapshot(projectId)).get("verify")).toMatchObject({
          guarded: true, running: null, last: { ok: false, outcome: "interrupted" },
        });
        return;
      }

      expect(adapter.runInTerminal).not.toHaveBeenCalled();
      expect(await eventsOf(item.id, "conductor", "escalated")).toEqual([]);
      expect(await first.journal.lastResult(projectId, "verify")).toBeNull();
      if (boundary === "restart during cleanup") {
        const restarted = open();
        await restarted.engine.tick();
        await restarted.engine.tick();
        expect(adapter.runInTerminal).not.toHaveBeenCalled();
        expect(await restarted.journal.lastResult(projectId, "verify")).toBeNull();
        expect(await eventsOf(item.id, "conductor", "escalated")).toEqual([
          expect.objectContaining({ text: expect.stringMatching(/acceptance is indeterminate/i) }),
        ]);
        return;
      }
      if (delaysCleanup) {
        const latest = await first.saved.routeSnapshot(item.id);
        if (!latest?.launch || !latest.item.flow) throw new Error("Missing fenced launch during cleanup.");
        if (boundary === "stale intent") {
          // Simulate a newer write of the same identity and admission time; the revision is the only fence.
          await first.saved.setFlowState(item.id, { ...latest.item.flow, clockFrom: later }, latest.item.status, now, {
            expectedRevision: latest.revision, launch: latest.launch,
          });
          expect((await first.saved.routeSnapshot(item.id))?.revision).toBe(latest.revision + 1);
        }
        await state.setPaused(projectId, true, now);
        await first.engine.tick(); // A second cancellation attempt still meets a real lock.
        expect((await first.saved.routeSnapshot(item.id))?.launch).toEqual(latest.launch);
        expect(await first.journal.executions()).toMatchObject([{ phase: "prepared", dispatching: false }]);
        expect(await eventsOf(item.id, "conductor", "escalated")).toEqual([]);
        await first.engine.tick(); // Lock is now available; no fresh admission while paused.
        if (boundary === "stale intent") {
          expect(adapter.runInTerminal).not.toHaveBeenCalled();
          expect(await first.journal.lastResult(projectId, "verify")).toBeNull();
          await open().engine.tick();
          expect(await eventsOf(item.id, "conductor", "escalated")).toEqual([
            expect.objectContaining({ text: expect.stringMatching(/acceptance is indeterminate/i) }),
          ]);
          return;
        }
      }
      expect(await pendingOf(item.id)).toEqual(pending);
      expect((await first.saved.routeSnapshot(item.id))?.launch).toBeUndefined();
      expect(await first.journal.executions()).toEqual([]);

      await state.setPaused(projectId, true, now);
      const restarted = open();
      await restarted.engine.recover();
      await restarted.engine.tick();
      expect(adapter.runInTerminal).not.toHaveBeenCalled();
      await state.setPaused(projectId, false, now);
      now = later;
      await restarted.engine.tick();
      const receipt = (await restarted.saved.routeSnapshot(item.id))?.launch?.receipt;
      if (receipt?.kind !== "command") throw new Error("Missing command receipt after fresh admission.");
      if (resultFile) {
        if (!receipt.handle.resultLocator) throw new Error("Missing configured file target after fresh admission.");
        await writeFile(join(worktree, ...receipt.handle.resultLocator.segments, "result.json"), '{"ok":true}');
      }
      adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${receipt.handle.token}] exit 0\n`]);
      await restarted.engine.tick();
      expect(adapter.runInTerminal).toHaveBeenCalledTimes(1);
      expect(await eventsOf(item.id, "command", "started")).toHaveLength(1);
      expect(await eventsOf(item.id, "command", "finished")).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ exitCode: 0, ...(resultFile && { fileVerdict: "pass" }) }) }),
      ]);
      expect(await eventsOf(item.id, "conductor", "escalated")).toEqual([]);
      expect(await restarted.saved.get(item.id)).toMatchObject({ flow: { block: gate.id, awaiting: { kind: "gate" } } });
    },
  );
}

const verdictCases = [
  { name: "exit 0 with file failure", exitCode: 0, fileVerdict: "fail", script: `printf '{"ok":false}' > "$CONDUCTOR_RESULT_FILE"` },
  { name: "exit 7 with file pass", exitCode: 7, fileVerdict: "pass", script: `printf '{"ok":true}' > "$CONDUCTOR_RESULT_FILE"` },
  { name: "exit 0 with missing result", exitCode: 0, fileVerdict: "unclear" },
  { name: "exit 0 with unsafe result", exitCode: 0, fileVerdict: "unclear", script: `ln -s absent "$CONDUCTOR_RESULT_FILE"` },
  { name: "legacy exit 0", exitCode: 0 },
  { name: "legacy exit 7", exitCode: 7 },
] as const;

for (const trigger of ["block", "exit"] as const) {
  it.each(verdictCases)(`${trigger} command: projects $name through the event readers`, async scenario => {
    const fileVerdict = "fileVerdict" in scenario ? scenario.fileVerdict : undefined;
    const { exitCode } = scenario;
    const expected = fileVerdict ?? (exitCode === 0 ? "pass" : "fail");
    const runId = "R00000001";
    const team = PRESET_TEAMS.find(({ id }) => id === "plan-build")!;
    const stage = { ...work, team: `preset:${team.id}`, exit: { by: "command", command: "verify" } };
    const check = { ...cmdRun, mode: "check", oneOff: undefined, command: "verify" };
    const flow = FlowSchema.parse({ version: 1, name: "Verdicts", color: "#123456",
      blocks: [intake, stage, gate, check, end, { ...end, id: "failed", title: "Check failed" }],
      links: [link("in", stage.id), link(stage.id, gate.id), link(gate.id, check.id, "approved"),
        link(gate.id, stage.id, "changes"), link(check.id, end.id, "yes"), link(check.id, "failed", "no")] });
    const project = makeProject({ verdicts: { flow } });
    project.settings.commands = [{ id: "verify", name: "Verify", scope: null, timeoutMinutes: 5,
      line: `${"script" in scenario ? `${scenario.script}\n` : ""}exit ${exitCode}`,
      ...(fileVerdict && { resultFile: true }) }];
    const flows = join(root, ".conductor", "workstreams");
    const worktree = join(root, "worktree");
    await Promise.all([mkdir(flows, { recursive: true }), mkdir(worktree, { mode: 0o700 }), mkdir(namespace, { mode: 0o700 })]);
    await writeFile(join(flows, "verdicts.flow.json"), JSON.stringify(flow));
    await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: project.settings.commands }));

    const files = fileVerdict && await createCommandResultFiles({ dir: namespace, runtime: { nodeExecutable: process.execPath, supportsEval: true },
      checkouts: async () => [root], verifyRun: async (context, path) => context.runId === runId && path === worktree });
    if (fileVerdict && !files) throw new Error("Pinned result-file capability unavailable on the test host.");
    const results = new CommandResults(namespace, () => Date.parse(now), root, files);
    let screen = "";
    const adapter = {
      runInTerminal: vi.fn(async (cwd: string, line: string) => {
        screen = execFileSync("sh", ["-c", line], { cwd, encoding: "utf8" });
        return "verify-terminal";
      }),
      readTerminal: async () => now === initial ? [] : [screen],
      terminalAlive: async () => true,
      closeTerminal: async () => {},
    };
    const runner = new CommandRunner(adapter, () => Date.parse(now), results);
    const engine = createEngine({ items, state, writer, project: async () => project, clock: () => now,
      observe: createStageObserver({ runs: { allRuns: () => [], get: () => undefined, lead: () => undefined },
        terminalAlive: adapter.terminalAlive, commands: runner }),
      start: async ({ item, effect }) => {
        if (effect.type === "start-stage") return { ...stageLaunch(), workspacePath: worktree };
        return { kind: "command", handle: await runner.start({ path: worktree, projectRoot: root, commandId: "verify",
          workstream: "verdicts", context: { projectId, commandId: "verify", invocationId: effect.id, trigger, runId,
            actor: "conductor", resultPolicy: "configured" },
          claim: { kind: "engine", itemId: item.id, effectId: effect.id, visit: effect.visit } }) };
      },
    });
    const item = await route("verdicts", trigger === "exit" ? stage.id : check.id);
    await engine.tick();
    if (trigger === "exit") {
      await engine.handle(item.id, { ...await pendingOf(item.id), type: "stage-closed", runId,
        outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Done", at: now });
      await engine.tick();
    }
    expect(adapter.runInTerminal).toHaveBeenCalledTimes(1);
    now = later;
    await engine.tick();

    const label = trigger === "block" ? check.title : "verify";
    const text = fileVerdict ? `${label} result file: ${expected} (exit ${exitCode})` : `${label} exited ${exitCode}`;
    const completed = await eventsOf(item.id, "command", "finished");
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ text, data: { exitCode }, ...(trigger === "exit" && { runId }) });
    if (fileVerdict) expect(completed[0]?.data?.fileVerdict).toBe(fileVerdict);
    else expect(completed[0]?.data).not.toHaveProperty("fileVerdict");
    expect(decisionsOf(completed)).toEqual([{ at: later, text, result: expected, by: fileVerdict ? "result file" : "exit code" }]);

    const { workstreams: [projected] } = await readWorkstreams({ ok: true, root, projectId, projectName: "Verdicts" },
      { items: [(await items.get(item.id))!], runs: [], presets: [{ ...team, updatedAt: initial }], eventLog: log });
    expect(projected?.problems).toEqual([]);
    expect(projected?.blocks.find(({ id }) => id === check.id)?.last)
      .toEqual(trigger === "block" ? { ok: expected === "pass", text, at: later } : null);
  });
}

describe("F8 event ledger (table-driven per Design events table)", () => {
  type Row = {
    name: string;
    kind: string;
    action: string;
    actor: string;
    hasRunId?: boolean;
    trigger: () => Promise<{ itemId: string; replay: () => Promise<void> }>;
  };

  const rows: Row[] = [
    {
      name: "conductor/stage-started",
      kind: "conductor",
      action: "stage-started",
      actor: "conductor",
      hasRunId: true,
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
        const item = await route("alpha", "work");
        await engine.tick();
        return { itemId: item.id, replay: () => engine.tick() };
      },
    },
    {
      name: "conductor/stage-moved",
      kind: "conductor",
      action: "stage-moved",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
        const item = await route("alpha", null); // in -> work
        await engine.tick();
        return { itemId: item.id, replay: () => engine.tick() };
      },
    },
    {
      name: "conductor/handed-off",
      kind: "conductor",
      action: "handed-off",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
        const item = await route("handoff", "work");
        await engine.tick();
        const close = { ...await pendingOf(item.id), type: "stage-closed", runId: "R00000001", outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Done", at: initial } as const;
        await engine.handle(item.id, close);
        await engine.handle(item.id, { ...await pendingOf(item.id), type: "exit-result", result: "pass", detail: "Passed" });
        await engine.tick(); // admits pending handoff to beta/done
        return { itemId: item.id, replay: () => engine.tick() };
      },
    },
    {
      name: "conductor/shipped",
      kind: "conductor",
      action: "shipped",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject() });
        const item = await route("alpha", "rgate");
        await engine.tick();
        const visit = (await items.get(item.id))!.flow!.visit!;
        const resolve = { type: "gate-resolved", authority: "worker", visit, operationId: "op-ship", decision: "approved", note: "Shipped" } as const;
        await engine.handle(item.id, resolve);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, resolve); } };
      },
    },
    {
      name: "conductor/escalated",
      kind: "conductor",
      action: "escalated",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
        const item = await route("alpha", "work");
        await engine.tick();
        await engine.handle(item.id, { ...await pendingOf(item.id), type: "stage-closed", runId: "R00000001", outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "todo" }], note: "Open task", at: initial });
        const fail = { ...await pendingOf(item.id), type: "exit-result", result: "fail", detail: "Checks failed" } as const;
        await engine.handle(item.id, fail);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, fail); } };
      },
    },
    {
      name: "conductor/returned-to-inbox",
      kind: "conductor",
      action: "returned-to-inbox",
      actor: "conductor",
      trigger: async () => {
        let project = makeProject();
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => project, start: async () => stageLaunch() });
        const item = await route("alpha", "work");
        await engine.tick();
        const edited = FlowSchema.parse({ version: 1, name: "Alpha", color: "#60a5fa", blocks: [intake, end], links: [link("in", "done")] });
        project = makeProject({ alpha: { flow: edited } });
        const remove = { type: "block-removed", block: "work" } as const;
        await engine.handle(item.id, remove);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, remove); } };
      },
    },
    {
      name: "team/finished",
      kind: "team",
      action: "finished",
      actor: "lead",
      hasRunId: true,
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
        const item = await route("alpha", "work");
        await engine.tick();
        const close = { ...await pendingOf(item.id), type: "stage-closed", runId: "R00000001", outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Closed", at: initial } as const;
        await engine.handle(item.id, close);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, close); } };
      },
    },
    {
      name: "decision/decided",
      kind: "decision",
      action: "decided",
      actor: "rule",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject() });
        const item = await route("alpha", "ask");
        await engine.tick();
        const visit = (await items.get(item.id))!.flow!.visit!;
        const decide = { type: "decision", visit, answer: "no", by: "rule", detail: "Matched UI" } as const;
        await engine.handle(item.id, decide);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, decide); } };
      },
    },
    {
      name: "decision/sent-to-you",
      kind: "decision",
      action: "sent-to-you",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject() });
        const item = await route("alpha", "ask");
        await engine.tick();
        const visit = (await items.get(item.id))!.flow!.visit!;
        const undecided = { type: "decision", visit, answer: null, by: "rule", detail: "Undecided" } as const;
        await engine.handle(item.id, undecided);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, undecided); } };
      },
    },
    {
      name: "command/started",
      kind: "command",
      action: "started",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => cmdLaunch() });
        const item = await route("alpha", "cmd");
        await engine.tick();
        return { itemId: item.id, replay: () => engine.tick() };
      },
    },
    {
      name: "command/finished",
      kind: "command",
      action: "finished",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => cmdLaunch() });
        const item = await route("alpha", "cmd");
        await engine.tick();
        const done = { ...await pendingOf(item.id), type: "command-result", exitCode: 0, timedOut: false, durationMs: 42 } as const;
        await engine.handle(item.id, done);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, done); } };
      },
    },
    {
      name: "command/timed-out",
      kind: "command",
      action: "timed-out",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => cmdLaunch() });
        const item = await route("alpha", "cmd");
        await engine.tick();
        const timedOut = { ...await pendingOf(item.id), type: "command-result", exitCode: null, timedOut: true, durationMs: 300_000 } as const;
        await engine.handle(item.id, timedOut);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, timedOut); } };
      },
    },
    {
      name: "command/warned",
      kind: "command",
      action: "warned",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => cmdLaunch() });
        const item = await route("alpha", "cmd");
        await engine.tick();
        const warned = { ...await pendingOf(item.id), type: "command-result", exitCode: 1, timedOut: false, durationMs: 55 } as const;
        await engine.handle(item.id, warned);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, warned); } };
      },
    },
  ];

  it.each(rows)("$name writes exactly one event with stated kind/action/actor/ids and ignores replays", async (row) => {
    const { itemId, replay } = await row.trigger();
    await replay();
    const matched = await eventsOf(itemId, row.kind, row.action);
    expect(matched).toHaveLength(1);
    expect(matched[0]).toMatchObject({
      kind: row.kind,
      action: row.action,
      actor: row.actor,
      itemId,
      projectId,
      ...(row.hasRunId ? { runId: "R00000001" } : {}),
    });
  });

  it("records one project- and item-scoped gate-waiting event when parking at a gate, and no approval", async () => {
    const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject() });
    const item = await route("alpha", "rgate");
    await engine.tick();
    const parked = (await items.get(item.id))!;
    expect(parked).toMatchObject({ status: "needs", flow: { block: "rgate", awaiting: { kind: "gate", code: "gate-waiting" } } });
    const all = (await log.list({ itemId: item.id, limit: 100 })).events;
    const waits = all.filter((e) => e.action === "gate-waiting");
    expect(waits).toHaveLength(1);
    // Exactly one wait, scoped to this project and item, at the current visit's clock.
    expect(waits[0]).toMatchObject({ kind: "conductor", actor: "conductor", projectId, itemId: item.id,
      at: parked.visits.at(-1)!.at, meta: "Alpha › Release gate", text: expect.stringContaining("waits at Release gate") });
    // Parking waits for the owner: nothing was approved or shipped by time.
    expect(all.some((e) => e.action === "gate-approved")).toBe(false);
    expect(all.some((e) => e.action === "shipped")).toBe(false);
  });

  describe.each(["finished", "escalated"] as const)("crash recovery for %s outbox replay", (action) => {
    it.each([false, true])("retains original timestamp and writes exactly one event (appended before crash: %s)", async (appendFirst) => {
      const item = await route("alpha", "work");
      let crashed = false;
      const faultyWriter: Pick<FactoryWriter, "recordOnce"> = {
        recordOnce: async (id, event, at) => {
          if (event.action === action && !crashed) {
            crashed = true;
            if (appendFirst) await writer.recordOnce(id, event, at);
            throw new Error("simulated crash during mirror");
          }
          return writer.recordOnce(id, event, at);
        },
      };
      const engine = createEngine({ items, state, writer: faultyWriter, clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
      await engine.tick();
      const close = { ...await pendingOf(item.id), type: "stage-closed", runId: "R00000001", outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "todo" }], note: "Open task", at: initial } as const;

      if (action === "finished") {
        await expect(engine.handle(item.id, close)).rejects.toThrow("simulated crash");
      } else {
        await engine.handle(item.id, close);
        const fail = { ...await pendingOf(item.id), type: "exit-result", result: "fail", detail: "Rework limit reached" } as const;
        await expect(engine.handle(item.id, fail)).rejects.toThrow("simulated crash");
      }

      // Advance clock and restart worker with fresh WorkItems.
      now = later;
      const restartedItems = new WorkItems(namespace, { stateRoot: root });
      const restarted = createEngine({ items: restartedItems, state, writer: new FactoryWriter(restartedItems, log, () => now), clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
      await restarted.recover();
      await restarted.tick();
      await restarted.handle(item.id, close);

      const kind = action === "finished" ? "team" : "conductor";
      const matched = await eventsOf(item.id, kind, action);
      expect(matched).toHaveLength(1);
      expect(matched[0]!.at).toBe(initial);
      expect((await restartedItems.pendingFlowEvents().next()).done).toBe(true);
    });
  });
});
