import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRun, endRun } from "../src/shared/collab";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { currentVisit } from "../src/shared/work-items";
import { FlowSchema } from "../src/shared/workstream-flow";
import { ApprovalService } from "../src/worker/approvals";
import { CommandResults } from "../src/worker/command-results";
import { CommandRunner, type CommandContext } from "../src/worker/commands";
import { createEngine, createStageObserver, type EngineDeps, type EngineProject, type LaunchRequest } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { gatePass } from "../src/worker/gate-pass";
import { createGateService } from "../src/worker/gates";
import { factoryStaffingAllowed } from "../src/worker/gates-settings";
import { createQuietReconciler, quietNow, startHold } from "../src/worker/start-hold";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const projectId = "repo";
const workstream = "delivery";
const local = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
const hours = { enabled: true, from: "22:00", to: "07:00" };
const pos = { x: 0, y: 0 };
const flow = FlowSchema.parse({ version: 1, name: "Delivery", color: "#123456", blocks: [
  { ...pos, id: "start", kind: "start", title: "Start", sub: "" },
  { ...pos, id: "gate", kind: "gate", title: "Review", who: "owner", purpose: "review", timeoutHours: 2 },
  { ...pos, id: "team", kind: "team", title: "Build", team: "builder", skills: [], exit: { by: "checks" } },
  { ...pos, id: "cmd", kind: "command", title: "Verify", mode: "run", oneOff: "printf done" },
  { ...pos, id: "decision", kind: "decision", title: "Check", question: "Pass?", by: "rules-then-jev", point: "exit",
    rule: { when: [{ kinds: ["bug"] }], answer: "no", otherwise: "yes" } },
  { ...pos, id: "end", kind: "end", title: "End", sub: "" },
], links: [
  { id: "first", from: "start", to: "gate", on: "next" },
  { id: "approved", from: "gate", to: "team", on: "approved" },
  { id: "verify", from: "team", to: "cmd", on: "next" },
  { id: "done", from: "cmd", to: "end", on: "next" },
  { id: "pass", from: "decision", to: "end", on: "yes" },
  { id: "revise", from: "decision", to: "team", on: "no" },
] });
let root: string;
let namespace: string;
let now: string;
let items: WorkItems;
let state: FactoryState;
let events: EventLog;
let writer: FactoryWriter;
let project: EngineProject;
let starts: LaunchRequest[];

function reopen() {
  items = new WorkItems(namespace, { stateRoot: root });
  events = new EventLog(namespace, { stateRoot: root });
  writer = new FactoryWriter(items, events, () => now);
  state = new FactoryState(root, namespace, { items, writer });
}

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-start-hold-"));
  namespace = join(root, "conductor");
  now = local(1, 21);
  starts = [];
  const settings = defaultFactorySettings();
  settings.quietHours = hours;
  settings.gates.escalateAfterHours = 2;
  settings.capacity.perWorkstream[workstream] = 4;
  project = { root, settings, flows: { [workstream]: { flow } } };
  reopen();
  await new CommandResults(namespace, () => Date.parse(now), root, undefined, { bootstrap: async () => true }).initialize();
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

function engine(overrides: Partial<EngineDeps> = {}) {
  const reconcile = createQuietReconciler({ dir: namespace, items, events });
  const deps = { items, writer, state, project: async () => project, clock: () => now };
  const start: NonNullable<EngineDeps["start"]> = async (request) => {
    starts.push(request);
    if (request.effect.type === "start-stage") {
      return { kind: "stage", leadId: `lead-${starts.length}`, workspacePath: root,
        runId: request.successorRunId ?? `R${String(starts.length).padStart(8, "0")}` };
    }
    return { kind: "command", handle: { terminalId: `cmd-${starts.length}`, line: "printf done", token: "token", startedAt: 0, timeoutMinutes: 10 } };
  };
  const journal = new CommandResults(namespace, () => Date.parse(now), root, undefined, { bootstrap: async () => true });
  const runner = new CommandRunner({ runInTerminal: async () => `cmd-${starts.length + 1}`, readTerminal: async () => [],
    terminalAlive: async () => true, closeTerminal: async () => {} }, () => Date.parse(now), journal);
  const commandAdmission: NonNullable<EngineDeps["commandAdmission"]> = async (request, lease, admission) => {
    if (request.effect.type !== "run-command" || request.effect.source !== "inline" || admission.state === "reconcile") return null;
    const effect = request.effect;
    const context: CommandContext = { projectId, commandId: `inline:${effect.id}`, invocationId: admission.invocationId,
      trigger: "block", actor: "conductor", resultPolicy: "exit-only" };
    const claim = { kind: "engine" as const, itemId: request.item.id, effectId: effect.id, visit: effect.visit };
    const cwd = await realpath(root);
    await journal.prepareFlowDispatch(context, claim, cwd, lease, admission.state, true);
    const handle = await runner.startAdmittedFlow({ path: cwd, projectRoot: root, oneOff: effect.line, context }, {
      reserveTarget: target => journal.reserveTarget(context, target, lease),
      dispatch: () => journal.fenceFlowDispatch(context, claim, lease, admission.state === "waiting"
        ? { state: "waiting", persistFence: admission.persistFence } : { state: "fenced" }),
      authorized: () => true, accepted: handle => journal.acceptFlowReceipt(context, handle, lease),
    });
    starts.push(request);
    return { kind: "command", handle };
  };
  const driver = createEngine({ ...deps, quiet: { read: async () => project.settings.quietHours, roots: async () => [{ projectId, root }], reconcile }, start, commandAdmission, ...overrides });
  driver.onTick("gate-pass", () => gatePass({ ...deps, reconcileQuiet: reconcile }));
  return driver;
}

