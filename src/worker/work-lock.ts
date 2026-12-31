// Cross-process write lock under a Conductor state namespace: the lock folder is published complete with its owner
// record by one atomic rename, waits are bounded with a typed busy error, and release is single-use. A lock is set
// aside automatically only when its owner is proven gone; age alone is never proof.
import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, readdir, rename, rm, rmdir, type FileHandle } from "node:fs/promises";
import { hostname, uptime } from "node:os";
import { join } from "node:path";
import { digestBrief } from "../shared/approvals";
import { setTimeout as delay } from "node:timers/promises";
import { validateFactoryPaths, workLockDir, workLockOwnerFile } from "../shared/paths";
import { isTimestamp } from "../shared/work-items";

export const WORK_LOCK_ATTEMPTS = 5;
export const WORK_LOCK_RETRY_MS = 20;
/** For factory state that several saves share: wait out an ordinary save instead of failing. */
export const SHARED_SAVE_WAIT_MS = 2_000;
/**
 * Clock slack before a lock whose recorded pid is in use again counts as older than this system start. Accepted limit:
 * the start time comes from the wall clock, so a forward jump longer than the uptime during a hold would defeat it.
 */
const BOOT_SLACK_MS = 60_000;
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
  /** How long to keep trying while another save holds the lock. The default is 4 short waits (80 ms). */
  waitMs?: number;
  /** Injectable wait for deterministic tests; defaults to a real timer. */
  sleep?: (ms: number) => Promise<void>;
  /** Per-store deduplication set so a held lock instance is logged once, not on every retry or call. */
  loggedBusy?: Set<string>;
}

export class WorkLockBusyError extends Error {
  readonly path: string;
  readonly ownerPid: number | null;

  constructor(path: string, ownerPid: number | null) {
    const holder = ownerPid === null ? "another worker"
      : ownerPid === process.pid ? `another save in this worker (pid ${ownerPid})` : `another worker (pid ${ownerPid})`;
    super(`The Conductor state lock ${path} is held by ${holder}.`);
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

/** Locks this process is publishing or holding. A shutdown waits for them, because the host exits right after it. */
let active = 0;
const idleWaiters = new Set<() => void>();

function settleLock(): void {
  active -= 1;
  if (active > 0) return;
  for (const wake of idleWaiters) wake();
  idleWaiters.clear();
}

/** Waits until this process holds no work lock, up to `timeoutMs`. Returns whether every lock was released. */
export async function drainWorkLocks(timeoutMs: number): Promise<boolean> {
  if (active === 0) return true;
  return new Promise<boolean>((resolve) => {
    const wake = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      idleWaiters.delete(wake);
      resolve(false);
    }, timeoutMs);
    idleWaiters.add(wake);
  });
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Only "no such process" is proof. EPERM means the process is there but belongs to someone else.
    return errorCode(error) !== "ESRCH";
  }
}

/** macOS changes the suffix with the network (`.local`, `.lan`), so only the first label identifies the machine. */
const machine = (name: string) => name.split(".")[0]!.toLowerCase();

/** Rename failures that mean another folder is already at the target. Windows reports EPERM or EACCES for that. */
const OCCUPIED = new Set(["EEXIST", "ENOTEMPTY", "EPERM", "EACCES"]);

/**
 * Sets aside a lock whose owner is proven gone: the recorded process no longer exists on this machine, or the lock is
 * older than the last system start. Returns whether the path may now be free. Anything unproven stays in place.
 *
 * Two workers can reach this together. The target name comes from the dead owner, and a folder cannot be renamed over
 * a non-empty one, so once the first worker has moved the lock, the second cannot move the live lock that replaced it.
 * The set-aside folder must therefore stay on disk.
 */
async function retireAbandoned(dir: string, stateRoot: string | undefined, log: (message: string) => void): Promise<boolean> {
  const lockPath = workLockDir(dir);
  const bootedAt = Date.now() - uptime() * 1000;
  const owner = await readOwner(dir, stateRoot);
  let key: string;
  let reason: string;
  if (owner) {
    if (machine(owner.hostname) !== machine(hostname())) return false;
    const gone = !processExists(owner.pid);
    if (!gone && Date.parse(owner.createdAt) >= bootedAt - BOOT_SLACK_MS) return false;
    // The owner may have released the lock and exited since the first read. It is gone now, so a lock that still
    // names it can no longer be released by it.
    if ((await readOwner(dir, stateRoot))?.token !== owner.token) return false;
    key = workstreamDeleteKey(owner.token).slice(0, 32);
    reason = gone ? `its worker (pid ${owner.pid}) is gone` : "it is older than the last system start";
  } else {
    // Earlier versions could be killed before the owner record was written. A system start since then is the only proof.
    try {
      const { ino, mtimeMs } = await lstat(lockPath);
      if (mtimeMs >= bootedAt) return false;
      if ((await readdir(lockPath)).length === 0) {
        // Fails on a lock that was published meanwhile, because that one is never empty.
        await rmdir(lockPath);
        log(`work-lock: removed the empty ${lockPath}: it is older than the last system start`);
        return true;
      }
      key = `${ino}-${Math.trunc(mtimeMs)}`;
      reason = "it has no usable owner record and is older than the last system start";
    } catch (error) {
      if (errorCode(error) === "ENOENT") return true;
      if (OCCUPIED.has(errorCode(error) ?? "")) return false;
      throw error;
    }
  }
  validateFactoryPaths(stateRoot, dir, "work.lock");
  const retired = `${lockPath}.stale-${key}`;
  try {
    await rename(lockPath, retired);
  } catch (error) {
    if (errorCode(error) === "ENOENT") return true;
    if (OCCUPIED.has(errorCode(error) ?? "")) return false;
    throw error;
  }
  log(`work-lock: moved an abandoned lock to ${retired}: ${reason}`);
  return true;
}

