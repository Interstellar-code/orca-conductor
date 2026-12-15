import { useEffect, useState } from "react";
import type { BoardProjectView } from "../../shared/board-views";
import type { FactorySettingsView, FactoryStatusResult, FactorySummary } from "../../shared/views";
import type { BoardData } from "./board-model";
import type { BoardScope } from "./tabs";

export interface BoardReads {
  summary(scope: BoardScope): Promise<FactorySummary>;
  status(project: { projectId: string }): Promise<FactoryStatusResult>;
  settings(project: { projectId: string }): Promise<FactorySettingsView>;
}

const empty: BoardData = { summary: null, intake: null, statuses: [], summaryError: null, statusError: null, settingsError: null };

function message(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

async function readBoard(reads: BoardReads, scope: BoardScope, projects: readonly BoardProjectView[]): Promise<BoardData> {
  const ids = "projectId" in scope ? [scope.projectId] : projects.map(({ projectId }) => projectId);
  const [[summary, settings], statuses] = await Promise.all([
    Promise.allSettled([reads.summary(scope), "projectId" in scope ? reads.settings(scope) : null] as const),
    Promise.allSettled(ids.map((projectId) => reads.status({ projectId }))),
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
    summaryError: summary.status === "rejected" ? message(summary.reason) : null,
    statuses: paused, statusError,
    settingsError: settings.status === "rejected" ? message(settings.reason) : settings.value && !settings.value.ok ? settings.value.error.message : null,
    intake: intake ? { github: intake.github.enabled, manual: intake.manual.enabled } : null,
  };
}

export function useBoardData(reads: BoardReads, scope: BoardScope | null, projects: readonly BoardProjectView[]) {
  const [refreshKey, setRefreshKey] = useState(0);
  const [loaded, setLoaded] = useState<{ scope: BoardScope; projects: readonly BoardProjectView[]; refreshKey: number; data: BoardData } | null>(null);
  useEffect(() => {
    if (!scope) return;
    let active = true;
    void readBoard(reads, scope, projects).then((data) => {
      if (active) setLoaded({ scope, projects, refreshKey, data });
    });
    return () => { active = false; };
  }, [reads, scope, projects, refreshKey]);
  const current = loaded?.scope === scope && loaded.projects === projects ? loaded : null;
  return { data: current?.data ?? empty, loading: scope !== null && current?.refreshKey !== refreshKey, refreshKey, refresh: () => setRefreshKey((key) => key + 1) };
}
