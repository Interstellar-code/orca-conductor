import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { decisionsOf } from "../src/shared/archive-detail";
import { createRun } from "../src/shared/collab";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { currentVisit } from "../src/shared/work-items";
import { workItemFile } from "../src/shared/paths";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { FlowSchema, type Flow } from "../src/shared/workstream-flow";
import * as atomicWrite from "../src/worker/atomic-write";
import type { OrcaAdapter, OrcaWorker } from "../src/worker/adapter";
import { createCommandResultFiles } from "../src/worker/command-result-file";
import { CommandResults } from "../src/worker/command-results";
import { CommandRefused, CommandRunner, type CommandContext } from "../src/worker/commands";
import { createEngine, createStageObserver, type EngineDeps, type EngineProject, type LaunchReceipt } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { factoryRoot } from "../src/worker/factory-root";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { Store } from "../src/worker/store";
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

function witnessedAdmission(journal: CommandResults, runner: CommandRunner, cwd: string): NonNullable<EngineDeps["commandAdmission"]> {
  return async ({ item, effect, project }, lease, admission) => {
    if (effect.type === "start-stage" || !item.projectId) throw new Error("Expected a command effect");
    const claim = { kind: "engine" as const, itemId: item.id, effectId: effect.id, visit: effect.visit };
    try { await journal.verifiedExecutions(lease); } catch { return null; }
    if (admission.state !== "waiting") {
      const handle = await journal.reconcileFlowReceipt(item.projectId, admission.invocationId, claim, lease);
      if (handle || admission.state === "reconcile") return handle ? { kind: "command", handle } : null;
    }
    const inline = effect.type === "run-command" && effect.source === "inline" ? effect : null;
    const commandId = inline ? `inline:${effect.id}` : "verify";
    const runId = effect.type === "evaluate-exit" ? effect.runId : currentVisit(item)?.runId;
    const context: CommandContext = { projectId: item.projectId, commandId, invocationId: admission.invocationId,
      trigger: effect.type === "run-command" ? "block" : "exit", actor: "conductor",
      resultPolicy: inline ? "exit-only" : "configured", ...(runId && { runId }) };
    try { await journal.prepareFlowDispatch(context, claim, cwd, lease, admission.state, !!inline); }
    catch (error) {
      if (error instanceof CommandRefused && error.code === "already-running") return null;
      throw error;
    }
    const scope = { path: cwd, projectRoot: project.root, context };
    const handle = await runner.startAdmittedFlow(inline ? { ...scope, oneOff: inline.line }
      : { ...scope, commandId, workstream: item.flow?.workstream ?? undefined }, {
      reserveTarget: target => journal.reserveTarget(context, target, lease),
      dispatch: () => journal.fenceFlowDispatch(context, claim, lease, admission.state === "fenced"
        ? { state: "fenced" } : { state: "waiting", persistFence: admission.persistFence }),
      authorized: () => true,
      accepted: handle => journal.acceptFlowReceipt(context, handle, lease),
    });
    return { kind: "command", handle };
  };
}

async function ledgerEngine() {
  const journal = new CommandResults(namespace, () => Date.parse(now), root, undefined, { bootstrap: async () => true });
  await journal.initialize();
  const runner = new CommandRunner({ runInTerminal: async () => "term-1", readTerminal: async () => [],
    terminalAlive: async () => true, closeTerminal: async () => {} }, () => Date.parse(now), journal);
  return createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(),
    start: async () => cmdLaunch(), commandAdmission: witnessedAdmission(journal, runner, root) });
}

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
  const engine = await ledgerEngine();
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

it("starts a named command once without an admission port and does not relaunch after restart", async () => {
  const item = await route("alpha", "cmd");
  const project = async () => makeProject();
  const start = vi.fn(async () => cmdLaunch());
  await createEngine({ items, state, writer, project, start, clock: () => now }).tick();
  expect((await items.routeSnapshot(item.id))?.launch?.admissionWait).toBeUndefined();
  expect(start).toHaveBeenCalledOnce();
  const restarted = new WorkItems(namespace, { stateRoot: root });
  await createEngine({ items: restarted, state, writer, project, start, clock: () => now }).tick();
  expect(start).toHaveBeenCalledOnce();
});

