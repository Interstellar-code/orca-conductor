import type { z } from "zod";
import { FactorySettingsSchema, type FactorySettings } from "./factory-settings";

export const PATCHABLE_PATHS = {
  "intake.github.enabled": "intake",
  "intake.github.label": "intake",
  "intake.github.repository": "intake",
  "intake.manual.enabled": "intake",
} as const;

export const HIDDEN_SECTIONS = {
  capacity: "F17",
  notifications: "F18",
  archive: "F15.2",
  agents: "F16",
  skills: "F19",
  commands: "F20",
  uitest: "F21",
  gates: "F15.2",
  decisions: "F15.2",
} as const;

export interface SettingsIssue {
  path: string;
  code: "required" | "too_short" | "too_long" | "bad_format" | "out_of_range" | "not_allowed" | "unknown_path";
}

export const REMOVE = Symbol("remove setting");
type SettingsDocument = z.input<typeof FactorySettingsSchema>;
type PatchablePath = keyof typeof PATCHABLE_PATHS;
type PatchValidation = { ok: true; settings: FactorySettings } | { ok: false; issues: SettingsIssue[] };

const labelPath = "intake.github.label";
const repositoryPath = "intake.github.repository";

function isPatchable(path: string): path is PatchablePath {
  return Object.hasOwn(PATCHABLE_PATHS, path);
}

// The result is a draft, not a parsed document: REMOVE must leave the key absent.
export function applyPatch(settings: SettingsDocument, path: string, value: unknown): unknown {
  if (!isPatchable(path)) throw new Error("Unregistered Settings path");
  const [, source, key] = path.split(".") as ["intake", "github" | "manual", string];
  const current = settings.intake?.[source];
  if (value === REMOVE && (!current || !Object.hasOwn(current, key))) return settings;

  const fields: Record<string, unknown> = { ...current };
  if (value === REMOVE) delete fields[key];
  else fields[key] = value;
  return { ...settings, intake: { ...settings.intake, [source]: fields } };
}

function settingsIssueCode(issue: z.core.$ZodIssue): SettingsIssue["code"] {
  switch (issue.code) {
    case "too_small": return issue.origin === "number" ? "out_of_range" : "too_short";
    case "too_big": return issue.origin === "number" ? "out_of_range" : "too_long";
    case "unrecognized_keys": return "unknown_path";
    case "invalid_value":
    case "custom": return "not_allowed";
    default: return "bad_format";
  }
}

export function validateSettingsPatch(current: SettingsDocument, path: string, value: unknown): PatchValidation {
  if (!isPatchable(path)) return { ok: false, issues: [{ path, code: "unknown_path" }] };
  if (value === undefined) return { ok: false, issues: [{ path, code: "required" }] };
  if (path === labelPath && typeof value === "string") value = value.trim();
  if (path === repositoryPath && value === "") value = null;

  const parsed = FactorySettingsSchema.safeParse(applyPatch(current, path, value));
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.map((issue) => ({
      path: issue.path.join("."), code: settingsIssueCode(issue),
    })) };
  }
  if (path === labelPath && typeof value === "string" && value.includes(",")) {
    return { ok: false, issues: [{ path, code: "not_allowed" }] };
  }
  return { ok: true, settings: parsed.data };
}

export function settingsMessage({ path, code }: SettingsIssue): {
  key: `board.settings.err.${SettingsIssue["code"]}`;
  params?: Record<string, string | number>;
} {
  const key = `board.settings.err.${code}` as const;
  if (path === labelPath && (code === "too_short" || code === "too_long")) return { key, params: { min: 1, max: 50 } };
  if (path === repositoryPath && code === "bad_format") return { key, params: { example: "Interstellar-code/orca-conductor" } };
  return { key };
}
