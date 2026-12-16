import { describe, expect, it } from "vitest";
import type { FactorySummary } from "../src/shared/views";
import { headerOf, pauseSummary, projectForAll, stripOf, type BoardData } from "../src/ui/board/board-model";

const now = Date.parse("2026-12-08T17:00:00Z");
const summary: FactorySummary = {
  scope: { projectId: "web", allProjects: false, reason: null },
  intake: 8, inFlight: 0, shippedThisWeek: 1, escalations: 0, waitingOnYou: 3,
  at: "2026-12-08T16:58:00Z",
  automations: [
    { name: "Intake sweep", enabled: true, lastRunAt: "2026-12-08T16:57:00Z", nextAt: null, reason: null, detail: null, state: "ran" },
    { name: "Stage hand-off", enabled: true, lastRunAt: "2026-12-08T16:59:00Z", nextAt: null, reason: null, detail: null, state: "error" },
  ],
};
const data: BoardData = { summary, statuses: [false], intake: { github: true, manual: true }, summaryError: null, statusError: null, settingsError: null };

it("prefers a valid pick, then the open project, then the first project in All projects", () => {
  const projects = ["api", "web", "docs"].map((projectId) => ({ projectId, name: projectId }));
  expect(projectForAll(projects, "web", "docs")).toBe("docs");
  expect(projectForAll(projects, "web", "removed")).toBe("web");
  expect(projectForAll(projects, "removed")).toBe("api");
  expect(projectForAll([], "web", "docs")).toBeNull();
});

describe("fixture-backed board projections", () => {
  it("takes waiting from the Approvals count, not Intake, and preserves real zeros", () => {
    expect(headerOf(data, now)).toMatchObject({ inFlight: 0, waiting: 3, status: "Running", note: "Updated 2 min ago", failedAutomation: "Stage hand-off" });
    expect(stripOf(data, false, now)).toMatchObject({ intake: "GitHub label · Manual", automations: "2 automations · last check 1 min ago", inFlight: "0 items", shipped: "1 item", escalations: "0 open" });
  });

  it("ignores a disabled automation's more recent check", () => {
    const automations = [summary.automations[0], { ...summary.automations[1], enabled: false }];
    const mixed = { ...data, summary: { ...summary, automations } };
    expect(stripOf(mixed, false, now).automations).toBe("1 of 2 automations on · last check 3 min ago");
    automations[0] = { ...automations[0], lastRunAt: null };
    expect(stripOf(mixed, false, now).automations).toBe("1 of 2 automations on · never run");
    automations[0] = { ...automations[0], enabled: false };
    expect(stripOf(mixed, false, now).automations).toBe("Automations off");
  });

  it("omits Intake for All projects and distinguishes a paused factory from automations off", () => {
    const quiet = { ...data, summary: { ...summary, automations: [] } };
    expect(stripOf(quiet, true, now)).toMatchObject({ intake: null, automations: "Automations off" });
    expect(stripOf({ ...quiet, statuses: [true, true] }, true, now).automations).toBe("Paused");
    expect(stripOf({ ...quiet, intake: { github: false, manual: false } }, false, now).intake).toBe("Intake off");
  });

  it("does not report zero when the summary is missing or failed, even if a stale summary exists", () => {
    const failed = { ...data, summaryError: "Could not read" };
    expect(headerOf(failed, now)).toMatchObject({ inFlight: null, waiting: null, status: "Running", failedAutomation: null });
    expect(stripOf(failed, false, now)).toMatchObject({ inFlight: null, shipped: null, escalations: null, automations: null });
    expect(headerOf({ ...data, summary: null, statuses: [] }, now)).toMatchObject({ inFlight: null, waiting: null, status: null, note: null });
  });

  it("reports running, mixed and paused only when the expected statuses were read", () => {
    expect(pauseSummary([false, false])).toBe("Running");
    expect(pauseSummary([true, false, true])).toBe("Paused 2 of 3");
    expect(pauseSummary([true, true])).toBe("Paused");
    expect(pauseSummary([true, null])).toBeNull();
    expect(pauseSummary([])).toBeNull();
  });
});
