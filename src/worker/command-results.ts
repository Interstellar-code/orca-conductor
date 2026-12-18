import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { commandTimedOut, type CommandResult } from "../shared/command-block";
import { resultOutcome, type LastResult } from "../shared/command-result";
import { validateFactoryPaths, validateStateFile } from "../shared/paths";
import { writeAtomic } from "./atomic-write";
import type { CommandResultFiles } from "./command-result-file";
import { commandClaimSchema, commandContextSchema, commandHandleSchema, CommandRefused,
  type CommandClaim, type CommandContext, type CommandHandle, type CommandRunner } from "./commands";
import type { Store } from "./store";
import type { CommandAcknowledgment, WorkItems } from "./work-items";
import { acquireWorkLock } from "./work-lock";

const id = z.string().min(1);
const timestamp = z.iso.datetime();
const lastSchema = z.strictObject({
  ok: z.boolean(), outcome: z.enum(["passed", "failed", "timed-out", "unclear", "cancelled", "interrupted", "error"]),
  exitCode: z.int().nullable(), durationMs: z.number().nonnegative(), at: timestamp,
  ...commandContextSchema.pick({ trigger: true, actor: true, runId: true, from: true }).shape,
}).refine((value) => value.ok === (value.outcome === "passed"));
const observationSchema = z.strictObject({
  exitCode: z.int().nullable(), timedOut: z.boolean(), durationMs: z.number().nonnegative(), completedAt: timestamp,
  fileVerdict: z.enum(["pass", "fail", "unclear"]).optional(), summary: z.string().max(2000).optional(),
});
const activeSchema = z.strictObject({
  context: commandContextSchema, owner: z.int().positive(), since: timestamp, dispatching: z.boolean(), handle: commandHandleSchema.optional(),
  // Absent on legacy rows: their dispatching:false was never a fence.
  phase: z.enum(["prepared", "dispatching", "accepted", "orphan", "closing"]).optional(),
  claim: commandClaimSchema.optional(),
  resultTarget: id.optional(),
  // A manual call returned without a handle. The earlier dispatching fence alone is not evidence.
  dispatchedAt: timestamp.optional(),
  observation: observationSchema.optional(), acknowledged: z.boolean().optional(),
  result: lastSchema.optional(), uncertain: z.boolean().optional(), started: z.boolean().optional(), ended: z.boolean().optional(),
}).refine(({ context, handle, uncertain, result }) => (!handle || handle.context?.invocationId === context.invocationId)
  && (!uncertain || result?.outcome === "interrupted"));
