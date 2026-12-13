import { describe, expect, it } from "vitest";
import type { IntakePendingView, IntakeStatus } from "../src/shared/views";
import type { IntakeSweepResult } from "../src/shared/intake";
import { inboxSources, pendingModel, sweepEstimate, sweepMessage } from "../src/ui/panel/inbox-model";

const now = Date.parse("2026-12-10T09:00:00Z");
const status: IntakeStatus = {
  manual: { enabled: true }, github: { enabled: true, readiness: "ready", error: null }, paused: false, pausedReason: null,
  lastSweepAt: "2026-12-10T08:59:00Z", nextSweepAt: "2026-12-10T09:04:00Z", sweepMinutes: 5, sweepResult: "ran", sweepReason: null,
};
const empty: IntakePendingView = { work: false, count: 0, paused: false, pausedReason: null, blocked: [], githubError: null, manual: [], github: [] };
const sweep: IntakeSweepResult = { ran: true, skipped: null, claimed: [], routed: 0, errors: [], at: new Date(now).toISOString(), nextAt: null };

describe("Inbox model", () => {
  it("keeps manual intake, issue browsing and GitHub writes independent", () => {
    expect(inboxSources({ ...status, manual: { enabled: false } })).toMatchObject({ manual: false, browse: true, github: true });
    expect(inboxSources({ ...status, paused: true, github: { enabled: true, readiness: "failed", error: { code: "network", message: "Offline" } } }))
      .toMatchObject({ manual: true, browse: true, github: false, githubReason: "Offline" });
    expect(inboxSources({ ...status, github: { enabled: false, readiness: "unknown", error: null } })).toMatchObject({ manual: true, browse: false, github: false });
    expect(inboxSources(null)).toMatchObject({ manual: false, browse: false, github: false });
  });

  it("sorts equal dates by project-qualified identity and puts unknown ages last", () => {
    const manual = (projectId: string, title: string) => ({ projectId, projectName: projectId, source: "manual" as const,
      requestId: "I00000001", title, kind: "chore" as const, goesTo: null, issue: null, createdAt: "2026-12-10T08:59:00Z" });
    const issue = { projectId: "aaa", projectName: "AAA", source: "github" as const, title: "unknown", number: 7,
      labels: [], labeledAt: null, url: "https://github.com/acme/app/issues/7" };
    const view = { ...empty, count: 4, manual: [manual("bbb", "second"), manual("aaa", "first")], github: [issue, { ...issue, number: 8, title: "latest", labeledAt: "2026-12-10T08:59:30Z" }] };
    const { rows, badge } = pendingModel(view, [{ ...status, projectId: "aaa", projectName: "AAA" }, { ...status, projectId: "bbb", projectName: "BBB" }], { allProjects: true }, now);
    expect(rows.map(({ title }) => title)).toEqual(["latest", "first", "second", "unknown"]);
    expect(rows[3].age).toBe("Age unknown");
    expect(badge).toBe(4);
    const { projectId: _project, projectName: _label, ...untagged } = manual("", "missing");
    expect(pendingModel({ ...empty, manual: [manual("aaa", "tagged"), untagged] }, status, { allProjects: true }, now).rows.map(({ title }) => title)).toEqual(["tagged"]);
  });

  it("keeps partial rows and distinguishes unlisted work from a confirmed empty queue", () => {
    expect(pendingModel({ ...empty, work: true, count: 3 }, status, { projectId: "aaa" }, now)).toMatchObject({ badge: 3, empty: false, unlisted: "The sweep has 3 more requests not listed here." });
    expect(pendingModel(empty, status, { projectId: "aaa" }, now)).toMatchObject({ badge: null, empty: true, unlisted: null });
    const partial = { ...empty, work: true, count: 1, githubError: "GitHub offline", manual: [{
      source: "manual" as const, requestId: "I00000001", title: "Local request", kind: "feature" as const, goesTo: null, issue: null,
      createdAt: "2026-12-10T08:59:00Z",
    }] };
    expect(pendingModel(partial, status, { projectId: "aaa" }, now)).toMatchObject({ badge: null, empty: false, partial: "GitHub discovery failed: GitHub offline", rows: [{ title: "Local request" }] });
    expect(pendingModel(empty, null, { projectId: "aaa" }, now).empty).toBe(false);
  });

  it("shows advisory timing only for a known, active single project", () => {
    expect(sweepEstimate(status, false, now)).toEqual({ text: "Sweep estimate: in 4 min · every 5 min", reason: null });
    expect(sweepEstimate(status, false, now + 181_000).text).toBe("Sweep estimate: in under a minute · every 5 min");
    expect(sweepEstimate(status, false, now + 240_000).text).toBe("Sweep estimate: due · every 5 min");
    expect(sweepEstimate({ ...status, lastSweepAt: null }, false, now).text).toBe("No sweep has run yet · every 5 min");
    expect(sweepEstimate({ ...status, paused: true }, false, now)).toEqual({ text: null, reason: "The factory is paused, so the sweep waits." });
    expect(sweepEstimate({ ...status, manual: { enabled: false }, github: { ...status.github, enabled: false } }, false, now)).toEqual({ text: null, reason: "Intake is off for this project, so there is nothing to sweep." });
    expect(sweepEstimate(null, false, now)).toEqual({ text: null, reason: "Sweep timing is unavailable." });
    expect(sweepEstimate(null, true, now)).toEqual({ text: null, reason: null });
  });

  it("reports skips and both facts when the sweep makes progress and also fails", () => {
    expect(sweepMessage({ ...sweep, ran: false, skipped: "receipt-unwired" })).toMatchObject({ text: "Routing is not ready yet.", error: null });
    expect(sweepMessage({ ...sweep, ran: false, skipped: "busy" }).text).toBe("A sweep is already running. Try again in a moment.");
    expect(sweepMessage(sweep)).toMatchObject({ text: "Nothing new to sweep.", error: null });
    expect(sweepMessage({ ...sweep, claimed: [{ itemId: "one", source: "manual", title: "queued", issue: null }],
      errors: [{ source: "github", code: "network", message: "GitHub timed out" }] }))
      .toEqual({ text: "Claimed 1 request.", error: "GitHub timed out" });
  });
});