/** Publishes a complete lock folder, or returns null when another worker's lock is already there. */
async function publish(dir: string, stateRoot: string | undefined, log: (message: string) => void): Promise<WorkLock | null> {
  const lockPath = workLockDir(dir);
  const ownerPath = workLockOwnerFile(dir);
  const owner: WorkLockOwner = {
    pid: process.pid,
    token: randomUUID(),
    createdAt: new Date().toISOString(),
    hostname: hostname(),
  };
  // Prepared under a name only this call uses, so a worker killed here leaves a stray folder and never a lock.
  const staged = `${lockPath}.new-${owner.token}`;
  let ourLock: Identity;
  let ourOwner: Identity;
  let handle: FileHandle | undefined;
  let renaming = false;
  active += 1;
  try {
    await mkdir(staged, { mode: 0o700 });
    ourLock = await identityOf(staged);
    handle = await open(join(staged, "owner.json"), "wx", 0o600);
    // The identity of the file this handle opened, not of whatever the pathname names a moment later.
    const { dev, ino } = await handle.stat({ bigint: true });
    ourOwner = { dev, ino };
    await handle.writeFile(`${JSON.stringify(owner, null, 2)}\n`, "utf8");
    await handle.close();
    handle = undefined;
    validateFactoryPaths(stateRoot, dir, "work.lock");
    renaming = true;
    await rename(staged, lockPath);
  } catch (error) {
    try {
      await handle?.close().catch(() => {});
      await rm(staged, { recursive: true, force: true });
    } catch (cleanupError) {
      log(`work-lock: failed to clean up ${staged}: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
    } finally {
      settleLock();
    }
    // The staged folder was just created beside the target, so these mean contention, not a missing permission. The
    // other lock may already be free again by now; the caller retries either way.
    if (renaming && OCCUPIED.has(errorCode(error) ?? "")) return null;
    throw error;
  }

  const checkLock = () => void validateFactoryPaths(stateRoot, dir, "work.lock");
  const checkOwner = () => void validateFactoryPaths(stateRoot, dir, "work.lock", "owner.json");
  let released = false;
  return {
    path: lockPath,
    owner,
    async release(): Promise<void> {
      if (released) return;
      released = true;
      try {
        // Revalidate the chain and confirm both entries are still the ones this lock created before deleting,
        // so a swapped namespace or a successor's lock is never removed by this release. Residual window
        // (accepted): the checks and the rename are separate calls, because POSIX has no atomic
        // rename-by-identity; a folder replaced between them is not detected. The folder is private to this
        // user and only Conductor writes there.
        if (!proves(ourLock) || !proves(ourOwner)) {
          log(`work-lock: left ${lockPath} in place on release: the filesystem gives no file identity to prove it is this worker's`);
          return;
        }
        if (!(await stillOurs(ownerPath, ourOwner, checkOwner)) && (await exists(ownerPath))) {
          log(`work-lock: left ${lockPath} in place on release: its owner record is no longer this worker's`);
          return;
        }
        if (!(await stillOurs(lockPath, ourLock, checkLock))) {
          log(`work-lock: left ${lockPath} in place on release: it is no longer this worker's lock`);
          return;
        }
        // One rename frees the path, so a worker killed during cleanup never leaves a half-removed lock behind.
        // Windows refuses it while another worker reads the owner record, so give that a moment.
        for (let attempt = 1; ; attempt += 1) {
          try {
            await rename(lockPath, staged);
            break;
          } catch (error) {
            if (attempt === WORK_LOCK_ATTEMPTS || !["EPERM", "EACCES", "EBUSY"].includes(errorCode(error) ?? "")) throw error;
            await delay(WORK_LOCK_RETRY_MS);
          }
        }
        await rm(join(staged, "owner.json"), { force: true });
        await rmdir(staged);
      } catch (releaseError) {
        log(`work-lock: failed to release ${lockPath}: ${releaseError instanceof Error ? releaseError.message : String(releaseError)}`);
      } finally {
        settleLock();
      }
    },
  };
}

export async function acquireWorkLock(dir: string, options: WorkLockOptions = {}): Promise<WorkLock> {
  const { stateRoot, log = () => {}, sleep = delay, loggedBusy, waitMs } = options;
  const attempts = waitMs === undefined ? WORK_LOCK_ATTEMPTS : Math.ceil(waitMs / WORK_LOCK_RETRY_MS) + 1;
  const lockPath = workLockDir(dir);

  // Validate the namespace chain before touching the filesystem, and ensure the namespace folder exists.
  validateFactoryPaths(stateRoot, dir, "work.lock");
  if (!validateFactoryPaths(stateRoot, dir)) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
  }

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    validateFactoryPaths(stateRoot, dir, "work.lock");
    const lock = (await exists(lockPath)) ? null : await publish(dir, stateRoot, log);
    if (lock) return lock;
    // Validate lock dir and owner file on contention; an unsafe owner path throws rather than reporting busy.
    validateFactoryPaths(stateRoot, dir, "work.lock", "owner.json");
    if (attempt < attempts) await sleep(WORK_LOCK_RETRY_MS);
  }

  if (await retireAbandoned(dir, stateRoot, log)) {
    validateFactoryPaths(stateRoot, dir, "work.lock");
    const lock = (await exists(lockPath)) ? null : await publish(dir, stateRoot, log);
    if (lock) return lock;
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
