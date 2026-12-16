import type { z } from "zod";
import { FactorySettingsSchema, type FactorySettings } from "./factory-settings";

export const PATCHABLE_PATHS = {
  "intake.github.enabled": "intake",
  "intake.github.label": "intake",
  "intake.github.repository": "intake",
  "intake.manual.enabled": "intake",
  "archive.keepDays": "archive",
  "archive.keepAtLeast": "archive",
  "gates.planApproval": "gates",
  "gates.reworkLimit": "gates",
  "gates.escalateAfterHours": "gates",
  "decisions.route.fallback": "decisions",
  "decisions.plancheck.fallback": "decisions",
  "decisions.exit.fallback": "decisions",
  "decisions.cmdcheck.fallback": "decisions",
  "decisions.uicheck.fallback": "decisions",
  "decisions.docscheck.fallback": "decisions",
  "decisions.rolestart.fallback": "decisions",
} as const;

export const HIDDEN_SECTIONS = {
  capacity: "F17",
  notifications: "F18",
  agents: "F16",
  skills: "F19",
  commands: "F20",
  uitest: "F21",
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
  const parts = path.split(".");
  const update = (object: Record<string, unknown>, index: number): Record<string, unknown> => {
    const key = parts[index]!;
    if (index === parts.length - 1) {
      if (value === REMOVE && !Object.hasOwn(object, key)) return object;
      const next = { ...object };
      if (value === REMOVE) delete next[key];
      else next[key] = value;
      return next;
    }
    const current = object[key] as Record<string, unknown> | undefined;
    if (!current && value === REMOVE) return object;
    const child = update(current ?? {}, index + 1);
    if (child === current) return object;
    const next = { ...object };
    if (value === REMOVE && !Object.keys(child).length) delete next[key];
    else next[key] = child;
    return next;
  };
  return update(settings as Record<string, unknown>, 0);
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

export type SettingsPatch = { path: string; value: unknown };

export function validateSettingsPatch(current: SettingsDocument, path: string, value: unknown): PatchValidation {
  return validateSettingsPatches(current, [{ path, value }]);
}

export function validateSettingsPatches(current: SettingsDocument, patches: readonly SettingsPatch[]): PatchValidation {
  let draft: SettingsDocument = current;
  const seen = new Set<string>();
  for (const patch of patches) {
    const { path } = patch;
    let { value } = patch;
    if (!isPatchable(path) || seen.has(path)) return { ok: false, issues: [{ path, code: "unknown_path" }] };
    seen.add(path);
    if (value === undefined) return { ok: false, issues: [{ path, code: "required" }] };
    if (path === labelPath && typeof value === "string") {
      const label = value.trim();
      if (label.includes(",")) return { ok: false, issues: [{ path, code: "not_allowed" }] };
      value = label;
    }
    if (path === repositoryPath && value === "") value = null;
    draft = applyPatch(draft, path, value) as SettingsDocument;
  }
  const parsed = FactorySettingsSchema.safeParse(draft);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.map((issue) => ({
      path: issue.path.join("."), code: settingsIssueCode(issue),
    })) };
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
