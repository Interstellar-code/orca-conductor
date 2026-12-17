import { useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { INTAKE_ISSUES_MAX, type IntakeIssueFilters, type IntakeIssuesResult } from "../../shared/intake";
import type { IntakeStatus } from "../../shared/views";
import { t } from "../i18n";
import { useNow } from "../kit";
import { sameInboxTarget, type InboxActions, type InboxSendSummary, type InboxTarget } from "../../shared/inbox-actions";
import { InboxActionsContext, INBOX_BACKOFF_MS, INBOX_PASSIVE_MS, inboxError, readInboxIssues, readInboxStatus } from "./inbox-data";
import { inboxSources } from "./inbox-model";
import { RefreshEpoch, ScopeLease } from "./use-polled";

const filters = ["not-in", "in", "all"] as const;
type Filter = typeof filters[number];
type Selection = { target: InboxTarget; numbers: readonly number[] };
type RetryGroup = "unsent" | "failed";
type Group = "selected" | RetryGroup;
interface ImportView {
  search: string;
  filter: Filter;
  selected: Selection | null;
  unsent: readonly Selection[];
  failed: readonly Selection[];
  summary: InboxSendSummary | null;
  busy: boolean;
  hydrated: boolean;
  storage: boolean;
  error: string | null;
}
const initialView: ImportView = { search: "", filter: "not-in", selected: null, unsent: [], failed: [], summary: null,
  busy: false, hydrated: false, storage: false, error: null };

function retrySelection(groups: readonly Selection[], target: InboxTarget | null) {
  return groups.find((group) => sameInboxTarget(group.target, target)) ?? null;
}

function mergeRetry(groups: readonly Selection[], target: InboxTarget, numbers: readonly number[]) {
  if (!numbers.length) return groups;
  const previous = retrySelection(groups, target);
  if (!previous) return [...groups, { target, numbers }];
  const merged = { target, numbers: [...new Set([...previous.numbers, ...numbers])] };
  return groups.map((group) => group === previous ? merged : group);
}

interface Query { filter: Filter; search: string }
interface QuerySnapshot { query: Query; result: IntakeIssuesResult | null; error: string | null; next: number }

function importSession(projectId: string, actions: InboxActions) {
  const selector = { projectId };
  let view = initialView;
  let last: { lease: AbortSignal | null; snapshot: QuerySnapshot } | null = null;
  let inflight: Promise<IntakeIssuesResult> | null = null;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<ImportView>) => {
    view = { ...view, ...patch };
    for (const listener of listeners) listener();
  };
  async function fetchIssues(query: IntakeIssueFilters, signal?: AbortSignal | null) {
    while (inflight) await inflight.catch(() => {});
    signal?.throwIfAborted();
    const request = readInboxIssues(selector, query).then((value) => {
      if (Array.isArray(value)) throw new Error(t("inbox.sourceUnknown"));
      return value;
    });
    inflight = request;
    try { return await request; }
    finally { if (inflight === request) inflight = null; }
  }
  async function run(work: () => Promise<void>) {
    if (!actions.enabled || view.busy) return;
    const storage = actions.storageReady();
    if (!storage) { set({ hydrated: true, storage, error: t("inbox.storageUnavailable") }); return; }
    set({ busy: true, storage, error: null });
    try { await work(); }
    catch (reason) { set({ error: inboxError(reason) }); }
    finally { set({ busy: false, hydrated: true }); }
  }
  const group = (target: InboxTarget, numbers: readonly number[]): Selection | null => numbers.length ? { target, numbers } : null;
  async function check() { set({ summary: await actions.checkSend(selector) }); }
  return {
    snapshot: () => view,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    preferences(patch: Partial<Pick<ImportView, "search" | "filter">>) { set(patch); },
    toggle(result: InboxTarget, number: number, checked: boolean) {
      if (view.busy || view.summary) return;
      const existing = view.selected && sameInboxTarget(view.selected.target, result) ? view.selected.numbers : [];
      const numbers = checked ? [...existing, number] : existing.filter((candidate) => candidate !== number);
      set({ selected: group({ repository: result.repository, label: result.label }, numbers), error: null });
    },
    hydrate() { if (!view.hydrated && !view.busy) void run(check); },
    check: () => run(check),
    setAside: () => run(async () => {
      if (!actions.setAsideSend || !view.summary?.batchId) throw new Error(t("inbox.liveDenied"));
      await actions.setAsideSend(selector, view.summary.batchId);
      set({ summary: null, selected: null });
    }),
    acknowledge: () => run(async () => {
      const result = await actions.acknowledgeSend(selector, view.summary?.batchId);
      set({ summary: null, unsent: mergeRetry(view.unsent, result.target, result.unsent),
        failed: mergeRetry(view.failed, result.target, result.failed) });
    }),
    send: (kind: Group, expected: InboxTarget) => run(async () => {
      const selection = kind === "selected" ? view.selected : retrySelection(view[kind], expected);
      if (!selection || view.summary || !sameInboxTarget(selection.target, expected)) throw new Error(t("inbox.targetChanged"));
      if (kind !== "selected") {
        const eligible = await fetchIssues({ filter: "not-in", limit: INTAKE_ISSUES_MAX });
        if (!sameInboxTarget(eligible, selection.target)) throw new Error(t("inbox.targetChanged"));
        const allowed = new Set(eligible.issues.filter(({ state }) => state === "not-in-factory").map(({ number }) => number));
        if (selection.numbers.some((number) => !allowed.has(number))) throw new Error(t("inbox.notEligible"));
      }
      const summary = await actions.send(selector, selection.target, selection.numbers);
      if (kind === "selected") set({ summary, selected: null });
      else set({ summary, [kind]: view[kind].filter((group) => group !== selection) });
    }),
    fetchIssues,
    releaseFetch() { inflight = null; },
    current(lease: AbortSignal | null) { return last?.lease === lease ? last.snapshot : null; },
    remember(lease: AbortSignal | null, snapshot: QuerySnapshot) { last = { lease, snapshot }; },
  };
}
const sessions = new WeakMap<InboxActions, Map<string, ReturnType<typeof importSession>>>();

