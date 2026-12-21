import { z } from "zod";
import { RUN_OUTCOMES } from "./collab";

const blockId = z.string().regex(/^[^/]+$/);
const qualifiedBlockKeySchema = z.string().regex(/^[^/]+\/[^/]+$/);
const count = z.int().nonnegative();
const id = z.string().min(1);
const qualifiedBlockSchema = z.strictObject({ workstream: blockId, block: blockId });
export type QualifiedBlock = z.infer<typeof qualifiedBlockSchema>;

export const DEFAULT_REWORK_LIMIT = 2;
export const reworkLimitSchema = z.int().min(1).max(5);

export function qualifiedBlockKey({ workstream, block }: QualifiedBlock): string {
  return `${workstream}/${block}`;
}

export function resolveReworkLimit(linkMax?: number, blockMax?: number, defaultLimit = DEFAULT_REWORK_LIMIT): number {
  return linkMax ?? blockMax ?? defaultLimit;
}

const qualifiedEdge = {
  source: qualifiedBlockSchema,
  linkId: id,
  target: qualifiedBlockSchema,
};

export const reworkContinuationSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("edge"), ...qualifiedEdge }),
  z.strictObject({ kind: z.literal("same-stage"), target: qualifiedBlockSchema }),
  z.strictObject({ kind: z.literal("command-retry"), target: qualifiedBlockSchema }),
]);
export type ReworkContinuation = z.infer<typeof reworkContinuationSchema>;

/**
 * The exact transition that could not be taken. It is persisted with the escalation, so a repaired flow
 * replays that transition once instead of guessing which step failed.
 */
export const flowRecoverySchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("entry"), target: qualifiedBlockSchema }),
  z.strictObject({ kind: z.literal("command"), target: qualifiedBlockSchema, note: z.string() }),
  z.strictObject({ kind: z.literal("move"), source: qualifiedBlockSchema, target: qualifiedBlockSchema, linkId: id.nullable(),
    rework: z.enum(["owner", "machine"]).optional(), spendTry: z.boolean().optional(), note: z.string() }),
  z.strictObject({ kind: z.literal("link"), source: qualifiedBlockSchema,
    on: z.enum(["next", "yes", "no", "approved", "changes"]), note: z.string() }),
]);
export type FlowRecovery = z.infer<typeof flowRecoverySchema>;

export const ITEM_AWAITING_CODES = [
  "no-rule", "no-project", "unknown-workstream", "invalid-flow", "unknown-block", "gate-waiting",
  "rework-limit", "gate-timeout", "stage-time", "lead-never-started", "flow-problems", "command-stopped",
  "handoff-capacity-cycle", "decision-sent-to-you", "approval-missing", "paused", "stage-run", "exit-check", "command", "checks",
  "decision-held", "duplicate-suspected",
  "handoff-capacity",
  "out-of-credits", "agent-off", "stalled", "skill-missing", "ui-check-waiting",
] as const;

export const itemAwaitingSchema = z.strictObject({
  kind: z.enum(["stage-run", "exit-check", "decision", "command", "checks", "gate", "route", "escalation", "held"]),
  code: z.enum(ITEM_AWAITING_CODES),
  reason: z.string(),
  at: z.string(),
  runId: z.string().nullable().optional(),
  token: z.string().optional(),
  point: z.string().nullable().optional(),
  pr: z.string().nullable().optional(),
  continuation: reworkContinuationSchema.optional(),
  recovery: flowRecoverySchema.optional(),
  round: count.optional(),
  limit: reworkLimitSchema.optional(),
});
export type ItemAwaiting = z.infer<typeof itemAwaitingSchema>;

export function isHeldForOwner(awaiting: ItemAwaiting | null | undefined): boolean {
  return awaiting?.code === "decision-held" && awaiting.point === "stuck" && awaiting.continuation?.kind === "same-stage";
}

const repoRelativePath = z.string().min(1).refine((path) => !/^(?:[/\\]|[a-z]:)|(?:^|[/\\])\.\.(?:$|[/\\])/i.test(path));

export const stageResultSchema = z.strictObject({
  outcome: z.enum(RUN_OUTCOMES).nullable(),
  note: z.string(),
  planPath: repoRelativePath.nullable(),
  files: z.array(z.string()),
  failure: z.string().nullable(),
});
export type StageResult = z.infer<typeof stageResultSchema>;

/** Exact Tasks-form import issued by the worker's Plan check, never by an agent. */
export const planImportSchema = z.strictObject({
  repo: id,
  canonicalPath: repoRelativePath.refine((path) => /^docs\/plans\/[^\\\0]+\.md$/.test(path)),
  phase: z.null(),
  digest: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  review: z.literal("required-passed"),
  labels: z.array(z.int().positive()).min(1),
  tasks: z.array(z.strictObject({
    title: id, detail: z.string().optional(), role: id.nullable().optional(),
    after: z.array(z.union([id, z.int().positive()])).optional(), files: z.array(id).optional(),
  })).min(1),
}).refine(({ labels, tasks }) => labels.length === tasks.length);
export type PlanImportProof = z.infer<typeof planImportSchema>;

