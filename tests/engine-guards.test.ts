import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRun, endRun } from "../src/shared/collab";
import { step } from "../src/shared/engine";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FlowSchema } from "../src/shared/workstream-flow";
import { currentVisit, type WorkItem } from "../src/shared/work-items";
import { ApprovalService } from "../src/worker/approvals";
import { createEngine, createStageObserver, type EngineDeps, type EngineProject, type LaunchRequest } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createGateService } from "../src/worker/gates";
import { createQuietReconciler } from "../src/worker/start-hold";
import { StageRefused } from "../src/worker/stage-runner";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { SHARED_SAVE_WAIT_MS } from "../src/worker/work-lock";

const initial = "2026-12-01T00:00:00.000Z";
const later = "2026-12-01T04:00:00.000Z";
const projectId = "project-a";
const home = "delivery";
const position = { x: 0, y: 0 };
const graph = FlowSchema.parse({ version: 1, name: "Delivery", color: "#123456", blocks: [
  { ...position, id: "start", kind: "start", title: "Start", sub: "" },
  { ...position, id: "plan", kind: "gate", title: "Plan", purpose: "plan", who: "owner" },
  { ...position, id: "team", kind: "team", title: "Work", team: "builder", skills: [], exit: { by: "checks" } },
  { ...position, id: "review", kind: "gate", title: "Review", purpose: "review", who: "owner" },
  { ...position, id: "command", kind: "command", title: "Verify", mode: "run", oneOff: "printf done" },
  { ...position, id: "release", kind: "gate", title: "Release", purpose: "release", who: "owner" },
  { ...position, id: "end", kind: "end", title: "End", sub: "" },
], links: [
  { id: "first", from: "start", to: "plan", on: "next" },
  { id: "plan-work", from: "plan", to: "team", on: "approved" },
  { id: "review-work", from: "team", to: "review", on: "next" },
  { id: "review-verify", from: "review", to: "command", on: "approved" },
  { id: "after-verify", from: "command", to: "release", on: "next" },
  { id: "release-ship", from: "release", to: "team", on: "approved" },
] });
let root: string;
let namespace: string;
let items: WorkItems;
let state: FactoryState;
let log: EventLog;
let writer: FactoryWriter;
let current: EngineProject;
let now: string;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-engine-guards-"));
  namespace = join(root, "conductor");
  items = new WorkItems(namespace, { stateRoot: root, waitMs: SHARED_SAVE_WAIT_MS });
  state = new FactoryState(root, namespace, undefined, SHARED_SAVE_WAIT_MS);
  log = new EventLog(namespace, { stateRoot: root, waitMs: SHARED_SAVE_WAIT_MS });
  now = initial;
  writer = new FactoryWriter(items, log, () => now);
  current = { root, settings: defaultFactorySettings(), flows: { [home]: { flow: graph } } };
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

function latch() {
  let release!: () => void;
  const wait = new Promise<void>((ready) => { release = ready; });
  return { wait, release };
}

function driver(overrides: Partial<EngineDeps> = {}) {
  return createEngine({ items, state, writer, project: async () => current, clock: () => now, ...overrides });
}

function gates() {
  const approvals = new ApprovalService(namespace, { stateRoot: root, writer, clock: () => now,
    openVisit: async (repo, itemId, blockId) => {
      const item = await items.get(itemId);
      const visit = item && currentVisit(item);
      return item?.projectId === repo && visit?.stage === blockId ? visit.at : null;
    } });
  return createGateService({ items, state, writer, approvals, project: async () => current, clock: () => now });
}

async function enter(block: string, workstream = home, at = initial) {
  const item = await items.create({ title: `${workstream}/${block}`, projectId, kind: "bug", source: "manual" }, at);
  const result = step({ ...current, itemId: item.id, projectId, at }, null,
    { type: "enter", receiptId: `entry-${item.id}`, block, workstream, at });
  return items.setFlowState(item.id, result.state, result.status, at, { expectedRevision: 0, openVisit: { workstream, stage: block } });
}

