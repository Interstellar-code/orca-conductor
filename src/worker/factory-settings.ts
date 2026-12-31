import { createHash, randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { checkFactoryRefs, defaultFactorySettings, FactorySettingsSchema, M5_SETTINGS_KEYS, routingConditionKey, RoutingRuleSchema, type FactorySettings, type RoutingRule } from "../shared/factory-settings";
import { validateStateFile } from "../shared/paths";
import { PROJECT_DIR } from "../shared/team";
import { isTimestamp } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";
import { acquireWorkLock, SHARED_SAVE_WAIT_MS, WorkLockBusyError } from "./work-lock";

const messages = {
  invalid_json: "Factory settings are not valid JSON.",
  invalid_settings: "Factory settings do not match the v1 schema.",
  unsupported_version: "Factory settings version is not supported by this worker.",
  read_failed: "Cannot read factory settings at this path.",
  write_failed: "Cannot save factory settings at this path.",
  invalid_routing_target: "A new or changed routing rule points to a missing flow or block.",
  duplicate_routing_condition: "A new or changed routing rule duplicates another condition.",
  routing_rule_not_found: "The routing rule no longer exists.",
  stale_revision: "Factory settings changed. Read the latest revision and retry.",
  jev_model_unavailable: "Refresh the Jev model list in the Conductor sidebar before changing the model.",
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
type ReadErrorCode = "read_failed" | "invalid_json" | "invalid_settings" | "unsupported_version";
type Saved = { ok: true; path: string; settings: FactorySettings; revision: string };
export type FactorySettingsReadResult = (Saved & { source: "file" | "defaults" }) | Failure<ReadErrorCode>;
export type FactorySettingsSaveResult = (Saved & { source: "file" | "defaults" }) | Failure;

export type JevModelSelection = <T>(model: string, requireTest: boolean, commit: (current: () => boolean) => Promise<T>, expectedGeneration?: string) => Promise<T | undefined>;

export function selectedJevModel(previous: FactorySettings, settings: FactorySettings) {
  const model = settings.jev?.model?.trim();
  if (!model || model === "rules") return;
  if (model !== previous.jev?.model?.trim() || (settings.jev?.enabled && !previous.jev?.enabled)) return model;
}

export interface SettingsWriteOptions {
  validateTarget?: (target: RoutingRule["goesTo"]) => Promise<boolean>;
  audit?: SettingsSaveAudit;
  expectedRevision?: string;
  recheck?: () => Promise<void>;
  withJevModelSelection?: JevModelSelection;
  commandJudgeGeneration?: string;
}

type SettingsEdit = (current: FactorySettings) => FactorySettings | "routing_rule_not_found" | "invalid_settings";
export type RoutingEdit = { action: "add"; rule: unknown } | { action: "remove"; id: string } | { action: "move"; id: string; toIndex: number };

interface SettingsSaveAudit {
  namespace: string;
  projectId: string;
  removal?: { commandId: string; operationId: string };
  settleRemoval?(projectId: string, commandId: string, committed: boolean, operationId: string): Promise<void>;
  section?: "intake";
  append(intent: Pick<SettingsSaveIntent, "operationId" | "at" | "projectId" | "section">): Promise<unknown>;
}

const settingsIntentSchema = z.strictObject({
  version: z.literal(1),
  operationId: z.uuid(),
  projectId: z.string().min(1),
  removalId: z.string().min(1).optional(),
  priorRevision: z.string().min(1).optional(),
  section: z.literal("intake").optional(),
  at: z.string().refine(isTimestamp),
  file: z.strictObject({ dev: z.string(), ino: z.string(), birth: z.string() }),
  committed: z.boolean(),
});
type SettingsSaveIntent = z.infer<typeof settingsIntentSchema>;

type SettingsSaveStep = { result: FactorySettingsSaveResult; intent?: undefined }
  | { result?: FactorySettingsSaveResult; intent: SettingsSaveIntent; aborted?: boolean };

type Location = { ok: true; path: string; directory: BigIntStats } | Failure<"read_failed">;
type Inspection = { ok: true; settings: FactorySettings; revision: string } | { ok: true; projectDirMissing: boolean } | Failure<ReadErrorCode>;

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
    return await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function revisionOf(bytes: string | Buffer, file: Pick<BigIntStats, "dev" | "ino" | "birthtimeNs">): string {
  return createHash("sha256").update(`${file.dev}:${file.ino}:${file.birthtimeNs}:`).update(bytes).digest("hex");
}

async function inspect(path: string): Promise<Inspection> {
  let bytes: Buffer;
  let revision: string;
  try {
    const projectDir = await lstatIfPresent(dirname(path));
    if (!projectDir) return { ok: true, projectDirMissing: true };
    if (!projectDir.isDirectory()) return failure("read_failed", path);
    const file = await lstatIfPresent(path);
    if (!file) return { ok: true, projectDirMissing: false };
    if (!file.isFile()) return failure("read_failed", path);
    bytes = await readFile(path);
    const after = await lstatIfPresent(path);
    if (!after || file.dev !== after.dev || file.ino !== after.ino || file.birthtimeNs !== after.birthtimeNs
      || file.mtimeNs !== after.mtimeNs || file.size !== after.size) return failure("read_failed", path);
    revision = revisionOf(bytes, file);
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
  return typeof settings === "string" ? failure(settings, path) : { ok: true, settings, revision };
}

export async function readFactorySettings(root: string): Promise<FactorySettingsReadResult> {
  const location = await locate(root);
  if (!location.ok) return location;
  const { path } = location;
  const current = await inspect(path);
  if (!current.ok) return current;
  if ("settings" in current) return { ...current, path, source: "file" };
  return { ok: true, path, settings: defaultFactorySettings(), source: "defaults", revision: "defaults" };
}

async function saveAt(
  path: string, edit: SettingsEdit, options: SettingsWriteOptions, beforeReplace?: (stagedFile: string) => Promise<void>,
): Promise<FactorySettingsSaveResult> {
  const current = await inspect(path);
  if (!current.ok) return current;
  const source = "settings" in current ? "file" : "defaults";
  const previous = "settings" in current ? current.settings : defaultFactorySettings();
  const revision = "revision" in current ? current.revision : "defaults";
  if (options.expectedRevision !== undefined && options.expectedRevision !== revision) return failure("stale_revision", path);
  await options.recheck?.();
  const changed = edit(previous);
  if (typeof changed === "string") return failure(changed, path);
  const settings = validateSettings(changed);
  if (typeof settings === "string") return failure(settings, path);
  if (isDeepStrictEqual(previous, settings)) return { ok: true, path, source, settings: previous, revision };
  // Match each existing issue once, ignoring tester order but not app vs tester use.
  const issues = checkFactoryRefs(settings);
  if (issues.length) {
    const existing = checkFactoryRefs(previous);
    for (const { code, id, path: field } of issues) {
      const match = existing.findIndex(issue => issue.code === code && issue.id === id && issue.path[1] === field[1]);
      if (match < 0) return failure("invalid_settings", path);
      existing.splice(match, 1);
    }
  }
  const oldRules = new Map(previous.routing.rules.map((rule) => [rule.id, rule]));
  const conditionCounts = new Map<string, number>();
  for (const { when } of settings.routing.rules) {
    const key = routingConditionKey(when);
    conditionCounts.set(key, (conditionCounts.get(key) ?? 0) + 1);
  }
  for (const rule of settings.routing.rules) {
    if (isDeepStrictEqual(oldRules.get(rule.id), rule)) continue;
    if ((conditionCounts.get(routingConditionKey(rule.when)) ?? 0) > 1) return failure("duplicate_routing_condition", path);
    if (!await options.validateTarget?.(rule.goesTo)) return failure("invalid_routing_target", path);
  }
  const write = (currentModel?: () => boolean) => replaceSettings(path, current, options, settings, revision, beforeReplace, currentModel);
  if (options.commandJudgeGeneration !== undefined) {
    const model = settings.jev?.model?.trim();
    if (!settings.jev?.enabled || !model || model === "rules") return failure("jev_model_unavailable", path);
    return await options.withJevModelSelection?.(model, true, write, options.commandJudgeGeneration) ?? failure("jev_model_unavailable", path);
  }
  const model = selectedJevModel(previous, settings);
  if (!model) return write();
  return await options.withJevModelSelection?.(model, settings.jev?.enabled === true, write) ?? failure("jev_model_unavailable", path);
}

async function replaceSettings(
  path: string, current: Extract<Inspection, { ok: true }>, options: SettingsWriteOptions,
  settings: FactorySettings, revision: string, beforeReplace?: (stagedFile: string) => Promise<void>, currentModel?: () => boolean,
): Promise<FactorySettingsSaveResult> {
  await options.recheck?.();
  let writtenRevision = "";
  let checking = false;
  let refused: Failure | undefined;
  try {
    if ("projectDirMissing" in current && current.projectDirMissing) await mkdir(dirname(path));
    const directory = await lstat(dirname(path), { bigint: true });
    if (!directory.isDirectory()) return failure("read_failed", path);
    const document: Partial<FactorySettings> = { ...settings };
    for (const key of M5_SETTINGS_KEYS) {
      if (isDeepStrictEqual(settings[key], FactorySettingsSchema.shape[key].parse(undefined))) delete document[key];
    }
    const json = JSON.stringify(document, null, 2) + "\n";
    await writeAtomic(path, json, async (stagedFile) => {
      writtenRevision = revisionOf(json, await lstat(stagedFile, { bigint: true }));
      await beforeReplace?.(stagedFile);
      checking = true;
      await options.recheck?.();
      checking = false;
      const [latest, parent, staged] = await Promise.all([
        inspect(path), lstat(dirname(path), { bigint: true }), inspect(stagedFile),
      ]);
      if (!latest.ok) refused = latest;
      else if (("revision" in latest ? latest.revision : "defaults") !== revision
        || directory.dev !== parent.dev || directory.ino !== parent.ino || directory.birthtimeNs !== parent.birthtimeNs
        || !staged.ok || !("revision" in staged) || staged.revision !== writtenRevision) refused = failure("stale_revision", path);
      if (!refused && currentModel && !currentModel()) refused = failure("jev_model_unavailable", path);
      if (refused) throw new Error(refused.error.message);
    }, !!options.audit?.removal);
  } catch (error) {
    if (checking) throw error;
    if (options.audit?.removal && writtenRevision && !refused) {
      const after = await inspect(path);
      if (!after.ok || ("revision" in after && after.revision === writtenRevision)) return failure("event_failed", path);
    }
    return refused ?? failure("write_failed", path);
  }
  return { ok: true, path, settings, source: "file", revision: writtenRevision };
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
  const lock = await acquireWorkLock(namespace, { stateRoot: dirname(namespace), waitMs: SHARED_SAVE_WAIT_MS });
  try {
    return await work();
  } finally {
    await lock.release();
  }
}

const auditPath = (namespace: string, path: string) => join(namespace, `settings-save-${createHash("sha256").update(path).digest("hex")}.json`);

export async function removalAuditProjects(namespace: string) {
  const projects = new Set<string>();
  for (const name of await readdir(namespace)) if (/^settings-save-[a-f0-9]{64}\.json$/.test(name)) {
    const intent = await readIntent(join(namespace, name));
    if (intent?.removalId) projects.add(intent.projectId);
  }
  return projects;
}

export async function recoverRemovalAudit(root: string, audit: SettingsSaveAudit) {
  const location = await locate(root);
  if (!location.ok) throw new Error(location.error.message);
  const intent = await readIntent(auditPath(audit.namespace, location.path));
  if (!intent?.removalId) return;
  const replay = await updateFactorySettings(root, current => current, { audit });
  if (!replay.ok) throw new Error("Command removal recovery could not verify the settings save.");
}

async function saveWithAudit(path: string, edit: SettingsEdit, options: SettingsWriteOptions, audit: SettingsSaveAudit): Promise<FactorySettingsSaveResult> {
  const journal = auditPath(audit.namespace, path);
  for (;;) {
    const step = await withAuditLock(audit.namespace, async (): Promise<SettingsSaveStep> => {
      let pending: SettingsSaveIntent | undefined;
      try {
        pending = await readIntent(journal);
        if (pending && !pending.committed && !isDeepStrictEqual(pending.file, await fileIdentity(path))) {
          // A byte-for-byte identical edit is not evidence that our staged file landed.
          if (pending.removalId) {
            const current = await inspect(path);
            if (current.ok && "revision" in current && current.revision === pending.priorRevision) return { intent: pending, aborted: true };
            return { result: failure("read_failed", path) };
          }
          await unlink(journal);
          pending = undefined;
        }
      } catch {
        return { result: failure("read_failed", path) };
      }

      const prepared: { intent?: SettingsSaveIntent } = {};
      let result: FactorySettingsSaveResult | undefined;
      if (!pending) {
        try {
          result = await saveAt(path, edit, options, async (stagedFile) => {
            const file = await fileIdentity(stagedFile);
            if (!file) throw new Error("Missing staged settings file.");
            const intent: SettingsSaveIntent = {
              version: 1, operationId: audit.removal?.operationId ?? randomUUID(), at: new Date().toISOString(),
              projectId: audit.projectId, section: audit.section, file, committed: false,
              ...(audit.removal && { removalId: audit.removal.commandId, priorRevision: options.expectedRevision }),
            };
            await writeAtomic(journal, `${JSON.stringify(intent)}\n`, undefined, !!audit.removal);
            prepared.intent = intent;
          });
        } finally {
          // A lost rename acknowledgement is not proof of failure. Keep the landed file's intent for replay.
          if (!result?.ok && result?.error.code !== "event_failed" && prepared.intent
            && !isDeepStrictEqual(prepared.intent.file, await fileIdentity(path))) await unlink(journal);
        }
        if (!result.ok || !prepared.intent) return { result };
        pending = prepared.intent;
      }
      if (!pending.committed) {
        pending.committed = true;
        try {
          await writeAtomic(journal, `${JSON.stringify(pending)}\n`, undefined, !!pending.removalId);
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
      if (intent.removalId) {
        if (!audit.settleRemoval || intent.projectId !== audit.projectId) return failure("event_failed", path);
        await audit.settleRemoval(intent.projectId, intent.removalId, !step.aborted, intent.operationId);
      }
      if (!step.aborted) await audit.append(intent);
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

export async function saveFactorySettings(
  root: string, input: unknown, options: SettingsWriteOptions & { expectedRevision: string },
): Promise<FactorySettingsSaveResult> {
  const settings = validateSettings(input);
  if (typeof settings === "string") return failure(settings, settingsPath(root));
  return updateFactorySettings(root, () => settings, options);
}

export function editRoutingRules(root: string, edit: RoutingEdit, options: SettingsWriteOptions): Promise<FactorySettingsSaveResult> {
  return updateFactorySettings(root, (current) => {
    const rules = current.routing.rules.slice();
    if (edit.action === "add") {
      const rule = RoutingRuleSchema.safeParse(edit.rule);
      if (!rule.success) return "invalid_settings";
      rules.push(rule.data);
    } else {
      const index = rules.findIndex(({ id }) => id === edit.id);
      if (index < 0) return "routing_rule_not_found";
      if (edit.action === "move" && (!Number.isInteger(edit.toIndex) || edit.toIndex < 0 || edit.toIndex >= rules.length)) return "invalid_settings";
      const [rule] = rules.splice(index, 1);
      if (edit.action === "move") rules.splice(edit.toIndex, 0, rule);
    }
    return { ...current, routing: { rules } };
  }, options);
}

export async function updateFactorySettings(root: string, edit: SettingsEdit, options: SettingsWriteOptions = {}): Promise<FactorySettingsSaveResult> {
  const location = await locate(root);
  if (!location.ok) return location;
  const { path, directory: { dev, ino } } = location;
  const key = `${dev}:${ino}`;
  const previous = pendingSaves.get(key);
  const work = () => options.audit ? saveWithAudit(path, edit, options, options.audit) : saveAt(path, edit, options);
  const next = previous ? previous.then(work, work) : work();
  pendingSaves.set(key, next);
  try {
    return await next;
  } finally {
    if (pendingSaves.get(key) === next) pendingSaves.delete(key);
  }
}
