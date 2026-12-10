import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRun } from "../src/shared/collab";
import { ApprovalService } from "../src/worker/approvals";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { WorkItems } from "../src/worker/work-items";

const initial = "2026-12-31T23:59:59.000Z";
const nextMonth = "2027-01-08T00:00:00.000Z";
const principal = { type: "owner", via: "panel", osUser: "owner" } as const;
const scope = { repo: "repo", planPath: "docs/plans/feature.md", phase: 1 };
const gate = { repo: "repo", itemId: "WI-0001", blockId: "release", visitAt: initial };
const digest = `sha256:${"a".repeat(64)}`;
const brief = { goal: "Ship", tasks: ["Check", "Release"] };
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
const kickoff = (approvalId: string, patch: { repo?: string; phase?: number; path?: string; entry?: string } = {}) => ({
  approvalId,
  repo: patch.repo ?? scope.repo,
  workspaceRoot: root,
  run: createRun({ id: "R00000001", leadAgentId: "lead", workspaceId: "worktree", mode: "team", title: "Build", now, plan: {
    template: "conductor-plan v1", path: patch.path ?? scope.planPath, digest, phase: patch.phase ?? scope.phase,
    phases: 2, source: "start-plan", labels: [1], entry: patch.entry ?? null, review: "not-required",
  } }),
});

const refused = (code: string) => ({ code });

describe("approval transitions", () => {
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

  it("refuses at expiry and handles undo/consume races in either order", async () => {
    const expired = await plan();
    now = expired.expiresAt!;
    await expect(approvals.consumePlanApproval(kickoff(expired.id))).rejects.toMatchObject(refused("APPROVAL_EXPIRED"));
    const undoFirst = await plan();
    const firstLock = new Promise<void>((resolve) => { onLocked = resolve; });
    const undone = approvals.undoApproval(undoFirst.id, principal);
    await firstLock;
    const first = await Promise.allSettled([undone, approvals.consumePlanApproval(kickoff(undoFirst.id))]);
    expect(first).toMatchObject([{ status: "fulfilled", value: { status: "revoked" } }, { status: "rejected", reason: refused("APPROVAL_REVOKED") }]);
    const useFirst = await plan();
    const secondLock = new Promise<void>((resolve) => { onLocked = resolve; });
    const consumed = approvals.consumePlanApproval(kickoff(useFirst.id));
    await secondLock;
    const second = await Promise.allSettled([consumed, approvals.undoApproval(useFirst.id, principal)]);
    expect(second).toMatchObject([{ status: "fulfilled", value: { status: "used" } }, { status: "rejected", reason: refused("APPROVAL_USED") }]);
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

  it("requires exact optional brief item and canonical digest, with no sibling fallback", async () => {
    const target = { principal, scope: { repo: "repo" }, brief };
    const first = await approvals.grantBriefApproval(target);
    await approvals.grantBriefApproval(target);
    const consume = { approvalId: first.id, repo: "repo", brief };
    await expect(approvals.consumeBriefApproval({ ...consume, itemId: gate.itemId })).rejects.toMatchObject(refused("APPROVAL_SCOPE_MISMATCH"));
    await expect(approvals.consumeBriefApproval({ ...consume, brief: { ...brief, goal: "Deploy" } })).rejects.toMatchObject(refused("APPROVAL_DIGEST_MISMATCH"));
    await expect(approvals.consumeBriefApproval(consume)).resolves.toMatchObject({ status: "used" });
    await expect(approvals.consumeBriefApproval(consume)).rejects.toMatchObject(refused("APPROVAL_USED"));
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
