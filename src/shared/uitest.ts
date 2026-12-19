import { defaultFactorySettings, resolveM6Settings } from "./factory-settings";
import type { Role, Team } from "./team";

export type UiTestSettings = typeof UITEST_DEFAULTS;
export type UiTester = UiTestSettings["testers"][number];
export type UiKind = UiTester["kind"];
export const UITEST_DEFAULTS = resolveM6Settings(defaultFactorySettings()).uitest;

// S3 X1–X5, U1–U2: the Playwright SDK is not proof of a registered skill or MCP server.
const unmeasured = { screenshot: "unknown", recording: "unknown", permissions: "unknown", offered: true } as const;
export const TESTER_AVAILABLE = {
  "orca-browser": { screenshot: true, recording: true, permissions: "unknown", offered: true },
  "orca-computer": unmeasured,
  skill: unmeasured,
  mcp: unmeasured,
  command: unmeasured,
} as const;
export const RECORDING_AVAILABLE = TESTER_AVAILABLE["orca-browser"].recording;
export const COMPUTER_USE_NOTE = "Needs Accessibility and Screen Recording permission for Orca on this Mac (System Settings › Privacy & Security). Conductor cannot check it.";
export const BUILTIN_TESTERS = [
  { id: "orca-browser", name: "Orca browser" },
  { id: "orca-computer", name: "Orca computer use" },
] as const;

type UiRole = Pick<Role, "ui">;
type NamedRole = Pick<Role, "name" | "ui">;

export function isUiDriver(name: string, kind: UiKind, summary = ""): boolean {
  if (kind === "skill") return /playwright|browser|webapp|desktop/i.test(name);
  return kind === "mcp" && /browser|chrome|playwright|click/i.test(`${name} ${summary}`);
}

export function suggestUi(role: Pick<Role, "name" | "folders" | "instructions">): boolean {
  return /(^|[^a-z])(qa|tester|checker|e2e|ui)([^a-z]|$)/i.test(role.name)
    && /dev\/|src\/ui|harness|browser|screen|\bui\b/i.test([...role.folders, role.instructions].join(" "));
}

export function uiRoles<T extends NamedRole>(team: { mode?: Team["mode"]; roles: T[] }) {
  if (team.mode === "none") return [];
  return team.roles.filter((role): role is T & { ui: NonNullable<Role["ui"]> } => !!role.ui?.on);
}

export function testerUses(teams: Pick<Team, "name" | "roles">[], id: string): string[] {
  // Dormant roles still own their saved picks when collaboration is disabled.
  return teams.flatMap(team => team.roles.filter(role => role.ui?.on && role.ui.testers.includes(id)).map(role => `${team.name} › ${role.name}`));
}

/** Built-ins are implicit. Only an explicit off entry hides one. */
export function allTesters(settings: UiTestSettings): UiTester[] {
  const builtins = BUILTIN_TESTERS.map(({ id }): UiTester => ({
    id, kind: "orca", on: settings.testers.find(t => t.kind === "orca" && t.id === id)?.on ?? true,
  }));
  return builtins.concat(settings.testers.filter(t => t.kind !== "orca" && !BUILTIN_TESTERS.some(b => b.id === t.id)));
}

export function offeredTesters(settings: UiTestSettings): UiTester[] {
  return allTesters(settings).filter(t => t.on);
}

export function testerKind(id: string, settings: UiTestSettings): UiKind | undefined {
  if (BUILTIN_TESTERS.some(t => t.id === id)) return "orca";
  return settings.testers.find(t => t.id === id && t.kind !== "orca")?.kind;
}

function selected(role: UiRole, settings: UiTestSettings): UiTester[] {
  if (!role.ui?.on) return [];
  const offered = offeredTesters(settings);
  return role.ui.testers.flatMap(id => offered.find(t => t.id === id) ?? []);
}

export function testerSource(role: UiRole, settings: UiTestSettings): string | undefined {
  const tester = selected(role, settings).find(t => t.kind !== "command");
  return BUILTIN_TESTERS.find(t => t.id === tester?.id)?.name ?? tester?.id;
}

export function uiAdded(role: UiRole, settings: UiTestSettings) {
  const added: { skills: string[]; mcp: string[] } = { skills: [], mcp: [] };
  for (const { id, kind } of selected(role, settings)) {
    if (kind === "skill") added.skills.push(id);
    if (kind === "mcp") added.mcp.push(id);
  }
  return added;
}

export function uiProblems(team: { mode?: Team["mode"]; roles: NamedRole[] }, settings: UiTestSettings | null) {
  const errors: string[] = [];
  const warnings: string[] = [];
  const roles = uiRoles(team);
  if (!roles.length) return { errors, warnings };
  const offered = settings && offeredTesters(settings);
  for (const { name, ui } of roles) {
    if (!ui.testers.length) errors.push(`${name} has UI testing on but no UI tester.`);
    for (const id of ui.testers) {
      if (!offered || offered.some(t => t.id === id)) continue;
      const label = BUILTIN_TESTERS.find(t => t.id === id)?.name ?? id;
      warnings.push(`${name}: UI tester ${label} is not offered in Settings › UI testing.`);
    }
  }
  return { errors, warnings };
}
