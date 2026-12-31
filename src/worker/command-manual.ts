import type { LastResult } from "../shared/command-result";
import type { FactoryCommand } from "../shared/factory-settings";
import { CommandLaunchRejected } from "./adapter";
import type { CommandExecution, CommandResults } from "./command-results";
import { CommandRefused, type CommandContext, type CommandRunner } from "./commands";
import type { FactoryWriter } from "./factory-writer";

interface Snapshot {
  projectId: string;
  requestId: string;
  command: FactoryCommand;
  cwd: string;
  resultPath: string | null;
  beforeLaunch: (verifyTarget?: () => Promise<void>) => Promise<boolean>;
}

type Status = { state: "running" } | { state: "finished"; result: LastResult; reason?: string; summary?: string };
const inFlight = new Set<string>();

function requestStatus({ context, handle, observation, result, uncertain }: CommandExecution): Status {
  if (!result) return { state: "running" };
  const display = context.trigger === "manual" && context.from === "settings" && context.resultPolicy === "configured"
    && handle?.resultLocator && ((result.outcome === "passed" && observation?.fileVerdict === "pass")
      || (result.outcome === "failed" && observation?.fileVerdict === "fail"));
  return { state: "finished", result,
    ...(display && observation.summary && { summary: observation.summary }),
    ...(uncertain && { reason: "Launch outcome unknown. The command may still be running." }) };
}

/** No owner token or project path is needed after dispatch. Only the worker holds this port. */
export class ManualCommands {
  private readonly completed = new Map<string, Status>();
  private readonly known = new Set<string>();
  private readonly retry = new Map<string, () => Promise<void>>();
  private timer?: NodeJS.Timeout;
  private stopped = false;
  private readonly pending = new Set<Promise<unknown>>();

  constructor(private readonly results: CommandResults, private readonly runner: CommandRunner,
    private readonly writer: Pick<FactoryWriter, "recordOnce">, private readonly changed: () => void,
    private readonly now = Date.now, private readonly log = console.warn) {}

  private track<T>(task: Promise<T>): Promise<T> {
    this.pending.add(task);
    return task.finally(() => { this.pending.delete(task); });
  }

  async status(requestId: string): Promise<Status | null> {
    const known = this.completed.get(requestId);
    if (known) return known;
    const entry = (await this.results.executions()).find(({ context }) => context.invocationId === requestId);
    if (!entry || entry.context.from !== "settings") return null;
    return requestStatus(entry);
  }

  runCommandManual(snapshot: Snapshot): Promise<{ invocationId: string }> {
    return this.track(this.launch(snapshot));
  }

  private async launch(snapshot: Snapshot): Promise<{ invocationId: string }> {
    const { requestId: invocationId, projectId, cwd, command } = snapshot;
    const context: CommandContext = { projectId, invocationId, commandId: command.id, trigger: "manual",
      actor: "user", from: "settings", resultPolicy: "configured" };
    if (this.stopped || inFlight.has(invocationId) || this.completed.has(invocationId)) {
      throw new CommandRefused("already-running", command.id, "Command request is no longer available.");
    }
    inFlight.add(invocationId);
    try {
      await this.results.reserveSettings(context, cwd);
      let dispatchedAt: string | undefined;
      try {
        const handle = await this.runner.start({ path: cwd, projectRoot: cwd, commandId: command.id, checked: command, context,
          resultPath: snapshot.resultPath,
          beforeLaunch: async verifyTarget => {
            await this.results.revise(invocationId, (entry) => { entry.dispatching = true; });
            return !this.stopped && await snapshot.beforeLaunch(verifyTarget) && !this.stopped;
          },
          onDispatch: () => { dispatchedAt = new Date(this.now()).toISOString(); } });
        this.known.add(invocationId);
        await this.persist(invocationId, () => this.results.revise(invocationId, (entry) => { entry.handle = handle; }));
      } catch (error) {
        if (!dispatchedAt) {
          await this.persist(invocationId, () => this.results.release(invocationId));
          throw error;
        }
        const rejected = error instanceof CommandLaunchRejected;
        await this.persist(invocationId, async () => {
          await this.results.finish(context, { exitCode: null, timedOut: false, durationMs: 0 },
            rejected ? "error" : "interrupted", !rejected, rejected ? undefined : dispatchedAt);
          const status = await this.status(invocationId);
          if (status?.state === "finished") this.completed.set(invocationId, { ...status,
            reason: rejected ? error.message : "Launch outcome unknown. The command may still be running." });
        });
      }
      this.changed();
      return { invocationId };
    } finally {
      inFlight.delete(invocationId);
      this.schedule();
    }
  }

