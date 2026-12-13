import { onChanged } from "../orca";

// A change fans out to several reads. Leave room in Orca's 120-message/10s
// frame budget for polling and user actions, without delaying isolated changes.
const REFRESH_INTERVAL_MS = 2_000;
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | undefined;
let timer: ReturnType<typeof setTimeout> | undefined;
let nextRefreshAt = 0;

function refresh(): void {
  timer = undefined;
  nextRefreshAt = performance.now() + REFRESH_INTERVAL_MS;
  for (const listener of listeners) listener();
}

/** Subscribe to background sidebar invalidations. Direct reads and retries are unaffected. */
export function onSidebarChanged(listener: () => void): () => void {
  listeners.add(listener);
  unsubscribe ??= onChanged(() => {
    if (timer !== undefined) return;
    const wait = nextRefreshAt - performance.now();
    if (wait > 0) timer = setTimeout(refresh, wait);
    else refresh();
  });
  return () => {
    listeners.delete(listener);
    if (listeners.size) return;
    unsubscribe?.();
    unsubscribe = undefined;
    clearTimeout(timer);
    timer = undefined;
    nextRefreshAt = 0;
  };
}
