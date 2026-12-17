import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import type { ItemFlow } from "../src/shared/item-flow";
import type { WorkItemStatus } from "../src/shared/work-items";
import { FlowSchema } from "../src/shared/workstream-flow";
import { ApprovalService } from "../src/worker/approvals";
import { createEngine, type EngineProject } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { reconcileFlows } from "../src/worker/flow-sync";
import { createGateService } from "../src/worker/gates";
import { createReturnToFactory } from "../src/worker/return-to-factory";
import { WorkItems } from "../src/worker/work-items";

const at = "2026-12-01T00:00:00.000Z";
const later = "2026-12-01T01:00:00.000Z";
const point = { x: 0, y: 0 };
const workstream = "delivery";
const graph = FlowSchema.parse({ version: 1, name: "Delivery", color: "#123456", blocks: [
  { ...point, id: "start", kind: "start", title: "Start", sub: "" },
  { ...point, id: "team", kind: "team", title: "Build", team: "builder", skills: [], exit: { by: "checks" } },
  { ...point, id: "plan", kind: "gate", title: "Plan gate", purpose: "plan", who: "owner" },
  { ...point, id: "release", kind: "gate", title: "Release gate", purpose: "release", who: "owner" },
  { ...point, id: "end", kind: "end", title: "End", sub: "" },
], links: [
  { id: "enter", from: "start", to: "plan", on: "next" },
  { id: "planned", from: "plan", to: "release", on: "approved" },
  { id: "built", from: "team", to: "release", on: "next" },
  { id: "shipped", from: "release", to: "end", on: "approved" },
] });

let root: string;
let items: WorkItems;
let log: EventLog;
let writer: FactoryWriter;
let state: FactoryState;
let namespace: string;
const defaults = defaultFactorySettings();
const settings = { ...defaults, gates: { ...defaults.gates, planApproval: false } };
const project = async (): Promise<EngineProject> => ({ root, settings, flows: { [workstream]: { flow: graph } } });

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "gate-wait-"));
  namespace = join(root, "conductor");
  items = new WorkItems(namespace, { stateRoot: root });
  log = new EventLog(namespace, { stateRoot: root });
  state = new FactoryState(root, namespace);
  writer = new FactoryWriter(items, log, () => later);
});
afterEach(() => rm(root, { recursive: true, force: true }));

async function seed(block: string, status: WorkItemStatus, patch: Partial<ItemFlow> = {}) {
  const item = await items.create({ title: "Item", projectId: "repo", kind: "bug", source: "manual" }, at);
  const flow = step({ ...await project(), itemId: item.id, projectId: "repo", at }, null,
    { type: "enter", workstream, block, receiptId: "entry", at }).state!;
  return items.setFlowState(item.id, { ...flow, ...patch }, status, at, { expectedRevision: 0, openVisit: { workstream, stage: block } });
}

async function expectOneWait(id: string) {
  const item = await items.get(id);
  expect(item).toMatchObject({ status: "needs", flow: { block: "release", awaiting: { code: "gate-waiting" } } });
  const waits = (await log.list({ itemId: id })).events.filter(({ action }) => action === "gate-waiting");
  expect(waits).toHaveLength(1);
  // The notifier drops an entry whose time differs from the item's wait.
  expect(waits[0]).toMatchObject({ at: item!.flow!.awaiting!.at, projectId: "repo", text: expect.stringContaining("waits at Release gate"), meta: "Delivery › Release gate" });
}

it("notes the next gate when a Plan gate is skipped, and no wait for the skipped gate", async () => {
  const item = await seed("plan", "needs");
  const engine = createEngine({ items, state, writer, project, clock: () => later });
  await engine.tick();
  await engine.tick();
  await expectOneWait(item.id);
});

it("notes the gate an item returns to", async () => {
  const item = await seed("release", "open", { takenOver: { at, worktreePath: root }, pendingEffect: null });
  const run = createReturnToFactory({ items, writer, clock: () => later, project });
  expect(await run({ itemId: item.id, seq: item.flow!.seq, projectId: "repo" })).toMatchObject({ ok: true });
  await expectOneWait(item.id);
});

it("notes the gate a repaired flow moves into", async () => {
  const item = await seed("team", "escalated", { pendingEffect: null, awaiting: { kind: "escalation", code: "flow-problems", reason: "No next link", at,
    recovery: { kind: "link", source: { workstream, block: "team" }, on: "next", note: "done" } } });
  await items.withFlowLock((save) => reconcileFlows("repo", save, { load: project, items, clock: () => later, state }));
  await items.replayFlowEvents((key, event, time) => writer.recordOnce(key, event, time));
  await expectOneWait(item.id);
});

it("notes the gate an owner's Retry moves into", async () => {
  const source = { workstream, block: "team" };
  const target = { workstream, block: "release" };
  const item = await seed("team", "escalated", { pendingEffect: null, awaiting: { kind: "escalation", code: "rework-limit", reason: "Failed", at,
    continuation: { kind: "edge", source, target, linkId: "built" }, round: 3, limit: 3 } });
  const approvals = new ApprovalService(namespace, { stateRoot: root, writer, clock: () => later, openVisit: async () => null });
  const gates = createGateService({ items, state, writer, project, approvals, clock: () => later });
  const request = { itemId: item.id, ...source, visit: item.flow!.visit!, visitAt: at, escalatedAt: at };
  const operation = { projectId: "repo", operationId: "owner-retry", principal: { type: "owner" as const, via: "panel" as const, osUser: "owner" } };
  await gates.retry(request, operation);
  await expect(gates.retry(request, operation)).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
  await expectOneWait(item.id);
});
