import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { ApprovalService } from "../src/worker/approvals";
import { handleShim, initCollaboration, materializeApprovalKickoff, resumeFactoryStaffing } from "../src/worker/collab";
import { EventLog } from "../src/worker/event-log";
import { readPlanDigest } from "../src/worker/plan-import";
import { StageRunner, verifyStageBinding } from "../src/worker/stage-runner";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { gitWorktree } from "./fixtures/git-worktree";

const at = new Date().toISOString();
const planPath = "docs/plans/feature.md";
const original = "# Reviewed feature\n";
const workspaceId = "repo::item";
const terminalId = "lead";
const board = [{ title: "First deliverable", detail: "Use the approved Tasks board", files: ["src/feature.ts"] },
  { title: "Second deliverable", after: [1] }];
let root: string;
let namespace: string;
let workspace: string;
let runs: Store;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-kickoff-"));
  namespace = join(root, "state");
  workspace = join(root, "stage");
  await mkdir(join(workspace, "docs/plans"), { recursive: true });
  await writeFile(join(workspace, planPath), original);
  runs = new Store(namespace);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function setup(decision: "approved" | "skipped" = "approved", staff = false) {
  const project = { root, settings: defaultFactorySettings(), flows: { development: { flow: FLOW_PRESETS.find(({ id }) => id === "development")!.flow } } };
  const items = new WorkItems(namespace);
  const item = await items.create({ title: "Feature", kind: "feature", projectId: "repo", source: "manual" }, at);
  item.workspacePath = workspace;
  item.visits = [
    { workstream: "development", stage: "pgate", at, leftAt: at, runId: null, note: "Reviewed" },
    { workstream: "development", stage: "build", at, leftAt: null, runId: null, note: "Build" },
  ];
  const transition = step({ ...project, itemId: item.id, projectId: "repo", at, workspacePath: workspace }, null,
    { type: "enter", workstream: "development", block: "build", receiptId: "receipt", at });
  const effect = transition.effects.find((entry) => entry.type === "start-stage")!;
  const digest = await readPlanDigest(workspace, planPath);
  const gate = { itemId: item.id, blockId: "pgate", visitAt: at };
  const events = new EventLog(namespace);
  const approvals = new ApprovalService(namespace, { clock: () => at, writer: { recordOnce: (id, event, stamp) => events.appendOnce(id, event, stamp) },
    openVisit: async (repo, id, block) => repo === "repo" && id === item.id && block === "pgate" ? at : null });
  const grant = decision === "approved" ? await approvals.grantPlanApproval({ principal: { type: "owner", via: "panel", osUser: "owner" },
    scope: { repo: "repo", planPath, phase: null }, planDigest: digest, workspaceRoot: workspace, factoryGrant: gate, operationId: "plan-approved" }) : undefined;
  const tasks = staff ? [{ ...board[0]!, role: "builder" }, board[1]!] : board;
  item.flow = { ...transition.state!, planImport: { repo: "repo", canonicalPath: planPath, phase: null, digest, labels: [1, 2], tasks, review: "required-passed" },
    gateOutcome: { decision, operationId: "plan-approved", visit: "v:development/pgate", note: "Reviewed", ...(grant && { approvalId: grant.id }) } };
  const orca = { storage: { get: async () => PRESET_TEAMS.map((preset) => ({ ...preset, updatedAt: at })) }, log() {} } as unknown as OrcaWorker;
  const adapter = new OrcaAdapter(orca);
  vi.spyOn(adapter, "listWorkspaces").mockResolvedValue([{ id: workspaceId, name: "Item", kind: "worktree", path: workspace, projectId: "repo", hostId: "local", branch: "stage" }]);
  vi.spyOn(adapter, "launch").mockImplementation(async ({ path }) => {
    if (path !== workspace) throw new Error("Wrong checkout");
    return { terminalId, surface: "terminal", note: null };
  });
  const refreshGate = vi.fn();
  const kickoff = { approvals, item: async (id: string) => id === item.id ? item : undefined, refreshGate };
  initCollaboration(adapter, runs, async (lead) => ({ team: lead.team, source: "Fixture" }), "agent-team", kickoff);
  await new StageRunner({ adapter, store: runs, clock: () => at, readHead: async () => "a".repeat(40) }).start({ item, effect, project, admittedAt: at });
  return { approvals, grant, kickoff, adapter, refreshGate, item, effect, project };
}

