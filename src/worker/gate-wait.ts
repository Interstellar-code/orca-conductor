import type { FlowSet, StepResult } from "../shared/engine";
import { gateRequiresApproval } from "../shared/gates";
import { itemLabel, type WorkItem } from "../shared/work-items";

/**
 * Adds the wait event for a gate this step opened. Every save after a `step()` that can land on a gate calls it:
 * F18 notifies from this event, so a path without it waits silently. A Plan gate with approval off gets none.
 */
export function noteGateWait(context: Pick<FlowSet, "flows" | "settings" | "at">, item: WorkItem, result: StepResult): void {
  const next = result.state;
  if (!next?.visit || !next.workstream || next.visit === item.flow?.visit || result.status !== "needs" || next.awaiting?.code !== "gate-waiting") return;
  const loaded = context.flows[next.workstream];
  if (!loaded || !("flow" in loaded)) return;
  const gate = loaded.flow.blocks.find(({ id }) => id === next.block);
  if (gate?.kind !== "gate" || !gateRequiresApproval(gate, context.settings.gates)) return;
  result.events.push({ kind: "conductor", action: "gate-waiting", actor: "conductor", operationId: `gate-waiting:${next.visit}`, at: context.at,
    text: `${itemLabel(item)} waits at ${gate.title}`, meta: `${loaded.flow.name} › ${gate.title}` });
}
