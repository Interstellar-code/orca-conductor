import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { addPost, rejectTask, releaseClaims, taskOf, type BoardTask, type Run } from "../shared/collab";
import { commandTimedOut } from "../shared/command-block";
import { resolveDecision } from "../shared/decision-fallbacks";
import { uiCheckRule, uiLedger, uiRevision, type UiAttempt, type UiCheck, type UiEventIntent, type UiHandoff, type UiResolution, type UiSource } from "../shared/evidence";
import { resolveCommand, resolveM6Settings, type FactorySettings } from "../shared/factory-settings";
import { offeredTesters, testerKind } from "../shared/uitest";
import { reconcileUiReceipt, stopUiReceipt, uiContext, uiReceiptSchema, type AppUnderTest, type UiCommands, type UiReceipt } from "./app-under-test";
import type { FactoryWriter } from "./factory-writer";
import type { Store } from "./store";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { checkEvidenceFile, evidenceInput, RECORDING_AVAILABLE, RECORDING_MAX_BYTES, RUN_MAX_BYTES, RUN_MAX_ITEMS, type EvidenceView } from "../shared/evidence";
import type { Role } from "../shared/team";
import { testerSource, type UiTestSettings } from "../shared/uitest";
import { currentVisit, REOPEN_RUN_ID } from "../shared/work-items";
import type { WorkItems } from "./work-items";
import { writeAtomic } from "./atomic-write";
import { planEvidenceSweep, type EvidencePeriod } from "../shared/evidence";
import type { ProjectSelector } from "../shared/views";
import { acquireProjectProtectionLock } from "./project-protection-lock";
import type { SweepImpact } from "./retention";

const execute = promisify(execFile);
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
// S3 I1: leave room for the data URL and response fields below 512 KiB after base64 expansion.
const thumbnailBytes = (512 * 1024 - 1024) * 3 / 4;
const itemSchema = z.object({
  id: z.string().regex(/^E[1-9]\d*$/), label: z.string(), step: z.number().nullable(), failed: z.boolean(),
  check: z.number().int().positive(), kind: z.enum(["image", "recording"]), bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/), name: z.string(), addedAt: z.string(), seconds: z.number().positive().optional(),
  taskId: z.string(), role: z.string(),
});
const indexSchema = z.object({
  version: z.literal(1), projectId: z.string().min(1), runId: z.string(), items: z.array(itemSchema).max(RUN_MAX_ITEMS),
});
type Index = z.infer<typeof indexSchema>;
type AddInput = Extract<z.infer<typeof evidenceInput>, { action: "add" }>;
export interface EvidenceAttempt {
  projectId: string;
  runId: string;
  taskId: string;
  check: number;
  role: string;
  worktree: string;
  settings: UiTestSettings;
}

async function directory(path: string, create: boolean) {
  if (create) await mkdir(path, { mode: 0o700 }).catch(error => {
    if (error.code !== "EEXIST") throw error;
  });
  const info = await lstat(path);
  if (!info.isDirectory()) throw new Error("Unsafe evidence directory.");
}

async function verifiedFile(path: string, roots: string[], max: number) {
  if (!isAbsolute(path)) throw new Error("Evidence needs an absolute path.");
  const before = await lstat(path, { bigint: true });
  if (before.isSymbolicLink()) throw new Error("Evidence cannot be a symbolic link.");
  if (!before.isFile()) throw new Error("Evidence must be a regular file.");
  const canonical = await realpath(path);
  if (!roots.some(root => {
    const part = relative(root, canonical);
    return part && part !== ".." && !part.startsWith("../") && !isAbsolute(part);
  })) throw new Error("Evidence is outside the allowed folders.");
  const file = await open(path, readFlags);
  try {
    const opened = await file.stat({ bigint: true });
    const current = await stat(canonical, { bigint: true });
    if (!opened.isFile() || [before, current].some(s => s.dev !== opened.dev || s.ino !== opened.ino)
      || await realpath(path) !== canonical || await realpath(canonical) !== canonical) throw new Error("Evidence file changed while opening.");
    const size = Number(opened.size);
    if (size > max) throw new Error("File exceeds the evidence size limit.");
    const bytes = Buffer.allocUnsafe(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await file.read(bytes, offset, size - offset, offset);
      if (!bytesRead) throw new Error("Evidence file changed while reading.");
      offset += bytesRead;
    }
    if ((await file.stat({ bigint: true })).mtimeNs !== opened.mtimeNs) throw new Error("Evidence file changed while reading.");
    return bytes;
  } finally {
    await file.close();
  }
}

type StoredItem = Index["items"][number];
function describeEvidence(record: Index | null, attempt: EvidenceAttempt, role: Pick<Role, "ui">) {
  const { projectId, taskId, check, settings } = attempt;
  if (record && record.projectId !== projectId) throw new Error("Evidence project mismatch.");
  const rows = record?.items.filter(item => item.taskId === taskId && item.check === check) ?? [];
  const failed = rows.some(item => item.failed);
  const source = testerSource(role, settings);
  if (!source) return { view: null, failed };
  const images = rows.filter(item => item.kind === "image");
  const show = settings.evidence.onApproval;
  const clip = show && RECORDING_AVAILABLE && settings.evidence.recording && rows.find(item => item.kind === "recording" && item.failed);
  const view: EvidenceView = {
    items: show ? images.map(({ id, label, step, failed, check }) => ({ id, label, step, failed, check })) : [],
    total: images.length, source, recording: clip && clip.seconds ? { id: clip.id, seconds: clip.seconds } : null,
    failedStep: show ? rows.find(item => item.failed && item.step !== null)?.step ?? null : null,
  };
  return { view, failed };
}

type Publish = (attempt: EvidenceAttempt) => Promise<StoredItem>;
export interface EvidenceStore {
  stage(input: AddInput, worktree: string): Promise<Publish>;
  add(attempt: EvidenceAttempt, input: AddInput): Promise<StoredItem>;
  index(runId: string): Promise<Index | null>;
  list(runId: string): Promise<StoredItem[]>;
  view(attempt: EvidenceAttempt, role: Pick<Role, "ui">): Promise<EvidenceView | null>;
  read(runId: string, id: string, thumbnail?: boolean): Promise<Buffer>;
  removeRun(runId: string): Promise<void>;
}

