// A team: the lead (an agent CLI and model), fixed roles and a pool of candidate members, and a collaboration mode.
// Teams live in the project as `.conductor/teams/<name>.team.json`, shared through git and readable by the agents; the
// plugin's own editor opens them. Presets are teams kept by the plugin for every project.
import * as z from "zod";
import { SURFACES } from "./agents";
import { TEAM_MODES } from "./modes";
import { cutText } from "./text";

/** Where a project keeps its teams, and the suffix that opens a file in the team editor. */
export const PROJECT_DIR = ".conductor";
export const TEAMS_DIR = `${PROJECT_DIR}/teams`;
export const TEAM_SUFFIX = ".team.json";

/**
 * Agent CLIs Orca launches; a role names one, and may name a model and effort for it. This is the fallback list for
 * suggestions: the worker also reads the agents the host actually has (`orca agent installed`).
 */
export const KNOWN_AGENTS = [
  "claude", "claude-agent-teams", "codex", "omp", "gemini", "opencode", "pi", "copilot", "cursor", "kimi", "qwen-code", "droid", "grok", "kiro", "hermes", "codebuddy", "antigravity", "dsh", "zcode",
] as const;

/** Model suggestions per agent; any model id the agent accepts works. */
export const MODEL_SUGGESTIONS: Record<string, string[]> = {
  claude: ["opus", "sonnet", "haiku", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
  codex: ["gpt-5.5", "gpt-5.5-codex", "o4-mini"],
  gemini: ["gemini-2.5-pro", "gemini-2.5-flash"],
};

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

const name = z.string().trim().min(1);
const optionalText = z.string().trim().optional().transform((value) => (value ? value : undefined));

/**
 * How an agent runs: the CLI Orca starts, optionally the model and reasoning effort it uses, and whether it opens as a
 * chat (Orca's graphical client) or in a terminal. Without `surface`, an agent that can be a chat is one (see agents.ts).
 */
export const RuntimeSchema = z.object({
  agent: name,
  model: optionalText,
  effort: optionalText,
  surface: z.enum(SURFACES).optional(),
});

export const START_KINDS = ["lead", "after", "condition"] as const;
export const StartSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("lead") }),
  z.object({ kind: z.literal("after"), roles: z.array(name).default([]), result: z.enum(["done", "passed"]).default("done") }),
  z.object({ kind: z.literal("condition"), text: z.string().default(""), check: z.enum(["jev", "command"]).default("jev"), command: optionalText }),
]);
export type Start = z.output<typeof StartSchema>;

export const CapabilitySchema = (max: number) => z.object({
  mode: z.enum(["add", "only"]),
  names: z.array(name).max(max),
}).superRefine((capability, ctx) => {
  if (capability.mode === "only" && !capability.names.length) {
    ctx.addIssue({ code: "custom", path: ["names"], message: "only needs at least one name" });
  }
  const names = new Set<string>();
  for (const entry of capability.names) {
    const key = entry.toLowerCase();
    if (names.has(key)) ctx.addIssue({ code: "custom", path: ["names"], message: `duplicate name "${entry}"` });
    names.add(key);
  }
});

export const RoleSchema = RuntimeSchema.extend({
  name,
  folders: z.array(z.string().trim().min(1)).default([]),
  instructions: z.string().default(""),
  /** Keeps the role in a tab of its own when the team shares tabs, such as a reviewer that needs a fresh context. */
  ownTab: z.boolean().optional(),
  start: StartSchema.optional(),
  skills: CapabilitySchema(3).optional(),
  mcp: CapabilitySchema(4).optional(),
  fallback: z.object({ agent: optionalText, model: optionalText }).transform(({ agent, model }, ctx) => {
    if (!agent || !model) {
      ctx.addIssue({ code: "custom", message: "Choose an agent and model for the fallback." });
      return z.NEVER;
    }
    return { agent, model };
  }).optional(),
  ui: z.strictObject({
    on: z.boolean(),
    testers: z.array(z.string().trim()).max(3)
      .refine(ids => ids.every(Boolean), "Tester ids must not be empty.")
      .refine(ids => new Set(ids.map(id => id.toLowerCase())).size === ids.length, "Duplicate tester id.")
      .default([]),
  }).optional(),
}).superRefine((role, ctx) => {
  if (role.fallback?.agent === role.agent && role.fallback.model === (role.model ?? "default")) {
    ctx.addIssue({ code: "custom", path: ["fallback"], message: "Choose a fallback different from the role's own model." });
  }
});

