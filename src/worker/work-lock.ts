// Cross-process write lock under a Conductor state namespace: atomic mkdir acquisition, owner record,
// bounded retry with typed busy error, single-use release, and no automatic stale-lock stealing.
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, readdir, rmdir, unlink, type FileHandle } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { digestBrief } from "../shared/approvals";
import { setTimeout as delay } from "node:timers/promises";
import { validateFactoryPaths, workLockDir, workLockOwnerFile } from "../shared/paths";
import { isTimestamp } from "../shared/work-items";

export const WORK_LOCK_ATTEMPTS = 5;
export const WORK_LOCK_RETRY_MS = 20;
export const workstreamDeleteJournalDir = "workstream-deletes";

export const workstreamDeleteKey = (value: unknown) => digestBrief(value).slice("sha256:".length);

/** Call after acquiring work.lock and before committing an affected item or flow. */
export async function assertWorkstreamWriteAdmitted(dir: string, stateRoot: string | undefined, target: {
  itemId?: string; projectId?: string | null; projectPath?: string | null; workstream?: string | null;
}): Promise<void> {
  const folder = join(dir, workstreamDeleteJournalDir);
  if (!validateFactoryPaths(stateRoot, dir) || !validateFactoryPaths(undefined, folder)) return;
  for (const entry of await readdir(folder)) {
    if (!/^[a-f0-9]{64}$/.test(entry)) continue;
    const operation = join(folder, entry);
    const pending = join(operation, "pending");
    if (!validateFactoryPaths(undefined, operation) || !validateFactoryPaths(undefined, pending)) continue;
    const has = async (key: string[]) => lstat(join(pending, workstreamDeleteKey(key))).then(() => true, error => {
      if (error.code === "ENOENT") return false;
      throw new Error(`Cannot inspect workstream deletion ${entry}.`, { cause: error });
    });
    if ((target.itemId && await has(["item", target.itemId]))
      || (target.workstream && (
        (target.projectId && await has(["project", target.projectId, target.workstream]))
        || (target.projectId == null && target.projectPath && await has(["path", target.projectPath, target.workstream]))
      ))) throw new Error(`Retry pending workstream deletion ${entry} before making this change.`);
  }
}

export interface WorkLockOwner {
  pid: number;
  token: string;
  createdAt: string;
  hostname: string;
}

export interface WorkLock {
  readonly path: string;
  readonly owner: WorkLockOwner | null;
  release(): Promise<void>;
}

export interface WorkLockOptions {
  stateRoot?: string;
  log?: (message: string) => void;
  /** Injectable wait for deterministic tests; defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Per-store deduplication set so a held lock instance is logged once, not on every retry or call. */
  loggedBusy?: Set<string>;
}

export class WorkLockBusyError extends Error {
  readonly path: string;
  readonly ownerPid: number | null;

  constructor(path: string, ownerPid: number | null) {
    super(
      ownerPid !== null
        ? `The Conductor state lock ${path} is held by another worker (pid ${ownerPid}).`
        : `The Conductor state lock ${path} is held by another worker.`,
    );
    this.name = "WorkLockBusyError";
    this.path = path;
    this.ownerPid = ownerPid;
  }
}

function parseOwner(raw: string): WorkLockOwner | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (typeof record.pid !== "number" || !Number.isInteger(record.pid) || record.pid <= 0) return null;
  if (typeof record.token !== "string" || record.token.trim() === "") return null;
  if (typeof record.createdAt !== "string" || !isTimestamp(record.createdAt)) return null;
  if (typeof record.hostname !== "string" || !record.hostname.trim()) return null;
  return {
    pid: record.pid,
    token: record.token,
    createdAt: record.createdAt,
    hostname: record.hostname,
  };
}

async function readOwner(dir: string, stateRoot: string | undefined): Promise<WorkLockOwner | null> {
  // Unsafe owner paths (symlink, hardlink, directory) are an error in their own right, not a busy outcome.
  const exists = validateFactoryPaths(stateRoot, dir, "work.lock", "owner.json");
  if (!exists) return null;
  try {
    return parseOwner(await readFile(workLockOwnerFile(dir), "utf8"));
  } catch {
    return null;
  }
}

type Identity = { dev: bigint; ino: bigint };

async function identityOf(path: string): Promise<Identity> {
  const { dev, ino } = await lstat(path, { bigint: true });
  return { dev, ino };
}

/**
 * Whether a path still names the very directory entry this operation created. The chain is checked from the root
 * down first, so a swapped namespace or lock folder is refused, and the identity check means a cleanup or release
 * never removes another worker's lock or owner file that now sits at the same pathname.
 */
