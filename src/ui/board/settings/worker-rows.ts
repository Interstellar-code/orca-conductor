import type { FactorySummary } from "../../../shared/views";
import { t } from "../../i18n";
import { agoText } from "../../run/common";

type History = Pick<FactorySummary["automations"][number], "lastRunAt" | "detail">;

export function stallLastRun(history: History | undefined, enabled: boolean, missing: string, now: number): string {
  if (!history) return missing;
  if (!history.lastRunAt) return t(enabled ? "board.settings.automations.stallNever" : "board.settings.automations.stallNoNudges");
  const age = agoText(history.lastRunAt, now);
  return history.detail ? t("board.settings.automations.stallLastRun", { age, detail: history.detail }) : age;
}