export const modelRefSchema = z.strictObject({ agent: id, model: id.nullable(), effort: id.nullable() });
export function isCreditRetry(awaiting: ItemAwaiting | null | undefined): boolean {
  return isHeldForOwner(awaiting) || (awaiting?.kind === "escalation" && awaiting.continuation?.kind === "same-stage"
    && (awaiting.code === "out-of-credits" || awaiting.code === "agent-off"));
}
const restartCauseSchema = z.enum(["limit", "agent-off", "retry"]);
const replacementSchema = z.strictObject({
  id, visit: id, predecessorLeadId: id, predecessorRunId: id.nullable(), successorRunId: id,
  cause: restartCauseSchema, origin: z.enum(["auto", "owner-retry"]), to: modelRefSchema,
  decisionId: id.optional(),
  state: z.enum(["pending", "failed"]), waitingSince: id.optional(), at: id,
});
export type ReplacementIntent = z.infer<typeof replacementSchema>;
export type RestartCause = z.infer<typeof restartCauseSchema>;

const effectIdentity = { id, visit: id, started: z.literal(true).optional() };
const engineQuestion = z.discriminatedUnion("point", [
  z.strictObject({ point: z.literal("plancheck"), plans: z.array(id).min(2) }),
  z.strictObject({ point: z.literal("docscheck"), baseRevision: id, headRevision: id, files: z.array(id), diff: z.string().max(4000) }),
  z.strictObject({ point: z.literal("exit"), runId: id, taskStatuses: z.string(), outcome: id }),
  z.strictObject({ point: z.literal("cmdcheck"), command: id, executionId: id, exitCode: z.int().nullable(),
    duration: z.number().nonnegative(), outputTail: z.string().max(4000).optional(), exit: z.boolean(),
    original: z.enum(["pass", "fail", "unclear"]) }),
]);
export type EngineQuestion = z.infer<typeof engineQuestion>;

const pendingEffectSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...effectIdentity, type: z.literal("start-stage"), ...qualifiedBlockSchema.shape, round: count, note: z.string(),
    model: modelRefSchema.optional(), cause: restartCauseSchema.optional() }),
  z.strictObject({ ...effectIdentity, type: z.literal("evaluate-exit"), runId: id,
    how: z.enum(["checks", "checks-then-jev", "lead", "command", "pr-checks"]) }),
  z.strictObject({ ...effectIdentity, type: z.literal("run-command"), command: id, line: id, source: z.enum(["named", "inline"]),
    mode: z.enum(["check", "run"]), onFail: z.enum(["stop", "warn"]), timeoutMin: z.int().positive() }),
  z.strictObject({ ...effectIdentity, type: z.literal("decide") }),
  z.strictObject({ ...effectIdentity, type: z.literal("ask-decision"), question: engineQuestion, binding: id }),
  z.strictObject({ ...effectIdentity, type: z.literal("park") }),
]);
export type PendingEngineEffect = z.infer<typeof pendingEffectSchema>;

const gateOutcomeSchema = z.strictObject({
  decision: z.enum(["approved", "changes", "skipped"]), operationId: id, visit: id, note: z.string(), approvalId: id.optional(),
});

export const itemFlowSchema = z.strictObject({
  uiSource: z.strictObject({ runId: id, visit: id, sources: z.array(z.strictObject({
    taskId: id, check: z.int().positive(), resolutionGeneration: z.int().nonnegative(),
  })).min(1) }).optional(),
  uiGrant: z.strictObject({ runId: id, visit: id, operationId: id, consumer: id, destination: id, effectId: id }).optional(),
  workstream: blockId.nullable(),
  block: blockId.nullable(),
  seq: count,
  tries: z.record(qualifiedBlockKeySchema, count),
  extraRounds: z.record(qualifiedBlockKeySchema, count),
  retry: z.strictObject({ authorizationId: id, continuation: reworkContinuationSchema, authorized: z.boolean(),
    startBypass: z.boolean().optional(), model: modelRefSchema.optional(), cause: restartCauseSchema.optional(),
    replacement: replacementSchema.optional(),
  }).nullable(),
  replacement: replacementSchema.optional(),
  appliedRetryAuthorizationIds: z.array(id),
  sendBackBypass: z.strictObject({ operationId: id, gateVisitId: id }).nullable(),
  awaiting: itemAwaitingSchema.nullable(),
  held: z.strictObject({ reason: z.enum(["paused", "quiet-hours"]), since: z.string(), next: qualifiedBlockSchema,
    move: z.strictObject({ ...qualifiedEdge, linkId: id.nullable(), rework: z.enum(["owner", "machine"]).optional(),
      note: z.string(), spendTry: z.literal(false).optional() }).optional(),
  }).nullable(),
  pendingHandoff: z.strictObject({ ...qualifiedEdge, at: z.string(), note: z.string().optional(),
    rework: z.enum(["owner", "machine"]).optional(),
  }).nullable(),
  takenOver: z.strictObject({
    at: z.string(), worktreePath: z.string().nullable(),
    reason: z.literal("stopped").optional(),
    cleanup: z.strictObject({
      operationId: id, runId: id.nullable(), leadId: id.nullable(), workspaceId: id.nullable(),
      terminals: z.array(id), closed: z.array(id), finished: z.boolean(),
    }).optional(),
  }).nullable(),
  clockFrom: z.string().nullable(),
  lastResult: stageResultSchema.nullable(),
  workspacePath: z.string().nullable(),
  entryReceiptId: id.optional(),
  visit: id.optional(),
  pendingEffect: pendingEffectSchema.nullable().optional(),
  gateOutcome: gateOutcomeSchema.optional(),
  planImport: planImportSchema.optional(),
  terminal: z.literal("shipped").optional(),
});
export type ItemFlow = z.infer<typeof itemFlowSchema>;

export function normalizeItemFlow(value: unknown): ItemFlow | null {
  if (value == null || (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0)) return null;
  return itemFlowSchema.parse(value);
}
