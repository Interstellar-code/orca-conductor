import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { checkEvidenceFile, evidenceInput, RECORDING_AVAILABLE, RECORDING_MAX_BYTES, RUN_MAX_BYTES, RUN_MAX_ITEMS, type EvidenceView } from "../shared/evidence";
import type { Role } from "../shared/team";
import { testerSource, type UiTestSettings } from "../shared/uitest";
import { REOPEN_RUN_ID } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";

const execute = promisify(execFile);
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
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
      if (kind === "image") {
        const thumb = join(dir, `${id}.thumb.jpg`);
        try {
          await execute("/usr/bin/sips", ["-s", "format", "jpeg", "-Z", "320", path, "--out", thumb], { timeout: 10000 });
          const handle = await open(thumb, readFlags);
          try { await handle.chmod(0o600); } finally { await handle.close(); }
        } catch (error) {
          await rm(thumb, { force: true });
          log(`Evidence thumbnail failed for ${runId}/${id}.`);
          throw error;
        }
      }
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
    const { runId, taskId, check, settings } = attempt;
    const source = testerSource(role, settings);
    if (!source) return null;
    const record = await index(runId);
    if (record && record.projectId !== attempt.projectId) throw new Error("Evidence project mismatch.");
    const rows = record?.items.filter(item => item.taskId === taskId && item.check === check) ?? [];
    const images = rows.filter(item => item.kind === "image");
    const show = settings.evidence.onApproval;
    const clip = show && RECORDING_AVAILABLE && settings.evidence.recording && rows.find(item => item.kind === "recording" && item.failed);
    return {
      items: show ? images.map(({ id, label, step, failed, check }) => ({ id, label, step, failed, check })) : [],
      total: images.length, source, recording: clip && clip.seconds ? { id: clip.id, seconds: clip.seconds } : null,
      failedStep: show ? rows.find(item => item.failed && item.step !== null)?.step ?? null : null,
    };
  }

  async function read(runId: string, id: string, thumbnail = false) {
    const item = (await list(runId)).find(item => item.id === id);
    if (!item || (thumbnail && item.kind !== "image")) throw new Error("Unknown evidence id.");
    const dir = await folder(runId);
    return verifiedFile(join(dir, thumbnail ? `${id}.thumb.jpg` : item.name), [await realpath(dir)], RECORDING_MAX_BYTES);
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
