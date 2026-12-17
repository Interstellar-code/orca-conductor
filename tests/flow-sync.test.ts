import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FlowSchema, type Flow } from "../src/shared/workstream-flow";
import { createEngine, type EngineProject, type LaunchReceipt } from "../src/worker/engine";
import { createCapacityAdmission } from "../src/worker/capacity";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createFlowSync, reconcileFlows } from "../src/worker/flow-sync";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { acquireWorkLock, WorkLockBusyError } from "../src/worker/work-lock";

const initial = "2026-11-30T23:59:00.000Z";
const later = "2026-12-01T00:01:00.000Z";
const point = { x: 0, y: 0 };

const intake = { ...point, id: "in", kind: "start", title: "Intake", sub: "" };
const triage = { ...point, id: "tri", kind: "team", title: "Triage", team: "bug-triage", skills: [], exit: { by: "checks" }, reworkMax: 2 };
const fix = { ...point, id: "fix", kind: "team", title: "Fix", team: "bug-fix", skills: [], exit: { by: "checks" }, reworkMax: 2 };
const qa = { ...point, id: "qa", kind: "team", title: "QA", team: "qa-live", skills: [], exit: { by: "checks" }, reworkMax: 2 };
const end = { ...point, id: "done", kind: "end", title: "Shipped", sub: "" };
const link = (from: string, to: string, on: "next" | "yes" | "no" = "next") => ({ id: `${from}-${to}`, from, to, on });

const alphaFlow: Flow = FlowSchema.parse({
  version: 1,
  name: "Alpha",
  color: "#60a5fa",
  blocks: [intake, triage, fix, qa, end],
  links: [link("in", "tri"), link("tri", "fix"), link("fix", "qa"), link("qa", "done")],
});

const betaFlow: Flow = FlowSchema.parse({
  version: 1,
  name: "Beta",
  color: "#f472b6",
  blocks: [intake, fix, end],
  links: [link("in", "fix"), link("fix", "done")],
});

let root: string;
let namespace: string;
let items: WorkItems;
let state: FactoryState;
let log: EventLog;
let writer: FactoryWriter;
let now: string;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-flow-sync-"));
  namespace = join(root, "conductor");
  items = new WorkItems(namespace, { stateRoot: root });
  state = new FactoryState(root, namespace);
  log = new EventLog(namespace, { stateRoot: root });
  now = initial;
  writer = new FactoryWriter(items, log, () => now);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function route(projectId: string, workstream: string, title: string, block: string | null = null) {
  const item = await items.create({ title, kind: "bug", source: "manual", projectId }, now);
  const operationId = `route-${item.id}`;
  const stage = block ?? "in";
  const receipt = await items.route(item.id, { origin: "intake", operationId, projectId }, now, () => ({
    outcome: { outcome: "routed", target: { workstream, block }, via: "rule", reason: "Matched" },
    stage,
  }));
  await writer.recordOnce(receipt.auditKey, receipt.event, receipt.at);
  await items.acknowledgeRoute(receipt);
  return item;
}

function launched(runId: string, workspacePath = "/worktrees/item"): LaunchReceipt {
  return { kind: "stage", leadId: `lead-${runId}`, workspacePath, runId };
}

