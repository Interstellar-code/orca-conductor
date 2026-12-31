import { randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readdir, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  APPROVAL_EVENT_ACTIONS, ApprovalError, ApprovalRecordSchema, DIRECT_APPROVAL_TTL_MS, MAX_APPROVAL_TTL_MS,
  approvalState, canonicalJson, digestBrief,
  type ApprovalErrorCode, type ApprovalPrincipal, type ApprovalRecord, type BriefApprovalScope,
  type GateApprovalScope, type PlanApprovalScope,
} from "../shared/approvals";
import type { Run } from "../shared/collab";
import { validateFactoryPaths, validateStateFile } from "../shared/paths";
import type { FactoryEventData } from "../shared/work-items";
import { syncDirectory, writeAtomic } from "./atomic-write";
import { ApprovalStore, type LockedApprovalStore, type UnsignedApprovalRecord } from "./approval-store";
import type { FactoryWriteEvent, FactoryWriter } from "./factory-writer";
import { readPlanDigest } from "./plan-import";
import type { FlowLease } from "./work-items";
import { SHARED_SAVE_WAIT_MS } from "./work-lock";

const timestamp = z.iso.datetime({ offset: true });
const opId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const approvalName = /^APR-[0-9a-f]{8}\.json$/;
const auditName = /^audit-[0-9a-f-]{36}\.json$/;
/** Delivered audit files older than this move into one archive file; nothing is deleted (#118). */
export const AUDIT_ARCHIVE_AFTER_MS = 90 * 24 * 60 * 60 * 1000;
/** Files moved per recovery, so a large backlog never delays one owner action for long. */
export const AUDIT_ARCHIVE_BATCH = 100;
const action = z.enum([...APPROVAL_EVENT_ACTIONS.you, ...APPROVAL_EVENT_ACTIONS.conductor, "gate-approved"]);
type Action = z.infer<typeof action>;
const ordinal: Record<Action, number> = {
  "approval-requested": 0, "approval-granted": 1, "approval-used": 2, "gate-approved": 3,
  "approval-expired": 4, "approval-refused": 5, "approval-undone": 6, "approval-revoked": 7,
};
const scopeProjection = z.strictObject({
  approvalId: z.string().optional(), kind: z.enum(["plan", "gate", "brief"]).optional(), repo: z.string().optional(),
  planPath: z.string().optional(), phase: z.number().nullable().optional(), itemId: z.string().optional(),
  blockId: z.string().optional(), visitAt: timestamp.optional(), runId: z.string().optional(), code: z.string().optional(),
});
const auditRow = z.strictObject({
  action, ordinal: z.number().int().nonnegative(), operationId: opId, at: timestamp,
  scope: scopeProjection, delivered: z.boolean(),
});
const kickoffPayload = z.strictObject({
  workspaceRoot: z.string().min(1),
  run: z.custom<Run>((raw) => typeof raw === "object" && raw !== null && "id" in raw && typeof raw.id === "string"
    && "createdAt" in raw && typeof raw.createdAt === "string" && "tasks" in raw && Array.isArray(raw.tasks)),
});
const entryBase = { version: z.literal(1), rows: z.array(auditRow) };
const approvalEntry = z.strictObject({
  ...entryBase,
  type: z.literal("approval"),
  order: z.number().int().positive(),
  publicationPending: z.boolean(),
  boundOperation: opId.optional(),
  grant: ApprovalRecordSchema,
  terminal: ApprovalRecordSchema.optional(),
  kickoff: kickoffPayload.optional(),
  kickoffRefusal: z.string().optional(),
}).refine(({ grant, terminal, kickoff }) => grant.status === "granted"
  && (!terminal || (terminal.id === grant.id && terminal.kind === grant.kind && terminal.status !== "granted"))
  && (!kickoff || (terminal?.usedBy?.kind === "kickoff" && terminal.usedBy.runId === kickoff.run.id)));
const journalSchema = z.discriminatedUnion("type", [approvalEntry, z.strictObject({ ...entryBase, type: z.literal("audit") })]);
type Journal = z.infer<typeof journalSchema>;
type ApprovalEntry = z.infer<typeof approvalEntry>;
type AuditRow = z.infer<typeof auditRow>;
type ScopeProjection = z.infer<typeof scopeProjection>;

type PlanRecord = Extract<ApprovalRecord, { kind: "plan" }>;
type GateRecord = Extract<ApprovalRecord, { kind: "gate" }>;
type BriefRecord = Extract<ApprovalRecord, { kind: "brief" }>;
export type ApprovalFactoryVisit = NonNullable<PlanRecord["factoryGrant"]>;
export type ApprovalKickoffIntent = z.infer<typeof kickoffPayload> & { approvalId: string; repo: string; factoryGrant?: ApprovalFactoryVisit };

