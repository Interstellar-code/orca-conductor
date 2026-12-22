import { useEffect, useState, type CSSProperties } from "react";
import { ITEM_STATE_ICONS, type BoardOverviewView, type BoardProjectView, type BoardTab } from "../../../shared/board-views";
import { t } from "../../i18n";
import { Button, Icon, Spinner } from "../../kit";
import { call, orca } from "../../orca";
import { projectForAll } from "../board-model";
import type { BoardTabProps } from "../tabs";
import { FlowDiagram } from "./FlowDiagram";
import { DIRECT_RUNS, groupKey, hasDirectRuns, hasGroup } from "./flow-layout";
import { flowColors } from "./flow-tokens";
import { useOverview } from "./use-overview";
import { useJev } from "../jev/use-jev";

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
    <OverviewTip workstreamsAvailable={props.hasTab("workstreams")} />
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
    <div className="overview-item-states" role="group" aria-label={t("board.settings.notifications.legend")}>
      <strong>{t("board.settings.notifications.legend")}</strong>
      <div>{Object.entries(ITEM_STATE_ICONS).map(([state, icon]) => <span key={state}>
        <i aria-hidden="true" data-state={state} />
        <span aria-hidden="true">{icon}</span> {t(`board.settings.notifications.${state}`)}
      </span>)}</div>
    </div>
  </section>;
}

function OverviewTip({ workstreamsAvailable }: { workstreamsAvailable: boolean }) {
  const [dismissed, setDismissed] = useState<boolean | null>(null);
  const [error, setError] = useState<"read" | "save" | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setError(null);
    void orca().plugin.request<boolean>("api.boardOverviewTip", {}).then(
      (value) => { if (active) setDismissed(value); },
      () => { if (active) setError("read"); },
    );
    return () => { active = false; };
  }, [attempt]);
  const dismiss = async () => {
    setBusy(true);
    setError(null);
    try {
      const saved = await orca().plugin.request<boolean>("api.boardOverviewTip", { dismissed: true });
      if (saved) setDismissed(true);
      else setError("save");
    } catch {
      setError("save");
    } finally {
      setBusy(false);
    }
  };
  return <>
    {error && <div className="row fb-error" role="alert">
      {t(error === "read" ? "board.overview.tipReadError" : "board.overview.tipSaveError")}
      {error === "read" && <Button size="sm" onClick={() => setAttempt((value) => value + 1)}>{t("board.overview.retry")}</Button>}
    </div>}
    {dismissed === false && <div className="overview-tip">
      <Icon name="info" />
      <span>{t("board.overview.tip")}{workstreamsAvailable && ` ${t("board.overview.tipWorkstreams")}`}</span>
      <button type="button" aria-label={t("board.overview.hideTip")} disabled={busy} onClick={() => void dismiss()}><Icon name="x" /></button>
    </div>}
  </>;
}

function ProjectFlow({ projectId, refreshKey, read, go, hasTab, scope, state, setViewState }: OverviewProps & { projectId: string | null; state: OverviewState }) {
  const { view, error, loading, retry, now } = useOverview(projectId, refreshKey, read);
  const jev = useJev(projectId ?? undefined);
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
    {jev.error && <div className="row wrap fb-error" role="alert">
      {t("board.jev.error")} <Button size="sm" onClick={jev.retry}>{t("app.retry")}</Button>
    </div>}
    {view && <div className={error ? "fb-overview-stale" : undefined}>
      {"allProjects" in scope && view.scope.projectName && <p className="muted">{t("board.overview.showingProject", { project: view.scope.projectName })}</p>}
      <div className="row overview-legend">
        {view.groups.map((group) => badge(groupKey(group), group.shared ? t("board.overview.shared") : group.name,
          group.shared ? flowColors.shared : group.color ?? flowColors.shared))}
        {hasDirectRuns(view) && badge(DIRECT_RUNS, t("board.overview.directRuns"), flowColors.shared)}
        <span className="row overview-legend-item" style={{ "--legend-tone": flowColors.gate } as CSSProperties}><span className="overview-swatch" />{t("board.overview.gate")}</span>
      </div>
      <FlowDiagram view={view} filter={selected} now={now} navigate={navigate} canNavigate={(target) => target.to === "run" || hasTab(target.to)}
        jev={jev.live && !error ? view.jev : undefined} go={go} retry={retry} />
    </div>}
    {reportError && <p className="fb-error" role="alert">{t("board.overview.reportError", { message: reportError })}</p>}
  </>;
}
