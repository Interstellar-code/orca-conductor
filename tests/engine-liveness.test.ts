import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addTasks, createRun, endRun } from "../src/shared/collab";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { workLockDir } from "../src/shared/paths";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { FlowSchema } from "../src/shared/workstream-flow";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createBoardOwner } from "../src/worker/board-owner";
import { initCollaboration, startSweep } from "../src/worker/collab";
import { createEngine, createStageObserver } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { reconcileFlows } from "../src/worker/flow-sync";
import { engineProjects } from "../src/worker/main";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { gitWorktree } from "./fixtures/git-worktree";

const at = "2026-12-10T12:00:00.000Z";
const next = "2026-12-10T12:01:00.000Z";
const pos = { x: 0, y: 0 };
const flow = FlowSchema.parse({ version: 1, name: "Fixture", color: "#123456", blocks: [
  { ...pos, id: "in", kind: "start", title: "Intake", sub: "" },
  { ...pos, id: "build", kind: "team", title: "Build", team: "builder", skills: [], exit: { by: "checks" } },
  { ...pos, id: "release", kind: "gate", title: "Release", purpose: "release", who: "owner" },
  { ...pos, id: "done", kind: "end", title: "Done", sub: "" },
], links: [{ id: "start", from: "in", on: "next", to: "build" }, { id: "review", from: "build", on: "next", to: "release" },
  { id: "ship", from: "release", on: "approved", to: "done" }, { id: "again", from: "release", on: "changes", to: "build" }] });
let root: string;
let namespace: string;
let items: WorkItems;
let runs: Store;
let log: EventLog;
let now: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-engine-liveness-"));
  namespace = join(root, "state");
  items = new WorkItems(namespace);
  runs = new Store(namespace);
  await runs.load();
  log = new EventLog(namespace);
  now = at;
});
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });

function driver(store: Store, alive = true) {
  const start = vi.fn(async () => ({ kind: "stage" as const, workspacePath: root, leadId: "lead" }));
  const engine = createEngine({ items, state: new FactoryState(root, namespace), writer: new FactoryWriter(items, log, () => now), clock: () => now,
    project: async () => ({ root, settings: defaultFactorySettings(), flows: { delivery: { flow } } }), start,
    observe: createStageObserver({ runs: store, terminalAlive: async () => alive }),
  });
  return { engine, start };
}

async function route(workstream = "delivery") {
  const item = await items.create({ title: "Build something", kind: "feature", projectId: "repo", source: "manual" }, at);
  const receipt = await items.route(item.id, { origin: "intake", projectId: "repo", operationId: "input" }, at, () => ({
    outcome: { outcome: "routed", target: { workstream, block: "build" }, via: "rule", reason: "Build" }, stage: "build",
  }));
  await log.appendOnce(receipt.auditKey, receipt.event, receipt.at);
  await items.acknowledgeRoute(receipt);
  return item.id;
}

function linkedRun(itemId: string, id: string, stamp = at) {
  const fresh = createRun({ id, leadAgentId: "lead", workspaceId: "worktree", mode: "team", title: "Build",
    factoryLink: { itemId, workstream: "delivery", block: "build", projectId: "repo", reworkRound: 1 }, now: stamp });
  const built = addTasks({ ...fresh, factoryVisit: { blockId: "build", visitAt: at } }, [{ title: "Ship the change" }], "lead", stamp).run;
  built.tasks[0]!.state = "done";
  return built;
}

it("the observer and sweep emit one team closure for the final successor and link its current visit", async () => {
  const id = await route();
  const { engine } = driver(runs);
  await engine.tick();
  const predecessor = await runs.create(linkedRun(id, "R00000001"));
  now = next;
  await runs.mutate(predecessor.id, (run) => endRun(run, { endReason: "replaced", now }));
  await engine.tick();
  expect((await log.list({ itemId: id })).events.filter(({ action }) => action === "finished")).toEqual([]);
  const last = await runs.create(linkedRun(id, "R00000002", next));
  await runs.mutate(predecessor.id, (run) => ({ ...run, supersededBy: last.id }));
  let observed: Promise<void> | undefined;
  runs.onChange = (runId) => { if (runId && runs.get(runId)?.status === "closed") observed = engine.observeItem(id); };
  await runs.mutate(last.id, (run) => endRun(run, { endReason: "lead-closed", now, lead: { outcome: "done", note: "Verified" } }));
  await Promise.all([observed, engine.tick()]);
  await engine.tick();
  const events = (await log.list({ itemId: id })).events;
  expect(events.filter(({ action }) => action === "finished")).toEqual([expect.objectContaining({ runId: last.id, actor: "lead" })]);
  expect(await items.get(id)).toMatchObject({ status: "needs", visits: [expect.objectContaining({ runId: last.id }), expect.objectContaining({ stage: "release" })] });
});