function owner(operationId: string) {
  return { operationId, projectId, principal: { type: "owner", via: "panel", osUser: "owner" } } as const;
}

function gateVisit(item: WorkItem) {
  const visit = currentVisit(item)!;
  return { itemId: item.id, workstream: visit.workstream, block: visit.stage, visit: item.flow!.visit!, visitAt: visit.at };
}

const commandReceipt = { kind: "command", handle: { terminalId: "terminal", line: "printf done", token: "token", startedAt: 0, timeoutMinutes: 10 } } as const;

const from = { agent: "omp", model: "provider/fast", effort: "high" } as const;
const to = { agent: "claude", model: "sonnet", effort: "low" } as const;

async function limitedStage() {
  const runs = new Store(namespace);
  await runs.load();
  const item = await enter("team");
  const originalStart = vi.fn(async () => ({ kind: "stage" as const, leadId: "old-lead", workspacePath: root, runId: "R00000001" }));
  await driver({ start: originalStart }).tick();
  await runs.setLead({ terminalId: "old-lead", workspaceId: "workspace", path: root, projectId, projectName: "Delivery",
    source: { kind: "inline" }, team: PRESET_TEAMS[0]!.team, mode: null, locked: "team", brief: null, roles: [],
    agentSessionId: null, createdAt: initial, endedAt: null,
    factory: { itemId: item.id, blockId: "team", briefDigest: "fixture", visitAt: initial } });
  await runs.create(createRun({ id: "R00000001", leadAgentId: "old-lead", workspaceId: "workspace", mode: "team", title: "Work",
    factoryLink: { itemId: item.id, projectId, workstream: home, block: "team", reworkRound: 1 }, now: initial }));
  const busy = vi.fn(async () => null as string | null);
  const closeLead = vi.fn(async () => {});
  const replacement = { runs, busy, closeLead };
  const input = { type: "lead-limited", leadId: "old-lead", runId: "R00000001", visit: item.flow!.visit!,
    from, to, hold: false, reason: "Lead hit its limit", at: initial } as const;
  return { item, runs, busy, closeLead, replacement, input };
}

it.each([
  ["recover", "roots"], ["tick", "roots"], ["recover", "checkpoint"], ["tick", "checkpoint"],
] as const)("%s restores a parked run's fence even when quiet %s fails", async (entry, failure) => {
  const { item, runs, replacement, input } = await limitedStage();
  vi.spyOn(runs, "mutate").mockRejectedValueOnce(new Error("Interrupted before recording the run fence"));
  await expect(driver({ replacement }).handle(item.id, { ...input, hold: true, to: null }))
    .rejects.toThrow("Interrupted before recording the run fence");
  expect(await items.get(item.id)).toMatchObject({ status: "waiting", flow: { awaiting: { code: "decision-held", runId: input.runId } } });

  const reopened = new Store(namespace);
  await reopened.load();
  expect(reopened.get(input.runId)?.restarting).toBeFalsy();
  const queued = await enter("team");
  const start = vi.fn();
  const checkpoint = join(namespace, "quiet-hours.json");
  if (failure === "checkpoint") await writeFile(checkpoint, "{", { mode: 0o600 });
  const rootError = new Error("Cannot list local factory projects");
  const engine = driver({ replacement: { ...replacement, runs: reopened }, start, quiet: {
    roots: async () => {
      if (failure === "roots") throw rootError;
      return [{ projectId, root }];
    },
    read: async () => current.settings.quietHours,
    reconcile: createQuietReconciler({ dir: namespace, items, events: log }),
  } });

  await expect(engine[entry]()).rejects.toThrow(failure === "roots" ? rootError.message : SyntaxError);
  expect(reopened.get(input.runId)).toMatchObject({ status: "active", restarting: true });
  expect(start).not.toHaveBeenCalled();
  expect((await items.get(queued.id))?.flow?.pendingEffect?.started).toBeFalsy();
  if (failure === "checkpoint") expect(await readFile(checkpoint, "utf8")).toBe("{");
});

