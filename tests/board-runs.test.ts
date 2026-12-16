import { describe, expect, it } from "vitest";
import { askedBy, boardRunStatus, countRows, filterRows, splitOrder } from "../src/shared/board-runs";
import { boardRunMeta } from "../src/ui/board/run-meta";
import { runWaitingOnChecks } from "./fixtures/factory-run-view";

const now = Date.parse("2026-12-08T17:00:00Z");
const base = { itemStatus: null, attention: false, briefWaiting: false, waitingOnChecks: false, closed: false } as const;

describe("board run status", () => {
  it.each([
    [{ ...base, itemStatus: "escalated", attention: true }, "escalated"],
    [{ ...base, itemStatus: "shipped", attention: true }, "shipped"],
    [{ ...base, itemStatus: "waiting", attention: true }, "needs"],
    [{ ...base, briefWaiting: true }, "needs"],
    [{ ...base, itemStatus: "waiting", waitingOnChecks: true, closed: true }, "waiting"],
    [{ ...base, itemStatus: "waiting", attention: true, closed: true }, "ended"],
    [base, "working"],
    [{ ...base, closed: true }, "ended"],
  ] as const)("uses precedence for %o", (input, expected) => {
    expect(boardRunStatus(input)).toBe(expected);
  });
});

const row = { id: "live", kind: "run", status: "working", factory: null, meta: { where: null, detail: null }, round: null, tasks: { done: 0, total: 0 }, endReason: null, startedAt: "2026-12-08T16:30:00Z", endedAt: null } as const;

describe("run list", () => {
  it("formats known factory details and elapsed age without placeholders", () => {
    expect(boardRunMeta({ ...row, factory: runWaitingOnChecks, tasks: { done: 2, total: 3 } }, now)).toBe("Support › QA · 2 of 3 tasks · 30 min");
    expect(boardRunMeta({ ...row, status: "escalated", meta: { where: "Support › QA", detail: "2 failed rounds · escalated" } }, now)).toBe("Support › QA · 2 failed rounds · 30 min");
    expect(boardRunMeta(row, now)).toBe("One-off · no workstream · 30 min");
  });
  it("shows starting and ended information", () => {
    expect(boardRunMeta({ ...row, kind: "starting", team: "web", meta: { where: null, detail: "Waiting for the brief" } }, now)).toBe("Waiting for the brief · web");
    expect(boardRunMeta({ ...row, endReason: "taken-over", endedAt: "2026-12-08T16:50:00Z" }, now)).toBe("One-off · no workstream · Taken over by you · 10 min");
    expect(boardRunMeta({ ...row, endReason: "stopped", endedAt: "2026-12-08T16:50:00Z" }, now)).toBe("One-off · no workstream · Stopped by you · 10 min");
  });
  it("counts and filters the same statuses", () => {
    const rows = [row, { ...row, id: "wait", status: "waiting" }, { ...row, id: "need", status: "needs" }, { ...row, id: "escalated", status: "escalated" }, { ...row, id: "end", status: "ended" }] as const;
    expect(countRows(rows)).toEqual({ all: 5, needs: 2, working: 2 });
    expect(filterRows(rows, "needs").map(r => r.id)).toEqual(["need", "escalated"]);
    expect(filterRows(rows, "working").map(r => r.id)).toEqual(["live", "wait"]);
    expect(filterRows(rows, "all")).toHaveLength(5);
  });
  it("orders live by start and closed by end without changing input", () => {
    const rows = [{ ...row, id: "old-end", endedAt: "2026-12-08T15:00:00Z" }, { ...row, id: "old-live", startedAt: "2026-12-08T14:00:00Z" }, { ...row, id: "new-end", endedAt: "2026-12-08T16:00:00Z" }, row];
    expect(splitOrder(rows).map(r => r.id)).toEqual(["live", "old-live", "new-end", "old-end"]);
    expect(rows[0].id).toBe("old-end");
  });
});

describe("attention requester", () => {
  const members = [
    { agentId: "a", role: "ui", title: "ui 1", state: "attention", retired: false, dispatchedAt: "2026-12-08T15:00:00Z" },
    { agentId: "b", role: "ui", title: "ui 2", state: "attention", retired: false, dispatchedAt: "2026-12-08T14:00:00Z" },
    { agentId: "c", role: "old", title: "retired", state: "attention", retired: true, dispatchedAt: "2026-12-08T13:00:00Z" },
  ] as const;
  it("selects the oldest active member and its latest question, not another member with the same role", () => {
    const posts = [{ agentId: "b", kind: "question", text: "old", seq: 1 }, { agentId: "a", kind: "question", text: "wrong", seq: 3 }, { agentId: "b", kind: "question", text: "latest", seq: 2 }];
    expect(askedBy({ status: "active", members, posts })).toEqual({ agentId: "b", title: "ui 2", role: "ui", question: "latest", since: "2026-12-08T14:00:00Z" });
  });
  it("handles missing questions, retired members and closed runs", () => {
    expect(askedBy({ status: "active", members, posts: [] })?.question).toBeNull();
    expect(askedBy({ status: "active", members: [members[2]], posts: [] })).toBeNull();
    expect(askedBy({ status: "closed", members, posts: [] })).toBeNull();
  });
});
