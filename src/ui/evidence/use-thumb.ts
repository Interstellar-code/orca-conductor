import { useEffect, useRef, useState } from "react";
import { imageDataUrl } from "../orca";
import type { ThumbResult } from "./data";

type Listener = (result: ThumbResult) => void;
type ThumbLoader = (runId: string, id: string, listener: Listener, retry?: boolean) => (() => void) | undefined;
type Request = (input: { runId: string; id: string; size: "thumb" }) => Promise<ThumbResult>;
const failed = { ok: false, reason: "read-failed" } as const;

export function createThumbLoader(request: Request) {
  const cache = new Map<string, ThumbResult>();
  const pending = new Map<string, Set<Listener>>();
  const queue = new Map<string, () => Promise<void>>();
  let active = 0;

  function pump() {
    while (active < 3 && queue.size) {
      const [key, load] = queue.entries().next().value!;
      queue.delete(key);
      active++;
      void load().finally(() => { active--; pump(); });
    }
  }

  return function subscribe(runId: string, id: string, listener: Listener, retry = false) {
    const key = `${runId}:${id}`;
    if (retry) cache.delete(key);
    const hit = cache.get(key);
    if (hit) {
      listener(hit);
      return;
    }
    const listeners = pending.get(key) ?? new Set<Listener>();
    if (!pending.has(key)) {
      pending.set(key, listeners);
      queue.set(key, async () => {
        let result: ThumbResult;
        try {
          result = await request({ runId, id, size: "thumb" });
          if (result.ok && !imageDataUrl(result.dataUrl)) result = failed;
        } catch {
          result = failed;
        }
        pending.delete(key);
        if (!listeners.size) return;
        if (result.ok) {
          if (cache.size === 60) cache.delete(cache.keys().next().value!);
          cache.set(key, result);
        }
        for (const notify of listeners) notify(result);
      });
    }
    listeners.add(listener);
    pump();
    return () => {
      listeners.delete(listener);
      // In-flight Orca requests have no abort signal. Drop their result on last unsubscribe.
      if (!listeners.size && queue.delete(key)) pending.delete(key);
    };
  };
}

export function useThumb(load: ThumbLoader, runId: string, id: string) {
  const ref = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<ThumbResult | null>(null);
  useEffect(() => {
    let cancel: (() => void) | undefined;
    let disposed = false;
    const observer = new IntersectionObserver(entries => {
      if (disposed || !entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      cancel = load(runId, id, setResult, attempt > 0);
    });
    observer.observe(ref.current!);
    return () => { disposed = true; observer.disconnect(); cancel?.(); };
  }, [load, runId, id, attempt]);
  return { ref, result, retry() { setResult(null); setAttempt(n => n + 1); }, decodeFailed() { setResult(failed); } };
}
