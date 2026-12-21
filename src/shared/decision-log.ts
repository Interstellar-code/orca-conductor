import { z } from "zod";
import { JEV_POINTS, type JevPoint } from "./jev-points";
import type { DecisionCounts } from "./views";

const id = z.string().min(1);
const revision = z.int().nonnegative();
const visit = { workstream: id, block: id };
const applied = { visitId: id, afterId: id, startedRunId: id.nullable(), revision };
const effect = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("none") }),
  z.strictObject({ kind: z.literal("route"), ...applied, before: z.strictObject({ target: id.nullable() }) }),
  z.strictObject({ kind: z.literal("dupe"), ...applied, before: z.strictObject({ candidateIds: z.array(id) }) }),
  z.strictObject({ kind: z.literal("plancheck"), ...applied, before: z.strictObject({
    ...visit, importedPlan: z.strictObject({ path: id, digest: id, taskIds: z.array(id) }).nullable(), candidates: z.array(id),
  }) }),
  z.strictObject({ kind: z.literal("exit"), ...applied, before: z.strictObject({ ...visit, stageRunId: id }) }),
  z.strictObject({ kind: z.literal("cmdcheck"), ...applied, before: z.strictObject({
    ...visit, commandId: id, executionId: id, exitCode: z.int().nullable(),
  }) }),
  z.strictObject({ kind: z.literal("uicheck"), ...applied, before: z.strictObject({
    state: id, owner: id.nullable(), result: z.string().nullable(), holdId: id,
  }) }),
  z.strictObject({ kind: z.literal("docscheck"), ...applied, before: z.strictObject({
    ...visit, baseRevision: id, headRevision: id, files: z.array(id),
  }) }),
  z.strictObject({ kind: z.literal("rolestart"), ...applied, before: z.strictObject({ role: id, conditionId: id }) }),
  z.strictObject({ kind: z.literal("stuck"), ...applied, before: z.strictObject({
    role: id, agentId: id, model: id.nullable(), escalationId: id,
  }) }),
]);
export type DecisionEffect = z.infer<typeof effect>;

const timestamp = z.iso.datetime({ offset: true });
const publication = {
  projectId: id, itemId: id.nullable(), runId: id.nullable(), taskId: id.nullable(),
  check: z.int().positive().nullable(), resolutionGeneration: revision.nullable(),
  point: z.enum(JEV_POINTS), pointLabel: id, question: z.string().max(500),
  answer: z.string().max(300).nullable(), answerText: id.max(300), score: z.number().min(0).max(1).nullable(),
  note: z.string().max(300).nullable(), outcome: z.enum(["decided", "advice", "sent-to-you", "no-answer"]),
  effect, revision, commitSequence: revision, at: timestamp, latencyMs: z.number().nonnegative().nullable(),
  // Older receipts predate decision-point integration. Never infer these from today's settings.
  mode: z.enum(["decide", "advise"]).optional(),
  threshold: z.number().min(0).max(1).optional(),
  fallback: z.enum(["send-to-owner", "team-lead", "escalate", "hold"]).nullable().optional(),
  reason: z.enum(["not-askable", "off", "not-connected", "no-key", "no-input", "keychain",
    "timeout", "unreachable", "refused", "rate-limited", "invalid-answer"]).optional(),
};

// Sequence is assigned by the durable subject transition, never by the log publisher.
function validPublication(row: z.infer<typeof publicationSchema>): boolean {
  const attempt = row.point === "uicheck"
    ? row.check !== null && row.resolutionGeneration !== null && row.runId !== null && row.taskId !== null
    : row.check === null && row.resolutionGeneration === null;
  return attempt && (row.outcome === "decided" ? row.effect.kind === row.point : row.effect.kind === "none");
}
const publicationSchema = z.strictObject(publication);
export const appliedReceiptSchema = z.strictObject({ ...publication, decisionId: id }).refine(validPublication);
export type AppliedReceipt = z.infer<typeof appliedReceiptSchema>;
const cleanupPending = z.strictObject({
  workspaceId: id.nullable(), failures: z.array(id).nonempty(),
}).optional();
export const decisionRecordSchema = z.strictObject({
  ...publication, id, eventId: id,
  undo: z.discriminatedUnion("state", [
    z.strictObject({
      state: z.literal("doing"), operationId: id, step: id, visitAt: timestamp.optional(), undoneAt: timestamp.optional(),
      stopRunId: id.optional(), workspaceId: id.nullable().optional(), leadId: id.optional(), terminals: z.array(id).optional(),
      cleanupPending, cleanupAttempts: z.int().positive().max(3).optional(), nextCleanupAt: timestamp.optional(),
      auditPublished: z.literal(true).optional(),
    }),
    z.strictObject({ state: z.literal("done"), operationId: id, undoneAt: timestamp, cleanupPending }),
  ]).optional(),
}).refine(validPublication);
export type DecisionRecord = z.infer<typeof decisionRecordSchema>;

const pointLabels: Record<JevPoint, string> = {
  route: "Routing", dupe: "Duplicate check", plancheck: "Plan check", exit: "Stage exit", cmdcheck: "Command check",
  uicheck: "UI check", docscheck: "Docs check", rolestart: "Role start", stuck: "Stuck", plan: "Plan approval", review: "Review",
};
const answers: Record<string, string> = {
  pass: "Pass", fail: "Fail", "send-back": "Send back", yes: "Yes", no: "No", none: "Not a duplicate",
  holds: "Holds", "not-yet": "Not yet", wait: "Wait", "take-over": "Take over", approve: "Approve",
};

export function decisionLabels(point: JevPoint, answer: string | null) {
  const answerText = answer === null ? "No answer" : Object.hasOwn(answers, answer) ? answers[answer] : answer.slice(0, 300);
  return { pointLabel: pointLabels[point], answerText };
}

