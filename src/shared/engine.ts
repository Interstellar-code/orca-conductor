import type { BoardTask, EndReason, RunOutcome } from "./collab";
import { commandDetail, commandOutcome, type CommandResult } from "./command-block";
import { effectiveFallback, resolveDecision, type DecisionEvidence } from "./decision-fallbacks";
import { resolveCommand, type DecisionFallback, type FactorySettings } from "./factory-settings";
import { canFollow, escalationWhy, reworkState } from "./gates";
import { isCreditRetry, planImportSchema, qualifiedBlockKey, type FlowRecovery, type ItemAwaiting, type ItemFlow,
  type EngineQuestion, type PendingEngineEffect, type PlanImportProof, type QualifiedBlock, type ReworkContinuation } from "./item-flow";
import { compareTimestamps, type AppendFactoryEventInput, type FactoryEventAction, type FactoryEventKind, type WorkItem, type WorkItemStatus } from "./work-items";
import { qualifyFlowTarget, type DecisionRule, type Flow, type FlowBlock, type FlowLink } from "./workstream-flow";
import { resolveBlockCommand, type FlowProblem } from "./workstream-validate";

export type ExitBy = Extract<FlowBlock, { kind: "team" }>["exit"]["by"];
export type TaskFacts = readonly Pick<BoardTask, "state">[];
type EffectResult = { effectId: string; visit: string };
export type EngineInput = (
  | { type: "enter"; workstream: string; block: string; receiptId: string; at: string }
  | ({ type: "stage-started"; runId?: string; skillWarnings?: string } & EffectResult)
  | ({ type: "stage-closed"; runId: string; outcome: RunOutcome | null; by: "lead" | "plugin" | null; endReason: EndReason | null;
      tasks: TaskFacts; note: string; at: string; actor?: string; planPath?: string | null; files?: readonly string[] } & EffectResult)
  | ({ type: "exit-result"; result: "pass" | "fail" | "unclear"; detail: string; fallback?: DecisionFallback } & EffectResult)
  | { type: "decision"; visit: string; answer: "yes" | "no" | null; by: DecisionEvidence["by"]; detail: string; importedPlan?: PlanImportProof; plans?: string[] }
  | ({ type: "ask-decision"; question: EngineQuestion; binding: string } & EffectResult)
  | ({ type: "decision-answer"; answer: "yes" | "no" | null; detail: string; importedPlan?: PlanImportProof; off: boolean } & EffectResult)
  | ({ type: "command-started" } & EffectResult)
  | ({ type: "command-result" } & CommandResult & EffectResult)
  | ({ type: "checks-result"; result: "pass" | "fail" | "pending"; detail: string } & EffectResult)
  // Only the driver may construct this input after authenticating F9's current-visit resolution.
  | { type: "gate-resolved"; authority: "worker"; visit: string; operationId: string; decision: "approved" | "changes" | "skipped";
      note: string; approvalId?: string; endHere?: boolean }
  | ({ type: "retry"; authorizationId: string } & Pick<NonNullable<ItemFlow["retry"]>, "model" | "cause" | "replacement">)
  | { type: "block-removed"; block: string }
  | { type: "handoff-admitted"; visit: string; linkId: string }
  | { type: "resume" }
  | { type: "returned"; at: string }
  | { type: "flow-resolved"; recovery: FlowRecovery }
) & { at?: string };

/**
 * A recoverable flow-validation failure: the exact transition that could not be taken, so a repaired flow can
 * replay it once. `entry` is the item's first block; `move` is a failed movement with its link and rework facts;
 * `link` is a branch the source block does not have.
 */
export type { FlowRecovery } from "./item-flow";

/** Mirrors the recovery payload into the escalated event's data for observability. */
export function encodeRecovery(recovery: FlowRecovery): Record<string, string> {
  const data: Record<string, string> = { recovery: recovery.kind };
  if (recovery.kind === "entry") {
    data.recoveryTarget = qualifiedBlockKey(recovery.target);
    return data;
  }
  if (recovery.kind === "command") {
    data.recoveryTarget = qualifiedBlockKey(recovery.target);
    data.recoveryNote = recovery.note;
    return data;
  }
  data.recoverySource = qualifiedBlockKey(recovery.source);
  data.recoveryNote = recovery.note;
  if (recovery.kind === "link") {
    data.recoveryOn = recovery.on;
    return data;
  }
  data.recoveryTarget = qualifiedBlockKey(recovery.target);
  data.recoveryLink = recovery.linkId ?? "";
  data.recoverySpendTry = recovery.spendTry === false ? "false" : "true";
  if (recovery.rework) data.recoveryRework = recovery.rework;
  return data;
}

export type Effect = Exclude<PendingEngineEffect, { type: "decide" | "park" }>
  | { id: string; visit: string; type: "decide"; point: string | null; question: string; rule: DecisionRule | null }
  | { id: string; visit: string; type: "park"; awaiting: Omit<ItemAwaiting, "at"> };

