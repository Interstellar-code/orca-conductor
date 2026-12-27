import { ApprovalError, type ApprovalPrincipal } from "../shared/approvals";
import { isDeepStrictEqual } from "node:util";
import { step, type FlowSet, type StepResult } from "../shared/engine";
import { approvalKindFor, gateRequiresApproval, roundLabel } from "../shared/gates";
import { isCreditRetry, isHeldForOwner, qualifiedBlockKey, type ItemFlow, type PlanImportProof, type ReplacementIntent } from "../shared/item-flow";
import type { ModelRef } from "../shared/collab";
import { compareTimestamps, currentVisit, itemLabel, type WorkItem } from "../shared/work-items";
import { qualifyFlowTarget, type Flow, type FlowBlock } from "../shared/workstream-flow";
import type { ApprovalGateExpectation, ApprovalGateVisit, ReviewedGatePlan, WaitingApprovalGate } from "./approval-queue";
import type { ApprovalService } from "./approvals";
import type { EngineProject } from "./engine";
import type { FactoryState } from "./factory-state";
import type { FactoryWriter, FactoryWriteEvent } from "./factory-writer";
import { noteGateWait } from "./gate-wait";
import { eligibleModels, leadRuntime, modelKey, parseModelKey, resolveFallback, type LimitLookup } from "./fallback";
import { startHold } from "./start-hold";
import type { ModelChoice } from "./model-choices";
import { verifyStageBinding } from "./stage-runner";
import type { LeadSession, Store } from "./store";
import { readPlanDigest } from "./plan-import";
import type { FlowLease, FlowSave, GateActionIntent, GateActionReceipt, RouteSnapshot, WorkItems } from "./work-items";
import { mergeText, readWorktreeWork } from "./worktree-work";

type GateProject = EngineProject;
type GateBlock = Extract<FlowBlock, { kind: "gate" }>;

interface GateServiceDeps {
  items: WorkItems;
  state: Pick<FactoryState, "isPaused">;
  writer: Pick<FactoryWriter, "recordOnce">;
  approvals: Pick<ApprovalService, "checkFactoryGate" | "hasFactoryGateBinding" | "grantAndPassFactoryGate" | "checkFactoryPlanRevocation" | "revokeUnusedFactoryPlan" | "recover">;
  project(projectId: string): Promise<GateProject | null>;
  clock(): string;
  retryModels?: ReturnType<typeof createRetryModels>;
  runs?: Pick<Store, "get" | "leadRun" | "newId" | "mutate">;
}

type GateVisit = ApprovalGateVisit & { expected?: ApprovalGateExpectation };

interface OwnerOperation {
  projectId: string;
  operationId: string;
  principal: ApprovalPrincipal;
}

type Decision = { decision: "changes"; note: string }
  | { decision: "approved"; approvalId: string; note?: string };

interface RejectedBuild {
  itemId: string;
  projectId: string;
  effectId: string;
  visit: string;
  detail: string;
}

type ReviewPlan = (item: WorkItem, project: GateProject) => Promise<{ proof: PlanImportProof | null; detail: string }>;
interface Retry extends GateVisit { escalatedAt: string; model?: string }
interface Reopen extends GateVisit { actionId: string }

type Mutation = { save: FlowSave; lease: FlowLease; snapshot: RouteSnapshot; project: GateProject; at: string; holdReason: FlowSet["holdReason"] };

class AbortedStaleGate extends ApprovalError {
  constructor() { super("APPROVAL_DIGEST_MISMATCH"); }
}

function assertVisit(item: WorkItem, { workstream, block, visit, visitAt }: GateVisit) {
  const flow = item.flow;
  const open = currentVisit(item);
  if (!flow || flow.terminal || flow.takenOver || flow.workstream !== workstream || flow.block !== block || flow.visit !== visit
    || open?.workstream !== workstream || open.stage !== block || open.at !== visitAt) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
  return flow;
}

function gateIn(project: GateProject, { workstream, block }: Pick<GateVisit, "workstream" | "block">) {
  const loaded = project.flows[workstream];
  if (!loaded || "error" in loaded) throw new ApprovalError("APPROVAL_UNREADABLE", "The project's current flow is unavailable.");
  const gate = loaded.flow.blocks.find(({ id }) => id === block);
  if (gate?.kind !== "gate") throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
  return { gate, graph: loaded.flow };
}

function resolvedGateDestination(project: GateProject, graph: Flow, gate: GateBlock, workstream: string, branch: "approved" | "changes") {
  const edge = graph.links.find(({ from, on }) => from === gate.id && on === branch);
  if (!edge) return null;
  const target = qualifyFlowTarget(workstream, edge.to);
  const loaded = project.flows[target.workstream];
  const block = loaded && "flow" in loaded ? loaded.flow.blocks.find(({ id }) => id === target.block) : undefined;
  if (!block) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "The gate's destination is unavailable.");
  const ship = branch === "approved" && gate.purpose === "release" && block.kind === "team" && !project.settings.gates.runReleaseStage;
  return { edge, target, targetBlock: block, ship };
}

