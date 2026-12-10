import { readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import * as osApi from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalError, digestBrief } from "../src/shared/approvals";
import { addTasks, createRun, type PendingBrief, type PlanProvenance } from "../src/shared/collab";
import { conductorStateRoot, dataDir } from "../src/shared/paths";
import { checkTeam } from "../src/shared/team";
import type { WorkItem } from "../src/shared/work-items";
import type { OrcaAdapter, OrcaWorker } from "../src/worker/adapter";
import { ApprovalService } from "../src/worker/approvals";
import { handleShim, initCollaboration, materializeApprovalKickoff, type ApprovalKickoffDeps } from "../src/worker/collab";
import { EventLog } from "../src/worker/event-log";
import activate, { deactivate } from "../src/worker/main";
import { readPlanDigest } from "../src/worker/plan-import";
import { Store, type FactoryLaunch, type LeadSession } from "../src/worker/store";

const mockHome = vi.hoisted(() => ({ path: "" }));
vi.mock("node:os", async (original) => {
  const os = await original<typeof osApi>();
  return { ...os, homedir: () => mockHome.path || os.homedir() };
});

const planPath = "docs/plans/build.md";
const repo = "repo";
const terminalId = "lead";
const workspaceId = "workspace";
const firstVisit = "2026-12-10T12:00:00.000Z";
const visit = { itemId: "WI-0001", blockId: "build", visitAt: firstVisit };
const principal = { type: "owner", via: "panel", osUser: "owner" } as const;
const teamCheck = checkTeam({ version: 1, name: "Builder", mode: "team", lead: { agent: "claude" }, roles: [
  { name: "builder", agent: "claude", folders: ["src"], instructions: "Build" },
] });
if (!teamCheck.ok) throw new Error(teamCheck.errors.join("\n"));
const team = teamCheck.team;
const brief = { title: "Build", goal: "Build the checked plan", requirements: ["Keep the board"], acceptance: ["It is durable"], constraints: [], outOfScope: [] };
const tasks = [{ title: "Build the imported task", detail: "Exact board", role: "builder", files: ["src/build.ts"] }];
let home: string;
let root: string;
let namespace: string;
let workspace: string;
let provenance: PlanProvenance;
let pending: PendingBrief;
let store: Store;
let service: ApprovalService;
let options: ApprovalKickoffDeps;
let item: WorkItem | undefined;
const refreshGate = vi.fn();
const handle = vi.fn(() => ({ dispose() {} }));
const noSubscription = () => ({ dispose() {} });
const host = { has: () => false, call: vi.fn(async () => { throw new Error("unsupported fake operation"); }) };
const fakeOrca = { host, api: { major: 1, minor: 0 }, panels: { handle, post: vi.fn() }, events: { on: noSubscription },
  hooks: { on: noSubscription }, commands: { register: noSubscription }, log: vi.fn(), storage: {}, settings: {} } as unknown as OrcaWorker;
const adapter = { orca: fakeOrca, learnProfile() {}, noteWorking() {}, listWorkspaces: async () => [], send: async () => true,
  launch: async () => { throw new Error("No test terminal launch"); } } as unknown as OrcaAdapter;

beforeEach(async () => {
  home = await mkdtemp(join(osApi.tmpdir(), "conductor-start-"));
  mockHome.path = home;
  root = conductorStateRoot(home);
  await mkdir(root, { mode: 0o700 });
  namespace = dataDir(await realpath("src"), process.platform, home);
  workspace = join(home, "workspace");
  await mkdir(join(workspace, "docs/plans"), { recursive: true });
  await writeFile(join(workspace, planPath), "# Approved plan\n");
  provenance = { template: "conductor-plan v1", path: planPath, digest: await readPlanDigest(workspace, planPath), phase: null,
    phases: null, source: "start-plan", labels: [1], entry: null, review: "not-required" };
  pending = { brief, roles: ["builder"], tasks, rounds: 1, reason: "", planApproval: false, seq: 1, at: firstVisit, plan: provenance };
  item = { id: visit.itemId, status: "working", projectId: repo, flow: { workstream: "build-flow", block: visit.blockId },
    visits: [{ workstream: "build-flow", stage: visit.blockId, at: firstVisit, leftAt: null, runId: null, note: "" }] } as WorkItem;
  store = new Store(namespace, () => undefined);
  await store.load();
  const events = new EventLog(namespace, { stateRoot: root });
  service = new ApprovalService(namespace, { stateRoot: root, clock: () => new Date().toISOString(),
    writer: { recordOnce: (key, event, at) => events.appendOnce(key, event, at) },
    openVisit: async () => item?.visits.at(-1)?.leftAt === null ? item.visits.at(-1)!.at : null,
  });
  options = { approvals: service, item: async () => item, refreshGate };
  initCollaboration(adapter, store, async (lead) => ({ team: lead.team, source: "test" }), "agent-team", options);
  await lead();
  vi.clearAllMocks();
});

