import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { isWorkItemId } from "../shared/factory-ids";
import { appliedReceiptSchema, type AppliedReceipt } from "../shared/decision-log";
import { isHeldForOwner, itemFlowSchema, modelRefSchema, normalizeItemFlow, type ItemFlow } from "../shared/item-flow";
import { validateFactoryPaths, workItemFile, workLockDir } from "../shared/paths";
import type { RouteOutcome } from "../shared/routing";
import { compareTimestamps, currentVisit, FACTORY_EVENT_ACTIONS, isTimestamp, newWorkItemId, normalizeCreateInput, normalizeEventInput, normalizeStageInput, normalizeWorkItem, REOPEN_NOTES_MAX, REOPEN_RUN_ID, trimReopenNote, WORK_ITEM_STATUSES, type AppendFactoryEventInput, type CreateWorkItemInput, type SetWorkItemStageInput, type WorkItem, type WorkItemStatus, type WorkItemVisitIdentity } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";
import { commandHandleSchema, recoveryAckSchema, type RecoveryAck, type RecoveryBinding } from "./commands";
import type { FactoryWriteEvent } from "./factory-writer";
import { acquireWorkLock, assertWorkstreamWriteAdmitted, WorkLockBusyError, type WorkLock, type WorkLockOptions } from "./work-lock";

const id = z.string().min(1);
const ordinal = z.int().nonnegative();
const identitySchema = z.strictObject({ itemId: id, ordinal });
const target = z.strictObject({ workstream: id, block: id.nullable() });
const request = z.discriminatedUnion("mode", [
  z.strictObject({ mode: z.literal("force-rules"), expectedTarget: target.optional() }),
  z.strictObject({ mode: z.literal("pick-target"), target, requireResolved: z.literal(true).optional() }),
]);
const operationFields = { operationId: id, projectId: id.nullable() };
const operationSchema = z.discriminatedUnion("origin", [
  z.strictObject({ ...operationFields, origin: z.literal("intake") }),
  z.strictObject({
    ...operationFields, origin: z.literal("owner"), request,
    expectedVisit: identitySchema.nullable(), expectedRevision: ordinal,
  }),
]);
export type RouteOperation = z.infer<typeof operationSchema>;

const routeCode = z.enum(["no-rule", "no-project", "unknown-workstream", "invalid-flow", "unknown-block"]);
const outcomeSchema = z.discriminatedUnion("outcome", [
  z.strictObject({ outcome: z.literal("routed"), target, via: z.enum(["explicit", "rule"]), ruleIndex: ordinal.optional(), reason: id }),
  z.strictObject({ outcome: z.literal("needs"), code: z.literal("no-rule"), reason: id }),
  z.strictObject({ outcome: z.literal("escalated"), code: routeCode, reason: id }),
]) satisfies z.ZodType<RouteOutcome>;
const auditSchema = z.strictObject({
  kind: z.literal("conductor"), action: z.enum(["routed", "needs-route", "escalated"]),
  text: id, meta: id, itemId: id, projectId: id.nullable(), actor: z.enum(["conductor", "user"]),
  data: z.strictObject({ code: routeCode.optional(), decisionId: id.optional() }).nullable(),
});
const routeSchema = z.strictObject({
  operation: operationSchema, outcome: outcomeSchema, event: auditSchema,
  decisionId: id.optional(),
  at: z.string().refine(isTimestamp), auditKey: id,
});
const receiptSchema = z.looseObject({
  visitOrdinal: ordinal.nullable(),
  acknowledged: z.boolean(),
  route: routeSchema.optional(),
});
const flowEventSchema = z.strictObject({
  operationId: id,
  at: z.string().refine(isTimestamp),
  event: z.custom<FactoryWriteEvent>((value) => {
    const result = normalizeEventInput(value as AppendFactoryEventInput);
    if (!result.ok) return false;
    const actions: readonly string[] = FACTORY_EVENT_ACTIONS[result.value.kind];
    return actions.includes(result.value.action);
  }),
});
type PendingFlowEvent = z.infer<typeof flowEventSchema>;

const gateAt = z.string().refine(isTimestamp);
const gateActionSchema = z.strictObject({
  operationId: id, projectId: id, workstream: id, block: id, visit: id, visitAt: gateAt, at: gateAt,
  kind: z.enum(["approved", "changes", "reopen"]), note: z.string(),
  approvalId: id.optional(), requestedApprovalId: id.optional(), actionId: id.optional(),
  approvalKind: z.enum(["plan", "gate"]).optional(),
  next: z.strictObject({ workstream: id, block: id, linkId: id, visit: id, effectId: id.optional(), endHere: z.literal(true).optional() }).optional(),
});
export type GateActionReceipt = z.infer<typeof gateActionSchema>;

const gateIntentSchema = z.strictObject({
  action: gateActionSchema,
  principal: z.strictObject({ type: z.literal("owner"), via: z.enum(["panel", "cli"]), osUser: id }),
  grant: z.enum(["plan", "gate", "revoke"]),
  workspaceRoot: id.optional(),
  outcome: z.strictObject({
    flow: itemFlowSchema, status: z.enum(WORK_ITEM_STATUSES), at: gateAt,
    openVisit: z.strictObject({ workstream: id, stage: id, via: id.nullable().optional(), note: z.string().optional() }).optional(),
    closeNote: z.string().optional(), events: z.array(flowEventSchema),
  }),
});
export type GateActionIntent = z.infer<typeof gateIntentSchema>;

declare const flowLeaseBrand: unique symbol;
export type FlowLease = { readonly [flowLeaseBrand]: true };
const activeFlowLeases = new WeakMap<FlowLease, string>();

export function holdsFlowLease(lease: FlowLease, path: string): boolean {
  return activeFlowLeases.get(lease) === path;
}

const leadLimitedSchema = z.strictObject({
  type: z.literal("lead-limited"), leadId: id, runId: id.nullable(), visit: id,
  effectId: id.optional(), successorRunId: id.optional(), from: modelRefSchema, to: modelRefSchema.nullable(),
  hold: z.boolean(), reason: id, at: z.string().refine(isTimestamp),
  decision: appliedReceiptSchema.optional(),
});
export type LeadLimited = z.infer<typeof leadLimitedSchema>;