describe("flow-sync reconciliation", () => {
  it.each([false, true])("periodic removal keeps worktrees and runs (takenOver=%s) and leaves unchanged blocks alone", async (takenOver) => {
    const projectId = "proj-a";
    let currentFlows: EngineProject = {
      root,
      settings: defaultFactorySettings(),
      flows: { alpha: { flow: alphaFlow }, beta: { flow: betaFlow } },
    };
    const sync = createFlowSync({ items, state, clock: () => now, load: async () => currentFlows });
    const engine = createEngine({
      items, state, writer, clock: () => now,
      project: async () => currentFlows,
      prepareReconcile: async (id) => async (save) => ({ ...currentFlows, flows: (await sync.reconcileFlows(id, save)).flows }),
      start: async ({ item }) => launched(item.title === "On removed" ? "R00000001" : "R00000002", `/worktrees/${item.id}`),
    });

    const onRemoved = await route(projectId, "alpha", "On removed", "fix");
    const onUnchanged = await route(projectId, "beta", "On unchanged", "fix");
    await engine.tick();

    expect(await items.get(onRemoved.id)).toMatchObject({ status: "working", flow: { workstream: "alpha", block: "fix" }, workspacePath: `/worktrees/${onRemoved.id}` });
    expect(await items.get(onUnchanged.id)).toMatchObject({ status: "working", flow: { workstream: "beta", block: "fix" } });

    if (takenOver) {
      const flow = (await items.get(onRemoved.id))!.flow!;
      await items.setFlowState(onRemoved.id, { ...flow, takenOver: { at: now, worktreePath: `/worktrees/${onRemoved.id}` } }, "needs", now);
    }

    // Remove `fix` from alpha; beta is unchanged.
    const alphaWithoutFix = FlowSchema.parse({
      version: 1,
      name: "Alpha",
      color: "#60a5fa",
      blocks: [intake, triage, qa, end],
      links: [link("in", "tri"), link("tri", "qa"), link("qa", "done")],
    });
    currentFlows = {
      root,
      settings: defaultFactorySettings(),
      flows: { alpha: { flow: alphaWithoutFix }, beta: { flow: betaFlow } },
    };
    now = later;

    if (!takenOver) {
      // The caller already owns work.lock; reconciliation must not reacquire it.
      const result = await items.withFlowLock(async (save) => {
        await expect(acquireWorkLock(namespace, { stateRoot: root, sleep: async () => {} })).rejects.toBeInstanceOf(WorkLockBusyError);
        return sync.reconcileFlows(projectId, save);
      });
      expect(result.returned).toEqual([onRemoved.id]);
      expect(result.resumed).toEqual([]);
    }
    await engine.tick();
    await engine.tick();

    const returned = (await items.get(onRemoved.id))!;
    expect(returned.status).toBe("open");
    expect(returned.flow).toBeNull();
    expect(returned.workspacePath).toBe(`/worktrees/${onRemoved.id}`);
    expect(returned.visits.at(-1)).toMatchObject({
      workstream: "alpha",
      stage: "fix",
      runId: "R00000001",
      leftAt: later,
      note: expect.stringContaining("fix"),
    });

    // Unchanged block in beta remains untouched.
    expect(await items.get(onUnchanged.id)).toMatchObject({ status: "working", flow: { workstream: "beta", block: "fix" } });

    // Exactly one returned-to-inbox event emitted.
    const events = (await log.list({ itemId: onRemoved.id })).events.filter((e) => e.action === "returned-to-inbox");
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ kind: "conductor", action: "returned-to-inbox", actor: "conductor", itemId: onRemoved.id, projectId });
  });

  it("re-evaluates flow-problems per flow: clean save resumes its eligible item while another invalid flow stays escalated", async () => {
    const projectId = "proj-a";
    let currentFlows: EngineProject = {
      root,
      settings: defaultFactorySettings(),
      flows: {
        alpha: { flow: alphaFlow, problems: [{ blockId: "tri", code: "PICK_TEAM", text: "Triage: pick a team" }] },
        beta: { error: "Invalid beta workstream JSON" },
      },
    };
    const engine = createEngine({
      items, state, writer, clock: () => now,
      project: async () => currentFlows,
      start: async () => launched("R00000010"),
    });

    const alphaItem = await route(projectId, "alpha", "Alpha item", "tri");
    const betaItem = await route(projectId, "beta", "Beta item", "fix");
    await engine.tick();

    expect(await items.get(alphaItem.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "flow-problems" }, tries: {} } });
    expect(await items.get(betaItem.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "flow-problems" }, tries: {} } });

    // Fix alpha only; beta remains invalid.
    currentFlows = {
      root,
      settings: defaultFactorySettings(),
      flows: {
        alpha: { flow: alphaFlow, problems: [] },
        beta: { error: "Invalid beta workstream JSON" },
      },
    };
    now = later;

    const sync = createFlowSync({ items, state, clock: () => now, load: async () => currentFlows });
    const result = await items.withFlowLock((save) => sync.reconcileFlows(projectId, save));
    await items.replayFlowEvents((id, event, at) => writer.recordOnce(id, event, at));

    expect(result.resumed).toEqual([alphaItem.id]);
    expect(result.parked).toEqual([betaItem.id]);
    expect(result.problems).toEqual([{ flowId: "beta", error: "Invalid beta workstream JSON" }]);

    // Alpha resumed cleanly with original entry visit preserved and round 1 (not double-counted).
    const resumedAlpha = (await items.get(alphaItem.id))!;
    expect(resumedAlpha.status).toBe("working");
    expect(resumedAlpha.flow?.block).toBe("tri");
    expect(resumedAlpha.flow?.tries).toEqual({ "alpha/tri": 1 });
    expect(resumedAlpha.flow?.pendingEffect).toMatchObject({ type: "start-stage", workstream: "alpha", block: "tri", round: 1 });
    expect(resumedAlpha.visits).toHaveLength(1);

    // Beta remains escalated.
    expect(await items.get(betaItem.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "flow-problems" } } });

    // Running reconcile again does not relaunch or duplicate anything.
    const second = await items.withFlowLock((save) => sync.reconcileFlows(projectId, save));
    expect(second.resumed).toEqual([]);
    expect(second.parked).toEqual([betaItem.id]);
  });

  it("keeps the last valid flow in memory and reports problems when a new flow file is invalid", async () => {
    const projectId = "proj-a";
    let currentFlows: EngineProject = {
      root,
      settings: defaultFactorySettings(),
      flows: { alpha: { flow: alphaFlow } },
    };
    const engine = createEngine({
      items, state, writer, clock: () => now,
      project: async () => currentFlows,
      start: async () => launched("R00000020"),
    });
    const item = await route(projectId, "alpha", "In flight", "fix");
    await engine.tick();

    const sync = createFlowSync({ items, state, clock: () => now, load: async () => currentFlows });
    const first = await items.withFlowLock((save) => sync.reconcileFlows(projectId, save));
    expect(first.problems).toEqual([]);
    expect(sync.lastValidFlow(projectId, "alpha")?.flow.name).toBe("Alpha");

    // Corrupt alpha's file on disk.
    currentFlows = {
      root,
      settings: defaultFactorySettings(),
      flows: { alpha: { error: "Unexpected token in alpha.flow.json" } },
    };
    now = later;
    const second = await items.withFlowLock((save) => sync.reconcileFlows(projectId, save));
    expect(second.problems).toEqual([{ flowId: "alpha", error: "Unexpected token in alpha.flow.json" }]);
    expect(second.returned).toEqual([]);
    expect(sync.lastValidFlow(projectId, "alpha")?.flow.name).toBe("Alpha");
    expect(second.flows.alpha).toMatchObject({ flow: { name: "Alpha" } });
    // Item remains in flight, not falsely returned to Inbox.
    expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { workstream: "alpha", block: "fix" } });

    // A semantic-invalid graph also retains the last clean flow in memory, reports its problems,
    // and is NOT used to resume a flow-problems escalation on the broken block.
    const brokenAlpha: Flow = FlowSchema.parse({ ...alphaFlow, name: "Alpha Broken" });
    currentFlows = {
      root,
      settings: defaultFactorySettings(),
      flows: { alpha: { flow: brokenAlpha, problems: [{ blockId: "tri", code: "PICK_TEAM", text: "Triage: pick a team" }] } },
    };
    const escalated = await route(projectId, "alpha", "Broken triage", "tri");
    await items.setFlowState(item.id, { ...(await items.get(item.id))!.flow!, takenOver: { at: now, worktreePath: null } }, "open", now);
    await engine.tick();
    expect(await items.get(escalated.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "flow-problems" } } });
    const third = await items.withFlowLock((save) => sync.reconcileFlows(projectId, save));
    expect(third.problems).toEqual([{ flowId: "alpha", error: "Triage: pick a team" }]);
    expect(sync.lastValidFlow(projectId, "alpha")?.flow.name).toBe("Alpha");
    expect(third.flows.alpha).toMatchObject({ flow: { name: "Alpha" } });
    // Raw current catalog blocks recovery on the broken block even though the item carries a persisted recovery.
    expect(third.resumed).toEqual([]);
    expect(third.parked).toEqual([escalated.id]);
  });
  it("leaves unrelated decision escalations and legacy flow-problems records parked, and respects Pause", async () => {
    const projectId = "proj-a";
    const settings = defaultFactorySettings();
    settings.decisions.route = { fallback: "escalate" };
    const decisionFlow = FlowSchema.parse({
      version: 1,
      name: "Decide",
      color: "#123456",
      blocks: [
        intake,
        { ...point, id: "ask", kind: "decision", title: "Ask", question: "Proceed?", point: "route", by: "rules-then-jev" },
        end,
        { ...point, id: "no-end", kind: "end", title: "Stopped", sub: "" },
      ],
      links: [link("in", "ask"), link("ask", "done", "yes"), link("ask", "no-end", "no")],
    });
    const project: EngineProject = { root, settings, flows: { decide: { flow: decisionFlow }, alpha: { flow: alphaFlow } } };
    const engine = createEngine({ items, state, writer, clock: () => now, project: async () => project });

    // 1. Decision fallback "escalate" writes flow-problems WITHOUT recovery -> must stay parked.
    const decItem = await route(projectId, "decide", "Decision escalate");
    await engine.tick();
    const atAsk = (await items.get(decItem.id))!;
    await engine.handle(decItem.id, { type: "decision", visit: atAsk.flow!.visit!, answer: null, by: "fallback", detail: "Undecided" });
    expect(await items.get(decItem.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "flow-problems" } } });

    // 2. Recoverable flow-problems item while paused -> must stay parked until unpaused.
    const brokenProject: EngineProject = {
      root,
      settings: defaultFactorySettings(),
      flows: { alpha: { flow: alphaFlow, problems: [{ blockId: "tri", code: "PICK_TEAM", text: "Triage: pick a team" }] } },
    };
    const brokenEngine = createEngine({ items, state, writer, clock: () => now, project: async () => brokenProject });
    const pausedItem = await route(projectId, "alpha", "Paused recoverable", "tri");
    await brokenEngine.tick();
    expect(await items.get(pausedItem.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "flow-problems" } } });

    await state.setPaused(projectId, true, later);
    now = later;
    const sync = createFlowSync({ items, state, clock: () => now, load: async () => project });
    const whilePaused = await items.withFlowLock((save) => sync.reconcileFlows(projectId, save));
    expect(whilePaused.resumed).toEqual([]);
    expect(whilePaused.parked).toEqual(expect.arrayContaining([decItem.id, pausedItem.id]));

    // Unpause -> only the recoverable item resumes; decision escalation stays parked.
    await state.setPaused(projectId, false, later);
    const afterResume = await items.withFlowLock((save) => sync.reconcileFlows(projectId, save));
    expect(afterResume.resumed).toEqual([pausedItem.id]);
    expect(afterResume.parked).toEqual([decItem.id]);
    expect(await items.get(decItem.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "flow-problems" } } });
  });

  it("handles concurrent tick and save without duplicate transitions or events and enforces project isolation", async () => {
    const projA = "proj-a";
    const projB = "proj-b";
    let flowsA: EngineProject = { root, settings: defaultFactorySettings(), flows: { alpha: { flow: alphaFlow } } };
    const flowsB: EngineProject = { root, settings: defaultFactorySettings(), flows: { alpha: { flow: alphaFlow } } };

    const engine = createEngine({
      items, state, writer, clock: () => now,
      project: async (id) => (id === projA ? flowsA : flowsB),
      start: async ({ item }) => launched(item.projectId === projA ? "R00000031" : "R00000032"),
    });

    const itemA = await route(projA, "alpha", "Project A item", "fix");
    const itemB = await route(projB, "alpha", "Project B item", "fix");
    await engine.tick();

    // Remove `fix` in Project A ONLY; Project B still has `fix`.
    const alphaWithoutFix = FlowSchema.parse({
      version: 1,
      name: "Alpha",
      color: "#60a5fa",
      blocks: [intake, triage, qa, end],
      links: [link("in", "tri"), link("tri", "qa"), link("qa", "done")],
    });
    flowsA = { root, settings: defaultFactorySettings(), flows: { alpha: { flow: alphaWithoutFix } } };
    now = later;

    // Run save-triggered reconcile and tick-triggered reconcile concurrently via withFlowLock.
    const load = async (id: string) => (id === projA ? flowsA : flowsB);
    const [first, second] = await Promise.all([
      items.withFlowLock((save) => reconcileFlows(projA, save, { items, state, clock: () => now, load })),
      items.withFlowLock((save) => reconcileFlows(projA, save, { items, state, clock: () => now, load })),
    ]);
    await items.replayFlowEvents((id, event, at) => writer.recordOnce(id, event, at));

    // Exactly one of the two concurrent calls performs the transition.
    expect([...first.returned, ...second.returned]).toEqual([itemA.id]);
    expect((await log.list({ itemId: itemA.id })).events.filter((e) => e.action === "returned-to-inbox")).toHaveLength(1);

    // Project B item with identical flow/block ID is completely untouched.
    expect(await items.get(itemB.id)).toMatchObject({ status: "working", flow: { workstream: "alpha", block: "fix" } });
  });

  it("replays failed move recovery with exact link and rework semantics and does not double-count command tries", () => {
    const settings = defaultFactorySettings();
    const cmdFlow = FlowSchema.parse({
      version: 1,
      name: "Cmd",
      color: "#123456",
      blocks: [
        intake,
        { ...point, id: "verify", kind: "command", title: "Verify", mode: "run", command: "unit", onFail: "stop" },
        end,
      ],
      links: [link("in", "verify"), link("verify", "done")],
    });
    const baseContext = {
      flows: { cmd: { flow: cmdFlow } },
      settings,
      itemId: "W00000001",
      projectId: "proj-a",
      at: initial,
    };

    // Entering `in` -> moves to `verify` which has undefined `unit` command -> escalates with `command` recovery after spending 1 try.
    const entered = step(baseContext, null, { type: "enter", workstream: "cmd", block: "in", receiptId: "rcpt-1", at: initial });
    expect(entered.status).toBe("escalated");
    expect(entered.state?.tries["cmd/verify"]).toBe(1);

    // Define `unit` command and replay `flow-resolved` with `command` recovery -> preserves tries = 1 and opens no extra visit.
    const fixedSettings = defaultFactorySettings();
    fixedSettings.commands = [{ id: "unit", name: "Unit", line: "npm test", timeoutMinutes: 5, scope: null }];
    const resumed = step({ ...baseContext, settings: fixedSettings, at: later }, entered.state, {
      type: "flow-resolved",
      recovery: { kind: "command", target: { workstream: "cmd", block: "verify" }, note: "" },
    });
    expect(resumed.status).toBe("working");
    expect(resumed.state?.tries["cmd/verify"]).toBe(1);
    expect(resumed.visit).toBeNull();
    expect(resumed.effects).toEqual([expect.objectContaining({ type: "run-command", command: "unit" })]);
  });

  it.each([2, 1, 0])("repairs both admitted entries without reacquiring a slot at cap %i", async (cap) => {
    const projectId = "proj-a";
    const settings = defaultFactorySettings();
    settings.capacity.perWorkstream.alpha = 2;
    const project: EngineProject = {
      root,
      settings,
      flows: { alpha: { flow: alphaFlow, problems: [{ blockId: "tri", code: "PICK_TEAM", text: "Triage: pick a team" }] } },
    };
    const capacity = createCapacityAdmission({
      project: async () => ({ root, workstreams: ["alpha"] }),
      readSettings: async () => ({ ok: true, path: join(root, ".conductor/factory.json"), source: "file", revision: "fixture", settings }),
      items, store: new Store(namespace), log: () => {},
    });
    const sync = createFlowSync({ items, state, clock: () => now, load: async () => project });
    const reconcile = () => items.withFlowLock((save) => sync.reconcileFlows(projectId, save));
    const launches: string[] = [];
    const engine = createEngine({
      items, state, writer, clock: () => now, project: async () => project, capacity,
      start: async ({ item }) => {
        launches.push(item.id);
        return launched(launches.length === 1 ? "R00000001" : "R00000002");
      },
    });
    const first = await route(projectId, "alpha", "First broken entry", "tri");
    const second = await route(projectId, "alpha", "Second broken entry", "tri");
    await engine.tick();
    for (const { id } of [first, second]) {
      expect(await items.get(id)).toMatchObject({
        status: "escalated", flow: { workstream: "alpha", awaiting: { code: "flow-problems", recovery: { kind: "entry" } } },
      });
    }
    const admitted = [first.id, second.id].sort();
    expect((await reconcile()).parked.sort()).toEqual(admitted);

    now = later;
    settings.capacity.perWorkstream.alpha = cap;
    project.flows = { alpha: { flow: alphaFlow } };
    const queued = await route(projectId, "alpha", "New entry", "tri");
    await state.setPaused(projectId, true, now);
    expect((await reconcile()).parked.sort()).toEqual(admitted);
    await state.setPaused(projectId, false, now);

    expect((await reconcile()).resumed.sort()).toEqual(admitted);
    await engine.tick();
    expect(launches.sort()).toEqual(admitted);
    expect((await items.get(queued.id))?.flow).toBeNull();
  });

  it("drives a real persisted escalation through a restart under production default reconciliation (no injected resolver)", async () => {
    const projectId = "proj-a";
    let currentFlows: EngineProject = {
      root,
      settings: defaultFactorySettings(),
      flows: { alpha: { flow: alphaFlow, problems: [{ blockId: "tri", code: "PICK_TEAM", text: "Triage: pick a team" }] } },
    };
    const engine = createEngine({
      items, state, writer, clock: () => now,
      project: async () => currentFlows,
      start: async () => launched("R00000040"),
    });

    // A real routed item escalates with flow-problems against its own broken flow.
    const item = await route(projectId, "alpha", "Persisted escalation", "tri");
    await engine.tick();
    const escalated = (await items.get(item.id))!;
    expect(escalated).toMatchObject({
      status: "escalated",
      flow: { awaiting: { kind: "escalation", code: "flow-problems", recovery: { kind: "entry", target: { workstream: "alpha", block: "tri" } } } },
    });

    // Also seed a legacy flow-problems escalation WITHOUT awaiting.recovery: it must stay parked after restart.
    const legacyItem = await route(projectId, "beta", "Legacy escalation", "fix");
    await items.withFlowLock((save) => save(legacyItem.id, {
      workstream: "beta", block: "fix", seq: 1, tries: {}, extraRounds: {}, retry: null,
      appliedRetryAuthorizationIds: [], sendBackBypass: null, held: null, pendingHandoff: null,
      takenOver: null, clockFrom: null, lastResult: null, workspacePath: null, pendingEffect: null,
      awaiting: { kind: "escalation", code: "flow-problems", reason: "Legacy flow problem", at: initial },
    }, "escalated", initial));

    // Restart: fresh WorkItems and EventLog readers over the SAME durable namespace.
    const restartedItems = new WorkItems(namespace, { stateRoot: root });
    const restartedLog = new EventLog(namespace, { stateRoot: root });
    const restartedWriter = new FactoryWriter(restartedItems, restartedLog, () => now);
    const restartFlows: EngineProject = {
      root,
      settings: defaultFactorySettings(),
      flows: { alpha: { flow: alphaFlow }, beta: { flow: betaFlow } },
    };

    // Production default reconciliation reads the persisted awaiting.recovery directly (no resolver).
    const sync = createFlowSync({
      items: restartedItems,
      state,
      clock: () => now,
      load: async () => restartFlows,
    });
    now = later;
    const result = await restartedItems.withFlowLock((save) => sync.reconcileFlows(projectId, save));
    await restartedItems.replayFlowEvents((id, event, at) => restartedWriter.recordOnce(id, event, at));

    // The persisted escalation resumes cleanly after restart; the ambiguous legacy record stays parked.
    expect(result.resumed).toEqual([item.id]);
    expect(result.parked).toEqual([legacyItem.id]);
    const resumed = (await restartedItems.get(item.id))!;
    expect(resumed).toMatchObject({
      status: "working",
      flow: {
        workstream: "alpha",
        block: "tri",
        tries: { "alpha/tri": 1 },
        pendingEffect: { type: "start-stage", workstream: "alpha", block: "tri", round: 1 },
      },
    });
    expect(resumed.visits).toHaveLength(1);
    expect(await restartedItems.get(legacyItem.id)).toMatchObject({
      status: "escalated",
      flow: { awaiting: { kind: "escalation", code: "flow-problems" } },
    });

    // Running reconcile again after restart does not duplicate transitions or relaunch.
    const second = await restartedItems.withFlowLock((save) => sync.reconcileFlows(projectId, save));
    expect(second.resumed).toEqual([]);
    expect(second.parked).toEqual([legacyItem.id]);
  });

  it("keeps an unrelated decision escalation parked and never relaunches an already-completed effect", async () => {
    const projectId = "proj-a";
    const settings = defaultFactorySettings();
    settings.decisions.route = { fallback: "escalate" };
    const decisionFlow = FlowSchema.parse({
      version: 1,
      name: "Decide",
      color: "#123456",
      blocks: [
        intake,
        { ...point, id: "ask", kind: "decision", title: "Ask", question: "Proceed?", point: "route", by: "rules-then-jev" },
        end,
        { ...point, id: "no-end", kind: "end", title: "Stopped", sub: "" },
      ],
      links: [link("in", "ask"), link("ask", "done", "yes"), link("ask", "no-end", "no")],
    });
    const project: EngineProject = { root, settings, flows: { decide: { flow: decisionFlow }, alpha: { flow: alphaFlow } } };
    const engine = createEngine({
      items, state, writer, clock: () => now,
      project: async () => project,
      start: async () => launched("R00000041"),
    });

    // A decision fallback escalation carries no flow recovery: it must stay parked forever.
    const decItem = await route(projectId, "decide", "Decision escalation");
    await engine.tick();
    const atAsk = (await items.get(decItem.id))!;
    await engine.handle(decItem.id, { type: "decision", visit: atAsk.flow!.visit!, answer: null, by: "fallback", detail: "Undecided" });
    expect(await items.get(decItem.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "flow-problems" } } });

    // A stage item that already completed its block must not be relaunched by reconciliation.
    const doneItem = await route(projectId, "alpha", "Already completed", "qa");
    await engine.tick();
    const atQa = (await items.get(doneItem.id))!;
    const qaEffect = atQa.flow!.pendingEffect!;
    await engine.handle(doneItem.id, {
      effectId: qaEffect.id,
      visit: qaEffect.visit,
      type: "stage-closed",
      runId: "R00000041",
      outcome: "done",
      by: "lead",
      endReason: "lead-closed",
      tasks: [{ state: "done" }],
      note: "Closed",
      at: initial,
    });
    const startedBefore = (await log.list({ itemId: doneItem.id })).events.filter((e) => e.action === "stage-started").length;
    expect(startedBefore).toBe(1);
    // Reconciliation with a clean flow leaves the completed item alone and never starts a second stage.
    const sync = createFlowSync({ items, state, clock: () => now, load: async () => project });
    const result = await items.withFlowLock((save) => sync.reconcileFlows(projectId, save));
    expect(result.returned).toEqual([]);
    expect(result.resumed).toEqual([]);
    expect(result.parked).toEqual([decItem.id]);
    expect((await log.list({ itemId: doneItem.id })).events.filter((e) => e.action === "stage-started")).toHaveLength(1);
    expect(await items.get(doneItem.id)).toMatchObject({ flow: { block: "qa" } });
    expect(atQa.flow!.visit).toBe((await items.get(doneItem.id))!.flow!.visit);
  });

  it("keeps a waiting handoff behind an occupied workstream and commits only after capacity frees", async () => {
    const projectId = "proj-a";
    const handoffFlow = FlowSchema.parse({
      version: 1,
      name: "Handoff",
      color: "#f472b6",
      blocks: [intake, fix, end],
      links: [link("in", "fix"), link("fix", "beta/fix")],
    });
    const betaWorkFlow = FlowSchema.parse({
      version: 1,
      name: "Beta",
      color: "#34d399",
      blocks: [intake, fix, end],
      links: [link("in", "fix"), link("fix", "done")],
    });
    const currentFlows: EngineProject = {
      root,
      settings: defaultFactorySettings(),
      flows: { handoff: { flow: handoffFlow }, beta: { flow: betaWorkFlow } },
    };
    const engine = createEngine({
      items, state, writer, clock: () => now,
      project: async () => currentFlows,
      start: async ({ item }) => launched(item.title === "Beta holder" ? "R00000050" : "R00000051"),
    });

    // An older item already occupies beta's capacity.
    const holder = await route(projectId, "beta", "Beta holder", "fix");
    await engine.tick();
    expect(await items.get(holder.id)).toMatchObject({ status: "working", flow: { workstream: "beta", block: "fix" } });

    // A newer item finishes handoff/fix and waits for beta's capacity.
    const waiter = await route(projectId, "handoff", "Handoff waiter", "fix");
    await engine.tick();
    const startedWaiter = (await items.get(waiter.id))!;
    const fixEffect = startedWaiter.flow!.pendingEffect!;
    await engine.handle(waiter.id, {
      effectId: fixEffect.id,
      visit: fixEffect.visit,
      type: "stage-closed",
      runId: "R00000051",
      outcome: "done",
      by: "lead",
      endReason: "lead-closed",
      tasks: [{ state: "done" }],
      note: "Done",
      at: initial,
    });
    const exitEffect = (await items.get(waiter.id))!.flow!.pendingEffect!;
    await engine.handle(waiter.id, { effectId: exitEffect.id, visit: exitEffect.visit, type: "exit-result", result: "pass", detail: "Passed" });

    const waiting = (await items.get(waiter.id))!;
    expect(waiting.flow?.pendingHandoff).toMatchObject({ target: { workstream: "beta", block: "fix" } });
    expect(waiting.flow?.block).toBe("fix");
    expect((await log.list({ itemId: waiter.id })).events.filter((e) => e.action === "handed-off")).toHaveLength(0);

    // Reconciliation keeps the waiting source in place while beta is occupied.
    now = later;
    const sync = createFlowSync({ items, state, clock: () => now, load: async () => currentFlows });
    const result = await items.withFlowLock((save) => sync.reconcileFlows(projectId, save));
    expect(result.returned).toEqual([]);
    expect(result.resumed).toEqual([]);
    expect((await items.get(waiter.id))?.flow?.pendingHandoff).toMatchObject({ target: { workstream: "beta", block: "fix" } });
    expect((await log.list({ itemId: waiter.id })).events.filter((e) => e.action === "handed-off")).toHaveLength(0);

    // Releasing beta lets the handoff commit on the next tick.
    await items.setFlowState(holder.id, { ...(await items.get(holder.id))!.flow!, takenOver: { at: now, worktreePath: null } }, "open", now);
    await engine.tick();
    expect((await log.list({ itemId: waiter.id })).events.filter((e) => e.action === "handed-off")).toHaveLength(1);
  });


  it("resumes a repaired entry escalation even when a later item is queued for the same workstream", async () => {
    const projectId = "proj-a";
    let currentFlows: EngineProject = {
      root,
      settings: defaultFactorySettings(),
      flows: { alpha: { flow: alphaFlow, problems: [{ blockId: "tri", code: "PICK_TEAM", text: "Triage: pick a team" }] } },
    };
    const engine = createEngine({
      items, state, writer, clock: () => now,
      project: async () => currentFlows,
      start: async () => launched("R00000060"),
    });

    // The first item is admitted into alpha/tri and escalates on the broken block.
    const broken = await route(projectId, "alpha", "Broken triage", "tri");
    await engine.tick();
    expect(await items.get(broken.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "flow-problems" } } });

    // A second item is queued for the same workstream while the first one waits.
    const queued = await route(projectId, "alpha", "Queued behind", "fix");
    await engine.tick();
    expect(await items.get(queued.id)).toMatchObject({ status: "open", flow: null });

    // Repair alpha: the parked entry must resume instead of deadlocking behind the queued item.
    currentFlows = { root, settings: defaultFactorySettings(), flows: { alpha: { flow: alphaFlow } } };
    now = later;
    const sync = createFlowSync({ items, state, clock: () => now, load: async () => currentFlows });
    const result = await items.withFlowLock((save) => sync.reconcileFlows(projectId, save));
    expect(result.resumed).toEqual([broken.id]);

    const resumed = (await items.get(broken.id))!;
    expect(resumed.status).toBe("working");
    expect(resumed.flow?.block).toBe("tri");
    expect(resumed.flow?.tries).toEqual({ "alpha/tri": 1 });
    expect(resumed.flow?.pendingEffect).toMatchObject({ type: "start-stage", workstream: "alpha", block: "tri" });
  });

  it("resumes a repaired cross-workstream move behind an older admitted item without overtaking it", async () => {
    const projectId = "proj-a";
    const sourceFlow = FlowSchema.parse({
      version: 1,
      name: "Source",
      color: "#60a5fa",
      blocks: [intake, fix, end],
      links: [link("in", "fix"), link("fix", "beta/fix")],
    });
    const betaFlow = FlowSchema.parse({
      version: 1,
      name: "Beta",
      color: "#34d399",
      blocks: [intake, triage, fix, end],
      links: [link("in", "tri"), link("tri", "fix"), link("fix", "done")],
    });
    let currentFlows: EngineProject = {
      root,
      settings: defaultFactorySettings(),
      flows: {
        source: { flow: sourceFlow },
        beta: { flow: betaFlow, problems: [{ blockId: "fix", code: "PICK_TEAM", text: "Beta fix: pick a team" }] },
      },
    };
    const engine = createEngine({
      items, state, writer, clock: () => now,
      project: async () => currentFlows,
      start: async () => launched("R00000061"),
    });

    // An older item is admitted into beta and holds beta's capacity.
    const older = await route(projectId, "beta", "Older beta entry", "tri");
    await engine.tick();
    expect(await items.get(older.id)).toMatchObject({ status: "working", flow: { workstream: "beta", block: "tri" } });

    // A newer item reaches source/fix; its cross-workstream move to the broken beta/fix escalates.
    const mover = await route(projectId, "source", "Mover", "fix");
    await engine.tick();
    const started = (await items.get(mover.id))!;
    const fixEffect = started.flow!.pendingEffect!;
    await engine.handle(mover.id, {
      effectId: fixEffect.id,
      visit: fixEffect.visit,
      type: "stage-closed",
      runId: "R00000061",
      outcome: "done",
      by: "lead",
      endReason: "lead-closed",
      tasks: [{ state: "done" }],
      note: "Done",
      at: initial,
    });
    const exitEffect = (await items.get(mover.id))!.flow!.pendingEffect!;
    await engine.handle(mover.id, { effectId: exitEffect.id, visit: exitEffect.visit, type: "exit-result", result: "pass", detail: "Passed" });
    expect(await items.get(mover.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "flow-problems" } } });

    // Repair beta/fix: the exact edge replays and waits for beta's capacity.
    currentFlows = {
      root,
      settings: defaultFactorySettings(),
      flows: { source: { flow: sourceFlow }, beta: { flow: betaFlow } },
    };
    now = later;
    const sync = createFlowSync({ items, state, clock: () => now, load: async () => currentFlows });
    const result = await items.withFlowLock((save) => sync.reconcileFlows(projectId, save));

    // The repaired move replays and parks on beta's capacity instead of overtaking the older item.
    expect(result.resumed).toEqual([mover.id]);
    const waiting = (await items.get(mover.id))!;
    expect(waiting.status).toBe("waiting");
    expect(waiting.flow?.pendingHandoff).toMatchObject({ target: { workstream: "beta", block: "fix" } });
    expect(waiting.flow?.block).toBe("fix");
    // The older admitted item still holds beta and no handoff committed yet.
    expect(await items.get(older.id)).toMatchObject({ status: "working", flow: { workstream: "beta", block: "tri" } });
    expect((await log.list({ itemId: mover.id })).events.filter((e) => e.action === "handed-off")).toHaveLength(0);
  });
});