afterEach(async () => {
  deactivate();
  vi.restoreAllMocks();
  mockHome.path = "";
  await rm(home, { recursive: true, force: true });
});

async function lead(factory?: FactoryLaunch, brief: PendingBrief = pending) {
  const session: LeadSession = { terminalId, workspaceId, path: workspace, projectId: repo, projectName: "Repo", source: { kind: "inline" },
    team, mode: null, locked: null, roles: [], brief, agentSessionId: null, createdAt: firstVisit, endedAt: null, factory };
  await store.setLead(session);
}

const planGrant = () => service.grantPlanApproval({ principal, scope: { repo, planPath, phase: null }, planDigest: provenance.digest, workspaceRoot: workspace });
const gateGrant = (operationId: string) => service.grantPlanApproval({ principal, scope: { repo, planPath, phase: null }, planDigest: provenance.digest, workspaceRoot: workspace, operationId, factoryGrant: visit });
const kickoff = (input: unknown = {}) => handleShim({ command: "kickoff", input, terminalId, workspaceId, userDataPath: null, cwd: workspace });
const factory = (authority?: FactoryLaunch["authority"]): FactoryLaunch => ({ ...visit, briefDigest: digestBrief(brief), authority });
const failure = (code: string) => ({ isError: true, data: { code } });

async function prepareCrash(approvalId: string, id = "R00000001", factoryGrant?: typeof visit) {
  const run = createRun({ id, leadAgentId: terminalId, workspaceId, mode: "team", title: brief.title,
    brief: { ...brief, userConfirmation: "Approved" }, approvalId, plan: provenance, now: firstVisit });
  if (factoryGrant) {
    run.itemId = factoryGrant.itemId;
    run.factoryVisit = { blockId: factoryGrant.blockId, visitAt: factoryGrant.visitAt };
  }
  const complete = addTasks(run, tasks, "lead", firstVisit).run;
  await service.consumePlanApproval({ approvalId, repo, workspaceRoot: workspace, run: complete, factoryGrant });
  return complete;
}

