import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { commandTimedOut, commandVerdict, parseMarker, wrapLine, type CommandResult } from "../shared/command-block";
import { questionScrubber } from "../shared/decide-question";
import { resolveCommand, type FactoryCommand } from "../shared/factory-settings";
import { CommandLaunchRejected, type OrcaAdapter } from "./adapter";
import { resultTarget, type CommandResultFiles } from "./command-result-file";
import { readFactorySettings, type FactorySettingsErrorCode } from "./factory-settings";
import { WorkLockBusyError } from "./work-lock";

export class RoleAdmissionCancelled extends Error {
  constructor() { super("Role command admission cancelled before dispatch."); }
}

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

type CommandAdapter = Pick<OrcaAdapter, "runInTerminal" | "readTerminal" | "terminalAlive" | "closeTerminal">
  & Partial<Pick<OrcaAdapter, "terminalStatus">>;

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

export const uiClaimSchema = z.strictObject({
  kind: z.literal("uitest"), projectId: id, runId: id, worktree: id.refine(isAbsolute), commandId: id, invocationId: id,
  purpose: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("app"), generation: id }),
    z.strictObject({ type: z.literal("tester"), taskId: id, check: z.int().positive() }),
  ]),
});
export type UiClaim = z.infer<typeof uiClaimSchema>;

export const commandClaimSchema = z.discriminatedUnion("kind", [
  uiClaimSchema,
  z.strictObject({ kind: z.literal("engine"), itemId: id, effectId: id, visit: id }),
  z.strictObject({ kind: z.literal("role"), runId: id, role: id, tries: z.int().positive(), at: id }),
]);
export type CommandClaim = z.infer<typeof commandClaimSchema>;

/** Immutable inputs frozen before a receiptless command can be dispatched. */
export const reserveBindingSchema = z.strictObject({
  version: z.literal(1),
  context: commandContextSchema,
  claim: commandClaimSchema.refine((claim): claim is Extract<CommandClaim, { kind: "engine" }> => claim.kind === "engine"),
  cwd: id.refine(isAbsolute),
  token: id.regex(/^[a-zA-Z0-9_-]+$/),
  target: z.strictObject({
    command: id,
    line: id,
    configRevision: id,
    resultFile: commandHandleSchema.shape.resultLocator.unwrap().extend({
      base: id.refine(isAbsolute),
      segments: z.array(id.refine(value => value !== "." && value !== ".." && !/[\\/\0]/.test(value))).min(1),
    }).optional(),
  }),
}).refine(({ context, target }) => context.actor === "conductor" && !context.from
  && (context.trigger === "block" || context.trigger === "exit")
  && target.command === context.commandId
  && (!target.resultFile || context.resultPolicy === "configured"));
export type ReserveBinding = z.infer<typeof reserveBindingSchema>;

export const recoveryBindingSchema = reserveBindingSchema.safeExtend({ generation: id });
export type RecoveryBinding = z.infer<typeof recoveryBindingSchema>;
export const commandObservationSchema = z.strictObject({
  exitCode: z.int().nullable(), timedOut: z.boolean(), durationMs: z.number().nonnegative(), completedAt: z.iso.datetime(),
  fileVerdict: z.enum(["pass", "fail", "unclear"]).optional(), summary: z.string().max(2000).optional(),
  outputTail: z.string().max(4000).optional(),
});
export const recoveryOutcomeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("terminated"), finalEvidenceAbsent: z.literal(true) }),
  z.strictObject({ kind: z.literal("result"), result: commandObservationSchema }),
]);
export function matchesRecoveryResult(binding: RecoveryBinding, result: CommandResult): boolean {
  return binding.target.resultFile ? result.fileVerdict !== undefined : result.fileVerdict === undefined && result.summary === undefined;
}
export function recoveryOperationId({ context, claim }: ReserveBinding): string {
  return JSON.stringify(["command-recovery", context.projectId, claim.itemId, claim.effectId, claim.visit, context.invocationId]);
}
export const recoveryAckSchema = z.strictObject({
  version: z.literal(1), binding: recoveryBindingSchema, outcome: recoveryOutcomeSchema, operationId: id,
}).refine(({ binding, outcome, operationId }) => operationId === recoveryOperationId(binding)
  && (outcome.kind !== "result" || matchesRecoveryResult(binding, outcome.result)));
export type RecoveryAck = z.infer<typeof recoveryAckSchema>;

type CommandInput = { path: string; projectRoot: string; beforeLaunch?: (verifyTarget?: () => Promise<void>) => Promise<boolean>; keepTerminal?: "on-fail" } & (
  { commandId: string; workstream?: string; oneOff?: never; context?: CommandContext; checked?: FactoryCommand; claim?: CommandClaim;
    resultPath?: string | null; onDispatch?: () => void }
  | { oneOff: string; commandId?: never; context?: CommandContext; checked?: never }
);

