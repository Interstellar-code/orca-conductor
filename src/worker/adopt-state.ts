// One-time adoption of the state folders installed versions kept before they shared one: until 0.8.1 the fork's
// install folder (plugins/interstellar-code.conductor) was not recognised, so each version keyed a folder of its own and
// an update started with no sessions or runs. The shared folder takes them over the first time it holds no state.
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { validateStorePaths } from "../shared/paths";

/** Whether a store folder holds anything to keep: the session index or a run file. */
export function holdsState(dir: string): boolean {
  if (lstatSync(join(dir, "index.json"), { throwIfNoEntry: false })) return true;
  try {
    return readdirSync(join(dir, "runs")).some((name) => name.endsWith(".json"));
  } catch {
    return false;
  }
}

/** Copies only regular files and folders: no links, no half-written temporaries, no locks a dead worker left. */
function keep(source: string): boolean {
  const stat = lstatSync(source, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink()) return false;
  const name = basename(source);
  return !name.endsWith(".tmp") && !name.endsWith(".lock") && name !== "index.json";
}

type Index = Record<string, Record<string, unknown>>;

/** The session indexes merged map by map, an entry from a newer folder (earlier in `dirs`) winning. */
function mergedIndex(dirs: string[]): Index | null {
  let merged: Index | null = null;
  for (const dir of dirs) {
    let index: unknown;
    try {
      index = JSON.parse(readFileSync(join(dir, "index.json"), "utf8"));
    } catch {
      continue;
    }
    if (!index || typeof index !== "object" || Array.isArray(index)) continue;
    merged ??= {};
    for (const [key, map] of Object.entries(index as Record<string, unknown>)) {
      if (!map || typeof map !== "object" || Array.isArray(map)) {
        if (!(key in merged)) merged[key] = map as Record<string, unknown>;
        continue;
      }
      const into = (merged[key] ??= {});
      for (const [id, entry] of Object.entries(map as Record<string, unknown>)) if (!(id in into)) into[id] = entry;
    }
  }
  return merged;
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Copies the legacy folders (newest index first) into the shared folder when it holds no state, never overwriting a
 * file, and merges their session indexes. The copy is built in a private staging folder and moved into place whole,
 * so a start that dies halfway leaves nothing behind and the next start tries again. The legacy folders stay on disk;
 * a version still running keeps writing to its own. Returns the folders adopted.
 */
export function adoptLegacyState(namespace: string, legacy: string[], log: (message: string) => void): string[] {
  try {
    validateStorePaths(namespace);
  } catch (error) {
    log(`[conductor] state: not adopting into ${namespace}: ${reason(error)}`);
    return [];
  }
  if (holdsState(namespace)) return [];
  const sources = legacy.filter((dir) => dir !== namespace && holdsState(dir)).filter((dir) => {
    try {
      validateStorePaths(dir);
      return true;
    } catch (error) {
      log(`[conductor] state: could not adopt ${dir}: ${reason(error)}`);
      return false;
    }
  });
  if (!sources.length) return [];
  const staging = `${namespace}.adopting`;
  try {
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { mode: 0o700 });
    for (const dir of sources) cpSync(dir, staging, { recursive: true, force: false, errorOnExist: false, filter: keep });
    const index = mergedIndex(sources);
    if (existsSync(namespace)) {
      // A shared folder that exists but holds no state (only work items, say): fill it without overwriting, the index last.
      cpSync(staging, namespace, { recursive: true, force: false, errorOnExist: false, filter: keep });
      if (index) writeFileSync(join(namespace, "index.json"), `${JSON.stringify(index, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      rmSync(staging, { recursive: true, force: true });
    } else {
      if (index) writeFileSync(join(staging, "index.json"), `${JSON.stringify(index, null, 2)}\n`, { mode: 0o600 });
      renameSync(staging, namespace);
    }
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    log(`[conductor] state: adopting into ${namespace} failed, will retry next start: ${reason(error)}`);
    return [];
  }
  log(`[conductor] state: adopted ${sources.join(", ")} into ${namespace}; a version still running keeps writing to its own folder`);
  return sources;
}
