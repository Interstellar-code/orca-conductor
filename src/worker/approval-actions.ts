import { z } from "zod";
import { ApprovalError, type ApprovalPrincipal } from "../shared/approvals";
import { endRun, type Run } from "../shared/collab";
import type { ApprovalAction, ApprovalError as ActionError, ApprovalResult } from "../shared/views";
import type { WorkItem } from "../shared/work-items";
import type { ApprovalGateExpectation, ApprovalGateVisit, ApprovalSource } from "./approval-queue";
import type { ApprovalJournal, ApprovalJournalEntry, ApprovalJournalRecord } from "./approvals-log";
import { canUndoGate } from "./gates";
import type { Store } from "./store";
import type { GateActionReceipt, RouteSnapshot, WorkItems } from "./work-items";
import type { createUiCheck } from "./evidence";

export interface ApprovalOwnerOperation {
  projectId: string;
  operationId: string;
  principal: ApprovalPrincipal;
}

export interface ApprovalCardRef {
  cardId: string;
  revision: string;
}

export class ApprovalActionRefused extends Error {
  constructor(readonly code: ActionError, message: string) {
    super(message);
    this.name = "ApprovalActionRefused";
  }
}

export function requireApprovalAction(source: ApprovalSource | null, revision: string, name: ApprovalAction["name"]): ApprovalSource {
  if (!source) throw new ApprovalActionRefused("gone", "This approval card is no longer waiting.");
  if (source.card.revision !== revision) throw new ApprovalActionRefused("stale", "The card changed. Review it again.");
  const action = source.card.actions.find((action) => action.name === name);
  if (!action?.enabled) throw new ApprovalActionRefused("unsupported", action?.why ?? "This action is not available on the card.");
  return source;
}

export function prepareUiAction(source: Extract<ApprovalSource, { ui: unknown }>, ref: ApprovalCardRef,
  name: "approve" | "send-back", note: string, operationId: string, service: Pick<ReturnType<typeof createUiCheck>, "resolveUiCheck">) {
  requireApprovalAction(source, ref.revision, name);
  if (!source.card.project.id || source.card.id !== ref.cardId) throw new ApprovalActionRefused("stale", "Review the UI check again.");
  if (name === "send-back" && !note.trim()) throw new ApprovalActionRefused("note-required", "Add a note for the team.");
  const verdict = name === "approve" ? "pass" as const : "send-back" as const;
  const input = { ...source.ui, expectedRevision: ref.revision, operationId, note, verdict };
  return async (principal: ApprovalPrincipal): Promise<ApprovalResult> => {
    if (principal.type !== "owner" || principal.via !== "panel") throw new ApprovalError("GRANT_FORBIDDEN");
    await service.resolveUiCheck(input);
    return { ok: true, message: verdict === "pass" ? "UI check passed" : "UI check sent back to the team", last: null };
  };
}

export function approvalFailure(error: unknown, undo = false): Extract<ApprovalResult, { ok: false }> {
  if (error instanceof ApprovalActionRefused) return { ok: false, error: error.code, message: error.message };
  if (error instanceof ApprovalError) {
    const code = error.code === "GRANT_FORBIDDEN" || error.code === "GRANT_WRONG_SURFACE" ? "not-owner"
      : undo && (error.code === "APPROVAL_USED" || error.code === "APPROVAL_SCOPE_MISMATCH") ? "final"
      : error.code === "APPROVAL_SCOPE_MISMATCH" || error.code === "APPROVAL_DIGEST_MISMATCH" || error.code === "GRANT_DIGEST_STALE" ? "stale" : "grant-failed";
    return { ok: false, error: code, message: error.message };
  }
  return { ok: false, error: "failed", message: error instanceof Error ? error.message : String(error) };
}

const id = z.string().min(1);
const at = z.iso.datetime({ offset: true });
const gateVisit = z.strictObject({ itemId: id, workstream: id, block: id, visit: id, visitAt: at });
const reviewedPlan = z.strictObject({ repo: id, canonicalPath: id, phase: z.null(), digest: z.string().regex(/^sha256:[0-9a-f]{64}$/), review: z.literal("required-passed") });
const expectation = z.union([
  z.strictObject({ awaitingAt: at, purpose: z.literal("plan"), reviewed: reviewedPlan.nullable() }),
  z.strictObject({ awaitingAt: at, purpose: z.enum(["release", "review"]).nullable(), reviewed: z.null() }),
]);
const target = { projectId: id, cardId: id, gate: gateVisit };
const gateOperation = z.discriminatedUnion("name", [
  z.strictObject({ ...target, name: z.literal("approve"), revision: id, expected: expectation }),
  z.strictObject({ ...target, name: z.literal("send-back"), revision: id, expected: expectation, note: z.string().trim().min(1) }),
  z.strictObject({ ...target, name: z.literal("undo"), actionId: id }),
]);
export type PreparedGateAction = z.infer<typeof gateOperation>;

