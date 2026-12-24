import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

function within(root, path) {
  const name = relative(root, path);
  return name === "" || (name !== ".." && !name.startsWith(`..${sep}`) && !isAbsolute(name));
}

// Store indexes can gain keys during upgrade. Evidence indexes still require exact bytes.
const storeIndex = /^(?:[^/]+\/(?:archive\/)?)?index\.json$/;

function json(path, data) {
  try {
    return JSON.parse(data ?? readFileSync(path, "utf8"));
  } catch {
    // JSON parse errors can include excerpts of the saved data.
    throw new Error(`cannot read JSON: ${path}`);
  }
}

function snapshot(stateDir, outPath) {
  const root = realpathSync(stateDir);
  const requested = resolve(outPath);
  const parent = realpathSync(dirname(requested));
  const out = join(parent, basename(requested));
  const protectedRoots = [root, fileURLToPath(new URL("../dist", import.meta.url)), join(homedir(), ".orca-conductor")];
  for (const dir of protectedRoots) {
    if (within(dir, requested) || within(dir, out) || (existsSync(dir) && within(realpathSync(dir), out))) {
      throw new Error(`output is inside a protected directory: ${outPath}`);
    }
  }

  const files = Object.create(null);
  function scan(dir, prefix = "") {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : Number(a.name > b.name))) {
      const name = prefix + entry.name;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!/^work\.lock($|\.)/.test(entry.name)) scan(path, `${name}/`);
        continue;
      }
      if (entry.isSymbolicLink()) throw new Error(`not a regular file: ${name}`);
      if (entry.isSocket() || entry.name.endsWith(".tmp") || entry.name.endsWith(".lock")) continue;
      if (!entry.isFile()) throw new Error(`not a regular file: ${name}`);
      const data = readFileSync(path);
      const record = { size: data.length, sha256: createHash("sha256").update(data).digest("hex") };
      if (storeIndex.test(name)) {
        const index = json(name, data.toString("utf8"));
        if (!index || typeof index !== "object" || Array.isArray(index)) throw new Error(`expected a JSON object: ${name}`);
        record.keys = Object.keys(index).sort();
      }
      files[name] = record;
    }
  }
  scan(root);
  // Replace rather than following an existing output symlink or hard link.
  const temp = mkdtempSync(join(parent, ".upgrade-check-"));
  try {
    const path = join(temp, "snapshot.json");
    writeFileSync(path, JSON.stringify({ files }, null, 2) + "\n", { mode: 0o600 });
    renameSync(path, out);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

function records(path) {
  const files = json(path)?.files;
  if (!files || typeof files !== "object" || Array.isArray(files)) throw new Error(`invalid snapshot: ${path}`);
  for (const [name, record] of Object.entries(files)) {
    if (!record || !Number.isSafeInteger(record.size) || record.size < 0 || !/^[a-f0-9]{64}$/.test(record.sha256) ||
      (storeIndex.test(name) && (!Array.isArray(record.keys) || record.keys.some(key => typeof key !== "string")))) {
      throw new Error(`invalid snapshot record: ${path}`);
    }
  }
  return files;
}

function compare(beforePath, afterPath) {
  const before = records(beforePath);
  const after = records(afterPath);
  let failed = false;
  for (const name of Object.keys(before).sort()) {
    if (!Object.hasOwn(after, name)) {
      console.log(`missing: ${name}`);
      failed = true;
    } else if (storeIndex.test(name) ? before[name].keys.some(key => !after[name].keys.includes(key)) :
      before[name].size !== after[name].size || before[name].sha256 !== after[name].sha256) {
      console.log(`changed: ${name}`);
      failed = true;
    }
  }
  for (const name of Object.keys(after).sort()) {
    if (!Object.hasOwn(before, name)) console.log(`added: ${name}`);
  }
  return failed ? 1 : 0;
}

try {
  const [command, first, second, ...extra] = process.argv.slice(2);
  if (!first || !second || extra.length || (command !== "snapshot" && command !== "compare")) {
    throw new Error("usage: upgrade-check.mjs snapshot <stateDir> <out.json> | compare <before.json> <after.json>");
  }
  if (command === "snapshot") snapshot(first, second);
  else process.exitCode = compare(first, second);
} catch (error) {
  console.error(error.message);
  process.exitCode = 2;
}
