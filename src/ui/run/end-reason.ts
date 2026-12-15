import type { EndReason } from "../../shared/collab";
import { t, type Key } from "../i18n";

export const END_REASON_TEXT = {
  "lead-closed": "runEnd.reason.lead-closed",
  "lead-gone": "runEnd.reason.lead-gone",
  "replaced": "runEnd.reason.replaced",
  "taken-over": "runEnd.reason.taken-over",
  stopped: "runEnd.reason.stopped",
} satisfies { [R in EndReason]: Extract<Key, `runEnd.reason.${R}`> };

export function endReasonText(reason: EndReason): string {
  return t(END_REASON_TEXT[reason]);
}
