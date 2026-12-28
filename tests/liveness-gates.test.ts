import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { currentVisit, type WorkItem } from "../src/shared/work-items";
import { FlowSchema } from "../src/shared/workstream-flow";
import { ApprovalService } from "../src/worker/approvals";
import { createEngine, type EngineDeps, type EngineProject } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import type { GatePassDeps } from "../src/worker/gate-pass";
import { createGateService } from "../src/worker/gates";
import { registerGatePass } from "../src/worker/main";
import { WorkItems } from "../src/worker/work-items";
import { SHARED_SAVE_WAIT_MS } from "../src/worker/work-lock";

const initial = "2026-12-01T00:00:00.000Z";
const hour = "2026-12-01T01:00:00.000Z";
const later = "2026-12-01T05:00:00.000Z";
const projectId = "project-a";
const workstream = "delivery";
const pos = { x: 0, y: 0 };
const graph = FlowSchema.parse({ version: 1, name: "Delivery", color: "#123456", blocks: [
  { ...pos, id: "start", kind: "start", title: "Start", sub: "" },
  { ...pos, id: "review", kind: "gate", title: "Review", purpose: "review", who: "owner", timeoutHours: 1 },
  { ...pos, id: "build", kind: "team", title: "Build", team: "builder", skills: [], exit: { by: "checks" } },
  { ...pos, id: "end", kind: "end", title: "End", sub: "" },
], links: [
  { id: "first", from: "start", to: "review", on: "next" },
  { id: "build", from: "review", to: "build", on: "approved" },
  { id: "finish", from: "build", to: "end", on: "next" },
] });
let root: string;
let namespace: string;
let items: WorkItems;
let state: FactoryState;
let events: EventLog;
let writer: FactoryWriter;
let project: EngineProject;
let now: string;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-liveness-"));
  namespace = join(root, "conductor");
  items = new WorkItems(namespace, { stateRoot: root, waitMs: SHARED_SAVE_WAIT_MS });
  state = new FactoryState(root, namespace, undefined, SHARED_SAVE_WAIT_MS);
  events = new EventLog(namespace, { stateRoot: root, waitMs: SHARED_SAVE_WAIT_MS });
  writer = new FactoryWriter(items, events, () => now);
  project = { root, settings: defaultFactorySettings(), flows: { [workstream]: { flow: graph } } };
  now = initial;
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

function latch() {
  let release!: () => void;
  const wait = new Promise<void>((ready) => { release = ready; });
  return { wait, release };
}

function driver(pass: Partial<GatePassDeps> = {}, engineDeps: Partial<EngineDeps> = {}) {
  const deps = { items, writer, state, project: async () => project, clock: () => now };
  const engine = createEngine({ ...deps, ...engineDeps });
  registerGatePass(engine, { ...deps, ...pass });
  return engine;
}

async function enter(block = "review", owner = projectId) {
  const item = await items.create({ title: block, projectId: owner, kind: "bug", source: "manual" }, initial);
  const entered = step({ ...project, itemId: item.id, projectId: owner, at: initial }, null,
    { type: "enter", receiptId: `entry-${item.id}`, block, workstream, at: initial });
  return items.setFlowState(item.id, entered.state, entered.status, initial, { expectedRevision: 0, openVisit: { workstream, stage: block } });
}

function approve(item: WorkItem) {
  const approvals = new ApprovalService(namespace, { stateRoot: root, writer, clock: () => now,
    openVisit: async (project, id, block) => {
      const current = await items.get(id);
      const visit = current && currentVisit(current);
      return current?.projectId === project && visit?.stage === block ? visit.at : null;
    } });
  const gates = createGateService({ items, state, writer, approvals, project: async () => project, clock: () => now });
  return gates.approve({ itemId: item.id, workstream, block: "review", visit: item.flow!.visit!, visitAt: initial },
    { projectId, operationId: `approval-${item.id}`, principal: { type: "owner", via: "panel", osUser: "owner" } });
}

