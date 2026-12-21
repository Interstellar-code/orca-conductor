import type { z } from "zod";
import { defaultFactorySettings, FactorySettingsSchema, resolveDecisionPoints, workstreamIdSchema, type FactorySettings } from "./factory-settings";
import { isJevPoint, resolvePoint } from "./jev";
import { modelLabel } from "./limit-model-label";
import { allTesters, BUILTIN_TESTERS, RECORDING_AVAILABLE, UITEST_DEFAULTS, type UiTester } from "./uitest";

export type SettingsPath = readonly string[];
export interface SettingsPathEntry {
  path: readonly (string | ((segment: string) => boolean))[];
  section: string;
  label(path: SettingsPath): string;
  valueText(value: unknown, path: SettingsPath): string;
}
const text = (value: unknown): string => Array.isArray(value) ? (value.length ? value.join(", ") : "None") : value === null || value === undefined ? "None" : typeof value === "boolean" ? (value ? "On" : "Off") : String(value);
const decisionValues: Record<string, string> = { "send-to-owner": "Sent to you", "team-lead": "Team lead decides", hold: "Hold the item for you", escalate: "Escalate to you" };
export const STUCK_FALLBACK_CHOICES = ["escalate", "hold"] as const;
export const SETTINGS_TITLES: Record<string, string> = { automations: "Automations", intake: "Intake", archive: "Archive", capacity: "Capacity", notifications: "Notifications", skills: "Skills", agents: "Agents", gates: "Gates and guardrails", decisions: "Decisions", commands: "Commands", uitest: "UI testing" };
const agentNames: Record<string, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini", opencode: "OpenCode", omp: "OMP" };
const agentId = FactorySettingsSchema.shape.agents.unwrap().keyType;
const agentSegment = (segment: string) => agentId.safeParse(segment).success;
const fallbackModelKey = FactorySettingsSchema.shape.fallbacks.unwrap().keyType;
const policyValues: Record<string, string> = {
  switch: "Switch now", "wait-or-switch": "Wait if reset is soon, else switch", ask: "Ask me",
};
const days = (value: unknown) => value === null ? "Forever" : `${value} days`;
const duration = (value: unknown) => typeof value === "number" && value % 24 === 0 ? `${value / 24} ${value / 24 === 1 ? "day" : "days"}` : `${value} h`;
const defaults = defaultFactorySettings();
const decisionPaths = resolveDecisionPoints(defaults).flatMap<SettingsPathEntry>(({ id, name, fallback }) => {
  if (!isJevPoint(id)) return [];
  const paths: SettingsPathEntry[] = [
    { path: ["decisions", id, "mode"], section: "decisions", label: () => `${name} · Mode`,
      valueText: value => value === "decide" ? "Decide when sure" : value === "advise" ? "Advise" : value === "off" ? "Off" : "Default" },
    { path: ["decisions", id, "threshold"], section: "decisions", label: () => `${name} · Sure at`,
      valueText: value => (typeof value === "number" ? value : resolvePoint(id, defaults).threshold).toFixed(2) },
  ];
  if (fallback !== null) paths.push({
    path: ["decisions", id, "fallback"], section: "decisions", label: () => name,
    valueText: value => decisionValues[String(value ?? fallback)] ?? text(value),
  });
  return paths;
});
export const PATCHABLE_PATHS: readonly SettingsPathEntry[] = [
  { path: ["capacity", "itemsInFlight"], section: "capacity", label: () => "Items in flight", valueText: String },
  { path: ["capacity", "perWorkstream", (segment) => workstreamIdSchema.safeParse(segment).success], section: "capacity",
    label: (path) => `${path[2]} at once`, valueText: (value) => String(value ?? 1) },
  ...([
    ["on", "On", (value: unknown) => text(value ?? true)],
    ["models", "models", (value: unknown) => Array.isArray(value) && value.length ? text(value) : "Any model"],
    ["defaultEffort", "default effort", (value: unknown) => text(value ?? "default")],
    ["limitPhrases", "limit phrases", text],
  ] as const).map(([field, label, valueText]) => ({
    path: ["agents", agentSegment, field], section: "agents",
    label: ([, agent]: SettingsPath) => `${Object.hasOwn(agentNames, agent!) ? agentNames[agent!] : agent} ${label}`, valueText,
  })),
  { path: ["agents", agentSegment, "atOnce"], section: "agents",
    label: ([, agent]) => `${agent} at once`, valueText: (value) => value == null ? "No cap" : String(value) },
  { path: ["fallbacks", (segment) => fallbackModelKey.safeParse(segment).success], section: "agents",
    label: (path) => `${modelLabel(path[1]!)} fallbacks`,
    valueText: (value) => Array.isArray(value) && value.length ? value.map(modelLabel).join(", ") : text(value) },
  { path: ["onLimit", "policy"], section: "agents", label: () => "When a member runs out",
    valueText: (value) => {
      const policy = String(value ?? "wait-or-switch");
      return Object.hasOwn(policyValues, policy) ? policyValues[policy]! : text(value);
    } },
  ...([
    [["uitest", "app", "address"], "uitest", "Address", value => text(value || null)],
    [["uitest", "app", "start"], "uitest", "Start it with", value => text(value || null)],
    [["uitest", "app", "waitSeconds"], "uitest", "Wait for the app", value => `${value ?? UITEST_DEFAULTS.app.waitSeconds} s`],
    [["uitest", "testers"], "uitest", "UI testers", value => allTesters({ ...UITEST_DEFAULTS, testers: (value as UiTester[] | undefined) ?? [] })
      .map(t => `${t.id} (${t.kind}, ${t.on ? "offered" : "hidden"})`).join(", ")],
    [["uitest", "evidence", "screenshots"], "uitest", "Screenshots", value => value === "end" ? "End of each test" : value === "failures" ? "Failures only" : "Every step"],
    [["uitest", "evidence", "recording"], "uitest", "Short screen recording when a UI test fails", value => text(value ?? false)],
    [["uitest", "evidence", "onApproval"], "uitest", "Show screenshots on the approval card", value => text(value ?? true)],
    [["intake", "github", "enabled"], "intake", "GitHub issues", text],
    [["intake", "github", "label"], "intake", "Label", text],
    [["intake", "github", "repository"], "intake", "Repository", (value: unknown) => value ? String(value) : "(empty)"],
    [["intake", "manual", "enabled"], "intake", "Manual requests", text],
    [["archive", "keepDays"], "archive", "Keep ended runs", days],
    [["archive", "evidence"], "archive", RECORDING_AVAILABLE ? "Delete screenshots and recordings after" : "Delete screenshots after", value => value == null || value === "keep" ? "Keep with the run" : days(value)],
    [["archive", "keepAtLeast"], "archive", "Always keep at least", (value: unknown) => `${value} runs`],
    [["skills", "stageCheck"], "skills", "When a stage's skill is missing", (value: unknown) => value === "warn" ? "Start anyway and warn" : "Stop the item (recommended)"],
    [["quietHours", "enabled"], "automations", "Quiet hours", text],
    [["quietHours", "from"], "automations", "Quiet hours from", text],
    [["quietHours", "to"], "automations", "Quiet hours to", text],
    [["stallWatch", "enabled"], "automations", "Stall watch", text],
    [["stallWatch", "silentMinutes"], "automations", "Stall watch after", (value: unknown) => `${value} min`],
    [["notifications", "gateWaits"], "notifications", "A gate waits for me", text],
    [["notifications", "escalations"], "notifications", "An item escalates", text],
    [["notifications", "escalationIssueComment"], "notifications", "Also comment on the GitHub issue", text],
    [["notifications", "limits"], "notifications", "An agent runs out of credits", text],
    [["notifications", "duringQuietHours"], "notifications", "During quiet hours", (value: unknown) => value === "send" ? "Send at once" : "Hold until the hours end"],
    [["digest", "enabled"], "notifications", "Something ships", text],
    [["digest", "at"], "automations", "Daily digest at", text],
    [["gates", "planApproval"], "gates", "Plan approval", text],
    [["gates", "reworkLimit"], "gates", "Default rework limit", (value: unknown) => `${value} rounds`],
    [["gates", "escalateAfterHours"], "gates", "Escalate after", duration],
    [["jev", "enabled"], "decisions", "Use Jev for decisions", value => text(value ?? false)],
    [["jev", "model"], "decisions", "Default model", (value: unknown) => value === "rules" ? "Code rules only" : text(value)],
  ] as [string[], string, string, (value: unknown) => string][]).map(([path, section, label, valueText]) => ({ path, section, label: () => label, valueText })),
  ...decisionPaths,
];
export function settingsPathEntry(path: SettingsPath, registry: readonly SettingsPathEntry[] = PATCHABLE_PATHS): SettingsPathEntry | undefined {
  if (!path.length || path[0] === "commands" || path.some((segment) => !segment || ["__proto__", "constructor", "prototype"].includes(segment))) return undefined;
  return registry.find((entry) => entry.path.length === path.length && entry.path.every((part, i) => typeof part === "string" ? part === path[i] : part(path[i]!)));
}
const samePath = (a: SettingsPath, b: SettingsPath) => a.length === b.length && a.every((part, i) => part === b[i]);

