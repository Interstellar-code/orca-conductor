import { isAbsolute } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { isChatHandle } from "../shared/agents";
import { stopSummary, type Run, type StopBinding, type StopCheckpoint, type StopEndpoint, type StopReceipt, type StopSummary, type StopTarget } from "../shared/collab";
import { currentVisit, itemLabel, REOPEN_RUN_ID } from "../shared/work-items";
import type { WorkspaceRow } from "./adapter";
import { endRunByOwner, type ApprovalOwnerOperation } from "./approval-actions";
import { sameStopLead, type LeadSession, type Store } from "./store";
import type { FlowSave, RouteSnapshot, WorkItems } from "./work-items";
import { isRoleAdmissionUnreceipted, isRoleAdmissionWaiting } from "./role-start-check";
import type { IntakeService } from "./intake";
import type { RoutingService } from "./routing";
import type { FactoryWriter } from "./factory-writer";

const duplicateInput = z.strictObject({
  itemId: z.string().min(1), operationId: z.string().trim().min(1).max(128), expectedRevision: z.int().nonnegative(),
  answer: z.enum(["duplicate", "not-a-duplicate"]), ofRef: z.string().min(1).optional(),
});

export type DuplicateAnswer = z.infer<typeof duplicateInput>;

export function duplicateOwner(items: WorkItems, intake: Pick<IntakeService, "closeHeldDuplicate">,
  routing: Pick<RoutingService, "routeIntake">, writer: Pick<FactoryWriter, "recordOnce">, clock: () => string) {
  return async (input: DuplicateAnswer) => {
    const { itemId, ...answer } = duplicateInput.parse(input);
    const snapshot = await items.routeSnapshot(itemId);
    const item = snapshot?.item;
    const duplicate = item?.duplicate;
    if (!snapshot || !item?.projectId || !duplicate) throw new Error("Missing duplicate review.");
    const { projectId } = item;
    const key = `duplicate:${itemId}:${answer.operationId}`;
    const release = () => routing.routeIntake(itemId, projectId, key);
    const publish = () => items.replayFlowEvents((id, event, at) => writer.recordOnce(id, event, at));
    const prior = duplicate.review;
    const replay = prior?.operationId === answer.operationId;
    if (prior && (replay || prior.phase === "closed" || prior.phase === "released")) {
      const { phase, ...original } = prior;
      if (!isDeepStrictEqual(answer, original)) throw new Error("Duplicate review already answered.");
      await publish();
      if (phase === "released") await release();
      if (phase === "released" || phase === "closed") return { ok: true as const };
    }
    const closing = answer.answer === "duplicate";
    if ((!replay && snapshot.revision !== answer.expectedRevision) || item.flow?.awaiting?.code !== "duplicate-suspected"
      || (closing ? !answer.ofRef || !duplicate.candidates.includes(answer.ofRef) : answer.ofRef !== undefined)) {
      throw new Error("The duplicate review changed.");
    }
    let reserved = false;
    async function reserve() {
      const at = clock();
      await items.setFlowState(itemId, closing ? item!.flow : null, closing ? "needs" : "open", at, {
        expectedRevision: answer.expectedRevision,
        ...(!closing && { route: null }),
        duplicate: { ...duplicate!, review: { ...answer, phase: closing ? "reserved" : "released" } },
        events: [{ operationId: key, at, event: {
          kind: "you", actor: "user", action: closing ? "duplicate-confirmed" : "duplicate-rejected",
          text: closing ? "Duplicate confirmed" : "Not a duplicate", itemId, projectId,
        } }],
      });
      reserved = true;
    }
    if (!closing) {
      if (prior) await intake.closeHeldDuplicate(item, prior.ofRef!, reserve, { action: "release", key });
      else await reserve();
      await publish();
      await release();
      return { ok: true as const };
    }
    let closed = false;
    try {
      await intake.closeHeldDuplicate(item, answer.ofRef!, reserve, { action: replay ? "reconcile" : "close", key });
      closed = true;
    } finally {
      if (reserved || closed) {
        await items.withFlowLock(async save => {
          const latest = await items.routeSnapshot(itemId);
          const review = latest?.item.duplicate?.review;
          if (!latest || latest.item.projectId !== projectId || latest.item.duplicate?.decisionId !== duplicate.decisionId
            || !isDeepStrictEqual(latest.item.sourceRef, item.sourceRef) || !review
            || !isDeepStrictEqual(review, { ...answer, phase: review.phase })) throw new Error("Duplicate review changed during close.");
          if (review.phase === "closed") return;
          const at = clock();
          await save(itemId, closed ? null : latest.item.flow, closed ? "ended" : "needs", at, {
            expectedRevision: latest.revision,
            duplicate: { ...latest.item.duplicate, review: { ...answer, phase: closed ? "closed" : "failed" } },
            events: [{ operationId: `${key}:${closed ? "github" : "failed"}`, at, event: {
              kind: "github", actor: "github", action: closed ? "issue-closed" : "close-failed",
              text: closed ? "Duplicate issue closed" : "Issue close not confirmed", itemId, projectId,
            } }],
          });
        });
        await publish();
      }
    }
    return { ok: true as const };
  };
}

