import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { commandUses, type CommandDependencies } from "../shared/command-uses";
import type { FactorySettings } from "../shared/factory-settings";
import { matchPreset, teamTitle, TEAMS_DIR, type Preset, type Team } from "../shared/team";
import type { Flow } from "../shared/workstream-flow";
import type { OrcaWorker } from "./adapter";
import { withCommandReferences, type RecheckRoot } from "./command-reference-lock";
import { readFactorySettings } from "./factory-settings";
import { namedTeamFile, PresetStoreError, readPresets, teamFiles, type GuardPresetWrite, type TeamFile } from "./teams";
import { readWorkstreamCatalog } from "./workstream-flows";

export { withCommandReferences };

type Selection = { flowId: string; block: string; preset: Preset };
type FlowEntry = { id: string; flow: Flow };

/** StageRunner strips the prefix before lookup. Even a preset: reference can be shadowed by a file. */
function selections(flows: readonly FlowEntry[], files: readonly TeamFile[], presets: readonly Preset[]) {
  const readable = files.filter(file => file.team);
  const selected: Selection[] = [];
  const unreadable: string[] = [];
  for (const { id, flow } of flows) for (const block of flow.blocks) {
    if (block.kind !== "team" || !block.team.trim()) continue;
    const name = block.team.replace(/^preset:/, "").trim();
    if (namedTeamFile(readable, name)) continue;
    const preset = matchPreset(presets, name);
    if (typeof preset === "string" || !preset) unreadable.push(`${flow.name} › ${block.title}`);
    else selected.push({ flowId: id, block: block.id, preset });
  }
  return { selected, unreadable };
}

export async function readCommandDependencies(root: string, orca?: OrcaWorker) {
  const [catalog, files] = await Promise.all([
    readWorkstreamCatalog(root).catch(() => null), teamFiles(root).catch(() => null),
  ]);
  const presets = orca && files && catalog?.files.some(({ flow }) => flow.blocks.some(block => block.kind === "team" && block.team))
    ? await readPresets(orca).catch(() => []) : [];
  return projectCommandDependencies(catalog, files, presets);
}

export function projectCommandDependencies(catalog: Awaited<ReturnType<typeof readWorkstreamCatalog>> | null,
  files: TeamFile[] | null, presets: readonly Preset[]) {
  const flows = catalog ? [...catalog.files, ...catalog.bad.map(({ id }) => ({ id, flow: null }))] : [{ id: "workstreams", flow: null }];
  const teams: CommandDependencies["teams"][number][] = files ? [...files] : [{ file: TEAMS_DIR, title: TEAMS_DIR, team: null }];
  if (catalog && files) {
    const { selected, unreadable } = selections(catalog.files, files, presets);
    for (const { flowId, block, preset } of selected) {
      teams.push({ file: `preset:${preset.id}`, title: teamTitle(preset.team), team: preset.team,
        route: { tab: "workstreams", workstream: flowId, block } });
    }
    for (const label of unreadable) teams.push({ file: label, title: label, team: null });
  }
  return { flows, teams };
}

export async function readCommandUses(root: string, settings: FactorySettings, id: string, orca?: OrcaWorker) {
  return commandUses(id, { ...await readCommandDependencies(root, orca), settings });
}

function roleCommands(selected: Selection[]) {
  const refs = new Map<string, string>();
  for (const { flowId, block, preset } of selected) for (const { name, start } of preset.team.roles) {
    if (start?.kind === "condition" && start.check === "command" && start.command) {
      refs.set(JSON.stringify([flowId, block, preset.id, name]), start.command);
    }
  }
  return refs;
}

function additions(before: Selection[], after: Selection[]) {
  const prior = roleCommands(before);
  return [...roleCommands(after)].filter(([key, id]) => prior.get(key) !== id).map(([, id]) => id);
}

async function validateNewUses(root: string, ids: string[]) {
  if (!ids.length) return;
  const settings = await readFactorySettings(root);
  if (!settings.ok) throw new PresetStoreError(settings.error.message);
  for (const id of ids) {
    if (!settings.settings.commands.some(command => command.id === id && command.scope === null)) {
      throw new PresetStoreError(`The selected preset requires Factory command "${id}".`);
    }
  }
}

export async function checkFlowSelection(orca: OrcaWorker, root: string, id: string, flow: Flow, previous?: Flow) {
  if (!flow.blocks.some(block => block.kind === "team" && block.team)) return;
  const [files, presets] = await Promise.all([teamFiles(root), readPresets(orca)]);
  const before = previous ? selections([{ id, flow: previous }], files, presets).selected : [];
  await validateNewUses(root, additions(before, selections([{ id, flow }], files, presets).selected));
}

export async function checkTeamSelection(orca: OrcaWorker, root: string, file: string, team: Team | null) {
  const { files: flows } = await readWorkstreamCatalog(root);
  if (!flows.some(({ flow }) => flow.blocks.some(block => block.kind === "team" && block.team))) return;
  const [files, presets] = await Promise.all([teamFiles(root), readPresets(orca)]);
  const next = files.filter(entry => entry.file !== file);
  if (team) next.push({ file, title: teamTitle(team, file), team, digest: null, errors: [] });
  await validateNewUses(root, additions(selections(flows, files, presets).selected, selections(flows, next, presets).selected));
}

/** Called inside the storage writer queue, after draining prior selection changes. Never queue a
 * storage write from inside a root lock. Command removals only read the store under their root. */
export const guardPresetWrite: GuardPresetWrite = async (orca, before, after, commit) => {
  if (!after.some(({ team }) => team.roles.some(({ start }) => start?.kind === "condition" && start.check === "command" && start.command))) {
    return commit();
  }
  const { projects } = await orca.host.call<{ projects: { path?: string; hostId: string }[] }>("project.list", {});
  const affected = new Map<string, string>();
  const newUses = async (root: string) => {
    const { files: flows } = await readWorkstreamCatalog(root);
    if (!flows.length) return [];
    const teams = await teamFiles(root);
    return additions(selections(flows, teams, before).selected, selections(flows, teams, after).selected);
  };
  for (const { hostId, path } of projects) {
    if (hostId !== "local" || !path || !isAbsolute(path)) continue;
    const { dev, ino } = await stat(path, { bigint: true });
    const key = `${dev}:${ino}`;
    if (!affected.has(key) && (await newUses(path)).length) affected.set(key, path);
  }
  const roots = [...affected.keys()].sort();
  const checks: RecheckRoot[] = [];
  const lockNext = async (index: number): Promise<void> => {
    if (index < roots.length) {
      const key = roots[index];
      const root = affected.get(key)!;
      return withCommandReferences(root, async check => {
        checks.push(async () => {
          await validateNewUses(root, await newUses(root));
          await check();
        });
        await lockNext(index + 1);
      }, key);
    }
    await Promise.all(checks.map(check => check()));
    await commit();
  };
  await lockNext(0);
};
