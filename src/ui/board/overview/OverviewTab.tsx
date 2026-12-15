import { useRef, useState, type CSSProperties } from "react";
import type { BoardOverviewView, BoardProjectView, BoardTab } from "../../../shared/board-views";
import { t } from "../../i18n";
import { Button, Icon, Spinner } from "../../kit";
import { call } from "../../orca";
import type { BoardTabProps } from "../tabs";
import { FlowDiagram } from "./FlowDiagram";
import { groupKey } from "./flow-layout";
import { flowColors } from "./flow-tokens";
import { useOverview } from "./use-overview";

type OverviewProps = BoardTabProps & {
  projects: readonly BoardProjectView[];
  hasTab(tab: BoardTab): boolean;
  read(selector: { projectId: string }, signal: AbortSignal): Promise<BoardOverviewView>;
};

export function OverviewTab(props: OverviewProps) {
  const state = (props.viewState && typeof props.viewState === "object" ? props.viewState : {}) as { picked?: string; tipDismissed?: boolean };
  const flowHeading = useRef<HTMLHeadingElement>(null);
  const { scope, projects } = props;
  const all = "allProjects" in scope;
  const projectId = all ? projects.find((project) => project.projectId === state.picked)?.projectId ?? projects[0]?.projectId ?? null : scope.projectId;
  return <section className="stack">
    {!state.tipDismissed && <aside className="ov-tip">
      <Icon name="info" />
      <span className="ov-tip-text">{t("board.overview.intro")} {props.hasTab("workstreams") && t("board.overview.introWorkstreams")}</span>
      <Button size="sm" variant="ghost" onClick={() => {
        props.setViewState({ ...state, tipDismissed: true });
        flowHeading.current?.focus();
      }}>{t("board.overview.hideTip")}</Button>
    </aside>}
    <div className="ov-flow">
    <header className="ov-flow-head">
      <h2 ref={flowHeading} tabIndex={-1}>{t("board.overview.flow")}</h2>
      <p className="muted">{t("board.overview.description")}</p>
    </header>
    {all && projectId && <label className="row ov-project">
      {t("board.overview.project")}
      <select className="select" value={projectId} onChange={(event) => props.setViewState({ ...state, picked: event.target.value })}>
        {projects.map(({ projectId, name }) => <option key={projectId} value={projectId}>{name}</option>)}
      </select>
    </label>}
    <ProjectFlow key={projectId} projectId={projectId} {...props} />
    </div>
  </section>;
}

function ProjectFlow({ projectId, refreshKey, read, go, hasTab, scope }: OverviewProps & { projectId: string | null }) {
  const { view, error, loading, retry, now } = useOverview(projectId, refreshKey, read);
  const [reportError, setReportError] = useState<string | null>(null);
  if (!projectId || view?.scope.reason === "no-focused-project") return <p className="muted">{t("app.noFocusedProject")}</p>;
  type DiagramProps = Parameters<typeof FlowDiagram>[0];
  const navigate: DiagramProps["navigate"] = (target) => {
    if (target.to === "inbox" && hasTab("inbox")) go({ tab: "inbox" }, { from: "overview" });
    if (target.to === "approvals" && hasTab("approvals")) {
      go(target.id ? { tab: "approvals", card: target.id, projectId } : { tab: "approvals" }, { from: "overview" });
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
        {view.groups.map((group) => <span className="row overview-legend-item" key={groupKey(group)}
          style={{ "--legend-tone": group.shared ? flowColors.shared : group.color ?? flowColors.shared } as CSSProperties}>
          <span className="overview-swatch" />
          {group.shared ? t("board.overview.shared") : group.name}
        </span>)}
        <span className="row overview-legend-item" style={{ "--legend-tone": flowColors.gate } as CSSProperties}><span className="overview-swatch" />{t("board.overview.gate")}</span>
      </div>
      <FlowDiagram view={view} now={now} navigate={navigate} canNavigate={(target) => target.to === "run" || hasTab(target.to)} />
    </div>}
    {reportError && <p className="fb-error" role="alert">{t("board.overview.reportError", { message: reportError })}</p>}
  </>;
}
