import type { Run } from "./collab";
import { taskSettled } from "./role-start";
import type { ExitBy } from "./engine";
import { resolveDecisionPoints, type DecisionFallback, type FactorySettings } from "./factory-settings";

type RunFacts = Pick<Run, "id" | "status" | "endReason" | "supersededBy" | "outcome" | "outcomeBy" | "tasks">;
export interface ExitCheckResult {
  result: "pass" | "fail" | "unclear";
  detail: string;
  fallback?: DecisionFallback;
}
type Evaluate = (run: RunFacts) => ExitCheckResult;
type RunLookup = (id: string) => RunFacts | null | undefined;

export function checksPass(run: RunFacts): ExitCheckResult {
  if (run.status !== "closed" || run.endReason !== "lead-closed") {
    return { result: "unclear", detail: "The stage did not close normally with its lead." };
  }
  let counted = false;
  for (const task of run.tasks) {
    if (task.state === "dropped") continue;
    if (!taskSettled(task)) return { result: "fail", detail: `Task ${task.id} (${task.title}) is not done.` };
    counted = true;
  }
  if (!counted) return { result: "unclear", detail: "The stage has no non-dropped tasks to check." };
  if (!run.outcome) return { result: "unclear", detail: "The stage did not record an outcome." };
  return run.outcome === "done" ? { result: "pass", detail: "The lead closed the stage with every task done." }
    : { result: "fail", detail: `The stage ended ${run.outcome}.` };
}

export function leadDecides(run: RunFacts): ExitCheckResult {
  if (run.status !== "closed" || run.endReason !== "lead-closed" || run.outcomeBy !== "lead" || !run.outcome) {
    return { result: "unclear", detail: "There is no final decision from the stage lead." };
  }
  return { result: run.outcome === "done" ? "pass" : "fail", detail: `The stage lead reported ${run.outcome}.` };
}

/** A replaced predecessor cannot decide the stage, even when it marked every task done. */
export function chainRuns(run: RunFacts, lookup: RunLookup, evaluate: Evaluate = checksPass): ExitCheckResult {
  const seen = new Set<string>();
  let current = run;
  while (current.endReason === "replaced") {
    seen.add(current.id);
    const next = current.supersededBy;
    const successor = next && !seen.has(next) ? lookup(next) : undefined;
    if (!successor || successor.id !== next) return { result: "unclear", detail: "The stage replacement chain has no final run." };
    current = successor;
  }
  return evaluate(current);
}

export function evaluateStageExit(run: RunFacts, how: Extract<ExitBy, "checks" | "checks-then-jev" | "lead">,
  settings: FactorySettings, lookup?: RunLookup): ExitCheckResult {
  const evaluate = (last: RunFacts): ExitCheckResult => {
    const verdict = how === "lead" ? leadDecides(last) : checksPass(last);
    if (verdict.result !== "unclear") return verdict;
    const fallback = resolveDecisionPoints(settings).find(({ id }) => id === "exit")?.fallback;
    if (fallback === "team-lead" && how !== "lead") {
      const answer = leadDecides(last);
      if (answer.result !== "unclear") return answer;
    }
    return fallback ? { ...verdict, fallback } : verdict;
  };
  return lookup || run.endReason === "replaced" ? chainRuns(run, lookup ?? (() => undefined), evaluate) : evaluate(run);
}
