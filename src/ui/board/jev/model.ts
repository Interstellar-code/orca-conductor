import type { UndoVerdict } from "../../../shared/decision-log";
import type { JevStatus } from "./data";

// S1 A1: board proposals only. S3 J2: TypeSafe accepts images, but M6 sends text only.
export const BOARD_SETUP_AUTHORIZED = false;
export const JEV_TEXT_ONLY = true;

export function jevLive(status: JevStatus | null | undefined): boolean {
  return status?.mode === "on" && status.model !== "rules";
}

export const scoreText = (score: number) => score.toFixed(2);
export const thresholdText = (threshold: number) => threshold.toFixed(2);
export const undoVisible = (undo: Pick<UndoVerdict, "state">) => undo.state === "available";
