import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { BoardOverviewView, OverviewEdge } from "../../../shared/board-views";
import { isLive } from "../../../shared/overview-edges";
import { t } from "../../i18n";
import { teamLimitState } from "../../limits/model";
import { groupKey, layoutFlow } from "./flow-layout";
import { flowColors } from "./flow-tokens";
import { FlowEdge } from "./flow-edges";
import { automationStatus, AutomationNode, ConductorNode, countText, GroupHeader, IntakeNode, overviewTeamLabel, TeamCard, teamDescription, YouNode, type FlowTarget } from "./flow-nodes";

export type { FlowTarget } from "./flow-nodes";

export function FlowDiagram({ view, now, navigate, canNavigate }: { view: BoardOverviewView; now: number; navigate: (target: FlowTarget) => void; canNavigate?: (target: FlowTarget) => boolean }) {
  const layout = useMemo(() => layoutFlow(view), [view]);
  const container = useRef<HTMLDivElement>(null);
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
      <li>{t("board.overview.automation")}: {t("board.overview.everyMinutes", { count: view.automation.everyMinutes })}, {t("board.overview.sweepsIntake")}, {automationStatus(view.automation, now)}</li>
      {view.groups.flatMap((group) => group.teams.map((team) => {
        const limit = teamLimitState(team, now);
        return <li key={`${groupKey(group)}:${team.name}`}>{overviewTeamLabel(team.name)}: {limit?.text ?? t(`board.overview.${team.state}`)}, {teamDescription(team, now)}{limit?.reset ? ` · ${limit.reset}` : ""}</li>;
      }))}
    </ul>
    <div className="overview-diagram-scaled" style={{ width: layout.width * scale, height: layout.height * scale }}>
      <div className="overview-diagram-stage" style={{ width: layout.width, height: layout.height, transform: `scale(${scale})`, ...Object.fromEntries(Object.entries(flowColors).map(([name, color]) => [`--flow-${name}`, color])) } as CSSProperties}>
        <svg className="overview-flow-svg" width={layout.width} height={layout.height} aria-hidden="true">
          {view.edges.map((edge) => layout.paths[edge.id] && !view.errors.events && <g key={edge.id} style={{ color: edgeColor(edge) }}><FlowEdge edge={edge} path={layout.paths[edge.id]} live={isLive(edge, now)} truncated={view.truncated} /></g>)}
        </svg>
        <IntakeNode kind="github" rect={layout.nodes.github} view={view} {...nav} />
        <IntakeNode kind="manual" rect={layout.nodes.manual} view={view} {...nav} />
        <YouNode rect={layout.nodes.you} view={view} {...nav} />
        <ConductorNode rect={layout.nodes.conductor} view={view} {...nav} />
        <AutomationNode rect={layout.nodes.automation} view={view} now={now} {...nav} />
        {layout.groups.map(({ id, y }) => { const group = groups.get(id); return group && <GroupHeader key={id} group={group} y={y} />; })}
        {layout.teams.map((rect) => { const group = groups.get(rect.groupId); const team = group?.teams.find((item) => item.name === rect.name); return group && team && <TeamCard key={`${group.id}:${team.name}`} group={group} team={team} rect={rect} now={now} {...nav} />; })}
        {(view.errors.teams || !layout.teams.length) && <div className="overview-empty-teams" style={{ left: 906, top: 22 }}>{view.errors.teams ? t("board.overview.teamsError", { message: view.errors.teams }) : t("board.overview.noTeams")}</div>}
      </div>
    </div>
  </div>;
}
