import { useContext, useEffect, useMemo, useRef, useState } from "react";
import type { IntakeIssuesResult } from "../../../shared/intake";
import { t } from "../../i18n";
import { Badge, Banner, Button, Empty, Field, FilterPills, Icon, Spinner, useNow } from "../../kit";
import { call } from "../../orca";
import { INBOX_BACKOFF_MS, INBOX_PASSIVE_MS, readInboxIssues, useInboxPending, useInboxPendingOwner } from "../../panel/inbox-data";
import { pendingModel, sweepEstimate } from "../../panel/inbox-model";
import { agoText } from "../../run/common";
import type { PanelScope } from "../../panel/tabs";
import { RefreshEpoch, usePolled } from "../../panel/use-polled";
import type { BoardTabProps } from "../tabs";
import "./inbox.css";

const filters = { "not-in": ["notIn", "emptyNotIn"], in: ["in", "emptyIn"], all: ["all", "emptyAll"] } as const;
type Filter = keyof typeof filters;

export function BoardInboxTab(props: BoardTabProps) {
  const scope = useMemo<PanelScope>(() => ({ ready: true, allProjects: "allProjects" in props.scope,
    projectId: "projectId" in props.scope ? props.scope.projectId : null, workspacePath: null }), [props.scope]);
  return <RefreshEpoch.Provider value={props.refreshKey}><Inbox key={JSON.stringify(props.scope)} scope={scope} selector={props.scope} /></RefreshEpoch.Provider>;
}

