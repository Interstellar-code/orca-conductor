import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { z } from "zod";
import { commandTimedOut, commandVerdict, parseMarker, wrapLine, type CommandResult } from "../shared/command-block";
import { resolveCommand, type FactoryCommand } from "../shared/factory-settings";
import { CommandLaunchRejected, type OrcaAdapter } from "./adapter";
import { resultTarget, type CommandResultFiles } from "./command-result-file";
import { readFactorySettings, type FactorySettingsErrorCode } from "./factory-settings";
import { WorkLockBusyError } from "./work-lock";

export class CommandStartDeferred extends Error {
  constructor(private cancelPrepared?: () => Promise<void>, private readonly persistRole?: (work: () => Promise<void>) => Promise<void>) {
    super("Command preparation is busy.");
  }

  /** Retry only these writes, never dispatch. Each needs its own turn under work.lock. */
  async cancel(clearIntent: () => Promise<void>): Promise<void> {
    if (this.cancelPrepared) {
      await this.cancelPrepared();
      this.cancelPrepared = undefined;
    }
    await clearIntent();
  }

  async cancelRole(restore: () => Promise<void>): Promise<void> {
    // Stop suppresses role evaluation; the journal's recovery tick still drains these writes.
    if (this.persistRole) await this.persistRole(() => this.cancel(restore));
    else await this.cancel(restore);
  }
}

export class CommandRefused extends Error {
  constructor(readonly code: "unknown-command" | "launch-cancelled" | "already-running" | "file-unavailable" | FactorySettingsErrorCode, readonly commandId: string, message: string) {
    super(message);
  }
}

type CommandAdapter = Pick<OrcaAdapter, "runInTerminal" | "readTerminal" | "terminalAlive" | "closeTerminal">;

const id = z.string().min(1);
export const commandContextSchema = z.strictObject({
  invocationId: id, projectId: id, commandId: id,
  trigger: z.enum(["block", "exit", "rolestart", "manual", "uitest"]), actor: z.enum(["user", "conductor"]),
  runId: id.optional(), from: z.enum(["settings", "runs", "report"]).optional(),
  resultPolicy: z.enum(["configured", "exit-only"]),
});
export type CommandContext = z.infer<typeof commandContextSchema>;

/** A serializable receipt: the engine may poll the same terminal after restarting. */
export const commandHandleSchema = z.strictObject({
  terminalId: id, token: id, line: id, startedAt: z.int().nonnegative(), timeoutMinutes: z.int().positive(),
  context: commandContextSchema.optional(), keepTerminal: z.literal("on-fail").optional(),
  resultLocator: z.strictObject({ base: id, segments: z.array(id), dev: id, ino: id, baseDev: id, baseIno: id }).optional(),
});
export type CommandHandle = z.infer<typeof commandHandleSchema>;

export const commandClaimSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("engine"), itemId: id, effectId: id, visit: id }),
  z.strictObject({ kind: z.literal("role"), runId: id, role: id, tries: z.int().positive(), at: id }),
]);
export type CommandClaim = z.infer<typeof commandClaimSchema>;

type CommandInput = { path: string; projectRoot: string; beforeLaunch?: (verifyTarget?: () => Promise<void>) => Promise<boolean>; keepTerminal?: "on-fail" } & (
  { commandId: string; workstream?: string; oneOff?: never; context?: CommandContext; checked?: FactoryCommand; claim?: CommandClaim;
    resultPath?: string | null; onDispatch?: () => void }
  | { oneOff: string; commandId?: never; context?: never; checked?: never }
);

interface Hooks {
  files?: CommandResultFiles;
  reserve?(context: CommandContext, claim?: CommandClaim): Promise<void>;
  cancelPrepared?(context: CommandContext, claim?: CommandClaim): Promise<void>;
  persistRoleCancellation?(context: CommandContext, work: () => Promise<void>): Promise<void>;
  reserveTarget?(context: CommandContext, target: string): Promise<void>;
  ownsTarget?(handle: CommandHandle, target: string): Promise<boolean>;
  dispatch?(context: CommandContext): Promise<void>;
  accepted?(context: CommandContext, handle: CommandHandle): Promise<void>;
  startFailed?(context: CommandContext, cancelled: boolean, uncertain: boolean): Promise<void>;
  cleanup?(handle: CommandHandle, terminated: boolean): Promise<void>;
  observation?(context: CommandContext, handle: CommandHandle): Promise<CommandResult | { terminated: CommandResult } | undefined>;
  observeFinal?(context: CommandContext, result: CommandResult): Promise<void>;
  onFinished?(context: CommandContext, result: CommandResult): Promise<void>;
}