const flowLaunchSchema = z.strictObject({
  effectId: id, visit: id, at: z.string().refine(isTimestamp), successorRunId: id.optional(),
  earlyLeadLimit: leadLimitedSchema.optional(),
  kickoffAgents: z.array(id).optional(),
  admissionWait: z.strictObject({ invocationId: id, since: z.string().refine(isTimestamp) }).optional(),
  admissionFence: z.strictObject({ invocationId: id, since: z.string().refine(isTimestamp), admittedAt: z.string().refine(isTimestamp).optional() }).optional(),
  receipt: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("stage"), leadId: id, workspacePath: id, runId: id.optional(), skillWarnings: id.optional() }),
    z.strictObject({ kind: z.literal("command"), handle: commandHandleSchema }),
  ]).optional(),
}).refine(launch => !(launch.admissionWait && (launch.admissionFence || launch.receipt)));
export type FlowLaunch = z.infer<typeof flowLaunchSchema>;

export interface FlowCommit {
  /** Revision read before stepping; fences stale effect/visit results under the write lock. */
  expectedRevision: number;
  closeNote?: string;
  openVisit?: Omit<SetWorkItemStageInput, "status">;
  events?: readonly PendingFlowEvent[];
  decision?: AppliedReceipt;
  route?: WorkItem["route"] | null;
  duplicate?: WorkItem["duplicate"] | null;
  launch?: FlowLaunch;
  cancelCommandLaunch?: Pick<FlowLaunch, "effectId" | "visit" | "at">;
  attachRunId?: string | null;
  recoveryAck?: RecoveryAck;
  gate?: { kind: "prepare"; intent: GateActionIntent } | { kind: "complete"; receipt: GateActionReceipt } | { kind: "abort"; operationId: string };
}

export type FlowSave = (id: string, flow: ItemFlow | null, status: WorkItemStatus, at: string, commit?: FlowCommit) => Promise<WorkItem>;

export class FlowRevisionMismatchError extends Error {
  constructor() {
    super("The item revision changed before the flow transition could commit.");
  }
}

class PendingGateActionError extends Error {
  constructor() {
    super("Recover the pending owner gate action before changing this item.");
    this.name = "PendingGateActionError";
  }
}

const commandAckSchema = z.strictObject({ projectId: id, itemId: id, effectId: id, visit: id, commandId: id, invocationId: id });
export type CommandAcknowledgment = z.infer<typeof commandAckSchema>;

const uiTransition = z.strictObject({
  operationId: id, runId: id, consumer: id, visit: id, sourceVisit: id, revision: ordinal, at: gateAt,
  status: z.enum(WORK_ITEM_STATUSES), flow: itemFlowSchema, decision: appliedReceiptSchema.optional(),
  openVisit: gateIntentSchema.shape.outcome.shape.openVisit, closeNote: z.string().optional(), events: z.array(flowEventSchema),
  attachRunId: id.optional(),
});

const itemRecordSchema = z.looseObject({
  recordVersion: z.literal(1), item: z.unknown(), revision: ordinal,
  receipts: z.record(id, receiptSchema),
  flowOutbox: z.array(flowEventSchema).optional(),
  decisionReceipts: z.array(appliedReceiptSchema).optional(),
  decisionSnapshots: z.record(id, itemFlowSchema).optional(),
  uiTransition: uiTransition.optional(),
  uiStage: z.strictObject({ flow: itemFlowSchema, launch: flowLaunchSchema, runId: id }).optional(),
  commandAcks: z.array(commandAckSchema).optional(),
  recoveryAcks: z.array(recoveryAckSchema).optional(),
  flowLaunch: flowLaunchSchema.optional(),
  gateIntent: gateIntentSchema.optional(),
  gateActions: z.record(id, gateActionSchema).optional(),
  lastGateAction: id.optional(),
  lastWorkstreamDelete: id.optional(),
});
type ItemRecord = z.infer<typeof itemRecordSchema> & { item: WorkItem };
export type RouteReceipt = z.infer<typeof routeSchema> & { acknowledged: boolean; visitOrdinal: number | null };
export type RouteDecision = (
  | { outcome: Extract<RouteOutcome, { outcome: "routed" }>; stage: string }
  | { outcome: Exclude<RouteOutcome, { outcome: "routed" }> }
) & { decision?: AppliedReceipt; route?: WorkItem["route"] };

export type ReopenResult = { ok: true; item: WorkItem }
  | { ok: false; reason: "item-gone" | "item-damaged" | "item-moved" | "item-shipped" | "run-gone" | "busy" | "gate-pending" };

export interface RouteSnapshot {
  item: WorkItem;
  revision: number;
  visit: WorkItemVisitIdentity | null;
  launch?: FlowLaunch;
  gateIntent?: GateActionIntent;
  gateActions?: Readonly<Record<string, GateActionReceipt>>;
  lastGateAction?: string;
}

/** Checks only persisted item identity; the journal also verifies workspace and config. */
export function matchesRecoveryFence({ item, launch, gateIntent }: RouteSnapshot, { context, claim, target }: RecoveryBinding): boolean {
  const flow = item.flow;
  const effect = flow?.pendingEffect;
  return item.id === claim.itemId && item.projectId === context.projectId && !gateIntent && !isHeldForOwner(flow?.awaiting)
    && !["ended", "shipped", "escalated"].includes(item.status) && !!flow && !flow.takenOver && !flow.held && !flow.terminal
    && !flow.pendingHandoff && !flow.replacement && flow.visit === claim.visit && effect?.id === claim.effectId
    && effect.visit === claim.visit && !effect.started && launch?.effectId === claim.effectId && launch.visit === claim.visit
    && !launch.receipt && launch.admissionFence?.invocationId === context.invocationId
    && (context.trigger === "block" ? effect.type === "run-command" && effect.line === target.line
      && (effect.source === "inline" ? `inline:${effect.id}` : effect.command) === context.commandId
      : effect.type === "evaluate-exit" && effect.how === "command" && effect.runId === context.runId);
}

export interface QueuedRouteEntry {
  item: WorkItem;
  identity: WorkItemVisitIdentity;
  operationId: string;
}

export interface EngineRouteEntry extends QueuedRouteEntry {
  target: z.infer<typeof target>;
}

export class RouteMutationError extends Error {
  constructor(readonly code: "scope-mismatch" | "stale-item" | "route-conflict" | "not-routable", message: string) {
    super(message);
  }
}

function visitIdentity(item: WorkItem): WorkItemVisitIdentity | null {
  return item.visits.length ? { itemId: item.id, ordinal: item.visits.length - 1 } : null;
}

function receiptFor(record: ItemRecord, operation: RouteOperation): RouteReceipt | undefined {
  if (record.item.projectId !== operation.projectId) throw new RouteMutationError("scope-mismatch", "The item belongs to a different project.");
  if (!Object.hasOwn(record.receipts, operation.operationId)) return;
  const { visitOrdinal, acknowledged, route } = record.receipts[operation.operationId];
  if (!route || !isDeepStrictEqual(route.operation, operation)) throw new RouteMutationError("route-conflict", "This route operation has a different payload.");
  return { ...route, visitOrdinal, acknowledged };
}