export type CommandExecution = z.infer<typeof activeSchema>;
const key = { projectId: id, commandId: id };
const stateSchema = z.strictObject({
  version: z.literal(1), active: z.array(activeSchema), removals: z.array(z.strictObject({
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
  private readonly retries = new Map<string, () => Promise<void>>();
  private recovering = false;
  constructor(readonly dir: string, private readonly now = Date.now, private readonly stateRoot?: string,
    readonly files?: CommandResultFiles) {
    this.file = join(dir, "command-results.json");
  }

  private async read(): Promise<State> {
    if (!validateFactoryPaths(this.stateRoot, this.dir) || !validateStateFile(this.file)) {
      return { version: 1, active: [], latest: [], removals: [] };
    }
    const parsed = stateSchema.safeParse(JSON.parse(await readFile(this.file, "utf8")));
    if (!parsed.success) throw new Error("Command results are damaged. Launch is blocked.");
    return parsed.data;
  }

  private async update(work: (state: State) => boolean): Promise<void> {
    // Local writers take turns, but each still competes for the namespace lock with other writers.
    const run = async () => {
      const lock = await acquireWorkLock(this.dir, { stateRoot: this.stateRoot });
      try {
        const state = await this.read();
        if (work(state)) await writeAtomic(this.file, JSON.stringify(stateSchema.parse(state)), undefined, true);
      } finally { await lock.release(); }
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

  async executions(): Promise<CommandExecution[]> {
    return (await this.read()).active;
  }

  async reserve(context: CommandContext, claim?: CommandClaim): Promise<void> {
    const { projectId, commandId, invocationId } = context;
    const same = matches(projectId, commandId);
    await this.update(({ active, removals, latest }) => {
      if (removals.some(same) || latest.some((entry) => entry.invocationId === invocationId)
        || active.some((entry) => entry.context.invocationId === invocationId || (same(entry.context)
          && (context.trigger === "manual" || entry.context.trigger === "manual" || entry.uncertain
            || entry.phase === "orphan" || entry.phase === "closing" || (claim && isDeepStrictEqual(claim, entry.claim)))))) {
        throw new CommandRefused("already-running", commandId, "The command is already reserved.");
      }
      active.push({ context, owner: process.pid, since: new Date(this.now()).toISOString(), dispatching: false,
        ...(context.trigger !== "manual" && { phase: "prepared" as const, claim }) });
      return true;
    });
  }

  async reserveTarget(context: CommandContext, target: string): Promise<void> {
    await this.update(({ active }) => {
      const row = active.find(entry => isDeepStrictEqual(entry.context, context));
      if (!row || row.owner !== process.pid || row.dispatching || row.resultTarget
        || active.some(entry => entry.resultTarget === target)) {
        throw new CommandRefused("already-running", context.commandId, "The command result file is already reserved.");
      }
      row.resultTarget = target;
      return true;
    });
  }

  async ownsTarget(handle: CommandHandle, target: string): Promise<boolean> {
    return (await this.read()).active.some(row => row.resultTarget === target && isDeepStrictEqual(row.handle, handle));
  }

  /** A slow worker is not a dead worker. Only ESRCH permits takeover; no time-based stealing. */
  async own(invocationId: string): Promise<boolean> {
    let owned = false;
    await this.update(({ active }) => {
      const row = active.find(({ context }) => context.invocationId === invocationId);
      if (!row) return false;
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

  async revise(invocationId: string, change: (entry: CommandExecution) => void): Promise<void> {
    await this.update(({ active }) => {
      const entry = active.find(({ context }) => context.invocationId === invocationId);
      if (!entry) throw new Error("Command reservation is no longer active.");
      change(entry);
      return true;
    });
  }

  async release(invocationId: string): Promise<void> {
    await this.update(({ active }) => {
      const index = active.findIndex(({ context }) => context.invocationId === invocationId);
      if (index < 0 || active[index]!.uncertain) return false;
      active.splice(index, 1);
      return true;
    });
  }

  async cancelPrepared(context: CommandContext, claim?: CommandClaim): Promise<void> {
    await this.update(({ active }) => {
      const index = active.findIndex(row => row.owner === process.pid && row.phase === "prepared"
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

  async dispatch(context: CommandContext): Promise<void> {
    await this.revise(context.invocationId, (entry) => {
      if (entry.phase !== "prepared" || entry.owner !== process.pid) throw new Error("Command reservation changed.");
      entry.phase = "dispatching";
      entry.dispatching = true;
    });
  }

  // A failed journal write after dispatch is never a reason to run the command again.
  private async persist(id: string, operation: () => Promise<void>): Promise<void> {
    try {
      await operation();
      this.retries.delete(id);
    } catch {
      this.retries.set(id, operation);
      console.warn("[conductor] Command journal write pending; retrying persistence only.");
    }
  }

  async accepted(context: CommandContext, handle: CommandHandle): Promise<void> {
    await this.persist(context.invocationId, () => this.update(({ active }) => {
      const row = active.find((entry) => entry.context.invocationId === context.invocationId);
      if (!row || row.phase !== "dispatching") return false;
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
      if (!entry?.result || entry.uncertain || (entry.handle && !isDeepStrictEqual(entry.handle, handle))) return false;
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
  async observeFinal(context: CommandContext, result: CommandResult): Promise<void> {
    await this.update(({ active }) => {
      const row = active.find((entry) => entry.context.invocationId === context.invocationId);
      if (!row || row.observation) return false;
      row.observation = { ...result, completedAt: result.completedAt ?? new Date(this.now()).toISOString() };
      return true;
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
      if (!entry || entry.acknowledged) return false;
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
    await this.finish(context, result, resultOutcome(result));
  }

  async finish(context: CommandContext, result: CommandResult, outcome: LastResult["outcome"], uncertain = false, dispatchedAt?: string): Promise<void> {
    const { projectId, commandId, invocationId, trigger, actor, runId, from } = context;
    const at = result.completedAt ?? new Date(this.now()).toISOString();
    await this.update(({ active, latest }) => {
      const index = active.findIndex((entry) => entry.context.invocationId === invocationId);
      const entry = active[index];
      // A retry after cleanup (including removal and reuse) no longer owns this id.
      if (!entry || entry.result) return false;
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
      const prior = latest.find(matches(projectId, commandId));
      if (!prior) latest.push({ projectId, commandId, invocationId, result: value });
      else if (prior.result.at <= value.at) Object.assign(prior, { invocationId, result: value, absentSince: undefined });
      return true;
    });
  }

  async recoverAutomated(deps: Recovery): Promise<void> {
    if (this.recovering) return;
    this.recovering = true;
    try {
      for (const [id, operation] of this.retries) await this.persist(id, operation);
      for (const entry of await this.executions()) {
        if (entry.context.trigger === "manual" || entry.uncertain) continue;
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
  async snapshot(projectId: string, ids?: readonly string[]) {
    const state = await this.read();
    const rows = new Map<string, { last: LastResult | null; running: { since: string } | null; guarded?: true }>();
    const pending = (s: State) => s.removals.some(entry => entry.projectId === projectId);
    if (pending(state)) throw new Error(recoveryError);
    const present = ids && new Set(ids);
    const now = this.now();
    const expired = (since: string) => now - Date.parse(since) >= 30 * 86_400_000;
    let prune = false;
    for (const entry of state.latest) {
      if (entry.projectId !== projectId) continue;
      if (present && !present.has(entry.commandId)) {
        prune ||= !entry.absentSince || expired(entry.absentSince);
        continue;
      }
      prune ||= !!present && !!entry.absentSince;
      rows.set(entry.commandId, { last: entry.result, running: null });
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
    return rows;
  }
}
