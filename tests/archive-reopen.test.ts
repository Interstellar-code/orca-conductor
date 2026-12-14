import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createRun, endRun } from "../src/shared/collab";
import { workItemFile } from "../src/shared/paths";
import { reopenArchivedItem } from "../src/worker/archive-reopen";
import { acquireProjectProtectionLock } from "../src/worker/project-protection-lock";
import { Store } from "../src/worker/store";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { WorkItems } from "../src/worker/work-items";
import { acquireWorkLock } from "../src/worker/work-lock";

const at = "2026-12-01T00:00:00.000Z";
const later = "2026-12-02T00:00:00.000Z";
const runId = "R12345678";
const roots: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

async function setup({ archive = true, closed = true, closingNote = "closing note" }: { archive?: boolean; closed?: boolean; closingNote?: string } = {}) {
  const root = await mkdtemp(join(tmpdir(), "conductor-reopen-")); roots.push(root);
  const project = join(root, "project"); const state = join(root, "state");
  await mkdir(project); await mkdir(state, { mode: 0o700 });
  const store = new Store(state); await store.load();
  const factory = join(state, "factory");
  const items = new WorkItems(factory, { stateRoot: state });
  const item = await items.create({ title: "An item", kind: "bug", source: "manual", projectId: "p" }, at);
  await items.setStage(item.id, { workstream: "delivery", stage: "build", runId, note: "original evidence" }, at);
  await items.setStatus(item.id, "ended", later);
  const created = createRun({ id: runId, leadAgentId: "lead", workspaceId: "w", mode: "team", title: "run", now: at });
  const run = { ...(closed ? endRun(created, { endReason: "lead-closed", now: later }) : created), itemId: item.id, projectId: "p", closingNote };
  await store.create(run);
  if (archive) await store.archiveRun(runId);
  const snapshot = (await items.routeSnapshot(item.id))!;
  const input = { runId, itemId: item.id, projectId: "p", projectRoot: project, expectedRevision: snapshot.revision, operationId: "reopen-1", now: later };
  const events = new EventLog(factory, { stateRoot: state });
  const deps = { store, items, stateRoot: state, writer: new FactoryWriter(items, events, () => later) };
  return { root, state, factory, project, store, items, item, input, deps, events };
}

/** Rewrites the item's private record on disk, as an earlier worker would have left it. */
async function patchRecord(factory: string, id: string, patch: (record: Record<string, any>) => void) {
  const path = workItemFile(factory, id);
  const record = JSON.parse(await readFile(path, "utf8"));
  patch(record);
  await writeFile(path, `${JSON.stringify(record, null, 2)}\n`);
}

async function revisionOf(items: WorkItems, id: string) {
  return (await items.routeSnapshot(id))!.revision;
}

it("reopens before a competing deletion and preserves the original visit evidence", async () => {
  const x = await setup();
  const original = await readFile(join(x.state, "archive", `${runId}.json`), "utf8");
  const reading = deferred();
  const resume = deferred();
  const readArchived = x.store.readArchived.bind(x.store);
  vi.spyOn(x.store, "readArchived").mockImplementation(async (id) => {
    reading.resolve();
    await resume.promise;
    return readArchived(id);
  });
  const reopening = reopenArchivedItem(x.deps, x.input);
  await reading.promise;
  const contended = deferred();
  // The deletion finds the lock held by the reopen and waits, without a wall clock, until the reopen has finished.
  const deletion = (async () => {
    const lock = await acquireProjectProtectionLock(x.state, x.project, { sleep: async () => { contended.resolve(); await reopening; } });
    try {
      const current = (await x.items.get(x.item.id))!;
      if (current.status === "ended") await unlink(join(x.state, "archive", `${runId}.json`));
    } finally { await lock.release(); }
  })();
  await contended.promise;
  resume.resolve();
  expect(await reopening).toMatchObject({ ok: true });
  await deletion;
  const item = (await x.items.get(x.item.id))!;
  expect(item.status).toBe("open"); expect(item.flow).toBeNull();
  expect(item.visits[0].note).toBe("original evidence");
  expect(item.reopenNotes).toEqual([{ runId, at: later, note: "closing note", operationId: "reopen-1" }]);
  expect((await x.events.list({ scope: { projectId: "p" } })).events).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: "reopened", runId, itemId: x.item.id }),
  ]));
  expect(item.visits.some((visit) => visit.runId === runId)).toBe(true);
  expect(await readFile(join(x.state, "archive", `${runId}.json`), "utf8")).toBe(original);
});