async function enter(block: string, at = now) {
  const item = await items.create({ title: block, projectId, kind: "bug", source: "manual" }, at);
  const entered = step({ ...project, itemId: item.id, projectId, at }, null,
    { type: "enter", receiptId: `entry-${item.id}`, workstream, block, at });
  return items.setFlowState(item.id, entered.state, entered.status, at, { expectedRevision: 0, openVisit: { workstream, stage: block } });
}

it("recovers a factory with quiet hours never enabled without taking the admission lock", async () => {
  project.settings.quietHours = { ...hours, enabled: false };
  const driver = engine();
  await items.withFlowLock(async () => { await driver.recover(); });
  expect((await events.list()).events).toEqual([]);
});

it("reports all four cases, exposes quiet time independently of pause, and exempts only automatic limit starts", async () => {
  const inside = new Date(local(2, 1));
  const outside = new Date(local(2, 7));
  let paused = false;
  const deps = { state: { isPaused: async () => ({ ok: true as const, paused, since: null, resume: null }) }, quietHours: hours };
  expect(await startHold(deps, projectId, outside)).toEqual({ held: false });
  expect(await startHold(deps, projectId, inside)).toEqual({ held: true, reason: "quiet-hours", until: local(2, 7) });
  expect(await startHold(deps, projectId, inside, { cause: "limit" })).toEqual({ held: false });
  paused = true;
  for (const date of [inside, outside]) {
    expect(await startHold(deps, projectId, date)).toEqual({ held: true, reason: "paused", until: null });
  }
  expect(await startHold(deps, projectId, inside, { cause: "limit" })).toEqual({ held: true, reason: "paused", until: null });
  expect(await quietNow(deps, projectId, inside)).toEqual({ active: true, until: local(2, 7) });
});

it("starts queued stages and commands together in visit-time then item-id order at the first daylight tick", async () => {
  now = local(2, 1);
  const late = await items.create({ title: "Routed", projectId, kind: "bug", source: "manual" }, local(2, 0));
  const receipt = await items.route(late.id, { origin: "intake", operationId: "queued-through-quiet", projectId }, local(2, 0), () => ({
    outcome: { outcome: "routed", target: { workstream, block: "team" }, via: "rule", reason: "Routed" }, stage: "team",
  }));
  await writer.recordOnce(receipt.auditKey, receipt.event, receipt.at);
  await items.acknowledgeRoute(receipt);
  // Same visit time and distinct item ids; stage them sequentially so neither setup write contends on the namespace lock.
  const tied = [await enter("cmd", local(1, 23)), await enter("team", local(1, 23))];
  const driver = engine();
  await driver.tick();
  expect(starts).toEqual([]);
  expect((await items.get(late.id))?.flow).toBeNull();
  for (const { id } of [late, ...tied]) expect((await items.routeSnapshot(id))?.launch).toBeFalsy();
  reopen();
  now = local(2, 7);
  const restarted = engine();
  await restarted.tick();
  await restarted.tick();
  expect(starts.map(({ item }) => item.id)).toEqual([...tied.map(({ id }) => id).sort(), late.id]);
});

