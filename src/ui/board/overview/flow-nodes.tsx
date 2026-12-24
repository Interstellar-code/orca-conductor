import { useState, type CSSProperties, type ReactNode } from "react";
import { JevPopover, type JevPopoverProps } from "./jev-popover";
import type { BoardOverviewView, OverviewDirectRun, OverviewGroup, OverviewTeam } from "../../../shared/board-views";
import { TEAM_SUFFIX } from "../../../shared/team";
import { t } from "../../i18n";
import { teamLimitState } from "../../limits/model";
import { flowColors, mixOn } from "./flow-tokens";
import { FlowIcon } from "./flow-icons";
import { holdTime } from "../../run/common";

export type FlowTarget = { to: "inbox" } | { to: "approvals"; id?: string } | { to: "run"; id: string } | { to: "runs"; id?: string };
type Rect = { x: number; y: number; width: number; height: number };
type Navigation = { navigate: (target: FlowTarget) => void; canNavigate?: (target: FlowTarget) => boolean };
const pos = (r: Rect): CSSProperties => ({ left: r.x, top: r.y, width: r.width, height: r.height });
const symbols = { working: "▶", waiting: "◷", limited: "◷", needs: "▲", escalated: "▲", idle: "" };
const teamStyle = (color: string) => ({ "--group-color": color, "--team-fill": mixOn(color, 8, flowColors.canvas), "--team-border": mixOn(color, 35, flowColors.border) } as CSSProperties);
export const countText = (view: BoardOverviewView, count: number) => view.errors.events ? "–" : `${count.toLocaleString("en-US")}${view.truncated ? "+" : ""}`;

function Node({ rect, className, target, label, navigate, canNavigate, children, style }: { rect: Rect; className: string; target?: FlowTarget; label?: string; children: ReactNode; style?: CSSProperties } & Navigation) {
  const props = { className: `overview-node ${className}`, style: { ...pos(rect), ...style } };
  return target && (!canNavigate || canNavigate(target))
    ? <button type="button" {...props} aria-label={label} onClick={() => navigate(target)}>{children}</button>
    : <div {...props}>{children}</div>;
}

export function IntakeNode({ kind, rect, view, ...nav }: { kind: "github" | "manual"; rect: Rect; view: BoardOverviewView } & Navigation) {
  const intake = view.intake[kind];
  const name = t(`board.overview.${kind === "github" ? "githubIntake" : "manualIntake"}`);
  const sub = !intake.enabled ? t("board.overview.off") : kind === "github" ? t("board.overview.githubToday", { label: view.intake.github.label ?? "", count: countText(view, intake.today) }) : t("board.overview.manualToday", { count: countText(view, intake.today) });
  return <Node rect={rect} className="overview-intake" target={{ to: "inbox" }} label={t("board.overview.goInbox", { intake: name })} {...nav} style={{ "--node-color": flowColors[kind] } as CSSProperties}><span className="overview-icon"><FlowIcon name={kind} /></span><span className="overview-node-copy"><strong>{name}</strong><span>{sub}</span></span></Node>;
}

export function YouNode({ rect, view, ...nav }: { rect: Rect; view: BoardOverviewView } & Navigation) {
  const waiting = view.you.waiting ? t("board.overview.waitingOnYou", { count: view.you.waiting }) : t("board.overview.nothingWaiting");
  return <Node rect={rect} className="overview-intake" target={{ to: "approvals" }} label={t("board.overview.goApprovals")} {...nav} style={{ "--node-color": flowColors.gate } as CSSProperties}><span className="overview-icon"><FlowIcon name="you" /></span><span className="overview-node-copy"><strong>{t("board.overview.you")}</strong><span>{waiting}</span></span></Node>;
}

