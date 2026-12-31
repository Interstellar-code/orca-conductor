// The plugin's worker: Orca starts it when the plugin is enabled (it has hooks and a status bar item, so it stays up).
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { chatSessionId, isChatHandle } from "../shared/agents";
import { ApprovalError } from "../shared/approvals";
import { boardInboxCommand } from "../shared/board-inbox";
import { chmodSync, mkdirSync, realpathSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { homedir, userInfo } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import { toJson } from "../shared/json";
import { LIMIT_AGENTS } from "../shared/limits";
import { PLUGIN_MESSAGE_PREFIX } from "../shared/modes";
import { currentVisit, type FactoryEvent } from "../shared/work-items";
import { adoptLegacyState } from "./adopt-state";
import { baseName, conductorStateRoot, currentFile, dataDir, legacyDataDirs, otherVersions, socketPath, validateStateFile, validateStorePaths } from "../shared/paths";
import type { ShimExec, ShimExecResult, ShimRequest, ShimResponse } from "../shared/ipc";
import type { Caller } from "./caller";
import type { AppState, IntakeApi } from "../shared/views";
import { OrcaAdapter, type OrcaWorker } from "./adapter";
import { createApi, createApprovalReads, createBoardWorkstreamEditApi, type ApiDeps } from "./api";
import { createRunCommands } from "./run-command";
import { createStoppedRoleWaitReconciler } from "./role-start-check";
import { createApprovalActions, endRunByOwner } from "./approval-actions";
import { createReturnToFactory } from "./return-to-factory";
import { createCapacityAdmission, type ResolveStageTeam } from "./capacity";
import { approvalWorkspace, createOwnerRegistry, fromPanel, type ApprovalQueueRegistry, type FactoryOwnerActions } from "./approval-grants";
import { createApprovalOwnerActions } from "./approval-owner-actions";
import { ApprovalJournal } from "./approvals-log";
import { ApprovalService, type ApprovalKickoffIntent } from "./approvals";
import { ensureAutomations, unverifiedAutomationPort } from "./automations";
import { CLIENT_BIN } from "../shared/client-help";
import { handleClient, handleOwnerAction } from "./client";
import { clientPathsFile, installClientCommand, writeCurrent } from "./client-install";
import { advance, closeAnsweredQuestion, closeReplacedLead, endOrphanedRuns, handleShim, initCollaboration, kickoffDisposition, lastMessage, materializeApprovalKickoff, noteAgentWorking, onAgentStatus, onMemberLimit, reconcileMemberLimits, replacementBusy, resumeFactoryStaffing, startSweep, type ApprovalKickoffDeps, type LimitSettings } from "./collab";
import { CommandRefused, CommandRunner } from "./commands";
import { CommandResults, createRoleCommandAdmission, type AutomatedRecoveryCapability, type JournalBootstrapProof } from "./command-results";
import { ManualCommands } from "./command-manual";
import { commandReader, commandReviews, commandStorage, registerCommandRuns } from "./commands-api";
import { Decider } from "./decisions";
import { createDigester, type DigestService } from "./digest";
import { createEngine, createStageObserver, stageExitCommand, type EngineDeps, type EngineProject } from "./engine";
import { EventLog } from "./event-log";
import { createOverviewHistory } from "./board-overview-history";
import { factoryRoot } from "./factory-root";
import { checkTesterChange } from "./board-uitest";
import { createCommandResultFiles } from "./command-result-file";
import { readFactorySettings, updateFactorySettings } from "./factory-settings";
import { validateSettingsPatches } from "../shared/board-settings";
import { defaultFactorySettings, resolveM6Settings } from "../shared/factory-settings";
import { createAppUnderTest, probeApp } from "./app-under-test";
import { createEvidenceStore, createEvidenceSweeper, createUiCheck } from "./evidence";
import { uiPending } from "../shared/evidence";
import { registerSettingsReview, ReviewError, reviewFactorySettings } from "./settings-review";
import { FactoryState } from "./factory-state";
import { factoryStaffingAllowed } from "./gates-settings";
import { createQuietHoursReader, createQuietReconciler, quietNow, startHold } from "./start-hold";
import { FactoryWriter } from "./factory-writer";
import { reconcileFlows, type ValidFlowEntry } from "./flow-sync";
import { gatePass, type GatePassDeps } from "./gate-pass";
import { createBoardInboxActions } from "./board-inbox-actions";
import { boardMethods } from "./board-methods";
import { createBoardOwner, duplicateOwner, StopRefused, type BoardOwner, type StopCleanupPort, type StopResult, type StopReview } from "./board-owner";
import { registerInboxReview } from "./inbox-review";
import { localStopCleanup } from "./stop-cleanup";
import { registerBulkFactoryReview } from "./bulk-factory-review";
import { lockoutFile } from "./owner-lockout";
import { ProjectProblems } from "./project-problems";
import { createGateService, createRetryModels } from "./gates";
import { leadRuntime, type LimitLookup } from "./fallback";
import { onAgentLaunch, onAgentPrompt, type HookDeps } from "./hooks";
import { IntakeService, sweepIntervalMinutes, type IntakeServiceDeps } from "./intake";
import { IntakeStore, IntakeStoreError } from "./intake-store";
import { IntakeSweep, intakeRoutingReceipt } from "./intake-sweep";
import { createLimits, type LimitSession } from "./limits";
import { modelChoices } from "./model-choices";
import { OrcaModels } from "./orca-models";
import { createGithubClient } from "./github";
import { createJev, type JevDeps } from "./jev";
import { createDecisionLog, jevDigestSection, ownsDecisionTerminal, type DecisionActions, type DecisionLogDeps } from "./decision-log";
import { resolvePoint } from "../shared/jev";
import { createAskDecision } from "./ask-decision";
import { createDecisionEffects, type RunDecisions } from "./decision-effects";
import { createUiCheckDecision } from "./ui-check-decision";
import { createStuckDecision, linkSwapEvent } from "./stuck-decision";
import { createCardAdvice } from "./advice";
import { createRoleDecisions } from "./role-start-check";
import { createJevHttps } from "./jev-https";
import { createKeychain, securityRunner, type KeychainRunner } from "./keychain";
import { createNotifier } from "./notify";
import { createStallWatch } from "./stall-watch";
import { orcaConversation } from "./transcripts";
import { listenRetrying, listenWhenFree, privateSocketFolder } from "./listen";
import { resolvePlanTeam } from "./plan-import";
import { createPrChecks, pollPrChecks } from "./pr-checks";
import { createRouting, type RoutingService } from "./routing";
import { createRetention, protectEvidenceSave } from "./retention";
import { createSkillsScan } from "./skills-scan";
import { StageRunner, verifyStageBinding } from "./stage-runner";
import { sameStopLead, Store } from "./store";
import { readPresets, resolveNamedTeam, seedPresets, teamOfLead } from "./teams";
import { WorkItems } from "./work-items";
import { drainWorkLocks, SHARED_SAVE_WAIT_MS } from "./work-lock";
import { WorkstreamDeletes } from "./workstream-delete";
import { registerWorkstreamDrafts } from "./workstream-draft";
import { hasRoutingTarget, listWorkstreamFlows } from "./workstream-flows";
import { registerWorkstreamReview } from "./workstream-review";

const pluginRoot = (() => {
  const here = dirname(fileURLToPath(import.meta.url));
  try {
    return realpathSync(join(here, ".."));
  } catch {
    return join(here, "..");
  }
})();

/** Logs every agent status change to `orca plugin logs`; on while the plugin is young. */
const debugStatus = false;

// The worker activation and restart tests are the enablement gate for the original receipt port.
const SCHEDULED_INTAKE_VERIFIED = true;
type ActivateOptions = {
  cliPath?: string; intakePorts?: Pick<IntakeServiceDeps, "github" | "sendEvidence">; scheduledIntake?: boolean;
  /** Only a host with verified endpoint identity and interruption receipts may supply this port. */
  stopCleanup?: StopCleanupPort | null;
  resultRuntime?: Parameters<typeof createCommandResultFiles>[0]["runtime"];
  jevPorts?: { run?: KeychainRunner; transport?: Pick<JevDeps, "fetch" | "startTransport"> };
  decisionPorts?: Pick<DecisionLogDeps, "receipts" | "reopenAtPoint" | "endRun" | "current">;
  /** Installed hosts do not yet supply independent command-journal currency proof. */
  commandJournalProof?: JournalBootstrapProof;
  automatedRecovery?: AutomatedRecoveryCapability;
  /** Independent installed-host provenance, exact identity and descendant-recovery proof. */
  runCommandProof?: Pick<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>, "trusted" | "generation"> & {
    discovery: NonNullable<Parameters<typeof createRunCommands>[0]["discovery"]>;
  };
};

export default async function activate(orca: OrcaWorker, { cliPath, intakePorts, scheduledIntake = SCHEDULED_INTAKE_VERIFIED, stopCleanup, resultRuntime, commandJournalProof, runCommandProof, automatedRecovery, jevPorts, decisionPorts }: ActivateOptions = {}): Promise<void> {
  const home = homedir();
  const root = conductorStateRoot(home);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const namespace = dataDir(pluginRoot, process.platform, home);
  adoptLegacyState(namespace, legacyDataDirs(pluginRoot, process.platform, home), (message) => orca.log(message));
  const validate = () => {
    conductorStateRoot(home);
    validateStorePaths(namespace);
    validateStateFile(currentFile(home));
    validateStateFile(clientPathsFile(home));
  };
  validate();

  const ownSocket = socketPath(pluginRoot, process.platform, home);
  const problem = privateSocketFolder(ownSocket);
  if (problem) throw new Error(`agent-team socket: not served at ${ownSocket}: ${problem}`);
  const log = (message: string) => orca.log(message);
  const projectProblems = new ProjectProblems(log);
  let resolveReady!: (handler: ShimHandler | null) => void;
  const ready = new Promise<ShimHandler | null>((resolve) => { resolveReady = resolve; });
  let cancelled = false;
  const server = createShim(ownSocket, ready, () => cancelled);
  const closers: Array<() => void | Promise<void>> = [];
  let rejectBinding: ((error: Error) => void) | undefined;
  const cancelledError = new Error("Conductor activation was cancelled");
  const close = async () => {
    cancelled = true;
    resolveReady(null);
    rejectBinding?.(cancelledError);
    await Promise.allSettled(closers.splice(0).map(async (stop) => { await stop(); }));
  };
  deactivateHandlers.add(close);

  try {
    await new Promise<void>((resolve, reject) => {
      rejectBinding = reject;
      server.once("listening", resolve);
      closers.push(listenRetrying(server, ownSocket, log, undefined, undefined, reject));
    });
    rejectBinding = undefined;
    if (cancelled) throw cancelledError;
    validate();
    const store = new Store(namespace, log);
    await store.load();
    if (cancelled) throw cancelledError;
    await seedPresets(orca).catch((error) => log(`Conductor presets: unable to seed built-ins: ${error instanceof Error ? error.message : String(error)}`));
    if (cancelled) throw cancelledError;
    const workItems = new WorkItems(namespace, { stateRoot: root, log, waitMs: SHARED_SAVE_WAIT_MS });
    const eventLog = new EventLog(namespace, { stateRoot: root, log, waitMs: SHARED_SAVE_WAIT_MS });
    const adapter = new OrcaAdapter(orca, cliPath);
    const workstreamDeletes = new WorkstreamDeletes(namespace, root, workItems, eventLog);
    if (workstreamDeletes.hasJournals()) {
      await workItems.withFlowLock(async (_save, lease) => {
        if (!lease) throw new Error("Workstream replay needs the live namespace lock.");
        await workstreamDeletes.replay(lease, async (projectId) => {
          const project = await factoryRoot(adapter, { projectId });
          return project.ok ? project.root : null;
        });
      }).catch((error: unknown) => log(`Workstream deletion recovery: ${String(error)}`));
    }
    await store.recoverPlanVotes(eventLog);
    const factoryWriter = new FactoryWriter(workItems, eventLog, () => new Date().toISOString(), log);
    const decisionSettings = async (projectId: string) => {
      const project = await factoryRoot(adapter, { projectId });
      if (!project.ok) return undefined;
      const config = await readFactorySettings(project.root);
      return config.ok ? config.settings : undefined;
    };
    const jev = createJev({
      root, username: userInfo().username,
      keychain: createKeychain({ run: jevPorts?.run ?? securityRunner() }),
      ...(jevPorts?.transport ?? createJevHttps()),
      projects: async () => (await localFactoryProjects(orca)).map(({ projectId }) => projectId),
      settings: decisionSettings,
      event: ({ operationId, at, ...event }) => factoryWriter.recordOnce(`jev:${operationId}`, {
        ...event, text: event.action === "jev-connected" ? "Jev connected" : "Jev disconnected",
      }, new Date(at).toISOString()),
    });
    closers.push(() => jev.stop());
    const effects = createDecisionEffects();
    const routing = createRouting({
      decisions: { effects, askDecision: request => askDecision(request), record: receipt => decisionLog.record(receipt) },
      items: workItems, writer: factoryWriter, log,
      clock: () => new Date().toISOString(),
      project: (projectId) => factoryRoot(adapter, { projectId }),
      readFlows: (project) => listWorkstreamFlows(project, async (name) => !!await resolveNamedTeam(orca, project.root, name, "")),
    });
    const clock = () => new Date().toISOString();
    const cleanup = stopCleanup === undefined ? localStopCleanup(adapter) : stopCleanup;
    const factoryState = new FactoryState(root, namespace, { writer: factoryWriter, items: workItems }, SHARED_SAVE_WAIT_MS);
    const changed = () => { try { orca.panels.post("changed", { runs: [] }); } catch { /* No panel open. */ } };
    const quiet = {
      roots: async () => (await localFactoryProjects(orca)).map(({ projectId, projectPath: root }) => ({ projectId, root })),
      read: createQuietHoursReader({ readSettings: readFactorySettings, note: (projectId, error) =>
        log(`Factory ${projectId}: settings-unreadable: ${error.message}`) }),
      reconcile: createQuietReconciler({ dir: store.dir, items: workItems, events: eventLog,
        changed: () => { if (!eventLog.onChange) changed(); } }),
    };
    const files = await createCommandResultFiles({
      dir: namespace, runtime: resultRuntime,
      async checkouts() {
        const [projects, workspaces] = await Promise.all([factoryProjectRows(orca), adapter.listWorkspaces()]);
        if (!projects.length || !workspaces.length) throw new Error("Checkout inventory is unavailable.");
        return [...projects, ...workspaces].flatMap(row => {
          if (row.hostId && row.hostId !== "local") return [];
          if (!row.path || !isAbsolute(row.path)) throw new Error("Checkout inventory is incomplete.");
          return [row.path];
        });
      },
      async verifyRun({ runId, projectId }, cwd) {
        const run = runId && store.get(runId);
        if (!run || run.id !== runId || (run.projectId && run.projectId !== projectId)) return false;
        const lead = store.lead(run.leadAgentId);
        if (!lead || lead.path !== cwd || lead.projectId && lead.projectId !== projectId) return false;
        const project = await factoryRoot(adapter, { workspacePath: cwd });
        if (!project.ok || project.projectId !== projectId) return false;
        const matches = (await adapter.listWorkspaces()).filter(row => row.id === run.workspaceId);
        return matches.length === 1 && matches[0].kind === "worktree" && matches[0].path === cwd
          && matches[0].projectId === projectId && matches[0].hostId === "local";
      },
    });
    const commandResults = new CommandResults(namespace, Date.now, root, files, commandJournalProof && { bootstrap: commandJournalProof }, automatedRecovery, log);
    if (commandJournalProof) {
      await commandResults.initialize().catch(() => log("Verified command state is unavailable; new commands remain blocked."));
    }
    const commands = new CommandRunner(adapter, Date.now, commandResults, async (workspacePath, expectedRoot) => {
      const project = await factoryRoot(adapter, { workspacePath });
      if (!project.ok || project.root !== expectedRoot) throw new Error("Role project changed before command launch.");
      return project.projectId;
    }, files, log);
    const roleCommands = commandJournalProof ? Object.assign(commands, { startAdmittedRole: createRoleCommandAdmission(workItems, commandResults, commands, true) }) : commands;
    const reconcileRoleWait = createStoppedRoleWaitReconciler(store, async (context, claim, settle) => {
      if (!commandJournalProof || claim.kind !== "role") return false;
      return workItems.withFlowLock(async (_save, lease) => {
        if (!lease || !await commandResults.cancelStoppedRole(context, claim, lease)) return false;
        return settle();
      });
    });
    const stop = cleanup ? createBoardOwner({ store, items: workItems, clock, log, cleanup, reconcileRoleWait,
      workspaces: () => adapter.listWorkspaces() }) : undefined;
    await stop?.recover();
    const manualCommands = new ManualCommands(commandResults, commands, factoryWriter, changed, Date.now, log);
    const storage = commandStorage(commandResults, factoryWriter);
    closers.push(() => { manualCommands.stop(); return manualCommands.drain(); });
    const recoverCommands = async () => {
      await commandResults.recoverAutomated({ items: workItems, store, runner: commands, log });
      await workItems.replayCommandAcks((ack) => commandResults.acknowledge(ack));
      await commandResults.replayRecoveryAcks(workItems);
    };
    await recoverCommands().catch(() => log("Automated command state unavailable; unresolved commands remain blocked."));
    try {
      await manualCommands.recover();
      await storage.activate(adapter, log);
    } catch { log("Command state unavailable. Unreconciled commands remain blocked."); }
    if (cancelled) throw cancelledError;
    const prChecks = createPrChecks();
    const decider = new Decider({
      dir: namespace, resolveTeam: (projectRoot, name) => resolvePlanTeam(projectRoot, name, () => readPresets(orca)),
      baselineFor: async (item, path) => {
        for (const lead of store.leads()) if (lead.factory?.itemId === item.id && lead.path === path) {
          const mark = await verifyStageBinding(namespace, lead);
          if (mark) return mark.baseline;
        }
        return null;
      },
    });
    const continuation = new AsyncLocalStorage<ApprovalKickoffIntent>();
    if (cancelled) throw cancelledError;
    const approvals = new ApprovalService(namespace, {
      readRun: (id) => store.readReservedRun(id),
      stateRoot: root, writer: factoryWriter, clock: () => new Date().toISOString(), log, deferAudits: true,
      openVisit: async (repo, itemId, blockId) => {
        const item = await workItems.get(itemId);
        if (!item || item.projectId !== repo || item.status === "shipped" || item.status === "ended" || item.flow?.takenOver) return null;
        const open = currentVisit(item);
        if (open?.stage === blockId) return open.at;
        // A closed Plan gate may be recognized only while consuming the exact already-admitted Build grant.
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
    closers.push(() => approvals.stop());
    const projects = engineProjects(adapter, workItems, factoryState, clock, projectProblems);
    let currentLimit: LimitLookup | undefined;
    const models = new OrcaModels((args, timeoutMs) => adapter.runCli(args, timeoutMs));
    const choices = async (agent: string) => (await modelChoices(agent, false, {
      orca: (name, wait) => models.list(name, wait), cli: (name) => adapter.agentModels(name),
    })).models;
    const retryModels = createRetryModels({ runs: store, isLimited: (agent, model) => {
      if (!currentLimit) throw new Error("Limit detection is not running.");
      return currentLimit(agent, model);
    }, choices,
    async stageLead(item, project) {
      const flow = item.flow;
      const target = flow?.awaiting?.continuation?.target;
      const workstream = target?.workstream ?? flow?.workstream;
      const loaded = workstream && project.flows[workstream];
      const block = loaded && "flow" in loaded && loaded.flow.blocks.find(({ id }) => id === (target?.block ?? flow?.block));
      if (!block || block.kind !== "team") return;
      const resolved = await resolveNamedTeam(orca, project.root, block.team.replace(/^preset:/, ""), "");
      if (resolved) return leadRuntime(resolved);
    } });
    const scanner = createSkillsScan({ adapter, file: join(root, "skills-scan.json"), now: () => Date.parse(clock()) });
    closers.push(scanner.stop);
    let announced: Promise<unknown> | undefined;
    const skillsScan = {
      snapshot: scanner.snapshot,
      scan() {
        const pending = scanner.scan();
        if (pending !== announced) {
          announced = pending;
          void pending.then(() => { if (!cancelled) changed(); }, () => { if (!cancelled) changed(); });
        }
        return pending;
      },
      ensureFresh(maxAgeMs: number, budgetMs: number) {
        const pending = scanner.ensureFresh(maxAgeMs, budgetMs);
        // Observe the same in-flight scan, without making the stage wait past its budget.
        if (scanner.snapshot().scanning) void skillsScan.scan();
        return pending;
      },
    };
    const stages = new StageRunner({ adapter, store, clock, skillsScan, modelBlockReason: retryModels.modelBlockReason,
      validateLaunch: (item, effect): Promise<boolean> => engine.validateLaunch(item, effect) });
    const resolveStageTeam = stages.team.bind(stages);
    const capacity = createCapacityAdmission({
      items: workItems, store, readSettings: readFactorySettings, log,
      async project(projectId) {
        const selected = await factoryRoot(adapter, { projectId });
        if (!selected.ok) throw new Error(selected.error.message);
        return { root: selected.root, workstreams: [] };
      },
    });
    const gates = createGateService({ items: workItems, state: factoryState, writer: factoryWriter, approvals, project: projects.project, clock, retryModels, runs: store });
    const recoverFactoryAudit = async () => {
      const replay = await factoryState.recoverAudit();
      if (!replay.ok && replay.error.code !== "state_unreadable") throw new Error(replay.error.message);
    };
    const engine = createEngine({
      uiRuns: store,
      decisions: { effects, decider, run: id => store.get(id), live: jev.live, log,
        askDecision: request => askDecision(request), record: receipt => decisionLog.record(receipt) },
      items: workItems, writer: factoryWriter, state: factoryState, routing, clock, capacity, resolveTeam: resolveStageTeam, quiet,
      ...projects,
      commandReconcile: commandJournalProof ? async ({ item, effect, invocationId }, lease) => {
        if (!item.projectId || effect.type === "start-stage") return null;
        const claim = { kind: "engine", itemId: item.id, effectId: effect.id, visit: effect.visit } as const;
        const handle = await commandResults.reconcileFlowReceipt(item.projectId, invocationId, claim, lease);
        return handle ? { kind: "command", handle } : null;
      } : undefined,
      commandAdmission: commandJournalProof ? async ({ item, effect, project }, lease, admission) => {
        if (!item.projectId || effect.type === "start-stage") return null;
        const claim = { kind: "engine", itemId: item.id, effectId: effect.id, visit: effect.visit } as const;
        const receipt = async () => {
          const handle = await commandResults.reconcileFlowReceipt(item.projectId!, admission.invocationId, claim, lease);
          return handle ? { kind: "command" as const, handle } : null;
        };
        try { await commandResults.verifiedExecutions(lease); }
        catch { return null; }
        if (admission.state === "reconcile") return receipt();
        if (admission.state === "fenced") {
          const handle = await receipt();
          if (handle) return handle;
        }
        if (automatedRecovery && admission.state === "fenced") return null;
        const path = item.flow?.workspacePath ?? item.workspacePath;
        const inline = effect.type === "run-command" && effect.source === "inline" ? effect : null;
        const commandId = inline ? `inline:${effect.id}` : effect.type === "run-command" ? effect.command : stageExitCommand(item.flow, project);
        if (!path || !commandId) return null;
        const cwd = await realpath(path);
        if (!(await stat(cwd)).isDirectory()) return null;
        const runId = effect.type === "evaluate-exit" ? effect.runId : currentVisit(item)?.runId;
        const context = { invocationId: admission.invocationId, projectId: item.projectId, commandId, ...(runId && { runId }),
          trigger: effect.type === "run-command" ? "block" as const : "exit" as const, actor: "conductor" as const,
          resultPolicy: inline ? "exit-only" as const : "configured" as const };
        try {
          await commandResults.prepareFlowDispatch(context, claim, cwd, lease, admission.state, inline !== null);
        } catch (error) {
          if (error instanceof CommandRefused && error.code === "already-running") return null;
          throw error;
        }
        const scope = { path: cwd, projectRoot: project.root, context };
        const input = inline ? { ...scope, oneOff: inline.line } : { ...scope, commandId, workstream: item.flow?.workstream ?? undefined };
        if (automatedRecovery && admission.state === "waiting") {
          const handoff = commandResults.recoveryHandoff(context, claim, lease, admission.persistFence, () => !cancelled);
          if (!handoff) return null;
          await commands.dispatchRecoverableFlow(input, handoff);
          return null;
        }
        const handle = await commands.startAdmittedFlow(input, {
          reserveTarget: target => commandResults.reserveTarget(context, target, lease),
          dispatch: () => commandResults.fenceFlowDispatch(context, claim, lease, admission.state === "fenced"
            ? { state: "fenced" } : { state: "waiting", persistFence: admission.persistFence }),
          authorized: () => !cancelled,
          accepted: handle => commandResults.acceptFlowReceipt(context, handle, lease),
        });
        return { kind: "command", handle };
      } : undefined,
    gateRecovery: {
        recover: async () => { await recoverFactoryAudit(); await gates.recover(); },
        rejectedBuild: (request) => gates.recoverRejectedBuild(request, async (item, project) => {
          const review = await decider.decide(item, project);
          if (review?.type !== "decision" || review.by !== "plan-check") {
            return { proof: null, detail: "The Plan check could not re-review the rejected Build grant." };
          }
          return { proof: review.answer === "yes" ? review.importedPlan ?? null : null, detail: review.detail };
        }),
      },
      start: async (request) => {
        const { item, effect, project } = request;
        if (effect.type === "start-stage") return stages.start(request);
        const path = item.flow?.workspacePath ?? item.workspacePath;
        const workstream = item.flow?.workstream ?? undefined;
        const commandId = effect.type === "run-command" ? effect.command : stageExitCommand(item.flow, project);
        if (!path || !commandId) throw new CommandRefused("unknown-command", commandId ?? "", "A project command and registered item worktree are required.");
        const scope = { path, projectRoot: project.root };
        if (!item.projectId) throw new CommandRefused("unknown-command", commandId, "Project unavailable.");
        const runId = effect.type === "evaluate-exit" ? effect.runId : currentVisit(item)?.runId;
        const handle = await commands.start(effect.type === "run-command" && effect.source === "inline"
          ? { ...scope, oneOff: effect.line } : { ...scope, commandId, workstream,
          claim: { kind: "engine", itemId: item.id, effectId: effect.id, visit: effect.visit }, context: {
            invocationId: randomUUID(), projectId: item.projectId, commandId, ...(runId && { runId }),
            trigger: effect.type === "run-command" ? "block" : "exit", actor: "conductor", resultPolicy: "configured",
          } });
        return { kind: "command", handle };
      },
      lookup: (request) => request.effect.type === "start-stage" ? stages.lookup(request) : Promise.resolve({ status: "indeterminate" }),
      replacement: { runs: store, busy: replacementBusy, closeLead: closeReplacedLead },
      observe: createStageObserver({ runs: store, commands, terminalAlive: (id) => adapter.terminalAlive(id),
        decide: (item, project) => decider.decide(item, project), pollChecks: (item) => pollPrChecks(prChecks, item) }),
    });
    if (stop) closers.push(engine.onTick("stop-cleanup", stop.recover));
    closers.push(engine.onTick("command-cleanup", recoverCommands));
    if (automatedRecovery && commandJournalProof) closers.push(engine.onTick("receiptless-command-recovery", async () => {
      await commandResults.observeRecoveryFinals(workItems, invocationId => {
        log(`Command recovery acknowledgment conflicts with the journal (${invocationId}); reservation retained for owner reconciliation.`);
      });
      for (const row of await commandResults.verifiedExecutions()) {
        if (!row.recoveryIdentity || row.phase !== "dispatching") continue;
        await commandResults.settleReceiptless(workItems, row.context.invocationId, async item => {
          const selected = item.projectId && await projects.project(item.projectId);
          if (!selected) return null;
          const config = await readFactorySettings(selected.root);
          return config.ok ? config.revision : null;
        }, engine.consumeRecovery);
      }
      for (const { context } of await commandResults.recoveryContradictions()) {
        log(`Authenticated command results conflict for ${context.commandId} (${context.invocationId}).`);
      }
    }));
    closers.push(registerGatePass(engine, { items: workItems, writer: factoryWriter, state: factoryState, project: projects.project, clock, log,
      reconcileQuiet: quiet.reconcile, runs: store },
      recoverFactoryAudit));
    const stallWatch = createStallWatch({
      dir: store.dir, items: workItems, runs: store, events: eventLog, state: factoryState, adapter, clock, log,
      readChat: (id) => lastAssistantMessage(adapter, id),
      async settings(projectId) {
        const selected = await factoryRoot(adapter, { projectId });
        const config = selected.ok ? await readFactorySettings(selected.root) : selected;
        return config.ok ? config.settings.stallWatch : null;
      },
    });
    closers.push(() => engine.stop());
    closers.push(engine.onTick("stall-watch", stallWatch));
    // A recovery failure (an unreadable approval store, for one) must not keep the plugin from loading: log it and let
    // the engine tick retry, which reports the same typed error until the cause is fixed.
    const recovering = (what: string) => (error: unknown) => log(`${PLUGIN_MESSAGE_PREFIX} ${what} failed at startup: ${error instanceof Error ? error.message : String(error)}`);
    await engine.recover().catch(recovering("Factory recovery"));
    const controls = await factoryState.readFactoryState();
    if (controls.ok) {
      for (const [projectId, { resume }] of Object.entries(controls.state.projects)) {
        if (!resume) continue;
        await engine.resume(projectId, resume.operationId, false).then(
          (result) => { if (!result.ok) throw new Error(result.error.message); }).catch(recovering(`Resume of ${projectId}`));
      }
      await recoverFactoryAudit().catch(recovering("Factory audit recovery"));
    }
    if (cancelled) throw cancelledError;
    const kickoff: ApprovalKickoffDeps = {
      approvals, item: (id) => workItems.get(id), refreshGate: changed, kickoffChanged: changed,
      admitStaffing: (run) => factoryStaffingAllowed(workItems, factoryState, run, clock()),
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
    };
    await approvals.recover(async (intent) => kickoffDisposition(await materializeApprovalKickoff(store, intent, kickoff)))
      .catch(recovering("Approval start recovery"));
    if (cancelled) throw cancelledError;

    const journal = new ApprovalJournal(namespace, root);
    const gateActions = createApprovalActions({ journal, gates, items: workItems, log });
    const itemActions = createApprovalOwnerActions({ journal, items: workItems, store, gates, engine, routing, events: eventLog, clock, log,
      limitedLead: retryModels.limitedLead,
      terminals: {
        alive: (id) => adapter.terminalAlive(id),
        close: (id) => isChatHandle(id) ? adapter.closeTerminal(id) : orca.host.call<void>("terminal.close", { terminalId: id }),
      },
    });
    await gateActions.recover().catch(recovering("Gate action recovery"));
    await itemActions.recover().catch(recovering("Owner action recovery"));
    const decisionLog = createDecisionLog({
      receipts: {
        pending: projectId => workItems.pendingDecisions(projectId),
        complete: (projectId, id) => workItems.completeDecision(projectId, id),
      },
      stateRoot: root, clock: Date.now, onChange: changed, items: workItems, store, writer: factoryWriter,
      transition: work => workItems.withFlowLock(work), runStore: store, audit: factoryWriter, log,
      async endRun(id, { operationId }) {
        const run = store.get(id);
        const marker = run?.decisionStop;
        if (!run || marker?.operationId !== operationId) throw new Error("Missing stop claim.");
        const { binding, targets, closed } = marker;
        const at = clock();
        const ended = await endRunByOwner(store, id, { reason: "jev-undone", operationId, at });
        if (ended.endReason !== "stopped" || ended.decisionStop?.phase !== "closed") throw new Error("Run closure was not confirmed.");
        const failures: string[] = [];
        const leadMatches = () => binding && sameStopLead(store.lead(binding.leadId), binding)
          && targets[0]?.id === binding.leadId && ownsDecisionTerminal(store, binding, targets[0]);
        if (binding && leadMatches()) await store.endStopLead(binding, at);
        else failures.push("Lead session ownership could not be verified.");
        for (const target of targets) {
          if (closed.includes(target.id)) continue;
          try {
            if (!stopCleanup || !binding || !leadMatches() || !ownsDecisionTerminal(store, binding, target)) {
              failures.push(`Terminal ${target.id}: no verified stop authority.`);
              continue;
            }
            const matches = (await adapter.listWorkspaces()).filter(row => row.id === binding.workspaceId);
            if (matches.length !== 1 || matches[0].hostId !== "local" || matches[0].path !== binding.worktreePath
              || matches[0].projectId !== binding.projectId) throw new Error("Workspace changed.");
            const state = await stopCleanup.probe(target, binding);
            if (!leadMatches() || !ownsDecisionTerminal(store, binding, target)) throw new Error("Terminal reassigned.");
            const receipt = state === "live" ? await stopCleanup.interrupt(target, binding) : state;
            if (receipt !== "closed" && receipt !== "gone") throw new Error("Unconfirmed stop.");
            await store.mutate(id, current => current.decisionStop?.operationId === operationId
              ? { ...current, decisionStop: { ...current.decisionStop, closed: [...current.decisionStop.closed, target.id] } } : current,
            { trace: false });
          } catch { failures.push(`Terminal ${target.id} could not be verified closed.`); }
        }
        return { confirmed: true, workspaceId: run.workspaceId, worktreePath: binding?.worktreePath ?? null, failures };
      },
      reopenAtPoint: effects.reopenAtPoint,
      ...decisionPorts,
      projects: async () => (await localFactoryProjects(orca)).map(({ projectId }) => projectId),
      async readSettings(projectId, point) {
        const settings = await decisionSettings(projectId);
        if (!settings) return;
        const { jev } = settings;
        return { enabled: !!jev?.enabled, model: jev?.model ?? "", threshold: point && resolvePoint(point, settings).threshold };
      },
      async events(projectId, since) {
        const events: FactoryEvent[] = [];
        let before: string | undefined;
        do {
          const page = await eventLog.list({ scope: { projectId }, kind: ["you", "conductor"], since, before, limit: 200 });
          events.push(...page.events.filter(e => e.action === "gate-approved" || e.action === "shipped"));
          before = page.nextBefore ?? undefined;
        } while (before);
        return events;
      },
    });
    const askDecision = createAskDecision({
      model: jev.model, resolvePoint, status: jev.status, settings: decisionSettings,
      now: Date.now, byDecisionId: decisionLog.byDecisionId, log,
    });
    const approvalReads = createApprovalReads({ adapter, store, workItems, eventLog, routing }, { project: projects.project, clock,
      last: gateActions.last, retryModels, adviceFor: decisionLog.adviceFor, uiCheckCards: async id => approvalQueue.ui?.uiCheckCards(id) ?? [] });
    const approvalQueue: ApprovalQueueRegistry = { reads: approvalReads, gates: gateActions, items: itemActions, journal, writer: factoryWriter, leads: () => store.leads(), clock };
    if (cancelled) throw cancelledError;

    const returnToFactory = createReturnToFactory({
      items: workItems, writer: factoryWriter, clock, project: projects.project, capacity, resolveTeam: resolveStageTeam, log,
    });
    const factoryActions: Pick<FactoryOwnerActions, "resume" | "returnToFactory"> = {
      returnToFactory: { panelOnly: true, execute: async ({ itemId, seq }, { projectId }) => {
        const result = await returnToFactory({ itemId, seq, projectId });
        if (!result.ok) {
          const message = {
            gone: "This item is no longer taken over.",
            "not-taken-over": "This item is no longer taken over.",
            stale: "This changed after you looked. Review it again.",
            "workstream-busy": "Another item is ahead in this workstream. Return this one when the workstream is free.",
            "cleanup-pending": "Take over has not finished closing the old run. Try again after cleanup finishes.",
            "flow-unavailable": "Could not read the item's workstream. Try again after checking its factory settings.",
          }[result.reason];
          throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", message);
        }
        void engine.tick().catch((error) => log(`Factory return dispatch: ${String(error)}`));
        return { lands: result.lands };
      } },
      resume: { execute: async (_, { projectId, operationId, principal, reviewed }) => {
        await recoverFactoryAudit();
        const current = await factoryState.isPaused(projectId);
        if (!current.ok) throw new ApprovalError("APPROVAL_UNREADABLE", current.error.message);
        if (!current.paused && !reviewed) return { projectId, changed: false };
        const result = await engine.resume(projectId, operationId, true, principal.via, reviewed?.guard);
        if (!result.ok) throw new ApprovalError("APPROVAL_UNREADABLE", result.error.message);
        if (result.changed) void resumeFactoryStaffing(projectId);
        return { projectId, changed: result.changed };
      } },
    };
    const intakeStore = new IntakeStore(namespace, { stateRoot: root, log, waitMs: SHARED_SAVE_WAIT_MS });
    const workstreamEdits = createBoardWorkstreamEditApi(adapter, workItems, {
      items: workItems, deletes: workstreamDeletes, events: eventLog, namespace, stateRoot: root, clock,
      reconcile: (projectId, save, scope) => reconcileFlows(projectId, save, {
        items: workItems, state: factoryState, clock,
        load: async () => {
          const loaded = await projects.project(projectId);
          if (loaded?.root !== scope.root) throw new Error("The confirmed project is no longer available.");
          return loaded;
        },
      }, scope),
    });
    const notifier = createNotifier({
      adapter, eventLog, store: workItems, stateDir: store.dir, now: () => new Date(), log,
      github: ({ repository, cwd }) => createGithubClient({ repository, cwd }),
      projectPath: async (projectId) => {
        const selected = await factoryRoot(adapter, { projectId });
        return selected.ok ? selected.root : undefined;
      },
      readSettings: async (projectId) => {
        const selected = await factoryRoot(adapter, { projectId });
        if (!selected.ok) return undefined;
        const result = await readFactorySettings(selected.root);
        return result.ok ? result.settings : undefined;
      },
      quietNow: (projectId, now) => quietNow({
        quietHours: async (id) => {
          const selected = await factoryRoot(adapter, { projectId: id });
          return selected.ok ? quiet.read(id, selected.root) : defaultFactorySettings().quietHours;
        },
      }, projectId, now),
    });
    closers.push(() => { notifier.stop(); return notifier.settle(); });
    const reportNotifyError = (error: unknown) => log(`Factory notifications: ${error instanceof Error ? error.message : String(error)}`);
    await notifier.drain().catch(reportNotifyError);
    if (cancelled) throw cancelledError;
    const digester = createDigester({
      sections: [jevDigestSection(decisionLog)],
      stateDir: store.dir, notifier, eventLog, store: workItems, now: () => new Date(),
      async projects() {
        const projects = await localFactoryProjects(orca);
        const defaultDigest = defaultFactorySettings().digest;
        return Promise.all(projects.map(async ({ projectId, projectName, projectPath }) => {
          const settings = await readFactorySettings(projectPath);
          return { projectId, name: projectName, digest: settings.ok ? settings.settings.digest : defaultDigest };
        }));
      },
      approvalCards: (items) => approvalReads.activityCards({ allProjects: true }, items),
    });
    writeCurrent(home, { socket: ownSocket, pluginRoot, node: process.execPath, pid: process.pid }, log);
    const attached = await attachWorker(orca, adapter, store, workItems, eventLog, factoryWriter, root, kickoff, changed, ownSocket, intakeStore, factoryState, routing, engine, factoryActions, approvalQueue, scheduledIntake, projectProblems, () => {
      if (cancelled) throw cancelledError;
    }, roleCommands, { commandResults, manualCommands, storage, commandJournalAvailable: !!commandJournalProof, runCommandProof: commandJournalProof ? runCommandProof : undefined }, stop, workstreamEdits,
    { models, choices, setLimit: (lookup) => { currentLimit = lookup; } }, skillsScan, resolveStageTeam, digester, jev, decisionLog,
    { askDecision, effects, record: receipt => decisionLog.record(receipt) }, intakePorts);
    closers.push(attached.stop);
    if (cancelled) throw cancelledError;
    jev.start();
    const advice = createCardAdvice({ items: workItems, project: projects.project, retryModels, clock, askDecision,
      record: receipt => decisionLog.record(receipt), live: jev.live, log });
    const onItemsChanged = workItems.onChange;
    workItems.onChange = () => { onItemsChanged?.(); advice.schedule(); };
    closers.push(advice.dispose, engine.onTick("card-advice", async () => advice.schedule()));
    const previousEventChange = eventLog.onChange;
    eventLog.onChange = (event) => {
      previousEventChange?.(event);
      void notifier.onEvents().catch(reportNotifyError);
    };
    closers.push(engine.onTick("notify", () => notifier.drain().catch(reportNotifyError)));
    const digestTick = () => digester.tick().catch((error: unknown) => {
      log(`Factory digest: ${error instanceof Error ? error.message : String(error)}`);
    });
    const notifyTimer = setInterval(() => { void digestTick(); }, 60_000);
    closers.push(() => clearInterval(notifyTimer));
    await digestTick();
    if (cancelled) throw cancelledError;

    // Agents launched by an earlier installed Conductor version retain that version's endpoint.
    const bridges = new Set(otherVersions(pluginRoot).map((version) => socketPath(version, process.platform, home)));
    bridges.delete(ownSocket);
    for (const path of bridges) {
      const problem = privateSocketFolder(path);
      if (problem) {
        log(`agent-team socket: not served at ${path}: ${problem}`);
        continue;
      }
      closers.push(listenWhenFree(createShim(path, ready, () => cancelled), path, log));
    }
    log(`${PLUGIN_MESSAGE_PREFIX} ready: socket ${ownSocket}, data ${namespace}, cli ${adapter.cliPath ?? "missing"}`);
    resolveReady(attached.serve);
    // Launches can use the attached socket; activation still owns the initial recovery tick.
    await engine.tick().catch(recovering("Factory recovery"));
    if (cancelled) throw cancelledError;
    // Thousands of old audit files would use up Orca's 10 s activation limit, so they are read once the plugin is up.
    void approvals.settleAudits().catch(recovering("Approval audit delivery"));
    void skillsScan.scan().catch((error) => { if (!cancelled) recovering("Skills scan")(error); });
  } catch (error) {
    deactivateHandlers.delete(close);
    await close();
    throw error;
  }
}

// The 30s engine and 60s intake timers share a namespace. Queue one project at a
// time so an engine tick can run between projects, and coalesce overdue ticks.
export function startFactorySweeps(tick: () => Promise<void>, intake: IntakeSweep,
  listProjects: Parameters<IntakeSweep["startScheduled"]>[0], log: (message: string) => void): () => Promise<void> {
  let tail = Promise.resolve();
  let ticking = false;
  let stopped = false;
  const schedule = (run: () => Promise<void>) => {
    const result = tail.then(() => stopped ? undefined : run());
    tail = result.catch(() => {});
    return result;
  };
  const stopSweep = startSweep(async () => {
    if (ticking) return;
    ticking = true;
    try { await schedule(tick); } finally { ticking = false; }
  });
  const stopIntake = intake.startScheduled(listProjects, log, schedule);
  return async () => {
    stopped = true;
    await Promise.all([stopIntake(), stopSweep()]);
    await tail;
  };
}

export function registerGatePass(engine: { onTick(name: string, handler: () => Promise<void>): () => void }, deps: GatePassDeps,
  recoverAudit?: () => Promise<void>) {
  return engine.onTick("factory-gates", async () => {
    await recoverAudit?.();
    await gatePass(deps);
  });
}

export function engineProjects(adapter: Pick<OrcaAdapter, "orca" | "listWorkspaces" | "focusedWorkspace">,
  items: WorkItems, state: FactoryState, clock: () => string, problems?: Pick<ProjectProblems, "set" | "clear">): Pick<EngineDeps, "project" | "prepareReconcile"> {
  const cache = new Map<string, Map<string, ValidFlowEntry>>();
  async function prepare(projectId: string) {
    const selected = await factoryRoot(adapter, { projectId });
    if (!selected.ok) {
      problems?.set(projectId, "root-missing", selected.error.message, clock());
      return null;
    }
    const { root } = selected;
    const presets = await readPresets(adapter.orca);
    const reload = async (): Promise<EngineProject | null> => {
      const config = await readFactorySettings(root);
      if (!config.ok) {
        problems?.set(projectId, "settings-unreadable", config.error.message, clock());
        return null;
      }
      const rows = await listWorkstreamFlows(selected, async (name) => !!await resolvePlanTeam(root, name, presets));
      if (!rows.ok) {
        problems?.set(projectId, "flows-unreadable", rows.error.message, clock());
        return null;
      }
      problems?.clear(projectId);
      const retained = cache.get(projectId);
      return { root, settings: config.settings, reload,
        ...(retained && { retainedFlows: Object.fromEntries(retained) }),
        flows: Object.fromEntries([
          ...rows.bad.map(({ id, message }) => [id, { error: message }]),
          ...rows.flows.map(({ id, flow, problems }) => [id, { flow, problems }]),
        ]) };
    };
    return reload;
  }
  return {
    project: async (projectId) => await (await prepare(projectId))?.() ?? null,
    prepareReconcile: async (projectId) => {
      const reload = await prepare(projectId);
      if (!reload) return null;
      return async (save) => {
        const selected = await reload();
        if (!selected) return null;
        const { flows: retainedFlows } = await reconcileFlows(projectId, save, { items, clock, state, cache, load: async () => selected });
        return { ...selected, retainedFlows };
      };
    },
  };
}

/** Empty runs means a global refresh; a later run-specific change cannot narrow that batch. */
export function publishRunChanges(
  store: Pick<Store, "onChange">, items: Pick<WorkItems, "onChange">, publish: (runs: string[]) => void,
  observeRun: (id: string) => void,
) {
  const changed = new Set<string>();
  let global = false;
  let pending: ReturnType<typeof setTimeout> | null = null;
  const schedule = (runId?: string | null) => {
    if (!runId) {
      global = true;
      changed.clear();
    } else if (!global) changed.add(runId);
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      const runs = [...changed];
      changed.clear();
      global = false;
      publish(runs);
    }, 400);
  };
  items.onChange = schedule;
  store.onChange = (runId) => {
    schedule(runId);
    if (runId) observeRun(runId);
  };
  return { schedule, stop: () => clearTimeout(pending ?? undefined) };
}

type IntakeHostProject = { id: string; path?: string | null; name?: string; hidden?: boolean; hostId: string };

async function localFactoryProjects(orca: OrcaWorker) {
  return (await factoryProjectRows(orca)).flatMap(({ id, path, name, hostId, hidden }) =>
    hostId === "local" && !hidden && path && isAbsolute(path)
      ? [{ projectId: id, projectPath: path, projectName: name || baseName(path) }] : []);
}

async function factoryProjectRows(orca: OrcaWorker) {
  return (await orca.host.call<{ projects?: IntakeHostProject[] }>("project.list", {}))?.projects ?? [];
}

async function lastAssistantMessage(adapter: OrcaAdapter, id: string): Promise<string | null> {
  const messages = await orcaConversation((args, timeoutMs) => adapter.runCli(args, timeoutMs), chatSessionId(id));
  if (!messages) throw new Error("Orca could not read the conversation.");
  return messages.findLast(({ role }) => role === "assistant")?.text ?? null;
}

export async function archiveFactoryRuns(store: Store, items: WorkItems, now: string): Promise<void> {
  const openItems = new Set<string>();
  for (const { id, status } of await items.all()) if (status !== "shipped" && status !== "ended") openItems.add(id);
  await store.archiveEnded(now, (run) => !!run.itemId && openItems.has(run.itemId));
}

async function attachWorker(orca: OrcaWorker, adapter: OrcaAdapter, store: Store, workItems: WorkItems, eventLog: EventLog,
  factoryWriter: FactoryWriter, stateRoot: string, kickoff: ApprovalKickoffDeps, postChanged: () => void, ownSocket: string, intakeStore: IntakeStore, factoryState: FactoryState,
  routing: RoutingService, engine: Pick<ReturnType<typeof createEngine>, "tick" | "observeItem" | "onTick" | "handle" | "attachUi" | "replayUiHandoff">,
  factoryActions: Pick<FactoryOwnerActions, "resume" | "returnToFactory">, approvalQueue: ApprovalQueueRegistry, scheduledIntake: boolean, projectProblems: ProjectProblems,
  checkActive: () => void, commands: CommandRunner,
  { commandResults, manualCommands, storage, runCommandProof, commandJournalAvailable }: { commandResults: CommandResults; manualCommands: ManualCommands;
    storage: ReturnType<typeof commandStorage>; runCommandProof?: ActivateOptions["runCommandProof"]; commandJournalAvailable: boolean },
  stop: BoardOwner | undefined, workstreamEdits: ReturnType<typeof createBoardWorkstreamEditApi>,
  modelPorts: { models: OrcaModels; choices(agent: string): Promise<Awaited<ReturnType<typeof modelChoices>>["models"]>; setLimit(lookup: LimitLookup): void },
  skillsScan: NonNullable<ApiDeps["skillsScan"]>, resolveStageTeam: ResolveStageTeam, digester: DigestService,
  jev: ReturnType<typeof createJev>, decisionLog: DecisionActions, decisions: RunDecisions, intakePorts?: ActivateOptions["intakePorts"]) {
  const { approvals } = kickoff;
  const projectRows = () => factoryProjectRows(orca);
  const listProjects = () => localFactoryProjects(orca);
  type IntakeProject = Awaited<ReturnType<typeof listProjects>>[number];
  const recoveredProjects = new Set<string>();
  const recoveringProjects = new Map<string, Promise<void>>();
  const recoverProject = (project: IntakeProject): Promise<void> => {
    const { projectId } = project;
    if (recoveredProjects.has(projectId)) return Promise.resolve();
    const existing = recoveringProjects.get(projectId);
    if (existing) return existing;
    const recovery = (async () => {
      checkActive();
      const context = await intake.contextFor(project);
      if (context.hold.held) return;
      const local = await intake.inspect(context, { discover: false });
      for (const request of local.requestAudits) {
        if ((await intake.contextFor(project)).hold.held) return;
        checkActive();
        await intake.auditRequest(request);
      }
      for (const audit of local.sendAudits) {
        if ((await intake.contextFor(project)).hold.held) return;
        checkActive();
        await intake.auditSend(audit);
      }
      checkActive();
      recoveredProjects.add(projectId);
    })().catch((error: unknown) => {
      checkActive();
      if (error instanceof IntakeStoreError) throw error;
      throw new IntakeStoreError("intake-recovery-failed", `Intake recovery for ${projectId}: ${String(error)}`, { cause: error });
    }).finally(() => { recoveringProjects.delete(projectId); });
    recoveringProjects.set(projectId, recovery);
    return recovery;
  };
  const recoverAtStartup = async () => {
    for (const project of await listProjects()) {
      checkActive();
      try {
        await recoverProject(project);
      } catch (error) {
        checkActive();
        orca.log(`intake recovery for ${project.projectId}: ${String(error)}`);
      }
    }
  };
  const intake = new IntakeService({
    ...intakePorts, store: intakeStore, writer: factoryWriter, items: workItems,
    startHold: (projectId, now, settings) => startHold({ state: factoryState, quietHours: settings.quietHours }, projectId, now),
    listProjects, recoverProject,
    resolveProject: async (selector) => {
      const project = await factoryRoot(adapter, selector);
      if (!project.ok) throw new IntakeStoreError(project.error.code, project.error.message);
      const row = (await projectRows()).find(({ id }) => id === project.projectId);
      return { projectId: project.projectId, projectPath: project.root, projectName: row?.name || baseName(project.root) };
    },
    validateTarget: hasRoutingTarget,
    stageName: async ({ projectId, projectPath }, workstream, stage) => {
      const flows = await listWorkstreamFlows({ ok: true, projectId, root: projectPath },
        async (name) => !!await resolveNamedTeam(orca, projectPath, name, ""));
      return flows.ok ? flows.flows.find(({ id }) => id === workstream)?.flow.blocks.find(({ id }) => id === stage)?.title ?? null : null;
    },
  });
  const receipt = scheduledIntake && typeof routing.routeIntake === "function" ? intakeRoutingReceipt(routing) : undefined;
  const intakeSweep = new IntakeSweep({ intake, items: workItems, writer: factoryWriter, receipt, beforeRoute: routing.beforeRoute });
  const intakeApi: IntakeApi = {
    intakeStatus: (input) => intake.status(input),
    intakeAdd: (input) => intake.add(input),
    intakeResume: (input) => intake.resume(input),
    intakeAbandon: (input) => intake.abandon(input),
    intakeAddOutcome: (input) => intake.addOutcome(input),
    intakeIssues: (input = {}) => intake.issues(input),
    intakeSend: (input) => intake.send(input),
    intakeSendOutcome: (input) => intake.sendOutcome(input),
    intakePending: (input) => intake.pending(input),
    intakeSweep: (input) => intakeSweep.run(input),
    factoryPending: (input) => intake.factoryPending(input),
    intakeAutomations: async ({ create, ...input } = {}) => {
      if (create !== undefined && typeof create !== "boolean") throw new IntakeStoreError("invalid-input", "create must be a boolean.");
      const { project, settings } = create ? await intake.actionContext(input) : await intake.context(input);
      const { repository, label } = settings.intake.github;
      return ensureAutomations({
        executable: join(pluginRoot, "bin", "orca-conductor"), project: project.projectId, repository, label,
        sweepMinutes: sweepIntervalMinutes(settings), runner: "Conductor command",
      }, {
        create,
        port: {
          ...unverifiedAutomationPort,
          list: async (specs) => {
            const result = await adapter.runCli<{ automations?: { name?: unknown; projectId?: unknown }[] }>(["automations", "list"], 15_000);
            if (!Array.isArray(result?.automations) || !result.automations.every((row) =>
              row && typeof row.name === "string" && typeof row.projectId === "string")) {
              return { kind: "error", message: "The Orca automation list did not report project-scoped rows." };
            }
            return { kind: "supported", value: specs.flatMap(({ name }) => result.automations!.some((row) =>
              row.name === name && row.projectId === project.projectId) ? [name] : []) };
          },
        },
      });
    },
  };
  // Replay durable request and Send evidence before registering intake entry points.
  await recoverAtStartup().catch((error: unknown) => {
    checkActive();
    orca.log(`intake recovery: ${String(error)}`);
  });
  checkActive();
  const problems: string[] = [];
  if (!adapter.cliPath) problems.push("The orca CLI was not found (it is neither beside Orca nor named by ORCA_CLI_COMMAND, ORCA_CLI_BIN_DIR or PATH), so members can't be started or messaged in the background.");

  const settings = async (): Promise<AppState["settings"]> => {
    const read: Record<string, unknown> = (await orca.host.call<{ settings: Record<string, unknown> }>("settings.get", {}).catch(() => ({ settings: {} as Record<string, unknown> }))).settings;
    return { directive: read.nativeDirective !== false, defaultTeam: typeof read.defaultTeam === "string" ? read.defaultTeam : "" };
  };

  // ----- Panels: one request handler per API method; changes are pushed so panels refresh.
  const overviewHistory = createOverviewHistory(eventLog);
  const retention = createRetention({
    store, workItems, eventLog,
    projects: { factoryRoot: (selector) => factoryRoot(adapter, selector), readFactorySettings },
    clock: () => new Date().toISOString(), log: (message) => orca.log(message), stateDir: store.dir, stateRoot,
  });
  const limitSessionOf = (id: string): LimitSession | undefined => {
    const member = store.member(id);
    const lead = store.lead(member ? member.leadTerminalId : id);
    if (!member && lead?.endedAt) return undefined;
    const runtime = member ?? lead?.runtime ?? lead?.team.lead;
    const agent = LIMIT_AGENTS.find((name) => name === runtime?.agent);
    if (!runtime || !agent) return undefined;
    const recordedRunId = member?.dispatchedFor ?? member?.launchedFor?.runId;
    const run = member ? store.memberRun(id) ?? (recordedRunId ? store.get(recordedRunId) : undefined) : store.leadRun(id, true);
    return {
      agent, model: runtime.model ?? undefined, role: member ? "member" : "lead", memberRole: member?.role,
      surface: member?.surface ?? (isChatHandle(id) ? "chat" : "terminal"), createdAt: member?.createdAt ?? lead?.createdAt,
      projectId: run?.projectId ?? lead?.projectId, runId: run?.id, workspaceId: run?.workspaceId ?? lead?.workspaceId, itemId: run?.itemId,
    };
  };
  const limitSettingsErrors = new Map<string, number>();
  const limits = createLimits({
    dir: stateRoot, now: () => new Date(), sessionOf: limitSessionOf,
    readScreen: (id) => adapter.readScreen(id),
    async readConversation(id) {
      return (await lastAssistantMessage(adapter, id))?.split(/\r?\n/) ?? [];
    },
    alive: (id) => adapter.terminalAlive(id),
    endedByWorker(id) {
      const session = store.member(id);
      const runId = session?.launchedFor?.runId;
      const run = runId ? store.get(runId) : store.memberRun(id);
      const member = run?.members.find(({ agentId }) => agentId === id);
      return !run || run.status !== "active" || !!run.stop || !member || !!member.retired || !!member.closedAt;
    },
    async ownerSettings(id) {
      const projectId = limitSessionOf(id)?.projectId;
      if (!projectId) return undefined;
      const selected = await factoryRoot(adapter, { projectId });
      if (!selected.ok && selected.error.code !== "host_failed") return undefined;
      const config = selected.ok ? await readFactorySettings(selected.root) : selected;
      if (config.ok) return config.settings;
      const root = selected.ok ? selected.root : projectId;
      const now = Date.now();
      if (now - (limitSettingsErrors.get(root) ?? -Infinity) >= 60_000) {
        limitSettingsErrors.set(root, now);
        orca.log(`limits: settings read ${root}: ${config.error.message}`);
      }
      return undefined;
    },
    appendEvent: (input, at) => eventLog.append(input, at),
    log: (message) => orca.log(message),
  });
  modelPorts.setLimit(limits.isLimited);
  async function limitSettings(projectId: string | null | undefined, path: string | undefined): Promise<LimitSettings> {
    if (!projectId && !path) return { ok: true, settings: defaultFactorySettings() };
    const selected = await factoryRoot(adapter, projectId ? { projectId } : { workspacePath: path });
    if (!selected.ok) return !projectId && selected.error.code === "no_project"
      ? { ok: true, settings: defaultFactorySettings() } : { ok: false, message: selected.error.message };
    const config = await readFactorySettings(selected.root);
    return config.ok ? { ok: true, settings: config.settings } : { ok: false, message: `${config.error.path}: ${config.error.message}` };
  }
  const uiSettings = async (projectId: string) => {
    const project = await factoryRoot(adapter, { projectId });
    if (!project.ok) throw new Error(project.error.message);
    const config = await readFactorySettings(project.root);
    if (!config.ok) throw new Error(config.error.message);
    return { root: project.root, settings: config.settings };
  };
  const evidence = createEvidenceStore({ root: store.dir, clock: () => new Date(), log: message => orca.log(message) });
  store.removeEvidence = evidence.removeRun;
  const sweeper = createEvidenceSweeper({ store, evidence, stateRoot, eventLog: factoryWriter, log: message => orca.log(message),
    clock: () => new Date().toISOString(), project: async selector => {
      const resolved = await factoryRoot(adapter, selector);
      if (!resolved.ok) throw new Error(resolved.error.message);
      return resolved;
    }, period: async root => {
      const result = await readFactorySettings(root);
      if (!result.ok) throw new Error(result.error.message);
      return result.settings.archive.evidence;
    } });
  retention.registerSweeper(sweeper);
  await sweeper.recover();
  const uiApp = createAppUnderTest({
    commandRunner: commands, journal: commandResults, eventLog: factoryWriter, store, clock: Date.now, probe: probeApp,
    log: message => orca.log(message), resume: advance,
    async settings(projectId) {
      const { root, settings } = await uiSettings(projectId);
      return { root, app: resolveM6Settings(settings).uitest.app };
    },
    async closed(run) {
      if (!run.itemId) return false;
      const item = await workItems.get(run.itemId);
      if (!item || item.projectId !== run.projectId) throw new Error("UI stage identity unavailable.");
      const visit = currentVisit(item);
      return item.status === "ended" || item.status === "shipped" || !!(visit?.runId && visit.runId !== run.id)
        || !!run.factoryVisit && (visit?.at !== run.factoryVisit.visitAt || visit.stage !== run.factoryVisit.blockId);
    },
  });
  const roleDecisions = createRoleDecisions({ ...decisions, store, settings: uiSettings, live: jev.live, now: Date.now,
    advance, log: message => orca.log(message) });
  store.stuckDecision = createStuckDecision({ ...decisions, store, items: workItems, settings: uiSettings, live: jev.live, now: Date.now });
  const uiChecks = createUiCheck({ store, workItems, evidence, app: uiApp, eventLog: factoryWriter, clock: Date.now, advance,
    decisions: createUiCheckDecision({ ...decisions, store }), handoff: engine.replayUiHandoff,
    commandRunner: commands, journal: commandResults, settings: uiSettings, log: message => orca.log(message) });
  engine.attachUi(uiChecks);
  decisionLog.attachUi(uiChecks);
  const recoverDecisions = () => decisionLog.resume().catch(() => orca.log("Decision recovery pending; check project state."));
  await recoverDecisions();
  const stopDecisions = engine.onTick("decision-recovery", recoverDecisions);
  approvalQueue.ui = { panelOnly: true, uiCheckCards: uiChecks.uiCheckCards, resolveUiCheck: uiChecks.resolveUiCheck };
  initCollaboration(adapter, store, (lead) => teamOfLead(orca, lead), join(pluginRoot, "bin", "agent-team"), kickoff, commands, {
    settings(run) {
      const lead = store.lead(run.leadAgentId);
      return limitSettings(run.projectId ?? lead?.projectId, lead?.path);
    },
    leadSettings: (lead) => limitSettings(lead.projectId, lead.path),
    leadLimited: (id, input) => engine.handle(id, input),
    isLimited: limits.isLimited,
    choices: modelPorts.choices,
    appendEvent: (input, at) => eventLog.append(linkSwapEvent(store, input), at),
  }, skillsScan.snapshot, uiApp, evidence);
  const limitDecisions = new Map<string, Promise<void>>();
  const stopLimitListener = limits.onLimitHit((hit) => {
    if (hit.role === "member" && !hit.runId) return;
    const job = (limitDecisions.get(hit.sessionId) ?? Promise.resolve())
      .then(() => onMemberLimit(hit.runId, hit))
      .catch((error) => orca.log(`limits: ${hit.role} decision: ${String(error)}`))
      .finally(() => { if (limitDecisions.get(hit.sessionId) === job) limitDecisions.delete(hit.sessionId); });
    limitDecisions.set(hit.sessionId, job);
    return job;
  });
  const stopLimitTick = engine.onTick("member-limits", reconcileMemberLimits);
  const runCommands = createRunCommands({ adapter, store, items: workItems, results: commandResults, runner: commands, writer: factoryWriter, changed: postChanged,
    discovery: runCommandProof?.discovery,
    review: runCommandProof && { trusted: () => runCommandProof.trusted() && adapter.trustedCommandOwner(),
      generation: () => runCommandProof.generation(), enqueue: snapshot => commandRuns.enqueueRun(snapshot) } });
  const stopRunCommandsTick = commandJournalAvailable ? engine.onTick("run-command-recovery", () => runCommands.recover()) : () => {};
  const api = createApi({
    adapter, store, workItems, eventLog, overviewHistory, factoryWriter, stateRoot, factoryState, approvals, routing, intake: intakeApi, settings, limits, models: modelPorts.models, skillsScan, runCommands,
    approvalReads: approvalQueue.reads, resolveStageTeam, decisionLog,
    jev, retention, evidence, commandResults, onCommandTrustLost: (): void => commandRuns.invalidate(),
    intakeSweepRunning: (projectId) => intakeSweep.isRunning(projectId),
    sweepStates: () => intakeStore.sweepStates(),
    problems: () => problems, projectProblems,
    authorizeFactoryWrite: async ({ action }, context) => action !== "saveFlow" && action !== "saveFactorySettings" && fromPanel(context),
    workstreamReviewAvailable: true,
  });
  const fromBoard = (caller: unknown) => !!caller && typeof caller === "object" && "surface" in caller && caller.surface === "editor"
    && "contributionId" in caller && caller.contributionId === "factory-board";
  const workstreamDrafts = registerWorkstreamDrafts(adapter, fromBoard);
  // Only the review protocol is registered; the raw writers have no panel or socket entry point.
  const workstreamReviews = registerWorkstreamReview(orca.panels, fromBoard, async (command, panel) => {
    const { projectId, baseDigest, id, kind } = command;
    const op = kind === "save" ? { kind, id, flow: command.flow } : { kind, id };
    const impact = await workstreamEdits.inspectWorkstream({ projectId, baseDigest, op });
    if (!impact.ok) {
      if ("error" in impact) throw new Error(impact.error.message);
      if ("message" in impact) throw new Error(impact.message);
      if ("problems" in impact && impact.problems) throw new Error(impact.problems.map(({ text }) => text).join(" "));
      throw new Error("The saved workstream changed. Reopen the draft to check its impact.");
    }
    if (impact.token !== command.expect) throw new Error("The affected items changed. Review the new list before confirming.");
    const { root, name, items, rules, crossLinks, token, draft } = impact;
    await workstreamDrafts.assertProposalOwner(projectId, root, panel);
    return { command: command.kind === "save" && draft ? { ...command, flow: draft } : command,
      root, name, file: `.conductor/workstreams/${id}.flow.json`, impact: { items, rules, crossLinks, token } };
  }, async ({ command, root }) => {
    const project = await api.factorySettings({});
    return project.ok && !project.stateError && project.projectId === command.projectId && project.root === root && !await api.panelScope({});
  }, async ({ command }, review) => {
    const { kind: _kind, ...input } = command;
    const result = command.kind === "save"
      ? await workstreamEdits.saveWorkstream({ ...input, flow: command.flow }, review)
      : await workstreamEdits.deleteWorkstream({ ...input, baseDigest: command.baseDigest }, review);
    if (result.ok) postChanged();
    return toJson(result);
  });
  const reserved = new Set<string>();
  const commandRuns = registerCommandRuns(adapter, commandResults, manualCommands, storage, reserved, fromBoard,
    () => api.panelScope({}), postChanged);
  const settingsReviews = registerSettingsReview(orca.panels, fromBoard, async (command) => {
    const project = await factoryRoot(adapter, { projectId: command.projectId });
    if (!project.ok) throw new Error(project.error.message);
    const current = await readFactorySettings(project.root);
    if (!current.ok) throw new Error(current.error.message);
    if (current.revision !== command.revision) throw new Error("Factory settings changed. Read the latest revision and retry.");
    const changes = await reviewFactorySettings(current.settings, command, jev.withModelSelection);
    await checkTesterChange(project.root, command);
    const row = (await projectRows()).find(({ id }) => id === project.projectId);
    return { command, projectId: project.projectId, projectName: row?.name || baseName(project.root), root: project.root, file: ".conductor/factory.json", changes };
  }, async ({ command, root }) => {
    const project = await api.factorySettings({});
    return project.ok && !project.stateError && project.projectId === command.projectId && project.root === root && !await api.panelScope({});
  }, async ({ command, root }, recheck) => {
    const saved = await protectEvidenceSave(stateRoot, root, command.patches, () => updateFactorySettings(root, (current) => {
      const result = validateSettingsPatches(current, command.patches);
      return result.ok ? result.settings : "invalid_settings";
    }, { expectedRevision: command.revision, recheck: async () => {
      await checkTesterChange(root, command);
      await recheck();
    }, audit: storage.audit(command.projectId), withJevModelSelection: jev.withModelSelection }));
    if (saved.ok) {
      jev.settingsChanged();
      postChanged();
    }
    return toJson(saved);
  }, commandReviews(adapter, commandResults, storage, reserved, async id => (await projectRows()).find(row => row.id === id)?.name, postChanged, jev));
  const jevSettingsInput = z.strictObject({
    projectId: z.string().min(1),
    patches: z.array(z.union([
      z.strictObject({ path: z.tuple([z.literal("jev"), z.literal("model")]), value: z.string() }),
      z.strictObject({ path: z.tuple([z.literal("jev"), z.literal("enabled")]), value: z.boolean() }),
    ])).min(1).max(2),
  });
  const jevSaveSettings = orca.panels.handle("api.jevSaveSettings", async (input, context) => {
    if (!fromPanel(context) || context.signal?.aborted) {
      return toJson({ ok: false, error: { code: "unauthorized", message: "Open the Conductor sidebar to save Jev settings." } });
    }
    const parsed = jevSettingsInput.safeParse(input);
    if (!parsed.success) {
      return toJson({ ok: false, error: { code: "invalid", message: "The Jev settings changes are invalid." } });
    }
    const project = await factoryRoot(adapter, { projectId: parsed.data.projectId });
    if (!project.ok) return toJson({ ok: false, error: project.error });
    const current = await readFactorySettings(project.root);
    if (!current.ok) return toJson({ ok: false, error: current.error });
    const command = { projectId: project.projectId, revision: current.revision, patches: parsed.data.patches };
    try {
      await reviewFactorySettings(current.settings, command, jev.withModelSelection);
      const saved = await updateFactorySettings(project.root, (settings) => {
        const result = validateSettingsPatches(settings, command.patches);
        return result.ok ? result.settings : "invalid_settings";
      }, {
        expectedRevision: current.revision,
        recheck: async () => { if (context.signal?.aborted) throw new Error("The sidebar request expired."); },
        audit: storage.audit(project.projectId),
        withJevModelSelection: jev.withModelSelection,
      });
      if (saved.ok) {
        jev.settingsChanged();
        postChanged();
      }
      return toJson(saved);
    } catch (error) {
      if (error instanceof ReviewError) return toJson(error.failure());
      return toJson({ ok: false, error: { code: "failed", message: error instanceof Error ? error.message : String(error) } });
    }
  });
  const inbox = createBoardInboxActions(store.dir, {
    ...intakeApi, factorySettings: api.factorySettings,
    intakeAdd: (input, target, guard) => intake.add(input, target, guard),
    intakeResume: (input, target) => intake.resume(input, target),
    intakeSend: (input, target, guard) => intake.send(input, target, guard),
    intakeSweep: (input, binding) => intakeSweep.run(input, binding),
  }, stateRoot, intakeStore);
  const reviews = registerInboxReview(orca.panels, async (command) => {
    const selector = { projectId: command.projectId };
    const recovery = command.action === "resume" || command.action === "discardAdd" ? await inbox.checkAdd(selector)
      : command.action === "acknowledgeSend" || command.action === "setAsideSend" ? await inbox.checkSend(selector) : null;
    if ((command.action === "resume" && (!recovery || !("state" in recovery) || recovery.state !== "incomplete" || recovery.requestId !== command.requestId))
      || (command.action === "discardAdd" && (!recovery || !("state" in recovery) || recovery.state !== "not-seen" || recovery.attemptId !== command.attemptId))
      || ("batchId" in command && (!recovery || !("batchId" in recovery) || recovery.batchId !== command.batchId))) {
      throw new Error("The Inbox recovery record changed. Check its current status.");
    }
    const settings = await api.factorySettings({});
    if (!settings.ok || settings.projectId !== command.projectId || settings.stateError || await api.panelScope({})) {
      throw new Error("Focus the same local project and select This project before reviewing the Inbox.");
    }
    const { repository, label, enabled } = settings.settings.intake.github;
    const target = "target" in command ? command.target : command.action === "resume" ? recovery?.target : null;
    if (target && (!enabled || repository !== target.repository || label !== target.label)) {
      throw new Error("The GitHub target changed. Refresh the Inbox.");
    }
    return { command, root: settings.root, revision: settings.revision, paused: settings.paused,
      repository: enabled ? repository : null, label, recovery };
  }, async (command, snapshot) => {
    const selector = { projectId: command.projectId };
    switch (command.action) {
      case "add": return toJson(await inbox.add(selector, command.fields, command.target));
      case "resume": return toJson(await inbox.resume(selector, command.requestId));
      case "send": return toJson(await inbox.send(selector, command.target, command.numbers));
      case "reviewDuplicate": return toJson(await intake.reviewDuplicate(command));
      case "acknowledgeSend": return toJson(await inbox.acknowledgeSend(selector, command.batchId));
      case "discardAdd": await inbox.discardAdd(selector, command.attemptId); return null;
      case "setAsideSend": await inbox.setAsideSend(selector, command.batchId); return null;
      case "sweep": return toJson(await inbox.sweep(selector, {
        root: snapshot.root, revision: snapshot.revision, paused: snapshot.paused,
        repository: snapshot.repository, label: snapshot.label,
      }));
    }
  });
  orca.panels.handle("api.boardInbox", async (input, context) => {
    if (!fromBoard(context?.panel)) throw new Error("This operation is only available in the Factory Board.");
    const command = boardInboxCommand.parse(input);
    const selector = { projectId: command.projectId };
    await intake.resolveProject(selector);
    if (command.action === "checkAdd") return toJson(await inbox.checkAdd(selector));
    if (command.action === "checkSend") return toJson(await inbox.checkSend(selector));
    return reviews.propose(command, context.signal);
  });
  // The host exposes sidebar navigation through `orca plugin open`, not the frame API.
  const openDashboard = () => adapter.runCli(["plugin", "open", "interstellar-code.conductor", "--panel", "dashboard"]);
  const requireBoard = (context: { panel?: unknown }) => {
    if (!fromBoard(context?.panel)) throw new Error("This operation is only available in the Factory Board.");
  };
  // A short-lived navigation hint from the Factory Board's Jev sheet to open setup in the sidebar.
  let jevSetupHint: { expiresAt: number } | null = null;
  orca.panels.handle("api.openConductorPanel", async (input, context) => {
    requireBoard(context);
    const wantsJev = !!input && typeof input === "object" && "jevSetup" in input && (input as { jevSetup?: unknown }).jevSetup === true;
    await openDashboard();
    if (wantsJev) {
      jevSetupHint = { expiresAt: Date.now() + 30_000 };
      try { orca.panels.post("jev-setup-ready", null); } catch { /* The sidebar also checks on mount. */ }
    }
    return null;
  });
  const readJevSetupHint = orca.panels.handle("api.readJevSetupHint", (_input, context) => {
    const panel = context?.panel as unknown as { id?: unknown } | undefined;
    if (!fromPanel(context) || typeof panel?.id !== "string" || !panel.id) throw new Error("Open the Conductor sidebar.");
    const pending = jevSetupHint;
    if (!pending || pending.expiresAt <= Date.now()) { jevSetupHint = null; return null; }
    orca.panels.post("jev-setup", null, { panel: panel.id });
    jevSetupHint = null;
    return null;
  });
  const overviewTip = orca.panels.handle("api.boardOverviewTip", async (input, context) => {
    requireBoard(context);
    const key = "board.overviewTipDismissed";
    if (input && typeof input === "object" && Object.keys(input).length === 0 && !Array.isArray(input)) {
      return (await orca.storage.get(key)) === true;
    }
    if (!input || typeof input !== "object" || Object.keys(input).length !== 1 || !("dismissed" in input) || input.dismissed !== true) {
      throw new Error("Invalid overview tip preference.");
    }
    await orca.storage.set(key, true);
    return true;
  });
  // Without a verified cleanup port a Stop could park an item with no way to finish cleanup or Return.
  const stopUnavailable = "Stop is unavailable until Orca can verify agent cleanup.";
  const stopReady = orca.panels.handle("api.stopReady", (_input, context) => fromPanel(context) && !!stop);
  const stopEligibility = orca.panels.handle("api.stopEligibility", async (input, context) => {
    if (!fromPanel(context) || !stop) return stopUnavailable;
    try { await stop.prepare(input); return true; }
    catch (error) {
      if (error instanceof StopRefused) return error.message;
      orca.log(`Stop eligibility: ${String(error)}`);
      return "Could not verify the run for Stop.";
    }
  });
  // Frame-only; never enter the CLI owner-action schema or generic API router.
  const stopHandler = orca.panels.handle("api.stopRun", async (input, context): Promise<StopResult> => {
    if (!fromPanel(context)) return { ok: false, code: "refused", error: "Confirm Stop in the Conductor sidebar." };
    if (!stop) return { ok: false, code: "refused", error: stopUnavailable };
    try {
      const prepared = await stop.prepare(input);
      if (context.signal?.aborted) return { ok: false, code: "refused", error: "The sidebar request expired." };
      return await stop.execute(prepared, { projectId: prepared.binding.projectId, operationId: randomUUID(),
        principal: { type: "owner", via: "panel", osUser: userInfo().username } });
    } catch (error) {
      if (error instanceof StopRefused) return { ok: false, code: "refused", error: error.message };
      orca.log(`Stop preparation: ${String(error)}`);
      return { ok: false, code: "refused", error: "Could not verify the run for Stop." };
    }
  });
  const confirmStopCleanup = orca.panels.handle("api.confirmStopCleanup", async (input, context): Promise<StopResult> => {
    if (!fromPanel(context) || context.signal?.aborted) {
      return { ok: false, code: "refused", error: "Confirm cleanup in the Conductor sidebar." };
    }
    return stop ? stop.confirmCleanup(input) : { ok: false, code: "refused", error: stopUnavailable };
  });
  const eligible = orca.panels.handle("api.canReviewStop", async (input, context) => {
    requireBoard(context);
    if (!stop) return false;
    try { await stop.prepare(input); return true; }
    catch (error) { if (error instanceof StopRefused) return false; throw error; }
  });
  // A short-lived, addressed navigation message. It carries no authority to stop a run.
  let stopReview: { review: StopReview; expiresAt: number } | null = null;
  let openingReview = false;
  const proposeStop = orca.panels.handle("api.reviewStopInConductor", async (input, context) => {
    requireBoard(context);
    if (!stop) throw new Error(stopUnavailable);
    if (openingReview || (stopReview && stopReview.expiresAt > Date.now())) {
      throw new Error("A run is already waiting to be reviewed in Conductor.");
    }
    openingReview = true;
    try {
      const { binding } = await stop.prepare(input);
      await openDashboard();
      checkActive();
      if (context.signal?.aborted) throw new Error("The Stop review expired.");
      const { runId, leadId, projectId, worktreePath } = binding;
      const run = store.get(runId);
      if (!run || run.status !== "active" || run.stop) throw new Error("The run is no longer available for Stop.");
      stopReview = { review: { runId, title: run.title, project: store.lead(leadId)?.projectName || projectId, worktreePath },
        expiresAt: Date.now() + 30_000 };
      try { orca.panels.post("stop-review-ready", null); } catch { /* The sidebar also checks on mount. */ }
      return null;
    } finally { openingReview = false; }
  });
  const readStopReview = orca.panels.handle("api.readStopReview", (_input, context) => {
    const panel = context?.panel as unknown as { id?: unknown } | undefined;
    if (!fromPanel(context) || typeof panel?.id !== "string" || !panel.id) throw new Error("Open the Conductor sidebar.");
    const pending = stopReview;
    if (!pending || pending.expiresAt <= Date.now()) { stopReview = null; return null; }
    orca.panels.post("stop-review", pending.review, { panel: panel.id });
    stopReview = null;
    return null;
  });
  for (const [name, handler] of Object.entries(api)) {
    // Raw intake writes belong to the CLI. Frames must go through the Board journal.
    if (name === "installFlowPreset" || name === "intakeAdd" || name === "intakeSend" ||
      name === "intakeResume" || name === "intakeAbandon" || name === "intakeSweep") continue;
    const settingsWrite = name === "saveFactorySettings" || name === "routingAdd" || name === "routingRemove" || name === "routingMove";
    orca.panels.handle(`api.${name}`, async (input: Record<string, unknown>, context) => {
      const board = fromBoard(context?.panel);
      if (board && !boardMethods.has(name)) throw new Error("This operation is not available in the Factory Board.");
      if ((name === "archiveFollowUp" || name === "archiveReopen" || name === "boardTeamDelete" || name === "boardTeamRead" || name === "boardTeamSave" || name === "settingsOpenFile" || name === "workstreamImpact") && !board) {
        throw new Error("This operation is only available in the Factory Board.");
      }
      if (name === "intakeAutomations" && input?.create === true) throw new Error("Automation creation is only available from the CLI.");
      if (name === "panelScope" && input?.allProjects === false) bulkFactoryReview.leaveAllProjects();
      // Source is presentation metadata, not authority; request JSON cannot select it.
      if (name === "proposeRunCommand") {
        const panel: unknown = context?.panel;
        const report = !!panel && typeof panel === "object" && "surface" in panel && panel.surface === "editor"
          && "contributionId" in panel && panel.contributionId === "run";
        if (!board && !report) return toJson({ ok: false, error: { code: "unauthorized", message: "Command source is unavailable." } });
        return toJson(await runCommands.propose(input as Parameters<typeof runCommands.propose>[0], report ? "report" : "runs"));
      }
      // Generic requests do not get host authority; only these frame-only settings methods do.
      return toJson(await (handler as (input: unknown, context?: unknown) => unknown)(input ?? {},
        name === "pause" ? (fromPanel(context) ? "panel" : "socket") : settingsWrite ? context : undefined));
    });
  }
  const owner = createOwnerRegistry({
    approvals, store, commandRunNow: commandRuns.owner, decisionLog,
    duplicate: { panelOnly: true, execute: duplicateOwner(workItems, intake, routing, factoryWriter, intake.now) },
    // Sidebar panel identity authorizes Jev setup, matching approvals and settings confirmations.
    jev: { panelOnly: true, verify: (context) => fromPanel(context), actions: {
      jevSetKey: jev.setKey, jevRefreshModels: jev.refreshModels, jevTest: jev.test, jevDisconnect: jev.disconnect, jevRecover: jev.recover,
    } },
    workspace: (selector) => approvalWorkspace(adapter, selector),
    resolveTeam: (root, name) => resolvePlanTeam(root, name, () => readPresets(orca)),
    notify: (id, text) => adapter.send(id, text),
    queue: approvalQueue,
    routeDraft: { snapshot: (id) => workItems.routeSnapshot(id), targets: (projectId) => api.routeTargets({ projectId }),
      previewRules: routing.previewRules },
    actions: {
      ...factoryActions,
      pauseAsOwner: { execute: async (_, { projectId, principal, reviewed }) => {
        const result = await api.pause({ projectId }, principal.via, reviewed);
        if (!result.ok) throw new ApprovalError("APPROVAL_UNREADABLE", result.error.message);
        return { ...result };
      } },
    },
    prepareResumeId: async (projectId, operationId) => {
      const prepared = await factoryState.prepareResumeId(projectId, operationId);
      if (!prepared) throw new ApprovalError("APPROVAL_UNREADABLE", "Factory state is unreadable.");
      return prepared;
    },
    changed: postChanged,
    lockout: lockoutFile(store.dir, orca.log), log: (message) => orca.log(message),
  });
  const bulkFactoryReview = registerBulkFactoryReview(orca, factoryState, owner, api, fromBoard, async () => {
    const project = await factoryRoot(adapter);
    return project.ok ? project.projectId : null;
  });
  await owner.recoverQueueBriefs();
  owner.registerPanels(orca.panels);
  const runChanges = publishRunChanges(store, workItems, (runs) => {
    try {
      orca.panels.post("changed", { runs });
    } catch {
      // No panel open.
    }
    void updateStatusBar();
  }, (runId) => {
    const itemId = store.get(runId)?.itemId;
    if (itemId) void engine.observeItem(itemId).catch((error) => orca.log(`Factory run observation: ${String(error)}`));
  });
  const previousChange = store.onChange;
  const reportUi = (error: unknown) => orca.log(`UI testing recovery blocked: ${String(error)}`);
  store.onChange = runId => {
    previousChange(runId);
    if (!runId) return;
    const run = store.get(runId);
    const projectId = run && (run.projectId ?? store.lead(run.leadAgentId)?.projectId);
    uiChecks.schedule(runId);
    roleDecisions.schedule(runId);
    if (projectId && run?.status === "closed" && !uiPending(run)) void uiApp.release(projectId, runId).catch(reportUi);
  };
  const recoverUi = async () => {
    for (const run of store.allRuns()) {
      uiChecks.schedule(run.id);
      roleDecisions.schedule(run.id);
    }
    await uiApp.poll();
    for (const run of store.activeRuns()) {
      if (run.initialStaffing?.some(role => store.lead(run.leadAgentId)?.team.roles.some(spec => spec.name === role && spec.ui?.on))) {
        await advance(run.id);
      }
    }
  };
  const stopUiTick = engine.onTick("ui-testing", recoverUi);
  void recoverUi().catch(reportUi);
  eventLog.onChange = (event) => {
    overviewHistory.observe(event);
    runChanges.schedule();
  };
  intakeStore.onChange = runChanges.schedule;
  intake.onChange = runChanges.schedule;

  // ----- Status bar: what the teams are doing.
  async function updateStatusBar(): Promise<void> {
    const active = store.activeRuns();
    const working = active.reduce((sum, run) => sum + run.members.filter((member) => member.state === "working").length, 0);
    const attention = active.some((run) => run.members.some((member) => member.state === "attention"));
    const briefs = store.leads().filter((lead) => lead.brief && !lead.endedAt).length;
    const text = active.length
      ? `Teams ${active.length} · ${working} working${briefs ? ` · ${briefs} to confirm` : ""}`
      : briefs ? `Teams · ${briefs} to confirm` : "Teams";
    await orca.host.call("statusBar.update", { id: "teams", text, icon: "bot", tone: attention ? "warning" : briefs ? "accent" : working ? "success" : "neutral", tooltip: "Conductor: open the latest run report", visible: true }).catch(() => undefined);
  }
  void updateStatusBar();

  // ----- Agent status
  const statusTurns = new Map<string, Promise<void>>();
  const stopStatus = orca.events.on("agent.status.changed", (payload) => {
    // A chat's status carries no terminal id: its pane key names the chat.
    const terminalId = OrcaAdapter.handleOf(payload) ?? undefined;
    if (process.env.AGENT_TEAM_DEBUG || debugStatus) {
      const role = store.lead(terminalId) ? "lead" : store.member(terminalId)?.title ?? "-";
      orca.log(`status ${role} ${terminalId?.slice(5, 13)} ${payload.state} main=${payload.mainAgent?.state ?? "-"}/${payload.mainAgent?.outcome ?? "-"}`);
    }
    if (!terminalId) return;
    const status = { ...payload, terminalId };
    adapter.noteStatus(status);
    const job = (statusTurns.get(terminalId) ?? Promise.resolve()).then(async () => {
      await limits.observeStatus(status).catch((error) => orca.log(`limits: ${String(error)}`));
      await limitDecisions.get(terminalId);
      await onAgentStatus(status);
    }).catch((error) => orca.log(`status: ${String(error)}`))
      .finally(() => { if (statusTurns.get(terminalId) === job) statusTurns.delete(terminalId); });
    statusTurns.set(terminalId, job);
  });
  orca.events.on("workspace.removed", (payload: { workspaceId: string; path: string }) => {
    void (async () => {
      for (const lead of store.leads()) if (lead.path === payload.path && !lead.endedAt) await store.patchLead(lead.terminalId, { endedAt: new Date().toISOString() });
    })();
  });

  // ----- Hooks
  const hookDeps: HookDeps = {
    orca,
    store,
    pluginRoot,
    socket: ownSocket,
    nodeBin: process.execPath,
    notifyTeamProblem: async (title, message) => { await adapter.notify(title, message); },
    settings: async () => {
      const value = await settings();
      return { directive: value.directive, defaultTeam: value.defaultTeam };
    },
  };
  orca.hooks.on("agent.launch.before", async (event, next) => next(await onAgentLaunch(hookDeps, event).catch((error: unknown) => {
    orca.log(`launch hook: ${String(error)}`);
    return event;
  })));
  orca.hooks.on("agent.prompt.before", async (event, next) => {
    const changedPrompt = await onAgentPrompt(hookDeps, event, async (terminalId) => {
      const row = adapter.agents.get(terminalId);
      const context = await adapter.focusedWorkspace().catch(() => null);
      const workspaceId = row?.workspaceId ?? context?.workspaceId ?? null;
      const path = workspaceId?.includes("::") ? workspaceId.slice(workspaceId.indexOf("::") + 2) : null;
      return path ? { workspaceId, path } : null;
    }).catch((error: unknown) => {
      orca.log(`prompt hook: ${String(error)}`);
      return null;
    });
    return next(changedPrompt ?? event);
  });

  // ----- Commands
  orca.commands.register("conductor.openFactory", async () => {
    const result = await api.openBoard();
    return result.ok ? undefined : result.error.message;
  });
  orca.commands.register("conductor.openLatestReport", async () => {
    const run = store.allRuns().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (!run) return "No team run yet.";
    const result = await api.openReport({ runId: run.id });
    return result.ok ? undefined : result.error;
  });
  orca.commands.register("conductor.installCommand", async () => {
    try {
      const path = installClientCommand(homedir());
      return `Installed ${path}. Other agents and shells can run \`${CLIENT_BIN} help\` to drive teams (with ~/.local/bin on the PATH, or by its full path).`;
    } catch (error) {
      return `Could not install the command: ${String(error)}`;
    }
  });
  orca.commands.register("conductor.startHere", async () => {
    await orca.host.call("commands.run", { action: "sidebar.right.toggle" }).catch(() => undefined);
    return "Pick a team in the Conductor panel on the right and start. You can also begin a new agent's first prompt with @team.";
  });

  // ----- The agents' `agent-team` command
  const readCommands = commandReader(adapter, commandResults, "cli");
  const serve: ShimHandler = (request, caller) => {
    const ownerAnswer = handleOwnerAction(request, owner, api);
    if (ownerAnswer) return ownerAnswer;
    // `orca-conductor`, from any shell: the panel's actions, for other agents and people.
    if (request.client) return handleClient(request, { api, readCommands, digest: digester, lastReply: lastMessage, send: (id, text) => adapter.send(id, text), answered: (id, questionId) => store.clearOwnerQuestion(id, questionId), typedAnswer: closeAnsweredQuestion, state: (id) => adapter.stateOf(id), workspaces: () => adapter.listWorkspaces() });
    if (request.terminalId) noteAgentWorking(request.terminalId);
    return handleShim(request, caller);
  };
  const stopSweep = startFactorySweeps(() => engine.tick(), intakeSweep, listProjects, (message) => orca.log(message));
  retention.start();

  // Leads whose terminal is gone end; checked now and then, not on every view.
  // A lead ends after two sweeps in a row that find its terminal gone (it may be starting or reattaching).
  const misses = new Map<string, number>();
  let lastLiveness = Date.now();
  const stopLiveness = engine.onTick("liveness", async () => {
    if (Date.now() - lastLiveness < 120_000) return;
    lastLiveness = Date.now();
    for (const lead of store.leads().filter((entry) => !entry.endedAt)) {
      const seen = adapter.agents.get(lead.terminalId);
      if (seen && Date.now() - seen.at < 120_000) {
        misses.delete(lead.terminalId);
        continue;
      }
      if (await adapter.terminalAlive(lead.terminalId)) {
        misses.delete(lead.terminalId);
        continue;
      }
      const count = (misses.get(lead.terminalId) ?? 0) + 1;
      if (count < 2) misses.set(lead.terminalId, count);
      else {
        misses.delete(lead.terminalId);
        await store.patchLead(lead.terminalId, { endedAt: new Date().toISOString() });
      }
    }
    await stop?.recover();
    await endOrphanedRuns();
    await archiveFactoryRuns(store, workItems, new Date().toISOString());
  });

  return {
    serve,
    stop: async () => {
      stopStatus.dispose();
      stopLimitListener();
      stopLimitTick();
      stopUiTick();
      roleDecisions.dispose();
      store.stuckDecision = undefined;
      stopDecisions();
      uiChecks.stop();
      stopRunCommandsTick();
      limits.stop();
      reviews.stop();
      stopHandler.dispose();
      confirmStopCleanup.dispose();
      stopReady.dispose();
      stopEligibility.dispose();
      eligible.dispose();
      proposeStop.dispose();
      readStopReview.dispose();
      readJevSetupHint.dispose();
      jevSaveSettings.dispose();
      workstreamReviews.stop();
      settingsReviews.stop();
      commandRuns.stop();
      workstreamDrafts.dispose();
      bulkFactoryReview.stop();
      overviewTip.dispose();
      owner.dispose();
      stopLiveness();
      runChanges.stop();
      await Promise.allSettled([stopSweep(), retention.stop(), roleDecisions.drain(), ...statusTurns.values(), ...limitDecisions.values()]);
    },
  };
}

const deactivateHandlers = new Set<() => void | Promise<void>>();

/** Orca ends the worker 2 s after asking it to stop, and at once when this settles. Stay inside that limit. */
const LOCK_DRAIN_MS = 1_500;

export async function deactivate(): Promise<void> {
  const handlers = [...deactivateHandlers];
  deactivateHandlers.clear();
  let expire!: () => void;
  const deadline = new Promise<void>((resolve) => { expire = resolve; });
  const timer = setTimeout(expire, LOCK_DRAIN_MS);
  timer.unref?.();
  try {
    // Work that no handler tracks can take a lock while the handlers settle, so drain after them, within one deadline.
    const settled = Promise.allSettled(handlers.map(async (handler) => { await handler(); }))
      .then(() => drainWorkLocks(LOCK_DRAIN_MS));
    await Promise.race([settled, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

type ShimHandler = (request: ShimRequest, caller: Caller | null) => Promise<ShimResponse>;

/**
 * Serves `agent-team` on a Unix socket (a named pipe on Windows). Protocol 1: one JSON request line in, one JSON
 * response out. Protocol 2 (the request says `protocol: 2`): while the request is handled, the worker may send `exec`
 * lines, which the command runs as `orca <args> --json` in its own shell and answers with `exec-result` lines; the reply
 * line ends the connection.
 */
function createShim(path: string, ready: Promise<ShimHandler | null>, cancelled: () => boolean): Server {
  const startupError = { text: "Conductor activation was cancelled or failed.", isError: true };
  const server = createServer((socket) => {
    let buffer = "";
    let request: ShimRequest | null = null;
    let next = 1;
    let closed = false;
    const pending = new Map<number, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }>();
    const settleAll = (error: Error) => {
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(error);
      }
      pending.clear();
    };
    socket.setEncoding("utf8");
    void ready.then((handle) => {
      if ((!handle || cancelled()) && !request && !closed) socket.end(JSON.stringify(startupError) + "\n");
    });
    socket.on("close", () => {
      closed = true;
      settleAll(new Error("The agent-team command went away."));
    });
    socket.on("data", (chunk: string) => {
      if (socket.writableEnded) return;
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line.trim()) continue;
        if (request) {
          // An answer to one of our exec lines.
          let answer: ShimExecResult;
          try {
            answer = JSON.parse(line) as ShimExecResult;
          } catch {
            continue;
          }
          const entry = answer?.kind === "exec-result" ? pending.get(answer.id) : undefined;
          if (!entry) continue;
          pending.delete(answer.id);
          clearTimeout(entry.timer);
          if (answer.ok) entry.resolve(answer.result);
          else entry.reject(Object.assign(new Error(answer.error || "orca CLI failed"), { code: answer.code }));
          continue;
        }
        try {
          request = JSON.parse(line) as ShimRequest;
        } catch {
          socket.end(JSON.stringify({ text: "Malformed request.", isError: true }) + "\n");
          return;
        }
        const live = request;
        const twoWay = (live.protocol ?? 1) >= 2 && !!live.terminalId;
        const caller: Caller | null = twoWay
          ? {
              handle: live.terminalId!,
              exec: <T,>(args: string[], timeoutMs = 120_000) =>
                new Promise<T>((resolve, reject) => {
                  if (closed) return reject(new Error("The agent-team command went away."));
                  const id = next++;
                  const timer = setTimeout(() => {
                    pending.delete(id);
                    reject(new Error(`orca ${args.slice(0, 2).join(" ")} timed out in the agent's shell`));
                  }, timeoutMs + 5_000);
                  pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
                  const message: ShimExec = { kind: "exec", id, args, timeoutMs };
                  socket.write(JSON.stringify(message) + "\n");
                }),
            }
          : null;
        const finish = (response: { text: string; isError: boolean; data?: unknown }) => {
          settleAll(new Error("The request finished."));
          if (!closed) socket.end(JSON.stringify(twoWay ? { kind: "reply", ...response } : response) + "\n");
        };
        void ready.then((handle) => handle && !cancelled() && !closed
          ? handle(live, caller)
          : startupError)
          .then(finish, (error) => finish({ text: String(error), isError: true }));
      }
    });
    socket.on("error", () => undefined);
  });
  // Only this user may talk to the plugin: `orca-conductor` can start agents. (A Windows pipe has no mode to set.)
  if (process.platform !== "win32") {
    server.on("listening", () => {
      try {
        chmodSync(path, 0o600);
      } catch {
        // The folder's own permissions still apply.
      }
    });
  }
  return server;
}