it("keeps a busy replacement pending and fences the predecessor's close from the observer", async () => {
  const { item, runs, busy, replacement, input } = await limitedStage();
  busy.mockResolvedValue("builder");
  const start = vi.fn(async () => ({ kind: "stage" as const, leadId: "new-lead", workspacePath: root }));
  const engine = driver({ replacement, start, observe: createStageObserver({ runs, terminalAlive: async () => true }) });
  await engine.handle(item.id, input);
  await runs.mutate(input.runId, (run) => endRun(run, { endReason: "lead-closed", now: later, lead: { outcome: "done", note: "Old lead finished" } }));
  await engine.observeItem(item.id);
  await engine.tick();
  expect(start).not.toHaveBeenCalled();
  expect(await items.get(item.id)).toMatchObject({ flow: { replacement: { state: "pending", predecessorRunId: input.runId } } });
  expect((await log.list({ itemId: item.id })).events.filter(({ action }) => action === "finished")).toEqual([]);
});

it("persists a paused replacement and starts it once after resume without spending a try", async () => {
  const { item, runs, replacement, input } = await limitedStage();
  await state.setPaused(projectId, true, initial);
  const start = vi.fn(async (_request: LaunchRequest) => ({ kind: "stage" as const, leadId: "new-lead", workspacePath: root }));
  const engine = driver({ replacement, start });
  const tries = (await items.get(item.id))!.flow!.tries;
  await engine.handle(item.id, input);
  await engine.tick();
  const pending = (await items.get(item.id))!.flow!.replacement!;
  expect(pending).toMatchObject({ state: "pending", predecessorRunId: input.runId, to });
  expect(start).not.toHaveBeenCalled();
  now = later;
  await engine.resume(projectId, (await state.prepareResumeId(projectId, "restart"))!);
  await engine.tick();
  await engine.tick();
  expect(start).toHaveBeenCalledTimes(1);
  expect(start.mock.calls[0]![0]).toMatchObject({ model: to, cause: "limit", successorRunId: pending.successorRunId });
  expect((await items.get(item.id))!.flow!.tries).toEqual(tries);
  expect(runs.get(input.runId)).toMatchObject({ status: "closed", endReason: "replaced", supersededBy: pending.successorRunId });
});

it("fails a replacement after a member remains busy for ten minutes without closing the predecessor", async () => {
  const { item, runs, busy, replacement, input } = await limitedStage();
  busy.mockResolvedValue("builder");
  const start = vi.fn(async () => ({ kind: "stage" as const, leadId: "new-lead", workspacePath: root }));
  const engine = driver({ replacement, start });
  await engine.handle(item.id, input);
  await engine.tick();
  now = new Date(Date.parse(initial) + 10 * 60_000).toISOString();
  await engine.tick();
  expect(start).not.toHaveBeenCalled();
  expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: {
    replacement: { state: "failed" }, awaiting: { code: "out-of-credits", reason: expect.stringContaining("builder"),
      continuation: { kind: "same-stage" } } } });
  expect(runs.get(input.runId)).toMatchObject({ status: "active", restarting: true });
  expect((await log.list({ itemId: item.id })).events.filter(({ action }) => action === "finished")).toEqual([]);
});

