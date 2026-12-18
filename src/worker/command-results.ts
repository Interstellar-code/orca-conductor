import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { CommandResult } from "../shared/command-block";
import { resultOutcome, type LastResult } from "../shared/command-result";
import { validateFactoryPaths, validateStateFile } from "../shared/paths";
import { writeAtomic } from "./atomic-write";
import { commandContextSchema, commandHandleSchema, CommandRefused, type CommandContext } from "./commands";
import { acquireWorkLock } from "./work-lock";

const id = z.string().min(1);
const timestamp = z.iso.datetime();
const lastSchema = z.strictObject({
  ok: z.boolean(), outcome: z.enum(["passed", "failed", "timed-out", "unclear", "cancelled", "interrupted", "error"]),
  exitCode: z.int().nullable(), durationMs: z.number().nonnegative(), at: timestamp,
  ...commandContextSchema.pick({ trigger: true, actor: true, runId: true, from: true }).shape,
}).refine((value) => value.ok === (value.outcome === "passed"));
const activeSchema = z.strictObject({
  context: commandContextSchema, owner: z.int().positive(), since: timestamp, dispatching: z.boolean(), handle: commandHandleSchema.optional(),
  observation: z.strictObject({
    exitCode: z.int().nullable(), timedOut: z.boolean(), durationMs: z.number().nonnegative(), completedAt: timestamp,
    fileVerdict: z.enum(["pass", "fail", "unclear"]).optional(), summary: z.string().max(2000).optional(),
  }).optional(),
  result: lastSchema.optional(), uncertain: z.boolean().optional(), started: z.boolean().optional(), ended: z.boolean().optional(),
}).refine(({ context, handle, uncertain, result }) => (!handle || handle.context?.invocationId === context.invocationId)
  && (!uncertain || result?.outcome === "interrupted"));
export type CommandExecution = z.infer<typeof activeSchema>;
const key = { projectId: id, commandId: id };
const stateSchema = z.strictObject({
  version: z.literal(1), active: z.array(activeSchema), removals: z.array(z.strictObject({ ...key, revision: id })),
  latest: z.array(z.strictObject({ ...key, invocationId: id, result: lastSchema, absentSince: timestamp.optional() })),
});
type State = z.infer<typeof stateSchema>;
const matches = (projectId: string, commandId: string) => (entry: { projectId: string; commandId: string }) =>
  entry.projectId === projectId && entry.commandId === commandId;

/** One atomic replacement commits both the observation and the guard that still owns cleanup. */
export class CommandResults {
  private readonly file: string;
  constructor(readonly dir: string, private readonly now = Date.now, private readonly stateRoot?: string) {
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
    const lock = await acquireWorkLock(this.dir, { stateRoot: this.stateRoot });
    try {
      const state = await this.read();
      if (work(state)) await writeAtomic(this.file, JSON.stringify(stateSchema.parse(state)), undefined, true);
    } finally { await lock.release(); }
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

  async reserve(context: CommandContext): Promise<void> {
    const { projectId, commandId, invocationId } = context;
    const same = matches(projectId, commandId);
    await this.update(({ active, removals, latest }) => {
      if (removals.some(same) || latest.some((entry) => entry.invocationId === invocationId)
        || active.some((entry) => entry.context.invocationId === invocationId || (same(entry.context)
          && (context.trigger === "manual" || entry.context.trigger === "manual")))) {
        throw new CommandRefused("already-running", commandId, "The command is already reserved.");
      }
      active.push({ context, owner: process.pid, since: new Date(this.now()).toISOString(), dispatching: false });
      return true;
    });
  }

  /** A slow worker is not a dead worker. Only ESRCH permits takeover; no time-based stealing. */
  async own(invocationId: string): Promise<boolean> {
    let owned = false;
    await this.update(({ active }) => {
      const row = active.find(({ context }) => context.invocationId === invocationId);
      if (!row) return false;
      if (row.owner === process.pid) { owned = true; return false; }
      try { process.kill(row.owner, 0); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") {
          row.owner = process.pid;
          owned = true;
        }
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

  async startFailed(context: CommandContext, cancelled: boolean): Promise<void> {
    if (cancelled) return this.release(context.invocationId);
    await this.finish(context, { exitCode: null, timedOut: false, durationMs: 0 }, "error");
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

  async observation(context: CommandContext): Promise<CommandResult | undefined> {
    const { active, latest } = await this.read();
    const row = active.find((entry) => entry.context.invocationId === context.invocationId);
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

  async finish(context: CommandContext, result: CommandResult, outcome: LastResult["outcome"], uncertain = false): Promise<void> {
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
      if (trigger === "manual") {
        entry.result = value;
        entry.uncertain = uncertain;
      } else active.splice(index, 1);
      const prior = latest.find(matches(projectId, commandId));
      if (!prior) latest.push({ projectId, commandId, invocationId, result: value });
      else if (prior.result.at <= value.at) Object.assign(prior, { invocationId, result: value, absentSince: undefined });
      return true;
    });
  }

  async prepareRemoval(projectId: string, commandId: string, revision: string): Promise<void> {
    const same = matches(projectId, commandId);
    await this.update(({ active, removals }) => {
      if (active.some(({ context }) => same(context)) || removals.some(same)) {
        throw new CommandRefused("already-running", commandId, "The command is still outstanding.");
      }
      removals.push({ projectId, commandId, revision });
      return true;
    });
  }

  async settleRemoval(projectId: string, commandId: string, committed: boolean): Promise<void> {
    const same = matches(projectId, commandId);
    await this.update((state) => {
      if (!state.removals.some(same)) return false;
      if (committed) state.latest = state.latest.filter((entry) => !same(entry));
      state.removals = state.removals.filter((entry) => !same(entry));
      return true;
    });
  }

  /** Called only for a successfully parsed settings snapshot under project serialization. */
  async reconcile(projectId: string, ids: readonly string[], revision: string): Promise<void> {
    const present = new Set(ids);
    const now = this.now();
    await this.update((state) => {
      const pending = state.removals.filter((entry) => entry.projectId === projectId);
      let changed = pending.length > 0;
      state.removals = state.removals.filter((entry) => entry.projectId !== projectId);
      state.latest = state.latest.filter((entry) => {
        if (entry.projectId !== projectId) return true;
        if (present.has(entry.commandId)) {
          if (entry.absentSince) { delete entry.absentSince; changed = true; }
          return true;
        }
        if (pending.some((intent) => intent.commandId === entry.commandId && intent.revision !== revision)) return false;
        if (!entry.absentSince) { entry.absentSince = new Date(now).toISOString(); changed = true; }
        if (now - Date.parse(entry.absentSince) < 30 * 86_400_000) return true;
        changed = true;
        return false;
      });
      return changed;
    });
  }
}
