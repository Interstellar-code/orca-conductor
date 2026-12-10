import { createHash, randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, mkdir, readFile, realpath, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { defaultFactorySettings, FactorySettingsSchema, type FactorySettings, type RoutingRule } from "../shared/factory-settings";
import { validateStateFile } from "../shared/paths";
import { PROJECT_DIR } from "../shared/team";
import { isTimestamp } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";
import { acquireWorkLock, WorkLockBusyError } from "./work-lock";

const messages = {
  invalid_json: "Factory settings are not valid JSON.",
  invalid_settings: "Factory settings do not match the v1 schema.",
  unsupported_version: "Factory settings version is not supported by this worker.",
  read_failed: "Cannot read factory settings at this path.",
  write_failed: "Cannot save factory settings at this path.",
  invalid_routing_target: "A new or changed routing rule points to a missing flow or block.",
  event_failed: "Factory settings were saved, but their activity could not be confirmed. Retry the save.",
};

export type FactorySettingsErrorCode = keyof typeof messages;
export type FactorySettingsError<Code extends FactorySettingsErrorCode = FactorySettingsErrorCode> = {
  code: Code;
  path: string;
  message: string;
};

type Failure<Code extends FactorySettingsErrorCode = FactorySettingsErrorCode> = {
  ok: false;
  error: FactorySettingsError<Code>;
};
type ReadErrorCode = Exclude<FactorySettingsErrorCode, "write_failed" | "invalid_routing_target" | "event_failed">;
type Saved = { ok: true; path: string; settings: FactorySettings };
export type FactorySettingsReadResult = (Saved & { source: "file" | "defaults" }) | Failure<ReadErrorCode>;
export type FactorySettingsSaveResult = (Saved & { source: "file" | "defaults" }) | Failure;

interface SaveOptions {
  validateTarget?: (target: RoutingRule["goesTo"]) => Promise<boolean>;
  audit?: SettingsSaveAudit;
}

interface SettingsSaveAudit {
  namespace: string;
  projectId: string;
  append(intent: Pick<SettingsSaveIntent, "operationId" | "at" | "projectId">): Promise<unknown>;
}

const settingsIntentSchema = z.strictObject({
  version: z.literal(1),
  operationId: z.uuid(),
  projectId: z.string().min(1),
  at: z.string().refine(isTimestamp),
  file: z.strictObject({ dev: z.string(), ino: z.string(), birth: z.string() }),
  committed: z.boolean(),
});
type SettingsSaveIntent = z.infer<typeof settingsIntentSchema>;

type SettingsSaveStep = { result: FactorySettingsSaveResult; intent?: undefined }
  | { result?: FactorySettingsSaveResult; intent: SettingsSaveIntent };

type Location = { ok: true; path: string; directory: BigIntStats } | Failure<"read_failed">;
type Inspection = { ok: true; settings: FactorySettings } | { ok: true; projectDirMissing: boolean } | Failure<ReadErrorCode>;

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const pendingSaves = new Map<string, Promise<FactorySettingsSaveResult>>();
const settingsPath = (root: string) => join(root, PROJECT_DIR, "factory.json");

function failure<Code extends FactorySettingsErrorCode>(code: Code, path: string): Failure<Code> {
  return { ok: false, error: { code, path, message: messages[code] } };
}

function validateSettings(input: unknown): FactorySettings | "unsupported_version" | "invalid_settings" {
  if (input !== null && typeof input === "object" && !Array.isArray(input) && "version" in input
    && Number.isInteger(input.version) && input.version !== 1) {
    return "unsupported_version";
  }
  const parsed = FactorySettingsSchema.safeParse(input);
  return parsed.success ? parsed.data : "invalid_settings";
}

async function locate(root: string): Promise<Location> {
  let resolved = root;
  try {
    resolved = await realpath(root);
    const directory = await stat(resolved, { bigint: true });
    if (directory.isDirectory()) return { ok: true, path: settingsPath(resolved), directory };
  } catch {
    // Report the resolved path if only the directory check failed.
  }
  return failure("read_failed", settingsPath(resolved));
}

async function lstatIfPresent(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function inspect(path: string): Promise<Inspection> {
  let bytes: Buffer;
  try {
    const projectDir = await lstatIfPresent(dirname(path));
    if (!projectDir) return { ok: true, projectDirMissing: true };
    if (!projectDir.isDirectory()) return failure("read_failed", path);
    const file = await lstatIfPresent(path);
    if (!file) return { ok: true, projectDirMissing: false };
    if (!file.isFile()) return failure("read_failed", path);
    bytes = await readFile(path);
  } catch {
    return failure("read_failed", path);
  }

  let input: unknown;
  try {
    input = JSON.parse(decoder.decode(bytes));
  } catch {
    return failure("invalid_json", path);
  }
  const settings = validateSettings(input);
  return typeof settings === "string" ? failure(settings, path) : { ok: true, settings };
}

export async function readFactorySettings(root: string): Promise<FactorySettingsReadResult> {
  const location = await locate(root);
  if (!location.ok) return location;
  const { path } = location;
  const current = await inspect(path);
  if (!current.ok) return current;
  if ("settings" in current) return { ok: true, path, settings: current.settings, source: "file" };
  return { ok: true, path, settings: defaultFactorySettings(), source: "defaults" };
}

async function saveAt(
  path: string, settings: FactorySettings, options: SaveOptions, beforeReplace?: (stagedFile: string) => Promise<void>,
): Promise<FactorySettingsSaveResult> {
  const current = await inspect(path);
  if (!current.ok) return current;
  const source = "settings" in current ? "file" : "defaults";
  const previous = "settings" in current ? current.settings : defaultFactorySettings();
  if (isDeepStrictEqual(previous, settings)) return { ok: true, path, source, settings: previous };
  const oldRules = new Map(previous.routing.rules.map((rule) => [rule.id, rule]));
  for (const rule of settings.routing.rules) {
    if (isDeepStrictEqual(oldRules.get(rule.id), rule)) continue;
    if (!await options.validateTarget?.(rule.goesTo)) return failure("invalid_routing_target", path);
  }
  try {
    if ("projectDirMissing" in current && current.projectDirMissing) await mkdir(dirname(path));
    await writeAtomic(path, JSON.stringify(settings, null, 2) + "\n", beforeReplace);
  } catch {
    return failure("write_failed", path);
  }
  return { ok: true, path, settings, source: "file" };
}

async function fileIdentity(path: string): Promise<SettingsSaveIntent["file"] | undefined> {
  try {
    const stat = await lstat(path, { bigint: true });
    if (stat.isFile()) return { dev: String(stat.dev), ino: String(stat.ino), birth: String(stat.birthtimeNs) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function readIntent(path: string): Promise<SettingsSaveIntent | undefined> {
  if (validateStateFile(path)) return settingsIntentSchema.parse(JSON.parse(await readFile(path, "utf8")));
}

async function withAuditLock<T>(namespace: string, work: () => Promise<T>): Promise<T> {
  const lock = await acquireWorkLock(namespace, { stateRoot: dirname(namespace) });
  try {
    return await work();
  } finally {
    await lock.release();
  }
}

async function saveWithAudit(path: string, settings: FactorySettings, options: SaveOptions, audit: SettingsSaveAudit): Promise<FactorySettingsSaveResult> {
  const journal = join(audit.namespace, `settings-save-${createHash("sha256").update(path).digest("hex")}.json`);
  for (;;) {
    const step = await withAuditLock(audit.namespace, async (): Promise<SettingsSaveStep> => {
      let pending: SettingsSaveIntent | undefined;
      try {
        pending = await readIntent(journal);
        if (pending && !pending.committed && !isDeepStrictEqual(pending.file, await fileIdentity(path))) {
          // A byte-for-byte identical edit is not evidence that our staged file landed.
          await unlink(journal);
          pending = undefined;
        }
      } catch {
        return { result: failure("read_failed", path) };
      }

      const prepared: { intent?: SettingsSaveIntent } = {};
      let result: FactorySettingsSaveResult | undefined;
      if (!pending) {
        result = await saveAt(path, settings, options, async (stagedFile) => {
          const file = await fileIdentity(stagedFile);
          if (!file) throw new Error("Missing staged settings file.");
          const intent: SettingsSaveIntent = {
            version: 1, operationId: randomUUID(), at: new Date().toISOString(),
            projectId: audit.projectId, file, committed: false,
          };
          await writeAtomic(journal, `${JSON.stringify(intent)}\n`);
          prepared.intent = intent;
        });
        if (!result.ok || !prepared.intent) return { result };
        pending = prepared.intent;
      }
      if (!pending.committed) {
        pending.committed = true;
        try {
          await writeAtomic(journal, `${JSON.stringify(pending)}\n`);
        } catch {
          return { result: failure("event_failed", path) };
        }
      }
      return { result, intent: pending };
    });

    if (!step.intent) return step.result;
    const intent = step.intent;
    try {
      // appendOnce acquires the same namespace lock; never call it while holding that lock.
      await audit.append(intent);
      await withAuditLock(audit.namespace, async () => {
        if ((await readIntent(journal))?.operationId === intent.operationId) await unlink(journal);
      });
    } catch (error) {
      if (error instanceof WorkLockBusyError) throw error;
      return failure("event_failed", path);
    }
    if (step.result) return step.result;
  }
}

export async function saveFactorySettings(root: string, input: unknown, options: SaveOptions = {}): Promise<FactorySettingsSaveResult> {
  const settings = validateSettings(input);
  if (typeof settings === "string") return failure(settings, settingsPath(root));
  const location = await locate(root);
  if (!location.ok) return location;
  const { path, directory: { dev, ino } } = location;
  const key = `${dev}:${ino}`;
  const previous = pendingSaves.get(key);
  const work = () => options.audit ? saveWithAudit(path, settings, options, options.audit) : saveAt(path, settings, options);
  const next = previous ? previous.then(work, work) : work();
  pendingSaves.set(key, next);
  try {
    return await next;
  } finally {
    if (pendingSaves.get(key) === next) pendingSaves.delete(key);
  }
}