it.each(["accepted", "not-accepted", "indeterminate"] as const)(
  "reconciles a reserved replacement after restart when lookup is %s",
  async (answer) => {
    const { item, runs, replacement, input } = await limitedStage();
    const engine = driver({ replacement });
    await engine.handle(item.id, input);
    const pending = (await items.get(item.id))!.flow!.replacement!;
    const snapshot = (await items.routeSnapshot(item.id))!;
    const effect = snapshot.item.flow!.pendingEffect!;
    await items.setFlowState(item.id, snapshot.item.flow!, snapshot.item.status, initial, {
      expectedRevision: snapshot.revision,
      launch: { effectId: effect.id, visit: effect.visit, at: initial, successorRunId: pending.successorRunId },
    });
    items = new WorkItems(namespace, { stateRoot: root });
    const receipt = { kind: "stage" as const, leadId: "new-lead", workspacePath: root };
    const lookup = vi.fn(async (_request: LaunchRequest) => answer === "accepted" ? { status: "accepted" as const, receipt } : { status: answer });
    const start = vi.fn(async (_request: LaunchRequest) => receipt);
    const recovered = driver({ replacement, lookup, start });
    await recovered.recover();
    await recovered.tick();
    await recovered.tick();
    expect(lookup).toHaveBeenCalled();
    expect(lookup.mock.calls[0]![0]).toMatchObject({ successorRunId: pending.successorRunId });
    expect(start).toHaveBeenCalledTimes(answer === "not-accepted" ? 1 : 0);
    if (answer === "indeterminate") {
      expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: { replacement: { state: "failed" },
        awaiting: { code: "lead-never-started" } } });
      expect(runs.get(input.runId)?.status).toBe("active");
    } else {
      expect(runs.get(input.runId)).toMatchObject({ status: "closed", endReason: "replaced", supersededBy: pending.successorRunId });
      expect((await items.get(item.id))!.flow!.replacement).toBeFalsy();
    }
    expect((await log.list({ itemId: item.id })).events.filter(({ action }) => action === "finished")).toEqual([]);
  },
);

it.each(["agent-off", "lead-never-started", "invalid_settings"] as const)(
  "keeps the predecessor open and fences normal closure after definitive refusal %s", async (code) => {
    const { item, runs, replacement, input } = await limitedStage();
    const start = vi.fn(async () => { throw new StageRefused(`Refused: ${code}`, code); });
    const engine = driver({ replacement, start, observe: createStageObserver({ runs, terminalAlive: async () => false }) });
    await engine.handle(item.id, input);
    await engine.tick();
    await engine.tick();
    expect(start).toHaveBeenCalledTimes(1);
    expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: { replacement: { state: "failed" },
      awaiting: { code: code === "agent-off" ? code : code === "invalid_settings" ? "flow-problems" : "out-of-credits", reason: `Refused: ${code}` },
      pendingEffect: null } });
    expect(runs.get(input.runId)).toMatchObject({ status: "active", restarting: true });
    expect((await log.list({ itemId: item.id })).events.filter(({ action }) => action === "finished" || action === "stage-restarted")).toEqual([]);
  },
);

it.each(["escalated", "ended", "shipped"] as const)("never starts a reserved replacement after the item is %s", async (status) => {
  const { item, replacement, input } = await limitedStage();
  const start = vi.fn();
  const engine = driver({ replacement, start });
  await engine.handle(item.id, input);
  const reservation = (await items.routeSnapshot(item.id))!;
  await items.setFlowState(item.id, reservation.item.flow!, status, initial, { expectedRevision: reservation.revision });
  await engine.tick();
  expect(start).not.toHaveBeenCalled();
});

it.each(["taken-over", "held", "stopped", "wrong-visit"] as const)("never starts a reserved replacement when %s", async (fence) => {
  const { item, runs, replacement, input } = await limitedStage();
  const start = vi.fn();
  const engine = driver({ replacement, start });
  await engine.handle(item.id, input);
  const reservation = (await items.routeSnapshot(item.id))!;
  const flow = reservation.item.flow!;
  if (fence === "stopped") {
    await runs.mutate(input.runId, (run) => ({ ...run, stop: { operationId: "stop", approvedAt: initial, phase: "claimed",
      targets: [], binding: { runId: run.id, runCreatedAt: run.createdAt, leadId: "old-lead", leadCreatedAt: initial,
        leadSessionId: null, projectId, workspaceId: "workspace", worktreePath: root } } }));
  } else {
    await items.setFlowState(item.id, { ...flow,
      ...(fence === "taken-over" && { takenOver: { at: initial, worktreePath: root } }),
      ...(fence === "held" && { held: { reason: "paused", since: initial, next: { workstream: home, block: "team" } } }),
      ...(fence === "wrong-visit" && { replacement: { ...flow.replacement!, visit: "previous-visit" } }),
    }, reservation.item.status, initial, { expectedRevision: reservation.revision });
  }
  await engine.tick();
  expect(start).not.toHaveBeenCalled();
});

