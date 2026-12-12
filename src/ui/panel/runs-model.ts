import type { RunListEntry, RunListPage, RunListQuery } from "../../shared/views";

export const RUNS_PAGE_SIZE = 50;

export function rowState(entry: Pick<RunListEntry, "members">): "needs" | "working" | "idle" {
  if (entry.members.attention || entry.members.failed) return "needs";
  return entry.members.working ? "working" : "idle";
}

export function age(createdAt: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(createdAt)) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h`;
  return `${Math.floor(hours / 24)} d`;
}

export function startOfToday(now: number): string {
  const date = new Date(now);
  date.setHours(0, 0, 0, 0);
  return date.toISOString();
}

export interface ActiveRuns {
  all: RunListEntry[];
  factory: RunListEntry[];
  factoryTotal: number;
  ids: Map<string, boolean>;
}

export async function collectActiveRuns(
  read: (query: RunListQuery) => Promise<RunListPage>,
  projectId: string | undefined,
  signal: AbortSignal,
): Promise<ActiveRuns> {
  const active: ActiveRuns = { all: [], factory: [], factoryTotal: 0, ids: new Map() };
  const query: RunListQuery = { scope: "live", status: "active", limit: RUNS_PAGE_SIZE };
  if (projectId !== undefined) query.projectId = projectId;
  let cursor: string | null = null;
  do {
    signal.throwIfAborted();
    const page = await read(cursor === null ? query : { ...query, cursor });
    signal.throwIfAborted();
    for (const entry of page.entries) {
      if (active.ids.has(entry.id)) continue;
      const factory = !!entry.factory;
      active.ids.set(entry.id, factory);
      if (active.all.length <= RUNS_PAGE_SIZE) active.all.push(entry);
      if (factory) {
        active.factoryTotal++;
        if (active.factory.length <= RUNS_PAGE_SIZE) active.factory.push(entry);
      }
    }
    cursor = page.nextCursor;
  } while (cursor !== null);
  return active;
}

export function splitRuns(active: ActiveRuns, allRuns: boolean, pinnedId: string | null): Pick<RunListPage, "entries" | "total"> {
  const hasPin = pinnedId !== null && (allRuns ? active.ids.has(pinnedId) : active.ids.get(pinnedId) === true);
  const total = (allRuns ? active.ids.size : active.factoryTotal) - (hasPin ? 1 : 0);
  const source = allRuns ? active.all : active.factory;
  const index = hasPin ? source.findIndex((entry) => entry.id === pinnedId) : -1;
  const entries = index >= 0 && index < RUNS_PAGE_SIZE ? source.filter((_, at) => at !== index)
    : source.length > RUNS_PAGE_SIZE ? source.slice(0, RUNS_PAGE_SIZE) : source;
  return { entries, total };
}
