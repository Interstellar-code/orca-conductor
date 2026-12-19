import type { FactoryCommand } from "./factory-settings";
import type { FactoryEvent } from "./work-items";

export type CommandFrom = "settings" | "runs" | "report";

export type RunCommandMenuState = "ready" | "ended" | "no-worktree" | "no-project" | "disabled-untrusted" | "held" | "command-state-unavailable";
export type RunCommandRefusal = "ended" | "unknown-command" | "no-worktree" | "no-project" | "busy" | "held" | "stale" | "command-state-unavailable" | "host" | "unauthorized" | "disabled-untrusted";
export type RunCommandState = "pending-approval" | "running" | "passed" | "failed" | "timed-out" | "unclear" | "cancelled" | "interrupted" | "refused" | "held" | "declined" | "expired" | "stale" | "command-state-unavailable";

export interface RunCommandMenu {
  runId: string;
  revision: string | null;
  commands: FactoryCommand[];
  busy: { commandId: string; name: string } | null;
  state: RunCommandMenuState;
}

export interface RunCommandStatus {
  runId: string;
  invocationId: string;
  commandId: string;
  name: string;
  from: Exclude<CommandFrom, "settings">;
  state: RunCommandState;
  exitCode: number | null;
  durationMs: number | null;
  startedAt: string | null;
  terminalOpen: boolean;
  reason: RunCommandRefusal | null;
  /** Sanitized host refusal detail, persisted with the status. */
  reasonDetail: string | null;
  timeoutMinutes: number;
  resultEvent: boolean;
}

export function runCommandRefusalText(reason: RunCommandRefusal, detail = ""): string {
  switch (reason) {
    case "ended": return "Commands run only in live runs. This run has ended.";
    case "unknown-command": return "That command is no longer in Settings › Commands.";
    case "no-worktree": return "This run's worktree is not there any more.";
    case "no-project": return "This project is not available on this Mac.";
    case "busy": return "A command is already running in this worktree.";
    case "held": return "This command is on hold until its previous process is confirmed stopped.";
    case "stale": return "The command or run changed. Request it again.";
    case "command-state-unavailable": return "Command state is unavailable. Restore it before running commands.";
    case "host": return `Orca could not open a terminal: ${detail}.`;
    case "unauthorized": return "Only the verified owner can run commands.";
    case "disabled-untrusted": return "Run commands are unavailable until owner verification and recovery are supported.";
  }
}

function durationText(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
}

export function runCommandStatusText(status: RunCommandStatus): string {
  const { state, name, runId, durationMs, exitCode, timeoutMinutes, terminalOpen, reason } = status;
  const retained = terminalOpen ? " Its terminal is still open." : "";
  switch (state) {
    case "pending-approval": return "Waiting for your approval in the sidebar.";
    case "running": return `Running ${name} in ${runId}'s worktree…`;
    case "passed": return `${name} passed · exit 0 · ${durationText(durationMs!)}.`;
    case "failed": return `${name} failed · exit ${exitCode} · ${durationText(durationMs!)}.${retained}`;
    case "timed-out": return `${name} timed out after ${timeoutMinutes} min.`;
    case "unclear": return `${name} ended with no result.${retained}`;
    case "cancelled": return `${name} was stopped because the run ended.`;
    case "interrupted": return `${name} was interrupted when the worker restarted.`;
    case "refused": return runCommandRefusalText(reason!, status.reasonDetail ?? "");
    case "held": return runCommandRefusalText("held");
    case "declined": return "Command declined.";
    case "expired": return "Approval expired. Request it again.";
    case "stale": return runCommandRefusalText("stale");
    case "command-state-unavailable": return runCommandRefusalText("command-state-unavailable");
  }
}

export function isManualCommandEvent(event: Pick<FactoryEvent, "kind" | "data">): boolean {
  return event.kind === "command" && event.data?.trigger === "manual";
}
