import { useState } from "react";
import { call } from "../../orca";
import { useRunDetail } from "../../run/data";
import { RunReport } from "../../run/report";
import { t } from "../../i18n";
import { Button, Spinner } from "../../kit";
import { usePolled } from "../../panel/use-polled";
import type { BoardRunRow } from "../../../worker/board-runs-api";
import type { BoardTab } from "../../../shared/board-views";
import type { BoardGo, BoardScope } from "../tabs";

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
  return <>
    <div className="board-runs-toolbar" role="toolbar" aria-label={t("board.runs.runActions")}>
      <RunWorktreeAction runId={row.id} scope={scope} />
      {factory?.itemId && hasTab("activity") && <RunActivity itemId={factory.itemId} runId={row.id} scope={scope} go={go} refreshKey={refreshKey} />}
    </div>
    {row.archived ? <LiteRun row={row} go={go} hasTab={hasTab} /> : <RunReport runId={row.id} embedded team={row.team} boardHref={(to, run) => {
      if (!row.projectId || ("projectId" in scope && row.projectId !== scope.projectId)) return null;
      const project = "allProjects" in scope ? { projectId: row.projectId } : {};
      if (to === "where" && hasTab("workstreams") && factory?.workstreamId) return { tab: "workstreams", workstream: factory.workstreamId, ...(factory.blockId ? { block: factory.blockId } : {}), ...project };
      const file = run.boardLocator?.projectId === row.projectId ? run.boardLocator.team?.file : null;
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
  return <Button size="sm" onClick={() => go({ tab: "activity", item: itemId, run: runId }, { from: "runs" })}>{t("board.runs.activity", { count })}</Button>;
}

function LiteRun({ row, go, hasTab }: { row: BoardRunRow; go: BoardGo; hasTab(tab: BoardTab): boolean }) {
  const { run, loading, error, refresh } = useRunDetail(row.id);
  if (loading) return <div role="status" className="row"><Spinner />{t("report.loading")}</div>;
  if (error && !run) return <div role="alert">{t("report.error", { error })} <Button size="sm" onClick={() => void refresh()}>{t("app.retry")}</Button></div>;
  if (!run) return <p>{t("board.runs.notFound")}</p>;
  return <div className="board-runs-lite stack"><h2>{run.title}</h2><p>{t("report.archivedBadge")}</p>
    <section><h3>{t("session.brief")}</h3><p>{run.brief?.goal ?? run.brief?.title}</p><p>{t("session.round", { round: run.round, rounds: run.rounds })}</p></section>
    <section><h3>{t("app.members")}</h3><div className="row wrap">{run.members.map((member) => <span key={member.agentId}>{member.title}</span>)}</div></section>
    <p>{t("board.runs.archivedNotice")}</p>{hasTab("archive") && <Button onClick={() => go({ tab: "archive", run: row.id }, { from: "runs" })}>{t("board.runs.openArchive")}</Button>}
  </div>;
}
