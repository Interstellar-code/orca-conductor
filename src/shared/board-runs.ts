import { factoryParts } from "../ui/run/factory-text";
import { age } from "../ui/panel/runs-model";
import { t } from "../ui/i18n";
import { ITEM_STATE_ICONS } from "./board-views";
import type { RunDetail, RunFactory } from "./views";
import type { WorkItemStatus } from "./work-items";

export type BoardRunStatus = "needs" | "working" | "waiting" | "escalated" | "shipped" | "ended";
export type BoardRunFilter = "all" | "needs" | "working";

export const BOARD_RUN_STATUS_MARKS: Record<BoardRunStatus, string> = { ...ITEM_STATE_ICONS, ended: "■" };
export const BOARD_RUN_STATUS_WORDS: Record<BoardRunStatus, string> = {
  needs: "Needs you", working: "Working", waiting: "Waiting on checks",
  escalated: "Escalated", shipped: "Shipped", ended: "Ended",
};

export function boardRunStatus(input: { itemStatus: WorkItemStatus | null; attention: boolean; briefWaiting: boolean; closed: boolean }): BoardRunStatus {
  if (input.itemStatus === "escalated") return "escalated";
  if (input.itemStatus === "shipped") return "shipped";
  if (input.attention || input.briefWaiting) return "needs";
  if (input.itemStatus === "waiting") return "waiting";
  return input.closed ? "ended" : "working";
}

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

export function filterRows<T extends { status: BoardRunStatus }>(rows: readonly T[], filter: BoardRunFilter): T[] {
  return rows.filter(row => filter === "all" || (filter === "needs" ? row.status === "needs" || row.status === "escalated" : row.status === "working" || row.status === "waiting"));
}

export function countRows(rows: readonly { status: BoardRunStatus }[]): Record<BoardRunFilter, number> {
  const counts = { all: rows.length, needs: 0, working: 0 };
  for (const row of rows) {
    if (row.status === "needs" || row.status === "escalated") counts.needs++;
    if (row.status === "working" || row.status === "waiting") counts.working++;
  }
  return counts;
}

export function splitOrder<T extends { startedAt: string; endedAt: string | null }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    if (!a.endedAt && b.endedAt) return -1;
    if (a.endedAt && !b.endedAt) return 1;
    return Date.parse(b.endedAt || b.startedAt) - Date.parse(a.endedAt || a.startedAt);
  });
}

type AskRun = {
  status: RunDetail["status"];
  members: ReadonlyArray<Pick<RunDetail["members"][number], "agentId" | "role" | "title" | "state" | "retired" | "dispatchedAt">>;
  posts: ReadonlyArray<Pick<RunDetail["posts"][number], "agentId" | "kind" | "text" | "seq">>;
};

export function askedBy(run: AskRun): { agentId: string; title: string; role: string; question: string | null; since: string } | null {
  if (run.status !== "active") return null;
  let member: AskRun["members"][number] | undefined;
  for (const candidate of run.members) {
    if (!candidate.retired && candidate.state === "attention" && (!member || candidate.dispatchedAt < member.dispatchedAt)) member = candidate;
  }
  if (!member) return null;
  let question: AskRun["posts"][number] | undefined;
  for (const post of run.posts) {
    if (post.agentId === member.agentId && post.kind === "question" && (!question || post.seq > question.seq)) question = post;
  }
  return { agentId: member.agentId, title: member.title, role: member.role, question: question?.text ?? null, since: member.dispatchedAt };
}
