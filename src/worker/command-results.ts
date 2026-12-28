import { createHash } from "node:crypto";
import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { commandTimedOut, type CommandResult } from "../shared/command-block";
import { resultOutcome, type LastResult } from "../shared/command-result";
import type { DecisionReads } from "./decision-log";
import { validateFactoryPaths, validateStateFile, workLockDir } from "../shared/paths";
import { writeAtomic } from "./atomic-write";
import { resultTarget, type CommandResultFiles } from "./command-result-file";
import { commandClaimSchema, commandContextSchema, commandHandleSchema, commandObservationSchema as observationSchema,
  matchesRecoveryResult, recoveryAckSchema, recoveryBindingSchema, recoveryOperationId, recoveryOutcomeSchema, reserveBindingSchema,
  CommandRefused, RoleAdmissionCancelled, type CommandClaim, type CommandContext, type CommandHandle, type CommandRunner,
  type RecoveryAck, type RecoveryBinding, type ReserveBinding } from "./commands";
import type { Store } from "./store";
import { holdsFlowLease, matchesRecoveryFence, type CommandAcknowledgment, type FlowLease, type FlowSave, type RouteSnapshot, type WorkItems } from "./work-items";
import { acquireWorkLock, SHARED_SAVE_WAIT_MS, WorkLockBusyError } from "./work-lock";

export function createRoleCommandAdmission(items: WorkItems, journal: CommandResults, runner: CommandRunner, enabled: boolean) {
  return async (input: Parameters<CommandRunner["start"]>[0], admission: { state: "waiting" | "fenced"; persistFence(): Promise<boolean> }): Promise<CommandHandle | null> => {
    const { context } = input;
    const claim = "claim" in input ? input.claim : undefined;
    if (!enabled || !context || !claim || claim.kind !== "role" || context.trigger !== "rolestart"
      || context.runId !== claim.runId || context.commandId !== input.commandId) return null;
    try {
      return await items.withFlowLock(async (_save, lease) => {
        if (!lease) return null;
        if (admission.state === "fenced") return journal.reconcileFlowReceipt(context.projectId, context.invocationId, claim, lease);
        const cancelled = await journal.roleCancellation(context, claim, lease);
        if (cancelled === "unknown-command") throw new CommandRefused("unknown-command", context.commandId, "Command is not defined for this workstream.");
        if (cancelled === "pre-fence-cancelled") throw new RoleAdmissionCancelled();
        const cwd = await realpath(input.path);
        if (!(await stat(cwd)).isDirectory()) return null;
        try { await journal.prepareFlowDispatch(context, claim, cwd, lease); }
        catch (error) { if (error instanceof CommandRefused && error.code === "already-running") return null; throw error; }
        try {
          return await runner.startAdmittedRoleHandoff({ ...input, path: cwd, context }, {
            reserveTarget: target => journal.reserveTarget(context, target, lease),
            dispatch: () => journal.fenceFlowDispatch(context, claim, lease, { state: "waiting", persistFence: async () => {
              if (!await admission.persistFence()) {
                await journal.cancelPreparedRole(context, claim, lease, "pre-fence-cancelled");
                throw new RoleAdmissionCancelled();
              }
            } }),
            authorized: () => true,
            accepted: handle => journal.acceptFlowReceipt(context, handle, lease),
          });
        } catch (error) {
          if (error instanceof CommandRefused && error.code === "unknown-command") {
            await journal.cancelPreparedRole(context, claim, lease, "unknown-command");
          }
          throw error;
        }
      });
    } catch (error) {
      if (error instanceof WorkLockBusyError) return null;
      throw error;
    }
  };
}

const id = z.string().min(1);
const timestamp = z.iso.datetime();
const lastSchema = z.strictObject({
  ok: z.boolean(), outcome: z.enum(["passed", "failed", "timed-out", "unclear", "cancelled", "interrupted", "error"]),
  exitCode: z.int().nullable(), durationMs: z.number().nonnegative(), at: timestamp,
  ...commandContextSchema.pick({ trigger: true, actor: true, runId: true, from: true }).shape,
}).refine((value) => value.ok === (value.outcome === "passed"));
const processEvidenceSchema = z.strictObject({
  pid: z.int().positive(), descendantPids: z.array(z.int().positive()),
}).refine(({ pid, descendantPids }) => !descendantPids.includes(pid) && new Set(descendantPids).size === descendantPids.length);
const recoveryEvidenceSchema = z.strictObject({
  version: z.literal(1), authority: id, proofId: id, validUntil: timestamp, identity: recoveryBindingSchema,
  startedAt: timestamp, processEvidence: processEvidenceSchema, descendantsTerminated: z.literal(true), irrevocable: z.literal(true),
  targetVerified: z.literal(true).optional(), outcome: recoveryOutcomeSchema,
});
export interface AutomatedRecoveryCapability {
  readonly authority: string;
  /** Stable key: namespace + invocation. Same key and different input must refuse. Reserve never starts work. */
  reserve(key: string, binding: ReserveBinding): Promise<{ generation: string } | null>;
  /** Only this exact reservation, at most once. A lost reply never authorizes another launch. */
  launch(key: string, binding: RecoveryBinding): Promise<void>;
  /** Authenticates actual process identity, the complete descendant set, and irrevocable termination. */
  attest(identity: RecoveryBinding): Promise<z.infer<typeof recoveryEvidenceSchema> | null>;
}
const recoveryContradictions = z.array(observationSchema).max(8);
const recoveryObservationSchema = z.strictObject({ result: observationSchema, validUntil: timestamp });
const settlementSchema = z.strictObject({
  authority: id, proofId: id, revision: z.int().nonnegative(), outcome: recoveryOutcomeSchema,
  contradictions: recoveryContradictions.optional(), late: recoveryContradictions.optional(),
});
const retiredRecoverySchema = z.strictObject({ ack: recoveryAckSchema, late: recoveryContradictions.optional() });
const recoveryOwned = (row: CommandExecution) => !!(row.recoveryIdentity || row.recoveryPreparation);
const recoveryAckFor = (binding: RecoveryBinding, outcome: RecoveryAck["outcome"]): RecoveryAck =>
  ({ version: 1, binding, outcome, operationId: recoveryOperationId(binding) });
const activeSchema = z.strictObject({
  context: commandContextSchema, owner: z.int().positive(), since: timestamp, dispatching: z.boolean(), handle: commandHandleSchema.optional(),
  // Absent on legacy rows: their dispatching:false was never a fence.
  phase: z.enum(["prepared", "dispatching", "accepted", "orphan", "closing"]).optional(),
  claim: commandClaimSchema.optional(),
  resultTarget: id.optional(),
  flowLeaseAdmission: z.literal(true).optional(),
  inline: z.literal(true).optional(),
  cwd: id.optional(),
  runAdmission: z.literal(true).optional(),
  runIdentity: z.strictObject({ invocationId: id, token: id, line: id.optional(), timeoutMinutes: z.int().positive().optional() }).optional(),
  // A manual call returned without a handle. The earlier dispatching fence alone is not evidence.
  dispatchedAt: timestamp.optional(),
  observation: observationSchema.optional(), acknowledged: z.boolean().optional(),
  result: lastSchema.optional(), uncertain: z.boolean().optional(), started: z.boolean().optional(), ended: z.boolean().optional(),
  terminalClosed: z.boolean().optional(),
  recoveryPreparation: reserveBindingSchema.optional(), recoveryIdentity: recoveryBindingSchema.optional(), settlement: settlementSchema.optional(),
  recoveryObservations: z.array(recoveryObservationSchema).max(8).optional(),
}).refine(row => {
  const { context, handle, uncertain, result, recoveryIdentity, settlement, flowLeaseAdmission, cwd, claim } = row;
  const binding = recoveryIdentity ?? row.recoveryPreparation;
  const file = binding?.target.resultFile;
  return (!handle || handle.context?.invocationId === context.invocationId) && (!uncertain || result?.outcome === "interrupted")
    && (!settlement || !!recoveryIdentity)
    && (!binding || (flowLeaseAdmission && !handle && binding.cwd === cwd
      && row.resultTarget === (file && resultTarget(file))
      && isDeepStrictEqual(binding.context, context) && isDeepStrictEqual(binding.claim, claim)));
});
export type CommandExecution = z.infer<typeof activeSchema>;
export function runAdmissionConflict(entry: CommandExecution, projectId: string, commandId: string, runId: string, cwd: string): "busy" | "held" | null {
  if (entry.context.projectId === projectId && entry.context.commandId === commandId
    && (entry.uncertain || entry.phase === "orphan" || entry.phase === "closing" || (entry.dispatching && !entry.handle))) return "held";
  if ((entry.context.trigger === "manual" && entry.context.runId === runId) || !entry.cwd || entry.cwd === cwd) return "busy";
  return null;
}
const runStatusSchema = z.strictObject({
  runId: id, invocationId: id, commandId: id, name: id, from: z.enum(["runs", "report"]),
  state: z.enum(["pending-approval", "running", "passed", "failed", "timed-out", "unclear", "cancelled", "interrupted", "refused", "held", "declined", "expired", "stale", "command-state-unavailable"]),
  exitCode: z.int().nullable(), durationMs: z.number().nonnegative().nullable(), startedAt: timestamp.nullable(),
  terminalOpen: z.boolean(), reason: z.enum(["ended", "unknown-command", "no-worktree", "no-project", "busy", "held", "stale", "command-state-unavailable", "host", "unauthorized", "disabled-untrusted"]).nullable(),
  reasonDetail: z.string().nullable(), timeoutMinutes: z.int().positive(), resultEvent: z.boolean(),
});
const key = { projectId: id, commandId: id };
const stateSchema = z.strictObject({
  version: z.literal(1), runStatuses: z.array(runStatusSchema).optional(), runOperations: z.array(z.strictObject({
    projectId: id, operationId: id,
  })).optional(), roleCancellations: z.array(z.strictObject({ context: commandContextSchema, claim: commandClaimSchema,
    reason: z.enum(["unknown-command", "pre-fence-cancelled"]).optional() })).optional(),
  retiredRecovery: z.array(retiredRecoverySchema).optional(),
  active: z.array(activeSchema), removals: z.array(z.strictObject({
    ...key, revision: id, operationId: z.uuid().optional(), owner: z.int().positive().optional(),
  })),
  // Terminated engine receipts are no longer executions. Only their owning transition can retire them.
  terminated: z.array(z.strictObject({ claim: commandClaimSchema, handle: commandHandleSchema, observation: observationSchema })).optional(),
  latest: z.array(z.strictObject({ ...key, invocationId: id, result: lastSchema, absentSince: timestamp.optional() })),
});
type State = z.infer<typeof stateSchema>;
const liveRemovals = new Set<string>();
const journalWrites = new Map<string, Promise<void>>();
const recoveryError = "Command removal could not be verified. History is protected; resolve the pending settings save before trying again.";
const unavailableJournal = "Command state is unavailable. Restore it before running commands.";
const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const witnessSchema = z.strictObject({ version: z.literal(1), state: z.enum(["committed", "pending"]), hash: z.string().regex(/^[0-9a-f]{64}$/) });
/** The host must independently attest that the exact observed namespace and journal are current. */
export type JournalBootstrapProof = (observed: { namespace: string; journal: string | null }) => Promise<boolean>;
const matches = (projectId: string, commandId: string) => (entry: { projectId: string; commandId: string }) =>
  entry.projectId === projectId && entry.commandId === commandId;

