import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ItemFlow } from "../src/shared/item-flow";
import { workItemFile } from "../src/shared/paths";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { WorkItems } from "../src/worker/work-items";
import { acquireWorkLock, WorkLockBusyError } from "../src/worker/work-lock";

const started = "2026-11-30T23:59:00.000Z";
const later = "2026-12-01T00:01:00.000Z";
const target = { workstream: "support", block: "qa" };
const flow: ItemFlow = {
  ...target, seq: 1, tries: { "support/qa": 1 }, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
  sendBackBypass: null, awaiting: null, held: null, pendingHandoff: null, takenOver: null, clockFrom: started,
  lastResult: null, workspacePath: "/worktrees/qa",
};
let dir: string;
let items: WorkItems;

beforeEach(async () => {
  dir = await mkdtemp(join(await realpath(tmpdir()), "work-items-engine-"));
  items = new WorkItems(dir);
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

async function atStage() {
  const item = await items.create({ title: "Run QA", kind: "bug", source: "manual", projectId: "repo", flow }, started);
  return items.setStage(item.id, { workstream: target.workstream, stage: target.block }, started);
}

it("attaches and returns through the namespace lock, notifying only committed changes", async () => {
  const item = await atStage();
  items.onChange = vi.fn();
  const lock = await acquireWorkLock(dir);
  try {
    await Promise.all([
      expect(items.attachRun(item.id, "R00000001", later)).rejects.toBeInstanceOf(WorkLockBusyError),
      expect(items.returnToInbox(item.id, "QA removed", later)).rejects.toBeInstanceOf(WorkLockBusyError),
    ]);
    expect(await items.get(item.id)).toEqual(item);
    expect(items.onChange).not.toHaveBeenCalled();
  } finally {
    await lock.release();
  }
  await items.attachRun(item.id, "R00000001", started);
  await items.attachRun(item.id, "R00000001", later);
  await items.returnToInbox(item.id, "QA removed", later);
  await items.returnToInbox(item.id, "QA removed", later);
  expect(items.onChange).toHaveBeenCalledTimes(2);
  expect(await new WorkItems(dir).get(item.id)).toMatchObject({
    status: "open", flow: null, workspacePath: "/worktrees/qa", updatedAt: later,
    visits: [{ stage: "qa", runId: "R00000001", at: started, leftAt: later, note: "QA removed" }],
  });
});

it("refuses to modify damaged bytes", async () => {
  const { id } = await atStage();
  const path = workItemFile(dir, id);
  await writeFile(path, "{broken");
  await expect(items.attachRun(id, "R00000001", later)).rejects.toThrow("damaged");
  await expect(items.returnToInbox(id, "QA removed", later)).rejects.toThrow("damaged");
  expect(await readFile(path, "utf8")).toBe("{broken");
});

it("updates the active visit on a legacy bare item without replacing its history", async () => {
  const { flow: _flow, ...legacy } = await atStage();
  await writeFile(workItemFile(dir, legacy.id), JSON.stringify(legacy));
  await items.attachRun(legacy.id, "R00000001", started);
  await items.returnToInbox(legacy.id, "QA removed", later);
  expect(await items.get(legacy.id)).toMatchObject({ flow: null, visits: [{ runId: "R00000001", leftAt: later, note: "QA removed" }] });
});

it.each([false, true])("replays a removed visit after a crash (already appended: %s)", async (alreadyAppended) => {
  const { id } = await atStage();
  const snapshot = (await items.routeSnapshot(id))!;
  const operationId = `${id}:2:0`;
  const audit = { kind: "conductor", action: "returned-to-inbox", text: "QA removed", actor: "conductor" } as const;
  const options = { expectedRevision: snapshot.revision, closeNote: "QA removed", events: [{ operationId, at: started, event: audit }] };
  await items.setFlowState(id, null, "open", later, options);
  await expect(items.setFlowState(id, flow, "working", later, options)).rejects.toThrow("revision");
  const recovered = new WorkItems(dir);
  expect(await recovered.get(id)).toMatchObject({ flow: null, workspacePath: "/worktrees/qa", visits: [{ leftAt: later, note: "QA removed" }] });
  const log = new EventLog(dir);
  const writer = new FactoryWriter(recovered, log, () => later);
  if (alreadyAppended) await writer.recordOnce(operationId, { ...audit, itemId: id, projectId: "repo" }, started);
  await recovered.replayFlowEvents(writer.recordOnce.bind(writer));
  await new WorkItems(dir).replayFlowEvents(writer.recordOnce.bind(writer));
  expect((await log.list()).events).toEqual([expect.objectContaining({ ...audit, at: started, itemId: id, projectId: "repo" })]);
  expect((await recovered.pendingFlowEvents().next()).done).toBe(true);
});
