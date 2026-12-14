import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ApprovalJournal, type ApprovalJournalRecord } from "../src/worker/approvals-log";

const at = "2026-12-08T17:00:00.000Z";
const record = (id: string, projectId = "project-a"): ApprovalJournalRecord => ({
  projectId,
  last: { actionId: id, cardId: `gate:${id}`, message: `Approved ${id}`, at, undoable: true, undoUntil: "next-block-start" },
  gate: { itemId: `item-${id}`, workstream: "development", block: "pgate", visit: `visit-${id}`, visitAt: at },
});

let dir: string;
let journal: ApprovalJournal;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "conductor-owner-journal-"));
  journal = new ApprovalJournal(dir);
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

const mirror = async () => JSON.parse(await readFile(join(dir, "last.json"), "utf8"));

function commit(id: string, entry: ApprovalJournalRecord | null) {
  return journal.transact(async (tx) => {
    await tx.prepare(id, { actionId: id });
    return tx.commit(id, entry);
  });
}

describe("approvals last-action authority", () => {
  it.each([false, true])("orders records across projects and ignores a late mirror (invalidated: %s)", async (invalidated) => {
    const a = await commit("A", record("A"));
    await journal.mirror(a);
    const b = await commit("B", invalidated ? null : record("B", "project-b"));
    expect([a.sequence, b.sequence]).toEqual([1, 2]);
    expect(await mirror()).toEqual(a);
    expect(await journal.mirror(a)).toBe(false);
    // Undo reads the committed record while it holds the authority lock, not the lagging mirror.
    expect(await journal.transact(async (tx) => tx.current())).toEqual(b);
    expect(await journal.current()).toEqual(b);

    const restarted = new ApprovalJournal(dir);
    expect(await restarted.current()).toEqual(b);
    await restarted.recoverMirror();
    expect(await restarted.mirror(a)).toBe(false);
    expect(await mirror()).toEqual(b);
    expect((await stat(join(dir, "last.json"))).mode & 0o777).toBe(0o600);
  });

  it("serializes operation commits across project callers and deduplicates replay", async () => {
    const [a, b] = await Promise.all([commit("A", record("A")), commit("B", record("B", "project-b"))]);
    expect([a.sequence, b.sequence]).toEqual([1, 2]);
    expect(await commit("A", record("A"))).toEqual(a);
    expect(await journal.current()).toEqual(b);
    await expect(commit("A", record("A", "another-project"))).rejects.toThrow("does not match");
    expect(await journal.current()).toEqual(b);
  });

  it("keeps recent replays and refuses an evicted operation after restart", async () => {
    const first = await commit("legacy", record("legacy"));
    const issued = await journal.operationId();
    let recent = await commit(issued, record(issued));
    for (let i = 0; i < 200; i++) {
      const id = await journal.operationId();
      recent = await commit(id, record(id));
    }
    journal = new ApprovalJournal(dir);
    expect(await journal.current()).toEqual(recent);
    expect(await commit(recent.operationId, recent.record)).toEqual(recent);
    await expect(commit(first.operationId, first.record)).rejects.toThrow("no longer replayable");
    await expect(commit(issued, record(issued))).rejects.toThrow("no longer replayable");
    const next = await commit(await journal.operationId(), null);
    expect(next.sequence).toBe(203);
    expect(await journal.mirror(first)).toBe(false);
  });

  it("compacts a legacy journal on recovery without dropping its pending operation", async () => {
    const file = join(dir, "approval-journal.json");
    const pending = { operationId: "pending", payload: { requiresRecovery: true } };
    const committed = Array.from({ length: 205 }, (_, i) => ({
      entry: { sequence: i + 1, operationId: `legacy-${i}`, record: null },
      payload: { index: i },
    }));
    await writeFile(file, JSON.stringify({ version: 1, pending, committed }), { mode: 0o600 });
    await journal.recoverMirror();
    const compacted = JSON.parse(await readFile(file, "utf8"));
    expect(compacted.pending).toEqual(pending);
    expect(compacted.committed).toEqual(committed.slice(-200));
    expect(await mirror()).toEqual(committed.at(-1)?.entry);
    const recovered = await journal.transact(async (tx) => tx.commit(pending.operationId, null));
    expect(recovered.sequence).toBe(206);
  });

  it("recovers a prepared operation without exposing it as committed or accepting a different payload", async () => {
    const a = await commit("A", record("A"));
    await journal.transact(async (tx) => { await tx.prepare("B", { actionId: "B", note: "Original" }); });
    const restarted = new ApprovalJournal(dir);
    expect(await restarted.current()).toEqual(a);
    await restarted.transact(async (tx) => {
      expect(tx.pending()).toEqual({ operationId: "B", payload: { actionId: "B", note: "Original" } });
      await expect(tx.prepare("B", { actionId: "B", note: "Changed" })).rejects.toThrow("does not match");
      await expect(tx.prepare("C", { actionId: "C" })).rejects.toThrow("pending");
      await tx.commit("B", null);
    });
    expect(await restarted.current()).toMatchObject({ operationId: "B", sequence: 2, record: null });
  });

  it("restores the committed takeover worktree and workspace without marking it undoable", async () => {
    const takenOver: ApprovalJournalRecord = { projectId: "project-a", last: {
      actionId: "take-over", cardId: "escalation:item-a", message: "Taken over", at,
      undoable: false, undoUntil: null, worktreePath: "/worktrees/retained", workspaceId: "workspace-1",
    } };
    await commit("take-over", takenOver);
    const restarted = new ApprovalJournal(dir);
    await restarted.recoverMirror();
    expect(await mirror()).toMatchObject({ record: takenOver });
  });
});