it.each(["lead-closed", "lead-gone"] as const)("sends a %s stage back to its team while its work is uncommitted (#313)", async (endReason) => {
  const id = await route();
  const { engine, start } = driver(runs);
  await engine.tick();
  const tree = gitWorktree(join(root, "item"));
  const item = (await items.get(id))!;
  await items.setFlowState(id, { ...item.flow!, workspacePath: tree.path }, item.status, at);
  tree.write("fix.ts", "fixed");
  now = next;
  await runs.create(endRun(linkedRun(id, "R00000001"), { endReason, now }));
  await engine.tick();
  await engine.tick();
  expect(await items.get(id)).toMatchObject({ status: "working", flow: { block: "build",
    lastResult: { failure: expect.stringContaining("uncommitted changes: fix.ts") } } });
  expect(start).toHaveBeenCalledTimes(2);
  tree.commit("Fix");
  const current = (await items.get(id))!;
  await runs.create(endRun({ ...linkedRun(id, "R00000002", next), reworkRound: 2,
    factoryVisit: { blockId: "build", visitAt: current.visits.at(-1)!.at } }, { endReason: "lead-closed", now }));
  await engine.tick();
  await engine.tick();
  expect(await items.get(id)).toMatchObject({ status: "needs", flow: { block: "release" } });
});

it("never observes an exit or admits another stage after Stop parks a linked visit", async () => {
  const itemId = await route();
  const { engine, start } = driver(runs);
  await engine.tick();
  const run = { ...linkedRun(itemId, "R00000001"), leadCreatedAt: at };
  await runs.setLead({ terminalId: run.leadAgentId, workspaceId: run.workspaceId, path: root, projectId: "repo", projectName: "Fixture",
    source: { kind: "inline" }, team: PRESET_TEAMS[0]!.team, mode: null, locked: "team", brief: null, roles: [],
    agentSessionId: null, createdAt: at, endedAt: null, factory: { itemId, blockId: "build", briefDigest: "fixture", visitAt: at } });
  await runs.create(run);
  await engine.tick();
  let closure: Promise<void> | undefined;
  runs.onChange = (id) => { if (id === run.id && runs.get(id)?.status === "closed") closure = engine.observeItem(itemId); };
  const action = createBoardOwner({ store: runs, items, clock: () => next,
    workspaces: async () => [{ id: run.workspaceId, projectId: "repo", path: root, hostId: "local", kind: "worktree", name: "fixture", branch: "work" }],
    cleanup: { probe: async () => "gone", interrupt: async () => { throw new Error("Should not interrupt a gone endpoint"); },
      fenceAttached: async () => { throw new Error("Should not fence a gone endpoint"); } },
  });
  const prepared = await action.prepare({ runId: run.id });
  expect(await action.execute(prepared, { projectId: "repo", operationId: "stop-stage",
    principal: { type: "owner", via: "panel", osUser: "owner" } })).toMatchObject({ ok: true });
  await closure;
  await engine.tick();
  expect(start).toHaveBeenCalledTimes(1);
  expect((await items.get(itemId))?.flow).toMatchObject({ block: "build", takenOver: { reason: "stopped" } });
  expect((await log.list({ itemId })).events.map(({ action }) => action)).not.toContain("finished");
});