type Event = Omit<AppendFactoryEventInput, "kind" | "action"> & {
  [K in FactoryEventKind]: { kind: K; action: FactoryEventAction<K> }
}[FactoryEventKind];
export type FactoryEventDraft = Event & { operationId: string; at: string };
export interface VisitChange {
  closeNote?: string;
  openVisit?: { workstream: string; stage: string; via: string | null; note: string };
}
export interface StepResult {
  state: ItemFlow | null;
  effects: Effect[];
  events: FactoryEventDraft[];
  status: WorkItemStatus;
  visit: VisitChange | null;
}
export interface FlowSet {
  flows: Readonly<Record<string, { flow: Flow; problems?: readonly FlowProblem[] } | { error: string }>>;
  settings: FactorySettings;
  itemId: string;
  projectId: string | null;
  at: string;
  holdReason?: "paused" | "quiet-hours";
  paused?: boolean;
  /** Seed fresh entries with the durable item revision to avoid reusing effect IDs after removal. */
  previousSeq?: number;
  workspacePath?: string | null;
  /** Locked project snapshot, needed before admitting a handoff or a returning item. */
  items?: readonly WorkItem[];
  queued?: readonly { itemId: string; workstream: string; at: string }[];
  caps?: ReadonlyMap<string, number>;
  denials?: ReadonlyMap<string, { limit: "items" | "workstream" | "agent" | "settings" }>;
  waiters?: ReadonlySet<string>;
  /** Exact Release disposition captured in an owner receipt, only for its held approved edge. */
  releaseEndHere?: boolean;
}

type Move = NonNullable<NonNullable<ItemFlow["held"]>["move"]>;
type Handoff = NonNullable<ItemFlow["pendingHandoff"]>;
type EffectBody = Effect extends infer E ? E extends Effect ? Omit<E, "id" | "visit"> : never : never;

function itemStatus(state: ItemFlow | null): WorkItemStatus {
  if (!state || state.takenOver) return "open";
  if (state.awaiting?.kind === "escalation") return "escalated";
  if (state.terminal) return state.terminal;
  if (state.held) return "open";
  if (state.pendingHandoff) return "waiting";
  switch (state.awaiting?.kind) {
    case "route": return state.awaiting.code === "no-rule" ? "needs" : "escalated";
    case "gate": return "needs";
    case "decision": return state.pendingEffect?.type === "decide" || state.pendingEffect?.type === "ask-decision"
      ? "working" : state.awaiting.code === "decision-held" ? "waiting" : "needs";
    case "checks": case "held": return "waiting";
    default: return state.workstream === null ? "open" : "working";
  }
}