type GrantPlan = { principal: ApprovalPrincipal; scope: PlanApprovalScope; planDigest: string; workspaceRoot: string; ttlMs?: number }
  & ({ factoryGrant?: undefined; operationId?: string } | { factoryGrant: ApprovalFactoryVisit; operationId: string });
type ConsumePlan = { approvalId: string; repo: string; workspaceRoot: string; run: Run; factoryGrant?: ApprovalFactoryVisit };

interface FactoryGateGrant {
  operationId: string;
  principal: ApprovalPrincipal;
  scope: GateApprovalScope;
  at: string;
  approvalId?: string;
  plan?: { scope: PlanApprovalScope; digest: string; workspaceRoot: string };
}

type FactoryPlanRevocation = GateApprovalScope & { approvalId: string; grantOperationId: string; at: string };

interface ApprovalDependencies {
  stateRoot?: string;
  writer: Pick<FactoryWriter, "recordOnce">;
  clock: () => string;
  /** Returns the current open visit only when repo, item and stable block match. */
  openVisit: (repo: string, itemId: string, blockId: string) => Promise<string | null>;
  readPlanDigest?: typeof readPlanDigest;
  readRun?: (id: string) => Promise<Run | undefined>;
  /** Where skipped stray files are reported. */
  log?: (message: string) => void;
  /** Leave audit-only files out of recovery until settleAudits has read them; the caller must call it once it is up. */
  deferAudits?: boolean;
}

interface Transaction {
  at: string;
  locked: LockedApprovalStore;
  changed: Set<string>;
  verified?: ApprovalRecord;
}

const reopened = "The gate was reopened after you approved it. Approve again.";
const otherWorkspace = "The approval is for a lead in another workspace. Ask the owner to approve this lead's plan.";
const knownOwner = (principal: ApprovalPrincipal) => principal?.type === "owner"
  && (principal.via === "panel" || principal.via === "cli") && typeof principal.osUser === "string" && principal.osUser !== "";
const rowKey = ({ operationId, ordinal }: AuditRow) => `approval:${operationId}:${ordinal}`;

function row(at: string, operationId: string, action: Action, scope: ScopeProjection): AuditRow {
  return { at, action, operationId, ordinal: ordinal[action], scope, delivered: false };
}

function project(record: ApprovalRecord): ScopeProjection {
  const { scope } = record;
  const common = { approvalId: record.id, kind: record.kind, repo: scope.repo };
  if (record.kind === "plan") return { ...common, planPath: record.scope.planPath, phase: record.scope.phase, ...record.factoryGrant };
  if (record.kind === "gate") return { ...common, itemId: record.scope.itemId, blockId: record.scope.blockId, visitAt: record.scope.visitAt };
  return { ...common, itemId: record.scope.itemId };
}

function eventFor(audit: AuditRow): FactoryWriteEvent {
  const { action, operationId, scope: { repo, itemId, runId, ...detail } } = audit;
  const data: FactoryEventData = { operationId };
  for (const [key, value] of Object.entries({ ...detail, itemId })) if (value !== undefined) data[key] = value;
  const fields = {
    projectId: repo ?? null, itemId: itemId ?? null, runId: runId ?? null,
    text: `${action}${detail.approvalId ? ` ${detail.approvalId}` : ""}`,
    data,
  };
  switch (action) {
    case "approval-requested": case "approval-granted": case "approval-undone": case "approval-revoked": case "gate-approved":
      return { ...fields, action, kind: "you", actor: "user" };
    default: return { ...fields, action, kind: "conductor", actor: "conductor" };
  }
}

function sameVisit(a: ApprovalFactoryVisit | undefined, b: ApprovalFactoryVisit | undefined): boolean {
  return a === undefined || b === undefined ? a === b : a.itemId === b.itemId && a.blockId === b.blockId && a.visitAt === b.visitAt;
}

function scopeVisit({ itemId, blockId, visitAt }: ApprovalFactoryVisit): ApprovalFactoryVisit {
  return { itemId, blockId, visitAt };
}

export class ApprovalService {
  private readonly folder: string;
  private readonly store: ApprovalStore;
  private readonly reported = new Set<string>();
  /** Audit files with every row delivered, with their newest row's time. They never change again, so they are read once (#118). */
  private readonly settled = new Map<string, number>();
  private readonly archive: string;
  private archiving = false;
  /** While true, recovery leaves the audit-only files to settleAudits, so neither start-up nor an owner action waits for thousands of them. */
  private deferring: boolean;
  private stopped = false;
  private settling: Promise<void> | undefined;

  constructor(private readonly dir: string, private readonly deps: ApprovalDependencies) {
    this.folder = join(dir, "approval-transitions");
    this.archive = join(dir, "approval-audit-archive.jsonl");
    this.store = new ApprovalStore(dir, { stateRoot: deps.stateRoot, log: deps.log, waitMs: SHARED_SAVE_WAIT_MS });
    this.deferring = deps.deferAudits ?? false;
  }

