import { appliedReceiptSchema, decisionLabels, type AppliedReceipt, type DecisionEffect } from "../shared/decision-log";
import type { AskedDecision } from "./ask-decision";
import type { AskDecision } from "./ask-decision";
import type { Run } from "../shared/collab";
import { currentVisit, type WorkItem } from "../shared/work-items";
import type { DecisionLogDeps } from "./decision-log";

type Effect = Exclude<DecisionEffect, { kind: "none" }>;
type Reopen = NonNullable<DecisionLogDeps["reopenAtPoint"]>;
type Subject = Pick<AppliedReceipt, "projectId" | "point" | "revision" | "commitSequence" | "at">
  & Partial<Pick<AppliedReceipt, "itemId" | "runId" | "taskId" | "check" | "resolutionGeneration">>;

export interface DecisionEffects {
  register(kind: Effect["kind"], reopen: Reopen): void;
  reopenAtPoint: Reopen;
  describeEffect(effect: Effect): Effect;
}

export function createDecisionEffects(): DecisionEffects {
  const handlers = new Map<Effect["kind"], Reopen>();
  const reopenAtPoint: Reopen = (effect, context) => {
    const reopen = handlers.get(effect.kind);
    if (!reopen) throw new Error(`No Undo handler for ${effect.kind}.`);
    return reopen(effect, context);
  };
  return {
    register(kind: Effect["kind"], reopen: Reopen) {
      if (handlers.has(kind)) throw new Error(`Duplicate Undo handler for ${kind}.`);
      handlers.set(kind, reopen);
    },
    reopenAtPoint,
    describeEffect(effect: Effect) {
      if (!handlers.has(effect.kind)) throw new Error(`No Undo handler for ${effect.kind}.`);
      return effect;
    },
  };
}

/** A later stage is not authority to stop a run on behalf of an earlier routing choice. */
export function routingVisitMatches(item: WorkItem, effect: Effect, run?: Run) {
  const visit = currentVisit(item);
  if (!visit?.runId && !effect.startedRunId) return !item.flow?.awaiting?.runId
    && !(item.flow?.pendingEffect?.type === "start-stage" && item.flow.pendingEffect.started);
  return !!visit?.runId && effect.startedRunId === visit.runId && run?.id === visit.runId
    && run.projectId === item.projectId && run.itemId === item.id && run.factoryVisit?.visitAt === visit.at
    && run.factoryVisit.blockId === item.flow?.block && (!item.flow.awaiting?.runId || item.flow.awaiting.runId === run.id);
}

export function cardDecisionKey(itemId: string, visit: string, waitingAt: string) {
  return `card:${itemId}:${visit}:${waitingAt}`;
}

/** Evaluate against the locked subject, never the pre-ask snapshot. */
export function stillCurrent(result: AskedDecision, key: string, point: AppliedReceipt["point"]) {
  return !result.reused && result.decisionId === `${point}:${key}`;
}

export interface RunDecisions {
  effects: DecisionEffects;
  askDecision: AskDecision;
  record(receipt: AppliedReceipt): Promise<unknown>;
}

export function withRunDecision(run: Run, subject: Omit<Subject, "revision" | "commitSequence" | "runId" | "itemId">,
  result: AskedDecision, effect: DecisionEffect): Run {
  if (run.decisionReceipts?.some(receipt => receipt.decisionId === result.decisionId)) throw new Error("Duplicate run decision.");
  const sequence = (run.decisionSequence ?? run.decisionReceipts?.reduce((max, r) => Math.max(max, r.commitSequence), 0) ?? 0) + 1;
  const receipt = decisionReceipt({ ...subject, runId: run.id, itemId: run.itemId ?? null, revision: sequence, commitSequence: sequence }, result, effect);
  return { ...run, projectId: subject.projectId, decisionSequence: sequence, decisionReceipts: [...run.decisionReceipts ?? [], receipt] };
}

/** Called inside the subject mutation, after checking the visit and before committing its transition. */
export function decisionReceipt(subject: Subject, result: AskedDecision, effect: DecisionEffect): AppliedReceipt {
  if (result.reused || result.mode === "off" || result.outcome === "rule" || result.outcome === "fallback") {
    throw new Error("Not a new Jev result.");
  }
  const answer = result.answer ?? result.advice;
  const outcome = result.outcome === "jev-decided" ? "decided" : result.outcome === "advised" ? "advice"
    : result.outcome === "below-threshold" ? "sent-to-you" : "no-answer";
  return appliedReceiptSchema.parse({
    itemId: null, runId: null, taskId: null, check: null, resolutionGeneration: null, ...subject,
    decisionId: result.decisionId, ...decisionLabels(subject.point, answer), question: result.question,
    answer, score: result.score, note: result.note, outcome, effect, latencyMs: result.latencyMs,
    mode: result.mode, threshold: result.threshold, fallback: result.fallback, ...(result.reason && { reason: result.reason }),
  });
}