it("escalates an ordinary stage refused for an off agent with a same-stage continuation", async () => {
  const item = await enter("team");
  const engine = driver({ start: async () => { throw new StageRefused("Agent claude turned off for team Build.", "agent-off"); } });
  await engine.tick();
  expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: { pendingEffect: null, awaiting: {
    code: "agent-off", reason: "Agent claude turned off for team Build.",
    continuation: { kind: "same-stage", target: { workstream: home, block: "team" } },
  } } });
});

it("does not start a command if Pause wins after the project pre-read", async () => {
  const item = await enter("command");
  const ready = latch();
  const continuation = latch();
  const start = vi.fn(async () => commandReceipt);
  const engine = driver({ start, project: async () => {
    expect(await state.isPaused(projectId)).toMatchObject({ paused: false });
    ready.release();
    await continuation.wait;
    return current;
  } });
  const pass = engine.tick();
  await ready.wait;
  await state.setPaused(projectId, true, initial);
  continuation.release();
  await pass;
  expect(start).not.toHaveBeenCalled();
  expect((await items.routeSnapshot(item.id))?.launch).toBeUndefined();
});

it("lets an admitted command finish if Pause follows its locked reservation", async () => {
  const item = await enter("command");
  const read = latch();
  const continuation = latch();
  current.reload = async () => { read.release(); await continuation.wait; return current; };
  const start = vi.fn(async () => {
    await pause;
    return commandReceipt;
  });
  const pass = driver({ start }).tick();
  await read.wait;
  const pause = state.setPaused(projectId, true, initial);
  continuation.release();
  await pass;
  expect(start).toHaveBeenCalledTimes(1);
  expect(await state.isPaused(projectId)).toMatchObject({ paused: true });
  expect(await items.get(item.id)).toMatchObject({ flow: { pendingEffect: { started: true }, awaiting: { code: "command" } } });
});

it("defers automatic Plan skip and holds Release shipping while paused, then follows both exact edges after Resume", async () => {
  const plan = await enter("plan");
  current.settings.gates.planApproval = false;
  current.flows = { ...current.flows, release: { flow: graph } };
  await state.setPaused(projectId, true, initial);
  const release = await enter("release", "release");
  const gate = gates();
  expect(await gate.approve(gateVisit(release), owner("release"))).toMatchObject({ status: "open", flow: { held: { next: { block: "team" } } } });
  const start = vi.fn(async () => ({ kind: "stage", leadId: "lead", workspacePath: root }) as const);
  const engine = driver({ start });
  await engine.tick();
  expect(await items.get(plan.id)).toMatchObject({ status: "needs", flow: { block: "plan" } });
  expect((await log.list({ itemId: release.id })).events.some(({ action }) => action === "shipped")).toBe(false);
  now = later;
  await engine.resume(projectId, (await state.prepareResumeId(projectId, "resume"))!);
  expect(start).not.toHaveBeenCalled();
  await engine.tick();
  expect(await items.get(release.id)).toMatchObject({ status: "shipped" });
  expect(await items.get(plan.id)).toMatchObject({ flow: { gateOutcome: { decision: "skipped" } } });
  expect((await log.list({ itemId: plan.id })).events.filter(({ action }) => action === "gate-skipped")).toHaveLength(1);
  expect((await log.list({ itemId: release.id })).events.filter(({ action }) => action === "shipped")).toHaveLength(1);
});

