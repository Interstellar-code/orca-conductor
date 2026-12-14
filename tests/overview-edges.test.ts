import { describe, expect, it } from "vitest";
import { classifyEdges, edgeWidth, isLive } from "../src/shared/overview-edges";
import type { FactoryEvent } from "../src/shared/work-items";

const since = "2026-12-08T00:00:00Z";
const event = (id: string, kind: FactoryEvent["kind"], action: string, at: string, data: FactoryEvent["data"] = null, itemId: string | null = null, runId: string | null = null): FactoryEvent =>
  ({ id, kind, action, at, data, itemId, runId, text: "event", meta: "", projectId: "p", actor: "conductor" });

describe("overview arrows", () => {
  it("classifies boundary events independently of gauges and resolves team attribution", () => {
    const events = [
      event("1", "github", "labeled", "2026-12-08T01:00:00Z"),
      event("2", "you", "request-added", "2026-12-08T02:00:00Z"),
      event("3", "conductor", "gate-waiting", "2026-12-08T03:00:00Z"),
      event("4", "you", "gate-sent-back", "2026-12-08T04:00:00Z"),
      event("5", "conductor", "stage-started", "2026-12-08T05:00:00Z", { team: "alpha" }),
      event("6", "team", "finished", "2026-12-08T06:00:00Z", null, "item", "run"),
      event("7", "conductor", "shipped", "2026-12-08T07:00:00Z", null, "item"),
      event("8", "conductor", "escalated", "2026-12-08T08:00:00Z", { team: "alpha", code: "rework-limit" }),
      event("9", "conductor", "escalated", "2026-12-08T09:00:00Z", { code: "rework-limit" }),
      event("10", "automation", "sweep-ran", "2026-12-08T10:00:00Z"),
      event("11", "github", "labeled", "2026-12-07T23:59:59Z"),
    ];
    const result = classifyEdges(events, { since, owners: { waiting: 0, approvedToday: 2, teamByRun: new Map([["run", "alpha"]]), ownerNeededCodes: new Set(["rework-limit"]) } });
    const edge = (id: string) => result.edges.find((e) => e.id === id);
    expect(edge("intake-github")).toMatchObject({ count: 1, lastAt: "2026-12-08T01:00:00Z" });
    expect(edge("intake-manual")?.count).toBe(1);
    expect(edge("to-you")).toMatchObject({ count: 0, lastAt: "2026-12-08T09:00:00Z" });
    expect(edge("from-you")).toMatchObject({ count: 2, lastAt: "2026-12-08T04:00:00Z" });
    expect(edge("start:alpha")?.count).toBe(1);
    expect(result.edges.filter((e) => e.id.startsWith("back:alpha:")).map((e) => [e.id, e.count])).toEqual([
      ["back:alpha:done", 1], ["back:alpha:shipped", 1], ["back:alpha:escalated", 1],
    ]);
    expect(edge("tick")?.count).toBe(1);
    expect(result.handoffsToday).toBe(9);
    expect(result.unattributed.map((e) => e.id)).toEqual(["9"]);
  });

  it("uses the newest timestamps regardless of input order and separates non-owner escalations", () => {
    const events = [event("a", "conductor", "escalated", "2026-12-08T10:00:00Z", { team: "a", code: "other" }), event("b", "decision", "sent-to-you", "2026-12-08T09:00:00Z"), event("c", "conductor", "needs-route", "2026-12-08T08:00:00Z")];
    const result = classifyEdges(events, { since, owners: { waiting: 1, approvedToday: 0, teamByRun: new Map(), ownerNeededCodes: new Set() } });
    expect(result.edges.find((e) => e.id === "to-you")).toMatchObject({ count: 1, lastAt: "2026-12-08T09:00:00Z" });
    expect(result.handoffsToday).toBe(3);
  });

  it("recognizes all owner responses and automation ticks without treating unrelated actions as handoffs", () => {
    const actions = ["gate-approved", "gate-sent-back", "retried", "taken-over", "brief-confirmed"];
    const events = actions.map((action, index) => event(String(index), "you", action, `2026-12-08T0${index + 1}:00:00Z`));
    events.push(event("tick1", "automation", "sweep-ran", "2026-12-08T07:00:00Z"));
    events.push(event("tick2", "automation", "handoff-fired", "2026-12-08T08:00:00Z"));
    events.push(event("other", "you", "paused", "2026-12-08T09:00:00Z"));
    events.push(event("missing", "conductor", "stage-started", "2026-12-08T10:00:00Z", null, null, "run"));
    events.push(events[0]);
    const result = classifyEdges(events, { since, owners: { waiting: 0, approvedToday: 1, teamByRun: new Map([["run", "a"]]), ownerNeededCodes: new Set() } });
    expect(result.handoffsToday).toBe(5);
    expect(result.edges.find((e) => e.id === "from-you")).toMatchObject({ count: 1, lastAt: "2026-12-08T05:00:00Z" });
    expect(result.edges.find((e) => e.id === "tick")).toMatchObject({ count: 2, lastAt: "2026-12-08T08:00:00Z" });
    expect(result.edges.some((e) => e.kind === "start")).toBe(false);
  });

  it("applies the width formula and expires live arrows at the boundary", () => {
    expect(edgeWidth(0)).toBe(1.2);
    expect(edgeWidth(1)).toBeCloseTo(1.65);
    expect(edgeWidth(3)).toBeCloseTo(1.2 + 0.45 * 3 ** 0.42);
    const edge = { lastAt: "2026-12-08T17:00:00Z" };
    expect(isLive(edge, Date.parse("2026-12-08T17:00:29Z"))).toBe(true);
    expect(isLive(edge, Date.parse("2026-12-08T17:00:30Z"))).toBe(true);
    expect(isLive(edge, Date.parse("2026-12-08T17:00:31Z"))).toBe(false);
    expect(isLive({ lastAt: null }, Date.now())).toBe(false);
  });
});
