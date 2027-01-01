import { type LockoutPersistence } from "./owner-lockout";
import { randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { userInfo } from "node:os";
import { isAbsolute, relative, sep } from "node:path";
import { z } from "zod";
import type { CommandRunAnswer, CommandRunDecision } from "../shared/board-views";
import { ApprovalError, canonicalJson, digestBrief, type ApprovalErrorCode, type ApprovalPrincipal, type ApprovalRecord, type ApprovalState } from "../shared/approvals";
import type { PendingBrief, PlanProvenance } from "../shared/collab";
import { toJson } from "../shared/json";
import { PLUGIN_MESSAGE_PREFIX } from "../shared/modes";
import { resolveTarget } from "../shared/routing";
import type { RouteOutcome } from "../shared/routing";
import type { ApprovalResult, ApprovalSelector, ApprovalView, GrantRequestView, OwnerResult, ProjectSelector, RouteTargetsView } from "../shared/views";
import type { OrcaAdapter } from "./adapter";
import type { ApprovalReads } from "./api";
import { ApprovalActionRefused, approvalFailure, prepareGateAction, prepareUiAction, requireApprovalAction, type ApprovalActions, type PreparedGateAction } from "./approval-actions";
import type { DecisionActions, UndoResult } from "./decision-log";
import type { DuplicateAnswer } from "./board-owner";
import type { createUiCheck } from "./evidence";
import { prepareOwnerAction, type ApprovalOwnerActions, type PreparedOwnerAction } from "./approval-owner-actions";
import type { ApprovalJournal, ApprovalJournalRecord } from "./approvals-log";
import type { ApprovalService } from "./approvals";
import { factoryRoot, type FactoryProject } from "./factory-root";
import { factoryResumeId, type ReviewedFactoryControl } from "./factory-state";
import type { FactoryWriter } from "./factory-writer";
import { JEV_OWNER_SCHEMAS, type JevOwnerInput, type JevOwnerName, type JevOwnerReply } from "./jev";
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
const queueScope = { ...project, allProjects: z.boolean().optional() };
const queueRef = { ...queueScope, cardId: id, revision: id };
const queueSchemas = {
  approveCard: z.strictObject(queueRef),
  confirmBriefCard: z.strictObject(queueRef),
  sendBackCard: z.strictObject({ ...queueRef, note: z.string() }),
  retryCard: z.strictObject({ ...queueRef, model: id.optional() }),
  takeOverCard: z.strictObject(queueRef),
  answerDecision: z.strictObject({ ...queueRef, answer: z.enum(["yes", "no"]) }),
  routeCard: z.strictObject({ ...queueRef, destination: z.strictObject({ workstream: id, block: id.nullable() }) }),
  undoLast: z.strictObject({ ...queueScope, actionId: id }),
};
type QueueActionName = keyof typeof queueSchemas;
const isQueueAction = (action: string): action is QueueActionName => Object.hasOwn(queueSchemas, action);
const rawGateAction = (action: string) => action === "gateDecide" || action === "retry" || action === "reopen";
const briefOperation = z.strictObject({ name: z.literal("confirm-brief"), cardId: id, terminalId: id, revision: id, projectId: id, path: id });
type PreparedBrief = z.infer<typeof briefOperation>;
const schemas = {
  undoJevDecision: z.strictObject({ decisionId: id, expectedRevision: z.int().nonnegative(), operationId: id }),
  grantApproval: z.strictObject({
    ...project, terminalId: id.optional(), planPath: id.optional(), phase: z.number().int().positive().nullable().optional(),
    entry: id.optional(), expectedDigest: digest.optional(), ttlMs: z.number().int().positive().optional(),
    factoryGrant: z.strictObject(visit).optional(),
  }),
  grantGateApproval: z.strictObject({ ...project, ...visit }),
  grantBriefApproval: z.strictObject({ ...project, itemId: id.optional(), brief: z.json(), ttlMs: z.number().int().positive().optional() }),
  undoApproval: recordTarget,
  revokeApproval: recordTarget,
  approveCard: queueSchemas.approveCard,
  sendBackCard: z.strictObject({ ...card, note: z.string().trim().min(1) }),
  undoLast: z.strictObject({ ...project, actionId: id }),
  retryCard: z.strictObject(card),
  takeOverCard: z.strictObject(card),
  confirmBriefCard: z.strictObject({ ...project, terminalId: id, expectedRevision: digest }),
  answerDecision: z.strictObject({ ...card, answer: z.string().trim().min(1) }),
  routeCard: routeAction,
  pauseAsOwner: z.strictObject(project),
  resume: z.strictObject(project),
  returnToFactory: z.strictObject({ ...project, projectId: id, itemId: id, seq: z.int().nonnegative() }),
  gateDecide: z.discriminatedUnion("decision", [
    z.strictObject({ ...factoryVisit, decision: z.literal("approved"), note: z.string().trim().optional() }),
    z.strictObject({ ...factoryVisit, decision: z.literal("changes"), note: z.string().trim().min(1) }),
  ]),
  retry: z.strictObject({ ...factoryVisit, escalatedAt: visit.visitAt }),
  reopen: z.strictObject({ ...factoryVisit, actionId: id }),
};
type PreparedActionName = keyof typeof schemas;
export type OwnerActionName = PreparedActionName | "commandRunNow" | "duplicateAnswer" | JevOwnerName;
// Panel-only command approvals use a separate, single-use token, never a CLI challenge.
const challengeActions = Object.keys(schemas) as PreparedActionName[];
export const OWNER_ACTION_NAMES = Object.freeze([...challengeActions, "commandRunNow", "duplicateAnswer", ...Object.keys(JEV_OWNER_SCHEMAS) as JevOwnerName[]] as const);
const commandAnswer = z.strictObject({ projectId: id, requestId: z.uuid(), token: z.uuid(), approve: z.boolean() });
export const OWNER_PANEL_NAMES = Object.freeze([...OWNER_ACTION_NAMES, "pendingGrants", "denyGrantRequest", "boardGrantStatus"]);
type OwnerInput<K extends PreparedActionName> = z.output<(typeof schemas)[K]>;
type FactoryEffectName = "pauseAsOwner" | "resume" | "gateDecide" | "retry" | "reopen" | "returnToFactory";
type EffectName = "approveCard" | "sendBackCard" | "undoLast" | "retryCard" | "takeOverCard" | "answerDecision" | "routeCard" | FactoryEffectName;
type RecordAction = "grantApproval" | "grantGateApproval" | "grantBriefApproval" | "undoApproval" | "revokeApproval";
type BriefOutcome = { outcome: "saved" | "notified" } | { outcome: "started"; runId: string };
type QueuePanelResult = ApprovalResult & ({ ok: true } | { code: ApprovalErrorCode });
type PendingUndo = { pending: true; kind: "pending-not-reopened"; message: string };
export type OwnerApi = {
  [K in PreparedActionName]: K extends "undoJevDecision" ? (input: OwnerInput<K>) => Promise<PendingUndo | (UndoResult & { ok: boolean }) | OwnerResult<never>>
    : K extends QueueActionName
    ? (input: z.output<(typeof queueSchemas)[K]>) => Promise<QueuePanelResult>
    : (input: OwnerInput<K>) => Promise<OwnerResult<K extends RecordAction ? { record: ApprovalView }
      : K extends "returnToFactory" ? { lands: "block" | "inbox" } : Record<string, unknown>>>;
} & {
  duplicateAnswer(input: DuplicateAnswer): Promise<OwnerResult>;
  commandRunNow(input: CommandRunAnswer): Promise<CommandRunDecision>;
  pendingGrants(input?: Record<never, never>): Promise<GrantRequestView[]>;
  denyGrantRequest(input: { requestId: string }): Promise<OwnerResult>;
  boardGrantStatus(input: { projectId: string }): Promise<{ expiresAt: string } | null>;
} & { [N in JevOwnerName]: (input: JevOwnerInput<N>) => Promise<JevOwnerReply | OwnerResult> };

interface AuthorityContext {
  principal: ApprovalPrincipal;
  operationId: string;
  projectId: string;
  reviewed?: ReviewedFactoryControl;
}
type InjectedAction<K extends EffectName> = {
  execute(input: Readonly<OwnerInput<K>>, context: AuthorityContext): Promise<Record<string, unknown>>;
  panelOnly?: boolean;
};
export type FactoryOwnerActions = { [K in FactoryEffectName]: InjectedAction<K> };

export interface ApprovalQueueRegistry {
  ui?: { panelOnly: true } & Pick<ReturnType<typeof createUiCheck>, "uiCheckCards" | "resolveUiCheck">;
  reads: ApprovalReads;
  gates: ApprovalActions;
  items: ApprovalOwnerActions;
  journal: ApprovalJournal;
  writer: Pick<FactoryWriter, "recordOnce">;
  leads(): readonly LeadSession[];
  clock(): string;
}

interface RegistryDeps {
  duplicate?: { panelOnly: true; execute: OwnerApi["duplicateAnswer"] };
  decisionLog?: Pick<DecisionActions, "target" | "undo">;
  jev?: {
    panelOnly: true;
    /** Positive host proof, bound to this sidebar caller, project and action. Never inspect input for proof. */
    verify?(context: unknown, projectId: string, action: JevOwnerName): boolean | Promise<boolean>;
    actions: { [N in JevOwnerName]: (input: JevOwnerInput<N>) => Promise<JevOwnerReply> };
  };
  commandRunNow?: {
    panelOnly: true;
    claim(answer: CommandRunAnswer, panel: string): (() => Promise<CommandRunDecision>) | null;
  };
  approvals: ApprovalService;
  store: Pick<Store, "lead" | "leadRun" | "updateIndex">;
  queue?: ApprovalQueueRegistry;
  workspace: (selector: ProjectSelector) => Promise<FactoryProject>;
  resolveTeam: (root: string, name: string) => Promise<ResolvedPlanTeam | null>;
  changed: () => void;
  notify: (terminalId: string, text: string) => Promise<boolean>;
  ownerUser?: () => string;
  prepareResumeId?(projectId: string, operationId: string): Promise<string>;
  /** No verifier is installed on M2 hosts: the board gets no signal without separate host proof. */
  verifyBoard?: (context: unknown, projectId: string) => boolean;
  routeDraft?: {
    snapshot(itemId: string): Promise<RouteSnapshot | undefined>;
    targets(projectId: string): Promise<RouteTargetsView>;
    previewRules?(project: FactoryProject, item: RouteSnapshot["item"]): Promise<RouteOutcome>;
  };
  actions?: { [K in EffectName]?: InjectedAction<K> };
  /** Keeps the wrong-code lockout across a worker restart; without it the lockout is in memory only. */
  lockout?: LockoutPersistence;
  log?: (message: string) => void;
}

interface PreparedAction {
  action: PreparedActionName;
  target: string;
  detail: string;
  projectId: string;
  operationId: string;
  auditedByService?: boolean;
  queueAction?: true;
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

export type OwnerRequestResult = OwnerResult<{ requestId: string; action: PreparedActionName; target: string; expiresAt: string; digest?: string }>;
type RegistryResult<T extends object = Record<string, unknown>> = OwnerResult<T> & { approvalResult?: ApprovalResult };
const redeemInput = z.strictObject({ requestId: id, code: z.string().max(64) });
const requestInput = z.strictObject({ action: z.enum(challengeActions), input: z.unknown() });
const denyInput = z.strictObject({ requestId: id });
const boardInput = z.strictObject({ projectId: id });
const invalidOwnerRequest = "Review the action and submit a valid owner request.";

export function panelId(panel: unknown): string | undefined {
  return panel && typeof panel === "object" && "id" in panel && typeof panel.id === "string" && panel.id ? panel.id : undefined;
}

export function fromPanel(context: unknown): boolean {
  if (!context || typeof context !== "object" || !("panel" in context)) return false;
  const { panel } = context;
  return !!panel && typeof panel === "object" && "surface" in panel && panel.surface === "panel"
    && "contributionId" in panel && panel.contributionId === CONDUCTOR_PANEL_CONTRIBUTION_ID;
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
  return { ...found, root, workspaceId: matching[0]?.id };
}

export class OwnerRegistry {
  private readonly pending = new Map<string, Challenge>();
  private readonly wrongSurfaceLoggedAt = new Map<string, number>();
  private readonly subscriptions: Array<{ dispose(): void }> = [];
  private disposed = false;
  private requestTimes: number[] = [];
  private failures = 0;
  private lockLevel = 0;
  private lockedUntil = 0;
  private lastLockAt = 0;
  private lastFailureAt = 0;

  constructor(private readonly deps: RegistryDeps) {
    const loaded = deps.lockout?.load();
    if (!loaded) return;
    const now = Date.now();
    if ("damaged" in loaded) {
      // Unreadable lockout state fails closed: treat it as a fresh full lockout rather than as no lockout.
      deps.log?.(`owner lockout: ${loaded.damaged}; owner requests are locked for ${LOCK_MAX_MS / 60_000} minutes.`);
      this.lockLevel = 1;
      this.lastLockAt = now;
      this.lockedUntil = now + LOCK_MAX_MS;
      return;
    }
    const state = loaded.state;
    if (!state) return;
    this.failures = state.failures;
    this.lockLevel = state.lockLevel;
    this.lastLockAt = Math.min(state.lastLockAt, now);
    this.lastFailureAt = Math.min(state.lastFailureAt, now);
    // A far-future time from a damaged or edited file must not lock the owner out for good.
    this.lockedUntil = Math.min(state.lockedUntil, now + LOCK_MAX_MS);
  }

  private allowPanel(handler: keyof OwnerApi, context: unknown): boolean {
    if (fromPanel(context)) return true;
    const { log } = this.deps;
    if (log) {
      const panel = context && typeof context === "object" && "panel" in context ? context.panel : undefined;
      const frame = panel && typeof panel === "object" ? panel : {};
      const surface = "surface" in frame && typeof frame.surface === "string" ? frame.surface : undefined;
      const contributionId = "contributionId" in frame && typeof frame.contributionId === "string" ? frame.contributionId : undefined;
      const key = JSON.stringify([handler, surface, contributionId]);
      const now = Date.now();
      if (now - (this.wrongSurfaceLoggedAt.get(key) ?? -Infinity) >= 60_000) {
        this.wrongSurfaceLoggedAt.set(key, now);
        log(`owner action refused outside the panel: ${handler} surface=${surface} contributionId=${contributionId}`);
      }
    }
    return false;
  }

  registerPanels(panels: { handle(name: string, handler: (input: unknown, context: unknown) => unknown): { dispose(): void } }): void {
    const handle = (name: keyof OwnerApi, handler: (input: unknown, context: unknown) => Promise<unknown>) => {
      this.subscriptions.push(panels.handle(`api.${name}`, async (input: unknown, context: unknown) => toJson(await handler(input ?? {}, context))));
    };
    handle("duplicateAnswer", async (input, context) => {
      const identity = context as { panel?: unknown; signal?: AbortSignal } | undefined;
      if (!this.allowPanel("duplicateAnswer", context) || !panelId(identity?.panel) || identity?.signal?.aborted
        || this.disposed || !this.deps.duplicate?.panelOnly) return this.refusal(new ApprovalError("GRANT_WRONG_SURFACE"));
      try { return await this.deps.duplicate.execute(input as DuplicateAnswer); }
      catch (error) { return this.refusal(error); }
    });
    handle("commandRunNow", async (input, context) => {
      const panel = context && typeof context === "object" && "panel" in context ? panelId(context.panel) : undefined;
      if (!panel || !this.allowPanel("commandRunNow", context)) return this.refusal(new ApprovalError("GRANT_WRONG_SURFACE"));
      const answer = commandAnswer.safeParse(input);
      const dispatch = !this.disposed && answer.success && this.deps.commandRunNow?.claim(answer.data, panel);
      if (!dispatch) return { ok: false, code: "unauthorized", error: "This command approval is not available." };
      return dispatch();
    });
    const registerJev = <N extends JevOwnerName>(action: N) => {
      handle(action, async (input, context) => {
        const denied = new ApprovalError("GRANT_FORBIDDEN");
        if (!fromPanel(context)) return this.refusal(new ApprovalError("GRANT_WRONG_SURFACE"), undefined, false);
        const identity = context as { panel: unknown; signal?: AbortSignal };
        const jev = this.deps.jev;
        if (!panelId(identity.panel) || identity.signal?.aborted || this.disposed || jev?.panelOnly !== true) return this.refusal(denied, undefined, false);
        const parsed = JEV_OWNER_SCHEMAS[action].safeParse(input);
        // No diagnostics derived from input: Zod failures may contain a credential.
        if (!parsed.success) return this.refusal(denied, undefined, false);
        const request = parsed.data as JevOwnerInput<N>;
        try {
          if (await jev.verify?.(context, request.projectId, action) !== true) return this.refusal(denied, undefined, false);
          const target = await this.deps.workspace({ projectId: request.projectId });
          if (target.projectId !== request.projectId || Boolean(identity.signal?.aborted) || this.disposed) return this.refusal(denied, undefined, false);
          return await jev.actions[action](request);
        } catch { return this.refusal(denied, undefined, false); }
      });
    };
    for (const action of Object.keys(JEV_OWNER_SCHEMAS) as JevOwnerName[]) registerJev(action);
    for (const action of challengeActions) {
      if (this.deps.queue && rawGateAction(action)) continue;
      handle(action, async (input, context) => {
        const card = this.deps.queue && isQueueAction(action);
        let result: RegistryResult;
        try {
          if (!this.allowPanel(action, context)) throw new ApprovalError("GRANT_WRONG_SURFACE");
          const identity = context as { panel: unknown; signal?: AbortSignal };
          if (action === "undoJevDecision" && (!panelId(identity.panel) || identity.signal?.aborted || this.disposed)) {
            throw new ApprovalError("GRANT_FORBIDDEN");
          }
          const prepared = await this.prepare(action, input, "panel");
          if (action === "undoJevDecision" && (identity.signal?.aborted || this.disposed)) throw new ApprovalError("GRANT_FORBIDDEN");
          const reply = await this.execute(prepared, "panel");
          if (!("ok" in reply)) return reply;
          result = reply;
        } catch (error) {
          result = await this.refusal(error);
        }
        if (!card) return result;
        if (result.ok) return result.approvalResult ?? result;
        return { ...(result.approvalResult ?? approvalFailure(new ApprovalError(result.code, result.error))), code: result.code };
      });
    }
    handle("pendingGrants", async (_input, context) => {
      if (!this.allowPanel("pendingGrants", context)) return [];
      this.expire();
      return [...this.pending].map(([requestId, { prepared, code, openedAt }]): GrantRequestView => ({
        requestId, action: prepared.action, target: prepared.target, detail: `Project ${prepared.projectId}\n${prepared.detail}`, code,
        openedAt: new Date(openedAt).toISOString(), expiresAt: new Date(openedAt + REQUEST_MS).toISOString(),
      }));
    });
    handle("denyGrantRequest", async (input, context) => {
      if (!this.allowPanel("denyGrantRequest", context)) return this.refusal(new ApprovalError("GRANT_WRONG_SURFACE"));
      const checked = denyInput.safeParse(input);
      if (!checked.success) return this.refusal(new ApprovalError("APPROVAL_SCOPE_MISMATCH", invalidOwnerRequest));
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

  requestDecisionUndo(decisionId: string): Promise<OwnerRequestResult> {
    return this.openChallenge(() => this.prepareDecisionUndo(decisionId, randomUUID()));
  }

  async request(raw: unknown): Promise<OwnerRequestResult> {
    const parsed = requestInput.safeParse(raw);
    if (!parsed.success) return this.refusal(new ApprovalError("GRANT_FORBIDDEN"));
    return this.openChallenge(() => this.prepare(parsed.data.action, parsed.data.input, "cli"));
  }

  private async openChallenge(prepare: () => Promise<PreparedAction>): Promise<OwnerRequestResult> {
    if (this.disposed) return this.refusal(new ApprovalError("GRANT_FORBIDDEN"));
    this.expire();
    // Refused without an audit row: otherwise a flood of requests would write one durable file each.
    if (!this.admit()) return this.refusal(new ApprovalError("GRANT_RATE_LIMITED"), undefined, false);
    try {
      const prepared = await prepare();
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

  async redeem(raw: unknown): Promise<RegistryResult | PendingUndo> {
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
    if (++this.failures < FAILURE_LIMIT) {
      this.persistLockout();
      return false;
    }
    this.failures = 0;
    this.lockLevel += 1;
    this.lastLockAt = now;
    this.lockedUntil = now + Math.min(LOCK_BASE_MS * 2 ** (this.lockLevel - 1), LOCK_MAX_MS);
    this.persistLockout();
    for (const requestId of [...this.pending.keys()]) this.close(requestId);
    return true;
  }

  private persistLockout(): void {
    this.deps.lockout?.save({ failures: this.failures, lockLevel: this.lockLevel, lockedUntil: this.lockedUntil,
      lastLockAt: this.lastLockAt, lastFailureAt: this.lastFailureAt });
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

  private async refusal(error: unknown, operationId?: string, audit = true): Promise<RegistryResult<never>> {
    const typed = error instanceof ApprovalError ? error : error instanceof ApprovalActionRefused
      ? error.code === "not-owner" ? new ApprovalError("GRANT_FORBIDDEN") : new ApprovalError("APPROVAL_SCOPE_MISMATCH", error.message)
      : new ApprovalError("APPROVAL_UNREADABLE");
    if (audit) {
      try {
        await this.deps.approvals.recordRefusal(typed.code, operationId);
      } catch {
        return { ok: false, code: "APPROVAL_UNREADABLE", error: new ApprovalError("APPROVAL_UNREADABLE").message };
      }
    }
    return { ok: false, code: typed.code, error: typed.message,
      ...(error instanceof ApprovalActionRefused && { approvalResult: { ...approvalFailure(error), message: typed.message } }) };
  }

  private async execute(prepared: PreparedAction, via: ApprovalPrincipal["via"], reviewed = false): Promise<RegistryResult | PendingUndo> {
    let osUser: string;
    try {
      osUser = this.deps.ownerUser?.() ?? userInfo().username;
      if (!osUser) throw new Error("owner unavailable");
    } catch {
      return this.refusal(new ApprovalError("GRANT_FORBIDDEN"), prepared.operationId);
    }
    try {
      const result = await prepared.perform({ type: "owner", via, osUser });
      if (prepared.action === "undoJevDecision" && result.kind !== "ok" && result.kind !== "ok-with-cleanup-pending") {
        if (result.kind === "pending-not-reopened") return { pending: true, kind: result.kind, message: String(result.message) };
        const code = result.kind === "busy" ? "APPROVAL_LOCK_BUSY"
          : result.kind === "unreadable" || result.kind === "worker-error" ? "APPROVAL_UNREADABLE" : "APPROVAL_SCOPE_MISMATCH";
        return { ...result, ok: false, code, error: String(result.message) };
      }
      if (prepared.queueAction) {
        const approvalResult = result as ApprovalResult;
        if (!approvalResult.ok) return this.refusal(new ApprovalActionRefused(approvalResult.error, approvalResult.message), prepared.operationId);
        return { ...result, ok: true, approvalResult };
      }
      return { ...result, ok: true };
    } catch (error) {
      const refusal = error instanceof RouteMutationError ? new ApprovalError("APPROVAL_SCOPE_MISMATCH", error.message)
        : reviewed && error instanceof Error && !(error instanceof ApprovalError) ? new ApprovalError("APPROVAL_UNREADABLE", error.message) : error;
      return this.refusal(refusal, prepared.operationId, !prepared.auditedByService);
    }
  }

  /** Internal only: a dashboard decision already bound and consumed by the review handler. */
  async executeReviewedFactoryControl(action: "pauseAsOwner" | "resume", projectId: string, context: unknown, reviewed: ReviewedFactoryControl) {
    try {
      if (!this.allowPanel(action, context)) throw new ApprovalError("GRANT_WRONG_SURFACE");
      const result = await this.execute(await this.prepare(action, { projectId }, "panel", reviewed), "panel", true);
      if (!("ok" in result)) throw new ApprovalError("APPROVAL_UNREADABLE");
      return result;
    } catch (error) {
      return this.refusal(error);
    }
  }

  private async prepareDecisionUndo(decisionId: string, operationId: string, revision?: number): Promise<PreparedAction> {
    const log = this.deps.decisionLog;
    if (!log) throw new ApprovalError("GRANT_FORBIDDEN");
    const target = await log.target(decisionId);
    if (!target) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    const { projectId, pointLabel } = target;
    const input = Object.freeze({ decisionId, expectedRevision: revision ?? target.revision, operationId });
    return { action: "undoJevDecision", operationId, projectId, target: decisionId,
      detail: `Undo ${pointLabel} · revision ${input.expectedRevision}`,
      perform: () => log.undo(input, projectId) };
  }

  private async prepare<K extends PreparedActionName>(action: K, raw: unknown, via: ApprovalPrincipal["via"], reviewed?: ReviewedFactoryControl): Promise<PreparedAction> {
    if (this.deps.queue && isQueueAction(action)) {
      if (action === "routeCard") {
        const command = via === "cli" ? routeCommand.safeParse(raw) : null;
        const panel = via === "panel" ? routeAction.safeParse(raw) : null;
        if (command?.success || panel?.success) return this.prepareIntakeRoute(command?.data, panel?.data);
      }
      return this.prepareQueue(action, raw, via);
    }
    if ((via === "cli" || this.deps.queue) && rawGateAction(action)) {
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
    if (!parsed.success) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", invalidOwnerRequest);
    const operationId = randomUUID();
    if (action === "grantApproval") return this.preparePlan(parsed.data as OwnerInput<"grantApproval">, via, operationId);
    if (action === "undoJevDecision") {
      const input = parsed.data as OwnerInput<"undoJevDecision">;
      return this.prepareDecisionUndo(input.decisionId, input.operationId, input.expectedRevision);
    }
    const input = parsed.data as OwnerInput<Exclude<PreparedActionName, "grantApproval" | "undoJevDecision">>;
    const lead = "terminalId" in input ? this.currentBrief(input) : undefined;
    const { projectId, root } = resolved ?? await this.deps.workspace({ projectId: input.projectId, workspacePath: lead?.path ?? input.workspacePath });
    if (reviewed && root !== reviewed.path) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "The project root changed after review.");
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
        perform: (principal) => this.confirmBriefCard(brief, lead!.path, projectId, principal.via),
      };
    }
    const name = action as EffectName;
    const handler = this.deps.actions?.[name] as InjectedAction<EffectName> | undefined;
    if (!handler || (via === "cli" && handler.panelOnly)) throw new ApprovalError("GRANT_FORBIDDEN");
    const effect = input as OwnerInput<EffectName>;
    const target = "itemId" in effect ? effect.itemId : "actionId" in effect ? effect.actionId : projectId;
    const details: string[] = [];
    if (action === "pauseAsOwner") details.push("Pause the factory and hold new work.");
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
    const effectId = action !== "resume" ? operationId : reviewed ? factoryResumeId(reviewed.generation, operationId)
      : await this.deps.prepareResumeId?.(projectId, operationId) ?? operationId;
    // The effect only receives the parsed copy and resolved project, never the challenge or replacement input.
    return { ...base, operationId: effectId, target, detail: details.join("\n"),
      perform: (principal) => handler.execute({ ...effect, projectId, workspacePath: root }, { principal, operationId: effectId, projectId, reviewed }) };
  }

  private async prepareIntakeRoute(
    command: z.output<typeof routeCommand> | undefined,
    panel: z.output<typeof routeAction> | undefined,
  ): Promise<PreparedAction> {
    const draft = this.deps.routeDraft;
    if (!draft) throw new ApprovalError("GRANT_FORBIDDEN");
    const { itemId, projectId, workspacePath } = command ?? panel!;
    const project = await this.deps.workspace({ projectId, workspacePath });
    const snapshot = await draft.snapshot(itemId);
    if (snapshot?.item.projectId !== project.projectId) throw new ApprovalActionRefused("gone", "The item was not found in this project.");
    if (panel && (panel.expectedRevision !== snapshot.revision || canonicalJson(panel.expectedVisit) !== canonicalJson(snapshot.visit))) {
      throw new ApprovalActionRefused("stale", "The item changed. Review the route again.");
    }
    const awaiting = snapshot.item.flow?.awaiting;
    const cardId = `route:${itemId}:${awaiting?.at ?? snapshot.item.updatedAt}`;
    const source = awaiting?.kind === "route" ? await this.deps.queue!.reads.resolve({ projectId: project.projectId }, cardId) : null;
    if (awaiting?.kind === "route" && (!source || !("item" in source) || source.route?.revision !== snapshot.revision)) {
      throw new ApprovalActionRefused("stale", "The item changed. Review the route again.");
    }
    if (snapshot.item.flow?.workstream != null || snapshot.item.visits.at(-1)?.leftAt === null
      || snapshot.item.status === "shipped" || snapshot.item.status === "ended") {
      throw new ApprovalActionRefused("unsupported", "The item is not available for routing.");
    }
    let choices = source?.card.route?.choices.map(({ label, ...choice }) => ({ ...choice, title: label }));
    if (!choices) {
      const options = await draft.targets(project.projectId);
      if (!options.ok) throw new ApprovalError("APPROVAL_UNREADABLE", options.error.message);
      choices = options.options;
    }
    const mode = command?.mode ?? panel!.request.mode;
    let destination;
    if (mode === "force-rules") {
      const outcome = await draft.previewRules?.(project, snapshot.item);
      if (outcome?.outcome !== "routed") throw new ApprovalActionRefused("unsupported", "The routing rules do not resolve to an available destination.");
      destination = outcome.target;
    } else if (command?.mode === "pick-target") {
      destination = resolveTarget(command.targetText, choices);
    } else if (panel?.request.mode === "pick-target") {
      destination = panel.request.target;
    }
    const reviewed = destination;
    if (!reviewed || !choices.some(({ workstream, block }) => reviewed.workstream === workstream && reviewed.block === block)) {
      throw new ApprovalActionRefused("unsupported", "The route target is unknown, ineligible or ambiguous in this project.");
    }
    const expected = { expectedRevision: snapshot.revision, expectedVisit: snapshot.visit };
    const payload = source
      ? prepareOwnerAction(source, { cardId, revision: source.card.revision }, { name: "route", mode, destination: reviewed })
      : { name: "route" as const, itemId, cardId, projectId: project.projectId, awaitingAt: awaiting?.at ?? snapshot.item.updatedAt,
        revision: digestBrief(expected), mode, destination: reviewed, ...expected };
    return this.preparedQueueAction("routeCard", payload, source?.card.title ?? snapshot.item.title, await this.deps.queue!.journal.operationId());
  }

  private async prepareQueue(action: QueueActionName, raw: unknown, via: ApprovalPrincipal["via"]): Promise<PreparedAction> {
    const queue = this.deps.queue!;
    const parsed = queueSchemas[action].safeParse(raw);
    if (!parsed.success) throw new ApprovalActionRefused("unsupported", "Review the card and submit a valid owner request.");
    const input = parsed.data;
    const selector: ApprovalSelector = { projectId: input.projectId, workspacePath: input.workspacePath, allProjects: input.allProjects };
    const operationId = await queue.journal.operationId();
    let target: string;
    let payload: PreparedGateAction | PreparedOwnerAction | PreparedBrief;
    if ("actionId" in input) {
      const current = await queue.gates.last();
      const { scope } = await queue.reads.context(selector);
      if (!current?.projectId || (!scope.allProjects && current.projectId !== scope.projectId)) throw new ApprovalActionRefused("final", "This action is not undoable in the selected projects.");
      payload = await queue.gates.prepareUndo(input.actionId, current.projectId);
      target = current.last.message;
    } else {
      const { cardId, revision } = input;
      const ref = { cardId, revision };
      const source = await queue.reads.resolve(selector, cardId);
      target = source?.card.title ?? cardId;
      if (source && "ui" in source) {
        if (via !== "panel" || !queue.ui?.panelOnly || (action !== "approveCard" && action !== "sendBackCard")) {
          throw new ApprovalError("GRANT_FORBIDDEN");
        }
        const note = action === "sendBackCard" ? (input as z.output<typeof queueSchemas.sendBackCard>).note : "";
        const perform = prepareUiAction(source, ref, action === "approveCard" ? "approve" : "send-back", note, operationId, queue.ui);
        return { action, operationId, projectId: source.card.project.id!, target, queueAction: true, perform,
          detail: canonicalJson({ operationId, ...ref, action, note }) };
      }
      switch (action) {
        case "approveCard": payload = prepareGateAction(source, ref, "approve"); break;
        case "sendBackCard": payload = prepareGateAction(source, ref, "send-back", (input as z.output<typeof queueSchemas.sendBackCard>).note); break;
        case "retryCard": payload = prepareOwnerAction(source, ref, { name: "retry", model: "model" in input && typeof input.model === "string" ? input.model : undefined }); break;
        case "takeOverCard": payload = prepareOwnerAction(source, ref, { name: "take-over" }); break;
        case "answerDecision":
          payload = prepareOwnerAction(source, ref, { name: "answer", answer: (input as z.output<typeof queueSchemas.answerDecision>).answer });
          break;
        case "routeCard":
          payload = prepareOwnerAction(source, ref, { name: "route", destination: (input as z.output<typeof queueSchemas.routeCard>).destination });
          break;
        case "confirmBriefCard": {
          const checked = requireApprovalAction(source, revision, "confirm-brief");
          if (!("lead" in checked) || !checked.card.project.id) throw new ApprovalActionRefused("unsupported", "The brief has no resolved project.");
          payload = { name: "confirm-brief", ...ref, terminalId: checked.lead.terminalId, projectId: checked.card.project.id, path: checked.lead.path };
          break;
        }
        case "undoLast": throw new ApprovalActionRefused("unsupported", "Name the action to undo.");
      }
    }
    return this.preparedQueueAction(action, payload, target, operationId);
  }

  private preparedQueueAction(
    action: QueueActionName, payload: PreparedGateAction | PreparedOwnerAction | PreparedBrief,
    target: string, operationId: string,
  ): PreparedAction {
    const queue = this.deps.queue!;
    // The challenge closes over an independent parsed payload, never over the caller's object.
    const detail = canonicalJson({ operationId, ...payload });
    const projectId = payload.projectId;
    return { action, operationId, projectId, target, detail, queueAction: true, perform: async (principal) => {
      if (payload.name === "confirm-brief") return this.confirmQueueBrief(payload, operationId, principal.via);
      const owner = { projectId, operationId, principal };
      return "gate" in payload ? queue.gates.perform(payload, owner) : queue.items.perform(payload, owner);
    } };
  }

  private briefRecord(payload: PreparedBrief, at: string, operationId: string): ApprovalJournalRecord {
    return { projectId: payload.projectId, last: {
      actionId: operationId, cardId: payload.cardId, message: "Brief confirmed", at, undoable: false, undoUntil: null,
    } };
  }

  private async auditBrief(lead: LeadSession): Promise<void> {
    const intent = lead.ownerBriefConfirmation;
    if (!intent || intent.audited) return;
    await this.deps.queue!.writer.recordOnce(`brief-confirm:${intent.operationId}`, {
      kind: "you", action: "brief-confirmed", actor: "user", projectId: intent.projectId,
      text: `You confirmed \"${intent.title}\"`, data: { operationId: intent.operationId, via: intent.via ?? "panel" },
    }, intent.at);
    await this.deps.store.updateIndex((index) => {
      const current = index.leads[lead.terminalId];
      if (current?.ownerBriefConfirmation?.operationId === intent.operationId) index.leads[lead.terminalId] = {
        ...current, ownerBriefConfirmation: { ...intent, audited: true },
      };
    });
  }

  private async confirmQueueBrief(payload: PreparedBrief, operationId: string, via: ApprovalPrincipal["via"]): Promise<ApprovalResult> {
    const queue = this.deps.queue!;
    const { terminalId, revision, projectId, path } = payload;
    const before = this.deps.store.leadRun(terminalId, false)?.id;
    let saved: LeadSession | undefined;
    const entry = await queue.journal.transact(async (tx) => {
      await tx.prepare(operationId, payload);
      const replay = tx.committed(operationId);
      if (replay) return replay;
      const at = queue.clock();
      try {
        saved = undefined;
        await this.deps.store.updateIndex((index) => {
          const lead = index.leads[terminalId];
          if (!lead?.brief || lead.endedAt || lead.factory || ("factory" in lead.brief && lead.brief.factory) || lead.brief.confirmedBy) {
            throw new ApprovalActionRefused("gone", "This non-factory brief is no longer waiting.");
          }
          if (lead.path !== path || (lead.projectId && lead.projectId !== projectId) || pendingBriefRevision(lead.brief) !== revision) {
            throw new ApprovalActionRefused("stale", "The brief changed. Review it again.");
          }
          saved = { ...lead, brief: { ...lead.brief, confirmedBy: via },
            ownerBriefConfirmation: { operationId, revision, at, projectId, title: lead.brief.brief.title, via } };
          index.leads[terminalId] = saved;
        });
      } catch (error) {
        if (error instanceof ApprovalActionRefused) await tx.abort(operationId);
        throw error;
      }
      return tx.commit(operationId, this.briefRecord(payload, at, operationId));
    });
    // The confirmation is saved; this is only a copy of the journal, and the next start writes it again.
    await queue.journal.mirror(entry).catch((error) => { this.deps.log?.(`Brief confirmed (${operationId}), but the last-action copy was not written: ${String(error)}`); });
    const lead = saved ?? this.deps.store.lead(terminalId);
    let audited = true;
    if (lead) await this.auditBrief(lead).catch(() => { audited = false; });
    const notified = await this.notifyBriefConfirmed(terminalId, lead?.ownerBriefConfirmation?.via ?? via);
    const run = this.deps.store.leadRun(terminalId, false);
    const { userConfirmation: _userConfirmation, ...brief } = run?.brief ?? {};
    const started = Boolean(run?.brief && run.id !== before && digestBrief(brief) === digestBrief(lead?.brief?.brief));
    return { ok: true, message: !notified ? "Brief saved; the lead was not notified." : !audited ? "Brief saved; its activity event is pending." : "Brief confirmed",
      last: entry.record?.last ?? null, briefConfirmation: { saved: true, notified, started } };
  }

  async recoverQueueBriefs(): Promise<void> {
    const queue = this.deps.queue;
    if (!queue) return;
    await queue.journal.transact(async (tx) => {
      const pending = tx.pending();
      if (!pending) return;
      const parsed = briefOperation.safeParse(pending.payload);
      if (!parsed.success) return;
      const { terminalId, revision, projectId } = parsed.data;
      const intent = this.deps.store.lead(terminalId)?.ownerBriefConfirmation;
      if (intent?.operationId === pending.operationId && intent.revision === revision && intent.projectId === projectId) {
        await tx.commit(intent.operationId, this.briefRecord(parsed.data, intent.at, intent.operationId));
      } else {
        await tx.abort(pending.operationId);
      }
    });
    for (const lead of queue.leads()) if (lead.ownerBriefConfirmation && !lead.ownerBriefConfirmation.audited) await this.auditBrief(lead);
    await queue.journal.recoverMirror();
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
    const { projectId, root, workspaceId: found } = await this.deps.workspace({ projectId: input.projectId, workspacePath: lead?.path ?? input.workspacePath });
    if (lead?.projectId && lead.projectId !== projectId) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
    // Only a named lead has a workspace that asked; without one the grant stays usable from the whole project.
    const workspaceId = lead ? lead.workspaceId ?? found : undefined;
    if (lead && !workspaceId) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH", "The lead's workspace was not found in Orca. Open it and approve again.");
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
          principal, operationId, workspaceRoot: root, scope: { repo: projectId, planPath: provenance.path, phase: provenance.phase, entry: provenance.entry, ...(workspaceId ? { workspaceId } : {}) },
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

  private notifyBriefConfirmed(terminalId: string, via: ApprovalPrincipal["via"]): Promise<boolean> {
    const confirmation = via === "cli" ? "confirmed via CLI" : "confirmed in panel";
    return this.deps.notify(terminalId, `${PLUGIN_MESSAGE_PREFIX} The user ${confirmation}: run agent-team kickoff now, with userConfirmation "${confirmation}".`).catch(() => false);
  }

  private async confirmBriefCard(input: OwnerInput<"confirmBriefCard">, path: string, projectId: string, via: ApprovalPrincipal["via"]): Promise<BriefOutcome> {
    const before = this.deps.store.leadRun(input.terminalId, false)?.id;
    let confirmed: PendingBrief | undefined;
    await this.deps.store.updateIndex((index) => {
      const lead = this.currentBrief(input, index.leads[input.terminalId]);
      if (lead.path !== path || (lead.projectId && lead.projectId !== projectId)) throw new ApprovalError("APPROVAL_SCOPE_MISMATCH");
      confirmed = lead.brief!;
      index.leads[input.terminalId] = { ...lead, brief: { ...confirmed, confirmedBy: via } };
    });
    const notified = await this.notifyBriefConfirmed(input.terminalId, via);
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