interface Recovery {
  items: Pick<WorkItems, "all" | "routeSnapshot">;
  store: Pick<Store, "readReservedRun">;
  runner: Pick<CommandRunner, "poll" | "close" | "alive">;
  log: (message: string) => void;
}

function dead(pid: number): boolean {
  if (pid === process.pid) return false;
  try { process.kill(pid, 0); }
  catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
  return false;
}

type Ownership = "unknown" | "unreceipted" | "completed-role" | CommandHandle;

/** Missing or corrupt owner files are NOT evidence of a launch without a receipt. */
async function ownership({ context, claim, handle }: CommandExecution, { items, store }: Recovery): Promise<Ownership> {
  const match = (candidate: CommandHandle) => isDeepStrictEqual(candidate.context, context)
    && (!handle || isDeepStrictEqual(handle, candidate));
  if (context.trigger === "rolestart") {
    if (!context.runId || (claim && (claim.kind !== "role" || claim.runId !== context.runId))) return "unknown";
    const run = await store.readReservedRun(context.runId);
    if (!run || (run.projectId && run.projectId !== context.projectId)) return "unknown";
    for (const [role, check] of Object.entries(run.startChecks ?? {})) {
      if (claim && (role !== claim.role || check.tries !== claim.tries || check.at !== claim.at)) continue;
      if (!check.token) continue;
      const token = JSON.parse(check.token);
      if (!token || !Array.isArray(token.done)) continue;
      if (claim && !Object.hasOwn(token, "handle") && check.state === "running") return "unreceipted";
      const parsed = commandHandleSchema.safeParse(token.handle);
      if (parsed.success && match(parsed.data)) {
        if (check.state === "running") return parsed.data;
        if (claim && handle && ["pass", "fail", "unclear"].includes(check.state)) return "completed-role";
      }
    }
  } else if (context.trigger === "block" || context.trigger === "exit") {
    if (claim && claim.kind !== "engine") return "unknown";
    const ids = claim ? [claim.itemId] : (await items.all()).filter((item) => item.projectId === context.projectId).map((item) => item.id);
    for (const id of ids) {
      const snapshot = await items.routeSnapshot(id);
      const effect = snapshot?.item.flow?.pendingEffect;
      const launch = snapshot?.launch;
      if (snapshot?.item.projectId !== context.projectId || !launch || !effect || effect.id !== launch.effectId
        || effect.visit !== launch.visit || snapshot.item.flow?.visit !== launch.visit
        || (claim && (launch.effectId !== claim.effectId || launch.visit !== claim.visit))) continue;
      if (context.trigger === "block" ? effect.type !== "run-command" || effect.command !== context.commandId
        : effect.type !== "evaluate-exit" || effect.how !== "command" || effect.runId !== context.runId) continue;
      if (claim && !launch.receipt && !effect.started) return "unreceipted";
      if (launch.receipt?.kind === "command" && match(launch.receipt.handle)) return launch.receipt.handle;
    }
  }
  return "unknown";
}

/** One atomic replacement commits both the observation and the guard that still owns cleanup. */
export class CommandResults {
  private readonly file: string;
  private readonly retries = new Map<string, Array<() => Promise<void>>>();
  private readonly draining = new Map<string, Promise<void>>();
  private recovering = false;
  constructor(readonly dir: string, private readonly now = Date.now, private readonly stateRoot?: string,
    readonly files?: CommandResultFiles, private readonly currency?: { bootstrap: JournalBootstrapProof },
    private readonly recovery?: AutomatedRecoveryCapability, private readonly log: (message: string) => void = console.warn) {
    this.file = join(dir, "command-results.json");
  }

  private witnessPath(): string {
    if (!this.stateRoot) throw new Error(unavailableJournal);
    return join(this.stateRoot, `command-witness-${digest(this.dir)}.json`);
  }

  private async privateFile(path: string): Promise<boolean> {
    if (!validateStateFile(path)) return false;
    const file = await lstat(path);
    const uid = process.getuid?.();
    if (!file.isFile() || file.nlink !== 1 || (uid !== undefined && (file.uid !== uid || (file.mode & 0o077) !== 0))) {
      throw new Error(unavailableJournal);
    }
    return true;
  }

  private async verifiedJournal(): Promise<string> {
    const witness = this.witnessPath();
    if (!validateFactoryPaths(this.stateRoot, this.dir) || !await this.privateFile(this.file) || !await this.privateFile(witness)) {
      throw new Error(unavailableJournal);
    }
    const text = await readFile(this.file, "utf8");
    const proof = witnessSchema.parse(JSON.parse(await readFile(witness, "utf8")));
    if (proof.state !== "committed" || proof.hash !== digest(text)) throw new Error(unavailableJournal);
    return text;
  }

  /** Called under work.lock; bootstrap attests the precise observed legacy bytes or genuine first use. */
  private async bootstrap(): Promise<void> {
    if (!validateFactoryPaths(this.stateRoot, this.dir)) throw new Error(unavailableJournal);
    const witness = this.witnessPath();
    if (await this.privateFile(witness)) return;
    const text = await this.privateFile(this.file) ? await readFile(this.file, "utf8") : null;
    if (!await this.currency!.bootstrap({ namespace: this.dir, journal: text })) throw new Error(unavailableJournal);
    const journal = text ?? JSON.stringify({ version: 1, active: [], latest: [], removals: [], runStatuses: [], runOperations: [] });
    stateSchema.parse(JSON.parse(journal));
    await writeAtomic(witness, JSON.stringify({ version: 1, state: "pending", hash: digest(journal) }), undefined, true);
    if (text === null) await writeAtomic(this.file, journal, undefined, true);
    await writeAtomic(witness, JSON.stringify({ version: 1, state: "committed", hash: digest(journal) }), undefined, true);
  }

  /** Replace one run's latest status under the same witnessed namespace lock. */
  async saveRunStatus(status: z.infer<typeof runStatusSchema>, lease?: FlowLease): Promise<void> {
    if (!this.currency) throw new Error(unavailableJournal);
    const parsed = runStatusSchema.parse(status);
    await this.update(state => {
      if (!state.runStatuses) throw new Error(unavailableJournal);
      const index = state.runStatuses.findIndex(row => row.runId === parsed.runId);
      if (index >= 0) state.runStatuses[index] = parsed;
      else state.runStatuses.push(parsed);
      return true;
    }, lease);
  }

  /** Legacy journal reads do not establish run-command history or currency. */
  async verifiedRunStatus(runId: string, lease?: FlowLease): Promise<z.infer<typeof runStatusSchema> | null | undefined> {
    if (!this.currency) throw new Error(unavailableJournal);
    const statuses = (await this.read(lease)).runStatuses;
    return statuses ? statuses.findLast(status => status.runId === runId) ?? null : undefined;
  }

  async verifiedExecutions(lease?: FlowLease): Promise<CommandExecution[]> {
    if (!this.currency) throw new Error(unavailableJournal);
    return this.executions(lease);
  }

  /** Settings and automated paths keep released behavior until a witnessed journal is configured. */
  get witnessed(): boolean { return !!this.currency; }

  /** Initialize only with independently verified host evidence; never infer first use from missing files. */
  async initialize(): Promise<void> {
    if (!this.currency) throw new Error(unavailableJournal);
    const lock = await acquireWorkLock(this.dir, { stateRoot: this.stateRoot, waitMs: SHARED_SAVE_WAIT_MS });
    try {
      await this.bootstrap();
      await this.readLocked();
    } finally { await lock.release(); }
  }

  private async read(lease?: FlowLease): Promise<State> {
    if (lease) {
      if (!holdsFlowLease(lease, workLockDir(this.dir))) throw new Error("Command admission needs the live namespace lock.");
      return this.readLocked();
    }
    if (!this.currency) return this.readLocked();
    const lock = await acquireWorkLock(this.dir, { stateRoot: this.stateRoot, waitMs: SHARED_SAVE_WAIT_MS });
    try { return await this.readLocked(); }
    finally { await lock.release(); }
  }

  private async readLocked(): Promise<State> {
    if (this.currency) {
      const parsed = stateSchema.safeParse(JSON.parse(await this.verifiedJournal()));
      if (!parsed.success) throw new Error(unavailableJournal);
      return parsed.data;
    }
    if (!validateFactoryPaths(this.stateRoot, this.dir) || !validateStateFile(this.file)) {
      return { version: 1, active: [], latest: [], removals: [] };
    }
    const parsed = stateSchema.safeParse(JSON.parse(await readFile(this.file, "utf8")));
    if (!parsed.success) throw new Error("Command results are damaged. Launch is blocked.");
    return parsed.data;
  }