const start = (input: unknown = {}, lead = terminalId) => handleShim({ command: "kickoff", terminalId: lead, workspaceId, cwd: workspace, userDataPath: null, input });

it("publishes the admitted stage while Pause holds its initial member", async () => {
  const { adapter, kickoff } = await setup("approved", true);
  const admitStaffing = async () => false;
  const deps = { ...kickoff, admitStaffing };
  initCollaboration(adapter, runs, async (lead) => ({ team: lead.team, source: "Fixture" }), "agent-team", deps);
  vi.mocked(adapter.launch).mockClear().mockResolvedValue({ terminalId: "builder", surface: "terminal", note: null });
  vi.spyOn(adapter, "rename").mockResolvedValue();
  expect(await start()).toMatchObject({ isError: false });
  expect(runs.allRuns()).toMatchObject([{ members: [] }]);
  expect(adapter.launch).not.toHaveBeenCalled();
});

it("records a refused member launch without treating it as a Pause hold", async () => {
  const { adapter, kickoff } = await setup("approved", true);
  initCollaboration(adapter, runs, async (lead) => ({ team: lead.team, source: "Fixture" }), "agent-team", { ...kickoff, admitStaffing: async () => true });
  vi.mocked(adapter.launch).mockClear().mockRejectedValue(new Error("Model unavailable"));
  expect(await start()).toMatchObject({ isError: false });
  const [run] = runs.allRuns();
  expect(run?.initialStaffing).toBeUndefined();
  expect(run?.posts).toEqual(expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining("Model unavailable") })]));
});

it("notifies the idle lead if the held member cannot start on Resume", async () => {
  const { adapter, kickoff } = await setup("approved", true);
  let paused = true;
  initCollaboration(adapter, runs, async (lead) => ({ team: lead.team, source: "Fixture" }), "agent-team", { ...kickoff, admitStaffing: async () => !paused });
  vi.mocked(adapter.launch).mockClear().mockRejectedValue(new Error("Model unavailable"));
  vi.spyOn(adapter, "stateOf").mockReturnValue("done");
  vi.spyOn(adapter, "isIdle").mockReturnValue(true);
  const send = vi.spyOn(adapter, "send").mockResolvedValue(true);
  expect(await start()).toMatchObject({ isError: false });
  expect(send).not.toHaveBeenCalled();
  paused = false;
  await resumeFactoryStaffing("repo");
  expect(send).toHaveBeenCalledWith(terminalId, expect.stringContaining("builder could not start: Model unavailable"));
  expect(runs.allRuns()[0]?.initialStaffing).toBeUndefined();
});

it("keeps the initial role pending when Pause state cannot be read", async () => {
  const { adapter, kickoff } = await setup("approved", true);
  initCollaboration(adapter, runs, async (lead) => ({ team: lead.team, source: "Fixture" }), "agent-team", {
    ...kickoff, admitStaffing: async () => { throw new Error("Cannot read pause state"); },
  });
  vi.mocked(adapter.launch).mockClear();
  expect(await start()).toMatchObject({ isError: false });
  expect(runs.allRuns()).toMatchObject([{ initialStaffing: ["builder"], members: [] }]);
  expect(adapter.launch).not.toHaveBeenCalled();
});

