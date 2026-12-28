import { randomUUID } from "node:crypto";
import { compareAdmissions, step, type Effect, type EngineInput, type FlowSet, type StepResult } from "../shared/engine";
import { endRun, type ModelRef, type Run } from "../shared/collab";
import { commandDetail, commandVerdict, type CommandResult } from "../shared/command-block";
import { evaluateStageExit } from "../shared/exit-checks";
import { commandJudge, decisionBinding, engineDecisions, type DecisionAnswer, type EngineDecisionDeps } from "./decisions";
import { resolvePoint } from "../shared/jev";
import { stillCurrent } from "./decision-effects";
import type { UiHandoff } from "../shared/evidence";
import type { createUiCheck } from "./evidence";
import { gateRequiresApproval } from "../shared/gates";
import { isHeldForOwner, type ItemAwaiting, type PendingEngineEffect, type ReplacementIntent, type RestartCause } from "../shared/item-flow";
import { compareTimestamps, currentVisit, itemLabel, type WorkItem } from "../shared/work-items";
import { checkWaiter, prepareWaiters, readCapacity, resolveDemand, slotReason, stageTeamRef, waitingCandidates,
  type CapacityAdmission, type CapacityDenial, type ResolveStageTeam } from "./capacity";
import { CommandRefused, CommandStartDeferred, type CommandRunner, type RecoveryAck } from "./commands";
import type { FactoryState } from "./factory-state";
import type { FactoryWriteEvent, FactoryWriter } from "./factory-writer";
import { StartHoldError, readPause, startAllowed, startHold, type ReconcileQuiet } from "./start-hold";
import { readFactorySettings } from "./factory-settings";
import { modelKey } from "./fallback";
import { noteGateWait } from "./gate-wait";
import { skipOpenPlanGate } from "./gates";
import { isReleaseStage, StageRefused, type ResolvedStageTeam } from "./stage-runner";
import type { Store } from "./store";
import { FlowRevisionMismatchError, matchesRecoveryFence, type EngineRouteEntry, type FlowCommit, type FlowLaunch, type FlowLease,
  type FlowSave, type LeadLimited, type RouteSnapshot, type WorkItems } from "./work-items";
import { WorkLockBusyError } from "./work-lock";
import { readWorktreeWork, uncommittedText } from "./worktree-work";

export type LaunchReceipt = NonNullable<FlowLaunch["receipt"]>;

type LaunchEffect = Extract<Effect, { type: "start-stage" | "run-command" }> | (Extract<Effect, { type: "evaluate-exit" }> & { how: "command" });
type EffectIdentity = { effectId: string; visit: string; at?: string };
export type { LeadLimited } from "./work-items";
export interface OwnerDecisionCommand {
  projectId: string;
  operationId: string;
  awaitingAt: string;
  visit: string;
  answer: "yes" | "no";
}
type EngineObservation = EngineInput
  | DecisionAnswer
  | (Extract<EngineInput, { type: "decision" }> & { owner: OwnerDecisionCommand })
  | ({ type: "stage-attached"; runId: string; previous?: string } & EffectIdentity)
  | (Extract<EngineInput, { type: "stage-closed" }> & { previous?: string })
  | ({ type: "orphaned-stage"; detail: string; leadId?: string } & EffectIdentity)
  | ({ type: "plan-approval-refused"; detail: string } & EffectIdentity)
  | ({ type: "exit-command-result"; command: string } & CommandResult & EffectIdentity)
  | { type: "rejected-plan"; effectId: string; detail: string; at?: string }
  | { type: "skip-plan-gate"; at?: string };
export type EngineProject = Pick<FlowSet, "flows" | "settings"> & {
  root: string;
  retainedFlows?: FlowSet["flows"];
  /** Disk-only reload for admission under work.lock; host metadata is already resolved. */
  reload?: () => Promise<EngineProject | null>;
};
export interface LaunchRequest {
  item: WorkItem;
  effect: LaunchEffect;
  project: EngineProject;
  admittedAt: string;
  model?: ModelRef;
  cause?: RestartCause;
  successorRunId?: string;
  resolvedTeam?: ResolvedStageTeam;
}

export type LaunchLookup = { status: "accepted"; receipt: LaunchReceipt } | { status: "not-accepted" | "indeterminate" };
export interface EngineDeps {
  decisions?: EngineDecisionDeps;
  uiRuns?: Pick<Store, "get" | "readArchived">;
  items: WorkItems;
  state: Pick<FactoryState, "isPaused" | "readFactoryState" | "beginResume" | "finishResume">;
  writer: Pick<FactoryWriter, "recordOnce">;
  clock: () => string;
  project: (projectId: string) => Promise<EngineProject | null>;
  prepareReconcile?: (projectId: string) => Promise<((save: FlowSave) => Promise<EngineProject | null>) | null>;
  quiet?: {
    roots(): Promise<{ projectId: string; root: string }[]>;
    read(projectId: string, root: string): Promise<EngineProject["settings"]["quietHours"]>;
    reconcile: ReconcileQuiet;
  };
  routing?: { drain(): Promise<void> };
  capacity?: CapacityAdmission;
  resolveTeam?: ResolveStageTeam;
  start?: (request: LaunchRequest) => Promise<LaunchReceipt>;
  lookup?: (request: LaunchRequest) => Promise<LaunchLookup>;
  /** Runs under work.lock. Only launch after the journal dispatch fence is durable. */
  commandAdmission?: (request: LaunchRequest, lease: FlowLease, admission: {
    invocationId: string;
    state: "waiting" | "fenced" | "reconcile";
    persistFence(): Promise<void>;
  }) => Promise<Extract<LaunchReceipt, { kind: "command" }> | null>;
  commandReconcile?: (request: Pick<LaunchRequest, "item" | "effect"> & { invocationId: string }, lease: FlowLease) =>
    Promise<Extract<LaunchReceipt, { kind: "command" }> | null>;
  replacement?: {
    runs: Pick<Store, "get" | "newId" | "mutate" | "lead" | "leadRun" | "patchLead">;
    busy(intent: ReplacementIntent): Promise<string | null>;
    closeLead(id: string): Promise<void>;
  };
  observe?: (item: WorkItem, project: EngineProject, launch: FlowLaunch | undefined) => Promise<EngineObservation | null>;
  gateRecovery?: {
    recover(): Promise<void>;
    rejectedBuild(request: { itemId: string; projectId: string; effectId: string; visit: string; detail: string }): Promise<WorkItem | undefined>;
  };
}

function launchEffect(effect: PendingEngineEffect | null | undefined): effect is LaunchEffect {
  return effect?.type === "start-stage" || effect?.type === "run-command" || (effect?.type === "evaluate-exit" && effect.how === "command");
}

export function createStageObserver({ runs, terminalAlive, commands, decide, pollChecks }: {
  runs: Pick<Store, "allRuns" | "get" | "lead">;
  terminalAlive: (id: string) => Promise<boolean>;
  commands?: Pick<CommandRunner, "poll">;
  decide?: (item: WorkItem, project: EngineProject) => Promise<EngineInput | null>;
  pollChecks?: (item: WorkItem) => Promise<EngineInput | null>;
}): NonNullable<EngineDeps["observe"]> {
  return async (item, project, launch) => {
    const flow = item.flow;
    const effect = flow?.pendingEffect;
    if (!effect || !flow || flow.takenOver || flow.replacement?.state === "pending" || flow.visit !== effect.visit) return null;
    const key = { effectId: effect.id, visit: effect.visit };
    const receipt = launch?.effectId === effect.id && launch.visit === effect.visit ? launch.receipt : undefined;
    if (effect.type === "start-stage" && effect.started && receipt?.kind === "stage") {
      const current = currentVisit(item);
      const linked = (run: Run) => run.itemId === item.id && run.projectId === item.projectId && run.workstream === effect.workstream
        && run.block === effect.block && run.reworkRound === effect.round && (!run.factoryVisit || run.factoryVisit.visitAt === current?.at);
      const previous = flow.awaiting?.runId ?? undefined;
      const known = previous ?? receipt.runId;
      const first = known ? runs.get(known) : runs.allRuns().find((entry) => entry.leadAgentId === receipt.leadId && linked(entry));
      if (!first) {
        if (known || (!runs.lead(receipt.leadId)?.endedAt && await terminalAlive(receipt.leadId))) return null;
        return { ...key, type: "orphaned-stage", leadId: receipt.leadId, detail: "The factory lead ended before starting its stage run." };
      }
      if (!linked(first)) return null;
      let run: Run = first;
      const seen = new Set([run.id]);
      while (run.endReason === "replaced" || run.supersededBy) {
        const nextRun: Run | undefined = run.supersededBy ? runs.get(run.supersededBy) : undefined;
        if (!nextRun || !linked(nextRun) || seen.has(nextRun.id)) return null;
        seen.add(nextRun.id);
        run = nextRun;
      }
      if (run.stop) return null;
      return run.status === "closed" ? { ...key, type: "stage-closed", runId: run.id, previous, outcome: run.outcome,
        by: run.outcomeBy, endReason: run.endReason, tasks: run.tasks, note: run.outcomeNote ?? "", planPath: run.plan?.path ?? null,
        files: [...new Set(run.tasks.flatMap(({ files }) => files))], at: run.endedAt ?? run.updatedAt }
        : previous === run.id ? null : { ...key, type: "stage-attached", runId: run.id, previous };
    }
    if (effect.type === "decide") return await decide?.(item, project) ?? null;
    if (effect.type === "evaluate-exit") {
      if (effect.how === "pr-checks") return await pollChecks?.(item) ?? null;
      if (effect.how !== "command") {
        const run = runs.get(effect.runId);
        if (!run) return null;
        const verdict = evaluateStageExit(run, effect.how, project.settings, (id) => runs.get(id));
        // A lead's own close already refuses this. A run closed another way is unclear, and its fallback could answer yes.
        const path = flow.workspacePath ?? item.workspacePath;
        const uncommitted = verdict.result !== "fail" && path && !isReleaseStage(runs.lead(run.leadAgentId)?.factory)
          ? uncommittedText(await readWorktreeWork(path)) : null;
        return { ...key, type: "exit-result", ...(uncommitted ? { result: "fail" as const, detail: `${uncommitted} Commit them before closing the stage.` } : verdict) };
      }
    }
    if (effect.started && receipt?.kind === "command" && commands) {
      if (receipt.handle.context?.trigger === "manual") return null;
      const commandId = effect.type === "run-command" ? effect.mode === "check" && effect.source === "named" && effect.command
        : effect.type === "evaluate-exit" && effect.how === "command" && stageExitCommand(flow, project);
      const capture = !!commandId && commandJudge(project, flow, commandId) !== "exit" && resolvePoint("cmdcheck", project.settings).mode !== "off";
      const result = await commands.poll(receipt.handle, true, capture);
      if (!result) return null;
      if (effect.type === "run-command") return { ...key, ...result, type: "command-result" };
      const command = stageExitCommand(flow, project);
      if (effect.type === "evaluate-exit" && command) {
        return { ...key, ...result, type: "exit-command-result", command };
      }
    }
    return null;
  };
}

