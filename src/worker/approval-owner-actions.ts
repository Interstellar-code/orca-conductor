import { z } from "zod";
import { isChatHandle } from "../shared/agents";
import { isCreditRetry, isHeldForOwner } from "../shared/item-flow";
import type { ApprovalResult } from "../shared/views";
import { currentVisit, itemLabel, type WorkItem } from "../shared/work-items";
import {
  ApprovalActionRefused, approvalFailure, endRunByOwner, requireApprovalAction,
  type ApprovalCardRef, type ApprovalOwnerOperation,
} from "./approval-actions";
import type { ApprovalGateVisit, ApprovalSource } from "./approval-queue";
import type { ApprovalJournal, ApprovalJournalRecord } from "./approvals-log";
import type { OwnerDecisionCommand } from "./engine";
import type { EventLog } from "./event-log";
import type { LeadSession, Store } from "./store";
import { RouteMutationError, type RouteOperation, type RouteReceipt, type WorkItems } from "./work-items";

const id = z.string().min(1);
const target = { cardId: id, revision: id, projectId: id, itemId: id, awaitingAt: id };
const visit = z.strictObject({ itemId: id, workstream: id, block: id, visit: id, visitAt: id });
const destination = z.strictObject({ workstream: id, block: id.nullable() });
const ownerAction = z.discriminatedUnion("name", [
  z.strictObject({ ...target, name: z.literal("retry"), visit, model: id.optional() }),
  z.strictObject({ ...target, name: z.literal("take-over"), runId: id.nullable() }),
  z.strictObject({ ...target, name: z.literal("answer"), visit: id, answer: z.enum(["yes", "no"]) }),
  z.strictObject({ ...target, name: z.literal("route"), destination, expectedRevision: z.int().nonnegative(),
    expectedVisit: z.strictObject({ itemId: id, ordinal: z.int().nonnegative() }).nullable(),
    mode: z.enum(["pick-target", "force-rules"]).optional() }),
]);
export type PreparedOwnerAction = z.infer<typeof ownerAction>;
type TakeOver = Extract<PreparedOwnerAction, { name: "take-over" }>;
type Route = Extract<PreparedOwnerAction, { name: "route" }>;
type OwnerRoute = Extract<RouteOperation, { origin: "owner" }>;
type OwnerActionInput = { name: "retry"; model?: string } | { name: "take-over" } | { name: "answer"; answer: "yes" | "no" }
  | { name: "route"; destination: Route["destination"]; mode?: Route["mode"] };

export function prepareOwnerAction(source: ApprovalSource | null, ref: ApprovalCardRef, input: OwnerActionInput): PreparedOwnerAction {
  // A missing or disabled recommended Retry does not forbid an explicit, independently validated alternative.
  const explicitAlternative = input.name === "retry" && input.model !== undefined && source && "item" in source
    && source.card.revision === ref.revision
    && isCreditRetry(source.item.flow?.awaiting);
  const checked = explicitAlternative ? source : requireApprovalAction(source, ref.revision, input.name === "answer" ? `answer-${input.answer}` : input.name);
  if (!("item" in checked) || checked.card.id !== ref.cardId || !checked.item.projectId || !checked.item.flow?.awaiting) {
    throw new ApprovalActionRefused("unsupported", "This action requires a waiting factory item.");
  }
  const { item } = checked;
  const flow = item.flow!;
  const base = { ...ref, projectId: item.projectId!, itemId: item.id, awaitingAt: flow.awaiting!.at };
  switch (input.name) {
    case "take-over": return { ...base, name: "take-over", runId: checked.card.run?.id ?? null };
    case "answer":
      if (flow.visit) return { ...base, name: "answer", visit: flow.visit, answer: input.answer };
      break;
    case "route": {
      const choice = checked.card.route?.choices.find(({ workstream, block }) => workstream === input.destination.workstream && block === input.destination.block);
      if (choice && checked.route) return { ...base, name: "route", destination: { workstream: choice.workstream, block: choice.block },
        ...(input.mode && { mode: input.mode }),
        expectedRevision: checked.route.revision, expectedVisit: checked.route.visit };
      break;
    }
    case "retry": {
      const open = currentVisit(item);
      const model = input.model ?? (isCreditRetry(flow.awaiting) ? checked.card.retryModel ?? undefined : undefined);
      if (open && flow.visit) return { ...base, name: "retry", visit: { itemId: item.id, workstream: open.workstream, block: open.stage, visit: flow.visit, visitAt: open.at },
        ...(model !== undefined && { model }) };
      break;
    }
  }
  throw new ApprovalActionRefused("unsupported", "The requested action or destination is not available.");
}