it("finishes an interrupted Resume with all clock floors before allowing any host starts", async () => {
  const work = await enter("command");
  current.flows = { ...current.flows, other: { flow: graph } };
  const review = await enter("review", "other");
  await state.setPaused(projectId, true, initial);
  now = later;
  const resumeId = (await state.prepareResumeId(projectId, "interrupted"))!;
  await state.beginResume(projectId, resumeId, later);
  const orig = items.withFlowLock.bind(items);
  const interruption = vi.spyOn(items, "withFlowLock").mockImplementation((callback) => orig((save, lease) =>
    callback(async (...args) => { await save(...args); throw new Error("crash after first persisted clock"); }, lease)));
  await expect(driver().resume(projectId, resumeId)).rejects.toThrow("crash after first persisted clock");
  interruption.mockRestore();
  expect(await state.isPaused(projectId)).toMatchObject({ paused: true, resume: { operationId: resumeId, startedAt: later } });
  items = new WorkItems(namespace, { stateRoot: root });
  const start = vi.fn(async () => commandReceipt);
  const engine = driver({ start });
  await engine.tick();
  expect(start).not.toHaveBeenCalled();
  expect(await state.isPaused(projectId)).toMatchObject({ paused: false });
  for (const id of [work.id, review.id]) expect((await items.get(id))?.flow?.clockFrom).toBe(later);
  await engine.tick();
  expect(start).toHaveBeenCalledTimes(1);
});

it("serializes an owner decision queued during reconciliation with Resume clearance", async () => {
  const item = await enter("review");
  await state.setPaused(projectId, true, initial);
  now = later;
  const ready = latch();
  const finish = latch();
  const finishResume = state.finishResume.bind(state);
  vi.spyOn(state, "finishResume").mockImplementation(async (...args) => {
    ready.release();
    await finish.wait;
    return finishResume(...args);
  });
  const resume = driver().resume(projectId, (await state.prepareResumeId(projectId, "race"))!);
  await ready.wait;
  const decision = gates().approve(gateVisit(item), owner("decision-racing-resume"));
  finish.release();
  const [, result] = await Promise.all([resume, decision]);
  expect(result).toMatchObject({ status: "working", flow: { held: null, clockFrom: later, block: "command" } });
  expect(await state.isPaused(projectId)).toMatchObject({ paused: false, resume: null });
});

it("releases held starts oldest first without waiting for a capacity-blocked destination", async () => {
  const releaseGraph = { ...graph, links: graph.links.map((link) => link.id === "review-verify" ? { ...link, to: "hub/team" } : link) };
  current.flows = { ...current.flows, later: { flow: graph }, blocked: { flow: releaseGraph }, hub: { flow: graph } };
  const occupied = await enter("team", "hub");
  await items.setFlowState(occupied.id, { ...occupied.flow!, pendingEffect: null }, "working", initial);
  const oldest = await enter("review", home, "2026-12-01T00:01:00.000Z");
  const newest = await enter("review", "later", "2026-12-01T00:03:00.000Z");
  const blocked = await enter("review", "blocked", "2026-12-01T00:02:00.000Z");
  await state.setPaused(projectId, true, initial);
  const gate = gates();
  for (const [index, item] of [newest, blocked, oldest].entries()) await gate.approve(gateVisit(item), owner(`gate-${index}`));
  const started: string[] = [];
  const engine = driver({ start: async ({ item }) => { started.push(item.id); return commandReceipt; } });
  now = later;
  await engine.resume(projectId, (await state.prepareResumeId(projectId, "queue"))!);
  expect(started).toEqual([]);
  await engine.tick();
  expect(started).toEqual([oldest.id, newest.id]);
  expect(await items.get(blocked.id)).toMatchObject({ flow: { clockFrom: later, pendingHandoff: { target: { workstream: "hub", block: "team" } } } });
});

it("does not accept stale or direct Retry against a stage-time escalation", async () => {
  const item = await enter("team");
  const flow = { ...item.flow!, awaiting: { kind: "escalation", code: "stage-time", reason: "Slow stage", at: later } } as const;
  const escalated = await items.setFlowState(item.id, flow, "escalated", later);
  const engine = driver();
  await engine.handle(item.id, { type: "retry", authorizationId: "direct" });
  await expect(gates().retry({ ...gateVisit(item), escalatedAt: initial }, owner("stale")))
    .rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
  expect(await items.get(item.id)).toEqual(escalated);
});

