import { lstat, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { z } from "zod";
import type { EvidenceImageResult, RunEvidenceView, UiCheckView } from "../shared/board-views";
import type { Run } from "../shared/collab";
import { checkEvidenceFile, RECORDING_AVAILABLE } from "../shared/evidence";
import { REOPEN_RUN_ID, type FactoryEvent } from "../shared/work-items";
import type { EvidenceStore } from "./evidence";
import type { Store } from "./store";

// Each operation requires its own visual proof. The installed worker supplies neither.
export interface EvidenceHost {
  open?(path: string): Promise<void>;
  reveal?(path: string): Promise<void>;
}

const runRequest = z.strictObject({ runId: z.string().regex(REOPEN_RUN_ID) });
const itemRequest = runRequest.extend({ id: z.string().regex(/^E[1-9]\d*$/) });
const imageRequest = itemRequest.extend({ size: z.literal("thumb") });
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" });
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const positive = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;

function attempts(run: Run, events: FactoryEvent[]) {
  const checks = new Map<string, UiCheckView>();
  function row(taskId: string, check: number) {
    const key = `${taskId}:${check}`;
    let value = checks.get(key);
    if (!value) {
      value = { runId: run.id, taskId, check, retired: false, historicalCount: null, verdict: null, by: null,
        items: [], total: 0, recording: null };
      checks.set(key, value);
    }
    return value;
  }
  const undone = new Set<string>();
  const generation = new Map<UiCheckView, number>();
  for (const attempt of run.uiLedger?.attempts ?? []) {
    if (attempt.retired) row(attempt.taskId, attempt.check).retired = true;
  }
  for (const task of run.tasks) {
    const hold = task.uiCheck;
    if (!hold) continue;
    const current = row(task.id, hold.check);
    if (hold.undoneResolution) generation.set(current, hold.undoneResolution.resolutionGeneration);
  }
  for (const event of events) {
    if (event.runId === run.id && event.action === "jev-undone" && typeof event.data?.decisionId === "string") undone.add(event.data.decisionId);
  }
  let deletion: FactoryEvent | undefined;
  for (const event of events) {
    if (event.runId !== run.id) continue;
    const { action, data, actor } = event;
    if (action === "evidence-deleted" && event.kind === "conductor") deletion ??= event;
    if (!data || typeof data.taskId !== "string" || !data.taskId.trim() || !positive(data.check)) continue;
    if (action === "ui-check-waiting") { row(data.taskId, data.check); continue; }
    const auto = action === "ui-check-auto-passed" && event.kind === "conductor";
    if (!auto && !(event.kind === "you" && (action === "ui-check-sent-back" || action === "ui-check-passed"))) continue;
    const next = data.resolutionGeneration;
    if (next !== undefined && !positive(next)) continue;
    const current = row(data.taskId, data.check);
    if (typeof data.decisionId === "string" && undone.has(data.decisionId)) continue;
    // Events are newest first, but delayed publication can invert generations.
    if ((generation.get(current) ?? -1) >= (next ?? 0)) continue;
    generation.set(current, next ?? 0);
    current.verdict = action === "ui-check-sent-back" ? "sent-back" : "passed";
    current.by = auto ? "exit-code" : actor === "user" ? "user" : null;
    current.historicalCount = next && (data.screenshotCount === 0 || positive(data.screenshotCount)) ? data.screenshotCount : null;
  }
  return { checks, row, deletion };
}

async function folder(root: string, runId: string) {
  const base = join(root, "evidence");
  const dir = join(base, runId);
  if (!(await lstat(base)).isDirectory() || !(await lstat(dir)).isDirectory()) throw new Error("Unsafe evidence folder.");
  const canonical = await realpath(dir);
  if (canonical !== join(await realpath(root), "evidence", runId) || canonical !== join(await realpath(base), runId)) {
    throw new Error("Evidence folder is outside this run.");
  }
  return canonical;
}

async function mediaPath(dir: string, name: string) {
  if (basename(name) !== name) throw new Error("Unsafe evidence name.");
  const path = join(dir, name);
  try {
    if (!(await lstat(path)).isFile() || await realpath(path) !== path) throw new Error("Unsafe evidence file.");
    return path;
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}

export function createEvidenceApi(store: Pick<Store, "dir" | "get" | "readArchived" | "archivedRuns"> & Partial<Pick<Store, "lead">>,
  history: (id: string) => Promise<FactoryEvent[]>, evidence?: Pick<EvidenceStore, "index" | "read">, host?: EvidenceHost) {
  const capabilities = { canOpen: !!host?.open, canReveal: !!host?.reveal };
  const failure: RunEvidenceView = { ...capabilities, checks: [], deletedOn: null, deletedPeriod: null, problem: "Could not read this run's evidence" };
  const known = (id: string) => store.get(id) ?? (store.archivedRuns().some(row => row.id === id) ? store.readArchived(id) : undefined);
  const projectOf = (run: Run) => run.projectId ?? store.lead?.(run.leadAgentId)?.projectId;

  async function view(run: Run, events: FactoryEvent[] | null): Promise<RunEvidenceView> {
    if (!evidence || !events || !REOPEN_RUN_ID.test(run.id)) return failure;
    try {
      const { checks, row, deletion } = attempts(run, events);
      const index = await evidence.index(run.id);
      if (index && index.projectId !== projectOf(run)) return failure;
      if (index?.items.length) {
        const dir = await folder(store.dir, run.id);
        for (const { id, label, step, failed, taskId, check, kind, name, seconds } of index.items) {
          const current = row(taskId, check);
          if (!await mediaPath(dir, name)) continue;
          if (kind === "image") {
            current.items.push({ id, label, step, failed, check });
            current.total++;
          } else if (RECORDING_AVAILABLE && seconds) current.recording ??= { id, seconds };
        }
      }
      const period = deletion?.data?.period;
      return { ...capabilities, checks: [...checks.values()].sort((a, b) => a.taskId.localeCompare(b.taskId, "en", { numeric: true }) || a.check - b.check),
        deletedOn: deletion ? day.format(new Date(deletion.at)) : null,
        deletedPeriod: period === "30" || period === "90" ? period : null, problem: null };
    } catch { return failure; }
  }

  async function access(request: { runId: string; id?: string }, operation: "open" | "reveal") {
    const action = host?.[operation];
    const parsed = (operation === "open" ? itemRequest : runRequest).safeParse(request);
    if (!parsed.success) return { ok: false as const, error: "Invalid evidence request." };
    if (!action) return { ok: false as const, error: "This action is unavailable on this Mac." };
    const { runId, id } = request;
    let target: string;
    try {
      const run = await known(runId);
      if (!run || !evidence) throw new Error("Unknown run.");
      const index = await evidence.index(runId);
      if (!index || index.projectId !== projectOf(run)) throw new Error("Unknown evidence.");
      const items = operation === "open" ? index.items.filter(item => item.id === id) : index.items;
      if (!items.length) throw new Error("Unknown evidence id.");
      const dir = await folder(store.dir, runId);
      let file: string | null = null;
      for (const item of items) {
        file = await mediaPath(dir, item.name);
        if (file) break;
      }
      if (!file) throw new Error("Missing evidence.");
      target = operation === "open" ? file : dir;
    } catch { return { ok: false as const, error: "Evidence is missing or inaccessible." }; }
    try {
      await action(target);
      return { ok: true as const };
    } catch { return { ok: false as const, error: operation === "open" ? "The Mac could not open this file." : "Finder could not reveal this folder." }; }
  }

  return { view, handlers: {
    evidenceCapabilities: () => capabilities,
    evidenceOpen: (request: z.infer<typeof itemRequest>) => access(request, "open"),
    evidenceReveal: (request: z.infer<typeof runRequest>) => access(request, "reveal"),
    async runEvidence(request: z.infer<typeof runRequest>) {
      if (!runRequest.safeParse(request).success) return failure;
      try {
        const run = await known(request.runId);
        return run ? view(run, await history(run.id)) : failure;
      } catch { return failure; }
    },
    async evidenceImage(request: z.infer<typeof imageRequest>): Promise<EvidenceImageResult> {
      if (!imageRequest.safeParse(request).success) return { ok: false, reason: "missing" };
      try {
        const { runId, id } = request;
        const run = await known(runId);
        if (!run) return { ok: false, reason: "missing" };
        if (!evidence) return { ok: false, reason: "read-failed" };
        const index = await evidence.index(runId);
        if (!index || !index.items.some(item => item.id === id && item.kind === "image")) return { ok: false, reason: "missing" };
        if (index.projectId !== projectOf(run)) return { ok: false, reason: "read-failed" };
        const bytes = await evidence.read(runId, id, true);
        if (4 * Math.ceil(bytes.length / 3) + 1024 > 512 * 1024) return { ok: false, reason: "too-large" };
        const ext = bytes[0] === 0xff ? "jpg" : bytes[0] === 0x89 ? "png" : "webp";
        checkEvidenceFile(bytes, bytes.length, `thumb.${ext}`);
        const mime = ext === "jpg" ? "image/jpeg" : ext === "png" ? "image/png" : "image/webp";
        return { ok: true, mime, bytes: bytes.length, dataUrl: `data:${mime};base64,${bytes.toString("base64")}` };
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        if (missing(error) || message === "Unknown evidence id.") return { ok: false, reason: "missing" };
        return { ok: false, reason: message === "too-large" || message === "File exceeds the evidence size limit." ? "too-large" : "read-failed" };
      }
    },
  } };
}
