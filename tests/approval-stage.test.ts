import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { digestBrief } from "../src/shared/approvals";
import { createRun, type PendingBrief } from "../src/shared/collab";
import { blankTeam } from "../src/shared/team";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { CONDUCTOR_PANEL_CONTRIBUTION_ID, createOwnerRegistry, pendingBriefRevision } from "../src/worker/approval-grants";
import { ApprovalService } from "../src/worker/approvals";
import { EventLog } from "../src/worker/event-log";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const initial = "2026-12-10T12:00:00.000Z";
const later = "2026-12-18T12:00:00.000Z";
const principal = { type: "owner", via: "panel", osUser: "owner" } as const;
const scope = { repo: "repo", itemId: "WI-0001", blockId: "release", visitAt: initial };
const brief = { title: "One-off", goal: "Check the revision", requirements: [], acceptance: [], constraints: [], outOfScope: [] };
let root: string;
let dir: string;
let now: string;
let open: string | null;
let events: EventLog;
let approvals: ApprovalService;
let runs: Store;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-stage-"));
  dir = join(root, "state");
  now = initial;
  open = initial;
  events = new EventLog(dir, { stateRoot: root });
  runs = new Store(dir);
  approvals = new ApprovalService(dir, { stateRoot: root, clock: () => now, openVisit: async () => open, readRun: (id) => runs.readReservedRun(id),
    writer: { recordOnce: (key, event, at) => events.appendOnce(key, event, at) } });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const gate = (operationId: string) => approvals.grantGateApproval({ principal, scope, operationId });
const pass = (approvalId: string, operationId: string, patch: Partial<typeof scope> = {}) => approvals.consumeGateApproval({ ...scope, ...patch, approvalId, operationId });

