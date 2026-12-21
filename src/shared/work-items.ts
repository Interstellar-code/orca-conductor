// Work items and factory events: the shapes the worker, the CLI and the later board share, and the pure helpers
// that read them. Nothing here touches a file, Orca or the clock.

import { z } from "zod";
import { isWorkItemId } from "./factory-ids";
import { normalizeItemFlow, type ItemFlow } from "./item-flow";

export type WorkItemKind = "feature" | "bug" | "chore";
export type WorkItemSource = "manual" | "github" | "dart";
export type WorkItemStatus = "open" | "working" | "waiting" | "needs" | "escalated" | "shipped" | "ended";

export const WORK_ITEM_KINDS: readonly WorkItemKind[] = ["feature", "bug", "chore"];
export const WORK_ITEM_SOURCES: readonly WorkItemSource[] = ["manual", "github", "dart"];
export const WORK_ITEM_STATUSES: readonly WorkItemStatus[] = ["open", "working", "waiting", "needs", "escalated", "shipped", "ended"];

/** The event kinds the design shows: `Conductor`, `Decision`, `Command`, `Automation`, `GitHub`, `Team`, `You`. */
export type FactoryEventKind = "conductor" | "decision" | "command" | "automation" | "github" | "team" | "you";

export const FACTORY_EVENT_KINDS: readonly FactoryEventKind[] = ["conductor", "decision", "command", "automation", "github", "team", "you"];

export const EVIDENCE_EVENTS = {
  team: ["evidence-added"],
  conductor: ["app-started", "app-stopped", "app-failed", "ui-check-waiting", "ui-check-auto-passed", "evidence-deleted"],
  you: ["ui-check-passed", "ui-check-sent-back"],
} as const;

export const FACTORY_EVENT_ACTIONS = {
  conductor: [
    "routed", "needs-route", "stage-started", "stage-moved", "handed-off", "shipped",
    "gate-waiting", "gate-skipped", "escalated", "held", "returned-to-inbox",
    "approval-used", "approval-refused", "approval-expired", "paused",
    "limit-hit", "limit-cleared",
    "member-swapped", "stage-restarted", "limit-wait", "limit-resumed", "slot-wait", "quiet-started", "quiet-ended",
    "notify-failed",
    ...EVIDENCE_EVENTS.conductor,
  ],
  decision: ["decided", "sent-to-you", "jev-decided", "jev-advised", "jev-below-threshold", "jev-unavailable", "jev-undone"],
  command: ["started", "finished", "timed-out", "warned"],
  automation: ["sweep-ran", "handoff-fired", "archive-cleaned", "stall-nudged", "digest-built"],
  github: ["labeled", "comment-failed", "issue-closed", "close-failed"],
  team: ["finished", "plan-approved", ...EVIDENCE_EVENTS.team],
  you: [
    "request-added", "brief-confirmed", "gate-approved", "gate-sent-back", "retried", "taken-over",
    "undone", "paused", "resumed", "settings-changed", "approval-requested", "approval-granted",
    "approval-undone", "approval-revoked", "reopened", "follow-up-started", "returned-to-factory",
    "workstream-saved", "workstream-renamed", "workstream-deleted", "stopped", "jev-connected", "jev-disconnected",
    "duplicate-confirmed", "duplicate-rejected",
    ...EVIDENCE_EVENTS.you,
  ],
} as const satisfies Record<FactoryEventKind, readonly string[]>;

export type FactoryEventAction<K extends FactoryEventKind = FactoryEventKind> = (typeof FACTORY_EVENT_ACTIONS)[K][number];

const eventDataSchema = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).nullable().default(null);
export type FactoryEventData = NonNullable<z.output<typeof eventDataSchema>>;

export type LimitEventData = {
  "member-swapped": {
    role: string; from: string; to: string | null; cause: "limit" | "agent-off" | "retry";
    source: "screen" | "conversation" | "start-failure" | "agent-off" | "retry";
    resetsAt: string | null; taskIds: string; fromAgentId: string; toAgentId: string | null;
    strategy: "replace" | "lead-reassign"; chain: "project" | "role" | null; decisionId?: string;
  };
  "stage-restarted": { blockId: string; from: string; to: string; cause: "limit" | "agent-off" | "retry" };
  "limit-wait": { role: string; modelKey: string; until: string };
  "limit-resumed": { role: string; modelKey: string };
};