type CommandHandoff = {
  dispatch(): Promise<void>;
  authorized(): boolean;
  accepted(handle: CommandHandle): Promise<void>;
  reserveTarget?(target: string): Promise<void>;
  token?: string;
  launch?(path: string, line: string, title: string): Promise<string>;
};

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
    private readonly files = hooks.files, private readonly log: (message: string) => void = console.warn) {}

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

  /** The caller owns the admission lease through durable dispatch and receipt publication. */
  async startAdmitted(input: CommandInput & { commandId: string; context: CommandContext; checked: FactoryCommand }, transaction: CommandHandoff): Promise<CommandHandle> {
    if (input.context.commandId !== input.commandId || input.context.trigger !== "manual"
      || input.context.resultPolicy !== "exit-only" || input.checked.id !== input.commandId) throw new Error("Invalid run command admission.");
    return this.handoff(input, transaction);
  }

  async startAdmittedFlow(input: CommandInput & { context: CommandContext }, transaction: CommandHandoff): Promise<CommandHandle> {
    if ((input.context.trigger !== "block" && input.context.trigger !== "exit")
      || (input.commandId === undefined ? input.context.resultPolicy !== "exit-only" : input.context.commandId !== input.commandId)) {
      throw new Error("Invalid automated command admission.");
    }
    return this.handoff(input, transaction);
  }

  async startAdmittedRoleHandoff(input: CommandInput & { context: CommandContext }, transaction: CommandHandoff): Promise<CommandHandle> {
    if (input.context.trigger !== "rolestart" || input.commandId !== input.context.commandId) throw new Error("Invalid role command admission.");
    return this.handoff(input, transaction);
  }

  /** The injected host uses the exact reserved binding; no terminal receipt is manufactured. */
  async dispatchRecoverableFlow(input: CommandInput & { context: CommandContext }, transaction: {
    claim: ReserveBinding["claim"];
    reserveTarget(target: string): Promise<void>;
    prepare(binding: ReserveBinding): Promise<RecoveryBinding>;
    dispatch(binding: RecoveryBinding): Promise<void>;
    launch(binding: RecoveryBinding): Promise<void>;
    authorized(): boolean;
  }): Promise<void> {
    await this.launch(input, () => {}, {
      reserveTarget: transaction.reserveTarget,
      authorized: transaction.authorized,
      dispatch: async () => { throw new Error("Unbound recovery dispatch."); },
      accepted: async () => { throw new Error("Unexpected recovery receipt."); },
    }, transaction);
  }

  private async handoff(input: CommandInput, transaction: CommandHandoff): Promise<CommandHandle> {
    const handle = await this.launch(input, () => {}, transaction);
    await transaction.accepted(handle);
    return handle;
  }

  private async launch(input: CommandInput, invoking: () => void, transaction?: CommandHandoff): Promise<CommandHandle>;
  private async launch(input: CommandInput & { context: CommandContext }, invoking: () => void, transaction: CommandHandoff,
    recovery: Parameters<CommandRunner["dispatchRecoverableFlow"]>[1]): Promise<void>;
  private async launch(input: CommandInput, invoking: () => void, transaction?: CommandHandoff,
    recovery?: Parameters<CommandRunner["dispatchRecoverableFlow"]>[1]): Promise<CommandHandle | void> {
    const { path, projectRoot, commandId, context, keepTerminal } = input;
    let line: string;
    let title: string;
    let timeoutMinutes: number;
    let markOutput = context?.trigger === "uitest";
    let resultLocator: CommandHandle["resultLocator"];
    const config = recovery || (commandId !== undefined && !input.checked) ? await readFactorySettings(projectRoot) : undefined;
    if (config && !config.ok) throw new CommandRefused(config.error.code, commandId ?? "", config.error.message);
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
        command = resolveCommand(config!.settings.commands, commandId, input.workstream ?? "");
      }
      if (!command) throw new CommandRefused("unknown-command", commandId, "Command is not defined for this workstream.");
      if (command.resultFile && context?.resultPolicy !== "exit-only") {
        const reserve = transaction ? transaction.reserveTarget : context && this.hooks.reserveTarget?.bind(this.hooks, context);
        if (!context || !this.files || !reserve || !this.hooks.ownsTarget) {
          throw new CommandRefused("file-unavailable", commandId, "Command result files are unavailable.");
        }
        try {
          resultLocator = await this.files.prepare(context, path, input.resultPath,
            target => reserve(target).catch(preparationFailed));
        } catch (error) {
          if (error instanceof CommandRefused || error instanceof CommandStartDeferred) throw error;
          throw new CommandRefused("file-unavailable", commandId, "The command result file could not be prepared safely.");
        }
      }
      ({ line, name: title, timeoutMinutes } = command);
      if ((context?.trigger === "block" || context?.trigger === "exit") && command.judge && command.judge !== "exit"
        && config?.ok && config.settings.jev?.enabled && config.settings.jev.model !== "rules") markOutput = true;
    }
    if (recovery) {
      if (!context || !config?.ok || input.checked || (commandId !== undefined && commandId !== context.commandId)) {
        throw new Error("Recovery requires exact resolved command settings.");
      }
      if (resultLocator) await this.files!.verify(context, resultLocator);
      const binding = reserveBindingSchema.parse({ version: 1, context, claim: recovery.claim, cwd: path,
        token: context.invocationId, target: { command: context.commandId, line, configRevision: config.revision,
          ...(resultLocator && { resultFile: resultLocator }) } });
      const prepared = recoveryBindingSchema.parse(await recovery.prepare(binding));
      const { generation: _, ...reserved } = prepared;
      if (!isDeepStrictEqual(binding, reserved)) throw new Error("Recovery reservation changed.");
      if (!recovery.authorized()) throw new Error("Recovery launch authorization expired.");
      await recovery.dispatch(prepared);
      if (!recovery.authorized()) throw new Error("Recovery launch authorization expired after fencing.");
      return recovery.launch(prepared);
    }
    const token = transaction?.token ?? randomUUID();
    const wrapped = wrapLine(line, token, resultLocator && join(resultLocator.base, ...resultLocator.segments, "result.json"), markOutput);
    if (transaction) await transaction.dispatch();
    else if (context && context.trigger !== "manual") await this.hooks.dispatch?.(context).catch(preparationFailed);
    const verify = context && resultLocator ? () => this.files!.verify(context, resultLocator) : undefined;
    let checked = false;
    if (input.beforeLaunch && !await input.beforeLaunch(verify ? async () => { await verify(); checked = true; } : undefined)) {
      throw new CommandRefused("launch-cancelled", commandId ?? "", "Command launch cancelled.");
    }
    if (verify && !checked) await verify();
    const startedAt = this.now();
    if (input.commandId !== undefined) input.onDispatch?.();
    if (transaction && !transaction.authorized()) throw new CommandRefused("launch-cancelled", commandId ?? "", "Command authorization expired.");
    invoking();
    const terminalId = transaction?.launch ? await transaction.launch(path, wrapped, title) : await this.adapter.runInTerminal(path, wrapped, title);
    return { terminalId, token, line, startedAt, timeoutMinutes, ...(context && { context }), ...(keepTerminal && { keepTerminal }),
      ...(resultLocator && { resultLocator }) };
  }

  /** A null result means the command is still running. No timer is created here. */
  async poll(handle: CommandHandle, close = true, captureOutput = false): Promise<CommandResult | null> {
    const { context } = handle;
    const known = this.completed.get(handle);
    if (known) return known;
    const saved = context && (this.pending.get(context.invocationId) ?? await this.hooks.observation?.(context, handle));
    if (saved && "terminated" in saved) return saved.terminated;
    const result = saved ?? await this.observe(handle, captureOutput);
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

  private async observe(handle: CommandHandle, captureOutput: boolean): Promise<CommandResult | null> {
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
      if (captureOutput && lines && (handle.context?.trigger === "block" || handle.context?.trigger === "exit")) {
        const start = lines.findIndex(line => line.trim() === `[conductor:cmd:${token}] started`);
        if (start >= 0) {
          const marker = lines.findIndex(line => line.startsWith(`[conductor:cmd:${token}] exit `));
          const output = lines.slice(start + 1, marker < 0 ? undefined : marker).join("\n").trimEnd();
          if (output) result.outputTail = questionScrubber("")(output).slice(-4000);
        }
      }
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

  /** No command deadline here: managed servers live until the stage closes. */
  async inspectUi(handle: CommandHandle, worktree: string, incarnation?: string) {
    if (!this.adapter.terminalStatus || handle.context?.trigger !== "uitest") throw new Error("UI command identity is unavailable.");
    const terminal = await this.adapter.terminalStatus(handle.terminalId);
    if (!terminal) return { state: "gone" } as const;
    if (terminal.worktreePath !== worktree || (incarnation && terminal.incarnationId !== incarnation)) {
      throw new Error("UI command terminal ownership changed.");
    }
    if (terminal.verdict === "exited") return { state: "gone" } as const;
    if (terminal.verdict !== "live") throw new Error("UI command status is unknown.");
    const lines = await this.adapter.readTerminal(handle.terminalId, 400, true);
    if (!Array.isArray(lines) || lines.some(line => typeof line !== "string")) throw new Error("Malformed UI command output.");
    const exitCode = parseMarker(`${lines.join("\n")}\n`, handle.token);
    if (exitCode === null && lines.some(line => line.startsWith(`[conductor:cmd:${handle.token}]`) && line.trim() !== `[conductor:cmd:${handle.token}] started`)) {
      throw new Error("Incomplete UI command marker.");
    }
    if (!incarnation && exitCode === null && !lines.some(line => line.trim() === `[conductor:cmd:${handle.token}] started`)) {
      throw new Error("UI command marker unavailable.");
    }
    return { state: "owned", incarnation: terminal.incarnationId, exitCode } as const;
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
      this.log("[conductor] Could not close command terminal.");
      return false;
    }
  }
}