it("does not lose Resume when it races the release of kickoff staffing locks", async () => {
  const { adapter, kickoff } = await setup("approved", true);
  let holding!: () => void;
  let release!: (allowed: boolean) => void;
  let staffed!: () => void;
  const held = new Promise<void>((resolve) => { holding = resolve; });
  const heldDecision = new Promise<boolean>((resolve) => { release = resolve; });
  const joined = new Promise<void>((resolve) => { staffed = resolve; });
  const admitStaffing = vi.fn(async () => true).mockImplementationOnce(() => {
    holding();
    return heldDecision;
  });
  initCollaboration(adapter, runs, async (lead) => ({ team: lead.team, source: "Fixture" }), "agent-team", { ...kickoff, admitStaffing });
  vi.mocked(adapter.launch).mockClear().mockResolvedValue({ terminalId: "builder", surface: "terminal", note: null });
  vi.spyOn(adapter, "rename").mockResolvedValue();
  vi.spyOn(adapter, "isIdle").mockReturnValue(false);
  runs.onChange = (id) => { if (id && runs.get(id)?.members.length) staffed(); };
  const starting = start();
  await held;
  const close = await handleShim({ command: "close", terminalId, workspaceId, cwd: workspace, userDataPath: null, input: {} });
  expect(close).toMatchObject({ isError: true });
  expect(runs.allRuns()).toMatchObject([{ status: "active", members: [] }]);
  await resumeFactoryStaffing("unrelated-project");
  expect(admitStaffing).toHaveBeenCalledTimes(1);
  await resumeFactoryStaffing("repo");
  await resumeFactoryStaffing("repo");
  release(false);
  expect(await starting).toMatchObject({ isError: false });
  await joined;
  expect(admitStaffing).toHaveBeenCalledTimes(2);
  expect(adapter.launch).toHaveBeenCalledTimes(1);
  expect(runs.allRuns()).toMatchObject([{ members: [{ role: "builder" }] }]);
});

