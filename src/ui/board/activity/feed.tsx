import { useLayoutEffect, useRef } from "react";
import { ACTIVITY_FILTERS, type ActivityFilter } from "../../../shared/board-activity";
import type { BoardGo } from "../tabs";
import { t } from "../../i18n";
import { Button, Spinner, useNow } from "../../kit";
import { agoText } from "../../run/common";
import { groupByDay, shortWhen } from "./model";
import type { ActivityState } from "./use-activity";

export function Feed({ data, filter, item, run, onClearRun, onFilter, onItem, go, scrollTop, onScroll }: {
  data: ActivityState; filter: ActivityFilter; item?: string; run?: string; onClearRun(): void; onFilter(filter: ActivityFilter): void; onItem(item?: string): void;
  go: BoardGo; scrollTop: number; onScroll(top: number): void;
}) {
  const now = useNow();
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
    <div className="activity-filters">{ACTIVITY_FILTERS.map((kind) => <button type="button" className="activity-pill" aria-pressed={kind === filter} key={kind} onClick={() => onFilter(kind)}>{t(`board.activity.filters.${kind}`)}</button>)}
      {item && <button type="button" className="activity-pill activity-item" aria-label={t("board.activity.showAllItems")} onClick={() => onItem()}>{t("board.activity.onlyItem", { item: data.page?.item?.label ?? item })}</button>}
      {run && <button type="button" className="activity-pill activity-item" onClick={onClearRun}>{t("runCommand.showAllRuns")}</button>}
    </div>
    <div className="activity-list" ref={list} onScroll={(event) => onScroll(event.currentTarget.scrollTop)}>
      {data.loading && <div role="status" className="row"><Spinner />{t("board.activity.loading")}</div>}
      {data.error && <div role="alert">{t("board.activity.error", { error: data.error })} <Button size="sm" onClick={data.retry}>{t("board.activity.retry")}</Button></div>}
      {data.page && <>
        {(["today", "earlier"] as const).map((bucket) => groups[bucket].length > 0 && <div key={bucket}>
          <h4>{t(`board.activity.${bucket}`)}</h4>
          {groups[bucket].map((row) => <div className={`activity-row activity-${row.filter}`} key={row.id}>
            {row.target ? <button type="button" className="activity-row-main" onClick={() => go(row.target!, { from: "activity" })}><span className="activity-kind">{t(`board.activity.kinds.${row.filter}`)}</span><span className="activity-copy"><strong>{row.text}</strong><span>{row.meta}</span></span></button>
              : <div className="activity-row-main"><span className="activity-kind">{t(`board.activity.kinds.${row.filter}`)}</span><span className="activity-copy"><strong>{row.text}</strong><span>{row.meta}</span></span></div>}
            <div className="activity-row-end"><time dateTime={row.at} title={new Date(row.at).toLocaleString()}>{bucket === "today" ? agoText(row.at, now) : shortWhen(row.at)}</time>
              {!item && row.itemId && <button type="button" className="activity-item-link" aria-label={t("board.activity.showItem", { item: row.itemLabel ?? row.itemId })} onClick={() => onItem(row.itemId!)}>{row.itemLabel ?? row.itemId}</button>}</div>
          </div>)}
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
        {data.olderError && <div role="alert">{t("board.activity.olderError", { error: data.olderError })} <Button size="sm" onClick={data.loadOlder}>{t("board.activity.retry")}</Button></div>}
        {data.page.rows.length > 0 && data.page.nextBefore && !data.olderError && <Button variant="ghost" size="sm" disabled={data.loadingOlder} onClick={data.loadOlder}>{t("board.activity.loadOlder")}</Button>}
      </>}
    </div>
  </section>;
}
