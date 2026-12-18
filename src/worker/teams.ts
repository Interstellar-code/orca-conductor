// Teams: files in the project (`.conductor/teams/*.team.json`) and presets in the plugin's storage.
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { toJson } from "../shared/json";
import { PRESET_TEAMS, PRESET_TEAM_IDS } from "../shared/preset-teams";
import { startProblems } from "../shared/role-start";
import { checkTeam, matchPreset, parseTeam, PresetSchema, PROJECT_DIR, serializeTeam, teamFileName, teamTitle, TEAM_SUFFIX, TEAMS_DIR, type Preset, type Team } from "../shared/team";
import type { OrcaWorker } from "./adapter";
import type { LeadSession, TeamSource } from "./store";
import { readFactorySettings } from "./factory-settings";
import { writeAtomic } from "./atomic-write";
import { withCommandReferences } from "./command-reference-lock";

export interface TeamFile {
  /** Relative to the workspace root, such as `.conductor/teams/web.team.json`. */
  file: string;
  title: string;
  team: Team | null;
  errors: string[];
  unreadable?: true;
  /** SHA-256 hex of the file's raw bytes, the same digest `readBoardTeamFile` and the writers report. Null for a file this pass could not read. */
  digest: string | null;
}

export class TeamDirectoryReadError extends Error {}

/** The team files in a checkout. Only a missing directory means there are no teams. */
export async function teamFiles(root: string): Promise<TeamFile[]> {
  const dir = join(root, TEAMS_DIR);
  let entries;
  try {
    for (const path of [join(root, PROJECT_DIR), dir]) {
      if ((await lstat(path)).isSymbolicLink()) throw new Error("Unsafe team directory.");
    }
    entries = await readdir(dir, { withFileTypes: true });
  } catch (reason) {
    const error = reason as NodeJS.ErrnoException;
    if (error.code === "ENOENT") return [];
    throw new TeamDirectoryReadError(`Could not read ${TEAMS_DIR}/ (${error.code ?? error.message}).`);
  }
  const files: TeamFile[] = [];
  for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name === b.name ? 0 : 1)) {
    const { name } = entry;
    if (!name.endsWith(TEAM_SUFFIX)) continue;
    const file = `${TEAMS_DIR}/${name}`;
    const title = name.slice(0, -TEAM_SUFFIX.length);
    let text: string;
    let digest: string;
    try {
      if (!entry.isFile()) throw new Error("Not a regular file.");
      const bytes = await readFile(join(dir, name));
      // Parse the exact bytes the digest is taken over, so an entry's digest is the revision a save or delete must carry.
      digest = createHash("sha256").update(bytes).digest("hex");
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch (reason) {
      const error = reason as NodeJS.ErrnoException;
      if (error.code !== "ENOENT") files.push({ file, title, team: null, errors: [error.code ?? error.message], unreadable: true, digest: null });
      continue;
    }
    const parsed = parseTeam(text);
    files.push(parsed.ok ? { file, title: teamTitle(parsed.team, file), team: parsed.team, errors: [], digest } : { file, title, team: null, errors: parsed.errors, digest });
  }
  return files;
}

/** Checkout files take precedence over named presets. */
export function findTeamFile(files: readonly TeamFile[], name: string): TeamFile | undefined {
  const key = name.toLowerCase();
  return files.find((candidate) => candidate.file === name || candidate.title.toLowerCase() === key || candidate.file.toLowerCase().endsWith(`/${key}${TEAM_SUFFIX}`));
}

async function ensureIgnored(root: string): Promise<void> {
  const ignore = join(root, PROJECT_DIR, ".gitignore");
  await writeFile(ignore, "# Conductor plugin: run report links are local; team files are shared.\nruns/\n", { flag: "wx" }).catch(() => undefined);
}

export async function inspectTeamStarts(root: string, team: Team, previous?: Team): Promise<{ problems: string[]; revision?: string }> {
  const problems = startProblems(team).map(problem => problem.message);
  const uses = team.roles.filter(({ start }) => start?.kind === "condition" && start.check === "command" && start.command);
  if (!uses.length) return { problems };
  const settings = await readFactorySettings(root);
  if (!settings.ok) return { problems: [...problems, settings.error.message] };
  for (const { name, start } of uses) {
    if (start?.kind !== "condition") continue;
    if (settings.settings.commands.some(command => command.id === start.command && command.scope === null)) continue;
    if (previous?.roles.some(role => role.name === name && role.start?.kind === "condition"
      && role.start.check === "command" && role.start.command === start.command)) continue;
    problems.push(`${name}'s start check uses ${start.command}, which is not a command in this project with Factory scope.`);
  }
  return { problems, revision: settings.revision };
}