  private async update(work: (state: State) => boolean, lease?: FlowLease): Promise<void> {
    const write = async () => {
      if (this.currency) await this.bootstrap();
      const state = await this.readLocked();
      if (work(state)) {
        const text = JSON.stringify(stateSchema.parse(state));
        if (this.currency) await writeAtomic(this.witnessPath(), JSON.stringify({ version: 1, state: "pending", hash: digest(text) }), undefined, true);
        await writeAtomic(this.file, text, undefined, true);
        if (this.currency) await writeAtomic(this.witnessPath(), JSON.stringify({ version: 1, state: "committed", hash: digest(text) }), undefined, true);
      }
    };
    if (lease) {
      if (!holdsFlowLease(lease, workLockDir(this.dir))) throw new Error("Command admission needs the live namespace lock.");
      return write();
    }
    // Local writers take turns, but each still competes for the namespace lock with other writers.
    const run = async () => {
      const lock = await acquireWorkLock(this.dir, { stateRoot: this.stateRoot, waitMs: SHARED_SAVE_WAIT_MS });
      try { await write(); } finally { await lock.release(); }
    };
    const previous = journalWrites.get(this.file);
    const next = previous ? previous.then(run, run) : run();
    journalWrites.set(this.file, next);
    try {
      await next;
    } finally {
      if (journalWrites.get(this.file) === next) journalWrites.delete(this.file);
    }
  }

  async lastResult(projectId: string, commandId: string): Promise<LastResult | null> {
    return (await this.read()).latest.find(matches(projectId, commandId))?.result ?? null;
  }

  async running(projectId: string, commandId: string): Promise<{ since: string } | null> {
    const active = (await this.read()).active.find(({ context }) => matches(projectId, commandId)(context));
    return active ? { since: active.since } : null;
  }

  async executions(lease?: FlowLease): Promise<CommandExecution[]> {
    return (await this.read(lease)).active;
  }

  async proposeRun(projectId: string, status: z.infer<typeof runStatusSchema>): Promise<void> {
    if (!this.currency || status.state !== "pending-approval") throw new Error(unavailableJournal);
    const parsed = runStatusSchema.parse(status);
    await this.update(state => {
      if (!state.runStatuses || !state.runOperations) throw new Error(unavailableJournal);
      if (state.runOperations.some(operation => operation.operationId === parsed.invocationId)
        || state.active.some(entry => entry.context.invocationId === parsed.invocationId)
        || state.latest.some(entry => entry.invocationId === parsed.invocationId)
        || state.terminated?.some(entry => entry.handle.context?.invocationId === parsed.invocationId)) {
        throw new CommandRefused("already-running", parsed.commandId, "This command operation was already used.");
      }
      if (state.active.some(row => row.runAdmission && row.context.runId === parsed.runId)
        || state.runStatuses.some(row => row.runId === parsed.runId && row.state === "pending-approval")) {
        throw new CommandRefused("already-running", parsed.commandId, "A command review is already pending.");
      }
      state.runOperations.push({ projectId, operationId: parsed.invocationId });
      const index = state.runStatuses.findIndex(row => row.runId === parsed.runId);
      if (index >= 0) state.runStatuses[index] = parsed;
      else state.runStatuses.push(parsed);
      return true;
    });
  }

  async orphanedRunProposals(live: ReadonlySet<string>): Promise<Array<{ runId: string; invocationId: string }>> {
    if (!this.currency) throw new Error(unavailableJournal);
    const state = await this.read();
    if (!state.runStatuses) throw new Error(unavailableJournal);
    return state.runStatuses.filter(row => row.state === "pending-approval" && !live.has(row.invocationId)
      && !state.active.some(entry => entry.context.invocationId === row.invocationId))
      .map(({ runId, invocationId }) => ({ runId, invocationId }));
  }

  async settleRunProposal(runId: string, invocationId: string, state: "declined" | "expired" | "refused", live?: ReadonlySet<string>,
    refusal?: { reason: NonNullable<z.infer<typeof runStatusSchema>["reason"]>; detail?: string }): Promise<void> {
    await this.update(journal => {
      if (live?.has(invocationId)) return false;
      const status = journal.runStatuses?.find(row => row.runId === runId && row.invocationId === invocationId);
      if (!status || status.state !== "pending-approval" || journal.active.some(row => row.context.invocationId === invocationId)) return false;
      status.state = state;
      if (state === "refused") {
        status.reason = refusal?.reason ?? "stale";
        status.reasonDetail = refusal?.detail ?? null;
      }
      return true;
    });
  }

  /** Admit a run invocation and publish its initial status in one witnessed replacement. */
  async reserveRun(context: CommandContext, cwd: string, status: z.infer<typeof runStatusSchema>, lease: FlowLease,
    identity?: { invocationId: string; token: string; line: string; timeoutMinutes: number }): Promise<void> {
    if ((identity && (identity.invocationId !== context.invocationId || !identity.token)) || !this.currency || context.trigger !== "manual" || context.actor !== "user" || !context.runId
      || context.runId !== status.runId || context.invocationId !== status.invocationId
      || context.commandId !== status.commandId || context.from !== status.from || status.state !== "pending-approval"
      || !isAbsolute(cwd)) throw new Error("Invalid run command admission.");
    const parsed = runStatusSchema.parse(status);
    await this.update(state => {
      if (!state.runStatuses || !state.runOperations) throw new Error(unavailableJournal);
      const pending = state.runStatuses.find(row => row.runId === parsed.runId && row.invocationId === parsed.invocationId
        && row.commandId === parsed.commandId && row.from === parsed.from && row.state === "pending-approval"
        && state.runOperations!.some(operation => operation.projectId === context.projectId && operation.operationId === context.invocationId));
      if ((state.runOperations.some(operation => operation.operationId === context.invocationId) && !pending)
        || state.active.some(entry => entry.context.invocationId === context.invocationId)
        || state.latest.some(entry => entry.invocationId === context.invocationId)
        || state.terminated?.some(entry => entry.handle.context?.invocationId === context.invocationId)) {
        throw new CommandRefused("already-running", context.commandId, "This command operation was already used.");
      }
      if (state.removals.some(matches(context.projectId, context.commandId)) || state.active.some(entry =>
        runAdmissionConflict(entry, context.projectId, context.commandId, context.runId!, cwd))) {
        throw new CommandRefused("already-running", context.commandId, "The command is already reserved.");
      }
      state.active.push({ context, cwd, runAdmission: true, ...(identity && { runIdentity: identity }), owner: process.pid, since: new Date(this.now()).toISOString(), dispatching: false, phase: "prepared" });
      if (!pending) state.runOperations.push({ projectId: context.projectId, operationId: context.invocationId });
      const index = state.runStatuses.findIndex(row => row.runId === parsed.runId);
      if (index >= 0) state.runStatuses[index] = parsed;
      else state.runStatuses.push(parsed);
      return true;
    }, lease);
  }

  async reserve(context: CommandContext, claim?: CommandClaim, lease?: FlowLease): Promise<void> {
    if (context.trigger === "uitest" && (claim?.kind !== "uitest" || claim.projectId !== context.projectId
      || claim.runId !== context.runId || claim.commandId !== context.commandId || claim.invocationId !== context.invocationId
      || context.actor !== "conductor" || context.resultPolicy !== "exit-only")) throw new Error("Invalid UI command claim.");
    await this.reserveExecution(context, claim, lease);
  }

  /** Settings admission checks the witnessed journal and canonical cwd under the namespace lock. */
  async reserveSettings(context: CommandContext, cwd: string): Promise<void> {
    if (!this.currency) return this.reserve(context);
    if (context.trigger !== "manual" || context.from !== "settings" || !isAbsolute(cwd)) throw new Error(unavailableJournal);
    try { await this.reserveExecution(context, undefined, undefined, undefined, cwd); }
    catch (error) {
      if (error instanceof CommandRefused || error instanceof WorkLockBusyError) throw error;
      throw new Error(unavailableJournal);
    }
  }

  private async reserveExecution(context: CommandContext, claim?: CommandClaim, lease?: FlowLease,
    flowLeaseAdmission?: true, cwd?: string, inline = false): Promise<void> {
    const { projectId, commandId, invocationId } = context;
    const same = matches(projectId, commandId);
    await this.update(({ active, removals, latest, runOperations, terminated, retiredRecovery }) => {
      if (retiredRecovery?.some(({ ack }) => ack.binding.context.invocationId === invocationId)
        || runOperations?.some(operation => operation.operationId === invocationId)
        || terminated?.some(entry => entry.handle.context?.invocationId === invocationId)
        || removals.some(same) || latest.some((entry) => entry.invocationId === invocationId)
        || active.some((entry) => entry.context.invocationId === invocationId || (cwd !== undefined && (!entry.cwd || entry.cwd === cwd)) || (same(entry.context)
          && (context.trigger === "manual" || (!cwd && entry.context.trigger === "manual") || entry.uncertain
            || entry.phase === "orphan" || entry.phase === "closing" || (cwd !== undefined && entry.dispatching && !entry.handle)
            || (claim && isDeepStrictEqual(claim, entry.claim)))))) {
        throw new CommandRefused("already-running", commandId, "The command is already reserved.");
      }
      active.push({ context, owner: process.pid, since: new Date(this.now()).toISOString(), dispatching: false,
        ...(context.trigger !== "manual" && { phase: "prepared" as const, claim }), flowLeaseAdmission, cwd,
        ...(inline && { inline: true as const }) });
      return true;
    }, lease);
  }