function closeVisit(item: WorkItem, at: string, note?: string): boolean {
  const visit = currentVisit(item);
  if (!visit) return false;
  visit.leftAt = at;
  if (note !== undefined) visit.note = note;
  return true;
}

function retainWorktree(item: WorkItem, nextFlow?: ItemFlow | null): void {
  const path = nextFlow?.workspacePath ?? item.flow?.workspacePath ?? item.flow?.takenOver?.worktreePath;
  if (path != null) item.workspacePath = path;
}

function queuedEntry({ item, receipts }: ItemRecord): QueuedRouteEntry | undefined {
  if (item.flow !== null || item.status === "shipped" || item.status === "ended") return;
  const identity = visitIdentity(item);
  if (!identity || item.visits[identity.ordinal].leftAt !== null) return;
  for (const [operationId, receipt] of Object.entries(receipts)) {
    if (receipt.visitOrdinal === identity.ordinal && receipt.acknowledged) return { item, identity, operationId };
  }
}

export class WorkItems {
  private readonly lockOptions: WorkLockOptions;
  private readonly diagnosed = new Set<string>();
  onChange?: () => void;

  constructor(private readonly dir: string, options: Pick<WorkLockOptions, "stateRoot" | "log" | "waitMs"> = {}) {
    this.lockOptions = { ...options, loggedBusy: new Set() };
  }

  async all(): Promise<WorkItem[]> {
    const items: WorkItem[] = [];
    for await (const record of this.records()) items.push(record.item);
    items.sort((a, b) => compareTimestamps(b.updatedAt, a.updatedAt) || b.id.localeCompare(a.id));
    return items;
  }

