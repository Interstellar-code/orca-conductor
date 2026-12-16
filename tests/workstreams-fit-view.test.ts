import { describe, expect, it } from "vitest";
import { fitViewport, flowExtent } from "../src/ui/board/workstreams/fit-view";
import type { FlowNode } from "../src/ui/board/workstreams/model";

const node = (id: string, x: number, y: number, kind: FlowNode["kind"] = "team"): FlowNode => ({ id, kind, x, y, w: 200, h: 100, title: id, lines: [], tags: [], tone: "team" });
const link = { fromHandle: "out", toHandle: "in", type: "default" as const, dashed: false };
const limits = { minZoom: .3, maxZoom: 1 };

describe("flowExtent", () => {
  it("covers every block", () => {
    const box = flowExtent([node("a", 0, 0), node("b", 400, 50)], []);
    expect(box).toEqual({ x: 0, y: 0, width: 600, height: 150 });
  });
  it("covers a rework loop below the blocks and a label past the last block", () => {
    const loop = { ...link, fromHandle: "no", toHandle: "back", type: "smoothstep" as const };
    const withLoop = flowExtent([node("a", 0, 0), node("b", 400, 0)], [{ ...loop, from: "b", to: "a", label: "no" }]);
    expect(withLoop.height).toBeGreaterThan(100);
    const wide = flowExtent([node("a", 0, 0), node("b", 300, 0)], [{ ...link, from: "a", to: "b", label: "a very long label" }]);
    expect(wide.width).toBeGreaterThanOrEqual(500);
  });
  it("is empty without blocks", () => {
    expect(flowExtent([], [])).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });
});

describe("fitViewport", () => {
  it("uses the real fit zoom below 0.8 and centres", () => {
    const view = fitViewport({ x: 0, y: 0, width: 1000, height: 100 }, { width: 524, height: 540, ...limits });
    expect(view.zoom).toBeCloseTo(.5, 3);
    expect(view.x).toBeCloseTo(12, 3);
    expect(view.y).toBeCloseTo(12 + (516 - 50) / 2, 3);
  });
  it("never zooms in past 1 and centres a small flow", () => {
    const view = fitViewport({ x: 0, y: 0, width: 100, height: 100 }, { width: 600, height: 540, ...limits });
    expect(view.zoom).toBe(1);
    expect(view.x).toBeCloseTo(250, 3);
  });
  it("stays at the minimum zoom and keeps the left edge when the flow is wider", () => {
    const view = fitViewport({ x: 50, y: 0, width: 5000, height: 100 }, { width: 600, height: 540, ...limits });
    expect(view.zoom).toBe(.3);
    expect(view.x).toBeCloseTo(12 - 50 * .3, 3);
  });
  it("keeps a tall flow clear of the minimap corner", () => {
    const box = { x: 0, y: 0, width: 576, height: 400 };
    const view = fitViewport(box, { width: 600, height: 540, ...limits });
    expect(view.y + box.height * view.zoom).toBeLessThanOrEqual(540 - 104);
  });
});