  /** A proven-unsent reservation precedes result-file preparation and the item fence. */
  async prepareFlowDispatch(context: CommandContext, claim: CommandClaim, cwd: string, lease: FlowLease,
    state: "waiting" | "fenced" = "waiting", inline = false): Promise<void> {
    this.requireFlowJournal(lease);
    if (!isAbsolute(cwd) || !((claim.kind === "engine" && (context.trigger === "block" || context.trigger === "exit"))
      || (claim.kind === "role" && context.trigger === "rolestart" && claim.runId === context.runId))) throw new Error("Invalid flow command admission.");
    const prior = (await this.executions(lease)).find(row => row.context.invocationId === context.invocationId);
    if (!prior && state === "waiting") return this.reserveExecution(context, claim, lease, true, cwd, inline);
    if (!prior?.flowLeaseAdmission || Boolean(prior.inline) !== inline || prior.cwd !== cwd || prior.phase !== "prepared" || prior.dispatching || prior.handle || prior.result
      || prior.observation || prior.uncertain || !isDeepStrictEqual(prior.context, context) || !isDeepStrictEqual(prior.claim, claim)) {
      throw new Error("Command preparation could not be verified.");
    }
    if (prior.owner !== process.pid && !recoveryOwned(prior)) {
      if (!dead(prior.owner)) throw new Error("Command dispatcher is still active.");
      await this.revise(context.invocationId, row => { row.owner = process.pid; }, lease);
    }
  }

  private recoveryKey(context: CommandContext): string {
    return JSON.stringify([this.dir, context.invocationId]);
  }

  /** Persist frozen inputs before requesting an idempotent host reservation. */
  async prepareRecovery(input: ReserveBinding, lease: FlowLease): Promise<RecoveryBinding> {
    this.requireFlowJournal(lease);
    if (!this.recovery) throw new Error(unavailableJournal);
    const binding = reserveBindingSchema.parse(input);
    const exactPrepared = (row: CommandExecution) => row.flowLeaseAdmission && row.phase === "prepared" && !row.dispatching
      && !row.handle && !row.result && !row.observation && !row.uncertain && row.cwd === binding.cwd
      && row.resultTarget === (binding.target.resultFile && resultTarget(binding.target.resultFile))
      && isDeepStrictEqual(row.context, binding.context) && isDeepStrictEqual(row.claim, binding.claim);
    await this.update(({ active }) => {
      const row = active.find(row => row.context.invocationId === binding.context.invocationId);
      if (!row || !exactPrepared(row) || (row.recoveryPreparation && !isDeepStrictEqual(row.recoveryPreparation, binding))) {
        throw new Error("Recovery preparation changed.");
      }
      if (row.recoveryPreparation) return false;
      if (row.recoveryIdentity) throw new Error("Recovery preparation is missing.");
      row.recoveryPreparation = binding;
      return true;
    }, lease);
    const reserved = await this.recovery.reserve(this.recoveryKey(binding.context), structuredClone(binding));
    const bound = recoveryBindingSchema.parse({ ...binding, generation: reserved?.generation });
    await this.update(({ active }) => {
      const row = active.find(row => row.context.invocationId === binding.context.invocationId);
      if (!row || !exactPrepared(row) || !isDeepStrictEqual(row.recoveryPreparation, binding)
        || (row.recoveryIdentity && !isDeepStrictEqual(row.recoveryIdentity, bound))) throw new Error("Recovery reservation changed.");
      if (row.recoveryIdentity) return false;
      row.recoveryIdentity = bound;
      return true;
    }, lease);
    return bound;
  }

  recoveryHandoff(context: CommandContext, claim: ReserveBinding["claim"], lease: FlowLease,
    persistFence: () => Promise<void>, authorized: () => boolean): Parameters<CommandRunner["dispatchRecoverableFlow"]>[1] | undefined {
    const capability = this.recovery;
    if (!capability) return;
    let dispatched: RecoveryBinding | undefined;
    return { claim, authorized, reserveTarget: target => this.reserveTarget(context, target, lease),
      prepare: binding => this.prepareRecovery(binding, lease),
      dispatch: async binding => {
        this.requireFlowJournal(lease);
        const exact = (row: CommandExecution) => row.phase === "prepared" && !row.dispatching
          && isDeepStrictEqual(row.context, context) && isDeepStrictEqual(row.claim, claim)
          && isDeepStrictEqual(row.recoveryIdentity, binding);
        if (!(await this.executions(lease)).some(exact)) throw new Error("Recovery dispatch binding changed.");
        await persistFence();
        await this.update(({ active }) => {
          const row = active.find(exact);
          if (!row) throw new Error("Recovery dispatch binding changed.");
          row.phase = "dispatching";
          row.dispatching = true;
          return true;
        }, lease);
        dispatched = binding;
      },
      launch: async binding => {
        this.requireFlowJournal(lease);
        if (!dispatched || !isDeepStrictEqual(dispatched, binding)) throw new Error("Recovery dispatch is not authorized.");
        dispatched = undefined;
        await capability.launch(this.recoveryKey(context), structuredClone(binding));
      },
    };
  }

  /** The caller holds work.lock from its persisted WAIT through the dispatch fence and handoff. */
  async fenceFlowDispatch(context: CommandContext, claim: CommandClaim, lease: FlowLease,
    wait: { state: "waiting"; persistFence: () => Promise<void> } | { state: "fenced" }): Promise<void> {
    if (!this.currency || !((claim.kind === "engine" && (context.trigger === "block" || context.trigger === "exit"))
      || (claim.kind === "role" && context.trigger === "rolestart" && claim.runId === context.runId))) throw new Error(unavailableJournal);
    // A restart may find PREPARED either before or after the item fence. Only an exact,
    // current PREPARED row can be resumed; DISPATCHING is never sent twice.
    const prior = (await this.executions(lease)).find((row) => row.context.invocationId === context.invocationId);
    if (!prior) {
      if (wait.state !== "waiting") throw new Error("Command preparation could not be verified.");
      await this.reserveExecution(context, claim, lease, true);
    } else {
      if (recoveryOwned(prior) || !prior.flowLeaseAdmission || prior.phase !== "prepared" || prior.dispatching || prior.handle || prior.result || (prior.resultTarget && !prior.cwd)
        || prior.observation || prior.uncertain || !isDeepStrictEqual(prior.context, context) || !isDeepStrictEqual(prior.claim, claim)) {
        throw new Error("Command preparation could not be verified.");
      }
      if (prior.owner !== process.pid) {
        if (!dead(prior.owner)) throw new Error("Command dispatcher is still active.");
        await this.revise(context.invocationId, row => { row.owner = process.pid; }, lease);
      }
    }
    if (wait.state === "waiting") await wait.persistFence();
    await this.dispatch(context, lease);
  }

  /** Lookup-only recovery: no configuration reads, dispatch, or ownership takeover. */
  async reconcileFlowReceipt(projectId: string, invocationId: string, claim: CommandClaim, lease: FlowLease): Promise<CommandHandle | null> {
    this.requireFlowJournal(lease);
    const { active } = await this.read(lease);
    const row = active.find(entry => entry.context.invocationId === invocationId);
    if (!row?.flowLeaseAdmission || !row.dispatching || row.phase !== "accepted" || row.uncertain || !row.handle
      || row.context.projectId !== projectId || !isDeepStrictEqual(row.claim, claim)
      || (claim.kind === "role" && (row.context.trigger !== "rolestart" || row.context.runId !== claim.runId))
      || !isDeepStrictEqual(row.handle.context, row.context)) return null;
    return row.handle;
  }

  async acceptFlowReceipt(context: CommandContext, handle: CommandHandle, lease: FlowLease): Promise<void> {
    this.requireFlowJournal(lease);
    if (!isDeepStrictEqual(handle.context, context)) throw new Error("Flow command receipt identity changed.");
    await this.update(({ active }) => {
      const row = active.find(entry => isDeepStrictEqual(entry.context, context));
      if (!row?.flowLeaseAdmission || recoveryOwned(row) || row.phase !== "dispatching" || !row.dispatching || row.owner !== process.pid
        || row.handle || row.result || row.uncertain) throw new Error("Flow command dispatch changed.");
      row.handle = handle;
      row.phase = "accepted";
      return true;
    }, lease);
  }

  private requireFlowJournal(lease: FlowLease): void {
    if (!this.currency || !holdsFlowLease(lease, workLockDir(this.dir))) throw new Error(unavailableJournal);
  }

  async reserveTarget(context: CommandContext, target: string, lease?: FlowLease): Promise<void> {
    await this.update(({ active }) => {
      const row = active.find(entry => isDeepStrictEqual(entry.context, context));
      if (lease && row?.flowLeaseAdmission && row.phase === "prepared" && (row.owner === process.pid || recoveryOwned(row))
        && !row.dispatching && row.resultTarget === target) return false;
      if (!row || recoveryOwned(row) || row.owner !== process.pid || row.dispatching || row.resultTarget
        || active.some(entry => entry.resultTarget === target)) {
        throw new CommandRefused("already-running", context.commandId, "The command result file is already reserved.");
      }
      row.resultTarget = target;
      return true;
    }, lease);
  }

  async ownsTarget(handle: CommandHandle, target: string): Promise<boolean> {
    return (await this.read()).active.some(row => row.resultTarget === target && isDeepStrictEqual(row.handle, handle));
  }

  async recoverPreparedRun(context: CommandContext, lease: FlowLease): Promise<boolean> {
    let removed = false;
    await this.update(state => {
      const index = state.active.findIndex(row => row.runAdmission && isDeepStrictEqual(row.context, context));
      const row = state.active[index];
      if (!row || row.phase !== "prepared" || row.dispatching || row.handle || !row.runIdentity || !dead(row.owner)
        || row.result || row.observation || row.uncertain || row.dispatchedAt) return false;
      const status = state.runStatuses?.find(entry => entry.runId === context.runId && entry.invocationId === context.invocationId);
      if (!status || status.state !== "pending-approval") return false;
      status.state = "expired";
      state.active.splice(index, 1);
      removed = true;
      return true;
    }, lease);
    return removed;
  }