it("closes a factory stage as done only once its work is committed (#313)", async () => {
  const tree = gitWorktree(workspace);
  await setup();
  expect(await start()).toMatchObject({ isError: false });
  const [run] = runs.allRuns();
  await runs.mutate(run!.id, (current) => ({ ...current, tasks: current.tasks.map((task) => ({ ...task, state: "done" as const })) }));
  const close = (input: object = {}) => handleShim({ command: "close", terminalId, workspaceId, cwd: workspace, userDataPath: null, input });
  tree.write("fix.ts", "fixed");
  expect(await close()).toMatchObject({ isError: true, text: expect.stringMatching(/uncommitted changes: fix\.ts\. Commit the stage's work/) });
  expect(await close({ outcome: "done", note: "Finished" })).toMatchObject({ isError: true });
  expect(runs.get(run!.id)?.status).toBe("active");
  tree.commit("Fix");
  expect(await close()).toMatchObject({ isError: false });
  expect(runs.get(run!.id)).toMatchObject({ status: "closed", outcome: "done" });
});

it.each(["nothing changed", "not done"] as const)("still closes a factory stage when %s", async (why) => {
  const tree = gitWorktree(workspace);
  await setup();
  expect(await start()).toMatchObject({ isError: false });
  const [run] = runs.allRuns();
  await runs.mutate(run!.id, (current) => ({ ...current, tasks: current.tasks.map((task) => ({ ...task, state: "done" as const })) }));
  if (why === "not done") tree.write("half.ts", "half");
  const input = why === "not done" ? { outcome: "partial", note: "Out of time" } : {};
  expect(await handleShim({ command: "close", terminalId, workspaceId, cwd: workspace, userDataPath: null, input })).toMatchObject({ isError: false });
  expect(runs.get(run!.id)).toMatchObject({ status: "closed", outcome: why === "not done" ? "partial" : "done" });
});

it("binds the signed worker board and exact gate approval before publication", async () => {
  const { grant, approvals } = await setup();
  const publications: unknown[] = [];
  runs.onChange = (id) => { if (id) publications.push(runs.get(id)); };
  const realConsume = approvals.consumePlanApproval.bind(approvals);
  vi.spyOn(approvals, "consumePlanApproval").mockImplementation(async (intent) => {
    const restarted = new Store(namespace);
    await restarted.load();
    expect(restarted.lead(terminalId)?.factoryKickoff).toMatchObject({ run: { id: intent.run.id, approvalId: grant!.id, plan: { path: planPath } } });
    return realConsume(intent);
  });
  expect(await start({ approvalId: "sibling", userConfirmation: "fake quote" })).toMatchObject({ isError: true, data: { code: "APPROVAL_SCOPE_MISMATCH" } });
  expect(await start({ tasks: [{ title: "Replace the worker board" }] })).toMatchObject({ isError: false });
  expect(publications[0]).toMatchObject({ itemId: expect.any(String), block: "build", approvalId: grant!.id,
    tasks: [expect.objectContaining({ title: board[0]!.title }), expect.objectContaining({ title: board[1]!.title, deps: ["T1"] })] });
  expect(await start()).toMatchObject({ isError: true, data: { code: "APPROVAL_USED" } });
  expect(runs.allRuns()).toHaveLength(1);
});

it.each(["before save, unchanged", "before save, changed", "after save, changed"] as const)("recovers the exact consumed intent %s", async (boundary) => {
  const { approvals, grant, kickoff, refreshGate, item } = await setup();
  const saved = runs.create.bind(runs);
  const create = vi.spyOn(runs, "create").mockImplementationOnce(async (run) => {
    if (boundary.startsWith("after save")) await saved(run);
    throw new Error("interrupted before kickoff acknowledgment");
  });
  expect(await start()).toMatchObject({ isError: true });
  const reserved = create.mock.calls[0]![0];
  if (boundary.endsWith(", changed")) await writeFile(join(workspace, planPath), "# Changed after approval\n");
  const restarted = new Store(namespace);
  await restarted.load();
  await approvals.recover(async (intent) => {
    const result = await materializeApprovalKickoff(restarted, intent, kickoff);
    if ("code" in result) return result.code;
  });
  if (boundary === "before save, changed") {
    expect(restarted.allRuns()).toEqual([]);
    expect(refreshGate).toHaveBeenCalledWith(item.id, "APPROVAL_DIGEST_MISMATCH");
  } else {
    expect(restarted.allRuns().map(({ id }) => id)).toEqual([reserved.id]);
    expect(restarted.get(reserved.id)?.tasks.map(({ title }) => title)).toEqual(board.map(({ title }) => title));
  }
  expect((await approvals.readApprovalRecords()).find(({ id }) => id === grant!.id)?.status).toBe("used");
});

it("restores initial staffing before publishing an old signed reservation", async () => {
  const { approvals, kickoff } = await setup("approved", true);
  const reserve = runs.reserveFactoryKickoff.bind(runs);
  vi.spyOn(runs, "reserveFactoryKickoff").mockImplementation((id, mark, effect, { initialStaffing: _, ...legacy }) =>
    reserve(id, mark, effect, legacy));
  const consume = approvals.consumePlanApproval.bind(approvals);
  vi.spyOn(approvals, "consumePlanApproval").mockImplementation(({ run: { initialStaffing: _, ...legacy }, ...intent }) =>
    consume({ ...intent, run: legacy }));
  vi.spyOn(runs, "create").mockRejectedValueOnce(new Error("interrupted before writing the run"));
  expect(await start()).toMatchObject({ isError: true });
  const restarted = new Store(namespace);
  await restarted.load();
  let publishedRoles: string[] | undefined;
  restarted.onChange = (id) => { if (id) publishedRoles = restarted.get(id)?.initialStaffing; };
  await approvals.recover(async (intent) => {
    expect(intent.run.initialStaffing).toBeUndefined();
    const result = await materializeApprovalKickoff(restarted, intent, kickoff);
    if ("code" in result) return result.code;
  });
  expect(publishedRoles).toEqual(["builder"]);
});

it("accepts a signed skip without a grant and rejects a replaced or unsigned board", async () => {
  const { approvals } = await setup("skipped");
  const original = runs.lead(terminalId)!;
  await runs.patchLead(terminalId, { brief: { ...original.brief!, tasks: [{ title: "Forged replacement" }] } });
  expect(await start({ userConfirmation: "please" })).toMatchObject({ isError: true });
  const { itemId, blockId, briefDigest, authority } = original.factory!;
  await runs.patchLead(terminalId, { brief: original.brief, factory: { itemId, blockId, briefDigest, authority } });
  expect(await start({ userConfirmation: "please" })).toMatchObject({ isError: true });
  await runs.setLead(original);
  expect(await start()).toMatchObject({ isError: false });
  expect(runs.allRuns()[0]?.approvalId).toBeUndefined();
  expect(await approvals.readApprovalRecords()).toEqual([]);
});

it.each([false, true])("retries the same reserved ID after process restart (grant consumed: %s)", async (consumed) => {
  const { approvals, grant, adapter, kickoff } = await setup();
  const consume = vi.spyOn(approvals, "consumePlanApproval");
  if (consumed) vi.spyOn(runs, "create").mockRejectedValueOnce(new Error("interrupted before the first save"));
  else consume.mockRejectedValueOnce(new Error("interrupted before grant consumption"));
  expect(await start()).toMatchObject({ isError: true });
  const id = runs.lead(terminalId)?.factoryKickoff?.run.id;
  expect(id).toBeTruthy();
  const restarted = new Store(namespace);
  await restarted.load();
  initCollaboration(adapter, restarted, async (lead) => ({ team: lead.team, source: "Fixture" }), "agent-team", kickoff);
  expect(await start()).toMatchObject({ isError: false });
  expect(restarted.allRuns()).toEqual([expect.objectContaining({ id, approvalId: grant!.id })]);
  expect(consume).toHaveBeenCalledTimes(consumed ? 1 : 2);
});

it("keeps the factory continuation if run publication cannot be checked", async () => {
  const { approvals, grant, adapter, kickoff } = await setup();
  const reject = vi.fn(async () => undefined);
  initCollaboration(adapter, runs, async (lead) => ({ team: lead.team, source: "Fixture" }), "agent-team", { ...kickoff, rejectContinuation: reject });
  vi.spyOn(runs, "readReservedRun").mockRejectedValueOnce(new Error("Run file temporarily unavailable"));
  expect(await start()).toMatchObject({ isError: true, data: { code: "APPROVAL_UNREADABLE" } });
  expect(reject).not.toHaveBeenCalled();
  expect(await approvals.readApprovalRecords(true)).toMatchObject([{ id: grant!.id, kickoffStatus: "pending" }]);
  expect(await start()).toMatchObject({ isError: false });
  expect(runs.allRuns()).toEqual([expect.objectContaining({ approvalId: grant!.id })]);
});

it("does not adopt a grant consumed by an unrelated kickoff", async () => {
  const { approvals, grant, adapter, kickoff, effect, item } = await setup();
  const refused = vi.fn(async () => undefined);
  initCollaboration(adapter, runs, async (lead) => ({ team: lead.team, source: "Fixture" }), "agent-team", { ...kickoff, refusePlanStart: refused });
  const consume = vi.spyOn(approvals, "consumePlanApproval").mockRejectedValueOnce(new Error("interrupted before grant consumption"));
  expect(await start()).toMatchObject({ isError: true });
  const expected = consume.mock.calls[0]![0];
  await approvals.consumePlanApproval({ ...expected, run: { ...expected.run, id: "R00000001", leadAgentId: "unrelated" } });
  expect(await start()).toMatchObject({ isError: true, data: { code: "APPROVAL_USED" } });
  expect(refused).toHaveBeenCalledWith(item.id, effect.id, effect.visit, "APPROVAL_USED");
  expect(runs.allRuns()).toEqual([]);
  expect((await approvals.readApprovalRecords()).find(({ id }) => id === grant!.id)?.usedBy).toMatchObject({ runId: "R00000001" });
});

it("requires a real owner quote or matching ordinary plan grant, not a factory grant", async () => {
  const { approvals, grant, adapter } = await setup();
  await runs.patchLead(terminalId, { factory: undefined, runLink: undefined });
  vi.spyOn(adapter, "readTerminal").mockResolvedValue([]);
  expect(await start({ userConfirmation: "fabricated owner quote" })).toMatchObject({ isError: true });
  expect(await start({ approvalId: grant!.id })).toMatchObject({ isError: true, data: { code: "APPROVAL_SCOPE_MISMATCH" } });
  const ordinary = await approvals.grantPlanApproval({ principal: { type: "owner", via: "panel", osUser: "owner" },
    scope: { repo: "repo", planPath, phase: null }, planDigest: await readPlanDigest(workspace, planPath), workspaceRoot: workspace });
  expect(await start({ approvalId: ordinary.id })).toMatchObject({ isError: false });
  expect(runs.allRuns()).toEqual([expect.objectContaining({ approvalId: ordinary.id })]);
});

it("uses signed replacement authority for a chain behind one approved Plan, once per reserved successor", async () => {
  const { approvals, grant, adapter, item, effect, project } = await setup();
  expect(await start()).toMatchObject({ isError: false });
  let prior = runs.allRuns()[0]!;
  const to = { agent: "codex", model: "gpt-5.5-codex", effort: "medium" as const };

  for (const [index, lead] of ["replacement-one", "replacement-two"].entries()) {
    const runtime = runs.lead(prior.leadAgentId)!.team.lead;
    const from = { agent: runtime.agent, model: runtime.model ?? null, effort: runtime.effort ?? null };
    const successorRunId = `R0000000${index + 2}`;
    const id = `replacement-${index + 1}`;
    const next = { ...effect, id, started: true as const };
    item.flow = { ...item.flow!, pendingEffect: next, replacement: {
      id, visit: effect.visit, predecessorLeadId: prior.leadAgentId, predecessorRunId: prior.id,
      successorRunId, cause: "limit", origin: "auto", to, state: "pending", at,
    } };
    vi.mocked(adapter.launch).mockResolvedValueOnce({ terminalId: lead, surface: "terminal", note: null });
    const runner = new StageRunner({ adapter, store: runs, clock: () => at, readHead: async () => "a".repeat(40) });
    const request = { item, effect: next, project, admittedAt: at, model: to, cause: "limit" as const, successorRunId };
    await runner.start(request);
    expect(await runner.lookup(request)).toMatchObject({ status: "accepted", receipt: { leadId: lead } });
    expect(await runner.lookup({ ...request, successorRunId: "another-reservation" })).toEqual({ status: "indeterminate" });
    const signed = runs.lead(lead)!;
    expect((await verifyStageBinding(namespace, signed))?.authority)
      .toEqual({ kind: "replacement", authorizationId: id, priorRunId: prior.id, successorRunId });
    expect(await verifyStageBinding(namespace, { ...signed, factory: { ...signed.factory!,
      authority: { kind: "replacement", authorizationId: id, priorRunId: prior.id, successorRunId: "R00000099" } } })).toBeNull();
    item.flow = { ...item.flow, replacement: undefined, pendingEffect: { ...next, started: true } };
    expect(await start({}, lead)).toMatchObject({ isError: false });
    const successor = runs.get(successorRunId)!;
    expect(successor).toMatchObject({ id: successorRunId, restart: { cause: "limit", fromRunId: prior.id, from, to } });
    expect(await start({}, lead)).toMatchObject({ isError: true });
    prior = successor;
  }
  expect((await approvals.readApprovalRecords()).find(({ id }) => id === grant!.id)?.status).toBe("used");
});

it("rejects a signed replacement when its prior run no longer matches the item", async () => {
  const { adapter, item, effect, project } = await setup();
  expect(await start()).toMatchObject({ isError: false });
  const prior = runs.allRuns()[0]!;
  const to = { agent: "codex", model: "gpt-5.5-codex", effort: "medium" as const };
  const successorRunId = "R00000002";
  const next = { ...effect, id: "replacement-mismatch", started: true as const };
  item.flow = { ...item.flow!, pendingEffect: next, replacement: {
    id: next.id, visit: effect.visit, predecessorLeadId: prior.leadAgentId, predecessorRunId: prior.id,
    successorRunId, cause: "limit", origin: "auto", to, state: "pending", at,
  } };
  vi.mocked(adapter.launch).mockResolvedValueOnce({ terminalId: "replacement-lead", surface: "terminal", note: null });
  await new StageRunner({ adapter, store: runs, clock: () => at, readHead: async () => "a".repeat(40) })
    .start({ item, effect: next, project, admittedAt: at, model: to, cause: "limit", successorRunId });
  item.flow = { ...item.flow, replacement: undefined, pendingEffect: { ...next, started: true } };
  await runs.mutate(prior.id, (run) => ({ ...run, itemId: "another-item" }));
  expect(await start({}, "replacement-lead")).toMatchObject({ isError: true, data: { code: "APPROVAL_SCOPE_MISMATCH" } });
  expect(runs.get(successorRunId)).toBeUndefined();
});

it("reuses only a successful Build with the same Plan visit and bytes, and never repeats an archived Retry", async () => {
  const { approvals, grant, kickoff, adapter, item, effect, project } = await setup();
  expect(await start()).toMatchObject({ isError: false });
  const prior = runs.allRuns()[0]!;
  await runs.mutate(prior.id, (run) => ({ ...run, status: "closed", endReason: "lead-closed", outcome: "done", outcomeBy: "lead",
    tasks: run.tasks.map((task) => ({ ...task, state: "done" })) }));
  const revisited = new Date(Date.parse(at) + 1_000).toISOString();
  item.visits.at(-1)!.leftAt = revisited;
  item.visits.push({ workstream: "development", stage: "build", at: revisited, leftAt: null, runId: null, note: "Retry" });
  const next = { ...effect, id: `${effect.id}:retry`, visit: `${effect.visit}:retry`, round: 2 };
  item.flow = { ...item.flow!, visit: next.visit, pendingEffect: next };
  vi.spyOn(adapter, "launch").mockResolvedValueOnce({ terminalId: "retry-lead", surface: "terminal", note: null });
  await new StageRunner({ adapter, store: runs, clock: () => at, readHead: async () => "a".repeat(40) }).start({ item, effect: next, project, admittedAt: revisited });
  expect(runs.lead("retry-lead")?.factory?.authority).toEqual({ kind: "retry", authorizationId: next.id, priorRunId: prior.id });
  await writeFile(join(workspace, planPath), "# Changed after successful Build\n");
  expect(await start({}, "retry-lead")).toMatchObject({ isError: true, data: { code: "APPROVAL_DIGEST_MISMATCH" } });
  expect(runs.allRuns()).toHaveLength(1);
  await writeFile(join(workspace, planPath), original);
  expect(await start({}, "retry-lead")).toMatchObject({ isError: false });
  const retry = runs.allRuns().find((run) => run.factoryRetryId === next.id)!;
  expect(retry.approvalId).toBeUndefined();
  await runs.mutate(retry.id, (run) => ({ ...run, status: "closed", endedAt: revisited, outcome: "done" }));
  await runs.archiveRun(retry.id);
  const restarted = new Store(namespace);
  await restarted.load();
  initCollaboration(adapter, restarted, async (lead) => ({ team: lead.team, source: "Fixture" }), "agent-team", kickoff);
  expect(await start({}, "retry-lead")).toMatchObject({ isError: true, data: { code: "APPROVAL_USED" } });
  expect(restarted.archivedRuns().map(({ id }) => id)).toEqual([retry.id]);
  expect((await approvals.readApprovalRecords()).find(({ id }) => id === grant!.id)?.status).toBe("used");
});
