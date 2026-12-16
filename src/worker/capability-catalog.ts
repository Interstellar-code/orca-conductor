import { CHAT_OFFERED } from "../shared/agents";
import type { CapabilityCatalogView } from "../shared/capabilities";
import { buildSkillsGivenTo, roleSkillWarnings, skillNameKey, skillStatus } from "../shared/skills";
import type { Team } from "../shared/team";
import type { SkillProblem, SkillsScan, SkillsView } from "../shared/views";
import type { Flow } from "../shared/workstream-flow";
import type { OrcaAdapter } from "./adapter";

export async function capabilityCatalog(adapter: Pick<OrcaAdapter, "installedAgents">, scan: SkillsScan): Promise<CapabilityCatalogView> {
  const ids = await adapter.installedAgents();
  if (ids === null) throw new Error("Orca could not list installed agents.");
  const agents = ids.map((id) => ({ id, agent: id === "opencode2" ? "opencode" : id }));
  const unreadable = (kind: "skills" | "mcp") => agents.filter(({ agent }) =>
    !scan.scannedAt || scan.cli === "missing" || scan.agents[agent]?.[kind] !== "ok").map(({ id }) => id);
  const skills: NonNullable<CapabilityCatalogView["skills"]> = [];
  const mcp: NonNullable<CapabilityCatalogView["mcp"]> = [];
  for (const entry of scan.entries) {
    const kind = entry.kind === "mcp" ? "mcp" : "skill";
    const available: string[] = [];
    const unknownFor: string[] = [];
    for (const { id, agent } of agents) {
      if (entry.agents.includes(agent)) available.push(id);
      if (skillStatus(scan, agent, entry.name, kind) === "unknown") unknownFor.push(id);
    }
    const row = { name: entry.name, agents: available, ...(unknownFor.length && { unknownFor }) };
    if (kind === "mcp") mcp.push({ ...row, summary: "Configured in Orca. Workspace settings may restrict access." });
    else skills.push({ ...row, source: entry.source });
  }
  return {
    agents: agents.map(({ id, agent }) => ({ id, chat: CHAT_OFFERED.has(agent) })), skills, mcp,
    unknownAgents: { skills: unreadable("skills"), mcp: unreadable("mcp") },
  };
}

type ProjectSkillUses = {
  projectId: string;
  teams: { file: string; team: Team }[];
  flows: { id: string; flow: Flow }[];
  stageTeams: ReadonlyMap<string, Team>;
};

export function skillsView(scan: SkillsScan, project?: ProjectSkillUses): SkillsView {
  if (!project) return { scan, entries: scan.entries, givenTo: {}, problems: [] };
  const { projectId, teams, flows, stageTeams } = project;
  const givenTo = buildSkillsGivenTo(projectId, teams, flows);
  const problems: SkillProblem[] = [];
  for (const { file, team } of teams) {
    for (const role of team.roles) {
      const missing = roleSkillWarnings(scan, role);
      for (const kind of ["skill", "mcp"] as const) for (const name of missing[kind]) {
        problems.push({ name, kind, agents: [role.agent], allMissing: true, label: `${team.name || file} · ${role.name}`,
          route: { tab: "teams", projectId, team: file } });
      }
    }
  }
  for (const { id, flow } of flows) {
    for (const block of flow.blocks) {
      if (block.kind !== "team" || !block.skills.length) continue;
      const team = stageTeams.get(block.team);
      if (!team) continue;
      const agents = [...new Set([team.lead.agent, ...team.roles.map((role) => role.agent)])];
      for (const name of block.skills) {
        const missing = agents.filter((agent) => skillStatus(scan, agent, name) === "missing");
        if (missing.length) problems.push({ name, kind: "skill", agents: missing, allMissing: missing.length === agents.length,
          label: `stage ${block.title}`, route: { tab: "workstreams", projectId, workstream: id, block: block.id } });
      }
    }
  }
  const known = new Set(scan.entries.filter(({ kind }) => kind !== "mcp").map(({ name }) => skillNameKey(name)));
  const entries = [...scan.entries];
  for (const { name, kind } of problems) {
    if (kind !== "skill") continue;
    const key = skillNameKey(name);
    if (known.has(key)) continue;
    known.add(key);
    entries.push({ name, kind: "skill", source: "", agents: [] });
  }
  return { scan, entries, givenTo, problems };
}
