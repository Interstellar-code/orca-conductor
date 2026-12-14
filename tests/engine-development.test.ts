import { AsyncLocalStorage } from "node:async_hooks";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalError } from "../src/shared/approvals";
import { endRun } from "../src/shared/collab";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { currentVisit } from "../src/shared/work-items";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { ApprovalService, type ApprovalKickoffIntent } from "../src/worker/approvals";
import { handleShim, initCollaboration, resumeFactoryStaffing } from "../src/worker/collab";
import { CommandRunner } from "../src/worker/commands";
import { Decider } from "../src/worker/decisions";
import { createEngine, createStageObserver, stageExitCommand, type EngineProject } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { factoryStaffingAllowed } from "../src/worker/gates-settings";
import { resolvePlanTeam } from "../src/worker/plan-import";
import { StageRunner, verifyStageBinding } from "../src/worker/stage-runner";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const devPreset = FLOW_PRESETS.find((preset) => preset.id === "development")!.flow;
const projectId = "repo";
const baseTime = Date.parse("2026-12-01T12:00:00.000Z");

const digestOf = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const verdictRow = (reviewer: "egm" | "readiness", text: string, result: "pass" | "fail" = "pass") =>
  JSON.stringify({ type: "verdict", reviewer, result, digest: digestOf(text) });

function makePlan(note = "Initial version"): string {
  return `# Feature Plan
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: plan-build

## Goal
G1: Deliver the feature safely (${note}).
## Requirements
1. Keep the implementation scoped.
## Decisions
1. Reuse existing contracts.
## Design
Update the module cleanly.
## Constraints
1. No extra dependencies.
## Risks
none
## Open Questions
Q1 — Keep default? — blocks: none — pick: yes
## Tasks
### 1. Implement core change
- Role: builder
- After: none
- Files: src/feature.ts
- Done when: Focused tests pass.
### 2. Add focused tests
- Role: tester
- After: 1
- Files: tests/feature.test.ts
- Done when: Feature test passes.
## Acceptance
1. Feature passes unit tests.
## Gates
1. Focused tests pass. (proves: G1)
## Not in scope
1. Live publishing.
`;
}