it.each([
  ["wait ends inside quiet", local(1, 21, 30), local(2, 6), 0],
  ["wait crosses quiet end", local(2, 6), local(2, 8), 1],
  ["wait contains quiet", local(1, 21, 30), local(2, 8), 1],
  ["wait after quiet", local(2, 8), local(2, 9), 1],
] as const)("preserves real quiet reset with role %s across restart", async (_label, start, end, excludedHours) => {
  const item = await enter("team");
  const driver = engine();
  await driver.tick();
  const active = (await items.get(item.id))!;
  const runId = currentVisit(active)!.runId!;
  let runs = new Store(namespace);
  await runs.load();
  await runs.create({ ...createRun({ id: runId, mode: "team", workspaceId: "w", leadAgentId: "lead", title: "Stage", now,
    factoryLink: { itemId: item.id, projectId, workstream, block: "team", reworkRound: 1 } }),
    startChecks: { tester: { state: "running", tries: 1, at: start, detail: "wait", boardSeq: 0,
      token: JSON.stringify({ admission: { invocationId: "op", commandId: "unit", until: Date.parse(end) } }) } } });
  now = local(2, 3);
  await driver.tick();
  reopen();
  runs = new Store(namespace);
  await runs.load();
  const reconcile = createQuietReconciler({ dir: namespace, items, events });
  const deps = { items, writer, state, project: async () => project, clock: () => now, reconcileQuiet: reconcile, runs };
  now = new Date(Date.parse(local(2, 7)) + (2 + excludedHours) * 3_600_000).toISOString();
  await gatePass(deps);
  expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { clockFrom: local(2, 7) } });
  now = new Date(Date.parse(now) + 1).toISOString();
  await gatePass(deps);
  expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "stage-time" } } });
});

it("keeps an open role admission wait past the quiet reset across restart", async () => {
  const item = await enter("team");
  const driver = engine();
  await driver.tick();
  const runId = currentVisit((await items.get(item.id))!)!.runId!;
  let runs = new Store(namespace);
  await runs.load();
  await runs.create({ ...createRun({ id: runId, mode: "team", workspaceId: "w", leadAgentId: "lead", title: "Stage", now,
    factoryLink: { itemId: item.id, projectId, workstream, block: "team", reworkRound: 1 } }),
    startChecks: { tester: { state: "running", tries: 1, at: local(1, 21, 30), detail: "wait", boardSeq: 0,
      token: JSON.stringify({ admission: { invocationId: "op", commandId: "unit" } }) } } });
  now = local(2, 3);
  await driver.tick();
  reopen();
  runs = new Store(namespace);
  await runs.load();
  const reconcile = createQuietReconciler({ dir: namespace, items, events });
  now = local(2, 12);
  await gatePass({ items, writer, state, project: async () => project, clock: () => now, reconcileQuiet: reconcile, runs });
  expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { clockFrom: local(2, 7) } });
  expect(runs.get(runId)?.startChecks?.tester.state).toBe("running");
});

it("times a gate from the real quiet floor plus only the fenced part of a role wait after it", async () => {
  const item = await enter("gate");
  const runId = "R00000001";
  await items.setFlowState(item.id, { ...item.flow!, awaiting: { ...item.flow!.awaiting!, runId } }, item.status, now);
  let runs = new Store(namespace);
  await runs.load();
  const token = (until?: number) => JSON.stringify({ admission: { invocationId: "op", commandId: "unit", until } });
  await runs.create({ ...createRun({ id: runId, mode: "team", workspaceId: "w", leadAgentId: "lead", title: "Stage", now,
    factoryLink: { itemId: item.id, projectId, workstream, block: "gate", reworkRound: 1 } }),
    startChecks: { tester: { state: "running", tries: 1, at: local(2, 6), detail: "wait", boardSeq: 0, token: token() } } });
  const check = () => gatePass({ items, writer, state, project: async () => project, clock: () => now, runs,
    reconcileQuiet: createQuietReconciler({ dir: namespace, items, events }) });
  now = local(2, 6);
  await check();
  reopen();
  runs = new Store(namespace);
  await runs.load();
  now = local(2, 8);
  await check();
  expect(await items.get(item.id)).toMatchObject({ status: "needs", flow: { clockFrom: local(2, 7) } });
  await runs.mutate(runId, run => ({ ...run, startChecks: { tester: { ...run.startChecks!.tester!, token: token(Date.parse(now)) } } }));
  reopen();
  runs = new Store(namespace);
  await runs.load();
  now = new Date(Date.parse(local(2, 10)) - 1).toISOString();
  await check();
  expect((await items.get(item.id))?.status).toBe("needs");
  now = local(2, 10);
  await check();
  expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "gate-timeout" } } });
});

