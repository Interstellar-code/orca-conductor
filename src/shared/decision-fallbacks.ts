import { resolveDecisionPoints, type DecisionFallback, type FactorySettings } from "./factory-settings";
import type { FlowBlock } from "./workstream-flow";

type DecisionBlock = Pick<Extract<FlowBlock, { kind: "decision" }>, "kind" | "point" | "rule" | "by">;
export type DecisionAnswer = "yes" | "no" | "undecided";
export type DecisionEvidence = {
  answer: DecisionAnswer;
  by: "rule" | "owner" | "lead" | "fallback" | "plan-check" | "jev";
  detail?: string;
};
export type DecisionResolution = { answer: Exclude<DecisionAnswer, "undecided">; by: Exclude<DecisionEvidence["by"], "plan-check">; detail: string }
  | { answer: null; by: "fallback"; detail: string; fallback: DecisionFallback };

/** Keeps all F5.6 defaults (including points that have no fallback) in one place. */
export function effectiveFallback(point: string | null, settings: FactorySettings): DecisionFallback | null {
  return resolveDecisionPoints(settings).find(({ id }) => id === point)?.fallback ?? null;
}

export function resolveDecision(block: DecisionBlock | { kind: "stage-exit" }, input: DecisionAnswer | DecisionEvidence,
  settings: FactorySettings): DecisionResolution {
  const { answer, by, detail } = typeof input === "string" ? { answer: input, by: "rule" as const, detail: undefined } : input;
  const point = block.kind === "stage-exit" ? "exit" : block.point ?? null;
  const fallback = effectiveFallback(point, settings) ?? "send-to-owner";
  if (block.kind === "decision" && by !== "owner" && (by === "lead" || block.by === "lead")) {
    return { answer: null, by: "fallback", fallback: "send-to-owner", detail: "M2 decision blocks cannot be answered by a team lead." };
  }
  if (answer !== "undecided" && (by === "owner" || block.kind === "stage-exit" || block.rule
    || (point === "plancheck" && by === "plan-check") || (by === "jev" && (point === "docscheck" || point === "plancheck")))) {
    return { answer, by: by === "plan-check" ? "rule" : by, detail: detail ?? `Decision: ${answer}.` };
  }
  if (block.kind === "decision" && fallback === "team-lead") {
    return { answer: null, by: "fallback", fallback: "send-to-owner", detail: "M2 only supports the team-lead fallback for Stage exit checks." };
  }
  return { answer: null, by: "fallback", fallback, detail: detail ?? (block.kind === "decision" && !block.rule
    ? "No decision rule answered this block." : "The checks did not settle the decision.") };
}