function Inbox({ scope, selector }: { scope: PanelScope; selector: BoardTabProps["scope"] }) {
  const snapshot = useInboxPendingOwner(scope);
  const { reader } = useInboxPending(scope);
  const now = useNow();
  const status = Array.isArray(snapshot.status) ? null : snapshot.status;
  const model = pendingModel(snapshot.pending, snapshot.status, selector, now);
  const estimate = sweepEstimate(status, "allProjects" in selector, now);
  const projectId = "projectId" in selector ? selector.projectId : null;
  const [filter, setFilter] = useState<Filter>("not-in");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 250);
    return () => clearTimeout(timer);
  }, [search]);
  const epoch = useContext(RefreshEpoch);
  const githubEnabled = status?.github.enabled === true;
  const key = projectId && githubEnabled ? JSON.stringify([projectId, filter, query]) : null;
  const [lastResult, setLastResult] = useState<IntakeIssuesResult | null>(null);
  const lastQuery = useRef<{
    key: string; epoch: number; until: number;
    outcome: { value: IntakeIssuesResult } | { error: unknown };
  } | null>(null);
  const issues = usePolled(key, async (signal) => {
    const cached = lastQuery.current;
    if (cached?.key === key && cached.epoch === epoch && Date.now() < cached.until) {
      if ("error" in cached.outcome) throw cached.outcome.error;
      return cached.outcome.value;
    }
    try {
      const value = await readInboxIssues({ projectId: projectId! }, { filter, search: query });
      if (Array.isArray(value)) throw new Error(t("inbox.sourceUnknown"));
      if (!signal.aborted) {
        lastQuery.current = { key: key!, epoch, until: Date.now() + INBOX_PASSIVE_MS, outcome: { value } };
        setLastResult(value);
      }
      return value;
    } catch (error) {
      if (!signal.aborted) lastQuery.current = { key: key!, epoch, until: Date.now() + INBOX_BACKOFF_MS, outcome: { error } };
      throw error;
    }
  }, INBOX_PASSIVE_MS, { catchUp: false });
  const result = issues.value;
  const summary = result ?? lastResult;
  const rows = search.trim() === query ? result?.issues : undefined;
  const queueError = snapshot.error?.startsWith("The Conductor state lock ")
    ? t("board.inbox.queueLocked") : snapshot.error;
  const github = usePolled(projectId && githubEnabled ? projectId : null,
    () => call("boardGithubUrl", { projectId: projectId! }), 60_000);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopyStatus(t("board.inbox.copied"));
    } catch { setCopyStatus(t("board.inbox.copyFailed")); }
  }
  return <div className="stack board-inbox">
    <header className="row wrap between">
      <div className="stack">
        <h2>{t("board.tabs.inbox")}</h2>
        <p className="small muted">{t("board.inbox.intro")}</p>
      </div>
      {estimate.text && <Badge tone="info"><Icon name="clock" /> {estimate.text}</Badge>}
      {estimate.reason && <p className="small muted">{estimate.reason}</p>}
    </header>
    <div className="board-inbox-columns"><div className="stack">
      <section className="card stack">
        <header className="row"><span className="tile manual"><Icon name="edit" /></span><h3>{t("inbox.addTitle")}</h3></header>
        <p className="small muted">{t("board.inbox.unavailable")}</p>
        <code>{'orca-conductor intake add "<title>" --project "<id-or-path>"'}</code>
      </section>
      <section className="card stack">
        <header className="row between"><h3>{t("inbox.waiting")}</h3>{model.badge !== null && <Badge>{model.badge}</Badge>}</header>
        {snapshot.loading && <Spinner />}
        {queueError && <Banner tone="error" action={<Button size="sm" onClick={() => void reader?.refresh(true)}>{t("inbox.retry")}</Button>}>{queueError}</Banner>}
        {model.partial && <Banner tone="warn">{model.partial}</Banner>}
        {snapshot.stale && <p className="small muted">{t("inbox.stale")}</p>}
        {model.empty && <Empty icon="inbox">{t("inbox.emptyWaiting")}</Empty>}
        <ul className="stack inbox-issues">{model.rows.map((row) => <li className="row inbox-issue" key={row.key}>
          <span className="tile"><Icon name={row.source === "github" ? "github" : "edit"} /></span>
          <div><strong>{row.source === "github" ? `#${row.number} · ` : ""}{row.title}</strong><p className="tiny muted">{row.projectName ? `${row.projectName} · ` : ""}{row.age}</p></div>
        </li>)}</ul>
        {model.unlisted && <p className="tiny muted">{model.unlisted}</p>}
        {model.blocked.length > 0 && <><h3>{t("inbox.blocked")}</h3><ul className="stack inbox-issues">{model.blocked.map((row) => <li key={row.key}><strong>{row.title}</strong><p className="small muted">{t(`inbox.blockedReason.${row.reason}`)}</p></li>)}</ul></>}
      </section>
    </div><section className="card stack">
      <header className="row wrap between board-inbox-github">
        <div className="row"><span className="tile"><Icon name="github" /></span>
          <div><h3>{t("board.inbox.githubTitle")}</h3><p className="tiny muted">{t("board.inbox.githubIntro")}</p></div>
        </div>
        {githubEnabled && summary && <Badge>{summary.repository}</Badge>}
      </header>
      {!projectId ? <p className="small muted">{t("board.inbox.chooseProject")}</p> : <>
        {status && !githubEnabled && <p className="small muted">{t("inbox.githubOff")}</p>}
        {githubEnabled && <div className="row wrap between board-inbox-tools">
          <div role="group" aria-label={t("inbox.filters")}>
            <FilterPills<Filter> value={filter} options={(Object.keys(filters) as Filter[]).map((value) => {
              const name = filters[value][0];
              const count = summary?.counts[name];
              return { value, label: `${t(`inbox.${name}`)}${count === undefined ? "" : ` (${count})`}` };
            })} onChange={setFilter} />
          </div>
          <Field label={t("inbox.search")}><input type="text" className="input" value={search} onChange={(event) => setSearch(event.target.value)} /></Field>
        </div>}
        {issues.error && <Banner tone="error" action={<Button size="sm" onClick={() => { lastQuery.current = null; issues.retry(); }}>{t("inbox.retry")}</Button>}>{issues.error}</Banner>}
        {githubEnabled && !rows && !issues.error && <p className="row tiny muted" role="status"><Spinner />{t("inbox.loading")}</p>}
        {!!rows?.length && <ul className="stack inbox-issues">{rows.map((row) => <li className="row wrap inbox-issue" key={row.number}>
          <span className="tiny muted">#{row.number}</span>
          <div className="grow">
            <strong>{row.title}</strong>
            <p className="tiny muted">{agoText(row.createdAt, now)}{row.author ? ` · ${row.author}` : ""}</p>
          </div>
          <span className="row wrap inbox-issue-labels">
            {row.state !== "not-in-factory" && <Badge tone="info">{row.state === "next-sweep" ? t("inbox.nextSweep")
              : row.item?.stage ? t("inbox.inStage", { stage: row.item.stage }) : t("inbox.in")}</Badge>}
            {row.labels.map((label) => <Badge key={label} tone={label === "bug" ? "error" : undefined}>{label}</Badge>)}
          </span>
        </li>)}</ul>}
        {rows?.length === 0 && !issues.error && <Empty>{t(query ? "inbox.noMatches" : `inbox.${filters[filter][1]}`)}</Empty>}
        {rows && !query && result && rows.length < result.counts[filters[filter][0]] &&
          <p className="tiny muted">{t("inbox.showingIssues", { shown: rows.length, count: result.counts[filters[filter][0]] })}</p>}
        {github.value?.url && <footer className="stack board-inbox-link">
          <div className="row wrap between">
            <code>{github.value.url}</code>
            <Button size="sm" onClick={() => { if (github.value?.url) void copyLink(github.value.url); }}>{t("board.inbox.copyLink")}</Button>
          </div>
          {copyStatus && <p className="small muted" role="status">{copyStatus}</p>}
        </footer>}
        {(github.error || github.value?.reason) && <p className="small muted" role="alert">{github.error || github.value?.reason}</p>}
      </>}
    </section></div>
  </div>;
}
