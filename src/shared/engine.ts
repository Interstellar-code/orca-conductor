import type { BoardTask, EndReason, RunOutcome } from "./collab";
import { resolveCommand, resolveDecisionPoints, type DecisionFallback, type FactorySettings } from "./factory-settings";
import { qualifiedBlockKey, resolveReworkLimit, type ItemAwaiting, type ItemFlow, type PendingEngineEffect, type QualifiedBlock } from "./item-flow";
import { compareTimestamps, type AppendFactoryEventInput, type FactoryEventAction, type FactoryEventKind, type WorkItem, type WorkItemStatus } from "./work-items";
import { qualifyFlowTarget, type DecisionRule, type Flow, type FlowBlock, type FlowLink } from "./workstream-flow";
import { resolveBlockCommand, type FlowProblem } from "./workstream-validate";

export type ExitBy = Extract<FlowBlock, { kind: "team" }>["exit"]["by"];
export type TaskFacts = readonly Pick<BoardTask, "state">[];
type EffectResult = { effectId: string; visit: string };
export type EngineInput = (
  | { type: "enter"; workstream: string; block: string; receiptId: string; at: string }
  | ({ type: "stage-started"; runId?: string } & EffectResult)
  | ({ type: "stage-closed"; runId: string; outcome: RunOutcome | null; by: "lead" | "plugin" | null; endReason: EndReason | null;
      tasks: TaskFacts; note: string; at: string; actor?: string; planPath?: string | null; files?: readonly string[] } & EffectResult)
  | ({ type: "exit-result"; result: "pass" | "fail" | "unclear"; detail: string } & EffectResult)
  | { type: "decision"; visit: string; answer: "yes" | "no" | null; by: "rule" | "fallback" | "owner" | "lead"; detail: string }
  | ({ type: "command-started" } & EffectResult)
  | ({ type: "command-result"; exitCode: number | null; timedOut: boolean; durationMs: number } & EffectResult)
  | ({ type: "checks-result"; result: "pass" | "fail" | "pending"; detail: string } & EffectResult)
  // Only the driver may construct this input after authenticating F9's current-visit resolution.
  | { type: "gate-resolved"; authority: "worker"; visit: string; operationId: string; decision: "approved" | "changes" | "skipped";
      note: string; approvalId?: string; endHere?: boolean }
  | { type: "retry"; authorizationId: string }
  | { type: "block-removed"; block: string }
  | { type: "resume" }
  | { type: "returned"; at: string }
) & { at?: string };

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
  paused?: boolean;
  /** Persisted sequence before an earlier flow was cleared, and any retained item worktree. */
  previousSeq?: number;
  workspacePath?: string | null;
}

type Move = NonNullable<NonNullable<ItemFlow["held"]>["move"]>;
type EffectBody = Effect extends infer E ? E extends Effect ? Omit<E, "id" | "visit"> : never : never;

function itemStatus(state: ItemFlow | null): WorkItemStatus {
  if (!state || state.takenOver) return "open";
  if (state.terminal) return state.terminal;
  if (state.held || state.pendingHandoff) return "waiting";
  switch (state.awaiting?.kind) {
    case "escalation": return "escalated";
    case "route": return state.awaiting.code === "no-rule" ? "needs" : "escalated";
    case "gate": return "needs";
    case "decision": return state.awaiting.code === "decision-held" ? "waiting" : "needs";
    case "checks": case "held": return "waiting";
    default: return state.workstream === null ? "open" : "working";
  }
}