it("refuses after a competing deletion under the same lock", async () => {
  const x = await setup();
  const lock = await acquireProjectProtectionLock(x.state, x.project);
  const waiting = deferred();
  const released = deferred();
  // The reopen's first attempt finds the lock held; its retry waits until the deletion has released it.
  const reopening = reopenArchivedItem({ ...x.deps, lockOptions: { sleep: async () => { waiting.resolve(); await released.promise; } } }, x.input);
  await waiting.promise;
  try { await unlink(join(x.state, "archive", `${runId}.json`)); } finally { await lock.release(); }
  released.resolve();
  expect(await reopening).toEqual({ ok: false, reason: "run-gone" });
  expect((await x.items.get(x.item.id))!.status).toBe("ended");
});

it("reports a held project protection lock or item lock as busy instead of throwing", async () => {
  const x = await setup();
  const protection = await acquireProjectProtectionLock(x.state, x.project);
  try {
    expect(await reopenArchivedItem({ ...x.deps, lockOptions: { sleep: async () => {} } }, x.input)).toEqual({ ok: false, reason: "busy" });
  } finally { await protection.release(); }
  const itemLock = await acquireWorkLock(x.factory, { stateRoot: x.state });
  try {
    expect(await reopenArchivedItem(x.deps, x.input)).toEqual({ ok: false, reason: "busy" });
  } finally { await itemLock.release(); }
  expect((await x.items.get(x.item.id))!.status).toBe("ended");
});

it("reports a pending owner gate action as gate-pending instead of throwing", async () => {
  const x = await setup();
  // The record read under the item lock carries an unfinished owner gate action.
  const read = (x.items as unknown as { read(id: string): Promise<unknown> }).read.bind(x.items);
  vi.spyOn(x.items as unknown as { read(id: string): Promise<unknown> }, "read").mockImplementation(async (id) => {
    const record = await read(id) as Record<string, unknown> | null | undefined;
    return record && { ...record, gateIntent: { pending: true } };
  });
  expect(await reopenArchivedItem(x.deps, x.input)).toEqual({ ok: false, reason: "gate-pending" });
  vi.restoreAllMocks();
  expect((await x.items.get(x.item.id))?.status).toBe("ended");
});

it("reopens from a closed run that is still in runs/ and refuses one that is still active", async () => {
  const x = await setup({ archive: false });
  expect(x.store.get(runId)?.status).toBe("closed");
  expect(await x.store.readArchived(runId)).toBeUndefined();
  expect(await reopenArchivedItem(x.deps, x.input)).toMatchObject({ ok: true });
  expect((await x.items.get(x.item.id))!.reopenNotes).toEqual([{ runId, at: later, note: "closing note", operationId: "reopen-1" }]);
  const active = await setup({ archive: false, closed: false });
  expect(active.store.get(runId)?.status).toBe("active");
  expect(await reopenArchivedItem(active.deps, active.input)).toEqual({ ok: false, reason: "run-gone" });
  expect((await active.items.get(active.item.id))!.status).toBe("ended");
});

it("refuses a stale revision or non-ended item without mutation", async () => {
  const x = await setup();
  await x.items.setStatus(x.item.id, "shipped", later);
  expect(await reopenArchivedItem(x.deps, x.input)).toEqual({ ok: false, reason: "item-moved" });
  expect(await reopenArchivedItem(x.deps, { ...x.input, expectedRevision: await revisionOf(x.items, x.item.id) })).toEqual({ ok: false, reason: "item-shipped" });
  expect((await x.items.get(x.item.id))!.status).toBe("shipped");
});

