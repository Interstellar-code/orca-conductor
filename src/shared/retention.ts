export const KEEP_AT_LEAST_DEFAULT = 200;
export const KEEP_AT_LEAST_MIN = 50;
export const KEEP_AT_LEAST_MAX = 2000;
export const KEEP_DAYS_MIN = 7;
export const KEEP_DAYS_MAX = 3650;

export interface RetentionSettings {
  keepDays: number | null;
  keepAtLeast: number;
}

interface ClosedRun {
  id: string;
  endedAt: string | null;
  updatedAt: string;
}

/** Plan removals for one project; `closed` contains the closed runs still outside the archive. */
export function planRetention<Row extends ClosedRun>({ rows, closed, openRunIds, chainKept, settings, now }: {
  rows: readonly Row[];
  closed: readonly ClosedRun[];
  openRunIds: ReadonlySet<string>;
  chainKept: ReadonlySet<string>;
  settings: RetentionSettings;
  now: number;
}) {
  const result = { remove: [] as Row[], keptByMinimum: 0, keptByOpenItem: 0, keptByChain: 0 };
  if (settings.keepDays === null || !rows.length) return result;
  const cutoff = now - settings.keepDays * 86_400_000;
  if (!Number.isFinite(now) || !Number.isFinite(cutoff)) return result;

  const endTimes = new Map<string, number>();
  for (const list of [closed, rows]) {
    for (const row of list) {
      const end = Date.parse(row.endedAt ?? row.updatedAt);
      if (!Number.isFinite(end)) return result;
      endTimes.set(row.id, Math.max(endTimes.get(row.id) ?? end, end));
    }
  }
  const newest = [...endTimes].sort(([a, first], [b, second]) => second - first || (a < b ? -1 : a > b ? 1 : 0));
  const minimum = new Set(newest.slice(0, settings.keepAtLeast).map(([id]) => id));

  for (const row of rows) {
    const { id } = row;
    if (!(endTimes.get(id)! < cutoff)) continue;
    if (minimum.has(id)) result.keptByMinimum++;
    else if (openRunIds.has(id)) result.keptByOpenItem++;
    else if (chainKept.has(id)) result.keptByChain++;
    else result.remove.push(row);
  }
  result.remove.sort((a, b) => endTimes.get(a.id)! - endTimes.get(b.id)! || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return result;
}
