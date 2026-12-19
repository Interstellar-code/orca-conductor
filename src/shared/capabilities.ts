import { surfaceOf, type Surface } from "./agents";
import { skillNameKey, STAGE_TOOLS } from "./skills";
import type { Role, Team } from "./team";

type CapabilityEntry = { name: string; agents: string[]; unknownFor?: string[] };

export type CapabilityFacts = {
  added?: { skills: string[]; mcp: string[] };
  skills: CapabilityEntry[] | null;
  mcp: CapabilityEntry[] | null;
  unknownAgents?: Partial<Record<"skills" | "mcp", string[]>>;
};

export type CapabilityCatalogView = Pick<CapabilityFacts, "unknownAgents"> & {
  agents: { id: string; chat: boolean }[];
  skills: (CapabilityEntry & { source: string })[] | null;
  mcp: (CapabilityEntry & { summary: string })[] | null;
};

export type CapabilityPlan = {
  mode: "own" | "add" | "only";
  level: "own" | "advice" | "enforced";
  names: { name: string; usable: boolean; reason?: string }[];
  note: string | null;
};

// S1 M1, M3 and M5: no cell is enforced until its proof and launch implementation both ship.
export const ENFORCEMENT: Readonly<Record<string, Readonly<Record<Surface, Readonly<Record<"skills" | "mcp", "advice" | "enforced">>>>>> = {
  claude: { chat: { skills: "advice", mcp: "advice" }, terminal: { skills: "advice", mcp: "advice" } },
  default: { chat: { skills: "advice", mcp: "advice" }, terminal: { skills: "advice", mcp: "advice" } },
};

type CapabilityRole = Pick<Role, "agent" | "surface" | "skills" | "mcp">;

export function capabilityPlan(role: CapabilityRole, facts: CapabilityFacts): { skills: CapabilityPlan; mcp: CapabilityPlan } {
  const surface = surfaceOf(role);
  const plan = (kind: "skills" | "mcp"): CapabilityPlan => {
    const setting = role[kind];
    const added = facts.added?.[kind];
    if (!setting && !added?.length) return { mode: "own", level: "own", names: [], note: null };
    const mode = setting?.mode ?? "own";
    const own = setting?.names ?? [];
    const combined = added?.length ? [...own, ...added.filter(name => !own.some(n => skillNameKey(n) === skillNameKey(name)))] : own;
    const catalog = facts[kind];
    const names = combined.map((name) => {
      if (!catalog || facts.unknownAgents?.[kind]?.includes(role.agent)) return { name, usable: true };
      const key = skillNameKey(name);
      const found = catalog.find((entry) => skillNameKey(entry.name) === key);
      if (!found) return kind === "mcp" || STAGE_TOOLS.some((tool) => tool === key) ? { name, usable: true }
        : { name, usable: false, reason: "not found by Orca" };
      if (found.unknownFor?.includes(role.agent)) return { name, usable: true };
      if (!found.agents.includes(role.agent)) return { name, usable: false, reason: `not available for ${role.agent}` };
      return { name, usable: true };
    });
    const unusable = names.filter((entry) => !entry.usable).map((entry) => entry.name);
    const level = mode === "only" ? (ENFORCEMENT[role.agent] ?? ENFORCEMENT.default)[surface][kind] : "advice";
    return { mode, level, names, note: unusable.length ? `Not available for ${role.agent}: ${unusable.join(", ")}.` : null };
  };
  return { skills: plan("skills"), mcp: plan("mcp") };
}

export function agentChangeNote(role: CapabilityRole, nextAgent: string, facts: CapabilityFacts): string | null {
  const plan = capabilityPlan({ ...role, agent: nextAgent }, facts);
  const names = [
    ...plan.skills.names.filter((entry) => !entry.usable).map((entry) => `skill ${entry.name}`),
    ...plan.mcp.names.filter((entry) => !entry.usable).map((entry) => `MCP ${entry.name}`),
  ];
  return names.length ? `Not available for ${nextAgent}, shown in red: ${names.join(", ")}.` : null;
}

export function capabilityProblems(team: Pick<Team, "roles">, facts: CapabilityFacts): string[] {
  return team.roles.flatMap((role) => {
    const plan = capabilityPlan(role, facts);
    return (["skills", "mcp"] as const).flatMap((kind) => plan[kind].names.filter((entry) => !entry.usable).map((entry) => {
      const label = kind === "skills" ? "skill" : "MCP";
      return entry.reason === "not found by Orca"
        ? `${role.name}: ${label} ${entry.name} is not in what Orca found.`
        : `${role.name}: ${label} ${entry.name} is not available for ${role.agent}.`;
    }));
  });
}