  /** A PREPARED reservation is unsent; cancellation requires a live namespace lease. */
  async cancelPreparedRun(context: CommandContext, lease: FlowLease): Promise<void> {
    await this.update(state => {
      const index = state.active.findIndex(row => row.runAdmission && isDeepStrictEqual(row.context, context));
      const row = state.active[index];
      if (!row || row.phase !== "prepared" || row.dispatching || row.handle || row.owner !== process.pid
        || row.result || row.observation || row.uncertain || row.dispatchedAt) {
        throw new Error("Run command is not provably unsent.");
      }
      const status = state.runStatuses?.find(entry => entry.runId === context.runId && entry.invocationId === context.invocationId);
      if (!status || status.state !== "pending-approval") throw new Error("Run command status changed.");
      status.state = "declined";
      state.active.splice(index, 1);
      return true;
    }, lease);
  }

  /** Correct the status without releasing a dispatch that has no durable receipt. */
  async markRunReceiptMissing(context: CommandContext, lease: FlowLease, hostDetail?: string): Promise<boolean> {
    if (!this.currency) throw new Error(unavailableJournal);
    let changed = false;
    await this.update(state => {
      const row = state.active.find(entry => isDeepStrictEqual(entry.context, context));
      const status = state.runStatuses?.find(entry => entry.runId === context.runId && entry.invocationId === context.invocationId);
      if (!row?.runAdmission || row.phase !== "dispatching" || !row.dispatching || row.handle
        || status?.state !== "pending-approval") return false;
      status.state = hostDetail ? "refused" : "held";
      status.reason = hostDetail ? "host" : null;
      status.reasonDetail = hostDetail ?? null;
      changed = true;
      return true;
    }, lease);
    return changed;
  }

  /** Publish a run receipt only after its exact DISPATCHING reservation is durable. */
  async acceptRun(context: CommandContext, handle: CommandHandle, lease: FlowLease): Promise<void> {
    if (!this.currency || !isDeepStrictEqual(handle.context, context)) throw new Error("Run command receipt identity changed.");
    await this.update(state => {
      const row = state.active.find(entry => isDeepStrictEqual(entry.context, context));
      const status = state.runStatuses?.find(entry => entry.runId === context.runId && entry.invocationId === context.invocationId);
      if (!row || !row.runAdmission || row.phase !== "dispatching" || !row.dispatching || row.handle
        || (row.runIdentity && (row.runIdentity.invocationId !== context.invocationId || row.runIdentity.token !== handle.token
          || !row.runIdentity.line || !row.runIdentity.timeoutMinutes || handle.line !== row.runIdentity.line
          || handle.timeoutMinutes !== row.runIdentity.timeoutMinutes || handle.keepTerminal !== "on-fail" || handle.resultLocator))
        || (!row.runIdentity && row.owner !== process.pid)
        || !status || (status.state !== "pending-approval" && !(status.state === "held" && row.runIdentity))) {
        throw new Error("Run command dispatch changed.");
      }
      row.handle = handle;
      row.phase = "accepted";
      status.state = "running";
      status.startedAt = new Date(handle.startedAt).toISOString();
      status.terminalOpen = true;
      return true;
    }, lease);
  }

  async releaseRun(context: CommandContext, handle: CommandHandle, verify: () => Promise<boolean>, lease: FlowLease): Promise<boolean> {
    const current = (await this.executions(lease)).find(row => isDeepStrictEqual(row.context, context));
    if (!current?.runAdmission || !current.result || !current.ended || !current.runIdentity
      || ((current.result.outcome === "passed" || current.result.outcome === "timed-out" || current.result.outcome === "cancelled") && !current.terminalClosed)
      || !isDeepStrictEqual(current.handle, handle) || !await verify()) return false;
    let released = false;
    await this.update(({ active }) => {
      const index = active.findIndex(row => row.runAdmission && isDeepStrictEqual(row.context, context)
        && isDeepStrictEqual(row.handle, handle) && row.ended && row.result);
      if (index < 0) return false;
      active.splice(index, 1);
      released = true;
      return true;
    }, lease);
    return released;
  }

  async holdRunForCleanup(context: CommandContext, handle: CommandHandle, ownerMustBeDead = false): Promise<boolean> {
    let changed = false;
    await this.update(({ active }) => {
      const entry = active.find(row => row.runAdmission && isDeepStrictEqual(row.context, context) && isDeepStrictEqual(row.handle, handle));
      if (!entry || entry.phase === "closing" || (ownerMustBeDead && !dead(entry.owner))) return false;
      entry.phase = "closing";
      changed = true;
      return true;
    });
    return changed;
  }

  async markRunTerminalClosed(context: CommandContext, handle: CommandHandle): Promise<void> {
    await this.update(({ active, runStatuses }) => {
      const entry = active.find(row => row.runAdmission && isDeepStrictEqual(row.context, context) && isDeepStrictEqual(row.handle, handle));
      if (!entry?.result || entry.terminalClosed) return false;
      entry.terminalClosed = true;
      const status = runStatuses?.find(row => row.runId === context.runId && row.invocationId === context.invocationId);
      if (status) status.terminalOpen = false;
      return true;
    });
  }

  async recordRunResultEvent(context: CommandContext, lease: FlowLease): Promise<void> {
    await this.update(({ active, runStatuses }) => {
      const entry = active.find(row => row.runAdmission && isDeepStrictEqual(row.context, context));
      const status = runStatuses?.find(row => row.runId === context.runId && row.invocationId === context.invocationId);
      if (!entry?.result || !entry.started || !status) throw new Error("Run command result event does not match its reservation.");
      if (entry.ended && status.resultEvent) return false;
      entry.ended = true;
      status.resultEvent = true;
      return true;
    }, lease);
  }

  /** A slow worker is not a dead worker. Only ESRCH permits takeover; no time-based stealing. */
  async own(invocationId: string): Promise<boolean> {
    let owned = false;
    await this.update(({ active }) => {
      const row = active.find(({ context }) => context.invocationId === invocationId);
      if (!row || recoveryOwned(row)) return false;
      if (row.owner === process.pid) { owned = true; return false; }
      if (dead(row.owner)) {
        row.owner = process.pid;
        owned = true;
      }
      return owned;
    });
    return owned;
  }

  async pendingRemovals(): Promise<string[]> {
    return [...new Set((await this.read()).removals.map(({ projectId }) => projectId))];
  }

  async revise(invocationId: string, change: (entry: CommandExecution) => void, lease?: FlowLease): Promise<void> {
    await this.update(({ active }) => {
      const entry = active.find(({ context }) => context.invocationId === invocationId);
      if (!entry || recoveryOwned(entry)) throw new Error("Command reservation is not available for generic mutation.");
      change(entry);
      if (recoveryOwned(entry)) throw new Error("Recovery binding requires exact preparation.");
      return true;
    }, lease);
  }

  /** Only the durable UI owner may retire its reservation, after recording positive termination. */
  async releaseUi(claim: Extract<CommandClaim, { kind: "uitest" }>, handle?: CommandHandle): Promise<void> {
    await this.drain(claim.invocationId);
    await this.update(({ active }) => {
      const index = active.findIndex(row => row.context.invocationId === claim.invocationId);
      if (index < 0) return false;
      const row = active[index];
      if (!isDeepStrictEqual(row.claim, claim) || row.context.trigger !== "uitest" || row.uncertain
        || !isDeepStrictEqual(row.handle, handle) || (handle ? !isDeepStrictEqual(row.context, handle.context)
          : row.phase !== "prepared" || row.dispatching)) throw new Error("UI command reservation is not safe to release.");
      active.splice(index, 1);
      return true;
    });
  }

  async release(invocationId: string, lease?: FlowLease): Promise<void> {
    await this.update(({ active }) => {
      const index = active.findIndex(({ context }) => context.invocationId === invocationId);
      if (index < 0 || active[index]!.uncertain || active[index]!.runAdmission || recoveryOwned(active[index]!)) return false;
      active.splice(index, 1);
      return true;
    }, lease);
  }

  async roleCancellation(context: CommandContext, claim: Extract<CommandClaim, { kind: "role" }>, lease: FlowLease): Promise<"unknown-command" | "pre-fence-cancelled" | null> {
    this.requireFlowJournal(lease);
    const state = await this.read(lease);
    const row = state.roleCancellations?.find(entry => isDeepStrictEqual(entry.context, context) && isDeepStrictEqual(entry.claim, claim));
    return row ? row.reason ?? "unknown-command" : null;
  }

  async cancelStoppedRole(context: CommandContext, claim: Extract<CommandClaim, { kind: "role" }>, lease: FlowLease): Promise<boolean> {
    this.requireFlowJournal(lease);
    let proven = false;
    await this.update(state => {
      if (state.roleCancellations?.some(row => isDeepStrictEqual(row.context, context) && isDeepStrictEqual(row.claim, claim))) {
        proven = true;
        return false;
      }
      const index = state.active.findIndex(row => row.flowLeaseAdmission && row.phase === "prepared" && !row.dispatching
        && !row.handle && !row.result && !row.observation && !row.uncertain && isDeepStrictEqual(row.context, context)
        && isDeepStrictEqual(row.claim, claim) && (row.owner === process.pid || dead(row.owner)));
      if (!state.runOperations) return false;
      if (index < 0 && (state.active.some(row => row.context.invocationId === context.invocationId)
        || state.runOperations.some(row => row.operationId === context.invocationId)
        || state.latest.some(row => row.invocationId === context.invocationId)
        || state.terminated?.some(row => row.handle.context?.invocationId === context.invocationId))) return false;
      state.runOperations.push({ projectId: context.projectId, operationId: context.invocationId });
      (state.roleCancellations ??= []).push({ context, claim, reason: "pre-fence-cancelled" });
      if (index >= 0) state.active.splice(index, 1);
      proven = true;
      return true;
    }, lease);
    return proven;
  }