function waitingGate(item: WorkItem, visit: GateVisit) {
  const flow = assertVisit(item, visit);
  const awaiting = flow.awaiting;
  const waiting = item.status === "needs" && awaiting?.kind === "gate" && awaiting.code === "gate-waiting" && awaiting.at === visit.visitAt;
  const timedOut = item.status === "escalated" && awaiting?.kind === "escalation" && awaiting.code === "gate-timeout";
  if (flow.held || flow.pendingHandoff || flow.gateOutcome?.visit === visit.visit || (!waiting && !timedOut)) {
    throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
  }
  return { flow, awaiting, timedOut };
}

/** Project the exact outcome F9 uses for a waiting visit; callers never infer it from labels or settings. */
export function inspectApprovalGate(item: WorkItem, projectId: string, project: GateProject): WaitingApprovalGate {
  const open = currentVisit(item);
  if (!open || !item.flow?.visit) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
  const visit = { itemId: item.id, workstream: open.workstream, block: open.stage, visit: item.flow.visit, visitAt: open.at };
  const { flow, awaiting } = waitingGate(item, visit);
  const { gate, graph } = gateIn(project, visit);
  const approved = resolvedGateDestination(project, graph, gate, visit.workstream, "approved");
  if (!approved) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "This gate has no approved path.");
  const { target, targetBlock, ship } = approved;
  const continuation = ship ? { kind: "ship" as const }
    : targetBlock.kind === "team" || targetBlock.kind === "command" || targetBlock.kind === "end"
      ? { kind: targetBlock.kind, ...target, label: targetBlock.title } : null;
  const fields = { ...visit, projectId, awaitingAt: awaiting.at, title: gate.title, continuation,
    changes: resolvedGateDestination(project, graph, gate, visit.workstream, "changes") !== null };
  if (gate.purpose !== "plan") return { ...fields, purpose: gate.purpose ?? null, reviewed: null };
  return { ...fields, purpose: "plan", reviewed: reviewedGatePlan(flow, projectId) };
}

function reviewedGatePlan(flow: ItemFlow, projectId: string): ReviewedGatePlan | null {
  const proof = flow.planImport;
  return proof?.repo === projectId && proof.review === "required-passed"
    ? { repo: proof.repo, canonicalPath: proof.canonicalPath, phase: proof.phase, digest: proof.digest, review: proof.review } : null;
}

function gateReceipt(snapshot: RouteSnapshot, id: string): GateActionReceipt | undefined {
  return snapshot.gateActions && Object.hasOwn(snapshot.gateActions, id) ? snapshot.gateActions[id] : undefined;
}

function reopenCandidate(snapshot: RouteSnapshot, request: Reopen) {
  const { workstream, block, visit, visitAt, actionId } = request;
  const { item, launch } = snapshot;
  const prior = gateReceipt(snapshot, actionId);
  const flow = item.flow;
  const next = prior?.next;
  const effect = flow?.pendingEffect;
  if (snapshot.lastGateAction !== actionId || !prior || !next || next.endHere || !flow || flow.terminal || flow.takenOver
    || item.status === "shipped" || item.status === "ended" || flow.gateOutcome?.operationId !== actionId
    || prior.visit !== visit || prior.visitAt !== visitAt || prior.workstream !== workstream || prior.block !== block
    || effect?.started || launch || currentVisit(item)?.runId) return null;
  const held = flow.held?.move ?? flow.pendingHandoff;
  const before = item.visits.findIndex((entry) => entry.workstream === workstream && entry.stage === block && entry.at === visitAt);
  const after = item.visits[before + 1];
  const matches = held ? flow.visit === visit && held.source.workstream === workstream && held.source.block === block
    && held.linkId === next.linkId && held.target.workstream === next.workstream && held.target.block === next.block
    : before >= 0 && after?.leftAt === null && after.via === next.linkId && after.workstream === next.workstream && after.stage === next.block
      && effect?.visit === flow.visit && (next.visit === visit || (next.visit === flow.visit && effect?.id === next.effectId));
  return matches ? { flow, prior } : null;
}

export function canUndoGate(snapshot: RouteSnapshot, request: Reopen): boolean {
  return !snapshot.gateIntent && reopenCandidate(snapshot, request) !== null;
}

function sameAction(a: GateActionReceipt, b: GateActionReceipt): boolean {
  return a.projectId === b.projectId && a.workstream === b.workstream && a.block === b.block
    && a.visit === b.visit && a.visitAt === b.visitAt && a.kind === b.kind && a.note === b.note
    && a.requestedApprovalId === b.requestedApprovalId && a.actionId === b.actionId;
}

function replayed(snapshot: RouteSnapshot, action: GateActionReceipt): boolean {
  const prior = gateReceipt(snapshot, action.operationId);
  if (!prior) return false;
  if (!sameAction(prior, action)) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
  return true;
}