const projectIdSchema = z.string().nullable().default(null);
const workItemRoutingSchema = z.object({
  projectId: projectIdSchema,
  workspaceId: z.string().nullable().default(null),
  labels: z.array(z.string()).default(() => []),
  goesTo: z.strictObject({ workstream: z.string().regex(/^[^/]+$/), block: z.string().regex(/^[^/]+$/).nullable() }).nullable().default(null),
});

type WorkItemRouting = z.output<typeof workItemRoutingSchema> & { flow: ItemFlow | null };

/** An event's id: the month it belongs to and its physical slot, padded to at least six digits. */
export const EVENT_ID = /^\d{4}-\d{2}-\d{6,}$/;

export const REOPEN_RUN_ID = /^R[0-9A-F]{8}$/;
/** Longest reopen note kept, in code points. */
export const REOPEN_NOTE_MAX = 400;
/** Reopen notes kept per item: the newest ones. */
export const REOPEN_NOTES_MAX = 10;

export interface WorkItemReopenNote {
  runId: string;
  at: string;
  note: string;
  /** The reopen request that wrote this entry; a retry with the same id and run is answered without reopening again. */
  operationId?: string;
}

/** The note cut to REOPEN_NOTE_MAX code points, so a surrogate pair is never split. */
export function trimReopenNote(note: string): string {
  const points = Array.from(note);
  return points.length > REOPEN_NOTE_MAX ? points.slice(0, REOPEN_NOTE_MAX).join("") : note;
}

/** The well-formed reopen notes, newest REOPEN_NOTES_MAX kept; a malformed entry is dropped, not the item. */
export function normalizeReopenNotes(value: unknown): WorkItemReopenNote[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const notes: WorkItemReopenNote[] = [];
  for (const entry of value) {
    if (!isPlainObject(entry) || typeof entry.runId !== "string" || !REOPEN_RUN_ID.test(entry.runId) || !isTimestamp(entry.at)
      || typeof entry.note !== "string" || Array.from(entry.note).length > REOPEN_NOTE_MAX) continue;
    if (entry.operationId !== undefined && (typeof entry.operationId !== "string" || !entry.operationId.trim())) continue;
    notes.push({ runId: entry.runId, at: entry.at as string, note: entry.note, ...(entry.operationId !== undefined && { operationId: entry.operationId }) });
  }
  return notes.length ? notes.slice(-REOPEN_NOTES_MAX) : undefined;
}

export interface WorkItemSourceRef {
  kind: WorkItemSource;
  /** The source's own id: a GitHub issue number, a Dart task id. */
  id: string;
  url: string | null;
  label: string | null;
}

/** One stage the item was in. `leftAt` is null while the item is still there. */
export interface WorkItemVisit {
  workstream: string;
  /** Stable block id, not its display title. */
  stage: string;
  at: string;
  leftAt: string | null;
  /** The run that served this stage, when one did. */
  runId: string | null;
  note: string;
  /** Link id that led to this visit, when known. */
  via?: string | null;
}

/** The ordinal is the zero-based slot in the item's append-only visit history. */
export interface WorkItemVisitIdentity {
  itemId: string;
  ordinal: number;
}

const decisionFields = z.object({
  route: z.strictObject({
    source: z.enum(["rule", "owner", "jev", "fallback"]), score: z.number().min(0).max(1).nullable(),
    decisionId: z.string().optional(),
    jev: z.strictObject({ answer: z.string(), score: z.number().min(0).max(1), threshold: z.number().min(0).max(1) }).nullable(),
  }).optional(),
  duplicate: z.strictObject({
    candidates: z.array(z.string().min(1)).max(5), decisionId: z.string().min(1),
    review: z.strictObject({
      operationId: z.string().min(1), expectedRevision: z.int().nonnegative(), ofRef: z.string().optional(),
      answer: z.enum(["duplicate", "not-a-duplicate"]), phase: z.enum(["reserved", "failed", "closed", "released"]),
    }).optional(),
  }).optional(),
});

export interface WorkItem extends WorkItemRouting {
  route?: z.output<typeof decisionFields>["route"];
  duplicate?: z.output<typeof decisionFields>["duplicate"];
  version: 1;
  id: string;
  title: string;
  details: string;
  kind: WorkItemKind;
  source: WorkItemSource;
  sourceRef: WorkItemSourceRef | null;
  status: WorkItemStatus;
  /** The checkout the item belongs to. */
  projectPath: string | null;
  projectName: string | null;
  visits: WorkItemVisit[];
  /** Context carried into the Inbox when an archived run is reopened. */
  reopenNotes?: WorkItemReopenNote[];
  createdAt: string;
  /** Item worktree retained even when the item returns to the Inbox. */
  workspacePath?: string | null;
  updatedAt: string;
}

