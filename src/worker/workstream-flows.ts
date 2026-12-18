import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { link, lstat, mkdir, open, readdir, realpath, unlink } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { DECISION_POINT_IDS, resolveCommand, workstreamIdSchema, type FactorySettings, type RoutingRule } from "../shared/factory-settings";
import { namedBlockCommand } from "../shared/command-uses";
import { countFlowBlocks, FLOW_PRESETS } from "../shared/flow-presets";
import { PROJECT_DIR, TEAMS_DIR } from "../shared/team";
import type { BadFlow, FactoryServiceError, FlowFileErrorCode, FlowFileView, FlowServiceErrorCode, FlowsView, FlowWriteView } from "../shared/views";
import { MAX_FLOW_BYTES, parseFlow, type Flow } from "../shared/workstream-flow";
import { validateFlow, type FlowContext } from "../shared/workstream-validate";
import { syncDirectory, writeAtomic } from "./atomic-write";
import { withCommandReferences, type RecheckRoot } from "./command-reference-lock";
import type { FactoryProject } from "./factory-root";
import { readFactorySettings } from "./factory-settings";
import { AmbiguousPresetError, PresetStoreError, TeamDirectoryReadError } from "./teams";

const SUFFIX = ".flow.json";
const WORKSTREAMS_DIR = "workstreams";
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const decisionPoints = new Set<string>(DECISION_POINT_IDS);

type StoredFlow = Pick<FlowFileView, "id" | "path" | "flow" | "digest" | "modifiedAt">;
type Directory = { path: string; present: boolean };
type Catalog = { files: StoredFlow[]; bad: BadFlow[] };
type ResolveTeam = (name: string) => Promise<boolean>;

function failure<C extends FlowServiceErrorCode>(code: C, path: string, message: string): { ok: false; error: FactoryServiceError<C> } {
  return { ok: false, error: { code, path, message } };
}

