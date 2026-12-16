import { useEffect, useState, type CSSProperties } from "react";
import type { BoardOverviewView, BoardProjectView, BoardTab } from "../../../shared/board-views";
import { t } from "../../i18n";
import { Button, Spinner } from "../../kit";
import { call } from "../../orca";
import { projectForAll } from "../board-model";
import type { BoardTabProps } from "../tabs";
import { FlowDiagram } from "./FlowDiagram";
import { DIRECT_RUNS, groupKey, hasDirectRuns, hasGroup } from "./flow-layout";
import { flowColors } from "./flow-tokens";
import { useOverview } from "./use-overview";

type OverviewProps = BoardTabProps & {
  projects: readonly BoardProjectView[];
  defaultProjectId?: string;
  hasTab(tab: BoardTab): boolean;
  read(selector: { projectId: string }, signal: AbortSignal): Promise<BoardOverviewView>;
};

type OverviewState = { picked?: string; filter?: { projectId: string; key: string } };

export function OverviewTab(props: OverviewProps) {
  const state = (props.viewState && typeof props.viewState === "object" ? props.viewState : {}) as OverviewState;
  const { scope, projects } = props;
  const all = "allProjects" in scope;
  const projectId = all ? projectForAll(projects, props.defaultProjectId, state.picked) : scope.projectId;
  return <section className="stack">
    <div className="ov-flow">
    <header className="ov-flow-head">
      <h2>{t("board.overview.flow")}</h2>
      <p className="muted">{t("board.overview.description")}</p>
    </header>
    {all && projectId && <label className="row ov-project">
      {t("board.overview.project")}
      <select className="select" value={projectId} onChange={(event) => props.setViewState({ ...state, picked: event.target.value })}>
        {projects.map(({ projectId, name }) => <option key={projectId} value={projectId}>{name}</option>)}
      </select>
    </label>}
    <ProjectFlow key={projectId} projectId={projectId} state={state} {...props} />
    </div>
  </section>;
}

function ProjectFlow({ projectId, refreshKey, read, go, hasTab, scope, state, setViewState }: OverviewProps & { projectId: string | null; state: OverviewState }) {
  const { view, error, loading, retry, now } = useOverview(projectId, refreshKey, read);
  const [reportError, setReportError] = useState<string | null>(null);
  const selected = state.filter?.projectId === projectId ? state.filter.key : undefined;
  useEffect(() => {
    if (state.filter && (!selected || (view && !hasGroup(view, selected)))) setViewState({ picked: state.picked });
  }, [state, selected, view, setViewState]);
  if (!projectId || view?.scope.reason === "no-focused-project") return <p className="muted">{t("app.noFocusedProject")}</p>;
  const badge = (key: string, label: string, tone: string) => <button key={key} type="button" className="row overview-legend-item"
    style={{ "--legend-tone": tone } as CSSProperties} aria-pressed={selected === key}
    onClick={() => setViewState({ ...state, filter: selected === key ? undefined : { projectId, key } })}>
    <span className="overview-swatch" />{label}
  </button>;
  type DiagramProps = Parameters<typeof FlowDiagram>[0];
  const navigate: DiagramProps["navigate"] = (target) => {
    if (target.to === "inbox" && hasTab("inbox")) go({ tab: "inbox" }, { from: "overview" });
    if (target.to === "approvals" && hasTab("approvals")) {
      go(target.id ? { tab: "approvals", card: target.id, projectId } : { tab: "approvals" }, { from: "overview" });
    }
    if (target.to === "runs" && hasTab("runs")) {
      go(target.id ? { tab: "runs", run: target.id } : { tab: "runs" }, { from: "overview", resetView: true });
    }
    if (target.to === "run") {
      if (hasTab("runs")) go({ tab: "runs", run: target.id }, { from: "overview" });
      else {
        setReportError(null);
        void call("openReport", { runId: target.id }).then((result) => {
          if (!result.ok) setReportError(result.error ?? target.id);
        }, (reason: unknown) => setReportError(reason instanceof Error ? reason.message : String(reason)));
      }
    }
  };
  return <>
    {loading && <>
      <div role="status" className="row"><Spinner />{t("board.overview.loading")}</div>
      <div className="overview-skeleton" aria-hidden="true">{Array.from({ length: 9 }, (_, i) => <span key={i} />)}</div>
    </>}
    {error && <div className="row wrap fb-error" role="alert">
      {t("board.overview.error", { message: error })}
      <Button size="sm" onClick={retry}>{t("board.overview.retry")}</Button>
    </div>}
    {view && <div className={error ? "fb-overview-stale" : undefined}>
      {"allProjects" in scope && view.scope.projectName && <p className="muted">{t("board.overview.showingProject", { project: view.scope.projectName })}</p>}
      <div className="row overview-legend">
        {view.groups.map((group) => badge(groupKey(group), group.shared ? t("board.overview.shared") : group.name,
          group.shared ? flowColors.shared : group.color ?? flowColors.shared))}
        {hasDirectRuns(view) && badge(DIRECT_RUNS, t("board.overview.directRuns"), flowColors.shared)}
        <span className="row overview-legend-item" style={{ "--legend-tone": flowColors.gate } as CSSProperties}><span className="overview-swatch" />{t("board.overview.gate")}</span>
      </div>
      <FlowDiagram view={view} filter={selected} now={now} navigate={navigate} canNavigate={(target) => target.to === "run" || hasTab(target.to)} />
    </div>}
    {reportError && <p className="fb-error" role="alert">{t("board.overview.reportError", { message: reportError })}</p>}
  </>;
}
