import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkTeam } from "../src/shared/team";
import type { GrantRequestView, ProjectSelector } from "../src/shared/views";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { approvalWorkspace, CONDUCTOR_PANEL_CONTRIBUTION_ID, createOwnerRegistry, pendingBriefRevision, type OwnerRegistry } from "../src/worker/approval-grants";
import { ApprovalService } from "../src/worker/approvals";
import type { FactoryProject } from "../src/worker/factory-root";
import { lockoutFile } from "../src/worker/owner-lockout";
import { EventLog } from "../src/worker/event-log";
import { Store, type LeadSession } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const text = `# Checked plan
Template: conductor-plan v1
Status: approved
Review: optional
Mode: team
Rounds: 1
Plan approval: no
Team: Plan Build

## Goal
G1: The owner confirms the board.
## Requirements
1. Record it before kickoff.
## Decisions
1. Keep confirmation.
## Design
Read the draft as-is.
## Constraints
1. No launch on failure.
## Risks
none
## Open Questions
Q1 — Keep a copy? — blocks: none — pick: yes
## Tasks
### 1. Save draft
- Role: builder
- After: none
- Files: src/draft.ts
- Done when: Draft tests pass.
## Acceptance
1. The owner sees it.
## Gates
1. Draft tests pass. (proves: G1)
## Not in scope
1. Live deployment.
`;
const planPath = "docs/plans/build.md";
const startedAt = "2026-12-10T12:00:00.000Z";
const owner = { panel: { surface: "panel", contributionId: CONDUCTOR_PANEL_CONTRIBUTION_ID } };
const foreign = { panel: { surface: "panel", contributionId: "another" } };
const digest = (plan: string) => `sha256:${createHash("sha256").update(plan).digest("hex")}`;
const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
const changed = vi.fn();
const notify = vi.fn(async () => true);
const lookup = vi.fn(async ({ projectId = "repo" }: ProjectSelector): Promise<FactoryProject> => ({ ok: true, projectId, root: workspace }));
const log = vi.fn<(message: string) => void>();
const ownerUser = vi.fn(() => "owner");
const sendBackCard = vi.fn(async () => ({}));
const returnToFactory = vi.fn(async () => ({ lands: "block" }));
let root: string;
let namespace: string;
let workspace: string;
let store: Store;
let approvals: ApprovalService;
let events: EventLog;
let registry: OwnerRegistry;
const checked = checkTeam({ version: 1, mode: "team", name: "Plan Build", lead: { agent: "claude" }, roles: [
  { name: "builder", agent: "claude", folders: [], instructions: "Build" },
] });
if (!checked.ok) throw new Error(checked.errors.join("\n"));
const team = checked.team;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-owner-"));
  namespace = join(root, "state");
  workspace = join(root, "repo");
  await mkdir(join(workspace, "docs/plans"), { recursive: true });
  await writeFile(join(workspace, planPath), text);
  store = new Store(namespace, () => undefined);
  await store.load();
  events = new EventLog(namespace, { stateRoot: root });
  approvals = new ApprovalService(namespace, {
    stateRoot: root, clock: () => startedAt, openVisit: async () => startedAt,
    writer: { recordOnce: (key, event, at) => events.appendOnce(key, event, at) },
  });
  registry = createOwnerRegistry({
    approvals, store, notify, changed, ownerUser, log,
    workspace: lookup,
    resolveTeam: async () => ({ team, source: { kind: "file", file: "build.team.json" } }),
    actions: { sendBackCard: { execute: sendBackCard }, returnToFactory: { execute: returnToFactory, panelOnly: true } },
    verifyBoard: (context, projectId) => context === board && projectId === "repo",
  });
  registry.registerPanels({ handle(name, handler) {
    handlers.set(name, handler);
    return { dispose() { handlers.delete(name); } };
  } });
  vi.clearAllMocks();
});

afterEach(async () => {
  registry.dispose();
  handlers.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  await rm(root, { force: true, recursive: true });
});

const board = {};
const factoryBoard = { panel: { surface: "editor", contributionId: "factory-board" } };
const panel = async (name: string, input: unknown = {}, context: unknown = owner) => handlers.get(`api.${name}`)!(input, context);
const askPlan = () => registry.request({ action: "grantApproval", input: { planPath } });
const pending = async () => await panel("pendingGrants") as GrantRequestView[];

