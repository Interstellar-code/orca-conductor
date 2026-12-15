import { compareAdmissions, step, type Effect, type EngineInput, type FlowSet, type StepResult } from "../shared/engine";
import type { Run } from "../shared/collab";
import { evaluateStageExit } from "../shared/exit-checks";
import { gateRequiresApproval } from "../shared/gates";
import type { PendingEngineEffect } from "../shared/item-flow";
import { compareTimestamps, currentVisit, itemLabel, type WorkItem } from "../shared/work-items";
import { CommandRefused, type CommandRunner } from "./commands";
import type { FactoryState } from "./factory-state";
import type { FactoryWriter } from "./factory-writer";
import { StartHoldError, startAllowed } from "./gates-settings";
import { skipOpenPlanGate } from "./gates";
import { StageRefused } from "./stage-runner";
import type { Store } from "./store";
import type { EngineRouteEntry, FlowCommit, FlowLaunch, FlowSave, WorkItems } from "./work-items";

export type LaunchReceipt = NonNullable<FlowLaunch["receipt"]>;

type LaunchEffect = Extract<Effect, { type: "start-stage" | "run-command" }> | (Extract<Effect, { type: "evaluate-exit" }> & { how: "command" });
type EffectIdentity = { effectId: string; visit: string; at?: string };
export interface OwnerDecisionCommand {
  projectId: string;
  operationId: string;
  awaitingAt: string;
  visit: string;
  answer: "yes" | "no";
}
type EngineObservation = EngineInput
  | (Extract<EngineInput, { type: "decision" }> & { owner: OwnerDecisionCommand })
  | ({ type: "stage-attached"; runId: string; previous?: string } & EffectIdentity)
  | (Extract<EngineInput, { type: "stage-closed" }> & { previous?: string })
  | ({ type: "orphaned-stage"; detail: string } & EffectIdentity)
  | ({ type: "plan-approval-refused"; detail: string } & EffectIdentity)
  | ({ type: "exit-command-result"; exitCode: number | null; durationMs: number; timedOut: boolean; command: string } & EffectIdentity)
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
}