  // Once the host has been invoked a write failure must never send us back through start().
  private async persist(id: string, operation: () => Promise<void>): Promise<void> {
    this.retry.set(id, operation);
    try {
      await operation();
      this.retry.delete(id);
    } catch { this.log("Command journal write failed; retrying persistence only."); }
  }

  private async event(entry: CommandExecution, at: string, result?: LastResult): Promise<void> {
    const { context: { projectId, invocationId, commandId } } = entry;
    const action = !result ? "started" : result.outcome === "timed-out" ? "timed-out" : "finished";
    await this.writer.recordOnce(`command:${invocationId}:${result ? "end" : "start"}`, {
      kind: "command", actor: "user", projectId, action, text: `Manual command ${result?.outcome ?? "started"}`,
      data: { trigger: "manual", commandId, from: "settings", invocationId,
        ...(result && { outcome: result.outcome, exitCode: result.exitCode, durationMs: result.durationMs }) },
    }, at);
  }

  private async resume(entry: CommandExecution, restarting: boolean): Promise<void> {
    const { context, handle } = entry;
    const id = context.invocationId;
    if (!entry.dispatching) return this.results.release(id);
    if (!entry.result && !handle) {
      await this.results.finish(context, { exitCode: null, timedOut: false, durationMs: 0 }, "interrupted", true);
    }
    let startPending = !entry.started && (handle ? new Date(handle.startedAt).toISOString() : entry.dispatchedAt);
    if (startPending) {
      try {
        await this.event(entry, startPending);
        await this.results.revise(id, (current) => { current.started = true; });
        startPending = false;
      } catch {
        // An unavailable event log must not prevent a deadline check or terminal cleanup.
        this.log("Command start event pending; retrying.");
      }
    }
    if (handle && !entry.result) {
      if (entry.observation) {
        await this.results.onFinished(context, entry.observation);
      } else if (restarting && !await this.runner.alive(handle)) {
        await this.results.finish(context, { exitCode: null, timedOut: false, durationMs: Math.max(0, this.now() - handle.startedAt) }, "interrupted");
      } else {
        const result = await this.runner.poll(handle, false);
        if (!result) return;
        await this.results.onFinished(context, result);
      }
    }
    const final = (await this.results.executions()).find((row) => row.context.invocationId === id);
    if (!final?.result) return;
    if (!this.completed.has(id)) this.completed.set(id, requestStatus(final));
    if (handle) await this.runner.tryClose(handle);
    if (startPending) return;
    if (!final.ended) {
      await this.event(final, final.result.at, final.result);
      await this.results.revise(id, (current) => { current.ended = true; });
      this.changed();
    }
    if (final.uncertain || (handle && await this.runner.alive(handle))) return;
    await this.results.release(id);
    this.known.delete(id);
    this.changed();
  }

  private schedule(): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.recover().catch(() => {
        this.log("Command recovery unavailable; retrying.");
        this.schedule();
      });
    }, 1000);
    this.timer.unref();
  }

  /** Reconcile before registering any command handlers. Never replay a launch. */
  recover(): Promise<void> {
    return this.track(this.recoverOnce());
  }

  private async recoverOnce(): Promise<void> {
    for (const [id, operation] of this.retry) if (!inFlight.has(id)) await this.persist(id, operation);
    const active = (await this.results.executions()).filter(({ context, ended, uncertain }) =>
      context.trigger === "manual" && context.from === "settings" && !(ended && uncertain));
    for (const entry of active) {
      const id = entry.context.invocationId;
      if (this.stopped || inFlight.has(id) || this.retry.has(id)) continue;
      inFlight.add(id);
      try {
        if (!await this.results.own(id)) continue;
        const restarting = !this.known.has(id);
        if (entry.handle) this.known.add(id);
        await this.resume(entry, restarting);
      } catch { this.log("Command recovery pending; retrying without relaunch."); }
      finally { inFlight.delete(id); }
    }
    if (active.length || this.retry.size) this.schedule();
  }

  /** Waits for operations already in progress; stops nothing and never starts new work. */
  async drain(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }

  /** A host stop receipt, not a missing screen or a panel close, establishes cancellation. */
  confirmedStop(id: string): Promise<void> {
    return this.track(this.recordCancellation(id));
  }

  private async recordCancellation(id: string): Promise<void> {
    const entry = (await this.results.executions()).find(({ context }) => context.invocationId === id);
    if (!entry || entry.context.from !== "settings" || !entry.handle || await this.runner.alive(entry.handle)) return;
    await this.results.finish(entry.context, { exitCode: null, timedOut: false,
      durationMs: Math.max(0, this.now() - entry.handle.startedAt) }, "cancelled");
    this.schedule();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}
