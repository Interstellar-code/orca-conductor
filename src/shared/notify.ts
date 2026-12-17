import { defaultFactorySettings, type FactorySettings } from "./factory-settings";
import type { DigestCounts } from "./views";
import { itemLabel, type FactoryEvent, type WorkItem } from "./work-items";

type EventNotifyKind = "gate" | "escalation" | "limit";
export type NotifyKind = EventNotifyKind | "summary" | "digest";

export const NOTIFY_ACTIONS = {
  "gate-waiting": { kind: "gate", switch: "gateWaits" },
  escalated: { kind: "escalation", switch: "escalations" },
  "member-swapped": { kind: "limit", switch: "limits" },
  "stage-restarted": { kind: "limit", switch: "limits" },
  "limit-wait": { kind: "limit", switch: "limits" },
} as const;

export function notifyAction(event: Pick<FactoryEvent, "kind" | "action">): (typeof NOTIFY_ACTIONS)[keyof typeof NOTIFY_ACTIONS] | undefined {
  if (event.kind !== "conductor" || !Object.hasOwn(NOTIFY_ACTIONS, event.action)) return undefined;
  return NOTIFY_ACTIONS[event.action as keyof typeof NOTIFY_ACTIONS];
}

export function defaultNotifications(): FactorySettings["notifications"] {
  return defaultFactorySettings().notifications;
}

interface Notice {
  title: string;
  body: string;
}

export interface OutboxEntry extends Notice {
  id: string;
  projectId: string | null;
  projectIds?: string[];
  itemId?: string;
  awaitingAt?: string;
  kind: NotifyKind;
  createdAt: number;
  due: number;
  state: "pending" | "delivered";
  tries: number;
  deliveredAt?: number;
  error?: string;
}

export function whyText(event: Pick<FactoryEvent, "data" | "meta">): string {
  switch (event.data?.code) {
    case "rework-limit": return event.meta;
    case "flow-problems":
    case "approval-missing": return "The workstream could not continue.";
    default: return typeof event.data?.reason === "string" && event.data.reason ? event.data.reason : event.meta;
  }
}

/** The why text for a public issue comment: a failed launch's reason can hold raw Orca error text, such as a local path. */
export function publicWhyText(event: Pick<FactoryEvent, "data" | "meta">): string {
  switch (event.data?.code) {
    case "lead-never-started": return "The stage's lead agent did not start.";
    case "out-of-credits": return "The stage could not continue on another agent or model.";
    default: return whyText(event);
  }
}

function notice(message: string, instruction: string): Notice {
  const max = 1000 - instruction.length;
  const sentence = /[.!?…]$/.test(message) ? message : `${message}.`;
  // Preserve the tab instruction even when the reason must be shortened.
  const trimmed = sentence.length > max ? sentence.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" : sentence;
  return { title: "Conductor", body: trimmed + instruction };
}

const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function localTime(value: unknown): string | null {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? clock.format(ms) : null;
}

export function notifyText(kind: EventNotifyKind, event: FactoryEvent, item: WorkItem | undefined, _now: Date): Notice | null {
  if (kind === "gate") return notice(event.text, " Open Approvals to decide.");
  const label = item ? itemLabel(item) : event.itemId;
  if (kind === "escalation") {
    return notice(`${label ? `${label} escalated` : "Escalated"}: ${whyText(event)}`, " Open Approvals.");
  }
  const data = event.data;
  if (!data || (event.action !== "limit-wait" && data.cause !== "limit")) return null;
  let message: string;
  switch (event.action) {
    case "member-swapped": {
      message = `${data.from} is out of credits. ${data.role}${data.to ? ` moved to ${data.to}.` : "'s work went back to the lead."}`;
      const resets = data.to && localTime(data.resetsAt);
      if (resets) message += ` The limit resets ${resets}.`;
      break;
    }
    case "stage-restarted":
      message = `${data.from} is out of credits. The stage restarted on ${data.to}.`;
      break;
    case "limit-wait": {
      const until = localTime(data.until);
      if (!until) return null;
      message = `${data.modelKey} is out of credits. ${data.role} waits until ${until} and then goes on.`;
      break;
    }
    default: return null;
  }
  return notice(label ? `${label}: ${message}` : message, " Open Activity.");
}

export function summaryText(entries: readonly { kind: EventNotifyKind }[]): Notice {
  const counts = { gate: 0, escalation: 0, limit: 0 };
  for (const { kind } of entries) counts[kind]++;
  const parts: string[] = [];
  for (const kind of ["gate", "escalation", "limit"] as const) {
    const count = counts[kind];
    if (count) parts.push(`${count} ${kind}${count === 1 ? "" : "s"}`);
  }
  return notice(`${entries.length} things wait for you: ${parts.join(", ")}`, " Open Approvals.");
}

export function digestText({ shipped, waiting, escalated }: DigestCounts): Notice {
  return notice(`Daily digest: ${shipped} shipped, ${waiting} wait for you, ${escalated} escalated`, " Open Activity.");
}