function useIssueQuery(session: ReturnType<typeof importSession>, projectId: string, view: ImportView, browse: boolean, onStatus: (status: IntakeStatus | null) => void, restartOnRefresh: boolean) {
  const lease = useContext(ScopeLease);
  const epoch = useContext(RefreshEpoch);
  const restart = restartOnRefresh ? epoch : null;
  const now = useNow();
  const { search, filter, busy } = view;
  const [debounced, setDebounced] = useState(search.trim());
  useEffect(() => {
    const value = search.trim();
    if (value === debounced) return;
    const signal = AbortSignal.timeout(250);
    const publish = () => setDebounced(value);
    signal.addEventListener("abort", publish, { once: true });
    return () => signal.removeEventListener("abort", publish);
  }, [search, debounced]);
  const [state, setState] = useState(() => session.current(lease));
  const [loading, setLoading] = useState(false);
  const requested = useRef<((explicit?: boolean) => void) | null>(null);
  const statusRef = useRef(onStatus);
  statusRef.current = onStatus;
  useEffect(() => {
    if (!browse || busy || search.trim() !== debounced) { requested.current = null; return; }
    const controller = new AbortController();
    const signal = lease ? AbortSignal.any([controller.signal, lease]) : controller.signal;
    const query = { filter, search: debounced };
    let inProgress = false;
    const read = async (explicit = false) => {
      if (signal.aborted || inProgress) return;
      const current = session.current(lease);
      const same = current?.query.filter === filter && current.query.search === debounced;
      if (!explicit && same && Date.now() < current.next) return;
      inProgress = true;
      setLoading(true);
      let snapshot: QuerySnapshot;
      try {
        const result = await session.fetchIssues(query, signal);
        snapshot = { query, result, error: null, next: Date.now() + INBOX_PASSIVE_MS };
      } catch (reason) {
        if (signal.aborted) return;
        snapshot = { query, result: current?.result ?? null, error: inboxError(reason), next: Date.now() + INBOX_BACKOFF_MS };
      }
      if (signal.aborted) return;
      session.remember(lease, snapshot);
      setState(snapshot);
      setLoading(false);
      inProgress = false;
      try {
        const status = await readInboxStatus({ projectId });
        if (!signal.aborted) statusRef.current(Array.isArray(status) ? null : status);
      } catch {
        if (!signal.aborted) statusRef.current(null);
      }
    };
    requested.current = (explicit) => { void read(explicit); };
    requested.current(restart !== null);
    return () => { controller.abort(); session.releaseFetch(); requested.current = null; setLoading(false); };
  }, [session, lease, browse, busy, debounced, filter, projectId, search, restart]);
  useEffect(() => { requested.current?.(); }, [now, epoch]);
  const staleQuery = state?.query.filter !== filter || state?.query.search !== search.trim();
  return { state, staleQuery, loading: browse && (loading || (staleQuery && !state?.error)), retry: () => requested.current?.(true) };
}

export function useInboxImport(projectId: string, status: IntakeStatus | null, target: InboxTarget | null, onStatus: (status: IntakeStatus | null) => void, restartOnRefresh = false) {
  const actions = useContext(InboxActionsContext);
  let cache = sessions.get(actions);
  if (!cache) { cache = new Map(); sessions.set(actions, cache); }
  let session = cache.get(projectId);
  if (!session) { session = importSession(projectId, actions); cache.set(projectId, session); }
  const view = useSyncExternalStore(session.subscribe, session.snapshot);
  useEffect(() => session.hydrate(), [session]);
  const source = inboxSources(status);
  const browse = source.browse || (status === null && target !== null);
  const query = useIssueQuery(session, projectId, view, browse, onStatus, restartOnRefresh);
  return { actions, session, view, source, browse, ...query };
}

