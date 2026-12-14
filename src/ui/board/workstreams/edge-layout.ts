import type { FlowBlock, FlowLink } from "../../../shared/workstream-flow";

export type EdgeTone = FlowLink["on"] | "cross";
export interface EdgeLayout { fromHandle: string; toHandle: string; type: "default" | "smoothstep"; dashed: boolean }

export function edgeStyleOf(on: FlowLink["on"], backward = false, cross = false): { tone: EdgeTone; dashed: boolean } {
  return { tone: cross ? "cross" : on, dashed: cross || on === "changes" || (on === "no" && backward) };
}

export function deriveHandles(link: FlowLink, from?: FlowBlock, to?: FlowBlock): EdgeLayout {
  const basic: EdgeLayout = { fromHandle: "out", toHandle: "in", type: "default", dashed: false };
  if (!from || !to) return basic;
  const left = to.x < from.x;
  const lower = to.y - from.y >= 150;
  const backTarget = to.kind === "team" || (to.kind === "command" && to.mode === "run");
  if (link.on === "yes" || link.on === "approved") {
    return { ...basic, fromHandle: link.on === "approved" && left ? "out2" : "yes", toHandle: lower ? "top" : link.on === "approved" && left ? "in2" : "in", type: lower ? "smoothstep" : "default" };
  }
  if (link.on === "no" || link.on === "changes") {
    const backward = link.on === "changes" || to.x <= from.x;
    return { fromHandle: "no", toHandle: backward && backTarget ? "back" : "in", type: "smoothstep", dashed: backward };
  }
  if (from.x - to.x >= 50 || lower) return { ...basic, fromHandle: "out2", toHandle: lower ? "top" : "in2", type: lower ? "smoothstep" : "default" };
  return basic;
}

type Point = { x: number; y: number };
type Port = Point & { dx: number; dy: number };
type NodeBox = Point & { w: number; h: number; kind: FlowBlock["kind"] | "external"; mode?: "check" | "run" };

function port(node: NodeBox, handle: string): Port {
  const { x, y, w, h } = node;
  const sideY = y + h * (node.kind === "team" || (node.kind === "command" && node.mode === "run") ? .7 : .5);
  switch (handle) {
    case "no":
    case "back": return { x: x + w / 2, y: y + h, dx: 0, dy: 1 };
    case "top": return { x: x + w / 2, y, dx: 0, dy: -1 };
    case "out2": return { x, y: sideY, dx: -1, dy: 0 };
    case "in2": return { x: x + w, y: sideY, dx: 1, dy: 0 };
    case "in": return { x, y: y + h / 2, dx: -1, dy: 0 };
    default: return { x: x + w, y: y + h / 2, dx: 1, dy: 0 };
  }
}

function distance(a: Point, b: Point) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function towards(a: Point, b: Point, fraction: number): Point {
  return { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction };
}

function roundedStep(waypoints: Point[], label: Point) {
  const points = waypoints.filter((p, i) => i === 0 || distance(p, waypoints[i - 1]) > 0);
  let d = `M ${points[0].x} ${points[0].y}`;
  let longest = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], c = points[i + 1];
    const length = distance(a, b);
    if (a.y === b.y && length > longest) {
      longest = length;
      label = towards(a, b, .5);
    }
    if (!c) {
      d += ` L ${b.x} ${b.y}`;
      break;
    }
    const next = distance(b, c);
    const radius = Math.min(8, length / 2, next / 2);
    const enter = towards(b, a, radius / length), leave = towards(b, c, radius / next);
    d += ` L ${enter.x} ${enter.y} Q ${b.x} ${b.y} ${leave.x} ${leave.y}`;
  }
  return { d, label };
}

export function edgePath(edge: Pick<EdgeLayout, "fromHandle" | "toHandle" | "type">, from: NodeBox, to: NodeBox) {
  const a = port(from, edge.fromHandle), b = port(to, edge.toHandle);
  const label = towards(a, b, .5);
  if (edge.type === "default") {
    const bend = Math.max(12, Math.abs(b.x - a.x) / 2);
    return { d: `M ${a.x} ${a.y} C ${a.x + a.dx * bend} ${a.y}, ${b.x + b.dx * bend} ${b.y}, ${b.x} ${b.y}`, label };
  }

  const gap = 20;
  const start = { x: a.x + a.dx * gap, y: a.y + a.dy * gap };
  const end = { x: b.x + b.dx * gap, y: b.y + b.dy * gap };
  if (a.dy && !b.dy) return roundedStep([a, start, { x: end.x, y: start.y }, end, b], label);

  // Rework loops share a lane below both bottom ports; a down-step enters from
  // the gap above the target, not across the source's body.
  const y = a.dy ? Math.max(start.y, end.y) : Math.min(end.y, (from.y + from.h + b.y) / 2);
  return roundedStep([a, start, { x: start.x, y }, { x: end.x, y }, end, b], label);
}
