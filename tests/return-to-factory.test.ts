import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FlowSchema } from "../src/shared/workstream-flow";
import { createReturnToFactory } from "../src/worker/return-to-factory";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { WorkItems } from "../src/worker/work-items";

const at = "2026-12-01T00:00:00.000Z";
const later = "2026-12-01T01:00:00.000Z";
const graph = FlowSchema.parse({ version: 1, name: "Delivery", color: "#123456", blocks: [
  { id: "start", kind: "start", title: "Start", sub: "", x: 0, y: 0 },
  { id: "team", kind: "team", title: "Build", team: "builder", skills: [], exit: { by: "checks" }, x: 1, y: 0 },
  { id: "end", kind: "end", title: "End", sub: "", x: 2, y: 0 },
], links: [{ id: "begin", from: "start", to: "team", on: "next" }, { id: "done", from: "team", to: "end", on: "next" }] });
let root: string;
let items: WorkItems;
let state: FactoryState;
let writer: FactoryWriter;
let log: EventLog;
let flows: Record<string, { flow: typeof graph } | { error: string }>;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "factory-return-"));
  const namespace = join(root, "conductor");
  items = new WorkItems(namespace, { stateRoot: root });
  state = new FactoryState(root, namespace);
  log = new EventLog(namespace, { stateRoot: root });
  writer = new FactoryWriter(items, log, () => later);
  flows = { delivery: { flow: graph } };
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function parked(title = "Item") {
  const item = await items.create({ title, projectId: "repo", kind: "bug", source: "manual" }, at);
  const entered = step({ flows, settings: defaultFactorySettings(), itemId: item.id, projectId: "repo", at }, null,
    { type: "enter", workstream: "delivery", block: "team", receiptId: "entry", at });
  const flow = entered.state!;
  return items.setFlowState(item.id, { ...flow, takenOver: { at, worktreePath: root }, pendingEffect: null }, "needs", at,
    { expectedRevision: 0, openVisit: { workstream: "delivery", stage: "team" } });
}
function action() {
  const run = createReturnToFactory({ items, writer, clock: () => later,
    project: async () => ({ root, settings: defaultFactorySettings(), flows }) });
  return ({ itemId, seq, projectId = "repo" }: { itemId: string; seq: number; projectId?: string }) => run({ itemId, seq, projectId });
}

it("returns a parked item in the same worktree without spending a try and records the owner event", async () => {
  const item = await parked();
  expect(await action()({ itemId: item.id, seq: item.flow!.seq })).toEqual({ ok: true, lands: "block" });
  const result = await items.get(item.id);
  expect(result).toMatchObject({ flow: { takenOver: null, clockFrom: later, workspacePath: root, tries: item.flow!.tries,
    pendingEffect: { type: "start-stage", round: 1, note: expect.stringContaining("git status") } } });
  expect((await log.list({ itemId: item.id })).events).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: "you", action: "returned-to-factory" }),
  ]));
});

it("refuses stale, missing, already-returned and occupied items without changing the parked item", async () => {
  const item = await parked();
  const run = action();
  expect(await run({ itemId: item.id, seq: item.flow!.seq + 1 })).toEqual({ ok: false, reason: "stale" });
  expect(await run({ itemId: "WI99999999", seq: 1 })).toEqual({ ok: false, reason: "gone" });
  const other = await parked("Other");
  await items.setFlowState(other.id, { ...other.flow!, takenOver: null }, "working", later);
  expect(await run({ itemId: item.id, seq: item.flow!.seq })).toEqual({ ok: false, reason: "workstream-busy" });
  expect((await items.get(item.id))?.flow?.takenOver).not.toBeNull();
  expect(await run({ itemId: other.id, seq: other.flow!.seq })).toEqual({ ok: false, reason: "not-taken-over" });
});

it("does not return an item from outside the verified project", async () => {
  const item = await parked();
  expect(await action()({ itemId: item.id, seq: item.flow!.seq, projectId: "unrelated" }))
    .toEqual({ ok: false, reason: "gone" });
  expect((await items.get(item.id))?.flow?.takenOver).not.toBeNull();
});

it.each([undefined, "stopped"] as const)("does not restart a stage with unfinished cleanup (reason %s)", async (reason) => {
  const item = await parked();
  const flow = item.flow!;
  await items.setFlowState(item.id, { ...flow, takenOver: { ...flow.takenOver!, reason, cleanup: {
    operationId: "old-takeover", runId: "R00000001", leadId: "lead", workspaceId: null,
    terminals: ["lead"], closed: [], finished: false,
  } } }, "needs", at);
  expect(await action()({ itemId: item.id, seq: flow.seq })).toEqual({ ok: false, reason: "cleanup-pending" });
  expect((await items.get(item.id))?.flow?.pendingEffect).toBeNull();
});

it("returns to Inbox when a block was removed from a valid flow", async () => {
  const item = await parked();
  flows = { delivery: { flow: { ...graph, blocks: graph.blocks.filter((block) => block.id !== "team") } } };
  expect(await action()({ itemId: item.id, seq: item.flow!.seq })).toEqual({ ok: true, lands: "inbox" });
  expect(await items.get(item.id)).toMatchObject({ status: "open", flow: null, workspacePath: root });
});

it("returns a parked item to Inbox when its selected flow is invalid", async () => {
  const item = await parked();
  flows = { delivery: { error: "invalid flow" } };
  expect(await action()({ itemId: item.id, seq: item.flow!.seq })).toEqual({ ok: true, lands: "inbox" });
  expect(await items.get(item.id)).toMatchObject({ status: "open", flow: null, workspacePath: root });
});

it("accepts return while paused but leaves its stage unstarted", async () => {
  const item = await parked();
  await state.setPaused("repo", true, at);
  expect(await action()({ itemId: item.id, seq: item.flow!.seq })).toEqual({ ok: true, lands: "block" });
  expect(await items.get(item.id)).toMatchObject({ flow: { takenOver: null, pendingEffect: { type: "start-stage" } } });
});
