import { useEffect, useRef, useState } from "react";
import { HANDOFF_LIVE_MS, type BoardOverviewView } from "../../../shared/board-views";
import { usePolled } from "../../panel/use-polled";

const POLL_MS = 15_000;
type ReadOverview = (selector: { projectId: string }, signal: AbortSignal) => Promise<BoardOverviewView>;

export function useOverview(projectId: string | null, refreshKey: number, read: ReadOverview) {
  const { value, error, retry } = usePolled(projectId, async (signal) => {
    const view = await read({ projectId: projectId! }, signal);
    let lastAt = 0;
    for (const edge of view.edges) if (edge.lastAt !== null) lastAt = Math.max(lastAt, Date.parse(edge.lastAt));
    return { view, skew: Date.now() - Date.parse(view.at), expires: lastAt + HANDOFF_LIVE_MS };
  }, POLL_MS);

  const lastRefresh = useRef(refreshKey);
  useEffect(() => {
    if (lastRefresh.current === refreshKey) return;
    lastRefresh.current = refreshKey;
    retry();
  }, [refreshKey, retry]);

  const [, tick] = useState(0);
  useEffect(() => {
    if (!value) return;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      const remaining = value.expires + value.skew - Date.now();
      if (remaining < 0) return;
      timer = setTimeout(() => {
        tick((count) => count + 1);
        schedule();
      }, Math.min(1_000, remaining + 1));
    };
    schedule();
    return () => clearTimeout(timer);
  }, [value]);

  return {
    view: value?.view ?? null,
    error,
    loading: projectId !== null && value === null && error === null,
    retry,
    now: Date.now() - (value?.skew ?? 0),
  };
}