it.each([true, false])("stamps actual expiry once before timing gates and stages (worker saw quiet entry: %s)", async (sawEntry) => {
  const gate = await enter("gate");
  const stage = await enter("team");
  let driver = engine();
  await driver.tick();
  if (sawEntry) {
    now = local(2, 3);
    await driver.tick();
    expect(await items.get(gate.id)).toMatchObject({ status: "needs", flow: { awaiting: { code: "gate-waiting" } } });
    expect(await items.get(stage.id)).toMatchObject({ status: "working" });
    expect((await events.list({})).events.filter((row) => row.projectId === projectId && row.action === "quiet-started")).toHaveLength(1);
  }
  reopen();
  driver = engine();
  now = local(2, 8);
  await driver.recover();
  await driver.tick();
  expect(await items.get(gate.id)).toMatchObject({ status: "needs", flow: { clockFrom: local(2, 7) } });
  expect(await items.get(stage.id)).toMatchObject({ status: "working", flow: { clockFrom: local(2, 7) } });
  now = local(2, 9, 1);
  await driver.tick();
  expect(await items.get(gate.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "gate-timeout" } } });
  expect(await items.get(stage.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "stage-time" } } });
  const rows = (await events.list({})).events.filter(({ projectId: id, action }) => id === projectId && (action === "quiet-started" || action === "quiet-ended"));
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: "quiet-started", at: local(1, 22), projectId, data: { heldCount: 0, until: local(2, 7) } }),
    expect.objectContaining({ action: "quiet-ended", at: local(2, 7), projectId, data: { heldCount: 0 } }),
  ]));
  expect(rows).toHaveLength(2);
});

it("replays an interrupted in-window schedule edit with distinct edges and the original edit floor", async () => {
  const gate = await enter("gate");
  const driver = engine();
  await driver.tick();
  now = local(1, 22);
  await driver.tick();
  now = local(1, 23);
  project.settings.quietHours = { ...hours, to: "08:00" };
  const append = events.appendOnce.bind(events);
  vi.spyOn(events, "appendOnce").mockImplementation(async (...args) => {
    if (args[1].action === "quiet-started" && args[1].data?.until === local(2, 8)) throw new Error("interrupted quiet settings checkpoint");
    return append(...args);
  });
  await expect(driver.recover()).rejects.toThrow("interrupted quiet settings checkpoint");
  expect(await items.get(gate.id)).toMatchObject({ flow: { clockFrom: local(1, 23) } });

  reopen();
  now = local(2, 0);
  const restarted = engine();
  await restarted.recover();
  await restarted.tick();
  expect(await items.get(gate.id)).toMatchObject({ status: "needs", flow: { clockFrom: local(1, 23) } });
  now = local(2, 8, 30);
  await restarted.tick();
  await restarted.tick();
  expect(await items.get(gate.id)).toMatchObject({ status: "needs", flow: { clockFrom: local(2, 8) } });
  const rows = (await events.list({})).events.filter(({ action }) => action === "quiet-started" || action === "quiet-ended").reverse();
  expect(rows.map(({ action, at, data }) => [action, at, data?.until])).toEqual([
    ["quiet-started", local(1, 22), local(2, 7)],
    ["quiet-ended", local(1, 23), undefined],
    ["quiet-started", local(1, 23), local(2, 8)],
    ["quiet-ended", local(2, 8), undefined],
  ]);
});

it("records an owner gate decision during quiet hours but holds its continuation with quiet-specific copy", async () => {
  const gate = await enter("gate");
  const driver = engine();
  await driver.tick();
  now = local(1, 22);
  const approvals = new ApprovalService(namespace, { stateRoot: root, writer, clock: () => now,
    openVisit: async (repo, itemId, blockId) => {
      const item = await items.get(itemId);
      const visit = item && currentVisit(item);
      return item?.projectId === repo && visit?.stage === blockId ? visit.at : null;
    } });
  const service = createGateService({ items, state, writer, approvals, project: async () => project, clock: () => now });
  const visit = currentVisit(gate)!;
  const request = { itemId: gate.id, workstream, block: visit.stage, visit: gate.flow!.visit!, visitAt: visit.at };
  const operation = { operationId: "approved-while-quiet", projectId, principal: { type: "owner", via: "panel", osUser: "owner" } } as const;
  expect(await service.approve(request, operation)).toMatchObject({ flow: { held: { reason: "quiet-hours" } } });
  await driver.tick();
  expect(starts).toEqual([]);
  const rows = (await events.list({ itemId: gate.id })).events;
  expect(rows).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: "gate-approved" }),
    expect.objectContaining({ action: "held", text: expect.stringContaining("quiet hours") }),
  ]));
  expect(rows.find(({ action }) => action === "held")?.text).not.toContain("paused");
  now = local(2, 7);
  await driver.tick();
  expect(starts.map(({ item }) => item.id)).toEqual([gate.id]);
});