export function stageExitCommand(flow: WorkItem["flow"], project: EngineProject): string | undefined {
  const loaded = flow?.workstream && project.flows[flow.workstream];
  const block = loaded && "flow" in loaded ? loaded.flow.blocks.find(({ id }) => id === flow.block) : undefined;
  return block?.kind === "team" ? block.exit.command : undefined;
}

function entryBlock(project: EngineProject, entry: EngineRouteEntry): string | null {
  const visit = entry.item.visits[entry.identity.ordinal];
  if (!visit || visit.leftAt || visit.workstream !== entry.target.workstream) return null;
  const loaded = project.flows[entry.target.workstream];
  // When the flow cannot load, step may report that error, but cannot start any host work.
  const block = entry.target.block ?? (loaded && "flow" in loaded ? loaded.flow.blocks.find(({ kind }) => kind === "start")?.id : visit.stage);
  return visit.stage === block ? block ?? null : null;
}

function invalidVisit(entry: FlowSet["flows"][string], block: string | null): boolean {
  return "error" in entry || !!entry.problems?.some(({ blockId, code }) =>
    blockId === block || (blockId === null && code === "NO_PATH_TO_END"));
}

function currentBlock(project: EngineProject, flow: NonNullable<WorkItem["flow"]>) {
  const entry = flow.workstream && project.flows[flow.workstream];
  if (!entry || !("flow" in entry) || invalidVisit(entry, flow.block)) return;
  return entry.flow.blocks.find(({ id }) => id === flow.block);
}

/** A broken replacement may be interpreted only to record the closure/receipt of already admitted work. */
function interpretVisit(project: EngineProject, flow: WorkItem["flow"] | undefined): EngineProject {
  const workstream = flow?.workstream;
  const current = workstream && project.flows[workstream];
  if (!workstream || !current || !invalidVisit(current, flow.block)) return project;
  const retained = project.retainedFlows?.[workstream];
  return retained && "flow" in retained ? { ...project, flows: { ...project.flows, [workstream]: retained } } : project;
}

