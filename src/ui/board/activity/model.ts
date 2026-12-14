import { dayBucket } from "../../../shared/board-activity";
import type { ActivityRow } from "../../../shared/board-views";

export function groupByDay(rows: ActivityRow[], now: number): { today: ActivityRow[]; earlier: ActivityRow[] } {
  const groups: { today: ActivityRow[]; earlier: ActivityRow[] } = { today: [], earlier: [] };
  for (const row of rows) groups[dayBucket(row.at, now)].push(row);
  return groups;
}

export function mergePages(older: ActivityRow[], head: ActivityRow[]): ActivityRow[] {
  const seen = new Set(head.map((row) => row.id));
  return [...head, ...older.filter((row) => !seen.has(row.id))];
}

export function shortWhen(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at;
  return `${date.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false })}`;
}