/** Only pass the privacy-filtered question sent to the model, not the context fields. */
export function decisionText({ question, answer, note }: Pick<DecisionRecord, "question" | "answer" | "note">) {
  return { question: question.slice(0, 500), answer: answer?.slice(0, 300) ?? null, note: note?.slice(0, 300) ?? null };
}

export interface UndoFacts {
  gone: boolean;
  passedGate: boolean;
  shipped: boolean;
  /** Includes retired attempts and superseded resolution generations. */
  retired: boolean;
  pending: boolean;
  reopenedAt: string | null;
  releases: readonly { source: { runId: string; taskId: string; check: number } }[];
  /** Authoritative standing effects, including unpublished receipts; exclude retired or reopened subjects. */
  decisions: readonly (DecisionRecord | AppliedReceipt)[];
  laterBlocks?: number;
}

const refusals = {
  "downstream-released": "Undo unavailable: this UI check or a later one already released dependent work or handed off the stage.",
  "passed-gate": "Undo unavailable: this item has passed an owner gate.",
  shipped: "Undo unavailable: this item has shipped or ended.",
  "later-decision": "Undo the newer Jev decision first.",
  gone: "Undo unavailable: this item, run or check is no longer available.",
};
export interface UndoVerdict {
  state: "available" | "pending-not-reopened" | "expired" | "final" | "done" | "none";
  until: string | null;
  reason: keyof typeof refusals | null;
  message: string | null;
  preview: { stopsRun: string | null; laterBlocks: number } | null;
}

function final(reason: keyof typeof refusals) {
  return { state: "final", reason, message: refusals[reason], until: null, preview: null } as const;
}

export function downstreamReleaseVerdict(row: DecisionRecord | AppliedReceipt, releases: UndoFacts["releases"]) {
  return row.point === "uicheck" && row.outcome === "decided" && releases.some(({ source }) => source.runId === row.runId
    && source.taskId === row.taskId && row.check !== null && source.check >= row.check) ? final("downstream-released") : null;
}

function supersedes(row: DecisionRecord, other: DecisionRecord | AppliedReceipt): boolean {
  if (other.projectId !== row.projectId || other.commitSequence <= row.commitSequence || other.outcome !== "decided"
    || other.effect.kind === "none" || ("undo" in other && other.undo?.state === "done")) return false;
  return (row.itemId !== null && row.itemId === other.itemId)
    || (row.point === "uicheck" && other.point === "uicheck" && row.runId === other.runId && row.taskId === other.taskId);
}

export const UNDO_WINDOW_MS = 24 * 60 * 60 * 1000;

export function undoVerdict(row: DecisionRecord, facts: UndoFacts, now: number): UndoVerdict {
  const closed = { until: null, reason: null, preview: null };
  if (row.undo?.state === "done" || facts.reopenedAt !== null) return {
    ...closed, state: "done", message: row.undo?.cleanupPending
      ? `Decision undone. Run cleanup is pending. ${row.undo.cleanupPending.failures.join(" ")}` : "Already undone.",
  };
  if (row.outcome !== "decided" || row.effect.kind === "none" || row.point === "dupe" && row.answer === "none") {
    return { ...closed, state: "none", message: null };
  }
  if (facts.pending || row.undo?.state === "doing") return {
    ...closed, state: "pending-not-reopened", message: row.point === "uicheck"
      ? "Undo pending: waiting for the tester to stop. The check has not reopened."
      : row.undo?.state === "doing" && row.undo.stopRunId
        ? "Undo pending: waiting for the run to stop." : "Undo pending: waiting for the decision to reopen.",
  };
  if (facts.retired) return final("gone");
  const released = downstreamReleaseVerdict(row, facts.releases);
  if (released) return released;
  if (facts.gone) return final("gone");
  if (facts.shipped) return final("shipped");
  if (facts.passedGate) return final("passed-gate");
  if (facts.decisions.some(other => supersedes(row, other))) return final("later-decision");
  const at = Date.parse(row.at);
  const deadline = at + UNDO_WINDOW_MS;
  if (!(now >= at && now < deadline)) return { ...closed, state: "expired", message: "Undo unavailable: the 24-hour window has closed." };
  return {
    state: "available", until: new Date(deadline).toISOString(), reason: null, message: null,
    preview: { stopsRun: row.effect.startedRunId, laterBlocks: facts.laterBlocks ?? 0 },
  };
}

export function dayRange(now: number) {
  const date = new Date(now);
  const start = date.setHours(0, 0, 0, 0);
  const day = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  const end = date.setHours(24, 0, 0, 0);
  return { day, start, end };
}

export function countsFor(records: readonly DecisionRecord[], now: number, factsFor: (record: DecisionRecord) => UndoFacts): DecisionCounts {
  const { day, start, end } = dayRange(now);
  const counts = { day, decided: 0, adviceOnly: 0, sentToYou: 0, noAnswer: 0, undone: 0, undoable: 0 };
  for (const row of records) {
    const facts = factsFor(row);
    const undoneAt = row.undo?.state === "done" ? row.undo.undoneAt : facts.reopenedAt;
    if (undoneAt !== null) {
      const time = Date.parse(undoneAt);
      if (time >= start && time < end) counts.undone++;
    }
    const at = Date.parse(row.at);
    if (at < start || at >= end) continue;
    switch (row.outcome) {
      case "advice": counts.adviceOnly++; break;
      case "sent-to-you": counts.sentToYou++; break;
      case "no-answer": counts.noAnswer++; break;
      case "decided":
        counts.decided++;
        if (undoVerdict(row, facts, now).state === "available") counts.undoable++;
        break;
    }
  }
  return counts;
}