const from = { agent: "omp", model: "provider/fast", effort: null } as const;
const to = { agent: "claude", model: "sonnet", effort: null } as const;
const leadId = "lead-1";
const runId = "R00000001";

async function limitedStage() {
  const runs = new Store(namespace);
  await runs.load();
  const replacement = { runs, busy: vi.fn(async () => null), closeLead: vi.fn(async () => {}) };
  const driver = engine({ replacement });
  const item = await enter("team");
  await driver.tick();
  await runs.setLead({ terminalId: leadId, workspaceId: "workspace", path: root, projectId, projectName: "Delivery",
    source: { kind: "inline" }, team: PRESET_TEAMS[0]!.team, mode: null, locked: "team", brief: null, roles: [],
    agentSessionId: null, createdAt: now, endedAt: null,
    factory: { itemId: item.id, blockId: "team", briefDigest: "fixture", visitAt: now } });
  await runs.create(createRun({ id: runId, leadAgentId: leadId, workspaceId: "workspace", mode: "team", title: "Work",
    factoryLink: { itemId: item.id, projectId, workstream, block: "team", reworkRound: 1 }, now }));
  return { item, driver, replacement, runs };
}

it("restarts a limited lead automatically inside quiet hours exactly once without spending another try", async () => {
  const { item, driver, replacement } = await limitedStage();
  now = local(2, 1);
  await driver.handle(item.id, { type: "lead-limited", leadId, runId, visit: item.flow!.visit!,
    from, to, hold: false, reason: "Lead hit its limit", at: now });
  await driver.tick();
  await driver.tick();
  expect(starts.map(({ cause, model }) => ({ cause, model }))).toEqual([
    { cause: undefined, model: undefined }, { cause: "limit", model: to },
  ]);
  expect(await items.get(item.id)).toMatchObject({ flow: { tries: item.flow!.tries } });
  expect(replacement.closeLead).toHaveBeenCalledTimes(1);
});

it.each([
  { code: "out-of-credits", closed: false },
  { code: "out-of-credits", closed: true },
  { code: "agent-off", closed: false },
  { code: "decision-held", closed: false },
] as const)("holds owner Retry when $code and predecessor closed=$closed, then starts once", async ({ code, closed }) => {
  const { item, driver, runs } = await limitedStage();
  const visit = currentVisit(item)!;
  now = local(2, 1);
  if (closed) await runs.mutate(runId, (run) => endRun(run, { endReason: "lead-closed", now, lead: { outcome: "failed", note: "Limited" } }));
  const current = (await items.get(item.id))!;
  await items.setFlowState(item.id, { ...current.flow!, pendingEffect: null, awaiting: {
    kind: code === "decision-held" ? "decision" : "escalation", code, at: now, reason: "Lead cannot continue", runId,
    ...(code === "decision-held" && { point: "stuck" }),
    continuation: { kind: "same-stage", target: { workstream, block: "team" } },
  } }, code === "decision-held" ? "waiting" : "escalated", now);
  const approvals = new ApprovalService(namespace, { stateRoot: root, writer, clock: () => now, openVisit: async () => visit.at });
  const service = createGateService({ items, state, writer, approvals, project: async () => project, clock: () => now, runs,
    retryModels: { limitedLead: async () => runs.lead(leadId), recommend: async () => ({ next: to, why: null }),
      select: async () => to, modelBlockReason: () => undefined } });
  const request = { itemId: item.id, workstream, block: "team", visit: item.flow!.visit!, visitAt: visit.at, escalatedAt: now };
  const owner = { operationId: "retry-during-quiet", projectId, principal: { type: "owner", via: "panel", osUser: "owner" } } as const;
  expect(await service.retry(request, owner)).toMatchObject({ flow: { held: { reason: "quiet-hours" }, pendingEffect: null } });
  await driver.tick();
  expect(starts).toHaveLength(1);
  now = local(2, 7);
  await driver.tick();
  await driver.tick();
  expect(starts).toHaveLength(2);
  expect(starts[1]).toMatchObject({ item: { id: item.id }, cause: code === "agent-off" ? "agent-off" : "limit", model: to });
});

