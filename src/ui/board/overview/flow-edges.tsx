import { useId } from "react";
import type { OverviewEdge } from "../../../shared/board-views";
import { edgeWidth } from "../../../shared/overview-edges";
import { t } from "../../i18n";

type Path = { d: string; label: { x: number; y: number } };

export function FlowEdge({ edge, path, live }: { edge: OverviewEdge; path: Path; live: boolean }) {
  const marker = `flow-arrow-${useId().replace(/:/g, "")}`;
  const label = edge.kind === "tick" || edge.kind === "start" || edge.kind === "done" || edge.kind === "escalated" || edge.kind === "shipped"
    ? t(`board.overview.${edge.kind}`)
    : edge.count ? t(`board.overview.${edge.kind === "waiting" ? "waitingCount" : edge.kind === "approved" ? "approvedCount" : edge.kind}`, { count: edge.count }).replace(String(edge.count), edge.count > 99 ? "99+" : String(edge.count)) : "";
  const points = path.d.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  const midpoint = points.length === 8
    ? { x: (points[0] + 3 * points[2] + 3 * points[4] + points[6]) / 8, y: (points[1] + 3 * points[3] + 3 * points[5] + points[7]) / 8 }
    : { x: (points[0] + points[2]) / 2, y: (points[1] + points[3]) / 2 };
  return <g className={`overview-edge${live ? " is-live" : ""}`} data-edge-id={edge.id} data-live={live ? "true" : "false"}>
    <defs><marker id={marker} markerWidth="7" markerHeight="8" refX="6" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L7,4 L0,8 Z" fill="context-stroke" fillOpacity={live ? 1 : 0.7} /></marker></defs>
    <path id={`flow-path-${encodeURIComponent(edge.id)}`} d={path.d} fill="none" stroke="currentColor" strokeWidth={edge.kind === "tick" ? 1.5 : edgeWidth(edge.count)} strokeDasharray={edge.kind === "tick" ? "4 4" : undefined} markerEnd={`url(#${marker})`} />
    {label && <text x={path.label.x} y={path.label.y} textAnchor={edge.kind === "tick" ? "start" : "middle"} className="overview-edge-label">{label}</text>}
    {live && <><circle className="overview-dot overview-dot-moving" r="3.4" fill="currentColor"><animateMotion dur="1.5s" repeatCount="indefinite" path={path.d} /></circle><circle className="overview-dot overview-dot-still" cx={midpoint.x} cy={midpoint.y} r="3.4" fill="currentColor" /></>}
  </g>;
}