async function escalations(id: string) {
  return (await events.list({ itemId: id })).events.filter(({ action }) => action === "escalated");
}

it("runs the registered pass once per startup and tick and escalates the exact unresolved visit once", async () => {
  const item = await enter();
  const engine = driver();
  now = hour;
  await engine.tick(); // activate uses this same initial tick after recovery.
  const persisted = await items.get(item.id);
  expect(persisted).toMatchObject({ status: "escalated", flow: { visit: item.flow!.visit, awaiting: { code: "gate-timeout", at: hour } } });
  expect(currentVisit(persisted!)).toEqual(currentVisit(item));
  const next = await enter();
  await engine.tick();
  expect(await items.get(next.id)).toMatchObject({ status: "escalated", flow: { visit: next.flow!.visit, awaiting: { code: "gate-timeout", at: hour } } });
  expect(await escalations(item.id)).toMatchObject([{ projectId, itemId: item.id, data: { code: "gate-timeout" } }]);
  expect(await escalations(next.id)).toMatchObject([{ projectId, itemId: next.id, data: { code: "gate-timeout" } }]);
});

it("reports one failed timeout check without losing the next item's escalation or audit", async () => {
  await enter();
  await enter();
  const [first, second] = await items.all();
  const passItems = new WorkItems(namespace, { stateRoot: root, waitMs: SHARED_SAVE_WAIT_MS });
  const snapshot = passItems.routeSnapshot.bind(passItems);
  vi.spyOn(passItems, "routeSnapshot").mockImplementation(async (id) => {
    if (id === first!.id) throw new Error("Cannot read the first timeout candidate");
    return snapshot(id);
  });
  now = hour;
  const log = vi.fn<(message: string) => void>();
  await expect(driver({ items: passItems, log }).tick()).rejects.toThrow("Cannot read the first timeout candidate");
  expect(log).toHaveBeenCalledWith(`Factory timeout check for ${first!.id}: Error: Cannot read the first timeout candidate`);
  expect(await items.get(first!.id)).toMatchObject({ status: "needs" });
  expect(await escalations(first!.id)).toEqual([]);
  expect(await items.get(second!.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "gate-timeout" } } });
  expect(await escalations(second!.id)).toMatchObject([{ projectId, itemId: second!.id, data: { code: "gate-timeout" } }]);
});

it("runs the same pass immediately after Resume without timing out an approved held continuation", async () => {
  const item = await enter();
  await state.setPaused(projectId, true, initial);
  expect(await approve(item)).toMatchObject({ status: "open", flow: { held: { next: { block: "build" } } } });
  const other = await enter("review", "project-b");
  const engine = driver();
  now = later;
  await engine.resume(projectId, (await state.prepareResumeId(projectId, "resume"))!);
  expect(await items.get(other.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "gate-timeout", at: later } } });
  expect(await escalations(other.id)).toMatchObject([{ projectId: "project-b", data: { code: "gate-timeout" } }]);
  expect(await items.get(item.id)).toMatchObject({ status: "open", flow: { clockFrom: later, held: { next: { block: "build" } } } });
  await engine.tick();
  expect(await items.get(item.id)).toMatchObject({ flow: { block: "build", gateOutcome: { decision: "approved" } } });
  expect(await escalations(item.id)).toEqual([]);
});

it("recovers interrupted Resume before the pass and runs it only once on that tick", async () => {
  const item = await enter();
  await state.setPaused(projectId, true, initial);
  const resumeId = (await state.prepareResumeId(projectId, "interrupted"))!;
  await state.beginResume(projectId, resumeId, later);
  now = later;
  const persist = items.withFlowLock.bind(items);
  const crash = vi.spyOn(items, "withFlowLock").mockImplementation((task) => persist((save, lease) =>
    task(async (...args) => { await save(...args); throw new Error("interrupted clock write"); }, lease)));
  await expect(driver().resume(projectId, resumeId)).rejects.toThrow("interrupted clock write");
  crash.mockRestore();
  expect(await state.isPaused(projectId)).toMatchObject({ paused: true, resume: { operationId: resumeId } });
  items = new WorkItems(namespace, { stateRoot: root, waitMs: SHARED_SAVE_WAIT_MS });
  state = new FactoryState(root, namespace, undefined, SHARED_SAVE_WAIT_MS);
  const clock = vi.fn(() => now);
  await driver({ clock }).tick();
  expect(clock).toHaveBeenCalledTimes(1);
  expect(await state.isPaused(projectId)).toMatchObject({ paused: false, resume: null });
  expect(await items.get(item.id)).toMatchObject({ status: "needs", flow: { clockFrom: later } });
  expect(await escalations(item.id)).toEqual([]);
});