it("records each reopen even when operation ids are reused across events, and answers a retry without reopening again", async () => {
  const x = await setup();
  await x.events.appendOnce(x.input.operationId, { kind: "you", action: "reopened", actor: "user", text: "unrelated" }, later);
  const first = await reopenArchivedItem(x.deps, x.input);
  expect(first.ok).toBe(true);
  // A retry of the same request after it succeeded: same operationId and run, stale revision.
  const retried = await reopenArchivedItem(x.deps, x.input);
  expect(retried).toEqual({ ok: true, item: (await x.items.get(x.item.id))! });
  expect((await x.items.get(x.item.id))!.reopenNotes).toHaveLength(1);
  await x.items.setStage(x.item.id, { workstream: "delivery", stage: "build", runId }, later);
  await x.items.setStatus(x.item.id, "ended", later);
  expect((await reopenArchivedItem(x.deps, { ...x.input, operationId: "reopen-2", expectedRevision: await revisionOf(x.items, x.item.id) })).ok).toBe(true);
  const item = (await x.items.get(x.item.id))!;
  expect(item.reopenNotes).toEqual([
    { runId, at: later, note: "closing note", operationId: "reopen-1" },
    { runId, at: later, note: "closing note", operationId: "reopen-2" },
  ]);
  const events = (await x.events.list({ scope: { projectId: "p" } })).events;
  expect(events.filter((event) => event.action === "reopened" && event.itemId === x.item.id)).toHaveLength(2);
});

it("rejects a non-string operation id with a plain input error", async () => {
  const x = await setup();
  for (const operationId of [undefined, 42, "  "]) {
    const attempt = x.items.reopen(x.item.id, { ...x.input, operationId: operationId as unknown as string, archiveNote: async () => "note" });
    await expect(attempt).rejects.toThrow("Invalid reopen input.");
    await expect(attempt).rejects.not.toBeInstanceOf(TypeError);
  }
  expect((await x.items.get(x.item.id))!.status).toBe("ended");
});

it("keeps a reopen audit pending when the event log acknowledges a different event", async () => {
  const x = await setup();
  const wrong = await x.events.append({ kind: "you", action: "reopened", actor: "user", text: "unrelated" }, later);
  const log = vi.fn();
  await reopenArchivedItem({ ...x.deps, writer: { recordOnce: async () => wrong }, log }, x.input);
  const pending = [];
  for await (const event of x.items.pendingFlowEvents()) pending.push(event);
  expect(pending).toHaveLength(1);
  await x.items.replayFlowEvents(x.deps.writer.recordOnce.bind(x.deps.writer));
  expect((await x.events.list({ scope: { projectId: "p" } })).events).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: "reopened", itemId: x.item.id, runId }),
  ]));
});