export function prepareGateAction(source: ApprovalSource | null, ref: ApprovalCardRef, name: "approve" | "send-back", note?: string): Exclude<PreparedGateAction, { name: "undo" }> {
  const checked = requireApprovalAction(source, ref.revision, name);
  const waiting = "item" in checked && checked.gate;
  if (!waiting || checked.card.id !== ref.cardId) throw new ApprovalActionRefused("unsupported", "This card is not a waiting gate.");
  const { itemId, workstream, block, visit, visitAt, projectId, awaitingAt, purpose, reviewed } = waiting;
  const gate = { itemId, workstream, block, visit, visitAt };
  const expected = purpose === "plan" ? { awaitingAt, purpose, reviewed } : { awaitingAt, purpose, reviewed: null };
  const record = { projectId, ...ref, gate, expected };
  if (name === "send-back") {
    if (!note?.trim()) throw new ApprovalActionRefused("note-required", "Add a note before sending the item back.");
    return { ...record, name, note: note.trim() };
  }
  return { ...record, name };
}

interface GateActionPort {
  approve(request: ApprovalGateVisit & { expected: ApprovalGateExpectation }, owner: ApprovalOwnerOperation): Promise<WorkItem>;
  decideGate(request: ApprovalGateVisit & { expected: ApprovalGateExpectation; decision: "changes"; note: string }, owner: ApprovalOwnerOperation): Promise<WorkItem>;
  reopen(request: ApprovalGateVisit & { actionId: string }, owner: ApprovalOwnerOperation, guard: () => void): Promise<WorkItem>;
  recover(): Promise<void>;
}

interface ApprovalActionsDeps {
  journal: ApprovalJournal;
  gates: GateActionPort;
  items: Pick<WorkItems, "routeSnapshot">;
  /** Where a failure after a saved action is reported; the action itself still counts. */
  log?: (message: string) => void;
}

function committedGate(input: PreparedGateAction, receipt: GateActionReceipt, snapshot: RouteSnapshot): ApprovalJournalRecord {
  const undoable = input.name !== "undo" && canUndoGate(snapshot, { ...input.gate, actionId: receipt.operationId });
  const message = input.name === "approve" ? "Gate approved" : input.name === "send-back" ? "Gate sent back" : "Gate action undone";
  return {
    projectId: input.projectId,
    last: { actionId: receipt.operationId, cardId: input.cardId, at: receipt.at, message, undoable, undoUntil: undoable ? "next-block-start" : null },
    ...(undoable && { gate: input.gate }),
  };
}

function exactReceipt(snapshot: RouteSnapshot, input: PreparedGateAction, operationId: string): GateActionReceipt | undefined {
  const receipt = snapshot.gateActions && Object.hasOwn(snapshot.gateActions, operationId) ? snapshot.gateActions[operationId] : undefined;
  if (!receipt) return undefined;
  const { workstream, block, visit, visitAt } = input.gate;
  const kind = input.name === "approve" ? "approved" : input.name === "send-back" ? "changes" : "reopen";
  if (receipt.projectId !== input.projectId || receipt.workstream !== workstream || receipt.block !== block || receipt.visit !== visit
    || receipt.visitAt !== visitAt || receipt.kind !== kind || (input.name === "send-back" && receipt.note !== input.note)
    || (input.name === "undo" && receipt.actionId !== input.actionId)) {
    throw new ApprovalActionRefused("stale", "The committed gate operation is for a different action.");
  }
  return receipt;
}

export interface ApprovalActions {
  last(): Promise<ApprovalJournalRecord | null>;
  prepareUndo(actionId: string, projectId: string): Promise<Extract<PreparedGateAction, { name: "undo" }>>;
  perform(input: PreparedGateAction, owner: ApprovalOwnerOperation): Promise<ApprovalResult>;
  recover(): Promise<void>;
}