  /** Delivers the audit files that start-up left. After a failure the next recovery reads them itself and reports the cause. */
  settleAudits(): Promise<void> {
    return this.settling ??= (async () => {
      try {
        const names = (await this.names()).filter((name) => auditName.test(name));
        await this.flush(names, () => this.stopped);
      } finally {
        if (!this.stopped) this.deferring = false;
      }
    })();
  }

  /** Ends settleAudits after the file it is on. The rest waits for the next start. */
  async stop(): Promise<void> {
    this.stopped = true;
    await this.settling?.catch(() => undefined);
  }

  grantPlanApproval(input: GrantPlan): Promise<PlanRecord> {
    return this.change(async (tx) => {
      if (!knownOwner(input.principal)) throw new ApprovalError("GRANT_FORBIDDEN");
      const at = Date.parse(tx.at);
      const ttl = input.factoryGrant ? MAX_APPROVAL_TTL_MS : input.ttlMs ?? DIRECT_APPROVAL_TTL_MS;
      if (!Number.isSafeInteger(ttl) || ttl <= 0 || ttl > MAX_APPROVAL_TTL_MS) {
        throw new ApprovalError("GRANT_PLAN_INVALID", "Choose an approval duration greater than zero and at most seven days.");
      }
      if (await this.freshPlan(input.workspaceRoot, input.scope.planPath) !== input.planDigest) throw new ApprovalError("GRANT_DIGEST_STALE");
      if (input.factoryGrant) await this.requireVisit(input.scope.repo, input.factoryGrant);
      return this.grant(tx, {
        kind: "plan", authority: { policy: "owner-v1", allows: ["start-plan"] },
        scope: input.scope, planDigest: input.planDigest, factoryGrant: input.factoryGrant,
        expiresAt: new Date(at + ttl).toISOString(),
      }, input.principal, input.operationId, input.factoryGrant !== undefined);
    });
  }

  grantGateApproval(input: { principal: ApprovalPrincipal; scope: GateApprovalScope; operationId: string }): Promise<GateRecord> {
    return this.change(async (tx) => {
      if (!knownOwner(input.principal)) throw new ApprovalError("GRANT_FORBIDDEN");
      await this.requireVisit(input.scope.repo, input.scope);
      return this.grant(tx, {
        kind: "gate", authority: { policy: "owner-v1", allows: ["pass-gate"] }, scope: input.scope, expiresAt: null,
      }, input.principal, input.operationId, true);
    });
  }

  grantBriefApproval(input: { principal: ApprovalPrincipal; scope: BriefApprovalScope; brief: unknown; ttlMs?: number; operationId?: string }): Promise<BriefRecord> {
    return this.change((tx) => {
      if (!knownOwner(input.principal)) throw new ApprovalError("GRANT_FORBIDDEN");
      const ttl = input.ttlMs ?? DIRECT_APPROVAL_TTL_MS;
      if (!Number.isSafeInteger(ttl) || ttl <= 0 || ttl > MAX_APPROVAL_TTL_MS) throw new ApprovalError("GRANT_PLAN_INVALID", "Choose an approval duration greater than zero and at most seven days.");
      return this.grant(tx, {
        kind: "brief", authority: { policy: "owner-v1", allows: ["confirm-brief"] }, scope: input.scope,
        briefDigest: digestBrief(input.brief), expiresAt: new Date(Date.parse(tx.at) + ttl).toISOString(),
      }, input.principal, input.operationId, false);
    });
  }

  consumePlanApproval(input: ConsumePlan): Promise<PlanRecord> {
    return this.change(async (tx) => {
      const entry = await this.exact(tx, input.approvalId);
      const record = this.available(entry, tx.at);
      const plan = input.run.plan;
      if (record.kind !== "plan" || !plan || record.scope.repo !== input.repo || record.scope.planPath !== plan.path
        || record.scope.phase !== plan.phase || (record.scope.entry ?? null) !== (plan.entry ?? null) || !sameVisit(record.factoryGrant, input.factoryGrant)) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      if (record.scope.workspaceId !== undefined && record.scope.workspaceId !== input.run.workspaceId) {
        throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", otherWorkspace);
      }
      if (record.factoryGrant) await this.requireVisit(input.repo, record.factoryGrant);
      if (record.planDigest !== plan.digest || record.planDigest !== await this.freshPlan(input.workspaceRoot, plan.path)) {
        throw new ApprovalError("APPROVAL_DIGEST_MISMATCH");
      }
      return this.terminal(tx, entry, { ...record, status: "used", usedBy: { kind: "kickoff", runId: input.run.id, at: tx.at } },
        "approval-used", randomUUID(), { workspaceRoot: input.workspaceRoot, run: input.run });
    });
  }

  consumeGateApproval(input: GateApprovalScope & { approvalId: string; operationId: string }): Promise<GateRecord> {
    return this.change((tx) => this.useGate(tx, input, true));
  }