it("the observer picks up a stage that closes after the Escalate-after limit and moves the item on (#138)", async () => {
  const id = await route();
  const { engine } = driver(runs);
  await engine.tick();
  const run = await runs.create(linkedRun(id, "R00000001"));
  await engine.tick();
  const running = (await items.get(id))!;
  expect(running.flow?.awaiting?.runId).toBe(run.id);
  now = next;
  const reason = "Build has been open for more than 4 hours.";
  await items.setFlowState(id, { ...running.flow!, awaiting: { kind: "escalation", code: "stage-time", reason, at: next, runId: run.id } }, "escalated", next);
  await engine.tick();
  expect(await items.get(id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "stage-time" } } });
  await runs.mutate(run.id, (current) => endRun(current, { endReason: "lead-closed", now, lead: { outcome: "done", note: "Finished late" } }));
  await engine.tick();
  await engine.tick();
  const after = (await items.get(id))!;
  expect(after.status).not.toBe("escalated");
  expect(after.flow?.awaiting?.code).not.toBe("stage-time");
  const events = (await log.list({ itemId: id })).events;
  expect(events.filter(({ action }) => action === "finished")).toEqual([expect.objectContaining({ runId: run.id, meta: expect.stringContaining("after the Escalate-after limit") })]);
});

it("recovers a closure recorded while the worker was down without a second stage launch", async () => {
  const id = await route();
  await driver(runs).engine.tick();
  await runs.create(endRun(linkedRun(id, "R00000001"), { endReason: "lead-closed", now: next, lead: { outcome: "done", note: "Saved before restart" } }));
  runs = new Store(namespace);
  await runs.load();
  const recovered = driver(runs);
  await recovered.engine.recover();
  await recovered.engine.tick();
  await recovered.engine.tick();
  expect(recovered.start).not.toHaveBeenCalled();
  expect((await log.list({ itemId: id })).events.filter(({ action }) => action === "finished")).toEqual([expect.objectContaining({ runId: "R00000001", at: next })]);
});

it.each([false, true])("starts no further stage once stopped during a launch (stopped: %s)", async (stops) => {
  const ids = [await route(), await route()];
  const settings = { ...defaultFactorySettings(), capacity: { itemsInFlight: 2, perWorkstream: { delivery: 2 } } };
  const create = () => {
    const start = vi.fn(async () => {
      if (stops && start.mock.calls.length === 1) engine.stop();
      return { kind: "stage" as const, workspacePath: root, leadId: "lead" };
    });
    const engine = createEngine({ items, state: new FactoryState(root, namespace), writer: new FactoryWriter(items, log, () => now), clock: () => now,
      project: async () => ({ root, settings, flows: { delivery: { flow } } }), start });
    return { engine, start };
  };
  const first = create();
  await first.engine.tick();
  expect(first.start).toHaveBeenCalledTimes(stops ? 1 : 2);
  const started = async () => (await Promise.all(ids.map((id) => items.get(id)))).filter((item) => item?.flow?.pendingEffect?.started).length;
  expect(await started()).toBe(stops ? 1 : 2);
  await first.engine.tick();
  expect(first.start).toHaveBeenCalledTimes(stops ? 1 : 2);
  // The next start picks up what was left.
  await create().engine.tick();
  expect(await started()).toBe(2);
});

it("escalates a lost lead that never kicked off without writing a closure", async () => {
  const id = await route();
  const { engine } = driver(runs, false);
  await engine.tick();
  await engine.tick();
  expect(await items.get(id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "lead-never-started" } } });
  const events = (await log.list({ itemId: id })).events;
  expect(events.filter(({ action }) => action === "escalated")).toHaveLength(1);
  expect(events.some(({ action }) => action === "finished")).toBe(false);
});

it("runs registered engine and liveness work on the existing sweep interval only", async () => {
  vi.useFakeTimers();
  const timer = vi.spyOn(globalThis, "setInterval");
  const adapter = { isIdle: () => false, orca: { log() {} } } as unknown as OrcaAdapter;
  initCollaboration(adapter, runs, async (lead) => ({ team: lead.team, source: "Test" }));
  const { engine } = driver(runs);
  const liveness = vi.fn();
  engine.onTick("liveness", liveness);
  const stop = startSweep(async () => { await engine.tick(); });
  try {
    expect(timer).toHaveBeenCalledTimes(1);
    expect(timer.mock.calls[0]?.[1]).toBe(30_000);
    // Use the actual registered tick body to await its filesystem work without advancing fake I/O timers.
    await timer.mock.calls[0]![0]();
    expect(liveness).toHaveBeenCalledTimes(1);
  } finally { stop(); }
});