/** Automatic Plan bypass is not an owner decision and cannot create approval or Undo authority. */
export function skipOpenPlanGate(context: FlowSet, item: WorkItem): StepResult | null {
  const { flow } = item;
  const visit = currentVisit(item);
  if (context.holdReason || context.paused || item.status !== "needs" || !flow?.visit || !flow.workstream || !flow.block || flow.takenOver || flow.gateOutcome?.visit === flow.visit
    || visit?.workstream !== flow.workstream || visit?.stage !== flow.block
    || flow.awaiting?.kind !== "gate" || flow.awaiting.code !== "gate-waiting" || flow.awaiting.at !== visit.at) return null;
  const loaded = context.flows[flow.workstream];
  const gate = loaded && "flow" in loaded ? loaded.flow.blocks.find(({ id }) => id === flow.block) : undefined;
  if (gate?.kind !== "gate" || gateRequiresApproval(gate, context.settings.gates)) return null;
  const operationId = `gate-skip:${flow.visit}`;
  const result = step(context, flow, { type: "gate-resolved", authority: "worker", visit: flow.visit,
    operationId, decision: "skipped", note: "Plan approval is off" });
  if (result.state?.gateOutcome?.operationId !== operationId) return null;
  result.events.unshift({ kind: "conductor", action: "gate-skipped", actor: "conductor", itemId: item.id, projectId: item.projectId,
    at: context.at, operationId, text: `Plan approval is off, ${itemLabel(item)} went on`, meta: "factory.json gates.planApproval",
  });
  noteGateWait(context, item, result);
  return result;
}

function outcomeFor(item: WorkItem, result: StepResult, action: Pick<GateActionReceipt, "operationId" | "at">, audit: FactoryWriteEvent,
  visitAt = action.at): GateActionIntent["outcome"] {
  const flow = result.state;
  if (!flow) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
  const events = [audit];
  if (flow.held) events.push({
    kind: "conductor", action: "held", actor: "conductor",
    text: flow.held.reason === "paused" ? `${itemLabel(item)} is held: the factory is paused` : `${itemLabel(item)} is held: quiet hours`,
    data: { workstream: flow.held.next.workstream, blockId: flow.held.next.block },
  });
  for (const { operationId: _key, at: _at, ...event } of result.events) events.push(event);
  return { flow, status: flow.held ? "open" : result.status, at: visitAt, ...result.visit,
    events: events.map((event, ordinal) => ({ operationId: `gate:${action.operationId}:${ordinal}`, at: action.at,
      event: { ...event, data: { ...event.data, operationId: action.operationId } },
    })),
  };
}

function freshlyParked(item: WorkItem, flow: ItemFlow, workstream: string, gate: GateBlock, at: string): StepResult {
  const seq = flow.seq + 1;
  const visit = `${item.id}:visit:${seq}:${workstream}/${gate.id}`;
  const { gateOutcome: _prior, ...base } = flow;
  return {
    state: { ...base, seq, visit, workstream, block: gate.id, pendingHandoff: null, held: null, retry: null,
      clockFrom: flow.clockFrom && compareTimestamps(flow.clockFrom, at) > 0 ? flow.clockFrom : at,
      awaiting: { kind: "gate", code: "gate-waiting", reason: gate.title, at },
      pendingEffect: { type: "park", id: `${item.id}:${seq}:0`, visit },
    }, status: "needs", effects: [], events: [], visit: { openVisit: { workstream, stage: gate.id, note: "", via: null } },
  };
}

/**
 * The undone decision opened its target block, which spent one try there. A held or capacity-waiting continuation
 * never opened it, so nothing was spent. The fresh gate visit gives that try back instead of leaving the item a round short.
 */
function refundSpentTry(result: StepResult, flow: ItemFlow, prior: GateActionReceipt): void {
  const { next } = prior;
  if (!next || flow.held || flow.pendingHandoff || !result.state) return;
  const key = qualifiedBlockKey(next);
  const spent = result.state.tries[key] ?? 0;
  if (spent > 0) result.state = { ...result.state, tries: { ...result.state.tries, [key]: spent - 1 } };
}

function grantInput(item: WorkItem, action: GateActionReceipt, principal: ApprovalPrincipal, workspaceRoot?: string) {
  const scope = { repo: action.projectId, itemId: item.id, blockId: action.block, visitAt: action.visitAt };
  const input = { principal, scope, operationId: action.operationId, at: action.at, approvalId: action.requestedApprovalId };
  if (workspaceRoot === undefined) return input;
  const proof = item.flow?.planImport;
  if (proof?.repo !== action.projectId || proof.review !== "required-passed") {
    throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "This Plan visit has no reviewed provenance.");
  }
  return { ...input, plan: { scope: { repo: proof.repo, planPath: proof.canonicalPath, phase: proof.phase },
    digest: proof.digest, workspaceRoot } };
}