const input = z.strictObject({ runId: z.string().regex(REOPEN_RUN_ID) });
type PreparedStop = { binding: StopBinding; revision?: number; verified?: StopEndpoint[] };
export interface BoardOwner {
  prepare(input: unknown): Promise<PreparedStop>;
  execute(prepared: PreparedStop, owner: ApprovalOwnerOperation): Promise<StopResult>;
  confirmCleanup(input: unknown): Promise<StopResult>;
  recover(): Promise<void>;
}
export type StopResult = (StopSummary & { ok: true }) | { ok: false; code: "refused" | "status-unknown"; error: string };
export type StopReview = { runId: string; title: string; project: string; worktreePath: string };

export class StopRefused extends Error {}

export interface StopCleanupPort {
  verifyTerminal?(target: Extract<StopEndpoint, { kind: "terminal" }>, binding: StopBinding): Promise<void>;
  isTerminalLive?(target: Extract<StopEndpoint, { kind: "terminal" }>): Promise<boolean>;
  // Probe the exact generation, not merely a matching terminal id, an idle state, or absence from a capped list.
  probe(target: StopEndpoint, binding: StopBinding): Promise<"live" | "owned-dispatch" | "attached-dispatch" | "gone" | { reason: string }>;
  // Recheck identity at the effect boundary too: a successful probe is not a lease on the handle.
  interrupt(target: Extract<StopEndpoint, { kind: "dispatch" | "terminal" }>, binding: StopBinding): Promise<"closed" | "gone" | { reason: string }>;
  fenceAttached(target: Extract<StopEndpoint, { kind: "dispatch" }>, binding: StopBinding): Promise<"settled" | "gone" | { reason: string }>;
}

type StopDeps = {
  store: Store;
  items: Pick<WorkItems, "routeSnapshot" | "withFlowLock">;
  workspaces(): Promise<readonly WorkspaceRow[]>;
  cleanup: StopCleanupPort;
  clock(): string;
  log?(message: string): void;
  reconcileRoleWait?(runId: string, role: string, stopOperationId: string): Promise<boolean>;
};

function stopTargetKey({ kind, id }: StopEndpoint): string { return `${kind}:${id}`; }