/**
 * A candidate member: an agent and model the lead may give work to during a session, guided by its description. A
 * candidate is not a role: the lead decides who does what from the descriptions.
 */
export const CandidateSchema = RuntimeSchema.extend({
  ui: z.never().optional(),
  /** A short handle the lead picks it by; derived from the model or agent when left empty. */
  name,
  /** What it is good at and suited for, its cost or speed, and work it must not be given. */
  notes: z.string().default(""),
});

/** A handle for a candidate without a name: its model without a provider prefix, else its agent. */
export function candidateHandle(runtime: { agent?: unknown; model?: unknown }): string {
  const model = typeof runtime.model === "string" ? runtime.model.trim().split("/").pop() ?? "" : "";
  const base = (model || (typeof runtime.agent === "string" ? runtime.agent : "")).replace(/^claude-/, "");
  return base.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "") || "candidate";
}

/** Fills empty candidate names from their models, keeping given names and making every name unique. */
export function fillCandidateNames(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  const named = (entry: unknown) => (entry && typeof entry === "object" && typeof (entry as { name?: unknown }).name === "string" ? (entry as { name: string }).name.trim() : "");
  const taken = new Set(value.map(named).filter(Boolean).map((entry) => entry.toLowerCase()));
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || named(entry)) return entry;
    const base = candidateHandle(entry as { agent?: unknown; model?: unknown });
    let handle = base;
    for (let index = 2; taken.has(handle.toLowerCase()); index += 1) handle = `${base}-${index}`;
    taken.add(handle.toLowerCase());
    return { ...entry, name: handle };
  });
}

export const CandidatesSchema = z.preprocess(fillCandidateNames, z.array(CandidateSchema));

/**
 * How a team run uses agent tabs. Both switches are on when absent, so a team file without the block runs with them.
 * `shareTabs`: fixed roles that run on the same agent, model, effort and surface share one tab (the first of them
 * in the file leads it), instead of one tab per role. `lazyStart`: kickoff opens only the roles that have a ready task;
 * the others open when their first task becomes ready.
 */
export const SessionsSchema = z.object({
  shareTabs: z.boolean().optional(),
  lazyStart: z.boolean().optional(),
});
export type Sessions = z.output<typeof SessionsSchema>;

export const TeamSchema = z
  .object({
    version: z.union([z.literal(1), z.literal(2)]),
    /** Shown in pickers; the file name when empty. */
    name: z.string().default(""),
    goal: z.string().default(""),
    /** How the lead runs a request: a fixed collaboration mode, "auto" to pick one per request, or "none". */
    mode: z.enum(TEAM_MODES).default("auto"),
    lead: RuntimeSchema.extend({ ui: z.never().optional() }),
    /** Fixed roles. May be empty when the team has candidate members. */
    roles: z.array(RoleSchema).default([]),
    /** The pool of models the lead gives work to by their descriptions. */
    candidates: CandidatesSchema.default([]),
    /** Tab use of a team run; see SessionsSchema. */
    sessions: SessionsSchema.optional(),
    /** The preset the team was made from; a copy, so later edits of the preset don't change it. */
    preset: z.object({ id: z.string(), name: z.string() }).optional(),
  })
  .superRefine((team, ctx) => {
    const roleNames = new Set<string>();
    team.roles.forEach((role, index) => {
      const key = role.name.toLowerCase();
      if (roleNames.has(key)) ctx.addIssue({ code: "custom", path: ["roles", index, "name"], message: `duplicate role name "${role.name}"` });
      roleNames.add(key);
    });
    const candidateNames = new Set<string>();
    team.candidates.forEach((candidate, index) => {
      const key = candidate.name.toLowerCase();
      if (candidateNames.has(key)) ctx.addIssue({ code: "custom", path: ["candidates", index, "name"], message: `duplicate candidate name "${candidate.name}"` });
      if (roleNames.has(key)) ctx.addIssue({ code: "custom", path: ["candidates", index, "name"], message: `candidate "${candidate.name}" has the name of a role` });
      candidateNames.add(key);
    });
    if (!team.roles.length && !team.candidates.length) ctx.addIssue({ code: "custom", path: ["roles"], message: "a team needs at least one role or one candidate member" });
  });

