import { useRef, useState, type ReactNode } from "react";
import { call } from "../../orca";
import { useRunDetail } from "../../run/data";
import { RunHeader, RunReport } from "../../run/report";
import { useWidth } from "../../run/common";
import { t } from "../../i18n";
import { Button, Spinner, useNow } from "../../kit";
import { readApprovals } from "../../panel/approvals-data";
import { usePolled } from "../../panel/use-polled";
import type { BoardRunRow } from "../../../worker/board-runs-api";
import type { BoardTab } from "../../../shared/board-views";
import type { BoardGo, BoardScope } from "../tabs";
import { boardRunTitle } from "../run-meta";
import { RunCommandMenu } from "../../run/run-command-menu";
import { isRegistered } from "../settings/sections";
import { runCommandRefusalText } from "../../../shared/run-command";

export function useWorktreeAction(runId: string, scope: BoardScope) {
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; message: string }>();
  async function open() {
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
  return { opening, notice, open };
}

/** The worktree result sits under the whole action row, at full width. */
export function WorktreeNotice({ notice }: { notice?: { ok: boolean; message: string } }) {
  if (!notice) return null;
  return <p className={`board-runs-notice${notice.ok ? "" : " bad"}`} role={notice.ok ? "status" : "alert"}>{notice.message}</p>;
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
  const worktree = useWorktreeAction(row.id, scope);
  const actions = <div className="board-runs-actions">
    <div className="board-runs-toolbar" role="toolbar" aria-label={t("board.runs.runActions")}>
      {row.kind === "run" && !row.archived && <RunCommandMenu key={row.id} runId={row.id} ended={row.endedAt !== null || row.status === "ended"}
        manage={hasTab("settings") && isRegistered("commands") ? () => go({ tab: "settings", section: "commands" }, { from: "runs" }) : undefined}
        onActivity={hasTab("activity") ? () => go({ tab: "activity", run: row.id, kind: "command" }, { from: "runs" }) : undefined} />}
      <Button size="sm" disabled={worktree.opening} onClick={() => void worktree.open()}>{t("board.runs.openWorktree")}</Button>
      <span className="grow" />
      {approvalCount > 0 && <span className="board-runs-approvals"><Button size="sm" icon="check" onClick={() => go({ tab: "approvals", run: row.id, projectId: row.projectId ?? undefined }, { from: "runs" })}>{t("board.runs.approvals", { count: approvalCount })}</Button></span>}
      {factory?.itemId && hasTab("activity") && <RunActivity itemId={factory.itemId} runId={row.id} scope={scope} go={go} refreshKey={refreshKey} />}
    </div>
    <WorktreeNotice notice={worktree.notice} />
    {row.archived && <span className="run-command-note">{runCommandRefusalText("ended")}</span>}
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
  const { run, loading, error, refresh, loadedAt } = useRunDetail(row.id, scope);
  const now = useNow(2000);
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box);
  const failure = error && <div role="alert" className="board-runs-error">{t("report.error", { error })} <Button size="sm" onClick={() => void refresh()}>{t("app.retry")}</Button></div>;
  const content = () => {
  if (loading) return <div role="status" className="row"><Spinner />{t("report.loading")}</div>;
  if (!run) return failure || <p>{t("board.runs.notFound")}</p>;
  const round = run.mode === "delegation" ? t("board.runs.endedBatch", { round: run.round })
    : row.factory && row.round ? t("board.runs.endedRound", { round: row.round.round, rounds: row.round.limit })
      : t("board.runs.endedRound", { round: run.round, rounds: run.rounds });
  const brief = run.brief?.goal ?? run.brief?.title ?? null;
  return <>
    {failure}
    <RunHeader run={run} now={now} leadId={run.leadAgentId} refreshing={false} loadedAt={loadedAt} onRefresh={() => void refresh()} embedded status={row.status} title={boardRunTitle(row)} team={row.team} />
    {actions}
    <div className="board-runs-lite-cards">
      <section className="r-panel"><h3 className="r-section-title">{t("session.brief")}</h3>{brief ? <p>{brief}</p> : null}<p className="board-runs-lite-round">{round}</p></section>
      {run.members.length ? <section className="r-panel"><h3 className="r-section-title">{t("app.members")} · {run.members.length}</h3><div className="row wrap">{run.members.map((member) => <span className="board-runs-pill" key={member.agentId}><b>{member.title}</b> <span className="mono">{[member.agent, member.model].filter(Boolean).join(" · ")}</span></span>)}</div></section>
        : <section className="r-panel"><h3 className="r-section-title">{t("app.members")}</h3><p className="muted">{t("board.runs.noMembers")}</p></section>}
    </div>
    <div className="board-runs-lite-empty">{t("board.runs.archivedNotice")} {hasTab("archive") && <button type="button" className="r-link" onClick={() => go({ tab: "archive", run: row.id }, { from: "runs" })}>{t("board.runs.openArchive")}</button>}</div>
  </>;
  };
  return <div ref={box} className={`board-runs-lite r-root${width < 640 ? " narrow" : ""}`}>{content()}</div>;
}