it("mirrors other items' pending events after a mismatched reopen acknowledgement", async () => {
  const x = await setup();
  const second = await x.items.create({ title: "Second item", kind: "bug", source: "manual", projectId: "p" }, at);
  const failing = { recordOnce: async () => { throw new Error("log unavailable"); } };
  // Queue both items' audit events while the event log is unavailable.
  expect((await reopenArchivedItem({ ...x.deps, writer: failing, log: () => {} }, x.input)).ok).toBe(true);
  await x.items.setStage(second.id, { workstream: "delivery", stage: "build", runId: "R87654321" }, at);
  await x.items.setStatus(second.id, "ended", later);
  const secondReopen = await x.items.reopen(second.id, {
    runId: "R87654321", projectId: "p", expectedRevision: await revisionOf(x.items, second.id), operationId: "reopen-second", now: later,
    archiveNote: async () => "second note",
  });
  expect(secondReopen.ok).toBe(true);
  const queued = [];
  for await (const event of x.items.pendingFlowEvents()) queued.push(event);
  expect(queued).toHaveLength(2);
  // Whichever item the outbox yields first gets a mismatched acknowledgement; the other must still be mirrored.
  const [bad, good] = queued;
  const wrong = await x.events.append({ kind: "you", action: "reopened", actor: "user", text: "unrelated" }, later);
  const log = vi.fn();
  const items = new WorkItems(x.factory, { stateRoot: x.state, log });
  await items.replayFlowEvents((operationId, event, when) => operationId === bad.entry.operationId
    ? Promise.resolve(wrong) : x.deps.writer.recordOnce(operationId, event, when));
  const left = [];
  for await (const event of items.pendingFlowEvents()) left.push(event);
  expect(left.map((event) => event.itemId)).toEqual([bad.itemId]);
  expect(log).toHaveBeenCalledWith(expect.stringContaining("stays pending"));
  expect((await x.events.list({ scope: { projectId: "p" } })).events).toEqual(expect.arrayContaining([
    expect.objectContaining({ action: "reopened", itemId: good.itemId }),
  ]));
});

it("clears a stale flow launch when reopening", async () => {
  const x = await setup();
  await patchRecord(x.factory, x.item.id, (record) => { record.flowLaunch = { effectId: "effect-1", visit: "visit-1", at: later }; });
  expect((await x.items.routeSnapshot(x.item.id))!.launch).toEqual({ effectId: "effect-1", visit: "visit-1", at: later });
  expect(await reopenArchivedItem(x.deps, { ...x.input, expectedRevision: await revisionOf(x.items, x.item.id) })).toMatchObject({ ok: true });
  expect((await x.items.routeSnapshot(x.item.id))!.launch).toBeUndefined();
  expect(JSON.parse(await readFile(workItemFile(x.factory, x.item.id), "utf8"))).not.toHaveProperty("flowLaunch");
});

it("trims the reopen note by code point and keeps the newest ten notes", async () => {
  const long = "a" + "\u{1F600}".repeat(400);
  const x = await setup({ closingNote: long });
  const seeded = Array.from({ length: 10 }, (_, index) => ({ runId: `R0000000${index}`, at, note: `old ${index}` }));
  await patchRecord(x.factory, x.item.id, (record) => { record.item.reopenNotes = seeded; });
  expect(await reopenArchivedItem(x.deps, { ...x.input, expectedRevision: await revisionOf(x.items, x.item.id) })).toMatchObject({ ok: true });
  const item = (await x.items.get(x.item.id))!;
  expect(item.status).toBe("open");
  expect(item.reopenNotes).toHaveLength(10);
  expect(item.reopenNotes![0]).toEqual(seeded[1]);
  const note = item.reopenNotes!.at(-1)!.note;
  expect(note).toBe("a" + "\u{1F600}".repeat(399));
  expect(Array.from(note)).toHaveLength(400);
});

it("rejects a noncanonical run id without making the item unreadable", async () => {
  const x = await setup();
  await x.items.setStage(x.item.id, { workstream: "delivery", stage: "build", runId: "bad-run" }, later);
  await x.items.setStatus(x.item.id, "ended", later);
  await expect(x.items.reopen(x.item.id, {
    ...x.input, runId: "bad-run", expectedRevision: await revisionOf(x.items, x.item.id), archiveNote: async () => "note",
  })).rejects.toThrow("Invalid reopen input.");
  expect((await x.items.get(x.item.id))?.status).toBe("ended");
});

it("refuses an older run after the item has moved to another visit", async () => {
  const x = await setup();
  await x.items.setStage(x.item.id, { workstream: "delivery", stage: "review", runId: "R87654321" }, later);
  await x.items.setStatus(x.item.id, "ended", later);
  expect(await reopenArchivedItem(x.deps, { ...x.input, expectedRevision: await revisionOf(x.items, x.item.id) })).toEqual({ ok: false, reason: "item-moved" });
  expect((await x.items.get(x.item.id))!.status).toBe("ended");
});