export function createApprovalActions({ journal, gates, items, log }: ApprovalActionsDeps): ApprovalActions {
  async function last(): Promise<ApprovalJournalRecord | null> {
    const record = (await journal.current())?.record;
    if (!record) return null;
    if (!record.last.undoable || !record.gate) return record;
    const snapshot = await items.routeSnapshot(record.gate.itemId);
    return snapshot && canUndoGate(snapshot, { ...record.gate, actionId: record.last.actionId }) ? record
      : { ...record, last: { ...record.last, undoable: false, undoUntil: null } };
  }

  async function prepareUndo(actionId: string, projectId: string): Promise<Extract<PreparedGateAction, { name: "undo" }>> {
    const current = await last();
    if (current?.last.actionId !== actionId || current.projectId !== projectId || !current.last.undoable || !current.gate) {
      throw new ApprovalActionRefused("final", "This approval action can no longer be undone.");
    }
    return { name: "undo", actionId, projectId, cardId: current.last.cardId, gate: current.gate };
  }

  async function perform(input: PreparedGateAction, owner: ApprovalOwnerOperation): Promise<ApprovalResult> {
    const { operationId } = owner;
    try {
      if (owner.projectId !== input.projectId || owner.principal.type !== "owner") throw new ApprovalActionRefused("not-owner", "Owner verification is required for this project.");
      const { entry, failure } = await journal.transact(async (tx) => {
        await tx.prepare(operationId, input);
        const replay = tx.committed(operationId);
        if (replay) return { entry: replay };
        let failure: unknown;
        try {
          if (input.name === "undo") {
            await gates.reopen({ ...input.gate, actionId: input.actionId }, owner, () => {
              const current = tx.current()?.record;
              if (current?.last.actionId !== input.actionId || current.projectId !== input.projectId || !current.last.undoable) {
                throw new ApprovalActionRefused("final", "Only the latest committed owner action can be undone.");
              }
            });
          } else if (input.name === "send-back") {
            await gates.decideGate({ ...input.gate, expected: input.expected, decision: "changes", note: input.note }, owner);
          } else {
            await gates.approve({ ...input.gate, expected: input.expected }, owner);
          }
        } catch (error) {
          failure = error;
        }
        const snapshot = await items.routeSnapshot(input.gate.itemId);
        const receipt = snapshot && exactReceipt(snapshot, input, operationId);
        if (!snapshot || !receipt) {
          // Nothing committed and no open intent to finish: release the journal, whatever the error was.
          if (!snapshot?.gateIntent) await tx.abort(operationId);
          throw failure ?? new Error("The gate action did not return a committed receipt.");
        }
        const entry = await tx.commit(operationId, committedGate(input, receipt, snapshot));
        return { entry, failure };
      });
      // The action is saved from here on, so nothing below may report it as failed. Recovery finishes what is left.
      const saved = entry.record!.last;
      const report = (error: unknown) => log?.(`${saved.message} (${operationId}), but its follow-up did not finish: ${String(error)}`);
      await journal.mirror(entry).catch(report); // Only a copy of the journal; the next start writes it again.
      const current = await last().then((record) => record?.last ?? null, () => ({ ...saved, undoable: false, undoUntil: null }));
      if (failure === undefined) return { ok: true, message: saved.message, last: current };
      report(failure);
      // The follow-up covers every waiting record, so the late one may belong to another item.
      return { ok: true, message: `${saved.message}; some activity records are still pending`, last: current };
    } catch (error) {
      return approvalFailure(error, input.name === "undo");
    }
  }

  async function recover(): Promise<void> {
    const entry: ApprovalJournalEntry | null = await journal.transact(async (tx) => {
      const pending = tx.pending();
      if (!pending) return null;
      const parsed = gateOperation.safeParse(pending.payload);
      if (!parsed.success) return null; // Another registered owner action owns this prepared payload.
      const input = parsed.data;
      await gates.recover();
      const snapshot = await items.routeSnapshot(input.gate.itemId);
      const receipt = snapshot && exactReceipt(snapshot, input, pending.operationId);
      if (snapshot && receipt) return tx.commit(pending.operationId, committedGate(input, receipt, snapshot));
      // The global prepare was saved but F9 did not accept the transition.
      if (!snapshot?.gateIntent) await tx.abort(pending.operationId);
      return null;
    });
    if (entry) await journal.mirror(entry);
    else await journal.recoverMirror();
  }

  return { last, prepareUndo, perform, recover };
}

/** The caller already fenced engine starts. Stop must own this exact run's durable claim. */
export function endRunByOwner(store: Pick<Store, "mutate">, runId: string,
  intent: { reason: "taken-over"; at: string } | { reason: "jev-undone"; at: string; operationId: string }
    | { reason: "stopped"; operationId: string }): Promise<Run> {
  if (intent.reason === "taken-over") return store.mutate(runId, (run) => endRun(run, { endReason: intent.reason, now: intent.at }));
  if (intent.reason === "jev-undone") return store.mutate(runId, run => {
    const marker = run.decisionStop;
    if (marker?.operationId !== intent.operationId || marker.phase !== "claimed" || run.status !== "active") return run;
    return { ...endRun(run, { endReason: "stopped", now: intent.at }), restarting: undefined,
      decisionStop: { ...marker, phase: "closed" } };
  }, { decisionOperationId: intent.operationId });
  return store.mutate(runId, (run) => {
    const stop = run.stop;
    if (stop?.phase !== "claimed" || run.status !== "active") return run;
    return {
      ...endRun(run, { endReason: "stopped", now: stop.approvedAt, lead: { outcome: "cancelled", note: "Stopped by you" } }),
      stop: { ...stop, phase: "closed" },
    };
  }, { stopOperationId: intent.operationId });
}
