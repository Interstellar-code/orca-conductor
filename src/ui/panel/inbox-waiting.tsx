import { useContext, useEffect, useState, useSyncExternalStore } from "react";
import type { IntakeStatus, ProjectIntakeStatus } from "../../shared/views";
import { t } from "../i18n";
import { Badge, Banner, Button, Empty, Icon, useNow } from "../kit";
import { useInboxAddRecovery } from "./inbox-add";
import { inboxTarget, sameInboxTarget, type InboxActions, type InboxSelector, type InboxTarget } from "../../shared/inbox-actions";
import { InboxActionsContext, inboxError, readInboxSettings, useInboxPending } from "./inbox-data";
import { inboxSources, pendingModel, sweepEstimate, sweepMessage, type InboxBlockedRow } from "./inbox-model";
import { selectorOf, type PanelScope } from "./tabs";
import { RefreshEpoch, ScopeLease } from "./use-polled";

interface SweepState { running: boolean; message: string | null; error: string | null; rejected: boolean }
const idle: SweepState = { running: false, message: null, error: null, rejected: false };
const idleSnapshot = () => idle;
const noSubscribe = () => () => {};

function sweepSession(actions: InboxActions, projectId: string) {
  let state = idle;
  const listeners = new Set<() => void>();
  const set = (next: SweepState) => { state = next; for (const listener of listeners) listener(); };
  return {
    snapshot: () => state,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    async run(refresh: () => void) {
      if (state.running || !actions.enabled) return;
      set({ ...idle, running: true });
      try {
        const result = sweepMessage(await actions.sweep({ projectId }));
        set({ ...idle, message: result.text, error: result.error });
        refresh();
      } catch (reason) { set({ ...idle, rejected: true, error: t("inbox.sweepRejected", { error: inboxError(reason) }) }); }
    },
  };
}
const sweeps = new WeakMap<InboxActions, Map<string, ReturnType<typeof sweepSession>>>();

export function useSweep(scope: PanelScope) {
  const actions = useContext(InboxActionsContext);
  const { snapshot, reader } = useInboxPending(scope);
  const selector = selectorOf(scope);
  const projectId = selector && "projectId" in selector ? selector.projectId : null;
  const status = Array.isArray(snapshot.status) ? null : snapshot.status;
  const deny = !actions.enabled ? t("inbox.liveDenied")
    : !status ? t("inbox.timingUnavailable")
      : status.paused ? t("factory.pausedReason.paused")
        : status.hold?.reason === "quiet-hours" ? sweepEstimate(status, false, 0).reason
          : !status.manual.enabled && !status.github.enabled ? t("factory.pausedReason.intake-off") : null;
  let cache = sweeps.get(actions);
  if (!cache) { cache = new Map(); sweeps.set(actions, cache); }
  let session = projectId ? cache.get(projectId) : undefined;
  if (projectId && !session) { session = sweepSession(actions, projectId); cache.set(projectId, session); }
  const state = useSyncExternalStore(session?.subscribe ?? noSubscribe, session?.snapshot ?? idleSnapshot);
  return {
    ...state, deny,
    run: () => { if (!deny) void session?.run(() => { void reader?.refresh(true); }); },
    retry: () => { void reader?.refresh(true); },
  };
}

function BlockedRow({ row, status, refresh }: { row: InboxBlockedRow; status: IntakeStatus | null; refresh(): void }) {
  const { actions, session, view } = useInboxAddRecovery(row.projectId);
  const lease = useContext(ScopeLease);
  const epoch = useContext(RefreshEpoch);
  const recovery = view.result?.state === "incomplete" && view.result.requestId === row.resumeRequestId ? view.result : null;
  const [verified, setVerified] = useState<{ lease: AbortSignal | null; target: InboxTarget | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!recovery?.target || !actions.enabled) return;
    const selector = { projectId: row.projectId };
    let mounted = true;
    const publish = (target: InboxTarget | null, error: string | null) => {
      if (mounted && !lease?.aborted) setVerified({ lease, target, error });
    };
    void readInboxSettings(selector).then((settings) => publish(inboxTarget(settings, selector), settings.ok ? null : settings.error.message),
      (reason) => publish(null, inboxError(reason)));
    return () => { mounted = false; };
  }, [actions, recovery?.target, row.projectId, epoch, lease]);
  const sources = inboxSources(status);
  const ready = view.storage && sources.manual && (!recovery?.target || (sources.github && verified?.lease === lease && sameInboxTarget(verified.target, recovery.target)));
  return (
    <li className="stack inbox-issue">
      <div className="row wrap between"><strong>{row.title}</strong>{row.projectName ? <Badge>{row.projectName}</Badge> : null}</div>
      <p className="tiny muted">{t(`inbox.blockedReason.${row.reason}`)}</p>
      {!actions.enabled && row.resumeRequestId ? <div className="row wrap"><Button disabled>{t("inbox.resume")}</Button><span className="tiny muted">{t("inbox.liveDenied")}</span></div> : null}
      {actions.enabled && recovery ? <div className="row wrap">
        <Button disabled={!ready || view.busy} onClick={() => void session.resume(recovery.requestId).then(refresh)}>{t("inbox.resume")}</Button>
        <Button disabled={view.busy} onClick={() => void session.check()}>{t("inbox.checkStatus")}</Button>
      </div> : null}
      {recovery && view.error ? <Banner tone="error">{view.error}</Banner> : null}
      {verified?.lease === lease && verified.error ? <Banner tone="error">{verified.error}</Banner> : null}
      {view.result?.state === "committed" && view.result.request.id === row.resumeRequestId ? <p role="status">{t("inbox.added")}</p> : null}
    </li>
  );
}

