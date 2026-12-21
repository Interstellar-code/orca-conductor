export interface CommandResult {
  outputTail?: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  /** First final observation, not the time of a later persistence retry. */
  completedAt?: string;
  fileVerdict?: "pass" | "fail" | "unclear";
  summary?: string;
}

export interface CommandOutcome {
  result: "pass" | "fail" | "unclear";
  next: "yes" | "no" | "next" | "stop" | "warn" | "fallback";
}

export function commandVerdict(result: CommandResult): CommandOutcome["result"] {
  if (result.timedOut || result.exitCode === null) return "unclear";
  return result.fileVerdict ?? (result.exitCode === 0 ? "pass" : "fail");
}

export function commandDetail(name: string, result: CommandResult): string {
  if (result.timedOut) return `${name} timed out`;
  if (result.exitCode === null) return `${name} did not return an exit code`;
  if (result.fileVerdict) return `${name} result file: ${commandVerdict(result)} (exit ${result.exitCode})`;
  return `${name} exited ${result.exitCode}`;
}

export function commandOutcome(mode: "check" | "run", onFail: "stop" | "warn", result: CommandResult): CommandOutcome {
  const verdict = commandVerdict(result);
  if (mode === "run") return { result: verdict, next: verdict === "pass" ? "next" : onFail };
  return { result: verdict, next: verdict === "pass" ? "yes" : verdict === "fail" ? "no" : "fallback" };
}

const markerToken = /^[a-zA-Z0-9_-]+$/;
const captureExit = `if sh -c "$1"; then status=0; else status=$?; fi
printf '\\n[conductor:cmd:%s] exit %s\\n' "$2" "$status"`;

/** Pass the text as data to the outer POSIX shell; only the isolated inner shell interprets it. */
export function wrapLine(line: string, token: string, resultPath?: string, announce = false): string {
  if (!markerToken.test(token)) throw new Error("Invalid command marker token.");
  const quote = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;
  const env = resultPath ? `export CONDUCTOR_RESULT_FILE="$3"` : `unset CONDUCTOR_RESULT_FILE`;
  const start = announce ? `printf '[conductor:cmd:%s] started\\n' "$2"\n` : "";
  const wrapper = `${env}\n${start}${captureExit}`;
  return `sh -c ${quote(wrapper)} conductor-command ${quote(line)} ${quote(token)}${resultPath ? ` ${quote(resultPath)}` : ""}`;
}

/** Chunks are raw output, not lines; a final newline proves the exit code has arrived in full. */
export function parseMarker(output: string | readonly string[], token: string): number | null {
  if (!markerToken.test(token)) return null;
  const text = typeof output === "string" ? output : output.join("");
  const match = new RegExp(`^\\[conductor:cmd:${token}\\] exit ([0-9]{1,3})\\r?\\n`, "m").exec(text);
  if (!match) return null;
  const code = Number(match[1]);
  return code <= 255 ? code : null;
}

export function commandTimedOut(elapsedMs: number, timeoutMin: number): boolean {
  return elapsedMs >= timeoutMin * 60_000;
}