export interface FactoryEvent {
  /** "<yyyy-mm>-<seq>", the paging cursor. */
  id: string;
  at: string;
  kind: FactoryEventKind;
  /** Short slug: "routed", "stage-started", "gate-approved". */
  action: string;
  text: string;
  /** The design's second line under the event text. */
  meta: string;
  itemId: string | null;
  runId: string | null;
  projectId: string | null;
  data: FactoryEventData | null;
  /** Who did it: "conductor", "user", a role name, "automation". */
  actor: string;
}

/** What a caller gives the item store to make an item. */
export interface CreateWorkItemInput extends Partial<WorkItemRouting> {
  title: string;
  details?: string;
  kind: WorkItemKind;
  source: WorkItemSource;
  sourceRef?: WorkItemSourceRef | null;
  projectPath?: string | null;
  projectName?: string | null;
}

/** What a caller gives the item store to move an item to a stage. */
export interface SetWorkItemStageInput {
  workstream: string;
  stage: string;
  runId?: string | null;
  note?: string;
  status?: WorkItemStatus;
  via?: string | null;
}

/** What a caller gives the event log to append a line. The writer supplies `id` and `at`. */
export interface AppendFactoryEventInput {
  kind: FactoryEventKind;
  /** Short slug, required and non-empty: "routed", "stage-started", "gate-approved". */
  action: string;
  /** Required and non-empty. */
  text: string;
  /** Optional, default "". May be empty. */
  meta?: string;
  /** Optional, default null. */
  itemId?: string | null;
  /** Optional, default null. */
  runId?: string | null;
  projectId?: string | null;
  data?: FactoryEventData | null;
  /** Required and non-empty: "conductor", "user", a role name, "automation". */
  actor: string;
}

/** A create input with every default filled in. */
export interface CreateWorkItemFields extends WorkItemRouting {
  title: string;
  details: string;
  kind: WorkItemKind;
  source: WorkItemSource;
  sourceRef: WorkItemSourceRef | null;
  projectPath: string | null;
  projectName: string | null;
}

/** A stage input with every default filled in. */
export interface SetWorkItemStageFields {
  workstream: string;
  stage: string;
  runId: string | null;
  note: string;
  status: WorkItemStatus;
  via?: string | null;
}

/** An append input with every default filled in. */
export interface AppendFactoryEventFields {
  kind: FactoryEventKind;
  action: string;
  text: string;
  meta: string;
  itemId: string | null;
  runId: string | null;
  projectId: string | null;
  data: FactoryEventData | null;
  actor: string;
}

/** Either the fields to write, or the message that names the field the caller got wrong. */
export type InputResult<T> = { ok: true; value: T } | { ok: false; error: string };

// ----- The timestamp grammar: `YYYY-MM-DDTHH:MM:SS`, optional fractional seconds, and a mandatory offset.
const TIMESTAMP_WITH_OFFSET = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/**
 * The instant a timestamp names, in milliseconds since the epoch, or null when it is not one. The date must be a
 * real calendar date, and the written year and the year of the resolved UTC instant must both be from 1970 to 9999.
 */
export function timestampOf(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = TIMESTAMP_WITH_OFFSET.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const ms = match[7] ? Number(match[7].slice(0, 3).padEnd(3, "0")) : 0;
  if (year < 1970 || year > 9999) return null;
  if (month < 1 || month > 12) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  let offsetMinutes = 0;
  if (match[8] !== "Z") {
    const sign = match[8].startsWith("-") ? -1 : 1;
    const offsetHour = Number(match[8].slice(1, 3));
    const offsetMinute = Number(match[8].slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) return null;
    offsetMinutes = sign * (offsetHour * 60 + offsetMinute);
  }
  const instant = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMinutes * 60_000;
  const utcYear = new Date(instant).getUTCFullYear();
  if (utcYear < 1970 || utcYear > 9999) return null;
  return instant;
}
/**
 * Orders two accepted timestamps by the instant they name, keeping the digits past the millisecond that
 * `timestampOf` drops, so `.1234Z` sorts before `.1239Z` instead of tying. Negative when `a` is earlier.
 */
