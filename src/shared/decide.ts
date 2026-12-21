import type { DecisionFallback } from "./factory-settings";
import type { JevQuestion, JevReason, JevResult } from "./jev";
import { isJevPoint, type PointMode } from "./jev-points";

export const NEVER_ASKED = ["merge", "release", "delete", "plan-approval", "release-gate"] as const;
export const isAskable = isJevPoint;

export interface DecisionInput {
  point: string;
  mode: PointMode;
  threshold: number;
  rule: { answer: string } | "undecided" | null;
  jev: JevResult | "not-asked";
  choices: JevQuestion["choices"];
  fallback: DecisionFallback | null;
}

export interface Decision {
  outcome: "rule" | "fallback" | "advised" | "jev-decided" | "below-threshold" | "unavailable";
  by: "rule" | "fallback" | "jev";
  answer: string | null;
  score: number | null;
  note: string | null;
  fallback: DecisionFallback | null;
  advice: string | null;
  reason?: JevReason;
}

export function needsJev(point: string, mode: PointMode, rule: DecisionInput["rule"]) {
  return mode !== "off" && isAskable(point) && (rule === null || rule === "undecided");
}

export function decide({ point, mode, threshold, rule, jev, choices, fallback }: DecisionInput): Decision {
  const base: Decision = {
    outcome: "fallback", by: "fallback", answer: null, score: null, note: null, advice: null, fallback,
  };
  if (rule && rule !== "undecided") return { ...base, outcome: "rule", by: "rule", answer: rule.answer };
  if (!needsJev(point, mode, rule)) return base;
  if (jev === "not-asked" || jev.kind === "none") {
    return { ...base, outcome: "unavailable", reason: jev === "not-asked" ? "no-input" : jev.reason };
  }
  const { choice, score } = jev;
  if (typeof choice !== "string" || !choice.trim() || !choices.includes(choice) || !Number.isFinite(score) || score < 0 || score > 1) {
    return { ...base, outcome: "unavailable", reason: "invalid-answer" };
  }
  const note = jev.note?.slice(0, 300) ?? null;
  const adviceOnly = mode === "advise" || point === "plan" || point === "review";
  if (!adviceOnly && score >= threshold) {
    return { ...base, outcome: "jev-decided", by: "jev", answer: choice, score, note };
  }
  return { ...base, outcome: adviceOnly ? "advised" : "below-threshold", advice: choice, score, note };
}
