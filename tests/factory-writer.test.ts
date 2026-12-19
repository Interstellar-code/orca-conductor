import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workItemFile } from "../src/shared/paths";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { WorkItems } from "../src/worker/work-items";
import { acquireWorkLock, WorkLockBusyError } from "../src/worker/work-lock";

const at = "2026-03-01T10:00:00Z";
const later = "2026-03-01T11:00:00Z";
const entry = { workstream: "development", stage: "build" };
const input = { title: "Build the feature", kind: "feature", source: "manual", projectId: "project-a", workspaceId: "project-a::/stage" } as const;
const moved = { kind: "conductor", action: "stage-moved", text: "Moved to Build", actor: "conductor", meta: "#5 · Development › Build" } as const;
const state = {
  workstream: "development", block: "build", seq: 1, tries: {}, extraRounds: {}, retry: null,
  appliedRetryAuthorizationIds: [], sendBackBypass: null, awaiting: null, held: null, pendingHandoff: null,
  takenOver: null, clockFrom: null, lastResult: null, workspacePath: null,
};

describe("factory writer", () => {
  let dir: string;
  let items: WorkItems;
  let events: EventLog;
  let writer: FactoryWriter;
  const log = vi.fn();
  const clock = vi.fn(() => at);

  beforeEach(async () => {
    dir = await mkdtemp(join(await realpath(tmpdir()), "factory-writer-"));
    log.mockClear();
    clock.mockReturnValue(at);
    items = new WorkItems(dir);
    events = new EventLog(dir);
    writer = new FactoryWriter(items, events, clock, log);
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes an item and linked audit event, and changes status without adding a visit", async () => {
    const item = await writer.createItem(input);
    expect(await items.get(item.id)).toMatchObject({ projectId: input.projectId, workspaceId: input.workspaceId, createdAt: at });
    const result = await writer.moveItem(item.id, entry, moved);
    expect(result.item.visits).toHaveLength(1);
    expect(await events.list()).toEqual({ events: [result.event], nextBefore: null });
    expect(result.event).toMatchObject({ itemId: item.id, projectId: input.projectId, at });
    expect(result.eventError).toBeNull();
    clock.mockReturnValue(later);
    const updated = await writer.setStatus(item.id, "needs", "Waiting on review");
    expect(updated).toMatchObject({ status: "needs", updatedAt: later, visits: [{ ...entry, at, note: "Waiting on review" }] });
    expect(await items.get(item.id)).toEqual(updated);
  });

  it("reports an audit failure separately after the move is durable", async () => {
    const item = await writer.createItem(input);
    await writeFile(join(dir, "events"), "not an event directory");
    const result = await writer.moveItem(item.id, entry, moved);
    expect(await items.get(item.id)).toMatchObject({ status: "working", visits: [{ ...entry, at }] });
    expect(result.event).toBeNull();
    expect(result.eventError).toBeInstanceOf(Error);
    expect(log).toHaveBeenCalledWith(expect.stringContaining(item.id));
  });

  it("writes flow and status together and refuses a busy lock without updating bytes", async () => {
    const item = await writer.createItem(input);
    const original = await readFile(workItemFile(dir, item.id), "utf8");
    const lock = await acquireWorkLock(dir);
    try {
      await expect(writer.setFlowState(item.id, state, "working", later)).rejects.toBeInstanceOf(WorkLockBusyError);
      await expect(writer.record(moved)).rejects.toBeInstanceOf(WorkLockBusyError);
      expect(await readFile(workItemFile(dir, item.id), "utf8")).toBe(original);
      expect((await events.list()).events).toEqual([]);
    } finally {
      await lock.release();
    }
    await writer.setFlowState(item.id, state, "working", later);
    expect(await new WorkItems(dir).get(item.id)).toMatchObject({ flow: state, status: "working", updatedAt: later });
  });

  it("distinguishes identical run operation ids across projects and Settings events", async () => {
    const event = { kind: "command", action: "started", actor: "user", projectId: "project-a", runId: "R00000001",
      text: "Manual command started", data: { trigger: "manual", commandId: "verify", from: "report", invocationId: "same" } } as const;
    const a = await writer.recordOnce(JSON.stringify(["run-command", "project-a", "same", "start"]), event, at);
    const b = await writer.recordOnce(JSON.stringify(["run-command", "project-b", "same", "start"]), { ...event, projectId: "project-b" }, at);
    const settings = await writer.recordOnce("command:same:start", { ...event, data: { ...event.data, from: "settings" } }, at);
    expect(new Set([a.id, b.id, settings.id]).size).toBe(3);
  });

  it("appends once under the live flow lease while a competing writer is refused", async () => {
    const event = { kind: "command", action: "started", actor: "user", projectId: "project-a", runId: "R00000001",
      text: "Manual command started", data: { trigger: "manual", commandId: "verify", from: "report", invocationId: "one" } } as const;
    await items.withFlowLock(async (_save, lease) => {
      if (!lease) throw new Error("Missing flow lease.");
      const competing = expect(writer.recordOnce("other", event, at)).rejects.toBeInstanceOf(WorkLockBusyError);
      const first = await writer.recordOnce("one", event, at, lease);
      const again = await writer.recordOnce("one", event, at, lease);
      expect(again.id).toBe(first.id);
      await competing;
    });
    await expect(writer.recordOnce("other", event, at)).resolves.toMatchObject({ runId: "R00000001" });
  });

  it("forwards original operation keys and timestamps on retry", async () => {
    const first = await writer.recordOnce("route#0", moved, at);
    const reopened = new FactoryWriter(new WorkItems(dir), new EventLog(dir), () => later);
    expect(await reopened.recordOnce("route#0", { ...moved, text: "Changed on retry" }, later)).toEqual(first);
    expect((await events.list()).events).toEqual([first]);
  });

  it("queues only the exact current visit acknowledged for that project", async () => {
    const visit = { ...entry, at, leftAt: null, runId: null, note: "" };
    await mkdir(join(dir, "items"));
    const acknowledged = { visitOrdinal: 1, acknowledged: true, auditKey: "route-current#0" };
    const fixtures = [
      { id: "W00000007", accepted: true },
      { id: "W00000002", accepted: true },
      { id: "W00000001", accepted: true, at: later },
      { id: "W00000003", accepted: false },
      { id: "W00000004", accepted: true, status: "shipped" },
      { id: "W00000005", accepted: true, projectId: "project-b" },
    ];
    for (const fixture of fixtures) {
      const item = {
        ...input, id: fixture.id, version: 1, status: fixture.status ?? "open", projectId: fixture.projectId ?? input.projectId,
        createdAt: at, updatedAt: later, visits: [{ ...visit, leftAt: at }, { ...visit, at: fixture.at ?? at }],
      };
      const receipts = {
        "route-old": { visitOrdinal: 0, acknowledged: true },
        "route-current": { ...acknowledged, acknowledged: fixture.accepted },
      };
      await writeFile(workItemFile(dir, item.id), JSON.stringify({ recordVersion: 1, item, revision: 3, receipts }));
    }
    const legacy = { ...input, id: "W00000006", version: 1, status: "open", createdAt: at, updatedAt: at, visits: [visit] };
    await writeFile(workItemFile(dir, legacy.id), JSON.stringify(legacy));
    await writer.setStatus("W00000002", "needs", "Review");
    const queue = await new FactoryWriter(new WorkItems(dir), events, clock).queuedItems("project-a");
    expect(queue.map((item) => item.id)).toEqual(["W00000002", "W00000007", "W00000001"]);
    expect(queue[0]).not.toHaveProperty("receipts");
  });
});
