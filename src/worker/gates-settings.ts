import { readFactorySettings } from "./factory-settings";
import type { FactoryState } from "./factory-state";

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
