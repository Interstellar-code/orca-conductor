import { useEffect, useMemo, useRef, useState } from "react";
import type { IntakeStatus } from "../../../shared/views";
import { t } from "../../i18n";
import { Badge, Banner, Button, Empty, Icon, Spinner, useNow } from "../../kit";
import { call, orca } from "../../orca";
import { InboxAdd } from "../../panel/inbox-add";
import { inboxTarget } from "../../../shared/inbox-actions";
import { InboxActionsContext, readInboxSettings, useInboxPending, useInboxPendingOwner } from "../../panel/inbox-data";
import { pendingModel, sweepEstimate } from "../../panel/inbox-model";
import type { PanelScope } from "../../panel/tabs";
import { useSweep } from "../../panel/inbox-waiting";
import { RefreshEpoch, usePolled } from "../../panel/use-polled";
import type { BoardTabProps } from "../tabs";
import { boardInboxActions, useAwaitingReview } from "./bridge";
import { InboxImport } from "./import";
import { useJev } from "../jev/use-jev";
import { InboxReviews } from "./duplicate-check";
import "./inbox.css";

export function BoardInboxTab(props: BoardTabProps) {
  const scope = useMemo<PanelScope>(() => ({ ready: true, allProjects: "allProjects" in props.scope,
    projectId: "projectId" in props.scope ? props.scope.projectId : null, workspacePath: null }), [props.scope]);
  return <InboxActionsContext.Provider value={boardInboxActions}><Inbox key={JSON.stringify(props.scope)} scope={scope} selector={props.scope} refreshKey={props.refreshKey} /></InboxActionsContext.Provider>;
}

function Inbox({ scope, selector, refreshKey }: { scope: PanelScope; selector: BoardTabProps["scope"]; refreshKey: number }) {
  const [revision, setRevision] = useState(0);
  return <RefreshEpoch.Provider value={refreshKey + revision}><InboxContent scope={scope} selector={selector} refresh={() => setRevision((n) => n + 1)} /></RefreshEpoch.Provider>;
}

