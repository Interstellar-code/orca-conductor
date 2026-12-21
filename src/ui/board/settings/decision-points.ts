import { STUCK_FALLBACK_CHOICES } from "../../../shared/board-settings";
import type { DecisionFallback } from "../../../shared/factory-settings";
import type { JevPoint } from "../../../shared/jev-points";

export function fallbackChoices(id: JevPoint): readonly DecisionFallback[] | null {
  switch (id) {
    case "plan":
    case "review": return null;
    case "stuck": return STUCK_FALLBACK_CHOICES;
    case "rolestart": return ["team-lead", "hold"];
    case "exit": return ["team-lead", "send-to-owner", "hold"];
    default: return ["send-to-owner", "hold"];
  }
}
