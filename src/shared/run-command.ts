import type { FactoryEvent } from "./work-items";

export type CommandFrom = "settings" | "runs" | "report";

export function isManualCommandEvent(event: Pick<FactoryEvent, "kind" | "data">): boolean {
  return event.kind === "command" && event.data?.trigger === "manual";
}
