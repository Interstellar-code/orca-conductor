import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalError } from "../src/shared/approvals";
import { createRun } from "../src/shared/collab";
import { ApprovalService, AUDIT_ARCHIVE_AFTER_MS, AUDIT_ARCHIVE_BATCH } from "../src/worker/approvals";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { WorkItems } from "../src/worker/work-items";

const initial = "2026-12-31T23:59:59.000Z";
const nextMonth = "2027-01-08T00:00:00.000Z";
const principal = { type: "owner", via: "panel", osUser: "owner" } as const;
const scope = { repo: "repo", planPath: "docs/plans/feature.md", phase: 1 };
const gate = { repo: "repo", itemId: "WI-0001", blockId: "release", visitAt: initial };
const digest = `sha256:${"a".repeat(64)}`;
let root: string;
let dir: string;
let now: string;
let visit: string | null;
let bytes: string;
let events: EventLog;
let writer: FactoryWriter;
let approvals: ApprovalService;
let onLocked: (() => void) | undefined;

function service() {
  return new ApprovalService(dir, {
    stateRoot: root,
    writer,
    clock: () => { onLocked?.(); return now; },
    openVisit: async () => visit,
    readPlanDigest: async () => bytes,
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-transitions-"));
  dir = join(root, "local");
  now = initial;
  visit = initial;
  bytes = digest;
  events = new EventLog(dir, { stateRoot: root });
  writer = new FactoryWriter(new WorkItems(dir), events, () => now);
  onLocked = undefined;
  approvals = service();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { force: true, recursive: true });
});

const plan = () => approvals.grantPlanApproval({ principal, scope, planDigest: digest, workspaceRoot: root });
const rows = async () => (await events.list({ scope: { allProjects: true } })).events;
const recordFile = (id: string) => join(dir, "approvals", `${id}.json`);
const kickoff = (approvalId: string, patch: { repo?: string; phase?: number; path?: string; entry?: string; workspaceId?: string } = {}) => ({
  approvalId,
  repo: patch.repo ?? scope.repo,
  workspaceRoot: root,
  run: createRun({ id: "R00000001", leadAgentId: "lead", workspaceId: patch.workspaceId ?? "worktree", mode: "team", title: "Build", now, plan: {
    template: "conductor-plan v1", path: patch.path ?? scope.planPath, digest, phase: patch.phase ?? scope.phase,
    phases: 2, source: "start-plan", labels: [1], entry: patch.entry ?? null, review: "not-required",
  } }),
});

const refused = (code: string) => ({ code });

async function expectTerminalRefusal(result: PromiseSettledResult<unknown>, code: string, operation: () => Promise<unknown>) {
  // A contending caller may exhaust the lock budget before the winner finishes on a loaded host.
  // Once both have settled, that caller must still see the winner's terminal state.
  if (result.status === "rejected" && result.reason instanceof ApprovalError && result.reason.code === "APPROVAL_LOCK_BUSY") {
    await expect(operation()).rejects.toMatchObject(refused(code));
  } else {
    expect(result).toMatchObject({ status: "rejected", reason: refused(code) });
  }
}

