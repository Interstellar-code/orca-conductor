import type { Run } from "../shared/collab";
import type { AppliedReceipt } from "../shared/decision-log";
import type { UiDecisionInput } from "./evidence";
import { stillCurrent, withRunDecision, type RunDecisions } from "./decision-effects";
import type { Store } from "./store";

export function createUiCheckDecision(deps: RunDecisions & { store: Pick<Store, "get" | "lead"> }) {
  return async (input: UiDecisionInput, projectId: string, repoRoot: string) => {
    const { runId, taskId, check, resolutionGeneration, evidence } = input;
    const key = `${runId}:${taskId}:${check}:${resolutionGeneration}`;
    const currentTask = (run?: Run) => {
      if (!run || run.stop || run.status !== "active" || run.uiLedger?.undo
        || (run.projectId ?? deps.store.lead(run.leadAgentId)?.projectId) !== projectId
        || run.uiLedger?.attempts.some(row => row.taskId === taskId && row.check === check && row.retired)
        || run.uiLedger?.resolutions.some(row => row.taskId === taskId && (row.check > check
          || (row.check === check && row.resolutionGeneration >= resolutionGeneration)))) return;
      const task = run.tasks.find(row => row.id === taskId);
      const hold = task?.uiCheck;
      if (task && !task.uiRetiring && hold?.state === "waiting" && !hold.effective && !hold.undoneResolution
        && hold.check === check && hold.resolutionGeneration + 1 === resolutionGeneration) return task;
    };
    const before = deps.store.get(runId);
    const task = currentTask(before);
    if (!before || !task) return null;
    const result = await deps.askDecision({ point: "uicheck", projectId, repoRoot, itemId: before.itemId ?? undefined, runId,
      key, rule: input.rule, facts: { labels: evidence.map(row => row.label).join("\n"),
        steps: evidence.map(row => row.step).join("\n"), failedFlags: evidence.map(row => String(row.failed)).join("\n") } });
    if (!stillCurrent(result, key, "uicheck") || !currentTask(deps.store.get(runId))) return null;
    const answer = result.answer === "pass" || result.answer === "send-back" ? result.answer : "undecided";
    let receipt: AppliedReceipt | undefined;
    return {
      answer, decisionId: result.decisionId,
      apply(run: Run, next: Run, at: string) {
        const live = currentTask(run);
        if (!live || live.updatedAt !== task.updatedAt || live.uiCheck?.evidenceCount !== task.uiCheck?.evidenceCount
          || run.itemId !== before.itemId || run.factoryVisit?.visitAt !== before.factoryVisit?.visitAt) throw new Error("UI check changed.");
        if (result.mode === "off") return next;
        const effect = result.by === "jev" ? deps.effects.describeEffect({ kind: "uicheck", revision: (run.decisionSequence ?? 0) + 1,
          visitId: run.factoryVisit?.visitAt ?? run.id, afterId: result.decisionId, startedRunId: null,
          before: { state: live.state, owner: live.owner, result: live.result, holdId: key } }) : { kind: "none" as const };
        const saved = withRunDecision(next, { point: "uicheck", projectId, at, taskId, check, resolutionGeneration }, result, effect);
        receipt = saved.decisionReceipts!.at(-1);
        return saved;
      },
      async publish() { if (receipt) await deps.record(receipt); },
    } as const;
  };
}