async function lstatIfPresent(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

async function flowDirectory(root: string, create = false): Promise<Directory> {
  const parent = join(await realpath(root), PROJECT_DIR);
  const path = join(parent, WORKSTREAMS_DIR);
  for (const dir of [parent, path]) {
    let stat = await lstatIfPresent(dir);
    if (!stat && create) {
      try {
        await mkdir(dir);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      stat = await lstat(dir);
    }
    if (!stat) return { path, present: false };
    if (!stat.isDirectory()) throw new Error("Unsafe workstream directory.");
  }
  return { path, present: true };
}

function unreadable(id: string, path: string, code: FlowFileErrorCode = "read_failed", message = "Cannot read this workstream file."): BadFlow {
  return { id, path, code, message };
}

async function readFlow(path: string, id: string, onSource?: (source: string) => void): Promise<StoredFlow | BadFlow | null> {
  try {
    const stat = await lstatIfPresent(path);
    if (!stat) return null;
    if (!stat.isFile()) return unreadable(id, path);
    if (stat.size > MAX_FLOW_BYTES) return unreadable(id, path, "invalid_flow", "Flow exceeds 256 KB.");
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    let bytes: Buffer;
    try {
      const checked = await file.stat();
      if (!checked.isFile() || checked.dev !== stat.dev || checked.ino !== stat.ino || checked.size !== stat.size) return unreadable(id, path);
      const buffer = Buffer.allocUnsafe(stat.size + 1);
      let size = 0;
      while (size < buffer.length) {
        const { bytesRead } = await file.read(buffer, size, buffer.length - size, null);
        if (bytesRead === 0) break;
        size += bytesRead;
      }
      if (size !== stat.size) return unreadable(id, path);
      bytes = buffer.subarray(0, size);
    } finally {
      await file.close();
    }
    let text: string;
    try {
      text = decoder.decode(bytes);
    } catch {
      return unreadable(id, path, "invalid_json", "Flow is not valid UTF-8 JSON.");
    }
    const result = parseFlow(text);
    if (!result.ok) return { id, path, code: result.code, message: result.message, ...(result.path && { issuePath: result.path }) };
    onSource?.(text);
    return { id, path, flow: result.flow, digest: createHash("sha256").update(bytes).digest("hex"), modifiedAt: stat.mtime.toISOString() };
  } catch {
    return unreadable(id, path);
  }
}

export async function readConfirmedFlowSource(root: string, id: string, digest: string | null): Promise<string | null> {
  const directory = await flowDirectory(root);
  if (!directory.present || !workstreamIdSchema.safeParse(id).success) return null;
  let source: string | null = null;
  const entry = await readFlow(join(directory.path, `${id}${SUFFIX}`), id, text => { source = text; });
  return entry && "digest" in entry && entry.digest === digest ? source : null;
}

export async function readWorkstreamCatalog(root: string): Promise<Catalog> {
  const directory = await flowDirectory(root);
  const files: StoredFlow[] = [];
  const bad: BadFlow[] = [];
  if (directory.present) {
    for (const name of (await readdir(directory.path)).sort()) {
      if (!name.endsWith(SUFFIX)) continue;
      const id = name.slice(0, -SUFFIX.length);
      const path = join(directory.path, name);
      const item = workstreamIdSchema.safeParse(id).success
        ? await readFlow(path, id) : unreadable(id, path, "invalid_flow", "Invalid workstream file name.");
      if (!item) continue;
      if ("code" in item) bad.push(item);
      else files.push(item);
    }
  }
  return { files, bad };
}

export async function flowContext(flows: Record<string, Flow>, settings: FactorySettings, resolveTeam: ResolveTeam): Promise<Omit<FlowContext, "workstreamId">> {
  const names = new Set<string>();
  for (const flow of Object.values(flows)) {
    for (const block of flow.blocks) if (block.kind === "team" && block.team.trim()) names.add(block.team);
  }
  const known = new Set<string>();
  const ambiguous = new Map<string, string>();
  await Promise.all([...names].map(async (name) => {
    try {
      if (await resolveTeam(name)) known.add(name);
    } catch (error) {
      if (!(error instanceof AmbiguousPresetError)) throw error;
      ambiguous.set(name, error.message);
    }
  }));
  return {
    flows, decisionPoints, gates: settings.gates, hasTeam: (name) => known.has(name),
    teamProblem: (name) => ambiguous.get(name),
    resolveCommand: (id, workstream) => resolveCommand(settings.commands, id, workstream),
  };
}

function flowView(record: StoredFlow, context: Omit<FlowContext, "workstreamId">): FlowFileView {
  const { id, flow } = record;
  const stageNumbers: Record<string, string> = {};
  for (const block of flow.blocks) if (block.kind === "team" && block.stage !== undefined) stageNumbers[block.id] = block.stage;
  return { ...record, stageNumbers, counts: countFlowBlocks(flow.blocks), problems: validateFlow(flow, { ...context, workstreamId: id }) };
}

export async function listWorkstreamFlows(project: FactoryProject, resolveTeam: ResolveTeam): Promise<FlowsView> {
  const { root } = project;
  const settings = await readFactorySettings(root);
  if (!settings.ok) return settings;
  try {
    const { files, bad } = await readWorkstreamCatalog(root);
    const flows = Object.fromEntries(files.map(({ id, flow }) => [id, flow]));
    const context = await flowContext(flows, settings.settings, resolveTeam);
    const present = new Set([...Object.keys(flows), ...bad.map(({ id }) => id)]);
    const presets = FLOW_PRESETS.map(({ flow: _flow, ...preset }) => ({ ...preset, installed: present.has(preset.id) }));
    return { ...project, flows: files.map((file) => flowView(file, context)), bad, presets };
  } catch (error) {
    if (error instanceof TeamDirectoryReadError) return failure("read_failed", join(root, TEAMS_DIR), error.message);
    return failure("read_failed", join(root, PROJECT_DIR, WORKSTREAMS_DIR), "Could not read the project's workstreams or teams.");
  }
}

export async function hasRoutingTarget(root: string, { workstream, block }: RoutingRule["goesTo"]): Promise<boolean> {
  if (!workstreamIdSchema.safeParse(workstream).success) return false;
  try {
    const { path, present } = await flowDirectory(root);
    if (!present) return false;
    const loaded = await readFlow(join(path, `${workstream}${SUFFIX}`), workstream);
    return !!loaded && "flow" in loaded && (block === null || loaded.flow.blocks.some(({ id }) => id === block));
  } catch {
    return false;
  }
}

type ConfirmedFlowWrite = { baseDigest: string | null; admit?: () => void };
type FlowAdmission = { recheck: RecheckRoot; checkSelection?: (root: string, id: string, flow: Flow, previous?: Flow) => Promise<void> };
export function saveWorkstreamFlow(project: FactoryProject, id: string, input: unknown, resolveTeam: ResolveTeam, confirmed?: ConfirmedFlowWrite, held?: FlowAdmission): Promise<FlowWriteView> {
  const write = (lock: FlowAdmission) => writeFlow(project, id, input, resolveTeam, lock, confirmed?.baseDigest === null, confirmed);
  return held ? write(held) : withCommandReferences(project.root, recheck => write({ recheck }));
}

export async function installFlowPreset(project: FactoryProject, name: string, id: string | undefined, resolveTeam: ResolveTeam, held?: FlowAdmission): Promise<FlowWriteView> {
  const preset = typeof name === "string" && FLOW_PRESETS.find((entry) => entry.id === name.trim().toLowerCase());
  if (!preset) return failure("unknown_preset", join(project.root, PROJECT_DIR, WORKSTREAMS_DIR), "Unknown workstream preset.");
  const write = (lock: FlowAdmission) => writeFlow(project, id ?? preset.id, preset.flow, resolveTeam, lock, true);
  return held ? write(held) : withCommandReferences(project.root, recheck => write({ recheck }));
}

async function writeFlow(project: FactoryProject, id: string, input: unknown, resolveTeam: ResolveTeam, { recheck: recheckRoot, checkSelection }: FlowAdmission, createOnly: boolean, confirmed?: ConfirmedFlowWrite): Promise<FlowWriteView> {
  const { root } = project;
  const folder = join(root, PROJECT_DIR, WORKSTREAMS_DIR);
  if (!workstreamIdSchema.safeParse(id).success) return failure("invalid_id", folder, "Invalid workstream id.");
  let parsed;
  try {
    parsed = parseFlow(JSON.stringify(input) ?? "");
  } catch {
    return failure("invalid_flow", folder, "Flow must be JSON serializable.");
  }
  if (!parsed.ok) return failure(parsed.code, join(folder, `${id}${SUFFIX}`), parsed.path ? `${parsed.path}: ${parsed.message}` : parsed.message);
  const flow = parsed.flow;
  const body = `${JSON.stringify(flow, null, 2)}\n`;
  if (Buffer.byteLength(body) > MAX_FLOW_BYTES) return failure("invalid_flow", folder, "Flow exceeds 256 KB.");
  let path: string;
  try {
    path = join((await flowDirectory(root)).path, `${id}${SUFFIX}`);
  } catch {
    return failure("read_failed", folder, "Could not read the workstream directory.");
  }
  const exists = () => failure("exists", path, "A workstream with this id already exists.");
  const stale = failure("write_failed", path, "Workstream or command settings changed before replacement.");
  let context: Omit<FlowContext, "workstreamId">;
  let revision: string;
  let original: StoredFlow | undefined;
  let identity: Stats | undefined;
  let parent: Stats | undefined;
  let damaged: BadFlow | undefined;
  try {
    parent = await lstatIfPresent(folder);
    identity = await lstatIfPresent(path);
    if (createOnly && identity) return exists();
    const catalog = await readWorkstreamCatalog(root);
    const corrupt = catalog.bad.find((row) => row.id === id);
    if (corrupt) return createOnly ? exists() : { ok: false, error: corrupt };
    original = catalog.files.find(row => row.id === id);
    if (!!original !== !!identity || (confirmed && (original?.digest ?? null) !== confirmed.baseDigest)) return stale;
    const settings = await readFactorySettings(root);
    if (!settings.ok) return settings;
    revision = settings.revision;
    const flows = Object.fromEntries(catalog.files.map(({ id, flow }) => [id, flow]));
    flows[id] = flow;
    context = await flowContext(flows, settings.settings, resolveTeam);
    for (const block of flow.blocks) {
      const command = namedBlockCommand(block);
      if (!command || resolveCommand(settings.settings.commands, command, id)) continue;
      // Incomplete drafts can retain an existing broken selection, never introduce one.
      if (original?.flow.blocks.some(old => old.id === block.id && old.kind === block.kind && namedBlockCommand(old) === command)) continue;
      return failure("invalid_flow", path, `Command "${command}" is not available in this workstream.`);
    }
  } catch {
    return failure("read_failed", path, "Could not read the project's workstreams or teams.");
  }
  try {
    confirmed?.admit?.();
    await recheckRoot();
    const directory = await flowDirectory(root, true);
    const expectedDir = parent ?? await lstat(directory.path);
    const check = async () => {
      await checkSelection?.(root, id, flow, original?.flow);
      await recheckRoot();
      const settings = await readFactorySettings(root);
      const dir = await lstat((await flowDirectory(root)).path);
      if (!settings.ok || settings.revision !== revision || dir.dev !== expectedDir.dev || dir.ino !== expectedDir.ino) throw stale;
      if (original) {
        const latest = await readFlow(path, id);
        if (latest && "code" in latest) {
          damaged = latest;
          throw stale;
        }
        const actual = await lstatIfPresent(path);
        if (!latest || latest.digest !== original.digest || !actual || actual.dev !== identity?.dev || actual.ino !== identity.ino) throw stale;
      }
      confirmed?.admit?.();
    };
    if (!original) {
      const staged = `${path}.${randomUUID()}.new`;
      await writeAtomic(staged, body, undefined, true);
      try {
        await check();
        await link(staged, path);
        await syncDirectory(folder);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return exists();
        throw error;
      } finally {
        await unlink(staged);
      }
    } else if (confirmed && isDeepStrictEqual(original.flow, flow)) {
      await check();
      return { ...project, ...flowView(original, context) };
    } else {
      await writeAtomic(path, body, check, !!confirmed);
    }
    const modifiedAt = (await lstat(path)).mtime.toISOString();
    const digest = createHash("sha256").update(body).digest("hex");
    return { ...project, ...flowView({ id, path, flow, modifiedAt, digest }, context) };
  } catch (error) {
    if (error === stale) return damaged ? { ok: false, error: damaged } : stale;
    if (error instanceof PresetStoreError) return failure("invalid_flow", path, error.message);
    return failure("write_failed", path, "Could not write this workstream file.");
  }
}
