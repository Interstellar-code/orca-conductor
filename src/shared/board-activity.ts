import { FACTORY_EVENT_KINDS, type FactoryEvent, type FactoryEventKind } from "./work-items";

export const ACTIVITY_FILTERS = ["all", "conductor", "command", "automation", "github", "team", "you"] as const;
export type ActivityFilter = (typeof ACTIVITY_FILTERS)[number];

export const HIDDEN_ACTIVITY_ACTIONS = {
  "approval-requested": true, "approval-granted": true, "approval-undone": true, "approval-revoked": true,
  "approval-used": true, "approval-refused": true, "approval-expired": true, held: true,
  "app-started": true, "app-stopped": true, "app-failed": true, "evidence-added": true,
} as const;

const itemFirst: Partial<Record<FactoryEventKind, readonly string[]>> = {
  conductor: ["routed", "needs-route", "returned-to-inbox", "gate-waiting", "escalated"],
  decision: ["sent-to-you", "jev-undone"],
  github: ["labeled", "issue-closed", "close-failed"],
  you: ["request-added", "undone", "duplicate-confirmed", "duplicate-rejected"],
};

export function activityFilterOf(event: Pick<FactoryEvent, "kind" | "action" | "actor">): Exclude<ActivityFilter, "all"> | null {
  if (event.actor === "jev" || Object.hasOwn(HIDDEN_ACTIVITY_ACTIONS, event.action)) return null;
  return event.kind === "decision" ? "conductor" : event.kind;
}

export function activityKindsFor(filter: ActivityFilter): FactoryEventKind[] {
  if (filter === "all") return [...FACTORY_EVENT_KINDS];
  return filter === "conductor" ? ["conductor", "decision"] : [filter];
}

export function targetOrderFor(event: Pick<FactoryEvent, "kind" | "action">): "run" | "item" | "digest" {
  if (event.kind === "automation" && event.action === "digest-built") return "digest";
  return itemFirst[event.kind]?.includes(event.action) ? "item" : "run";
}

export function evidenceActivity(event: FactoryEvent, label: string | null, role?: string | null) {
  const subject = label ?? event.itemId ?? event.runId;
  const meta = subject ? `${subject} · UI check` : "UI check";
  if (event.kind === "you" && event.actor === "user") {
    if (event.action === "ui-check-sent-back") return { text: `UI check sent back${role ? ` to ${role}` : ""}`, meta };
    if (event.action === "ui-check-passed") {
      const count = event.data?.screenshotCount;
      const known = typeof count === "number" && Number.isSafeInteger(count) && count >= 0;
      return { text: known ? `UI check passed · ${count} screenshot${count === 1 ? "" : "s"}` : "UI check passed", meta };
    }
  }
  if (event.kind !== "conductor") return;
  if (event.action === "ui-check-waiting") return { text: "UI check waits for you", meta };
  if (event.action === "ui-check-auto-passed") return { text: "UI check passed by exit code", meta };
  if (event.action === "evidence-deleted") return { text: subject ? `Screenshots deleted for ${subject}` : "Screenshots deleted", meta };
}

export function dayBucket(at: string, now: number): "today" | "earlier" {
  const date = new Date(at);
  const today = new Date(now);
  return date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()
    ? "today"
    : "earlier";
}
