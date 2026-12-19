import { useLayoutEffect } from "react";
import { ACTIVITY_FILTERS, type ActivityFilter } from "../../../shared/board-activity";
import type { BoardTab } from "../../../shared/board-views";
import { t } from "../../i18n";
import type { BoardTabProps } from "../tabs";
import { DigestView } from "./digest-view";
import { Feed } from "./feed";
import { Handoffs } from "./handoffs";
import { useActivity } from "./use-activity";
import "./activity.css";

type View = { kind?: ActivityFilter; item?: string; run?: string; handoffRun?: string; scrollTop?: number; through?: string | null; scrollScope?: string };

export function ActivityTab({ scope, route, go, viewState, setViewState, refreshKey, readyTabs = ["activity"] }: BoardTabProps & { readyTabs?: BoardTab[] }) {
  if (route.tab === "activity" && route.digest) return <DigestView id={route.digest} go={go} readyTabs={readyTabs} />;
  const saved = (viewState && typeof viewState === "object" ? viewState : {}) as View;
  const initial: { kind?: string; item?: string; run?: string } = route.tab === "activity" ? route : {};
  const kind = saved.kind ?? (ACTIVITY_FILTERS.find((entry) => entry === initial.kind) || "all");
  const item = "item" in saved ? saved.item : initial.item;
  const run = "run" in saved ? saved.run : initial.run;
  const scopeKey = JSON.stringify(scope);
  const view: View = { kind, item, run, handoffRun: saved.handoffRun, scrollScope: scopeKey,
    ...(scopeKey === saved.scrollScope && { scrollTop: saved.scrollTop, through: saved.through }) };
  return <div className="activity-tab">
    <header><h2>{t("board.activity.title")}</h2><p>{t("board.activity.description")}</p></header>
    <div className="activity-columns">
      <ActivityFeed key={scopeKey} view={view} scope={scope} readyTabs={readyTabs} refreshKey={refreshKey} go={go} setViewState={setViewState} />
      <Handoffs key={scopeKey} scope={scope} runId={view.handoffRun ?? run} onRun={(next) => setViewState({ ...view, handoffRun: next })} go={go} tabs={readyTabs} refreshKey={refreshKey} />
    </div>
  </div>;
}

function ActivityFeed({ view, scope, readyTabs, refreshKey, go, setViewState }: Pick<BoardTabProps, "scope" | "refreshKey" | "go" | "setViewState"> & { view: View; readyTabs: BoardTab[] }) {
  const kind = view.kind ?? "all";
  const data = useActivity(kind, view.item, view.run, scope, readyTabs, refreshKey, view.through);
  const { page, through } = data;
  useLayoutEffect(() => {
    if (page && through !== view.through) setViewState({ ...view, through });
  }, [page, through, view, setViewState]);
  return <Feed data={data} filter={kind} item={view.item} run={view.run} onClearRun={() => setViewState({ ...view, run: undefined, scrollTop: 0, through: undefined })} go={go} scrollTop={view.scrollTop ?? 0}
    onScroll={(scrollTop) => setViewState({ ...view, scrollTop })}
    onFilter={(next) => { if (next !== kind) setViewState({ ...view, kind: next, scrollTop: 0, through: undefined }); }}
    onItem={(next) => setViewState({ ...view, item: next, scrollTop: 0, through: undefined })} />;
}
