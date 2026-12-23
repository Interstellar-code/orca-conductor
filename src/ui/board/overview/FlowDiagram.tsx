import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { BoardOverviewView, OverviewEdge } from "../../../shared/board-views";
import { isLive } from "../../../shared/overview-edges";
import { t } from "../../i18n";
import { Banner } from "../../kit";
import { teamLimitState } from "../../limits/model";
import { DIRECT_RUNS, directEdgeId, groupKey, layoutFlow } from "./flow-layout";
import { flowColors } from "./flow-tokens";
import { FlowEdge, JevEdges } from "./flow-edges";
import { JevNode } from "./flow-nodes";
import type { BoardGo } from "../tabs";
import { automationDescription, automationStatus, AutomationNode, ConductorNode, countText, DirectRunCard, directRunDetails, GroupHeader, IntakeNode, overviewTeamLabel, TeamCard, teamDescription, YouNode, type FlowTarget } from "./flow-nodes";

export type { FlowTarget } from "./flow-nodes";

const moreTarget = { to: "runs" } as const;

export function FlowDiagram({ view, filter, now, navigate, canNavigate, jev, go, retry }: {
  view: BoardOverviewView; filter?: string; now: number; navigate: (target: FlowTarget) => void;
  canNavigate?: (target: FlowTarget) => boolean; jev: BoardOverviewView["jev"]; go: BoardGo; retry(): void;
}) {
  const [directErrorHeight, setDirectErrorHeight] = useState<number>();
  const [teamNoticeHeight, setTeamNoticeHeight] = useState<number>();
  const layout = useMemo(() => layoutFlow(view, {
    filter, directErrorHeight, teamNoticeHeight, jev: !!jev,
    automationHeight: view.automation.quietUntil && !view.automation.paused ? 88 : undefined,
  }), [view, filter, directErrorHeight, teamNoticeHeight, jev]);
  const container = useRef<HTMLDivElement>(null);
  const directError = useRef<HTMLDivElement>(null);
  const teamNotice = useRef<HTMLDivElement>(null);
  const hasDirect = layout.direct !== null;
  const hasDirectError = layout.direct?.errorY != null;
  const hasTeamNotice = !(filter === DIRECT_RUNS && hasDirect) && (!!view.errors.teams || !layout.teams.length);
  useEffect(() => {
    if (!hasDirect || (!hasDirectError && !hasTeamNotice)) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const height = entry.borderBoxSize[0].blockSize;
        if (entry.target === directError.current) setDirectErrorHeight(height);
        if (entry.target === teamNotice.current) setTeamNoticeHeight(height);
      }
    });
    if (directError.current) observer.observe(directError.current);
    if (teamNotice.current) observer.observe(teamNotice.current);
    return () => observer.disconnect();
  }, [hasDirect, hasDirectError, hasTeamNotice]);
  const [width, setWidth] = useState(1300);
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => setWidth(entries[0].contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const scale = Math.max(0.85, Math.min(1, width / layout.width));
  const nav = { navigate, canNavigate };
  const groups = useMemo(() => new Map(view.groups.map((group) => [groupKey(group), group])), [view.groups]);
  const teamGroups = useMemo(() => {
    const index = new Map<string, BoardOverviewView["groups"][number]>();
    for (const group of view.groups) for (const team of group.teams) index.set(`team:${team.name}`, group);
    return index;
  }, [view.groups]);
  const edgeColor = (edge: OverviewEdge) => {
    switch (edge.kind) {
      case "issues": return flowColors.github;
      case "requests": return flowColors.manual;
      case "waiting": case "approved": case "done": return flowColors.gate;
      case "tick": return flowColors.automation;
      case "escalated": return flowColors.escalated;
      case "shipped": return flowColors.shipped;
      case "start": { const group = teamGroups.get(edge.to); return group?.shared ? flowColors.shared : group?.color ?? flowColors.shared; }
    }
  };
  return <div className="overview-diagram-scroll" ref={container} role="region" aria-label={t("board.overview.flow")}
    tabIndex={layout.width * scale > width ? 0 : undefined}>
    <ul className="overview-sr-only" aria-label={t("board.overview.numbers")}>
      <li>{t("board.overview.githubIntake")}: {view.intake.github.enabled ? t("board.overview.githubToday", { label: view.intake.github.label ?? "", count: countText(view, view.intake.github.today) }) : t("board.overview.off")}</li>
      <li>{t("board.overview.manualIntake")}: {view.intake.manual.enabled ? t("board.overview.manualToday", { count: countText(view, view.intake.manual.today) }) : t("board.overview.off")}</li>
      <li>{t("board.overview.conductor")}: {t("board.overview.routedToday")} {countText(view, view.conductor.routedToday)}, {t("board.overview.handoffsToday")} {countText(view, view.conductor.handoffsToday)}, {t("board.overview.retryLimit")} {view.conductor.reworkLimit}</li>
      <li>{t("board.overview.you")}: {view.you.waiting ? t("board.overview.waitingOnYou", { count: view.you.waiting }) : t("board.overview.nothingWaiting")}; {t("board.overview.approvedToday", { count: view.you.approvedToday })}</li>
      <li>{t("board.overview.automation")}: {t("board.overview.everyMinutes", { count: view.automation.everyMinutes })}, {automationDescription(view.automation)}, {automationStatus(view.automation, now)}</li>
      {layout.groups.flatMap(({ id }) => groups.get(id)!.teams.map((team) => {
        const limit = teamLimitState(team, now);
        return <li key={`${id}:${team.name}`}>{overviewTeamLabel(team.name)}: {limit?.text ?? t(`board.overview.${team.state}`)}, {teamDescription(team, now)}{limit?.reset ? ` · ${limit.reset}` : ""}</li>;
      }))}
      {hasDirect && view.directRuns.map((run) => { const { team, status, progress } = directRunDetails(run); return <li key={run.id}>{team}: {status}, {run.title}{progress && ` · ${progress}`}</li>; })}
    </ul>
    <div className="overview-diagram-scaled" style={{ width: layout.width * scale, height: layout.height * scale }}>
      <div className="overview-diagram-stage" style={{ width: layout.width, height: layout.height, transform: `scale(${scale})`, ...Object.fromEntries(Object.entries(flowColors).map(([name, color]) => [`--flow-${name}`, color])) } as CSSProperties}>
        <svg className="overview-flow-svg" width={layout.width} height={layout.height} aria-hidden="true">
          {view.edges.map((edge) => layout.paths[edge.id] && !view.errors.events && <g key={edge.id} style={{ color: edgeColor(edge) }}><FlowEdge edge={edge} path={layout.paths[edge.id]} live={isLive(edge, now)} truncated={view.truncated} /></g>)}
          {layout.direct?.cards.map((card, index) => {
            const edge: OverviewEdge = { id: directEdgeId(card.id), from: "conductor", to: `run:${card.id}`, kind: "start", count: 1, lastAt: view.directRuns[index].startedAt };
            return <g key={edge.id} style={{ color: flowColors.shared }}><FlowEdge edge={edge} path={layout.paths[edge.id]} live={isLive(edge, now)} truncated={false} /></g>;
          })}
          {layout.jev && <JevEdges y={layout.jev.y} />}
        </svg>
        {layout.jev && jev && <JevNode rect={layout.jev} data={jev} retry={retry} go={go} />}
        <IntakeNode kind="github" rect={layout.nodes.github} view={view} {...nav} />
        <IntakeNode kind="manual" rect={layout.nodes.manual} view={view} {...nav} />
        <YouNode rect={layout.nodes.you} view={view} {...nav} />
        <ConductorNode rect={layout.nodes.conductor} view={view} {...nav} />
        <AutomationNode rect={layout.nodes.automation} view={view} now={now} {...nav} />
        {layout.groups.map(({ id, y }) => { const group = groups.get(id); return group && <GroupHeader key={id} group={group} y={y} />; })}
        {layout.teams.map((rect) => { const group = groups.get(rect.groupId); const team = group?.teams.find((item) => item.name === rect.name); return group && team && <TeamCard key={`${group.id}:${team.name}`} group={group} team={team} rect={rect} now={now} {...nav} />; })}
        {hasTeamNotice && <div ref={teamNotice} className="overview-empty-teams" style={{ left: 906, top: 22 }}>{view.errors.teams ? <Banner tone="error">{t("board.overview.teamsError", { message: view.errors.teams })}</Banner> : t("board.overview.noTeams")}</div>}
        {layout.direct && <>
          <div className="overview-group" style={{ left: 906, top: layout.direct.y, width: 394, "--group-color": flowColors.shared } as CSSProperties}><span className="overview-swatch" /><h3 className="overview-direct-heading"><strong>{t("board.overview.directRuns")}</strong></h3>{view.directRuns.length > 0 && <span className="overview-group-count">{t("board.overview.directRunning", { count: view.directRuns.length })}</span>}</div>
          {layout.direct.cards.map((rect, index) => <DirectRunCard key={rect.id} run={view.directRuns[index]} rect={rect} {...nav} />)}
          {layout.direct.moreY !== null && <button type="button" className="overview-direct-more" style={{ left: 906, top: layout.direct.moreY }} onClick={() => navigate(moreTarget)} disabled={canNavigate && !canNavigate(moreTarget)}>{t("board.overview.directMore", { count: view.directRuns.length - layout.direct.cards.length })}</button>}
          {layout.direct.errorY !== null && <div ref={directError} className="overview-direct-error" style={{ left: 906, top: layout.direct.errorY }} role="alert">{t("board.overview.directError", { message: view.errors.directRuns ?? "" })}</div>}
        </>}
      </div>
    </div>
  </div>;
}