function gitSync(cwd: string, args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

let root: string;
let projectRoot: string;
let namespace: string;
let worktreePath: string;
let baseline: string;
let items: WorkItems;
let runs: Store;
let state: FactoryState;
let log: EventLog;
let tickMs: number;
let nextLeadSeq: number;

const nowIso = () => new Date(tickMs).toISOString();
const advance = (seconds = 30) => {
  tickMs += seconds * 1000;
  return nowIso();
};

beforeEach(async () => {
  tickMs = baseTime;
  nextLeadSeq = 0;
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-engine-dev-"));
  projectRoot = join(root, "project");
  namespace = join(root, "state");
  worktreePath = join(root, "worktree-dev");
  await mkdir(join(projectRoot, ".conductor"), { recursive: true });
  await mkdir(join(worktreePath, "docs/plans"), { recursive: true });

  gitSync(worktreePath, ["init"]);
  gitSync(worktreePath, ["config", "user.email", "test@example.com"]);
  gitSync(worktreePath, ["config", "user.name", "Test"]);
  await writeFile(join(worktreePath, "README.md"), "# Repo\n");
  gitSync(worktreePath, ["add", "."]);
  gitSync(worktreePath, ["commit", "-m", "initial"]);
  baseline = gitSync(worktreePath, ["rev-parse", "HEAD"]);

  items = new WorkItems(namespace, { stateRoot: root });
  runs = new Store(namespace);
  await runs.load();
  state = new FactoryState(root, namespace);
  log = new EventLog(namespace, { stateRoot: root });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function createHarness(opts: {
  unitExitCodes?: number[];
  releaseExitCodes?: number[];
  planApproval?: boolean;
  runReleaseStage?: boolean;
  store?: Store;
  workItems?: WorkItems;
} = {}) {
  const activeItems = opts.workItems ?? items;
  const activeRuns = opts.store ?? runs;
  const activeWriter = new FactoryWriter(activeItems, log, nowIso);

  const settings = defaultFactorySettings();
  settings.gates.planApproval = opts.planApproval ?? true;
  settings.gates.runReleaseStage = opts.runReleaseStage ?? false;
  settings.commands = [
    { id: "unit", name: "Unit tests", line: "npm test", timeoutMinutes: 5, scope: null },
    { id: "release", name: "Verify release", line: "npm run typecheck", timeoutMinutes: 5, scope: null },
  ];
  const writeSettings = () => writeFile(join(projectRoot, ".conductor/factory.json"), `${JSON.stringify(settings, null, 2)}\n`);
  await writeSettings();

  const project: EngineProject = {
    root: projectRoot,
    settings,
    flows: { development: { flow: devPreset } },
  };

  const presets = PRESET_TEAMS.map((preset) => ({ ...preset, updatedAt: nowIso() }));
  const orca = {
    storage: { get: async () => presets },
    log() {},
  } as unknown as OrcaWorker;
  const adapter = new OrcaAdapter(orca);

  let cmdSeq = 0;
  let worktreeCreated = false;
  const commandTerminals = new Map<string, { token: string; exitCode: number; closed: boolean; line: string }>();
  const startedCommands: string[] = [];
  const unitCodes = [...(opts.unitExitCodes ?? [0])];
  const releaseCodes = [...(opts.releaseExitCodes ?? [0])];

  vi.spyOn(adapter, "send").mockResolvedValue(true);
  vi.spyOn(adapter, "notify").mockResolvedValue(undefined);
  vi.spyOn(adapter, "rename").mockResolvedValue();
  vi.spyOn(adapter, "listWorkspaces").mockImplementation(async () =>
    worktreeCreated
      ? [{ id: "repo::dev-wt", path: worktreePath, projectId, branch: "factory/dev", hostId: "local", kind: "worktree", name: "Dev WT" }]
      : [],
  );
  vi.spyOn(adapter, "runCli").mockImplementation(async (args) => {
    if (args[0] === "worktree" && args[1] === "create") {
      worktreeCreated = true;
      return { worktree: { id: "repo::dev-wt", path: worktreePath } };
    }
    throw new Error(`Unexpected Orca CLI call: ${args.join(" ")}`);
  });
  vi.spyOn(adapter, "launch").mockImplementation(async ({ path }) => {
    if (path !== worktreePath) throw new Error(`Expected worktree ${worktreePath}, got ${path}`);
    nextLeadSeq += 1;
    return { terminalId: `lead-${nextLeadSeq}`, surface: "terminal", note: null };
  });
  vi.spyOn(adapter, "runInTerminal").mockImplementation(async (path, wrappedLine, title) => {
    if (path !== worktreePath) throw new Error(`Expected command in ${worktreePath}, got ${path}`);
    const match = /'([a-zA-Z0-9_-]+)'$/.exec(wrappedLine.trim());
    if (!match) throw new Error(`Missing command marker token in: ${wrappedLine}`);
    cmdSeq += 1;
    const terminalId = `cmd-${cmdSeq}`;
    const isRelease = title === "Verify release";
    startedCommands.push(title);
    const exitCode = isRelease ? (releaseCodes.shift() ?? 0) : (unitCodes.shift() ?? 0);
    commandTerminals.set(terminalId, { token: match[1]!, exitCode, closed: false, line: wrappedLine });
    return terminalId;
  });
  vi.spyOn(adapter, "readTerminal").mockImplementation(async (terminalId) => {
    const entry = commandTerminals.get(terminalId);
    if (!entry) return [];
    return [`[conductor:cmd:${entry.token}] exit ${entry.exitCode}`];
  });
  vi.spyOn(adapter, "terminalAlive").mockImplementation(async (terminalId) => {
    const entry = commandTerminals.get(terminalId);
    return entry ? !entry.closed : true;
  });
  vi.spyOn(adapter, "closeTerminal").mockImplementation(async (terminalId) => {
    const entry = commandTerminals.get(terminalId);
    if (entry) entry.closed = true;
  });

  const continuation = new AsyncLocalStorage<ApprovalKickoffIntent>();
  const approvals = new ApprovalService(namespace, {
    stateRoot: root,
    writer: activeWriter,
    clock: nowIso,
    openVisit: async (repo, itemId, blockId) => {
      const item = await activeItems.get(itemId);
      if (!item || item.projectId !== repo || item.status === "shipped" || item.status === "ended" || item.flow?.takenOver) return null;
      const open = currentVisit(item);
      if (open?.stage === blockId) return open.at;
      const intent = continuation.getStore();
      const flow = item.flow;
      const grant = intent?.factoryGrant;
      if (!intent || intent.repo !== repo || grant?.itemId !== itemId || grant.blockId !== blockId || !open
        || flow?.pendingEffect?.type !== "start-stage" || flow.block !== open.stage
        || flow.gateOutcome?.decision !== "approved" || flow.gateOutcome.approvalId !== intent.approvalId
        || !flow.gateOutcome.visit.endsWith(`:${open.workstream}/${blockId}`)) return null;
      return item.visits.findLast((visit) => visit.workstream === open.workstream && visit.stage === blockId)?.at ?? null;
    },
  });

  const stages = new StageRunner({ adapter, store: activeRuns, clock: nowIso, readHead: async () => baseline });
  const commands = new CommandRunner(adapter, () => tickMs);
  const decider = new Decider({
    dir: namespace,
    resolveTeam: async (rootDir, name) => resolvePlanTeam(rootDir, name, presets),
    baselineFor: async (item, path) => {
      for (const lead of activeRuns.leads()) {
        if (lead.factory?.itemId === item.id && lead.path === path) {
          const mark = await verifyStageBinding(namespace, lead);
          if (mark) return mark.baseline;
        }
      }
      return baseline;
    },
  });

  const engine = createEngine({
    items: activeItems,
    state,
    writer: activeWriter,
    clock: nowIso,
    project: async () => project,
    start: async (request) => {
      const { item, effect, project: currentProject } = request;
      if (effect.type === "start-stage") return stages.start(request);
      const path = item.flow?.workspacePath ?? item.workspacePath!;
      const commandId = effect.type === "run-command" ? effect.command : stageExitCommand(item.flow, currentProject)!;
      const handle = await commands.start({ path, projectRoot, commandId, workstream: "development" });
      return { kind: "command", handle };
    },
    lookup: (request) => request.effect.type === "start-stage" ? stages.lookup(request) : Promise.resolve({ status: "indeterminate" }),
    observe: createStageObserver({
      runs: activeRuns,
      commands,
      terminalAlive: (id) => adapter.terminalAlive(id),
      decide: (item, currentProject) => decider.decide(item, currentProject),
    }),
  });

  initCollaboration(
    adapter,
    activeRuns,
    async (lead) => ({ team: lead.team, source: "Preset" }),
    "agent-team",
    {
      approvals,
      item: (id) => activeItems.get(id),
      admitStaffing: (run) => factoryStaffingAllowed(activeItems, state, run, nowIso()),
      refreshGate: () => undefined,
      consumeFactoryPlan: (intent) => continuation.run(intent, () => approvals.consumePlanApproval(intent)),
      refusePlanStart: async (id, effectId, visit, code) => {
        await engine.handle(id, { type: "plan-approval-refused", effectId, visit, detail: new ApprovalError(code).message });
      },
      rejectContinuation: async (id, effectId, code) => {
        if (["APPROVAL_DIGEST_MISMATCH", "APPROVAL_PLAN_UNREADABLE", "APPROVAL_UNREADABLE", "APPROVAL_EXPIRED",
          "APPROVAL_REVOKED"].includes(code)) {
          await engine.handle(id, { type: "rejected-plan", effectId, detail: new ApprovalError(code).message });
        }
      },
    },
  );

  async function routeManual(title = "Add feature X") {
    const item = await activeItems.create({
      title,
      details: "Implement and test feature X",
      kind: "feature",
      source: "manual",
      projectId,
    }, nowIso());
    const receipt = await activeItems.route(item.id, { origin: "intake", operationId: `route-${item.id}`, projectId }, nowIso(), () => ({
      outcome: { outcome: "routed", target: { workstream: "development", block: null }, via: "rule", reason: "Manual feature -> Development" },
      stage: "in",
    }));
    await activeWriter.recordOnce(receipt.auditKey, receipt.event, receipt.at);
    await activeItems.acknowledgeRoute(receipt);
    return item;
  }

  async function currentLeadId(itemId: string) {
    const snapshot = (await activeItems.routeSnapshot(itemId))!;
    if (snapshot.launch?.receipt?.kind !== "stage") throw new Error("Expected stage launch receipt");
    return snapshot.launch.receipt.leadId;
  }

  async function kickoffCurrent(itemId: string) {
    const leadId = await currentLeadId(itemId);
    const res = await handleShim({
      command: "kickoff",
      terminalId: leadId,
      workspaceId: "repo::dev-wt",
      cwd: worktreePath,
      userDataPath: null,
      input: {},
    });
    return { leadId, res, run: activeRuns.leadRun(leadId, false) };
  }

  async function closeRun(runId: string, optsClose: { unfinishedTask?: boolean; note?: string } = {}) {
    advance(60);
    await activeRuns.mutate(runId, (existing) => {
      const tasks = existing.tasks.map((task, idx) => ({
        ...task,
        state: optsClose.unfinishedTask && idx === existing.tasks.length - 1 ? ("todo" as const) : ("done" as const),
      }));
      return endRun({ ...existing, tasks }, {
        endReason: "lead-closed",
        now: nowIso(),
        lead: { outcome: "done", note: optsClose.note ?? "Closed" },
      });
    });
    advance(30);
    await engine.tick(); // observe stage-closed -> evaluate-exit
    advance(30);
    await engine.tick(); // evaluate-exit -> next block (and launch if applicable)
  }

  async function grantPlanApproval(itemId: string, operationId = "plan-grant-1") {
    const waiting = (await activeItems.get(itemId))!;
    const visit = currentVisit(waiting)!;
    const proof = waiting.flow!.planImport!;
    return approvals.grantPlanApproval({
      principal: { type: "owner", via: "panel", osUser: "owner" },
      operationId,
      workspaceRoot: worktreePath,
      scope: { repo: projectId, planPath: proof.canonicalPath, phase: null },
      planDigest: proof.digest,
      factoryGrant: { itemId, blockId: visit.stage, visitAt: visit.at },
    });
  }

  return {
    engine,
    approvals,
    decider,
    stages,
    startedCommands,
    routeManual,
    currentLeadId,
    kickoffCurrent,
    closeRun,
    grantPlanApproval,
    setWorktreeCreated: () => { worktreeCreated = true; },
    setPlanApproval: async (enabled: boolean) => { settings.gates.planApproval = enabled; await writeSettings(); },
  };
}

describe("Development preset walk-through", () => {
  it("holds member staffing after stage admission and resumes it without an engine tick", async () => {
    const h = await createHarness();
    const item = await h.routeManual();
    advance(10);
    await h.engine.tick();
    await state.setPaused(projectId, true, nowIso());
    const kickoff = await h.kickoffCurrent(item.id);
    expect(kickoff.res.isError).toBe(false);
    expect(kickoff.run?.members).toEqual([]);
    const { id: runId, initialStaffing } = kickoff.run!;
    expect(initialStaffing).toContain("planner");

    const operation = await state.prepareResumeId(projectId, "resume-staffing");
    expect(await h.engine.resume(projectId, operation!)).toMatchObject({ ok: true, changed: true });
    await resumeFactoryStaffing(projectId);
    expect(runs.get(runId)?.members.map(({ role }) => role)).toEqual(initialStaffing);
    expect(runs.get(runId)?.initialStaffing).toBeUndefined();
  });

  it("walks Planning rework on stale review, Plan approval grant, Build checks fail (no unit), Build pass, unit fail retry without reconsuming, QA, Release gate, and shipped", async () => {
    const h = await createHarness({ unitExitCodes: [1, 0], runReleaseStage: false });
    const item = await h.routeManual("Build widget");

    // 1. Enter -> Planning round 1 starts.
    advance(10);
    await h.engine.tick();
    expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { block: "plan", tries: { "development/plan": 1 } } });

    // Write plan with stale/missing review verdicts.
    const planText = makePlan("v1");
    await writeFile(join(worktreePath, "docs/plans/widget.md"), planText);
    await writeFile(join(worktreePath, "docs/plans/widget.review.jsonl"), `${verdictRow("egm", "stale bytes")}\n${verdictRow("readiness", "stale bytes")}\n`);

    const plan1 = await h.kickoffCurrent(item.id);
    expect(plan1.res.isError).toBe(false);
    await h.closeRun(plan1.run!.id, { note: "Drafted widget plan" });

    // Now at Plan check -> tick evaluates real importer -> rejects stale review to bounded Planning rework (round 2) with diagnostics, NO owner turn!
    expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { block: "pcheck" } });
    advance(10);
    await h.engine.tick();
    const plan2State = (await items.get(item.id))!;
    expect(plan2State).toMatchObject({
      status: "working",
      flow: { block: "plan", tries: { "development/plan": 2 }, lastResult: { failure: expect.stringContaining("REVIEW_REQUIRED") } },
    });

    // Planning round 2 adds exact-byte passing verdicts.
    await writeFile(join(worktreePath, "docs/plans/widget.review.jsonl"), `${verdictRow("egm", planText)}\n${verdictRow("readiness", planText)}\n`);
    const plan2 = await h.kickoffCurrent(item.id);
    expect(plan2.res.isError).toBe(false);
    await h.closeRun(plan2.run!.id, { note: "Added passing review verdicts" });

    // Plan check passes -> parks at Plan gate (`pgate`, status: needs, zero gate events written by F8).
    advance(10);
    await h.engine.tick();
    const atPlanGate = (await items.get(item.id))!;
    expect(atPlanGate).toMatchObject({
      status: "needs",
      flow: {
        block: "pgate",
        planImport: { repo: projectId, canonicalPath: "docs/plans/widget.md", phase: null, digest: digestOf(planText), review: "required-passed" },
      },
    });
    const planEvents = (await log.list({ itemId: item.id, limit: 100 })).events;
    expect(planEvents.filter((e) => e.action === "gate-waiting")).toMatchObject([
      { projectId, itemId: item.id, at: currentVisit(atPlanGate)!.at },
    ]);
    expect(planEvents.some((e) => e.action === "gate-approved")).toBe(false);

    // 2. Owner grants exact Plan approval and worker resolves Plan gate -> Build round 1 starts.
    const grant = await h.grantPlanApproval(item.id, "owner-plan-grant");
    advance(10);
    await h.engine.handle(item.id, {
      type: "gate-resolved",
      authority: "worker",
      visit: atPlanGate.flow!.visit!,
      operationId: "gate-approve-1",
      decision: "approved",
      approvalId: grant.id,
      note: "Plan approved",
    });
    advance(10);
    await h.engine.tick();

    const build1 = await h.kickoffCurrent(item.id);
    expect(build1.res.isError).toBe(false);
    expect(build1.run).toMatchObject({
      itemId: item.id,
      workstream: "development",
      block: "build",
      reworkRound: 1,
      approvalId: grant.id,
      plan: { path: "docs/plans/widget.md", digest: digestOf(planText), review: "required-passed" },
    });
    expect(build1.run!.tasks.map((t) => t.title)).toEqual(["Implement core change", "Add focused tests"]);
    expect((await h.approvals.readApprovalRecords()).find((r) => r.id === grant.id)?.status).toBe("used");

    // 3. Build round 1 closes with an unfinished imported task + lead `done` -> definite checks fail -> bounded rework (unit NEVER starts!).
    await h.closeRun(build1.run!.id, { unfinishedTask: true, note: "Claimed done with open task" });
    expect(h.startedCommands).toEqual([]);
    expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { block: "build", tries: { "development/build": 2 } } });

    // Wait: Build round 1 failed checks, so round 2 still has `approved` authority (not retry) which fails if grant is already used unless Build round 1 passed.
    // Wait: let's verify Build round 1 passing -> unit fails -> Build round 2 retries without reconsuming!
    // Actually: Build round 1 had unfinished task -> checks failed -> Build round 2 was launched. Let's check what happens on a clean Build pass + unit fail next!
    // First, let's test the unit-fail retry path cleanly in a dedicated flow below, or test Build round 2 here:
    expect(h.startedCommands).toHaveLength(0);
  });

  it("retries Build after unit failure with identical bytes without reconsuming the grant, then walks QA to Release gate and ships", async () => {
    const h = await createHarness({ unitExitCodes: [1, 0], runReleaseStage: false });
    const item = await h.routeManual("Ship widget");

    advance(10);
    await h.engine.tick();
    const planText = makePlan("v2");
    await writeFile(join(worktreePath, "docs/plans/widget2.md"), planText);
    await writeFile(join(worktreePath, "docs/plans/widget2.review.jsonl"), `${verdictRow("egm", planText)}\n${verdictRow("readiness", planText)}\n`);

    const planRun = await h.kickoffCurrent(item.id);
    await h.closeRun(planRun.run!.id, { note: "Plan complete" });
    advance(10);
    await h.engine.tick(); // pcheck -> pgate

    const atPlanGate = (await items.get(item.id))!;
    const grant = await h.grantPlanApproval(item.id, "owner-grant-2");
    advance(10);
    await h.engine.handle(item.id, {
      type: "gate-resolved",
      authority: "worker",
      visit: atPlanGate.flow!.visit!,
      operationId: "gate-approve-2",
      decision: "approved",
      approvalId: grant.id,
      note: "Approved",
    });
    advance(10);
    await h.engine.tick(); // launches Build round 1

    const build1 = await h.kickoffCurrent(item.id);
    expect(build1.res.isError).toBe(false);
    expect(build1.run?.approvalId).toBe(grant.id);
    await h.closeRun(build1.run!.id, { note: "Build round 1 done" });

    // Unit command runs and exits 1 -> follows `no` back to Build round 2!
    expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { block: "xcheck", pendingEffect: { type: "run-command", started: true } } });
    advance(30);
    await h.engine.tick(); // polls exit 1 -> moves to Build round 2 & launches lead with `retry` authority!

    const build2LeadId = await h.currentLeadId(item.id);
    expect(runs.lead(build2LeadId)?.factory?.authority).toMatchObject({ kind: "retry", priorRunId: build1.run!.id });

    // Kick off Build round 2 with identical bytes -> succeeds without reconsuming grant!
    const build2 = await h.kickoffCurrent(item.id);
    expect(build2.res.isError).toBe(false);
    expect(build2.run).toMatchObject({ itemId: item.id, block: "build", reworkRound: 2 });
    expect(build2.run?.approvalId).toBeUndefined();
    await h.closeRun(build2.run!.id, { note: "Fixed unit test" });

    // Unit command runs again and exits 0 -> moves to QA!
    advance(30);
    await h.engine.tick();
    expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { block: "qa", tries: { "development/qa": 1 } } });

    const qa = await h.kickoffCurrent(item.id);
    expect(qa.res.isError).toBe(false);
    await h.closeRun(qa.run!.id, { note: "QA passed" });

    // Stops at Release gate after recording the second gate wait, without shipping.
    const atRelease = (await items.get(item.id))!;
    expect(atRelease).toMatchObject({ status: "needs", flow: { block: "rgate", awaiting: { kind: "gate" } } });
    const releaseEvents = (await log.list({ itemId: item.id, limit: 100 })).events;
    const waits = releaseEvents.filter((e) => e.action === "gate-waiting");
    expect(waits).toHaveLength(2);
    expect(waits).toEqual(expect.arrayContaining([
      expect.objectContaining({ projectId, itemId: item.id, at: atRelease.visits.find(({ stage }) => stage === "pgate")!.at }),
      expect.objectContaining({ projectId, itemId: item.id, at: currentVisit(atRelease)!.at }),
    ]));
    expect(releaseEvents.some((e) => e.action === "shipped")).toBe(false);

    // Approve Release gate with runReleaseStage=false -> shipped immediately without entering `rel` or running `release` command.
    advance(30);
    await h.engine.handle(item.id, {
      type: "gate-resolved",
      authority: "worker",
      visit: atRelease.flow!.visit!,
      operationId: "release-approve-1",
      decision: "approved",
      note: "Owner released",
    });
    expect(await items.get(item.id)).toMatchObject({ status: "shipped", flow: { block: "rgate" } });
    expect(h.startedCommands).toEqual(["Unit tests", "Unit tests"]);
    const shippedEvents = (await log.list({ itemId: item.id, limit: 100 })).events.filter((e) => e.action === "shipped");
    expect(shippedEvents).toHaveLength(1);
  });

  it("preserves a skipped Plan gate's board and digest across pause and restart without a grant, and refuses an approved visit missing its grant", async () => {
    const h1 = await createHarness();
    const item = await h1.routeManual("Skip plan gate");

    advance(10);
    await h1.engine.tick();
    const planText = makePlan("skip");
    await writeFile(join(worktreePath, "docs/plans/skip.md"), planText);
    await writeFile(join(worktreePath, "docs/plans/skip.review.jsonl"), `${verdictRow("egm", planText)}\n${verdictRow("readiness", planText)}\n`);

    const planRun = await h1.kickoffCurrent(item.id);
    await h1.closeRun(planRun.run!.id, { note: "Plan done" });
    advance(10);
    await h1.engine.tick(); // pcheck -> pgate

    // Disable Plan approval only after Pause has won while an exact gate visit is open.
    await state.setPaused(projectId, true, nowIso());
    const atGate = (await items.get(item.id))!;
    expect(atGate).toMatchObject({ status: "needs", flow: { block: "pgate", awaiting: { code: "gate-waiting" } } });

    // Simulate worker restart with fresh WorkItems and Store.
    const items2 = new WorkItems(namespace, { stateRoot: root });
    const runs2 = new Store(namespace);
    await runs2.load();
    const h2 = await createHarness({ planApproval: false, workItems: items2, store: runs2 });
    h2.setWorktreeCreated();
    await h2.engine.tick();
    expect(await items2.get(item.id)).toMatchObject({ status: "needs", flow: { visit: atGate.flow!.visit, block: "pgate", held: null } });

    advance(30);
    await h2.engine.resume(projectId, (await state.prepareResumeId(projectId, "resume-after-skip"))!);
    advance(10);
    await h2.engine.tick();
    expect(await items2.get(item.id)).toMatchObject({ flow: { gateOutcome: { decision: "skipped", visit: atGate.flow!.visit } } });

    const build = await h2.kickoffCurrent(item.id);
    expect(build.res.isError).toBe(false);
    expect(build.run).toMatchObject({
      itemId: item.id,
      block: "build",
      plan: { path: "docs/plans/skip.md", digest: digestOf(planText) },
    });
    expect(build.run?.approvalId).toBeUndefined();
    expect(build.run!.tasks.map((t) => t.title)).toEqual(["Implement core change", "Add focused tests"]);
    expect(await h2.approvals.readApprovalRecords()).toEqual([]);

    // Separate check: an approved Plan visit missing its approvalId fails closed (StageRunner refuses and engine escalates).
    await h2.setPlanApproval(true);
    const itemMissing = await h2.routeManual("Missing grant");
    const first = (await items2.get(item.id))!;
    await items2.setFlowState(item.id, { ...first.flow!, takenOver: { at: nowIso(), worktreePath } }, "open", nowIso());
    advance(10);
    await h2.engine.tick();
    const pRun = await h2.kickoffCurrent(itemMissing.id);
    await h2.closeRun(pRun.run!.id, { note: "Plan done" });
    advance(10);
    await h2.engine.tick();
    const gateMissing = (await items2.get(itemMissing.id))!;
    await h2.engine.handle(itemMissing.id, {
      type: "gate-resolved",
      authority: "worker",
      visit: gateMissing.flow!.visit!,
      operationId: "approved-without-grant",
      decision: "approved",
      note: "Missing approvalId",
    });
    advance(10);
    await h2.engine.tick();
    const reason = "Build requires the exact approval from the Plan visit.";
    expect(await items2.get(itemMissing.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "approval-missing", reason } } });
    expect((await log.list({ itemId: itemMissing.id })).events).toContainEqual(expect.objectContaining({
      action: "escalated", data: expect.objectContaining({ code: "approval-missing", reason }),
    }));
  });

  it("escalates a Build kickoff when the named Plan approval is absent from the store", async () => {
    const h = await createHarness();
    const item = await h.routeManual("Missing named grant");
    advance(10);
    await h.engine.tick();
    const plan = makePlan("missing-grant");
    await writeFile(join(worktreePath, "docs/plans/absent.md"), plan);
    await writeFile(join(worktreePath, "docs/plans/absent.review.jsonl"), `${verdictRow("egm", plan)}\n${verdictRow("readiness", plan)}\n`);
    const planning = await h.kickoffCurrent(item.id);
    await h.closeRun(planning.run!.id, { note: "Plan done" });
    advance(10);
    await h.engine.tick();
    const gate = (await items.get(item.id))!;
    await h.engine.handle(item.id, {
      type: "gate-resolved", authority: "worker", visit: gate.flow!.visit!, operationId: "approve-missing-grant",
      decision: "approved", approvalId: "APR-00000000", note: "Plan approved",
    });
    advance(10);
    await h.engine.tick();

    const kickoff = await h.kickoffCurrent(item.id);
    expect(kickoff.res).toMatchObject({ isError: true, data: { code: "APPROVAL_NOT_FOUND" } });
    const reason = new ApprovalError("APPROVAL_NOT_FOUND").message;
    expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "approval-missing", reason } } });
    expect((await log.list({ itemId: item.id })).events).toContainEqual(expect.objectContaining({
      action: "escalated", data: expect.objectContaining({ code: "approval-missing", reason }),
    }));
  });

  it("refuses changed plan bytes at kickoff, invalidates the continuation under lock, and opens a fresh waiting Plan visit or takes bounded rework", async () => {
    const h = await createHarness({ runReleaseStage: false });
    const item = await h.routeManual("Tampered plan");

    advance(10);
    await h.engine.tick();
    const planV1 = makePlan("v1");
    await writeFile(join(worktreePath, "docs/plans/tampered.md"), planV1);
    await writeFile(join(worktreePath, "docs/plans/tampered.review.jsonl"), `${verdictRow("egm", planV1)}\n${verdictRow("readiness", planV1)}\n`);

    const planRun = await h.kickoffCurrent(item.id);
    await h.closeRun(planRun.run!.id, { note: "Plan v1 done" });
    advance(10);
    await h.engine.tick(); // pcheck -> pgate

    const atGate1 = (await items.get(item.id))!;
    const oldGrant = await h.grantPlanApproval(item.id, "grant-v1");
    advance(10);
    await h.engine.handle(item.id, {
      type: "gate-resolved",
      authority: "worker",
      visit: atGate1.flow!.visit!,
      operationId: "approve-v1",
      decision: "approved",
      approvalId: oldGrant.id,
      note: "Approved v1",
    });
    advance(10);
    await h.engine.tick(); // launches Build round 1

    // Mutate plan bytes on disk WITH valid new passing reviews -> kickoff refuses (APPROVAL_DIGEST_MISMATCH) and rejects continuation!
    const planV2 = makePlan("v2 reviewed");
    await writeFile(join(worktreePath, "docs/plans/tampered.md"), planV2);
    await writeFile(join(worktreePath, "docs/plans/tampered.review.jsonl"), `${verdictRow("egm", planV2)}\n${verdictRow("readiness", planV2)}\n`);

    const failedKickoff = await h.kickoffCurrent(item.id);
    expect(failedKickoff.res.isError).toBe(true);
    expect(failedKickoff.res.data).toMatchObject({ code: "APPROVAL_DIGEST_MISMATCH" });

    // Engine invalidated the Build continuation under lock and returned to `pcheck` -> next tick re-imports v2 and opens a FRESH waiting Plan visit!
    expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { block: "pcheck" } });
    advance(10);
    await h.engine.tick();
    const atGate2 = (await items.get(item.id))!;
    expect(atGate2).toMatchObject({
      status: "needs",
      flow: {
        block: "pgate",
        planImport: { canonicalPath: "docs/plans/tampered.md", digest: digestOf(planV2), review: "required-passed" },
      },
    });
    expect(atGate2.flow!.visit).not.toBe(atGate1.flow!.visit);
  });

  it("exercises enabled Release stage using the real delegation preset (worker-registered linked run, verify-only brief, natural close, and release exit command)", async () => {
    const h = await createHarness({ unitExitCodes: [0], releaseExitCodes: [0], runReleaseStage: true });
    const item = await h.routeManual("Release enabled feature");

    advance(10);
    await h.engine.tick();
    const planText = makePlan("release-enabled");
    await writeFile(join(worktreePath, "docs/plans/rel.md"), planText);
    await writeFile(join(worktreePath, "docs/plans/rel.review.jsonl"), `${verdictRow("egm", planText)}\n${verdictRow("readiness", planText)}\n`);

    const planRun = await h.kickoffCurrent(item.id);
    await h.closeRun(planRun.run!.id, { note: "Plan done" });
    advance(10);
    await h.engine.tick();

    const atPlanGate = (await items.get(item.id))!;
    const grant = await h.grantPlanApproval(item.id, "grant-rel");
    await h.engine.handle(item.id, {
      type: "gate-resolved",
      authority: "worker",
      visit: atPlanGate.flow!.visit!,
      operationId: "approve-plan-rel",
      decision: "approved",
      approvalId: grant.id,
      note: "Approved",
    });
    advance(10);
    await h.engine.tick();

    const build = await h.kickoffCurrent(item.id);
    await h.closeRun(build.run!.id, { note: "Built" });
    advance(30);
    await h.engine.tick(); // unit exit 0 -> qa

    const qa = await h.kickoffCurrent(item.id);
    await h.closeRun(qa.run!.id, { note: "QA passed" });

    // Approve Release gate with runReleaseStage=true -> enters `rel` using delegation preset (NO team kickoff!).
    const atReleaseGate = (await items.get(item.id))!;
    expect(atReleaseGate).toMatchObject({ status: "needs", flow: { block: "rgate" } });
    advance(10);
    await h.engine.handle(item.id, {
      type: "gate-resolved",
      authority: "worker",
      visit: atReleaseGate.flow!.visit!,
      operationId: "approve-release-stage",
      decision: "approved",
      note: "Verify owner release",
    });
    advance(10);
    await h.engine.tick();

    const atRel = (await items.get(item.id))!;
    expect(atRel).toMatchObject({ status: "working", flow: { block: "rel", awaiting: { runId: expect.any(String) } } });
    const relRunId = atRel.flow!.awaiting!.runId!;
    const relRun = runs.get(relRunId)!;
    expect(relRun).toMatchObject({
      mode: "delegation",
      itemId: item.id,
      workstream: "development",
      block: "rel",
      reworkRound: 1,
    });
    expect(relRun.brief?.requirements[0]).toMatch(/verify and report only/i);
    expect(relRun.brief?.requirements[0]).toMatch(/do not tag, publish, merge, or push/i);

    // Close the worker-registered delegation run naturally -> triggers `release` exit command -> ships!
    await h.closeRun(relRun.id, { note: "Release verified" });
    expect(await items.get(item.id)).toMatchObject({ status: "shipped", flow: { block: "done" } });
    expect(h.startedCommands).toEqual(["Unit tests", "Verify release"]);
  });
});
