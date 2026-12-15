import { useEffect, useRef, useState } from "react";
import { isChatHandle } from "../../../shared/agents";
import { BOARD_RUN_STATUS_MARKS, BOARD_RUN_STATUS_WORDS, countRows, filterRows, type BoardRunFilter } from "../../../shared/board-runs";
import type { BoardTab } from "../../../shared/board-views";
import type { BoardRunRow } from "../../../worker/board-runs-api";
import { t } from "../../i18n";
import { Button, Spinner, useNow } from "../../kit";
import { call, orca } from "../../orca";
import { usePolled } from "../../panel/use-polled";
import { boardRunMeta, boardRunTitle } from "../run-meta";
import type { BoardGo, BoardScope, BoardTabProps } from "../tabs";
import { RunDetail, RunWorktreeAction } from "./run-detail";

export type RunsTabProps = BoardTabProps & {
  hasTab(tab: BoardTab): boolean;
  read(scope: BoardScope, signal: AbortSignal): Promise<BoardRunRow[]>;
};

export function RunsTab({ scope, route, go, refreshKey, viewState, setViewState, hasTab, read }: RunsTabProps) {
  const state = (viewState && typeof viewState === "object" ? viewState : {}) as { filter?: BoardRunFilter; selected?: string };
  const filter = state.filter ?? "all";
  const [sidebarError, setSidebarError] = useState<string>();
  const [openingSidebar, setOpeningSidebar] = useState(false);
  async function openSidebar(runId?: string) {
    setSidebarError(undefined);
    setOpeningSidebar(true);
    try {
      if (runId) await orca().plugin.request("api.reviewStopInConductor", { runId });
      else await orca().plugin.request("api.openConductorPanel", {});
    } catch (reason) {
      setSidebarError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setOpeningSidebar(false);
    }
  }
  const key = JSON.stringify(scope);
  const { value: rows, error, retry } = usePolled(key, (signal) => read(scope, signal), 10_000);
  const previousRefresh = useRef(refreshKey);
  useEffect(() => {
    if (previousRefresh.current !== refreshKey) { previousRefresh.current = refreshKey; retry(); }
  }, [refreshKey, retry]);
  const now = useNow(60_000);
  const requested = route.tab === "runs" ? route.run : undefined;
  const selected = requested ?? state.selected ?? rows?.[0]?.id;
  const row = rows?.find((item) => item.id === selected)
    ?? rows?.find((item) => item.kind === "run" && `lead:${item.leadId}` === selected);
  const reviewId = row?.kind === "run" && !!row.projectId && !row.archived && !row.endedAt && row.status !== "ended" ? row.id : null;
  const { value: canReview, error: reviewError } = usePolled(reviewId ? JSON.stringify([key, reviewId, refreshKey]) : null,
    () => orca().plugin.request<boolean>("api.canReviewStop", { runId: reviewId }), 10_000, { catchUp: false });
  const review = canReview === true && !reviewError && !error ? reviewId : null;
  const counts = countRows(rows ?? []);
  const visible = filterRows(rows ?? [], filter);
  const pick = (id: string) => {
    const pane = document.querySelector<HTMLElement>(".board-runs-detail");
    if (pane) pane.scrollTop = 0;
    setViewState({ ...state, selected: id });
    go({ tab: "runs", run: id });
  };
  return <section className="board-runs">
    <header><h2>{t("board.tabs.runs")}</h2><p className="muted">{t("board.runs.description")}{" "}
      {hasTab("archive") ? <button type="button" className="r-link" onClick={() => go({ tab: "archive" }, { from: "runs" })}>{t("board.runs.olderInArchive")}</button> : t("board.runs.olderInArchive")}.
    </p></header>
    <div className="board-runs-layout">
      <div className="board-runs-sidebar">
        <div className="board-runs-handoff">{t("board.runs.unavailable")}{" "}<button type="button" disabled={openingSidebar} onClick={() => void openSidebar()}>{t("board.approvals.openPanel")}</button>{" "}{t("board.runs.toAct")}
          {review && <Button size="sm" disabled={openingSidebar} onClick={() => void openSidebar(review)}>{t("board.runs.reviewStop")}</Button>}
        </div>
        {sidebarError && <div role="alert" className="fb-error">{t("board.approvals.openPanelFailed", { error: sidebarError })}</div>}
        {error && <div role="alert" className="fb-error">{t("board.runs.error", { message: error })} <Button size="sm" onClick={retry}>{t("app.retry")}</Button></div>}
        {!rows && !error && <div role="status" className="row"><Spinner />{t("board.runs.loading")}</div>}
        {rows && <><div className="board-runs-filters" role="group" aria-label={t("board.runs.showRuns")}>{(["all", "needs", "working"] as const).map((name) => <button key={name} type="button" aria-pressed={filter === name} onClick={() => setViewState({ ...state, filter: name })}>{t(`board.runs.${name}`)} {counts[name]}</button>)}</div>
        {!rows.length ? <p className="board-runs-empty">{t("board.runs.empty")}</p> : !visible.length ? <p className="board-runs-empty">{t("board.runs.filteredEmpty")}</p> : <div role="list" aria-label={t("board.tabs.runs")} className="board-runs-list">{visible.map((item, index) => <div role="listitem" key={item.id}><button type="button" className={`board-runs-row ${item.status}`} aria-current={item.id === row?.id ? "true" : undefined} onClick={() => pick(item.id)} onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          const next = visible[(index + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length];
          if (next) { pick(next.id); (event.currentTarget.closest('[role="list"]')?.querySelectorAll<HTMLButtonElement>("button")[visible.indexOf(next)])?.focus(); }
        }}><span className="board-runs-row-head"><span className="mono">{item.team}</span><span className={`board-runs-status ${item.status}`}><span aria-hidden="true">{BOARD_RUN_STATUS_MARKS[item.status]}</span> {BOARD_RUN_STATUS_WORDS[item.status].toLowerCase()}</span></span><strong title={boardRunTitle(item)}>{boardRunTitle(item)}</strong><span className="muted">{boardRunMeta(item, now)}</span></button></div>)}</div>}</>}
      </div>
      <div className="board-runs-detail" role="region" aria-label="Run report">
        {selected && !row ? <p>{t("board.runs.notFound")}</p> : row?.kind === "starting" ? <StartingRun key={row.id} row={row} scope={scope} go={go} showApprovals={hasTab("approvals")} /> : row ? <RunDetail key={row.id} row={row} scope={scope} go={go} hasTab={hasTab} refreshKey={refreshKey} /> : null}
      </div>
    </div>
  </section>;
}

function StartingRun({ row, scope, go, showApprovals }: { row: BoardRunRow; scope: BoardScope; go: BoardGo; showApprovals: boolean }) {
  const [error, setError] = useState<string | null>(null);
  return <div className="board-runs-starting"><h3>{row.title}</h3><div className="mono">{row.team}</div><div>{row.meta.detail || t("board.runs.starting")} <span className="board-runs-status needs"><span aria-hidden="true">!</span> {BOARD_RUN_STATUS_WORDS.needs.toLowerCase()}</span></div>
    <div className="board-runs-toolbar" role="toolbar" aria-label={t("board.runs.runActions")}>
      {!isChatHandle(row.leadId) && <Button size="sm" onClick={() => {
        setError(null);
        void call("focus", { terminalId: row.leadId }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
      }}>{t("board.runs.showLead")}</Button>}
      <RunWorktreeAction runId={row.id} scope={scope} />
      {showApprovals && row.briefCardId && <Button size="sm" onClick={() => go({ tab: "approvals", card: row.briefCardId, projectId: row.projectId ?? undefined }, { from: "runs" })}>{t("board.runs.reviewBrief")}</Button>}
    </div>
    {error && <p role="alert">{error}</p>}
  </div>;
}
