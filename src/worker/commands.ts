import { randomUUID } from "node:crypto";
import { commandTimedOut, parseMarker, wrapLine, type CommandResult } from "../shared/command-block";
import { resolveCommand } from "../shared/factory-settings";
import type { OrcaAdapter } from "./adapter";
import { readFactorySettings, type FactorySettingsErrorCode } from "./factory-settings";

export class CommandRefused extends Error {
  constructor(readonly code: "unknown-command" | "launch-cancelled" | FactorySettingsErrorCode, readonly commandId: string, message: string) {
    super(message);
  }
}

type CommandAdapter = Pick<OrcaAdapter, "runInTerminal" | "readTerminal" | "terminalAlive" | "closeTerminal">;

type CommandInput = { path: string; projectRoot: string; beforeLaunch?: () => Promise<boolean> } & (
  { commandId: string; workstream?: string; oneOff?: never } | { oneOff: string; commandId?: never }
);

/** A serializable receipt: the engine may poll the same terminal after restarting. */
export interface CommandHandle {
  terminalId: string;
  token: string;
  line: string;
  startedAt: number;
  timeoutMinutes: number;
}

export class CommandRunner {
  constructor(private readonly adapter: CommandAdapter, private readonly now: () => number = Date.now) {}

  async start(input: CommandInput): Promise<CommandHandle> {
    const { path, projectRoot, commandId } = input;
    let line: string;
    let title: string;
    let timeoutMinutes: number;
    if (commandId === undefined) {
      line = input.oneOff;
      title = "Conductor command";
      timeoutMinutes = 10;
    } else {
      const config = await readFactorySettings(projectRoot);
      if (!config.ok) throw new CommandRefused(config.error.code, commandId, config.error.message);
      const command = resolveCommand(config.settings.commands, commandId, input.workstream ?? "");
      if (!command) throw new CommandRefused("unknown-command", commandId, `Command ${JSON.stringify(commandId)} is not defined for this workstream.`);
      ({ line, name: title, timeoutMinutes } = command);
    }
    if (input.beforeLaunch && !await input.beforeLaunch()) throw new CommandRefused("launch-cancelled", commandId ?? "", "Command launch cancelled.");
    const token = randomUUID();
    const startedAt = this.now();
    const terminalId = await this.adapter.runInTerminal(path, wrapLine(line, token), title);
    return { terminalId, token, line, startedAt, timeoutMinutes };
  }

  /** A null result means the command is still running. No timer is created here. */
  async poll(handle: CommandHandle, close = true): Promise<CommandResult | null> {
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
    if (close) await this.close(handle);
    return result;
  }

  async close(handle: CommandHandle): Promise<void> {
    try {
      await this.adapter.closeTerminal(handle.terminalId);
    } catch (error) {
      console.warn(`[conductor] Could not close command terminal ${handle.terminalId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