function itemBinding(snapshot: RouteSnapshot | undefined, run: Run, binding: StopBinding): StopBinding["item"] {
  const item = snapshot?.item;
  const flow = item?.flow;
  const effect = flow?.pendingEffect;
  const visit = item && currentVisit(item);
  const receipt = snapshot?.launch?.receipt;
  if (!snapshot?.visit || !item || item.id !== run.itemId || item.projectId !== binding.projectId
    || item.status === "ended" || item.status === "shipped" || snapshot.gateIntent || !flow?.visit || flow.takenOver
    || !visit || !run.factoryVisit || run.factoryVisit.blockId !== visit.stage || run.factoryVisit.visitAt !== visit.at
    || effect?.type !== "start-stage" || !effect.started || effect.visit !== flow.visit || effect.block !== visit.stage
    || effect.workstream !== visit.workstream || flow.block !== visit.stage || flow.workstream !== visit.workstream
    || run.block !== visit.stage || run.workstream !== visit.workstream
    || snapshot.launch?.effectId !== effect.id || snapshot.launch.visit !== flow.visit || receipt?.kind !== "stage"
    || receipt.leadId !== binding.leadId || receipt.workspacePath !== binding.worktreePath
    || (flow.workspacePath && flow.workspacePath !== binding.worktreePath) || (item.workspacePath && item.workspacePath !== binding.worktreePath)
    || (item.workspaceId && item.workspaceId !== binding.workspaceId)) return;
  const ids = [flow.awaiting?.runId, visit.runId, receipt.runId].filter(Boolean);
  if (!ids.length || ids.some((id) => id !== run.id)) return;
  return { id: item.id, ordinal: snapshot.visit.ordinal, workstream: visit.workstream, block: visit.stage, visit: flow.visit, visitAt: visit.at, effectId: effect.id };
}

function exactPark(snapshot: RouteSnapshot, stop: StopCheckpoint): boolean {
  const { item, leadId, runId, workspaceId, worktreePath, projectId } = stop.binding;
  const marker = snapshot.item.flow?.takenOver;
  const cleanup = marker?.cleanup;
  const visit = currentVisit(snapshot.item);
  return !!item && snapshot.item.projectId === projectId && snapshot.item.id === item.id && snapshot.visit?.ordinal === item.ordinal
    && snapshot.item.flow?.visit === item.visit && visit?.at === item.visitAt && visit.stage === item.block && visit.workstream === item.workstream
    && marker?.reason === "stopped" && marker.worktreePath === worktreePath && cleanup?.operationId === stop.operationId
    && cleanup.runId === runId && cleanup.leadId === leadId && cleanup.workspaceId === workspaceId;
}

