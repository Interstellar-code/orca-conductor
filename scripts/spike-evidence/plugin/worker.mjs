import { execFile as exec } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, realpath, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { deflateSync } from "node:zlib";

const item = "conductor-spike-jev";
const stores = ["keychain", "orca"];
const sizes = [64, 256, 1024, 4096, 16384].map((kib) => kib * 1024);
const media = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".mov", ".webm"]);
const cleanup = "Spike cleanup: press Clean up keys, run `orca plugin dev unload scripts/spike-evidence/plugin`, and remove ~/.orca-conductor-spike/.";
const hash = (value) => createHash("sha256").update(value).digest("hex");
const redact = (text) => text.replace(/spike\+\/[A-Za-z0-9+/]+={1,2}/g, "[redacted]");

async function capture(run, scrub = false) {
  try {
    return { answer: await run() };
  } catch (error) {
    const raw = error instanceof Error ? { ...error, name: error.name, message: error.message } : error;
    return {
      error: scrub && raw !== undefined ? JSON.parse(redact(JSON.stringify(raw))) : raw,
      ...(raw?.code === "capability_denied" ? { probeFault: true } : {}),
    };
  }
}

function pngChunk(type, data) {
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length);
  chunk.write(type, 4);
  data.copy(chunk, 8);
  let crc = -1;
  for (const byte of chunk.subarray(4, -4)) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  chunk.writeUInt32BE(~crc >>> 0, chunk.length - 4);
  return chunk;
}

// Raster thumbnails with distinct pixels; a valid PNG text chunk pads the encoded URL to its test size.
function thumbnail(index, bytes) {
  const prefix = "data:image/png;base64,";
  const ihdr = Buffer.from([0, 0, 0, 64, 0, 0, 0, 48, 8, 0, 0, 0, 0]);
  const rows = Buffer.alloc(65 * 48);
  for (let row = 0; row < 48; row++) rows.fill(30 + index * 24, row * 65 + 1, (row + 1) * 65);
  const header = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), pngChunk("IHDR", ihdr), pngChunk("IDAT", deflateSync(rows))]);
  const end = pngChunk("IEND", Buffer.alloc(0));
  const padding = Buffer.alloc(Math.floor((bytes - prefix.length) / 4) * 3 - header.length - end.length - 12, 0x78);
  padding.write("Spike\0");
  return prefix + Buffer.concat([header, pngChunk("tEXt", padding), end]).toString("base64");
}

