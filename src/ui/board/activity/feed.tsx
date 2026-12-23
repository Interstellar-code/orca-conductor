import { useLayoutEffect, useRef, useState } from "react";
import { DecisionUndo } from "../approvals/decided-by-jev";
import { orca } from "../../orca";
import { ACTIVITY_FILTERS, type ActivityFilter } from "../../../shared/board-activity";
import type { BoardGo } from "../tabs";
import { t } from "../../i18n";
import { Banner, Button, Spinner, useNow } from "../../kit";
import { agoText } from "../../run/common";
import { groupByDay, shortWhen } from "./model";
import type { ActivityState } from "./use-activity";

export function Feed({ data, filter, item, run, onClearRun, onFilter, onItem, go, scrollTop, onScroll }: {
  data: ActivityState; filter: ActivityFilter; item?: string; run?: string; onClearRun(): void; onFilter(filter: ActivityFilter): void; onItem(item?: string): void;
  go: BoardGo; scrollTop: number; onScroll(top: number): void;
}) {
  const now = useNow();
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState(false);
  async function openPanel() {
    setOpenError(false);
    setOpening(true);
    try {
      await orca().plugin.request("api.openConductorPanel", {});
    } catch { setOpenError(true); }
    finally { setOpening(false); }
  }
  const list = useRef<HTMLDivElement>(null);
  const pendingScroll = useRef({ filter, item, run, top: scrollTop, applied: false });
  useLayoutEffect(() => {
    const pending = pendingScroll.current;
    if (pending.filter !== filter || pending.item !== item || pending.run !== run) {
      pendingScroll.current = { filter, item, run, top: 0, applied: true };
      if (list.current) list.current.scrollTop = 0;
    } else if (data.page && !pending.applied && list.current) {
      pending.applied = true;
      list.current.scrollTop = pending.top;
    }
  }, [filter, item, run, data.page]);
  const groups = groupByDay(data.page?.rows ?? [], now);
  const itemLabel = data.page?.item?.label ?? item;
  return <section className="activity-feed">
    <h3>{run && data.page?.count != null ? t("runCommand.activityCount", { count: data.page.count }) : t("board.activity.events")}</h3>
    <div className="activity-filters">{ACTIVITY_FILTERS.map((kind) => (kind !== "decision" || data.page?.hasDecisions) &&
      <button type="button" className="activity-pill" aria-pressed={kind === filter} key={kind} onClick={() => onFilter(kind)}>
        {kind === "decision" ? t("board.jev.decisions") : t(`board.activity.filters.${kind}`)}
      </button>)}
      {item && <button type="button" className="activity-pill activity-item" aria-label={t("board.activity.showAllItems")} onClick={() => onItem()}>{t("board.activity.onlyItem", { item: data.page?.item?.label ?? item })}</button>}
      {run && <button type="button" className="activity-pill activity-item" onClick={onClearRun}>{t("runCommand.showAllRuns")}</button>}
    </div>
    <div className="activity-list" ref={list} onScroll={(event) => onScroll(event.currentTarget.scrollTop)}>
      {data.loading && <div role="status" className="row"><Spinner />{t("board.activity.loading")}</div>}
      {data.error && <Banner tone="error" action={<Button size="sm" onClick={data.retry}>{t("board.activity.retry")}</Button>}>{t("board.activity.error", { error: data.error })}</Banner>}
      {data.page && <>
        {openError && <div role="alert">{t("board.jev.openError")}</div>}
        {!!data.page.unreadableProjects?.length && <div role="alert">{t("board.jev.partial")} <Button size="sm" onClick={data.retry}>{t("app.retry")}</Button></div>}
        {(["today", "earlier"] as const).map((bucket) => groups[bucket].length > 0 && <div key={bucket}>
          <h4>{t(`board.activity.${bucket}`)}</h4>
          {groups[bucket].map((row) => {
            const label = row.actor === "jev" ? t("board.jev.name") : t(`board.activity.kinds.${row.filter === "decision" ? "you" : row.filter}`);
            const body = <><span className="activity-kind">{label}</span><span className="activity-copy"><strong>{row.text}</strong><span>{row.meta}</span></span></>;
            return <div className={`activity-row activity-${row.actor === "jev" ? "jev" : row.filter === "decision" ? "you" : row.filter}`} key={row.id}>
            {row.target ? <button type="button" className="activity-row-main" onClick={() => go(row.target!, { from: "activity" })}>{body}</button>
              : <div className="activity-row-main">{body}</div>}
            <div className="activity-row-end"><time dateTime={row.at} title={new Date(row.at).toLocaleString()}>{bucket === "today" ? agoText(row.at, now) : shortWhen(row.at)}</time>
              {!item && row.itemId && <button type="button" className="activity-item-link" aria-label={t("board.activity.showItem", { item: row.itemLabel ?? row.itemId })} onClick={() => onItem(row.itemId!)}>{row.itemLabel ?? row.itemId}</button>}</div>
            {row.undo && <div className="stack small activity-undo"><DecisionUndo key={row.undo.decisionId}
              row={{ id: row.undo.decisionId, revision: row.undo.revision, undo: row.undo }}
              stale={!!data.error} refresh={data.retry} openPanel={openPanel} opening={opening} /></div>}
          </div>;
          })}
        </div>)}
        {!data.page.rows.length && <div className="activity-empty">
          <strong>{data.page.nextBefore ? t("board.activity.emptyNewest")
            : filter !== "all" ? t(`board.activity.emptyType.${filter}${item ? "Item" : ""}`, { item: itemLabel ?? "" })
            : item ? t("board.activity.emptyItem", { item: itemLabel ?? item }) : t("board.activity.empty")}</strong>
          {!data.page.nextBefore && filter === "all" && !item && <div>{t("board.activity.emptyHint")}</div>}
          {!data.page.nextBefore && filter !== "all" && <Button variant="ghost" size="sm" onClick={() => onFilter("all")}>{t("board.activity.showAllEvents")}</Button>}
          {!data.page.nextBefore && item && <Button variant="ghost" size="sm" onClick={() => onItem()}>{t("board.activity.showAllItems")}</Button>}
          {data.page.nextBefore && !data.olderError && <Button variant="ghost" size="sm" disabled={data.loadingOlder} onClick={data.loadOlder}>{t("board.activity.loadOlder")}</Button>}
        </div>}
        {data.olderError && <Banner tone="error" action={<Button size="sm" onClick={data.loadOlder}>{t("board.activity.retry")}</Button>}>{t("board.activity.olderError", { error: data.olderError })}</Banner>}
        {data.page.rows.length > 0 && data.page.nextBefore && !data.olderError && <Button variant="ghost" size="sm" disabled={data.loadingOlder} onClick={data.loadOlder}>{t("board.activity.loadOlder")}</Button>}
      </>}
    </div>
  </section>;
}