export class CommandRunner {
  private readonly pending = new Map<string, CommandResult>();
  private readonly completed = new WeakMap<CommandHandle, CommandResult>();

  constructor(private readonly adapter: CommandAdapter, private readonly now: () => number = Date.now,
    private readonly hooks: Hooks = {}, readonly roleProject?: (path: string, root: string) => Promise<string>,
    private readonly files = hooks.files) {}

  async start(input: CommandInput): Promise<CommandHandle> {
    const { context, commandId } = input;
    if (context && context.commandId !== commandId) throw new Error("Command identity mismatch.");
    const automated = context && context.trigger !== "manual" ? context : undefined;
    if (automated && input.commandId !== undefined) {
      try {
        await this.hooks.reserve?.(automated, input.claim);
      } catch (error) {
        if (error instanceof WorkLockBusyError) throw new CommandStartDeferred(undefined,
          this.hooks.persistRoleCancellation?.bind(this.hooks, automated));
        throw error;
      }
    }
    let invoked = false;
    let handle: CommandHandle;
    try {
      handle = await this.launch(input, () => { invoked = true; });
    } catch (error) {
      if (automated) {
        if (!invoked && error instanceof CommandStartDeferred) throw error;
        const cancelled = !invoked && error instanceof CommandRefused && error.code === "launch-cancelled";
        const uncertain = invoked && !(error instanceof CommandLaunchRejected);
        await this.hooks.startFailed?.(automated, cancelled, uncertain);
        if (uncertain) throw new Error("Command launch outcome unknown; the terminal may still be running.");
      }
      throw error;
    }
    if (automated) await this.hooks.accepted?.(automated, handle);
    return handle;
  }

  private async launch(input: CommandInput, invoking: () => void): Promise<CommandHandle> {
    const { path, projectRoot, commandId, context, keepTerminal } = input;
    let line: string;
    let title: string;
    let timeoutMinutes: number;
    let resultLocator: CommandHandle["resultLocator"];
    const preparationFailed = (error: unknown): never => {
      if (error instanceof WorkLockBusyError && context && context.trigger !== "manual"
        && input.commandId !== undefined && this.hooks.cancelPrepared) {
        throw new CommandStartDeferred(this.hooks.cancelPrepared.bind(this.hooks, context, input.claim),
          this.hooks.persistRoleCancellation?.bind(this.hooks, context));
      }
      throw error;
    };
    if (commandId === undefined) {
      line = input.oneOff;
      title = "Conductor command";
      timeoutMinutes = 10;
    } else {
      let command = input.checked;
      if (command && (context?.trigger !== "manual" || command.id !== commandId)) throw new Error("Invalid checked command.");
      if (!command) {
        const config = await readFactorySettings(projectRoot);
        if (!config.ok) throw new CommandRefused(config.error.code, commandId, config.error.message);
        command = resolveCommand(config.settings.commands, commandId, input.workstream ?? "");
      }
      if (!command) throw new CommandRefused("unknown-command", commandId, "Command is not defined for this workstream.");
      if (command.resultFile && context?.resultPolicy !== "exit-only") {
        if (!context || !this.files || !this.hooks.reserveTarget || !this.hooks.ownsTarget) {
          throw new CommandRefused("file-unavailable", commandId, "Command result files are unavailable.");
        }
        try {
          resultLocator = await this.files.prepare(context, path, input.resultPath,
            target => this.hooks.reserveTarget!(context, target).catch(preparationFailed));
        } catch (error) {
          if (error instanceof CommandRefused || error instanceof CommandStartDeferred) throw error;
          throw new CommandRefused("file-unavailable", commandId, "The command result file could not be prepared safely.");
        }
      }
      ({ line, name: title, timeoutMinutes } = command);
    }
    const token = randomUUID();
    const wrapped = wrapLine(line, token, resultLocator && join(resultLocator.base, ...resultLocator.segments, "result.json"));
    if (context && context.trigger !== "manual") await this.hooks.dispatch?.(context).catch(preparationFailed);
    const verify = context && resultLocator ? () => this.files!.verify(context, resultLocator) : undefined;
    let checked = false;
    if (input.beforeLaunch && !await input.beforeLaunch(verify ? async () => { await verify(); checked = true; } : undefined)) {
      throw new CommandRefused("launch-cancelled", commandId ?? "", "Command launch cancelled.");
    }
    if (verify && !checked) await verify();
    const startedAt = this.now();
    if (input.commandId !== undefined) input.onDispatch?.();
    invoking();
    const terminalId = await this.adapter.runInTerminal(path, wrapped, title);
    return { terminalId, token, line, startedAt, timeoutMinutes, ...(context && { context }), ...(keepTerminal && { keepTerminal }),
      ...(resultLocator && { resultLocator }) };
  }