export function JevNode({ rect, ...props }: { rect: Rect } & JevPopoverProps) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const label = "counts" in props.data ? t("board.jev.showTripsCount", { count: props.data.counts.decided }) : t("board.jev.showTrips");
  return <>
    <button className="overview-node" type="button" aria-label={label} aria-haspopup="dialog" style={{
      ...pos(rect), display: "grid", placeItems: "center", padding: 0, color: "var(--jev-ink)",
      background: mixOn("var(--jev-ink)", 14, flowColors.card), border: "1px solid currentColor", borderRadius: "var(--radius)",
    }} onClick={event => setAnchor(event.currentTarget)}>
      <strong>{t("board.jev.name")}</strong>
      {"counts" in props.data && <span className="badge">{props.data.counts.decided}</span>}
    </button>
    {anchor && <JevPopover {...props} anchor={anchor} onClose={() => setAnchor(null)} />}
  </>;
}

export function ConductorNode({ rect, view, ...nav }: { rect: Rect; view: BoardOverviewView } & Navigation) {
  const routed = view.errors.events ? "–" : t("board.overview.routedItems", { count: view.conductor.routedToday }).replace(String(view.conductor.routedToday), countText(view, view.conductor.routedToday));
  return <Node rect={rect} className="overview-conductor" {...nav}><div className="overview-conductor-title"><span className="overview-icon"><FlowIcon name="conductor" /></span><span className="overview-node-copy"><strong>{t("board.overview.conductor")}</strong><span>{view.scope.projectName}</span></span></div><div className="overview-metrics"><div><span>{t("board.overview.routedToday")}</span><b>{routed}</b></div><div><span>{t("board.overview.handoffsToday")}</span><b>{countText(view, view.conductor.handoffsToday)}</b></div><div><span>{t("board.overview.retryLimit")}</span><b>{t("board.overview.retryRounds", { count: view.conductor.reworkLimit })}</b></div><div className="overview-gate">{t("board.overview.yourGate")}</div></div></Node>;
}

function duration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  return minutes < 60 ? t("board.workstreams.minutes", { count: minutes }) : t("board.workstreams.hours", { count: Math.floor(minutes / 60) });
}
export function automationDescription(a: BoardOverviewView["automation"]): string {
  return t(a.stallWatchEnabled === false ? "board.overview.sweepsIntake" : "board.overview.sweepsAndNudges");
}

export function automationStatus(a: BoardOverviewView["automation"], now: number): string {
  return a.paused ? t("board.overview.automationPaused") : a.quietUntil ? t("board.overview.automationQuiet", { time: holdTime(a.quietUntil) }) : a.state === "error" ? t("board.overview.automationFailed", { reason: a.reason ?? "" }) : !a.lastRunAt || !a.nextAt ? t("board.overview.automationNever") : t(a.state === "skipped" ? "board.overview.automationSkipped" : "board.overview.automationRan", { age: duration(now - Date.parse(a.lastRunAt)), next: duration(Date.parse(a.nextAt) - now) });
}
export function AutomationNode({ rect, view, now, ...nav }: { rect: Rect; view: BoardOverviewView; now: number } & Navigation) {
  const a = view.automation;
  return <Node rect={rect} className="overview-automation" {...nav}><div className="overview-automation-heading"><span><FlowIcon name="automation" /> {t("board.overview.automation")}</span><span>{t("board.overview.everyMinutes", { count: a.everyMinutes })}</span></div><div>{automationDescription(a)}</div><div className="overview-muted">{automationStatus(a, now)}</div></Node>;
}

export function GroupHeader({ group, y }: { group: OverviewGroup; y: number }) {
  const color = group.shared ? flowColors.shared : group.color ?? flowColors.shared;
  return <div className="overview-group" style={{ left: 906, top: y, width: 394, "--group-color": color } as CSSProperties}><span className="overview-swatch" /><strong>{group.shared ? t("board.overview.shared") : group.name}</strong><span className="overview-group-count" title={t("board.overview.rolesHint")}>{t("board.overview.teams", { count: group.teams.length })} · {t("board.overview.roles", { count: group.teams.reduce((sum, team) => sum + team.roles, 0) })}</span></div>;
}