export function createProbes({ root = join(homedir(), ".orca-conductor-spike"), execFile = exec, hostCall }) {
  async function scratch(create = false) {
    if (create) await mkdir(root, { mode: 0o700, recursive: true });
    if (!(await lstat(root)).isDirectory()) throw new Error("The spike folder must be a real directory.");
    return realpath(root);
  }

  async function mediaPath(path) {
    const input = path?.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
    if (typeof input !== "string" || !isAbsolute(input)) throw new Error("Use an absolute scratch media path.");
    const dir = await scratch();
    const target = await realpath(input);
    const child = relative(dir, target);
    if (!child || child === ".." || child.startsWith(`..${sep}`) || isAbsolute(child)) {
      throw new Error("Path must stay inside the spike folder.");
    }
    if (!media.has(extname(input).toLowerCase()) || !media.has(extname(target).toLowerCase()) || !(await stat(target)).isFile()) {
      throw new Error("Path must name an image or video file.");
    }
    return { target, dir };
  }

  function run(file, args, stdin) {
    return new Promise((resolve, reject) => {
      const child = execFile(file, args, { timeout: stdin ? 45_000 : 10_000 }, (error, stdout, stderr) => {
        if (stdin) {
          const detail = redact(stderr ?? "").trim();
          const reportedCode = /: returned (-?\d+)\s*$/m.exec(detail)?.[1];
          const reason = { exitCode: error?.code ?? 0, ...(reportedCode ? { commandCode: Number(reportedCode) } : {}), stderr: detail };
          if (/specified item could not be found|errSecItemNotFound/i.test(detail)) resolve({ report: { ...reason, absent: true } });
          else if (error || reportedCode || detail) {
            reject(Object.assign(new Error("security command failed"), reason));
          } else resolve({ report: reason, value: stdout.trim() });
        } else if (error) {
          reject(Object.assign(error, { stdout, stderr }));
        } else resolve({ stdout, stderr });
      });
      if (stdin) {
        child.stdin.on?.("error", reject);
        child.stdin.end(stdin);
      }
    });
  }

  const keychain = (command, suffix = "") => run("/usr/bin/security", ["-i"],
    `${command} -s ${item} -a ${item}${suffix}\n`);
  const orca = (method, fields = {}) => hostCall(`secrets.${method}`, { key: item, ...fields });
  const checkStore = (store) => {
    if (!stores.includes(store)) throw new Error("Select keychain or Orca secrets.");
  };
  const pending = new Map();
  function exclusively(store, action) {
    checkStore(store);
    const result = (pending.get(store) ?? Promise.resolve()).then(action);
    pending.set(store, result.catch(() => {}));
    return result;
  }

  const hashPath = async (store, create) => join(await scratch(create), `${store}.owned.sha256`);
  async function expectedHash(store) {
    try {
      const file = await open(await hashPath(store), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const saved = await file.readFile("utf8");
        if (!/^[0-9a-f]{64}$/.test(saved)) throw new Error("Invalid spike ownership receipt.");
        return saved;
      } finally { await file.close(); }
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
  async function readOrca() {
    const result = await orca("get");
    if (result?.value !== null && typeof result?.value !== "string") {
      throw new Error("Orca secrets returned an unexpected value.");
    }
    return result;
  }
  const checkAbsent = async (store) => store === "keychain"
    ? (await keychain("find-generic-password")).report
    : { absent: (await readOrca()).value === null };
  const deleteItem = async (store) => store === "keychain"
    ? (await keychain("delete-generic-password")).report
    : orca("delete");

  async function readAndDeleteOwned(store) {
    const receipt = await capture(() => expectedHash(store), true);
    if (!receipt.answer) {
      const skipped = { answer: { skipped: "No confirmed spike ownership; did not delete." } };
      return { read: receipt.error ? receipt : skipped, deleted: skipped };
    }
    let read;
    let deleted;
    try {
      read = await capture(async () => {
        const result = store === "keychain" ? await keychain("find-generic-password", " -w") : await readOrca();
        const present = typeof result.value === "string";
        return { ...result.report, present, matches: present && hash(result.value) === receipt.answer };
      }, true);
    } finally {
      deleted = await capture(async () => {
        // A confirmed mismatch is not our value. A failed read still cleans up a recorded creation.
        const result = read?.answer && !read.answer.matches
          ? { skipped: read.answer.present ? "Stored value changed; did not delete." : "Already absent." }
          : await deleteItem(store);
        await rm(await hashPath(store), { force: true });
        return result;
      }, true);
    }
    return { read, deleted };
  }

  return {
    echoBytes({ n }) {
      if (!sizes.includes(n)) throw new Error("Use a listed payload size.");
      return "x".repeat(n);
    },
    async resize({ path }) {
      const { target, dir } = await mediaPath(path);
      const outputDir = await mkdtemp(join(dir, "resize-"));
      const output = join(outputDir, `copy${extname(target)}`);
      try {
        return await capture(async () => {
          const start = performance.now();
          const result = await run("/usr/bin/sips", ["-Z", "320", target, "--out", output]);
          const ms = performance.now() - start;
          return { ...result, ms, inputBytes: (await stat(target)).size, outputBytes: (await stat(output)).size };
        });
      } finally {
        await rm(outputDir, { recursive: true, force: true });
      }
    },
    thumbPage({ count, kib }) {
      if (count !== 9 || kib !== 40) throw new Error("Use nine 40 KiB thumbnails.");
      return Array.from({ length: count }, (_, i) => thumbnail(i, kib * 1024));
    },
    async openPath({ path, workspaceId }) {
      const { target } = await mediaPath(path);
      const opened = await capture(() => run("/usr/bin/open", [target]));
      const revealed = await capture(() => run("/usr/bin/open", ["-R", target]));
      const context = workspaceId ? undefined : await capture(() => hostCall("workspace.readContext", {}));
      const id = workspaceId || context?.answer?.workspaceId;
      const editor = id ? await capture(() => hostCall("editor.open", { workspaceId: id, path: target }))
        : { ...context, skipped: "Focus a scratch Orca workspace to try editor.open." };
      return { opened, revealed, editor };
    },
    storeKey({ store }) {
      return exclusively(store, async () => {
        const protection = store === "orca" ? await capture(() => hostCall("secrets.protection", {}), true) : undefined;
        return { protection, stored: await capture(async () => {
          if (await expectedHash(store)) throw new Error("Clean up the previous spike value before storing again.");
          if (!(await checkAbsent(store)).absent) throw new Error("The test entry already exists; did not change it.");
          const path = await hashPath(store, true);
          const value = `spike+/${randomBytes(32).toString("base64")}`;
          // Keychain does not use -U, so even a competing add cannot overwrite an existing item.
          const result = store === "keychain" ? (await keychain("add-generic-password", ` -w "${value}"`)).report
            : await orca("set", { value });
          try {
            await writeFile(path, hash(value), { flag: "wx", mode: 0o600 });
          } catch (error) {
            throw Object.assign(error, { rollback: await capture(() => deleteItem(store), true) });
          }
          return result;
        }, true) };
      });
    },
    readAndDeleteKey({ store }) {
      return exclusively(store, () => readAndDeleteOwned(store));
    },
    async cleanupKeys() {
      const results = await Promise.all(stores.map((store) => exclusively(store, async () => {
        const { deleted } = await readAndDeleteOwned(store);
        const checked = await capture(() => checkAbsent(store), true);
        return [store, { deleted, checked, absent: checked.answer?.absent === true }];
      })));
      return Object.fromEntries(results);
    },
  };
}

let deactivateWorker;
export default function activate(orca) {
  const probes = createProbes({ hostCall: (method, params) => orca.host.call(method, params) });
  const registrations = Object.entries(probes).map(([name, probe]) => orca.panels.handle(`api.${name}`, probe));
  deactivateWorker = () => {
    orca.log(cleanup);
    for (const registration of registrations) registration.dispose();
  };
}

export function deactivate() {
  deactivateWorker?.();
  deactivateWorker = undefined;
}