  async cancelPreparedRole(context: CommandContext, claim: Extract<CommandClaim, { kind: "role" }>, lease: FlowLease,
    reason: "unknown-command" | "pre-fence-cancelled"): Promise<void> {
    this.requireFlowJournal(lease);
    await this.update(state => {
      const index = state.active.findIndex(row => row.flowLeaseAdmission && row.owner === process.pid && row.phase === "prepared"
        && !row.dispatching && !row.handle && !row.result && !row.observation && !row.uncertain
        && isDeepStrictEqual(row.context, context) && isDeepStrictEqual(row.claim, claim));
      if (index < 0 || !state.runOperations) throw new Error("Role command preparation could not be retired.");
      state.runOperations.push({ projectId: context.projectId, operationId: context.invocationId });
      (state.roleCancellations ??= []).push({ context, claim, reason });
      state.active.splice(index, 1);
      return true;
    }, lease);
  }

  async cancelPrepared(context: CommandContext, claim?: CommandClaim): Promise<void> {
    await this.update(({ active }) => {
      const index = active.findIndex(row => !row.runAdmission && !recoveryOwned(row) && row.owner === process.pid && row.phase === "prepared"
        && !row.dispatching && !row.handle && !row.result && !row.observation && !row.uncertain
        && isDeepStrictEqual(row.context, context) && isDeepStrictEqual(row.claim, claim));
      if (index < 0) throw new Error("Command preparation no longer belongs to this launch.");
      active.splice(index, 1);
      return true;
    });
  }

  persistRoleCancellation(context: CommandContext, work: () => Promise<void>): Promise<void> {
    return this.persist(context.invocationId, work);
  }

  async dispatch(context: CommandContext, lease?: FlowLease): Promise<void> {
    await this.revise(context.invocationId, (entry) => {
      if (entry.phase !== "prepared" || entry.owner !== process.pid || !isDeepStrictEqual(entry.context, context)) {
        throw new Error("Command reservation changed.");
      }
      entry.phase = "dispatching";
      entry.dispatching = true;
    }, lease);
  }

  private async drain(id: string): Promise<void> {
    const existing = this.draining.get(id);
    if (existing) return existing;
    const queue = this.retries.get(id);
    if (!queue) return;
    const run = (async () => {
      while (queue.length) {
        await queue[0]!();
        queue.shift();
      }
      this.retries.delete(id);
    })();
    this.draining.set(id, run);
    try { await run; } finally { this.draining.delete(id); }
  }

  // A failed journal write after dispatch is never a reason to run the command again.
  private async persist(id: string, operation: () => Promise<void>): Promise<void> {
    const pending = this.retries.get(id);
    if (pending) {
      pending.push(operation);
      return;
    }
    const queue = [operation];
    this.retries.set(id, queue);
    try {
      await this.drain(id);
    } catch {
      this.log("[conductor] Command journal write pending; retrying persistence only.");
    }
  }

  async accepted(context: CommandContext, handle: CommandHandle): Promise<void> {
    await this.persist(context.invocationId, () => this.update(({ active }) => {
      const row = active.find((entry) => entry.context.invocationId === context.invocationId);
      if (!row || recoveryOwned(row) || row.phase !== "dispatching") return false;
      row.handle = handle;
      row.phase = "accepted";
      return true;
    }));
  }

  async startFailed(context: CommandContext, cancelled: boolean, uncertain = false): Promise<void> {
    const completedAt = new Date(this.now()).toISOString();
    await this.persist(context.invocationId, () => cancelled ? this.release(context.invocationId)
      : this.finish(context, { exitCode: null, timedOut: false, durationMs: 0, completedAt },
        uncertain ? "interrupted" : "error", uncertain));
  }

  async cleanup(handle: CommandHandle, terminated: boolean): Promise<void> {
    const id = handle.context!.invocationId;
    await this.persist(id, () => this.update((state) => {
      const { active } = state;
      const index = active.findIndex(({ context }) => context.invocationId === id);
      const entry = active[index];
      if (!entry?.result || entry.runAdmission || entry.uncertain || recoveryOwned(entry) || (entry.handle && !isDeepStrictEqual(entry.handle, handle))) return false;
      if (terminated) {
        if (entry.claim?.kind === "engine" && !entry.acknowledged && entry.observation) {
          (state.terminated ??= []).push({ claim: entry.claim, handle, observation: entry.observation });
        }
        active.splice(index, 1);
      } else {
        entry.phase = "closing";
        entry.handle = handle;
        entry.owner = process.pid;
      }
      return true;
    }));
  }

  /** Persist before publishing. A restarted poll must not read a changed terminal or result file. */
  async observeFinal(context: CommandContext, result: CommandResult, lease?: FlowLease): Promise<void> {
    // Pending writes may need work.lock themselves. Never drain them inside a lease.
    if (!lease) await this.drain(context.invocationId);
    await this.update(({ active }) => {
      const row = active.find((entry) => entry.context.invocationId === context.invocationId);
      if (!row || recoveryOwned(row) || row.observation || !isDeepStrictEqual(row.context, context)) return false;
      row.observation = { ...result, completedAt: result.completedAt ?? new Date(this.now()).toISOString() };
      return true;
    }, lease);
  }

  private async recoveryProof(identity: RecoveryBinding) {
    const capability = this.recovery;
    if (!capability) return { status: "unavailable" } as const;
    let evidence;
    try { evidence = await capability.attest(structuredClone(identity)); }
    catch { return { status: "transport-failure" } as const; }
    if (evidence == null) return { status: "unknown" } as const;
    const proof = recoveryEvidenceSchema.safeParse(evidence);
    if (!proof.success || proof.data.authority !== capability.authority || !isDeepStrictEqual(proof.data.identity, identity)
      || Date.parse(proof.data.startedAt) > this.now()
      || (proof.data.outcome.kind === "result" && (!matchesRecoveryResult(identity, proof.data.outcome.result)
        || (identity.target.resultFile && !proof.data.targetVerified)))) return { status: "mismatch" } as const;
    return { status: "verified", proof: proof.data } as const;
  }

  async observeRecoveryFinals(items: WorkItems, onIntegrityHold: (invocationId: string) => void): Promise<void> {
    if (!this.currency || !this.recovery) return;
    const { active, retiredRecovery } = await this.read();
    const observe = async (binding: RecoveryBinding) => {
      const invocationId = binding.context.invocationId;
      if (await this.observeRecoveryFinal(items, invocationId) === "integrity-hold") onIntegrityHold(invocationId);
    };
    for (const row of active) {
      if (row.phase === "dispatching" && row.dispatching && row.recoveryIdentity) await observe(row.recoveryIdentity);
    }
    for (const { ack } of retiredRecovery ?? []) await observe(ack.binding);
  }

  /** A final observation races the durable item commit, not the later journal retirement. */
  async observeRecoveryFinal(items: WorkItems, invocationId: string): Promise<"integrity-hold" | void> {
    if (!this.currency || !this.recovery) return;
    const state = await this.read();
    const identity = state.active.find(row => row.context.invocationId === invocationId)?.recoveryIdentity
      ?? state.retiredRecovery?.find(({ ack }) => ack.binding.context.invocationId === invocationId)?.ack.binding;
    if (!identity) return;
    const verified = await this.recoveryProof(identity);
    if (verified.status !== "verified" || verified.proof.outcome.kind !== "result") return;
    const { proof } = verified;
    const observation = verified.proof.outcome.result;
    return items.withFlowLock(async (_save, lease) => {
      if (!lease) return;
      this.requireFlowJournal(lease);
      const ack = await items.recoveryAck(identity.claim.itemId, invocationId, lease);
      let integrityHold = false;
      await this.update(({ active, retiredRecovery }) => {
        if (!(Date.parse(proof.validUntil) > this.now())) return false;
        const retired = retiredRecovery?.find(entry => isDeepStrictEqual(entry.ack.binding, identity));
        const row = active.find(entry => isDeepStrictEqual(entry.recoveryIdentity, identity));
        if (!retired && (!row?.dispatching || row.phase !== "dispatching")) return false;
        const selected = retired?.ack.outcome ?? row?.settlement?.outcome;
        // Neither the journal nor the item wins a durable mismatch. Preserve both for owner reconciliation.
        if (ack && (!selected || !isDeepStrictEqual(ack, retired?.ack ?? recoveryAckFor(identity, selected)))) {
          integrityHold = true;
          return false;
        }
        if (selected?.kind === "result" && isDeepStrictEqual(selected.result, observation)) return false;
        if (retired) return this.appendRecoveryObservation(retired.late ??= [], observation);
        if (!row) return false;
        if (ack && row.settlement) return this.appendRecoveryObservation(row.settlement.late ??= [], observation);
        if (row.settlement) return this.appendRecoveryObservation(row.settlement.contradictions ??= [], observation);
        const observations = row.recoveryObservations ??= [];
        const existing = observations.find(entry => isDeepStrictEqual(entry.result, observation));
        if (existing) {
          if (existing.validUntil >= proof.validUntil) return false;
          existing.validUntil = proof.validUntil;
          return true;
        }
        if (observations.length >= 8) return false;
        observations.push({ result: observation, validUntil: proof.validUntil });
        return true;
      }, lease);
      if (integrityHold) return "integrity-hold";
    });
  }

  private appendRecoveryObservation(observations: CommandResult[], result: z.infer<typeof observationSchema>): boolean {
    if (observations.length >= 8 || observations.some(value => isDeepStrictEqual(value, result))) return false;
    observations.push(result);
    return true;
  }

  async recoveryContradictions() {
    if (!this.currency || !this.recovery) return [];
    const state = await this.read();
    return [
      ...state.active.flatMap(row => (row.settlement?.late?.length || row.settlement?.contradictions?.length
        || (row.recoveryObservations?.length ?? 0) > 1) ? [{ context: row.context, beforeCommit: row.settlement?.contradictions
          ?? row.recoveryObservations?.map(entry => entry.result) ?? [], afterCommit: row.settlement?.late ?? [] }] : []),
      ...(state.retiredRecovery ?? []).flatMap(({ ack, late }) => late?.length
        ? [{ context: ack.binding.context, beforeCommit: [], afterCommit: late }] : []),
    ];
  }

