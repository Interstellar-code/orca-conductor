import { z } from "zod";
import { blockIdSchema, workstreamIdSchema } from "./factory-settings";
import { WORK_ITEM_KINDS, type WorkItemKind, type WorkItemStatus } from "./work-items";

export type { FactoryPendingView, IntakePendingView } from "./views";

export const INTAKE_TITLE_MAX = 200;
export const INTAKE_DETAILS_MAX = 10_000;
export const INTAKE_ISSUES_MAX = 200;
export const INTAKE_ISSUES_DEFAULT = 50;
export const INTAKE_SEND_MAX = 50;
export const INTAKE_EXIT = { ok: 0, error: 1, noWork: 4 } as const;
export type IntakeExitCode = (typeof INTAKE_EXIT)[keyof typeof INTAKE_EXIT];

export const intakeRequestIdSchema = z.string().regex(/^I[0-9A-Fa-f]{8}$/i).transform((id) => id.toUpperCase());
export const intakeAttemptIdSchema = z.string().trim().min(1).max(200);
export const intakeIssueNumberSchema = z.number().int().positive();
const timestamp = z.iso.datetime();
const title = z.string().trim().min(1).max(INTAKE_TITLE_MAX);
const details = z.string().max(INTAKE_DETAILS_MAX);
const kind = z.enum(WORK_ITEM_KINDS);
const goesTo = z.strictObject({ workstream: workstreamIdSchema, block: blockIdSchema }).nullable();

/** Normalized fields only: project selection and CLI title resolution are worker responsibilities. */
export const intakeAddFieldsSchema = z.strictObject({
  title, details: details.default(""), kind, goesTo: goesTo.default(null), openIssue: z.boolean().default(false),
});
export type IntakeAddFields = z.output<typeof intakeAddFieldsSchema>;

export const intakeIssueFiltersSchema = z.strictObject({
  filter: z.enum(["not-in", "in", "all"]).default("not-in"),
  search: z.string().trim().default(""),
  limit: z.number().int().min(1).max(INTAKE_ISSUES_MAX).default(INTAKE_ISSUES_DEFAULT),
});
export type IntakeIssueFilters = z.input<typeof intakeIssueFiltersSchema>;
export const intakeSendNumbersSchema = z.array(intakeIssueNumberSchema).min(1).max(INTAKE_SEND_MAX);

export const intakeIssueLinkSchema = z.strictObject({
  number: intakeIssueNumberSchema,
  url: z.url({ protocol: /^https?$/ }),
});
export type IntakeIssueLink = z.output<typeof intakeIssueLinkSchema>;

export const intakeRequestSchema = z.strictObject({
  version: z.literal(1),
  id: intakeRequestIdSchema,
  title,
  details,
  kind,
  goesTo,
  projectPath: z.string().min(1),
  projectId: z.string().min(1),
  projectName: z.string().min(1),
  issue: intakeIssueLinkSchema.nullable(),
  issueLabels: z.array(z.string()).optional(),
  openIssue: z.strictObject({
    repository: z.string().regex(/^[a-z0-9-]+\/[a-z0-9_.-]+$/i),
    marker: z.string().min(1),
    state: z.enum(["unattempted", "in-flight", "committed", "abandoned"]),
  }).nullable(),
  createdAt: timestamp,
  actor: z.literal("user"),
  outbox: z.strictObject({
    operationId: z.string().min(1),
    at: timestamp,
    event: z.strictObject({
      kind: z.literal("you"), action: z.literal("request-added"), text: z.string().min(1),
      projectId: z.string().min(1), actor: z.literal("user"),
    }),
    acknowledged: z.boolean(),
  }),
}).refine((request) => (request.openIssue?.state === "committed") === (request.issue !== null), {
  path: ["issue"], message: "A committed issue create must have an issue link, and no other request may have one.",
});
export type IntakeRequest = z.output<typeof intakeRequestSchema>;

/** Persisted in sweep-ran event metadata; keep the value compatible with existing logs. */
export const QUIET_SWEEP_META = "Nothing new to route";
export const BUSY_LOCK_CODE = "state-lock-busy";
export const BUSY_LOCK_TEXT = "Another save is still running. Try again in a moment.";
export const BUSY_SWEEP_META = "Another save was running. The next sweep tries again.";

