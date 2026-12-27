import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createRun } from "../src/shared/collab";
import { step, type EngineInput, type FlowSet, type StepResult } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { TeamSchema } from "../src/shared/team";
import type { WorkItem } from "../src/shared/work-items";
import { FlowSchema } from "../src/shared/workstream-flow";
import { createCapacityAdmission } from "../src/worker/capacity";
import { createEngine, type LaunchRequest } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { gatePass } from "../src/worker/gate-pass";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const at = "2026-12-10T12:00:00.000Z";
const pos = { x: 0, y: 0 };
const flow = (destination: string) => FlowSchema.parse({ version: 1, name: "Pipeline", color: "#123456", blocks: [
  { ...pos, id: "start", kind: "start", title: "Start", sub: "" },
  { ...pos, id: "work", kind: "team", title: "Work", team: "builder", skills: [], exit: { by: "checks" } },
  { ...pos, id: "end", kind: "end", title: "End", sub: "" },
], links: [
  { id: "start-next", from: "start", to: "work", on: "next" },
  { id: "work-next", from: "work", to: `${destination}/work`, on: "next" },
] });
const base: FlowSet = { itemId: "W00000001", projectId: "repo", at, settings: defaultFactorySettings(),
  flows: { alpha: { flow: flow("beta") }, beta: { flow: flow("alpha") }, empty: { flow: flow("alpha") } } };
const caps = new Map([["alpha", 2], ["beta", 2], ["empty", 0]]);
const team = TeamSchema.parse({ version: 2, lead: { agent: "claude" },
  roles: [{ name: "Reviewer", agent: "codex", start: { kind: "lead" } }] });

function entered(id: string, workstream: string): StepResult {
  return step({ ...base, itemId: id }, null, { type: "enter", workstream, block: "start", receiptId: `route-${id}`, at });
}
function waiting(id: string, workstream: string): StepResult {
  const context = { ...base, itemId: id };
  const stage = entered(id, workstream);
  const effect = stage.effects.find((candidate) => candidate.type === "start-stage")!;
  const closed = step(context, stage.state, { type: "stage-closed", effectId: effect.id, visit: effect.visit,
    runId: "R00000001", at, by: "lead", endReason: "lead-closed", outcome: "done", tasks: [], note: "Closed" });
  const check = closed.effects.find((candidate) => candidate.type === "evaluate-exit")!;
  return step(context, closed.state, { type: "exit-result", effectId: check.id, visit: check.visit, result: "pass", detail: "Passed" });
}
function item(id: string, result: StepResult): WorkItem {
  return { id, version: 1, createdAt: at, updatedAt: at, details: "", title: "Pipeline", projectId: "repo", workspaceId: null,
    flow: result.state!, projectPath: null, projectName: null, goesTo: null, labels: [], source: "manual", sourceRef: null,
    kind: "bug", status: "working", visits: [] };
}
function admit(id: string, result: StepResult, items: WorkItem[], limits = caps): StepResult {
  const input: EngineInput = { type: "handoff-admitted", visit: result.state!.visit!, linkId: "work-next" };
  return step({ ...base, itemId: id, items, caps: limits }, result.state, input);
}

it("escalates only the oldest item in a closed cycle with two occupants per workstream", () => {
  const ids = ["W00000001", "W00000002", "W00000003", "W00000004"];
  const states = ids.map((id, index) => waiting(id, index < 2 ? "alpha" : "beta"));
  const items = ids.map((id, index) => item(id, states[index]!));
  const results = ids.map((id, index) => admit(id, states[index]!, items));
  expect(results[0]).toMatchObject({ status: "escalated", state: { awaiting: { code: "handoff-capacity-cycle" } } });
  expect(results.slice(1).every((result) => result.status !== "escalated")).toBe(true);
});

it("does not report a cycle when one occupant can still make progress", () => {
  const ids = ["W00000001", "W00000002", "W00000003", "W00000004"];
  const states = ids.map((id, index) => index === 3 ? entered(id, "beta") : waiting(id, index < 2 ? "alpha" : "beta"));
  const items = ids.map((id, index) => item(id, states[index]!));
  expect(admit(ids[0]!, states[0]!, items)).toMatchObject({ status: "waiting", state: { pendingHandoff: { target: { workstream: "beta" } } } });
});

