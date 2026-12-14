import type { Run } from "../shared/collab";
import { currentVisit } from "../shared/work-items";
import { readFactorySettings } from "./factory-settings";
import type { FactoryState } from "./factory-state";
import type { WorkItems } from "./work-items";

export async function readGateSettings({ projectPath }: { projectPath: string }) {
  const result = await readFactorySettings(projectPath);
  return result.ok ? { ok: true as const, settings: result.settings.gates } : result;
}

type PausePort = Pick<FactoryState, "isPaused">;
export type StartHoldReason = "paused" | "quiet-hours";

export class StartHoldError extends Error {
  readonly code = "state_unreadable";

  constructor(readonly path: string, message: string) {
    super(message);
    this.name = "StartHoldError";
  }
}

/** A start must recheck this under the namespace admission lock before reserving work. */
export async function startHold(state: PausePort, projectId: string, _now: string): Promise<StartHoldReason | null> {
  const result = await state.isPaused(projectId);
  if (!result.ok) throw new StartHoldError(result.error.path, result.error.message);
  return result.paused || result.resume ? "paused" : null;
}

export async function startAllowed(state: PausePort, projectId: string, now: string): Promise<boolean> {
  return await startHold(state, projectId, now) === null;
}

/** Admission shares Pause's lock; the caller performs host operations only after releasing it. */
export function factoryStaffingAllowed(
  items: Pick<WorkItems, "withFlowLock" | "get">, state: PausePort, run: Run, now: string,
): Promise<boolean> {
  return items.withFlowLock(async () => {
    if (!run.itemId || !run.projectId) return false;
    const item = await items.get(run.itemId);
    if (!item || item.projectId !== run.projectId || item.status === "shipped" || item.status === "ended" || item.flow?.takenOver) return false;
    const visit = currentVisit(item);
    if (!visit || (visit.runId !== null && visit.runId !== run.id) || (run.factoryVisit
      ? visit.stage !== run.factoryVisit.blockId || visit.at !== run.factoryVisit.visitAt || visit.workstream !== run.workstream
      : visit.runId !== run.id)) return false;
    return startAllowed(state, item.projectId, now);
  });
}
