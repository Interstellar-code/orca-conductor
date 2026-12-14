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
