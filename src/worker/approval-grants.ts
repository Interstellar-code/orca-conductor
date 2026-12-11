import { randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { userInfo } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import { z } from "zod";
import { ApprovalError, digestBrief, type ApprovalPrincipal, type ApprovalRecord, type ApprovalState } from "../shared/approvals";
import type { PendingBrief, PlanProvenance } from "../shared/collab";
import { toJson } from "../shared/json";
import { PLUGIN_MESSAGE_PREFIX } from "../shared/modes";
import { resolveTarget } from "../shared/routing";
import type { ApprovalView, GrantRequestView, OwnerResult, ProjectSelector, RouteTargetsView } from "../shared/views";
import type { OrcaAdapter } from "./adapter";
import type { ApprovalService } from "./approvals";
import { factoryRoot, type FactoryProject } from "./factory-root";
import { formatPlanErrors, importPlan, readPlanDigest, type ResolvedPlanTeam } from "./plan-import";
import type { LeadSession, Store } from "./store";
import { RouteMutationError, type RouteSnapshot } from "./work-items";

export const CONDUCTOR_PANEL_CONTRIBUTION_ID = "dashboard";
const REQUEST_MS = 120_000;
/** The code is the owner proof, so every wrong guess counts globally, whichever request it targets. */
const MAX_PENDING = 4;
const REQUEST_WINDOW_MS = 5 * 60_000;
const MAX_REQUESTS_PER_WINDOW = 10;
const FAILURE_LIMIT = 5;
const LOCK_BASE_MS = 30_000;
const LOCK_MAX_MS = 15 * 60_000;
const id = z.string().min(1);
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const project = { projectId: id.optional(), workspacePath: id.optional() };
const visit = { itemId: id, blockId: id, visitAt: z.iso.datetime({ offset: true }) };
const recordTarget = z.strictObject({ ...project, approvalId: id });
const card = { ...visit, ...project, expectedRevision: id };
const factoryVisit = { ...project, itemId: id, workstream: id, block: id, visit: id, visitAt: visit.visitAt };
const routeScope = { ...project, itemId: id };
const routeAction = z.strictObject({
  ...routeScope,
  expectedRevision: z.int().nonnegative(),
  expectedVisit: z.strictObject({ itemId: id, ordinal: z.int().nonnegative() }).nullable(),
  request: z.discriminatedUnion("mode", [
    z.strictObject({ mode: z.literal("pick-target"), target: z.strictObject({ workstream: id, block: id.nullable() }) }),
    z.strictObject({ mode: z.literal("force-rules") }),
  ]),
});
const routeCommand = z.discriminatedUnion("mode", [
  z.strictObject({ ...routeScope, mode: z.literal("pick-target"), targetText: id }),
  z.strictObject({ ...routeScope, mode: z.literal("force-rules") }),
]);
const schemas = {
  grantApproval: z.strictObject({
    ...project, terminalId: id.optional(), planPath: id.optional(), phase: z.number().int().positive().nullable().optional(),
    entry: id.optional(), expectedDigest: digest.optional(), ttlMs: z.number().int().positive().optional(),
    factoryGrant: z.strictObject(visit).optional(),
  }),
  grantGateApproval: z.strictObject({ ...project, ...visit }),
  grantBriefApproval: z.strictObject({ ...project, itemId: id.optional(), brief: z.json(), ttlMs: z.number().int().positive().optional() }),
  undoApproval: recordTarget,
  revokeApproval: recordTarget,
  sendBackCard: z.strictObject({ ...card, note: z.string().trim().min(1) }),
  undoLast: z.strictObject({ ...project, actionId: id }),
  retryCard: z.strictObject(card),
  takeOverCard: z.strictObject(card),
  confirmBriefCard: z.strictObject({ ...project, terminalId: id, expectedRevision: digest }),
  answerDecision: z.strictObject({ ...card, answer: z.string().trim().min(1) }),
  routeCard: routeAction,
  resume: z.strictObject(project),
  gateDecide: z.discriminatedUnion("decision", [
    z.strictObject({ ...factoryVisit, decision: z.literal("approved"), note: z.string().trim().optional() }),
    z.strictObject({ ...factoryVisit, decision: z.literal("changes"), note: z.string().trim().min(1) }),
  ]),
  retry: z.strictObject({ ...factoryVisit, escalatedAt: visit.visitAt }),
  reopen: z.strictObject({ ...factoryVisit, actionId: id }),
};
export type OwnerActionName = keyof typeof schemas;
export const OWNER_ACTION_NAMES = Object.freeze(Object.keys(schemas) as OwnerActionName[]);
export const OWNER_PANEL_NAMES = Object.freeze([...OWNER_ACTION_NAMES, "pendingGrants", "denyGrantRequest", "boardGrantStatus"]);
type OwnerInput<K extends OwnerActionName> = z.output<(typeof schemas)[K]>;
type FactoryEffectName = "resume" | "gateDecide" | "retry" | "reopen";
type EffectName = "sendBackCard" | "undoLast" | "retryCard" | "takeOverCard" | "answerDecision" | "routeCard" | FactoryEffectName;
type RecordAction = "grantApproval" | "grantGateApproval" | "grantBriefApproval" | "undoApproval" | "revokeApproval";
type BriefOutcome = { outcome: "saved" | "notified" } | { outcome: "started"; runId: string };
export type OwnerApi = {
  [K in OwnerActionName]: (input: OwnerInput<K>) => Promise<OwnerResult<
    K extends RecordAction ? { record: ApprovalView } : K extends "confirmBriefCard" ? BriefOutcome : Record<string, unknown>
  >>;
} & {
  pendingGrants(input?: Record<never, never>): Promise<GrantRequestView[]>;
  denyGrantRequest(input: { requestId: string }): Promise<OwnerResult>;
  boardGrantStatus(input: { projectId: string }): Promise<{ expiresAt: string } | null>;
};

interface AuthorityContext {
  principal: ApprovalPrincipal;
  operationId: string;
  projectId: string;
}
type InjectedAction<K extends EffectName> = {
  execute(input: Readonly<OwnerInput<K>>, context: AuthorityContext): Promise<Record<string, unknown>>;
  panelOnly?: boolean;
};
export type FactoryOwnerActions = { [K in FactoryEffectName]: InjectedAction<K> };

interface RegistryDeps {
  approvals: ApprovalService;
  store: Pick<Store, "lead" | "leadRun" | "updateIndex">;
  workspace: (selector: ProjectSelector) => Promise<FactoryProject>;
  resolveTeam: (root: string, name: string) => Promise<ResolvedPlanTeam | null>;
  changed: () => void;
  notify: (terminalId: string, text: string) => Promise<boolean>;
  ownerUser?: () => string;
  /** No verifier is installed on M2 hosts: the board gets no signal without separate host proof. */
  verifyBoard?: (context: unknown, projectId: string) => boolean;
  routeDraft?: {
    snapshot(itemId: string): Promise<RouteSnapshot | undefined>;
    targets(projectId: string): Promise<RouteTargetsView>;
  };
  actions?: { [K in EffectName]?: InjectedAction<K> };
}

interface PreparedAction {
  action: OwnerActionName;
  target: string;
  detail: string;
  projectId: string;
  operationId: string;
  auditedByService?: boolean;
  digest?: string;
  perform(principal: ApprovalPrincipal): Promise<Record<string, unknown>>;
}
interface Challenge {
  prepared: PreparedAction;
  code: string;
  openedAt: number;
  tries: number;
  timer: ReturnType<typeof setTimeout>;
}

export type OwnerRequestResult = OwnerResult<{ requestId: string; action: OwnerActionName; target: string; expiresAt: string; digest?: string }>;
const redeemInput = z.strictObject({ requestId: id, code: z.string().max(64) });
const requestInput = z.strictObject({ action: z.enum(OWNER_ACTION_NAMES), input: z.unknown() });
const denyInput = z.strictObject({ requestId: id });
const boardInput = z.strictObject({ projectId: id });

export function fromPanel(context: unknown): boolean {
  if (!context || typeof context !== "object" || !("caller" in context)) return false;
  const { caller } = context;
  return !!caller && typeof caller === "object" && "surface" in caller && caller.surface === "panel"
    && "contributionId" in caller && caller.contributionId === CONDUCTOR_PANEL_CONTRIBUTION_ID;
}

export function approvalView(record: ApprovalRecord, state: ApprovalState = record.status): ApprovalView {
  const { mac: _mac, history: _history, principal, ...safe } = record;
  return { ...safe, principal: { type: principal.type, via: principal.via }, state };
}

export function pendingBriefRevision(brief: PendingBrief): string {
  return digestBrief(brief);
}

/** Resolve the project through F5.6, then keep the selected worktree for exact plan bytes. */
export async function approvalWorkspace(adapter: Pick<OrcaAdapter, "orca" | "listWorkspaces" | "focusedWorkspace">, selector: ProjectSelector): Promise<FactoryProject> {
  const found = await factoryRoot(adapter, selector);
  if (!found.ok) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", found.error.message);
  if (selector.workspacePath === undefined) return found;
  const within = (root: string) => {
    const child = relative(root, selector.workspacePath!);
    return child !== ".." && !child.startsWith(`..${sep}`) && !isAbsolute(child);
  };
  const workspaces = await adapter.listWorkspaces();
  const matching = workspaces.filter((row) => row.projectId === found.projectId && (row.hostId === "local" || row.hostId === null) && within(row.path));
  matching.sort((a, b) => b.path.length - a.path.length);
  const root = matching[0]?.path ?? (within(found.root) ? found.root : null);
  if (!root) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
  return { ...found, root };
}

export class OwnerRegistry {
  private readonly pending = new Map<string, Challenge>();
  private readonly subscriptions: Array<{ dispose(): void }> = [];
  private disposed = false;
  private requestTimes: number[] = [];
  private failures = 0;
  private lockLevel = 0;
  private lockedUntil = 0;
  private lastLockAt = 0;
  private lastFailureAt = 0;

  constructor(private readonly deps: RegistryDeps) {}

  registerPanels(panels: { handle(name: string, handler: (input: unknown, context: unknown) => unknown): { dispose(): void } }): void {
    const handle = (name: keyof OwnerApi, handler: (input: unknown, context: unknown) => Promise<unknown>) => {
      this.subscriptions.push(panels.handle(`api.${name}`, async (input: unknown, context: unknown) => toJson(await handler(input ?? {}, context))));
    };
    for (const action of OWNER_ACTION_NAMES) handle(action, async (input, context) => {
      if (!fromPanel(context)) return this.refusal(new ApprovalError("GRANT_FORBIDDEN"));
      try {
        return await this.execute(await this.prepare(action, input, "panel"), "panel");
      } catch (error) {
        return this.refusal(error);
      }
    });
    handle("pendingGrants", async (_input, context) => {
      if (!fromPanel(context)) {
        await this.refusal(new ApprovalError("GRANT_FORBIDDEN"));
        throw new ApprovalError("GRANT_FORBIDDEN");
      }
      this.expire();
      return [...this.pending].map(([requestId, { prepared, code, openedAt }]): GrantRequestView => ({
        requestId, action: prepared.action, target: prepared.target, detail: `Project ${prepared.projectId}\n${prepared.detail}`, code,
        openedAt: new Date(openedAt).toISOString(), expiresAt: new Date(openedAt + REQUEST_MS).toISOString(),
      }));
    });
    handle("denyGrantRequest", async (input, context) => {
      const checked = denyInput.safeParse(input);
      if (!fromPanel(context) || !checked.success) return this.refusal(new ApprovalError("GRANT_FORBIDDEN"));
      this.expire();
      const denied = this.close(checked.data.requestId);
      if (!denied) return this.refusal(new ApprovalError("GRANT_REQUEST_EXPIRED"));
      return { ok: true };
    });
    handle("boardGrantStatus", async (input, context) => {
      const parsed = boardInput.safeParse(input);
      if (!parsed.success || !this.deps.verifyBoard?.(context, parsed.data.projectId)) return null;
      this.expire();
      for (const challenge of this.pending.values()) if (challenge.prepared.projectId === parsed.data.projectId) {
        return { expiresAt: new Date(challenge.openedAt + REQUEST_MS).toISOString() };
      }
      return null;
    });
  }

  async request(raw: unknown): Promise<OwnerRequestResult> {
    const parsed = requestInput.safeParse(raw);
    if (!parsed.success || this.disposed) return this.refusal(new ApprovalError("GRANT_FORBIDDEN"));
    this.expire();
    // Refused without an audit row: otherwise a flood of requests would write one durable file each.
    if (!this.admit()) return this.refusal(new ApprovalError("GRANT_RATE_LIMITED"), undefined, false);
    try {
      const prepared = await this.prepare(parsed.data.action, parsed.data.input, "cli");
      await this.deps.approvals.recordRequest(prepared.operationId, prepared.projectId);
      if (this.disposed) throw new ApprovalError("GRANT_REQUEST_EXPIRED");
      this.expire();
      if (this.pending.size >= MAX_PENDING || this.locked()) throw new ApprovalError("GRANT_RATE_LIMITED");
      const requestId = randomUUID();
      let code: string;
      do { code = String(randomInt(1_000_000)).padStart(6, "0"); }
      while ([...this.pending.values()].some((challenge) => challenge.code === code));
      const openedAt = Date.now();
      const timer = setTimeout(() => this.close(requestId), REQUEST_MS);
      timer.unref?.();
      this.pending.set(requestId, { prepared, code, openedAt, tries: 0, timer });
      this.deps.changed();
      return { ok: true, requestId, action: prepared.action, target: prepared.target, expiresAt: new Date(openedAt + REQUEST_MS).toISOString(),
        ...(prepared.digest && { digest: prepared.digest.slice(0, 15) }),
      };
    } catch (error) {
      return this.refusal(error);
    }
  }

  async redeem(raw: unknown): Promise<OwnerResult<Record<string, unknown>>> {
    const parsed = redeemInput.safeParse(raw);
    if (!parsed.success) return this.refusal(new ApprovalError("GRANT_FORBIDDEN"));
    this.expire();
    if (this.locked()) return this.refusal(new ApprovalError("GRANT_RATE_LIMITED"), undefined, false);
    const { requestId, code } = parsed.data;
    const challenge = this.pending.get(requestId);
    if (!challenge) return this.refusal(this.noteFailure() ? new ApprovalError("GRANT_RATE_LIMITED") : new ApprovalError("GRANT_REQUEST_EXPIRED"));
    if (!/^\d{6}$/.test(code) || !timingSafeEqual(Buffer.from(code, "ascii"), Buffer.from(challenge.code, "ascii"))) {
      if (++challenge.tries === 3) this.close(requestId);
      if (this.noteFailure()) return this.refusal(new ApprovalError("GRANT_RATE_LIMITED"), `${requestId}:${challenge.tries}`);
      return this.refusal(new ApprovalError("GRANT_CODE_INVALID"), `${requestId}:${challenge.tries}`);
    }
    // Drop the challenge before awaiting anything: two redemptions cannot both execute.
    this.close(requestId);
    return this.execute(challenge.prepared, "cli");
  }

  async refuseDirect(): Promise<OwnerResult<never>> {
    return this.refusal(new ApprovalError("GRANT_FORBIDDEN"));
  }

  dispose(): void {
    this.disposed = true;
    for (const challenge of this.pending.values()) clearTimeout(challenge.timer);
    this.pending.clear();
    for (const subscription of this.subscriptions.splice(0)) subscription.dispose();
  }

  private locked(): boolean {
    return Date.now() < this.lockedUntil;
  }

  /** Counts a request against the rolling window and the pending cap; false once either is spent. */
  private admit(): boolean {
    const now = Date.now();
    if (this.locked() || this.pending.size >= MAX_PENDING) return false;
    this.requestTimes = this.requestTimes.filter((at) => now - at < REQUEST_WINDOW_MS);
    if (this.requestTimes.length >= MAX_REQUESTS_PER_WINDOW) return false;
    this.requestTimes.push(now);
    return true;
  }

  /**
   * Records one wrong code. After FAILURE_LIMIT of them, owner requests stop for a delay that doubles with each lockout
   * (30 seconds up to 15 minutes), and every open request is dropped, so earlier guesses cannot carry over to a new code.
   */
  private noteFailure(): boolean {
    const now = Date.now();
    if (this.lockLevel > 0 && now - this.lastLockAt > LOCK_MAX_MS * 2) this.lockLevel = 0;
    // A slow trickle of typos over time is not an attack; failures count only while they stay close together.
    if (now - this.lastFailureAt > LOCK_MAX_MS) this.failures = 0;
    this.lastFailureAt = now;
    if (++this.failures < FAILURE_LIMIT) return false;
    this.failures = 0;
    this.lockLevel += 1;
    this.lastLockAt = now;
    this.lockedUntil = now + Math.min(LOCK_BASE_MS * 2 ** (this.lockLevel - 1), LOCK_MAX_MS);
    for (const requestId of [...this.pending.keys()]) this.close(requestId);
    return true;
  }

  private close(requestId: string): boolean {
    const challenge = this.pending.get(requestId);
    if (!challenge) return false;
    clearTimeout(challenge.timer);
    this.pending.delete(requestId);
    this.deps.changed();
    return true;
  }

  private expire(): void {
    const now = Date.now();
    for (const [id, challenge] of this.pending) if (now >= challenge.openedAt + REQUEST_MS) this.close(id);
  }

  private async refusal(error: unknown, operationId?: string, audit = true): Promise<OwnerResult<never>> {
    const typed = error instanceof ApprovalError ? error : new ApprovalError("APPROVAL_UNREADABLE");
    if (audit) {
      try {
        await this.deps.approvals.recordRefusal(typed.code, operationId);
      } catch {
        return { ok: false, code: "APPROVAL_UNREADABLE", error: new ApprovalError("APPROVAL_UNREADABLE").message };
      }
    }
    return { ok: false, code: typed.code, error: typed.message };
  }

  private async execute(prepared: PreparedAction, via: ApprovalPrincipal["via"]): Promise<OwnerResult<Record<string, unknown>>> {
    let osUser: string;
    try {
      osUser = this.deps.ownerUser?.() ?? userInfo().username;
      if (!osUser) throw new Error("owner unavailable");
    } catch {
      return this.refusal(new ApprovalError("GRANT_FORBIDDEN"), prepared.operationId);
    }
    try {
      return { ...await prepared.perform({ type: "owner", via, osUser }), ok: true };
    } catch (error) {
      const refusal = error instanceof RouteMutationError ? new ApprovalError("APPROVAL_SCOPE_MISMATCH", error.message) : error;
      return this.refusal(refusal, prepared.operationId, !prepared.auditedByService);
    }
  }

  private async prepare<K extends OwnerActionName>(action: K, raw: unknown, via: ApprovalPrincipal["via"]): Promise<PreparedAction> {
    if (via === "cli" && (action === "gateDecide" || action === "retry" || action === "reopen")) {
      throw new ApprovalError("GRANT_FORBIDDEN");
    }
    let resolved: FactoryProject | undefined;
    if (action === "routeCard" && via === "cli") {
      const command = routeCommand.safeParse(raw);
      if (command.success) {
        const draft = this.deps.routeDraft;
        if (!draft) throw new ApprovalError("GRANT_FORBIDDEN");
        const { itemId, projectId, workspacePath } = command.data;
        resolved = await this.deps.workspace({ projectId, workspacePath });
        const snapshot = await draft.snapshot(itemId);
        if (snapshot?.item.projectId !== resolved.projectId) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "Work item was not found in this project.");
        let request: z.infer<typeof routeAction>["request"] = { mode: "force-rules" };
        if (command.data.mode === "pick-target") {
          const options = await draft.targets(resolved.projectId);
          if (!options.ok) throw new ApprovalError("APPROVAL_UNREADABLE", options.error.message);
          const target = resolveTarget(command.data.targetText, options.options);
          if (!target) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "The route target is unknown, ineligible or ambiguous in this project.");
          request = { mode: "pick-target", target };
        }
        raw = { itemId, projectId: resolved.projectId, request, expectedRevision: snapshot.revision, expectedVisit: snapshot.visit };
      }
    }
    const parsed = schemas[action].safeParse(raw);
    if (!parsed.success) throw new ApprovalError("GRANT_FORBIDDEN", "Review the action and submit a valid owner request.");
    const operationId = randomUUID();
    if (action === "grantApproval") return this.preparePlan(parsed.data as OwnerInput<"grantApproval">, via, operationId);
    const input = parsed.data as OwnerInput<Exclude<OwnerActionName, "grantApproval">>;
    const lead = "terminalId" in input ? this.currentBrief(input) : undefined;
    const { projectId, root } = resolved ?? await this.deps.workspace({ projectId: input.projectId, workspacePath: lead?.path ?? input.workspacePath });
    const base = { action, operationId, projectId };
    if (action === "grantGateApproval") {
      const { itemId, blockId, visitAt } = input as OwnerInput<"grantGateApproval">;
      return { ...base, target: `${itemId} · ${blockId}`, detail: `Visit ${visitAt}`, auditedByService: true,
        perform: async (principal) => ({ record: approvalView(await this.deps.approvals.grantGateApproval({ principal, scope: { repo: projectId, itemId, blockId, visitAt }, operationId })) }),
      };
    }
    if (action === "grantBriefApproval") {
      const { itemId, brief, ttlMs } = input as OwnerInput<"grantBriefApproval">;
      return { ...base, target: itemId ?? projectId, detail: `Brief ${digestBrief(brief)}${ttlMs ? ` · duration ${ttlMs} ms` : ""}`,
        auditedByService: true, perform: async (principal) => ({ record: approvalView(await this.deps.approvals.grantBriefApproval({ principal, scope: { repo: projectId, itemId }, brief, ttlMs, operationId })) }),
      };
    }
    if (action === "undoApproval" || action === "revokeApproval") {
      const { approvalId } = input as OwnerInput<"undoApproval">;
      return { ...base, target: approvalId, detail: action === "undoApproval" ? "Undo the last approval" : "Revoke this approval", auditedByService: true,
        perform: async (principal) => {
          const args = [approvalId, principal, projectId, operationId] as const;
          const record = await (action === "undoApproval" ? this.deps.approvals.undoApproval(...args) : this.deps.approvals.revokeApproval(...args));
          return { record: approvalView(record) };
        },
      };
    }
    if (action === "confirmBriefCard") {
      const brief = input as OwnerInput<"confirmBriefCard">;
      return { ...base, target: lead!.brief!.brief.title, detail: `Brief ${brief.expectedRevision} · ${brief.terminalId}`,
        perform: () => this.confirmBriefCard(brief, lead!.path, projectId),
      };
    }
    const name = action as EffectName;
    const handler = this.deps.actions?.[name] as InjectedAction<EffectName> | undefined;
    if (!handler || (via === "cli" && handler.panelOnly)) throw new ApprovalError("GRANT_FORBIDDEN");
    const effect = input as OwnerInput<EffectName>;
    const target = "itemId" in effect ? effect.itemId : "actionId" in effect ? effect.actionId : projectId;
    const details: string[] = [];
    if (action === "resume") details.push("Resume the factory and release held work.");
    if ("visitAt" in effect) details.push(`Block ${"blockId" in effect ? effect.blockId : effect.block} · visit ${effect.visitAt}`);
    if ("expectedRevision" in effect) details.push(`Revision ${effect.expectedRevision}`);
    if ("note" in effect) details.push(`Note: ${effect.note}`);
    if ("answer" in effect) details.push(`Answer: ${effect.answer}`);
    if ("request" in effect) {
      details.push(effect.request.mode === "force-rules" ? "Route: run project rules"
        : `Route: ${effect.request.target.workstream}${effect.request.target.block === null ? " (Start)" : ` / ${effect.request.target.block}`}`);
      details.push(`Entry: ${effect.expectedVisit?.ordinal ?? "none"}`);
    }
    // The effect only receives the parsed copy and resolved project, never the challenge or replacement input.
    return { ...base, target, detail: details.join("\n"), perform: (principal) => handler.execute({ ...effect, projectId, workspacePath: root }, { principal, operationId, projectId }) };
  }

  private async preparePlan(input: OwnerInput<"grantApproval">, via: ApprovalPrincipal["via"], operationId: string): Promise<PreparedAction> {
    const lead = input.terminalId ? this.deps.store.lead(input.terminalId) : undefined;
    const plan = lead?.brief?.plan;
    if (input.terminalId && (!lead || lead.endedAt || !plan)) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    if (via === "panel" && !input.expectedDigest) throw new ApprovalError("GRANT_DIGEST_STALE");
    if (via === "panel" && input.terminalId && (input.planPath === undefined || input.phase === undefined)) {
      throw new ApprovalError("GRANT_DIGEST_STALE", "Refresh the card to review the plan path and phase before approving.");
    }
    if (plan && ((input.planPath !== undefined && input.planPath !== plan.path) || (input.phase !== undefined && input.phase !== plan.phase)
      || (input.entry !== undefined && input.entry !== plan.entry))) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    const path = plan?.path ?? input.planPath;
    if (!path) throw new ApprovalError("GRANT_PLAN_INVALID", "Select a plan in an Orca workspace before approving.");
    const phase = plan?.phase ?? input.phase ?? undefined;
    const entry = plan?.entry ?? input.entry;
    const { projectId, root } = await this.deps.workspace({ projectId: input.projectId, workspacePath: lead?.path ?? input.workspacePath });
    if (lead?.projectId && lead.projectId !== projectId) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    const validate = async (expected: string | undefined, provenance?: PlanProvenance) => {
      let actual: string;
      try { actual = await readPlanDigest(root, path); } catch { throw new ApprovalError("APPROVAL_PLAN_UNREADABLE"); }
      if ((expected !== undefined && actual !== expected) || (plan && plan.digest !== actual)) throw new ApprovalError("GRANT_DIGEST_STALE");
      const imported = await importPlan({
        root, path, phase, entry, source: plan?.source ?? "start-plan", resolveTeam: (name) => this.deps.resolveTeam(root, name),
      });
      if (!imported.ok) throw new ApprovalError("GRANT_PLAN_INVALID", formatPlanErrors(imported.errors));
      const importedPlan = imported.pending.plan;
      if (importedPlan.digest !== actual || (provenance && (importedPlan.path !== provenance.path || importedPlan.phase !== provenance.phase || importedPlan.entry !== provenance.entry))) {
        throw new ApprovalError("GRANT_DIGEST_STALE");
      }
      return importedPlan;
    };
    const provenance = await validate(input.expectedDigest);
    const title = `${provenance.path}${provenance.phase === null ? "" : ` · phase ${provenance.phase}`}`;
    return {
      action: "grantApproval", operationId, projectId, target: title, digest: provenance.digest, auditedByService: true,
      detail: [provenance.digest, provenance.review, provenance.entry && `Entry ${provenance.entry}`, input.factoryGrant && `Visit ${input.factoryGrant.itemId} · ${input.factoryGrant.blockId} · ${input.factoryGrant.visitAt}`, input.ttlMs && `Duration ${input.ttlMs} ms`].filter(Boolean).join(" · "),
      perform: async (principal) => {
        if (via === "cli") {
          try { await validate(provenance.digest, provenance); } catch (error) {
            await this.deps.approvals.recordRefusal(error instanceof ApprovalError ? error.code : "APPROVAL_UNREADABLE", operationId);
            throw error;
          }
        }
        const record = await this.deps.approvals.grantPlanApproval({
          principal, operationId, workspaceRoot: root, scope: { repo: projectId, planPath: provenance.path, phase: provenance.phase, entry: provenance.entry },
          planDigest: provenance.digest, ttlMs: input.ttlMs, ...(input.factoryGrant ? { factoryGrant: input.factoryGrant } : {}),
        });
        return { record: approvalView(record) };
      },
    };
  }

  private currentBrief(input: OwnerInput<"confirmBriefCard">, lead = this.deps.store.lead(input.terminalId)): LeadSession {
    if (!lead?.brief || lead.endedAt || ("factory" in lead && lead.factory) || ("factory" in lead.brief && lead.brief.factory)) {
      throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "This brief is no longer waiting for owner confirmation.");
    }
    if (pendingBriefRevision(lead.brief) !== input.expectedRevision) {
      throw new ApprovalError("GRANT_DIGEST_STALE", "The brief changed. Review the current brief and confirm again.");
    }
    return lead;
  }

  private async confirmBriefCard(input: OwnerInput<"confirmBriefCard">, path: string, projectId: string): Promise<BriefOutcome> {
    const before = this.deps.store.leadRun(input.terminalId, false)?.id;
    let confirmed: PendingBrief | undefined;
    await this.deps.store.updateIndex((index) => {
      const lead = this.currentBrief(input, index.leads[input.terminalId]);
      if (lead.path !== path || (lead.projectId && lead.projectId !== projectId)) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      confirmed = lead.brief!;
      index.leads[input.terminalId] = { ...lead, brief: { ...confirmed, confirmedBy: "panel" } };
    });
    const notified = await this.deps.notify(input.terminalId, `${PLUGIN_MESSAGE_PREFIX} The user confirmed the brief in Conductor. Run agent-team kickoff now, with userConfirmation "confirmed in panel".`).catch(() => false);
    const run = this.deps.store.leadRun(input.terminalId, false);
    if (run?.brief && run.id !== before) {
      const { userConfirmation: _userConfirmation, ...brief } = run.brief;
      if (digestBrief(brief) === digestBrief(confirmed?.brief)) return { outcome: "started", runId: run.id };
    }
    return { outcome: notified ? "notified" : "saved" };
  }
}

export function createOwnerRegistry(deps: RegistryDeps): OwnerRegistry {
  return new OwnerRegistry(deps);
}
