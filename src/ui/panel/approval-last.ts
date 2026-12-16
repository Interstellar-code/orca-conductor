import type { ApprovalLast } from "../../shared/views";
import { agoText } from "../run/common";

/** How long the last owner action stays on screen once it can no longer be undone. */
export const LAST_SHOWN_MS = 5 * 60_000;

/**
 * Whether the message about the owner's last action is still shown: while it can be undone, or for
 * five minutes after it happened. A time that cannot be read hides it; a time in the future counts as just now.
 */
export function lastShown(last: Pick<ApprovalLast, "at" | "undoable">, now: number): boolean {
  if (last.undoable) return true;
  const at = Date.parse(last.at);
  return Number.isFinite(at) && Math.max(0, now - at) < LAST_SHOWN_MS;
}

/** The message with its age, "Brief confirmed · 2 min ago". */
export function lastText(last: Pick<ApprovalLast, "at" | "message">, now: number): string {
  const age = agoText(last.at, now);
  return age ? `${last.message} · ${age}` : last.message;
}
