import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

function files(dir, prefix = "") {
  const found = new Map();
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (!prefix && error.code === "ENOENT") return found;
    throw error;
  }
  for (const entry of entries) {
    if (!prefix && entry.name === ".frames") continue;
    const path = join(dir, entry.name);
    const name = prefix + entry.name;
    if (entry.isDirectory()) {
      for (const [file, value] of files(path, `${name}/`)) found.set(file, value);
    } else {
      found.set(name, entry.isFile() ? path : null);
    }
  }
  return found;
}

export function compare(expectedDir, actualDir) {
  const expected = files(expectedDir);
  const actual = files(actualDir);
  const differences = [];
  for (const name of [...new Set([...expected.keys(), ...actual.keys()])].sort()) {
    const from = expected.get(name);
    const to = actual.get(name);
    if (!actual.has(name)) differences.push(`missing: ${name}`);
    else if (!expected.has(name)) differences.push(`extra: ${name}`);
    else if (!from || !to || !readFileSync(from).equals(readFileSync(to))) differences.push(`changed: ${name}`);
  }
  return differences;
}

function main() {
  const root = fileURLToPath(new URL("../", import.meta.url));
  const out = mkdtempSync(join(tmpdir(), "conductor-check-dist-"));
  try {
    execFileSync(process.execPath, ["build.mjs", "--out", out], { cwd: root, stdio: "inherit" });
    const differences = compare(out, join(root, "dist"));
    if (differences.length) {
      for (const line of differences) console.error(line);
      return 1;
    }
    console.log("dist/ matches the build.");
    return 0;
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
