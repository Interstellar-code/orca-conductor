import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireWorkLock, WORK_LOCK_ATTEMPTS, WORK_LOCK_RETRY_MS, WorkLockBusyError } from "../src/worker/work-lock";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    mkdir: vi.fn(actual.mkdir),
    open: vi.fn(actual.open),
    readFile: vi.fn(actual.readFile),
    rmdir: vi.fn(actual.rmdir),
    unlink: vi.fn(actual.unlink),
  };
});

const actual = await vi.importActual<typeof fs>("node:fs/promises");

let dir: string;

beforeEach(async () => {
  vi.resetAllMocks();
  vi.mocked(fs.lstat).mockImplementation(actual.lstat);
  vi.mocked(fs.mkdir).mockImplementation(actual.mkdir);
  vi.mocked(fs.open).mockImplementation(actual.open);
  vi.mocked(fs.readFile).mockImplementation(actual.readFile);
  vi.mocked(fs.rmdir).mockImplementation(actual.rmdir);
  vi.mocked(fs.unlink).mockImplementation(actual.unlink);
  dir = await actual.mkdtemp(join(await actual.realpath(tmpdir()), "work-lock-"));
});

afterEach(async () => {
  await actual.rm(dir, { recursive: true, force: true });
});

describe("work lock", () => {
  it("acquires and releases the lock", async () => {
    const lock = await acquireWorkLock(dir);
    expect(lock.path).toBe(join(dir, "work.lock"));
    expect(lock.owner?.pid).toBe(process.pid);
    const onDisk = JSON.parse(await actual.readFile(join(dir, "work.lock", "owner.json"), "utf8"));
    expect(onDisk).toEqual(lock.owner);

    await lock.release();
    await expect(actual.stat(join(dir, "work.lock"))).rejects.toThrow(/ENOENT/);
  });

  it("retries 5 mkdir attempts with 4 waits of 20 ms and fails with WorkLockBusyError naming path and pid", async () => {
    const first = await acquireWorkLock(dir);
    const waits: number[] = [];
    const logs: string[] = [];
    const loggedBusy = new Set<string>();
    const mkdirMock = vi.mocked(fs.mkdir);
    mkdirMock.mockClear();

    const error = await acquireWorkLock(dir, {
      sleep: async (ms) => { waits.push(ms); },
      log: (msg) => logs.push(msg),
      loggedBusy,
    }).catch((err) => err);

    expect(error).toBeInstanceOf(WorkLockBusyError);
    expect((error as WorkLockBusyError).path).toBe(join(dir, "work.lock"));
    expect((error as WorkLockBusyError).ownerPid).toBe(process.pid);
    expect((error as Error).message).toBe(`The Conductor state lock ${join(dir, "work.lock")} is held by another worker (pid ${process.pid}).`);
    expect(mkdirMock).toHaveBeenCalledTimes(WORK_LOCK_ATTEMPTS);
    expect(waits).toEqual([WORK_LOCK_RETRY_MS, WORK_LOCK_RETRY_MS, WORK_LOCK_RETRY_MS, WORK_LOCK_RETRY_MS]);
    expect(logs).toHaveLength(1);

    // A second contended acquisition against the same lock instance does not log again.
    await expect(acquireWorkLock(dir, {
      sleep: async () => {},
      log: (msg) => logs.push(msg),
      loggedBusy,
    })).rejects.toBeInstanceOf(WorkLockBusyError);
    expect(logs).toHaveLength(1);

    await first.release();
  });

  it("treats a lock with missing owner.json as busy, never free", async () => {
    const lockPath = join(dir, "work.lock");
    await actual.mkdir(lockPath, { mode: 0o700 });

    const error = await acquireWorkLock(dir, { sleep: async () => {} }).catch((err) => err);
    expect(error).toBeInstanceOf(WorkLockBusyError);
    expect((error as WorkLockBusyError).ownerPid).toBeNull();
    expect((error as Error).message).toBe(`The Conductor state lock ${lockPath} is held by another worker.`);
  });

  it("treats a lock with unreadable or malformed owner.json as busy", async () => {
    const lockPath = join(dir, "work.lock");
    const ownerPath = join(lockPath, "owner.json");
    await actual.mkdir(lockPath, { mode: 0o700 });
    await actual.writeFile(ownerPath, "{not-valid-json", "utf8");

    const malformed = await acquireWorkLock(dir, { sleep: async () => {} }).catch((err) => err);
    expect(malformed).toBeInstanceOf(WorkLockBusyError);
    expect((malformed as WorkLockBusyError).ownerPid).toBeNull();

    vi.mocked(fs.readFile).mockImplementationOnce(async () => {
      throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    });
    const unreadable = await acquireWorkLock(dir, { sleep: async () => {} }).catch((err) => err);
    expect(unreadable).toBeInstanceOf(WorkLockBusyError);
    expect((unreadable as WorkLockBusyError).ownerPid).toBeNull();
  });

  it("never steals a lock because of age or a dead pid", async () => {
    const lockPath = join(dir, "work.lock");
    const ownerPath = join(lockPath, "owner.json");
    await actual.mkdir(lockPath, { mode: 0o700 });
    await actual.writeFile(ownerPath, JSON.stringify({
      pid: 99999999,
      token: "old-token",
      createdAt: "2020-01-01T00:00:00.000Z",
      hostname: "old-host",
    }), "utf8");

    const error = await acquireWorkLock(dir, { sleep: async () => {} }).catch((err) => err);
    expect(error).toBeInstanceOf(WorkLockBusyError);
    expect((error as WorkLockBusyError).ownerPid).toBe(99999999);
    // Lock directory and owner file remain untouched.
    await expect(actual.stat(ownerPath)).resolves.toBeDefined();
  });

  it("removes the just-created lock directory when writing owner.json fails before bytes are written", async () => {
    const boom = new Error("open failed");
    vi.mocked(fs.open).mockRejectedValueOnce(boom);

    await expect(acquireWorkLock(dir)).rejects.toBe(boom);
    await expect(actual.stat(join(dir, "work.lock"))).rejects.toThrow(/ENOENT/);
  });

  it("cleans up partial owner bytes on write failure, preserves the original error, and leaves the lock reacquirable", async () => {
    const partialError = new Error("disk full after partial write");
    vi.mocked(fs.open).mockImplementationOnce(async (...args) => {
      const realHandle = await actual.open(...args);
      return {
        ...realHandle,
        writeFile: async () => {
          await realHandle.writeFile('{"pid":', "utf8");
          throw partialError;
        },
        close: () => realHandle.close(),
        stat: (opts: never) => realHandle.stat(opts),
      } as unknown as typeof realHandle;
    });

    await expect(acquireWorkLock(dir)).rejects.toBe(partialError);
    await expect(actual.stat(join(dir, "work.lock"))).rejects.toThrow(/ENOENT/);

    const reacquired = await acquireWorkLock(dir);
    await reacquired.release();
  });

  it("logs a release rmdir failure without throwing or changing the operation result", async () => {
    const logs: string[] = [];
    const lock = await acquireWorkLock(dir, { log: (msg) => logs.push(msg) });
    vi.mocked(fs.rmdir).mockRejectedValueOnce(new Error("EBUSY"));

    await expect(lock.release()).resolves.toBeUndefined();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/failed to release/);
  });

  it("makes release single-use so releasing an old handle after a second lock is acquired leaves the second lock intact", async () => {
    const first = await acquireWorkLock(dir);
    await first.release();

    const second = await acquireWorkLock(dir);
    await first.release();

    // The second lock and its owner file are still in place.
    const owner = JSON.parse(await actual.readFile(join(dir, "work.lock", "owner.json"), "utf8"));
    expect(owner.token).toBe(second.owner?.token);
    await second.release();
  });

  it("never deletes another lock or owner file on release after its namespace folder is replaced", async () => {
    const logs: string[] = [];
    const first = await acquireWorkLock(dir, { log: (msg) => logs.push(msg) });
    // The namespace folder is moved away and a fresh one, holding another worker's lock, takes its path.
    await actual.rename(dir, `${dir}-moved`);
    await actual.mkdir(dir, { mode: 0o700 });
    const second = await acquireWorkLock(dir);
    const ownerFile = join(dir, "work.lock", "owner.json");
    const secondBytes = await actual.readFile(ownerFile, "utf8");

    await first.release();

    expect(await actual.readFile(ownerFile, "utf8")).toBe(secondBytes);
    expect(logs.some((msg) => msg.includes("left") && msg.includes("in place on release"))).toBe(true);
    await second.release();
    await expect(actual.stat(join(dir, "work.lock"))).rejects.toThrow(/ENOENT/);
    await actual.rm(`${dir}-moved`, { recursive: true, force: true });
  });

  it("never deletes another worker's lock when cleaning up after a failed owner write", async () => {
    const logs: string[] = [];
    const boom = new Error("disk full");
    let foreign = "";
    vi.mocked(fs.open).mockImplementationOnce(async (...args) => {
      const handle = await actual.open(...args);
      // Before the failure surfaces, the namespace is replaced by one holding another worker's lock.
      await actual.rename(dir, `${dir}-moved`);
      await actual.mkdir(join(dir, "work.lock"), { recursive: true, mode: 0o700 });
      foreign = JSON.stringify({ pid: 4242, token: "theirs", createdAt: "2026-12-08T18:00:00.000Z", hostname: "h" });
      await actual.writeFile(join(dir, "work.lock", "owner.json"), foreign);
      return { stat: (opts: never) => handle.stat(opts), writeFile: async () => { throw boom; }, close: () => handle.close() } as unknown as Awaited<ReturnType<typeof actual.open>>;
    });

    await expect(acquireWorkLock(dir, { log: (msg) => logs.push(msg) })).rejects.toBe(boom);

    expect(await actual.readFile(join(dir, "work.lock", "owner.json"), "utf8")).toBe(foreign);
    expect(logs.some((msg) => msg.includes("no longer this worker's lock"))).toBe(true);
    await actual.rm(`${dir}-moved`, { recursive: true, force: true });
  });

  it("treats inode 0 as no proof of ownership, so a stale release never removes a successor's lock", async () => {
    // A filesystem that reports inode 0 for every entry: the identity cannot tell A's entries from B's.
    vi.mocked(fs.lstat).mockImplementation((async (path: string, opts?: { bigint?: boolean }) => {
      const stats = await actual.lstat(path, opts as never);
      return opts?.bigint ? Object.assign(stats, { ino: 0n }) : stats;
    }) as typeof fs.lstat);
    vi.mocked(fs.open).mockImplementation((async (...args: Parameters<typeof actual.open>) => {
      const handle = await actual.open(...args);
      const stat = handle.stat.bind(handle);
      return Object.assign(handle, { stat: async (opts?: { bigint?: boolean }) => Object.assign(await stat(opts as never), opts?.bigint ? { ino: 0n } : {}) });
    }) as typeof fs.open);
    const logs: string[] = [];
    const first = await acquireWorkLock(dir, { log: (msg) => logs.push(msg) });
    // A's lock goes away by hand, and B takes the lock at the same path, on the same device.
    await actual.rm(join(dir, "work.lock"), { recursive: true });
    const second = await acquireWorkLock(dir);
    const ownerFile = join(dir, "work.lock", "owner.json");
    const secondBytes = await actual.readFile(ownerFile, "utf8");

    await first.release();

    expect(await actual.readFile(ownerFile, "utf8")).toBe(secondBytes);
    expect(logs.some((msg) => msg.includes("no file identity"))).toBe(true);
    expect(second.owner?.token).toBe(JSON.parse(secondBytes).token);
  });

  it("rethrows a mkdir failure other than EEXIST instead of reporting the lock as busy", async () => {
    const denied = Object.assign(new Error("EACCES: permission denied, mkdir"), { code: "EACCES" });
    vi.mocked(fs.mkdir).mockImplementation(async (path, ...rest) => {
      if (String(path).endsWith("work.lock")) throw denied;
      return actual.mkdir(path, ...rest);
    });
    const sleep = vi.fn(async () => {});

    const result = await acquireWorkLock(dir, { sleep }).catch((error: unknown) => error);

    expect(result).toBe(denied);
    expect(result).not.toBeInstanceOf(WorkLockBusyError);
    expect(sleep).not.toHaveBeenCalled();
  });
});