/** A pure transition over the validated project snapshot; the driver owns admission, writes and effect execution. */
export function step(context: FlowSet, state: ItemFlow | null, input: EngineInput): StepResult {
  const at = input.at ?? context.at;
  const result: StepResult = { state, effects: [], events: [], status: itemStatus(state), visit: null };
  const settings = context.settings;
  const holdReason = context.holdReason ?? (context.paused ? "paused" : undefined);
  let draft: ItemFlow | undefined;
  const nextSeq = (state?.seq ?? context.previousSeq ?? 0) + 1;

  function edit(): ItemFlow {
    return draft ??= {
      ...(state ?? { workstream: null, block: null, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
        sendBackBypass: null, awaiting: null, held: null, pendingHandoff: null, takenOver: null, clockFrom: null, lastResult: null,
        workspacePath: context.workspacePath ?? null }), seq: nextSeq,
    };
  }

  function event(entry: Event): void {
    result.events.push({ itemId: context.itemId, projectId: context.projectId, runId: (draft ?? state)?.awaiting?.runId ?? null,
      ...entry, operationId: `engine:${context.itemId}:${nextSeq}:${result.events.length}`, at });
  }

  function issue(body: EffectBody): void {
    const current = edit();
    const effect = { ...body, id: `${context.itemId}:${nextSeq}:${result.effects.length}`, visit: current.visit! } as Effect;
    result.effects.push(effect);
    if (effect.type === "park" || effect.type === "decide") {
      current.pendingEffect = { id: effect.id, visit: effect.visit, type: effect.type };
    } else current.pendingEffect = effect;
  }

  function wait(awaiting: Omit<ItemAwaiting, "at">): void {
    const current = edit();
    const runId = current.awaiting?.runId;
    current.awaiting = { ...(runId && { runId }), ...awaiting, at };
  }

  function park(awaiting: Omit<ItemAwaiting, "at">): void {
    wait(awaiting);
    issue({ type: "park", awaiting });
  }

  function escalate(code: ItemAwaiting["code"], reason: string, facts: Pick<ItemAwaiting, "continuation" | "round" | "limit"> = {},
    recovery?: FlowRecovery): void {
    const current = edit();
    const awaiting = { kind: "escalation" as const, code, reason, ...facts, ...(recovery && { recovery }) };
    const target = facts.continuation?.target;
    const meta = code === "rework-limit" ? escalationWhy({ ...awaiting, at }, target && findBlock(target)?.title) : undefined;
    event({ kind: "conductor", action: "escalated", text: reason, actor: "conductor", ...(meta && { meta }),
      data: { code, reason, blockId: target?.block ?? current.block, round: facts.round ?? null, limit: facts.limit ?? null,
        ...(recovery ? encodeRecovery(recovery) : {}) } });
    current.pendingEffect = null;
    current.held = null;
    if (code !== "handoff-capacity-cycle") current.pendingHandoff = null;
    if (current.retry?.startBypass) current.retry = { ...current.retry, startBypass: false };
    // The recovery is persisted with the awaiting state, so a repaired flow replays the exact transition.
    wait(awaiting);
  }

  /** The validator's text for a block, or undefined when the block is usable. */
  function targetProblem(target: QualifiedBlock): string | undefined {
    const loaded = context.flows[target.workstream];
    if (!loaded) return `Workstream "${target.workstream}" is missing.`;
    if ("error" in loaded) return loaded.error;
    return loaded.problems?.find(({ blockId, code }) => blockId === target.block || (blockId === null && code === "NO_PATH_TO_END"))?.text;
  }


  function findBlock(target: QualifiedBlock): FlowBlock | undefined {
    const loaded = context.flows[target.workstream];
    return loaded && "flow" in loaded ? loaded.flow.blocks.find(({ id }) => id === target.block) : undefined;
  }

  function visitProblem(target: QualifiedBlock): string | undefined {
    return targetProblem(target);
  }

  function ship(title: string, team: string | null = null): void {
    const current = edit();
    event({ kind: "conductor", action: "shipped", text: title, actor: "conductor", data: { blockId: current.block, team, title } });
    current.terminal = "shipped";
    current.awaiting = null;
    current.pendingEffect = null;
    current.held = null;
  }

  function fallback(point: string | null, reason: string, mode?: DecisionFallback): void {
    const chosen = mode ?? effectiveFallback(point, settings) ?? "send-to-owner";
    if (chosen === "escalate") {
      escalate("flow-problems", reason);
      return;
    }
    if (chosen === "hold") {
      park({ kind: "decision", code: "decision-held", point, reason });
      return;
    }
    event({ kind: "decision", action: "sent-to-you", text: reason, actor: "conductor", data: { point, reason } });
    park({ kind: "decision", code: "decision-sent-to-you", point, reason });
  }

  function openBlock(target: QualifiedBlock, block: FlowBlock, note: string, via: string | null, recordVisit: boolean, spendTry = true,
    retry?: Pick<NonNullable<ItemFlow["retry"]>, "model" | "cause" | "replacement">): void {
    const current = edit();
    current.workstream = target.workstream;
    current.block = target.block;
    current.held = null;
    current.pendingHandoff = null;
    current.awaiting = null;
    current.pendingEffect = null;
    current.clockFrom = at;
    current.visit = `${context.itemId}:visit:${nextSeq}:${qualifiedBlockKey(target)}`;
    if (recordVisit) result.visit = { openVisit: { workstream: target.workstream, stage: target.block, via, note } };
    const key = qualifiedBlockKey(target);
    const round = (current.tries[key] ?? 0) + (spendTry ? 1 : 0);
    if (spendTry && block.kind !== "start" && block.kind !== "end") current.tries = { ...current.tries, [key]: round };
    switch (block.kind) {
      case "start": follow(target, "next", note); return;
      case "team": {
        wait({ kind: "stage-run", code: "stage-run", reason: block.title });
        if (retry?.replacement) current.replacement = { ...retry.replacement, visit: current.visit };
        else delete current.replacement;
        issue({ type: "start-stage", ...target, round, note, ...(retry?.model && { model: retry.model }),
          ...(retry?.cause && { cause: retry.cause }) });
        return;
      }
      case "decision":
        wait({ kind: "decision", code: "decision-held", reason: block.question, point: block.point ?? null });
        issue({ type: "decide", point: block.point ?? null, question: block.question, rule: block.rule ?? null });
        return;
      case "gate": park({ kind: "gate", code: "gate-waiting", reason: block.title }); return;
      case "command": {
        const source = resolveBlockCommand(block, target.workstream, (id, workstream) => resolveCommand(settings.commands, id, workstream));
        if (!source) {
          escalate("flow-problems", `${block.title}: pick a command`, {}, { kind: "command", target, note });
          return;
        }
        wait({ kind: "command", code: "command", reason: block.title });
        issue({ type: "run-command", mode: block.mode, onFail: block.onFail, command: source.kind === "named" ? source.command.id : source.line,
          line: source.kind === "named" ? source.command.line : source.line, source: source.kind,
          timeoutMin: source.kind === "named" ? source.command.timeoutMinutes : 10 });
        return;
      }
      case "end": ship(block.title); return;
    }
  }

  function move(change: Move, admitted = false): void {
    const current = edit();
    const { source, target, linkId, note, rework } = change;
    const block = findBlock(target);
    const problem = visitProblem(target);
    if (!block || problem) {
      escalate("flow-problems", problem ?? `Block "${qualifiedBlockKey(target)}" is missing.`, {},
        { kind: "move", source, target, linkId, ...(rework && { rework }), spendTry: change.spendTry !== false, note });
      return;
    }
    const from = qualifiedBlockKey(source);
    const to = qualifiedBlockKey(target);
    const loaded = context.flows[source.workstream];
    const link = linkId !== null && loaded && "flow" in loaded
      ? loaded.flow.links.find((link) => link.id === linkId && link.from === source.block
        && qualifiedBlockKey(qualifyFlowTarget(source.workstream, link.to)) === to)
      : undefined;
    if (linkId !== null && !link) {
      escalate("flow-problems", `Link "${linkId}" no longer connects "${from}" to "${to}".`, {},
        { kind: "move", source, target, linkId, ...(rework && { rework }), spendTry: change.spendTry !== false, note });
      return;
    }
    const continuation = current.retry?.continuation;
    const attempt: ReworkContinuation = linkId !== null ? { kind: "edge", source, target, linkId }
      : { kind: change.spendTry === false ? "command-retry" : "same-stage", target };
    const bypass = current.retry?.authorized && current.retry.startBypass && continuation?.kind === attempt.kind
      && qualifiedBlockKey(continuation.target) === to
      && (continuation.kind === "edge" ? continuation.linkId === linkId && qualifiedBlockKey(continuation.source) === from : from === to);
    if (rework === "machine") {
      current.lastResult = { ...(current.lastResult ?? { outcome: null, note, files: [], planPath: null }), failure: note };
      const blockMax = block.kind === "team" ? block.reworkMax : undefined;
      if (!canFollow(current, attempt, settings.gates, blockMax, link?.max)) {
        const { used: round, limit } = reworkState(current, target, settings.gates, blockMax, link?.max);
        escalate("rework-limit", note, { continuation: attempt, round, limit });
        return;
      }
    }
    if (holdReason) {
      current.held = { reason: holdReason, since: at, next: target, move: change };
      current.pendingEffect = null;
      wait({ kind: "held", code: "paused", reason: holdReason === "paused" ? "Factory paused" : "Quiet hours" });
      return;
    }
    if (link?.on === "approved" && current.gateOutcome?.decision === "approved" && current.gateOutcome.visit === current.visit
      && block.kind === "team" && (context.releaseEndHere ?? ((input.type === "gate-resolved" && input.endHere) || !settings.gates.runReleaseStage))) {
      const gate = findBlock(source);
      if (gate?.kind === "gate" && gate.purpose === "release") {
        ship(gate.title, block.team);
        return;
      }
    }
    const crossFlow = source.workstream !== target.workstream;
    if (crossFlow && !admitted && linkId !== null) {
      current.held = null;
      current.pendingEffect = null;
      current.pendingHandoff = { source, target, linkId, at, note, ...(rework && { rework }) };
      wait({ kind: "held", code: "handoff-capacity", reason: `Waiting for capacity in ${target.workstream}` });
      return;
    }
    const retry = current.retry;
    if (bypass && retry) current.retry = { authorizationId: retry.authorizationId, continuation: retry.continuation, authorized: retry.authorized, startBypass: false };
    else if (retry?.startBypass === false) current.retry = null;
    if (linkId !== null) event({ kind: "conductor", action: "stage-moved", text: note || block.title, actor: "conductor",
      data: { from, to, link: linkId } });
    if (crossFlow) event({ kind: "conductor", action: "handed-off", text: `Handed off to ${target.workstream}`, actor: "conductor",
      data: { from: source.workstream, to: target.workstream } });
    openBlock(target, block, note, linkId, true, change.spendTry !== false, retry ?? undefined);
  }

  function full(workstream: string): boolean {
    return workstreamBusy(workstream, context.items ?? [], context.itemId, context.caps?.get(workstream), context.projectId);
  }

  function earlierWaiter(workstream: string, since: string): boolean {
    const self = { itemId: context.itemId, at: since };
    return (context.queued?.some((queued) => queued.itemId !== self.itemId && queued.workstream === workstream
      && (!context.waiters || context.waiters.has(queued.itemId)) && !context.denials?.has(queued.itemId) && compareAdmissions(queued, self) < 0) ?? false)
      || (context.items?.some((item) => {
        const flow = item.flow;
        const pending = flow?.pendingHandoff;
        return item.projectId === context.projectId && item.id !== self.itemId && flow && !flow.takenOver && !flow.terminal
          && !flow.held && item.status !== "ended" && item.status !== "shipped" && item.status !== "escalated"
          && flow.awaiting?.kind !== "escalation" && pending?.target.workstream === workstream
          && (!context.waiters || context.waiters.has(item.id)) && !context.denials?.has(item.id)
          && compareAdmissions({ itemId: item.id, at: pending.at }, self) < 0;
      }) ?? false);
  }

  function capacityCycleVictim(handoff: Handoff): string | null {
    const waits = new Map([[context.itemId, handoff]]);
    const sources = new Map<string, Set<string>>();
    for (const [id, wait] of waits) {
      const destination = wait.target.workstream;
      let used = 0;
      for (const item of context.items ?? []) {
        if (item.id === id || item.projectId !== context.projectId || !holdsCapacity(item, destination)) continue;
        used++;
        const dependency = item.id === context.itemId ? handoff : item.flow?.pendingHandoff;
        if (!dependency || item.flow?.held || item.status === "escalated" || item.flow?.awaiting?.kind === "escalation") return null;
        if (!waits.has(item.id)) waits.set(item.id, dependency);
        let incoming = sources.get(item.id);
        if (!incoming) sources.set(item.id, incoming = new Set());
        incoming.add(id);
      }
      if (!used || used < (context.caps?.get(destination) ?? 1)) return null;
    }
    // A feeder into a closed loop cannot release a slot in that loop.
    const loop = new Set(sources.get(context.itemId));
    let oldest = { itemId: context.itemId, at: handoff.at };
    for (const id of loop) {
      for (const predecessor of sources.get(id) ?? []) loop.add(predecessor);
      const contender = { itemId: id, at: waits.get(id)!.at };
      if (compareAdmissions(contender, oldest) < 0) oldest = contender;
    }
    return loop.has(context.itemId) ? oldest.itemId : null;
  }

  function admitHandoff(current: ItemFlow, handoff: Handoff): void {
    if (input.type !== "handoff-admitted" || !context.items || holdReason || current.awaiting?.kind === "escalation"
      || input.visit !== current.visit || input.linkId !== handoff.linkId) return;
    const denial = context.denials?.get(context.itemId);
    if (denial?.limit === "workstream" || (!denial && full(handoff.target.workstream))) {
      if (capacityCycleVictim(handoff) === context.itemId) {
        escalate("handoff-capacity-cycle", "Workstreams are waiting on each other. Take over this item to release its capacity.");
      }
      return;
    }
    if (denial || earlierWaiter(handoff.target.workstream, handoff.at)) return;
    move({ ...handoff, note: handoff.note ?? "" }, true);
  }

  function applyRetry(current: ItemFlow, source: QualifiedBlock, { authorizationId, model, cause, replacement }: Extract<EngineInput, { type: "retry" }>): void {
    const waiting = current.awaiting;
    const continuation = waiting?.continuation;
    const credit = isCreditRetry(waiting);
    if (!authorizationId || current.appliedRetryAuthorizationIds.includes(authorizationId)
      || !waiting || (waiting.kind !== "escalation" && !credit) || !continuation) return;
    const { target } = continuation;
    if (continuation.kind === "edge" ? qualifiedBlockKey(continuation.source) !== qualifiedBlockKey(source)
      : qualifiedBlockKey(target) !== qualifiedBlockKey(source)) return;
    const command = continuation.kind === "command-retry";
    const skill = waiting.code === "skill-missing";
    if ((!credit && !skill && (command ? waiting.code !== "command-stopped" : waiting.code !== "rework-limit"))
      || (command && findBlock(target)?.kind !== "command") || (credit && (!model || !cause || findBlock(target)?.kind !== "team"))
      || (skill && (continuation.kind !== "same-stage" || findBlock(target)?.kind !== "team" || model || cause || replacement))) return;
    const updated = edit();
    updated.retry = { authorizationId, continuation, authorized: true, startBypass: !credit && !skill,
      ...(model && { model }), ...(cause && { cause }), ...(replacement && { replacement }) };
    updated.appliedRetryAuthorizationIds = [...current.appliedRetryAuthorizationIds, authorizationId];
    if (!command && !credit && !skill) {
      const key = qualifiedBlockKey(target);
      updated.extraRounds = { ...current.extraRounds, [key]: (current.extraRounds[key] ?? 0) + 1 };
    }
    move({ source, target, linkId: continuation.kind === "edge" ? continuation.linkId : null, note: waiting.reason,
      ...(command || credit || skill ? { spendTry: false as const } : { rework: "machine" as const }) });
  }

  function follow(source: QualifiedBlock, on: FlowLink["on"], note: string): void {
    const loaded = context.flows[source.workstream];
    const link = loaded && "flow" in loaded && loaded.flow.links.find(({ from, on: branch }) => from === source.block && branch === on);
    if (!link) {
      escalate("flow-problems", `No ${on} link leaves "${qualifiedBlockKey(source)}".`, {}, { kind: "link", source, on, note });
      return;
    }
    move({ source, target: qualifyFlowTarget(source.workstream, link.to), linkId: link.id, note,
      ...(on === "changes" ? { rework: "owner" as const } : on === "no" ? { rework: "machine" as const } : {}) });
  }

  function finishExit(source: QualifiedBlock, how: ExitBy, verdict: "pass" | "fail" | "unclear", detail: string, mode?: DecisionFallback): void {
    if (verdict === "pass") {
      follow(source, "next", detail);
      return;
    }
    if (verdict === "unclear") {
      fallback(how === "command" ? "cmdcheck" : "exit", detail, mode);
      return;
    }
    move({ source, target: source, linkId: null, note: detail, rework: "machine" });
  }

  function enter(): void {
    if (input.type !== "enter" || holdReason || !input.receiptId || state?.workstream != null || state?.entryReceiptId === input.receiptId) return;
    const target = { workstream: input.workstream, block: input.block };
    if (context.denials?.has(context.itemId) || full(target.workstream) || earlierWaiter(target.workstream, input.at)) return;
    const current = edit();
    current.entryReceiptId = input.receiptId;
    current.workstream = target.workstream;
    current.block = target.block;
    const block = findBlock(target);
    const problem = visitProblem(target);
    if (!block || problem) {
      escalate("flow-problems", problem ?? `Block "${qualifiedBlockKey(target)}" is missing.`, {}, { kind: "entry", target });
      return;
    }
    openBlock(target, block, "", null, false);
  }

  function removeBlock(current: ItemFlow, source: QualifiedBlock): boolean {
    if (input.type !== "block-removed" || current.block !== input.block) return false;
    const loaded = context.flows[source.workstream];
    if (!loaded || !("flow" in loaded) || findBlock(source)) return false;
    const note = `Block "${source.block}" was removed from "${source.workstream}".`;
    event({ kind: "conductor", action: "returned-to-inbox", text: note, actor: "conductor", data: { blockId: source.block } });
    result.state = null;
    result.status = "open";
    result.visit = { closeNote: note };
    return true;
  }

  function transition(current: ItemFlow, source: QualifiedBlock, block: FlowBlock): void {
    if (current.pendingHandoff) {
      admitHandoff(current, current.pendingHandoff);
      return;
    }
    const active = current.pendingEffect;
    const matches = (signal: EffectResult, type: PendingEngineEffect["type"]) => active?.type === type
      && active.id === signal.effectId && active.visit === signal.visit && current.visit === signal.visit;
    if (current.held) {
      if (input.type === "resume" && !holdReason && current.held.move) move(current.held.move);
      return;
    }
    switch (input.type) {
      case "stage-started":
        if (block.kind !== "team" || !matches(input, "start-stage") || active?.type !== "start-stage" || active.started) return;
        edit().pendingEffect = { ...active, started: true };
        if (input.runId && current.awaiting) edit().awaiting = { ...current.awaiting, runId: input.runId };
        event({ kind: "conductor", action: "stage-started", actor: "conductor", runId: input.runId ?? null,
          text: input.skillWarnings
            ? `Started ${block.title}${input.skillWarnings.startsWith("with ") ? " " : "; "}${input.skillWarnings}`
            : `Stage ${block.title} started with team ${block.team}`,
          data: { team: block.team, round: active.round, ...(input.skillWarnings && { skillWarnings: input.skillWarnings }) } });
        return;
      case "stage-closed": {
        if (block.kind !== "team" || !matches(input, "start-stage")
          || (current.awaiting?.runId && current.awaiting.runId !== input.runId)) return;
        edit().lastResult = { outcome: input.outcome, note: input.note, planPath: input.planPath ?? null, files: [...(input.files ?? [])], failure: null };
        event({ kind: "team", action: "finished", text: input.note || `${block.title} closed`, actor: input.actor ?? input.by ?? "plugin", runId: input.runId,
          data: { outcome: input.outcome, endReason: input.endReason, team: block.team, blockId: block.id } });
        const kind = block.exit.by === "pr-checks" ? "checks" : "exit-check";
        wait({ kind, code: kind, reason: kind === "checks" ? "Waiting on checks" : "Evaluating stage exit", runId: input.runId });
        issue({ type: "evaluate-exit", runId: input.runId, how: block.exit.by });
        return;
      }
      case "exit-result":
        if (block.kind === "team" && active?.type === "evaluate-exit" && matches(input, "evaluate-exit")) finishExit(source, active.how, input.result, input.detail, input.fallback);
        return;
      case "checks-result":
        if (block.kind === "team" && current.awaiting?.kind === "checks" && matches(input, "evaluate-exit") && input.result !== "pending") {
          finishExit(source, "pr-checks", input.result, input.detail);
        }
        return;
      case "ask-decision": {
        if (!active || !matches(input, active.type)) return;
        const q = input.question;
        if (q.point === "cmdcheck") {
          if (q.exit ? active.type !== "evaluate-exit" || active.how !== "command"
            : active.type !== "run-command" || active.mode !== "check" || active.command !== q.command) return;
          if (!active.started) return;
          event({ kind: "command", action: q.exitCode === null ? "timed-out" : "finished", actor: "conductor",
            text: "Command finished; awaiting judgement.", data: { command: q.command, exitCode: q.exitCode, durationMs: q.duration } });
          if (q.exit) result.events[0].operationId = `${active.id}:exit-command:finished`;
        } else if (q.point === "exit") {
          if (active.type !== "evaluate-exit" || active.how !== "checks-then-jev" || q.runId !== active.runId) return;
        } else if (active.type !== "decide" || block.kind !== "decision" || block.point !== q.point || block.by === "lead") return;
        wait({ kind: "decision", code: "decision-held", point: q.point, reason: "Waiting for Jev" });
        issue({ type: "ask-decision", question: q, binding: input.binding, started: true });
        return;
      }
      case "decision-answer": {
        if (active?.type !== "ask-decision" || !matches(input, "ask-decision")) return;
        const q = active.question;
        const answer = input.off && q.point === "cmdcheck" ? q.original === "pass" ? "yes" : q.original === "fail" ? "no" : null : input.answer;
        if (answer === null) return fallback(q.point, input.detail);
        if (q.point === "exit" || (q.point === "cmdcheck" && q.exit)) {
          if (block.kind === "team") finishExit(source, block.exit.by, answer === "yes" ? "pass" : "fail", input.detail);
          return;
        }
        if (q.point === "cmdcheck") {
          if (block.kind !== "command" || block.mode !== "check") return;
        } else {
          if (block.kind !== "decision" || block.point !== q.point || block.by === "lead") return;
          if (q.point === "plancheck") {
            if (answer === "yes") {
              const proof = planImportSchema.safeParse(input.importedPlan);
              if (!proof.success || proof.data.repo !== context.projectId || !q.plans.includes(proof.data.canonicalPath)) {
                return fallback(q.point, "Missing reviewed plan.");
              }
              edit().planImport = proof.data;
            } else delete edit().planImport;
          }
        }
        follow(source, answer, input.detail);
        return;
      }
      case "decision": {
        if (input.visit !== current.visit || current.awaiting?.kind !== "decision" || (input.by === "owner" && input.answer === null)) return;
        if (active?.type === "ask-decision" && input.by === "fallback" && input.answer === null) {
          return fallback(active.question.point, input.detail, "send-to-owner");
        }
        if (input.by === "owner" ? current.awaiting.code !== "decision-sent-to-you" : active?.type !== "decide") return;
        const point = current.awaiting.point ?? null;
        if (input.by === "plan-check" && (block.kind !== "decision" || point !== "plancheck")) return;
        let answer: DecisionEvidence["answer"] = input.answer ?? "undecided";
        let importedPlan: PlanImportProof | undefined;
        let detail = input.detail;
        if (input.by === "plan-check" && answer === "yes") {
          const proof = planImportSchema.safeParse(input.importedPlan);
          if (!proof.success || proof.data.repo !== context.projectId) {
            answer = "no";
            detail = "The exact, reviewed Tasks-form import is missing or invalid.";
          } else importedPlan = proof.data;
        }
        const resolution = block.kind === "decision"
          ? resolveDecision(block, { answer, by: input.by, detail }, settings)
          : { answer: input.answer, by: input.by, detail };
        if (resolution.answer === null) {
          if ("fallback" in resolution) fallback(point, resolution.detail, resolution.fallback);
          return;
        }
        if (point === "plancheck" && resolution.answer === "no") delete edit().planImport;
        if (importedPlan) edit().planImport = importedPlan;
        event({ kind: "decision", action: "decided", text: resolution.detail || resolution.answer,
          actor: resolution.by === "owner" ? "you" : resolution.by === "rule" ? "rule" : "conductor", data: { point, answer: resolution.answer } });
        if (block.kind === "team") finishExit(source, block.exit.by, resolution.answer === "yes" ? "pass" : "fail", resolution.detail);
        else follow(source, resolution.answer, resolution.detail);
        return;
      }
      case "command-started":
        if (block.kind !== "command" || !matches(input, "run-command") || active?.type !== "run-command" || active.started) return;
        edit().pendingEffect = { ...active, started: true };
        event({ kind: "command", action: "started", text: block.title, actor: "conductor",
          data: { command: active.command, line: active.source === "inline" ? active.line : null } });
        return;
      case "command-result": {
        if (block.kind !== "command" || !matches(input, "run-command") || active?.type !== "run-command") return;
        const outcome = commandOutcome(active.mode, active.onFail, input);
        const detail = commandDetail(block.title, input);
        const data = { command: active.command, exitCode: input.exitCode, durationMs: input.durationMs,
          ...(input.fileVerdict && { fileVerdict: outcome.result }) };
        event({ kind: "command", action: input.timedOut ? "timed-out" : "finished", text: detail, actor: "conductor", data });
        switch (outcome.next) {
          case "fallback": fallback("cmdcheck", detail); break;
          case "stop": escalate("command-stopped", detail, { continuation: { kind: "command-retry", target: source } }); break;
          case "warn":
            event({ kind: "command", action: "warned", text: detail, actor: "conductor", data });
            follow(source, "next", detail);
            break;
          default: follow(source, outcome.next, detail); break;
        }
        return;
      }
      case "gate-resolved": {
        if (block.kind !== "gate" || current.awaiting?.kind !== "gate" || input.authority !== "worker"
          || current.visit !== input.visit || current.gateOutcome?.operationId === input.operationId || !input.operationId) return;
        const { decision, operationId, note, approvalId, visit } = input;
        edit().gateOutcome = { decision, operationId, note, visit, ...(approvalId && { approvalId }) };
        follow(source, decision === "changes" ? "changes" : "approved", note);
        return;
      }
      case "retry": applyRetry(current, source, input); return;
      case "flow-resolved": {
        if (current.awaiting?.kind !== "escalation" || current.awaiting.code !== "flow-problems") return;
        const recovery = input.recovery;
        const commandReady = (target: QualifiedBlock, candidate: FlowBlock) => candidate.kind !== "command"
          || !!resolveBlockCommand(candidate, target.workstream, (id, ws) => resolveCommand(settings.commands, id, ws));
        if (recovery.kind === "entry") {
          // This item already holds a slot; repairing its entry does not require readmission.
          if (qualifiedBlockKey(recovery.target) !== qualifiedBlockKey(source) || holdReason) return;
          const targetBlock = findBlock(recovery.target);
          if (!targetBlock || targetProblem(recovery.target) || !commandReady(recovery.target, targetBlock)) return;
          const next = edit();
          next.awaiting = null;
          next.pendingEffect = null;
          next.held = null;
          openBlock(recovery.target, targetBlock, "", null, false, true);
          return;
        }
        if (recovery.kind === "command") {
          if (qualifiedBlockKey(recovery.target) !== qualifiedBlockKey(source) || holdReason) return;
          const targetBlock = findBlock(recovery.target);
          if (!targetBlock || targetBlock.kind !== "command" || targetProblem(recovery.target) || !commandReady(recovery.target, targetBlock)) return;
          const next = edit();
          next.awaiting = null;
          next.pendingEffect = null;
          next.held = null;
          openBlock(recovery.target, targetBlock, recovery.note, null, false, false);
          return;
        }
        if (recovery.kind === "link") {
          if (qualifiedBlockKey(recovery.source) !== qualifiedBlockKey(source) || holdReason) return;
          const loaded = context.flows[recovery.source.workstream];
          const branch = loaded && "flow" in loaded ? loaded.flow.links.find(({ from, on }) => from === recovery.source.block && on === recovery.on) : undefined;
          if (!branch) return;
          const target = qualifyFlowTarget(recovery.source.workstream, branch.to);
          const targetBlock = findBlock(target);
          if (!targetBlock || targetProblem(target) || !commandReady(target, targetBlock)) return;
          const next = edit();
          next.awaiting = null;
          next.pendingEffect = null;
          next.held = null;
          move({ source: recovery.source, target, linkId: branch.id, note: recovery.note,
            ...(recovery.on === "changes" ? { rework: "owner" as const } : recovery.on === "no" ? { rework: "machine" as const } : {}) });
          return;
        }
        if (qualifiedBlockKey(recovery.source) !== qualifiedBlockKey(source) || holdReason) return;
        const targetBlock = findBlock(recovery.target);
        if (!targetBlock || targetProblem(recovery.target) || !commandReady(recovery.target, targetBlock)) return;
        if (recovery.linkId !== null) {
          const loaded = context.flows[recovery.source.workstream];
          const to = qualifiedBlockKey(recovery.target);
          const link = loaded && "flow" in loaded
            ? loaded.flow.links.find((candidate) => candidate.id === recovery.linkId && candidate.from === recovery.source.block
              && qualifiedBlockKey(qualifyFlowTarget(recovery.source.workstream, candidate.to)) === to)
            : undefined;
          if (!link) return;
        }
        const next = edit();
        next.awaiting = null;
        next.pendingEffect = null;
        next.held = null;
        move({ source: recovery.source, target: recovery.target, linkId: recovery.linkId, note: recovery.note,
          ...(recovery.rework && { rework: recovery.rework }),
          ...(recovery.spendTry === false && { spendTry: false as const }) });
        return;
      }
    }
  }

  if (input.type === "enter") enter();
  else if (state?.workstream != null && state.block != null && !state.terminal) {
    const source = { workstream: state.workstream, block: state.block };
    if (removeBlock(state, source)) return result;
    const block = findBlock(source);
    if (input.type === "returned") {
      if (state.takenOver && block && !visitProblem(source) && context.items
        && !full(source.workstream) && !earlierWaiter(source.workstream, input.at)) {
        const current = edit();
        current.workspacePath ??= state.takenOver.worktreePath;
        current.takenOver = null;
        current.retry = null;
        openBlock(source, block, "The owner took this over, worked in the worktree by hand and returned it. Check git status and git log first.", null, true, false);
      }
    } else if (block && !state.takenOver) transition(state, source, block);
  }
  if (draft) {
    result.state = draft;
    result.status = itemStatus(draft);
  }
  return result;
}

function holdsCapacity(item: WorkItem, workstream: string): boolean {
  return item.flow?.workstream === workstream && !item.flow.takenOver && !item.flow.terminal
    && item.status !== "shipped" && item.status !== "ended";
}

export function workstreamBusy(workstream: string, items: readonly WorkItem[], exceptItemId?: string, cap = 1, projectId?: string | null): boolean {
  if (cap === 0) return true;
  let used = 0;
  for (const item of items) {
    if (item.id !== exceptItemId && (projectId === undefined || item.projectId === projectId)
      && holdsCapacity(item, workstream) && ++used >= cap) return true;
  }
  return false;
}

/** Entry visits and handoff enqueue timestamps share a stable contention order. */
export function compareAdmissions(a: { at: string; itemId: string }, b: { at: string; itemId: string }): number {
  return compareTimestamps(a.at, b.at) || (a.itemId < b.itemId ? -1 : a.itemId === b.itemId ? 0 : 1);
}