export const HIDDEN_SECTIONS = {} as const;

export interface SettingsIssue {
  path: string[];
  code: "required" | "too_short" | "too_long" | "bad_format" | "out_of_range" | "not_allowed" | "unknown_path" | "duplicate";
}

export const REMOVE = Symbol("remove setting");
type SettingsDocument = z.input<typeof FactorySettingsSchema>;
type PatchValidation<T = FactorySettings> = { ok: true; settings: T } | { ok: false; issues: SettingsIssue[] };

const labelPath = ["intake", "github", "label"];
const repositoryPath = ["intake", "github", "repository"];
const stuckFallbackPath = ["decisions", "stuck", "fallback"];

// The result is a draft, not a parsed document: REMOVE must leave the key absent.
export function applyPatch(settings: unknown, path: SettingsPath, value: unknown, registry: readonly SettingsPathEntry[] = PATCHABLE_PATHS): unknown {
  if (!settingsPathEntry(path, registry)) throw new Error("Unregistered Settings path");
  const parts = path;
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

export type SettingsPatch = { path: SettingsPath; value: unknown } | { path: SettingsPath; remove: true };

export function validateSettingsPatch(current: SettingsDocument, path: SettingsPath, value: unknown, registry: readonly SettingsPathEntry[] = PATCHABLE_PATHS, schema: typeof FactorySettingsSchema = FactorySettingsSchema): PatchValidation {
  return validateSettingsPatches(current, [{ path, value }], registry, schema);
}

export function validateSettingsPatches<T = FactorySettings>(current: unknown, patches: readonly SettingsPatch[], registry: readonly SettingsPathEntry[] = PATCHABLE_PATHS, schema: z.ZodType<T> = FactorySettingsSchema as unknown as z.ZodType<T>): PatchValidation<T> {
  let draft: unknown = current;
  const seen = new Set<string>();
  for (const patch of patches) {
    const { path } = patch;
    let value = "remove" in patch ? REMOVE : patch.value;
    const key = JSON.stringify(path);
    if (!settingsPathEntry(path, registry) || seen.has(key)) return { ok: false, issues: [{ path: [...path], code: "unknown_path" }] };
    seen.add(key);
    if (value === undefined) return { ok: false, issues: [{ path: [...path], code: "required" }] };
    if (samePath(path, ["uitest", "evidence", "recording"]) && !RECORDING_AVAILABLE) {
      return { ok: false, issues: [{ path: [...path], code: "not_allowed" }] };
    }
    if (samePath(path, labelPath) && typeof value === "string") {
      const label = value.trim();
      if (label.includes(",")) return { ok: false, issues: [{ path: [...path], code: "not_allowed" }] };
      value = label;
    }
    if (samePath(path, repositoryPath) && value === "") value = null;
    if (samePath(path, stuckFallbackPath) && value !== REMOVE && !STUCK_FALLBACK_CHOICES.some((choice) => choice === value)) {
      return { ok: false, issues: [{ path: [...path], code: "not_allowed" }] };
    }
    if (path[0] === "decisions" && (path[1] === "plan" || path[1] === "review") && path[2] === "mode" && value === "decide") {
      return { ok: false, issues: [{ path: [...path], code: "not_allowed" }] };
    }
    draft = applyPatch(draft, path, value, registry);
  }
  const parsed = schema.safeParse(draft);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.map((issue) => ({
      path: issue.path.map(String), code: settingsIssueCode(issue),
    })) };
  }
  if (patches.some(patch => patch.path[0] === "jev" && patch.path[1] === "enabled" && "value" in patch && patch.value === true)
    && (parsed.data as FactorySettings).jev?.model?.trim() === "rules") {
    return { ok: false, issues: [{ path: ["jev", "enabled"], code: "not_allowed" }] };
  }
  if (patches.some(({ path }) => path[0] === "uitest" && (path[1] === "testers" || path[2] === "start"))) {
    const { uitest, commands } = parsed.data as FactorySettings;
    const start = uitest?.app?.start;
    const hasCommand = (id: string) => commands.some(command => command.id === id && command.scope === null);
    if (start && patches.some(({ path }) => path[2] === "start") && !hasCommand(start)) {
      return { ok: false, issues: [{ path: ["uitest", "app", "start"], code: "not_allowed" }] };
    }
    const ids = new Set<string>();
    const path = ["uitest", "testers"];
    for (const { id, kind } of uitest?.testers ?? []) {
      const key = id.trim().toLowerCase();
      const builtin = BUILTIN_TESTERS.find(t => t.id === key);
      if (ids.has(key) || (builtin && kind !== "orca")) return { ok: false, issues: [{ path, code: "duplicate" }] };
      if (id !== id.trim() || /[\r\n]/.test(id) || (kind === "orca" && builtin?.id !== id)
        || (kind === "command" && (id === start || !hasCommand(id)))) {
        return { ok: false, issues: [{ path, code: "not_allowed" }] };
      }
      ids.add(key);
    }
  }
  return { ok: true, settings: parsed.data };
}

