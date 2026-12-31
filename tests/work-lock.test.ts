import { writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { hostname, tmpdir, uptime } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deactivate } from "../src/worker/main";
import { acquireWorkLock, drainWorkLocks, WORK_LOCK_RETRY_MS, WorkLockBusyError } from "../src/worker/work-lock";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    lstat: vi.fn(actual.lstat),
    mkdir: vi.fn(actual.mkdir),
    open: vi.fn(actual.open),
    readFile: vi.fn(actual.readFile),
    rename: vi.fn(actual.rename),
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
  vi.mocked(fs.rename).mockImplementation(actual.rename);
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

  it("makes 5 attempts with 4 waits of 20 ms and fails with WorkLockBusyError naming path and pid", async () => {
    const first = await acquireWorkLock(dir);
    const waits: number[] = [];
    const logs: string[] = [];
    const loggedBusy = new Set<string>();

    const error = await acquireWorkLock(dir, {
      sleep: async (ms) => { waits.push(ms); },
      log: (msg) => logs.push(msg),
      loggedBusy,
    }).catch((err) => err);

    expect(error).toBeInstanceOf(WorkLockBusyError);
    expect((error as WorkLockBusyError).path).toBe(join(dir, "work.lock"));
    expect((error as WorkLockBusyError).ownerPid).toBe(process.pid);
    expect((error as Error).message).toBe(`The Conductor state lock ${join(dir, "work.lock")} is held by another save in this worker (pid ${process.pid}).`);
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

  it("names another worker only when a different process holds the lock", async () => {
    const lockPath = join(dir, "work.lock");
    await actual.mkdir(lockPath, { mode: 0o700 });
    await actual.writeFile(join(lockPath, "owner.json"), JSON.stringify({ pid: process.ppid, token: "other", createdAt: new Date().toISOString(), hostname: hostname() }));

    const error = await acquireWorkLock(dir, { sleep: async () => {} }).catch((err) => err);
    expect(error).toBeInstanceOf(WorkLockBusyError);
    expect((error as Error).message).toBe(`The Conductor state lock ${lockPath} is held by another worker (pid ${process.ppid}).`);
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

  it("never takes another machine's lock, whatever its age or pid", async () => {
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

  it("leaves no lock directory when writing owner.json fails before bytes are written", async () => {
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
    await second.release();
  });

  it("rethrows a mkdir failure other than EEXIST instead of reporting the lock as busy", async () => {
    const denied = Object.assign(new Error("EACCES: permission denied, mkdir"), { code: "EACCES" });
    vi.mocked(fs.mkdir).mockImplementation(async (path, ...rest) => {
      if (String(path).includes("work.lock")) throw denied;
      return actual.mkdir(path, ...rest);
    });
    const sleep = vi.fn(async () => {});

    const result = await acquireWorkLock(dir, { sleep }).catch((error: unknown) => error);

    expect(result).toBe(denied);
    expect(result).not.toBeInstanceOf(WorkLockBusyError);
    expect(sleep).not.toHaveBeenCalled();
  });
});

const lockPath = () => join(dir, "work.lock");
const ownerFile = () => join(lockPath(), "owner.json");
const setAside = async () => (await actual.readdir(dir)).filter((name) => name.startsWith("work.lock.stale-"));
const bootedAt = () => Date.now() - uptime() * 1000;
const quick = { sleep: async () => {} };

async function leaveLock(owner: string | null, touched?: Date) {
  await actual.mkdir(lockPath(), { mode: 0o700 });
  if (owner !== null) await actual.writeFile(ownerFile(), owner);
  if (touched) await actual.utimes(lockPath(), touched, touched);
}

const record = (fields: object = {}) => JSON.stringify({
  pid: 99999999, token: "gone", createdAt: new Date().toISOString(), hostname: hostname(), ...fields,
});

describe("abandoned work lock", () => {
  it("sets aside a lock whose process is gone and acquires in the same call", async () => {
    await leaveLock(record());
    const logs: string[] = [];
    const lock = await acquireWorkLock(dir, { ...quick, log: (message) => logs.push(message) });
    expect(JSON.parse(await actual.readFile(ownerFile(), "utf8")).token).toBe(lock.owner?.token);
    expect(await setAside()).toHaveLength(1);
    expect(logs).toEqual([expect.stringContaining("its worker (pid 99999999) is gone")]);
    await lock.release();
    expect((await actual.readdir(dir)).filter((name) => !name.includes(".stale-"))).toEqual([]);
  });

  it("recognises this machine when only the network suffix of its name changed", async () => {
    await leaveLock(record({ hostname: `${hostname().split(".")[0]}.elsewhere` }));
    await (await acquireWorkLock(dir, quick)).release();
  });

  it("keeps a lock whose process is running", async () => {
    await leaveLock(record({ pid: process.pid }));
    await expect(acquireWorkLock(dir, quick)).rejects.toBeInstanceOf(WorkLockBusyError);
    expect(await setAside()).toEqual([]);
  });

  it("treats a process it may not signal as running", async () => {
    await leaveLock(record());
    const kill = vi.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error("EPERM"), { code: "EPERM" }); });
    try {
      await expect(acquireWorkLock(dir, quick)).rejects.toBeInstanceOf(WorkLockBusyError);
    } finally {
      kill.mockRestore();
    }
  });

  it("sets aside a lock from before the system start even when its pid is in use again", async () => {
    await leaveLock(record({ pid: process.pid, createdAt: new Date(bootedAt() - 3_600_000).toISOString() }));
    await (await acquireWorkLock(dir, quick)).release();
    expect(await setAside()).toHaveLength(1);
  });

  it.each([["an empty", ""], ["a damaged", "{\"pid\":"], ["no", null]])("frees a lock with %s owner record only when it predates the system start", async (_name, owner) => {
    await leaveLock(owner);
    await expect(acquireWorkLock(dir, quick)).rejects.toBeInstanceOf(WorkLockBusyError);
    const before = new Date(bootedAt() - 3_600_000);
    await actual.utimes(lockPath(), before, before);
    await (await acquireWorkLock(dir, quick)).release();
  });

  it("does not move a lock that replaced the dead one during the check", async () => {
    await leaveLock(record());
    const live = record({ pid: process.pid, token: "live" });
    const kill = vi.spyOn(process, "kill").mockImplementationOnce(() => {
      // The dead owner's lock is replaced between the first read and the verdict.
      writeFileSync(ownerFile(), live);
      throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
    });
    try {
      await expect(acquireWorkLock(dir, quick)).rejects.toBeInstanceOf(WorkLockBusyError);
    } finally {
      kill.mockRestore();
    }
    expect(await actual.readFile(ownerFile(), "utf8")).toBe(live);
  });

  it("never moves a live lock to a dead owner's set-aside name", async () => {
    await leaveLock(record());
    await (await acquireWorkLock(dir, quick)).release();
    const [aside] = await setAside();
    const live = await acquireWorkLock(dir);
    // What a slower second worker would do after reaching its verdict about the dead owner.
    await expect(actual.rename(lockPath(), join(dir, aside!))).rejects.toThrow();
    expect(JSON.parse(await actual.readFile(ownerFile(), "utf8")).token).toBe(live.owner?.token);
    await live.release();
  });

  it("lets only one of many simultaneous callers hold the recovered lock", async () => {
    for (let round = 0; round < 10; round += 1) {
      await leaveLock(record({ token: `gone-${round}` }));
      let holding = 0;
      let most = 0;
      const results = await Promise.allSettled(Array.from({ length: 12 }, async () => {
        const lock = await acquireWorkLock(dir, { sleep: async () => {} });
        holding += 1;
        most = Math.max(most, holding);
        await new Promise((resolve) => setTimeout(resolve, 2));
        holding -= 1;
        await lock.release();
      }));
      expect(most).toBe(1);
      for (const result of results) if (result.status === "rejected") expect(result.reason).toBeInstanceOf(WorkLockBusyError);
      await expect(actual.stat(lockPath())).rejects.toThrow(/ENOENT/);
    }
  });

  it.skipIf(process.platform === "win32")("never needs manual cleanup after workers are killed at arbitrary moments", async () => {
    const script = join(dir, "worker.cjs");
    const source = fileURLToPath(new URL("../src/worker/work-lock.ts", import.meta.url));
    await build({ stdin: { contents: `
      const { acquireWorkLock } = require(${JSON.stringify(source)});
      (async () => {
        process.stdout.write("started");
        for (;;) await (await acquireWorkLock(process.argv[2])).release();
      })();
    `, resolveDir: dir }, bundle: true, platform: "node", format: "cjs", outfile: script });
    const state = join(dir, "state");
    for (let round = 0; round < 25; round += 1) {
      const child = spawn(process.execPath, [script, state], { stdio: ["ignore", "pipe", "inherit"] });
      const exited = once(child, "exit");
      await once(child.stdout, "data");
      await new Promise((resolve) => setTimeout(resolve, round % 7));
      child.kill("SIGKILL");
      await exited;
      await (await acquireWorkLock(state, quick)).release();
    }
  }, 60_000);
});

describe("shutdown", () => {
  it("waits for a held lock, and reports one that outlasts the limit", async () => {
    await expect(drainWorkLocks(10)).resolves.toBe(true);
    const lock = await acquireWorkLock(dir);
    await expect(drainWorkLocks(10)).resolves.toBe(false);
    const drained = drainWorkLocks(5_000);
    await lock.release();
    await expect(drained).resolves.toBe(true);
  });

  it("retries a release that is briefly refused", async () => {
    const logs: string[] = [];
    const lock = await acquireWorkLock(dir, { log: (message) => logs.push(message) });
    vi.mocked(fs.rename).mockRejectedValueOnce(Object.assign(new Error("EPERM"), { code: "EPERM" }));
    await lock.release();
    expect(logs).toEqual([]);
    await expect(actual.stat(lockPath())).rejects.toThrow(/ENOENT/);
  });

  it("does not let the worker finish deactivating while a save holds the lock", async () => {
    const lock = await acquireWorkLock(dir);
    let stopped = false;
    const stopping = deactivate().then(() => { stopped = true; });
    // Real timer turn: deactivate must not settle across a held lock on the real clock.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(stopped).toBe(false);
    await lock.release();
    await stopping;
    await expect(actual.stat(lockPath())).rejects.toThrow(/ENOENT/);
  });
});