interface OwnerActionDeps {
  journal: ApprovalJournal;
  items: Pick<WorkItems, "all" | "withFlowLock" | "routeSnapshot" | "routeReceipt" | "pendingFlowEvents">;
  store: Pick<Store, "get" | "lead" | "leadRun" | "mutate" | "patchLead">;
  gates: { retry(input: ApprovalGateVisit & { escalatedAt: string; model?: string }, owner: ApprovalOwnerOperation): Promise<WorkItem> };
  limitedLead?(item: WorkItem): Promise<LeadSession | undefined>;
  engine: { answerOwner(id: string, input: OwnerDecisionCommand): Promise<WorkItem | undefined>; recover(): Promise<void> };
  routing: { routeOwner(id: string, input: Omit<OwnerRoute, "origin">): Promise<RouteReceipt> };
  events: Pick<EventLog, "list">;
  terminals: { alive(id: string): Promise<boolean>; close(id: string): Promise<void> };
  clock(): string;
  log?(message: string): void;
}

const TAKEOVER_REASONS = [
  "rework-limit", "command-stopped", "stage-time", "lead-never-started", "approval-missing", "handoff-capacity-cycle",
  "out-of-credits", "agent-off", "stalled", "skill-missing",
] as const;

function routeOperation(input: Route, operationId: string): OwnerRoute {
  return { origin: "owner", projectId: input.projectId, operationId, expectedRevision: input.expectedRevision, expectedVisit: input.expectedVisit,
    request: input.mode === "force-rules" ? { mode: "force-rules", expectedTarget: input.destination }
      : { mode: "pick-target", target: input.destination, requireResolved: true } };
}