async function allFiles(path: string): Promise<string[]> {
  const paths = await readdir(path, { withFileTypes: true });
  const contents: string[] = [];
  for (const entry of paths) {
    if (entry.isDirectory()) contents.push(...await allFiles(join(path, entry.name)));
    else contents.push(await readFile(join(path, entry.name), "utf8"));
  }
  return contents;
}

describe("owner panel boundary", () => {
  it("logs wrong-frame refusals without payload, once per minute per handler and frame", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse(startedAt));
    const input = { cardId: "private-card" };
    const confirm = "owner action refused outside the panel: confirmBriefCard surface=editor contributionId=factory-board";
    const pending = "owner action refused outside the panel: pendingGrants surface=editor contributionId=factory-board";

    await expect(panel("confirmBriefCard", input, factoryBoard)).resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
    await expect(panel("pendingGrants", input, factoryBoard)).resolves.toEqual([]);
    clock.mockReturnValue(Date.parse(startedAt) + 59_999);
    await panel("confirmBriefCard", input, factoryBoard);
    await panel("pendingGrants", input, factoryBoard);
    await panel("confirmBriefCard", input, { panel: { surface: "panel", contributionId: "factory-board" } });
    await panel("confirmBriefCard", input, { panel: { surface: "editor", contributionId: "another" } });
    expect(log.mock.calls).toEqual([
      [confirm], [pending],
      ["owner action refused outside the panel: confirmBriefCard surface=panel contributionId=factory-board"],
      ["owner action refused outside the panel: confirmBriefCard surface=editor contributionId=another"],
    ]);

    clock.mockReturnValue(Date.parse(startedAt) + 60_000);
    await panel("confirmBriefCard", input, factoryBoard);
    await panel("pendingGrants", input, factoryBoard);
    expect(log.mock.calls.slice(4)).toEqual([[confirm], [pending]]);
  });

  it("audits wrong-frame mutations, but not refused grant reads", async () => {
    const transitions = join(namespace, "approval-transitions");
    await mkdir(transitions, { mode: 0o700 });
    const auditFiles = async () => (await readdir(transitions)).filter((name) => name.startsWith("audit-"));

    await expect(panel("pendingGrants", {}, factoryBoard)).resolves.toEqual([]);
    await expect(panel("boardGrantStatus", { projectId: "repo" }, factoryBoard)).resolves.toBeNull();
    expect(await auditFiles()).toEqual([]);

    const refusal = {
      ok: false, code: "GRANT_WRONG_SURFACE",
      error: "Owner actions work in the Conductor sidebar panel. Open it from the Conductor icon in Orca's sidebar.",
    };
    await expect(panel("approveCard", {}, factoryBoard)).resolves.toEqual(refusal);
    await expect(panel("approveCard", {}, factoryBoard)).resolves.toEqual(refusal);
    expect(await auditFiles()).toHaveLength(2);
  });

  it("names owner unavailability separately from invalid action input", async () => {
    await expect(panel("denyGrantRequest", {})).resolves.toEqual({
      ok: false, code: "APPROVAL_SCOPE_MISMATCH", error: "Review the action and submit a valid owner request.",
    });
    await expect(panel("grantApproval", { planPath: 1 })).resolves.toEqual({
      ok: false, code: "APPROVAL_SCOPE_MISMATCH", error: "Review the action and submit a valid owner request.",
    });
    ownerUser.mockReturnValueOnce("");
    await expect(panel("grantApproval", { planPath, expectedDigest: digest(text) })).resolves.toEqual({
      ok: false, code: "GRANT_FORBIDDEN", error: "Only the owner can do this.",
    });
  });

  it("only lets the verified sidebar submit a parked item for return", async () => {
    const input = { projectId: "repo", itemId: "WI00000001", seq: 3 };
    await expect(panel("returnToFactory", input, factoryBoard))
      .resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
    await expect(registry.request({ action: "returnToFactory", input }))
      .resolves.toMatchObject({ ok: false, code: "GRANT_FORBIDDEN" });
    expect(returnToFactory).not.toHaveBeenCalled();
    await expect(panel("returnToFactory", input)).resolves.toMatchObject({ ok: true, lands: "block" });
    expect(returnToFactory).toHaveBeenCalledWith(
      { ...input, workspacePath: workspace }, expect.objectContaining({ projectId: "repo" }),
    );
  });

  it("requires host caller proof independently of request fields and exact reviewed bytes", async () => {
    const input = { planPath, expectedDigest: digest(text) };
    await expect(panel("grantApproval", { ...input, panel: owner.panel }, foreign)).resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
    await expect(panel("grantApproval", input, { panel: { ...owner.panel, surface: "editor" } })).resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
    await expect(panel("grantApproval", { ...input, expectedDigest: digest("stale") })).resolves.toMatchObject({ ok: false, code: "GRANT_DIGEST_STALE" });
    const requiresReview = text.replace("Review: optional", "Review: required");
    await writeFile(join(workspace, planPath), requiresReview);
    await expect(panel("grantApproval", { ...input, expectedDigest: digest(requiresReview) })).resolves.toMatchObject({ ok: false, code: "GRANT_PLAN_INVALID", error: expect.stringContaining("REVIEW_REQUIRED") });
    expect(await approvals.readApprovalRecords()).toEqual([]);
    await writeFile(join(workspace, planPath), text);
    const granted = await panel("grantApproval", input);
    expect(granted).toMatchObject({ ok: true, record: { principal: { via: "panel" }, planDigest: digest(text), state: "granted" } });
    expect(granted).not.toHaveProperty("record.scope.workspaceId");
    expect(JSON.stringify(granted)).not.toContain('"mac"');
  });

  it("scopes non-owner reads to the selected project and derives stale without any secret fields", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(startedAt));
    await panel("grantApproval", { planPath, expectedDigest: digest(text) });
    const adapter = {
      orca: { host: { call: async () => ({ projects: [
        { id: "repo", path: workspace, hostId: "local" }, { id: "unrelated", path: root, hostId: "local" },
      ] }) } },
      listWorkspaces: async () => [],
      focusedWorkspace: async () => ({ workspaceId: `repo::${workspace}` }),
    } as unknown as OrcaAdapter;
    const api = createApi({ adapter, store, workItems: new WorkItems(namespace), eventLog: events, approvals, intake: {} as never,
      settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [] });
    const records = await api.approvalRecords();
    expect(records).toMatchObject([{ kind: "plan", state: "granted", scope: { repo: "repo" } }]);
    expect(JSON.stringify(records)).not.toMatch(/"(mac|code|osUser)"/);
    expect(await api.approvalRecords({ projectId: "unrelated" })).toEqual([]);
    await writeFile(join(workspace, planPath), text + "\n");
    await expect(api.approvalFor({ planPath, phase: null, projectId: "repo" })).resolves.toMatchObject({ state: "stale" });
    await expect(api.approvalRecords({ allProjects: true })).resolves.toHaveLength(1);
  });

  it("distinguishes identical plan requests by resolved project and only redeems the selected one", async () => {
    await askPlan();
    await registry.request({ action: "grantApproval", input: { planPath, projectId: "other-project" } });
    const [first, second] = await pending();
    expect(first?.target).toBe(second?.target);
    expect(first?.detail).toContain("Project repo\n");
    expect(second?.detail).toContain("Project other-project\n");
    await expect(registry.redeem({ requestId: second!.requestId, code: second!.code })).resolves.toMatchObject({
      ok: true, record: { scope: { repo: "other-project", planPath }, planDigest: digest(text) },
    });
    expect((await approvals.readApprovalRecords()).map((record) => record.scope.repo)).toEqual(["other-project"]);
  });

  it("refuses a stale or omitted displayed phase even when the pending plan digest still matches", async () => {
    const plan = { template: "conductor-plan v1", path: planPath, digest: digest(text), phase: 2, phases: 2, source: "start-plan",
      labels: [1], entry: null, review: "not-required" } as const;
    const brief = { brief: { title: "Plan", goal: "Build", requirements: [], acceptance: [], constraints: [], outOfScope: [] },
      roles: [], tasks: [], rounds: 1, reason: "", planApproval: false, seq: 1, at: startedAt, plan: { ...plan, labels: [1] } };
    await store.setLead({ terminalId: "lead", workspaceId: null, path: workspace, projectId: "repo", projectName: "Repo",
      source: { kind: "inline" }, team, mode: null, locked: null, roles: [], brief, agentSessionId: null, createdAt: startedAt, endedAt: null });
    const input = { terminalId: "lead", planPath, projectId: "repo", expectedDigest: plan.digest };
    await expect(panel("grantApproval", { ...input, phase: 1 })).resolves.toMatchObject({ ok: false, code: "APPROVAL_SCOPE_MISMATCH" });
    await expect(panel("grantApproval", input)).resolves.toMatchObject({ ok: false, code: "GRANT_DIGEST_STALE" });
    await expect(panel("grantApproval", { ...input, phase: null })).resolves.toMatchObject({ ok: false, code: "APPROVAL_SCOPE_MISMATCH" });
    expect(await approvals.readApprovalRecords()).toEqual([]);
    await store.setPendingBrief("lead", { ...brief, plan: { ...brief.plan, phase: null, phases: null } });
    // A named lead without a workspace fails closed instead of getting a project-wide grant.
    await expect(panel("grantApproval", { ...input, phase: null })).resolves.toMatchObject({ ok: false, code: "APPROVAL_SCOPE_MISMATCH", error: expect.stringContaining("workspace") });
    expect(await approvals.readApprovalRecords()).toEqual([]);
    await store.patchLead("lead", { workspaceId: "tree-a" });
    await expect(panel("grantApproval", { ...input, phase: null })).resolves.toMatchObject({ ok: true, record: { scope: { phase: null, workspaceId: "tree-a" } } });
  });

  it("binds a lead without a saved workspace to the one Orca lists at its path", async () => {
    const plan = { template: "conductor-plan v1", path: planPath, digest: digest(text), phase: null, phases: null, source: "start-plan",
      labels: [1], entry: null, review: "not-required" } as const;
    const brief = { brief: { title: "Plan", goal: "Build", requirements: [], acceptance: [], constraints: [], outOfScope: [] },
      roles: [], tasks: [], rounds: 1, reason: "", planApproval: false, seq: 1, at: startedAt, plan: { ...plan, labels: [1] } };
    await store.setLead({ terminalId: "lead", workspaceId: null, path: workspace, projectId: "repo", projectName: "Repo",
      source: { kind: "inline" }, team, mode: null, locked: null, roles: [], brief, agentSessionId: null, createdAt: startedAt, endedAt: null });
    lookup.mockResolvedValueOnce({ ok: true, projectId: "repo", root: workspace, workspaceId: "tree-a" });
    await expect(panel("grantApproval", { terminalId: "lead", planPath, phase: null, projectId: "repo", expectedDigest: plan.digest }))
      .resolves.toMatchObject({ ok: true, record: { scope: { workspaceId: "tree-a" } } });
  });

  it("shows a bound approval only in its own workspace, and an unbound one everywhere", async () => {
    vi.spyOn(Date, "now").mockReturnValue(Date.parse(startedAt));
    const adapter = {
      orca: { host: { call: async () => ({ projects: [{ id: "repo", path: workspace, hostId: "local" }] }) } },
      listWorkspaces: async () => [{ id: "tree-a", projectId: "repo", path: workspace, hostId: "local" }],
      focusedWorkspace: async () => null,
    } as unknown as OrcaAdapter;
    await expect(approvalWorkspace(adapter, { projectId: "repo", workspacePath: workspace })).resolves.toMatchObject({ root: workspace, workspaceId: "tree-a" });
    const api = createApi({ adapter, store, workItems: new WorkItems(namespace), eventLog: events, approvals, intake: {} as never,
      settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [] });
    const find = (extra: { workspaceId?: string; workspacePath?: string } = {}) => api.approvalFor({ planPath, phase: null, projectId: "repo", ...extra });
    const principal = { type: "owner", via: "panel", osUser: "owner" } as const;
    const scope = { repo: "repo", planPath, phase: null };
    const unbound = await approvals.grantPlanApproval({ principal, scope, planDigest: digest(text), workspaceRoot: workspace });
    expect(unbound.scope).not.toHaveProperty("workspaceId");
    const bound = await approvals.grantPlanApproval({ principal, scope: { ...scope, workspaceId: "tree-b" }, planDigest: digest(text), workspaceRoot: workspace });
    await expect(find({ workspaceId: "tree-b" })).resolves.toMatchObject({ id: bound.id });
    await expect(find({ workspaceId: "tree-a" })).resolves.toMatchObject({ id: unbound.id });
    await expect(find({ workspacePath: workspace })).resolves.toMatchObject({ id: unbound.id });
    await expect(find()).resolves.toMatchObject({ id: bound.id });
  });

  it("shows a code only through the verified panel and creates at most one effect", async () => {
    const opened = await askPlan();
    const [request] = await pending();
    expect(opened).toMatchObject({ ok: true, requestId: request!.requestId });
    expect(JSON.stringify(opened)).not.toContain('"code"');
    expect(request!.code).toMatch(/^\d{6}$/);
    await expect(panel("pendingGrants", {}, foreign)).resolves.toEqual([]);
    const redemption = { requestId: request!.requestId, code: request!.code };
    await expect(registry.redeem({ ...redemption, action: "revokeApproval" })).resolves.toMatchObject({ ok: false, code: "GRANT_FORBIDDEN" });
    await expect(registry.redeem(redemption)).resolves.toMatchObject({ ok: true, record: { principal: { via: "cli" } } });
    await expect(registry.redeem(redemption)).resolves.toMatchObject({ ok: false, code: "GRANT_REQUEST_EXPIRED" });
    expect(await approvals.readApprovalRecords()).toHaveLength(1);
    expect(await pending()).toEqual([]);
    expect(changed).toHaveBeenCalledTimes(2);
    expect((await allFiles(namespace)).join("\n")).not.toContain(`"${request!.code}"`);
    expect(notify).not.toHaveBeenCalled();
  });

  it("freezes exact normalized detail for a non-Approve action and refuses a sibling code", async () => {
    const input = { itemId: "WI-0001", blockId: "release", visitAt: startedAt, expectedRevision: "rev", note: "  Move this check\nnow.  " };
    await registry.request({ action: "sendBackCard", input });
    const [request] = await pending();
    expect(request).toMatchObject({ action: "sendBackCard", target: expect.stringContaining("WI-0001"), detail: expect.stringContaining("Move this check\nnow.") });
    input.note = "replacement";
    await askPlan();
    const [, other] = await pending();
    await expect(registry.redeem({ requestId: request!.requestId, code: other!.code })).resolves.toMatchObject({ ok: false, code: "GRANT_CODE_INVALID" });
    await expect(registry.redeem({ requestId: request!.requestId, code: request!.code })).resolves.toMatchObject({ ok: true });
    expect(sendBackCard).toHaveBeenCalledWith(expect.objectContaining({ note: "Move this check\nnow.", visitAt: startedAt }), expect.objectContaining({ operationId: expect.any(String) }));
  });

  describe("owner request limits", () => {
    const auditRows = async () => (await readdir(join(namespace, "approvals")).catch(() => [] as string[])).filter((name) => name.startsWith("audit-")).length;
    const wrongFor = (code: string) => (code === "000000" ? "000001" : "000000");

    it("locks every owner request after five wrong codes across requests, drops open requests, and backs off longer each time", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      const lockOut = async () => {
        let outcome: unknown;
        for (let attempt = 0; attempt < 5; attempt++) {
          const asked = await askPlan();
          expect(asked.ok).toBe(true);
          const [request] = await pending();
          outcome = await registry.redeem({ requestId: request!.requestId, code: wrongFor(request!.code) });
        }
        return outcome;
      };
      expect(await lockOut()).toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
      expect(await pending()).toEqual([]);
      const rows = await auditRows();
      // While locked, nothing writes a durable row and nothing is accepted.
      await expect(askPlan()).resolves.toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
      await expect(registry.redeem({ requestId: "missing", code: "000000" })).resolves.toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
      expect(await auditRows()).toBe(rows);
      await vi.advanceTimersByTimeAsync(29_000);
      await expect(askPlan()).resolves.toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
      await vi.advanceTimersByTimeAsync(6 * 60_000);
      expect(await lockOut()).toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
      await vi.advanceTimersByTimeAsync(59_000);
      await expect(askPlan()).resolves.toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
      await vi.advanceTimersByTimeAsync(2_000);
      expect((await askPlan()).ok).toBe(true);
      const [request] = await pending();
      await expect(registry.redeem({ requestId: request!.requestId, code: request!.code })).resolves.toMatchObject({ ok: true });
    });

    it("forgets wrong codes that are far apart", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      for (let attempt = 0; attempt < 8; attempt++) {
        await expect(registry.redeem({ requestId: `unknown-${attempt}`, code: "000000" })).resolves.toMatchObject({ ok: false, code: "GRANT_REQUEST_EXPIRED" });
        await vi.advanceTimersByTimeAsync(16 * 60_000);
      }
      expect((await askPlan()).ok).toBe(true);
    });

    it("counts a redeem for an unknown request as a failed guess", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      for (let attempt = 0; attempt < 4; attempt++) {
        await expect(registry.redeem({ requestId: `unknown-${attempt}`, code: "000000" })).resolves.toMatchObject({ ok: false, code: "GRANT_REQUEST_EXPIRED" });
      }
      await expect(registry.redeem({ requestId: "unknown-4", code: "000000" })).resolves.toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
      await expect(askPlan()).resolves.toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
    });

    describe("across a worker restart (#119)", () => {
      const restarted = (log?: (message: string) => void) => createOwnerRegistry({
        approvals, store, notify, changed, ownerUser: () => "owner", log, lockout: lockoutFile(namespace, log),
        workspace: async ({ projectId = "repo" }) => ({ ok: true, projectId, root: workspace }),
        resolveTeam: async () => ({ team, source: { kind: "file", file: "build.team.json" } }),
      });
      const wrongGuesses = async (owner: OwnerRegistry, count: number) => {
        let outcome: unknown;
        for (let attempt = 0; attempt < count; attempt++) outcome = await owner.redeem({ requestId: `unknown-${attempt}`, code: "000000" });
        return outcome;
      };

      it("keeps a lockout and the failures counted so far when the registry is rebuilt", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        const before = restarted();
        expect(await wrongGuesses(before, 5)).toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
        before.dispose();
        const after = restarted();
        await expect(after.redeem({ requestId: "missing", code: "000000" })).resolves.toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
        await vi.advanceTimersByTimeAsync(31_000);
        await expect(after.redeem({ requestId: "missing", code: "000000" })).resolves.toMatchObject({ ok: false, code: "GRANT_REQUEST_EXPIRED" });

        // Three wrong codes before the restart and two after make the five that lock.
        const fresh = restarted();
        await vi.advanceTimersByTimeAsync(60 * 60_000);
        expect(await wrongGuesses(fresh, 3)).toMatchObject({ ok: false, code: "GRANT_REQUEST_EXPIRED" });
        fresh.dispose();
        expect(await wrongGuesses(restarted(), 2)).toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
      });

      it("treats a damaged lockout file as a full lockout and says so", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        await writeFile(join(namespace, "owner-lockout.json"), "{ not json", { mode: 0o600 });
        const logged: string[] = [];
        const owner = restarted((message) => logged.push(message));
        await expect(owner.redeem({ requestId: "missing", code: "000000" })).resolves.toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
        expect(logged.join("\n")).toMatch(/owner lockout: the lockout file could not be read/);
        await vi.advanceTimersByTimeAsync(15 * 60_000 + 1_000);
        await expect(owner.redeem({ requestId: "missing", code: "000000" })).resolves.toMatchObject({ ok: false, code: "GRANT_REQUEST_EXPIRED" });
      });

      it("does not lock for longer than the maximum when the file claims a far-future time", async () => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        const now = Date.now();
        await writeFile(join(namespace, "owner-lockout.json"),
          JSON.stringify({ failures: 0, lockLevel: 9, lockedUntil: now + 10 * 365 * 24 * 3_600_000, lastLockAt: now, lastFailureAt: now }), { mode: 0o600 });
        const owner = restarted();
        await expect(owner.redeem({ requestId: "missing", code: "000000" })).resolves.toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
        await vi.advanceTimersByTimeAsync(15 * 60_000 + 1_000);
        await expect(owner.redeem({ requestId: "missing", code: "000000" })).resolves.toMatchObject({ ok: false, code: "GRANT_REQUEST_EXPIRED" });
      });
    });

    it("caps open requests and the request rate without writing an audit row per refusal", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      for (let count = 0; count < 4; count++) expect((await askPlan()).ok).toBe(true);
      const rows = await auditRows();
      for (let count = 0; count < 3; count++) await expect(askPlan()).resolves.toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
      expect(await auditRows()).toBe(rows);
      expect(await pending()).toHaveLength(4);
      // Closing requests frees the cap, but the window still counts them: ten requests per five minutes.
      for (const request of await pending()) await panel("denyGrantRequest", { requestId: request.requestId });
      for (let count = 0; count < 6; count++) {
        expect((await askPlan()).ok).toBe(true);
        for (const request of await pending()) await panel("denyGrantRequest", { requestId: request.requestId });
      }
      await expect(askPlan()).resolves.toMatchObject({ ok: false, code: "GRANT_RATE_LIMITED" });
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 1);
      expect((await askPlan()).ok).toBe(true);
    });
  });

  it("closes after three invalid codes, denial and clock expiry; board reads receive time only", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await askPlan();
    let [request] = await pending();
    const code = request!.code === "000000" ? "000001" : "000000";
    for (let attempt = 0; attempt < 3; attempt++) {
      await expect(registry.redeem({ requestId: request!.requestId, code })).resolves.toMatchObject({ ok: false, code: "GRANT_CODE_INVALID" });
    }
    await expect(registry.redeem({ requestId: request!.requestId, code: request!.code })).resolves.toMatchObject({ ok: false, code: "GRANT_REQUEST_EXPIRED" });
    await askPlan();
    [request] = await pending();
    expect(await panel("boardGrantStatus", { projectId: "repo" })).toBe(null);
    expect(await panel("boardGrantStatus", { projectId: "repo" }, board)).toEqual({ expiresAt: request!.expiresAt });
    await expect(panel("denyGrantRequest", { requestId: request!.requestId }, foreign)).resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
    await expect(panel("denyGrantRequest", { requestId: request!.requestId })).resolves.toEqual({ ok: true });
    expect(await panel("boardGrantStatus", { projectId: "repo" }, board)).toBeNull();
    await askPlan();
    [request] = await pending();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await pending()).toEqual([]);
    expect(await panel("boardGrantStatus", { projectId: "repo" }, board)).toBeNull();
    expect(changed).toHaveBeenCalledTimes(6);
    expect(await approvals.readApprovalRecords()).toEqual([]);
  });

  it("refuses changed plan bytes after the terminal has requested a code", async () => {
    await askPlan();
    const [request] = await pending();
    await writeFile(join(workspace, planPath), text + "\n");
    await expect(registry.redeem({ requestId: request!.requestId, code: request!.code })).resolves.toMatchObject({ ok: false, code: "GRANT_DIGEST_STALE" });
    expect(await approvals.readApprovalRecords()).toEqual([]);
  });

  it("checks the exact non-factory brief revision in the serialized mutation without minting a record", async () => {
    const pending = { brief: { title: "Brief", goal: "Build", requirements: [], acceptance: [], constraints: [], outOfScope: [] }, roles: [], tasks: [], rounds: 1, reason: "", planApproval: false, seq: 1, at: startedAt };
    const lead: LeadSession = { terminalId: "lead", workspaceId: null, path: workspace, projectId: "repo", projectName: "Repo", source: { kind: "inline" }, team, mode: null, locked: null, roles: [], brief: pending, agentSessionId: null, createdAt: startedAt, endedAt: null };
    await store.setLead(lead);
    const input = { terminalId: "lead", expectedRevision: pendingBriefRevision(pending) };
    await registry.request({ action: "confirmBriefCard", input });
    const [request] = await panel("pendingGrants") as GrantRequestView[];
    await store.setPendingBrief("lead", { ...pending, seq: 2 });
    await expect(registry.redeem({ requestId: request!.requestId, code: request!.code })).resolves.toMatchObject({ ok: false, code: "GRANT_DIGEST_STALE" });
    expect(notify).not.toHaveBeenCalled();
    const fresh = store.lead("lead")!.brief!;
    await expect(panel("confirmBriefCard", { ...input, expectedRevision: pendingBriefRevision(fresh) })).resolves.toMatchObject({ ok: true, outcome: "notified" });
    expect(store.lead("lead")?.brief?.confirmedBy).toBe("panel");
    expect(await approvals.readApprovalRecords()).toEqual([]);
  });
});
