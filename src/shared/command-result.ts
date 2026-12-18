import { commandVerdict, type CommandResult } from "./command-block";
import type { CommandFrom } from "./run-command";

export interface LastResult {
  ok: boolean;
  outcome: "passed" | "failed" | "timed-out" | "unclear" | "cancelled" | "interrupted" | "error";
  exitCode: number | null;
  durationMs: number;
  at: string;
  trigger: "block" | "exit" | "rolestart" | "manual" | "uitest";
  actor: "user" | "conductor";
  runId?: string;
  from?: CommandFrom;
}

export function resultOutcome(result: CommandResult): LastResult["outcome"] {
  if (result.timedOut) return "timed-out";
  const verdict = commandVerdict(result);
  return verdict === "pass" ? "passed" : verdict === "fail" ? "failed" : "unclear";
}

export function resultChipText(last: LastResult | null): string {
  if (!last) return "not run yet";
  const { outcome, exitCode, durationMs } = last;
  const seconds = Math.round(durationMs / 1000);
  const time = seconds >= 60 && seconds % 60 === 0 ? `${seconds / 60} min` : `${seconds}s`;
  switch (outcome) {
    case "passed": case "failed": return `${outcome} · exit ${exitCode} · ${time}`;
    case "timed-out": return `timed out · ${time}`;
    case "error": return "could not start";
    default: return outcome;
  }
}