  /** Validate before the caller writes an intent. Issuance and passage then use the same lock. */
  async checkFactoryGate(lease: FlowLease, input: FactoryGateGrant): Promise<ApprovalRecord | undefined> {
    const tx = this.gateTransaction(lease, input.at);
    if (!knownOwner(input.principal) || !opId.safeParse(input.operationId).success) throw new ApprovalError("GRANT_FORBIDDEN");
    await this.requireVisit(input.scope.repo, input.scope);
    const { plan } = input;
    if (plan && (plan.scope.repo !== input.scope.repo
      || await this.freshPlan(plan.workspaceRoot, plan.scope.planPath) !== plan.digest)) {
      throw new ApprovalError("APPROVAL_DIGEST_MISMATCH");
    }
    if (input.approvalId) {
      const { record } = await this.boundGate(tx, input.approvalId, input.operationId, input.scope);
      if (record.principal.osUser !== input.principal.osUser || (plan
        ? record.kind !== "plan" || record.planDigest !== plan.digest || canonicalJson(record.scope) !== canonicalJson(plan.scope)
        : record.kind !== "gate")) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      return record;
    }
  }

  /** Prove absence of this exact durable operation before F9 discards a stale prepare. */
  async hasFactoryGateBinding(lease: FlowLease, operationId: string): Promise<boolean> {
    this.store.underFlowLock(lease);
    if (!opId.safeParse(operationId).success) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    for (const name of await this.names()) {
      if (!approvalName.test(name)) continue;
      const entry = await this.readJournal(name);
      if (entry?.type !== "approval") throw new ApprovalError("APPROVAL_UNREADABLE");
      if (entry.boundOperation === operationId) return true;
    }
    return false;
  }

  async grantAndPassFactoryGate(lease: FlowLease, input: FactoryGateGrant): Promise<PlanRecord | GateRecord> {
    const existing = await this.checkFactoryGate(lease, input);
    const tx = this.gateTransaction(lease, input.at);
    const { scope, plan, principal, operationId } = input;
    if (plan) {
      if (existing?.kind === "plan") return existing;
      const record = await this.grant<PlanRecord>(tx, {
        kind: "plan", authority: { policy: "owner-v1", allows: ["start-plan"] },
        scope: plan.scope, factoryGrant: scopeVisit(scope), planDigest: plan.digest,
        expiresAt: new Date(Date.parse(tx.at) + MAX_APPROVAL_TTL_MS).toISOString(),
      }, principal, operationId, true);
      if (record.status !== "granted") throw new ApprovalError(record.status === "used" ? "APPROVAL_USED" : "APPROVAL_REVOKED");
      if (record.principal.osUser !== principal.osUser) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      return record;
    }
    const granted = existing ?? await this.grant<GateRecord>(tx, {
      kind: "gate", authority: { policy: "owner-v1", allows: ["pass-gate"] }, scope, expiresAt: null,
    }, principal, operationId, true);
    if (granted.principal.osUser !== principal.osUser) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    return this.useGate(tx, { ...scope, operationId, approvalId: granted.id }, false);
  }

  async checkFactoryPlanRevocation(lease: FlowLease, input: FactoryPlanRevocation): Promise<void> {
    await this.revocableFactoryPlan(this.gateTransaction(lease, input.at), input);
  }

  async revokeUnusedFactoryPlan(lease: FlowLease, input: FactoryPlanRevocation & { operationId: string }): Promise<void> {
    const tx = this.gateTransaction(lease, input.at);
    const { entry, grant } = await this.revocableFactoryPlan(tx, input);
    if (entry.terminal) {
      await this.reconcilePublication(tx.locked, entry);
      return;
    }
    await this.terminal(tx, entry, { ...grant, status: "revoked", usedBy: null }, "approval-revoked", input.operationId);
  }

  private async revocableFactoryPlan(tx: Transaction, input: FactoryPlanRevocation) {
    const entry = await this.exact(tx, input.approvalId);
    const { grant } = entry;
    if (grant.kind !== "plan" || entry.boundOperation !== input.grantOperationId || grant.scope.repo !== input.repo
      || !sameVisit(grant.factoryGrant, input)) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    if (entry.terminal?.status === "used") throw new ApprovalError("APPROVAL_USED");
    return { entry, grant };
  }

  private gateTransaction(lease: FlowLease, at: string): Transaction {
    return { at, locked: this.store.underFlowLock(lease), changed: new Set() };
  }

  private async boundGate(tx: Transaction, id: string, operationId: string, scope: GateApprovalScope) {
    const entry = await this.exact(tx, id);
    const { grant } = entry;
    const visit = grant.kind === "plan" ? grant.factoryGrant : grant.kind === "gate" ? grant.scope : undefined;
    if (grant.scope.repo !== scope.repo || !sameVisit(visit, scope)) {
      throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    }
    if (entry.boundOperation !== operationId) {
      throw new ApprovalError(entry.terminal?.kind === "gate" && entry.terminal.status === "used"
        ? "APPROVAL_USED" : "APPROVAL_SCOPE_MISMATCH");
    }
    const replay = entry.terminal?.kind === "gate" && entry.terminal.usedBy?.operationId === operationId;
    return { entry, replay, record: replay ? entry.terminal! : this.available(entry, tx.at) };
  }

