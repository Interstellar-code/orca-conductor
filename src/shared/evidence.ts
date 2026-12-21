import { z } from "zod";
import { RECORDING_AVAILABLE } from "./uitest";
import type { BoardTask, Run } from "./collab";
import type { AppendFactoryEventInput } from "./work-items";

export interface UiCheck {
  state: "waiting" | "passed" | "sent-back";
  since: string;
  evidenceCount: number;
  check: number;
  role: string;
  effective?: "send-to-owner" | "escalate" | "hold";
  resolutionGeneration: number;
  undoneResolution: { decisionId: string; resolutionGeneration: number } | null;
}

export const uiRevision = (runId: string, taskId: string, hold: UiCheck) =>
  `${runId}:${taskId}:${hold.check}:${hold.resolutionGeneration + 1}:${hold.evidenceCount}:${hold.effective}`;

export interface UiSource {
  taskId: string;
  check: number;
  resolutionGeneration: number;
}

export interface UiResolution extends UiSource {
  operationId: string;
  resolutionId: string;
  actor: "user" | "jev" | "conductor";
  verdict: "pass" | "send-back";
  decisionId?: string;
  original: BoardTask;
  release?: { consumer: string; operationId: string; visit?: string };
  undone?: string;
  undoneAt?: string;
}

export interface UiEventIntent {
  operationId: string;
  at: string;
  event: AppendFactoryEventInput & ({ kind: "you"; action: "ui-check-passed" | "ui-check-sent-back" }
    | { kind: "conductor"; action: "ui-check-auto-passed" | "ui-check-waiting" }
    | { kind: "team"; action: "evidence-added" });
}

export interface UiAttempt {
  taskId: string;
  check: number;
  retired?: boolean;
  /** Validated against the worker receipt schema on every adoption. */
  receipt?: unknown;
  cleaned?: boolean;
  result?: { exitCode: number | null; timedOut: boolean };
  tester?: string;
}

export interface UiLedger {
  attempts: UiAttempt[];
  resolutions: UiResolution[];
  outbox: UiEventIntent[];
  undo?: { operationId: string; decisionId: string; taskId: string; managed?: boolean; visitAt?: string };
  handoffs?: UiHandoff[];
  syncAwaiting?: boolean;
}

export type EvidencePeriod = "30" | "90" | "keep";

export function planEvidenceSweep(run: Run | undefined, modified: number, period: EvidencePeriod | undefined, now: number) {
  if (period !== "30" && period !== "90") return false;
  if (run && (run.status !== "closed" || !run.endedAt || uiPending(run)
    || run.tasks.some(task => task.uiRetiring || task.uiCheck?.state === "waiting"))) return false;
  return (run ? Date.parse(run.endedAt!) : modified) < now - Number(period) * 86_400_000;
}

export interface UiHandoff {
  operationId: string;
  consumer: string;
  visit: string;
  sources: UiSource[];
  delivered?: boolean;
}

export function uiLedger(run: Run): UiLedger {
  return run.uiLedger ?? { attempts: [], resolutions: [], outbox: [] };
}

export function uiCheckRule(result: UiAttempt["result"], failed: boolean) {
  return result?.exitCode === 0 && !result.timedOut && !failed ? "pass" : "undecided";
}

export function uiPending(run: Run) {
  const ledger = run.uiLedger;
  return !!ledger && (!!ledger.undo || !!ledger.syncAwaiting || !!ledger.outbox.length || ledger.attempts.some(row => row.receipt && !row.cleaned)
    || !!ledger.handoffs?.some(intent => !intent.delivered));
}

export { RECORDING_AVAILABLE };
export { EVIDENCE_EVENTS } from "./work-items";

export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const RECORDING_MAX_BYTES = 50 * 1024 * 1024;
export const RECORDING_MAX_SECONDS = 60;
export const RUN_MAX_BYTES = 200 * 1024 * 1024;
export const RUN_MAX_ITEMS = 60;

export const evidenceInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("status") }),
  z.strictObject({
    action: z.literal("add"),
    file: z.string().min(1).regex(/^[^\0]+$/),
    attempt: z.string().regex(/^\S+$/),
    label: z.string().min(1).max(120).regex(/^[^\r\n\u2028\u2029]+$/),
    step: z.number().int().min(1).max(999).optional(),
    failed: z.boolean().optional(),
    seconds: z.number().positive().max(RECORDING_MAX_SECONDS).optional(),
  }),
]);

export const EVIDENCE_USAGE = 'Usage: agent-team evidence status | agent-team evidence add <file> --attempt <binding> --label "<text>" [--step n] [--failed] [--seconds n]';