it.each([0, 1])("evaluates the closed stage's actual exit command (exit %i) and records its duration", async (exitCode) => {
  const id = await route();
  const withCommand = { ...flow, blocks: flow.blocks.map((block) => block.kind === "team"
    ? { ...block, exit: { by: "command" as const, command: "verify" } } : block) };
  const start = vi.fn(async ({ effect }: { effect: { type: string } }) =>
    effect.type === "start-stage" ? { kind: "stage" as const, workspacePath: root, leadId: "lead" }
      : { kind: "command" as const, handle: { terminalId: "terminal", token: "token", line: "verify", startedAt: Date.parse(at), timeoutMinutes: 1 } });
  const engine = createEngine({ items, state: new FactoryState(root, namespace), writer: new FactoryWriter(items, log, () => now), clock: () => now,
    project: async () => ({ root, settings: defaultFactorySettings(), flows: { delivery: { flow: withCommand } } }), start,
    observe: createStageObserver({ runs, terminalAlive: async () => true, commands: { poll: async () => ({ exitCode, timedOut: false, durationMs: 42 }) } }),
  });
  await engine.tick();
  await runs.create(endRun(linkedRun(id, "R00000001"), { endReason: "lead-closed", now: next, lead: { outcome: "done", note: "Ready to check" } }));
  await engine.tick();
  await engine.tick();
  expect(start.mock.calls[1]?.[0].effect).toMatchObject({ type: "evaluate-exit", how: "command", runId: "R00000001" });
  expect((await log.list({ itemId: id })).events.filter(({ kind }) => kind === "command")).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: "started", data: expect.objectContaining({ command: "verify" }) }),
    expect.objectContaining({ action: "finished", data: expect.objectContaining({ command: "verify", exitCode, durationMs: 42 }) }),
  ]));
  expect(await items.get(id)).toMatchObject({ flow: { block: exitCode === 0 ? "release" : "build", tries: { "delivery/build": exitCode === 0 ? 1 : 2 } } });
});

it("reconciles a removed block under the sweep lock before reserving its pending stage", async () => {
  const id = await route();
  const state = new FactoryState(root, namespace);
  const writer = new FactoryWriter(items, log, () => now);
  const original = { root, settings: defaultFactorySettings(), flows: { delivery: { flow } } };
  await createEngine({ items, state, writer, project: async () => original, clock: () => now }).tick();
  expect(await items.get(id)).toMatchObject({ flow: { pendingEffect: { type: "start-stage" } } });

  const edited = { ...flow, blocks: flow.blocks.filter((block) => block.id !== "build"),
    links: [{ id: "skip-build", from: "in", to: "release", on: "next" as const }, { id: "ship", from: "release", to: "done", on: "approved" as const }] };
  const load = async () => ({ ...original, flows: { delivery: { flow: edited } } });
  const start = vi.fn(async () => ({ kind: "stage" as const, leadId: "obsolete-lead", workspacePath: root }));
  const engine = createEngine({ items, state, writer, project: load, clock: () => now, start, prepareReconcile: async (projectId) => async (save) => {
    await reconcileFlows(projectId, save, { items, state, clock: () => now, load });
    return load();
  } });
  await engine.tick();
  expect(start).not.toHaveBeenCalled();
  expect(await items.get(id)).toMatchObject({ status: "open", flow: null, visits: [expect.objectContaining({ stage: "build", leftAt: at })] });
  expect((await log.list({ itemId: id })).events.filter(({ action }) => action === "returned-to-inbox")).toHaveLength(1);
});