  private async useGate(tx: Transaction, input: GateApprovalScope & { approvalId: string; operationId: string }, auditDecision: boolean): Promise<GateRecord> {
    const { entry, replay, record } = await this.boundGate(tx, input.approvalId, input.operationId, input);
    if (record.kind !== "gate") throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    if (replay) {
      await this.reconcilePublication(tx.locked, entry);
      tx.changed.add(`${record.id}.json`);
      return record;
    }
    await this.requireVisit(input.repo, input);
    return this.terminal(tx, entry, {
      ...record, status: "used",
      usedBy: { kind: "gate", operationId: input.operationId, ...scopeVisit(input), at: tx.at },
    }, "approval-used", input.operationId, undefined, auditDecision);
  }

  consumeBriefApproval(input: { approvalId: string; repo: string; itemId?: string; brief: unknown; runId: string }): Promise<BriefRecord> {
    return this.change(async (tx) => {
      const entry = await this.exact(tx, input.approvalId);
      const record = this.available(entry, tx.at);
      if (record.kind !== "brief" || record.scope.repo !== input.repo || record.scope.itemId !== input.itemId) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      if (digestBrief(input.brief) !== record.briefDigest) {
        throw new ApprovalError("APPROVAL_DIGEST_MISMATCH", "The brief changed after you approved it. Review it and approve again.");
      }
      const run = await this.deps.readRun?.(input.runId);
      if (run?.approvalId !== record.id || run.projectId !== input.repo || (run.itemId ?? undefined) !== input.itemId || !run.brief) {
        throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      }
      const { userConfirmation: _userConfirmation, ...brief } = run.brief;
      if (digestBrief(brief) !== record.briefDigest) throw new ApprovalError("APPROVAL_DIGEST_MISMATCH");
      return this.terminal(tx, entry, { ...record, status: "used", usedBy: { kind: "kickoff", runId: run.id, at: tx.at } }, "approval-used", randomUUID());
    });
  }

  undoApproval(approvalId: string, principal: ApprovalPrincipal, repo?: string, operationId: string = randomUUID()): Promise<ApprovalRecord> {
    return this.withdraw(approvalId, principal, repo, "approval-undone", operationId);
  }

  revokeApproval(approvalId: string, principal: ApprovalPrincipal, repo?: string, operationId: string = randomUUID()): Promise<ApprovalRecord> {
    return this.withdraw(approvalId, principal, repo, "approval-revoked", operationId);
  }

  readApprovalRecords(includeKickoffStatus = false): Promise<(ApprovalRecord & { kickoffStatus?: "pending" | "failed" })[]> {
    return this.store.withLock(async (locked) => {
      const records = await locked.list();
      const current: ApprovalEntry[] = [];
      for (const record of records) current.push(await this.entry(record));
      current.sort((a, b) => b.order - a.order);
      return current.map(({ terminal, grant, kickoff, kickoffRefusal }) => {
        const record = terminal ?? grant;
        if (!includeKickoffStatus || (!kickoff && !kickoffRefusal)) return record;
        return { ...record, kickoffStatus: kickoff ? "pending" : "failed" };
      });
    });
  }

  recordRequest(operationId: string, repo?: string): Promise<void> {
    return this.change((tx) => this.recordAudit(tx, "approval-requested", { repo }, opId.parse(operationId)));
  }

  recordRefusal(code: ApprovalErrorCode, operationId?: string): Promise<void> {
    return this.change((tx) => this.recordAudit(tx, "approval-refused", { code }, opId.safeParse(operationId).data));
  }

  /** A definitive refusal is terminal, but only a created or adopted run counts as complete. */
  async finishKickoff(approvalId: string, runId: string, refusal?: ApprovalErrorCode | void): Promise<void> {
    await this.store.withLock(async () => {
      const name = `${approvalId}.json`;
      const entry = approvalName.test(name) ? await this.readJournal(name) : undefined;
      if (entry?.type !== "approval" || entry.terminal?.usedBy?.kind !== "kickoff" || entry.terminal.usedBy.runId !== runId) {
        throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      }
      if (entry.kickoff) {
        delete entry.kickoff;
        if (refusal) entry.kickoffRefusal = refusal;
        await this.writeJournal(name, entry);
      }
    });
  }