  async retireRecovery(items: WorkItems, input: RecoveryAck, lease: FlowLease): Promise<"hold" | "retired" | "already-retired-exact"> {
    this.requireFlowJournal(lease);
    if (!this.recovery) return "hold";
    const ack = recoveryAckSchema.parse(input);
    const { binding, outcome } = ack;
    const invocationId = binding.context.invocationId;
    if (outcome.kind !== "result" || !isDeepStrictEqual(await items.recoveryAck(binding.claim.itemId, invocationId, lease), ack)) return "hold";
    let status: "hold" | "retired" | "already-retired-exact" = "hold";
    await this.update(state => {
      const index = state.active.findIndex(row => row.context.invocationId === invocationId);
      const retired = state.retiredRecovery?.find(entry => entry.ack.binding.context.invocationId === invocationId);
      if (retired) {
        if (index < 0 && isDeepStrictEqual(retired.ack, ack)) status = "already-retired-exact";
        return false;
      }
      const row = state.active[index];
      if (!row?.settlement || row.phase !== "dispatching" || !row.dispatching || row.handle
        || row.settlement.contradictions?.length || !isDeepStrictEqual(row.recoveryIdentity, binding)
        || !isDeepStrictEqual(row.settlement.outcome, outcome)) return false;
      (state.retiredRecovery ??= []).push({ ack, ...(row.settlement.late?.length && { late: row.settlement.late }) });
      state.active.splice(index, 1);
      status = "retired";
      return true;
    }, lease);
    return status;
  }

  async replayRecoveryAcks(items: WorkItems): Promise<void> {
    if (!this.currency || !this.recovery) return;
    for await (const ack of items.pendingRecoveryAcks()) {
      await items.withFlowLock(async (_save, lease) => {
        if (lease && await this.retireRecovery(items, ack, lease) !== "hold") await items.clearRecoveryAck(ack, lease);
      });
    }
  }

  /** Proof runs outside the lease. Selection, consumption and retirement serialize under one lease. */
  async settleReceiptless(items: WorkItems, invocationId: string,
    readConfigRevision: (item: RouteSnapshot["item"]) => Promise<string | null>,
    consume?: (save: FlowSave, snapshot: RouteSnapshot, ack: RecoveryAck, stillCurrent: () => Promise<boolean>) => Promise<boolean>) {
    if (!this.currency || !this.recovery) return "unavailable";
    const before = (await this.verifiedExecutions()).find(row => row.context.invocationId === invocationId);
    const identity = before?.recoveryIdentity;
    if (!before?.dispatching || before.phase !== "dispatching" || before.handle || !identity) return "ineligible";
    const { claim } = identity;
    const exactFence = async (snapshot: RouteSnapshot) => {
      const workspace = snapshot.item.flow?.workspacePath ?? snapshot.item.workspacePath;
      return matchesRecoveryFence(snapshot, identity) && !!workspace && await realpath(workspace).catch(() => null) === identity.cwd
        && await readConfigRevision(snapshot.item) === identity.target.configRevision;
    };
    const priorItem = await items.routeSnapshot(claim.itemId);
    if (!priorItem || !await exactFence(priorItem)) return "fence-changed";
    const verified = await this.recoveryProof(identity);
    if (verified.status !== "verified") return verified.status;
    const { proof } = verified;
    return items.withFlowLock(async (save, lease) => {
      if (!lease) return "unavailable";
      this.requireFlowJournal(lease);
      const currentItem = await items.routeSnapshot(claim.itemId);
      if (currentItem?.revision !== priorItem.revision || !await exactFence(currentItem)) return "fence-changed";
      const current = (await this.executions(lease)).find(row => row.context.invocationId === invocationId);
      if (!current || !isDeepStrictEqual({ ...current, recoveryObservations: undefined }, { ...before, recoveryObservations: undefined })
        || current.observation || current.result || current.settlement?.contradictions?.length) return "row-changed";
      if (!(Date.parse(proof.validUntil) > this.now())) return "expired";
      const observations = current.recoveryObservations ?? [];
      if (observations.length > 1) return "row-changed";
      const final = observations[0];
      if (final && proof.outcome.kind === "result" && !isDeepStrictEqual(final.result, proof.outcome.result)) {
        await this.update(({ active }) => {
          const row = active.find(entry => entry.context.invocationId === invocationId);
          if (!row?.recoveryObservations || proof.outcome.kind !== "result") return false;
          row.recoveryObservations.push({ result: proof.outcome.result, validUntil: proof.validUntil });
          return true;
        }, lease);
        return "row-changed";
      }
      const validUntil = final && proof.outcome.kind === "terminated" ? final.validUntil : proof.validUntil;
      if (!(Date.parse(validUntil) > this.now())) return "expired";
      const outcome = final ? { kind: "result" as const, result: final.result } : proof.outcome;
      if (outcome.kind !== "result") return "termination-only";
      if (current.settlement && !isDeepStrictEqual(current.settlement.outcome, outcome)) {
        await this.update(({ active }) => {
          const settlement = active.find(row => row.context.invocationId === invocationId)?.settlement;
          return !!settlement && this.appendRecoveryObservation(settlement.contradictions ??= [], outcome.result);
        }, lease);
        return "row-changed";
      }
      if (!current.settlement) await this.update(({ active }) => {
        const row = active.find(entry => entry.context.invocationId === invocationId);
        if (!row || !isDeepStrictEqual(row, current)) throw new Error("Recovery selection changed.");
        row.settlement = { authority: proof.authority, proofId: proof.proofId, revision: currentItem.revision, outcome };
        return true;
      }, lease);
      if (current.settlement && current.settlement.revision !== currentItem.revision) return "fence-changed";
      const ack = recoveryAckFor(identity, outcome);
      if (consume) {
        const stillCurrent = async () => await exactFence(currentItem) && Date.parse(validUntil) > this.now();
        if (await consume(save, currentItem, ack, stillCurrent) && await this.retireRecovery(items, ack, lease) !== "hold") {
          await items.clearRecoveryAck(ack, lease);
        }
      }
      return "settled";
    });
  }

  async acknowledge(ack: CommandAcknowledgment): Promise<void> {
    await this.update((state) => {
      const match = (context?: CommandContext, claim?: CommandClaim) => context?.projectId === ack.projectId
        && context.invocationId === ack.invocationId && context.commandId === ack.commandId && claim?.kind === "engine"
        && claim.itemId === ack.itemId && claim.effectId === ack.effectId && claim.visit === ack.visit;
      const index = state.terminated?.findIndex(({ handle, claim }) => match(handle.context, claim)) ?? -1;
      if (state.terminated && index >= 0) {
        state.terminated.splice(index, 1);
        if (!state.terminated.length) delete state.terminated;
        return true;
      }
      const entry = state.active.find(({ context, claim }) => match(context, claim));
      if (!entry || recoveryOwned(entry) || entry.acknowledged) return false;
      if (!entry.result || !entry.handle || !entry.observation) throw new Error("Command completion is not durable.");
      entry.acknowledged = true;
      entry.phase = "closing";
      return true;
    });
  }

  async observation(context: CommandContext, handle?: CommandHandle): Promise<CommandResult | { terminated: CommandResult } | undefined> {
    const { active, latest, terminated } = await this.read();
    const saved = terminated?.find((row) => row.handle.context?.invocationId === context.invocationId);
    if (saved) {
      if (!isDeepStrictEqual(handle, saved.handle)) throw new Error("Command receipt mismatch.");
      return { terminated: saved.observation };
    }
    const row = active.find((entry) => entry.context.invocationId === context.invocationId);
    if (row?.resultTarget && handle && (!handle.resultLocator || (row.handle && !isDeepStrictEqual(row.handle, handle)))) {
      throw new Error("Command result receipt mismatch.");
    }
    if (row) return row.observation;
    const value = latest.find((entry) => entry.invocationId === context.invocationId)?.result;
    if (!value) return undefined;
    const { exitCode, durationMs, at, outcome } = value;
    const raw = { exitCode, durationMs, completedAt: at, timedOut: outcome === "timed-out" };
    if (resultOutcome(raw) === outcome) return raw;
    return { ...raw, fileVerdict: outcome === "passed" ? "pass" : outcome === "failed" ? "fail" : "unclear" };
  }

  async onFinished(context: CommandContext, result: CommandResult): Promise<void> {
    await this.drain(context.invocationId);
    await this.finish(context, result, resultOutcome(result));
  }

  async finishRecoveredRun(context: CommandContext, handle: CommandHandle, identity: NonNullable<CommandExecution["runIdentity"]>,
    result: CommandResult, outcome: LastResult["outcome"]): Promise<boolean> {
    let recorded = false;
    await this.update(({ active, runStatuses }) => {
      const row = active.find(entry => entry.runAdmission && isDeepStrictEqual(entry.context, context)
        && isDeepStrictEqual(entry.handle, handle) && isDeepStrictEqual(entry.runIdentity, identity));
      if (!row || !dead(row.owner) || row.result || row.observation) return false;
      const at = result.completedAt ?? new Date(this.now()).toISOString();
      row.result = { outcome, ok: outcome === "passed", at, trigger: context.trigger, actor: context.actor,
        exitCode: result.exitCode, durationMs: result.durationMs, ...(context.runId && { runId: context.runId }), ...(context.from && { from: context.from }) };
      row.phase = "closing";
      const status = runStatuses?.find(entry => entry.runId === context.runId && entry.invocationId === context.invocationId);
      if (!status) throw new Error("Run command status is unavailable.");
      status.state = outcome === "error" ? "unclear" : outcome;
      status.exitCode = result.exitCode;
      status.durationMs = result.durationMs;
      recorded = true;
      return true;
    });
    return recorded;
  }