it.each(["malformed", "semantic"])("reads metadata before locking and defers new work until a %s edit is repaired", async (edit) => {
  const id = await route();
  const dir = join(root, ".conductor", "workstreams");
  await mkdir(dir, { recursive: true });
  const path = join(dir, "delivery.flow.json");
  const queuedPath = join(dir, "queued.flow.json");
  const preset = PRESET_TEAMS[0];
  const current = { ...flow, blocks: flow.blocks.map((block) => block.kind === "team"
    ? { ...block, team: preset.id, exit: { by: "command", command: "verify" } } : block) };
  await writeFile(path, JSON.stringify(current));
  await writeFile(queuedPath, JSON.stringify(current));
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({
    version: 1, commands: [{ id: "verify", name: "Verify", line: "true", timeoutMinutes: 1 }],
  }));
  const locked = () => existsSync(workLockDir(namespace));
  const calls: [string, boolean][] = [];
  const adapter = { orca: {
    host: { call: async () => { calls.push(["project", locked()]); return { projects: [{ id: "repo", root, path: root, hostId: "local" }] }; } },
    storage: { get: async () => { calls.push(["presets", locked()]); return [preset]; } },
  } } as unknown as OrcaAdapter;
  const state = new FactoryState(root, namespace);
  const start = vi.fn(async ({ effect }: { effect: { type: string } }) => {
    calls.push([effect.type, locked()]);
    return effect.type === "start-stage" ? { kind: "stage" as const, leadId: "lead", workspacePath: root }
      : { kind: "command" as const, handle: { terminalId: "terminal", token: "token", line: "true", startedAt: Date.parse(at), timeoutMinutes: 1 } };
  });
  const observe = createStageObserver({ runs, terminalAlive: async () => true });
  const engine = createEngine({ items, state, writer: new FactoryWriter(items, log, () => now), clock: () => now,
    ...engineProjects(adapter, items, state, () => now), start,
    observe: (...args) => { calls.push(["observe", locked()]); return observe(...args); },
  });
  await engine.tick();
  expect(start).toHaveBeenCalledTimes(1);
  const queuedId = await route("queued");
  await runs.create(endRun(linkedRun(id, "R00000001"), { endReason: "lead-closed", now: next }));
  const underFlowLock = items.withFlowLock.bind(items);
  let edited = false;
  const hook = vi.spyOn(items, "withFlowLock").mockImplementation((take) => underFlowLock(async (save) => {
    if (!edited) {
      expect(locked()).toBe(true);
      expect(calls.slice(-2)).toEqual([["project", false], ["presets", false]]);
      await writeFile(path, edit === "malformed" ? "{" : JSON.stringify({ ...current,
        blocks: current.blocks.map((block) => block.kind === "team" ? { ...block, exit: { by: "command", command: "missing" } } : block) }));
      await writeFile(queuedPath, "{");
      edited = true;
    }
    return take(save);
  }));
  await engine.tick();
  hook.mockRestore();
  expect(start).toHaveBeenCalledTimes(1);
  expect(await items.get(id)).toMatchObject({ flow: { pendingEffect: { type: "evaluate-exit", how: "command" } } });
  expect((await log.list({ itemId: id })).events.filter(({ action }) => action === "finished")).toHaveLength(1);
  expect(await items.get(queuedId)).toMatchObject({ status: "escalated", flow: { pendingEffect: null,
    awaiting: { code: "flow-problems", reason: expect.stringMatching(/JSON/i) } } });
  await writeFile(path, JSON.stringify(current));
  await engine.tick();
  expect(start.mock.calls.map(([{ effect }]) => effect.type)).toEqual(["start-stage", "evaluate-exit"]);
  expect(calls).toContainEqual(["observe", false]);
  expect(calls.filter(([, inside]) => inside)).toEqual([]);
});

it("runs the tick hooks, and still blocks starts, when factory-state.json is unreadable", async () => {
  const id = await route();
  const { engine, start } = driver(runs);
  const hook = vi.fn(async () => {});
  engine.onTick("liveness", hook);
  await writeFile(join(root, "factory-state.json"), "{ not json");
  await expect(engine.tick()).rejects.toThrow("Factory state is unreadable");
  expect(hook).toHaveBeenCalledTimes(1);
  expect(start).not.toHaveBeenCalled();
  expect((await items.get(id))?.flow).toBeNull();
});

it("runs the tick hooks when recovery fails and reports both failures", async () => {
  const { engine } = driver(runs);
  const hook = vi.fn(async () => { throw new Error("hook failed"); });
  engine.onTick("liveness", hook);
  vi.spyOn(items, "replayFlowEvents").mockRejectedValue(new Error("audit unreadable"));
  const failure = await engine.tick().catch((error: unknown) => error);
  expect(hook).toHaveBeenCalledTimes(1);
  expect(failure).toBeInstanceOf(AggregateError);
  expect((failure as AggregateError).errors.map(String)).toEqual(["Error: audit unreadable", "Error: hook failed"]);
});
