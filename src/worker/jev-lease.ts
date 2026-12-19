import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export interface LeaseIdentity { token: string; dev: string; ino: string }
interface Lock { fd: number; release(): void }
export type LockResult<T = Lock> = { kind: "held"; lock: T } | { kind: "busy" | "unavailable" };
const tokenPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const flags = constants.O_RDWR | constants.O_NONBLOCK | constants.O_NOFOLLOW | 0x20; // Darwin O_EXLOCK
const unavailable = { kind: "unavailable" } as const;
let supported: boolean | undefined;

export function createJevLeases(stateRoot: string, { platform = process.platform, open = openSync } = {}) {
  const root = join(stateRoot, "jev-leases");
  let privateRoot: string | undefined;
  function openLock(path: string, extra: number): LockResult<Lock & Pick<LeaseIdentity, "dev" | "ino">> {
    let fd: number | undefined;
    try {
      fd = open(path, flags | extra, 0o600);
      const stat = fstatSync(fd, { bigint: true });
      const link = lstatSync(path, { bigint: true });
      if (!stat.isFile() || stat.nlink !== 1n || stat.uid !== BigInt(process.getuid!()) || (stat.mode & 0o777n) !== 0o600n
        || stat.dev !== link.dev || stat.ino !== link.ino) return unavailable;
      const held = fd;
      fd = undefined;
      let released = false;
      return { kind: "held", lock: { fd: held, dev: String(stat.dev), ino: String(stat.ino), release() {
        if (!released) { released = true; closeSync(held); }
      } } };
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EAGAIN" ? { kind: "busy" } : unavailable;
    } finally { if (fd !== undefined) closeSync(fd); }
  }
  function ready(): boolean {
    if (platform !== "darwin") return false;
    if (privateRoot) return true;
    try {
      mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
      const parent = lstatSync(stateRoot);
      if (!parent.isDirectory() || parent.uid !== process.getuid!() || (parent.mode & 0o777) !== 0o700) return false;
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const dir = lstatSync(root);
      if (!dir.isDirectory() || dir.uid !== process.getuid!() || (dir.mode & 0o777) !== 0o700 || dir.dev !== parent.dev) return false;
      const path = realpathSync(root);
      if (!/^\/dev\/disk\d+(?:s\d+)*\s/m.test(execFileSync("/bin/df", ["-l", "-P", path], { encoding: "utf8", timeout: 1000 }))) return false;
      // An injected open must establish its own proof, never borrow the real probe's result.
      if (supported === undefined || open !== openSync) {
        const probe = join(path, `${randomUUID()}.probe`);
        const first = openLock(probe, constants.O_CREAT | constants.O_EXCL);
        if (first.kind !== "held") return false;
        let passed = false;
        try {
          const second = openLock(probe, 0);
          passed = second.kind === "busy";
          if (second.kind === "held") second.lock.release();
        } finally { first.lock.release(); unlinkSync(probe); }
        if (open === openSync) supported = passed;
        if (!passed) return false;
      }
      if (supported === false && open === openSync) return false;
      privateRoot = path;
      return true;
    } catch { return false; }
  }
  return {
    global(): LockResult {
      return ready() ? openLock(join(privateRoot!, "..", "jev.lock"), constants.O_CREAT) : unavailable;
    },
    reserve(): LockResult<Lock & LeaseIdentity> {
      if (!ready()) return unavailable;
      const token = randomUUID();
      const held = openLock(join(privateRoot!, `${token}.lock`), constants.O_CREAT | constants.O_EXCL);
      return held.kind === "held" ? { kind: "held", lock: { ...held.lock, token } } : held;
    },
    probe(lease: LeaseIdentity): LockResult {
      if (!tokenPattern.test(lease.token) || !ready()) return unavailable;
      const path = join(privateRoot!, `${lease.token}.lock`);
      try {
        const stat = lstatSync(path, { bigint: true });
        if (!stat.isFile() || stat.nlink !== 1n || String(stat.dev) !== lease.dev || String(stat.ino) !== lease.ino) return unavailable;
        const held = openLock(path, 0);
        if (held.kind !== "held") return held;
        if (held.lock.dev === lease.dev && held.lock.ino === lease.ino) return held;
        held.lock.release();
      } catch { return unavailable; }
      return unavailable;
    },
    remove(lease: LeaseIdentity): void {
      const held = this.probe(lease);
      if (held.kind !== "held") return;
      try { unlinkSync(join(privateRoot!, `${lease.token}.lock`)); } finally { held.lock.release(); }
    },
  };
}