  /** Reconcile approved records before exposing handlers; append is always outside the work lock. */
  async recover(materialize?: (intent: ApprovalKickoffIntent) => Promise<ApprovalErrorCode | "pending" | void>): Promise<void> {
    const { names, intents } = await this.store.withLock(async (locked) => {
      const names = await this.names();
      const intents: ApprovalKickoffIntent[] = [];
      for (const name of names) {
        // Audit-only entries cannot publish grants or resume kickoffs. Validate and
        // deliver them in flush below, outside the namespace lock.
        if (!approvalName.test(name)) continue;
        const entry = await this.readJournal(name);
        if (entry?.type !== "approval") continue;
        if (!entry.publicationPending && !entry.kickoff) continue;
        const record = await this.reconcilePublication(locked, entry);
        if (entry.kickoff && record?.kind === "plan") {
          intents.push({ ...entry.kickoff, approvalId: record.id, repo: record.scope.repo, factoryGrant: record.factoryGrant });
        }
      }
      return { names, intents };
    });
    if (materialize) for (const intent of intents) {
      const refusal = await materialize(intent);
      if (refusal !== "pending") await this.finishKickoff(intent.approvalId, intent.run.id, refusal);
    }
    const due = this.deferring ? names.filter((name) => approvalName.test(name)) : names;
    await this.flush(due);
    // Housekeeping must never refuse an approval; the files stay in place and the next recovery tries again.
    await this.archiveSettled(due).catch((error) => { this.deps.log?.(`approvals: could not archive old audit files: ${String(error)}`); });
  }