it("persists an unsent command wait with an admission port and resumes it after restart", async () => {
  const item = await route("alpha", "cmd");
  const project = async () => makeProject();
  const start = vi.fn(async () => cmdLaunch());
  const hold: NonNullable<EngineDeps["commandAdmission"]> = async () => null;
  await createEngine({ items, state, writer, project, start, clock: () => now, commandAdmission: hold }).tick();
  const wait = (await items.routeSnapshot(item.id))?.launch?.admissionWait;
  expect(wait).toMatchObject({ since: initial });
  const restarted = new WorkItems(namespace, { stateRoot: root });
  await createEngine({ items: restarted, state, writer, project, start, clock: () => now, commandAdmission: hold }).tick();
  expect((await restarted.routeSnapshot(item.id))?.launch?.admissionWait).toEqual(wait);
  expect(start).not.toHaveBeenCalled();
  const admission: NonNullable<EngineDeps["commandAdmission"]> = async (_request, _lease, entry) => {
    await entry.persistFence();
    const receipt = cmdLaunch() as Extract<LaunchReceipt, { kind: "command" }>;
    return { ...receipt, handle: { ...receipt.handle, context: { projectId, commandId: "verify", invocationId: entry.invocationId,
      actor: "conductor", trigger: "block", resultPolicy: "exit-only" } } };
  };
  now = later;
  await createEngine({ items: restarted, state, writer, project, start, clock: () => now, commandAdmission: admission }).tick();
  expect((await restarted.routeSnapshot(item.id))?.launch?.receipt?.kind).toBe("command");
  expect(start).not.toHaveBeenCalled();
});

it("preserves a durable unsent wait across pause and shifts only its elapsed stage budget", async () => {
  const item = await route("alpha", "cmd");
  const project = async () => makeProject();
  const start = vi.fn(async () => cmdLaunch());
  let ready = false;
  const admission = vi.fn<NonNullable<EngineDeps["commandAdmission"]>>(async (_request, _lease, entry) => {
    if (!ready || entry.state === "reconcile") return null;
    await entry.persistFence();
    const base = cmdLaunch() as Extract<LaunchReceipt, { kind: "command" }>;
    return { ...base, handle: { ...base.handle, context: { projectId, commandId: "verify", invocationId: entry.invocationId,
      actor: "conductor", trigger: "block", resultPolicy: "exit-only" } } };
  });
  await createEngine({ items, state, writer, project, start, clock: () => now, commandAdmission: admission }).tick();
  const initialSnapshot = await items.routeSnapshot(item.id);
  expect(initialSnapshot?.launch?.admissionWait?.since).toBe(initial);
  await state.setPaused(projectId, true, now);
  now = later;
  ready = true;
  const restarted = new WorkItems(namespace, { stateRoot: root });
  await createEngine({ items: restarted, state, writer, project, start, clock: () => now, commandAdmission: admission }).tick();
  expect(admission).toHaveBeenCalledTimes(1);
  expect((await restarted.routeSnapshot(item.id))?.launch?.admissionWait).toEqual(initialSnapshot?.launch?.admissionWait);
  await state.setPaused(projectId, false, now);
  await createEngine({ items: restarted, state, writer, project, start, clock: () => now, commandAdmission: admission }).tick();
  const settled = await restarted.routeSnapshot(item.id);
  expect(settled?.item.flow?.clockFrom).toBe(later);
  expect(settled?.launch?.receipt?.kind).toBe("command");
  expect(start).not.toHaveBeenCalled();
});

