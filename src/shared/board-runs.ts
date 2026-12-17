import { ITEM_STATE_ICONS } from "./board-views";
import type { RunDetail, RunListEntry } from "./views";
import type { WorkItemStatus } from "./work-items";

export type BoardRunStatus = "needs" | "working" | "waiting" | "escalated" | "shipped" | "ended";
export type BoardRunFilter = "all" | "needs" | "working";

export const BOARD_RUN_STATUS_MARKS: Record<BoardRunStatus, string> = { ...ITEM_STATE_ICONS, ended: "■" };
export const BOARD_RUN_STATUS_WORDS: Record<BoardRunStatus, string> = {
  needs: "Needs you", working: "Working", waiting: "Waiting on checks",
  escalated: "Escalated", shipped: "Shipped", ended: "Ended",
};

export function boardRunStatus(input: { itemStatus: WorkItemStatus | null; attention: boolean; briefWaiting: boolean; waitingOnChecks: boolean; closed: boolean }): BoardRunStatus {
  if (input.itemStatus === "escalated") return "escalated";
  if (input.itemStatus === "shipped") return "shipped";
  if (!input.closed && (input.attention || input.briefWaiting)) return "needs";
  if (input.waitingOnChecks) return "waiting";
  return input.closed ? "ended" : "working";
}

export function indexedBoardRunStatus(row: RunListEntry): BoardRunStatus {
  return boardRunStatus({
    itemStatus: row.factory?.itemStatus ?? null, waitingOnChecks: row.factory?.waitingOn === "checks",
    attention: row.members.attention > 0, briefWaiting: false, closed: row.status === "closed",
  });
}

type DirectRunCandidate = {
  status: BoardRunStatus;
  factory?: RunListEntry["factory"] | null;
  factoryStarted?: true;
  startedAt: string;
  endedAt: string | null;
  archived: boolean;
};

export function selectDirectRuns<T extends DirectRunCandidate>(rows: readonly T[]) {
  return rows.filter((row): row is T & { status: "needs" | "working" | "waiting" } =>
    row.factory == null && !row.factoryStarted && !row.endedAt && !row.archived
      && (row.status === "needs" || row.status === "working" || row.status === "waiting"))
    .sort((a, b) => Number(b.status === "needs") - Number(a.status === "needs")
      || Date.parse(b.startedAt) - Date.parse(a.startedAt));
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
