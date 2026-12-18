import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, link, lstat, mkdir, open, realpath, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { baseName } from "../shared/paths";
import { parseTeam, PROJECT_DIR, teamFileName, teamTitle, TEAM_SUFFIX, TEAMS_DIR } from "../shared/team";
import { writeAtomic } from "./atomic-write";
import type { FactoryProject } from "./factory-root";
import { acquireWorkLock, type WorkLockOptions } from "./work-lock";
import { inspectTeamStarts, recheckTeamStarts, type CheckTeamSelection, type TeamFile } from "./teams";
import { withCommandReferences, type RecheckRoot } from "./command-reference-lock";

// The caller resolves the project through factoryRoot and serializes deletion with workstream writes.
export type BoardTeamFileContext = { project: FactoryProject; lockDir: string; lockOptions?: WorkLockOptions; checkSelection?: CheckTeamSelection };
type Failure = { ok: false; error: "outside-teams-dir" | "missing" | "exists" | "changed-outside" | "invalid" | "team-in-use" | "usage-unavailable"; digest?: string; errors?: string[]; usedBy?: unknown[] };
type ReadResult = { ok: true; text: string; digest: string } | Failure;
/** A new team file's mode, matching what saveTeamFile's writeFile gives under the usual umask. */
const NEW_TEAM_FILE_MODE = 0o644;

function validFile(file: string): boolean {
  return typeof file === "string" && !file.includes("\\") && file === `${TEAMS_DIR}/${baseName(file)}`
    && baseName(file).length > TEAM_SUFFIX.length && file.endsWith(TEAM_SUFFIX);
}

async function directory(root: string, create: boolean): Promise<{ dir: string; check: () => Promise<void> } | null> {
  const parent = join(await realpath(root), PROJECT_DIR);
  const dir = join(parent, "teams");
  const paths = [parent, dir];
  const identities: { dev: number; ino: number }[] = [];
  for (const path of paths) {
    try {
      if (create) await mkdir(path).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
      const stat = await lstat(path);
      if (!stat.isDirectory()) throw new Error("Unsafe team directory.");
      identities.push(stat);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT" && !create) return null;
      throw error;
    }
  }
  return { dir, check: async () => {
    for (const [index, path] of paths.entries()) {
      const stat = await lstat(path);
      if (!stat.isDirectory() || stat.dev !== identities[index].dev || stat.ino !== identities[index].ino) throw new Error("Unsafe team directory.");
    }
  } };
}

async function readFileAt(path: string): Promise<ReadResult> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: false, error: "missing" };
    throw error;
  }
  try {
    if (!(await handle.stat()).isFile()) throw new Error("Unsafe team file.");
    const bytes = await handle.readFile();
    return { ok: true, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), digest: createHash("sha256").update(bytes).digest("hex") };
  } finally {
    await handle.close();
  }
}

export async function readBoardTeamFile(project: FactoryProject, file: string): Promise<ReadResult> {
  if (!validFile(file)) return { ok: false, error: "outside-teams-dir" };
  const dir = await directory(project.root, false);
  return dir ? readFileAt(join(dir.dir, baseName(file))) : { ok: false, error: "missing" };
}

type TeamSave = { file: string; text: string; create?: boolean; baseDigest?: string };

export function saveBoardTeamFile(context: BoardTeamFileContext, input: TeamSave) {
  return withCommandReferences(context.project.root, check => saveTeamUnderLock(context, input, check));
}

