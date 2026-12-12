import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { onChanged } from "../orca";

export const RefreshEpoch = createContext(0);

export function usePolled<T>(key: string | null, read: () => Promise<T>, interval: number) {
  const epoch = useContext(RefreshEpoch);
  const reader = useRef(read);
  reader.current = read;
  const [result, setResult] = useState<{ key: string; value: T | null; error: string | null } | null>(null);
  const load = useRef<(() => void) | null>(null);
  const retry = useCallback(() => load.current?.(), []);
  useEffect(() => {
    if (key === null) return;
    let live = true;
    let pending = false;
    let again = false;
    const readScope = reader.current;
    const poll = async () => {
      if (!live) return;
      if (pending) { again = true; return; }
      pending = true;
      try {
        const value = await readScope();
        if (live) setResult({ key, value, error: null });
      } catch (reason) {
        if (live) setResult((old) => ({ key, value: old?.key === key ? old.value : null, error: reason instanceof Error ? reason.message : String(reason) }));
      } finally {
        pending = false;
        if (live && again) { again = false; void poll(); }
      }
    };
    const request = () => { void poll(); };
    load.current = request;
    request();
    const unsubscribe = onChanged(request);
    const timer = setInterval(request, interval);
    return () => { live = false; load.current = null; unsubscribe(); clearInterval(timer); };
  }, [key, interval]);
  const priorEpoch = useRef(epoch);
  useEffect(() => {
    if (priorEpoch.current === epoch) return;
    priorEpoch.current = epoch;
    retry();
  }, [epoch, retry]);
  const current = result?.key === key ? result : null;
  return { value: current?.value ?? null, error: current?.error ?? null, retry };
}