function rejectedPlanTarget(item: WorkItem, project: GateProject, { projectId, effectId, visit }: RejectedBuild) {
  const flow = item.flow;
  const effect = flow?.pendingEffect;
  const open = currentVisit(item);
  if (item.projectId !== projectId || !flow || flow.terminal || flow.takenOver || flow.awaiting?.runId || open?.runId
    || effect?.type !== "start-stage" || effect.id !== effectId || effect.visit !== visit || flow.visit !== visit
    || open?.workstream !== effect.workstream || open.stage !== effect.block || !flow.gateOutcome
    || flow.gateOutcome.decision === "changes") return;
  const workstream = effect.workstream;
  const loaded = project.flows[workstream];
  if (!loaded || "error" in loaded) return;
  const { blocks, links } = loaded.flow;
  const gate = blocks.find((candidate): candidate is GateBlock => candidate.kind === "gate" && candidate.purpose === "plan"
    && flow.gateOutcome!.visit.endsWith(`:${workstream}/${candidate.id}`)
    && links.some((link) => link.from === candidate.id && link.on === "approved" && link.to === effect.block));
  const check = gate && blocks.find((candidate) => candidate.kind === "decision" && candidate.point === "plancheck"
    && links.some((link) => link.from === candidate.id && link.on === "yes" && link.to === gate.id));
  if (gate && check?.kind === "decision") return { flow, workstream, gate, check };
}

function planCheckState(item: WorkItem, flow: ItemFlow, workstream: string, block: string, at: string, detail: string): ItemFlow {
  const { gateOutcome: _gate, planImport: _plan, ...rest } = flow;
  const seq = flow.seq + 1;
  const visit = `${item.id}:visit:${seq}:${workstream}/${block}`;
  return { ...rest, seq, visit, workstream, block, clockFrom: at,
    pendingEffect: { type: "decide", id: `${item.id}:${seq}:0`, visit },
    awaiting: { kind: "decision", code: "decision-held", point: "plancheck", reason: detail, at },
  };
}

function saveOutcome(save: FlowSave, itemId: string, revision: number, outcome: GateActionIntent["outcome"], receipt?: GateActionReceipt) {
  return save(itemId, outcome.flow, outcome.status, outcome.at, { expectedRevision: revision,
    openVisit: outcome.openVisit, closeNote: outcome.closeNote, events: outcome.events,
    ...(receipt && { gate: { kind: "complete", receipt } }),
  });
}

function revocationInput(action: GateActionReceipt, itemId: string) {
  if (!action.approvalId || !action.actionId) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
  return { repo: action.projectId, itemId, blockId: action.block, visitAt: action.visitAt,
    approvalId: action.approvalId, grantOperationId: action.actionId, operationId: action.operationId, at: action.at };
}

function failedReplacement(flow: WorkItem["flow"]) {
  const intent = flow?.replacement;
  return intent?.state === "failed" && intent.visit === flow?.visit ? intent : undefined;
}

function needsCreditPredecessor(flow: NonNullable<WorkItem["flow"]>): boolean {
  return isCreditRetry(flow.awaiting) && (flow.awaiting?.code !== "agent-off" || !!failedReplacement(flow));
}

const missingCreditPredecessor = "The limited lead could not be verified; take over before starting again.";

export function createRetryModels({ runs, stageLead, isLimited, choices }: {
  runs: Pick<Store, "dir" | "lead" | "leads">;
  stageLead(item: WorkItem, project: EngineProject): Promise<ModelRef | undefined>;
  isLimited: LimitLookup;
  choices?(agent: string): Promise<readonly ModelChoice[]>;
}) {
  async function limitedLead(item: WorkItem): Promise<LeadSession | undefined> {
    const flow = item.flow;
    if (!flow?.visit) return;
    const { visit, workstream, block } = flow;
    async function bindingOf(lead: LeadSession) {
      if (lead.projectId !== item.projectId || lead.factory?.itemId !== item.id) return;
      const binding = await verifyStageBinding(runs.dir, lead);
      if (binding?.workstream === workstream && binding?.blockId === block) return binding;
    }
    const failed = failedReplacement(flow);
    if (failed) {
      const prior = runs.lead(failed.predecessorLeadId);
      // The persisted retry can reopen the block on a new visit while retaining this signed predecessor.
      if (prior && await bindingOf(prior)) return prior;
    }
    const candidates = runs.leads().filter((lead) => lead.factory?.itemId === item.id && lead.projectId === item.projectId
      && "visit" in lead.factory && lead.factory.visit === visit)
      .sort((a, b) => Number(!!a.endedAt) - Number(!!b.endedAt) || b.createdAt.localeCompare(a.createdAt));
    for (const lead of candidates) {
      if ((await bindingOf(lead))?.visit === visit) return lead;
    }
  }

  function modelBlockReason(model: ModelRef, settings: EngineProject["settings"]): string | undefined {
    const policy = settings.agents[model.agent];
    if (policy?.on === false) return `${modelKey(model)} cannot start: its agent is turned off.`;
    if (policy?.models?.length && !policy.models.includes(model.model ?? "default")) return `${modelKey(model)} is not allowed in this project.`;
    if (isLimited(model.agent, model.model ?? undefined)) return `${modelKey(model)} is limited now.`;
  }

  async function from(item: WorkItem, project: EngineProject, lead: LeadSession | undefined) {
    return lead ? leadRuntime(lead) : stageLead(item, project);
  }

  async function recommend(item: WorkItem, project: EngineProject, lead: LeadSession | undefined):
    Promise<{ next: ModelRef; why: null; noneFree?: undefined } | { next: null; why: string; noneFree?: boolean }> {
    if (!lead && item.flow && needsCreditPredecessor(item.flow)) return { next: null, why: missingCreditPredecessor };
    const runtime = await from(item, project, lead);
    const own = runtime && !modelBlockReason(runtime, project.settings) ? runtime : null;
    const none = { next: null, why: "No model in the chain is free.", noneFree: true };
    if (!runtime) return none;
    const picked = resolveFallback({ from: runtime, settings: project.settings, isLimited });
    const next = (item.flow?.awaiting?.code === "agent-off" ? own : null) ?? (picked.ok ? picked.next : own);
    if (next) return { next, why: null };
    const reset = [modelKey(runtime), ...(project.settings.fallbacks[modelKey(runtime)] ?? [])].map((key) => {
      const { agent, model } = parseModelKey(key);
      return isLimited(agent, model ?? undefined)?.resetsAt;
    }).filter((at): at is string => !!at).sort()[0];
    return { ...none, why: reset ? `No model in the chain is free. Earliest reset ${new Date(reset).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}.` : none.why };
  }

  async function select(key: string, item: WorkItem, project: EngineProject, lead: LeadSession | undefined): Promise<ModelRef> {
    if (!/^[a-z0-9][a-z0-9._-]{0,63}:\S{1,120}$/.test(key)) {
      throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "Choose a model key in agent:model format.");
    }
    const model = parseModelKey(key);
    const reason = modelBlockReason(model, project.settings);
    if (reason) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", reason);
    const runtime = await from(item, project, lead);
    if (runtime && modelKey(runtime) === key) return runtime;
    const configured = eligibleModels(project.settings, isLimited).some((entry) => modelKey(entry) === key);
    const catalog = await choices?.(model.agent);
    const entry = catalog?.find((choice) => model.model === null ? choice.isDefault : choice.id === model.model);
    if (!configured && !entry) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", `${key} is not an allowed model in this project.`);
    return { ...model, effort: runtime?.effort && entry?.efforts?.includes(runtime.effort)
      ? runtime.effort : project.settings.agents[model.agent]?.defaultEffort ?? null };
  }

  return { limitedLead, recommend, select, modelBlockReason };
}

