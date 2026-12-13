import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { onSidebarChanged } from "./changed";

export const RefreshEpoch = createContext(0);
/** Aborted synchronously on focus or scope change, before readers render with the next selector. */
export const ScopeLease = createContext<AbortSignal | null>(null);

export function usePolled<T>(key: string | null, read: (signal: AbortSignal) => Promise<T>, interval: number,
  { restartOnRefresh = false, catchUp = true }: { restartOnRefresh?: boolean; catchUp?: boolean } = {}) {
  const epoch = useContext(RefreshEpoch);
  const generation = restartOnRefresh ? epoch : 0;
  const lease = useContext(ScopeLease);
  const reader = useRef(read);
  useLayoutEffect(() => { reader.current = read; }, [read]);
  const [result, setResult] = useState<{ key: string; lease: AbortSignal | null; generation: number; value: T | null; error: string | null } | null>(null);
  const load = useRef<(() => void) | null>(null);
  const retry = useCallback(() => load.current?.(), []);
  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    const signal = lease ? AbortSignal.any([controller.signal, lease]) : controller.signal;
    let pending = false;
    let again = false;
    const poll = async () => {
      if (signal.aborted) return;
      if (pending) { again = catchUp; return; }
      pending = true;
      try {
        const value = await reader.current(signal);
        if (!signal.aborted) setResult({ key, lease, generation, value, error: null });
      } catch (reason) {
        if (!signal.aborted) setResult((old) => ({
          key, lease, generation, value: old?.key === key && old.lease === lease && old.generation === generation ? old.value : null,
          error: reason instanceof Error ? reason.message : String(reason),
        }));
      } finally {
        pending = false;
        if (!signal.aborted && again) { again = false; void poll(); }
      }
    };
    const request = () => { void poll(); };
    load.current = request;
    request();
    const unsubscribe = onSidebarChanged(request);
    const timer = setInterval(request, interval);
    return () => { controller.abort(); load.current = null; unsubscribe(); clearInterval(timer); };
  }, [key, interval, lease, generation, catchUp]);
  const priorEpoch = useRef(epoch);
  useEffect(() => {
    if (priorEpoch.current === epoch) return;
    priorEpoch.current = epoch;
    if (!restartOnRefresh) retry();
  }, [epoch, restartOnRefresh, retry]);
  const current = !lease?.aborted && result?.key === key && result.lease === lease && result.generation === generation ? result : null;
  return { value: current?.value ?? null, error: current?.error ?? null, retry };
}