export function compareTimestamps(a: string, b: string): number {
  const key = (value: string): [number, number] => {
    const instant = timestampOf(value);
    if (instant === null) throw new Error(`Invalid timestamp: ${value}`);
    const fraction = TIMESTAMP_WITH_OFFSET.exec(value)![7] ?? "";
    return [instant, Number(fraction.slice(3).padEnd(6, "0"))];
  };
  const [aInstant, aRest] = key(a);
  const [bInstant, bRest] = key(b);
  return aInstant - bInstant || aRest - bRest;
}

/** Whether a value is a timestamp this plugin accepts. */
export function isTimestamp(value: unknown): boolean {
  return timestampOf(value) !== null;
}

/** The month file's name for a timestamp: the UTC `yyyy-mm` it falls in. */
export function eventFileName(at: string): string {
  const instant = timestampOf(at);
  if (instant === null) throw new Error(`Invalid timestamp: ${at}`);
  const date = new Date(instant);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** The last visit the item is still in, or null when every visit is closed or there are none. */
export function currentVisit(item: WorkItem): WorkItemVisit | null {
  for (let index = item.visits.length - 1; index >= 0; index -= 1) {
    const visit = item.visits[index];
    if (visit.leftAt === null) return visit;
  }
  return null;
}

/** How the board labels an item: `#51` for a GitHub reference, the plugin's own id otherwise. */
export function itemLabel(item: WorkItem): string {
  const reference = item.sourceRef;
  return reference && reference.kind === "github" ? `#${reference.id}` : item.id;
}

/** An item id such as `W3F2A90C1`; `random` returns 0..1. Uniqueness is checked against the files on disk. */
export function newWorkItemId(random: () => number = Math.random): string {
  return `W${Math.floor(random() * 0x100000000).toString(16).padStart(8, "0").toUpperCase()}`;
}

function isKind(value: unknown): value is WorkItemKind {
  return typeof value === "string" && (WORK_ITEM_KINDS as readonly string[]).includes(value);
}

function isSource(value: unknown): value is WorkItemSource {
  return typeof value === "string" && (WORK_ITEM_SOURCES as readonly string[]).includes(value);
}

function isStatus(value: unknown): value is WorkItemStatus {
  return typeof value === "string" && (WORK_ITEM_STATUSES as readonly string[]).includes(value);
}

function isEventKind(value: unknown): value is FactoryEventKind {
  return typeof value === "string" && (FACTORY_EVENT_KINDS as readonly string[]).includes(value);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The source reference of an item, filled in; undefined when the value is malformed. */
function normalizeSourceRef(value: unknown): WorkItemSourceRef | null | undefined {
  if (value === undefined || value === null) return null;
  if (!isPlainObject(value)) return undefined;
  if (!isSource(value.kind)) return undefined;
  if (typeof value.id !== "string" || value.id.trim() === "") return undefined;
  if (value.url !== undefined && value.url !== null && typeof value.url !== "string") return undefined;
  if (value.label !== undefined && value.label !== null && typeof value.label !== "string") return undefined;
  return { ...value, kind: value.kind, id: value.id, url: value.url ?? null, label: value.label ?? null } as WorkItemSourceRef;
}

/** The stage visits of an item, filled in; null when one of them is malformed. */
function normalizeVisits(value: unknown): WorkItemVisit[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const visits: WorkItemVisit[] = [];
  for (const entry of value) {
    if (!isPlainObject(entry)) return null;
    if (typeof entry.workstream !== "string") return null;
    if (typeof entry.stage !== "string" || entry.stage.trim() === "") return null;
    if (!isTimestamp(entry.at)) return null;
    if (entry.leftAt !== undefined && entry.leftAt !== null && typeof entry.leftAt !== "string") return null;
    if (entry.runId !== undefined && entry.runId !== null && typeof entry.runId !== "string") return null;
    if (entry.note !== undefined && typeof entry.note !== "string") return null;
    if (entry.via != null && typeof entry.via !== "string") return null;
    visits.push({
      ...entry,
      workstream: entry.workstream,
      stage: entry.stage,
      at: entry.at as string,
      leftAt: (entry.leftAt as string | null | undefined) ?? null,
      runId: (entry.runId as string | null | undefined) ?? null,
      note: typeof entry.note === "string" ? entry.note : "",
    } as WorkItemVisit);
  }
  return visits;
}

function normalizeWorkItemRouting(value: unknown, flowValue: unknown): InputResult<WorkItemRouting> {
  const routing = workItemRoutingSchema.safeParse(value);
  if (!routing.success) return { ok: false, error: `${routing.error.issues[0].path.join(".")} is invalid.` };
  try {
    const flow = normalizeItemFlow(flowValue);
    return { ok: true, value: { ...routing.data, flow } };
  } catch (error) {
    if (!(error instanceof z.ZodError)) throw error;
    return { ok: false, error: `Invalid flow: ${error.issues[0].path.join(".") || error.issues[0].message}.` };
  }
}

/**
 * An item as read from disk: null when a field is missing or malformed, and the optional fields filled in otherwise.
 * Unknown keys are kept, like `normalizeRun` does.
 */
export function normalizeWorkItem(value: unknown): WorkItem | null {
  if (!isPlainObject(value)) return null;
  if (value.version !== 1) return null;
  if (!isWorkItemId(value.id)) return null;
  if (!decisionFields.safeParse(value).success) return null;
  if (typeof value.title !== "string" || value.title.trim() === "") return null;
  if (!isKind(value.kind)) return null;
  if (!isSource(value.source)) return null;
  if (!isStatus(value.status)) return null;
  if (value.details !== undefined && typeof value.details !== "string") return null;
  if (value.projectPath !== undefined && value.projectPath !== null && typeof value.projectPath !== "string") return null;
  if (value.projectName !== undefined && value.projectName !== null && typeof value.projectName !== "string") return null;
  if (value.workspacePath !== undefined && value.workspacePath !== null && typeof value.workspacePath !== "string") return null;
  if (!isTimestamp(value.createdAt) || !isTimestamp(value.updatedAt)) return null;
  const sourceRef = normalizeSourceRef(value.sourceRef);
  if (sourceRef === undefined) return null;
  const visits = normalizeVisits(value.visits);
  if (visits === null) return null;
  const routing = normalizeWorkItemRouting(value, value.flow);
  if (!routing.ok) return null;
  const item = {
    ...value,
    version: 1,
    id: value.id,
    title: value.title,
    details: typeof value.details === "string" ? value.details : "",
    kind: value.kind,
    source: value.source,
    sourceRef,
    status: value.status,
    projectPath: value.projectPath ?? null,
    projectName: value.projectName ?? null,
    ...routing.value,
    visits,
    createdAt: value.createdAt as string,
    updatedAt: value.updatedAt as string,
  } as unknown as WorkItem;
  const reopenNotes = normalizeReopenNotes(value.reopenNotes);
  if (reopenNotes) item.reopenNotes = reopenNotes;
  else delete item.reopenNotes;
  return item;
}

/** One JSON Lines record of the event log, or null when it is not a complete valid event. */
export function parseEventLine(line: string): FactoryEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  if (typeof parsed.id !== "string" || !EVENT_ID.test(parsed.id)) return null;
  if (!isTimestamp(parsed.at)) return null;
  if (!isEventKind(parsed.kind)) return null;
  if (typeof parsed.action !== "string" || parsed.action.trim() === "") return null;
  if (typeof parsed.text !== "string" || parsed.text.trim() === "") return null;
  if (parsed.meta !== undefined && typeof parsed.meta !== "string") return null;
  if (parsed.itemId !== undefined && parsed.itemId !== null && typeof parsed.itemId !== "string") return null;
  if (parsed.runId !== undefined && parsed.runId !== null && typeof parsed.runId !== "string") return null;
  if (typeof parsed.actor !== "string" || parsed.actor.trim() === "") return null;
  const projectId = projectIdSchema.safeParse(parsed.projectId);
  const data = eventDataSchema.safeParse(parsed.data);
  if (!projectId.success || !data.success) return null;
  return {
    ...parsed,
    id: parsed.id,
    at: parsed.at as string,
    kind: parsed.kind,
    action: parsed.action,
    text: parsed.text,
    meta: typeof parsed.meta === "string" ? parsed.meta : "",
    itemId: (parsed.itemId as string | null | undefined) ?? null,
    runId: (parsed.runId as string | null | undefined) ?? null,
    projectId: projectId.data,
    data: data.data,
    actor: parsed.actor,
  } as unknown as FactoryEvent;
}

/** A create input with its defaults filled in, or the message that names the field the caller got wrong. */
export function normalizeCreateInput(input: CreateWorkItemInput): InputResult<CreateWorkItemFields> {
  if (typeof input?.title !== "string" || input.title.trim() === "") return { ok: false, error: "title must not be blank." };
  if (input.details !== undefined && typeof input.details !== "string") return { ok: false, error: "details must be a string." };
  if (!isKind(input.kind)) return { ok: false, error: `kind must be one of ${WORK_ITEM_KINDS.join(", ")}.` };
  if (!isSource(input.source)) return { ok: false, error: `source must be one of ${WORK_ITEM_SOURCES.join(", ")}.` };
  const sourceRef = normalizeSourceRef(input.sourceRef);
  if (sourceRef === undefined) return { ok: false, error: "sourceRef must be null or an object with a kind, an id and optional url and label." };
  if (input.projectPath !== undefined && input.projectPath !== null && typeof input.projectPath !== "string") return { ok: false, error: "projectPath must be a string or null." };
  if (input.projectName !== undefined && input.projectName !== null && typeof input.projectName !== "string") return { ok: false, error: "projectName must be a string or null." };
  const routing = normalizeWorkItemRouting(input, input.flow);
  if (!routing.ok) return routing;
  return {
    ok: true,
    value: {
      title: input.title,
      details: input.details ?? "",
      kind: input.kind,
      source: input.source,
      sourceRef,
      projectPath: input.projectPath ?? null,
      projectName: input.projectName ?? null,
      ...routing.value,
    },
  };
}

/** A stage input with its defaults filled in, or the message that names the field the caller got wrong. */
export function normalizeStageInput(input: SetWorkItemStageInput): InputResult<SetWorkItemStageFields> {
  if (typeof input?.workstream !== "string") return { ok: false, error: "workstream must be a string." };
  if (typeof input.stage !== "string" || input.stage.trim() === "") return { ok: false, error: "stage must not be blank." };
  if (input.runId !== undefined && input.runId !== null && typeof input.runId !== "string") return { ok: false, error: "runId must be a string or null." };
  if (input.note !== undefined && typeof input.note !== "string") return { ok: false, error: "note must be a string." };
  if (input.status !== undefined && !isStatus(input.status)) return { ok: false, error: `status must be one of ${WORK_ITEM_STATUSES.join(", ")}.` };
  if (input.via != null && typeof input.via !== "string") return { ok: false, error: "via must be a string or null." };
  return {
    ok: true,
    value: {
      workstream: input.workstream,
      stage: input.stage,
      runId: input.runId ?? null,
      note: input.note ?? "",
      status: input.status ?? "working",
      ...(input.via === undefined ? {} : { via: input.via }),
    },
  };
}

/** An append input with its defaults filled in, or the message that names the field the caller got wrong. */
export function normalizeEventInput(input: AppendFactoryEventInput): InputResult<AppendFactoryEventFields> {
  if (!isEventKind(input?.kind)) return { ok: false, error: `kind must be one of ${FACTORY_EVENT_KINDS.join(", ")}.` };
  if (typeof input.action !== "string" || input.action.trim() === "") return { ok: false, error: "action must not be blank." };
  if (typeof input.text !== "string" || input.text.trim() === "") return { ok: false, error: "text must not be blank." };
  if (input.meta !== undefined && typeof input.meta !== "string") return { ok: false, error: "meta must be a string." };
  if (input.itemId !== undefined && input.itemId !== null && typeof input.itemId !== "string") return { ok: false, error: "itemId must be a string or null." };
  if (input.runId !== undefined && input.runId !== null && typeof input.runId !== "string") return { ok: false, error: "runId must be a string or null." };
  if (typeof input.actor !== "string" || input.actor.trim() === "") return { ok: false, error: "actor must not be blank." };
  const projectId = projectIdSchema.safeParse(input.projectId);
  if (!projectId.success) return { ok: false, error: "projectId must be a string or null." };
  const data = eventDataSchema.safeParse(input.data);
  if (!data.success) return { ok: false, error: "data must be an object with scalar values or null." };
  return {
    ok: true,
    value: {
      kind: input.kind,
      action: input.action,
      text: input.text,
      meta: input.meta ?? "",
      itemId: input.itemId ?? null,
      runId: input.runId ?? null,
      projectId: projectId.data,
      data: data.data,
      actor: input.actor,
    },
  };
}