export function createGateService({ items, state, writer, approvals, project, clock, retryModels, runs }: GateServiceDeps) {
  async function finishIntent(save: FlowSave, lease: FlowLease, { item, revision }: RouteSnapshot, intent: GateActionIntent) {
    const { action, outcome, grant, principal, workspaceRoot } = intent;
    if (grant === "revoke") {
      await approvals.revokeUnusedFactoryPlan(lease, revocationInput(action, item.id));
      return saveOutcome(save, item.id, revision, outcome, action);
    }
    const gateOutcome = outcome.flow.gateOutcome;
    if (gateOutcome?.operationId !== action.operationId || gateOutcome.decision !== "approved"
      || (grant === "plan") !== (workspaceRoot !== undefined)) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    try {
      const flow = assertVisit(item, { itemId: item.id, ...action });
      if (grant === "plan" && !isDeepStrictEqual(reviewedGatePlan(flow, action.projectId), reviewedGatePlan(outcome.flow, action.projectId))) {
        throw new ApprovalError("APPROVAL_DIGEST_MISMATCH");
      }
      const record = await approvals.grantAndPassFactoryGate(lease, grantInput(item, action, principal, workspaceRoot));
      const resolved = { ...outcome, flow: { ...outcome.flow, gateOutcome: { ...gateOutcome, approvalId: record.id } },
        events: outcome.events.map((row) => row.event.action === "gate-approved"
          ? { ...row, event: { ...row.event, data: { ...row.event.data, approvalId: record.id } } } : row),
      };
      return saveOutcome(save, item.id, revision, resolved, { ...action, approvalId: record.id, approvalKind: record.kind });
    } catch (error) {
      if (grant !== "plan" || !(error instanceof ApprovalError) || error.code !== "APPROVAL_DIGEST_MISMATCH"
        || await approvals.hasFactoryGateBinding(lease, action.operationId)) throw error;
      await save(item.id, item.flow, item.status, action.at, { expectedRevision: revision, gate: { kind: "abort", operationId: action.operationId } });
      throw new AbortedStaleGate();
    }
  }

  async function recover() {
    for await (const id of items.pendingGateActions()) await items.withFlowLock(async (save, lease) => {
      const snapshot = await items.routeSnapshot(id);
      if (!lease) throw new ApprovalError("APPROVAL_UNREADABLE");
      if (!snapshot?.gateIntent) return;
      try {
        await finishIntent(save, lease, snapshot, snapshot.gateIntent);
      } catch (error) {
        if (!(error instanceof AbortedStaleGate)) throw error;
      }
    });
    await approvals.recover();
    await items.replayFlowEvents((key, event, at) => writer.recordOnce(key, event, at));
  }

  /** The operation comes from the authenticated owner registry, never a request payload. */
  async function transact(request: GateVisit, { projectId, operationId, principal }: OwnerOperation,
    apply: (mutation: Mutation) => Promise<WorkItem>) {
    if (!operationId || principal.type !== "owner" || !principal.osUser || (principal.via !== "panel" && principal.via !== "cli")) {
      throw new ApprovalError("GRANT_FORBIDDEN");
    }
    await recover();
    const selected = await project(projectId);
    if (!selected) throw new ApprovalError("APPROVAL_UNREADABLE", "The project's current flow is unavailable.");
    const updated = await items.withFlowLock(async (save, lease) => {
      const snapshot = await items.routeSnapshot(request.itemId);
      if (!lease) throw new ApprovalError("APPROVAL_UNREADABLE");
      if (!snapshot || snapshot.item.projectId !== projectId) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      if (snapshot.gateIntent) throw new ApprovalError("APPROVAL_UNREADABLE", "Recover the pending owner action before changing this gate.");
      const at = clock();
      const current = selected.reload ? await selected.reload() : selected;
      if (!current) throw new ApprovalError("APPROVAL_UNREADABLE", "The project's current flow is unavailable.");
      const hold = await startHold({ state, quietHours: current.settings.quietHours }, projectId, new Date(at));
      return apply({ save, lease, snapshot, project: current, at, holdReason: hold.held ? hold.reason : undefined });
    });
    await recover();
    return updated;
  }

  /** Reads Git outside the work-item lock. An approval already recorded or being recovered keeps its result. */
  async function requireCommittedRelease(request: GateVisit, { projectId, operationId }: OwnerOperation) {
    const snapshot = await items.routeSnapshot(request.itemId);
    const path = snapshot?.item.flow?.workspacePath ?? snapshot?.item.workspacePath;
    if (!snapshot || !path || snapshot.item.projectId !== projectId
      || snapshot.gateIntent?.action.operationId === operationId || gateReceipt(snapshot, operationId)) return;
    const selected = await project(projectId);
    if (!selected || gateIn(selected, request).gate.purpose !== "release") return;
    const work = await readWorktreeWork(path);
    if (work?.uncommitted.length) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", mergeText(work));
  }

  async function decide(request: GateVisit, operation: OwnerOperation, kind: "approved" | "changes", note: string, approvalId?: string) {
    if (kind === "changes" && !note) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "Add a note before sending the item back.");
    const { itemId, workstream, block, visit, visitAt } = request;
    const { operationId, principal, projectId } = operation;
    if (kind === "approved") await requireCommittedRelease(request, operation);
    return transact(request, operation, async ({ save, lease, snapshot, project: current, at, holdReason }) => {
      const { item, revision } = snapshot;
      const action: GateActionReceipt = { projectId, operationId, workstream, block, visit, visitAt, at, note, kind,
        ...(approvalId && { requestedApprovalId: approvalId }) };
      if (replayed(snapshot, action)) return item;
      const { flow, awaiting, timedOut } = waitingGate(item, request);
      const { gate, graph } = gateIn(current, request);
      const expected = request.expected;
      if (expected && (expected.awaitingAt !== awaiting.at || expected.purpose !== (gate.purpose ?? null))) {
        throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      }
      if (expected?.purpose === "plan" && !isDeepStrictEqual(expected.reviewed, reviewedGatePlan(flow, projectId))) {
        throw new ApprovalError("APPROVAL_DIGEST_MISMATCH");
      }
      const destination = resolvedGateDestination(current, graph, gate, workstream, kind);
      if (!destination) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", kind === "changes" ? "This gate has no Send back path." : "This gate has no approved path.");
      const { edge, target, targetBlock, ship } = destination;
      // Project only a timed-out exact visit to F8's parked input; never publish the projection.
      const parked = timedOut ? { ...flow, awaiting: { kind: "gate" as const, code: "gate-waiting" as const, reason: gate.title, at: visitAt } } : flow;
      const effective = ship && holdReason ? { ...current.settings, gates: { ...current.settings.gates, runReleaseStage: true } } : current.settings;
      const result = step({ ...current, settings: effective, itemId, projectId, at, holdReason }, parked,
        { type: "gate-resolved", authority: "worker", visit, operationId, decision: kind, note, endHere: ship && !holdReason });
      if (result.state?.gateOutcome?.operationId !== operationId) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      action.next = { ...target, linkId: edge.id, visit: result.state.visit!, effectId: result.state.pendingEffect?.id,
        ...(ship && { endHere: true }) };
      noteGateWait({ flows: current.flows, settings: effective, at }, item, result);
      const outcome = outcomeFor(item, result, action, {
        kind: "you", action: kind === "approved" ? "gate-approved" : "gate-sent-back", actor: "user",
        text: kind === "approved" ? `You approved ${itemLabel(item)} at ${gate.title}` : `You sent ${itemLabel(item)} back to ${targetBlock.title}`,
        meta: note, data: { blockId: block, round: result.state.tries[`${target.workstream}/${target.block}`] ?? null },
      });
      if (kind === "changes") return saveOutcome(save, itemId, revision, outcome, action);
      const grant = approvalKindFor(gate.purpose);
      const workspaceRoot = grant === "plan" ? flow.workspacePath ?? item.workspacePath ?? current.root : undefined;
      await approvals.checkFactoryGate(lease, grantInput(item, action, principal, workspaceRoot));
      const intent = { action, principal, grant, workspaceRoot, outcome };
      await save(itemId, flow, item.status, at, { expectedRevision: revision, gate: { kind: "prepare", intent } });
      return finishIntent(save, lease, { ...snapshot, revision: revision + 1 }, intent);
    });
  }

  async function decideGate(request: GateVisit & Decision, operation: OwnerOperation) {
    if (request.decision === "changes") return decide(request, operation, "changes", request.note.trim());
    if (request.decision === "approved" && request.approvalId) {
      return decide(request, operation, "approved", request.note?.trim() ?? "", request.approvalId);
    }
    throw new ApprovalError("GRANT_FORBIDDEN");
  }

  /** Issue and bind the approval using only the verified registry's operation. */
  async function approve(request: GateVisit & { note?: string }, operation: OwnerOperation) {
    return decide(request, operation, "approved", request.note?.trim() ?? "");
  }

  async function reopen(request: Reopen, operation: OwnerOperation, guard?: () => void) {
    const { workstream, block, visit, visitAt, actionId } = request;
    const { projectId, operationId, principal } = operation;
    return transact(request, operation, async ({ save, lease, snapshot, project: current, at }) => {
      const { item, revision } = snapshot;
      const action: GateActionReceipt = { projectId, operationId, workstream, block, visit, visitAt, at, actionId, kind: "reopen", note: "" };
      if (replayed(snapshot, action)) return item;
      guard?.();
      const candidate = reopenCandidate(snapshot, request);
      if (!candidate) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      const { flow, prior } = candidate;
      const { gate } = gateIn(current, request);
      const newAt = compareTimestamps(at, visitAt) > 0 ? at : new Date(Date.parse(visitAt) + 1).toISOString();
      const result = freshlyParked(item, flow, workstream, gate, newAt);
      refundSpentTry(result, flow, prior);
      result.events.push({ kind: "conductor", action: "gate-waiting", text: `${itemLabel(item)} waits at ${gate.title}`,
        projectId, itemId: item.id, actor: "conductor", operationId, at });
      const outcome = outcomeFor(item, result, action, { kind: "you", action: guard ? "undone" : "reopened", actor: "user",
        text: `You reopened ${gate.title} for ${itemLabel(item)}`, data: { actionId, blockId: block } }, newAt);
      if (prior.approvalKind !== "plan" || !prior.approvalId) return saveOutcome(save, item.id, revision, outcome, action);
      action.approvalId = prior.approvalId;
      await approvals.checkFactoryPlanRevocation(lease, revocationInput(action, item.id));
      const intent: GateActionIntent = { action, principal, grant: "revoke", outcome };
      await save(item.id, flow, item.status, at, { expectedRevision: revision, gate: { kind: "prepare", intent } });
      return finishIntent(save, lease, { ...snapshot, revision: revision + 1 }, intent);
    });
  }

  async function retry(request: Retry, operation: OwnerOperation) {
    const { itemId, block, escalatedAt } = request;
    const { projectId, operationId } = operation;
    return transact(request, operation, async ({ save, snapshot: { item, revision }, project: current, at, holdReason }) => {
      const flow = assertVisit(item, request);
      if (flow.appliedRetryAuthorizationIds.includes(operationId)) return item;
      const awaiting = flow.awaiting;
      const credit = isCreditRetry(awaiting);
      const held = item.status === "waiting" && isHeldForOwner(awaiting);
      if (!awaiting?.continuation || awaiting.at !== escalatedAt || (!held && (item.status !== "escalated" || awaiting.kind !== "escalation"))
        || (!credit && awaiting.code !== "rework-limit" && awaiting.code !== "command-stopped" && awaiting.code !== "skill-missing")) {
        throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "This escalation cannot be retried.");
      }
      if (request.model !== undefined && awaiting.code === "command-stopped") {
        throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "This command does not start a team and cannot use a model.");
      }
      if (request.model !== undefined && awaiting.code === "skill-missing") {
        throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "Retry checks the stage team's own lead for missing skills.");
      }
      let model: ModelRef | undefined;
      let cause: ReplacementIntent["cause"] | undefined;
      let replacement: ReplacementIntent | undefined;
      if (request.model !== undefined || credit) {
        if (!retryModels) throw new ApprovalError("APPROVAL_UNREADABLE", "Retry models are unavailable.");
        const lead = await retryModels.limitedLead(item);
        if (request.model !== undefined) model = await retryModels.select(request.model, item, current, lead);
        else {
          const { next, why } = await retryModels.recommend(item, current, lead);
          if (!next) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", why ?? "No model in the chain is free.");
          model = next;
        }
        cause = credit ? awaiting.code === "agent-off" ? "agent-off" : "limit" : "retry";
        const failed = failedReplacement(flow);
        const needsReplacement = needsCreditPredecessor(flow);
        if (needsReplacement && lead && runs) {
          const retryRun = failed?.predecessorLeadId === lead.terminalId ? failed.predecessorRunId : null;
          const prior = (retryRun ? runs.get(retryRun) : undefined) ?? runs.leadRun(lead.terminalId, false);
          if (prior?.stop) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "The old run is stopping.");
          replacement = { id: operationId, visit: flow.visit!, predecessorLeadId: lead.terminalId,
            predecessorRunId: prior?.id ?? retryRun ?? awaiting.runId ?? null,
            successorRunId: runs.newId(), cause, origin: "owner-retry", to: model, state: "pending", at };
        } else if (needsReplacement) {
          throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", missingCreditPredecessor);
        }
      }
      const result = step({ ...current, itemId, projectId, at, holdReason }, flow, { type: "retry", authorizationId: operationId, model, cause, replacement });
      if (!result.state?.appliedRetryAuthorizationIds.includes(operationId)) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      noteGateWait({ flows: current.flows, settings: current.settings, at }, item, result);
      const { round, limit } = awaiting;
      const label = !credit && round !== undefined && limit !== undefined
        ? `runs ${roundLabel(round + 1, limit).toLowerCase()}${round >= limit ? ` of ${limit}` : ""}`
        : `continues ${awaiting.continuation.target.block}`;
      const updated = await saveOutcome(save, itemId, revision, outcomeFor(item, result, { operationId, at }, {
        kind: "you", action: "retried", actor: "user", text: `Retry: ${itemLabel(item)} ${label}`, meta: awaiting.reason,
        data: { blockId: block, linkId: awaiting.continuation.kind === "edge" ? awaiting.continuation.linkId : null },
      }));
      if (replacement?.predecessorRunId && runs?.get(replacement.predecessorRunId)?.status === "active") {
        await runs.mutate(replacement.predecessorRunId, (run) => run.status !== "active" || run.stop || run.restarting ? run : {
          ...run, restarting: true, limitWait: [],
          members: run.members.map((member) => member.limit?.outcome === "waiting" ? { ...member, limit: undefined } : member),
        });
      }
      return updated;
    });
  }

  async function recoverRejectedBuild(request: RejectedBuild, review: ReviewPlan) {
    await recover();
    const { itemId, projectId, detail, effectId } = request;
    const before = await items.routeSnapshot(itemId);
    if (!before || before.item.projectId !== projectId) return;
    const selected = await project(projectId);
    if (!selected) throw new ApprovalError("APPROVAL_UNREADABLE", "The project's current flow is unavailable.");
    const candidate = rejectedPlanTarget(before.item, selected, request);
    if (!candidate) return before.item;
    const checking = planCheckState(before.item, candidate.flow, candidate.workstream, candidate.check.id, clock(), detail);
    const reviewed = await review({ ...before.item, flow: checking }, selected);
    const updated = await items.withFlowLock(async (save) => {
      const snapshot = await items.routeSnapshot(itemId);
      if (!snapshot || snapshot.revision !== before.revision) return snapshot?.item;
      const current = selected.reload ? await selected.reload() : selected;
      if (!current) throw new ApprovalError("APPROVAL_UNREADABLE", "The project's current flow is unavailable.");
      const match = rejectedPlanTarget(snapshot.item, current, request);
      if (!match || match.gate.id !== candidate.gate.id || match.check.id !== candidate.check.id) return snapshot.item;
      const { item, revision } = snapshot;
      const { flow, workstream, gate, check } = match;
      const at = clock();
      const hold = await startHold({ state, quietHours: current.settings.quietHours }, projectId, new Date(at));
      const holdReason = hold.held ? hold.reason : undefined;
      const root = flow.workspacePath ?? item.workspacePath ?? current.root;
      const proof = reviewed.proof;
      const valid = proof?.repo === projectId && proof.canonicalPath === flow.planImport?.canonicalPath
        && await readPlanDigest(root, proof.canonicalPath).catch(() => null) === proof.digest;
      const checkFlow = planCheckState(item, flow, workstream, check.id, at, detail);
      const result = step({ ...current, itemId, projectId, at, holdReason }, checkFlow, {
        type: "decision", by: "plan-check", answer: valid ? "yes" : "no", visit: checkFlow.visit!,
        ...(valid && { importedPlan: proof }),
        detail: !valid && proof ? "The reviewed plan changed again before Build could recover." : reviewed.detail,
      });
      if (!result.visit) result.visit = { openVisit: { workstream, stage: check.id, note: detail, via: null } };
      const audit: FactoryWriteEvent = valid && !holdReason
        ? { kind: "conductor", action: "gate-waiting", actor: "conductor", text: `${itemLabel(item)} waits at ${gate.title}`, meta: reviewed.detail }
        : { kind: "conductor", action: "stage-moved", actor: "conductor", text: detail, data: { blockId: check.id } };
      return saveOutcome(save, itemId, revision, outcomeFor(item, result, { operationId: `rejected-build:${effectId}`, at }, audit));
    });
    await recover();
    return updated;
  }

  return { approve, decideGate, recover, recoverRejectedBuild, reopen, retry };
}
