import { useId } from "react";
import type { OverviewEdge } from "../../../shared/board-views";
import { edgeWidth } from "../../../shared/overview-edges";
import { t } from "../../i18n";

type Path = { d: string; label: { x: number; y: number }; midpoint: { x: number; y: number } };

export function JevEdges({ y }: { y: number }) {
  return <g transform={`translate(0 ${y - 6})`} style={{ color: "var(--jev-ink)" }}>
    <path d="M436,64 C436,112 452,128 479,128" fill="none" stroke="currentColor" strokeWidth="1.6" />
    <path d="M485,142 C420,142 404,112 404,70" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="4 3" />
    <path d="M485,128 L478,124 L478,132 Z M404,64 L400,71 L408,71 Z" fill="currentColor" />
    <text className="overview-edge-label" x="446" y="96">{t("board.jev.ask")}</text>
    <text className="overview-edge-label" x="398" y="86" textAnchor="end">{t("board.jev.answer")}</text>
  </g>;
}

export function FlowEdge({ edge, path, live, truncated }: { edge: OverviewEdge; path: Path; live: boolean; truncated: boolean }) {
  const marker = `flow-arrow-${useId().replace(/:/g, "")}`;
  const label = edge.kind === "tick" || edge.kind === "start" || edge.kind === "done" || edge.kind === "escalated" || edge.kind === "shipped"
    ? t(`board.overview.${edge.kind}`)
    : edge.count || (truncated && edge.kind !== "waiting" && edge.kind !== "approved") ? t(`board.overview.${edge.kind === "waiting" ? "waitingCount" : edge.kind === "approved" ? "approvedCount" : edge.kind}`, { count: edge.count }).replace(String(edge.count), edge.count > 99 ? "99+" : `${edge.count}${truncated && edge.kind !== "waiting" && edge.kind !== "approved" ? "+" : ""}`) : "";
  return <g className={`overview-edge${live ? " is-live" : ""}`} data-edge-id={edge.id} data-live={live ? "true" : "false"}>
    <defs><marker id={marker} markerWidth="7" markerHeight="8" refX="6" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L7,4 L0,8 Z" fill="context-stroke" fillOpacity={live ? 1 : 0.7} /></marker></defs>
    <path id={`flow-path-${encodeURIComponent(edge.id)}`} d={path.d} fill="none" stroke="currentColor" strokeWidth={edge.kind === "tick" ? 1.5 : edgeWidth(edge.count)} strokeDasharray={edge.kind === "tick" ? "4 4" : undefined} markerEnd={`url(#${marker})`} />
    {label && <text x={path.label.x} y={path.label.y} textAnchor={edge.kind === "tick" ? "start" : "middle"} className="overview-edge-label">{label}</text>}
    {live && <><circle className="overview-dot overview-dot-moving" r="3.4" fill="currentColor"><animateMotion dur="1.5s" repeatCount="indefinite" path={path.d} /></circle><circle className="overview-dot overview-dot-still" cx={path.midpoint.x} cy={path.midpoint.y} r="3.4" fill="currentColor" /></>}
  </g>;
}