async function stillOurs(path: string, ours: Identity | undefined, check: () => void): Promise<boolean> {
  // No usable identity (some filesystems, Windows ones among them, can report inode 0 for every entry) is no proof.
  if (!proves(ours)) return false;
  check();
  let now: Identity;
  try {
    now = await identityOf(path);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
  return proves(now) && now.dev === ours.dev && now.ino === ours.ino;
}

/** Whether an identity can tell two entries apart: a bigint device and a non-zero bigint inode. */
function proves(identity: Identity | undefined): identity is Identity {
  return typeof identity?.dev === "bigint" && typeof identity.ino === "bigint" && identity.ino !== 0n;
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
    ? error.code
    : undefined;
}

export async function acquireWorkLock(dir: string, options: WorkLockOptions = {}): Promise<WorkLock> {
  const { stateRoot, log = () => {}, sleep = delay, loggedBusy } = options;
  const lockPath = workLockDir(dir);
  const ownerPath = workLockOwnerFile(dir);

  // Validate the namespace chain before touching the filesystem, and ensure the namespace folder exists.
  validateFactoryPaths(stateRoot, dir, "work.lock");
  if (!validateFactoryPaths(stateRoot, dir)) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    validateFactoryPaths(stateRoot, dir, "work.lock");
  }

  for (let attempt = 0; attempt < WORK_LOCK_ATTEMPTS; attempt += 1) {
    validateFactoryPaths(stateRoot, dir, "work.lock");
    try {
      await mkdir(lockPath, { mode: 0o700 });
    } catch (error) {
      if (errorCode(error) !== "EEXIST") throw error;
      // Validate lock dir and owner file on contention; an unsafe owner path throws rather than reporting busy.
      validateFactoryPaths(stateRoot, dir, "work.lock", "owner.json");
      if (attempt < WORK_LOCK_ATTEMPTS - 1) {
        await sleep(WORK_LOCK_RETRY_MS);
        continue;
      }
      const existing = await readOwner(dir, stateRoot);
      const busy = new WorkLockBusyError(lockPath, existing?.pid ?? null);
      const key = existing ? `${lockPath}\0${existing.token}` : lockPath;
      if (!loggedBusy?.has(key)) {
        loggedBusy?.add(key);
        log(busy.message);
      }
      throw busy;
    }

    // Acquired the lock directory: write owner.json immediately; never retry a lock this operation created.
    // Residual window (accepted, not designed out): if the namespace folder is moved or replaced after the mkdir
    // above but before owner.json is written, this call still succeeds on the displaced lock. POSIX offers no
    // atomic check for that; the folder is private to this user and only Conductor writes there.
    const owner: WorkLockOwner = {
      pid: process.pid,
      token: randomUUID(),
      createdAt: new Date().toISOString(),
      hostname: hostname(),
    };
    const checkLock = () => void validateFactoryPaths(stateRoot, dir, "work.lock");
    const checkOwner = () => void validateFactoryPaths(stateRoot, dir, "work.lock", "owner.json");
    let lockId: Identity | undefined;
    let ownerId: Identity | undefined;
    let handle: FileHandle | undefined;
    try {
      lockId = await identityOf(lockPath);
      validateFactoryPaths(stateRoot, dir, "work.lock", "owner.json");
      handle = await open(ownerPath, "wx", 0o600);
      // The identity of the file this handle opened, not of whatever the pathname names a moment later.
      const { dev, ino } = await handle.stat({ bigint: true });
      ownerId = { dev, ino };
      await handle.writeFile(`${JSON.stringify(owner, null, 2)}\n`, "utf8");
      await handle.close();
      handle = undefined;
    } catch (writeError) {
      if (handle) {
        try {
          await handle.close();
        } catch {
          // Keep the original write error.
        }
      }
      try {
        // Remove only what this operation created and still finds at its path; anything else stays.
        // Residual window: the identity check and the unlink or rmdir are separate calls (see release).
        if (!proves(lockId) || (ownerId !== undefined && !proves(ownerId))) {
          log(`work-lock: left ${lockPath} in place after owner write failure: the filesystem gives no file identity to prove it is this worker's`);
        } else {
          if (ownerId && (await stillOurs(ownerPath, ownerId, checkOwner))) await unlink(ownerPath);
          if (await stillOurs(lockPath, lockId, checkLock)) await rmdir(lockPath);
          else log(`work-lock: left ${lockPath} in place after owner write failure: it is no longer this worker's lock`);
        }
      } catch (cleanupError) {
        log(`work-lock: failed to clean up ${lockPath} after owner write failure: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
      }
      throw writeError;
    }

    let released = false;
    const ourLock = lockId;
    const ourOwner = ownerId;
    return {
      path: lockPath,
      owner,
      async release(): Promise<void> {
        if (released) return;
        released = true;
        try {
          // Revalidate the chain and confirm both entries are still the ones this lock created before deleting,
          // so a swapped namespace or a successor's lock is never removed by this release. Residual window
          // (accepted): each check and its unlink or rmdir are separate calls, because POSIX has no atomic
          // remove-by-identity; a folder replaced between them is not detected. The folder is private to this
          // user and only Conductor writes there.
          if (!proves(ourLock) || !proves(ourOwner)) {
            log(`work-lock: left ${lockPath} in place on release: the filesystem gives no file identity to prove it is this worker's`);
            return;
          }
          if (await stillOurs(ownerPath, ourOwner, checkOwner)) {
            await unlink(ownerPath);
          } else if (await exists(ownerPath)) {
            log(`work-lock: left ${lockPath} in place on release: its owner record is no longer this worker's`);
            return;
          }
          if (await stillOurs(lockPath, ourLock, checkLock)) await rmdir(lockPath);
          else log(`work-lock: left ${lockPath} in place on release: it is no longer this worker's lock`);
        } catch (releaseError) {
          log(`work-lock: failed to release ${lockPath}: ${releaseError instanceof Error ? releaseError.message : String(releaseError)}`);
        }
      },
    };
  }

  // Unreachable because the final attempt either acquires or throws WorkLockBusyError.
  throw new WorkLockBusyError(lockPath, null);
}
