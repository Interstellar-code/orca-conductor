import { describe, expect, it } from "vitest";
import type { CapacityView } from "../src/shared/board-views";
import type { FactorySummary } from "../src/shared/views";
import { headerOf, pauseSummary, projectForAll, stripOf, type BoardData } from "../src/ui/board/board-model";
import { waitingRows } from "../src/ui/board/workstreams/model";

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
const data: BoardData = { summary, capacity: null, statuses: [false], intake: { github: true, manual: true }, summaryError: null, statusError: null, settingsError: null };
const capacity = (projectId: string, used: number, max: number | null): CapacityView => ({
  projectId, inFlight: { used, max }, workstreams: [], agents: [], waiting: [],
});

it("prefers a valid pick, then the open project, then the first project in All projects", () => {
  const projects = ["api", "web", "docs"].map((projectId) => ({ projectId, name: projectId }));
  expect(projectForAll(projects, "web", "docs")).toBe("docs");
  expect(projectForAll(projects, "web", "removed")).toBe("web");
  expect(projectForAll(projects, "removed")).toBe("api");
  expect(projectForAll([], "web", "docs")).toBeNull();
});

describe("fixture-backed board projections", () => {
  it("takes waiting from the Approvals count, not Intake, and preserves real zeros", () => {
    expect(headerOf(data, now)).toMatchObject({ inFlight: "0 in flight", waiting: 3, status: "Running", note: "Updated 2 min ago", failedAutomation: "Stage hand-off" });
    expect(stripOf(data, false, now)).toMatchObject({ intake: "GitHub label · Manual", automations: "2 automations · last check 1 min ago", inFlight: "0 items", shipped: "1 item", escalations: "0 open" });
  });

  it("uses the applied capacity count even when the summary has a different count", () => {
    const limited = { ...data, capacity: capacity("web", 7, 6) };
    expect(headerOf(limited, now).inFlight).toBe("7 of 6 slots");
    expect(stripOf(limited, false, now).inFlight).toBe("7 of 6 slots");
  });

  it("sums all returned projects only when every project has an applied limit", () => {
    const web = capacity("web", 6, 6);
    const api = capacity("api", 2, 4);
    const all = { ...data, summary: { ...summary, inFlight: 9 }, capacity: [web, api, capacity("docs", 1, 2)] };
    expect(headerOf(all, now).inFlight).toBe("9 of 12 slots");
    expect(stripOf(all, true, now).inFlight).toBe("9 of 12 slots");

    for (const views of [[web, api, capacity("docs", 1, null)], []]) {
      const unavailable = { ...all, capacity: views };
      expect(headerOf(unavailable, now).inFlight).toBe("9 in flight");
      expect(stripOf(unavailable, true, now).inFlight).toBe("9 items");
    }
  });

  it("keeps the existing labels when capacity was not applied", () => {
    const notApplied = { ...data, summary: { ...summary, inFlight: 6 }, capacity: capacity("web", 7, null) };
    expect(headerOf(notApplied, now).inFlight).toBe("6 in flight");
    expect(stripOf(notApplied, false, now).inFlight).toBe("6 items");
  });

  it("projects queued waits in worker order, not hand-offs or stored item IDs", () => {
    const warm = capacity("web", 2, null);
    warm.workstreams.push({ id: "dev", name: "Development", used: 2, cap: 2 });
    const entry = {
      workstreamId: "dev", title: "Keep filters", since: summary.at,
      limit: "workstream", text: "Waiting for a free slot (2 of 2 slots)",
    } as const;
    warm.waiting.push(
      { ...entry, itemId: "W000300", label: "#92", kind: "start" },
      { ...entry, itemId: "W000200", label: "#21", kind: "handoff" },
      { ...entry, itemId: "W000100", label: "#35", kind: "start" },
    );
    expect(waitingRows(warm)).toMatchObject([
      { itemId: "W000300", label: "#92", title: "Keep filters", workstream: "Development", text: entry.text },
      { itemId: "W000100", label: "#35", title: "Keep filters", workstream: "Development", text: entry.text },
    ]);
  });

  it("uses the status hold for quiet and gives pause precedence", () => {
    const until = "2026-12-09T07:00:00.000Z";
    const quiet = { ...data, holds: [{ reason: "quiet-hours" as const, until, heldCount: 2 }] };
    const time = new Date(until).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
    expect(stripOf(quiet, false, now).automations).toBe(`Quiet until ${time}`);
    expect(headerOf(quiet, now).status).toBe("Running");
    expect(stripOf({ ...quiet, statuses: [true] }, false, now).automations).toBe("Paused");
  });

  it("does not treat a stall nudge as the last sweep check", () => {
    const automations: FactorySummary["automations"] = [...summary.automations,
      { name: "Stall watch", enabled: true, lastRunAt: "2026-12-08T17:00:00Z", nextAt: null, reason: null, detail: "1 nudge", state: "ran" }];
    expect(stripOf({ ...data, summary: { ...summary, automations } }, false, now).automations).toBe("3 automations · last check 1 min ago");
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
