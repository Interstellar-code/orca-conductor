import { BUSY_LOCK_CODE, BUSY_SWEEP_META, QUIET_SWEEP_META, type IntakeSweepState } from "../shared/intake";
import { compareTimestamps, type FactoryEvent } from "../shared/work-items";

const isSweep = (event: FactoryEvent) => event.kind === "automation" && event.action === "sweep-ran"
  && (!event.data?.automation || event.data.automation === "Intake sweep");

/**
 * The latest automation events, with each project's saved sweep where that is newer: a scheduled sweep that finds
 * nothing saves its time but writes no event. A busy lock is shown as a wait, not as a failure.
 */
export function withSavedSweeps(events: readonly FactoryEvent[], saved: IntakeSweepState["projects"], at: string): FactoryEvent[] {
  const newest = new Map<string, FactoryEvent>();
  const rest: FactoryEvent[] = [];
  for (const event of events) {
    if (!isSweep(event) || !event.projectId) { rest.push(event); continue; }
    const previous = newest.get(event.projectId);
    if (!previous || compareTimestamps(event.at, previous.at) > 0) newest.set(event.projectId, event);
  }
  for (const [projectId, sweep] of Object.entries(saved)) {
    const event = newest.get(projectId);
    if (compareTimestamps(sweep.at, at) > 0 || (event && compareTimestamps(event.at, sweep.at) >= 0)) continue;
    newest.set(projectId, { id: `saved-sweep:${projectId}`, at: sweep.at, kind: "automation", action: "sweep-ran", text: "Intake sweep ran",
      meta: sweep.result === "error" ? "" : QUIET_SWEEP_META, itemId: null, runId: null, projectId, actor: "automation",
      data: { result: sweep.result, reason: sweep.reason, claimed: 0, automation: "Intake sweep" } });
  }
  return [...rest, ...[...newest.values()].map((event) => event.data?.reason === BUSY_LOCK_CODE
    ? { ...event, meta: BUSY_SWEEP_META, data: { ...event.data, result: "skipped", reason: null } } : event)];
}