  private async *records(): AsyncGenerator<ItemRecord> {
    if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "items")) return;
    for (const name of await readdir(join(this.dir, "items"))) {
      if (!name.endsWith(".json")) continue;
      const path = join(this.dir, "items", name);
      const id = name.slice(0, -5);
      const record = isWorkItemId(id) ? await this.read(id) : undefined;
      if (record) {
        yield record;
      } else if (!isWorkItemId(id) && !this.diagnosed.has(path)) {
        this.diagnosed.add(path);
        this.lockOptions.log?.(`Invalid work item record: ${path}`);
      }
    }
  }

  async get(id: string): Promise<WorkItem | undefined> {
    if (!isWorkItemId(id)) return undefined;
    return (await this.read(id))?.item;
  }

  async getForArchive(id: string): Promise<WorkItem | null> {
    if (!isWorkItemId(id)) throw new Error("Invalid work item id.");
    try {
      const record = await this.read(id);
      if (record === null) throw new Error("The work item record is damaged.");
      return record?.item ?? null;
    } catch (error) {
      // The record may have disappeared after the managed path check.
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async queuedItems(projectId: string): Promise<WorkItem[]> {
    return (await this.queuedRouteEntries(projectId)).map(({ item }) => item);
  }

  async queuedRouteEntries(projectId: string): Promise<QueuedRouteEntry[]> {
    const queued: QueuedRouteEntry[] = [];
    for await (const record of this.records()) {
      if (record.item.projectId !== projectId) continue;
      const entry = queuedEntry(record);
      if (entry) queued.push(entry);
    }
    return queued.sort((a, b) => compareTimestamps(a.item.visits[a.identity.ordinal].at, b.item.visits[b.identity.ordinal].at)
      || a.item.id.localeCompare(b.item.id));
  }

  /** Admission callers use this while holding the admission lock, not the queued snapshot. */
  async queuedRouteEntry(id: string): Promise<QueuedRouteEntry | undefined> {
    const record = isWorkItemId(id) ? await this.read(id) : undefined;
    return record ? queuedEntry(record) : undefined;
  }

  /** Only a current, acknowledged F7 routing receipt can grant entry admission. */
  async engineRouteEntries(projectId: string): Promise<EngineRouteEntry[]> {
    const entries: EngineRouteEntry[] = [];
    for await (const record of this.records()) {
      if (record.item.projectId !== projectId) continue;
      const entry = queuedEntry(record);
      if (!entry) continue;
      const route = record.receipts[entry.operationId].route;
      if (route?.outcome.outcome !== "routed" || route.operation.operationId !== entry.operationId
        || route.operation.projectId !== projectId || route.event.itemId !== entry.item.id
        || route.at !== entry.item.visits[entry.identity.ordinal].at) continue;
      entries.push({ ...entry, target: route.outcome.target });
    }
    return entries;
  }

  async routeSnapshot(id: string): Promise<RouteSnapshot | undefined> {
    const record = isWorkItemId(id) ? await this.read(id) : undefined;
    if (record) return { item: record.item, revision: record.revision, visit: visitIdentity(record.item),
      ...(record.flowLaunch && { launch: record.flowLaunch }),
      ...(record.gateIntent && { gateIntent: record.gateIntent }),
      ...(record.gateActions && { gateActions: record.gateActions, lastGateAction: record.lastGateAction }) };
  }

  async stageUiTransition(id: string, lease: FlowLease, input: z.input<typeof uiTransition>) {
    if (!holdsFlowLease(lease, workLockDir(this.dir))) throw new Error("UI handoff requires the engine lease.");
    const record = await this.requireRecord(id);
    if (record.revision !== input.revision || record.item.flow?.visit !== input.sourceVisit) throw new FlowRevisionMismatchError();
    record.uiTransition = uiTransition.parse(input);
    await this.write(record, true);
  }

  async pendingUiTransition(id: string) {
    return (await this.requireRecord(id)).uiTransition;
  }

  async uiStage(id: string, runId: string) {
    const record = await this.requireRecord(id);
    if (record.flowLaunch?.receipt?.kind === "stage" && record.item.flow?.awaiting?.runId === runId) {
      return { flow: record.item.flow, launch: record.flowLaunch, runId };
    }
    return record.uiStage?.runId === runId ? record.uiStage : undefined;
  }

  async decisionSnapshot(id: string, decisionId: string) {
    return (await this.requireRecord(id)).decisionSnapshots?.[decisionId];
  }

  async pendingDecisions(projectId: string): Promise<AppliedReceipt[]> {
    const pending: AppliedReceipt[] = [];
    for await (const { item, decisionReceipts } of this.records()) {
      if (item.projectId !== projectId || !decisionReceipts) continue;
      for (const receipt of decisionReceipts) {
        if (receipt.itemId !== item.id || receipt.projectId !== projectId) throw new Error("Decision receipt scope mismatch.");
        pending.push(receipt);
      }
    }
    return pending;
  }

  /** Card advice is an outbox write, not a new owner-visible card revision. */
  async saveAdvice(receipt: AppliedReceipt): Promise<boolean> {
    if (!receipt.itemId || receipt.effect.kind !== "none") throw new Error("Invalid card advice.");
    const lock = await acquireWorkLock(this.dir, this.lockOptions);
    try {
      const record = await this.requireRecord(receipt.itemId);
      if (record.revision !== receipt.revision || record.item.projectId !== receipt.projectId
        || record.decisionReceipts?.some(r => r.decisionId === receipt.decisionId)) return false;
      await this.write({ ...record, decisionReceipts: [...record.decisionReceipts ?? [], receipt] }, true);
      return true;
    } finally { await lock.release(); }
  }

  async completeDecision(projectId: string, decisionId: string) {
    for await (const { item, decisionReceipts } of this.records()) {
      if (item.projectId !== projectId || !decisionReceipts?.some(r => r.decisionId === decisionId)) continue;
      const lock = await acquireWorkLock(this.dir, this.lockOptions);
      try {
        const record = await this.requireRecord(item.id);
        record.decisionReceipts = record.decisionReceipts?.filter(r => r.decisionId !== decisionId);
        if (!record.decisionReceipts?.length) delete record.decisionReceipts;
        await this.write(record, true);
      } finally { await lock.release(); }
    }
  }

  async *pendingGateActions(): AsyncGenerator<string> {
    for await (const { item, gateIntent } of this.records()) if (gateIntent) yield item.id;
  }

  async routeReceipt(id: string, operation: RouteOperation): Promise<RouteReceipt | undefined> {
    const record = isWorkItemId(id) ? await this.read(id) : undefined;
    if (record) return receiptFor(record, operation);
  }

  async *pendingRouteReceipts(): AsyncGenerator<RouteReceipt> {
    for await (const { receipts } of this.records()) {
      for (const { route, visitOrdinal, acknowledged } of Object.values(receipts)) {
        if (route && !acknowledged) yield { ...route, visitOrdinal, acknowledged };
      }
    }
  }

  /** The worker passes only internal intake or verified owner operations. The receipt binds that payload. */
  async route(id: string, operation: RouteOperation, at: string, decide: (item: WorkItem, revision: number) => RouteDecision | Promise<RouteDecision>): Promise<RouteReceipt> {
    if (!isWorkItemId(id)) throw new Error(`Work item ${id} was not found.`);
    const binding = operationSchema.parse(operation);
    const lock = await acquireWorkLock(this.dir, this.lockOptions);
    let receipt: RouteReceipt;
    try {
      const record = await this.requireRecord(id);
      const existing = receiptFor(record, binding);
      if (existing) return existing;
      if (!isTimestamp(at)) throw new Error("Invalid route timestamp.");
      const { item } = record;
      await assertWorkstreamWriteAdmitted(this.dir, this.lockOptions.stateRoot, { itemId: id });
      const previous = visitIdentity(item);
      if (binding.origin === "owner" && (binding.expectedRevision !== record.revision || !isDeepStrictEqual(previous, binding.expectedVisit))) {
        throw new RouteMutationError("stale-item", "The item changed; read its latest revision and visit before routing.");
      }
      if (item.status === "shipped" || item.status === "ended" || item.flow?.workstream != null || item.visits.at(-1)?.leftAt === null
        || (binding.origin === "intake" && (item.status === "needs" || item.status === "escalated"))) {
        throw new RouteMutationError("not-routable", "This item is not available for routing.");
      }
      if (item.flow?.awaiting?.code === "duplicate-suspected") throw new RouteMutationError("not-routable", "Review the duplicate first.");
      const decision = await decide(item, record.revision);
      if (decision.route) item.route = decision.route;
      if (decision.decision) (record.decisionReceipts ??= []).push(decision.decision);
      const { outcome } = decision;
      if (outcome.outcome === "routed") {
        await assertWorkstreamWriteAdmitted(this.dir, this.lockOptions.stateRoot, { projectId: item.projectId, projectPath: item.projectPath, workstream: outcome.target.workstream });
      }
      const expected = binding.origin === "owner" && (binding.request.mode === "force-rules" ? binding.request.expectedTarget
        : binding.request.requireResolved && binding.request.target);
      if (expected && (outcome.outcome !== "routed" || !isDeepStrictEqual(outcome.target, expected))) {
        throw new RouteMutationError("route-conflict", "This route no longer resolves to the reviewed destination. Review the route again.");
      }
      let visitOrdinal: number | null = null;
      if ("stage" in decision) {
        const { target, reason } = decision.outcome;
        visitOrdinal = item.visits.length;
        item.visits.push({ workstream: target.workstream, stage: decision.stage, at, leftAt: null, runId: null, note: reason });
        item.status = "open";
        item.flow = null;
      } else {
        item.status = decision.outcome.outcome;
        item.flow = {
          workstream: null, block: null, seq: 0, tries: {}, extraRounds: {}, retry: null, appliedRetryAuthorizationIds: [],
          sendBackBypass: null, awaiting: { kind: "route", code: decision.outcome.code, reason: outcome.reason, at },
          held: null, pendingHandoff: null, takenOver: null, clockFrom: null, lastResult: null, workspacePath: null,
        };
      }
      const event: z.infer<typeof auditSchema> = {
        kind: "conductor", itemId: id, projectId: item.projectId, meta: outcome.reason,
        action: outcome.outcome === "needs" ? "needs-route" : outcome.outcome,
        text: outcome.outcome === "routed" ? "Item routed" : outcome.outcome === "needs" ? "Item needs routing" : "Item routing escalated",
        actor: outcome.outcome === "routed" ? (outcome.via === "explicit" ? "user" : "conductor") : (binding.origin === "owner" ? "user" : "conductor"),
        data: decision.decision ? { decisionId: decision.decision.decisionId, ...(outcome.outcome !== "routed" && { code: outcome.code }) }
          : outcome.outcome === "routed" ? null : { code: outcome.code },
      };
      const route = { operation: binding, outcome, event, at, auditKey: `route:${id}:${binding.operationId}`,
        ...(decision.decision && { decisionId: decision.decision.decisionId }) };
      receipt = { ...route, visitOrdinal, acknowledged: false };
      record.receipts = { ...record.receipts, [binding.operationId]: { route, visitOrdinal, acknowledged: false } };
      item.updatedAt = at;
      record.revision++;
      await this.write(record, !!decision.decision);
    } finally {
      await lock.release();
    }
    this.onChange?.();
    return receipt;
  }

  async acknowledgeRoute(receipt: RouteReceipt): Promise<void> {
    const { operation, event, auditKey } = receipt;
    const lock = await acquireWorkLock(this.dir, this.lockOptions);
    try {
      const record = await this.requireRecord(event.itemId);
      const latest = receiptFor(record, operation);
      if (!latest || latest.auditKey !== auditKey || latest.visitOrdinal !== receipt.visitOrdinal) {
        throw new RouteMutationError("route-conflict", "The route receipt no longer matches.");
      }
      if (latest.acknowledged) return;
      record.receipts[operation.operationId].acknowledged = true;
      await this.write(record);
    } finally {
      await lock.release();
    }
  }

  private async requireRecord(id: string): Promise<ItemRecord> {
    const record = await this.read(id);
    if (record === undefined) throw new Error(`Work item ${id} was not found.`);
    if (record === null) throw new Error(`Work item ${id} is damaged.`);
    return record;
  }

  private write(record: ItemRecord, durable = false): Promise<void> {
    const { id } = record.item;
    validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "items", `${id}.json`);
    return writeAtomic(workItemFile(this.dir, id), `${JSON.stringify(record, null, 2)}\n`, undefined,
      durable || !!record.recoveryAcks?.length || record.item.flow?.takenOver?.reason === "stopped");
  }

  /**
   * The item ids the files on disk already claim: each file's canonical basename, plus the record id that parses out of
   * it, so a file named for one id but recording another reserves both. Unparseable bytes claim only their basename.
   * A damaged record therefore also holds its own filename (see create).
   */
  private async claimed(): Promise<Set<string>> {
    const claimed = new Set<string>();
    let names: string[];
    try {
      names = await readdir(join(this.dir, "items"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return claimed;
      throw error;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      // The chain is checked down to the file before its bytes are read, as every read does (plan §3.4).
      if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "items", name)) continue;
      const basename = name.slice(0, -5);
      if (isWorkItemId(basename)) claimed.add(basename);
      // A read failure rejects (plan §3.4): an unreadable record may hold an id, so creating past it could reuse one.
      const raw = await readFile(join(this.dir, "items", name), "utf8");
      try {
        const parsed: unknown = JSON.parse(raw);
        const saved = typeof parsed === "object" && parsed !== null && "recordVersion" in parsed && "item" in parsed ? parsed.item : parsed;
        const recordId = typeof saved === "object" && saved !== null && "id" in saved ? saved.id : undefined;
        if (isWorkItemId(recordId)) claimed.add(recordId);
      } catch (error) {
        // Unparseable bytes cannot name an id; a canonical basename above already holds its filename.
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    return claimed;
  }

  // undefined means missing; null means the existing record is damaged.
  private async read(id: string): Promise<ItemRecord | null | undefined> {
    if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "items", `${id}.json`)) return undefined;
    const path = workItemFile(this.dir, id);
    const raw = await readFile(path, "utf8");
    let record: ItemRecord | null = null;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === "object" && parsed !== null && "recordVersion" in parsed) {
        const privateRecord = itemRecordSchema.safeParse(parsed);
        if (privateRecord.success) {
          const item = normalizeWorkItem(privateRecord.data.item);
          if (item) record = { ...privateRecord.data, item };
        }
      } else {
        const item = normalizeWorkItem(parsed);
        if (item) record = { item, recordVersion: 1, revision: 0, receipts: {} };
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (record?.item.id === id) return record;
    if (!this.diagnosed.has(path)) {
      this.diagnosed.add(path);
      this.lockOptions.log?.(`Invalid work item record: ${path}`);
    }
    return null;
  }

  async create(input: CreateWorkItemInput, now: string): Promise<WorkItem> {
    return (await this.createInternal(input, now)).item;
  }

  /** The synchronous predicate must only check the item's identity. */
  async createOnce(input: CreateWorkItemInput, now: string, matches: (item: WorkItem) => boolean): Promise<{ item: WorkItem; created: boolean }> {
    return this.createInternal(input, now, matches);
  }

  private async createInternal(input: CreateWorkItemInput, now: string, matches?: (item: WorkItem) => boolean): Promise<{ item: WorkItem; created: boolean }> {
    if (!isTimestamp(now)) throw new Error("Invalid now timestamp.");
    const fields = normalizeCreateInput(input);
    if (!fields.ok) throw new Error(fields.error);
    const lock = await acquireWorkLock(this.dir, this.lockOptions);
    let item: WorkItem;
    try {
      const { stateRoot } = this.lockOptions;
      if (!validateFactoryPaths(stateRoot, this.dir, "items")) {
        await mkdir(join(this.dir, "items"), { recursive: true, mode: 0o700 });
      }
      if (matches) {
        for await (const record of this.records()) {
          if (matches(record.item)) return { item: record.item, created: false };
        }
      }
      const claimed = await this.claimed();
      let id: string;
      do {
        id = newWorkItemId();
      } while (claimed.has(id) || validateFactoryPaths(stateRoot, this.dir, "items", `${id}.json`));
      item = { version: 1, id, ...fields.value, status: "open", visits: [], createdAt: now, updatedAt: now };
      await this.write({ item, recordVersion: 1, revision: 0, receipts: {} });
    } finally {
      await lock.release();
    }
    this.onChange?.();
    return { item, created: true };
  }

  async setStage(id: string, input: SetWorkItemStageInput, now: string): Promise<WorkItem> {
    const fields = normalizeStageInput(input);
    if (!fields.ok) throw new Error(fields.error);
    return this.update(id, now, (item) => {
      closeVisit(item, now);
      const { status, ...stage } = fields.value;
      item.visits.push({ ...stage, at: now, leftAt: null });
      item.status = status;
      return true;
    });
  }

  async attachRun(id: string, runId: string, now: string): Promise<WorkItem> {
    if (typeof runId !== "string" || !runId.trim()) throw new Error("runId must not be blank.");
    return this.update(id, now, (item) => {
      const visit = currentVisit(item);
      if (!visit) throw new Error(`Work item ${id} has no open visit.`);
      if (visit.runId === runId) return false;
      visit.runId = runId;
      return true;
    });
  }

  /**
   * Returns an ended item to the Inbox with its run's closing note. Lock order: the caller already holds the project
   * protection lock (acquireProjectProtectionLock), and this then takes the factory work.lock; never take them in the
   * reverse order. The archive check runs while the item lock is held. A retry of the latest reopen (same operationId
   * and runId) is answered with the current item instead of reopening again.
   */
  async reopen(id: string, input: {
    runId: string; projectId: string; expectedRevision: number; operationId: string; now: string;
    archiveNote: () => Promise<string | null>;
  }): Promise<ReopenResult> {
    if (!isWorkItemId(id) || typeof input.runId !== "string" || !REOPEN_RUN_ID.test(input.runId) || !isTimestamp(input.now)
      || typeof input.operationId !== "string" || !input.operationId.trim()) throw new Error("Invalid reopen input.");
    let lock: WorkLock;
    try {
      lock = await acquireWorkLock(this.dir, this.lockOptions);
    } catch (error) {
      if (error instanceof WorkLockBusyError) return { ok: false, reason: "busy" };
      throw error;
    }
    let changed = false;
    try {
      const record = await this.read(id);
      if (!record) return { ok: false, reason: record === null ? "item-damaged" : "item-gone" };
      const item = record.item;
      const latest = item.reopenNotes?.at(-1);
      if (item.projectId === input.projectId && latest?.operationId === input.operationId && latest.runId === input.runId) return { ok: true, item };
      if (item.projectId !== input.projectId || record.revision !== input.expectedRevision) return { ok: false, reason: "item-moved" };
      if (item.status !== "ended") return { ok: false, reason: item.status === "shipped" ? "item-shipped" : "item-moved" };
      if (item.visits.at(-1)?.runId !== input.runId) return { ok: false, reason: "item-moved" };
      if (record.gateIntent) return { ok: false, reason: "gate-pending" };
      const note = await input.archiveNote();
      if (note === null) return { ok: false, reason: "run-gone" };
      closeVisit(item, input.now);
      retainWorktree(item);
      item.flow = null;
      item.status = "open";
      delete record.flowLaunch;
      item.reopenNotes = [...item.reopenNotes ?? [], { runId: input.runId, at: input.now, note: trimReopenNote(note), operationId: input.operationId }]
        .slice(-REOPEN_NOTES_MAX);
      item.updatedAt = input.now;
      record.revision++;
      const event = flowEventSchema.parse({ operationId: JSON.stringify(["reopen", id, record.revision]), at: input.now, event: {
        kind: "you", action: "reopened", actor: "user", itemId: id, projectId: input.projectId,
        runId: input.runId, text: `Reopened ${id} from ${input.runId}`,
      } });
      if (record.flowOutbox?.some((entry) => entry.operationId === event.operationId)) throw new Error("Reopen operation id is already in use.");
      (record.flowOutbox ??= []).push(event);
      await this.write(record);
      changed = true;
      return { ok: true, item };
    } finally {
      await lock.release();
      if (changed) this.onChange?.();
    }
  }

  async returnToInbox(id: string, note: string, now: string): Promise<WorkItem> {
    if (typeof note !== "string") throw new Error("note must be a string.");
    return this.update(id, now, (item) => {
      const closed = closeVisit(item, now, note);
      if (!closed && item.flow === null && item.status === "open") return false;
      retainWorktree(item);
      item.flow = null;
      item.status = "open";
      return true;
    });
  }

  async applyWorkstreamDelete(lease: FlowLease, input: {
    operation: string; projectId: string; projectPath: string; workstream: string;
    itemId: string; effect: "returns-to-inbox" | "goes-to-resets"; takenOver?: true; now: string; note: string;
  }): Promise<void> {
    if (!holdsFlowLease(lease, workLockDir(this.dir))) throw new Error("Workstream deletion needs the live namespace lock.");
    const result = await this.updateLocked(input.itemId, input.now, (item, record) => {
      if ((item.projectId != null ? item.projectId !== input.projectId : item.projectPath !== input.projectPath)
        || item.status === "shipped" || item.status === "ended") throw new FlowRevisionMismatchError();
      if (record.lastWorkstreamDelete === input.operation) return false;
      if (record.gateIntent) throw new PendingGateActionError();
      if (!!item.flow?.takenOver !== !!input.takenOver || (item.flow && item.flow.workstream !== input.workstream)) throw new FlowRevisionMismatchError();
      if (input.effect === "returns-to-inbox") {
        closeVisit(item, input.now, input.note);
        retainWorktree(item);
        item.flow = null;
        item.status = "open";
        delete record.flowLaunch;
      }
      if (item.goesTo?.workstream === input.workstream) item.goesTo = null;
      record.lastWorkstreamDelete = input.operation;
      return true;
    }, true);
    if (result.changed) this.onChange?.();
  }

  setFlowState(id: string, flow: ItemFlow | null, status: WorkItemStatus, now: string, commit?: FlowCommit): Promise<WorkItem> {
    return this.withFlowLock((save) => save(id, flow, status, now, commit));
  }

  /** Read pause, routing, capacity and the current visit under the same lock as the conditional save. */
  async withFlowLock<T>(task: (save: FlowSave, lease?: FlowLease) => Promise<T>): Promise<T> {
    const lock = await acquireWorkLock(this.dir, this.lockOptions);
    const lease = {} as FlowLease;
    activeFlowLeases.set(lease, lock.path);
    let active = true;
    let changed = false;
    try {
      return await task(async (id, flow, status, now, commit) => {
        if (!active) throw new Error("The flow lock is no longer held.");
        const result = await this.saveFlowLocked(id, flow, status, now, commit);
        changed ||= result.changed;
        return result.item;
      }, lease);
    } finally {
      active = false;
      activeFlowLeases.delete(lease);
      await lock.release();
      if (changed) this.onChange?.();
    }
  }

  private async saveFlowLocked(id: string, flow: ItemFlow | null, status: WorkItemStatus, now: string, commit?: FlowCommit) {
    if (!WORK_ITEM_STATUSES.includes(status)) throw new Error("Invalid work item status.");
    const normalized = normalizeItemFlow(flow);
    const open = commit?.openVisit ? normalizeStageInput(commit.openVisit) : undefined;
    if (open && !open.ok) throw new Error(open.error);
    return this.updateLocked(id, now, (item, record) => {
      if (commit && record.revision !== commit.expectedRevision) throw new FlowRevisionMismatchError();
      const gate = commit?.gate;
      const requestId = gate?.kind === "complete" ? gate.receipt.operationId : gate?.kind === "abort" ? gate.operationId : undefined;
      if (record.gateIntent && requestId !== record.gateIntent.action.operationId) {
        throw new PendingGateActionError();
      }
      if (gate?.kind === "abort") {
        if (!record.gateIntent) return false;
        delete record.gateIntent;
        return true;
      }
      if (gate?.kind === "prepare") {
        if (gate.intent.action.projectId !== item.projectId) throw new Error("Gate action does not belong to this project.");
        record.gateIntent = gateIntentSchema.parse(gate.intent);
        return true;
      }
      if (gate?.kind === "complete") {
        const receipt = gateActionSchema.parse(gate.receipt);
        if (receipt.projectId !== item.projectId) throw new Error("Gate action does not belong to this project.");
        record.gateActions = { ...record.gateActions, [receipt.operationId]: receipt };
        record.lastGateAction = receipt.operationId;
        delete record.gateIntent;
      }
      const visit = currentVisit(item);
      const runId = commit?.attachRunId;
      const attach = runId !== undefined && runId !== visit?.runId;
      if (attach) {
        if (!visit || (runId !== null && !runId.trim())) throw new Error("An open visit and nonblank run id are required.");
        visit.runId = runId;
      }
      const pending = normalized?.pendingEffect;
      if (commit?.cancelCommandLaunch) {
        const { effectId, visit, at } = commit.cancelCommandLaunch;
        const prior = record.flowLaunch;
        const effect = item.flow?.pendingEffect;
        if (!prior || prior.receipt || prior.effectId !== effectId || prior.visit !== visit || prior.at !== at
          || item.flow?.visit !== visit || !effect || effect.id !== effectId || effect.visit !== visit || effect.started
          || !(effect.type === "run-command" ? effect.source !== "inline" : effect.type === "evaluate-exit" && effect.how === "command")) {
          throw new FlowRevisionMismatchError();
        }
        delete record.flowLaunch;
        return true;
      }
      const launch = commit?.launch ?? record.flowLaunch;
      const matches = launch && pending?.id === launch.effectId && pending.visit === launch.visit;
      if (commit?.launch && !matches) throw new Error("The launch does not belong to the current effect and visit.");
      const nextLaunch = matches ? flowLaunchSchema.parse(launch) : undefined;
      if (commit?.recoveryAck) {
        const ack = recoveryAckSchema.parse(commit.recoveryAck);
        const { binding, operationId, outcome } = ack;
        const completion = commit.events?.filter(entry => entry.operationId === operationId);
        const event = completion?.[0]?.event;
        if (gate || matches || commit.launch || outcome.kind !== "result" || completion?.length !== 1
          || !matchesRecoveryFence({ item, revision: record.revision, visit: visitIdentity(item), launch: record.flowLaunch,
            gateIntent: record.gateIntent }, binding)
          || event?.kind !== "command" || event.actor !== "conductor" || event.data?.recovered !== true
          || event.action !== (outcome.result.timedOut ? "timed-out" : "finished")
          || event.data?.exitCode !== outcome.result.exitCode || event.data?.durationMs !== outcome.result.durationMs
          || record.recoveryAcks?.some(prior => prior.binding.context.invocationId === binding.context.invocationId)) {
          throw new FlowRevisionMismatchError();
        }
        (record.recoveryAcks ??= []).push(ack);
      }
      // The exact receipt and its completion leave the item in the same atomic replacement.
      const prior = record.flowLaunch;
      const effect = item.flow?.pendingEffect;
      const context = prior?.receipt?.kind === "command" ? prior.receipt.handle.context : undefined;
      if (context && prior && effect?.started && !matches && prior.effectId === effect.id && prior.visit === effect.visit
        && item.flow?.visit === effect.visit && item.projectId === context.projectId && commit?.events) {
        const block = context.trigger === "block" && effect.type === "run-command" && effect.source !== "inline"
          && effect.command === context.commandId;
        const exit = context.trigger === "exit" && effect.type === "evaluate-exit" && effect.how === "command"
          && effect.runId === context.runId;
        if ((block || exit) && commit.events.some(({ event, operationId }) =>
          event.kind === "command" && event.actor === "conductor" && (event.action === "finished" || event.action === "timed-out")
          && event.data?.command === context.commandId && operationId === (block
            ? `engine:${id}:${item.flow!.seq + 1}:0` : `${effect.id}:exit-command:finished`))) {
          (record.commandAcks ??= []).push({ itemId: id, projectId: context.projectId, commandId: context.commandId,
            invocationId: context.invocationId, effectId: effect.id, visit: effect.visit });
        }
      }
      if (commit?.decision) {
        const receipt = appliedReceiptSchema.parse(commit.decision);
        (record.decisionReceipts ??= []).push(receipt);
        if (receipt.outcome === "decided" && item.flow?.pendingEffect?.type === "ask-decision") {
          (record.decisionSnapshots ??= {})[receipt.decisionId] = item.flow;
        }
      }
      if (commit?.route === null) delete item.route;
      else if (commit?.route) item.route = commit.route;
      if (commit?.duplicate === null) delete item.duplicate;
      else if (commit?.duplicate) item.duplicate = commit.duplicate;
      if (commit && !commit.decision && commit.route === undefined && commit.duplicate === undefined && !gate && !open && (commit.closeNote === undefined || !visit) && !commit.events?.length && !attach
        && status === item.status && isDeepStrictEqual(normalized, item.flow) && isDeepStrictEqual(nextLaunch, record.flowLaunch)) return false;
      if (normalized?.uiSource && item.flow?.pendingEffect?.type === "start-stage" && prior?.receipt?.kind === "stage") {
        record.uiStage = { flow: item.flow, launch: prior, runId: normalized.uiSource.runId };
      }
      if (!normalized?.uiSource) delete record.uiStage;
      if (record.uiTransition && (normalized?.uiGrant?.operationId === record.uiTransition.operationId
        || normalized?.visit !== record.uiTransition.sourceVisit)) delete record.uiTransition;
      if (nextLaunch) record.flowLaunch = nextLaunch;
      else delete record.flowLaunch;
      if (open || commit?.closeNote !== undefined) closeVisit(item, now, commit?.closeNote);
      if (open) {
        const { status: _status, ...stage } = open.value;
        item.visits.push({ ...stage, at: now, leftAt: null });
      }
      retainWorktree(item, normalized);
      item.flow = normalized;
      item.status = status;
      if (commit?.events?.length) {
        const outbox = record.flowOutbox ??= [];
        for (const entry of commit.events) {
          const bound = flowEventSchema.parse({ ...entry, event: { ...entry.event, itemId: id, projectId: item.projectId } });
          const previous = outbox.find(({ operationId }) => operationId === bound.operationId);
          if (!previous) outbox.push(bound);
          else if (!isDeepStrictEqual(previous, bound)) throw new Error(`Flow event ${bound.operationId} already has a different payload.`);
        }
      }
      return true;
    }, !!(commit?.launch?.admissionWait || commit?.launch?.admissionFence || commit?.launch?.receipt || flow?.uiGrant));
  }

  private requireRecoveryLease(lease: FlowLease): void {
    if (!holdsFlowLease(lease, workLockDir(this.dir))) throw new Error("Recovery acknowledgment needs the live namespace lock.");
  }

  async recoveryAck(itemId: string, invocationId: string, lease: FlowLease): Promise<RecoveryAck | undefined> {
    this.requireRecoveryLease(lease);
    if (!isWorkItemId(itemId)) return;
    const record = await this.read(itemId);
    return record?.recoveryAcks?.find(ack => ack.binding.context.invocationId === invocationId);
  }

  async clearRecoveryAck(ack: RecoveryAck, lease: FlowLease): Promise<void> {
    this.requireRecoveryLease(lease);
    const { claim } = recoveryAckSchema.parse(ack).binding;
    if (!isWorkItemId(claim.itemId)) return;
    const record = await this.read(claim.itemId);
    if (!record?.recoveryAcks) return;
    const index = record.recoveryAcks.findIndex(prior => isDeepStrictEqual(prior, ack));
    if (index < 0) return;
    record.recoveryAcks.splice(index, 1);
    if (!record.recoveryAcks.length) delete record.recoveryAcks;
    await this.write(record, true);
  }

  async *pendingRecoveryAcks(): AsyncGenerator<RecoveryAck> {
    for await (const { recoveryAcks } of this.records()) yield* recoveryAcks ?? [];
  }

  async replayCommandAcks(settle: (ack: CommandAcknowledgment) => Promise<void>): Promise<void> {
    for await (const { item, commandAcks } of this.records()) {
      if (!commandAcks?.length) continue;
      for (const ack of commandAcks) {
        if (ack.itemId !== item.id || ack.projectId !== item.projectId) throw new Error("Command acknowledgment owner mismatch.");
        await settle(ack); // Takes work.lock itself. Replaying a settled acknowledgment is harmless.
      }
      const lock = await acquireWorkLock(this.dir, this.lockOptions);
      try {
        const record = await this.requireRecord(item.id);
        const pending = record.commandAcks;
        if (!pending) continue;
        const remaining = pending.filter((ack) => !commandAcks.some((prior) => isDeepStrictEqual(ack, prior)));
        if (remaining.length === pending.length) continue;
        if (remaining.length) record.commandAcks = remaining;
        else delete record.commandAcks;
        await this.write(record, true);
      } finally { await lock.release(); }
    }
  }

  /** One item's events that are saved but not yet in the event log. */
  async flowEventsOf(id: string): Promise<readonly PendingFlowEvent[]> {
    return (isWorkItemId(id) ? await this.read(id) : undefined)?.flowOutbox ?? [];
  }

  async *pendingFlowEvents(): AsyncGenerator<{ itemId: string; entry: PendingFlowEvent }> {
    for await (const { item, flowOutbox } of this.records()) {
      for (const entry of flowOutbox ?? []) yield { itemId: item.id, entry };
    }
  }

  /** Append/notify outside the item lock. If append succeeded before a crash, appendOnce adopts the original row. */
  async replayFlowEvents(recordOnce: (operationId: string, event: FactoryWriteEvent, at: string) => Promise<unknown>): Promise<void> {
    for await (const { itemId, entry } of this.pendingFlowEvents()) {
      const acknowledged = await recordOnce(entry.operationId, entry.event, entry.at);
      if (entry.event.kind === "you" && entry.event.action === "reopened") {
        const expected = normalizeEventInput(entry.event);
        const actual = normalizeEventInput(acknowledged as AppendFactoryEventInput);
        if (!expected.ok || !actual.ok || !isDeepStrictEqual(expected.value, actual.value)
          || !acknowledged || typeof acknowledged !== "object" || !("at" in acknowledged) || acknowledged.at !== entry.at) {
          // Leave this entry pending and keep mirroring the rest of the outbox: one bad acknowledgement must not stall every item.
          (this.lockOptions.log ?? console.warn)(`Reopen audit for ${itemId} stays pending: the event log acknowledged a different event for ${entry.operationId}.`);
          continue;
        }
      }
      const lock = await acquireWorkLock(this.dir, this.lockOptions);
      try {
        const record = await this.requireRecord(itemId);
        const pending = record.flowOutbox;
        const index = pending?.findIndex((row) => row.operationId === entry.operationId) ?? -1;
        if (pending && index !== -1 && isDeepStrictEqual(pending[index], entry)) {
          pending.splice(index, 1);
          if (!pending.length) delete record.flowOutbox;
          await this.write(record);
        }
      } finally {
        await lock.release();
      }
    }
  }

  async setStatus(id: string, status: WorkItemStatus, now: string, note?: string): Promise<WorkItem> {
    if (!WORK_ITEM_STATUSES.includes(status)) throw new Error("Invalid work item status.");
    if (note !== undefined && typeof note !== "string") throw new Error("note must be a string.");
    return this.update(id, now, (item) => {
      const visit = note === undefined ? null : currentVisit(item);
      const noteChanged = visit !== null && note !== undefined && visit.note !== note;
      if (item.status === status && !noteChanged) return false;
      if (noteChanged) visit.note = note;
      item.status = status;
      return true;
    });
  }

  private async update(id: string, now: string, patch: (item: WorkItem, record: ItemRecord) => boolean): Promise<WorkItem> {
    const lock = await acquireWorkLock(this.dir, this.lockOptions);
    let result: Awaited<ReturnType<WorkItems["updateLocked"]>>;
    try {
      result = await this.updateLocked(id, now, (item, record) => {
        if (record.gateIntent) throw new PendingGateActionError();
        return patch(item, record);
      });
    } finally {
      await lock.release();
    }
    if (result.changed) this.onChange?.();
    return result.item;
  }

  private async updateLocked(id: string, now: string, patch: (item: WorkItem, record: ItemRecord) => boolean, durable = false): Promise<{ item: WorkItem; changed: boolean }> {
    if (!isWorkItemId(id)) throw new Error(`Work item ${id} was not found.`);
    if (!isTimestamp(now)) throw new Error("Invalid now timestamp.");
    const existing = await this.requireRecord(id);
    const { item } = existing;
    if (!durable) await assertWorkstreamWriteAdmitted(this.dir, this.lockOptions.stateRoot, { itemId: id });
    if (!patch(item, existing)) return { item, changed: false };
    if (!durable) {
      await assertWorkstreamWriteAdmitted(this.dir, this.lockOptions.stateRoot, {
        projectId: item.projectId, projectPath: item.projectPath, workstream: item.flow?.workstream ?? currentVisit(item)?.workstream,
      });
    }
    item.updatedAt = now;
    existing.revision++;
    await this.write(existing, durable || !!existing.commandAcks?.length || !!existing.decisionReceipts?.length || !!item.duplicate);
    return { item, changed: true };
  }
}
