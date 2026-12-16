import { edgePath, type EdgeLayout } from "./edge-layout";
import type { FlowNode } from "./model";

export interface Box { x: number; y: number; width: number; height: number }
export interface FitInput { width: number; height: number; minZoom: number; maxZoom: number }

const labelChar = 7;
const labelHeight = 18;
const arrowPad = 6;
const margin = 12;
// The minimap sits in the bottom-right corner: 150 x 96 plus its 8px margin.
const corner = { width: 166, height: 104 };

/** The box that holds every block, arrow and arrow label, in flow coordinates. */
export function flowExtent(nodes: readonly FlowNode[], edges: readonly (EdgeLayout & { from: string; to: string; label: string })[]): Box {
  const byId = new Map(nodes.map(node => [node.id, node]));
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const include = (x: number, y: number, dx = 0, dy = 0) => {
    left = Math.min(left, x - dx); right = Math.max(right, x + dx);
    top = Math.min(top, y - dy); bottom = Math.max(bottom, y + dy);
  };
  for (const node of nodes) { include(node.x, node.y); include(node.x + node.w, node.y + node.h); }
  for (const edge of edges) {
    const from = byId.get(edge.from), to = byId.get(edge.to);
    if (!from || !to) continue;
    const { d, label } = edgePath(edge, from, to);
    const numbers = (d.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    for (let i = 0; i + 1 < numbers.length; i += 2) include(numbers[i], numbers[i + 1], arrowPad, arrowPad);
    if (edge.label) include(label.x, label.y, edge.label.length * labelChar / 2 + 4, labelHeight / 2);
  }
  return Number.isFinite(left) ? { x: left, y: top, width: right - left, height: bottom - top } : { x: 0, y: 0, width: 0, height: 0 };
}

/**
 * The viewport that shows the whole box: the real fit zoom (never below minZoom), centred, clear of the minimap.
 * Past minZoom it keeps the left edge visible instead of cutting both sides.
 */
export function fitViewport(box: Box, { width, height, minZoom, maxZoom }: FitInput) {
  const place = (availWidth: number, availHeight: number) => {
    const zoom = Math.min(maxZoom, Math.max(minZoom, Math.min(availWidth / Math.max(1, box.width), availHeight / Math.max(1, box.height))));
    const x = margin - box.x * zoom + Math.max(0, (availWidth - box.width * zoom) / 2);
    const y = margin - box.y * zoom + Math.max(0, (availHeight - box.height * zoom) / 2);
    return { x, y, zoom };
  };
  let view = place(width - 2 * margin, height - 2 * margin);
  const right = (box.x + box.width) * view.zoom + view.x, bottom = (box.y + box.height) * view.zoom + view.y;
  if (right > width - corner.width && bottom > height - corner.height) view = place(width - 2 * margin, height - corner.height - 2 * margin);
  return view;
}