it.each(["Pause", "owner decision"] as const)("rechecks locked eligibility when %s wins after the initial read", async (winner) => {
  const item = await enter();
  now = hour;
  const loading = latch();
  const proceed = latch();
  const engine = driver({ project: async () => { loading.release(); await proceed.wait; return project; } });
  const pass = engine.tick();
  await loading.wait;
  try {
    if (winner === "Pause") await state.setPaused(projectId, true, now);
    else await approve(item);
  } finally {
    proceed.release();
  }
  await pass;
  expect(await items.get(item.id)).toMatchObject({ status: winner === "Pause" ? "needs" : "working" });
  expect(await escalations(item.id)).toEqual([]);
});

it("commits an admitted timeout when Pause queues behind its lock", async () => {
  const item = await enter();
  now = hour;
  const reloading = latch();
  const proceed = latch();
  const engine = driver({ project: async () => ({ ...project, reload: async () => {
    reloading.release(); await proceed.wait; return project;
  } }) });
  const pass = engine.tick();
  await reloading.wait;
  const pause = state.setPaused(projectId, true, now);
  proceed.release();
  await pass;
  expect(await pause).toMatchObject({ ok: true, changed: true });
  const timedOut = await items.get(item.id);
  expect(timedOut).toMatchObject({ status: "escalated", flow: { visit: item.flow!.visit, awaiting: { code: "gate-timeout" } } });
  expect(await escalations(item.id)).toHaveLength(1);
  expect(await approve(timedOut!)).toMatchObject({ status: "open", flow: { held: { next: { block: "build" } } } });
});

it("escalates an overdue team without stopping it, then observes its later result and clears the escalation (#138)", async () => {
  const item = await enter("build");
  const start = vi.fn(async () => ({ kind: "stage", leadId: "lead", workspacePath: root, runId: "run" }) as const);
  const engine = driver({}, { start });
  await engine.tick();
  now = later;
  await engine.tick();
  const timedOut = (await items.get(item.id))!;
  expect(timedOut).toMatchObject({ status: "escalated", flow: { pendingEffect: { type: "start-stage", started: true },
    awaiting: { code: "stage-time", runId: "run" } } });
  const active = timedOut.flow!.pendingEffect!;
  await engine.handle(item.id, { type: "stage-closed", effectId: active.id, visit: active.visit, runId: "run",
    tasks: [], endReason: "lead-closed", outcome: "done", by: "lead", note: "Finished", at: now });
  await engine.tick();
  const after = (await items.get(item.id))!;
  expect(after.status).not.toBe("escalated");
  expect(after.flow).toMatchObject({ clockFrom: now, awaiting: { kind: "exit-check", runId: "run" } });
  expect(after.flow?.lastResult).toMatchObject({ outcome: "done", note: "Finished" });
  expect(start).toHaveBeenCalledTimes(1);
  expect(await escalations(item.id)).toHaveLength(1);
});

it("still escalates an overdue gate on a tick whose approval recovery fails, and reports the failure", async () => {
  const item = await enter();
  const recover = vi.fn(async () => { throw new Error("The approval store is unreadable."); });
  const engine = driver({}, { gateRecovery: { recover, rejectedBuild: async () => undefined } });
  now = later;
  await expect(engine.tick()).rejects.toThrow("The approval store is unreadable.");
  expect(recover).toHaveBeenCalled();
  expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "gate-timeout" } } });
});