function InboxContent({ scope, selector, refresh }: { scope: PanelScope; selector: BoardTabProps["scope"]; refresh(): void }) {
  const snapshot = useInboxPendingOwner(scope);
  const { reader } = useInboxPending(scope);
  const sweep = useSweep(scope);
  const awaitingReview = useAwaitingReview();
  const wasSweeping = useRef(false);
  useEffect(() => {
    if (wasSweeping.current && !sweep.running) refresh();
    wasSweeping.current = sweep.running;
  }, [sweep.running, refresh]);
  const now = useNow();
  const status = Array.isArray(snapshot.status) ? null : snapshot.status;
  const [discovered, setDiscovered] = useState<{ base: IntakeStatus | null; status: IntakeStatus | null } | null>(null);
  const source = discovered?.base === status && discovered.status && status
    ? { ...status, github: discovered.status.github } : discovered?.base === status && discovered.status ? discovered.status : status;
  const model = pendingModel(snapshot.pending, snapshot.status, selector, now);
  const estimate = sweepEstimate(status, "allProjects" in selector, now);
  const projectId = "projectId" in selector ? selector.projectId : null;
  const jev = useJev(projectId ?? undefined);
  const settings = usePolled(projectId, () => readInboxSettings({ projectId: projectId! }), 60_000, { restartOnRefresh: true });
  const target = projectId && settings.value ? inboxTarget(settings.value, { projectId }) : null;
  const settingsError = settings.error || (settings.value && !settings.value.ok ? settings.value.error.message : null);
  const github = usePolled(projectId && status?.github.enabled ? projectId : null,
    () => call("boardGithubUrl", { projectId: projectId! }), 60_000);
  const [linkStatus, setLinkStatus] = useState<"copied" | "copyFailed" | "openFailed" | null>(null);
  const url = github.value?.url;
  const shell = orca().shell;
  const refreshReads = () => { refresh(); void reader?.refresh(true); };
  const queueError = snapshot.error?.startsWith("The Conductor state lock ") ? t("board.inbox.queueLocked") : snapshot.error;
  const footer = <div className="stack board-inbox-link">
    {url && <><div className="row wrap">
      {shell && <Button icon="external" onClick={async () => {
        try {
          const result = await shell.openExternal(url);
          setLinkStatus(result.opened ? null : "openFailed");
        } catch { setLinkStatus("openFailed"); }
      }}>{t("board.inbox.openGithub")}</Button>}
      <Button size="sm" icon="copy" onClick={async () => {
        try { await navigator.clipboard.writeText(url); setLinkStatus("copied"); }
        catch { setLinkStatus("copyFailed"); }
      }}>{t("board.inbox.copyLink")}</Button></div>
      {linkStatus === "copyFailed" && <code>{url}</code>}
      {linkStatus && <p className="small muted" role="status">{t(`board.inbox.${linkStatus}`)}</p>}</>}
    {(github.error || github.value?.reason) && <p className="small muted" role="alert">{github.error || github.value?.reason}</p>}
  </div>;
  return <div className="stack board-inbox">
    <header className="row wrap between"><div className="stack"><h2>{t("board.tabs.inbox")}</h2><p className="small muted">{t("board.inbox.intro")}</p></div>
      <div className="row wrap">
      {estimate.text && <Badge tone="var(--c-reports)"><Icon name="clock" /> {estimate.text}</Badge>}
      {estimate.reason && <p className="small muted">{estimate.reason}</p>}
      {projectId && <span title={sweep.deny ?? undefined}><Button size="sm" icon="refresh" disabled={!!sweep.deny || sweep.running} onClick={sweep.run}>{sweep.running ? t("inbox.sweeping") : t("board.inbox.sweep")}</Button></span>}
      </div>
    </header>
    {awaitingReview && <Banner tone="info">{t("board.inbox.awaitingReview")}</Banner>}
    {sweep.message && <p role="status">{sweep.message}</p>}
    {sweep.error && <Banner tone="error" action={sweep.rejected ? <Button onClick={sweep.retry}>{t("inbox.retry")}</Button> : undefined}>{sweep.error}</Banner>}
    <div className="board-inbox-columns"><div className="stack">
      {jev.error && <Banner tone="error" action={<Button size="sm" onClick={jev.retry}>{t("app.retry")}</Button>}>{t("board.jev.error")}</Banner>}
      {projectId ? <InboxAdd projectId={projectId} status={source} target={target} jevLive={jev.live} submitLabel={t("board.inbox.add")} refresh={refreshReads} /> : <section className="card stack"><h3>{t("inbox.addTitle")}</h3><p className="small muted">{t("board.inbox.chooseProject")}</p></section>}
      <InboxReviews scope={selector} />
      <section className="card stack board-inbox-queue" aria-label={t("inbox.waiting")}>
        <header className="row between"><h3>{t("inbox.waiting")}</h3>{model.badge !== null && <Badge>{model.badge}</Badge>}</header>
        {snapshot.loading && <Spinner />}
        {queueError && <Banner tone="error" action={<Button size="sm" onClick={() => void reader?.refresh(true)}>{t("inbox.retry")}</Button>}>{queueError}</Banner>}
        {model.partial && <Banner tone="warn">{model.partial}</Banner>}
        {snapshot.stale && <p className="small muted">{t("inbox.stale")}</p>}
        {model.empty && <Empty icon="inbox">{t("inbox.emptyWaiting")}</Empty>}
        <ul className="stack inbox-issues">{model.rows.map((row) => <li className="row inbox-issue" key={row.key}>
          <span className="tile"><Icon name={row.source === "github" ? "github" : "edit"} /></span><div><strong>{row.source === "github" ? `#${row.number} · ` : ""}{row.title}</strong>
            <p className="tiny muted">{[row.source === "github" ? t("board.activity.kinds.github") : t("board.inbox.manual"), row.source === "manual" ? t(`inbox.${row.kind}`) : null, "allProjects" in selector ? row.projectName : null, row.age].filter(Boolean).join(" · ")}</p></div>
        </li>)}</ul>
        {model.unlisted && <p className="tiny muted">{model.unlisted}</p>}
        {model.blocked.length > 0 && <><h3>{t("inbox.blocked")}</h3><ul className="stack inbox-issues">{model.blocked.map((row) => <li key={row.key}><strong>{row.title}</strong><p className="small muted">{t(`inbox.blockedReason.${row.reason}`)}</p></li>)}</ul></>}
      </section>
    </div>{projectId ? <InboxImport projectId={projectId} status={source} target={target} settingsError={settingsError} onStatus={(next) => setDiscovered({ base: status, status: next })} refresh={refreshReads} footerExtra={footer} /> : <section className="card stack"><h3>{t("board.inbox.githubTitle")}</h3><p className="small muted">{t("board.inbox.chooseProject")}</p></section>}</div>
  </div>;
}