export function createEvidenceStore({ root, clock, log }: { root: string; clock: () => Date; log: (message: string) => void }): EvidenceStore {
  const base = join(root, "evidence");
  const queues = new Map<string, Promise<unknown>>();
  async function serial<T>(runId: string, fn: () => Promise<T>): Promise<T> {
    const next = (queues.get(runId) ?? Promise.resolve()).then(fn, fn);
    queues.set(runId, next);
    try { return await next; } finally {
      if (queues.get(runId) === next) queues.delete(runId);
    }
  }

  async function folder(runId: string, create = false) {
    if (!REOPEN_RUN_ID.test(runId)) throw new Error("Invalid evidence run id.");
    await directory(base, create);
    const path = join(base, runId);
    await directory(path, create);
    return path;
  }

  async function index(runId: string): Promise<Index | null> {
    try {
      const dir = await folder(runId);
      const bytes = await verifiedFile(join(dir, "index.json"), [await realpath(dir)], 1024 * 1024);
      const result = indexSchema.parse(JSON.parse(bytes.toString("utf8")));
      if (result.runId !== runId || result.items.some((item, i) => item.id !== `E${i + 1}`
        || !/^E[1-9]\d*\.(png|jpg|webp|mp4|mov|webm)$/.test(item.name) || !item.name.startsWith(`${item.id}.`))) {
        throw new Error("Invalid evidence index.");
      }
      return result;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async function list(runId: string) {
    return (await index(runId))?.items ?? [];
  }

  // Stage bounded bytes privately. The caller enters the run serializer and revalidates the binding before publishing.
  async function stage(input: AddInput, worktree: string) {
    const parsed = evidenceInput.parse(input);
    if (parsed.action !== "add") throw new Error("Expected evidence add.");
    const roots = await Promise.all([realpath(worktree), realpath(tmpdir())]);
    const bytes = await verifiedFile(parsed.file, roots, RECORDING_MAX_BYTES);
    const { kind, ext } = checkEvidenceFile(bytes, bytes.length, parsed.file);
    if (kind === "recording" && parsed.seconds === undefined) throw new Error("Recordings require --seconds.");
    if (kind === "image" && parsed.seconds !== undefined) throw new Error("Use --seconds only for recordings.");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    let thumbnail: Buffer | undefined;
    if (kind === "image") {
      let staging: string | undefined;
      try {
        staging = await mkdtemp(join(root, "evidence-stage-"));
        const source = join(staging, `source.${ext}`);
        const target = join(staging, "thumb.jpg");
        await writeFile(source, bytes, { mode: 0o600, flag: "wx" });
        await execute("/usr/bin/sips", ["-s", "format", "jpeg", "-Z", "320", source, "--out", target], { timeout: 10000 });
        thumbnail = await verifiedFile(target, [await realpath(staging)], thumbnailBytes);
      } catch {
        log("Evidence thumbnail unavailable; keeping the original.");
      } finally {
        if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {
          throw new Error("Could not clean up temporary evidence.");
        });
      }
    }
    return (attempt: EvidenceAttempt) => serial(attempt.runId, async () => {
      const { projectId, runId, taskId, check, role, settings } = attempt;
      if (attempt.worktree !== worktree) throw new Error("Evidence worktree changed.");
      if (kind === "recording" && (!RECORDING_AVAILABLE || !settings.evidence.recording)) throw new Error("Recording is disabled.");
      const record: Index = await index(runId) ?? { version: 1, projectId, runId, items: [] };
      if (record.projectId !== projectId) throw new Error("Evidence project mismatch.");
      const prior = record.items.find(item => item.taskId === taskId && item.check === check && item.sha256 === sha256 && item.label === parsed.label);
      if (prior) return prior;
      if (record.items.length >= RUN_MAX_ITEMS) throw new Error("This run already has 60 pieces of evidence. Keep the failed ones.");
      if (record.items.reduce((n, item) => n + item.bytes, bytes.length) > RUN_MAX_BYTES) throw new Error("This run would exceed 200 MB of evidence. Keep the failed ones.");
      const dir = await folder(runId, true);
      const id = `E${record.items.length + 1}`;
      for (const name of await readdir(dir)) {
        if (name.startsWith(`${id}.`)) await rm(join(dir, name));
      }
      const name = `${id}.${ext}`;
      const path = join(dir, name);
      await writeFile(path, bytes, { mode: 0o600, flag: "wx", flush: true });
      if (thumbnail) await writeFile(join(dir, `${id}.thumb.jpg`), thumbnail, { mode: 0o600, flag: "wx", flush: true });
      const item = { id, taskId, check, role, label: parsed.label, step: parsed.step ?? null, failed: parsed.failed ?? false,
        kind, bytes: bytes.length, sha256, name, addedAt: clock().toISOString(), seconds: parsed.seconds };
      record.items.push(item);
      await writeAtomic(join(dir, "index.json"), JSON.stringify(record), undefined, true);
      return item;
    });
  }

  async function add(attempt: EvidenceAttempt, input: AddInput) {
    return (await stage(input, attempt.worktree))(attempt);
  }

  async function view(attempt: EvidenceAttempt, role: Pick<Role, "ui">): Promise<EvidenceView | null> {
    return describeEvidence(await index(attempt.runId), attempt, role).view;
  }

  async function read(runId: string, id: string, thumbnail = false) {
    const item = (await list(runId)).find(item => item.id === id);
    if (!item || (thumbnail && item.kind !== "image")) throw new Error("Unknown evidence id.");
    const dir = await folder(runId);
    const roots = [await realpath(dir)];
    if (thumbnail) {
      try { return await verifiedFile(join(dir, `${id}.thumb.jpg`), roots, thumbnailBytes); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        if (item.bytes > thumbnailBytes) throw new Error("too-large");
      }
    }
    return verifiedFile(join(dir, item.name), roots, thumbnail ? thumbnailBytes : RECORDING_MAX_BYTES);
  }

  function removeRun(runId: string) {
    return serial(runId, async () => {
      try { await rm(await folder(runId), { recursive: true }); } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    });
  }

  return { add, stage, index, list, view, read, removeRun };
}

const deletionSchema = z.strictObject({
  operationId: z.uuid(), at: z.iso.datetime(),
  event: z.strictObject({
    projectId: z.string().min(1), runId: z.string().regex(REOPEN_RUN_ID), itemId: z.string().nullish(),
    kind: z.literal("conductor"), actor: z.literal("conductor"), action: z.literal("evidence-deleted"), text: z.string(),
    data: z.strictObject({ count: z.number().int().nonnegative(), period: z.enum(["30", "90"]) }),
  }),
});
type Deletion = z.infer<typeof deletionSchema>;

interface SweepDeps {
  store: Store;
  evidence: EvidenceStore;
  stateRoot: string;
  eventLog: Pick<FactoryWriter, "recordOnce">;
  clock(): string;
  log(message: string): void;
  project(selector: ProjectSelector): Promise<{ projectId: string; root: string }>;
  period(root: string): Promise<EvidencePeriod | undefined>;
}

async function entries(path: string) {
  try {
    await directory(path, false);
    return await readdir(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

export function createEvidenceSweeper(deps: SweepDeps) {
  const { store, evidence } = deps;
  const base = join(store.dir, "evidence");
  const journal = join(store.dir, "evidence-deletions");
  const path = (id: string) => join(journal, `${id}.json`);
  const blocked = (id: string, error: unknown) => deps.log(`Evidence cleanup blocked for ${id}: ${String(error)}`);

  async function pending(id: string) {
    const bytes = await verifiedFile(path(id), [await realpath(journal)], 16384);
    const intent = deletionSchema.parse(JSON.parse(bytes.toString("utf8")));
    if (intent.event.runId !== id) throw new Error("Deletion identity mismatch.");
    return intent;
  }

  async function publish(intent: Deletion) {
    await deps.eventLog.recordOnce(intent.operationId, intent.event, intent.at);
    await rm(path(intent.event.runId));
  }

  async function consider(runId: string, projectId: string, root: string, at: string, estimate: boolean, prior?: Deletion) {
    return store.withEvidenceRun(runId, async run => {
      const dir = join(base, runId);
      await directory(base, false);
      await directory(dir, false);
      const index = await evidence.index(runId);
      if (run?.projectId && run.projectId !== projectId || index && index.projectId !== projectId) throw new Error("Evidence project changed.");
      if (!index && !prior) throw new Error("Missing evidence index.");
      const period = await deps.period(root);
      if (!period || period === "keep" || !planEvidenceSweep(run, (await lstat(dir)).mtimeMs, period, Date.parse(at))) {
        if (prior && !estimate) await rm(path(runId));
        return;
      }
      const impact = { bytes: 0, files: 0, runs: 1 };
      for (const name of await readdir(dir)) {
        const info = await lstat(join(dir, name));
        if (!info.isFile()) throw new Error("Unsafe evidence file.");
        impact.bytes += info.size;
        impact.files++;
      }
      if (estimate) return { impact };
      const count = index?.items.length ?? prior!.event.data.count;
      let intent = prior;
      if (!intent || intent.event.data.period !== period || intent.event.data.count !== count) {
        intent = { operationId: randomUUID(), at, event: {
          projectId, runId, itemId: run?.itemId ?? prior?.event.itemId, kind: "conductor", actor: "conductor", action: "evidence-deleted",
          text: `Deleted ${count} screenshots and recordings of ${runId}`, data: { count, period },
        } };
        await directory(journal, true);
        await writeAtomic(path(runId), JSON.stringify(intent), undefined, true);
      }
      await evidence.removeRun(runId);
      return { impact, intent };
    });
  }

  async function scan(at: string, mode: "estimate" | "recover" | "run", selector?: ProjectSelector, removing?: ReadonlySet<string>) {
    const total: SweepImpact = { bytes: 0, files: 0, runs: 0 };
    const project = selector && await deps.project(selector);
    const folders = new Set((await entries(base)).filter(id => REOPEN_RUN_ID.test(id)));
    const intents = new Set((await entries(journal)).filter(name => name.endsWith(".json") && REOPEN_RUN_ID.test(name.slice(0, -5)))
      .map(name => name.slice(0, -5)));
    // A vanished folder has already crossed the deletion boundary. Its event must not depend on a live project or lock.
    if (mode !== "estimate") for (const id of intents) {
      if (!folders.has(id)) {
        try { await publish(await pending(id)); } catch (error) { blocked(id, error); }
      }
    }
    for (const id of folders) {
      if (removing?.has(id) || (mode === "recover" && !intents.has(id))) continue;
      try {
        const prior = intents.has(id) ? await pending(id) : undefined;
        const projectId = prior?.event.projectId ?? (await evidence.index(id))?.projectId;
        if (!projectId) throw new Error("Unknown evidence project.");
        if (project && project.projectId !== projectId) continue;
        const resolved = project ?? await deps.project({ projectId });
        if (resolved.projectId !== projectId) throw new Error("Project identity changed.");
        const estimate = mode === "estimate";
        const lock = estimate ? null : await acquireProjectProtectionLock(deps.stateRoot, resolved.root);
        let result;
        try { result = await consider(id, projectId, resolved.root, at, estimate, prior); }
        finally { await lock?.release(); }
        if (!result) continue;
        total.bytes += result.impact.bytes;
        total.files += result.impact.files;
        total.runs++;
        if (result.intent) await publish(result.intent);
      } catch (error) {
        blocked(id, error);
        if (mode === "estimate" && removing) throw new Error("Could not read stored evidence.");
      }
    }
    return total;
  }

  return { name: "evidence", estimate: (selector: ProjectSelector, removing?: ReadonlySet<string>) => scan(deps.clock(), "estimate", selector, removing),
    run: (now: string) => scan(now, "run"), recover: () => scan(deps.clock(), "recover") };
}

type UiDecisionReader = ReturnType<typeof import("./ui-check-decision").createUiCheckDecision>;
type UiDecision = NonNullable<Awaited<ReturnType<UiDecisionReader>>>;

export interface UiDecisionInput extends UiSource {
  runId: string;
  point: "uicheck";
  rule: "undecided";
  evidence: Pick<StoredItem, "label" | "step" | "failed">[];
}
type Decision = { answer: "pass" | "send-back"; decisionId: string } | { answer: "undecided" };
interface UiDeps extends UiCommands {
  store: Store;
  evidence: EvidenceStore;
  app: Pick<AppUnderTest, "ensure" | "ready">;
  eventLog: Pick<FactoryWriter, "recordOnce">;
  clock(): number;
  settings(projectId: string): Promise<{ root: string; settings: FactorySettings }>;
  advance(runId: string): Promise<void>;
  askDecision?(input: UiDecisionInput): Promise<Decision>;
  decisions?: UiDecisionReader;
  workItems?: Pick<WorkItems, "withFlowLock" | "get">;
  /** The engine rechecks the visit under its lease and consumes idempotently by operationId. */
  handoff?(runId: string, grant: UiHandoff): Promise<void>;
  log(message: string): void;
}
export interface OwnerUiVerdict {
  runId: string;
  taskId: string;
  verdict: "pass" | "send-back";
  note: string;
  operationId: string;
  expectedRevision: string;
}
const matches = (source: Pick<UiSource, "taskId" | "check">) =>
  (row: Pick<UiSource, "taskId" | "check">) => row.taskId === source.taskId && row.check === source.check;
const answered = "This check was already answered.";

function replaceTask(run: Run, task: BoardTask): Run {
  return { ...run, tasks: run.tasks.map(row => row.id === task.id ? task : row) };
}

function withAttempt(run: Run, attempt: UiAttempt): Run {
  const ledger = uiLedger(run);
  return { ...run, uiLedger: { ...ledger, attempts: [...ledger.attempts.filter(row => !matches(attempt)(row)), attempt] } };
}

function openCheck(run: Run, source: UiSource) {
  const task = taskOf(run, source.taskId);
  if (run.status !== "active" || run.stop || task?.uiRetiring || task?.uiCheck?.state !== "waiting"
    || task.uiCheck.check !== source.check || task.uiCheck.resolutionGeneration + 1 !== source.resolutionGeneration) return;
  return task;
}

export function createUiCheck(deps: UiDeps) {
  const { store, evidence, commandRunner, journal, app, clock } = deps;
  const now = () => new Date(clock()).toISOString();
  const running = new Map<string, Promise<void>>();
  const launching = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const failures = new Map<string, number>();
  let stopped = false;

  function project(run: Run) {
    const id = run.projectId ?? store.lead(run.leadAgentId)?.projectId;
    if (!id) throw new Error("Missing UI project.");
    return id;
  }
  function selected(run: Run, role: string) {
    return store.lead(run.leadAgentId)?.team.roles.find(row => row.name.toLowerCase() === role.toLowerCase());
  }
  async function items(runId: string, source: UiSource) {
    return (await evidence.list(runId)).filter(matches(source));
  }
  async function flush(runId: string) {
    const pending = store.get(runId)?.uiLedger?.outbox ?? [];
    for (const { operationId, event, at } of pending) {
      await deps.eventLog.recordOnce(operationId, event, at);
      await store.mutate(runId, current => {
        const ledger = uiLedger(current);
        if (!ledger.outbox.some(entry => entry.operationId === operationId)) return current;
        return { ...current, uiLedger: { ...ledger, outbox: ledger.outbox.filter(entry => entry.operationId !== operationId) } };
      }, { trace: false, stopOperationId: store.get(runId)?.stop?.operationId });
    }
  }

  async function settle(runId: string, source: UiSource, answer: Pick<UiResolution, "operationId" | "actor" | "verdict" | "decisionId">,
    note: string, expectedRevision?: string, decision?: UiDecision) {
    let committed = false;
    const saved = await store.mutate(runId, async run => {
      const ledger = uiLedger(run);
      const prior = ledger.resolutions.find(row => row.operationId === answer.operationId);
      if (prior) {
        if (prior.taskId !== source.taskId || prior.actor !== answer.actor) throw new Error(answered);
        return run;
      }
      const task = openCheck(run, source);
      const hold = task?.uiCheck;
      if (!task || !hold || (answer.actor === "user" ? hold.effective !== "send-to-owner" && hold.effective !== "escalate"
        : !!hold.effective || !!hold.undoneResolution)) throw new Error(answered);
      if (answer.actor === "user" && expectedRevision !== uiRevision(runId, task.id, hold)) {
        throw new Error("The UI check changed. Review the card again.");
      }
      const rows = await items(runId, source);
      if (answer.actor === "conductor" && rows.some(row => row.failed)) return run;
      const at = now();
      const resolutionId = randomUUID();
      const resolution: UiResolution = { ...source, ...answer, resolutionId, original: task };
      const pass = answer.verdict === "pass";
      const auto = answer.actor === "conductor";
      const jev = answer.actor === "jev";
      const text = auto ? `UI check passed by ${note}` : `UI check ${pass ? "passed" : "sent back"}${jev ? " by Jev" : ""}`;
      const data = { ...source, resolutionId, ...(answer.decisionId && { decisionId: answer.decisionId }),
        screenshotCount: rows.filter(row => row.kind === "image").length, note: jev ? text : note };
      const common = { projectId: project(run), itemId: run.itemId, runId, actor: answer.actor, text, data };
      const intent: UiEventIntent = { operationId: `ui-check:${resolutionId}`, at, event: auto
        ? { ...common, kind: "conductor", action: "ui-check-auto-passed" }
        : { ...common, kind: "you", action: pass ? "ui-check-passed" : "ui-check-sent-back" } };
      let next = replaceTask(run, { ...task, updatedAt: at, uiCheck: { ...hold, evidenceCount: rows.length,
        state: pass ? "passed" : "sent-back", resolutionGeneration: source.resolutionGeneration } });
      if (!pass) {
        const feedback = jev ? text : note;
        const rejected = rejectTask(next, task.id, feedback, at);
        if (rejected.error) throw new Error(rejected.error);
        next = addPost(rejected.run, { author: "plugin", agentId: "plugin", kind: "note",
          text: feedback, to: [hold.role], files: [] }, at).run;
      }
      committed = true;
      next = addPost(next, { author: "plugin", agentId: "plugin", kind: "note",
        text: `${task.id}: ${text}.`, to: ["lead"], files: [] }, at).run;
      const updated = { ...next, updatedAt: at, uiLedger: { ...ledger, syncAwaiting: !!run.itemId,
        resolutions: [...ledger.resolutions, resolution], outbox: [...ledger.outbox, intent] } };
      return decision ? decision.apply(run, updated, at) : updated;
    });
    const resolution = saved.uiLedger?.resolutions.find(row => row.operationId === answer.operationId);
    if (committed) {
      await deps.advance(runId);
      await decision?.publish();
    }
    return resolution;
  }

  async function resolveUiCheck(input: OwnerUiVerdict) {
    const run = store.get(input.runId);
    const hold = run && taskOf(run, input.taskId)?.uiCheck;
    const prior = run?.uiLedger?.resolutions.find(row => row.operationId === input.operationId);
    if (prior && prior.actor === "user" && prior.taskId === input.taskId) return { verdict: prior.verdict, resolutionId: prior.resolutionId };
    if (!hold || !input.operationId || (input.verdict === "send-back" && !input.note.trim())) throw new Error(answered);
    const saved = await settle(input.runId, { taskId: input.taskId, check: hold.check, resolutionGeneration: hold.resolutionGeneration + 1 },
      { actor: "user", verdict: input.verdict, operationId: input.operationId }, input.note, input.expectedRevision);
    if (!saved) throw new Error(answered);
    return { verdict: saved.verdict, resolutionId: saved.resolutionId };
  }

  async function updateReceipt(runId: string, key: UiSource, receipt: UiReceipt, patch: Partial<UiAttempt> = {}) {
    return store.mutate(runId, current => {
      const row = current.uiLedger?.attempts.find(matches(key));
      if (!row?.receipt || row.cleaned || uiReceiptSchema.parse(row.receipt).claim.invocationId !== receipt.claim.invocationId) {
        throw new Error("Tester invocation changed.");
      }
      return withAttempt(current, { ...row, ...(row.retired && !patch.cleaned ? {} : patch), receipt });
    }, { trace: false, stopOperationId: store.get(runId)?.stop?.operationId });
  }

  async function cleanup(runId: string, attempt: UiAttempt) {
    if (!attempt.receipt || attempt.cleaned) return;
    const receipt = uiReceiptSchema.parse(attempt.receipt);
    if (launching.has(receipt.claim.invocationId)) throw new Error("Tester launch pending.");
    const key = { taskId: attempt.taskId, check: attempt.check, resolutionGeneration: 1 };
    if (receipt.claim.runId !== runId || receipt.claim.purpose.type !== "tester" || !matches(attempt)(receipt.claim.purpose)) {
      throw new Error("Tester receipt mismatch.");
    }
    let final = receipt;
    await stopUiReceipt(deps, receipt, async next => {
      await updateReceipt(runId, key, next);
      final = next;
    });
    await updateReceipt(runId, key, final, { cleaned: true });
  }

  async function tester(run: Run, key: UiSource, root: string, settings: FactorySettings, role: string) {
    let row = run.uiLedger?.attempts.find(matches(key));
    if (row?.retired) return;
    if (!row) {
      const ui = resolveM6Settings(settings).uitest;
      const offered = offeredTesters(ui);
      const command = selected(run, role)?.ui?.testers.flatMap(id => offered.some(t => t.id === id)
        && testerKind(id, ui) === "command" ? resolveCommand(settings.commands, id, run.workstream ?? "") ?? [] : [])[0];
      if (!command) return { taskId: key.taskId, check: key.check };
      const worktree = await realpath(store.lead(run.leadAgentId)!.path);
      const claim: UiReceipt["claim"] = { kind: "uitest", projectId: project(run), runId: run.id, worktree,
        invocationId: randomUUID(), commandId: command.id, purpose: { type: "tester", taskId: key.taskId, check: key.check } };
      const receipt: UiReceipt = { claim, phase: "prepared" };
      const prepared = await store.mutate(run.id, current => {
        if (!openCheck(current, key) || !app.ready(run.id) || current.uiLedger?.attempts.some(matches(key))) return current;
        return withAttempt(current, { taskId: key.taskId, check: key.check, tester: command.name, receipt });
      });
      row = prepared.uiLedger?.attempts.find(matches(key));
      if (!row || uiReceiptSchema.parse(row.receipt).claim.invocationId !== claim.invocationId) return;
      launching.add(claim.invocationId);
      try {
        const handle = await commandRunner.start({ path: worktree, projectRoot: root, commandId: command.id, workstream: run.workstream,
          context: uiContext(claim), claim, beforeLaunch: async () => {
            const saved = await updateReceipt(run.id, key, { claim, phase: "dispatching" });
            return !!openCheck(saved, key) && app.ready(run.id);
          } });
        const saved = await updateReceipt(run.id, key, { claim, phase: "running", handle });
        row = saved.uiLedger!.attempts.find(matches(key))!;
      } catch (error) {
        if ((await journal.executions()).some(entry => entry.context.invocationId === claim.invocationId && entry.dispatching)) throw error;
        await journal.releaseUi(claim);
        const saved = await updateReceipt(run.id, key, { claim, phase: "finished" }, { result: { exitCode: null, timedOut: false }, cleaned: true });
        return saved.uiLedger!.attempts.find(matches(key));
      } finally { launching.delete(claim.invocationId); }
    }
    if (row.retired) return;
    if (!row.result) {
      const receipt = uiReceiptSchema.parse(row.receipt);
      if (receipt.claim.runId !== run.id || receipt.claim.projectId !== project(run) || receipt.claim.purpose.type !== "tester"
        || !matches(key)(receipt.claim.purpose) || receipt.claim.worktree !== await realpath(store.lead(run.leadAgentId)!.path)) {
        throw new Error("Tester ownership changed.");
      }
      const handle = await reconcileUiReceipt(deps, receipt);
      if (handle === "unlaunched") {
        await journal.releaseUi(receipt.claim);
        await store.mutate(run.id, current => {
          const ledger = uiLedger(current);
          if (!openCheck(current, key)) return current;
          return { ...current, uiLedger: { ...ledger, attempts: ledger.attempts.filter(entry => !matches(key)(entry)) } };
        });
        return;
      }
      const proof = await commandRunner.inspectUi(handle, receipt.claim.worktree, receipt.incarnation);
      const timedOut = commandTimedOut(clock() - handle.startedAt, handle.timeoutMinutes);
      const exitCode = proof.state === "owned" ? proof.exitCode : null;
      const result = timedOut || exitCode !== null || proof.state === "gone" ? { exitCode, timedOut } : undefined;
      const saved = await updateReceipt(run.id, key, { ...receipt, handle, phase: "running",
        incarnation: proof.state === "owned" ? proof.incarnation : receipt.incarnation }, { result });
      if (!result) return;
      row = saved.uiLedger!.attempts.find(matches(key))!;
    }
    await cleanup(run.id, row);
    return row.retired ? undefined : row;
  }

  async function evaluate(run: Run, task: BoardTask, hold: UiCheck) {
    const key = { taskId: task.id, check: hold.check, resolutionGeneration: hold.resolutionGeneration + 1 };
    const projectId = project(run);
    const status = await app.ensure(projectId, run.id);
    if (status.state === "failed" || status.state === "waiting") return;
    const { root, settings } = await deps.settings(projectId);
    const attempt = await tester(run, key, root, settings, hold.role);
    if (!attempt || attempt.retired) return;
    const operationId = `uicheck:${run.id}:${task.id}:${hold.check}:${key.resolutionGeneration}`;
    let rows = await items(run.id, key);
    if (uiCheckRule(attempt.result, rows.some(row => row.failed)) === "pass") {
      if (await settle(run.id, key, { operationId, actor: "conductor", verdict: "pass" }, attempt.tester!)) return;
      rows = await items(run.id, key);
    }
    const current = store.get(run.id);
    if (!current || !openCheck(current, key)) return;
    const input: UiDecisionInput = { ...key, runId: run.id, point: "uicheck", rule: "undecided",
      evidence: rows.map(({ label, step, failed }) => ({ label, step, failed })) };
    const pending = await deps.decisions?.(input, projectId, root);
    if (pending === null) return;
    const decision = pending ?? await deps.askDecision?.(input);
    if (decision && decision.answer !== "undecided") {
      await settle(run.id, key, { operationId, actor: "jev", verdict: decision.answer, decisionId: decision.decisionId }, "", undefined, pending);
      return;
    }
    const resolved = resolveDecision({ kind: "decision", point: "uicheck", by: "rules-then-jev" }, "undecided", settings);
    const effective = resolved.answer === null && (resolved.fallback === "escalate" || resolved.fallback === "hold") ? resolved.fallback : "send-to-owner";
    await store.mutate(run.id, current => {
      const live = openCheck(current, key);
      if (!live?.uiCheck || live.uiCheck.effective) return current;
      const held = replaceTask(current, { ...live, uiCheck: { ...live.uiCheck, effective } });
      const next = pending ? pending.apply(current, held, now()) : held;
      if (effective === "hold") return next;
      const ledger = { ...uiLedger(next), syncAwaiting: !!run.itemId };
      if (effective === "escalate") return { ...next, uiLedger: ledger };
      const intent: UiEventIntent = { operationId: `waiting:${operationId}`, at: now(), event: { projectId, runId: run.id,
        itemId: run.itemId, kind: "conductor", actor: "conductor", action: "ui-check-waiting", text: "UI check waits for you", data: key } };
      return { ...next, uiLedger: { ...ledger, outbox: [...ledger.outbox, intent] } };
    });
    await pending?.publish();
  }

  async function uiCheckCards(projectId: string) {
    const cards = [];
    for (const run of store.activeRuns()) {
      if (run.stop || (run.projectId ?? store.lead(run.leadAgentId)?.projectId) !== projectId) continue;
      for (const task of run.tasks) {
        const hold = task.uiCheck;
        if (task.uiRetiring || hold?.state !== "waiting" || hold.effective !== "send-to-owner") continue;
        const { check, role, since } = hold;
        const { settings } = await deps.settings(projectId);
        const attempt = { projectId, runId: run.id, taskId: task.id, check, role, worktree: store.lead(run.leadAgentId)?.path ?? "",
          settings: resolveM6Settings(settings).uitest };
        const { view, failed } = describeEvidence(await evidence.index(run.id), attempt, selected(run, role) ?? {});
        const failedStep = view?.failedStep ?? null;
        if (store.get(run.id)?.tasks.find(row => row.id === task.id) !== task) continue;
        cards.push({ id: `ui-check:${run.id}:${task.id}:${check}`, runId: run.id, taskId: task.id, itemId: run.itemId ?? null,
          role, check, since, revision: uiRevision(run.id, task.id, hold), evidence: view, failedStep,
          summary: `${role} finished ${task.id} and its UI check ${failed ? "found a failed step." : "needs a look."}` });
      }
    }
    return cards;
  }

  function evidenceVerdict(runId: string) {
    const run = store.get(runId);
    const tasks = run?.tasks.filter(task => task.uiHighWater) ?? [];
    if (!tasks.length || tasks.some(task => task.uiRetiring)) return "waiting";
    if (tasks.some(task => task.uiCheck?.state !== "passed" && run?.uiLedger?.resolutions.some(row =>
      row.taskId === task.id && row.verdict === "send-back" && !row.undone))) return "fail";
    return tasks.every(task => task.uiCheck?.state === "passed") ? "pass" : "waiting";
  }

  /** Caller holds the engine lease first. No consumer may run until this exact intent is durable. */
  async function commitUiRelease(runId: string, sources: UiSource[], grant: { operationId: string; consumer: string; visit: string }) {
    const saved = await store.mutate(runId, run => {
      const ledger = uiLedger(run);
      if (run.stop || !sources.length || !grant.operationId || !grant.consumer || !grant.visit || ledger.undo
        || run.factoryVisit?.visitAt !== grant.visit || (run.status === "closed" && run.endReason !== "lead-closed")) throw new Error("Stale UI handoff.");
      const required = ledger.resolutions.filter(row => {
        const task = taskOf(run, row.taskId);
        return row.verdict === "pass" && !row.undone && task?.uiCheck?.state === "passed" && task.uiCheck.check === row.check
          && task.uiCheck.resolutionGeneration === row.resolutionGeneration;
      });
      if (required.some(row => !sources.some(source => matches(source)(row) && source.resolutionGeneration === row.resolutionGeneration))) {
        throw new Error("Missing UI release source.");
      }
      const resolutions = [...ledger.resolutions];
      for (const source of sources) {
        const task = taskOf(run, source.taskId);
        const index = resolutions.findIndex(row => matches(source)(row) && row.resolutionGeneration === source.resolutionGeneration);
        const row = resolutions[index];
        if (!row || row.verdict !== "pass" || row.undone || task?.uiRetiring || task?.uiCheck?.state !== "passed"
          || task.uiCheck.check !== source.check || task.uiCheck.resolutionGeneration !== source.resolutionGeneration) {
          throw new Error("Stale UI release source.");
        }
        if (!row.release) resolutions[index] = { ...row, release: grant };
      }
      const prior = ledger.handoffs?.find(entry => entry.operationId === grant.operationId);
      if (prior) {
        if (prior.visit !== grant.visit || prior.consumer !== grant.consumer || prior.sources.length !== sources.length
          || prior.sources.some((old, i) => !matches(old)(sources[i]) || old.resolutionGeneration !== sources[i].resolutionGeneration)) {
          throw new Error("Stale UI handoff.");
        }
        return run;
      }
      return { ...run, uiLedger: { ...ledger, resolutions, handoffs: [...ledger.handoffs ?? [], { ...grant, sources }] } };
    });
    const intent = saved.uiLedger?.handoffs?.find(entry => entry.operationId === grant.operationId);
    if (!intent) throw new Error("UI release not committed.");
    return intent;
  }

  async function beginUiUndo(runId: string, decisionId: string, operationId: string,
    managed?: { locked: Pick<Store, "mutate">; visitAt: string }) {
    const saved = await (managed?.locked ?? store).mutate(runId, run => {
      const ledger = uiLedger(run);
      const target = ledger.resolutions.find(row => row.actor === "jev" && row.decisionId === decisionId);
      if (!target || !operationId || run.stop || run.status === "closed" && run.endReason !== "lead-closed") {
        throw new Error("UI decision unavailable.");
      }
      if (ledger.resolutions.some(row => row.undone === operationId && row.decisionId !== decisionId)) {
        throw new Error("UI Undo identity changed.");
      }
      if (target.undone === operationId || (ledger.undo?.operationId === operationId && ledger.undo.decisionId === decisionId)) return run;
      if (target.undone || ledger.undo) throw new Error("UI decision unavailable.");
      if (ledger.resolutions.some(row => row.taskId === target.taskId && row.check >= target.check && row.release)) {
        throw new Error("downstream-released");
      }
      const task = taskOf(run, target.taskId);
      if (!task) throw new Error("UI task unavailable.");
      const checks = new Set([task.uiReserved, task.uiAssignment?.check, task.uiHighWater, task.uiCheck?.check]);
      for (const row of ledger.attempts) if (row.taskId === task.id) checks.add(row.check);
      for (const row of ledger.resolutions) if (row.taskId === task.id) checks.add(row.check);
      let next = run;
      for (const check of checks) {
        if (!check || check <= target.check) continue;
        const prior = ledger.attempts.find(matches({ taskId: task.id, check }));
        next = withAttempt(next, { ...prior, taskId: task.id, check, retired: true });
      }
      if (task.state === "doing" && task.owner) next = releaseClaims(next, task.owner, task.files);
      const fenced = replaceTask(next, { ...task, uiRetiring: true });
      return { ...fenced, uiLedger: { ...uiLedger(fenced), undo: { operationId, decisionId, taskId: task.id,
        ...(managed && { managed: true, visitAt: managed.visitAt }) } } };
    });
    if (saved.uiLedger?.undo?.operationId === operationId) return "pending" as const;
    if (saved.uiLedger?.resolutions.some(row => row.undone === operationId)) return "restored" as const;
    throw new Error("UI decision unavailable.");
  }

  async function reconcileUiUndo(runId: string, operationId: string, decisionId?: string) {
    const snapshot = store.get(runId)?.uiLedger;
    if (snapshot?.resolutions.some(row => row.undone === operationId && (!decisionId || row.decisionId === decisionId))) return;
    if (snapshot?.undo?.operationId !== operationId || (decisionId && snapshot.undo.decisionId !== decisionId)) {
      throw new Error("No matching UI Undo.");
    }
    for (const row of snapshot.attempts) {
      if (row.retired && row.taskId === snapshot.undo.taskId) await cleanup(runId, row);
    }
  }

  async function finishUiUndo(runId: string, operationId: string, locked?: Pick<Store, "mutate">, decisionId?: string) {
    if (!locked) await reconcileUiUndo(runId, operationId, decisionId);
    const saved = await (locked ?? store).mutate(runId, run => {
      const ledger = uiLedger(run);
      const undo = ledger.undo;
      if (!undo || undo.operationId !== operationId) return run;
      if (undo.managed && (!locked || undo.decisionId !== decisionId)) throw new Error("Managed UI Undo requires the engine lease.");
      if (run.stop || run.status === "closed" && run.endReason !== "lead-closed") throw new Error("UI decision unavailable.");
      const target = ledger.resolutions.find(row => row.decisionId === undo.decisionId)!;
      const task = taskOf(run, target.taskId)!;
      if (!task.uiRetiring || ledger.attempts.some(row => row.taskId === task.id && row.retired && row.receipt && !row.cleaned)) {
        throw new Error("UI cleanup pending.");
      }
      const original = target.original;
      const assignment = original.uiAssignment!;
      const binding = randomUUID();
      const restored: BoardTask = { ...task, owner: original.owner, ownerTitle: original.ownerTitle, state: "done", result: original.result,
        verdict: original.verdict, plan: original.plan, feedback: original.feedback, acceptedAt: original.acceptedAt,
        uiRetiring: undefined, uiReserved: undefined, updatedAt: now(), returnedBy: null, returnedHow: null,
        uiAssignment: { ...assignment, binding, generation: (task.uiAssignment?.generation ?? assignment.generation) + 1, addOnly: true },
        uiCheck: { ...original.uiCheck!, state: "waiting", effective: "send-to-owner", resolutionGeneration: target.resolutionGeneration,
          undoneResolution: { decisionId: undo.decisionId, resolutionGeneration: target.resolutionGeneration } } };
      const active: Run = run.status === "active" ? run : { ...run, status: "active", endedAt: null, endReason: null,
        derivedOutcome: null, outcome: null, outcomeBy: null, outcomeNote: "", closingNote: undefined, updatedAt: restored.updatedAt };
      const factoryVisit = run.itemId && run.factoryVisit && undo.visitAt ? { ...run.factoryVisit, visitAt: undo.visitAt } : run.factoryVisit;
      return { ...replaceTask(active, restored), factoryVisit, uiLedger: { ...ledger, undo: undefined, syncAwaiting: !!run.itemId,
        resolutions: ledger.resolutions.map(row => row === target ? { ...row, undone: operationId, undoneAt: restored.updatedAt } : row) } };
    });
    if (!saved.uiLedger?.resolutions.some(row => row.undone === operationId && (!decisionId || row.decisionId === decisionId))) {
      throw new Error("UI Undo not committed.");
    }
  }

  async function syncAwaiting(runId: string) {
    const work = deps.workItems;
    const snapshot = store.get(runId);
    if (!work || !snapshot?.uiLedger?.syncAwaiting) return;
    if (snapshot.stop) {
      // Stop owns the item transition. Retire only this run's stale projection, never rewrite the parked visit.
      await store.mutate(runId, run => run.uiLedger?.syncAwaiting
        ? { ...run, uiLedger: { ...run.uiLedger, syncAwaiting: false } } : run,
      { trace: false, stopOperationId: snapshot.stop.operationId });
      return;
    }
    await work.withFlowLock(async save => {
      await store.mutate(runId, async run => {
        if (!run.uiLedger?.syncAwaiting || !run.itemId) return run;
        const item = await work.get(run.itemId);
        const visit = item && currentVisit(item);
        const flow = item?.flow;
        const previous = flow?.awaiting;
        if (item && flow && !flow.takenOver && visit?.runId === runId && item.projectId === project(run)
          && (!run.factoryVisit || (visit.at === run.factoryVisit.visitAt && visit.stage === run.factoryVisit.blockId))
          && (previous?.code === "stage-run" || previous?.code === "ui-check-waiting")) {
          const holds = run.tasks.filter(task => !task.uiRetiring && task.uiCheck?.state === "waiting");
          const escalated = holds.find(task => task.uiCheck?.effective === "escalate");
          const task = escalated ?? holds.find(task => task.uiCheck?.effective === "send-to-owner");
          const at = now();
          if (task || previous.code === "ui-check-waiting") {
            const awaiting = task ? { ...previous, kind: escalated ? "escalation" as const : "stage-run" as const,
              code: "ui-check-waiting" as const, runId, at: task.uiCheck!.since }
              : { ...previous, kind: "stage-run" as const, code: "stage-run" as const, at: visit.at };
            await save(item.id, { ...flow, awaiting }, escalated ? "escalated" : "working", at);
          }
        }
        return { ...run, uiLedger: { ...run.uiLedger, syncAwaiting: false } };
      }, { trace: false });
    });
  }

  async function drain(runId: string) {
    const run = store.get(runId);
    if (!run) return;
    await flush(runId);
    for (const grant of run.uiLedger?.handoffs ?? []) {
      if (grant.delivered || !deps.handoff) continue;
      if (store.get(runId)?.factoryVisit?.visitAt !== grant.visit) throw new Error("Stale UI handoff.");
      await deps.handoff(runId, grant);
      await store.mutate(runId, current => {
        const ledger = uiLedger(current);
        const handoffs = ledger.handoffs?.map(row => row.operationId === grant.operationId ? { ...row, delivered: true } : row);
        return { ...current, uiLedger: { ...ledger, handoffs } };
      });
    }
    if (run.uiLedger?.undo?.managed) return;
    for (const row of run.uiLedger?.attempts ?? []) {
      if (row.retired || run.status === "closed" || run.stop) await cleanup(runId, row);
    }
    if (run.uiLedger?.undo) {
      await finishUiUndo(runId, run.uiLedger.undo.operationId);
      return;
    }
    if (run.status === "active" && !run.stop) {
      for (const task of run.tasks) {
        const hold = task.uiCheck;
        if (hold?.state === "waiting" && !task.uiRetiring && !hold.effective && !hold.undoneResolution) await evaluate(run, task, hold);
      }
    }
    await syncAwaiting(runId);
    await flush(runId);
  }

  function recover(runId: string): Promise<void> {
    const existing = running.get(runId);
    if (existing) return existing;
    const work = drain(runId).finally(() => running.delete(runId));
    running.set(runId, work);
    return work;
  }
  function schedule(runId: string, ms = 0) {
    if (stopped || timers.has(runId) || running.has(runId)) return;
    const run = store.get(runId);
    if (!run || (!run.uiLedger?.outbox.length && !run.uiLedger?.undo && !(deps.workItems && run.uiLedger?.syncAwaiting)
      && !(run.status === "active" && !run.stop
      && run.tasks.some(task => task.uiCheck?.state === "waiting" && !task.uiCheck.effective))
      && !(deps.handoff && run.uiLedger?.handoffs?.some(intent => !intent.delivered))
      && !run.uiLedger?.attempts.some(row => row.receipt && !row.cleaned))) return;
    const timer = setTimeout(async () => {
      timers.delete(runId);
      try {
        await recover(runId);
        failures.delete(runId);
        schedule(runId, 1000);
      } catch (error) {
        deps.log(`UI check recovery pending for ${runId}: ${String(error)}`);
        const count = Math.min(7, 1 + (failures.get(runId) ?? 0));
        failures.set(runId, count);
        schedule(runId, Math.min(30000, 250 * 2 ** (count - 1)));
      }
    }, ms);
    timer.unref();
    timers.set(runId, timer);
  }
  function stop() {
    stopped = true;
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
  }

  return { resolveUiCheck, uiCheckCards, evidenceVerdict, recover, schedule, stop, commitUiRelease, beginUiUndo, reconcileUiUndo, finishUiUndo };
}