  /**
   * Moves old delivered audit files into the archive. They never change again, so this needs no state lock and no reread of the archive.
   * The archive is on disk before a file is removed: a crash in between can repeat a line under the same name, never lose one.
   */
  private async archiveSettled(names: readonly string[]): Promise<void> {
    if (this.archiving) return;
    const before = Date.parse(this.deps.clock()) - AUDIT_ARCHIVE_AFTER_MS;
    const due = names.filter((name) => (this.settled.get(name) ?? Infinity) < before).slice(0, AUDIT_ARCHIVE_BATCH);
    if (!due.length) return;
    this.archiving = true;
    try {
      const moving: string[] = [];
      const lines: string[] = [];
      for (const name of due) {
        const entry = await this.readJournal(name);
        if (entry?.type !== "audit" || !entry.rows.every(({ delivered }) => delivered)) {
          this.settled.delete(name);
          continue;
        }
        moving.push(name);
        lines.push(canonicalJson({ name, rows: entry.rows }));
      }
      if (!moving.length) return;
      validateStateFile(this.archive);
      const handle = await open(this.archive, "a", 0o600);
      try {
        // The leading newline keeps a line cut short by a crash from swallowing the next one.
        await handle.appendFile(`\n${lines.join("\n")}\n`);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await syncDirectory(this.dir);
      for (const name of moving) {
        await unlink(join(this.folder, name));
        this.settled.delete(name);
      }
    } finally {
      this.archiving = false;
    }
  }

  private async freshPlan(workspaceRoot: string, planPath: string): Promise<string> {
    try {
      return await (this.deps.readPlanDigest ?? readPlanDigest)(workspaceRoot, planPath);
    } catch {
      throw new ApprovalError("APPROVAL_PLAN_UNREADABLE");
    }
  }

  private async requireVisit(repo: string, visit: ApprovalFactoryVisit): Promise<void> {
    if (await this.deps.openVisit(repo, visit.itemId, visit.blockId) !== visit.visitAt) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", reopened);
  }

  private async change<T>(effect: (tx: Transaction) => Promise<T>): Promise<T> {
    const result = await this.store.withLock(async (locked) => {
      const tx: Transaction = { locked, at: this.deps.clock(), changed: new Set() };
      try {
        return { changed: tx.changed, value: await effect(tx) };
      } catch (failure) {
        const error = failure instanceof ApprovalError ? failure : new ApprovalError("APPROVAL_UNREADABLE");
        const safeScope = tx.verified ? project(tx.verified) : {};
        if (error.code === "APPROVAL_EXPIRED") await this.recordAudit(tx, "approval-expired", safeScope);
        await this.recordAudit(tx, "approval-refused", { ...safeScope, code: error.code });
        return { changed: tx.changed, error };
      }
    });
    try {
      await this.flush(result.changed);
    } catch (failure) {
      if (!result.error) {
        await this.store.withLock((locked) => this.recordAudit(
          { locked, at: this.deps.clock(), changed: new Set() }, "approval-refused", { code: "APPROVAL_UNREADABLE" },
        ));
        throw failure;
      }
    }
    if (result.error) throw result.error;
    return result.value;
  }

  private async recordAudit(tx: Transaction, action: Action, scope: ScopeProjection, operationId: string = randomUUID()): Promise<void> {
    const name = `audit-${randomUUID()}.json`;
    await this.writeJournal(name, { type: "audit", version: 1, rows: [row(tx.at, operationId, action, scope)] });
    tx.changed.add(name);
  }

  private async grant<R extends ApprovalRecord>(tx: Transaction, fields: Pick<R, "kind" | "scope" | "authority" | "expiresAt"> & Partial<Pick<PlanRecord, "planDigest" | "factoryGrant">> & Partial<Pick<BriefRecord, "briefDigest">>, principal: ApprovalPrincipal, operationId: string = randomUUID(), bound: boolean): Promise<R> {
    if (!opId.safeParse(operationId).success) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    let order = 0;
    for (const name of await this.names()) {
      if (!approvalName.test(name)) continue;
      const entry = await this.readJournal(name);
      if (entry?.type !== "approval") throw new ApprovalError("APPROVAL_UNREADABLE");
      order = Math.max(order, entry.order);
      if (entry.boundOperation !== operationId) continue;
      const { grant } = entry;
      if (!bound || grant.kind !== fields.kind || canonicalJson(grant.scope) !== canonicalJson(fields.scope)
        || (grant.kind === "plan" && (grant.planDigest !== fields.planDigest || !sameVisit(grant.factoryGrant, fields.factoryGrant)))) {
        throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      }
      const current = await this.reconcilePublication(tx.locked, entry);
      if (!current) throw new ApprovalError("APPROVAL_NOT_FOUND");
      tx.changed.add(name);
      return current as R;
    }
    let id: string;
    do { id = `APR-${randomBytes(4).toString("hex")}`; }
    while (await tx.locked.get(id) || await this.readJournal(`${id}.json`));
    const name = `${id}.json`;
    const saved = await tx.locked.write({
      ...fields, version: 1, id, principal, grantedAt: tx.at, status: "granted", usedBy: null,
      history: [{ at: tx.at, action: "approval-granted", by: "owner", note: "" }],
    } as UnsignedApprovalRecord, {
      prepare: async (grant) => {
        await this.writeJournal(name, {
          type: "approval", version: 1, order: order + 1, publicationPending: true, boundOperation: bound ? operationId : undefined, grant,
          rows: [row(tx.at, operationId, "approval-granted", project(grant))],
        });
        tx.changed.add(name);
      },
    });
    await this.markPublished(name, saved);
    return saved as R;
  }

  private async exact(tx: Transaction, id: string): Promise<ApprovalEntry> {
    const verified = await tx.locked.get(id);
    if (!verified) throw new ApprovalError("APPROVAL_NOT_FOUND");
    tx.verified = verified;
    return this.entry(verified);
  }

  private async entry(verified: ApprovalRecord): Promise<ApprovalEntry> {
    const entry = await this.readJournal(`${verified.id}.json`);
    if (entry?.type !== "approval" || (entry.grant.mac !== verified.mac && entry.terminal?.mac !== verified.mac)) {
      throw new ApprovalError("APPROVAL_UNREADABLE");
    }
    return entry;
  }

  private available(entry: ApprovalEntry, at?: string): ApprovalRecord {
    if (entry.terminal?.status === "used") throw new ApprovalError("APPROVAL_USED");
    if (entry.terminal?.status === "revoked") throw new ApprovalError("APPROVAL_REVOKED");
    if (at !== undefined && approvalState(entry.grant, Date.parse(at)) === "expired") throw new ApprovalError("APPROVAL_EXPIRED");
    return entry.grant;
  }

  private withdraw(id: string, principal: ApprovalPrincipal, repo: string | undefined, action: "approval-undone" | "approval-revoked", operationId: string): Promise<ApprovalRecord> {
    return this.change(async (tx) => {
      if (!knownOwner(principal)) throw new ApprovalError("GRANT_FORBIDDEN");
      const entry = await this.exact(tx, id);
      if (repo !== undefined && entry.grant.scope.repo !== repo) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      const record = this.available(entry, action === "approval-undone" ? tx.at : undefined);
      if (action === "approval-undone") {
        if (record.principal.osUser !== principal.osUser) throw new ApprovalError("GRANT_FORBIDDEN");
        for (const name of await this.names()) {
          if (!approvalName.test(name)) continue;
          const later = await this.readJournal(name);
          if (later?.type === "approval" && later.order > entry.order && later.grant.principal.osUser === principal.osUser
            && !later.terminal && approvalState(later.grant, Date.parse(tx.at)) === "granted") {
            throw new ApprovalError("GRANT_FORBIDDEN", "Undo is for your last active grant. Use Revoke for an earlier grant.");
          }
        }
      }
      return this.terminal(tx, entry, { ...record, status: "revoked", usedBy: null }, action, operationId);
    });
  }

  private async terminal<R extends ApprovalRecord>(tx: Transaction, entry: ApprovalEntry, record: R, action: "approval-used" | "approval-undone" | "approval-revoked", operationId: string, kickoff?: z.infer<typeof kickoffPayload>, auditGateDecision = true): Promise<R> {
    const name = `${record.id}.json`;
    const { mac: _mac, ...fields } = record as ApprovalRecord;
    const saved = await tx.locked.write({
      ...fields, history: [...fields.history, { at: tx.at, action, by: action === "approval-used" ? "conductor" : "owner", note: "" }],
    }, {
      prepare: async (terminal) => {
        const scope = project(terminal);
        if (terminal.usedBy?.kind === "kickoff") scope.runId = terminal.usedBy.runId;
        const rows = [...entry.rows, row(tx.at, operationId, action, scope)];
        if (auditGateDecision && terminal.usedBy?.kind === "gate") rows.push(row(tx.at, operationId, "gate-approved", scope));
        await this.writeJournal(name, { ...entry, terminal, kickoff, rows, publicationPending: true });
        tx.changed.add(name);
      },
    });
    await this.markPublished(name, saved);
    return saved as R;
  }

  private async markPublished(name: string, record: ApprovalRecord): Promise<void> {
    const entry = await this.readJournal(name);
    if (entry?.type !== "approval" || (entry.terminal ?? entry.grant).mac !== record.mac) throw new ApprovalError("APPROVAL_UNREADABLE");
    await this.writeJournal(name, { ...entry, publicationPending: false });
  }

  private async reconcilePublication(locked: LockedApprovalStore, entry: ApprovalEntry): Promise<ApprovalRecord | undefined> {
    const record = entry.terminal ?? entry.grant;
    const actual = await locked.get(record.id);
    if (actual && actual.mac !== entry.grant.mac && actual.mac !== entry.terminal?.mac) throw new ApprovalError("APPROVAL_UNREADABLE");
    if (!entry.publicationPending) return actual && record;
    // A published-but-deleted grant stays absent. Only the interrupted two-write transition can resume.
    if (actual?.mac !== record.mac) {
      const { mac, ...fields } = record;
      await locked.write(fields, { expectedMac: mac });
    }
    await this.writeJournal(`${record.id}.json`, { ...entry, publicationPending: false });
    return record;
  }

  private async folderExists(): Promise<boolean> {
    if (!validateFactoryPaths(this.deps.stateRoot, this.dir)) return false;
    const stat = await lstat(this.folder).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return undefined;
      throw new ApprovalError("APPROVAL_UNREADABLE");
    });
    if (!stat) return false;
    const uid = process.getuid?.();
    if (!stat.isDirectory() || (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o777) !== 0o700))) {
      throw new ApprovalError("APPROVAL_UNREADABLE");
    }
    return true;
  }

  private async names(): Promise<string[]> {
    if (!await this.folderExists()) return [];
    // A stray .json that is not a journal entry is reported by name and skipped, not a reason to refuse every approval (#122).
    const names = (await readdir(this.folder)).filter((name) => name.endsWith(".json"));
    for (const name of names) {
      if (!approvalName.test(name) && !auditName.test(name) && !this.reported.has(name)) {
        this.reported.add(name);
        this.deps.log?.(`approvals: skipped ${JSON.stringify(name)} in approval-transitions, it is not a journal entry.`);
      }
    }
    return names.filter((name) => approvalName.test(name) || auditName.test(name));
  }

  private async readJournal(name: string): Promise<Journal | undefined> {
    const path = join(this.folder, name);
    try {
      if (!await this.folderExists() || !validateStateFile(path)) return undefined;
      const entry = journalSchema.parse(JSON.parse(await readFile(path, "utf8")));
      if (entry.type === "approval" ? name !== `${entry.grant.id}.json` : !auditName.test(name)) throw new ApprovalError("APPROVAL_UNREADABLE");
      return entry;
    } catch (error) {
      // Archived by another recovery after this one listed it.
      if (auditName.test(name) && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw new ApprovalError("APPROVAL_UNREADABLE");
    }
  }

  private async writeJournal(name: string, entry: Journal): Promise<void> {
    try {
      if (!await this.folderExists()) await mkdir(this.folder, { mode: 0o700 });
      const path = join(this.folder, name);
      validateStateFile(path);
      await writeAtomic(path, canonicalJson(journalSchema.parse(entry)));
    } catch {
      throw new ApprovalError("APPROVAL_UNREADABLE");
    }
  }

  private async flush(names: Iterable<string>, stopped?: () => boolean): Promise<void> {
    try {
      for (const name of names) {
        if (stopped?.()) return;
        if (this.settled.has(name)) continue;
        const entry = await this.readJournal(name);
        if (entry?.type === "audit" && entry.rows.every(({ delivered }) => delivered)) {
          this.settled.set(name, Math.max(...entry.rows.map(({ at }) => Date.parse(at))));
          continue;
        }
        for (const audit of entry?.rows ?? []) {
          if (audit.delivered) continue;
          const key = rowKey(audit);
          await this.deps.writer.recordOnce(key, eventFor(audit), audit.at);
          await this.store.withLock(async () => {
            const fresh = await this.readJournal(name);
            const persisted = fresh?.rows.find((candidate) => rowKey(candidate) === key);
            if (!fresh || !persisted || persisted.delivered) return;
            persisted.delivered = true;
            await this.writeJournal(name, fresh);
          });
        }
      }
    } catch {
      throw new ApprovalError("APPROVAL_UNREADABLE", "The approval audit could not be delivered. Check Conductor before retrying.");
    }
  }
}
