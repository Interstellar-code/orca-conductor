// Teams: files in the project (`.conductor/teams/*.team.json`) and presets in the plugin's storage.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { toJson } from "../shared/json";
import { PRESET_TEAMS, PRESET_TEAM_IDS } from "../shared/preset-teams";
import { checkTeam, parseTeam, PresetSchema, PROJECT_DIR, serializeTeam, teamFileName, teamTitle, TEAM_SUFFIX, TEAMS_DIR, type Preset, type Team } from "../shared/team";
import type { OrcaWorker } from "./adapter";
import type { LeadSession, TeamSource } from "./store";

export interface TeamFile {
  /** Relative to the workspace root, such as `.conductor/teams/web.team.json`. */
  file: string;
  title: string;
  team: Team | null;
  errors: string[];
}

/** The team files in a checkout. */
export async function teamFiles(root: string): Promise<TeamFile[]> {
  const dir = join(root, TEAMS_DIR);
  const names = await readdir(dir).catch(() => [] as string[]);
  const files: TeamFile[] = [];
  for (const name of names.filter((entry) => entry.endsWith(TEAM_SUFFIX)).sort()) {
    const file = `${TEAMS_DIR}/${name}`;
    const parsed = parseTeam(await readFile(join(dir, name), "utf8").catch(() => ""));
    files.push(parsed.ok ? { file, title: teamTitle(parsed.team, file), team: parsed.team, errors: [] } : { file, title: name.slice(0, -TEAM_SUFFIX.length), team: null, errors: parsed.errors });
  }
  return files;
}

async function ensureIgnored(root: string): Promise<void> {
  const ignore = join(root, PROJECT_DIR, ".gitignore");
  await writeFile(ignore, "# Conductor plugin: run report links are local; team files are shared.\nruns/\n", { flag: "wx" }).catch(() => undefined);
}