export type Team = z.output<typeof TeamSchema>;
export type Role = z.output<typeof RoleSchema>;
export type Candidate = z.output<typeof CandidateSchema>;
export type Runtime = z.output<typeof RuntimeSchema>;

export type ParseResult = { ok: true; team: Team } | { ok: false; errors: string[] };

export function checkTeam(value: unknown): ParseResult {
  const result = TeamSchema.safeParse(value);
  if (result.success) return { ok: true, team: result.data };
  return { ok: false, errors: result.error.issues.map((issue) => `${issue.path.join(".") || "team"}: ${issue.message}`) };
}

export function parseTeam(text: string): ParseResult {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    return { ok: false, errors: [`team file is not valid JSON: ${(error as Error).message}`] };
  }
  return checkTeam(value);
}

export function serializeTeam(team: Team): string {
  const version = usesStart(team) ? 2 : 1;
  const omitDefaults = (role: Role) => role.start?.kind === "lead" || role.ui?.on === false;
  const roles = team.roles.some(omitDefaults)
    ? team.roles.map((role) => {
        if (!omitDefaults(role)) return role;
        const saved = { ...role };
        if (saved.start?.kind === "lead") delete saved.start;
        if (saved.ui?.on === false) delete saved.ui;
        return saved;
      })
    : team.roles;
  const canonical = version === team.version && roles === team.roles ? team : { ...team, version, roles };
  return JSON.stringify(canonical, null, 2) + "\n";
}

const LEAD_START = Object.freeze({ kind: "lead" } as const);

export function startOf(role: Pick<Role, "start">): Start {
  return role.start ?? LEAD_START;
}

export function startSummary(start: Start): string {
  if (start.kind === "after") {
    return `after ${start.roles.length ? start.roles.join(" + ") : "(pick a role)"}${start.result === "passed" ? " passes" : " is done"}`;
  }
  if (start.kind === "condition") {
    return `if: ${start.text.length > 48 ? `${cutText(start.text, 48)}…` : start.text || "(no condition yet)"}`;
  }
  return "";
}

export function usesStart(team: Pick<Team, "roles">): boolean {
  return team.roles.some((role) => startOf(role).kind !== "lead");
}

function updateStartReferences(team: Team, name: string, update: (roles: string[], matches: (role: string) => boolean, owner: string) => string[]): Team {
  const key = name.trim().toLowerCase();
  const matches = (role: string) => role.trim().toLowerCase() === key;
  let roles: Role[] | undefined;
  for (let i = 0; i < team.roles.length; i++) {
    const role = team.roles[i];
    const start = role.start;
    if (start?.kind !== "after" || !start.roles.some(matches)) continue;
    roles ??= team.roles.slice();
    roles[i] = { ...role, start: { ...start, roles: update(start.roles, matches, role.name) } };
  }
  return roles ? { ...team, roles } : team;
}

/** Rewrites wait references after the caller renames a role. */
export function renameRoleInStarts(team: Team, from: string, to: string): Team {
  return from === to ? team : updateStartReferences(team, from, (roles, matches) => roles.map((role) => matches(role) ? to : role));
}

/** Removes waits on a deleted role, leaving any now-empty waits for the caller to resolve. */
export function removeRoleFromStarts(team: Team, name: string): { team: Team; freed: string[] } {
  const freed: string[] = [];
  const updated = updateStartReferences(team, name, (roles, matches, owner) => {
    freed.push(owner);
    return roles.filter((role) => !matches(role));
  });
  return { team: updated, freed };
}

/** The effective tab settings of a team: both on unless the file turns them off. */
export function sessionsOf(team: Pick<Team, "sessions">): { shareTabs: boolean; lazyStart: boolean } {
  return { shareTabs: team.sessions?.shareTabs !== false, lazyStart: team.sessions?.lazyStart !== false };
}