export function createBoardOwner({ store, items, workspaces, cleanup, clock, log, reconcileRoleWait }: StopDeps): BoardOwner {
  const draining = new Map<string, Promise<Run>>();
  function targets(run: Run, lead: LeadSession): StopEndpoint[] {
    const selected = new Map<string, StopEndpoint>();
    const add = (target: StopEndpoint) => { selected.set(stopTargetKey(target), target); };
    for (const member of run.members) {
      if (member.closedAt) continue;
      const record = store.member(member.agentId);
      const origin = record?.launchedFor;
      const dedicated = record?.acceptedLaunch && record.leadTerminalId === lead.terminalId && origin?.runId === run.id
        && origin.runCreatedAt === run.createdAt && origin.leadCreatedAt === lead.createdAt;
      add({ kind: isChatHandle(member.agentId) || record?.surface === "chat" ? "chat" : "terminal", id: member.agentId,
        name: member.title, ...(dedicated && { createdAt: record.createdAt, launchId: origin.launchId, incarnationId: record.incarnationId }) });
      if (record?.dispatchedFor === run.id && record.dispatchId && record.orcaRunId && (record.orcaTaskId || record.followUpOfDispatch)) {
        add({ kind: "dispatch", id: record.dispatchId, name: member.title, agentId: member.agentId, orcaRunId: record.orcaRunId,
          taskId: record.orcaTaskId, followUpOf: record.followUpOfDispatch });
      }
    }
    add({ kind: isChatHandle(lead.terminalId) ? "chat" : "terminal", id: lead.terminalId, name: "Team lead",
      createdAt: lead.createdAt, launchId: lead.launchId, sessionId: lead.agentSessionId, incarnationId: lead.incarnationId });
    for (const record of store.members()) {
      const origin = record.launchedFor;
      if (!record.acceptedLaunch || origin?.runId !== run.id || origin.runCreatedAt !== run.createdAt || origin.leadCreatedAt !== lead.createdAt
        || run.members.some((member) => member.agentId === record.terminalId)) continue;
      add({ kind: record.surface === "chat" || isChatHandle(record.terminalId) ? "chat" : "terminal", id: record.terminalId,
        name: record.title, createdAt: record.createdAt, launchId: origin.launchId, incarnationId: record.incarnationId });
    }
    for (const [role, check] of Object.entries(run.startChecks ?? {})) {
      if (check.state === "running") add({ kind: "role-check", id: `${role}:${check.at}:${check.tries}`, name: `Role start check: ${role}`, token: check.token });
    }
    for (const effect of run.pendingAgentEffects ?? []) add(effect);
    // Attached dispatches are fenced only after their separately verified terminal exits.
    return [...selected.values()].sort((a, b) => Number(a.kind === "dispatch") - Number(b.kind === "dispatch"));
  }

  function current(runId: string): { run: Run; binding: StopBinding } {
    const run = store.get(runId);
    if (!run) throw new StopRefused("The active run was not found.");
    if (run.stop || run.status !== "active") throw new StopRefused("The run has already ended or is stopping.");
    const lead = store.lead(run.leadAgentId);
    if (!lead || lead.endedAt || !lead.projectId || !lead.workspaceId || !isAbsolute(lead.path)
      || run.leadCreatedAt !== lead.createdAt || lead.workspaceId !== run.workspaceId
      || (run.projectId && run.projectId !== lead.projectId) || store.leadRun(lead.terminalId, false) !== run
      || (run.itemId ? lead.factory?.itemId !== run.itemId || run.projectId !== lead.projectId : !!lead.factory)) {
      throw new StopRefused("The run no longer has the same lead and workspace binding.");
    }
    return { run, binding: { runId, runCreatedAt: run.createdAt, leadId: lead.terminalId, leadCreatedAt: lead.createdAt,
      leadSessionId: lead.agentSessionId, projectId: lead.projectId, workspaceId: lead.workspaceId, worktreePath: lead.path } };
  }

  async function checkWorkspace(binding: StopBinding) {
    if (!(await workspaces()).some(({ id, path, projectId, hostId }) => id === binding.workspaceId && path === binding.worktreePath
      && projectId === binding.projectId && hostId === "local")) throw new StopRefused("The exact local workspace is unavailable.");
  }

  async function prepare(raw: unknown): Promise<PreparedStop> {
    const parsed = input.safeParse(raw);
    if (!parsed.success) throw new StopRefused("Select one exact run id.");
    const { run, binding } = current(parsed.data.runId);
    let revision: number | undefined;
    if (run.itemId) {
      const snapshot = await items.routeSnapshot(run.itemId);
      binding.item = itemBinding(snapshot, run, binding);
      if (!binding.item) throw new StopRefused("The current item visit no longer matches this run.");
      revision = snapshot!.revision;
    }
    await checkWorkspace(binding);
    const checked = await verifyTargets(run, binding);
    return { binding, revision, verified: checked };
  }

  async function verifyTargets(run: Run, binding: StopBinding) {
    if (!cleanup.verifyTerminal) return;
    const lead = store.lead(binding.leadId);
    if (!sameStopLead(lead, binding)) throw new StopRefused("The lead session changed.");
    const listed = targets(run, lead);
    for (const target of listed) {
      if (target.kind === "launch") {
        if (store.agentEffectOpen(target.id)) throw new StopRefused(`${target.name} is still in progress.`);
        continue; // Stop reports it as unconfirmed; the owner then accounts for it.
      }
      if (target.kind === "role-check") throw new StopRefused(`${target.name} is still running.`);
      if (target.kind !== "dispatch" && (target.kind !== "terminal" || !target.launchId)) {
        throw new StopRefused(`${target.name} is not a dedicated terminal launched for this run.`);
      }
      if (target.kind === "terminal" && !target.incarnationId) {
        throw new StopRefused(`${target.name}: No terminal identity was recorded at launch.`);
      }
    }
    await Promise.all(listed.map(async (target) => {
      if (target.kind === "launch") return;
      try {
        if (target.kind === "terminal") return await cleanup.verifyTerminal!(target, binding);
        const state = await cleanup.probe(target, binding);
        if (state !== "attached-dispatch" && state !== "gone") throw new Error(typeof state === "object" ? state.reason : "Dispatch ownership was not verified.");
      } catch (error) { throw new StopRefused(`${target.name}: ${error instanceof Error ? error.message : String(error)}`); }
    }));
    return listed;
  }

  function update(runId: string, operationId: string, change: (stop: StopCheckpoint) => StopCheckpoint): Promise<Run> {
    return store.mutate(runId, (run) => {
      const stop = change(run.stop!);
      return stop === run.stop ? run : { ...run, stop };
    }, { stopOperationId: operationId });
  }

  /** The caller holds the item lock. Keep all host operations outside it. */
  async function parkAndClose(run: Run, save: FlowSave, snapshot: RouteSnapshot | undefined): Promise<Run> {
    const stop = run.stop!;
    const { operationId, approvedAt, binding } = stop;
    const bound = binding.item!;
    if (!snapshot || (!exactPark(snapshot, stop) && !isDeepStrictEqual(bound, itemBinding(snapshot, run, binding)))) {
      throw new Error("The approved item visit cannot be parked safely.");
    }
    if (!exactPark(snapshot, stop)) {
      await save(bound.id, { ...snapshot.item.flow!, takenOver: { at: approvedAt, worktreePath: binding.worktreePath, reason: "stopped",
        cleanup: { operationId, runId: run.id, leadId: binding.leadId, workspaceId: binding.workspaceId, terminals: [], closed: [], finished: false },
      } }, "needs", approvedAt, { expectedRevision: snapshot.revision, events: [{ operationId: `stop:${operationId}`, at: approvedAt,
        event: { kind: "you", action: "stopped", actor: "user", text: `You stopped the run for ${itemLabel(snapshot.item)}`, runId: run.id, data: { operationId } },
      }] });
    }
    return endRunByOwner(store, run.id, { reason: "stopped", operationId });
  }

  async function attempt(target: StopTarget, stop: StopCheckpoint): Promise<Exclude<StopReceipt, "owner-confirmed"> | { reason: string }> {
    if (target.kind === "launch") return { reason: "Orca has not returned the exact launch or dispatch identity." };
    const { binding } = stop;
    const liveLead = store.lead(binding.leadId);
    if (target.id === binding.leadId && liveLead && !sameStopLead(liveLead, binding)) {
      return { reason: "This handle now belongs to a different lead session." };
    }
    const state = await cleanup.probe(target, binding);
    if (state === "gone" || typeof state === "object") return state;
    if (target.kind === "terminal" && target.launchId && state === "live") return cleanup.interrupt(target, binding);
    if (target.kind === "dispatch" && state === "owned-dispatch") return cleanup.interrupt(target, binding);
    if (target.kind === "dispatch" && state === "attached-dispatch") {
      const terminal = stop.targets.find((candidate) => candidate.kind === "terminal" && candidate.id === target.agentId);
      if (terminal?.receipt === "closed" || terminal?.receipt === "gone") return cleanup.fenceAttached(target, binding);
      return { reason: "The attached agent has not been confirmed gone." };
    }
    const reason = target.kind === "role-check" ? "The role check is still running; Stop does not close command terminals."
      : target.kind === "chat" ? "No verified scoped interruption is available for this chat."
      : "This is not a verified dedicated agent endpoint for this run.";
    return { reason };
  }

  async function drain(initial: Run): Promise<Run> {
    let run = initial;
    if (run.stop!.phase === "claimed") {
      const item = run.stop!.binding.item;
      run = item ? await items.withFlowLock(async (save) => parkAndClose(run, save, await items.routeSnapshot(item.id)))
        : await endRunByOwner(store, run.id, { reason: "stopped", operationId: run.stop!.operationId });
    }
    const { operationId, binding, approvedAt } = run.stop!;
    if (run.stop!.phase === "closed") {
      await store.endStopLead(binding, approvedAt);
      run = await update(run.id, operationId, (stop) => ({ ...stop, phase: "lead-ended" }));
    }
    if (run.stop!.phase !== "lead-ended") return run;
    for (const target of run.stop!.targets) {
      if (target.receipt) continue;
      const key = stopTargetKey(target);
      const result = await attempt(target, run.stop!).catch((error: unknown) => ({ reason: error instanceof Error ? error.message : String(error) }));
      run = await update(run.id, operationId, (stop) => {
        const entry = stop.targets.find((candidate) => stopTargetKey(candidate) === key);
        if (!entry || entry.receipt) return stop;
        const next = result === "closed" || result === "gone" || result === "settled" ? { ...entry, receipt: result, failure: undefined }
          : { ...entry, failure: result?.reason || "Orca did not confirm the endpoint's state." };
        return next.failure && next.failure === entry.failure ? stop
          : { ...stop, targets: stop.targets.map((candidate) => candidate === entry ? next : candidate) };
      });
    }
    return finish(run);
  }

  async function finish(run: Run): Promise<Run> {
    for (const [role, check] of Object.entries(run.startChecks ?? {})) {
      if (!isRoleAdmissionUnreceipted(check)) continue;
      if (!isRoleAdmissionWaiting(check) || !reconcileRoleWait || !await reconcileRoleWait(run.id, role, run.stop!.operationId)) return store.get(run.id) ?? run;
      run = store.get(run.id) ?? run;
    }
    if (run.stop!.targets.some((target) => !target.receipt)) return run;
    const { operationId, binding } = run.stop!;
    if (binding.item) await items.withFlowLock(async (save) => {
      const snapshot = await items.routeSnapshot(binding.item!.id);
      if (!snapshot || !exactPark(snapshot, run.stop!)) return; // It may already have been returned after an earlier acknowledgement.
      const flow = snapshot.item.flow!;
      const marker = flow.takenOver!;
      if (!marker.cleanup!.finished) await save(snapshot.item.id, { ...flow, takenOver: { ...marker, cleanup: { ...marker.cleanup!, finished: true } } },
        snapshot.item.status, clock(), { expectedRevision: snapshot.revision });
    });
    return update(run.id, operationId, (stop) => ({ ...stop, phase: "complete" }));
  }

  function resume(run: Run): Promise<Run> {
    const existing = draining.get(run.id);
    if (existing) return existing;
    const pending = drain(run).finally(() => draining.delete(run.id));
    draining.set(run.id, pending);
    return pending;
  }

  async function execute(prepared: PreparedStop, owner: ApprovalOwnerOperation): Promise<StopResult> {
    const { binding } = prepared;
    const { operationId } = owner;
    try {
      if (owner.principal.type !== "owner" || owner.principal.via !== "panel" || owner.projectId !== binding.projectId) {
        throw new StopRefused("Verified dashboard owner authority is required for this run.");
      }
      const { run, binding: selected } = current(binding.runId);
      const { item: bound, ...base } = binding;
      if (!isDeepStrictEqual(selected, base) || (run.itemId ?? undefined) !== bound?.id) {
        throw new StopRefused("The run's binding changed. Review it again.");
      }
      await checkWorkspace(binding);
      const checked = await verifyTargets(run, binding);
      if (!isDeepStrictEqual(checked, prepared.verified)) throw new StopRefused("The run's agents changed. Review it again.");
      const claim = () => store.claimStop(binding, operationId, clock(), (current, lead) => {
        const latest = targets(current, lead);
        if (!checked) return latest;
        if (!isDeepStrictEqual(checked, latest)) throw new StopRefused("The run's agents changed. Review it again.");
        return checked;
      });
      const claimed = bound ? await items.withFlowLock(async (save) => {
        const snapshot = await items.routeSnapshot(bound.id);
        if (snapshot?.revision !== prepared.revision || !isDeepStrictEqual(bound, itemBinding(snapshot, run, binding))) {
          throw new StopRefused("The current item visit changed. Review it again.");
        }
        const accepted = await claim();
        return accepted.stop?.operationId === operationId ? parkAndClose(accepted, save, snapshot) : accepted;
      }) : await claim();
      if (claimed.stop?.operationId !== operationId) throw new StopRefused("The run changed or was already stopping.");
      const ended = await resume(claimed);
      return { ok: true, ...stopSummary(ended.stop!) };
    } catch (error) {
      if (error instanceof StopRefused) return { ok: false, code: "refused", error: error.message };
      log?.(`Stop ${binding.runId}: ${String(error)}`);
      const saved = store.get(binding.runId);
      if (saved?.stop?.operationId === operationId && saved.status === "closed") return { ok: true, ...stopSummary(saved.stop) };
      return { ok: false, code: "status-unknown", error: "Could not confirm Stop. Read the run again; do not resubmit it." };
    }
  }

  async function confirmCleanup(raw: unknown): Promise<StopResult> {
    const parsed = input.safeParse(raw);
    const refused = (error: string): StopResult => ({ ok: false, code: "refused", error });
    if (!parsed.success) return refused("Select one exact run id.");
    const { runId } = parsed.data;
    const stop = store.get(runId)?.stop;
    if (!stop || !stopSummary(stop).canConfirmCleanup) return refused("There is no attempted cleanup to confirm.");
    if (draining.has(runId)) return refused("Cleanup is still being checked. Try again in a moment.");
    const pending = (async () => {
      for (const [role, check] of Object.entries(store.get(runId)?.startChecks ?? {})) {
        if (isRoleAdmissionUnreceipted(check) && (!isRoleAdmissionWaiting(check) || !reconcileRoleWait || !await reconcileRoleWait(runId, role, stop.operationId))) {
          throw new StopRefused("The role command admission is still pending.");
        }
      }
      const currentStop = store.get(runId)?.stop;
      if (!currentStop || currentStop.operationId !== stop.operationId) throw new StopRefused("The cleanup targets changed. Review them again.");
      const remaining = currentStop.targets.filter((target) => !target.receipt);
      for (const target of remaining) {
        if (target.kind === "launch") {
          if (store.agentEffectOpen(target.id)) throw new StopRefused(`${target.name} is still in progress.`);
          continue;
        }
        const state = target.kind === "terminal" && cleanup.isTerminalLive ? await cleanup.isTerminalLive(target)
          : await cleanup.probe(target, stop.binding);
        if (state === true || state === "live" || state === "owned-dispatch") {
          throw new StopRefused(`${target.name} is still live. Close it before confirming cleanup.`);
        }
      }
      for (const target of remaining) {
        if (target.kind === "dispatch") await cleanup.fenceAttached(target, stop.binding).catch(() => undefined);
      }
      const run = await store.mutate(runId, (current) => {
        if (current.stop !== currentStop) throw new StopRefused("The cleanup targets changed. Review them again.");
        return { ...current, pendingAgentEffects: undefined, stop: { ...currentStop,
          targets: currentStop.targets.map((target) => target.receipt ? target : { ...target, receipt: "owner-confirmed", failure: undefined }),
        } };
      }, { stopOperationId: stop.operationId });
      return finish(run);
    })().finally(() => draining.delete(runId));
    draining.set(runId, pending);
    try { return { ok: true, ...stopSummary((await pending).stop!) }; }
    catch (error) {
      if (error instanceof StopRefused) return refused(error.message);
      log?.(`Confirm Stop cleanup ${runId}: ${String(error)}`);
      return { ok: false, code: "status-unknown", error: "Could not confirm cleanup. Check the run again." };
    }
  }

  async function recover(): Promise<void> {
    for (const run of store.allRuns()) {
      if (!run.stop) continue;
      if (run.stop.phase === "complete") {
        for (const [role, check] of Object.entries(run.startChecks ?? {})) {
          if (isRoleAdmissionWaiting(check)) await reconcileRoleWait?.(run.id, role, run.stop.operationId).catch((error: unknown) => log?.(`Stop ${run.id} role recovery: ${String(error)}`));
        }
      } else await resume(run).catch((error: unknown) => log?.(`Stop ${run.id} recovery: ${String(error)}`));
    }
  }

  return { prepare, execute, confirmCleanup, recover };
}
