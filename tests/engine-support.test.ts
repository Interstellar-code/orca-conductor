import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endRun } from "../src/shared/collab";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { currentVisit } from "../src/shared/work-items";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { ApprovalService } from "../src/worker/approvals";
import { handleShim, initCollaboration } from "../src/worker/collab";
import { CommandRunner } from "../src/worker/commands";
import { Decider } from "../src/worker/decisions";
import { createEngine, createStageObserver, type EngineProject } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { resolvePlanTeam } from "../src/worker/plan-import";
import { StageRunner, verifyStageBinding } from "../src/worker/stage-runner";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const supportPreset = FLOW_PRESETS.find((preset) => preset.id === "support")!.flow;
const projectId = "repo";
const baseTime = Date.parse("2026-12-01T10:00:00.000Z");

let root: string;
let projectRoot: string;
let namespace: string;
let worktreePath: string;
let items: WorkItems;
let runs: Store;
let state: FactoryState;
let log: EventLog;
let writer: FactoryWriter;
let approvals: ApprovalService;
let tickMs: number;

const nowIso = () => new Date(tickMs).toISOString();
const advance = (seconds = 30) => {
  tickMs += seconds * 1000;
  return nowIso();
};

beforeEach(async () => {
  tickMs = baseTime;
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-engine-support-"));
  projectRoot = join(root, "project");
  namespace = join(root, "state");
  worktreePath = join(root, "worktree-support");
  await mkdir(join(projectRoot, ".conductor"), { recursive: true });
  await mkdir(worktreePath, { recursive: true });

  const settings = defaultFactorySettings();
  settings.commands = [{ id: "e2e", name: "E2E", line: "npm run e2e", timeoutMinutes: 5, scope: null }];
  await writeFile(join(projectRoot, ".conductor/factory.json"), `${JSON.stringify(settings, null, 2)}\n`);

  items = new WorkItems(namespace, { stateRoot: root });
  runs = new Store(namespace);
  await runs.load();
  state = new FactoryState(root, namespace);
  log = new EventLog(namespace, { stateRoot: root });
  writer = new FactoryWriter(items, log, nowIso);
  approvals = new ApprovalService(namespace, {
    stateRoot: root,
    writer,
    clock: nowIso,
    openVisit: async () => null,
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

function createHarness(e2eExitCodes: number[]) {
  const settings = defaultFactorySettings();
  settings.commands = [{ id: "e2e", name: "E2E", line: "npm run e2e", timeoutMinutes: 5, scope: null }];
  const project: EngineProject = {
    root: projectRoot,
    settings,
    flows: { support: { flow: supportPreset } },
  };

  const presets = PRESET_TEAMS.map((preset) => ({ ...preset, updatedAt: nowIso() }));
  const orca = {
    storage: { get: async () => presets },
    log() {},
  } as unknown as OrcaWorker;
  const adapter = new OrcaAdapter(orca);

  let leadSeq = 0;
  let cmdSeq = 0;
  let worktreeCreated = false;
  const worktreeCreateCalls: string[][] = [];
  const commandTerminals = new Map<string, { token: string; exitCode: number; closed: boolean }>();

  vi.spyOn(adapter, "send").mockResolvedValue(true);
  vi.spyOn(adapter, "notify").mockResolvedValue({ ok: true });
  vi.spyOn(adapter, "listWorkspaces").mockImplementation(async () =>
    worktreeCreated
      ? [{ id: "repo::support-wt", path: worktreePath, projectId, branch: "factory/support", hostId: "local", kind: "worktree", name: "Support WT" }]
      : [],
  );
  vi.spyOn(adapter, "runCli").mockImplementation(async (args) => {
    if (args[0] === "worktree" && args[1] === "create") {
      worktreeCreateCalls.push([...args]);
      worktreeCreated = true;
      return { worktree: { id: "repo::support-wt", path: worktreePath } };
    }
    throw new Error(`Unexpected Orca CLI call: ${args.join(" ")}`);
  });
  vi.spyOn(adapter, "launch").mockImplementation(async ({ path }) => {
    if (path !== worktreePath) throw new Error(`Expected worktree ${worktreePath}, got ${path}`);
    leadSeq += 1;
    return { terminalId: `lead-${leadSeq}`, surface: "terminal", note: null };
  });
  vi.spyOn(adapter, "runInTerminal").mockImplementation(async (path, wrappedLine) => {
    if (path !== worktreePath) throw new Error(`Expected command in ${worktreePath}, got ${path}`);
    const match = /'([a-zA-Z0-9_-]+)'$/.exec(wrappedLine.trim());
    if (!match) throw new Error(`Missing command marker token in: ${wrappedLine}`);
    cmdSeq += 1;
    const terminalId = `cmd-${cmdSeq}`;
    const exitCode = e2eExitCodes.shift() ?? 0;
    commandTerminals.set(terminalId, { token: match[1]!, exitCode, closed: false });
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

  initCollaboration(
    adapter,
    runs,
    async (lead) => ({ team: lead.team, source: "Preset" }),
    "agent-team",
    { approvals, item: (id) => items.get(id), refreshGate: () => undefined },
  );

  const stages = new StageRunner({ adapter, store: runs, clock: nowIso, readHead: async () => "a".repeat(40) });
  const commands = new CommandRunner(adapter, () => tickMs);
  const decider = new Decider({
    dir: namespace,
    resolveTeam: async (rootDir, name) => resolvePlanTeam(rootDir, name, presets),
  });

  const engine = createEngine({
    items,
    state,
    writer,
    clock: nowIso,
    project: async () => project,
    start: async (request) => {
      if (request.effect.type === "start-stage") return stages.start(request);
      if (request.effect.type !== "run-command") throw new Error(`Unexpected effect: ${request.effect.type}`);
      const path = request.item.flow?.workspacePath ?? request.item.workspacePath!;
      const handle = await commands.start({ path, projectRoot, commandId: request.effect.command, workstream: "support" });
      return { kind: "command", handle };
    },
    lookup: (request) => request.effect.type === "start-stage" ? stages.lookup(request) : Promise.resolve({ status: "indeterminate" }),
    observe: createStageObserver({
      runs,
      commands,
      terminalAlive: (id) => adapter.terminalAlive(id),
      decide: (item, currentProject) => decider.decide(item, currentProject),
    }),
  });

  async function routeBug(opts: { title: string; details?: string; labels?: string[]; issueNumber?: number }) {
    const issue = opts.issueNumber ?? 142;
    const item = await items.create({
      title: opts.title,
      details: opts.details ?? "",
      kind: "bug",
      source: "github",
      sourceRef: { kind: "github", id: String(issue), label: `#${issue}`, url: `https://github.com/org/repo/issues/${issue}` },
      labels: opts.labels ?? ["bug"],
      projectId,
    }, nowIso());
    const receipt = await items.route(item.id, { origin: "intake", operationId: `route-${item.id}`, projectId }, nowIso(), () => ({
      outcome: { outcome: "routed", target: { workstream: "support", block: null }, via: "rule", reason: "GitHub bug -> Support" },
      stage: "in",
    }));
    await writer.recordOnce(receipt.auditKey, receipt.event, receipt.at);
    await items.acknowledgeRoute(receipt);
    return item;
  }

  async function kickoffAndCloseStage(itemId: string, note: string) {
    const current = (await items.get(itemId))!;
    const effect = current.flow!.pendingEffect!;
    expect(effect.type).toBe("start-stage");
    expect(effect.started).toBe(true);
    const snapshot = (await items.routeSnapshot(itemId))!;
    expect(snapshot.launch?.receipt?.kind).toBe("stage");
    const leadId = snapshot.launch!.receipt!.kind === "stage" ? snapshot.launch!.receipt!.leadId : "";

    const lead = runs.lead(leadId)!;
    expect(await verifyStageBinding(namespace, lead)).not.toBeNull();

    // Kick off with NO arguments (worker-held marked brief, no owner confirmation or approval record).
    const kicked = await handleShim({
      command: "kickoff",
      terminalId: leadId,
      workspaceId: "repo::support-wt",
      cwd: worktreePath,
      userDataPath: null,
      input: {},
    });
    expect(kicked.isError).toBe(false);

    const run = runs.leadRun(leadId, false)!;
    expect(run).toBeDefined();
    expect(run.approvalId).toBeUndefined();

    // Mark every task done and close the run with lead outcome "done".
    advance(60);
    await runs.mutate(run.id, (existing) => {
      const doneTasks = existing.tasks.map((task) => ({ ...task, state: "done" as const }));
      return endRun({ ...existing, tasks: doneTasks }, {
        endReason: "lead-closed",
        now: nowIso(),
        lead: { outcome: "done", note },
      });
    });

    // Tick once to observe stage-closed -> evaluate-exit, then tick to evaluate exit -> next block.
    advance(30);
    await engine.tick();
    advance(30);
    await engine.tick();
    return { lead, run: runs.get(run.id)! };
  }

  return { engine, routeBug, kickoffAndCloseStage, worktreeCreateCalls };
}

describe("Support preset walk-through", () => {
  it("walks a non-UI GitHub bug through Intake, Route, Triage, Fix, e2e fail -> Fix round 2 -> e2e pass, QA, Release gate, and approved shipping", async () => {
    const { engine, routeBug, kickoffAndCloseStage, worktreeCreateCalls } = createHarness([1, 0]);
    const item = await routeBug({ title: "API returns 500 on empty body", details: "Reproduces on POST /items", labels: ["bug"] });

    // 1. Tick 1: Intake -> Route (pending decide effect).
    advance(10);
    await engine.tick();
    expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { workstream: "support", block: "route" } });

    // 2. Tick 2: Route evaluates rule -> no UI signal -> answers "yes" -> enters Triage & starts Triage lead (no owner wait).
    advance(10);
    await engine.tick();
    expect(await items.get(item.id)).toMatchObject({
      status: "working",
      workspacePath: worktreePath,
      flow: { workstream: "support", block: "tri", tries: { "support/tri": 1 } },
    });
    expect(worktreeCreateCalls).toHaveLength(1);

    // 3. Triage kickoff & close: run linked to item/support/tri/reworkRound 1, worker-held brief, no owner approval record.
    const triage = await kickoffAndCloseStage(item.id, "Root cause traced to null body parser");
    expect(triage.run).toMatchObject({
      itemId: item.id,
      projectId,
      workstream: "support",
      block: "tri",
      reworkRound: 1,
    });
    expect(await approvals.readApprovalRecords()).toEqual([]);

    // 4. Fix round 1 reuses the exact same worktree (no second worktree create).
    expect(await items.get(item.id)).toMatchObject({
      status: "working",
      workspacePath: worktreePath,
      flow: { workstream: "support", block: "fix", tries: { "support/fix": 1 } },
    });
    expect(worktreeCreateCalls).toHaveLength(1);

    const fix1 = await kickoffAndCloseStage(item.id, "Added null check in body parser");
    expect(fix1.run).toMatchObject({ itemId: item.id, workstream: "support", block: "fix", reworkRound: 1 });

    // 5. Now at `e2e passes?` (xcheck): first command run exits 1 -> follows `no` back to Fix as reworkRound 2.
    expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { block: "xcheck", pendingEffect: { type: "run-command", started: true } } });
    advance(30);
    await engine.tick(); // polls exit 1 -> moves back to Fix round 2 & launches Fix round 2 lead!

    const atFix2 = (await items.get(item.id))!;
    expect(atFix2).toMatchObject({
      status: "working",
      workspacePath: worktreePath,
      flow: { block: "fix", tries: { "support/fix": 2 } },
    });
    expect(worktreeCreateCalls).toHaveLength(1);

    const fix2 = await kickoffAndCloseStage(item.id, "Fixed failing e2e assertion");
    expect(fix2.run).toMatchObject({ itemId: item.id, workstream: "support", block: "fix", reworkRound: 2 });
    // Fix round 2's brief carries the previous e2e failure.
    expect(fix2.lead.brief?.brief.requirements.join("\n")).toContain("exited 1");

    // 6. Second `e2e passes?` command run exits 0 -> follows `yes` to QA.
    expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { block: "xcheck", pendingEffect: { type: "run-command", started: true } } });
    advance(30);
    await engine.tick(); // polls exit 0 -> moves to QA & launches QA lead!

    expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { block: "qa", tries: { "support/qa": 1 } } });
    const qa = await kickoffAndCloseStage(item.id, "Verified fix end-to-end");
    expect(qa.run).toMatchObject({ itemId: item.id, workstream: "support", block: "qa", reworkRound: 1 });

    // 7. Item stops at Release gate (`rgate`) with status `needs`; the engine records its wait and approves nothing.
    const atGate = (await items.get(item.id))!;
    expect(atGate).toMatchObject({
      status: "needs",
      flow: { workstream: "support", block: "rgate", awaiting: { kind: "gate", code: "gate-waiting" } },
    });
    const beforeApprovalEvents = (await log.list({ itemId: item.id, limit: 100 })).events.slice().reverse();
    // Exactly one wait, scoped to this project and item at the gate's own clock.
    const waits = beforeApprovalEvents.filter((e) => e.action === "gate-waiting");
    expect(waits).toEqual([
      expect.objectContaining({ projectId, itemId: item.id, at: currentVisit(atGate)!.at }),
    ]);
    // Nothing was approved or shipped before the owner decided.
    expect(beforeApprovalEvents.some((e) => e.action === "gate-approved")).toBe(false);
    expect(beforeApprovalEvents.some((e) => e.action === "shipped")).toBe(false);

    // 8. Owner approves Release gate via worker-only `gate-resolved: approved` -> shipped with nothing merged.
    advance(30);
    await engine.handle(item.id, {
      type: "gate-resolved",
      authority: "worker",
      visit: atGate.flow!.visit!,
      operationId: "owner-release-approve",
      decision: "approved",
      note: "Merged and released by owner",
    });

    const shipped = (await items.get(item.id))!;
    expect(shipped.status).toBe("shipped");
    expect(shipped.flow?.block).toBe("done");
    expect(await approvals.readApprovalRecords()).toEqual([]);

    // 9. Verify item visits list each stage (block id) with its runId.
    const stageVisits = shipped.visits
      .filter((visit) => ["tri", "fix", "qa"].includes(visit.stage))
      .map((visit) => ({ stage: visit.stage, runId: visit.runId }));
    expect(stageVisits).toEqual([
      { stage: "tri", runId: triage.run.id },
      { stage: "fix", runId: fix1.run.id },
      { stage: "fix", runId: fix2.run.id },
      { stage: "qa", runId: qa.run.id },
    ]);

    // 10. Verify event ledger order: the gate wait is recorded before the owner's approval ships it.
    const events = (await log.list({ itemId: item.id, limit: 100 })).events.slice().reverse();
    expect(events.filter((e) => e.action === "gate-waiting")).toEqual([
      expect.objectContaining({ projectId, itemId: item.id, action: "gate-waiting" }),
    ]);

    const summary = events.map((e) => `${e.kind}/${e.action}`);
    expect(summary).toEqual([
      "conductor/routed",
      "conductor/stage-moved", // in -> route
      "decision/decided", // route -> yes (by rule)
      "conductor/stage-moved", // route -> tri
      "conductor/stage-started", // Triage
      "team/finished", // Triage closed
      "conductor/stage-moved", // tri -> fix
      "conductor/stage-started", // Fix round 1
      "team/finished", // Fix round 1 closed
      "conductor/stage-moved", // fix -> xcheck
      "command/started", // e2e #1
      "command/finished", // e2e #1 exit 1
      "conductor/stage-moved", // xcheck -> fix (no)
      "conductor/stage-started", // Fix round 2
      "team/finished", // Fix round 2 closed
      "conductor/stage-moved", // fix -> xcheck
      "command/started", // e2e #2
      "command/finished", // e2e #2 exit 0
      "conductor/stage-moved", // xcheck -> qa (yes)
      "conductor/stage-started", // QA
      "team/finished", // QA closed
      "conductor/stage-moved", // qa -> rgate
      "conductor/gate-waiting", // parked at Release gate
      "conductor/stage-moved", // rgate -> done (approved)
      "conductor/shipped", // End
    ]);

    const routeDecision = events.find((e) => e.kind === "decision" && e.action === "decided")!;
    expect(routeDecision).toMatchObject({ actor: "rule", data: { point: "route", answer: "yes" } });

    const cmdFinished = events.filter((e) => e.kind === "command" && e.action === "finished");
    expect(cmdFinished.map((e) => e.data?.exitCode)).toEqual([1, 0]);
  });

  it.each([
    ["ui label", { title: "Alignment glitch", labels: ["bug", "ui"] }],
    ["src/ui/ file", { title: "Crash in src/ui/panel.tsx", labels: ["bug"] }],
  ])("routes a GitHub bug with %s directly to UI fix then QA", async (_label, bugOpts) => {
    const { engine, routeBug, kickoffAndCloseStage } = createHarness([]);
    const item = await routeBug(bugOpts);

    advance(10);
    await engine.tick(); // in -> route
    advance(10);
    await engine.tick(); // route -> no -> ui

    expect(await items.get(item.id)).toMatchObject({
      status: "working",
      flow: { workstream: "support", block: "ui", tries: { "support/ui": 1 } },
    });

    const uiStage = await kickoffAndCloseStage(item.id, "Polished panel layout");
    expect(uiStage.run).toMatchObject({ itemId: item.id, workstream: "support", block: "ui", reworkRound: 1 });

    expect(await items.get(item.id)).toMatchObject({
      status: "working",
      flow: { workstream: "support", block: "qa", tries: { "support/qa": 1 } },
    });

    const qaStage = await kickoffAndCloseStage(item.id, "Verified UI fix");
    expect(qaStage.run).toMatchObject({ itemId: item.id, workstream: "support", block: "qa", reworkRound: 1 });
    const atGate = (await items.get(item.id))!;
    expect(atGate).toMatchObject({ status: "needs", flow: { block: "rgate" } });

    const events = (await log.list({ itemId: item.id, limit: 100 })).events.slice().reverse();
    const routeDecision = events.find((e) => e.kind === "decision" && e.action === "decided")!;
    expect(routeDecision).toMatchObject({ actor: "rule", data: { point: "route", answer: "no" } });
    // One wait, scoped to this project and item, and no owner decision before the gate answers.
    expect(events.filter((e) => e.action === "gate-waiting")).toEqual([
      expect.objectContaining({ projectId, itemId: item.id, at: currentVisit(atGate)!.at }),
    ]);
    expect(events.some((e) => e.action === "gate-approved")).toBe(false);
    expect(events.some((e) => e.action === "shipped")).toBe(false);
  });
});
