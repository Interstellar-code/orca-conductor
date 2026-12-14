import { useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { INTAKE_ISSUES_MAX, type IntakeIssueFilters, type IntakeIssuesResult } from "../../shared/intake";
import type { IntakeStatus } from "../../shared/views";
import { t } from "../i18n";
import { Banner, Badge, Button, Empty, Field, FilterPills, Icon, Spinner, useNow } from "../kit";
import { sameInboxTarget, type InboxActions, type InboxSendSummary, type InboxTarget } from "../../shared/inbox-actions";
import { InboxActionsContext, INBOX_BACKOFF_MS, INBOX_PASSIVE_MS, inboxError, readInboxIssues, readInboxStatus } from "./inbox-data";
import { inboxSources } from "./inbox-model";
import { RefreshEpoch, ScopeLease } from "./use-polled";

const filters = ["not-in", "in", "all"] as const;
type Filter = typeof filters[number];
const filterCopy = { "not-in": "notIn", in: "in", all: "all" } as const;
const emptyCopy = { "not-in": "emptyNotIn", in: "emptyIn", all: "emptyAll" } as const;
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

interface ImportProps {
  projectId: string;
  status: IntakeStatus | null;
  target: InboxTarget | null;
  settingsError: string | null;
  onStatus(status: IntakeStatus | null): void;
  refresh(): void;
  footerExtra?: ReactNode;
}

export function InboxImport({ projectId, status, target, settingsError, onStatus, refresh, footerExtra }: ImportProps) {
  const { actions, session, view, source, browse, state, staleQuery, loading, retry } = useInboxImport(projectId, status, target, onStatus);
  const issues = state?.result;
  const shown = !staleQuery || state?.error ? issues?.issues ?? [] : [];
  const count = view.selected?.numbers.length ?? 0;
  const summary = view.summary;
  const ready = actions.enabled && view.hydrated && view.storage && !view.busy && !summary && source.github && !!target && !!issues
    && sameInboxTarget(target, issues) && !state?.error && !settingsError;
  const canSend = (selection: Selection | null) => ready && selection !== null && sameInboxTarget(selection.target, target);
  const failed = retrySelection(view.failed, target);
  const unsent = retrySelection(view.unsent, target);
  const send = (kind: Group) => {
    const selection = kind === "selected" ? view.selected : kind === "failed" ? failed : unsent;
    if (target && canSend(selection)) void session.send(kind, target).then(refresh);
  };
  const formatNumbers = (numbers: number[]) => numbers.map((number) => `#${number}`).join(", ");
  const discoveryError = state?.error || settingsError;
  const reason = !actions.enabled ? t("inbox.liveDenied") : !view.storage && view.hydrated ? t("inbox.storageUnavailable")
    : !source.github ? source.githubReason : issues && target && !sameInboxTarget(issues, target) ? t("inbox.targetChanged") : null;
  return (
    <section className="card stack inbox-card" aria-label={t("inbox.importTitle")}>
      <header className="row">
        <span className="tile"><Icon name="github" /></span>
        <div><h2 className="h2">{t("inbox.importTitle")}</h2><p className="tiny muted">{t("inbox.importIntro")}</p></div>
      </header>
      <div className="inbox-import-fields">
        <Field label={t("inbox.repository")}><select className="input" disabled>
          <option>{issues?.repository ?? target?.repository ?? t("inbox.noRepository")}</option>
        </select></Field>
        <Field label={t("inbox.search")}><input className="input" value={view.search} disabled={!browse}
          onChange={(event) => session.preferences({ search: event.target.value })} /></Field>
      </div>
      {issues && browse ? <div role="group" aria-label={t("inbox.filters")} className="inbox-filters">
        <FilterPills value={view.filter} options={filters.map((value) => ({ value, label: `${t(`inbox.${filterCopy[value]}`)} (${issues.counts[filterCopy[value]]})` }))}
          onChange={(filter) => session.preferences({ filter })} />
      </div> : null}
      {discoveryError ? <Banner tone="error" action={<Button onClick={() => { refresh(); retry(); }}>{t("inbox.retry")}</Button>}>{discoveryError}</Banner> : null}
      {loading ? <p className="row tiny muted" role="status"><Spinner />{t("inbox.loading")}</p> : null}
      {browse && issues && shown.length > 0 ? <ul className="stack inbox-issues">
        {shown.map((issue) => {
          const detail = issue.state === "next-sweep" ? t("inbox.nextSweep") : issue.item?.stage ? t("inbox.inStage", { stage: issue.item.stage }) : t("inbox.in");
          const label = <><span className="tiny muted">#{issue.number}</span> <span className="strong">{issue.title}</span></>;
          return <li key={issue.number} className="row inbox-issue">
            {issue.state === "not-in-factory" ? <label className="row grow">
              <input type="checkbox" checked={!!view.selected && sameInboxTarget(view.selected.target, issues) && view.selected.numbers.includes(issue.number)}
                disabled={view.busy || !!summary || !!discoveryError} onChange={(event) => session.toggle(issues, issue.number, event.target.checked)} />
              <span>{label}</span>
            </label> : <><span className="grow">{label}</span><Badge>{detail}</Badge></>}
          </li>;
        })}
      </ul> : !loading && browse && issues && !discoveryError && !staleQuery ? <Empty>{t(view.search.trim() ? "inbox.noMatches" : `inbox.${emptyCopy[view.filter]}`)}</Empty> : null}
      {!discoveryError && !staleQuery && !view.search.trim() && issues && shown.length < issues.counts[filterCopy[view.filter]]
        ? <p className="tiny muted">{t("inbox.showingIssues", { shown: shown.length, count: issues.counts[filterCopy[view.filter]] })}</p> : null}
      {reason ? <p className="tiny muted">{reason}</p> : null}
      {view.error ? <Banner tone="error" action={<Button onClick={() => { refresh(); retry(); void session.check(); }}>{t("inbox.retry")}</Button>}>{view.error}</Banner> : null}
      {summary ? <div className="stack">
        <h3 className="h2">{t("inbox.sendSummary")}</h3>
        {summary.error ? <Banner tone="error">{summary.error}</Banner> : null}
        <ul className="inbox-issues">{summary.confirmed.map((row) => <li key={row.number}>#{row.number} · {t(`inbox.sendResult.${row.result}`, row.result === "error" ? { error: row.error } : {})}</li>)}</ul>
        {summary.unresolved.length ? <p>{t("inbox.sendUnresolved")}: {formatNumbers(summary.unresolved)}</p> : null}
        {summary.unsent.length ? <p>{t("inbox.sendUnsent")}: {formatNumbers(summary.unsent)}</p> : null}
        <div className="row wrap">
          {summary.unresolved.length ? <Button disabled={view.busy} onClick={() => void session.check()}>{t("inbox.checkStatus")}</Button> : null}
          <Button disabled={view.busy || summary.unresolved.length > 0} onClick={() => void session.acknowledge()}>{t("inbox.acknowledge")}</Button>
        </div>
      </div> : null}
      {!summary && (view.failed.length > 0 || view.unsent.length > 0) ? <div className="row wrap">
        {view.failed.length ? <Button disabled={!canSend(failed)} onClick={() => send("failed")}>{t("inbox.sendRetry")}</Button> : null}
        {view.unsent.length ? <Button disabled={!canSend(unsent)} onClick={() => send("unsent")}>{t("inbox.sendTail")}</Button> : null}
      </div> : null}
      <footer className="row wrap between">
        <p className="tiny muted">{t("inbox.selected", { count })}</p>
        <Button variant="primary" disabled={!canSend(view.selected)} onClick={() => send("selected")}>{view.busy ? t("inbox.sending") : t("inbox.send")}</Button>
        {footerExtra}
      </footer>
    </section>
  );
}