/** Edits an explicit file or creates a new file without overwriting an existing team. */
export async function saveTeamFile(root: string, team: Team, { file, slug }: { file?: string; slug?: string } = {}): Promise<string> {
  const checked = checkTeam(team);
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  await mkdir(join(root, TEAMS_DIR), { recursive: true });
  await ensureIgnored(root);
  const text = serializeTeam(checked.team);
  if (file) {
    await writeFile(join(root, file), text);
    return file;
  }
  const stem = slug ?? teamFileName(teamTitle(checked.team)).slice(0, -TEAM_SUFFIX.length);
  for (let index = 1; ; index += 1) {
    const relative = `${TEAMS_DIR}/${stem}${index === 1 ? "" : `-${index}`}${TEAM_SUFFIX}`;
    try {
      await writeFile(join(root, relative), text, { flag: "wx" });
      return relative;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
}

// ----- Presets

const PRESETS_KEY = "presets";

const StoredPresets = z.strictObject({
  version: z.literal(1),
  presets: z.array(z.unknown()),
  seeded: z.array(z.string().min(1)),
});
const presetWrites = new WeakMap<OrcaWorker["storage"], Promise<unknown>>();

function unpackPresets(value: unknown): { presets: readonly unknown[]; seeded: readonly string[] } {
  if (value == null) return { presets: [], seeded: [] };
  if (Array.isArray(value)) return { presets: value, seeded: [] };
  return StoredPresets.parse(value);
}

export async function readPresets(orca: OrcaWorker): Promise<Preset[]> {
  try {
    const { presets } = unpackPresets(await orca.storage.get(PRESETS_KEY));
    return presets.flatMap((entry) => {
      const parsed = PresetSchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    });
  } catch {
    return [];
  }
}

/** Serialize the entire strict read, transform and write for this worker's plugin storage. */
export function mutatePresets<T>(
  orca: OrcaWorker,
  transform: (presets: readonly Preset[], seeded: readonly string[]) => { result: T; presets?: readonly Preset[] },
): Promise<T> {
  const { storage } = orca;
  const change = async () => {
    const stored = unpackPresets(await storage.get(PRESETS_KEY));
    const presets = stored.presets.map((entry) => PresetSchema.parse(entry));
    const update = transform(presets, stored.seeded);
    if (update.presets) {
      const seeded = new Set(stored.seeded);
      const originals = new Map(presets.map((preset, index) => [preset, stored.presets[index]]));
      // Remember built-ins both before and after the edit, including a deletion from a legacy array.
      for (const { id } of presets) if (PRESET_TEAM_IDS.includes(id)) seeded.add(id);
      const entries = update.presets.map((preset) => {
        if (PRESET_TEAM_IDS.includes(preset.id)) seeded.add(preset.id);
        return originals.get(preset) ?? PresetSchema.parse(preset);
      });
      await storage.set(PRESETS_KEY, toJson({ version: 1, presets: entries, seeded: [...seeded] }));
    }
    return update.result;
  };
  const previous = presetWrites.get(storage) ?? Promise.resolve();
  const next = previous.then(change, change);
  presetWrites.set(storage, next);
  const clear = () => {
    if (presetWrites.get(storage) === next) presetWrites.delete(storage);
  };
  void next.then(clear, clear);
  return next;
}

export function seedPresets(orca: OrcaWorker): Promise<void> {
  return mutatePresets(orca, (presets, seeded) => {
    const present = new Set(presets.map(({ id }) => id));
    const unseeded = PRESET_TEAMS.filter(({ id }) => !seeded.includes(id));
    const additions = unseeded.filter(({ id }) => !present.has(id));
    if (additions.length) {
      const updatedAt = new Date().toISOString();
      return { result: undefined, presets: [...presets, ...additions.map((preset) => ({ ...preset, updatedAt }))] };
    }
    return { result: undefined, presets: unseeded.length ? presets : undefined };
  });
}

/** A lead's team: its file read again (so edits apply), its preset, else the copy taken when it started. */
export async function teamOfLead(orca: OrcaWorker, lead: LeadSession): Promise<{ team: Team; source: string }> {
  const source: TeamSource = lead.source;
  if (source.kind === "file") {
    const parsed = parseTeam(await readFile(join(lead.path, source.file), "utf8").catch(() => ""));
    if (parsed.ok) return { team: parsed.team, source: source.file };
    return { team: lead.team, source: `${source.file} (unreadable now; using the copy taken when the session started)` };
  }
  if (source.kind === "preset") {
    const preset = (await readPresets(orca)).find((entry) => entry.id === source.presetId);
    if (preset) return { team: { ...preset.team, preset: { id: preset.id, name: teamTitle(preset.team) } }, source: `the preset "${teamTitle(preset.team)}"` };
    return { team: lead.team, source: "a preset that was deleted (using the copy taken when the session started)" };
  }
  return { team: lead.team, source: "the team chosen when the session started" };
}

/** The team a native `@team` start names: a project file, a preset ID or title, else the only or default one. */
export async function resolveNamedTeam(orca: OrcaWorker, root: string, name: string, defaultTeam: string): Promise<{ team: Team; source: TeamSource } | null> {
  const files = (await teamFiles(root)).filter((entry) => entry.team);
  const presets = await readPresets(orca);
  const wanted = (name || defaultTeam).trim();
  if (wanted) {
    const folded = wanted.toLowerCase();
    const wantedFile = `${TEAMS_DIR}/${folded}${TEAM_SUFFIX}`;
    const file = files.find((entry) => entry.file.toLowerCase() === wantedFile)
      ?? files.find((entry) => entry.title.toLowerCase() === folded);
    if (file) return { team: file.team!, source: { kind: "file", file: file.file } };
    const preset = presets.find((entry) => entry.id === wanted)
      ?? presets.find((entry) => teamTitle(entry.team).toLowerCase() === folded);
    if (preset) return { team: { ...preset.team, preset: { id: preset.id, name: teamTitle(preset.team) } }, source: { kind: "preset", presetId: preset.id } };
    if (name) return null;
  }
  if (files.length === 1) return { team: files[0]!.team!, source: { kind: "file", file: files[0]!.file } };
  if (!files.length && presets.length === 1) return { team: { ...presets[0]!.team, preset: { id: presets[0]!.id, name: teamTitle(presets[0]!.team) } }, source: { kind: "preset", presetId: presets[0]!.id } };
  return null;
}
