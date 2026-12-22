import { expect, test } from "vitest";
import { activityFilterOf, activityKindsFor, dayBucket, evidenceActivity, targetOrderFor } from "../src/shared/board-activity";
import { FACTORY_EVENT_ACTIONS, type FactoryEventKind } from "../src/shared/work-items";

const jevActions = ["jev-decided", "jev-advised", "jev-below-threshold", "jev-unavailable"];

const actions = {
  conductor: {
    item: ["routed", "needs-route", "gate-waiting", "escalated", "returned-to-inbox"],
    run: ["stage-started", "stage-moved", "handed-off", "shipped", "gate-skipped", "paused", "limit-hit", "limit-cleared",
      "member-swapped", "stage-restarted", "limit-wait", "limit-resumed", "slot-wait", "quiet-started", "quiet-ended",
      "notify-failed", "ui-check-waiting", "ui-check-auto-passed", "evidence-deleted"],
    hidden: ["held", "approval-used", "approval-refused", "approval-expired", "app-started", "app-stopped", "app-failed"],
  },
  decision: { item: ["sent-to-you", "jev-undone"], run: ["decided", ...jevActions], hidden: [] },
  command: { item: [], run: ["started", "finished", "timed-out", "warned"], hidden: [] },
  automation: { item: [], run: ["sweep-ran", "handoff-fired", "archive-cleaned", "stall-nudged"], digest: ["digest-built"], hidden: [] },
  github: { item: ["labeled", "issue-closed", "close-failed"], run: ["comment-failed"], hidden: [] },
  team: { item: [], run: ["finished", "plan-approved"], hidden: ["evidence-added"] },
  you: {
    item: ["request-added", "undone", "duplicate-confirmed", "duplicate-rejected"],
    run: [
      "brief-confirmed", "gate-approved", "gate-sent-back", "retried", "taken-over", "paused", "resumed",
      "settings-changed", "reopened", "follow-up-started", "returned-to-factory", "workstream-saved",
      "workstream-renamed", "workstream-deleted", "stopped", "jev-connected", "jev-disconnected", "ui-check-passed", "ui-check-sent-back",
    ],
    hidden: ["approval-requested", "approval-granted", "approval-undone", "approval-revoked"],
  },
} satisfies Record<FactoryEventKind, Record<"item" | "run" | "hidden", string[]> & { digest?: string[] }>;

test.each(Object.keys(actions) as FactoryEventKind[])("classifies all canonical %s events", (kind) => {
  const group = actions[kind];
  const { item, run, hidden } = group;
  const digest = "digest" in group ? group.digest : [];
  expect([...item, ...run, ...digest, ...hidden].sort()).toEqual([...FACTORY_EVENT_ACTIONS[kind]].sort());
  const filter = kind === "decision" ? "conductor" : kind;
  const actor = kind === "you" ? "user" : kind === "github" ? "github" : "conductor";
  for (const [order, visible] of [["item", item], ["run", run], ["digest", digest]] as const) {
    for (const action of visible) {
      const event = { kind, action, actor };
      expect(activityFilterOf(event), action).toBe(filter);
      expect(targetOrderFor(event), action).toBe(order);
    }
  }
  for (const action of hidden) expect(activityFilterOf({ kind, action, actor: "conductor" }), action).toBeNull();
});

test("keeps owner connection transitions in You and All", () => {
  for (const action of ["jev-connected", "jev-disconnected"]) {
    expect(activityFilterOf({ kind: "you", action, actor: "user" })).toBe("you");
    expect(activityKindsFor("all")).toContain("you");
    expect(activityKindsFor("you")).toEqual(["you"]);
    expect(activityFilterOf({ kind: "you", action, actor: "jev" })).toBeNull();
  }
});

test("classifies the owner's Jev Undo audit as an item-first decision", () => {
  const event = { kind: "decision", action: "jev-undone", actor: "user" } as const;
  expect(activityFilterOf(event)).toBe("decision");
  expect(targetOrderFor(event)).toBe("item");
});

test("keeps legacy actions visible and shows only canonical Jev decisions", () => {
  expect(activityFilterOf({ kind: "team", action: "constructor", actor: "builder" })).toBe("team");
  expect(targetOrderFor({ kind: "team", action: "constructor" })).toBe("run");
  expect(targetOrderFor({ kind: "team", action: "routed" })).toBe("run");
  expect(activityFilterOf({ kind: "decision", action: "decided", actor: "jev" })).toBeNull();
  expect(activityKindsFor("decision")).toEqual(["decision"]);
  for (const action of jevActions) {
    expect(activityFilterOf({ kind: "decision", action, actor: "jev" })).toBe("decision");
  }
  for (const action of ["ui-check-passed", "ui-check-sent-back"]) {
    expect(activityFilterOf({ kind: "you", action, actor: "jev" })).toBeNull();
    expect(activityFilterOf({ kind: "you", action, actor: "user" })).toBe("you");
  }
});

test("does not invent a zero for historical passes with an unknown count", () => {
  const pass = { id: "1", at: "", kind: "you", action: "ui-check-passed", actor: "user", itemId: null,
    runId: "R00000001", projectId: "p", meta: "", text: "", data: null } as const;
  expect(evidenceActivity(pass, null)?.text).toBe("UI check passed");
  expect(evidenceActivity({ ...pass, data: { screenshotCount: 0 } }, null)?.text).toBe("UI check passed · 0 screenshots");
  expect(evidenceActivity({ ...pass, kind: "command" }, null)).toBeUndefined();
});

test("queries engine decision rows under Conductor and keeps the remaining filters separate", () => {
  for (const actor of ["rule", "you"]) {
    expect(activityFilterOf({ kind: "decision", action: "decided", actor })).toBe("conductor");
  }
  expect(activityKindsFor("conductor")).toEqual(["conductor", "decision"]);
  expect(activityKindsFor("github")).toEqual(["github"]);
  expect(activityKindsFor("all")).toEqual(["conductor", "decision", "command", "automation", "github", "team", "you"]);
});

test("groups at local midnight and not by elapsed time", () => {
  const now = new Date(2026, 11, 14, 0, 5).getTime();
  expect(dayBucket(new Date(2026, 11, 14).toISOString(), now)).toBe("today");
  expect(dayBucket(new Date(2026, 11, 13, 23, 59).toISOString(), now)).toBe("earlier");
  expect(dayBucket(new Date(2025, 11, 14).toISOString(), now)).toBe("earlier");
});