describe("approval-bound kickoff", () => {
  it("starts an ordinary plan exactly once and publishes the full imported board with its grant", async () => {
    const grant = await planGrant();
    const atPublish: unknown[] = [];
    store.onChange = (id) => { if (id) atPublish.push(store.get(id)); };
    expect(await kickoff({ approvalId: grant.id })).toMatchObject({ isError: false });
    const [run] = store.allRuns();
    expect(atPublish[0]).toMatchObject({ approvalId: grant.id, plan: provenance, tasks });
    expect(JSON.parse(await readFile(join(namespace, "runs", `${run!.id}.json`), "utf8"))).toMatchObject({ approvalId: grant.id, tasks });
    await expect(kickoff({ approvalId: grant.id })).resolves.toMatchObject(failure("APPROVAL_USED"));
    expect(store.allRuns()).toHaveLength(1);
  });

  it("audits an unreadable approval without a pending brief or a trusted record scope", async () => {
    const grant = await planGrant();
    await store.setPendingBrief(terminalId, null);
    const path = join(namespace, "approvals", `${grant.id}.json`);
    const tampered = JSON.stringify({ ...grant, scope: { ...grant.scope, repo: "unverified-project" } });
    await writeFile(path, tampered);
    await expect(kickoff({ approvalId: grant.id })).resolves.toMatchObject(failure("APPROVAL_UNREADABLE"));
    expect(store.allRuns()).toEqual([]);
    expect(await readFile(path, "utf8")).toBe(tampered);

    const journalDir = join(namespace, "approval-transitions");
    const auditFiles = (await readdir(journalDir)).filter((name) => name.startsWith("audit-"));
    expect(auditFiles).toHaveLength(1);
    const journal = JSON.parse(await readFile(join(journalDir, auditFiles[0]!), "utf8"));
    expect(journal.rows).toMatchObject([{ action: "approval-refused", operationId: expect.any(String), delivered: true }]);
    expect(journal.rows[0].scope).toEqual({ code: "APPROVAL_UNREADABLE" });
    const { events } = await new EventLog(namespace, { stateRoot: root }).list();
    const refusals = events.filter(({ action }) => action === "approval-refused");
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toMatchObject({ projectId: null, data: { operationId: journal.rows[0].operationId, code: "APPROVAL_UNREADABLE" } });
  });

  it("uses only trusted factory visit authority before considering tool arguments", async () => {
    const grant = await gateGrant("build-op");
    const sibling = await gateGrant("sibling-op");
    await expect(kickoff({ approvalId: grant.id })).resolves.toMatchObject(failure("APPROVAL_SCOPE_MISMATCH"));
    await lead(factory({ kind: "approved", approvalId: grant.id }));
    await expect(kickoff({ approvalId: sibling.id, userConfirmation: "confirm" })).resolves.toMatchObject(failure("APPROVAL_SCOPE_MISMATCH"));
    item!.visits[0]!.at = "2026-12-11T12:00:00.000Z";
    await expect(kickoff()).resolves.toMatchObject(failure("APPROVAL_SCOPE_MISMATCH"));
    item!.visits[0]!.at = firstVisit;
    item!.status = "ended";
    await expect(kickoff()).resolves.toMatchObject(failure("APPROVAL_SCOPE_MISMATCH"));
    item!.status = "working";
    await writeFile(join(workspace, planPath), "# Approved plan\n\n");
    await expect(kickoff()).resolves.toMatchObject(failure("APPROVAL_DIGEST_MISMATCH"));
    expect(store.allRuns()).toEqual([]);
    await writeFile(join(workspace, planPath), "# Approved plan\n");
    await expect(kickoff()).resolves.toMatchObject({ isError: false });
    expect(store.allRuns().map((run) => run.approvalId)).toEqual([grant.id]);
    expect((await service.readApprovalRecords()).find((record) => record.id === sibling.id)?.status).toBe("granted");
    await expect(kickoff()).resolves.toMatchObject(failure("APPROVAL_USED"));
  });

  it("starts a factory stage without a grant and checks the held brief digest", async () => {
    const { plan: _plan, ...stage } = pending;
    await lead({ ...factory(), briefDigest: digestBrief({ ...brief, title: "Not the worker brief" }) }, stage);
    await expect(kickoff({ userConfirmation: "confirm" })).resolves.toMatchObject(failure("APPROVAL_DIGEST_MISMATCH"));
    await lead({ itemId: visit.itemId, blockId: visit.blockId, briefDigest: digestBrief(brief) }, stage);
    await expect(kickoff()).resolves.toMatchObject({ isError: false });
    expect(store.allRuns()[0]?.approvalId).toBeUndefined();
    expect(await service.readApprovalRecords()).toEqual([]);
  });

  it("only retries a prior successful same-visit Build with exact provenance and unused worker authorization", async () => {
    await lead(factory({ kind: "skip" }));
    await expect(kickoff()).resolves.toMatchObject({ isError: false });
    const [previous] = store.allRuns();
    await store.mutate(previous!.id, (run) => ({ ...run, status: "closed", outcome: "done" }));
    item!.flow!.retry = { authorizationId: "retry-one", authorized: true, continuation: { kind: "same-stage", target: { workstream: "build-flow", block: visit.blockId } } };
    const mark = factory({ kind: "retry", authorizationId: "retry-one", priorRunId: previous!.id });
    await lead(mark, { ...pending, plan: { ...provenance, entry: "different" } });
    await expect(kickoff()).resolves.toMatchObject(failure("APPROVAL_SCOPE_MISMATCH"));
    await lead(mark);
    await expect(kickoff()).resolves.toMatchObject({ isError: false });
    expect(store.allRuns().find((run) => run.id !== previous!.id)?.factoryRetryId).toBe("retry-one");
    await lead(mark);
    await expect(kickoff()).resolves.toMatchObject(failure("APPROVAL_USED"));
  });

  it("refuses a spent Retry after the retry run is archived and the worker restarts", async () => {
    await lead(factory({ kind: "skip" }));
    await expect(kickoff()).resolves.toMatchObject({ isError: false });
    const [prior] = store.allRuns();
    await store.mutate(prior!.id, (run) => ({ ...run, status: "closed", outcome: "done" }));
    item!.flow!.retry = { authorizationId: "retry-archive", authorized: true, continuation: { kind: "same-stage", target: { workstream: "build-flow", block: visit.blockId } } };
    const mark = factory({ kind: "retry", authorizationId: "retry-archive", priorRunId: prior!.id });
    await lead(mark);
    await expect(kickoff()).resolves.toMatchObject({ isError: false });
    const retry = store.allRuns().find((run) => run.factoryRetryId === "retry-archive")!;
    await store.mutate(retry.id, (run) => ({ ...run, status: "closed", outcome: "done" }));
    await store.archiveRun(retry.id);
    await lead(mark); // The worker still holds the original, otherwise valid authorization.
    const indexPath = join(namespace, "archive", "index.json");
    const cachedRow = { ...store.archivedRuns()[0]!, title: "From the legacy index" };
    for (const cache of ["current", "legacy", "invalid-receipts", "missing"]) {
      if (cache === "missing") await rm(indexPath);
      if (cache === "legacy" || cache === "invalid-receipts") {
        await writeFile(indexPath, JSON.stringify({
          version: 2, rows: [cachedRow], ...(cache === "invalid-receipts" ? { retryReceipts: null } : {}),
        }));
      }
      store = new Store(namespace, () => undefined);
      await store.load();
      initCollaboration(adapter, store, async (session) => ({ team: session.team, source: "test" }), "agent-team", options);
      await expect(kickoff()).resolves.toMatchObject(failure("APPROVAL_USED"));
      expect(store.allRuns().map(({ id }) => id)).toEqual([prior!.id]);
      expect(store.archivedRuns().map(({ id }) => id)).toEqual([retry.id]);
      if (cache === "legacy" || cache === "invalid-receipts") expect(store.archivedRuns()[0]?.title).toBe(cachedRow.title);
    }
  });

  it("recovers the reserved run during activation after the consumed start failed to save", async () => {
    const grant = await planGrant();
    const create = vi.spyOn(store, "create").mockRejectedValueOnce(new Error("interrupted before save"));
    expect(await kickoff({ approvalId: grant.id })).toMatchObject({ isError: true });
    const reserved = create.mock.calls[0]![0];
    expect(store.allRuns()).toEqual([]);
    expect((await service.readApprovalRecords())[0]?.status).toBe("used");
    handle.mockImplementation(() => {
      expect(JSON.parse(readFileSync(join(namespace, "runs", `${reserved.id}.json`), "utf8"))).toMatchObject({ approvalId: grant.id, tasks });
      return { dispose() {} };
    });
    try {
      await activate(fakeOrca, { cliPath: "/fake/orca" });
      expect(handle).toHaveBeenCalled();
      await expect(kickoff({ approvalId: grant.id })).resolves.toMatchObject(failure("APPROVAL_USED"));
    } finally {
      handle.mockReset().mockImplementation(noSubscription);
    }
  });

  it("adopts a matching durable run despite edited bytes, and never creates an absent run from changed bytes", async () => {
    const grant = await planGrant();
    const gateIssued = await gateGrant("interrupted-build");
    const run = await prepareCrash(grant.id);
    const absent = await prepareCrash(gateIssued.id, "R00000002", visit);
    await store.create(run);
    await writeFile(join(workspace, planPath), "# Edited\n");
    const restarted = new Store(namespace);
    await restarted.load();
    const outcomes = new Map<string, unknown>();
    await service.recover(async (intent) => {
      const result = await materializeApprovalKickoff(restarted, intent, options);
      outcomes.set(intent.run.id, result);
      if (result instanceof ApprovalError) return result.code;
    });
    expect(outcomes.get(run.id)).toMatchObject({ id: run.id });
    expect(outcomes.get(absent.id)).toMatchObject({ code: "APPROVAL_DIGEST_MISMATCH" });
    expect(restarted.allRuns().map(({ id }) => id)).toEqual([run.id]);
    expect(refreshGate).toHaveBeenCalledWith(visit.itemId, "APPROVAL_DIGEST_MISMATCH");
    expect((await service.readApprovalRecords()).map(({ status }) => status)).toEqual(["used", "used"]);
    const replay = vi.fn(async () => undefined);
    await service.recover(replay);
    expect(replay).not.toHaveBeenCalled();
  });
});
