import { expect, test } from "vitest";
import { defaultNotifications, digestText, notifyAction, notifyText, summaryText, whyText } from "../src/shared/notify";
import type { FactoryEvent, WorkItem } from "../src/shared/work-items";

const now = new Date(2026, 11, 16, 8);
const reset = new Date(2026, 11, 16, 9, 15).toISOString();
const item: WorkItem = {
  version: 1, id: "WI52", title: "private item title", details: "private issue body", kind: "feature",
  source: "github", sourceRef: { kind: "github", id: "52", url: null, label: null }, status: "needs",
  projectId: "p", projectName: "Project", projectPath: null, workspaceId: null, labels: [], goesTo: null, flow: null,
  visits: [], createdAt: now.toISOString(), updatedAt: now.toISOString(),
};

function event(action: string, fields: Partial<FactoryEvent> = {}): FactoryEvent {
  return {
    id: "2026-12-000001", at: now.toISOString(), kind: "conductor", action, text: "private output", meta: "",
    actor: "conductor", itemId: item.id, runId: null, projectId: "p", data: null, ...fields,
  };
}

test.each([
  [event("gate-waiting", { text: "#52 waits at Plan approval" }), "gateWaits", "#52 waits at Plan approval. Open Approvals to decide."],
  [event("escalated", { data: { code: "gate-timeout", reason: "Plan approval has waited 4 hours for approval.", brief: "private brief", body: "private body", output: "private output" } }), "escalations", "#52 escalated: Plan approval has waited 4 hours for approval. Open Approvals."],
  [event("member-swapped", { data: { from: "model-a", to: "model-b", role: "reviewer", cause: "limit", resetsAt: reset } }), "limits", "#52: model-a is out of credits. reviewer moved to model-b. The limit resets 09:15. Open Activity."],
  [event("member-swapped", { data: { from: "model-a", to: null, role: "reviewer", cause: "limit" } }), "limits", "#52: model-a is out of credits. reviewer's work went back to the lead. Open Activity."],
  [event("stage-restarted", { itemId: null, data: { from: "model-a", to: "model-b", cause: "limit" } }), "limits", "model-a is out of credits. The stage restarted on model-b. Open Activity."],
  [event("limit-wait", { data: { modelKey: "model-a", role: "reviewer", until: reset } }), "limits", "#52: model-a is out of credits. reviewer waits until 09:15 and then goes on. Open Activity."],
] as const)("formats $action with its switch and public facts only", (value, setting, body) => {
  const action = notifyAction(value)!;
  expect(action.switch).toBe(setting);
  expect(notifyText(action.kind, value, value.itemId ? item : undefined, now)).toEqual({ title: "Conductor", body });
});

test.each(["held", "limit-hit", "limit-resumed", "shipped", "constructor"])("does not notify for %s", (action) => {
  expect(notifyAction(event(action))).toBeUndefined();
});

test.each(["agent-off", "retry"])("does not describe a %s move as a limit", (cause) => {
  for (const action of ["member-swapped", "stage-restarted"]) {
    expect(notifyText("limit", event(action, { data: { cause } }), item, now)).toBeNull();
  }
});

test.each([
  ["stage-time", "Stage has been open for 4 hours.", "Ignored", "Stage has been open for 4 hours."],
  ["stalled", "The team did not answer.", "Ignored", "The team did not answer."],
  ["out-of-credits", "No fallback has credits.", "Ignored", "No fallback has credits."],
  ["agent-off", "The agent is off.", "Ignored", "The agent is off."],
  ["skill-missing", "A required skill is absent.", "Ignored", "A required skill is absent."],
  ["rework-limit", "Private task title in rework note", "The approval reached its rework limit.", "The approval reached its rework limit."],
  ["flow-problems", "Private command name", "Ignored", "The workstream could not continue."],
  ["approval-missing", "Private approval details", "Ignored", "The workstream could not continue."],
  ["no-project", undefined, "No project matched.", "No project matched."],
] as const)("uses the safe reason for %s", (code, reason, meta, why) => {
  const value = event("escalated", { meta, data: { code, ...(reason && { reason }) } });
  expect(whyText(value)).toBe(why);
  expect(notifyText("escalation", value, item, now)?.body).toBe(`#52 escalated: ${why} Open Approvals.`);
});

test("caps the reason before the tab instruction", () => {
  const body = notifyText("escalation", event("escalated", { data: { reason: "x".repeat(2000) } }), item, now)!.body;
  expect(body).toHaveLength(1000);
  expect(body).toMatch(/^#52 escalated: x+… Open Approvals\.$/);
});

test("summarises four and twenty due entries, omitting empty kinds", () => {
  const four = [{ kind: "gate" }, { kind: "gate" }, { kind: "escalation" }, { kind: "limit" }] as const;
  expect(summaryText(four)).toEqual({ title: "Conductor", body: "4 things wait for you: 2 gates, 1 escalation, 1 limit. Open Approvals." });
  expect(summaryText(Array.from({ length: 20 }, () => ({ kind: "limit" }))).body).toBe("20 things wait for you: 20 limits. Open Approvals.");
  expect(digestText({ shipped: 3, waiting: 2, escalated: 1 }).body).toBe("Daily digest: 3 shipped, 2 wait for you, 1 escalated. Open Activity.");
});

test("notification defaults enable Orca, defer at night and opt out of public comments", () => {
  expect(defaultNotifications()).toEqual({ gateWaits: true, escalations: true, limits: true, escalationIssueComment: false, duringQuietHours: "hold" });
});
