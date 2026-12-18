import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import type { CommandContext, CommandHandle } from "./commands";

type Locator = NonNullable<CommandHandle["resultLocator"]>;
type Base = Pick<Locator, "base" | "baseDev" | "baseIno">;
interface Options {
  dir: string;
  /** Worker-private, positive host evidence only. No current Orca installation supplies it. */
  runtime?: { nodeExecutable: string; supportsEval: true };
  verifyRun(context: CommandContext, cwd: string): Promise<boolean>;
  checkouts(): Promise<string[]>;
}
const identity = z.strictObject({ dev: z.string().regex(/^\d+$/), ino: z.string().regex(/^[1-9]\d*$/) });
const verdict = z.strictObject({ ok: z.boolean(), summary: z.string().optional() });
const runId = /^R[0-9A-F]{8}$/;
const unsafe = () => new Error("Command result path could not be verified.");
const exec = promisify(execFile);

// Fixed code only. The worker keeps the base descriptor open across exec; this child alone changes cwd.
// A script is not sandboxed. These checks protect the worker's own reads and cleanup.
const pinned = String.raw`
const fs = require('node:fs');
const c = fs.constants;
const p = JSON.parse(fs.readFileSync(0, 'utf8'));
const opts = { bigint: true };
const uid = BigInt(process.getuid());
const check = ok => { if (!ok) throw Error('unsafe result'); };
const same = (s, dev, ino) => s.dev.toString() === dev && s.ino.toString() === ino && s.ino !== 0n;
const own = s => s.uid === uid && (s.mode & 0o022n) === 0n;
const dir = name => fs.openSync(name, c.O_RDONLY | c.O_DIRECTORY | c.O_NOFOLLOW);
const base = dir('.');
const verifyBase = () => {
  check(same(fs.fstatSync(base, opts), p.baseDev, p.baseIno));
  check(same(fs.lstatSync(p.base, opts), p.baseDev, p.baseIno));
  check(fs.realpathSync.native(p.base) === p.base);
};
verifyBase();
const parents = [];
let expected = p.base;
const here = () => {
  verifyBase();
  check(fs.realpathSync.native('.') === expected);
  for (const [fd, path] of parents) {
    const s = fs.fstatSync(fd, opts);
    check(own(s) && same(fs.lstatSync(path, opts), String(s.dev), String(s.ino)));
  }
  const s = fs.fstatSync(parents.length ? parents.at(-1)[0] : base, opts);
  check(s.isDirectory() && own(s) && same(fs.statSync('.', opts), String(s.dev), String(s.ino)));
  if (p.private) check((s.mode & 0o077n) === 0n);
  return s;
};
here();
const probe = p.op === 'probe';
for (const part of p.segments) {
  check(/^[A-Za-z0-9._-]+$/.test(part) && part !== '.' && part !== '..');
  here();
  if (probe || p.op === 'prepare') {
    try { fs.mkdirSync(part, { mode: 0o700 }); }
    catch (e) { if (p.private || e.code !== 'EEXIST') throw e; }
  }
  const fd = dir(part);
  const stat = fs.fstatSync(fd, opts);
  check(own(stat) && stat.isDirectory());
  process.chdir(part);
  expected += '/' + part;
  parents.push([fd, expected]);
  here();
}
const location = here();
if (p.dev !== undefined) check(same(location, p.dev, p.ino));
const leaf = 'result.json';
const exists = () => {
  try { return fs.lstatSync(leaf, opts); }
  catch (e) { if (e.code !== 'ENOENT') throw e; }
};
const file = s => check(s && s.isFile() && own(s) && s.nlink === 1n);
const access = (read, remove) => {
  here();
  const before = exists();
  file(before);
  const fd = fs.openSync(leaf, c.O_RDONLY | c.O_NOFOLLOW | c.O_NONBLOCK);
  const verify = () => {
    here();
    const stat = fs.fstatSync(fd, opts);
    const current = exists();
    file(stat); file(current);
    check(same(stat, String(before.dev), String(before.ino)) && same(current, String(stat.dev), String(stat.ino)));
    return stat;
  };
  const stat = verify();
  let value;
  if (read) {
    check(stat.size <= 65536n);
    const buf = Buffer.alloc(65537);
    let used = 0;
    while (used < buf.length) {
      const count = fs.readSync(fd, buf, used, buf.length - used, null);
      if (!count) break;
      used += count;
    }
    const final = verify();
    check(used <= 65536 && BigInt(used) === stat.size && final.size === stat.size && final.ctimeNs === stat.ctimeNs);
    value = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, used));
  }
  if (remove) { verify(); fs.unlinkSync(leaf); }
  fs.closeSync(fd);
  return value;
};
if (probe) {
  fs.writeFileSync(leaf, p.nonce, { flag: 'wx', mode: 0o600 });
  check(access(true, true) === p.nonce && !exists());
  fs.symlinkSync('missing', leaf);
  try { fs.openSync(leaf, c.O_RDONLY | c.O_NOFOLLOW); throw Error('followed'); }
  catch (e) { check(e.code === 'ELOOP'); }
  here(); fs.unlinkSync(leaf);
  process.chdir('..');
  check(same(fs.statSync('.', opts), p.baseDev, p.baseIno));
  check(same(fs.lstatSync(p.segments[0], opts), String(location.dev), String(location.ino)));
  fs.rmdirSync(p.segments[0]);
  process.stdout.write(p.nonce);
} else if (p.op === 'read') {
  process.stdout.write(access(true, false));
} else {
  if (p.op === 'prepare' && !p.private && exists()) access(false, true);
  here(); check(!exists());
  process.stdout.write(JSON.stringify({dev:String(location.dev), ino:String(location.ino)}));
}`;