describe("gate and dormant brief consumers", () => {
  it("fails closed on a revoked or missing named gate grant even if a sibling is valid", async () => {
    const revoked = await gate("release-old");
    const sibling = await gate("release-new");
    await approvals.revokeApproval(revoked.id, principal);
    await expect(pass(revoked.id, "release-old")).rejects.toMatchObject({ code: "APPROVAL_REVOKED" });
    await expect(pass("APR-abcdefff", "release-new")).rejects.toMatchObject({ code: "APPROVAL_NOT_FOUND" });
    await expect(pass(sibling.id, "release-old")).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
    await expect(pass(sibling.id, "release-new", { visitAt: later })).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
    open = null;
    await expect(pass(sibling.id, "release-new")).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
    expect((await approvals.readApprovalRecords()).find(({ id }) => id === sibling.id)?.status).toBe("granted");
  });

  it("can ship without a Release run after a week, once for its decision and visit", async () => {
    const recorded = await gate("ship-without-stage");
    now = later;
    const shipped = await pass(recorded.id, "ship-without-stage");
    expect(shipped).toMatchObject({ status: "used", expiresAt: null, usedBy: {
      kind: "gate", operationId: "ship-without-stage", itemId: scope.itemId, blockId: scope.blockId, visitAt: initial, at: later,
    } });
    expect(shipped.usedBy).not.toHaveProperty("runId");
    await expect(pass(recorded.id, "another-decision")).rejects.toMatchObject({ code: "APPROVAL_USED" });
    await expect(approvals.undoApproval(recorded.id, principal)).rejects.toMatchObject({ code: "APPROVAL_USED" });
    open = later;
    // Recovering the durable decision is not a second passage, even after its visit closed.
    await expect(pass(recorded.id, "ship-without-stage")).resolves.toEqual(shipped);
    const passage = (await events.list()).events.filter(({ action }) => action === "approval-used" || action === "gate-approved");
    expect(passage.map(({ action }) => action).sort()).toEqual(["approval-used", "gate-approved"]);
    expect(passage.every(({ runId, data }) => runId === null && data?.visitAt === initial && data?.operationId === "ship-without-stage")).toBe(true);
  });

  it("requires the exact brief id, project, optional item and digest, not a valid sibling", async () => {
    const withoutItem = { principal, scope: { repo: scope.repo }, brief };
    const scoped = await approvals.grantBriefApproval({ ...withoutItem, scope: { repo: scope.repo, itemId: scope.itemId } });
    const revoked = await approvals.grantBriefApproval(withoutItem);
    const used = await approvals.grantBriefApproval(withoutItem);
    const sibling = await approvals.grantBriefApproval(withoutItem);
    await approvals.revokeApproval(revoked.id, principal);
    const run = createRun({ id: "R00000001", leadAgentId: "lead", workspaceId: "workspace", mode: "team", title: brief.title,
      brief: { ...brief, userConfirmation: "Approved" }, approvalId: used.id, now: initial });
    const consume = (approvalId: string, patch = {}) => approvals.consumeBriefApproval({ approvalId, repo: scope.repo, brief, runId: run.id, ...patch });
    await expect(consume(scoped.id)).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
    await expect(consume(used.id, { repo: "another" })).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
    await expect(consume(used.id, { brief: { ...brief, goal: "Changed" } })).rejects.toMatchObject({ code: "APPROVAL_DIGEST_MISMATCH" });
    await expect(consume(used.id)).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
    await runs.create({ ...run, projectId: "another" });
    await expect(consume(used.id)).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
    await runs.mutate(run.id, (saved) => ({ ...saved, projectId: scope.repo }));
    await expect(consume(used.id)).resolves.toMatchObject({ status: "used", briefDigest: digestBrief(brief), usedBy: { runId: run.id } });
    await expect(consume(used.id)).rejects.toMatchObject({ code: "APPROVAL_USED" });
    await expect(consume(revoked.id)).rejects.toMatchObject({ code: "APPROVAL_REVOKED" });
    expect((await approvals.readApprovalRecords()).find(({ id }) => id === sibling.id)?.status).toBe("granted");
  });

  it("keeps legacy confirmation separate from verified non-factory brief confirmation", async () => {
    const dormant = await approvals.grantBriefApproval({ principal, scope: { repo: scope.repo }, brief });
    const store = new Store(dir);
    const pending: PendingBrief = { brief, roles: [], tasks: [], rounds: 1, reason: "", planApproval: false, seq: 1, at: initial };
    await store.setLead({ terminalId: "lead", workspaceId: null, projectId: scope.repo, path: root, projectName: "Repo", team: blankTeam("One-off"),
      source: { kind: "inline" }, mode: null, locked: null, roles: [], agentSessionId: null, brief: pending, createdAt: initial, endedAt: null });
    const notify = vi.fn(async () => true);
    const adapter = { orca: {}, send: notify } as unknown as OrcaAdapter;
    const api = createApi({ adapter, store, workItems: new WorkItems(dir), eventLog: events, approvals, intake: {} as never,
      settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [] });
    await expect(api.confirmBrief({ terminalId: "lead" })).resolves.toEqual({ ok: true, notified: true });
    expect(store.pendingBrief("lead")?.confirmedBy).toBe("panel");
    const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
    const registry = createOwnerRegistry({ approvals, store, notify, changed() {}, ownerUser: () => "owner",
      workspace: async () => ({ ok: true, projectId: scope.repo, root }), resolveTeam: async () => null });
    registry.registerPanels({ handle(name, handler) {
      handlers.set(name, handler);
      return { dispose() { handlers.delete(name); } };
    } });
    try {
      const newer = { ...pending, seq: 2 };
      await store.setPendingBrief("lead", newer);
      const confirm = handlers.get("api.confirmBriefCard")!;
      const request = { terminalId: "lead", expectedRevision: pendingBriefRevision(newer) };
      const owner = { panel: { contributionId: CONDUCTOR_PANEL_CONTRIBUTION_ID, surface: "panel" } };
      await expect(confirm(request, {})).resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
      await store.patchLead("lead", { factory: { itemId: scope.itemId, blockId: scope.blockId, briefDigest: digestBrief(brief) } });
      await expect(api.confirmBrief({ terminalId: "lead" })).resolves.toEqual({ ok: false, notified: false });
      await expect(confirm(request, owner)).resolves.toMatchObject({ ok: false, code: "APPROVAL_SCOPE_MISMATCH" });
      expect(store.pendingBrief("lead")?.confirmedBy).toBeUndefined();
      await store.patchLead("lead", { factory: undefined });
      await expect(confirm(request, owner)).resolves.toMatchObject({ ok: true, outcome: "notified" });
      expect(notify).toHaveBeenCalledTimes(2);
      expect(await approvals.readApprovalRecords()).toMatchObject([{ id: dormant.id, status: "granted" }]);
    } finally {
      registry.dispose();
    }
  });
});