function parseFlags(args: readonly string[]): unknown {
  if (args.length === 1 && args[0].trimStart().startsWith("{")) {
    try {
      return JSON.parse(args[0]);
    } catch {
      throw new Error(EVIDENCE_USAGE);
    }
  }
  if (args.length === 1 && args[0] === "status") return { action: "status" };
  if (args[0] !== "add" || !args[1] || args[1].startsWith("--")) throw new Error(EVIDENCE_USAGE);
  const input: Record<string, unknown> = { action: "add", file: args[1] };
  for (let i = 2; i < args.length; i++) {
    const flag = args[i];
    if (!["--attempt", "--label", "--step", "--seconds", "--failed"].includes(flag)) throw new Error(EVIDENCE_USAGE);
    const key = flag.slice(2);
    if (Object.hasOwn(input, key)) throw new Error(EVIDENCE_USAGE);
    if (key === "failed") {
      input.failed = true;
      continue;
    }
    const value = args[++i];
    if (!value || value.startsWith("--")) throw new Error(EVIDENCE_USAGE);
    if (key === "step" || key === "seconds") {
      if (!(key === "step" ? /^\d+$/ : /^\d+(?:\.\d+)?$/).test(value)) throw new Error(EVIDENCE_USAGE);
      input[key] = Number(value);
    } else {
      input[key] = value;
    }
  }
  return input;
}

export function parseEvidenceArgs(args: readonly string[], cwd: string): z.infer<typeof evidenceInput> {
  const result = evidenceInput.safeParse(parseFlags(args));
  if (!result.success) throw new Error(EVIDENCE_USAGE);
  const input = result.data;
  if (input.action === "add" && !input.file.startsWith("/")) {
    // Preserve symlink/.. components for the worker's realpath check.
    input.file = `${cwd.endsWith("/") ? cwd : cwd + "/"}${input.file}`;
  }
  return input;
}

export interface EvidenceItem {
  id: string;
  label: string;
  step: number | null;
  failed: boolean;
  check: number;
  kind: "image" | "recording";
  bytes: number;
  sha256: string;
  name: string;
  addedAt: string;
  seconds?: number;
}

export interface EvidenceView {
  items: Pick<EvidenceItem, "id" | "label" | "step" | "failed" | "check">[];
  total: number;
  recording: { id: string; seconds: number } | null;
  source: string;
  failedStep: number | null;
}

function format(head: Uint8Array, size: number): string {
  const prefix = String.fromCharCode(...head.subarray(0, 64));
  if (prefix.startsWith("\x89PNG\r\n\x1a\n")) return "png";
  if (prefix.startsWith("\xff\xd8\xff")) return "jpg";
  if (prefix.startsWith("RIFF") && /^WEBPVP8[ LX]/.test(prefix.slice(8))) {
    const length = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(4, true);
    if (length >= 12 && length + 8 === size) return "webp";
  }
  if (prefix.startsWith("\x1a\x45\xdf\xa3") && prefix.includes("\x42\x82\x84webm")) return "webm";
  if (prefix.slice(4, 8) === "ftyp") {
    const length = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(0);
    if (length >= 16 && length % 4 === 0 && length <= size) {
      const brand = prefix.slice(8, 12);
      if (brand === "qt  ") return "mov";
      if (/^(isom|iso[2-9]|mp4[12]|avc1|M4V |dash)$/.test(brand)) return "mp4";
    }
  }
  if (/^\s*(-----BEGIN .*KEY|ssh-|sk-)/.test(prefix)) throw new Error("Keys are not evidence.");
  if (/^[\t\r\n -~]+$/.test(prefix)) throw new Error("Text files are not evidence.");
  throw new Error("Unknown evidence format.");
}

export function checkEvidenceFile(head: Uint8Array, size: number, name: string): { kind: EvidenceItem["kind"]; ext: string } {
  if (!Number.isSafeInteger(size) || size <= 0) throw new Error("Evidence file is empty or has an invalid size.");
  const ext = format(head.subarray(0, size), size);
  const suffix = /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase();
  if (ext !== suffix && !(ext === "jpg" && suffix === "jpeg")) throw new Error("Evidence extension does not match the file format.");
  const recording = ext === "mp4" || ext === "mov" || ext === "webm";
  if (recording && !RECORDING_AVAILABLE) throw new Error("Recording is unavailable on this Mac.");
  if (size > (recording ? RECORDING_MAX_BYTES : IMAGE_MAX_BYTES)) {
    throw new Error(recording ? "Recording exceeds 50 MB." : "Image exceeds 10 MB.");
  }
  return { kind: recording ? "recording" : "image", ext };
}