/** A pure transition over the validated project snapshot; the driver owns admission, writes and effect execution. */
export function step(context: FlowSet, state: ItemFlow | null, input: EngineInput): StepResult {
  const at = input.at ?? context.at;
  const result: StepResult = { state, effects: [], events: [], status: itemStatus(state), visit: null };
  const settings = context.settings;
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
    edit().awaiting = { ...awaiting, at };
  }

  function park(awaiting: Omit<ItemAwaiting, "at">): void {
    wait(awaiting);
    issue({ type: "park", awaiting });
  }

  function escalate(code: ItemAwaiting["code"], reason: string, facts: Pick<ItemAwaiting, "continuation" | "round" | "limit"> = {}): void {
    const current = edit();
    event({ kind: "conductor", action: "escalated", text: reason, actor: "conductor",
      data: { code, reason, blockId: current.block, round: facts.round ?? null, limit: facts.limit ?? null } });
    current.pendingEffect = null;
    current.held = null;
    wait({ kind: "escalation", code, reason, ...facts });
  }

  function findBlock(target: QualifiedBlock): FlowBlock | undefined {
    const loaded = context.flows[target.workstream];
    return loaded && "flow" in loaded ? loaded.flow.blocks.find(({ id }) => id === target.block) : undefined;
  }

  function visitProblem(target: QualifiedBlock): string | undefined {
    const loaded = context.flows[target.workstream];
    if (!loaded) return `Workstream "${target.workstream}" is missing.`;
    if ("error" in loaded) return loaded.error;
    return loaded.problems?.find(({ blockId, code }) => blockId === target.block || (blockId === null && code === "NO_PATH_TO_END"))?.text;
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
    const chosen = mode ?? resolveDecisionPoints(settings).find(({ id }) => id === point)?.fallback ?? "send-to-owner";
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

  function openBlock(target: QualifiedBlock, block: FlowBlock, note: string, via: string | null, recordVisit: boolean): void {
    const current = edit();
    current.workstream = target.workstream;
    current.block = target.block;
    current.held = null;
    current.awaiting = null;
    current.pendingEffect = null;
    current.clockFrom = at;
    current.visit = `${context.itemId}:visit:${nextSeq}:${qualifiedBlockKey(target)}`;
    if (recordVisit) result.visit = { openVisit: { workstream: target.workstream, stage: target.block, via, note } };
    switch (block.kind) {
      case "start": follow(target, "next", note); return;
      case "team": {
        const key = qualifiedBlockKey(target);
        const round = (current.tries[key] ?? 0) + 1;
        current.tries = { ...current.tries, [key]: round };
        wait({ kind: "stage-run", code: "stage-run", reason: block.title });
        issue({ type: "start-stage", ...target, round, note });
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
          escalate("flow-problems", `${block.title}: pick a command`);
          return;
        }
        wait({ kind: "command", code: "command", reason: block.title });
        issue({ type: "run-command", mode: block.mode, command: source.kind === "named" ? source.command.id : source.line,
          line: source.kind === "named" ? source.command.line : source.line, source: source.kind,
          timeoutMin: source.kind === "named" ? source.command.timeoutMinutes : 10 });
        return;
      }
      case "end": ship(block.title); return;
    }
  }

  function move(change: Move): void {
    const current = edit();
    const { source, target, linkId, note } = change;
    const block = findBlock(target);
    const problem = visitProblem(target);
    if (!block || problem) {
      escalate("flow-problems", problem ?? `Block "${qualifiedBlockKey(target)}" is missing.`);
      return;
    }
    if (context.paused) {
      current.held = { reason: "paused", since: at, next: target, move: change };
      current.pendingEffect = null;
      wait({ kind: "held", code: "paused", reason: "Factory paused" });
      return;
    }
    if (linkId !== null) event({ kind: "conductor", action: "stage-moved", text: note || block.title, actor: "conductor",
      data: { from: qualifiedBlockKey(source), to: qualifiedBlockKey(target), link: linkId } });
    openBlock(target, block, note, linkId, true);
  }

  function follow(source: QualifiedBlock, on: FlowLink["on"], note: string): void {
    const loaded = context.flows[source.workstream];
    const link = loaded && "flow" in loaded && loaded.flow.links.find(({ from, on: branch }) => from === source.block && branch === on);
    if (!link) {
      escalate("flow-problems", `No ${on} link leaves "${qualifiedBlockKey(source)}".`);
      return;
    }
    move({ source, target: qualifyFlowTarget(source.workstream, link.to), linkId: link.id, note,
      ...(on === "changes" ? { rework: "owner" as const } : on === "no" ? { rework: "machine" as const } : {}) });
  }

  function finishExit(source: QualifiedBlock, block: Extract<FlowBlock, { kind: "team" }>, verdict: "pass" | "fail" | "unclear", detail: string): void {
    if (verdict === "pass") {
      follow(source, "next", detail);
      return;
    }
    if (verdict === "unclear") {
      fallback(block.exit.by === "command" ? "cmdcheck" : "exit", detail);
      return;
    }
    const current = edit();
    if (current.lastResult) current.lastResult = { ...current.lastResult, failure: detail };
    const round = current.tries[qualifiedBlockKey(source)] ?? 0;
    const limit = resolveReworkLimit(undefined, block.reworkMax, settings.gates.reworkLimit);
    if (round >= limit) escalate("rework-limit", detail, { continuation: { kind: "same-stage", target: source }, round, limit });
    else move({ source, target: source, linkId: null, note: detail, rework: "machine" });
  }

  function enter(): void {
    if (input.type !== "enter" || context.paused || !input.receiptId || state?.workstream != null || state?.entryReceiptId === input.receiptId) return;
    const target = { workstream: input.workstream, block: input.block };
    const current = edit();
    current.entryReceiptId = input.receiptId;
    current.workstream = target.workstream;
    current.block = target.block;
    const block = findBlock(target);
    const problem = visitProblem(target);
    if (!block || problem) {
      escalate("flow-problems", problem ?? `Block "${qualifiedBlockKey(target)}" is missing.`);
      return;
    }
    openBlock(target, block, "", null, false);
  }

  function transition(current: ItemFlow, source: QualifiedBlock, block: FlowBlock): void {
    const active = current.pendingEffect;
    const matches = (signal: EffectResult, type: PendingEngineEffect["type"]) => active?.type === type
      && active.id === signal.effectId && active.visit === signal.visit && current.visit === signal.visit;
    if (current.held) {
      if (input.type === "resume" && !context.paused && current.held.move) move(current.held.move);
      return;
    }
    switch (input.type) {
      case "stage-started":
        if (block.kind !== "team" || !matches(input, "start-stage") || active?.type !== "start-stage" || active.started) return;
        edit().pendingEffect = { ...active, started: true };
        if (input.runId && current.awaiting) edit().awaiting = { ...current.awaiting, runId: input.runId };
        event({ kind: "conductor", action: "stage-started", text: `Stage ${block.title} started with team ${block.team}`, actor: "conductor",
          runId: input.runId ?? null, data: { team: block.team, round: active.round } });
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
        if (block.kind === "team" && matches(input, "evaluate-exit")) finishExit(source, block, input.result, input.detail);
        return;
      case "checks-result":
        if (block.kind === "team" && current.awaiting?.kind === "checks" && matches(input, "evaluate-exit") && input.result !== "pending") {
          finishExit(source, block, input.result, input.detail);
        }
        return;
      case "decision": {
        if (input.visit !== current.visit || current.awaiting?.kind !== "decision") return;
        if (input.by === "owner" ? current.awaiting.code !== "decision-sent-to-you" : active?.type !== "decide") return;
        const point = current.awaiting.point ?? null;
        const choice = input.by !== "owner" && (input.by === "lead" || (block.kind === "decision" && block.by === "lead"));
        if (choice || input.answer === null || (input.by === "rule" && block.kind === "decision" && !block.rule)) {
          if (input.by !== "owner") fallback(point, choice ? "M2 decision blocks cannot be answered by a team lead." : input.detail, choice ? "send-to-owner" : undefined);
          return;
        }
        event({ kind: "decision", action: "decided", text: input.detail || input.answer,
          actor: input.by === "owner" ? "you" : input.by === "rule" ? "rule" : "conductor", data: { point, answer: input.answer } });
        if (block.kind === "team") finishExit(source, block, input.answer === "yes" ? "pass" : "fail", input.detail);
        else follow(source, input.answer, input.detail);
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
        const unclear = input.timedOut || input.exitCode === null;
        const passed = !unclear && input.exitCode === 0;
        const detail = unclear ? `${block.title} did not return an exit code` : `${block.title} exited ${input.exitCode}`;
        const data = { command: active.command, exitCode: input.exitCode, durationMs: input.durationMs };
        event({ kind: "command", action: input.timedOut ? "timed-out" : "finished", text: detail, actor: "conductor", data });
        if (block.mode === "check") {
          if (unclear) fallback("cmdcheck", detail);
          else follow(source, passed ? "yes" : "no", detail);
        } else if (passed || block.onFail === "warn") {
          if (!passed) event({ kind: "command", action: "warned", text: detail, actor: "conductor", data });
          follow(source, "next", detail);
        } else escalate("command-stopped", detail, { continuation: { kind: "command-retry", target: source } });
        return;
      }
      case "gate-resolved": {
        if (block.kind !== "gate" || current.awaiting?.kind !== "gate" || input.authority !== "worker"
          || current.visit !== input.visit || current.gateOutcome?.operationId === input.operationId || !input.operationId) return;
        const { decision, operationId, note, approvalId, visit } = input;
        edit().gateOutcome = { decision, operationId, note, visit, ...(approvalId && { approvalId }) };
        if (decision === "approved" && block.purpose === "release") {
          const loaded = context.flows[source.workstream];
          const link = loaded && "flow" in loaded && loaded.flow.links.find(({ from, on }) => from === source.block && on === "approved");
          const next = link ? findBlock(qualifyFlowTarget(source.workstream, link.to)) : undefined;
          if (input.endHere || (!settings.gates.runReleaseStage && next?.kind === "team")) {
            ship(block.title, next?.kind === "team" ? next.team : null);
            return;
          }
        }
        follow(source, decision === "changes" ? "changes" : "approved", note);
        return;
      }
    }
  }

  if (input.type === "enter") enter();
  else if (state?.workstream != null && state.block != null && !state.takenOver && !state.terminal) {
    const source = { workstream: state.workstream, block: state.block };
    const block = findBlock(source);
    if (block) transition(state, source, block);
  }
  if (draft) {
    result.state = draft;
    result.status = itemStatus(draft);
  }
  return result;
}

export function workstreamBusy(workstream: string, items: readonly WorkItem[], exceptItemId?: string): boolean {
  return items.some((item) => item.id !== exceptItemId && !item.flow?.takenOver && item.flow?.workstream === workstream
    && item.status !== "shipped" && item.status !== "ended");
}

/** Entry visits and handoff enqueue timestamps share a stable contention order. */
export function compareAdmissions(a: { at: string; itemId: string }, b: { at: string; itemId: string }): number {
  return compareTimestamps(a.at, b.at) || (a.itemId < b.itemId ? -1 : a.itemId === b.itemId ? 0 : 1);
}
