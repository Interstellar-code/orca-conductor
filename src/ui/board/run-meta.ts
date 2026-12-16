import type { EndReason } from "../../shared/collab";
import type { BoardRunStatus } from "../../shared/board-runs";
import type { RunFactory } from "../../shared/views";
import { endReasonText } from "../run/end-reason";
import { age } from "../panel/runs-model";
import { factoryParts } from "../run/factory-text";

type MetaRow = {
  kind: "run" | "starting";
  status: BoardRunStatus;
  team?: string | null;
  factory: RunFactory | null;
  meta: { where: string | null; detail: string | null };
  tasks: { done: number; total: number };
  endReason: EndReason | null;
  startedAt: string;
  endedAt: string | null;
};

export function boardRunTitle(row: { title: string; factory: RunFactory | null }): string {
  const label = row.factory?.itemLabel;
  if (!label) return row.title;
  const prefix = `${label} `;
  return row.title.startsWith(prefix + prefix) ? row.title.slice(prefix.length) : row.title.startsWith(prefix) ? row.title : prefix + row.title;
}

export function boardRunMeta(row: MetaRow, now: number): string {
  if (row.kind === "starting") return [row.meta.detail, row.team].filter(Boolean).join(" · ");
  const factory = row.factory && factoryParts(row.factory);
  const endReason = row.endReason ? endReasonText(row.endReason) : null;
  // The badge in the row's first line already carries the status, so the meta leaves that word out.
  const repeated = row.status === "escalated" ? "escalated" : row.status === "waiting" ? "waiting on checks" : null;
  const detail = row.meta.detail && repeated
    ? row.meta.detail.split(" · ").filter((part) => !part.toLowerCase().startsWith(repeated)).join(" · ") || null
    : row.meta.detail;
  return [
    row.meta.where || factory?.where || "One-off · no workstream",
    row.tasks.total ? `${row.tasks.done} of ${row.tasks.total} tasks` : null,
    detail,
    row.endedAt ? endReason : null,
    age(row.endedAt || row.startedAt, now),
  ].filter(Boolean).join(" · ");
}
