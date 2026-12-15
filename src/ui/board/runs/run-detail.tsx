import { useState, type ReactNode } from "react";
import { call } from "../../orca";
import { useRunDetail } from "../../run/data";
import { RunReport } from "../../run/report";
import { t } from "../../i18n";
import { Button, Spinner } from "../../kit";
import { readApprovals } from "../../panel/approvals-data";
import { durationText, timeText } from "../../run/common";
import { factoryParts } from "../../run/factory-text";
import { endReasonText } from "../../run/end-reason";
import { RunEndTime } from "../../run/run-end";
import { usePolled } from "../../panel/use-polled";
import type { BoardRunRow } from "../../../worker/board-runs-api";
import { BOARD_RUN_STATUS_MARKS, BOARD_RUN_STATUS_WORDS } from "../../../shared/board-runs";
import type { BoardTab } from "../../../shared/board-views";
import type { BoardGo, BoardScope } from "../tabs";
import { boardRunTitle } from "../run-meta";

export function RunWorktreeAction({ runId, scope }: { runId: string; scope: BoardScope }) {
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; message: string }>();
  async function openWorktree() {
    setOpening(true);
    setNotice(undefined);
    try {
      const result = await call("openRunWorktree", { ...scope, runId });
      setNotice({ ok: result.ok, message: result.ok
        ? t(result.opened ? "board.runs.openedWorktree" : "board.runs.worktreeLocation", { path: result.path })
        : result.error });
    } catch (reason) {
      setNotice({ ok: false, message: reason instanceof Error ? reason.message : String(reason) });
    } finally {
      setOpening(false);
    }
  }
  return <>
    <Button size="sm" disabled={opening} onClick={() => void openWorktree()}>{t("board.runs.openWorktree")}</Button>
    {notice && <p className={`board-runs-notice${notice.ok ? "" : " bad"}`} role={notice.ok ? "status" : "alert"}>{notice.message}</p>}
  </>;
}

export function RunDetail({ row, scope, go, hasTab, refreshKey }: {
  row: BoardRunRow; scope: BoardScope; go: BoardGo; hasTab(tab: BoardTab): boolean; refreshKey: number;
}) {
  const factory = row.factory;
  const approvalScope = "allProjects" in scope && row.projectId ? { projectId: row.projectId } : scope;
  const { value: approvals, error: approvalError } = usePolled(!row.archived && hasTab("approvals") ? JSON.stringify([approvalScope, row.id, refreshKey]) : null,
    () => readApprovals(approvalScope, { runId: row.id, limit: 1 }), 15_000, { catchUp: false });
  const approvalCount = approvals && !approvalError && !approvals.problems.length
    ? approvals.counts.byFilter.all + approvals.counts.waitingOnLeads : 0;
  const actions = <div className="board-runs-toolbar" role="toolbar" aria-label={t("board.runs.runActions")}>
    <RunWorktreeAction runId={row.id} scope={scope} />
    <span className="grow" />
    {approvalCount > 0 && <span className="board-runs-approvals"><Button size="sm" icon="check" onClick={() => go({ tab: "approvals", run: row.id, projectId: row.projectId ?? undefined }, { from: "runs" })}>{t("board.runs.approvals", { count: approvalCount })}</Button></span>}
    {factory?.itemId && hasTab("activity") && <RunActivity itemId={factory.itemId} runId={row.id} scope={scope} go={go} refreshKey={refreshKey} />}
  </div>;
  return <>
    {row.archived ? <LiteRun row={row} scope={scope} go={go} hasTab={hasTab} actions={actions} /> : <RunReport runId={row.id} scope={scope} embedded title={boardRunTitle(row)} status={row.status} actions={actions} team={row.team} boardHref={(to, run) => {
      const locator = run.boardLocator;
      if (!row.projectId || locator?.projectId !== row.projectId || ("projectId" in scope && row.projectId !== scope.projectId)) return null;
      const project = "allProjects" in scope ? { projectId: row.projectId } : {};
      if (to === "where" && hasTab("workstreams") && locator.where) return { tab: "workstreams", ...locator.where, ...project };
      const file = locator.team?.file;
      return to === "team" && hasTab("teams") && file ? { tab: "teams", team: file, ...project } : null;
    }} onBoardNavigate={(route) => go(route, { from: "runs" })} />}
  </>;
}

