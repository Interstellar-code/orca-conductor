import { mkdtemp, mkdir, readFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createRun, endRun } from "../src/shared/collab";
import { reopenArchivedItem } from "../src/worker/archive-reopen";
import { acquireProjectProtectionLock } from "../src/worker/project-protection-lock";
import { Store } from "../src/worker/store";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { WorkItems } from "../src/worker/work-items";

const at = "2026-12-01T00:00:00.000Z";
const later = "2026-12-02T00:00:00.000Z";
const runId = "R12345678";
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "conductor-reopen-")); roots.push(root);
  const project = join(root, "project"); const state = join(root, "state");
  await mkdir(project); await mkdir(state, { mode: 0o700 });
  const store = new Store(state); await store.load();
  const items = new WorkItems(join(state, "factory"), { stateRoot: state });
  const item = await items.create({ title: "An item", kind: "bug", source: "manual", projectId: "p" }, at);
  await items.setStage(item.id, { workstream: "delivery", stage: "build", runId, note: "original evidence" }, at);
  await items.setStatus(item.id, "ended", later);
  const run = { ...endRun(createRun({ id: runId, leadAgentId: "lead", workspaceId: "w", mode: "team", title: "run", now: at }), { endReason: "lead-closed", now: later }), itemId: item.id, projectId: "p", closingNote: "closing note" };
  await store.create(run); await store.archiveRun(runId);
  const snapshot = (await items.routeSnapshot(item.id))!;
  const input = { runId, itemId: item.id, projectId: "p", projectRoot: project, expectedRevision: snapshot.revision, operationId: "reopen-1", now: later };
  const events = new EventLog(join(state, "factory"), { stateRoot: state });
  const deps = { store, items, stateRoot: state, writer: new FactoryWriter(items, events, () => later) };
  return { root, state, project, store, items, item, input, deps, events };
}

it("reopens before a competing deletion and preserves the original visit evidence", async () => {
  const x = await setup();
  const original = await readFile(join(x.state, "archive", `${runId}.json`), "utf8");
  let entered!: () => void;
  let proceed!: () => void;
  const reading = new Promise<void>((resolve) => { entered = resolve; });
  const resume = new Promise<void>((resolve) => { proceed = resolve; });
  const readArchived = x.store.readArchived.bind(x.store);
  vi.spyOn(x.store, "readArchived").mockImplementation(async (id) => {
    entered();
    await resume;
    return readArchived(id);
  });
  const reopening = reopenArchivedItem(x.deps, x.input);
  await reading;
  const deletion = (async () => {
    const lock = await acquireProjectProtectionLock(x.state, x.project);
    try {
      const current = (await x.items.get(x.item.id))!;
      if (current.status === "ended") await unlink(join(x.state, "archive", `${runId}.json`));
    } finally { await lock.release(); }
  })();
  proceed();
  expect((await reopening).ok).toBe(true);
  await deletion;
  const item = (await x.items.get(x.item.id))!;
  expect(item.status).toBe("open"); expect(item.flow).toBeNull();
  expect(item.visits[0].note).toBe("original evidence");
  expect(item.reopenNotes).toEqual([{ runId, at: later, note: "closing note" }]);
  expect((await x.events.list({ scope: { projectId: "p" } })).events).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: "reopened", runId, itemId: x.item.id }),
  ]));
  expect(item.visits.some((visit) => visit.runId === runId)).toBe(true);
  expect(await readFile(join(x.state, "archive", `${runId}.json`), "utf8")).toBe(original);
});

it("refuses after a competing deletion under the same lock", async () => {
  const x = await setup();
  const lock = await acquireProjectProtectionLock(x.state, x.project);
  const reopening = reopenArchivedItem(x.deps, x.input);
  try { await unlink(join(x.state, "archive", `${runId}.json`)); } finally { await lock.release(); }
  expect((await reopening).ok).toBe(false);
  expect((await x.items.get(x.item.id))!.status).toBe("ended");
});

it("refuses a stale revision or non-ended item without mutation", async () => {
  const x = await setup();
  await x.items.setStatus(x.item.id, "shipped", later);
  expect((await reopenArchivedItem(x.deps, x.input)).ok).toBe(false);
  const snapshot = (await x.items.routeSnapshot(x.item.id))!;
  expect(await reopenArchivedItem(x.deps, { ...x.input, expectedRevision: snapshot.revision })).toEqual({ ok: false, reason: "item-shipped" });
  expect((await x.items.get(x.item.id))!.status).toBe("shipped");
});

it("records each reopen even when operation ids are reused across events and transitions", async () => {
  const x = await setup();
  await x.events.appendOnce(x.input.operationId, { kind: "you", action: "reopened", actor: "user", text: "unrelated" }, later);
  expect((await reopenArchivedItem(x.deps, x.input)).ok).toBe(true);
  await x.items.setStage(x.item.id, { workstream: "delivery", stage: "build", runId }, later);
  await x.items.setStatus(x.item.id, "ended", later);
  const snapshot = (await x.items.routeSnapshot(x.item.id))!;
  expect((await reopenArchivedItem(x.deps, { ...x.input, expectedRevision: snapshot.revision })).ok).toBe(true);
  const item = (await x.items.get(x.item.id))!;
  expect(item.reopenNotes).toEqual([
    { runId, at: later, note: "closing note" },
    { runId, at: later, note: "closing note" },
  ]);
  const events = (await x.events.list({ scope: { projectId: "p" } })).events;
  expect(events.filter((event) => event.action === "reopened" && event.itemId === x.item.id)).toHaveLength(2);
});

it("keeps a reopen audit pending when the event log acknowledges a different event", async () => {
  const x = await setup();
  const wrong = await x.events.append({ kind: "you", action: "reopened", actor: "user", text: "unrelated" }, later);
  await reopenArchivedItem({ ...x.deps, writer: { recordOnce: async () => wrong }, log: () => {} }, x.input);
  const pending = [];
  for await (const event of x.items.pendingFlowEvents()) pending.push(event);
  expect(pending).toHaveLength(1);
  await x.items.replayFlowEvents(x.deps.writer.recordOnce.bind(x.deps.writer));
  expect((await x.events.list({ scope: { projectId: "p" } })).events).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: "reopened", itemId: x.item.id, runId }),
  ]));
});

it("rejects a noncanonical run id without making the item unreadable", async () => {
  const x = await setup();
  await x.items.setStage(x.item.id, { workstream: "delivery", stage: "build", runId: "bad-run" }, later);
  await x.items.setStatus(x.item.id, "ended", later);
  const snapshot = (await x.items.routeSnapshot(x.item.id))!;
  await expect(x.items.reopen(x.item.id, {
    ...x.input, runId: "bad-run", expectedRevision: snapshot.revision, archiveNote: async () => "note",
  })).rejects.toThrow();
  expect((await x.items.get(x.item.id))?.status).toBe("ended");
});

it("refuses an older run after the item has moved to another visit", async () => {
  const x = await setup();
  await x.items.setStage(x.item.id, { workstream: "delivery", stage: "review", runId: "R87654321" }, later);
  await x.items.setStatus(x.item.id, "ended", later);
  const snapshot = (await x.items.routeSnapshot(x.item.id))!;
  expect(await reopenArchivedItem(x.deps, { ...x.input, expectedRevision: snapshot.revision })).toEqual({ ok: false, reason: "item-moved" });
  expect((await x.items.get(x.item.id))!.status).toBe("ended");
});