  /** A null result means the command is still running. No timer is created here. */
  async poll(handle: CommandHandle, close = true): Promise<CommandResult | null> {
    const { context } = handle;
    const known = this.completed.get(handle);
    if (known) return known;
    const saved = context && (this.pending.get(context.invocationId) ?? await this.hooks.observation?.(context, handle));
    if (saved && "terminated" in saved) return saved.terminated;
    const result = saved ?? await this.observe(handle);
    if (!result) return null;
    if (context && this.hooks.onFinished) {
      result.completedAt ??= new Date(handle.startedAt + result.durationMs).toISOString();
      this.pending.set(context.invocationId, result);
      await this.hooks.observeFinal?.(context, result);
      await this.hooks.onFinished(context, result);
      this.pending.delete(context.invocationId);
      this.completed.set(handle, result);
    }
    if (close && (handle.keepTerminal !== "on-fail" || result.timedOut || commandVerdict(result) === "pass")) await this.close(handle);
    return result;
  }

  private async observe(handle: CommandHandle): Promise<CommandResult | null> {
    const { terminalId, token, startedAt, timeoutMinutes } = handle;
    let result: CommandResult;
    try {
      const lines = await this.adapter.readTerminal(terminalId, undefined, true).catch(async (error: unknown) => {
        if (await this.adapter.terminalAlive(terminalId)) throw error;
        return null;
      });
      // Orca returns screen lines, not byte chunks. The wrapper prints the complete marker on its own line.
      const exitCode = lines?.length ? parseMarker(`${lines.join("\n")}\n`, token) : null;
      const alive = lines !== null && (exitCode !== null || await this.adapter.terminalAlive(terminalId));
      const durationMs = Math.max(0, this.now() - startedAt);
      const timedOut = exitCode === null && alive && commandTimedOut(durationMs, timeoutMinutes);
      if (exitCode === null && alive && !timedOut) return null;
      result = { exitCode, timedOut, durationMs };
    } catch (error) {
      // A live terminal that cannot be read right now is still running its command: leave it for the next poll.
      // Past the time limit nothing more can be learned from it, so it is closed like any other timed-out command.
      const durationMs = Math.max(0, this.now() - startedAt);
      if (!commandTimedOut(durationMs, timeoutMinutes)) throw error;
      result = { exitCode: null, timedOut: true, durationMs };
    }
    const { context, resultLocator } = handle;
    if (context?.resultPolicy === "configured" && resultLocator && result.exitCode !== null && !result.timedOut) {
      if (this.files && await this.hooks.ownsTarget?.(handle, resultTarget(resultLocator))) {
        Object.assign(result, await this.files.read(context, resultLocator));
      } else result.fileVerdict = "unclear";
    }
    return result;
  }

  alive(handle: CommandHandle): Promise<boolean> {
    return this.adapter.terminalAlive(handle.terminalId);
  }

  async close(handle: CommandHandle): Promise<void> {
    await this.tryClose(handle);
    if (handle.context && handle.context.trigger !== "manual" && this.hooks.cleanup) {
      let terminated = false;
      try { terminated = !await this.alive(handle); }
      catch { /* An unavailable host cannot establish termination. */ }
      await this.hooks.cleanup(handle, terminated);
    }
  }

  async tryClose(handle: CommandHandle): Promise<boolean> {
    try {
      await this.adapter.closeTerminal(handle.terminalId);
      return true;
    } catch {
      console.warn("[conductor] Could not close command terminal.");
      return false;
    }
  }
}
