import type { Run } from "../shared/collab";
import { currentVisit } from "../shared/work-items";
import { readFactorySettings } from "./factory-settings";
import type { FactoryState } from "./factory-state";
import { readPause } from "./start-hold";
import type { WorkItems } from "./work-items";

export async function readGateSettings({ projectPath }: { projectPath: string }) {
  const result = await readFactorySettings(projectPath);
  return result.ok ? { ok: true as const, settings: result.settings.gates } : result;
}

type PausePort = Pick<FactoryState, "isPaused">;

/** Admission shares Pause's lock; the caller performs host operations only after releasing it. */
export function factoryStaffingAllowed(
  items: Pick<WorkItems, "withFlowLock" | "get">, state: PausePort, run: Run, _now: string,
): Promise<boolean> {
  return items.withFlowLock(async () => {
    if (!run.itemId || !run.projectId) return false;
    const item = await items.get(run.itemId);
    if (!item || item.projectId !== run.projectId || item.status === "shipped" || item.status === "ended" || item.flow?.takenOver) return false;
    const visit = currentVisit(item);
    if (!visit || (visit.runId !== null && visit.runId !== run.id) || (run.factoryVisit
      ? visit.stage !== run.factoryVisit.blockId || visit.at !== run.factoryVisit.visitAt || visit.workstream !== run.workstream
      : visit.runId !== run.id)) return false;
    const pause = await readPause(state, item.projectId);
    return !pause.paused && !pause.resume;
  });
}