async function saveTeamUnderLock(context: BoardTeamFileContext, input: TeamSave, recheckRoot: RecheckRoot): Promise<{ ok: true; file: string; digest: string; entry: TeamFile } | Failure> {
  const { project } = context;
  if (!validFile(input.file)) return { ok: false, error: "outside-teams-dir" };
  const name = baseName(input.file);
  const stem = name.slice(0, -TEAM_SUFFIX.length);
  if (input.create && (teamFileName(stem) !== name || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem))) return { ok: false, error: "outside-teams-dir" };
  if (Buffer.from(input.text, "utf8").toString("utf8") !== input.text) return { ok: false, error: "invalid", errors: ["Team text is not lossless UTF-8."] };
  const parsed = parseTeam(input.text);
  if (!parsed.ok) return { ok: false, error: "invalid", errors: parsed.errors };
  const lock = await acquireWorkLock(context.lockDir, context.lockOptions);
  try {
    const dir = await directory(project.root, !!input.create);
    if (!dir) return { ok: false, error: "missing" };
    const path = join(dir.dir, name);
    const current = input.create ? undefined : await readFileAt(path);
    if (current && !current.ok) return current;
    if (current && (!input.baseDigest || current.digest !== input.baseDigest)) return { ok: false, error: "changed-outside", digest: current.digest };
    const previous = current && parseTeam(current.text);
    const identity = current && await lstat(path);
    const { problems, revision } = await inspectTeamStarts(project.root, parsed.team, previous?.ok ? previous.team : undefined);
    if (problems.length) return { ok: false, error: "invalid", errors: problems };
    const recheck = async () => {
      await context.checkSelection?.(project.root, input.file, parsed.team);
      await recheckRoot();
      await recheckTeamStarts(project.root, revision);
      await dir.check();
    };
    if (!identity) {
      await dir.check();
      await writeFile(join(dir.dir, "..", ".gitignore"), "# Conductor plugin: run report links are local; team files are shared.\nruns/\n", { flag: "wx" }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
      const temp = join(dir.dir, `.${randomUUID()}.tmp`);
      await dir.check();
      const handle = await open(temp, "wx", 0o600);
      try {
        try {
          // Team files are shared project files: readable like the ones saveTeamFile writes, whatever the umask.
          await handle.chmod(NEW_TEAM_FILE_MODE);
          await handle.writeFile(input.text, "utf8");
        } finally {
          await handle.close();
        }
        await recheck();
        try {
          await link(temp, path);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") return { ok: false, error: "exists" };
          throw error;
        }
      } finally {
        await unlink(temp).catch(() => undefined);
      }
    } else {
      const state: { conflict?: ReadResult } = {};
      await dir.check();
      await writeAtomic(path, input.text, async (staged) => {
        await chmod(staged, identity.mode & 0o777);
        await recheck();
        const latest = await readFileAt(path);
        const actual = latest.ok && await lstat(path);
        if (!latest.ok || latest.digest !== input.baseDigest || !actual || actual.dev !== identity.dev || actual.ino !== identity.ino) {
          state.conflict = latest;
          throw new Error("Team file changed while saving.");
        }
      }).catch((error: unknown) => { if (!state.conflict) throw error; });
      if (state.conflict) return state.conflict.ok ? { ok: false, error: "changed-outside", digest: state.conflict.digest } : state.conflict;
    }
    // The file holds exactly input.text (lossless UTF-8 was checked above), so this digest is the revision the
    // next save or delete must carry, and the entry reports it too.
    const digest = createHash("sha256").update(input.text).digest("hex");
    return { ok: true, file: input.file, digest,
      entry: { file: input.file, title: teamTitle(parsed.team, input.file), team: parsed.team, errors: [], digest } };
  } finally {
    await lock.release();
  }
}

/** Deletes only the revision the caller read: baseDigest must match the file's current digest, as for a save. */
export async function deleteBoardTeamFile<T>(context: BoardTeamFileContext, input: { file: string; baseDigest?: string }, usageOf: (project: FactoryProject, file: string) => Promise<T[] | null>): Promise<{ ok: true } | Failure> {
  const { file } = input;
  if (!validFile(file)) return { ok: false, error: "outside-teams-dir" };
  const lock = await acquireWorkLock(context.lockDir, context.lockOptions);
  try {
    const dir = await directory(context.project.root, false);
    if (!dir) return { ok: false, error: "missing" };
    const path = join(dir.dir, baseName(file));
    const current = await readFileAt(path);
    if (!current.ok) return current;
    if (!input.baseDigest || current.digest !== input.baseDigest) return { ok: false, error: "changed-outside", digest: current.digest };
    const identity = await lstat(path);
    const usedBy = await usageOf(context.project, file);
    if (usedBy === null) return { ok: false, error: "usage-unavailable" };
    if (usedBy.length) return { ok: false, error: "team-in-use", usedBy };
    await context.checkSelection?.(context.project.root, file, null);
    await dir.check();
    const latest = await readFileAt(path);
    if (!latest.ok) return latest;
    const latestIdentity = await lstat(path);
    if (!latestIdentity.isFile() || latestIdentity.dev !== identity.dev || latestIdentity.ino !== identity.ino || latest.digest !== current.digest) {
      return { ok: false, error: "changed-outside", digest: latest.digest };
    }
    await dir.check();
    await unlink(path);
    return { ok: true };
  } finally {
    await lock.release();
  }
}