async function pin(base: string): Promise<Base> {
  if (!isAbsolute(base) || await realpath(base) !== base) throw unsafe();
  const handle = await open(base, constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.ino || !stat.isDirectory() || stat.uid !== BigInt(process.getuid!()) || (stat.mode & 0o022n)) throw unsafe();
    return { base, baseDev: String(stat.dev), baseIno: String(stat.ino) };
  } finally { await handle.close(); }
}

async function child(target: Base & { segments: string[] }, op: "probe" | "prepare" | "verify" | "read", privateDir: boolean, nonce?: string) {
  const handle = await open(target.base, constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY);
  try {
    const stat = await handle.stat({ bigint: true });
    if (String(stat.dev) !== target.baseDev || String(stat.ino) !== target.baseIno) throw unsafe();
    if (privateDir && (stat.mode & 0o077n)) throw unsafe();
    const proc = exec(process.execPath, ["-e", pinned], {
      cwd: target.base, env: {}, timeout: 3000, killSignal: "SIGKILL", maxBuffer: 128 * 1024, encoding: "utf8",
    });
    let failed = false;
    proc.child.stdin?.on("error", () => { failed = true; });
    proc.child.stdin?.end(JSON.stringify({ ...target, op, private: privateDir, nonce }));
    const { stdout, stderr } = await proc.catch(() => { throw unsafe(); });
    if (failed || stderr) throw unsafe();
    return stdout;
  } finally { await handle.close(); }
}

export function resultTarget(path: Base & { segments: string[] }): string {
  return `${path.baseDev}:${path.baseIno}:${path.segments.join("/")}`;
}

export interface CommandResultFiles {
  manualPath(invocationId: string): Promise<string>;
  prepare(context: CommandContext, cwd: string, preview: string | null | undefined,
    reserve: (target: string) => Promise<void>): Promise<Locator>;
  verify(context: CommandContext, locator: Locator): Promise<void>;
  read(context: CommandContext, locator: Locator): Promise<{ fileVerdict: "pass" | "fail" | "unclear"; summary?: string }>;
}

export async function createCommandResultFiles({ dir, runtime, verifyRun, checkouts }: Options): Promise<CommandResultFiles | undefined> {
  if (runtime?.supportsEval !== true || runtime.nodeExecutable !== process.execPath || !isAbsolute(process.execPath)
    || process.versions.electron || !process.getuid || !constants.O_NOFOLLOW || !constants.O_DIRECTORY) return undefined;
  let namespace: Base;
  try {
    namespace = await pin(dir);
    const nonce = randomUUID();
    if (await child({ ...namespace, segments: [`probe-${nonce}`] }, "probe", true, nonce) !== nonce) return undefined;
  } catch { return undefined; }

  async function manual(invocationId: string) {
    if (!z.uuid().safeParse(invocationId).success) throw unsafe();
    const current = await pin(dir);
    if (current.baseDev !== namespace.baseDev || current.baseIno !== namespace.baseIno) throw unsafe();
    const inventory = await checkouts();
    if (!inventory.length) throw unsafe();
    for (const path of inventory) {
      if (!isAbsolute(path)) throw unsafe();
      const from = relative(await realpath(path), dir);
      if (from !== ".." && !from.startsWith(`..${sep}`)) throw unsafe();
    }
    return { ...namespace, segments: [`command-${invocationId}`] };
  }
  async function target(context: CommandContext, cwd: string) {
    if (context.resultPolicy !== "configured") throw unsafe();
    if (context.trigger === "manual") {
      if (context.from !== "settings" || context.runId || context.actor !== "user") throw unsafe();
      return manual(context.invocationId);
    }
    if (context.trigger === "uitest" || context.actor !== "conductor" || !context.runId || !runId.test(context.runId)
      || !await verifyRun(context, cwd)) throw unsafe();
    return { ...await pin(cwd), segments: [".conductor", "runs", context.runId] };
  }
  async function check(context: CommandContext, locator: Locator) {
    const current = await target(context, locator.base);
    if (current.base !== locator.base || current.baseDev !== locator.baseDev || current.baseIno !== locator.baseIno
      || current.segments.length !== locator.segments.length || current.segments.some((part, i) => part !== locator.segments[i])) throw unsafe();
  }
  return {
    async manualPath(invocationId) {
      const path = await manual(invocationId);
      return join(path.base, ...path.segments, "result.json");
    },
    async prepare(context, cwd, preview, reserve) {
      const path = await target(context, cwd);
      const manualRun = context.trigger === "manual";
      if (manualRun && (preview !== join(path.base, ...path.segments, "result.json")
        || await realpath(cwd) !== cwd || !relative(cwd, path.base).startsWith(`..${sep}`))) throw unsafe();
      await reserve(resultTarget(path));
      const final = identity.parse(JSON.parse(await child(path, "prepare", manualRun)));
      return { ...path, ...final };
    },
    async verify(context, locator) {
      await check(context, locator);
      identity.parse(JSON.parse(await child(locator, "verify", context.trigger === "manual")));
    },
    async read(context, locator) {
      try {
        await check(context, locator);
        const result = verdict.parse(JSON.parse(await child(locator, "read", context.trigger === "manual")));
        const summary = result.summary?.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 2000);
        return { fileVerdict: result.ok ? "pass" : "fail", ...(summary && { summary }) };
      } catch { return { fileVerdict: "unclear" }; }
    },
  };
}