export interface ApprovalOwnerActions {
  perform(input: PreparedOwnerAction, owner: ApprovalOwnerOperation): Promise<ApprovalResult>;
  recover(): Promise<void>;
}
/** Only called with normalized server-owned data behind the panel/CLI authority registry. */
export function createApprovalOwnerActions({ journal, items, store, gates, engine, routing, events, terminals, clock, log, limitedLead }: OwnerActionDeps): ApprovalOwnerActions {
  async function markTakeOver(input: TakeOver, operationId: string, at: string): Promise<void> {
    await items.withFlowLock(async (save) => {
      const snapshot = await items.routeSnapshot(input.itemId);
      if (!snapshot) throw new ApprovalActionRefused("gone", "The work item is gone.");
      const { item, revision } = snapshot;
      const flow = item.flow;
      if (flow?.takenOver?.cleanup?.operationId === operationId && item.projectId === input.projectId) return;
      const awaiting = flow?.awaiting;
      const held = item.status === "waiting" && isHeldForOwner(awaiting);
      if (item.projectId !== input.projectId || !flow || flow.takenOver || !awaiting || (!held && (item.status !== "escalated" || awaiting.kind !== "escalation"))
        || awaiting.at !== input.awaitingAt || awaiting.at !== input.revision) throw new ApprovalActionRefused("stale", "The escalation changed.");
      if (!held && !TAKEOVER_REASONS.some((code) => code === awaiting.code)) throw new ApprovalActionRefused("unsupported", "This escalation does not support Take over.");
      const receipt = snapshot.launch?.receipt;
      const stage = receipt?.kind === "stage" ? receipt : null;
      const credit = isCreditRetry(awaiting) || (awaiting.code === "lead-never-started" && flow.replacement?.state === "failed");
      const limited = credit ? await limitedLead?.(item) : undefined;
      const linkedRunId = limited ? store.leadRun(limited.terminalId, false)?.id ?? null
        : credit ? null : awaiting.runId ?? currentVisit(item)?.runId ?? stage?.runId ?? input.runId;
      if (input.runId && linkedRunId !== input.runId) throw new ApprovalActionRefused("stale", "The escalation now has a different run.");
      const run = linkedRunId ? store.get(linkedRunId) : undefined;
      if (run && (run.itemId !== item.id || (run.projectId && run.projectId !== item.projectId))) throw new ApprovalActionRefused("stale", "The recorded run no longer belongs to the item.");
      if (run?.stop) throw new ApprovalActionRefused("stale", "The run is stopping.");
      const leadId = credit ? limited?.terminalId ?? null : run?.leadAgentId ?? stage?.leadId ?? null;
      const lead = store.lead(leadId);
      const active = leadId ? store.leadRun(leadId, true) : undefined;
      if (active && active.itemId !== item.id) {
        throw new ApprovalActionRefused("stale", "The recorded lead is now serving another item.");
      }
      const terminalIds = new Set(run?.members.map(({ agentId }) => agentId));
      if (leadId) terminalIds.add(leadId);
      const worktreePath = flow.workspacePath ?? item.workspacePath ?? stage?.workspacePath ?? lead?.path ?? null;
      const workspaceId = run?.workspaceId ?? lead?.workspaceId ?? item.workspaceId ?? null;
      await save(item.id, { ...flow, takenOver: { at, worktreePath,
        cleanup: { operationId, runId: run?.id ?? null, leadId, workspaceId,
          terminals: [...terminalIds].filter((id) => !isChatHandle(id) || id === limited?.terminalId), closed: [], finished: false },
      } }, "needs", at, { expectedRevision: revision, events: [{ operationId: `take-over:${operationId}`, at,
        event: { kind: "you", action: "taken-over", actor: "user", text: `You took over ${itemLabel(item)}`, runId: run?.id, data: { operationId } },
      }] });
    });
  }

  function cleanupTakeOver(itemId: string): Promise<string[]> {
    // Serialize resumed and direct cleanup to avoid closing a terminal twice concurrently.
    return journal.transact(async () => {
      const snapshot = await items.routeSnapshot(itemId);
      const take = snapshot?.item.flow?.takenOver;
      const cleanup = take?.cleanup;
      const failures: string[] = [];
      if (!cleanup || cleanup.finished || take.reason === "stopped") return failures;
      const { runId, leadId, operationId } = cleanup;
      const closed = new Set(cleanup.closed);
      try {
        if (runId && store.get(runId)?.status === "active") await endRunByOwner(store, runId, { reason: "taken-over", at: take.at });
        if (runId && store.get(runId)?.restarting) await store.mutate(runId, (run) => run.restarting ? { ...run, restarting: undefined } : run);
        if (leadId && store.lead(leadId) && !store.lead(leadId)?.endedAt) await store.patchLead(leadId, { endedAt: take.at });
      } catch (error) {
        failures.push(`Run or lead closure: ${String(error)}`);
      }
      for (const id of cleanup.terminals) {
        if (closed.has(id)) continue;
        try {
          if (await terminals.alive(id)) await terminals.close(id);
          closed.add(id);
        } catch (error) {
          failures.push(`Terminal ${id}: ${String(error)}`);
        }
      }
      if (!failures.length || closed.size !== cleanup.closed.length) await items.withFlowLock(async (save) => {
        const current = await items.routeSnapshot(itemId);
        const flow = current?.item.flow;
        const marker = flow?.takenOver;
        if (!current || !flow || marker?.cleanup?.operationId !== operationId) return;
        await save(itemId, { ...flow, takenOver: { ...marker, cleanup: { ...marker.cleanup, closed: [...closed], finished: !failures.length } } },
          current.item.status, clock(), { expectedRevision: current.revision });
      }).catch((error) => { failures.push(`Cleanup acknowledgement: ${String(error)}`); });
      return failures;
    });
  }

  async function committed(input: PreparedOwnerAction, operationId: string, observedAt: string): Promise<{ record: ApprovalJournalRecord; routeFailure?: string } | null> {
    const snapshot = await items.routeSnapshot(input.itemId);
    const flow = snapshot?.item.flow;
    let at = observedAt;
    let message: string;
    let worktreePath: string | undefined;
    let workspaceId: string | undefined;
    let routeFailure: string | undefined;
    switch (input.name) {
      case "take-over": {
        const marker = flow?.takenOver;
        if (marker?.cleanup?.operationId !== operationId) return null;
        at = marker.at;
        worktreePath = marker.worktreePath ?? undefined;
        workspaceId = marker.cleanup.workspaceId ?? undefined;
        message = "Item taken over";
        break;
      }
      case "retry":
        if (!flow?.appliedRetryAuthorizationIds.includes(operationId)) return null;
        message = "Retry accepted";
        break;
      case "route": {
        const route = await items.routeReceipt(input.itemId, routeOperation(input, operationId));
        if (!route) return null;
        at = route.at;
        if (route.outcome.outcome !== "routed") routeFailure = route.outcome.reason;
        message = routeFailure ? "Route not accepted" : "Item routed";
        break;
      }
      case "answer": {
        const saved = ({ action, data }: { action: string; data?: Record<string, unknown> | null }) =>
          action === "decided" && data?.operationId === operationId && data.answer === input.answer;
        let before: string | undefined;
        let found = false;
        // The answer and its event are saved together, and the event reaches the log later. Look at what still waits first:
        // an event only ever moves from there to the log, so this order cannot miss it.
        for await (const { itemId, entry } of items.pendingFlowEvents()) {
          if (itemId === input.itemId && saved(entry.event)) { at = entry.at; found = true; break; }
        }
        if (!found) do {
          const page = await events.list({ itemId: input.itemId, scope: { projectId: input.projectId }, kind: ["decision"], before, limit: 200 });
          const event = page.events.find(saved);
          if (event) { at = event.at; found = true; break; }
          before = page.nextBefore ?? undefined;
        } while (before);
        if (!found) return null;
        message = "Decision answered";
        break;
      }
    }
    return { routeFailure, record: { projectId: input.projectId, last: { actionId: operationId, cardId: input.cardId, at, message, undoable: false, undoUntil: null,
      ...(worktreePath && { worktreePath }), ...(workspaceId && { workspaceId }) } } };
  }

  async function perform(input: PreparedOwnerAction, owner: ApprovalOwnerOperation): Promise<ApprovalResult> {
    try {
      if (owner.principal.type !== "owner" || owner.projectId !== input.projectId) throw new ApprovalActionRefused("not-owner", "Owner verification is required for this project.");
      const { operationId } = owner;
      const at = clock();
      const result = await journal.transact(async (tx) => {
        await tx.prepare(operationId, input);
        const replay = tx.committed(operationId);
        if (replay) return { entry: replay, routeFailure: input.name === "route" ? (await committed(input, operationId, at))?.routeFailure : undefined };
        let failure: unknown;
        try {
          switch (input.name) {
            case "retry": await gates.retry({ ...input.visit, escalatedAt: input.awaitingAt, ...(input.model !== undefined && { model: input.model }) }, owner); break;
            case "take-over": await markTakeOver(input, operationId, at); break;
            case "answer":
              if (!await engine.answerOwner(input.itemId, { projectId: input.projectId, operationId, visit: input.visit, awaitingAt: input.awaitingAt, answer: input.answer })) {
                throw new ApprovalActionRefused("stale", "This decision is not waiting at the expected revision.");
              }
              break;
            case "route": await routing.routeOwner(input.itemId, routeOperation(input, operationId)); break;
          }
        } catch (error) { failure = error; }
        const accepted = await committed(input, operationId, at);
        if (!accepted) {
          // Retry, Take over and Answer leave no intent to finish later, so any failure that committed nothing releases the journal.
          // A Route may have an open routing intent, so only a definite refusal releases it.
          const definite = failure instanceof ApprovalActionRefused || failure instanceof RouteMutationError || approvalFailure(failure).error === "stale";
          if (definite || input.name !== "route") await tx.abort(operationId);
          throw failure ?? new Error("The owner action has no committed transition.");
        }
        return { entry: await tx.commit(operationId, accepted.record), routeFailure: accepted.routeFailure, failure };
      });
      // The action is saved from here on, so nothing below may report it as failed. The engine and the next start finish what is left.
      const last = result.entry.record!.last;
      const report = (error: unknown) => log?.(`${last.message} (${operationId}), but its follow-up did not finish: ${String(error)}`);
      await journal.mirror(result.entry).catch(report); // Only a copy of the journal; the next start writes it again.
      if (result.failure !== undefined) report(result.failure);
      if (result.routeFailure) return { ok: false, error: "unsupported", message: result.routeFailure };
      if (input.name !== "take-over") {
        return { ok: true, message: result.failure === undefined ? last.message : `${last.message}; some follow-up work is still pending`, last };
      }
      const cleanupFailures = await cleanupTakeOver(input.itemId).catch((error) => [`Cleanup: ${String(error)}`]);
      await engine.recover().catch((error) => { cleanupFailures.push(`Owner audit: ${String(error)}`); });
      return { ok: true, message: cleanupFailures.length ? "Item taken over; cleanup is incomplete" : last.message, last,
        worktreePath: last.worktreePath, workspaceId: last.workspaceId, ...(cleanupFailures.length && { cleanupFailures }) };
    } catch (error) {
      return error instanceof RouteMutationError ? { ok: false, error: "stale", message: error.message } : approvalFailure(error);
    }
  }

  async function recover(): Promise<void> {
    const entry = await journal.transact(async (tx) => {
      const pending = tx.pending();
      if (!pending) return null;
      const parsed = ownerAction.safeParse(pending.payload);
      if (!parsed.success) return null;
      await engine.recover();
      const accepted = await committed(parsed.data, pending.operationId, clock());
      if (accepted) return tx.commit(pending.operationId, accepted.record);
      await tx.abort(pending.operationId);
      return null;
    });
    if (entry) await journal.mirror(entry);
    for (const item of await items.all()) {
      const cleanup = item.flow?.takenOver?.cleanup;
      if (!cleanup || cleanup.finished || item.flow?.takenOver?.reason === "stopped") continue;
      for (const failure of await cleanupTakeOver(item.id)) log?.(`Take over ${item.id}: ${failure}`);
    }
  }

  return { perform, recover };
}
