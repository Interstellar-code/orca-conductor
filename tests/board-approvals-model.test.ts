import { describe, expect, it } from "vitest";
import type { ApprovalCounts, MemberPlanRow, MemberPlanRun } from "../src/shared/views";
import { defaultPlanRun, planRunLabel, sortPlanRuns, sortPlans, statTiles } from "../src/ui/board/approvals/approvals-model";

const counts = (overrides: Partial<ApprovalCounts> = {}): ApprovalCounts => ({
  waitingOnYou: 0, byKind: {} as ApprovalCounts["byKind"], byFilter: {} as ApprovalCounts["byFilter"],
  actionableByKind: {} as ApprovalCounts["actionableByKind"], actionableByFilter: {} as ApprovalCounts["actionableByFilter"],
  escalated: 0, waitingOnLeads: 0, oldestSince: null, approvedToday: { byYou: 0, byLeads: 0 }, ...overrides,
});
const plan = (taskId: string, status: MemberPlanRow["status"], updatedAt: string): MemberPlanRow => ({
  taskId, status, updatedAt, title: taskId, role: null, member: null, text: "", verdict: "", delivered: false,
});
const run = (runId: string, plans: MemberPlanRow[] = []): MemberPlanRun => ({
  runId, title: runId, team: "Team", item: null,
  counts: { waiting: plans.filter(p => p.status === "pending").length, sentBack: plans.filter(p => p.status === "rejected").length, approved: plans.filter(p => p.status === "approved").length }, plans,
});

describe("board approvals model", () => {
  it("uses canonical counts and explains escalations as a subset", () => {
    expect(statTiles(counts()).map(({ value, label }) => [value, label])).toEqual([
      [0, "Waiting on you"], [0, "Waiting on a team lead"], [0, "Escalated"], [0, "Approved today: 0 by you, 0 by team leads"],
    ]);
    expect(statTiles(counts({ waitingOnYou: 4, waitingOnLeads: 1, escalated: 2, approvedToday: { byYou: 2, byLeads: 3 } })).map(({ value, label }) => [value, label])).toEqual([
      [4, "Waiting on you"], [1, "Waiting on a team lead"], [2, "Escalated, part of the 4 above"], [5, "Approved today: 2 by you, 3 by team leads"],
    ]);
  });

  it("preserves a picked live run and otherwise chooses the oldest pending plan", () => {
    const later = run("later", [plan("T1", "pending", "2026-01-01T01:00:00Z")]);
    const earlier = run("earlier", [plan("T2", "pending", "2026-01-01T02:00:00+02:00"), plan("T3", "approved", "2026-03-01")]);
    expect(defaultPlanRun([later, earlier], null)?.runId).toBe("earlier");
    expect(defaultPlanRun([later, earlier], "later")?.runId).toBe("later");
    expect(defaultPlanRun([later, earlier], "gone")?.runId).toBe("earlier");
    expect(defaultPlanRun([], null)).toBeNull();
  });

  it("falls back to the most recently updated plan, including runs with no plans", () => {
    const older = run("older", [plan("T1", "approved", "2026-01-01")]);
    const newer = run("newer", [plan("T2", "rejected", "2026-02-01")]);
    expect(defaultPlanRun([older, run("empty"), newer], null)?.runId).toBe("newer");
    expect(defaultPlanRun([run("empty")], null)?.runId).toBe("empty");
  });

  it("orders plans by verdict then natural task number without mutating input", () => {
    const rows = [plan("T10", "pending", "1"), plan("T3", "approved", "1"), plan("T2", "pending", "1"), plan("T1", "rejected", "1")];
    expect(sortPlans(rows).map(p => p.taskId)).toEqual(["T2", "T10", "T1", "T3"]);
    expect(rows.map(p => p.taskId)).toEqual(["T10", "T3", "T2", "T1"]);
  });

  it("lists waiting runs first and labels runs with their item when present", () => {
    const done = run("done");
    const waiting = { ...run("title", [plan("T1", "pending", "1")]), item: { id: "i", label: "#46" } };
    expect(sortPlanRuns([done, waiting]).map(r => r.runId)).toEqual(["title", "done"]);
    expect(planRunLabel(waiting)).toBe("Team · #46 title");
    expect(planRunLabel({ ...done, team: null })).toBe("done");
  });
});