function RunActivity({ itemId, runId, scope, go, refreshKey }: {
  itemId: string; runId: string; scope: BoardScope; go: BoardGo; refreshKey: number;
}) {
  const { value: count } = usePolled(JSON.stringify([scope, itemId, refreshKey]),
    async () => (await call("boardActivity", { ...scope, itemId, limit: 0 })).count, 30_000, { catchUp: false });
  if (count === null || count <= 0) return null;
  return <Button size="sm" icon="activity" onClick={() => go({ tab: "activity", item: itemId, run: runId }, { from: "runs" })}>{t("board.runs.activity", { count })}</Button>;
}

function LiteRun({ row, scope, go, hasTab, actions }: { row: BoardRunRow; scope: BoardScope; go: BoardGo; hasTab(tab: BoardTab): boolean; actions: ReactNode }) {
  const { run, loading, error, refresh } = useRunDetail(row.id, scope);
  if (loading) return <div role="status" className="row"><Spinner />{t("report.loading")}</div>;
  const failure = error && <div role="alert" className="fb-error">{t("report.error", { error })} <Button size="sm" onClick={() => void refresh()}>{t("app.retry")}</Button></div>;
  if (!run) return failure || <p>{t("board.runs.notFound")}</p>;
  const factory = row.factory && factoryParts(row.factory);
  return <div className="board-runs-lite stack">{failure}<header className="r-head-main"><div className="grow"><h2 className="r-title">{boardRunTitle(row)}</h2><div className="r-head-badges"><span className={`board-runs-status ${row.status}`}><span aria-hidden="true">{BOARD_RUN_STATUS_MARKS[row.status]}</span> {BOARD_RUN_STATUS_WORDS[row.status].toLowerCase()}</span><span className="badge">{t("board.runs.archivedBadge")}</span></div></div></header>
    <dl className="r-head-facts">
      <div><dt>{t("report.runId")}</dt><dd className="mono">{run.id}</dd></div>
      {factory?.item ? <div><dt>{t("factory.workItem")}</dt><dd>{factory.item}</dd></div> : null}
      {factory?.where ? <div><dt>{t("factory.where")}</dt><dd>{factory.where}</dd></div> : null}
      {row.team ? <div><dt>{t("board.runs.team")}</dt><dd className="mono">{row.team}</dd></div> : null}
      <div><dt>{t("report.created")}</dt><dd>{timeText(run.createdAt)}</dd></div>
      {run.endedAt ? <div><dt>{t("runEnd.ended")}</dt><dd><RunEndTime endedAt={run.endedAt} /></dd></div> : null}
      {run.endReason ? <div><dt>{t("runEnd.reasonLabel")}</dt><dd>{endReasonText(run.endReason)}</dd></div> : null}
      {run.endedAt ? <div><dt>{t("report.lasted")}</dt><dd>{durationText(Date.parse(run.endedAt) - Date.parse(run.createdAt))}</dd></div> : null}
    </dl>
    {actions}
    <section className="r-panel"><h3>{t("session.brief")}</h3><p>{run.brief?.goal ?? run.brief?.title}</p><p className="muted">{t("board.runs.endedRound", { round: run.round, rounds: run.rounds })}</p></section>
    <section className="r-panel"><h3>{t("app.members")} · {run.members.length}</h3><div className="row wrap">{run.members.map((member) => <span className="badge" key={member.agentId}><b>{member.title}</b> <span className="mono">{[member.agent, member.model].filter(Boolean).join(" · ")}</span></span>)}</div></section>
    <div className="board-runs-empty">{t("board.runs.archivedNotice")} {hasTab("archive") && <Button onClick={() => go({ tab: "archive", run: row.id }, { from: "runs" })}>{t("board.runs.openArchive")}</Button>}</div>
  </div>;
}