it("observes a stage that closes after the Escalate-after limit and clears the escalation (#138)", async () => {
  const item = await enter("team");
  const effect = item.flow!.pendingEffect!;
  const flow = { ...item.flow!, pendingEffect: { ...effect, started: true },
    awaiting: { kind: "escalation", code: "stage-time", reason: "Work has been open for more than 4 hours.", at: later, runId: "R00000001" } } as const;
  await items.setFlowState(item.id, flow, "escalated", later);
  const engine = driver();
  await engine.handle(item.id, { type: "stage-closed", effectId: effect.id, visit: item.flow!.visit!, runId: "R00000001", outcome: "done", by: "lead",
    endReason: "lead-closed", tasks: { total: 1, done: 1, dropped: 0, open: 0 } as never, note: "Finished late", at: later });
  const after = await items.get(item.id);
  expect(after?.status).not.toBe("escalated");
  expect(after?.flow?.awaiting).toMatchObject({ kind: "exit-check", runId: "R00000001" });
  expect(after?.flow?.lastResult).toMatchObject({ outcome: "done", note: "Finished late" });
  const finished = (await log.list({ itemId: item.id })).events.find(({ action }) => action === "finished");
  expect(finished?.meta).toMatch(/after the Escalate-after limit/);
  // Any other input is still ignored while the escalation stands.
  const stale = await items.setFlowState(item.id, flow, "escalated", later);
  await engine.handle(item.id, { type: "retry", authorizationId: "direct" });
  expect(await items.get(item.id)).toEqual(stale);
});

it("automatically skips a disabled Plan gate while running without issuing a grant", async () => {
  const plan = await enter("plan");
  current.settings.gates.planApproval = false;
  const engine = driver();
  await engine.tick();
  await engine.tick();
  expect(await items.get(plan.id)).toMatchObject({
    flow: { block: "team", gateOutcome: { decision: "skipped", visit: plan.flow!.visit } },
  });
  const { events } = await log.list({ itemId: plan.id });
  expect(events.filter(({ action }) => action === "gate-skipped")).toHaveLength(1);
  expect(events.some(({ action }) => action === "gate-approved")).toBe(false);
});

it("resumes a paused stopped-command Retry exactly once across restart and escalates the next stop", async () => {
  const item = await enter("command");
  const starts: string[] = [];
  const start: NonNullable<EngineDeps["start"]> = async ({ effect }) => {
    expect(effect.type).toBe("run-command");
    starts.push(effect.visit);
    return commandReceipt;
  };
  const engine = driver({ start });
  async function stopCommand(active: typeof engine) {
    const pending = (await items.get(item.id))!.flow!.pendingEffect!;
    return (await active.handle(item.id, { type: "command-result", effectId: pending.id, visit: pending.visit,
      exitCode: 1, durationMs: 42, timedOut: false }))!;
  }
  await engine.tick();
  await state.setPaused(projectId, true, initial);
  const stopped = await stopCommand(engine);
  const retry = { ...gateVisit(stopped), escalatedAt: initial };
  const held = await gates().retry(retry, owner("retry-command"));
  expect(held).toMatchObject({ status: "open", flow: { visit: retry.visit, held: { next: { workstream: home, block: "command" } },
    retry: { authorizationId: "retry-command", startBypass: true, continuation: { kind: "command-retry", target: { workstream: home, block: "command" } } } } });

  items = new WorkItems(namespace, { stateRoot: root });
  const restarted = driver({ start });
  await restarted.tick();
  expect(starts).toEqual([retry.visit]);
  now = later;
  await restarted.resume(projectId, (await state.prepareResumeId(projectId, "resume-command"))!);
  expect(starts).toEqual([retry.visit]);
  await restarted.tick();
  await restarted.tick();
  const stoppedAgain = await stopCommand(restarted);
  expect(starts).toEqual([retry.visit, stoppedAgain.flow!.visit]);
  expect(starts[1]).not.toBe(retry.visit);
  expect(stoppedAgain).toMatchObject({ status: "escalated", flow: { tries: { "delivery/command": 1 },
    appliedRetryAuthorizationIds: ["retry-command"], awaiting: { code: "command-stopped", at: later } } });
  await expect(gates().retry(retry, owner("retry-command"))).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
  expect(await items.get(item.id)).toEqual(stoppedAgain);
});
