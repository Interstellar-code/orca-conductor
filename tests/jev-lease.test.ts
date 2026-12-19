import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { constants, mkdtempSync, openSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createJevLeases, type LeaseIdentity } from "../src/worker/jev-lease";

const roots = new Set<string>();
const children = new Set<ChildProcess>();
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "jev-lease-"));
  roots.add(root);
  return { root, locks: createJevLeases(root) };
}
afterEach(async () => {
  await Promise.all([...children].map(async child => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
  }));
  children.clear();
  for (const root of roots) rmSync(root, { force: true, recursive: true });
  roots.clear();
});
const mac = it.runIf(process.platform === "darwin");
mac("proves another process holds the recorded lease until kernel cleanup", async () => {
  const { root, locks } = fixture();
  const code = `import {createJevLeases} from ${JSON.stringify(new URL("../src/worker/jev-lease.ts", import.meta.url).href)};
    const {lock} = createJevLeases(process.argv[1]).reserve();
    process.stdout.write(JSON.stringify({token:lock.token, dev:lock.dev, ino:lock.ino}));
    process.stdin.resume();`;
  const child = spawn(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", code, root]);
  children.add(child);
  const [data] = await Promise.race([once(child.stdout!, "data"), once(child, "exit").then(() => { throw new Error("lock holder exited"); })]);
  const lease: LeaseIdentity = JSON.parse(String(data));
  expect(locks.probe(lease)).toEqual({ kind: "busy" });
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
  const proof = locks.probe(lease);
  expect(proof.kind).toBe("held");
  if (proof.kind === "held") proof.lock.release();
  expect(locks.probe({ ...lease, ino: "0" }).kind).toBe("unavailable");
  unlinkSync(join(root, "jev-leases", `${lease.token}.lock`));
  expect(locks.probe(lease).kind).toBe("unavailable");
});
mac("keeps global exclusion through an inherited descriptor", async () => {
  const { locks } = fixture();
  const held = locks.global();
  if (held.kind !== "held") throw new Error("expected global lock");
  const child = spawn(process.execPath, ["-e", "process.stdout.write('ready'); process.stdin.resume()"],
    { stdio: ["pipe", "pipe", "ignore", held.lock.fd] });
  children.add(child);
  held.lock.release();
  await once(child.stdout!, "data");
  expect(locks.global().kind).toBe("busy");
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
  const free = locks.global();
  expect(free.kind).toBe("held");
  if (free.kind === "held") free.lock.release();
});
mac("disables locking if the exclusive bit is ignored", () => {
  const { root } = fixture();
  const unlocked = createJevLeases(root, { open: (path, flags, mode) => openSync(path, Number(flags) & ~0x20 & ~constants.O_NONBLOCK, mode) });
  expect(unlocked.global().kind).toBe("unavailable");
});
it("does not try unsupported platform flags", () => {
  const { root } = fixture();
  expect(createJevLeases(root, { platform: "linux", open: () => { throw new Error("unexpected open"); } }).global().kind).toBe("unavailable");
});
