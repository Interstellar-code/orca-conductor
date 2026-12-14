import type { RunFactory } from "../../shared/views";
import { t } from "../i18n";
import { age } from "../panel/runs-model";
import { factoryParts } from "../run/factory-text";

type MetaRow = {
  kind: "run" | "starting";
  team?: string | null;
  factory: RunFactory | null;
  meta: { where: string | null; detail: string | null };
  tasks: { done: number; total: number };
  endReason: string | null;
  startedAt: string;
  endedAt: string | null;
};

export function boardRunMeta(row: MetaRow, now: number): string {
  if (row.kind === "starting") return [row.meta.detail, row.team].filter(Boolean).join(" · ");
  const factory = row.factory && factoryParts(row.factory);
  const endReason = row.endReason === "stopped" ? "Stopped by you" : row.endReason ? t(`runEnd.reason.${row.endReason}`) : null;
  return [
    row.meta.where || factory?.where || "One-off · no workstream",
    factory?.round,
    factory?.checks,
    row.tasks.total ? `${row.tasks.done} of ${row.tasks.total} tasks` : null,
    row.meta.detail,
    row.endedAt ? endReason : null,
    age(row.endedAt || row.startedAt, now),
  ].filter(Boolean).join(" · ");
}