it("persists a fenced receipt without project config and settles it after a paused restart", async () => {
  const item = await route("alpha", "cmd");
  let available = true;
  const project = async () => available ? makeProject() : null;
  const start = vi.fn(async () => cmdLaunch());
  let receipt: Extract<LaunchReceipt, { kind: "command" }> | undefined;
  const admission: NonNullable<EngineDeps["commandAdmission"]> = async (_request, _lease, entry) => {
    if (entry.state === "reconcile") return receipt ?? null;
    if (entry.state === "waiting") {
      await entry.persistFence();
      const base = cmdLaunch() as Extract<LaunchReceipt, { kind: "command" }>;
      receipt = { ...base, handle: { ...base.handle, context: { projectId, commandId: "verify", invocationId: entry.invocationId,
        actor: "conductor", trigger: "block", resultPolicy: "exit-only" } } };
      throw new Error("Simulated crash after durable receipt");
    }
    throw new Error("Unexpected redispatch");
  };
  await expect(createEngine({ items, state, writer, project, start, clock: () => now, commandAdmission: admission }).tick()).rejects.toThrow();
  const fence = (await items.routeSnapshot(item.id))?.launch?.admissionFence;
  expect(fence).toMatchObject({ since: initial, admittedAt: initial });
  await state.setPaused(projectId, true, now);
  now = later;
  available = false;
  const restarted = new WorkItems(namespace, { stateRoot: root });
  const commandReconcile = vi.fn<NonNullable<EngineDeps["commandReconcile"]>>(async request =>
    request.invocationId === receipt?.handle.context?.invocationId ? receipt! : null);
  await createEngine({ items: restarted, state, writer, project, start, clock: () => now, commandAdmission: admission, commandReconcile }).tick();
  const retained = await restarted.routeSnapshot(item.id);
  expect(retained?.launch).toMatchObject({ receipt, admissionFence: fence });
  expect(retained?.item.flow?.pendingEffect?.started).not.toBe(true);
  available = true;
  const afterRestore = new WorkItems(namespace, { stateRoot: root });
  const lookup = vi.fn(async () => ({ status: "indeterminate" as const }));
  const noAdmission = vi.fn(async () => null);
  await createEngine({ items: afterRestore, state, writer, project, start, lookup, clock: () => now, commandAdmission: noAdmission, commandReconcile }).tick();
  expect(await afterRestore.routeSnapshot(item.id)).toMatchObject({ launch: { receipt, admissionFence: fence },
    item: { flow: { pendingEffect: { started: true } } } });
  expect(commandReconcile).toHaveBeenCalledOnce();
  expect(noAdmission).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it("reopens an exact WAIT before fencing the same invocation under the flow lease", async () => {
  const item = await route("alpha", "cmd");
  const currency = { bootstrap: async () => true };
  const journal = new CommandResults(namespace, () => Date.parse(now), root, undefined, currency);
  await journal.initialize();
  const project = async () => makeProject();
  const start = vi.fn(async () => cmdLaunch());
  const unavailable: NonNullable<EngineDeps["commandAdmission"]> = async () => null;
  await createEngine({ items, state, writer, project, start, clock: () => now, commandAdmission: unavailable }).tick();
  const waiting = (await items.routeSnapshot(item.id))?.launch?.admissionWait;
  expect(waiting).toMatchObject({ since: initial });
  expect(await journal.executions()).toEqual([]);
  const reopened = new WorkItems(namespace, { stateRoot: root });
  const reopenedJournal = new CommandResults(namespace, () => Date.parse(now), root, undefined, currency);
  const lookup = vi.fn();
  now = later;
  const commandAdmission: NonNullable<EngineDeps["commandAdmission"]> = async (request, lease, admission) => {
    const context: CommandContext = { projectId, commandId: "verify", invocationId: admission.invocationId,
      actor: "conductor", trigger: "block", resultPolicy: "exit-only" };
    if (admission.state === "reconcile") return null;
    await reopenedJournal.fenceFlowDispatch(context, {
      kind: "engine", itemId: request.item.id, effectId: request.effect.id, visit: request.effect.visit,
    }, lease, admission.state === "waiting" ? { state: "waiting", persistFence: admission.persistFence } : { state: "fenced" });
    return null; // Simulates stopping before handoff; DISPATCHING must not be sent again.
  };
  await createEngine({ items: reopened, state, writer, project, start, lookup, clock: () => now, commandAdmission }).tick();
  expect((await reopened.routeSnapshot(item.id))?.launch).toMatchObject({ admissionFence: waiting });
  expect(await reopenedJournal.executions()).toMatchObject([{ phase: "dispatching", context: { invocationId: waiting?.invocationId } }]);
  expect(start).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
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
  const reopenResults = () => new CommandResults(namespace, () => Date.parse(now), root, undefined, { bootstrap: async () => true });
  const aResults = reopenResults();
  await aResults.initialize();
  const aRunner = new CommandRunner(adapter, () => Date.parse(now), aResults);
  const start = vi.fn<NonNullable<EngineDeps["start"]>>(async () => stageLaunch());
  const driver = createEngine({ items, state, writer, project: async () => project, clock: () => now, start,
    commandAdmission: witnessedAdmission(aResults, aRunner, root) });
  const item = await route("restart", block.id);
  await driver.tick();
  if (trigger === "exit") {
    await driver.handle(item.id, { ...await pendingOf(item.id), type: "stage-closed", runId: "R00000001",
      outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Done", at: now });
    await driver.tick();
  }
  const receipt = (await items.routeSnapshot(item.id))?.launch?.receipt;
  if (receipt?.kind !== "command") throw new Error("Missing original command receipt.");
  const command = receipt.handle.context;
  if (!command) throw new Error("Missing original command context");
  expect(command).toMatchObject({ projectId, commandId: "verify", trigger, actor: "conductor" });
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
    expect(ack).toMatchObject({ itemId: item.id, projectId, invocationId: command.invocationId, commandId: "verify" });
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

for (const trigger of ["block", "inline", "exit"] as const) {
  const boundaries = ["external lock", "WAIT write", "prepare", "item fence", "dispatch", "stale identity", "host reply", "receipt", "receipt committed", "witness pending", "journal write", "journal committed", "witness committed"] as const;
  it.each(trigger === "exit" ? [...boundaries, "target" as const] : boundaries)(
    `${trigger} command: preserves durable identity at %s`, async boundary => {
      const stage = trigger === "exit" ? { ...work, exit: { by: "command", command: "verify" } }
        : trigger === "inline" ? cmdRun : { ...cmdRun, oneOff: undefined, command: "verify", onFail: "stop" };
      const flow = FlowSchema.parse({ version: 1, name: "Contention", color: "#123456", blocks: [intake, stage, gate, end],
        links: [link("in", stage.id), link(stage.id, gate.id), link(gate.id, end.id, "approved"), link(gate.id, stage.id, "changes")] });
      const project = makeProject({ contention: { flow } });
      const resultFile = boundary === "target";
      project.settings.commands = [{ id: "verify", name: "Verify", line: "exit 0", timeoutMinutes: 5, scope: null,
        ...(resultFile && { resultFile }) }];
      const runId = "R00000001";
      const worktree = join(root, "worktree");
      await mkdir(join(root, ".conductor"));
      await mkdir(worktree, { mode: 0o700 });
      await mkdir(namespace, { mode: 0o700 });
      await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: project.settings.commands }));
      const files = resultFile ? await createCommandResultFiles({ dir: namespace, runtime: { nodeExecutable: process.execPath, supportsEval: true },
        checkouts: async () => [root], verifyRun: async (context, path) => context.runId === runId && path === worktree }) : undefined;
      if (resultFile && !files) throw new Error("Pinned result-file capability unavailable on the test host.");
      const adapter = {
        runInTerminal: vi.fn(async () => "verify-terminal"),
        readTerminal: vi.fn(async (): Promise<string[]> => []),
        terminalAlive: async () => true,
        closeTerminal: async () => {},
      };
      const open = (admit: boolean | "hold" = true) => {
        const saved = new WorkItems(namespace, { stateRoot: root });
        const journal = new CommandResults(namespace, () => Date.parse(now), root, files, { bootstrap: async () => true });
        const runner = new CommandRunner(adapter, () => Date.parse(now), journal);
        const engine = createEngine({ items: saved, state: new FactoryState(root, namespace), writer: new FactoryWriter(saved, log, () => now),
          project: async () => project, clock: () => now,
          observe: createStageObserver({ runs: { allRuns: () => [], get: () => undefined, lead: () => undefined },
            terminalAlive: adapter.terminalAlive, commands: runner }),
          start: async ({ effect }) => {
            if (effect.type === "start-stage") return { ...stageLaunch(), workspacePath: worktree };
            throw new Error("Unfenced command launch");
          },
          commandAdmission: admit === "hold" ? async () => null : admit ? witnessedAdmission(journal, runner, worktree) : undefined,
        });
        return { saved, journal, engine };
      };
      const first = open("hold");
      await first.journal.initialize();
      const item = await route("contention", stage.id);
      const reachWait = async () => {
        await first.engine.tick();
        if (trigger === "exit") {
          await first.engine.handle(item.id, { ...await pendingOf(item.id), type: "stage-closed", runId,
            outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Done", at: now });
          await first.engine.tick();
        }
      };
      if (boundary === "WAIT write") {
        let failures = 0;
        const atomic = atomicWrite.writeAtomic;
        const write = vi.spyOn(atomicWrite, "writeAtomic").mockImplementation(async (...args) => {
          if (args[0] === workItemFile(namespace, item.id) && JSON.parse(String(args[1])).flowLaunch?.admissionWait) {
            failures++;
            throw new Error("WAIT write interrupted");
          }
          return atomic(...args);
        });
        try { await expect(reachWait()).rejects.toThrow("WAIT write interrupted"); }
        finally { write.mockRestore(); }
        expect(failures).toBe(1);
        const interrupted = (await first.saved.routeSnapshot(item.id))!;
        expect(interrupted.launch?.admissionWait).toBeUndefined();
        expect(interrupted.item.flow?.pendingEffect?.started).toBeFalsy();
        expect(await first.journal.verifiedExecutions()).toEqual([]);
        expect(adapter.runInTerminal).not.toHaveBeenCalled();
        const restarted = open();
        await restarted.engine.tick();
        const receipt = (await restarted.saved.routeSnapshot(item.id))!.launch?.receipt;
        expect(receipt?.kind).toBe("command");
        expect(adapter.runInTerminal).toHaveBeenCalledOnce();
        expect(await eventsOf(item.id, "command", "started")).toHaveLength(1);
        return;
      }
      await reachWait();
      const waiting = (await first.saved.routeSnapshot(item.id))!;
      const invocationId = waiting.launch!.admissionWait!.invocationId;
      const pending = await pendingOf(item.id);
      const attempting = open();
      const fault = new Error(`Fault at ${boundary}`);
      let hit = 0;
      const fail = () => { hit++; throw fault; };
      const atomic = atomicWrite.writeAtomic;
      const journalFile = join(namespace, "command-results.json");
      let journalDispatchWritten = false;
      const write = vi.spyOn(atomicWrite, "writeAtomic").mockImplementation(async (...args) => {
        const [path, body] = args;
        if (hit === 0 && boundary === "item fence" && path === workItemFile(namespace, item.id)
          && JSON.parse(String(body)).flowLaunch?.admissionFence?.invocationId === invocationId) return fail();
        const dispatchWrite = path === journalFile && JSON.parse(String(body)).active.some((row: { context: CommandContext; phase: string }) =>
          row.context.invocationId === invocationId && row.phase === "dispatching");
        if (dispatchWrite && hit === 0 && boundary === "journal write") return fail();
        if (dispatchWrite && hit === 0 && boundary === "journal committed") { await atomic(...args); return fail(); }
        if (dispatchWrite) journalDispatchWritten = true;
        if (hit === 0 && journalDispatchWritten && path.startsWith(join(root, "command-witness-"))
          && JSON.parse(String(body)).state === "committed") {
          if (boundary === "witness pending") return fail();
          if (boundary === "witness committed") { await atomic(...args); return fail(); }
        }
        return atomic(...args);
      });
      try {
        if (boundary === "external lock") {
          const lock = await acquireWorkLock(namespace, { stateRoot: root });
          try { await expect(attempting.engine.tick()).rejects.toBeInstanceOf(WorkLockBusyError); }
          finally { await lock.release(); }
        } else {
          if (boundary === "prepare") vi.spyOn(attempting.journal, "prepareFlowDispatch").mockImplementationOnce(async () => fail());
          if (boundary === "target") vi.spyOn(attempting.journal, "reserveTarget").mockImplementationOnce(async () => fail());
          if (boundary === "dispatch" || boundary === "stale identity") vi.spyOn(attempting.journal, "dispatch").mockImplementationOnce(async () => fail());
          if (boundary === "receipt") vi.spyOn(attempting.journal, "acceptFlowReceipt").mockImplementationOnce(async () => fail());
          if (boundary === "receipt committed") {
            const accept = attempting.journal.acceptFlowReceipt.bind(attempting.journal);
            vi.spyOn(attempting.journal, "acceptFlowReceipt").mockImplementationOnce(async (...args) => { await accept(...args); fail(); });
          }
          if (boundary === "host reply") adapter.runInTerminal.mockImplementationOnce(async () => fail());
          await expect(attempting.engine.tick()).rejects.toThrow(boundary === "target"
            ? "The command result file could not be prepared safely." : fault.message);
          expect(hit).toBe(1);
        }
      } finally { write.mockRestore(); }
      const durable = (await attempting.saved.routeSnapshot(item.id))!;
      const fenced = ["dispatch", "stale identity", "host reply", "receipt", "receipt committed", "witness pending", "journal write", "journal committed", "witness committed"].includes(boundary);
      expect(durable.launch).toMatchObject({ [fenced ? "admissionFence" : "admissionWait"]: { invocationId } });
      expect(durable.launch?.receipt).toBeUndefined();
      expect(await pendingOf(item.id)).toEqual(pending);
      expect(await eventsOf(item.id, "command", "started")).toEqual([]);
      expect(await eventsOf(item.id, "command", "finished")).toEqual([]);
      const calls = ["host reply", "receipt", "receipt committed"].includes(boundary) ? 1 : 0;
      expect(adapter.runInTerminal).toHaveBeenCalledTimes(calls);

      const restarted = open();
      if (["witness pending", "journal write", "journal committed"].includes(boundary)) {
        await expect(restarted.journal.verifiedExecutions()).rejects.toThrow(/unavailable/i);
        await restarted.engine.tick();
        expect(await restarted.saved.routeSnapshot(item.id)).toEqual(durable);
        expect(adapter.runInTerminal).not.toHaveBeenCalled();
        return;
      }
      const rows = await restarted.journal.verifiedExecutions();
      const held = (calls === 1 && boundary !== "receipt committed") || boundary === "witness committed";
      if (boundary === "receipt committed") expect(rows).toMatchObject([{ context: { invocationId }, phase: "accepted", handle: { context: { invocationId } } }]);
      else if (boundary === "external lock" || boundary === "prepare") expect(rows).toEqual([]);
      else expect(rows).toMatchObject([{ context: { invocationId }, phase: held ? "dispatching" : "prepared", dispatching: held }]);
      expect(await restarted.journal.lastResult(projectId, "verify")).toBeNull();
      if (held || boundary === "stale identity") {
        if (held) {
          for (let tick = 0; tick < 2; tick++) await expect(restarted.engine.tick()).rejects.toThrow("preparation could not be verified");
          expect(await restarted.saved.routeSnapshot(item.id)).toEqual(durable);
        } else {
          const flow = durable.item.flow!;
          await restarted.saved.setFlowState(item.id, { ...flow, pendingEffect: { ...flow.pendingEffect!, id: `${pending.effectId}-changed` } },
            durable.item.status, now, { expectedRevision: durable.revision });
          await restarted.engine.tick();
          expect(await restarted.journal.verifiedExecutions()).toEqual(rows);
        }
        expect(adapter.runInTerminal).toHaveBeenCalledTimes(calls);
        expect(await eventsOf(item.id, "conductor", "escalated")).toEqual([]);
        expect(await eventsOf(item.id, "command", "finished")).toEqual([]);
        expect(await restarted.journal.lastResult(projectId, "verify")).toBeNull();
        return;
      }
      await state.setPaused(projectId, true, now);
      await restarted.engine.recover();
      await restarted.engine.tick();
      expect(adapter.runInTerminal).toHaveBeenCalledTimes(calls);
      await state.setPaused(projectId, false, now);
      now = later;
      await restarted.engine.tick();
      const receipt = (await restarted.saved.routeSnapshot(item.id))?.launch?.receipt;
      if (receipt?.kind !== "command") throw new Error("Missing recovered command receipt.");
      expect(receipt.handle.context?.invocationId).toBe(invocationId);
      if (resultFile) {
        if (!receipt.handle.resultLocator) throw new Error("Missing configured result target.");
        await writeFile(join(worktree, ...receipt.handle.resultLocator.segments, "result.json"), '{"ok":true}');
      }
      adapter.readTerminal.mockResolvedValue([`[conductor:cmd:${receipt.handle.token}] exit 0`]);
      await restarted.engine.tick();
      expect(adapter.runInTerminal).toHaveBeenCalledOnce();
      expect(await eventsOf(item.id, "command", "started")).toHaveLength(1);
      expect(await eventsOf(item.id, "command", "finished")).toEqual([
        expect.objectContaining({ data: expect.objectContaining({ exitCode: 0, ...(resultFile && { fileVerdict: "pass" }) }) }),
      ]);
      expect(await eventsOf(item.id, "conductor", "escalated")).toEqual([]);
      expect(await restarted.saved.get(item.id)).toMatchObject({ flow: { block: gate.id, awaiting: { kind: "gate" } } });
    });
}

const verdictCases = [
  { name: "exit 0 with file failure", exitCode: 0, fileVerdict: "fail", script: `printf '{"ok":false}' > "$CONDUCTOR_RESULT_FILE"` },
  { name: "exit 7 with file pass", exitCode: 7, fileVerdict: "pass", script: `printf '{"ok":true}' > "$CONDUCTOR_RESULT_FILE"` },
  { name: "exit 0 with missing result", exitCode: 0, fileVerdict: "unclear" },
  { name: "exit 0 with unsafe result", exitCode: 0, fileVerdict: "unclear", script: `ln -s absent "$CONDUCTOR_RESULT_FILE"` },
  { name: "legacy exit 0", exitCode: 0 },
  { name: "legacy exit 7", exitCode: 7 },
] as const;

const verdictTests = (["block", "exit"] as const).flatMap(trigger => verdictCases.map(scenario => ({ trigger, scenario,
  label: trigger === "block" && "fileVerdict" in scenario ? "block (synthetic run binding)" : trigger, name: scenario.name })));
it.each([...verdictTests, { trigger: "runless" as const, label: "ordinary runless block", scenario: verdictCases[0], name: "refuses file mode without a run" }])(
  "$label command: $name", async ({ trigger, scenario }) => {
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

    const item = await route("verdicts", trigger === "exit" ? stage.id : check.id);
    const store = new Store(namespace);
    await store.load();
    const workspace = { id: "check-worktree", name: "Check", branch: "check", path: worktree, projectId, kind: "worktree", hostId: "local" } as const;
    const host: Pick<OrcaAdapter, "orca" | "listWorkspaces" | "focusedWorkspace"> = {
      orca: { host: { call: async () => ({ projects: [{ id: projectId, path: root, hostId: "local" }] }) } } as unknown as OrcaWorker,
      listWorkspaces: async () => [workspace], focusedWorkspace: async () => null,
    };
    if (fileVerdict && trigger !== "runless") {
      const leadAgentId = "lead-1";
      await store.setLead({ terminalId: leadAgentId, workspaceId: workspace.id, path: worktree, projectId,
        projectName: "Verdicts", source: { kind: "inline" }, team: team.team, mode: "team", locked: "team",
        roles: [], brief: null, agentSessionId: null, createdAt: initial, endedAt: null });
      await store.create(createRun({ id: runId, mode: "team", workspaceId: workspace.id, leadAgentId, title: "Verify", now: initial,
        factoryLink: { itemId: item.id, projectId, workstream: "verdicts", block: trigger === "exit" ? stage.id : check.id, reworkRound: 1 } }));
      await store.load();
      // Synthetic visit binding: routing a command block does not attach a run in production.
      if (trigger === "block") await items.attachRun(item.id, runId, now);
    }
    const files = fileVerdict && await createCommandResultFiles({ dir: namespace, runtime: { nodeExecutable: process.execPath, supportsEval: true },
      checkouts: async () => [root, worktree], async verifyRun(context, cwd) {
        const run = context.runId && store.get(context.runId);
        if (!run || run.id !== context.runId || run.projectId !== context.projectId) return false;
        const lead = store.lead(run.leadAgentId);
        if (lead?.path !== cwd || lead.projectId !== context.projectId) return false;
        const project = await factoryRoot(host, { workspacePath: cwd });
        if (!project.ok || project.projectId !== context.projectId) return false;
        const [workspace, ...duplicates] = (await host.listWorkspaces()).filter(row => row.id === run.workspaceId);
        return !duplicates.length && workspace?.kind === "worktree" && workspace.path === cwd
          && workspace.projectId === context.projectId && workspace.hostId === "local";
      } });
    if (fileVerdict && !files) throw new Error("Pinned result-file capability unavailable on the test host.");
    const results = new CommandResults(namespace, () => Date.parse(now), root, files, { bootstrap: async () => true });
    await results.initialize();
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
      start: async () => ({ ...stageLaunch(), workspacePath: worktree }),
      commandAdmission: witnessedAdmission(results, runner, worktree),
    });
    if (trigger === "runless") {
      expect(currentVisit((await items.get(item.id))!)?.runId).toBeNull();
      await expect(engine.tick()).rejects.toMatchObject({ code: "file-unavailable" });
      expect(adapter.runInTerminal).not.toHaveBeenCalled();
      expect(await eventsOf(item.id, "command", "finished")).toEqual([]);
      return;
    }
    await engine.tick();
    if (trigger === "exit") {
      await engine.handle(item.id, { ...await pendingOf(item.id), type: "stage-closed", runId,
        outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Done", at: now });
      await engine.tick();
    }
    expect(adapter.runInTerminal).toHaveBeenCalledTimes(1);
    const pending = await items.routeSnapshot(item.id);
    await writer.recordOnce(`manual:${trigger}:finished`, {
      kind: "command", action: "finished", actor: "user", projectId, runId, itemId: item.id,
      text: "Manual verify failed", data: { trigger: "manual", from: "runs", commandId: "verify", exitCode: 1,
        durationMs: 42, workstream: "verdicts", blockId: check.id },
    }, initial);
    await engine.tick();
    expect(await items.routeSnapshot(item.id)).toEqual(pending);
    expect(adapter.runInTerminal).toHaveBeenCalledTimes(1);
    expect(await eventsOf(item.id, "conductor", "escalated")).toEqual([]);
    expect((await eventsOf(item.id, "command", "finished")).map(({ data }) => data?.trigger)).toEqual(["manual"]);

    now = later;
    await engine.tick();

    const label = trigger === "block" ? check.title : "verify";
    const text = fileVerdict ? `${label} result file: ${expected} (exit ${exitCode})` : `${label} exited ${exitCode}`;
    const completed = (await eventsOf(item.id, "command", "finished")).filter(({ actor }) => actor === "conductor");
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({ text, data: { exitCode }, ...(trigger === "exit" && { runId }) });
    if (fileVerdict) expect(completed[0]?.data?.fileVerdict).toBe(fileVerdict);
    else expect(completed[0]?.data).not.toHaveProperty("fileVerdict");
    expect(decisionsOf(completed)).toEqual([{ at: later, text, result: expected, by: fileVerdict ? "result file" : "exit code" }]);

    const manual = { ...completed[0]!, id: "manual-result", at: new Date(Date.parse(later) + 1_000).toISOString(),
      text: "Manual command failed", data: { ...completed[0]!.data, trigger: "manual", exitCode: 1,
        workstream: "verdicts", blockId: check.id } };
    const eventLog = { list: async (...args: Parameters<typeof log.list>) => {
      const page = await log.list(...args);
      return { ...page, events: [manual, ...page.events] };
    } };
    const { workstreams: [projected] } = await readWorkstreams({ ok: true, root, projectId, projectName: "Verdicts" },
      { items: [(await items.get(item.id))!], runs: [], presets: [{ ...team, updatedAt: initial }], eventLog });
    expect(projected?.problems).toEqual([]);
    expect(projected?.blocks.find(({ id }) => id === check.id)?.last)
      .toEqual(trigger === "block" ? { ok: expected === "pass", text, at: later } : null);
  });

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
        const engine = await ledgerEngine();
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
        const engine = await ledgerEngine();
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
        const engine = await ledgerEngine();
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
        const engine = await ledgerEngine();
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