it("does not call an empty workstream with cap zero a capacity cycle", () => {
  const context = { ...base, flows: { ...base.flows, alpha: { flow: flow("empty") } } };
  const stage = step(context, null, { type: "enter", workstream: "alpha", block: "start", receiptId: "route", at });
  const effect = stage.effects.find((candidate) => candidate.type === "start-stage")!;
  const closed = step(context, stage.state, { type: "stage-closed", effectId: effect.id, visit: effect.visit,
    runId: "R00000001", at, by: "lead", endReason: "lead-closed", outcome: "done", tasks: [], note: "Closed" });
  const check = closed.effects.find((candidate) => candidate.type === "evaluate-exit")!;
  const pending = step(context, closed.state, { type: "exit-result", effectId: check.id, visit: check.visit, result: "pass", detail: "Passed" });
  const result = step({ ...context, caps, items: [item(context.itemId, pending)] }, pending.state,
    { type: "handoff-admitted", visit: pending.state!.visit!, linkId: "work-next" });
  expect(result).toMatchObject({ status: "waiting", state: { pendingHandoff: { target: { workstream: "empty" } } } });
});

it("defaults to one slot, admits two at cap two, and stops no occupant when the cap is lowered", () => {
  const first = entered("W00000001", "alpha");
  const secondId = "W00000002";
  const thirdId = "W00000003";
  const firstItem = item("W00000001", first);
  const enter = (id: string, occupants: WorkItem[], limits?: ReadonlyMap<string, number>) =>
    step({ ...base, itemId: id, items: occupants, caps: limits }, null,
      { type: "enter", workstream: "alpha", block: "start", receiptId: `route-${id}`, at });
  expect(enter(secondId, [firstItem]).state).toBeNull();
  const second = enter(secondId, [firstItem], caps);
  expect(second.state?.workstream).toBe("alpha");
  const occupants = [firstItem, item(secondId, second)];
  expect(enter(thirdId, occupants, caps).state).toBeNull();
  expect(enter(thirdId, occupants, new Map([["alpha", 1]])).state).toBeNull();
  expect(occupants.map((occupant) => occupant.flow?.workstream)).toEqual(["alpha", "alpha"]);
  expect(enter(thirdId, [occupants[1]!], caps).state?.workstream).toBe("alpha");
});

it("admits a handoff when a cap of two still has one free place", () => {
  const pending = waiting("W00000001", "alpha");
  const occupant = entered("W00000002", "beta");
  const result = admit("W00000001", pending, [item("W00000001", pending), item("W00000002", occupant)]);
  expect(result.state?.workstream).toBe("beta");
  expect(result.events.map(({ action }) => action)).toContain("handed-off");
});