describe("approval transitions", () => {
  it("scans delivered audit history outside work.lock and still recovers undelivered refusals", async () => {
    await approvals.recordRefusal("GRANT_FORBIDDEN");
    vi.spyOn(writer, "recordOnce").mockRejectedValueOnce(new Error("interrupted"));
    await expect(approvals.recordRefusal("GRANT_FORBIDDEN")).rejects.toMatchObject(refused("APPROVAL_UNREADABLE"));
    const restarted = service();
    const journal = restarted as unknown as { readJournal(name: string): Promise<unknown> };
    const read = journal.readJournal.bind(journal);
    const locked: boolean[] = [];
    vi.spyOn(journal, "readJournal").mockImplementation((name) => {
      if (name.startsWith("audit-")) locked.push(existsSync(join(dir, "work.lock")));
      return read(name);
    });
    await restarted.recover();
    // Both the interrupted refusal and its delivery failure need locked acknowledgements.
    expect(locked.filter(Boolean)).toHaveLength(2);
    expect(locked.filter((held) => !held)).toHaveLength(3);
    expect((await rows()).filter(({ action }) => action === "approval-refused").map(({ data }) => data?.code).sort())
      .toEqual(["APPROVAL_UNREADABLE", "GRANT_FORBIDDEN", "GRANT_FORBIDDEN"]);
  });

  it("reads a delivered audit file once, not on every recovery (#118)", async () => {
    await approvals.recordRefusal("GRANT_FORBIDDEN");
    await approvals.recordRefusal("GRANT_FORBIDDEN");
    const restarted = service();
    const read = vi.spyOn(restarted as unknown as { readJournal(name: string): Promise<unknown> }, "readJournal");
    await restarted.recover();
    expect(read).toHaveBeenCalledTimes(2);
    await restarted.recover();
    expect(read).toHaveBeenCalledTimes(2);
    vi.spyOn(writer, "recordOnce").mockRejectedValueOnce(new Error("interrupted"));
    await expect(restarted.recordRefusal("GRANT_FORBIDDEN")).rejects.toMatchObject(refused("APPROVAL_UNREADABLE"));
    await restarted.recover();
    expect((await rows()).filter(({ data }) => data?.code === "GRANT_FORBIDDEN")).toHaveLength(3);
  });

  describe("deferred audits", () => {
    const deferred = () => new ApprovalService(dir, {
      stateRoot: root, writer, clock: () => now, openVisit: async () => visit, readPlanDigest: async () => bytes, deferAudits: true,
    });
    const codes = async () => (await rows()).filter(({ action }) => action === "approval-refused").map(({ data }) => data?.code);
    const spy = (target: ApprovalService) => vi.spyOn(target as unknown as { readJournal(name: string): Promise<unknown> }, "readJournal");
    const auditReads = (read: ReturnType<typeof spy>) => read.mock.calls.filter(([name]) => name.startsWith("audit-")).length;
    const undelivered = async () => {
      vi.spyOn(writer, "recordOnce").mockRejectedValueOnce(new Error("interrupted"));
      await expect(approvals.recordRefusal("GRANT_FORBIDDEN")).rejects.toMatchObject(refused("APPROVAL_UNREADABLE"));
    };

    it("leaves audit files out of recovery until they are settled, then delivers them once", async () => {
      await undelivered();
      const before = (await codes()).length;
      const restarted = deferred();
      const read = spy(restarted);
      await restarted.recover();
      expect(auditReads(read)).toBe(0);
      expect(await codes()).toHaveLength(before);
      await Promise.all([restarted.settleAudits(), restarted.settleAudits()]);
      const delivered = await codes();
      expect(delivered).toContain("GRANT_FORBIDDEN");
      await restarted.recover();
      expect(await codes()).toEqual(delivered);
      // From here on recovery covers audit files again, archiving included.
      now = new Date(Date.parse(initial) + AUDIT_ARCHIVE_AFTER_MS + 1).toISOString();
      await restarted.recover();
      expect(existsSync(join(dir, "approval-audit-archive.jsonl"))).toBe(true);
    });

    it("still delivers a new refusal at once while old files wait", async () => {
      const restarted = deferred();
      await restarted.recordRefusal("GRANT_FORBIDDEN");
      expect(await codes()).toEqual(["GRANT_FORBIDDEN"]);
    });

    it("reports an unreadable audit file on the next recovery after settling failed", async () => {
      await approvals.recordRefusal("GRANT_FORBIDDEN");
      const [name] = (await readdir(join(dir, "approval-transitions"))).filter((file) => file.startsWith("audit-"));
      await writeFile(join(dir, "approval-transitions", name!), "{", { mode: 0o600 });
      const restarted = deferred();
      await expect(restarted.recover()).resolves.toBeUndefined();
      await expect(restarted.settleAudits()).rejects.toMatchObject(refused("APPROVAL_UNREADABLE"));
      await expect(restarted.recover()).rejects.toMatchObject(refused("APPROVAL_UNREADABLE"));
    });

    it("stops between files at shutdown and leaves the rest for the next start", async () => {
      for (let index = 0; index < 3; index++) await approvals.recordRefusal("GRANT_FORBIDDEN");
      const restarted = deferred();
      const read = spy(restarted);
      const original = Object.getPrototypeOf(restarted).readJournal.bind(restarted) as (name: string) => Promise<unknown>;
      let release!: () => void;
      const held = new Promise<void>((resolve) => { release = resolve; });
      read.mockImplementation(async (name) => { await held; return original(name); });
      const settling = restarted.settleAudits();
      await vi.waitFor(() => expect(auditReads(read)).toBe(1));
      let stopped = false;
      const stopping = restarted.stop().then(() => { stopped = true; });
      await Promise.resolve();
      expect(stopped).toBe(false);
      release();
      await Promise.all([stopping, settling]);
      expect(auditReads(read)).toBe(1);
      await restarted.recover();
      expect(auditReads(read)).toBe(1);
    });
  });

  describe("audit archive (#118)", () => {
    const folder = () => join(dir, "approval-transitions");
    const archive = () => join(dir, "approval-audit-archive.jsonl");
    const files = async () => (await readdir(folder())).filter((name) => name.startsWith("audit-")).sort();
    const archived = async () => (await readFile(archive(), "utf8")).split("\n").filter(Boolean).map((line) => JSON.parse(line));
    const later = (ms: number) => new Date(Date.parse(initial) + AUDIT_ARCHIVE_AFTER_MS + ms).toISOString();

    it("moves delivered files older than 90 days and keeps their rows", async () => {
      await approvals.recordRefusal("GRANT_FORBIDDEN");
      const [name] = await files();
      const saved = JSON.parse(await readFile(join(folder(), name!), "utf8"));
      now = later(0);
      await service().recover();
      expect(await files()).toEqual([name]);
      expect(existsSync(archive())).toBe(false);
      now = later(1);
      await service().recover();
      expect(await files()).toEqual([]);
      expect(await archived()).toEqual([{ name, rows: saved.rows }]);
      expect((await rows()).filter(({ action }) => action === "approval-refused")).toHaveLength(1);
    });

    it("never moves an undelivered file, however old", async () => {
      await approvals.recordRefusal("GRANT_FORBIDDEN");
      await approvals.recordRefusal("GRANT_FORBIDDEN");
      const restarted = service();
      await restarted.recover();
      const [name] = await files();
      const path = join(folder(), name!);
      const entry = JSON.parse(await readFile(path, "utf8"));
      entry.rows[0].delivered = false;
      await writeFile(path, JSON.stringify(entry));
      now = later(1);
      await restarted.recover();
      expect(await files()).toEqual([name]);
      expect((await archived()).map((line) => line.name)).not.toContain(name);
      // The next recovery delivers it; only then may it move.
      await restarted.recover();
      expect(JSON.parse(await readFile(path, "utf8")).rows[0].delivered).toBe(true);
    });

    it("takes no state lock to archive and leaves the rest for the next recovery", async () => {
      for (let index = 0; index < 3; index++) await approvals.recordRefusal("GRANT_FORBIDDEN");
      const [sample] = await files();
      const text = await readFile(join(folder(), sample!), "utf8");
      for (let index = 3; index <= AUDIT_ARCHIVE_BATCH; index++) {
        await writeFile(join(folder(), `audit-00000000-0000-4000-8000-${String(index).padStart(12, "0")}.json`), text, { mode: 0o600 });
      }
      now = later(1);
      const restarted = service();
      const read = vi.spyOn(restarted as unknown as { readJournal(name: string): Promise<unknown> }, "readJournal");
      const locked: boolean[] = [];
      const original = read.getMockImplementation() ?? Object.getPrototypeOf(restarted).readJournal.bind(restarted);
      read.mockImplementation((name) => { locked.push(existsSync(join(dir, "work.lock"))); return original(name); });
      await restarted.recover();
      expect(locked).not.toContain(true);
      expect(await files()).toHaveLength(1);
      await restarted.recover();
      expect(await files()).toEqual([]);
      expect(new Set((await archived()).map((line) => line.name)).size).toBe(AUDIT_ARCHIVE_BATCH + 1);
    });

    it("keeps later lines readable after a line cut short, and keeps files it cannot archive", async () => {
      await approvals.recordRefusal("GRANT_FORBIDDEN");
      const [name] = await files();
      await writeFile(archive(), '{"name":"audit-cut', { mode: 0o600 });
      now = later(1);
      await service().recover();
      expect(await files()).toEqual([]);
      expect(JSON.parse((await readFile(archive(), "utf8")).trim().split("\n").at(-1)!).name).toBe(name);
      await rm(archive());
      await mkdir(archive());
      now = initial;
      await approvals.recordRefusal("GRANT_FORBIDDEN");
      const kept = await files();
      now = later(1);
      await expect(service().recover()).resolves.toBeUndefined();
      expect(await files()).toEqual(kept);
    });
  });

  it("refuses a workspace-bound plan from another workspace and leaves it for the one that asked", async () => {
    const bound = await approvals.grantPlanApproval({ principal, scope: { ...scope, workspaceId: "worktree" }, planDigest: digest, workspaceRoot: root });
    const elsewhere = () => approvals.consumePlanApproval(kickoff(bound.id, { workspaceId: "other-worktree" }));
    await expect(elsewhere()).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH", message: expect.stringContaining("another workspace") });
    expect((await approvals.readApprovalRecords())[0]).toMatchObject({ status: "granted", scope: { workspaceId: "worktree" } });
    // The binding is signed and survives a restart.
    approvals = service();
    await expect(elsewhere()).rejects.toMatchObject(refused("APPROVAL_SCOPE_MISMATCH"));
    await expect(approvals.consumePlanApproval(kickoff(bound.id))).resolves.toMatchObject({ status: "used" });
    const unbound = await plan();
    await expect(approvals.consumePlanApproval(kickoff(unbound.id, { workspaceId: "other-worktree" }))).resolves.toMatchObject({ status: "used" });
  });

  it("binds the entry reference, and a record without one matches only a plan without one", async () => {
    const phased = { ...scope, phase: 2 };
    const granted = await approvals.grantPlanApproval({ principal, scope: { ...phased, entry: "abc1234" }, planDigest: digest, workspaceRoot: root });
    expect(granted.scope.entry).toBe("abc1234");
    await expect(approvals.consumePlanApproval(kickoff(granted.id, { phase: 2 }))).rejects.toMatchObject(refused("APPROVAL_SCOPE_MISMATCH"));
    await expect(approvals.consumePlanApproval(kickoff(granted.id, { phase: 2, entry: "other" }))).rejects.toMatchObject(refused("APPROVAL_SCOPE_MISMATCH"));
    await expect(approvals.consumePlanApproval(kickoff(granted.id, { phase: 2, entry: "abc1234" }))).resolves.toMatchObject({ status: "used" });
    const legacy = await approvals.grantPlanApproval({ principal, scope: phased, planDigest: digest, workspaceRoot: root });
    await expect(approvals.consumePlanApproval(kickoff(legacy.id, { phase: 2, entry: "abc1234" }))).rejects.toMatchObject(refused("APPROVAL_SCOPE_MISMATCH"));
    await expect(approvals.consumePlanApproval(kickoff(legacy.id, { phase: 2 }))).resolves.toMatchObject({ status: "used" });
  });

  it("refuses scope and current-byte mismatches, then consumes exactly once", async () => {
    const granted = await plan();
    const start = kickoff(granted.id);
    expect(Date.parse(granted.expiresAt!) - Date.parse(initial)).toBe(86_400_000);
    await expect(approvals.consumePlanApproval(kickoff(granted.id, { phase: 2 }))).rejects.toMatchObject(refused("APPROVAL_SCOPE_MISMATCH"));
    await expect(approvals.consumePlanApproval(kickoff(granted.id, { path: "docs/plans/other.md" }))).rejects.toMatchObject(refused("APPROVAL_SCOPE_MISMATCH"));
    await expect(approvals.consumePlanApproval(kickoff(granted.id, { repo: "other" }))).rejects.toMatchObject(refused("APPROVAL_SCOPE_MISMATCH"));
    bytes = `sha256:${"b".repeat(64)}`;
    await expect(approvals.consumePlanApproval(start)).rejects.toMatchObject(refused("APPROVAL_DIGEST_MISMATCH"));
    bytes = digest;
    const used = await approvals.consumePlanApproval(start);
    expect(used.usedBy).toEqual({ kind: "kickoff", runId: "R00000001", at: initial });
    await expect(approvals.consumePlanApproval(start)).rejects.toMatchObject(refused("APPROVAL_USED"));
    expect((await rows()).filter(({ action }) => action === "approval-refused")).toHaveLength(5);
  });

  it("records one kickoff receipt when two runs consume the same Plan approval concurrently", async () => {
    const granted = await plan();
    const first = kickoff(granted.id);
    const second = { ...first, run: { ...first.run, id: "R00000002" } };
    const results = await Promise.allSettled([
      approvals.consumePlanApproval(first),
      service().consumePlanApproval(second),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    const winner = results.findIndex(({ status }) => status === "fulfilled");
    const usedBy = { kind: "kickoff", runId: (winner === 0 ? first : second).run.id, at: initial };
    expect(results[winner]).toMatchObject({ value: { status: "used", usedBy } });
    await expectTerminalRefusal(results[1 - winner], "APPROVAL_USED", () => service().consumePlanApproval(winner === 0 ? second : first));
    expect(await service().readApprovalRecords()).toMatchObject([{ id: granted.id, status: "used", usedBy }]);
  });

  it("refuses at expiry and handles undo/consume races in either order", async () => {
    const expired = await plan();
    now = expired.expiresAt!;
    await expect(approvals.consumePlanApproval(kickoff(expired.id))).rejects.toMatchObject(refused("APPROVAL_EXPIRED"));
    const undoFirst = await plan();
    const firstLock = new Promise<void>((resolve) => { onLocked = resolve; });
    const undone = approvals.undoApproval(undoFirst.id, principal);
    await firstLock;
    const consumeAfterUndo = () => approvals.consumePlanApproval(kickoff(undoFirst.id));
    const [revoked, lostConsume] = await Promise.allSettled([undone, consumeAfterUndo()]);
    expect(revoked).toMatchObject({ status: "fulfilled", value: { status: "revoked" } });
    await expectTerminalRefusal(lostConsume, "APPROVAL_REVOKED", consumeAfterUndo);
    const useFirst = await plan();
    const secondLock = new Promise<void>((resolve) => { onLocked = resolve; });
    const consumed = approvals.consumePlanApproval(kickoff(useFirst.id));
    await secondLock;
    const undoAfterConsume = () => approvals.undoApproval(useFirst.id, principal);
    const [used, lostUndo] = await Promise.allSettled([consumed, undoAfterConsume()]);
    expect(used).toMatchObject({ status: "fulfilled", value: { status: "used" } });
    await expectTerminalRefusal(lostUndo, "APPROVAL_USED", undoAfterConsume);
  });

  it("keeps used and revoked terminal after individual signed-grant rollback", async () => {
    const used = await plan();
    const revoked = await plan();
    const oldUsed = await readFile(recordFile(used.id));
    const oldRevoked = await readFile(recordFile(revoked.id));
    await approvals.consumePlanApproval(kickoff(used.id));
    await approvals.revokeApproval(revoked.id, principal);
    await writeFile(recordFile(used.id), oldUsed);
    await writeFile(recordFile(revoked.id), oldRevoked);
    approvals = service();
    await expect(approvals.consumePlanApproval(kickoff(used.id))).rejects.toMatchObject(refused("APPROVAL_USED"));
    await expect(approvals.consumePlanApproval(kickoff(revoked.id))).rejects.toMatchObject(refused("APPROVAL_REVOKED"));
  });

  it("does not restore a published grant deleted before restart", async () => {
    const granted = await plan();
    await rm(recordFile(granted.id));
    const restarted = service();
    await restarted.recover();
    await expect(readFile(recordFile(granted.id))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(restarted.consumePlanApproval(kickoff(granted.id))).rejects.toMatchObject(refused("APPROVAL_NOT_FOUND"));
    const [journal] = (await readdir(join(dir, "approval-transitions"))).filter((name) => name.startsWith("audit-"));
    const saved = JSON.parse(await readFile(join(dir, "approval-transitions", journal!), "utf8"));
    expect(saved.rows[0]).toMatchObject({ action: "approval-refused", scope: { code: "APPROVAL_NOT_FOUND" } });
    expect(saved.rows[0].scope).toEqual({ code: "APPROVAL_NOT_FOUND" });
  });

  it("binds gate passage to one operation, approval and open visit without clock expiry", async () => {
    const old = await approvals.grantGateApproval({ principal, scope: gate, operationId: "gate-old" });
    const fresh = await approvals.grantGateApproval({ principal, scope: gate, operationId: "gate-fresh" });
    now = nextMonth;
    approvals = service(); // An interruption after issuance cannot select the more recent sibling.
    expect((await approvals.grantGateApproval({ principal, scope: gate, operationId: "gate-old" })).id).toBe(old.id);
    await expect(approvals.consumeGateApproval({ ...gate, approvalId: fresh.id, operationId: "gate-old" })).rejects.toMatchObject(refused("APPROVAL_SCOPE_MISMATCH"));
    const consumed = await approvals.consumeGateApproval({ ...gate, approvalId: old.id, operationId: "gate-old" });
    expect(consumed).toMatchObject({ status: "used", expiresAt: null, usedBy: {
      kind: "gate", operationId: "gate-old", itemId: gate.itemId, blockId: gate.blockId, visitAt: gate.visitAt, at: nextMonth,
    } });
    await expect(approvals.consumeGateApproval({ ...gate, approvalId: old.id, operationId: "gate-old" })).resolves.toEqual(consumed);
    await expect(approvals.consumeGateApproval({ ...gate, approvalId: old.id, operationId: "gate-fresh" })).rejects.toMatchObject(refused("APPROVAL_USED"));
    visit = now;
    await expect(approvals.consumeGateApproval({ ...gate, approvalId: fresh.id, operationId: "gate-fresh" })).rejects.toMatchObject({
      code: "APPROVAL_SCOPE_MISMATCH", message: "The gate was reopened after you approved it. Approve again.",
    });
  });

  it("resumes the exact signed gate intent saved before record issuance", async () => {
    const sibling = await approvals.grantGateApproval({ principal, scope: gate, operationId: "sibling" });
    const staging = join(dir, "approval-record.pending");
    await mkdir(staging);
    const request = { principal, scope: gate, operationId: "interrupted" };
    await expect(approvals.grantGateApproval(request)).rejects.toMatchObject(refused("APPROVAL_UNREADABLE"));
    const names = await readdir(join(dir, "approval-transitions"));
    const entry = names.find((name) => name.startsWith("APR-") && name !== `${sibling.id}.json`)!;
    const id = entry.slice(0, -5);
    await expect(readFile(recordFile(id))).rejects.toMatchObject({ code: "ENOENT" });
    await rm(staging, { recursive: true });
    const restarted = service();
    await expect(restarted.grantGateApproval({ ...request, scope: { ...gate, repo: "other" } })).rejects.toMatchObject(refused("APPROVAL_SCOPE_MISMATCH"));
    await expect(restarted.grantGateApproval(request)).resolves.toMatchObject({ id });
  });

  it("gives a gate-issued plan seven days and refuses an ordinary kickoff", async () => {
    const factoryGrant = { itemId: gate.itemId, blockId: gate.blockId, visitAt: gate.visitAt };
    const granted = await approvals.grantPlanApproval({ principal, scope, planDigest: digest, workspaceRoot: root, factoryGrant, operationId: "plan-gate" });
    expect(Date.parse(granted.expiresAt!) - Date.parse(initial)).toBe(7 * 86_400_000);
    await expect(approvals.consumePlanApproval(kickoff(granted.id))).rejects.toMatchObject(refused("APPROVAL_SCOPE_MISMATCH"));
    const start = { ...kickoff(granted.id), factoryGrant };
    visit = null;
    await expect(approvals.consumePlanApproval(start)).rejects.toMatchObject(refused("APPROVAL_SCOPE_MISMATCH"));
    visit = initial;
    await expect(approvals.consumePlanApproval(start)).resolves.toMatchObject({ status: "used" });
  });

  it("retains distinct stable audit rows across append-before-ack and month boundary", async () => {
    const granted = await approvals.grantGateApproval({ principal, scope: gate, operationId: "pass" });
    const append = writer.recordOnce.bind(writer);
    let interrupted = false;
    vi.spyOn(writer, "recordOnce").mockImplementation(async (key, event, at) => {
      const row = await append(key, event, at); // EventLog must acquire the work lock itself.
      if (event.action === "approval-used" && !interrupted) {
        interrupted = true;
        throw new Error("crash after append");
      }
      return row;
    });
    await expect(approvals.consumeGateApproval({ ...gate, approvalId: granted.id, operationId: "pass" })).rejects.toMatchObject(refused("APPROVAL_UNREADABLE"));
    now = nextMonth;
    await service().recover();
    await service().recover();
    const passage = (await rows()).filter(({ action }) => action === "approval-used" || action === "gate-approved");
    expect(passage.map(({ action }) => action).sort()).toEqual(["approval-used", "gate-approved"]);
    expect(passage.every(({ at, data, runId }) => at === initial && data?.operationId === "pass" && runId === null)).toBe(true);
    const [month] = await readdir(join(dir, "events"));
    const stored = (await readFile(join(dir, "events", month!), "utf8")).trim().split("\n").map((line) => JSON.parse(line));
    const keys = stored.filter(({ action }) => action === "approval-used" || action === "gate-approved").map(({ dedupKey }) => dedupKey);
    expect(new Set(keys).size).toBe(2);
  });

  it("audits missing and tampered targets without copying their identity or modifying them", async () => {
    const granted = await plan();
    const forged = JSON.stringify({ ...granted, scope: { ...scope, repo: "spoofed-project" } });
    await writeFile(recordFile(granted.id), forged);
    await expect(approvals.consumePlanApproval(kickoff(granted.id))).rejects.toMatchObject(refused("APPROVAL_UNREADABLE"));
    await expect(approvals.consumePlanApproval(kickoff("APR-abcdefff"))).rejects.toMatchObject(refused("APPROVAL_NOT_FOUND"));
    expect(await readFile(recordFile(granted.id), "utf8")).toBe(forged);
    for (const row of (await rows()).filter(({ action }) => action === "approval-refused")) {
      expect(row.projectId).toBeNull();
      expect(Object.keys(row.data!).sort()).toEqual(["code", "operationId"]);
    }
  });
});