it("runs a queued decision only after expiry and respects an in-flight decision's rework hold", async () => {
  const prior = await enter("decision");
  let verdict = false;
  const decide = vi.fn<NonNullable<Parameters<typeof createStageObserver>[0]["decide"]>>(async (item) => {
    const effect = item.flow!.pendingEffect!;
    return verdict && item.id === prior.id ? { type: "decision", visit: effect.visit, answer: "no", by: "rule", detail: "Revise" } : null;
  });
  const runs = new Store(namespace);
  const driver = engine({ observe: createStageObserver({ runs, terminalAlive: async () => true, decide }) });
  await driver.tick();
  now = local(2, 1);
  verdict = true;
  const queued = await enter("decision");
  await driver.tick();
  expect(decide.mock.calls.map(([item]) => item.id)).toEqual([prior.id, prior.id]);
  expect(await items.get(prior.id)).toMatchObject({ flow: { held: { reason: "quiet-hours", next: { block: "team" } } } });
  expect((await items.get(queued.id))?.flow?.pendingEffect?.started).toBeFalsy();
  expect(starts).toEqual([]);
  now = local(2, 7);
  await driver.tick();
  expect(decide.mock.calls.at(-1)?.[0].id).toBe(queued.id);
  expect(starts.map(({ item }) => item.id)).toEqual([prior.id]);
});

it("polls an admitted command and a closed team's PR check during quiet hours without starting the next command", async () => {
  const loaded = project.flows[workstream]!;
  if ("error" in loaded) throw new Error(loaded.error);
  project.flows = { [workstream]: { flow: FlowSchema.parse({ ...loaded.flow, blocks: loaded.flow.blocks.map((block) =>
    block.kind === "team" ? { ...block, exit: { by: "pr-checks" } } : block) }) } };
  const { item: stage, runs } = await limitedStage();
  const cmd = await enter("cmd");
  let finish = false;
  const poll = vi.fn(async () => finish ? { ok: true, exitCode: 0, timedOut: false, durationMs: 200, output: "done" } : null);
  const pollChecks = vi.fn<NonNullable<Parameters<typeof createStageObserver>[0]["pollChecks"]>>(async (item) => ({
    type: "exit-result", visit: item.flow!.visit!, effectId: item.flow!.pendingEffect!.id, result: "pass", detail: "Checks passed",
  }));
  const driver = engine({ observe: createStageObserver({ runs, terminalAlive: async () => true, commands: { poll }, pollChecks }) });
  await driver.tick();
  const receipt = (await items.routeSnapshot(cmd.id))!.launch!.receipt!;
  if (receipt.kind !== "command" || !receipt.handle.context) throw new Error("Missing inline receipt");
  now = local(2, 1);
  finish = true;
  expect(await factoryStaffingAllowed(items, state, runs.get(runId)!, now)).toBe(true);
  await runs.mutate(runId, (run) => endRun(run, { endReason: "lead-closed", now, lead: { outcome: "done", note: "PR ready" } }));
  await driver.tick();
  await driver.tick();
  const journal = new CommandResults(namespace, () => Date.parse(now), root, undefined, { bootstrap: async () => true });
  await journal.finish(receipt.handle.context, { exitCode: 0, timedOut: false, durationMs: 200 }, "passed");
  await journal.cleanup(receipt.handle, true);
  expect(poll.mock.calls.length).toBeGreaterThan(0);
  expect(pollChecks.mock.calls.map(([item]) => item.id)).toEqual([stage.id]);
  expect(await items.get(cmd.id)).toMatchObject({ flow: { held: { reason: "quiet-hours", next: { block: "end" } } } });
  expect(await items.get(stage.id)).toMatchObject({ flow: { held: { reason: "quiet-hours", next: { block: "cmd" } } } });
  expect(starts.map(({ item }) => item.id)).toEqual([stage.id, cmd.id]);
  now = local(2, 7);
  await driver.tick();
  expect(starts.map(({ item }) => item.id)).toEqual([stage.id, cmd.id, stage.id]);
  expect(await items.get(cmd.id)).toMatchObject({ status: "shipped" });
});
