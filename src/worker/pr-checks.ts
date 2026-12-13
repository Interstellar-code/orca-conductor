import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { EngineInput } from "../shared/engine";
import type { WorkItem } from "../shared/work-items";
import type { GhRunner } from "./github";

export type PrChecksStatus = "pass" | "fail" | "pending" | "absent" | "unclear";

export interface PrChecksResult {
  status: PrChecksStatus;
  detail: string;
}

export interface PrChecks {
  check(workspacePath: string): Promise<PrChecksResult>;
}

export interface PrChecksOptions {
  binary?: string;
  runner?: GhRunner;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

interface RawCheck {
  name?: unknown;
  bucket?: unknown;
  state?: unknown;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DISCOVERY_GRACE_MS = 120_000;
const NO_CHECKS = "No pull request checks were reported.";
const STATE_STATUS: Record<string, "pass" | "fail" | "pending"> = {
  SUCCESS: "pass",
  NEUTRAL: "pass",
  SKIPPED: "pass",
  FAILURE: "fail",
  ERROR: "fail",
  TIMED_OUT: "fail",
  CANCELLED: "fail",
  ACTION_REQUIRED: "fail",
  STARTUP_FAILURE: "fail",
  STALE: "fail",
  PENDING: "pending",
  QUEUED: "pending",
  IN_PROGRESS: "pending",
  WAITING: "pending",
  REQUESTED: "pending",
  EXPECTED: "pending",
};

export function createGhRunner(timeoutMs: number): GhRunner {
  return async (binary, args, options) => {
    // `gh pr checks` exits 1 when a check failed and 8 when one is still pending, and still prints the JSON list.
    // A rejected execFile would discard that list, so the status and output are read from the failure too.
    try {
      const { stdout } = await promisify(execFile)(binary, args, {
        cwd: options.cwd,
        env: options.env,
        timeout: timeoutMs,
        encoding: "utf8",
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
      });
      return stdout;
    } catch (error) {
      const failure = error as { stdout?: string; stderr?: string; code?: string | number; killed?: boolean };
      if (typeof failure.stdout === "string" && failure.stdout.trim()) return failure.stdout;
      throw error;
    }
  };
}

function classifyCheck(entry: RawCheck): "pass" | "fail" | "pending" | "unclear" {
  const bucket = typeof entry.bucket === "string" ? entry.bucket.trim().toLowerCase() : "";
  if (bucket === "pass" || bucket === "skipping") return "pass";
  if (bucket === "fail" || bucket === "cancel") return "fail";
  if (bucket === "pending") return "pending";
  const state = typeof entry.state === "string" ? entry.state.trim().toUpperCase() : "";
  return STATE_STATUS[state] ?? "unclear";
}

export function parsePrChecksOutput(stdout: string): PrChecksResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return { status: "unclear", detail: "gh pr checks returned invalid JSON." };
  }
  if (!Array.isArray(parsed)) {
    return { status: "unclear", detail: "gh pr checks did not return a check list." };
  }
  if (!parsed.length) {
    return { status: "absent", detail: NO_CHECKS };
  }
  const failed: string[] = [];
  const pending: string[] = [];
  const unclear: string[] = [];
  for (const [index, row] of parsed.entries()) {
    if (!row || typeof row !== "object") {
      unclear.push(`check #${index + 1}`);
      continue;
    }
    const entry = row as RawCheck;
    const label = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : `check #${index + 1}`;
    switch (classifyCheck(entry)) {
      case "fail": failed.push(label); break;
      case "pending": pending.push(label); break;
      case "unclear": unclear.push(label); break;
      case "pass": break;
    }
  }
  if (failed.length) return { status: "fail", detail: `PR checks failed: ${failed.join(", ")}.` };
  if (pending.length) return { status: "pending", detail: `Waiting on PR checks: ${pending.join(", ")}.` };
  if (unclear.length) return { status: "unclear", detail: `PR check state is unclear: ${unclear.join(", ")}.` };
  return { status: "pass", detail: `All ${parsed.length} PR check${parsed.length === 1 ? "" : "s"} passed.` };
}

function errorMessage(error: unknown): string {
  const err = error as { stderr?: string; message?: string; code?: string | number };
  const text = `${err.stderr ?? ""} ${err.message ?? ""}`.trim();
  if (err.code === "ENOENT") return "GitHub CLI (gh) is not installed.";
  if (/not logged in|authentication|auth login/i.test(text)) return "GitHub CLI is not authenticated.";
  return text || "Could not read PR checks.";
}

/** `gh pr checks` exits 8 while a check is still pending; every other failure leaves the result unclear. */
function pendingExit(error: unknown): boolean {
  const err = error as { code?: string | number };
  return err.code === 8;
}

export function createPrChecks(options: PrChecksOptions = {}): PrChecks {
  const binary = options.binary ?? "gh";
  const runner = options.runner ?? createGhRunner(options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const env = options.env ?? process.env;
  return {
    async check(workspacePath: string): Promise<PrChecksResult> {
      try {
        const stdout = await runner(binary, ["pr", "checks", "--json", "name,bucket,state"], { cwd: workspacePath, env });
        return parsePrChecksOutput(stdout);
      } catch (error) {
        const detail = errorMessage(error);
        if (/no (?:open )?pull requests? found/i.test(detail)) return { status: "absent", detail: "No open pull request found for this branch." };
        if (/no checks (?:were )?reported/i.test(detail)) return { status: "absent", detail: NO_CHECKS };
        if (pendingExit(error)) return { status: "pending", detail: "Waiting on PR checks." };
        return { status: "unclear", detail };
      }
    },
  };
}

/** Converts a PR checks poll into an engine input; pending returns null so the item stays waiting. */
export async function pollPrChecks(port: PrChecks, item: WorkItem, now = Date.now()): Promise<EngineInput | null> {
  const flow = item.flow;
  const effect = flow?.pendingEffect;
  if (!flow || flow.awaiting?.kind !== "checks" || effect?.type !== "evaluate-exit" || effect.how !== "pr-checks") return null;
  const workspacePath = flow.workspacePath ?? item.workspacePath;
  if (!workspacePath) {
    return { type: "exit-result", effectId: effect.id, visit: effect.visit, result: "unclear", detail: "The item has no worktree to check PR status." };
  }
  const result = await port.check(workspacePath);
  if (result.status === "pending") return null;
  if (result.status === "absent" && now < Date.parse(flow.awaiting.at) + DISCOVERY_GRACE_MS) return null;
  if (result.status === "unclear" || result.status === "absent") {
    return { type: "exit-result", effectId: effect.id, visit: effect.visit, result: "unclear", detail: result.detail };
  }
  return { type: "checks-result", effectId: effect.id, visit: effect.visit, result: result.status, detail: result.detail };
}