export type LaunchLookup = { status: "accepted"; receipt: LaunchReceipt } | { status: "not-accepted" | "indeterminate" };
export interface EngineDeps {
  items: WorkItems;
  state: Pick<FactoryState, "isPaused" | "readFactoryState" | "beginResume" | "finishResume">;
  writer: Pick<FactoryWriter, "recordOnce">;
  clock: () => string;
  project: (projectId: string) => Promise<EngineProject | null>;
  prepareReconcile?: (projectId: string) => Promise<((save: FlowSave) => Promise<EngineProject | null>) | null>;
  routing?: { drain(): Promise<void> };
  start?: (request: LaunchRequest) => Promise<LaunchReceipt>;
  lookup?: (request: LaunchRequest) => Promise<LaunchLookup>;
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
    if (!effect || !flow || flow.takenOver || flow.visit !== effect.visit) return null;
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
        return { ...key, type: "orphaned-stage", detail: "The factory lead ended before starting its stage run." };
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
        return run ? { ...key, type: "exit-result", ...evaluateStageExit(run, effect.how, project.settings, (id) => runs.get(id)) } : null;
      }
    }
    if (effect.started && receipt?.kind === "command" && commands) {
      const result = await commands.poll(receipt.handle);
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

/** Namespace writes serialize item/visit transitions; host effects and audit mirrors never run under that lock. */
export function createEngine({ items, state, writer, project, prepareReconcile, routing, start, lookup, observe, gateRecovery, clock }: EngineDeps) {
  const listeners = new Map<string, () => void | Promise<void>>();
  let mirroring: Promise<void> | undefined;
  let ticking: Promise<void> | undefined;
  const inFlight = new Set<string>();

  function mirror() {
    return mirroring ??= items.replayFlowEvents((id, event, at) => writer.recordOnce(id, event, at)).finally(() => { mirroring = undefined; });
  }

  async function pauseOf(projectId: string) {
    const pause = await state.isPaused(projectId);
    if (!pause.ok) throw new StartHoldError(pause.error.path, pause.error.message);
    return pause;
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
    item: WorkItem, revision: number, at: string, result: StepResult, extra?: Pick<FlowCommit, "launch" | "attachRunId">) {
    const source = item.flow;
    const events = result.events.map(({ operationId, at, ...event }) => ({
      operationId, at, event: event.kind === "command" && source?.workstream && source.block
        ? { ...event, data: { ...event.data, workstream: source.workstream, blockId: source.block } } : event,
    }));
    return save(item.id, result.state, result.status, at, { expectedRevision: revision, ...result.visit, events, ...extra });
  }

  async function transition(id: string, selected: EngineProject, input: EngineObservation): Promise<WorkItem | undefined> {
    return items.withFlowLock(async (save) => {
      const snapshot = await items.routeSnapshot(id);
      if (!snapshot?.item.projectId) return;
      const { item, revision } = snapshot;
      const projectId = item.projectId!;
      if (item.status === "ended" || item.status === "shipped") return item;
      const pause = await pauseOf(projectId);
      const admission = input.type === "enter" || input.type === "handoff-admitted" || input.type === "returned"
        || input.type === "resume" || input.type === "skip-plan-gate";
      if (pause.paused && (admission || (input.type === "gate-resolved" && input.decision === "skipped"))) return item;
      const at = input.at ?? clock();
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
      // A stage that closes after the Escalate-after limit is observed normally and clears the escalation (#138).
      if (flow?.awaiting?.code === "stage-time" && input.type !== "block-removed" && input.type !== "stage-closed") return item;
      if (pause.paused && input.type === "decision" && input.by !== "owner" && effect?.type === "decide" && !effect.started) return item;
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
      const context: FlowSet = { ...selected, itemId: id, projectId, at, paused: pause.paused, releaseEndHere: heldRelease,
        previousSeq: revision, workspacePath: item.workspacePath, items: related, queued };
      const previous = input.type === "stage-closed" && "previous" in input ? input.previous : undefined;
      const observed = input.type === "stage-closed" && previous && flow?.awaiting?.runId === previous
        ? { ...flow, awaiting: { ...flow.awaiting, runId: input.runId } } : flow;
      const command = input.type === "exit-command-result" ? input : undefined;
      if (command && (!effect?.started || effect.type !== "evaluate-exit" || effect.how !== "command"
        || effect.id !== command.effectId || effect.visit !== command.visit || flow?.visit !== command.visit || flow.takenOver)) return item;
      const signal: EngineInput = input.type === "exit-command-result" ? {
        ...input, type: "exit-result", result: input.timedOut || input.exitCode === null ? "unclear" : input.exitCode === 0 ? "pass" : "fail",
        detail: input.exitCode === null ? `${input.command} did not return an exit code` : `${input.command} exited ${input.exitCode}`,
      } : input;
      const result = step(context, observed, signal);
      if (owner) {
        const decided = result.events.find((event) => event.kind === "decision" && event.action === "decided");
        if (!decided) return;
        decided.operationId = `owner-decision:${owner.operationId}`;
        decided.data = { ...decided.data, operationId: owner.operationId };
      }
      if (command && result.state !== observed) result.events.unshift({ operationId: `${command.effectId}:exit-command:finished`, at,
        kind: "command", action: command.timedOut ? "timed-out" : "finished", actor: "conductor",
        text: signal.type === "exit-result" ? signal.detail : command.command, runId: flow?.awaiting?.runId,
        data: { command: command.command, exitCode: command.exitCode, durationMs: command.durationMs } });
      if (input.type === "resume" && result.state?.pendingHandoff && flow?.held) {
        result.state = { ...result.state, pendingHandoff: { ...result.state.pendingHandoff, at: currentVisit(item)?.at ?? flow.held.since } };
      }
      const floor = pause.resume?.startedAt;
      if (floor && result.state && result.state !== item.flow && !result.state.takenOver
        && (!result.state.clockFrom || compareTimestamps(result.state.clockFrom, floor) < 0)) {
        result.state = { ...result.state, clockFrom: floor };
      }
      if (result.state === item.flow && !result.events.length && !result.visit) return item;
      if (input.type === "stage-closed" && flow?.awaiting?.code === "stage-time" && result.state !== flow) {
        const finished = result.events.find((event) => event.kind === "team" && event.action === "finished");
        if (finished) finished.meta = "Arrived after the Escalate-after limit; the escalation was cleared.";
        // The stage's time is spent; give the exit check its own window, or the next tick would escalate the same visit again.
        if (result.state) result.state = { ...result.state, clockFrom: at };
      }
      if (result.state?.held && !flow?.held) {
        const { next } = result.state.held;
        result.events.push({ kind: "conductor", action: "held", actor: "conductor", operationId: `held:${id}:${result.state.seq}`, at,
          text: `${itemLabel(item)} is held: the factory is paused`, data: { workstream: next.workstream, blockId: next.block } });
      }
      const opened = result.state?.visit !== flow?.visit && result.status === "needs" && result.state?.awaiting?.code === "gate-waiting";
      const nextFlow = result.state;
      const candidate = opened && nextFlow ? currentBlock(selected, nextFlow) : undefined;
      const skip = candidate?.kind === "gate" && !gateRequiresApproval(candidate, selected.settings.gates);
      if (nextFlow?.workstream && candidate?.kind === "gate" && !skip) {
        const loaded = context.flows[nextFlow.workstream];
        const name = loaded && "flow" in loaded ? loaded.flow.name : nextFlow.workstream;
        result.events.push({ kind: "conductor", action: "gate-waiting", actor: "conductor",
          operationId: `gate-waiting:${nextFlow.visit}`, at, text: `${itemLabel(item)} waits at ${candidate.title}`,
          meta: `${name} › ${candidate.title}` });
      }
      const updated = await commitStep(save, item, revision, at, result, input.type === "stage-closed" ? { attachRunId: input.runId } : undefined);
      const skipped = skip && skipOpenPlanGate(context, updated);
      return skipped ? commitStep(save, updated, revision + 1, at, skipped) : updated;
    });
  }

  async function handle(id: string, input: EngineObservation) {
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

  async function applyLaunch(id: string, selected: EngineProject, recoverOnly = false) {
    if (!start || inFlight.has(id)) return;
    inFlight.add(id);
    try {
      const reservation = await items.withFlowLock(async (save) => {
        const snapshot = await items.routeSnapshot(id);
        if (!snapshot?.item.projectId || !snapshot.item.flow) return;
        const { item, revision, launch } = snapshot;
        const flow = item.flow!;
        const effect = flow.pendingEffect;
        if (item.status === "shipped" || item.status === "ended" || item.status === "escalated" || flow.takenOver || flow.held || flow.pendingHandoff
          || !launchEffect(effect) || effect.started || flow.visit !== effect.visit) return;
        const recovering = launch?.effectId === effect.id && launch.visit === effect.visit;
        if (!recovering && (recoverOnly || !await startAllowed(state, item.projectId!, clock()))) return;
        const current = selected.reload ? await selected.reload() : selected;
        const block = current && currentBlock(current, flow);
        const canStart = Boolean(block && (effect.type === "run-command" ? block.kind === "command"
          : block.kind === "team" && (effect.type === "start-stage" || block.exit.by === "command")));
        if (recovering) {
          const interpreted = interpretVisit(current ?? selected, flow);
          const entry = flow.workstream && interpreted.flows[flow.workstream];
          if (!entry || "error" in entry) return;
          return { item, effect, project: interpreted, admittedAt: launch.at, recovering, canStart };
        }
        if (!current || !canStart) return;
        const at = clock();
        await save(id, flow, item.status, at, { expectedRevision: revision, launch: { effectId: effect.id, visit: effect.visit, at } });
        return { item, effect, project: current, admittedAt: at, recovering, canStart };
      });
      if (!reservation) return;
      const { effect } = reservation;
      const known = reservation.recovering ? await lookup?.(reservation) ?? { status: "indeterminate" as const } : { status: "not-accepted" as const };
      let receipt: LaunchReceipt | undefined;
      let refusal: string | undefined;
      let stageRefusal: StageRefused["code"] = "lead-never-started";
      if (known.status === "accepted") receipt = known.receipt;
      else if (known.status === "indeterminate") {
        refusal = `Orca launch acceptance is indeterminate for ${effect.type === "start-stage" ? "this stage" : "this command"}; no second launch was attempted.`;
      } else {
        if (!reservation.canStart) return; // A proven-unaccepted reservation cannot retry against a broken graph.
        try {
          receipt = await start(reservation);
        } catch (error) {
          if (!(error instanceof CommandRefused || error instanceof StageRefused)) throw error; // may already have reached the host
          refusal = error.message;
          if (error instanceof StageRefused) stageRefusal = error.code;
        }
      }
      await items.withFlowLock(async (save) => {
        const snapshot = await items.routeSnapshot(id);
        const current = snapshot?.item.flow;
        if (!snapshot || !current || current.takenOver || current.visit !== effect.visit || current.pendingEffect?.id !== effect.id
          || current.pendingEffect?.started || snapshot.launch?.effectId !== effect.id || snapshot.launch.visit !== effect.visit) return;
        const { item, revision, launch } = snapshot;
        const at = clock();
        if (receipt && (receipt.kind === "stage") === (effect.type === "start-stage")) {
          const input = receipt.kind === "stage" ? { type: "stage-started" as const, runId: receipt.runId } : { type: "command-started" as const };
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
          await commitStep(save, item, revision, at, result, { launch: { ...launch, receipt },
            ...(receipt.kind === "stage" && receipt.runId ? { attachRunId: receipt.runId } : {}) });
        } else {
          const reason = refusal ?? "Orca returned a launch receipt for a different effect type.";
          const code = effect.type === "start-stage" ? stageRefusal : "flow-problems";
          const seq = current.seq + 1;
          await save(id, { ...current, seq, pendingEffect: null, awaiting: { kind: "escalation", code, reason, at } }, "escalated", at,
            { expectedRevision: revision, events: [{ operationId: `engine:${id}:${seq}:0`, at,
              event: { kind: "conductor", action: "escalated", actor: "conductor", text: reason, data: { code, reason, blockId: current.block } } }] });
        }
      });
      await mirror();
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
    if (!observe || !flow?.pendingEffect || (snapshot.item.status === "escalated" && flow.awaiting?.code !== "stage-time")) return null;
    if (flow.pendingEffect.type === "decide" && !flow.pendingEffect.started) {
      const admitted = await items.withFlowLock(async (save) => {
        const fresh = await items.routeSnapshot(snapshot.item.id);
        const pending = fresh?.item.flow?.pendingEffect;
        if (!fresh?.item.projectId || fresh.item.status === "escalated" || !fresh.item.flow || pending?.type !== "decide"
          || pending.id !== flow.pendingEffect?.id || fresh.item.flow.visit !== pending.visit) return;
        if (pending.started) return { snapshot: fresh, project: selected };
        const at = clock();
        if (!await startAllowed(state, fresh.item.projectId, at)) return;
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
    return observe(active.item, stage ? interpretVisit(selected, flow) : selected, active.launch);
  }

  async function recover() {
    await (gateRecovery ? gateRecovery.recover() : mirror());
    await routing?.drain();
  }

  async function resume(projectId: string, operationId: string, notify = true,
    source?: Parameters<FactoryState["beginResume"]>[3], guard?: Parameters<FactoryState["beginResume"]>[4]) {
    await (gateRecovery ? gateRecovery.recover() : mirror());
    const begun = await state.beginResume(projectId, operationId, clock(), source, guard);
    if (!begun.ok || begun.state?.resume?.operationId !== operationId) return begun;
    const done = await items.withFlowLock(async (save, lease) => {
      if (!lease) throw new Error("Resume needs the live namespace admission lock.");
      const pause = await pauseOf(projectId);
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
    if (!await attempt(recover)) return;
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
    const interrupted = new Set<string>();
    for (const { id, projectId, flow } of all) {
      const selected = projectId ? projects.get(projectId) : null;
      if (!selected || !launchEffect(flow?.pendingEffect) || flow.pendingEffect.started) continue;
      if (!await attempt(() => applyLaunch(id, selected, true))) interrupted.add(id);
    }
    // Recover durable admissions before selecting new ones, then observe their current results.
    for (const { id, projectId, flow, status } of all) {
      const selected = projectId ? projects.get(projectId) : null;
      if (!selected || !flow || flow.takenOver || status === "ended" || status === "shipped" || interrupted.has(id)) continue;
      await attempt(async () => {
        await mirror();
        if (launchEffect(flow.pendingEffect)) await applyLaunch(id, selected);
        if (!observe) return;
        const snapshot = await items.routeSnapshot(id);
        if (!snapshot) return;
        const signal = await observation(snapshot, selected);
        if (!signal) return;
        await transition(id, selected, signal);
        await mirror();
        await applyLaunch(id, selected);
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
    for (const [projectId, selected] of projects) {
      const paused = Object.hasOwn(controls.state.projects, projectId) && controls.state.projects[projectId]!.paused;
      if (!selected || paused) continue;
      const contenders: { id: string; at: string; input: EngineObservation }[] = [];
      for (const item of all) {
        const { id, projectId: owner, flow } = item;
        if (owner !== projectId || !flow || flow.takenOver) continue;
        if (flow.held) {
          contenders.push({ id, at: currentVisit(item)?.at ?? flow.held.since, input: { type: "resume" } });
          continue;
        }
        if (item.status === "needs" && flow.awaiting?.code === "gate-waiting") {
          contenders.push({ id, at: flow.awaiting.at, input: { type: "skip-plan-gate" } });
        }
        const handoff = flow.pendingHandoff;
        if (handoff && flow.visit) contenders.push({ id, at: handoff.at, input: { type: "handoff-admitted", visit: flow.visit, linkId: handoff.linkId } });
      }
      for (const entry of await items.engineRouteEntries(projectId)) {
        const block = entryBlock(selected, entry);
        if (!block) continue;
        const at = entry.item.visits[entry.identity.ordinal]!.at;
        contenders.push({ id: entry.item.id, at, input: { type: "enter", receiptId: entry.operationId, workstream: entry.target.workstream, block, at } });
      }
      contenders.sort((a, b) => compareAdmissions({ at: a.at, itemId: a.id }, { at: b.at, itemId: b.id }));
      for (const { id, input } of contenders) await attempt(async () => {
        await mirror();
        await transition(id, selected, input);
        await mirror();
        await applyLaunch(id, selected);
      });
    }
    await mirror();
  }

  return {
    handle, answerOwner, resume, recover, observeItem, runTickHooks,
    tick: () => ticking ??= sweep().finally(() => { ticking = undefined; }),
    onTick(name: string, listener: () => void | Promise<void>) {
      listeners.set(name, listener);
      return () => { if (listeners.get(name) === listener) listeners.delete(name); };
    },
  };
}