  async finish(context: CommandContext, result: CommandResult, outcome: LastResult["outcome"], uncertain = false, dispatchedAt?: string): Promise<void> {
    const { projectId, commandId, invocationId, trigger, actor, runId, from } = context;
    const at = result.completedAt ?? new Date(this.now()).toISOString();
    await this.update(({ active, latest, runStatuses }) => {
      const index = active.findIndex((entry) => entry.context.invocationId === invocationId);
      const entry = active[index];
      // A retry after cleanup (including removal and reuse) no longer owns this id.
      if (!entry || entry.result || recoveryOwned(entry)) return false;
      if (entry.observation) {
        result = entry.observation;
        outcome = resultOutcome(result);
      }
      const value: LastResult = { outcome, ok: outcome === "passed", at: result.completedAt ?? at, trigger, actor,
        exitCode: result.exitCode, durationMs: result.durationMs, ...(runId && { runId }), ...(from && { from }) };
      if (trigger === "manual" || uncertain || entry.handle || entry.observation || (entry.phase === "dispatching" && outcome !== "error")) {
        entry.result = value;
        entry.uncertain = uncertain;
        if (dispatchedAt) entry.dispatchedAt = dispatchedAt;
      } else active.splice(index, 1);
      if (entry.runAdmission) {
        entry.phase = "closing";
        const status = runStatuses?.find(row => row.invocationId === invocationId && row.runId === runId);
        if (!status) throw new Error("Run command status is unavailable.");
        status.state = outcome === "error" ? "unclear" : outcome;
        status.exitCode = value.exitCode;
        status.durationMs = value.durationMs;
      } else if (!entry.inline) {
        const prior = latest.find(matches(projectId, commandId));
        if (!prior) latest.push({ projectId, commandId, invocationId, result: value });
        else if (prior.result.at <= value.at) Object.assign(prior, { invocationId, result: value, absentSince: undefined });
      }
      return true;
    });
  }

  async recoverAutomated(deps: Recovery): Promise<void> {
    if (this.recovering) return;
    this.recovering = true;
    try {
      for (const id of this.retries.keys()) {
        try { await this.drain(id); }
        catch { deps.log("Command journal write pending; retrying persistence only."); }
      }
      for (const entry of await this.executions()) {
        // Lease-managed dispatches must be reconciled by their exact item-claim
        // transaction, not by legacy liveness or release heuristics.
        if (entry.context.trigger === "manual" || entry.context.trigger === "uitest" || entry.uncertain || entry.flowLeaseAdmission) continue;
        try { await this.reconcileExecution(entry, deps); }
        catch { deps.log("Automated command recovery pending; reservation retained."); }
      }
    } finally { this.recovering = false; }
  }

  private async reconcileExecution(entry: CommandExecution, deps: Recovery): Promise<void> {
    const { context, phase, handle, owner, observation } = entry;
    const id = context.invocationId;
    const cleanup = phase === "orphan" || phase === "closing";
    if (!(cleanup && owner === process.pid) && !dead(owner)) return;
    if (observation && !entry.result) await this.onFinished(context, observation);
    if (!cleanup) {
      const receipt = await ownership(entry, deps);
      if (receipt === "completed-role") {
        if (!handle || (!entry.result && !observation)) return;
        await this.revise(id, (row) => {
          if (row.owner !== owner || !row.result || row.uncertain || !isDeepStrictEqual(row.claim, entry.claim)
            || !isDeepStrictEqual(row.handle, handle)) throw new Error("Role command ownership changed.");
          row.owner = process.pid;
          row.phase = "closing";
        });
        await deps.runner.close(handle);
        return;
      }
      if (typeof receipt !== "string") {
        // The engine or role owns this poll. Repair publication, never observe or close it here.
        if (!handle) await this.revise(id, (row) => { row.handle = receipt; row.phase = "accepted"; });
        return;
      }
      if (receipt === "unknown" && entry.claim) {
        deps.log("Automated command receipt cannot be verified; reservation retained.");
        return;
      }
      if (phase === "prepared" && receipt === "unreceipted" && !entry.dispatching && !handle && !observation) {
        await this.release(id);
        return;
      }
      if (!handle) {
        if (!observation) await this.startFailed(context, false, true);
        deps.log("Automated command acceptance unknown; command remains blocked.");
        return;
      }
      if (receipt !== "unreceipted" || phase !== "accepted") return;
      // Only a dead dispatcher and an intact, exact unreceipted claim transfer cleanup.
      await this.revise(id, (row) => {
        if (row.owner !== owner || row.phase !== "accepted" || !isDeepStrictEqual(row.handle, handle)) {
          throw new Error("Command ownership changed.");
        }
        row.owner = process.pid;
        row.phase = "orphan";
        row.acknowledged = true;
      });
    } else if (owner !== process.pid && !await this.own(id)) return;
    if (!handle) return;
    if (!entry.result && !observation) {
      const durationMs = Math.max(0, this.now() - handle.startedAt);
      // A transport failure cannot extend the original deadline. At expiry poll handles unreadable output.
      if (!commandTimedOut(durationMs, handle.timeoutMinutes) && !await deps.runner.alive(handle)) {
        await this.finish(context, { exitCode: null, timedOut: false, durationMs }, "interrupted");
        await this.cleanup(handle, true);
        return;
      }
      if (!await deps.runner.poll(handle, false)) return;
    }
    await deps.runner.close(handle);
  }

  async withRemoval<T>(projectId: string, commandId: string, revision: string, operationId: string, save: () => Promise<T>): Promise<T> {
    liveRemovals.add(operationId);
    try {
      await this.prepareRemoval(projectId, commandId, revision, operationId);
      return await save();
    } finally { liveRemovals.delete(operationId); }
  }

  async prepareRemoval(projectId: string, commandId: string, revision: string, operationId?: string): Promise<void> {
    const same = matches(projectId, commandId);
    await this.update(({ active, removals }) => {
      if (active.some(({ context }) => same(context)) || removals.some(same)) {
        throw new CommandRefused("already-running", commandId, "The command is still outstanding.");
      }
      removals.push({ projectId, commandId, revision, ...(operationId && { operationId, owner: process.pid }) });
      return true;
    });
  }

  async settleRemoval(projectId: string, commandId: string, committed: boolean, operationId?: string): Promise<void> {
    const same = matches(projectId, commandId);
    await this.update((state) => {
      const intent = state.removals.find(same);
      if (!intent) {
        if (state.removals.some(entry => entry.projectId === projectId || (operationId && entry.operationId === operationId))) {
          throw new Error(recoveryError);
        }
        return false; // Replay after successful settlement, possibly after id reuse.
      }
      if (intent.operationId !== operationId) throw new Error(recoveryError);
      if (committed) state.latest = state.latest.filter((entry) => !same(entry));
      state.removals.splice(state.removals.indexOf(intent), 1);
      return true;
    });
  }

  /** Only after replaying settings-save under the root queue. Never release a live prepare. */
  async releaseOrphans(projectId: string, revision: string): Promise<void> {
    const pending = (await this.read()).removals.filter(entry => entry.projectId === projectId);
    if (!pending.length) return;
    await this.update(state => {
      const before = state.removals.length;
      state.removals = state.removals.filter(entry => {
        if (entry.projectId !== projectId) return true;
        if (!entry.operationId || !entry.owner || entry.revision !== revision
          || !pending.some(previous => isDeepStrictEqual(previous, entry))
          || (entry.owner === process.pid ? liveRemovals.has(entry.operationId) : !dead(entry.owner))) throw new Error(recoveryError);
        return false;
      });
      return before !== state.removals.length;
    });
  }

  /** One snapshot per list. An ordinary read is never proof a prepared removal committed. */
  async snapshot(projectId: string, ids?: readonly string[], readDecisions?: DecisionReads["read"]) {
    const state = await this.read();
    const rows = new Map<string, { last: LastResult | null; running: { since: string } | null; guarded?: true }>();
    const pending = (s: State) => s.removals.some(entry => entry.projectId === projectId);
    if (pending(state)) throw new Error(recoveryError);
    const present = ids && new Set(ids);
    const now = this.now();
    const expired = (since: string) => now - Date.parse(since) >= 30 * 86_400_000;
    let prune = false;
    const executions = readDecisions && new Map<string, string>();
    for (const entry of state.latest) {
      if (entry.projectId !== projectId) continue;
      if (present && !present.has(entry.commandId)) {
        prune ||= !entry.absentSince || expired(entry.absentSince);
        continue;
      }
      prune ||= !!present && !!entry.absentSince;
      rows.set(entry.commandId, { last: entry.result, running: null });
      if (entry.result.trigger === "block" || entry.result.trigger === "exit") executions?.set(entry.commandId, entry.invocationId);
    }
    let verdictsUnavailable = false;
    if (executions?.size && readDecisions) {
      // Only the optional history read may degrade. Journal reads and maintenance must still fail closed.
      const decisions = await readDecisions(projectId).catch(() => undefined);
      verdictsUnavailable = !decisions;
      for (const { projectId: owner, effect, answer, score, runId } of decisions ?? []) {
        if (owner !== projectId || effect.kind !== "cmdcheck" || score === null || (answer !== "yes" && answer !== "no")) continue;
        const { commandId, executionId } = effect.before;
        if (executions.get(commandId) !== executionId) continue;
        const row = rows.get(commandId)!;
        if (row.last && (row.last.runId ?? null) === runId) {
          row.last = { ...row.last, jev: { verdict: answer === "yes" ? "pass" : "fail", score } };
        }
      }
    }
    for (const { context, since, uncertain } of state.active) if (context.projectId === projectId) {
      const row = rows.get(context.commandId) ?? { last: null, running: null };
      if (uncertain) row.guarded = true;
      else row.running = { since };
      rows.set(context.commandId, row);
    }
    if (prune && present) await this.update(current => {
      if (pending(current)) throw new Error(recoveryError);
      current.latest = current.latest.filter(entry => {
        if (entry.projectId !== projectId) return true;
        if (present.has(entry.commandId)) delete entry.absentSince;
        else if (!entry.absentSince) entry.absentSince = new Date(now).toISOString();
        else if (expired(entry.absentSince)) return false;
        return true;
      });
      return true;
    });
    return { rows, ...(verdictsUnavailable && { verdictsUnavailable: true as const }) };
  }
}