interface WaitingProps { scope: PanelScope; selector: InboxSelector; showSweep?: boolean }
export function InboxWaiting({ scope, selector, showSweep = true }: WaitingProps) {
  const { snapshot, reader } = useInboxPending(scope);
  const sweep = useSweep(scope);
  const now = useNow();
  const model = pendingModel(snapshot.pending, snapshot.status, selector, now);
  const aggregate = "allProjects" in selector;
  const status = Array.isArray(snapshot.status) ? null : snapshot.status;
  const statuses: ProjectIntakeStatus[] = Array.isArray(snapshot.status) ? snapshot.status : [];
  const estimate = sweepEstimate(status, aggregate, now);
  const count = model.rows.length;
  const retry = () => { void reader?.refresh(true); };
  return (
    <section className="card stack inbox-card" aria-label={t("inbox.waiting")}>
      <header className="row wrap between">
        <h2 className="h2">{t("inbox.waiting")}{snapshot.pending ? ` · ${count}` : ""}</h2>
        {showSweep && !aggregate ? <span className={sweep.deny ? "inbox-sweep-disabled" : undefined} title={sweep.deny ?? undefined}>
          <Button icon="refresh" size="sm" disabled={!!sweep.deny || sweep.running} onClick={sweep.run}>{sweep.running ? t("inbox.sweeping") : t("inbox.sweep")}</Button>
        </span> : null}
      </header>
      {snapshot.error || model.partial ? <Banner tone="error" action={<Button onClick={retry}>{t("inbox.retry")}</Button>}>
        {snapshot.error ? <p>{snapshot.error}</p> : null}{model.partial ? <p>{model.partial}</p> : null}
        {snapshot.stale ? <p>{t("inbox.stale")}</p> : null}
      </Banner> : null}
      {model.empty ? <Empty icon="inbox">{t("inbox.emptyWaiting")}</Empty> : null}
      {count > 0 ? <ul className="stack inbox-issues">
        {model.rows.map((row) => <li className="row inbox-issue" key={row.key}>
          <span className="tile"><Icon name={row.source === "github" ? "github" : "edit"} /></span>
          <div className="grow">
            <strong>{row.source === "github" ? `#${row.number} · ` : ""}{row.title}</strong>
            <p className="tiny muted">{row.projectName ? `${row.projectName} · ` : ""}{row.age}</p>
          </div>
          {row.source === "manual" ? <Badge>{t(`inbox.${row.kind}`)}</Badge> : null}
        </li>)}
      </ul> : null}
      {model.unlisted ? <p className="tiny muted">{model.unlisted}</p> : null}
      {model.blocked.length ? <div className="stack"><h3 className="h2">{t("inbox.blocked")}</h3>
        <ul className="stack inbox-issues">{model.blocked.map((row) => <BlockedRow key={row.key} row={row} refresh={() => { void reader?.refresh(); }}
          status={aggregate ? statuses.find(({ projectId }) => projectId === row.projectId) ?? null : status} />)}</ul>
      </div> : null}
      {sweep.message ? <p role="status">{sweep.message}</p> : null}
      {sweep.error ? <Banner tone="error" action={sweep.rejected ? <Button onClick={sweep.retry}>{t("inbox.retry")}</Button> : undefined}>{sweep.error}</Banner> : null}
      {estimate.reason ? <Banner tone="info">{estimate.reason}</Banner> : null}
      {estimate.text ? <p className="row tiny muted" role="status"><Icon name="clock" />{estimate.text}</p> : null}
      {!aggregate && sweep.deny === t("inbox.liveDenied") ? <p className="tiny muted">{sweep.deny}</p> : null}
    </section>
  );
}
