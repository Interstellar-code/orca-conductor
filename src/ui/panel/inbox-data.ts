import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import type { IntakeIssueFilters } from "../../shared/intake";
import type { IntakePendingView, IntakeStatus, ProjectIntakeStatus, RouteTargetsView } from "../../shared/views";
import { productionInboxActions, type InboxProject, type InboxSelector } from "../../shared/inbox-actions";
import { t } from "../i18n";
import { useNow } from "../kit";
import { call } from "../orca";
import { onSidebarChanged } from "./changed";
import { selectorOf, type PanelScope } from "./tabs";
import { RefreshEpoch, ScopeLease } from "./use-polled";


export const readInboxStatus = (selector: InboxSelector) => call("intakeStatus", selector);
export const readInboxPending = (selector: InboxSelector) => call("intakePending", selector);
export const readInboxIssues = (selector: InboxProject, filters: IntakeIssueFilters) => call("intakeIssues", { ...selector, ...filters });
export const readInboxTargets = (selector: InboxProject): Promise<RouteTargetsView> => call("routeTargets", selector);
export const readInboxSettings = (selector: InboxProject) => call("factorySettings", selector);

export function inboxError(reason: unknown): string {
  if (typeof reason === "string" && reason.trim()) return reason;
  if (reason && typeof reason === "object" && "message" in reason && typeof reason.message === "string" && reason.message.trim()) return reason.message;
  return t("inbox.workerDidNotAnswer") === "inbox.workerDidNotAnswer" ? "The worker did not answer" : t("inbox.workerDidNotAnswer");
}

export const InboxActionsContext = createContext(productionInboxActions);

export const INBOX_UNWIRED = "Intake is not available in this worker.";
export const INBOX_PASSIVE_MS = 60_000;
export const INBOX_BACKOFF_MS = 300_000;
/** A save that holds the state lock normally ends within seconds. */
export const INBOX_LOCK_RETRY_MS = 5_000;
export const isStateLockError = (message: string | null | undefined): boolean => !!message?.startsWith("The Conductor state lock ");
/** When to read the queue again after a read. */
export function inboxRetryMs(error: string | null, githubError: string | null): number {
  if (isStateLockError(error)) return INBOX_LOCK_RETRY_MS;
  return error || githubError ? INBOX_BACKOFF_MS : INBOX_PASSIVE_MS;
}
export interface InboxPendingSnapshot {
  pending: IntakePendingView | null;
  status: IntakeStatus | ProjectIntakeStatus[] | null;
  error: string | null;
  stale: boolean;
  loading: boolean;
  unwired: boolean;
}
const initialPending: InboxPendingSnapshot = { pending: null, status: null, error: null, stale: false, loading: true, unwired: false };

// One external store per shell lease; the badge owns polling and the tab only subscribes.
function pendingReader(selector: InboxSelector, lease: AbortSignal | null) {
  let snapshot = initialPending;
  let busy = false;
  let next = 0;
  const listeners = new Set<() => void>();
  const publish = (next: InboxPendingSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  async function refresh(explicit = false) {
    if (lease?.aborted || busy || (!explicit && Date.now() < next)) return;
    busy = true;
    try {
      const [pending, status] = await Promise.allSettled([readInboxPending(selector), readInboxStatus(selector)]);
      if (lease?.aborted) return;
      const pendingError = pending.status === "rejected" ? inboxError(pending.reason) : null;
      const statusError = status.status === "rejected" ? inboxError(status.reason) : null;
      const error = pendingError ?? statusError;
      const unwired = !snapshot.pending && pendingError === INBOX_UNWIRED;
      next = Date.now() + inboxRetryMs(error, pending.status === "fulfilled" ? pending.value.githubError : null);
      publish({
        pending: pending.status === "fulfilled" ? pending.value : snapshot.pending,
        status: status.status === "fulfilled" ? status.value : null,
        error: unwired ? null : error, unwired,
        loading: false, stale: pending.status === "rejected" && snapshot.pending !== null,
      });
    } finally { busy = false; }
  }
  return {
    snapshot: () => snapshot, refresh,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

type PendingReader = ReturnType<typeof pendingReader>;
const readers = new WeakMap<AbortSignal, Map<string, PendingReader>>();
const noLeaseReaders = new Map<string, PendingReader>();
const noSubscribe = () => () => {};
const emptySnapshot = () => initialPending;

export function useInboxPending(scope: PanelScope) {
  const lease = useContext(ScopeLease);
  const selector = selectorOf(scope);
  const key = selector && ("projectId" in selector ? `project:${selector.projectId}` : "all");
  const reader = useMemo(() => {
    if (key === null || !selector) return null;
    let cache = lease ? readers.get(lease) : noLeaseReaders;
    if (!cache && lease) { cache = new Map(); readers.set(lease, cache); }
    if (!cache) return null;
    let value = cache.get(key);
    if (!value) { value = pendingReader(selector, lease); cache.set(key, value); }
    return value;
  }, [key, lease]);
  const snapshot = useSyncExternalStore(reader?.subscribe ?? noSubscribe, reader?.snapshot ?? emptySnapshot);
  return { snapshot: lease?.aborted ? initialPending : snapshot, reader };
}

export function useInboxPendingOwner(scope: PanelScope) {
  const data = useInboxPending(scope);
  const { reader } = data;
  const epoch = useContext(RefreshEpoch);
  const now = useNow();
  useEffect(() => { void reader?.refresh(); }, [reader, epoch, now]);
  useEffect(() => reader ? onSidebarChanged(() => { void reader.refresh(); }) : undefined, [reader]);
  return data.snapshot;
}
