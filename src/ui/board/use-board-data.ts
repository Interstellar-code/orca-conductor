import { useEffect, useRef, useState } from "react";
import type { BoardProjectView, CapacityView } from "../../shared/board-views";
import type { FactorySettingsView, FactoryStatusResult, FactorySummary } from "../../shared/views";
import type { BoardData } from "./board-model";
import type { BoardScope } from "./tabs";
import { onSidebarChanged } from "../panel/changed";

export interface BoardReads {
  summary(scope: BoardScope): Promise<FactorySummary>;
  capacity(scope: BoardScope): Promise<CapacityView | CapacityView[]>;
  status(project: { projectId: string }): Promise<FactoryStatusResult>;
  settings(project: { projectId: string }): Promise<FactorySettingsView>;
}

const empty: BoardData = { summary: null, capacity: null, intake: null, statuses: [], summaryError: null, statusError: null, settingsError: null };

function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

async function readBoard(reads: BoardReads, scope: BoardScope, projects: readonly BoardProjectView[], signal: AbortSignal, background: boolean): Promise<BoardData> {
  const ids = "projectId" in scope ? [scope.projectId] : projects.map(({ projectId }) => projectId);
  const [[summary, capacity, settings], statuses] = await Promise.all([
    Promise.allSettled([reads.summary(scope), reads.capacity(scope), "projectId" in scope ? reads.settings(scope) : null] as const),
    (async () => {
      if (!background) return Promise.allSettled(ids.map((projectId) => reads.status({ projectId })));
      // Bound background status requests per throttle window for a large catalog.
      const results: PromiseSettledResult<FactoryStatusResult>[] = [];
      for (let start = 0; start < ids.length && !signal.aborted; start += 8) {
        if (start) await new Promise<void>((resolve) => setTimeout(resolve, 2_000));
        if (signal.aborted) break;
        results.push(...await Promise.allSettled(ids.slice(start, start + 8).map((projectId) => reads.status({ projectId }))));
      }
      return results;
    })(),
  ]);
  const intake = settings.status === "fulfilled" && settings.value?.ok ? settings.value.settings.intake : null;
  let statusError: string | null = null;
  const paused = statuses.map((result, index) => {
    if (result.status === "rejected") statusError ??= message(result.reason);
    else if (!result.value.ok) statusError ??= result.value.error.message;
    else if (result.value.projectId === ids[index]) return result.value.paused;
    else statusError ??= "Could not verify the current state of the requested project.";
    return null;
  });
  return {
    summary: summary.status === "fulfilled" ? summary.value : null,
    capacity: capacity.status === "fulfilled" ? capacity.value : null,
    summaryError: summary.status === "rejected" ? message(summary.reason) : null,
    statuses: paused,
    holds: statuses.map((result, index) => result.status === "fulfilled" && result.value.ok && result.value.projectId === ids[index] ? result.value.hold : null),
    statusError,
    settingsError: settings.status === "rejected" ? message(settings.reason) : settings.value && !settings.value.ok ? settings.value.error.message : null,
    intake: intake ? { github: intake.github.enabled, manual: intake.manual.enabled } : null,
  };
}

export function useBoardData(reads: BoardReads, scope: BoardScope | null, projects: readonly BoardProjectView[]) {
  const [refreshKey, setRefreshKey] = useState(0);
  const epoch = useRef(0);
  const startedRead = useRef(0);
  const reread = useRef<(() => void) | null>(null);
  const [loaded, setLoaded] = useState<{ scope: BoardScope; projects: readonly BoardProjectView[]; refreshKey: number; readId: number; data: BoardData } | null>(null);
  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    const { signal } = controller;
    let pending = false;
    let again = false;
    let foreground = true;
    const poll = async () => {
      if (signal.aborted) return;
      if (pending) { again = true; return; }
      pending = true;
      const refreshKey = epoch.current;
      const readId = ++startedRead.current;
      const background = !foreground;
      foreground = false;
      try {
        const data = await readBoard(reads, scope, projects, signal, background);
        if (!signal.aborted) setLoaded({ scope, projects, refreshKey, readId, data });
      } finally {
        pending = false;
        if (!signal.aborted && again) { again = false; void poll(); }
      }
    };
    const request = () => { void poll(); };
    reread.current = () => { foreground = true; request(); };
    request();
    const unsubscribe = onSidebarChanged(request);
    const timer = setInterval(request, 15_000);
    return () => { controller.abort(); reread.current = null; unsubscribe(); clearInterval(timer); };
  }, [reads, scope, projects]);
  const current = loaded?.scope === scope && loaded.projects === projects ? loaded : null;
  return {
    data: current?.data ?? empty, loading: scope !== null && current?.refreshKey !== refreshKey, refreshKey,
    completedRead: current?.readId ?? 0, latestStartedRead: () => startedRead.current,
    refresh: () => {
      setRefreshKey(++epoch.current);
      reread.current?.();
    },
    reread: () => reread.current?.(),
  };
}
