import { useContext, useSyncExternalStore } from "react";
import { t } from "../i18n";
import { Badge, Banner, Button, Empty, Icon, useNow } from "../kit";
import type { InboxActions, InboxSelector } from "../../shared/inbox-actions";
import { InboxActionsContext, inboxError, useInboxPending } from "./inbox-data";
import { pendingModel, sweepEstimate, sweepMessage } from "./inbox-model";
import { selectorOf, type PanelScope } from "./tabs";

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

export function InboxWaiting({ scope, selector }: { scope: PanelScope; selector: InboxSelector }) {
  const { snapshot, reader } = useInboxPending(scope);
  const now = useNow();
  const model = pendingModel(snapshot.pending, snapshot.status, selector, now);
  const status = Array.isArray(snapshot.status) ? null : snapshot.status;
  const estimate = sweepEstimate(status, "allProjects" in selector, now);
  const count = model.rows.length;
  const retry = () => { void reader?.refresh(true); };
  return (
    <section className="card stack inbox-card" aria-label={t("inbox.waiting")}>
      <h2 className="h2">{t("inbox.waiting")}{snapshot.pending ? ` · ${count}` : ""}</h2>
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
        <ul className="stack inbox-issues">{model.blocked.map((row) => <li className="stack inbox-issue" key={row.key}>
          <div className="row wrap between"><strong>{row.title}</strong>{row.projectName ? <Badge>{row.projectName}</Badge> : null}</div>
          <p className="tiny muted">{t(`inbox.blockedReason.${row.reason}`)}</p>
        </li>)}</ul>
      </div> : null}
      {estimate.reason ? <Banner tone="info">{estimate.reason}</Banner> : null}
      {estimate.text ? <p className="row tiny muted" role="status"><Icon name="clock" />{estimate.text}</p> : null}
    </section>
  );
}
