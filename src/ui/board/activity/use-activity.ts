import { useEffect, useRef, useState } from "react";
import type { ActivityFilter } from "../../../shared/board-activity";
import type { ActivityPage, ActivityQuery, BoardTab } from "../../../shared/board-views";
import { call, onChanged } from "../../orca";
import type { BoardScope } from "../tabs";
import { mergePages } from "./model";

type State = { page: ActivityPage | null; loading: boolean; loadingOlder: boolean; error: string | null; olderError: string | null };
export type ActivityState = State & { through?: string | null; loadOlder(): Promise<void>; retry(): void };
const initial: State = { page: null, loading: true, loadingOlder: false, error: null, olderError: null };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
// Preserve a scanned boundary or a visible tail at the end, not a completely empty feed.
const loadedThrough = (page: ActivityPage | null) => page?.nextBefore ?? (page?.rows.length ? null : undefined);

export function useActivity(filter: ActivityFilter, itemId: string | undefined, runId: string | undefined, scope: BoardScope, tabs: BoardTab[], refreshKey: number, restoreThrough?: string | null): ActivityState {
  const queryKey = JSON.stringify({ ...scope, tabs, filter, itemId, runId });
  const [result, setResult] = useState({ queryKey, state: initial });
  const initialView = useRef({ queryKey, through: restoreThrough });
  const controls = useRef<{ refresh(): void; older(): Promise<void> } | null>(null);
  const lastRefresh = useRef(refreshKey);
  useEffect(() => {
    let active = true;
    let busy: "head" | "older" | null = null;
    let pendingHead = false;
    let pendingOlder = false;
    let state = initial;
    const query = JSON.parse(queryKey) as ActivityQuery;
    if (initialView.current.queryKey !== queryKey) initialView.current.through = undefined;
    const update = (next: State) => { state = next; setResult({ queryKey, state }); };
    const load = async (direction: "head" | "older") => {
      if (!active) return;
      const previous = state.page;
      const before = direction === "older" ? previous?.nextBefore ?? undefined : undefined;
      if (direction === "older" && !before) return;
      if (busy) {
        if (direction === "head") pendingHead = true;
        else if (busy !== "older") pendingOlder = true;
        return;
      }
      busy = direction;
      if (direction === "older") update({ ...state, loadingOlder: true, olderError: null });
      else if (!previous) update({ ...state, loading: true, error: null });
      try {
        const through = direction === "head" ? (previous ? loadedThrough(previous) : initialView.current.through) : undefined;
        const range = { ...query, through: through ?? undefined };
        let page = await call("boardActivity", { ...range, before });
        if (!active) return;
        if (direction === "older" && previous) {
          page = { ...previous, rows: mergePages(page.rows, previous.rows), nextBefore: page.nextBefore };
        } else if (through !== undefined && page.nextBefore && page.nextBefore !== through) {
          const rows = page.rows;
          let cursor: string | null = page.nextBefore;
          while (cursor && cursor !== through) {
            const next: ActivityPage = await call("boardActivity", { ...range, before: cursor, limit: 100 });
            if (!active) return;
            for (const row of next.rows) rows.push(row);
            cursor = next.nextBefore;
          }
          page = { ...page, nextBefore: cursor };
        }
        update({ page, loading: false, loadingOlder: false, error: null, olderError: direction === "head" && page.nextBefore ? state.olderError : null });
      } catch (error) {
        if (!active) return;
        if (direction === "older") update({ ...state, loadingOlder: false, olderError: message(error) });
        else if (!previous) update({ ...state, loading: false, error: message(error) });
      } finally {
        busy = null;
        if (active && pendingOlder) { pendingOlder = false; void load("older"); }
        if (active && pendingHead) { pendingHead = false; void load("head"); }
      }
    };
    const refresh = () => { void load("head"); };
    controls.current = { refresh, older: () => load("older") };
    refresh();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = onChanged(() => { clearTimeout(timer); timer = setTimeout(refresh, 400); });
    const interval = setInterval(refresh, 30_000);
    return () => { active = false; controls.current = null; clearTimeout(timer); clearInterval(interval); unsubscribe(); };
  }, [queryKey]);
  useEffect(() => {
    if (lastRefresh.current !== refreshKey) {
      lastRefresh.current = refreshKey;
      controls.current?.refresh();
    }
  }, [refreshKey]);
  const state = result.queryKey === queryKey ? result.state : initial;
  return {
    ...state,
    through: loadedThrough(state.page),
    loadOlder: async () => { await controls.current?.older(); },
    retry: () => controls.current?.refresh(),
  };
}