it("starts the oldest queued item when an in-flight slot is released and records its wait once", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "conductor-engine-capacity-"));
  try {
    const namespace = join(root, "conductor");
    const items = new WorkItems(namespace, { stateRoot: root });
    const state = new FactoryState(root, namespace);
    const log = new EventLog(namespace, { stateRoot: root });
    const writer = new FactoryWriter(items, log, () => at);
    const settings = { ...defaultFactorySettings(), capacity: { itemsInFlight: 2, perWorkstream: {} } };
    const project = { root, settings, flows: base.flows };
    const store = new Store(namespace);
    const capacity = createCapacityAdmission({ project: async () => ({ root, workstreams: Object.keys(base.flows) }),
      readSettings: async () => ({ ok: true, path: join(root, ".conductor/factory.json"), source: "file", revision: "fixture", settings }),
      items, store, log: () => {} });
    const start = vi.fn(async () => ({ kind: "stage" as const, leadId: "lead", workspacePath: root, runId: "R00000001" }));
    const engine = createEngine({ items, state, writer, project: async () => project, clock: () => at, capacity, start });
    const routed = [];
    for (const [index, workstream] of ["alpha", "beta", "empty"].entries()) {
      const routedAt = new Date(Date.parse(at) - (3 - index) * 1000).toISOString();
      const item = await items.create({ title: workstream, kind: "bug", source: "manual", projectId: "repo" }, routedAt);
      const receipt = await items.route(item.id, { origin: "intake", operationId: `route-${item.id}`, projectId: "repo" }, routedAt, () => ({
        outcome: { outcome: "routed", target: { workstream, block: null }, via: "rule", reason: "Matched" }, stage: "start",
      }));
      await writer.recordOnce(receipt.auditKey, receipt.event, receipt.at);
      await items.acknowledgeRoute(receipt);
      routed.push(item);
    }
    await Promise.all([engine.tick(), engine.tick()]);
    await engine.tick();
    expect((await items.get(routed[0]!.id))?.flow?.workstream).toBe("alpha");
    expect((await items.get(routed[1]!.id))?.flow?.workstream).toBe("beta");
    expect((await items.get(routed[2]!.id))?.flow).toBeNull();
    expect((await log.list({ itemId: routed[2]!.id })).events.filter(({ action }) => action === "slot-wait")).toHaveLength(1);
    const snapshot = (await items.routeSnapshot(routed[0]!.id))!;
    await items.setFlowState(snapshot.item.id, { ...snapshot.item.flow!, takenOver: { at, worktreePath: null } }, snapshot.item.status, at,
      { expectedRevision: snapshot.revision });
    await engine.tick();
    expect((await items.get(routed[2]!.id))?.flow?.workstream).toBe("empty");
    expect(start).toHaveBeenCalledTimes(3);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it.each([
  { first: "a decision", planGate: false },
  { first: "a plan gate that is off", planGate: true },
])("starts the time limit when a queued item gets its slot, not when it was queued ($first first)", async ({ planGate }) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "conductor-slot-clock-"));
  try {
    const namespace = join(root, "conductor");
    const items = new WorkItems(namespace, { stateRoot: root });
    const state = new FactoryState(root, namespace);
    const log = new EventLog(namespace, { stateRoot: root });
    let now = at;
    const writer = new FactoryWriter(items, log, () => now);
    const defaults = defaultFactorySettings();
    const settings = { ...defaults, gates: { ...defaults.gates, planApproval: false },
      capacity: { itemsInFlight: 4, perWorkstream: { support: 1 } } };
    // A team block restarts the clock at launch, so only another kind of first block shows the queue time.
    const support = FlowSchema.parse({ version: 1, name: "Support", color: "#123456", blocks: [
      { ...pos, id: "start", kind: "start", title: "Start", sub: "" },
      ...(planGate ? [{ ...pos, id: "plan", kind: "gate", title: "Plan", who: "owner", timeoutHours: 24, purpose: "plan" }] : []),
      { ...pos, id: "route", kind: "decision", title: "Route", question: "Which kind of bug is it?", by: "rules-then-jev", point: "route" },
      { ...pos, id: "end", kind: "end", title: "End", sub: "" },
    ], links: [
      { id: "start-next", from: "start", to: planGate ? "plan" : "route", on: "next" },
      ...(planGate ? [{ id: "plan-approved", from: "plan", to: "route", on: "approved" }] : []),
      { id: "route-yes", from: "route", to: "end", on: "yes" },
      { id: "route-no", from: "route", to: "end", on: "no" },
    ] });
    const project = { root, settings, flows: { support: { flow: support } } };
    const store = new Store(namespace);
    const capacity = createCapacityAdmission({ project: async () => ({ root, workstreams: ["support"] }),
      readSettings: async () => ({ ok: true, path: join(root, ".conductor/factory.json"), source: "file", revision: "fixture", settings }),
      items, store, log: () => {} });
    const engine = createEngine({ items, state, writer, project: async () => project, clock: () => now, capacity });
    const pass = () => gatePass({ items, writer, project: async () => project, state, clock: () => now });
    const routed: WorkItem[] = [];
    for (const index of [0, 1]) {
      const routedAt = new Date(Date.parse(at) - (2 - index) * 1000).toISOString();
      const created = await items.create({ title: `Bug ${index}`, kind: "bug", source: "manual", projectId: "repo" }, routedAt);
      const receipt = await items.route(created.id, { origin: "intake", operationId: `route-${created.id}`, projectId: "repo" }, routedAt, () => ({
        outcome: { outcome: "routed", target: { workstream: "support", block: null }, via: "rule", reason: "Matched" }, stage: "start",
      }));
      await writer.recordOnce(receipt.auditKey, receipt.event, receipt.at);
      await items.acknowledgeRoute(receipt);
      routed.push(created);
    }
    const [occupant, queued] = routed as [WorkItem, WorkItem];
    await engine.tick();
    expect((await items.get(occupant.id))?.flow?.block).toBe("route");
    expect((await items.get(queued.id))?.flow).toBeNull();

    now = new Date(Date.parse(at) + 5 * 3_600_000).toISOString();
    const snapshot = (await items.routeSnapshot(occupant.id))!;
    await items.setFlowState(occupant.id, { ...snapshot.item.flow!, takenOver: { at: now, worktreePath: null } }, snapshot.item.status, now,
      { expectedRevision: snapshot.revision });
    await engine.tick();
    await pass();
    const admitted = await items.get(queued.id);
    expect(admitted).toMatchObject({ status: "working", flow: { block: "route", clockFrom: now } });

    now = new Date(Date.parse(now) + 5 * 3_600_000).toISOString();
    await pass();
    expect(await items.get(queued.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "stage-time" } } });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it.each([
  { differentProjects: false, release: "takeover" },
  { differentProjects: true, release: "takeover" },
  { differentProjects: true, release: "ended lead" },
] as const)("reserves the last agent session in one sweep ($release, different projects: $differentProjects)", async ({ differentProjects, release }) => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "conductor-agent-reservation-"));
  try {
    const namespace = join(root, "conductor");
    const items = new WorkItems(namespace, { stateRoot: root });
    const state = new FactoryState(root, namespace);
    const log = new EventLog(namespace, { stateRoot: root });
    let now = at;
    const writer = new FactoryWriter(items, log, () => now);
    const settings = { ...defaultFactorySettings(), agents: { ...defaultFactorySettings().agents, claude: {
      ...defaultFactorySettings().agents.claude, atOnce: 1,
    } } };
    const project = { root, settings, flows: base.flows };
    const runs = new Store(namespace);
    let ended = false;
    const store = { load: () => runs.load(), allRuns: () => runs.allRuns(),
      lead: () => ended ? { team, endedAt: at } : undefined, member: () => undefined };
    const capacity = createCapacityAdmission({ project: async () => ({ root, workstreams: Object.keys(base.flows) }),
      readSettings: async () => ({ ok: true, path: join(root, ".conductor/factory.json"), source: "file", revision: "fixture", settings }),
      items, store, log: () => {} });
    const resolveTeam = async () => ({ team, source: { kind: "preset" as const, presetId: "builder" } });
    const start = vi.fn(async () => ({ kind: "stage" as const, leadId: "lead", workspacePath: root }));
    const engine = createEngine({ items, state, writer, project: async () => project, clock: () => now, capacity, resolveTeam, start });
    const routed = [];
    for (const [index, workstream] of ["alpha", "beta"].entries()) {
      const projectId = differentProjects && index === 1 ? "other" : "repo";
      const routedAt = new Date(Date.parse(at) - (2 - index) * 1000).toISOString();
      const item = await items.create({ title: workstream, kind: "bug", source: "manual", projectId }, routedAt);
      const receipt = await items.route(item.id, { origin: "intake", operationId: `route-${item.id}`, projectId }, routedAt, () => ({
        outcome: { outcome: "routed", target: { workstream, block: null }, via: "rule", reason: "Matched" }, stage: "start",
      }));
      await writer.recordOnce(receipt.auditKey, receipt.event, receipt.at);
      await items.acknowledgeRoute(receipt);
      routed.push(item);
    }
    await engine.tick();
    expect(start).toHaveBeenCalledTimes(1);
    const [first, second] = await Promise.all(routed.map(({ id }) => items.get(id)));
    const [admitted, queued] = first?.flow ? [first, second!] : [second!, first!];
    expect(admitted.flow?.pendingEffect).toMatchObject({ type: "start-stage", started: true });
    expect(queued.flow).toBeNull();
    if (!differentProjects) expect(admitted.id).toBe(routed[0]!.id);
    now = "2026-12-20T12:00:00.000Z";
    await gatePass({ items, writer, project: async () => project, state, clock: () => now });
    expect((await items.get(admitted.id))?.flow?.awaiting?.code).toBe("stage-time");
    await engine.tick();
    expect(start).toHaveBeenCalledTimes(1);
    if (release === "takeover") {
      const snapshot = (await items.routeSnapshot(admitted.id))!;
      await items.setFlowState(snapshot.item.id, { ...snapshot.item.flow!, takenOver: { at: now, worktreePath: null } }, snapshot.item.status, now,
        { expectedRevision: snapshot.revision });
    } else {
      ended = true;
    }
    await engine.tick();
    expect(start).toHaveBeenCalledTimes(2);
    expect((await items.get(queued.id))?.flow?.pendingEffect).toMatchObject({ type: "start-stage", started: true });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it("does not time out a stage while its agent reservation is denied, and starts its clock at launch", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "conductor-agent-wait-"));
  try {
    const namespace = join(root, "conductor");
    const items = new WorkItems(namespace, { stateRoot: root });
    const state = new FactoryState(root, namespace);
    const log = new EventLog(namespace, { stateRoot: root });
    let now = at;
    const writer = new FactoryWriter(items, log, () => now);
    const settings = { ...defaultFactorySettings(), agents: { ...defaultFactorySettings().agents, claude: {
      ...defaultFactorySettings().agents.claude, atOnce: 0,
    } } };
    const project = { root, settings, flows: base.flows };
    const store = new Store(namespace);
    const capacity = createCapacityAdmission({ project: async () => ({ root, workstreams: Object.keys(base.flows) }),
      readSettings: async () => ({ ok: true, path: join(root, ".conductor/factory.json"), source: "file", revision: "fixture", settings }),
      items, store, log: () => {} });
    const resolveTeam = async () => ({ team, source: { kind: "preset" as const, presetId: "builder" } });
    const start = vi.fn(async () => ({ kind: "stage" as const, leadId: "lead", workspacePath: root }));
    const engine = createEngine({ items, state, writer, project: async () => project, clock: () => now, capacity, resolveTeam, start });
    const created = await items.create({ title: "Waiting", kind: "bug", source: "manual", projectId: "repo" }, at);
    const initial = entered(created.id, "alpha");
    await items.setFlowState(created.id, initial.state, initial.status, at,
      { expectedRevision: 0, openVisit: { workstream: "alpha", stage: "work" } });
    await engine.tick();
    expect(start).not.toHaveBeenCalled();
    expect((await items.routeSnapshot(created.id))?.launch).toBeUndefined();
    now = "2026-12-20T12:00:00.000Z";
    await gatePass({ items, writer, project: async () => project, state, clock: () => now });
    expect((await items.get(created.id))?.status).not.toBe("escalated");
    expect((await items.get(created.id))?.flow?.pendingEffect).toMatchObject({ type: "start-stage" });
    settings.agents.claude.atOnce = 1;
    await engine.tick();
    expect(start).toHaveBeenCalledTimes(1);
    expect((await items.get(created.id))?.flow?.clockFrom).toBe(now);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it("keeps a Retry on another agent pending until that agent has a free session", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "conductor-agent-retry-"));
  try {
    const namespace = join(root, "conductor");
    const items = new WorkItems(namespace, { stateRoot: root });
    const state = new FactoryState(root, namespace);
    const log = new EventLog(namespace, { stateRoot: root });
    const writer = new FactoryWriter(items, log, () => at);
    const settings = { ...defaultFactorySettings(), agents: { ...defaultFactorySettings().agents,
      claude: { ...defaultFactorySettings().agents.claude, atOnce: 0 },
      codex: { ...defaultFactorySettings().agents.codex, atOnce: 0 } } };
    const project = { root, settings, flows: base.flows };
    const store = new Store(namespace);
    const capacity = createCapacityAdmission({ project: async () => ({ root, workstreams: Object.keys(base.flows) }),
      readSettings: async () => ({ ok: true, path: join(root, ".conductor/factory.json"), source: "file", revision: "fixture", settings }),
      items, store, log: () => {} });
    const resolveTeam = async () => ({ team, source: { kind: "preset" as const, presetId: "builder" } });
    const start = vi.fn(async (_request: LaunchRequest) => ({ kind: "stage" as const, leadId: "lead", workspacePath: root }));
    const engine = createEngine({ items, state, writer, project: async () => project, clock: () => at, capacity, resolveTeam, start });
    const created = await items.create({ title: "Retry", kind: "bug", source: "manual", projectId: "repo" }, at);
    const initial = entered(created.id, "alpha");
    const target = { workstream: "alpha", block: "work" };
    await items.setFlowState(created.id, { ...initial.state!, pendingEffect: null,
      awaiting: { kind: "escalation", code: "rework-limit", reason: "Retry required", at,
        continuation: { kind: "same-stage", target } } }, "escalated", at,
    { expectedRevision: 0, openVisit: { workstream: "alpha", stage: "work" } });
    const model = { agent: "codex", model: "provider/model", effort: "high" } as const;
    await engine.handle(created.id, { type: "retry", authorizationId: "retry-on-codex", model });
    await engine.tick();
    expect(start).not.toHaveBeenCalled();
    const waiting = (await items.get(created.id))!;
    expect(waiting.flow?.appliedRetryAuthorizationIds).toContain("retry-on-codex");
    expect(waiting.flow?.pendingEffect).toMatchObject({ type: "start-stage" });
    expect((await items.routeSnapshot(created.id))?.launch).toBeUndefined();
    settings.agents.codex.atOnce = 1;
    await engine.tick();
    await engine.tick();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]![0]).toMatchObject({ model });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it("allows a running stage replacement onto an agent whose at-once cap is zero", async () => {
  const root = await mkdtemp(join(await realpath(tmpdir()), "conductor-agent-replacement-"));
  try {
    const namespace = join(root, "conductor");
    const items = new WorkItems(namespace, { stateRoot: root });
    const state = new FactoryState(root, namespace);
    const log = new EventLog(namespace, { stateRoot: root });
    const writer = new FactoryWriter(items, log, () => at);
    const settings = { ...defaultFactorySettings(), agents: { ...defaultFactorySettings().agents,
      codex: { ...defaultFactorySettings().agents.codex, atOnce: 0 } } };
    const project = { root, settings, flows: base.flows };
    const runs = new Store(namespace);
    await runs.load();
    const capacity = createCapacityAdmission({ project: async () => ({ root, workstreams: Object.keys(base.flows) }),
      readSettings: async () => ({ ok: true, path: join(root, ".conductor/factory.json"), source: "file", revision: "fixture", settings }),
      items, store: runs, log: () => {} });
    const resolveTeam = async () => ({ team, source: { kind: "preset" as const, presetId: "builder" } });
    const original = createEngine({ items, state, writer, project: async () => project, clock: () => at,
      start: async () => ({ kind: "stage", leadId: "old-lead", workspacePath: root, runId: "R00000001" }) });
    const created = await items.create({ title: "Replacement", kind: "bug", source: "manual", projectId: "repo" }, at);
    const initial = entered(created.id, "alpha");
    await items.setFlowState(created.id, initial.state, initial.status, at,
      { expectedRevision: 0, openVisit: { workstream: "alpha", stage: "work" } });
    await original.tick();
    await runs.setLead({ terminalId: "old-lead", workspaceId: "workspace", path: root, projectId: "repo", projectName: "Project",
      source: { kind: "inline" }, team, mode: null, locked: "team", brief: null, roles: [],
      agentSessionId: null, createdAt: at, endedAt: null,
      factory: { itemId: created.id, blockId: "work", briefDigest: "fixture", visitAt: at } });
    await runs.create(createRun({ id: "R00000001", leadAgentId: "old-lead", workspaceId: "workspace", mode: "team", title: "Work",
      factoryLink: { itemId: created.id, projectId: "repo", workstream: "alpha", block: "work", reworkRound: 1 }, now: at }));
    const replacement = { runs, busy: async () => null, closeLead: async () => {} };
    const start = vi.fn(async (_request: LaunchRequest) => ({ kind: "stage" as const, leadId: "new-lead", workspacePath: root }));
    const engine = createEngine({ items, state, writer, project: async () => project, clock: () => at, capacity, resolveTeam, replacement, start });
    const to = { agent: "codex", model: "provider/model", effort: "high" } as const;
    await engine.handle(created.id, { type: "lead-limited", leadId: "old-lead", runId: "R00000001",
      visit: initial.state!.visit!, from: { agent: "claude", model: "provider/old", effort: "high" }, to,
      hold: false, reason: "Limit reached", at });
    await engine.tick();
    expect(start).toHaveBeenCalledTimes(1);
    expect(start.mock.calls[0]![0]).toMatchObject({ model: to, cause: "limit" });
    expect(runs.get("R00000001")).toMatchObject({ status: "closed", endReason: "replaced" });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it("lets a handoff pass an older queued item denied by its agent limit", () => {
  const pending = waiting("W00000002", "alpha");
  const earlier = "W00000001";
  const result = step({ ...base, itemId: "W00000002", caps, items: [item("W00000002", pending)],
    queued: [{ itemId: earlier, workstream: "beta", at }],
    denials: new Map([[earlier, { ok: false as const, limit: "agent" as const, used: 1, max: 1, agent: "claude" }]]) }, pending.state,
  { type: "handoff-admitted", visit: pending.state!.visit!, linkId: "work-next" });
  expect(result.state?.workstream).toBe("beta");
});