/** Namespace writes serialize item/visit transitions and opt-in command admission; audit mirrors run outside the lock. */
export function createEngine({ items, state, writer, project, prepareReconcile, quiet, routing, capacity, resolveTeam, start, lookup, commandAdmission, commandReconcile, replacement, observe, gateRecovery, clock, decisions, uiRuns }: EngineDeps) {
  let ui: Pick<ReturnType<typeof createUiCheck>, "commitUiRelease"> | undefined;
  decisions?.effects.register("uicheck", async (effect, { record, operationId, run, visitAt, save }) => {
    if (effect.kind !== "uicheck" || !save || !run || !record.itemId || run.itemId !== record.itemId
      || run.uiLedger?.undo?.operationId !== operationId || run.uiLedger.undo.decisionId !== record.id) throw new Error("Missing UI Undo intent.");
    const snapshot = await items.routeSnapshot(record.itemId);
    const flow = snapshot?.item.flow;
    if (!snapshot || !flow || flow.takenOver || snapshot.item.projectId !== record.projectId || !run.factoryVisit) throw new Error("UI visit unavailable.");
    if (flow.awaiting?.token === operationId && flow.awaiting.runId === run.id) return { reopenedAt: flow.awaiting.at };
    const stage = await items.uiStage(record.itemId, run.id);
    const active = stage?.flow.pendingEffect;
    const visit = currentVisit(snapshot.item);
    if (!stage || active?.type !== "start-stage" || !active.started || stage.launch.receipt?.kind !== "stage"
      || visit?.at !== run.factoryVisit.visitAt || visit.runId !== run.id || active.block !== run.factoryVisit.blockId
      || stage.flow.visit !== flow.visit || flow.uiGrant?.runId === run.id) throw new Error("UI stage no longer current.");
    const fresh = `${active.id}:undo:${operationId}`;
    const id = `${fresh}:stage`;
    await save(record.itemId, { ...stage.flow, seq: flow.seq + 1, visit: fresh, clockFrom: visitAt,
      pendingEffect: { ...active, id, visit: fresh }, awaiting: { kind: "stage-run", code: "ui-check-waiting",
        token: operationId, at: visitAt, runId: run.id, reason: "UI check waits for you" } }, "working", visitAt,
    { expectedRevision: snapshot.revision, openVisit: { workstream: active.workstream, stage: active.block, runId: run.id },
      launch: { ...stage.launch, effectId: id, visit: fresh, receipt: { ...stage.launch.receipt, runId: run.id } } });
    return { reopenedAt: visitAt };
  });
  const driver = decisions && engineDecisions(decisions, items);
  const answers = new Map<string, DecisionAnswer | null>();
  const listeners = new Map<string, () => void | Promise<void>>();
  let mirroring: Promise<void> | undefined;
  let ticking: Promise<void> | undefined;
  let stopped = false;
  const inFlight = new Set<string>();
  const pendingCancellations = new Map<string, () => Promise<void>>();

  async function cancelUnstarted(id: string, cancel: () => Promise<void>) {
    try {
      await cancel();
      pendingCancellations.delete(id);
    } catch (error) {
      pendingCancellations.set(id, cancel);
      if (!(error instanceof WorkLockBusyError)) throw error;
    }
  }

  function mirror() {
    return mirroring ??= items.replayFlowEvents((id, event, at) => writer.recordOnce(id, event, at)).finally(() => { mirroring = undefined; });
  }

  async function reconcileQuiet(projectId: string, selected: EngineProject, now: Date, save: FlowSave, lease?: FlowLease) {
    const quietHours = quiet ? await quiet.read(projectId, selected.root) : selected.settings.quietHours;
    if (quiet && !lease) throw new Error("Quiet hours need the live namespace admission lock.");
    const stamped = quiet && await quiet.reconcile(projectId, now, quietHours, save, lease!, false);
    return { quietHours, stamped };
  }

  async function recoverQuiet() {
    if (!quiet) return;
    for (const { projectId, root } of await quiet.roots()) {
      // Projects that never used quiet hours have nothing to replay or checkpoint.
      if (!quiet.reconcile.hasCheckpoint() && !(await quiet.read(projectId, root)).enabled) continue;
      await items.withFlowLock(async (save, lease) => {
        if (!lease) throw new Error("Quiet hours need the live namespace admission lock.");
        await quiet.reconcile(projectId, new Date(clock()), await quiet.read(projectId, root), save, lease);
      });
    }
  }

  async function runTickHooks() {
    const errors = [];
    for (const listener of listeners.values()) {
      try { await listener(); } catch (error) { errors.push(error); }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "Workstream tick handlers failed.");
  }

  async function commitStep(save: FlowSave,
    item: WorkItem, revision: number, at: string, result: StepResult, extra?: Pick<FlowCommit, "launch" | "attachRunId" | "recoveryAck" | "decision">,
    lease?: FlowLease) {
    const source = item.flow;
    const events = result.events.map(({ operationId, at, ...event }) => ({
      operationId, at, event: event.kind === "command" && source?.workstream && source.block
        ? { ...event, data: { ...event.data, workstream: source.workstream, blockId: source.block } } : event,
    }));
    const next = result.state;
    const origin = next?.uiSource;
    const effect = next?.pendingEffect;
    if (origin && next && (next.visit !== source?.visit || launchEffect(effect) || next.terminal)) {
      if (!ui || !lease || !source?.visit) throw new Error("Missing UI release authority.");
      const destination = next.visit ?? `${item.id}:end:${next.seq}`;
      const effectId = effect?.id ?? `${destination}:enter`;
      const consumer = JSON.stringify([item.id, next.workstream, next.block, destination, effectId]);
      const operationId = `handoff:${origin.runId}:${origin.visit}:${effectId}`;
      const grant = { operationId, visit: origin.visit, consumer };
      const prior = uiRuns?.get(origin.runId)?.uiLedger?.handoffs?.find(row => row.visit === origin.visit && !row.delivered);
      if (prior) return consumeHandoff(save, origin.runId, prior);
      next.uiGrant = { ...grant, runId: origin.runId, destination, effectId };
      delete next.uiSource;
      // Prepare privately. Only the source ledger grants permission to publish this exact transition.
      await items.stageUiTransition(item.id, lease, { ...grant, runId: origin.runId, revision, sourceVisit: source.visit, at,
        status: result.status, flow: next, events, ...result.visit, decision: extra?.decision, attachRunId: extra?.attachRunId ?? undefined });
      await ui.commitUiRelease(origin.runId, origin.sources, grant);
    }
    return save(item.id, result.state, result.status, at, { expectedRevision: revision, ...result.visit, events, ...extra });
  }

  async function consumeHandoff(save: FlowSave, runId: string, grant: UiHandoff) {
    const run = uiRuns?.get(runId);
    const id = run?.itemId;
    if (!run || !id || run.uiLedger?.undo || run.factoryVisit?.visitAt !== grant.visit || !run.uiLedger?.handoffs?.some(row =>
      row.operationId === grant.operationId && row.visit === grant.visit && row.consumer === grant.consumer)) throw new Error("Stale UI grant.");
    const current = await items.routeSnapshot(id);
    if (!current || current.item.projectId !== run.projectId) throw new Error("Missing UI handoff item.");
    const flow = current.item.flow;
    const saved = await items.pendingUiTransition(id);
    if (flow?.uiGrant?.operationId === grant.operationId || !saved || saved.operationId !== grant.operationId) return current.item;
    if (flow?.visit !== saved.sourceVisit || currentVisit(current.item)?.at !== grant.visit || flow.takenOver || flow.terminal) return current.item;
    if (saved.consumer !== grant.consumer || saved.visit !== grant.visit || saved.runId !== runId || saved.revision !== current.revision
      || saved.flow.uiGrant?.operationId !== grant.operationId) throw new Error("UI handoff identity changed.");
    return save(id, saved.flow, saved.status, saved.at, { expectedRevision: current.revision, events: saved.events,
      decision: saved.decision, openVisit: saved.openVisit, closeNote: saved.closeNote, attachRunId: saved.attachRunId });
  }

  async function replayUiHandoff(runId: string, grant: UiHandoff) {
    await items.withFlowLock(save => consumeHandoff(save, runId, grant));
    await mirror();
  }

  async function validateLaunch(item: WorkItem, effect: LaunchEffect) {
    const grant = item.flow?.uiGrant;
    if (item.flow?.uiSource) return false;
    if (!grant) {
      if (!uiRuns) return true;
      const live = await items.get(item.id);
      const flow = live?.flow;
      return !!flow && !flow.uiSource && !flow.uiGrant && !flow.takenOver && !flow.held && !flow.terminal
        && live.projectId === item.projectId && flow.visit === effect.visit && flow.pendingEffect?.id === effect.id;
    }
    const run = uiRuns?.get(grant.runId) ?? await uiRuns?.readArchived(grant.runId);
    if (!run || run.itemId !== item.id || run.projectId !== item.projectId || run.uiLedger?.undo || run.factoryVisit?.visitAt !== grant.visit) return false;
    const proof = run.uiLedger?.handoffs?.find(row => row.operationId === grant.operationId && row.consumer === grant.consumer && row.visit === grant.visit);
    if (!proof || !proof.sources.length || proof.sources.some(source => !run.uiLedger?.resolutions.some(row =>
      row.taskId === source.taskId && row.check === source.check && row.resolutionGeneration === source.resolutionGeneration
      && row.verdict === "pass" && !row.undone && !!row.release))) return false;
    const live = await items.get(item.id);
    const flow = live?.flow;
    if (!live || !flow || live.projectId !== item.projectId || flow.uiGrant?.operationId !== grant.operationId || flow.takenOver || flow.held
      || flow.visit !== effect.visit || flow.pendingEffect?.id !== effect.id || flow.terminal) return false;
    return effect.visit !== grant.destination || (effect.id === grant.effectId
      && grant.consumer === JSON.stringify([item.id, flow.workstream, flow.block, effect.visit, effect.id]));
  }

  /** Internal consumer called only by the journal while holding its live namespace lease. */
  async function consumeRecovery(save: FlowSave, snapshot: RouteSnapshot, ack: RecoveryAck, stillCurrent: () => Promise<boolean>): Promise<boolean> {
    const { binding, outcome, operationId } = ack;
    if (outcome.kind !== "result" || !matchesRecoveryFence(snapshot, binding)) return false;
    const { item, revision } = snapshot;
    const flow = item.flow!;
    const { projectId, trigger, commandId } = binding.context;
    const selected = await project(projectId);
    if (!selected || (trigger === "exit" && stageExitCommand(flow, selected) !== commandId)) return false;
    const now = new Date(clock());
    const at = now.toISOString();
    const hold = await startHold({ state, quietHours: selected.settings.quietHours }, projectId, now);
    const context: FlowSet = { ...selected, itemId: item.id, projectId, at, previousSeq: revision,
      workspacePath: item.workspacePath, items: await items.all(), holdReason: hold.held ? hold.reason : undefined };
    const { result: observed } = outcome;
    const { effectId, visit } = binding.claim;
    const detail = commandDetail(commandId, observed);
    const verdict = commandVerdict(observed);
    const signal = { ...observed, type: "command-result" as const, effectId, visit };
    const prepared = await driver?.prepare(item, selected, signal, binding.context.invocationId);
    // The verified journal result proves this fenced invocation ran. Admit its judge and ack in the same write.
    const result = prepared?.type === "ask-decision"
      ? step(context, { ...flow, pendingEffect: { ...flow.pendingEffect!, started: true } }, prepared)
      : step(context, flow, trigger === "block" ? signal : { type: "exit-result", effectId, visit, result: verdict, detail });
    if (result.state === flow || result.state?.pendingEffect?.id === effectId) return false;
    const action = observed.timedOut ? "timed-out" : "finished";
    if (trigger === "exit" && prepared?.type !== "ask-decision") result.events.unshift({ kind: "command", action, actor: "conductor", operationId, at,
      text: detail, runId: flow.awaiting?.runId, data: { command: commandId, exitCode: observed.exitCode,
        durationMs: observed.durationMs, ...(observed.fileVerdict && { fileVerdict: verdict }) } });
    const completion = result.events.find(event => event.kind === "command" && event.action === action);
    if (!completion) return false;
    completion.operationId = operationId;
    completion.data = { ...completion.data, recovered: true };
    noteGateWait(context, item, result);
    if (!await stillCurrent()) return false;
    await commitStep(save, item, revision, at, result, { recoveryAck: ack });
    return true;
  }

  function slotWait(item: WorkItem, workstream: string, denial: CapacityDenial, at: string): [string, FactoryWriteEvent, string] {
    const cause = denial.limit === "workstream" ? workstream : denial.agent ?? "";
    return [`slot-wait:${item.id}:${denial.limit}:${cause}`, {
      itemId: item.id, projectId: item.projectId, kind: "conductor", action: "slot-wait", actor: "conductor",
      text: slotReason(denial), data: { workstream, limit: denial.limit, used: denial.used, max: denial.max, agent: denial.agent ?? null },
    }, at];
  }

  async function transition(id: string, selected: EngineProject, input: EngineObservation, onItemsFull?: () => void): Promise<WorkItem | undefined> {
    const before = capacity && (input.type === "enter" || input.type === "handoff-admitted") ? await items.routeSnapshot(id) : undefined;
    const ownerProject = before?.item.projectId;
    const destination = input.type === "enter" ? input.workstream
      : input.type === "handoff-admitted" ? before?.item.flow?.pendingHandoff?.target.workstream : undefined;
    const prepared = ownerProject && destination ? await prepareWaiters(selected,
      waitingCandidates(await items.all(), ownerProject, await items.engineRouteEntries(ownerProject), selected.flows)
        .filter((entry) => entry.workstreamId === destination), resolveTeam) : undefined;
    let waitEvent: [string, FactoryWriteEvent, string] | undefined;
    let publication: FlowCommit["decision"];
    const updated = await items.withFlowLock(async (save, lease) => {
      let snapshot = await items.routeSnapshot(id);
      if (!snapshot?.item.projectId) return;
      const projectId = snapshot.item.projectId;
      const now = new Date(clock());
      const { quietHours, stamped } = await reconcileQuiet(projectId, selected, now, save, lease);
      if (stamped) snapshot = (await items.routeSnapshot(id))!;
      const { item, revision } = snapshot;
      if (item.status === "ended" || item.status === "shipped") return item;
      if (item.flow?.replacement?.state === "pending" && ["stage-closed", "stage-attached", "orphaned-stage", "plan-approval-refused"].includes(input.type)) return item;
      if (snapshot.launch?.successorRunId && (input.type === "stage-closed" || input.type === "stage-attached")
        && input.runId !== snapshot.launch.successorRunId) return item;
      if (input.type === "orphaned-stage" && input.leadId && snapshot.launch?.receipt?.kind === "stage"
        && input.leadId !== snapshot.launch.receipt.leadId) return item;
      const pause = await readPause(state, projectId);
      const hold = await startHold({ state: { isPaused: async () => pause }, quietHours }, projectId, now);
      const admission = input.type === "enter" || input.type === "handoff-admitted" || input.type === "returned"
        || input.type === "resume" || input.type === "skip-plan-gate";
      if (hold.held && (admission || (input.type === "gate-resolved" && input.decision === "skipped"))) return item;
      const at = input.at ?? now.toISOString();
      if (input.type === "skip-plan-gate") {
        const fresh = selected.reload ? await selected.reload() : selected;
        const skipped = fresh && skipOpenPlanGate({ ...fresh, itemId: id, projectId, at }, item);
        return skipped ? commitStep(save, item, revision, at, skipped) : item;
      }
      const flow = item.flow;
      const owner = input.type === "decision" && "owner" in input ? input.owner : undefined;
      if (owner && (owner.projectId !== projectId || !flow || flow.takenOver || flow.visit !== owner.visit
        || flow.awaiting?.kind !== "decision" || flow.awaiting.code !== "decision-sent-to-you" || flow.awaiting.at !== owner.awaitingAt)) {
        return;
      }
      const effect = flow?.pendingEffect;
      if (input.type === "decision-answer" || input.type === "ask-decision") {
        if (!driver || !flow || flow.takenOver || flow.visit !== input.visit || effect?.id !== input.effectId) return item;
        const fresh = selected.reload ? await selected.reload() : selected;
        if (!fresh) return item;
        selected = fresh;
        if (input.type === "decision-answer") {
          if (!("result" in input) || effect.type !== "ask-decision" || input.revision !== revision
            || input.result && !stillCurrent(input.result, effect.id, effect.question.point) || effect.binding !== input.binding) return item;
          if (decisionBinding(selected, flow, effect.question.point) !== input.binding && !input.off) return item;
          if (input.result && !input.off && !await decisions!.live(projectId)) return item;
        } else if (decisionBinding(selected, flow, input.question.point) !== input.binding) return item;
      }
      // A late team close is observed normally and clears the escalation.
      const lateCode = flow?.awaiting?.code;
      if ((lateCode === "stage-time" || lateCode === "stalled") && input.type !== "block-removed" && input.type !== "stage-closed") return item;
      if (hold.held && input.type === "decision" && input.by !== "owner" && effect?.type === "decide" && !effect.started) return item;
      if (admission || input.type === "retry" || input.type === "gate-resolved" || input.type === "rejected-plan"
        || (input.type === "decision" && input.by === "owner")) {
        const fresh = selected.reload ? await selected.reload() : selected;
        if (!fresh) return item;
        selected = fresh;
      } else if (input.type === "stage-closed") {
        selected = interpretVisit(selected, flow);
      }
      if (input.type === "rejected-plan") {
        if (!flow || flow.takenOver || flow.awaiting?.runId || effect?.type !== "start-stage" || effect.id !== input.effectId) return item;
        const loaded = selected.flows[effect.workstream];
        const graph = loaded && "flow" in loaded ? loaded.flow : null;
        const gate = graph?.blocks.find((block) => block.kind === "gate" && block.purpose === "plan"
          && graph.links.some((link) => link.from === block.id && link.on === "approved" && link.to === effect.block));
        const check = gate && graph?.blocks.find((block) => block.kind === "decision" && block.point === "plancheck"
          && graph.links.some((link) => link.from === block.id && link.on === "yes" && link.to === gate.id));
        if (!check) return item;
        const seq = flow.seq + 1;
        const visit = `${id}:visit:${seq}:${effect.workstream}/${check.id}`;
        const { gateOutcome: _gate, planImport: _plan, ...rest } = flow;
        return save(id, { ...rest, seq, visit, block: check.id, clockFrom: at,
          lastResult: { ...(flow.lastResult ?? { outcome: null, note: "", planPath: null, files: [] }), failure: input.detail },
          pendingEffect: { id: `${id}:${seq}:0`, type: "decide", visit },
          awaiting: { kind: "decision", code: "decision-held", point: "plancheck", reason: input.detail, at } }, "working", at,
        { expectedRevision: revision, openVisit: { workstream: effect.workstream, stage: check.id, note: input.detail, runId: null },
          events: [{ operationId: `engine:${id}:${seq}:0`, at, event: {
            kind: "conductor", action: "stage-moved", actor: "conductor", text: input.detail,
            data: { from: `${effect.workstream}/${effect.block}`, to: `${effect.workstream}/${check.id}`, link: null },
          } }] });
      }
      if (input.type === "stage-attached" || input.type === "orphaned-stage" || input.type === "plan-approval-refused") {
        if (!flow?.awaiting || flow.takenOver || effect?.type !== "start-stage" || (!effect.started && input.type !== "plan-approval-refused")
          || effect.id !== input.effectId || flow.visit !== input.visit) return item;
        if (input.type === "stage-attached") {
          if ((flow.awaiting.runId ?? undefined) !== input.previous || flow.awaiting.runId === input.runId) return item;
          return save(id, { ...flow, awaiting: { ...flow.awaiting, runId: input.runId } }, item.status, at,
            { expectedRevision: revision, attachRunId: input.runId });
        }
        if (flow.awaiting.runId) return item;
        const code = input.type === "plan-approval-refused" ? "approval-missing" : "lead-never-started";
        return save(id, { ...flow, seq: flow.seq + 1, pendingEffect: null,
          awaiting: { kind: "escalation", code, reason: input.detail, at } }, "escalated", at,
        { expectedRevision: revision, events: [{ operationId: `engine:${id}:${flow.seq + 1}:0`, at, event: {
          kind: "conductor", action: "escalated", text: input.detail, actor: "conductor",
          data: { code, reason: input.detail, blockId: flow.block },
        } }] });
      }
      const related = admission ? await items.all() : undefined;
      const queued: { workstream: string; itemId: string; at: string }[] = [];
      const denials = new Map<string, CapacityDenial>();
      let waiters: Set<string> | undefined;
      if (admission) {
        const entries = await items.engineRouteEntries(projectId);
        if (input.type === "enter") {
          const entry = entries.find(({ item }) => item.id === id);
          if (!entry || entry.operationId !== input.receiptId || entry.target.workstream !== input.workstream
            || entryBlock(selected, entry) !== input.block || entry.item.visits[entry.identity.ordinal]?.at !== input.at) return item;
        }
        for (const entry of entries) if (entryBlock(selected, entry)) {
          queued.push({ workstream: entry.target.workstream, itemId: entry.item.id, at: entry.item.visits[entry.identity.ordinal]!.at });
        }
        if (capacity && (input.type === "enter" || input.type === "handoff-admitted")) {
          if (!prepared || !related || ownerProject !== projectId || (input.type === "handoff-admitted"
            && (before?.revision !== revision || flow?.visit !== input.visit || flow.pendingHandoff?.linkId !== input.linkId))) return item;
          const candidates = waitingCandidates(related, projectId, entries, selected.flows);
          waiters = new Set(candidates.map(({ itemId }) => itemId));
          const current = candidates.find(({ itemId }) => itemId === id);
          if (!current) return item;
          const result = await checkWaiter(capacity, projectId, selected, related, current, prepared);
          if (!result) return item;
          if (!result.ok) {
            denials.set(id, result);
            waitEvent = slotWait(item, current.workstreamId, result, clock());
            if (input.type === "enter" && (result.limit === "items" || result.limit === "settings")) onItemsFull?.();
          } else {
            for (const candidate of candidates) {
              if (compareAdmissions(candidate, current) >= 0) break;
              if (candidate.workstreamId !== current.workstreamId) continue;
              const earlier = await checkWaiter(capacity, projectId, selected, related, candidate, prepared);
              if (!earlier) return item; // A contender changed since its team was resolved.
              if (!earlier.ok) denials.set(candidate.itemId, earlier);
            }
          }
        }
      }
      if ((input.type === "stage-closed" || input.type === "command-result") && !item.flow?.pendingEffect?.started) return item;
      const outcome = flow?.gateOutcome;
      const gateAction = outcome && snapshot.gateActions?.[outcome.operationId];
      const held = flow?.held?.move;
      const next = gateAction?.next;
      const heldRelease = input.type === "resume" && outcome?.decision === "approved" && gateAction?.kind === "approved"
        && held && next && gateAction.projectId === projectId && gateAction.visit === flow?.visit && outcome.visit === flow.visit
        && gateAction.workstream === held.source.workstream && gateAction.block === held.source.block
        && next.workstream === held.target.workstream && next.block === held.target.block && next.linkId === held.linkId
        ? next.endHere === true : undefined;
      const context: FlowSet = { ...selected, itemId: id, projectId, at, holdReason: hold.held ? hold.reason : undefined, releaseEndHere: heldRelease,
        previousSeq: revision, workspacePath: item.workspacePath, items: related, queued, denials, waiters,
        caps: related && readCapacity(selected.settings, Object.keys(selected.flows), []).caps };
      const previous = input.type === "stage-closed" && "previous" in input ? input.previous : undefined;
      const observed = input.type === "stage-closed" && previous && flow?.awaiting?.runId === previous
        ? { ...flow, awaiting: { ...flow.awaiting, runId: input.runId } } : flow;
      const command = input.type === "exit-command-result" ? input : undefined;
      if (command && (!effect?.started || effect.type !== "evaluate-exit" || effect.how !== "command"
        || effect.id !== command.effectId || effect.visit !== command.visit || flow?.visit !== command.visit || flow.takenOver)) return item;
      const signal: EngineInput = input.type === "exit-command-result" ? {
        ...input, type: "exit-result", result: commandVerdict(input), detail: commandDetail(input.command, input),
      } : input;
      const result = step(context, observed, signal);
      if (signal.type === "stage-closed" && uiRuns && result.state && result.state !== flow) {
        const run = uiRuns.get(signal.runId);
        if (run?.uiLedger?.undo || run?.tasks.some(task => task.uiRetiring)) return item;
        if (run?.uiLedger?.resolutions.length) {
          const visit = currentVisit(item);
          if (!visit || run.status !== "closed" || run.endReason !== "lead-closed" || run.itemId !== id || run.projectId !== projectId
            || visit.at !== run.factoryVisit?.visitAt || visit.stage !== run.factoryVisit.blockId) return item;
          const sources = run.tasks.flatMap(task => task.uiCheck?.state === "passed"
            ? [{ taskId: task.id, check: task.uiCheck.check, resolutionGeneration: task.uiCheck.resolutionGeneration }] : []);
          if (sources.length) result.state.uiSource = { runId: run.id, visit: visit.at, sources };
        }
      }
      if (flow?.uiSource) {
        const run = uiRuns?.get(flow.uiSource.runId);
        if (!run || run.uiLedger?.undo || run.status !== "closed" || run.factoryVisit?.visitAt !== flow.uiSource.visit) return item;
      }
      if (owner) {
        const decided = result.events.find((event) => event.kind === "decision" && event.action === "decided");
        if (!decided) return;
        decided.operationId = `owner-decision:${owner.operationId}`;
        decided.data = { ...decided.data, operationId: owner.operationId };
      }
      if (command && signal.type === "exit-result" && result.state !== observed) result.events.unshift({
        operationId: `${command.effectId}:exit-command:finished`, at,
        kind: "command", action: command.timedOut ? "timed-out" : "finished", actor: "conductor",
        text: signal.detail, runId: flow?.awaiting?.runId,
        data: { command: command.command, exitCode: command.exitCode, durationMs: command.durationMs,
          ...(command.fileVerdict && { fileVerdict: signal.result }) } });
      if (input.type === "resume" && result.state?.pendingHandoff && flow?.held) {
        result.state = { ...result.state, pendingHandoff: { ...result.state.pendingHandoff, at: currentVisit(item)?.at ?? flow.held.since } };
      }
      // The queued visit's time identifies the entry; time spent waiting for a slot is not time in the block.
      if (input.type === "enter" && result.state && result.state !== flow) {
        result.state = { ...result.state, clockFrom: now.toISOString() };
      }
      const floor = pause.resume?.startedAt;
      if (floor && result.state && result.state !== item.flow && !result.state.takenOver
        && (!result.state.clockFrom || compareTimestamps(result.state.clockFrom, floor) < 0)) {
        result.state = { ...result.state, clockFrom: floor };
      }
      if (result.state === item.flow && !result.events.length && !result.visit) return item;
      if (input.type === "stage-closed" && (lateCode === "stage-time" || lateCode === "stalled") && result.state !== flow) {
        const finished = result.events.find((event) => event.kind === "team" && event.action === "finished");
        if (finished) finished.meta = lateCode === "stalled"
          ? "Arrived after stall watch escalated; the escalation was cleared."
          : "Arrived after the Escalate-after limit; the escalation was cleared.";
        // Give the exit check its own window so the next tick cannot immediately escalate again.
        if (result.state) result.state = { ...result.state, clockFrom: at };
      }
      if (result.state?.held && !flow?.held) {
        const { next, reason } = result.state.held;
        result.events.push({ kind: "conductor", action: "held", actor: "conductor", operationId: `held:${id}:${result.state.seq}`, at,
          text: `${itemLabel(item)} is held: ${reason === "paused" ? "the factory is paused" : "quiet hours"}`,
          data: { workstream: next.workstream, blockId: next.block } });
      }
      const opened = result.state?.visit !== flow?.visit && result.status === "needs" && result.state?.awaiting?.code === "gate-waiting";
      const nextFlow = result.state;
      const candidate = opened && nextFlow ? currentBlock(selected, nextFlow) : undefined;
      const skip = candidate?.kind === "gate" && !gateRequiresApproval(candidate, selected.settings.gates);
      noteGateWait(context, item, result);
      if (input.type === "decision-answer" && "result" in input && input.result && !input.off && driver && effect?.type === "ask-decision") {
        publication = driver.receipt(item, revision + 1, at, effect, input.result);
        for (const event of result.events) event.data = { ...event.data, decisionId: publication.decisionId };
      }
      const updated = await commitStep(save, item, revision, at, result,
        input.type === "stage-closed" ? { attachRunId: input.runId } : publication ? { decision: publication } : undefined, lease);
      const skipAt = input.type === "enter" ? now.toISOString() : at;
      const skipped = skip && skipOpenPlanGate({ ...context, at: skipAt }, updated);
      return skipped ? commitStep(save, updated, revision + 1, skipAt, skipped) : updated;
    });
    if (publication) await decisions!.record(publication);
    if (waitEvent) await writer.recordOnce(...waitEvent);
    return updated;
  }

  async function fencePredecessor(runId: string | null | undefined) {
    if (!replacement || !runId || replacement.runs.get(runId)?.status !== "active") return;
    await replacement.runs.mutate(runId, (run) => run.status !== "active" || run.stop || run.restarting ? run : {
      ...run, restarting: true, limitWait: [],
      members: run.members.map((member) => member.limit?.outcome === "waiting"
        ? { ...member, limit: undefined } : member),
    });
  }

  async function leadLimited(id: string, hit: LeadLimited) {
    if (!replacement) return;
    await items.withFlowLock(async (save) => {
      const snapshot = await items.routeSnapshot(id);
      const item = snapshot?.item;
      const flow = item?.flow;
      const effect = flow?.pendingEffect;
      const launch = snapshot?.launch;
      const runId = hit.runId ?? replacement.runs.leadRun(hit.leadId, true)?.id ?? null;
      if (!snapshot || !item || !flow || !item.projectId || !flow.block || !flow.workstream || flow.visit !== hit.visit
        || flow.takenOver || flow.held || isHeldForOwner(flow.awaiting) || ["ended", "shipped", "escalated"].includes(item.status)
        || effect?.type !== "start-stage" || !launch || (runId && replacement.runs.get(runId)?.stop)) return;
      const decision = hit.decision;
      if (decision && (decision.itemId !== id || decision.projectId !== item.projectId
        || decision.revision !== snapshot.revision + 1 && decision.decisionId !== launch.earlyLeadLimit?.decision?.decisionId)) return;
      if (!launch.receipt) {
        // The listener has verified the signed lead. Buffer only for its exact admission, never an old lead.
        if (hit.effectId !== launch.effectId || hit.successorRunId !== launch.successorRunId || launch.earlyLeadLimit) return;
        return save(id, flow, item.status, hit.at, { expectedRevision: snapshot.revision, launch: { ...launch, earlyLeadLimit: hit } });
      }
      if (!effect.started || flow.replacement || launch.receipt.kind !== "stage" || launch.receipt.leadId !== hit.leadId) return;
      const settledLaunch = launch.earlyLeadLimit ? { ...launch, earlyLeadLimit: undefined } : undefined;
      if (hit.to) {
        const intent: ReplacementIntent = { id: replacement.runs.newId(), visit: hit.visit, predecessorLeadId: hit.leadId,
          predecessorRunId: runId, successorRunId: replacement.runs.newId(), cause: "limit", origin: "auto",
          to: hit.to, state: "pending", at: hit.at, ...(decision && { decisionId: decision.decisionId }) };
        await save(id, { ...flow, replacement: intent }, item.status, hit.at, { expectedRevision: snapshot.revision, launch: settledLaunch, decision });
        await fencePredecessor(intent.predecessorRunId);
        return;
      }
      const code = hit.hold ? "decision-held" : "out-of-credits";
      const awaiting: ItemAwaiting = { kind: hit.hold ? "decision" : "escalation", code, reason: hit.reason, at: hit.at,
        ...(hit.hold && { point: "stuck" }), runId: flow.awaiting?.runId ?? runId ?? undefined,
        continuation: { kind: "same-stage", target: { workstream: flow.workstream, block: flow.block } } };
      await save(id, { ...flow, pendingEffect: null, awaiting, seq: flow.seq + 1 }, hit.hold ? "waiting" : "escalated", hit.at,
        { expectedRevision: snapshot.revision, decision, events: [{ operationId: `lead-limit:${hit.visit}:${hit.leadId}`, at: hit.at,
          event: { kind: "conductor", action: hit.hold ? "held" : "escalated", actor: "conductor", text: hit.reason, runId,
            data: { code, reason: hit.reason, blockId: flow.block, ...(decision && { decisionId: decision.decisionId }) } } }] });
      await fencePredecessor(awaiting.runId);
    });
    await mirror();
  }

  async function handle(id: string, input: EngineObservation | LeadLimited) {
    if (input.type === "lead-limited") return leadLimited(id, input).then(() => items.get(id));
    if (input.type === "stage-started" || input.type === "command-started") throw new Error("Launch acknowledgments must come from an engine reservation.");
    await mirror();
    const item = await items.get(id);
    if (input.type === "rejected-plan" && gateRecovery && item?.projectId && item.flow?.visit) {
      return gateRecovery.rejectedBuild({ itemId: id, projectId: item.projectId, visit: item.flow.visit,
        effectId: input.effectId, detail: input.detail });
    }
    const selected = item?.projectId ? await project(item.projectId) : null;
    if (!selected) return item;
    const updated = await transition(id, selected, input);
    await mirror();
    return updated;
  }

  /** Internal port for the verified owner registry, fenced at the F8 transition. */
  async function answerOwner(id: string, owner: OwnerDecisionCommand): Promise<WorkItem | undefined> {
    const selected = await project(owner.projectId);
    if (!selected) return;
    const updated = await transition(id, selected, { type: "decision", visit: owner.visit, answer: owner.answer, by: "owner", detail: owner.answer, owner });
    await mirror();
    return updated;
  }

  async function refuseLaunch(save: FlowSave, item: WorkItem, revision: number, at: string,
    code: ItemAwaiting["code"], reason: string, intent?: ReplacementIntent) {
    const flow = item.flow!;
    const seq = flow.seq + 1;
    const continuation = (code === "agent-off" || code === "out-of-credits" || code === "skill-missing") && flow.workstream && flow.block
      ? { kind: "same-stage" as const, target: { workstream: flow.workstream, block: flow.block } } : undefined;
    await save(item.id, { ...flow, seq, pendingEffect: null, ...(intent && { replacement: { ...intent, state: "failed" } }),
      awaiting: { kind: "escalation", code, reason, at, runId: flow.awaiting?.runId, continuation } }, "escalated", at,
    { expectedRevision: revision, events: [{ operationId: `engine:${item.id}:${seq}:0`, at,
      event: { kind: "conductor", action: "escalated", actor: "conductor", text: reason, data: { code, reason, blockId: flow.block } } }] });
  }

  async function replacementReady(save: FlowSave, item: WorkItem, revision: number, intent: ReplacementIntent, now: Date,
    quietHours: EngineProject["settings"]["quietHours"]) {
    if (!replacement || !await startAllowed({ state, quietHours }, item.projectId!, now, intent.origin === "auto" ? { cause: "limit" } : undefined)) return false;
    const at = now.toISOString();
    await fencePredecessor(intent.predecessorRunId);
    const busy = await replacement.busy(intent);
    if (!busy) return true;
    if (!intent.waitingSince) {
      await save(item.id, { ...item.flow!, replacement: { ...intent, waitingSince: at } }, item.status, at, { expectedRevision: revision });
    } else if (Date.parse(at) - Date.parse(intent.waitingSince) >= 10 * 60_000) {
      await refuseLaunch(save, item, revision, at, "out-of-credits", `${busy} did not stop within 10 minutes; the replacement did not start.`, intent);
    }
    return false;
  }

  async function acceptReplacement(save: FlowSave, item: WorkItem, revision: number, at: string,
    launch: FlowLaunch, receipt: Extract<LaunchReceipt, { kind: "stage" }>, intent: ReplacementIntent) {
    if (!replacement) throw new Error("Replacement settlement is not configured.");
    const { runs } = replacement;
    const old = runs.lead(intent.predecessorLeadId);
    const prior = intent.predecessorRunId ? runs.get(intent.predecessorRunId) : undefined;
    if (prior?.status === "active") await runs.mutate(prior.id, (run) => run.status !== "active" ? run : {
      ...endRun(run, { endReason: "replaced", now: at }), supersededBy: intent.successorRunId, restarting: undefined,
    });
    if (old && !old.closePending) await runs.patchLead(old.terminalId, { endedAt: old.endedAt ?? at, closePending: true });
    const flow = item.flow!;
    const { replacement: _, ...rest } = flow;
    await save(item.id, { ...rest, pendingEffect: { ...flow.pendingEffect!, started: true }, workspacePath: receipt.workspacePath,
      awaiting: flow.awaiting && { ...flow.awaiting, runId: undefined } }, item.status, at, {
      expectedRevision: revision, attachRunId: receipt.runId ?? null, launch: { ...launch, receipt },
      events: [{ operationId: `stage-restarted:${intent.id}`, at, event: {
        kind: "conductor", action: "stage-restarted", actor: "conductor",
        text: `Restarted ${flow.block} on ${modelKey(intent.to)}${receipt.skillWarnings ? `; ${receipt.skillWarnings}` : ""}`,
        runId: intent.successorRunId, data: { blockId: flow.block, from: old ? modelKey(old.runtime ?? old.team.lead) : "unknown",
          to: modelKey(intent.to), cause: intent.cause, ...(intent.decisionId && { decisionId: intent.decisionId }),
          ...(receipt.skillWarnings && { skillWarnings: receipt.skillWarnings }) },
      } }],
    });
  }

  async function retainFencedReceipt(id: string) {
    if (!commandReconcile) return;
    await items.withFlowLock(async (save, lease) => {
      const snapshot = await items.routeSnapshot(id);
      const effect = snapshot?.item.flow?.pendingEffect;
      if (!lease || !snapshot || !launchEffect(effect) || effect.type === "start-stage" || effect.started) return;
      const { item, revision, launch } = snapshot;
      const fence = launch?.admissionFence;
      if (!fence || launch.receipt || launch.effectId !== effect.id || launch.visit !== effect.visit || item.flow?.visit !== effect.visit
        || item.flow.takenOver || item.flow.held || item.status === "ended" || item.status === "shipped") return;
      const receipt = await commandReconcile({ item, effect, invocationId: fence.invocationId }, lease);
      if (!receipt) return;
      if (receipt.handle.context?.invocationId !== fence.invocationId) throw new Error("Command receipt does not match the durable dispatch fence.");
      await save(id, item.flow, item.status, clock(), { expectedRevision: revision, launch: { ...launch, receipt } });
    });
  }

  async function applyLaunch(id: string, selected: EngineProject, recoverOnly = false) {
    if (stopped || !start || inFlight.has(id) || pendingCancellations.has(id)) return;
    inFlight.add(id);
    try {
      let deferred: LeadLimited | undefined;
      let waitEvent: [string, FactoryWriteEvent, string] | undefined;
      const before = capacity && !recoverOnly ? await items.routeSnapshot(id) : undefined;
      const pending = before?.item.flow?.pendingEffect;
      const intended = before?.item.flow?.replacement;
      if (before && launchEffect(pending) && !await validateLaunch(before.item, pending)) return;
      const prepare = before && pending?.type === "start-stage" && (!pending.started || intended?.state === "pending")
        && (before.launch?.effectId !== pending.id || before.launch.visit !== pending.visit || before.launch.successorRunId !== intended?.successorRunId);
      const ref = prepare ? stageTeamRef(selected, pending) : undefined;
      const agent = (intended?.to ?? (pending?.type === "start-stage" ? pending.model : undefined))?.agent;
      const demand = prepare ? await resolveDemand(selected.root, ref, resolveTeam, agent) : undefined;
      const reservation = await items.withFlowLock(async (save, lease) => {
        if (stopped) return;
        let snapshot = await items.routeSnapshot(id);
        if (!snapshot?.item.projectId || !snapshot.item.flow) return;
        const projectId = snapshot.item.projectId;
        const now = new Date(clock());
        const { quietHours, stamped } = await reconcileQuiet(projectId, selected, now, save, lease);
        if (stamped) snapshot = (await items.routeSnapshot(id))!;
        const { item, revision, launch } = snapshot;
        const flow = item.flow!;
        const effect = flow.pendingEffect;
        const intent = flow.replacement;
        if (!intent && effect?.started && launch?.receipt?.kind === "stage" && launch.earlyLeadLimit?.leadId === launch.receipt.leadId) {
          deferred = launch.earlyLeadLimit;
          return;
        }
        if (item.status === "shipped" || item.status === "ended" || item.status === "escalated" || flow.takenOver || flow.held || flow.pendingHandoff
          || isHeldForOwner(flow.awaiting) || !launchEffect(effect) || flow.visit !== effect.visit || (effect.started && !intent)
          || (intent && (effect.type !== "start-stage" || intent.visit !== flow.visit || intent.state !== "pending" || !replacement
            || (intent.predecessorRunId && replacement.runs.get(intent.predecessorRunId)?.stop)))) return;
        if (!await validateLaunch(item, effect)) return;
        const successorRunId = intent?.successorRunId;
        const recovering = launch?.effectId === effect.id && launch.visit === effect.visit && launch.successorRunId === successorRunId;
        const at = now.toISOString();
        if (!recovering && (recoverOnly || (intent
          ? !await replacementReady(save, item, revision, intent, now, quietHours)
          : !await startAllowed({ state, quietHours }, projectId, now)))) return;
        const current = selected.reload ? await selected.reload() : selected;
        const invalidSettings = !current && !(await readFactorySettings(selected.root)).ok;
        const block = current && currentBlock(current, flow);
        const canStart = Boolean(block && (effect.type === "run-command" ? block.kind === "command"
          : block.kind === "team" && (effect.type === "start-stage" || block.exit.by === "command")));
        const options = effect.type === "start-stage" ? { model: intent?.to ?? effect.model, cause: intent?.cause ?? effect.cause, successorRunId } : {};
        if (effect.type !== "start-stage" && commandAdmission && (!recovering || launch.admissionWait || launch.admissionFence)) {
          if (!lease) return;
          const reconcile = !!(recovering && launch.admissionFence && recoverOnly);
          if (recovering && launch.admissionFence && launch.receipt?.kind === "command") {
            if (!current || !canStart) return;
            return { item, effect, project: current, admittedAt: launch.at, recovering: false, canStart, invalidSettings, intent,
              admittedReceipt: launch.receipt };
          }
          if (!reconcile && (!current || !canStart || recoverOnly
            || !await startAllowed({ state, quietHours }, projectId, now))) return;
          const waiting = (recovering ? launch.admissionWait ?? launch.admissionFence : undefined) ?? { invocationId: randomUUID(), since: at };
          const seed = { effectId: effect.id, visit: effect.visit, at: recovering ? launch.at : at };
          let currentRevision = revision;
          if (!recovering) {
            await save(id, flow, item.status, at, { expectedRevision: currentRevision++, launch: { ...seed, admissionWait: waiting } });
          }
          const request = { item, effect, project: current ?? selected, admittedAt: at };
          let fenced = !!(recovering && launch.admissionFence);
          const admittedReceipt = await commandAdmission(request, lease, {
            invocationId: waiting.invocationId,
            state: reconcile ? "reconcile" : fenced ? "fenced" : "waiting",
            persistFence: async () => {
              if (fenced || reconcile) throw new Error("Command dispatch is already fenced.");
              await save(id, flow, item.status, at, { expectedRevision: currentRevision++, launch: { ...seed, admissionFence: { ...waiting, admittedAt: clock() } } });
              fenced = true;
            },
          });
          if (!admittedReceipt) return;
          if (!fenced || admittedReceipt.handle.context?.invocationId !== waiting.invocationId) {
            throw new Error("Command receipt does not match the durable dispatch fence.");
          }
          return { ...request, recovering: false, canStart, invalidSettings, intent, admittedReceipt };
        }
        if (recovering) {
          const interpreted = interpretVisit(current ?? selected, flow);
          const entry = flow.workstream && interpreted.flows[flow.workstream];
          if ((!entry || "error" in entry) && !intent) return;
          return { item, effect, project: interpreted, admittedAt: launch.at, recovering, canStart, invalidSettings, intent, ...options };
        }
        if (invalidSettings) return refuseLaunch(save, item, revision, at, "flow-problems", "invalid_settings: The factory settings could not be read.", intent);
        if (!current || !canStart) return;
        if (capacity && effect.type === "start-stage") {
          if (!prepare || pending.id !== effect.id || pending.visit !== effect.visit || current.root !== selected.root
            || ref !== stageTeamRef(current, effect) || agent !== (intent?.to ?? effect.model)?.agent || intended?.id !== intent?.id) return;
          if (!intent) {
            const result = await capacity(item.projectId!, effect.workstream, { stage: true, itemId: item.id,
              agents: demand?.agents, project: { root: current.root, workstreams: Object.keys(current.flows) } });
            if (!result.ok) {
              waitEvent = slotWait(item, effect.workstream, result, at);
              return;
            }
            if (demand?.error) return refuseLaunch(save, item, revision, at, "flow-problems", demand.error.message);
          }
        }
        const launched = effect.type === "start-stage" && !intent ? { ...flow, clockFrom: at } : flow;
        await save(id, launched, item.status, at, { expectedRevision: revision,
          launch: { effectId: effect.id, visit: effect.visit, at, successorRunId, kickoffAgents: demand?.agents } });
        return { item: { ...item, flow: launched }, effect, project: current, admittedAt: at, launchRevision: revision + 1, recovering, canStart, invalidSettings,
          intent, resolvedTeam: demand?.resolvedTeam, ...options };
      });
      if (!reservation) {
        if (waitEvent) await writer.recordOnce(...waitEvent);
        if (deferred) await leadLimited(id, deferred);
        else await mirror();
        return;
      }
      const { effect, intent } = reservation;
      if (!await validateLaunch(reservation.item, effect)) return;
      const known = "admittedReceipt" in reservation && reservation.admittedReceipt
        ? { status: "accepted" as const, receipt: reservation.admittedReceipt }
        : reservation.recovering ? await lookup?.(reservation) ?? { status: "indeterminate" as const } : { status: "not-accepted" as const };
      let receipt: LaunchReceipt | undefined;
      let refusal: string | undefined;
      let stageRefusal: StageRefused["code"] = "lead-never-started";
      if (known.status === "accepted") receipt = known.receipt;
      else if (known.status === "indeterminate") {
        refusal = `Orca launch acceptance is indeterminate for ${effect.type === "start-stage" ? "this stage" : "this command"}; no second launch was attempted.`;
      } else {
        if (reservation.invalidSettings) {
          refusal = "invalid_settings: The factory settings could not be read.";
          stageRefusal = "invalid_settings";
        } else {
          if (!reservation.canStart) return; // A proven-unaccepted reservation cannot retry against a broken graph.
          if (intent && reservation.recovering) {
            if (recoverOnly) return; // Check quiescence once, in the normal sweep.
            const ready = await items.withFlowLock(async (save, lease) => {
              let snapshot = await items.routeSnapshot(id);
              if (!snapshot?.item.projectId) return false;
              const now = new Date(clock());
              const { quietHours, stamped } = await reconcileQuiet(snapshot.item.projectId, selected, now, save, lease);
              if (stamped) snapshot = await items.routeSnapshot(id);
              const flow = snapshot?.item.flow;
              if (!snapshot || !flow || flow.takenOver || flow.held || flow.replacement?.id !== intent.id
                || flow.replacement.state !== "pending" || flow.visit !== intent.visit || isHeldForOwner(flow.awaiting)
                || ["escalated", "shipped", "ended"].includes(snapshot.item.status)
                || (intent.predecessorRunId && replacement?.runs.get(intent.predecessorRunId)?.stop)) return false;
              return replacementReady(save, snapshot.item, snapshot.revision, flow.replacement, now, quietHours);
            });
            if (!ready) {
              await mirror();
              return;
            }
          }
          try {
            if (!await validateLaunch(reservation.item, reservation.effect)) return;
            receipt = await start(reservation);
          } catch (error) {
            if (error instanceof CommandStartDeferred && "launchRevision" in reservation && effect.type !== "start-stage") {
              const { item, admittedAt, launchRevision } = reservation;
              await cancelUnstarted(id, () => error.cancel(async () => {
                try {
                  await items.setFlowState(id, item.flow, item.status, clock(), { expectedRevision: launchRevision,
                    cancelCommandLaunch: { effectId: effect.id, visit: effect.visit, at: admittedAt } });
                } catch (stale) {
                  if (!(stale instanceof FlowRevisionMismatchError)) throw stale;
                }
              }));
              return;
            }
            if (!(error instanceof CommandRefused || error instanceof StageRefused)) throw error; // may already have reached the host
            refusal = error.message;
            if (error instanceof StageRefused) stageRefusal = error.code;
          }
        }
      }
      let closeLeadId: string | undefined;
      await items.withFlowLock(async (save) => {
        const snapshot = await items.routeSnapshot(id);
        const current = snapshot?.item.flow;
        if (!snapshot || !current || current.takenOver || current.visit !== effect.visit || current.pendingEffect?.id !== effect.id
          || (!intent && current.pendingEffect.started) || snapshot.launch?.effectId !== effect.id || snapshot.launch.visit !== effect.visit
          || (intent && (current.replacement?.id !== intent.id || snapshot.launch.successorRunId !== intent.successorRunId))) return;
        const { item, revision, launch } = snapshot;
        const at = clock();
        if (receipt?.kind === "stage" && launch.earlyLeadLimit?.leadId === receipt.leadId) deferred = launch.earlyLeadLimit;
        if (intent && receipt?.kind === "stage" && (!receipt.runId || receipt.runId === intent.successorRunId)) {
          await acceptReplacement(save, item, revision, at, launch, receipt, intent);
          closeLeadId = intent.predecessorLeadId;
        } else if (!intent && receipt && (receipt.kind === "stage") === (effect.type === "start-stage")) {
          const input = receipt.kind === "stage" ? { type: "stage-started" as const, runId: receipt.runId, skillWarnings: receipt.skillWarnings }
            : { type: "command-started" as const };
          const result: StepResult = effect.type === "evaluate-exit" && receipt.kind === "command"
            ? { state: { ...current, pendingEffect: { ...effect, started: true } }, status: item.status, effects: [], visit: null,
              events: [{ operationId: `${effect.id}:exit-command:started`, at, kind: "command", action: "started", actor: "conductor",
                text: "Stage exit command started", runId: effect.runId, data: { command: stageExitCommand(current, reservation.project) ?? null, line: receipt.handle.line } }] }
            : step({ ...reservation.project, itemId: id, projectId: item.projectId, at }, current, { ...input, effectId: effect.id, visit: effect.visit });
          if (!result.state || result.state === current) return;
          if (receipt.kind === "stage") result.state.workspacePath = receipt.workspacePath;
          else for (const event of result.events) if (event.kind === "command" && event.action === "started") {
            event.data = { ...event.data, line: receipt.handle.line };
          }
          const wait = launch.admissionFence;
          if (receipt.kind === "command" && wait && result.state) {
            const visitAt = currentVisit(item)?.at;
            if (visitAt) {
              const floor = Math.max(Date.parse(visitAt), current.clockFrom ? Date.parse(current.clockFrom) : 0);
              const end = Math.max(Date.parse(wait.since), Date.parse(wait.admittedAt ?? at));
              const shifted = floor + Math.max(0, end - Math.max(floor, Date.parse(wait.since)));
              result.state = { ...result.state, clockFrom: new Date(shifted).toISOString() };
            }
          }
          await commitStep(save, item, revision, at, result, { launch: { ...launch, receipt },
            ...(receipt.kind === "stage" && receipt.runId ? { attachRunId: receipt.runId } : {}) });
        } else {
          const reason = refusal ?? "Orca returned a launch receipt for a different effect type.";
          const code = effect.type !== "start-stage" || stageRefusal === "invalid_settings" ? "flow-problems"
            : intent && known.status !== "indeterminate" && stageRefusal !== "agent-off" ? "out-of-credits" : stageRefusal;
          await refuseLaunch(save, item, revision, at, code, reason, intent);
        }
      });
      if (closeLeadId) await replacement?.closeLead(closeLeadId);
      if (deferred) await leadLimited(id, deferred);
      else await mirror();
    } finally {
      inFlight.delete(id);
    }
  }

  async function observeItem(id: string) {
    if (!observe) return;
    const snapshot = await items.routeSnapshot(id);
    if (snapshot?.item.flow?.pendingEffect?.type !== "start-stage" || !snapshot.item.projectId) return;
    const selected = await project(snapshot.item.projectId);
    if (!selected) return;
    const signal = await observation(snapshot, selected);
    if (signal) {
      await mirror();
      await transition(id, selected, signal);
      await mirror();
    }
  }

  async function observation(snapshot: NonNullable<Awaited<ReturnType<WorkItems["routeSnapshot"]>>>, selected: EngineProject) {
    let active = snapshot;
    const flow = snapshot.item.flow;
    if (!observe || !flow?.pendingEffect || flow.replacement?.state === "pending"
      || (snapshot.item.status === "escalated" && flow.awaiting?.code !== "stage-time" && flow.awaiting?.code !== "stalled")) return null;
    if (flow.pendingEffect.type === "decide" && !flow.pendingEffect.started) {
      const admitted = await items.withFlowLock(async (save, lease) => {
        let fresh = await items.routeSnapshot(snapshot.item.id);
        if (!fresh?.item.projectId) return;
        const projectId = fresh.item.projectId;
        const now = new Date(clock());
        const { quietHours, stamped } = await reconcileQuiet(projectId, selected, now, save, lease);
        if (stamped) fresh = await items.routeSnapshot(snapshot.item.id);
        const pending = fresh?.item.flow?.pendingEffect;
        if (!fresh?.item.projectId || fresh.item.status === "escalated" || !fresh.item.flow || pending?.type !== "decide"
          || pending.id !== flow.pendingEffect?.id || fresh.item.flow.visit !== pending.visit) return;
        if (pending.started) return { snapshot: fresh, project: selected };
        const at = now.toISOString();
        if (!await startAllowed({ state, quietHours }, projectId, now)) return;
        const current = selected.reload ? await selected.reload() : selected;
        if (!current || currentBlock(current, fresh.item.flow)?.kind !== "decision") return;
        const item = await save(fresh.item.id, { ...fresh.item.flow, pendingEffect: { ...pending, started: true } }, fresh.item.status, at,
          { expectedRevision: fresh.revision });
        return { snapshot: { ...fresh, item }, project: current };
      });
      if (!admitted) return null;
      active = admitted.snapshot;
      selected = admitted.project;
    }
    // Command polling can close its terminal. Defer that and other graph-driven work until the current visit is valid.
    const stage = flow.pendingEffect.type === "start-stage" && flow.pendingEffect.started;
    if (!stage && !currentBlock(selected, flow)) return null;
    const effect = flow.pendingEffect;
    if (driver && effect.type === "ask-decision") {
      const completed = answers.get(effect.id);
      if (completed) {
        answers.delete(effect.id);
        return completed;
      }
      if (completed === undefined) {
        if (decisionBinding(selected, flow, effect.question.point) !== effect.binding
          && resolvePoint(effect.question.point, selected.settings).mode !== "off") {
          return { type: "decision", by: "fallback", answer: null, visit: effect.visit, detail: "Decision settings changed." } as const;
        }
        answers.set(effect.id, null);
        // The persisted effect owns recovery. Never wait for a model on the engine tick.
        void driver.answer(active.item, active.revision, selected, effect).then(answer => answers.set(effect.id, answer));
      }
      return null;
    }
    const signal = await observe(active.item, stage ? interpretVisit(selected, flow) : selected, active.launch);
    if (!driver || !signal || !["decision", "exit-result", "command-result", "exit-command-result"].includes(signal.type)) return signal;
    const receipt = active.launch?.receipt;
    const executionId = receipt?.kind === "command" ? receipt.handle.context?.invocationId : undefined;
    if (signal.type === "exit-command-result") {
      const prepared = await driver.prepare(active.item, selected, { ...signal, type: "command-result" }, executionId);
      return prepared.type === "ask-decision" ? prepared : signal;
    }
    if (signal.type === "decision" || signal.type === "exit-result" || signal.type === "command-result") {
      return driver.prepare(active.item, selected, signal, executionId);
    }
    return signal;
  }

  function recoverOwnerFence({ flow }: WorkItem) {
    const awaiting = flow?.awaiting;
    if (!flow?.takenOver && (awaiting?.code === "out-of-credits" || isHeldForOwner(awaiting))) {
      return fencePredecessor(awaiting?.runId);
    }
  }

  async function recoverOperations() {
    await (gateRecovery ? gateRecovery.recover() : mirror());
    await routing?.drain();
  }

  async function recover() {
    // Restore the run-side fence before the worker accepts agent commands, even if quiet recovery fails.
    if (replacement) for (const item of await items.all()) await recoverOwnerFence(item);
    await recoverQuiet();
    await recoverOperations();
  }

  async function resume(projectId: string, operationId: string, notify = true,
    source?: Parameters<FactoryState["beginResume"]>[3], guard?: Parameters<FactoryState["beginResume"]>[4]) {
    await (gateRecovery ? gateRecovery.recover() : mirror());
    const begun = await state.beginResume(projectId, operationId, clock(), source, guard);
    if (!begun.ok || begun.state?.resume?.operationId !== operationId) return begun;
    const done = await items.withFlowLock(async (save, lease) => {
      if (!lease) throw new Error("Resume needs the live namespace admission lock.");
      const pause = await readPause(state, projectId);
      if (pause.resume?.operationId === operationId) {
        const floor = pause.resume.startedAt;
        const ordered = (await items.all()).filter((item) => item.projectId === projectId && item.flow
          && !item.flow.takenOver && item.status !== "ended" && item.status !== "shipped")
          .sort((a, b) => compareAdmissions({ at: currentVisit(a)?.at ?? a.createdAt, itemId: a.id },
            { at: currentVisit(b)?.at ?? b.createdAt, itemId: b.id }));
        // A held continuation already persists its exact target. Preserve it until clearance,
        // even at occupied destinations; the next running sweep drains the same ordered set.
        for (const item of ordered) {
          if (item.flow!.clockFrom && compareTimestamps(item.flow!.clockFrom, floor) >= 0) continue;
          const snapshot = await items.routeSnapshot(item.id);
          if (!snapshot) continue;
          await save(item.id, { ...item.flow!, clockFrom: floor }, item.status, clock(), { expectedRevision: snapshot.revision });
        }
      }
      return state.finishResume(projectId, operationId, clock(), lease);
    });
    await mirror();
    if (notify && done.ok && done.changed) await runTickHooks();
    return done;
  }

  /** One failure never skips the tick hooks: they also end dead leads, close orphaned runs and archive. */
  async function sweep() {
    const errors: unknown[] = [];
    try {
      await sweepFactory(errors);
    } catch (error) {
      errors.push(error);
    }
    try {
      await runTickHooks();
    } catch (error) {
      errors.push(error);
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "Workstream tick had failures.");
  }

  async function sweepFactory(errors: unknown[]) {
    async function attempt(action: () => Promise<void>): Promise<boolean> {
      try {
        await action();
        return true;
      } catch (error) {
        errors.push(error);
        return false;
      }
    }
    async function restoreOwnerFences(candidates: readonly WorkItem[]) {
      for (const item of candidates) {
        const fence = recoverOwnerFence(item);
        if (fence) await attempt(() => fence);
      }
    }
    for (const [id, cancel] of pendingCancellations) {
      await attempt(() => cancelUnstarted(id, cancel));
    }
    if (!await attempt(recoverQuiet)) {
      if (replacement) await restoreOwnerFences(await items.all());
      return;
    }
    if (!await attempt(recoverOperations)) return;
    let all = await items.all();
    const projects = new Map<string, EngineProject | null>();
    for (const { projectId } of all) if (projectId && !projects.has(projectId)) {
      await attempt(async () => {
        const reconcile = await prepareReconcile?.(projectId);
        projects.set(projectId, reconcile ? await items.withFlowLock(reconcile) : prepareReconcile ? null : await project(projectId));
      });
      if (!projects.has(projectId)) projects.set(projectId, null);
    }
    if (prepareReconcile) {
      await mirror();
      all = await items.all();
    }
    // Finish parking a predecessor if the item write committed before the run fence did.
    if (replacement) await restoreOwnerFences(all);
    const interrupted = new Set<string>();
    for (const { id, projectId, flow } of all) {
      const selected = projectId ? projects.get(projectId) : null;
      if (!launchEffect(flow?.pendingEffect) || (flow.pendingEffect.started && !flow.replacement)) continue;
      if (!await attempt(async () => {
        await retainFencedReceipt(id);
        if (selected) await applyLaunch(id, selected, true);
      })) interrupted.add(id);
    }
    // Observe in-flight work before admitting new effects. Automatic replacement is the same try.
    const queuedDecisions = new Map<string, string>();
    for (const { id, projectId, flow, status } of all) {
      const selected = projectId ? projects.get(projectId) : null;
      if (!selected || !flow || flow.takenOver || status === "ended" || status === "shipped" || interrupted.has(id)) continue;
      const pending = flow.pendingEffect;
      if (pending?.type === "decide" && !pending.started) queuedDecisions.set(id, pending.id);
      await attempt(async () => {
        await mirror();
        if (flow.replacement?.origin === "auto") await applyLaunch(id, selected);
        if (!observe) return;
        const snapshot = await items.routeSnapshot(id);
        const effect = snapshot?.item.flow?.pendingEffect;
        // Non-command exit checks are observations of a closed stage, not new starts.
        if (!snapshot || !effect || (!effect.started && (effect.type !== "evaluate-exit" || effect.how === "command"))) return;
        const signal = await observation(snapshot, selected);
        if (signal) await transition(id, selected, signal);
      });
    }
    const controls = await state.readFactoryState();
    if (!controls.ok) {
      // Starts and resumes stay blocked; the caller still runs the tick hooks.
      errors.push(new StartHoldError(controls.error.path, controls.error.message));
      return;
    }
    for (const [projectId, { resume: pending }] of Object.entries(controls.state.projects)) {
      if (pending) await attempt(async () => {
        const result = await resume(projectId, pending.operationId, false);
        if (!result.ok) throw new Error(result.error.message);
      });
    }
    all = await items.all();
    for (const [projectId, selected] of projects) {
      const control = Object.hasOwn(controls.state.projects, projectId) ? controls.state.projects[projectId] : undefined;
      // Preserve F9's one-tick Resume barrier; expiry has no owner Resume operation.
      if (!selected || control?.resume) continue;
      let allowed = false;
      await attempt(async () => { allowed = await startAllowed({ state, quietHours: selected.settings.quietHours }, projectId, new Date(clock())); });
      if (!allowed) continue;
      const contenders: { id: string; at: string; input?: EngineObservation }[] = [];
      for (const item of all) {
        const { id, projectId: owner, flow } = item;
        if (owner !== projectId || !flow || flow.takenOver || interrupted.has(id)) continue;
        if (flow.held) {
          contenders.push({ id, at: currentVisit(item)?.at ?? flow.held.since, input: { type: "resume" } });
          continue;
        }
        if (item.status === "needs" && flow.awaiting?.code === "gate-waiting") {
          contenders.push({ id, at: flow.awaiting.at, input: { type: "skip-plan-gate" } });
        }
        const handoff = flow.pendingHandoff;
        if (handoff && flow.visit) contenders.push({ id, at: handoff.at, input: { type: "handoff-admitted", visit: flow.visit, linkId: handoff.linkId } });
        else if (flow.pendingEffect && !flow.pendingEffect.started && flow.replacement?.origin !== "auto") {
          contenders.push({ id, at: currentVisit(item)?.at ?? item.createdAt });
        } else if (flow.replacement?.origin === "owner-retry" && flow.replacement.state === "pending") {
          contenders.push({ id, at: currentVisit(item)?.at ?? item.createdAt });
        }
      }
      for (const entry of await items.engineRouteEntries(projectId)) {
        const block = entryBlock(selected, entry);
        if (!block) continue;
        const at = entry.item.visits[entry.identity.ordinal]!.at;
        contenders.push({ id: entry.item.id, at, input: { type: "enter", receiptId: entry.operationId, workstream: entry.target.workstream, block, at } });
      }
      contenders.sort((a, b) => compareAdmissions({ at: a.at, itemId: a.id }, { at: b.at, itemId: b.id }));
      let itemsFull = false;
      for (const { id, input } of contenders) {
        if (stopped) break;
        if (itemsFull && input?.type === "enter") continue;
        await attempt(async () => {
          await mirror();
          if (input) await transition(id, selected, input, () => { itemsFull = true; });
          await mirror();
          await applyLaunch(id, selected);
          // Entry into a decision block and evaluating it are separate tick steps.
          const queued = queuedDecisions.get(id);
          if (!queued) return;
          const snapshot = await items.routeSnapshot(id);
          const effect = snapshot?.item.flow?.pendingEffect;
          if (!snapshot || effect?.type !== "decide" || effect.started || effect.id !== queued) return;
          const signal = await observation(snapshot, selected);
          if (!signal) return;
          await transition(id, selected, signal);
          await mirror();
          await applyLaunch(id, selected);
        });
      }
    }
    await mirror();
  }

  return {
    handle, answerOwner, resume, recover, observeItem, runTickHooks, consumeRecovery,
    validateLaunch, replayUiHandoff, attachUi(checks: NonNullable<typeof ui>) { ui = checks; },
    /** Lets a launch in progress finish and be recorded; everything else waits for the next start. */
    stop() { stopped = true; },
    tick: () => stopped ? ticking ?? Promise.resolve() : ticking ??= sweep().finally(() => { ticking = undefined; }),
    onTick(name: string, listener: () => void | Promise<void>) {
      listeners.set(name, listener);
      return () => { if (listeners.get(name) === listener) listeners.delete(name); };
    },
  };
}