function itemDescription(item: NonNullable<OverviewTeam["item"]>, extra: number) {
  const progress = item.tasks && item.tasks.total > 0 ? t("board.overview.tasks", item.tasks) : item.round && item.round > 1 ? t("board.overview.round", { round: item.round }) : "";
  return { title: [item.label, item.title].filter(Boolean).join(" · "), detail: `${progress ? ` · ${progress}` : ""}${extra ? ` +${extra}` : ""}` };
}

export function teamDescription(team: OverviewTeam, now: number): string {
  if (team.item) {
    const { title, detail } = itemDescription(team.item, team.extra);
    return title + detail;
  }
  if (!team.last) return t("board.overview.noItem");
  const date = new Date(team.last.at);
  const today = new Date(now); today.setHours(0, 0, 0, 0);
  const yesterday = new Date(today); yesterday.setDate(yesterday.getDate() - 1);
  return date >= yesterday && date < today ? t("board.overview.shippedYesterday", { label: team.last.label }) : t("board.overview.shippedAt", { label: team.last.label, time: date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false }) });
}

export function overviewTeamLabel(name: string): string {
  return name.endsWith(TEAM_SUFFIX) ? name.split(/[\\/]/).pop()!.slice(0, -TEAM_SUFFIX.length) || name : name;
}

export function directRunDetails(run: OverviewDirectRun) {
  const team = run.team ? overviewTeamLabel(run.team) : t("board.overview.directUnknownTeam");
  const status = t(run.status === "waiting" ? "board.overview.directWaiting" : `board.overview.${run.status}`);
  return { team, status, progress: run.tasks.total > 0 ? t("board.overview.tasks", run.tasks) : "" };
}

export function DirectRunCard({ run, rect, ...nav }: { run: OverviewDirectRun; rect: Rect } & Navigation) {
  const { team, status, progress } = directRunDetails(run);
  return <Node rect={rect} className={`overview-team overview-direct-card overview-team-${run.status}`} target={{ to: "runs", id: run.id }} label={t("board.overview.directOpen", { team, title: run.title, status })} {...nav} style={teamStyle(flowColors.shared)}>
    <div className="overview-team-heading"><strong title={team}>{team}</strong><span className="overview-state"><span aria-hidden="true">{symbols[run.status]}</span> {status}</span></div>
    <div className="overview-team-item overview-direct-item"><span title={run.title}>{run.title}</span>{progress && <span>{progress}</span>}</div>
  </Node>;
}

export function TeamCard({ team, group, rect, now, ...nav }: { team: OverviewTeam; group: OverviewGroup; rect: Rect; now: number } & Navigation) {
  const color = group.shared ? flowColors.shared : group.color ?? flowColors.shared;
  const go = team.item?.go;
  const target: FlowTarget | undefined = go ? go.to === "run" ? { to: "run", id: go.id } : { to: "approvals", id: go.id } : !team.item && team.last?.runId ? { to: "run", id: team.last.runId } : undefined;
  const teamLabel = overviewTeamLabel(team.name);
  const label = target ? t(target.to === "approvals" ? "board.overview.goTeamApproval" : "board.overview.goRun", { team: teamLabel, item: team.item?.label ?? team.last?.label ?? "" }) : undefined;
  const limit = teamLimitState(team, now);
  const waitingItem = limit?.reset && team.item ? itemDescription(team.item, team.extra) : null;
  const description = waitingItem ? waitingItem.title + waitingItem.detail : teamDescription(team, now);
  return <Node rect={rect} className={`overview-team overview-team-${team.state}`} target={target} label={label} {...nav} style={teamStyle(color)}>
    <div className="overview-team-heading"><strong title={teamLabel}>{teamLabel}</strong><span className="overview-state">{symbols[team.state]} {limit?.text ?? t(`board.overview.${team.state}`)}</span></div>
    {limit?.reset ? <div className="overview-team-item overview-team-reset">
      <span title={description}><span className="ellipsis">{waitingItem?.title ?? description}</span><span>{waitingItem?.detail}</span></span>
      <span>{limit.reset}</span>
    </div>
      : <div className="overview-team-item" title={description}>{description}</div>}
  </Node>;
}
