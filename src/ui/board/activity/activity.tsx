import { ACTIVITY_FILTERS, type ActivityFilter } from "../../../shared/board-activity";
import type { BoardTab } from "../../../shared/board-views";
import { t } from "../../i18n";
import type { BoardTabProps } from "../tabs";
import { Feed } from "./feed";
import { Handoffs } from "./handoffs";
import { useActivity } from "./use-activity";
import "./activity.css";

type View = { kind?: ActivityFilter; item?: string; run?: string; scrollTop?: number };

export function ActivityTab({ scope, route, go, viewState, setViewState, refreshKey, readyTabs = ["activity"] }: BoardTabProps & { readyTabs?: BoardTab[] }) {
  const saved = (viewState && typeof viewState === "object" ? viewState : {}) as View;
  const initial: { kind?: string; item?: string; run?: string } = route.tab === "activity" ? route : {};
  const kind = saved.kind ?? (ACTIVITY_FILTERS.find((entry) => entry === initial.kind) || "all");
  const item = "item" in saved ? saved.item : initial.item;
  const run = "run" in saved ? saved.run : initial.run;
  const view: View = { kind, item, run, scrollTop: saved.scrollTop ?? 0 };
  const data = useActivity(kind, item, scope, readyTabs, refreshKey);
  return <div className="activity-tab">
    <header><h2>{t("board.activity.title")}</h2><p>{t("board.activity.description")}</p></header>
    <div className="activity-columns">
      <Feed data={data} filter={kind} item={item} go={go} scrollTop={view.scrollTop ?? 0} onScroll={(scrollTop) => setViewState({ ...view, scrollTop })} onFilter={(next) => setViewState({ ...view, kind: next, scrollTop: 0 })} onItem={(next) => setViewState({ ...view, item: next, scrollTop: 0 })} />
      <Handoffs key={JSON.stringify(scope)} scope={scope} runId={run} onRun={(next) => setViewState({ ...view, run: next })} go={go} tabs={readyTabs} />
    </div>
  </div>;
}