const sweepResult = z.enum(["ran", "skipped", "error"]);
export type IntakeSweepOutcome = z.output<typeof sweepResult>;
/** `receipt-unwired`: intake is on but F7 has not wired the route receipt, so the sweep claims nothing. */
export type IntakeSweepSkip = "paused" | "intake-off" | "busy" | "quiet-hours" | "receipt-unwired";
export const intakeSweepStateSchema = z.strictObject({
  version: z.literal(1),
  projects: z.record(z.string().min(1), z.strictObject({ at: timestamp, result: sweepResult, reason: z.string().nullable() })),
});
export type IntakeSweepState = z.output<typeof intakeSweepStateSchema>;

export type IntakeSource = "manual" | "github";
type IntakeSourceIdentity = { kind: "manual"; requestId: string } | { kind: "github"; repository: string; number: number };

/** A linked manual request and a discovered issue use the same GitHub identity. */
export function sourceKeyOf(projectId: string, source: IntakeSourceIdentity): string {
  return source.kind === "manual"
    ? JSON.stringify([projectId, source.kind, source.requestId])
    : JSON.stringify([projectId, source.kind, source.repository.toLowerCase(), source.number]);
}

export function kindFromLabels(labels: readonly string[]): WorkItemKind {
  let result: WorkItemKind = "feature";
  for (const label of labels) {
    switch (label.toLowerCase()) {
      case "bug": return "bug";
      case "chore":
      case "documentation": result = "chore"; break;
    }
  }
  return result;
}

export type IntakeRequestResult = Pick<IntakeRequest, "id" | "title" | "kind" | "goesTo" | "issue" | "createdAt">;
type IntakeAddIncomplete = { code: string; message: string; requestId: string };
export type IntakeAddResult = { ok: true; request: IntakeRequestResult } | ({ ok: false } & IntakeAddIncomplete);
export type IntakeAbandonedOutcome = { state: "abandoned" } & IntakeAddIncomplete;
export type IntakeAddOutcome = { state: "not-seen" } | ({ state: "incomplete" } & IntakeAddIncomplete) | IntakeAbandonedOutcome
  | { state: "committed"; request: IntakeRequestResult };

export interface IntakeIssueRow extends IntakeIssueLink {
  title: string;
  labels: string[];
  author: string | null;
  createdAt: string;
  labeledAt: string | null;
  state: "not-in-factory" | "next-sweep" | "in-factory";
  item: { id: string; status: WorkItemStatus; stage: string | null } | null;
  duplicate?: { number: number; title: string; score: number };
}

export interface IntakeIssuesResult {
  repository: string;
  label: string;
  counts: { notIn: number; in: number; all: number };
  issues: IntakeIssueRow[];
}

export type IntakeSendRow = { number: number } & (
  { result: "labelled" | "already" | "not-open" | "not-found" } | { result: "error"; error: string }
);
export interface IntakeSendResult { results: IntakeSendRow[]; labelled: number }
export type IntakeSendOutcomeRow = IntakeSendRow | { number: number; result: "uncertain" | "unattempted" };
export type IntakeSendOutcome = { state: "not-seen" }
  | { state: "incomplete"; results: IntakeSendOutcomeRow[] } | { state: "committed"; results: IntakeSendRow[] };

export interface IntakeSweepResult {
  ran: boolean;
  skipped: IntakeSweepSkip | null;
  claimed: { itemId: string; source: IntakeSource; issue: IntakeIssueLink | null; title: string }[];
  routed: number;
  errors: { source: IntakeSource | "sweep"; code: string; message: string }[];
  at: string;
  nextAt: string | null;
}

export interface IntakeAutomationRow {
  name: "Intake sweep" | "GitHub label trigger";
  trigger: string;
  precheck: string | null;
  command: string | null;
  runs: string;
  status: "exists" | "missing" | "unknown" | "created" | "unconfigured";
}

export interface IntakeAutomationsResult { automations: IntakeAutomationRow[]; reason?: string }
