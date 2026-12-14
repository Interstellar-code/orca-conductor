import { useEffect, useRef, useState } from "react";
import { BOARD_RUN_STATUS_MARKS, BOARD_RUN_STATUS_WORDS, countRows, filterRows, type BoardRunFilter } from "../../../shared/board-runs";
import type { BoardTab } from "../../../shared/board-views";
import type { BoardRunRow } from "../../../worker/board-runs-api";
import { t } from "../../i18n";
import { Button, Spinner, useNow } from "../../kit";
import { call } from "../../orca";
import { usePolled } from "../../panel/use-polled";
import { boardRunMeta } from "../run-meta";
import type { BoardScope, BoardTabProps } from "../tabs";
import { RunDetail, RunWorktreeAction } from "./run-detail";

export type RunsTabProps = BoardTabProps & {
  hasTab(tab: BoardTab): boolean;
  read(scope: BoardScope, signal: AbortSignal): Promise<BoardRunRow[]>;
};

export function RunsTab({ scope, route, go, refreshKey, viewState, setViewState, hasTab, read }: RunsTabProps) {
  const state = (viewState && typeof viewState === "object" ? viewState : {}) as { filter?: BoardRunFilter; selected?: string };
  const filter = state.filter ?? "all";
  const key = JSON.stringify(scope);
  const { value: rows, error, retry } = usePolled(key, (signal) => read(scope, signal), 10_000);
  const previousRefresh = useRef(refreshKey);
  useEffect(() => {
    if (previousRefresh.current !== refreshKey) { previousRefresh.current = refreshKey; retry(); }
  }, [refreshKey, retry]);
  const now = useNow(60_000);
  const requested = route.tab === "runs" ? route.run : undefined;
  const selected = requested ?? state.selected ?? rows?.[0]?.id;
  const row = rows?.find((item) => item.id === selected);
  const counts = countRows(rows ?? []);
  const visible = filterRows(rows ?? [], filter);
  const pick = (id: string) => {
    setViewState({ ...state, selected: id });
    go({ tab: "runs", run: id });
  };
  return <section className="board-runs">
    <header><h2>{t("board.tabs.runs")}</h2><p className="muted">{t("board.runs.description")}</p></header>
    <p className="muted">{t("board.runs.unavailable")}</p>
    {error && <div role="alert" className="fb-error">{t("board.runs.error", { message: error })} <Button size="sm" onClick={retry}>{t("app.retry")}</Button></div>}
    {!rows && !error && <div role="status" className="row"><Spinner />{t("board.runs.loading")}</div>}
    {rows && <div className="board-runs-layout">
      <div className="board-runs-sidebar">
        <div className="board-runs-filter-label">{t("board.runs.show")}</div>
        <div className="board-runs-filters">{(["all", "needs", "working"] as const).map((name) => <button key={name} type="button" aria-pressed={filter === name} onClick={() => setViewState({ ...state, filter: name })}>{t(`board.runs.${name}`)} {counts[name]}</button>)}</div>
        {!rows.length ? <p>{t("board.runs.empty")}</p> : !visible.length ? <p>{t("board.runs.filteredEmpty")}</p> : <div role="list" aria-label={t("board.tabs.runs")} className="board-runs-list">{visible.map((item, index) => <div role="listitem" key={item.id}><button type="button" className="board-runs-row" aria-current={item.id === selected ? "true" : undefined} onClick={() => pick(item.id)} onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          const next = visible[(index + (event.key === "ArrowDown" ? 1 : -1) + visible.length) % visible.length];
          if (next) { pick(next.id); (event.currentTarget.closest('[role="list"]')?.querySelectorAll<HTMLButtonElement>("button")[visible.indexOf(next)])?.focus(); }
        }}><span className="board-runs-row-head"><span className="mono">{item.team}</span><span className={`board-runs-status ${item.status}`}>{BOARD_RUN_STATUS_MARKS[item.status]} {BOARD_RUN_STATUS_WORDS[item.status]}</span></span><strong>{item.title}</strong><span className="muted">{boardRunMeta(item, now)}</span></button></div>)}</div>}
      </div>
      <div className="board-runs-detail" role="region" aria-label="Run report">
        {selected && !row ? <p>{t("board.runs.notFound")}</p> : row?.kind === "starting" ? <StartingRun key={row.id} row={row} scope={scope} /> : row ? <RunDetail key={row.id} row={row} scope={scope} go={go} hasTab={hasTab} refreshKey={refreshKey} /> : null}
      </div>
    </div>}
  </section>;
}

function StartingRun({ row, scope }: { row: BoardRunRow; scope: BoardScope }) {
  const [error, setError] = useState<string | null>(null);
  return <div><h3>{row.title}</h3><p>{row.team}</p><p>{row.meta.detail || t("board.runs.starting")}</p>
    <Button onClick={() => {
      setError(null);
      void call("focus", { terminalId: row.id.slice("lead:".length) }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
    }}>{t("board.runs.showLead")}</Button>
    <RunWorktreeAction runId={row.id} scope={scope} />
    {error && <p role="alert">{error}</p>}
  </div>;
}