/**
 * The roles that share a tab: each role that runs on the same agent, model, effort and surface as an earlier role of
 * the file maps (lower-cased name) to that earlier role's name. Explicit solo roles, gated roles, and roles with
 * capability assignments do not share: their launch timing or standing instructions are specific to that role.
 */
export function tabAliases(team: Pick<Team, "roles" | "sessions">): Record<string, string> {
  if (!sessionsOf(team).shareTabs) return {};
  const aliases: Record<string, string> = {};
  const leaders = new Map<string, string>();
  for (const role of team.roles) {
    if (role.ownTab || (role.start && role.start.kind !== "lead") || role.skills || role.mcp || role.ui?.on) continue;
    const runtime = JSON.stringify([role.agent, role.model ?? "", role.effort ?? "", role.surface ?? ""]);
    const leader = leaders.get(runtime);
    if (leader) aliases[role.name.trim().toLowerCase()] = leader;
    else leaders.set(runtime, role.name);
  }
  return aliases;
}

/** The name of the role whose tab serves `role`: itself unless the team shares tabs and an earlier role has its runtime. */
export function tabHome(team: Pick<Team, "roles" | "sessions">, role: string): string {
  return tabAliases(team)[role.trim().toLowerCase()] ?? role;
}

/** A runtime as `agent/model · effort`, for prompts and the dashboard. */
export function runtimeLabel(runtime: { agent: string; model?: string; effort?: string }): string {
  return `${runtime.agent}${runtime.model ? `/${runtime.model}` : ""}${runtime.effort ? ` · ${runtime.effort}` : ""}`;
}

/** The team's display name: its own, else the file name without the suffix. */
export function teamTitle(team: Team, file?: string): string {
  if (team.name.trim()) return team.name.trim();
  const base = (file ?? "").split("/").pop() ?? "";
  return base.endsWith(TEAM_SUFFIX) ? base.slice(0, -TEAM_SUFFIX.length) : base || "team";
}

/** A file name for a new team: its name in kebab case. */
export function teamFileName(title: string): string {
  const slug = title.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "team";
  return `${slug}${TEAM_SUFFIX}`;
}

/** An empty team to start editing from. */
export function blankTeam(name = ""): Team {
  return { version: 1, name, goal: "", mode: "auto", lead: { agent: "claude", model: undefined, effort: undefined }, roles: [], candidates: [{ name: "claude", agent: "claude", model: undefined, effort: undefined, notes: "" }] };
}

// ---------------------------------------------------------------------------------------------------------------------
// Presets: teams the plugin keeps for every project.

export const PresetSchema = z.object({
  id: name,
  team: TeamSchema,
  updatedAt: z.string().default(""),
});
export type Preset = z.output<typeof PresetSchema>;

/** Match at the highest applicable tier; ambiguity is distinct from no match. */
export function matchPreset(presets: readonly Preset[], name: string, mode: "title" | "exact" | "prefix" = "exact"): Preset | string | undefined {
  const wanted = name.trim();
  if (mode !== "title") {
    const byId = presets.find(({ id }) => id === wanted);
    if (byId) return byId;
  }
  const key = wanted.toLowerCase();
  let matches = presets.filter(({ team }) => teamTitle(team).toLowerCase() === key);
  if (!matches.length && mode === "prefix" && key) {
    matches = presets.filter(({ team }) => teamTitle(team).toLowerCase().startsWith(key));
  }
  if (matches.length <= 1) return matches[0];
  const choices = matches.map(({ id, team }) => `${JSON.stringify(teamTitle(team))} (${id})`);
  return `${JSON.stringify(wanted)} matches ${matches.length} presets: ${choices.join(", ")}. Use a preset ID.`;
}

/** A new preset id such as `p-3f2a90c1`; `random` returns 0..1. */
export function newPresetId(random: () => number = Math.random): string {
  return `p-${Math.floor(random() * 0x100000000).toString(16).padStart(8, "0")}`;
}

/** A team copied from a preset, remembering where it came from. */
export function teamFromPreset(preset: Preset): Team {
  return { ...structuredClone(preset.team), preset: { id: preset.id, name: teamTitle(preset.team) } };
}