export async function projectStartProblems(root: string, team: Team): Promise<string[]> {
  return (await inspectTeamStarts(root, team)).problems;
}

export async function recheckTeamStarts(root: string, revision?: string) {
  if (!revision) return;
  const latest = await readFactorySettings(root);
  if (!latest.ok || latest.revision !== revision) throw new Error("Command settings changed while saving the team.");
}

/** Edits an explicit file or creates a new file without overwriting an existing team. */
export async function saveTeamFile(root: string, team: Team, { file, slug, projectRoot = root, checkSelection }: {
  file?: string; slug?: string; projectRoot?: string; checkSelection?: CheckTeamSelection;
} = {}): Promise<string> {
  const checked = checkTeam(team);
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  return withCommandReferences(projectRoot, async recheckRoot => {
    if (file && (file !== `${TEAMS_DIR}/${basename(file)}` || !file.endsWith(TEAM_SUFFIX))) throw new Error("Invalid team file.");
    const checkout = await realpath(root);
    const paths = [checkout, join(checkout, PROJECT_DIR), join(checkout, TEAMS_DIR)];
    const identities: { dev: number; ino: number }[] = [];
    for (const path of paths) {
      if (path !== checkout) await mkdir(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
      const stat = await lstat(path);
      if (!stat.isDirectory()) throw new Error("Unsafe team directory.");
      identities.push(stat);
    }
    const path = file && join(checkout, file);
    const identity = path ? await lstat(path, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    }) : undefined;
    if (identity && !identity.isFile()) throw new Error("Unsafe team file.");
    const before = path && identity ? await readFile(path) : undefined;
    const parsed = before && parseTeam(before.toString("utf8"));
    const { problems, revision } = await inspectTeamStarts(projectRoot, checked.team, parsed?.ok ? parsed.team : undefined);
    if (problems.length) throw new Error(problems.join("\n"));
    await ensureIgnored(checkout);
    const text = serializeTeam(checked.team);
    const recheck = async (relative: string) => {
      await checkSelection?.(checkout, relative, checked.team);
      await recheckRoot();
      await recheckTeamStarts(projectRoot, revision);
      if (await realpath(root) !== checkout) throw new Error("Team checkout changed while saving.");
      for (const [index, path] of paths.entries()) {
        const stat = await lstat(path);
        if (!stat.isDirectory() || stat.dev !== identities[index].dev || stat.ino !== identities[index].ino) throw new Error("Unsafe team directory.");
      }
    };
    if (file && path) {
      if (!identity || !before) {
        await recheck(file);
        await writeFile(path, text, { flag: "wx" });
        return file;
      }
      await writeAtomic(path, text, async staged => {
        await chmod(staged, Number(identity.mode & 0o777n));
        await recheck(file);
        const latest = await lstat(path, { bigint: true });
        if (latest.dev !== identity.dev || latest.ino !== identity.ino || !before.equals(await readFile(path))) {
          throw new Error("Team file changed while saving.");
        }
      });
      return file;
    }
    const stem = slug ?? teamFileName(teamTitle(checked.team)).slice(0, -TEAM_SUFFIX.length);
    for (let index = 1; ; index += 1) {
      const relative = `${TEAMS_DIR}/${stem}${index === 1 ? "" : `-${index}`}${TEAM_SUFFIX}`;
      await recheck(relative);
      try {
        await writeFile(join(checkout, relative), text, { flag: "wx" });
        return relative;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
  });
}

// ----- Presets

const PRESETS_KEY = "presets";

const StoredPresets = z.strictObject({
  version: z.literal(1),
  presets: z.array(z.unknown()),
  seeded: z.array(z.string().min(1)),
});
export type CheckTeamSelection = (root: string, file: string, team: Team | null) => Promise<void>;
export type GuardPresetWrite = (orca: OrcaWorker, before: readonly Preset[], after: readonly Preset[], commit: () => Promise<void>) => Promise<void>;

const presetWrites = new WeakMap<OrcaWorker["storage"], Promise<unknown>>();
const selections = new WeakMap<OrcaWorker["storage"], Set<Promise<unknown>>>();

/** Selection writes run concurrently but cannot overlap a machine preset mutation.
 * Register before awaiting the previous writer; the next writer snapshots all prior readers. */
export async function withPresetSelection<T>(orca: OrcaWorker, work: () => Promise<T>): Promise<T> {
  const { storage } = orca;
  const active = selections.get(storage) ?? new Set<Promise<unknown>>();
  selections.set(storage, active);
  const previous = presetWrites.get(storage) ?? Promise.resolve();
  const next = previous.then(work, work);
  active.add(next);
  try {
    return await next;
  } finally {
    active.delete(next);
  }
}

export class PresetStoreError extends Error {}

function unpackPresets(value: unknown): { presets: readonly unknown[]; seeded: readonly string[] } {
  if (value == null) return { presets: [], seeded: [] };
  if (Array.isArray(value)) return { presets: value, seeded: [] };
  const parsed = StoredPresets.safeParse(value);
  if (parsed.success) return parsed.data;
  if (typeof value === "object" && "version" in value && typeof value.version === "number" && value.version !== 1) {
    throw new PresetStoreError(`The preset store uses unsupported version ${value.version}. Update Conductor to a version that supports it.`);
  }
  const fields = parsed.error.issues.map(({ path, message }) => path.length ? `${path.join(".")}: ${message}` : message).join("; ");
  throw new PresetStoreError(`The preset store is malformed (${fields}). Restore it from a backup before editing presets.`);
}

function storedPresetId(entry: unknown): string | undefined {
  if (entry === null || typeof entry !== "object" || !("id" in entry)) return undefined;
  const parsed = PresetSchema.shape.id.safeParse(entry.id);
  return parsed.data;
}

export async function readPresets(orca: OrcaWorker): Promise<Preset[]> {
  const raw = await orca.storage.get(PRESETS_KEY).catch((cause: unknown) => {
    throw new PresetStoreError(cause instanceof Error ? cause.message : String(cause), { cause });
  });
  const { presets } = unpackPresets(raw);
  return presets.flatMap((entry) => {
    const parsed = PresetSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

/** Serialize reads and writes; keep raw entries the current schema cannot edit. */
export function mutatePresets<T>(
  orca: OrcaWorker,
  transform: (presets: readonly Preset[], seeded: readonly string[], damagedIds: ReadonlySet<string>) => {
    result: T; presets?: readonly Preset[]; deleteId?: string;
  },
  guard?: GuardPresetWrite,
): Promise<T> {
  const { storage } = orca;
  const change = async () => {
    const stored = unpackPresets(await storage.get(PRESETS_KEY));
    const presets: Preset[] = [];
    const originals = new Map<Preset, unknown>();
    const damaged = new Map<number, unknown>();
    const damagedIds = new Set<string>();
    for (const [index, raw] of stored.presets.entries()) {
      const parsed = PresetSchema.safeParse(raw);
      if (parsed.success) {
        presets.push(parsed.data);
        originals.set(parsed.data, raw);
      } else {
        damaged.set(index, raw);
        const id = storedPresetId(raw);
        if (id !== undefined) damagedIds.add(id);
      }
    }
    const update = transform(presets, stored.seeded, damagedIds);
    const { deleteId } = update;
    const deleted = deleteId !== undefined && (damagedIds.has(deleteId) || presets.some(({ id }) => id === deleteId));
    if (update.presets || deleted) {
      const updated = update.presets ?? presets;
      const remaining = deleted ? updated.filter(({ id }) => id !== deleteId) : updated;
      const seeded = new Set(stored.seeded);
      // Remember built-ins even when a deleted legacy entry no longer passes validation.
      for (const { id } of presets) if (PRESET_TEAM_IDS.includes(id)) seeded.add(id);
      for (const id of damagedIds) if (PRESET_TEAM_IDS.includes(id)) seeded.add(id);
      const entries: unknown[] = [];
      const next = remaining.values();
      const push = (preset: Preset) => {
        if (PRESET_TEAM_IDS.includes(preset.id)) seeded.add(preset.id);
        entries.push(originals.get(preset) ?? PresetSchema.parse(preset));
      };
      for (let index = 0; index < stored.presets.length; index += 1) {
        if (damaged.has(index)) {
          const raw = damaged.get(index);
          if (deleteId === undefined || storedPresetId(raw) !== deleteId) entries.push(raw);
        } else {
          const preset = next.next();
          if (!preset.done) push(preset.value);
        }
      }
      for (const preset of next) push(preset);
      const commit = async () => {
        if (!isDeepStrictEqual(stored, unpackPresets(await storage.get(PRESETS_KEY)))) {
          throw new PresetStoreError("Presets changed while saving. Reload and retry.");
        }
        await storage.set(PRESETS_KEY, toJson({ version: 1, presets: entries, seeded: [...seeded] }));
      };
      if (guard) await guard(orca, presets, remaining, commit);
      else await commit();
    }
    return update.result;
  };
  const previous = Promise.allSettled([presetWrites.get(storage), ...(selections.get(storage) ?? [])]);
  const next = previous.then(change);
  presetWrites.set(storage, next);
  const clear = () => {
    if (presetWrites.get(storage) === next) presetWrites.delete(storage);
  };
  void next.then(clear, clear);
  return next;
}

export function seedPresets(orca: OrcaWorker): Promise<void> {
  return mutatePresets(orca, (presets, seeded, damagedIds) => {
    const present = new Set(presets.map(({ id }) => id));
    const unseeded = PRESET_TEAMS.filter(({ id }) => !seeded.includes(id));
    const additions = unseeded.filter(({ id }) => !present.has(id) && !damagedIds.has(id));
    if (additions.length) {
      const updatedAt = new Date().toISOString();
      return { result: undefined, presets: [...presets, ...additions.map(({ id, team }) => ({ id, team: structuredClone(team), updatedAt }))] };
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
    const presets = await readPresets(orca).catch((error: unknown) => {
      if (!(error instanceof PresetStoreError)) throw error;
      return null;
    });
    if (!presets) return { team: lead.team, source: "an unreadable preset store (using the copy taken when the session started)" };
    const preset = presets.find((entry) => entry.id === source.presetId);
    if (preset) return { team: { ...preset.team, preset: { id: preset.id, name: teamTitle(preset.team) } }, source: `the preset "${teamTitle(preset.team)}"` };
    return { team: lead.team, source: "a preset that was deleted (using the copy taken when the session started)" };
  }
  return { team: lead.team, source: "the team chosen when the session started" };
}

export class AmbiguousPresetError extends Error {}

export function namedTeamFile(files: readonly TeamFile[], wanted: string) {
  const folded = wanted.toLowerCase();
  const wantedFile = `${TEAMS_DIR}/${folded}${TEAM_SUFFIX}`;
  return files.find(entry => entry.file === wanted || entry.file.toLowerCase() === wantedFile)
    ?? files.find(entry => entry.title.toLowerCase() === folded);
}

/** The team a native `@team` start names: a project file, a preset ID or title, else the only or default one. */
export async function resolveNamedTeam(orca: OrcaWorker, root: string, name: string, defaultTeam: string): Promise<{ team: Team; source: TeamSource } | null> {
  const files = (await teamFiles(root)).filter((entry) => entry.team);
  const wanted = (name || defaultTeam).trim();
  if (wanted) {
    const file = namedTeamFile(files, wanted);
    if (file) return { team: file.team!, source: { kind: "file", file: file.file } };
  }
  if (!wanted && files.length === 1) return { team: files[0]!.team!, source: { kind: "file", file: files[0]!.file } };
  const presets = await readPresets(orca);
  if (wanted) {
    const preset = matchPreset(presets, wanted);
    if (typeof preset === "string") throw new AmbiguousPresetError(preset);
    if (preset) return { team: { ...preset.team, preset: { id: preset.id, name: teamTitle(preset.team) } }, source: { kind: "preset", presetId: preset.id } };
    if (name) return null;
  }
  if (files.length === 1) return { team: files[0]!.team!, source: { kind: "file", file: files[0]!.file } };
  if (!files.length && presets.length === 1) return { team: { ...presets[0]!.team, preset: { id: presets[0]!.id, name: teamTitle(presets[0]!.team) } }, source: { kind: "preset", presetId: presets[0]!.id } };
  return null;
}