type LimitMessage = "phrase_length" | "phrase_count" | "phrase_duplicate" | "chain_count" | "chain_duplicate";

export function settingsMessage({ path, code }: SettingsIssue): {
  key: `board.settings.err.${SettingsIssue["code"] | LimitMessage}` | `board.settings.automations.quiet${"TimeFormat" | "DifferentTimes"}`;
  params?: Record<string, string | number>;
} {
  const key = `board.settings.err.${code}` as const;
  if (path[0] === "quietHours" && (path[1] === "from" || path[1] === "to")) {
    if (code === "bad_format") return { key: "board.settings.automations.quietTimeFormat" };
    if (code === "not_allowed") return { key: "board.settings.automations.quietDifferentTimes" };
  }
  if (path[0] === "digest" && path[1] === "at" && code === "bad_format") return { key: "board.settings.automations.quietTimeFormat" };
  if (samePath(path, labelPath) && (code === "too_short" || code === "too_long")) return { key, params: { min: 1, max: 50 } };
  if (samePath(path, repositoryPath) && code === "bad_format") return { key, params: { example: "Interstellar-code/orca-conductor" } };
  if (path[0] === "agents" && path[2] === "limitPhrases") {
    if (code === "too_short" || code === "too_long") {
      return { key: path.length > 3 ? "board.settings.err.phrase_length" : "board.settings.err.phrase_count" };
    }
    if (code === "not_allowed") return { key: "board.settings.err.phrase_duplicate" };
  }
  if (path[0] === "fallbacks") {
    if (code === "too_long") return { key: "board.settings.err.chain_count" };
    if (code === "not_allowed" && path.length === 3) return { key: "board.settings.err.chain_duplicate" };
  }
  return { key };
}
