import type { CommandsView, UiTestView } from "../shared/board-views";
import type { CapabilityCatalogView } from "../shared/capabilities";
import { resolveM6Settings } from "../shared/factory-settings";
import type { PatchProposal } from "../shared/settings-review";
import type { SkillsScan } from "../shared/skills";
import { KNOWN_AGENTS, type Team } from "../shared/team";
import { allTesters, BUILTIN_TESTERS, COMPUTER_USE_NOTE, isUiDriver, RECORDING_AVAILABLE, testerUses, type UiTestSettings, type UiTester } from "../shared/uitest";
import { readFactorySettings } from "./factory-settings";
import { TeamDirectoryReadError, teamFiles } from "./teams";

async function projectTeams(root: string) {
  const teams: Pick<Team, "name" | "roles">[] = [];
  let files;
  try {
    files = await teamFiles(root);
  } catch (error) {
    if (!(error instanceof TeamDirectoryReadError)) throw error;
    return { teams, incomplete: true };
  }
  for (const { team, title } of files) {
    if (team) teams.push({ name: title, roles: team.roles });
  }
  return { teams, incomplete: teams.length !== files.length };
}

/** A role can pick a tester after review opens, without changing the settings revision. */
export async function checkTesterChange(root: string, command: PatchProposal) {
  const patch = command.patches.find(({ path }) => path[0] === "uitest" && path[1] === "testers");
  if (!patch) return;
  const current = await readFactorySettings(root);
  if (!current.ok) throw new Error(current.error.message);
  const settings = resolveM6Settings(current.settings).uitest;
  // The review registry has already validated this whole-list patch.
  const next = allTesters({ ...settings, testers: "remove" in patch ? [] : patch.value as UiTester[] });
  const removed = allTesters(settings).filter(old => !next.some(t => t.id === old.id && t.kind === old.kind && (!old.on || t.on)));
  if (!removed.length) return;
  const { teams, incomplete } = await projectTeams(root);
  if (incomplete) throw new Error("Could not check which teams use UI testers. Check the project’s team files.");
  for (const { id } of removed) {
    if (testerUses(teams, id).length) throw new Error("A team uses this UI tester. Change its picks before hiding or removing it.");
  }
}

export async function uiTestView(root: string, settings: UiTestSettings, scan: SkillsScan | undefined, catalog: CapabilityCatalogView | null, list: CommandsView | null): Promise<UiTestView> {
  const { teams, incomplete } = await projectTeams(root);
  const commands = list?.ok ? list.commands.filter(c => c.scope === null).map(({ id, name }) => ({ id, name, kind: "terminal" as const })) : null;
  const states = Object.values(scan?.agents ?? {});
  const readable = (kind: "skills" | "mcp") => scan?.scannedAt && scan.cli === "ok" && states.some(a => a?.[kind] === "ok") && !states.some(a => a?.[kind] === "unreadable");
  const skills = readable("skills") && catalog?.skills ? { names: catalog.skills.filter(s => isUiDriver(s.name, "skill")).map(s => s.name) } : null;
  const fallback = states.some(a => a?.mcp === "off") && !states.some(a => a?.mcp === "unreadable") && catalog?.mcp?.length;
  const mcp = (readable("mcp") || fallback) && catalog?.mcp ? { names: catalog.mcp.filter(s => isUiDriver(s.name, "mcp", s.summary)).map(s => s.name) } : null;
  const everyone = [...new Set([...KNOWN_AGENTS, ...(catalog?.agents.map(a => a.id) ?? []), ...teams.flatMap(team => team.roles.map(r => r.agent))])];
  const testers = allTesters(settings).map(({ id, kind, on }) => {
    const row = { id, kind, name: id, offered: on, usedBy: testerUses(teams, id), agents: everyone, unavailableFor: [] };
    if (kind === "orca") {
      const name = BUILTIN_TESTERS.find(t => t.id === id)!.name;
      return id === "orca-browser"
        ? { ...row, name, ref: "Comes with Orca · orca-cli skill", best: "Web apps", what: "Opens the app in Orca’s browser to visit pages, click, fill forms and take screenshots.", note: "Nothing to install. The default for web apps." }
        : { ...row, name, ref: "Comes with Orca · computer-use skill", best: "Desktop apps, Chrome or Safari windows", what: "Drives a real app window through its accessibility tree: clicks, typing, menus, dialogs and screenshots.", note: COMPUTER_USE_NOTE };
    }
    if (kind === "command") return { ...row, name: commands?.find(c => c.id === id)?.name ?? id, ref: "Settings › Commands", best: "Repeatable pass or fail", what: "Runs the project’s test command and checks its exit code." };
    const skill = kind === "skill";
    const field = skill ? "skills" : "mcp";
    const entry = catalog?.[field]?.find(e => e.name === id);
    const agents: string[] = [];
    const unavailableFor: string[] = [];
    // A failed scan can retain old entries. Neither stale positives nor missing rows prove availability.
    if (catalog && entry && scan?.scannedAt && scan.cli === "ok") {
      for (const { id: agent } of catalog.agents) {
        const status = scan.agents[agent === "opencode2" ? "opencode" : agent]?.[field];
        if (status !== "ok" || catalog.unknownAgents?.[field]?.includes(agent) || entry.unknownFor?.includes(agent)) continue;
        if (entry.agents.includes(agent)) agents.push(agent);
        else unavailableFor.push(agent);
      }
    }
    return { ...row, agents, unavailableFor, ref: skill ? "Settings › Skills" : "orca mcp list", best: /desktop/i.test(id) ? "Desktop apps" : "Web apps",
      what: skill ? "The agent follows this skill to test the app." : "The agent calls this server’s tools to test the app." };
  });
  return { settings, testers, skills, mcp, commands, recordingAvailable: RECORDING_AVAILABLE, ...(incomplete && { usageIncomplete: true }) };
}
