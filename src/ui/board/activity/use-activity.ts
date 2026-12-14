import { useCallback, useEffect, useRef, useState } from "react";
import type { ActivityFilter } from "../../../shared/board-activity";
import type { ActivityPage, BoardTab } from "../../../shared/board-views";
import { call, onChanged } from "../../orca";
import type { BoardScope } from "../tabs";
import { mergePages } from "./model";

type State = { page: ActivityPage | null; loading: boolean; loadingOlder: boolean; error: string | null; olderError: string | null };
export type ActivityState = State & { loadOlder(): Promise<void>; retry(): void };
const initial: State = { page: null, loading: true, loadingOlder: false, error: null, olderError: null };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export function useActivity(filter: ActivityFilter, itemId: string | undefined, scope: BoardScope, tabs: BoardTab[], refreshKey: number) {
  const [state, setState] = useState<State>(initial);
  const generation = useRef(0);
  const current = useRef(initial);
  const headBusy = useRef(false);
  const pending = useRef(false);
  const olderBusy = useRef(false);
  const loadedOlder = useRef(false);
  const lastRefresh = useRef(refreshKey);
  const scopeKey = JSON.stringify(scope);
  const tabsKey = JSON.stringify(tabs);
  const query = useCallback(() => ({ ...JSON.parse(scopeKey) as BoardScope, tabs: JSON.parse(tabsKey) as BoardTab[], filter, itemId }), [scopeKey, tabsKey, filter, itemId]);
  const update = (fn: (previous: State) => State) => setState((previous) => {
    const next = fn(previous);
    current.current = next;
    return next;
  });
  const loadHead = useCallback(async (gen: number) => {
    if (headBusy.current) { pending.current = true; return; }
    headBusy.current = true;
    try {
      const page = await call("boardActivity", query());
      if (gen !== generation.current) return;
      update((previous) => ({ ...previous, loading: false, error: null, page: previous.page ? { ...page, rows: mergePages(previous.page.rows, page.rows), nextBefore: loadedOlder.current ? previous.page.nextBefore : page.nextBefore } : page }));
    } catch (error) {
      if (gen === generation.current) update((previous) => ({ ...previous, loading: false, error: previous.page ? null : message(error) }));
    } finally {
      if (gen === generation.current) {
        headBusy.current = false;
        if (pending.current) { pending.current = false; void loadHead(gen); }
      }
    }
  }, [query]);
  useEffect(() => {
    const gen = ++generation.current;
    headBusy.current = false; pending.current = false; olderBusy.current = false; loadedOlder.current = false;
    current.current = initial; setState(initial);
    void loadHead(gen);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = onChanged(() => { clearTimeout(timer); timer = setTimeout(() => void loadHead(gen), 400); });
    const interval = setInterval(() => void loadHead(gen), 30_000);
    return () => { ++generation.current; clearTimeout(timer); clearInterval(interval); unsubscribe(); };
  }, [loadHead]);
  useEffect(() => {
    if (lastRefresh.current !== refreshKey) {
      lastRefresh.current = refreshKey;
      void loadHead(generation.current);
    }
  }, [loadHead, refreshKey]);
  const loadOlder = useCallback(async () => {
    const before = current.current.page?.nextBefore;
    if (!before || olderBusy.current) return;
    const gen = generation.current;
    olderBusy.current = true;
    update((previous) => ({ ...previous, loadingOlder: true, olderError: null }));
    try {
      const page = await call("boardActivity", { ...query(), before });
      if (gen === generation.current) {
        loadedOlder.current = true;
        update((previous) => previous.page ? { ...previous, loadingOlder: false, page: { ...previous.page, rows: mergePages(page.rows, previous.page.rows), nextBefore: page.nextBefore } } : previous);
      }
    } catch (error) {
      if (gen === generation.current) update((previous) => ({ ...previous, loadingOlder: false, olderError: message(error) }));
    } finally { if (gen === generation.current) olderBusy.current = false; }
  }, [query]);
  return { ...state, loadOlder, retry: () => void loadHead(generation.current) };
}
