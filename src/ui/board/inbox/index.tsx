import { useMemo, useRef, useState } from "react";
import type { IntakeIssuesResult } from "../../../shared/intake";
import { t } from "../../i18n";
import { Banner, Button, Empty, Icon, Spinner, useNow } from "../../kit";
import { call } from "../../orca";
import { readInboxIssues, useInboxPending, useInboxPendingOwner } from "../../panel/inbox-data";
import { pendingModel, sweepEstimate } from "../../panel/inbox-model";
import type { PanelScope } from "../../panel/tabs";
import { RefreshEpoch, usePolled } from "../../panel/use-polled";
import type { BoardTabProps } from "../tabs";
import "./inbox.css";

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
  const [copyError, setCopyError] = useState<string | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const lastIssues = useRef<{ at: number; value: IntakeIssuesResult } | { at: number; error: unknown } | null>(null);
  const issues = usePolled(projectId && status?.github.enabled ? projectId : null,
    async () => {
      const cached = lastIssues.current;
      if (cached && Date.now() - cached.at < 60_000) {
        if ("error" in cached) throw cached.error;
        return cached.value;
      }
      try {
        const result = await readInboxIssues({ projectId: projectId! }, { filter: "not-in", search: "" });
        if (Array.isArray(result)) throw new Error(t("inbox.sourceUnknown"));
        lastIssues.current = { at: Date.now(), value: result };
        return result;
      } catch (error) {
        lastIssues.current = { at: Date.now(), error };
        throw error;
      }
    }, 60_000);
  const eligible = selected.filter((number) => issues.value?.issues.some((issue) => issue.number === number && issue.state === "not-in-factory"));
  const issue = eligible.length === 1 ? eligible[0] : undefined;
  const github = usePolled(projectId ? JSON.stringify([projectId, issue]) : null,
    () => call("boardGithubUrl", { projectId: projectId!, ...(issue === undefined ? {} : { issue }) }), 60_000);
  return <section className="stack board-inbox">
    <header className="stack"><h2>{t("board.tabs.inbox")}</h2>
      {estimate.text && <span className="row tiny muted" role="status"><Icon name="clock" />{estimate.text}</span>}
      {estimate.reason && <p className="small muted">{estimate.reason}</p>}
      <p className="small muted">{t("board.inbox.unavailable")}</p>
    </header>
    <div className="board-inbox-columns"><div className="stack">
      <section className="card stack"><h3>{t("inbox.addTitle")}</h3><p className="small muted">{t("board.inbox.unavailable")}</p></section>
      <section className="card stack"><h3>{t("inbox.waiting")}{snapshot.pending ? ` · ${model.rows.length}` : ""}</h3>
        {snapshot.loading && <Spinner />}
        {(snapshot.error || model.partial) && <Banner tone="error" action={<Button size="sm" onClick={() => void reader?.refresh(true)}>{t("inbox.retry")}</Button>}>{snapshot.error}{model.partial}</Banner>}
        {snapshot.stale && <p className="small muted">{t("inbox.stale")}</p>}
        {model.empty && <Empty icon="inbox">{t("inbox.emptyWaiting")}</Empty>}
        <ul className="stack inbox-issues">{model.rows.map((row) => <li className="row inbox-issue" key={row.key}>
          <span className="tile"><Icon name={row.source === "github" ? "github" : "edit"} /></span>
          <div><strong>{row.source === "github" ? `#${row.number} · ` : ""}{row.title}</strong><p className="tiny muted">{row.projectName ? `${row.projectName} · ` : ""}{row.age}</p></div>
        </li>)}</ul>
        {model.unlisted && <p className="tiny muted">{model.unlisted}</p>}
        {model.blocked.length > 0 && <><h3>{t("inbox.blocked")}</h3><ul className="stack inbox-issues">{model.blocked.map((row) => <li key={row.key}><strong>{row.title}</strong><p className="small muted">{t(`inbox.blockedReason.${row.reason}`)}</p></li>)}</ul></>}
      </section>
    </div><section className="card stack"><h3>{t("inbox.importTitle")}</h3>
      {!projectId ? <p className="small muted">{t("board.inbox.chooseProject")}</p> : <>
        {!status?.github.enabled && <p className="small muted">{t("inbox.githubOff")}</p>}
        {issues.error && <Banner tone="error" action={<Button size="sm" onClick={() => { lastIssues.current = null; issues.retry(); }}>{t("inbox.retry")}</Button>}>{issues.error}</Banner>}
        {issues.value && <><p className="small muted">{issues.value.repository}</p>
          <ul className="stack inbox-issues">{issues.value.issues.map((row) => <li className="inbox-issue" key={row.number}>
            {row.state === "not-in-factory" ? <label className="row"><input type="checkbox" checked={eligible.includes(row.number)} onChange={(event) => {
              const checked = event.target.checked;
              setSelected((old) => checked ? [...old.filter((number) => number !== row.number), row.number] : old.filter((number) => number !== row.number));
            }} /><strong>#{row.number} · {row.title}</strong></label> : <strong>#{row.number} · {row.title}</strong>}
          </li>)}</ul>
          <p className="tiny muted">{t("inbox.selected", { count: eligible.length })}</p>
          {!issues.value.issues.length && <Empty>{t("inbox.emptyNotIn")}</Empty>}</>}
        {github.value?.url && <div className="stack">
          <code style={{ overflowWrap: "anywhere" }}>{github.value.url}</code>
          <Button size="sm" onClick={() => {
            setCopyError(null);
            const url = github.value?.url;
            if (!url || !navigator.clipboard) { setCopyError(t("board.inbox.copyFailed")); return; }
            void navigator.clipboard.writeText(url).catch(() => setCopyError(t("board.inbox.copyFailed")));
          }}>{t("board.inbox.copyLink")}</Button>
        </div>}
        {(github.error || github.value?.reason || copyError) && <p className="small muted" role="alert">{github.error || github.value?.reason || copyError}</p>}
        <p className="small muted">{t("board.inbox.unavailable")}</p>
      </>}
    </section></div>
  </section>;
}
