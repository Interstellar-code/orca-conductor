import type { RunListEntry, RunListPage, RunListQuery } from "../../shared/views";
import { t } from "../i18n";

export const RUNS_PAGE_SIZE = 50;

export function rowState(entry: Pick<RunListEntry, "members">): "needs" | "working" | "idle" {
  if (entry.members.attention || entry.members.failed) return "needs";
  return entry.members.working ? "working" : "idle";
}

export function age(createdAt: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(createdAt)) / 60_000));
  if (minutes < 60) return t("runs.age.min", { count: minutes });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t("runs.age.hour", { count: hours });
  return t("runs.age.day", { count: Math.floor(hours / 24) });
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

type ReadRuns = (query: RunListQuery) => Promise<RunListPage>;

export async function readPages(read: ReadRuns, query: RunListQuery, signal: AbortSignal, accept: (entry: RunListEntry) => void) {
  let cursor: string | null = null;
  do {
    signal.throwIfAborted();
    const page = await read(cursor === null ? query : { ...query, cursor });
    signal.throwIfAborted();
    for (const entry of page.entries) accept(entry);
    cursor = page.nextCursor;
  } while (cursor !== null);
}

export async function collectActiveRuns(
  read: ReadRuns,
  projectId: string | undefined,
  signal: AbortSignal,
): Promise<ActiveRuns> {
  const active: ActiveRuns = { all: [], factory: [], factoryTotal: 0, ids: new Map() };
  const query: RunListQuery = { scope: "live", status: "active", limit: RUNS_PAGE_SIZE, ...(projectId !== undefined ? { projectId } : {}) };
  await readPages(read, query, signal, (entry) => {
    const factory = !!entry.factory;
    if (active.ids.has(entry.id)) return;
    active.ids.set(entry.id, factory);
    if (active.all.length <= RUNS_PAGE_SIZE) active.all.push(entry);
    if (factory) {
      active.factoryTotal++;
      if (active.factory.length <= RUNS_PAGE_SIZE) active.factory.push(entry);
    }
  });
  return active;
}

export async function collectFactoryRuns(read: ReadRuns, projectId: string | undefined, signal: AbortSignal): Promise<ActiveRuns> {
  const active = await collectActiveRuns(read, projectId, signal);
  const closed: RunListEntry[] = [];
  const checksIds = new Set<string>();
  const query: RunListQuery = {
    scope: "live", status: "closed", waitingOn: "checks", limit: RUNS_PAGE_SIZE,
    ...(projectId !== undefined ? { projectId } : {}),
  };
  await readPages(read, query, signal, (entry) => {
    if (!entry.factory || checksIds.has(entry.id)) return;
    checksIds.add(entry.id);
    if (!active.ids.has(entry.id)) {
      active.ids.set(entry.id, true);
      active.factoryTotal++;
    }
    if (closed.length <= RUNS_PAGE_SIZE) closed.push(entry);
  });

  // Both feeds use the worker's descending (createdAt, id) order. An overlapping
  // row keeps that key when it closes, so a prefix from each feed is sufficient.
  const merged: RunListEntry[] = [];
  let i = 0;
  let j = 0;
  while (merged.length <= RUNS_PAGE_SIZE) {
    const nextActive = active.factory[i];
    const nextClosed = closed[j];
    if (nextActive && checksIds.has(nextActive.id)) { i++; continue; }
    if (!nextActive && !nextClosed) break;
    if (nextActive && (!nextClosed || (nextActive.createdAt === nextClosed.createdAt ? nextActive.id > nextClosed.id : nextActive.createdAt > nextClosed.createdAt))) {
      merged.push(nextActive);
      i++;
    } else if (nextClosed) {
      merged.push(nextClosed);
      j++;
    }
  }
  active.factory = merged;
  return active;
}

export type RunsView = "factory" | "all";

export function defaultRunsView(runs: ActiveRuns): RunsView {
  return runs.factoryTotal === 0 && runs.ids.size > 0 ? "all" : "factory";
}

export function otherActiveRuns(runs: ActiveRuns, pinnedId: string | null): number {
  // The combined Factory read puts closed checks in both ids and factoryTotal.
  const pinnedOther = pinnedId !== null && runs.ids.get(pinnedId) === false;
  return runs.ids.size - runs.factoryTotal - (pinnedOther ? 1 : 0);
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
