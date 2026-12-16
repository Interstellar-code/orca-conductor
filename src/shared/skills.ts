import type { BoardRoute } from "./board-views";
import type { Role, Team } from "./team";
import type { Flow, FlowBlock } from "./workstream-flow";

export type SkillEntry = {
  name: string;
  kind: "skill" | "plugin-skill" | "mcp";
  source: string;
  agents: string[];
};

export type SkillReadErrorKind = "failed" | "timeout" | "unreadable";
export type SkillReadError = { kind: SkillReadErrorKind; text: string };
type ReadStatus = "ok" | "unreadable" | "unsupported";
export type AgentSkillsScan = {
  skills: ReadStatus;
  mcp: ReadStatus | "off";
  skillsError?: SkillReadError;
  mcpError?: SkillReadError;
};

export type SkillsScan = {
  scannedAt: string | null;
  scanning: boolean;
  cli: "ok" | "missing";
  agents: Partial<Record<string, AgentSkillsScan>>;
  entries: SkillEntry[];
  /** Names Orca found under the shared provider; only explicit agent providers are confirmed. */
  sharedSkillNames: string[];
};

type SkillKind = "skill" | "mcp";
type SkillStatus = "found" | "missing" | "unknown";
type TeamBlock = Extract<FlowBlock, { kind: "team" }>;
type SkillRoute = Extract<BoardRoute, { tab: "teams" | "workstreams" }>;
type SkillUse = { label: string; route: SkillRoute };
export type SkillProblem = SkillUse & {
  name: string;
  kind: SkillKind;
  agents: string[];
  /** For stages, only true when the scan confirms no agent of the team has the skill. */
  allMissing: boolean;
};

export type SkillsView = {
  scan: SkillsScan;
  entries: SkillEntry[];
  givenTo: Record<string, SkillUse[]>;
  problems: SkillProblem[];
};

export const STAGE_TOOLS = ["codegraph"] as const;

export function skillNameKey(name: string): string {
  return name.slice(name.lastIndexOf(":") + 1).trim().toLowerCase();
}

function canRead(scan: SkillsScan | null, agent: string, kind: SkillKind): boolean {
  return !!scan?.scannedAt && scan.cli === "ok" && scan.agents[agent]?.[kind === "skill" ? "skills" : "mcp"] === "ok";
}

export function skillStatus(scan: SkillsScan | null, agent: string, name: string, kind: SkillKind = "skill"): SkillStatus {
  if (!scan || !canRead(scan, agent, kind)) return "unknown";
  const key = skillNameKey(name);
  const entry = scan.entries.find((row) => (row.kind === "mcp") === (kind === "mcp") && skillNameKey(row.name) === key);
  if (entry?.agents.includes(agent)) return "found";
  if (kind === "mcp") return entry ? "missing" : "unknown";
  if (STAGE_TOOLS.some((tool) => tool === key)) {
    return canRead(scan, agent, "mcp") && scan.entries.some((row) => row.kind === "mcp" && skillNameKey(row.name) === key && row.agents.includes(agent))
      ? "found" : "unknown";
  }
  return scan.sharedSkillNames.some((shared) => skillNameKey(shared) === key) ? "unknown" : "missing";
}

export function roleSkillWarnings(scan: SkillsScan | null, role: Pick<Role, "agent" | "skills" | "mcp">): Record<SkillKind, string[]> {
  return {
    skill: (role.skills?.names ?? []).filter((name) => skillStatus(scan, role.agent, name) === "missing"),
    mcp: (role.mcp?.names ?? []).filter((name) => skillStatus(scan, role.agent, name, "mcp") === "missing"),
  };
}

const displayAgents = new Map(Object.entries({ claude: "Claude", codex: "Codex", gemini: "Gemini", opencode: "OpenCode", omp: "OMP" }));

/**
 * The one switch for the stage skill check on screen: the Settings › Skills row "When a stage's skill is
 * missing" and the wording that promises a stop. Set it to true once F19 tasks 5 and 6 make stages stop.
 * The saved `skills.stageCheck` value and its schema do not depend on it.
 */
export const STAGE_SKILL_CHECK_LIVE: boolean = false;

export function stageSkillProblems(
  scan: SkillsScan | null,
  block: Pick<TeamBlock, "title" | "skills">,
  team: Pick<Team, "name" | "lead" | "roles">,
  { stageCheck = "escalate", replacement = false, stale = false }: { stageCheck?: "escalate" | "warn"; replacement?: boolean; stale?: boolean } = {},
): { stop: string | null; warnings: string[] } {
  if (!block.skills.length) return { stop: null, warnings: [] };
  const agents = new Set([team.lead.agent, ...team.roles.map((role) => role.agent)]);
  const unreadable = new Set([...agents].filter((agent) => !canRead(scan, agent, "skill")));
  const warnings = new Set<string>();
  const missingSkills = new Set<string>();
  for (const name of block.skills) {
    let missing = 0;
    for (const agent of agents) {
      if (unreadable.has(agent)) continue;
      const status = skillStatus(scan, agent, name);
      if (status === "missing") missing++;
      if (status === "unknown") warnings.add(`could not check ${name}`);
    }
    if (missing === agents.size && !stale && !replacement && stageCheck === "escalate") {
      return { stop: `Stage ${block.title}: skill ${name} is not installed on this Mac for any agent in team ${team.name}. Install it and Rescan, then retry.`, warnings: [] };
    }
    if (missing) missingSkills.add(name);
  }
  for (const role of team.roles) {
    const roleWarnings = roleSkillWarnings(scan, role);
    for (const name of roleWarnings.skill) missingSkills.add(name);
    for (const name of roleWarnings.mcp) warnings.add(`${name} is turned off for ${displayAgents.get(role.agent) ?? role.agent} in Orca`);
  }
  for (const agent of unreadable) warnings.add(`could not check ${displayAgents.get(agent) ?? agent}`);
  if (stale) warnings.add("skills scan is older than 30 minutes");
  return {
    stop: null,
    warnings: missingSkills.size ? [`with skills not installed on this Mac: ${[...missingSkills].join(", ")}`, ...warnings] : [...warnings],
  };
}

export function buildSkillsGivenTo(
  projectId: string,
  teams: readonly { file: string; team: Team }[],
  flows: readonly { id: string; flow: Flow }[],
): SkillsView["givenTo"] {
  const uses = new Map<string, SkillUse[]>();
  function add(names: readonly string[], use: SkillUse): void {
    for (const key of new Set(names.map(skillNameKey))) {
      const list = uses.get(key);
      if (list) list.push(use);
      else uses.set(key, [use]);
    }
  }
  for (const { file, team } of teams) {
    for (const role of team.roles) {
      add([...(role.skills?.names ?? []), ...(role.mcp?.names ?? [])], {
        label: `${team.name || file} · ${role.name}`, route: { tab: "teams", projectId, team: file },
      });
    }
  }
  for (const { id, flow } of flows) {
    for (const block of flow.blocks) {
      if (block.kind === "team") add(block.skills, {
        label: `stage ${block.title}`, route: { tab: "workstreams", projectId, workstream: id, block: block.id },
      });
    }
  }
  return Object.fromEntries(uses);
}
