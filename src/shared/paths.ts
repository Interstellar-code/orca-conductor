// Where the plugin keeps its state and how it reaches the agents' shell command. The worker and the `agent-team` command
// derive the same socket and data folder from the plugin folder, so they find each other without configuration.
import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, posix, relative, sep, win32 } from "node:path";
import { isEventMonth, isWorkItemId } from "./factory-ids";

/** A short stable id for a plugin folder: its socket's name, and its state folder's (see dataDir). */
export function rootKey(pluginRoot: string): string {
  return createHash("sha256").update(pluginRoot).digest("hex").slice(0, 12);
}

/**
 * The id of a plugin folder as this platform sees it. Windows paths ignore case, and the worker and a command can spell
 * the folder differently (realpath keeps the caller's case), so there it is the id of the folder in lower case.
 */
function folderKey(pluginRoot: string, os: NodeJS.Platform): string {
  return rootKey(os === "win32" ? pluginRoot.toLowerCase() : pluginRoot);
}

/** The longest Unix socket path the plugin uses as it is: macOS caps them at 104 bytes, Linux at 108. */
const SOCKET_MAX = 100;
const STATE_FOLDER = ".orca-conductor";

/**
 * The local socket the worker serves `agent-team` on. On macOS and Linux a Unix socket in this user's ~/.orca-conductor,
 * a folder only this user may write to (the worker keeps it 0700), so no other user can make the path first and answer
 * in the plugin's place. When that path is too long for a Unix socket, /tmp/orca-conductor-<uid>, a folder the worker
 * makes and checks is this user's alone. On Windows a named pipe, which is what Node serves a local socket as there.
 */
export function socketPath(pluginRoot: string, os: NodeJS.Platform = process.platform, home: string = homedir(), uid: number | undefined = process.getuid?.()): string {
  const key = folderKey(pluginRoot, os);
  if (os === "win32") return `\\\\.\\pipe\\orca-conductor-${key}`;
  const own = posix.join(home, STATE_FOLDER, `${key}.sock`);
  return Buffer.byteLength(own) <= SOCKET_MAX ? own : `/tmp/orca-conductor-${uid ?? "user"}/${key}.sock`;
}

export type SocketOwner = "own" | "foreign" | "none";

/**
 * Who serves the socket at `path`: this user ("own"), another user ("foreign"), or nothing is there ("none"). The
 * plugin's commands connect only to their own: another local user could otherwise answer in the plugin's place at a path
 * they made first and have the agent run `orca` commands for them. A Windows pipe counts as "own": Node can't tell
 * who serves one.
 */
export function socketOwner(path: string, uid: number | undefined = process.getuid?.()): SocketOwner {
  if (path.startsWith("\\\\")) return "own";
  try {
    const stat = lstatSync(path);
    if (!stat.isSocket()) return "none";
    return uid === undefined || stat.uid === uid ? "own" : "foreign";
  } catch {
    return "none";
  }
}

/** The file Orca ships its CLI as: a shell script on macOS and Linux, a native launcher on Windows. */
export function orcaCliName(os: NodeJS.Platform = process.platform): string {
  return os === "win32" ? "orca.exe" : "orca";
}

/**
 * What to say when Windows refuses a command line as too long: it caps one near 32,000 characters, a long prompt
 * included, and Node throws ENAMETOOLONG before the call starts. Null for any other error.
 */
export function commandLineTooLong(error: { code?: unknown } | null | undefined, os: NodeJS.Platform = process.platform): string | null {
  return os === "win32" && error?.code === "ENAMETOOLONG" ? "The prompt is too long for a Windows command line (about 32,000 characters at most); shorten it." : null;
}

/**
 * The last part of a path: at `/`; on Windows at `\` too, since Orca gives Windows paths with either, and past a
 * trailing separator (`C:\repo\` is `repo`, `C:\` is `C:`).
 */
export function baseName(path: string, os: NodeJS.Platform = process.platform): string {
  if (os === "win32") return path.split(/[\\/]/).filter(Boolean).pop() ?? "";
  return path.split("/").pop() ?? "";
}

/**
 * Whether a Windows workspace path is inside WSL: `\\wsl.localhost\…` or `\\wsl$\…`, also as a device path
 * (`\\?\UNC\wsl$\…`, `\\.\UNC\…`), with either separator, in any case.
 * Orca's plugin guide asks a launch hook to leave those launches alone: the desktop's paths and the worker's pipe mean
 * nothing in Linux, so agents there get no `agent-team`. Only for Windows paths: on macOS and Linux `//wsl.localhost/…`
 * is a local path.
 */
export function isWslPath(path: string | null | undefined): boolean {
  return !!path && /^\\\\(?:[.?]\\UNC\\)?wsl(?:\.localhost|\$)\\/i.test(path.replace(/\//g, "\\"));
}

/** Orca installs each version under plugins/<publisher>.conductor/<sha-256 in hex>. */
const VERSION_FOLDER = /^[0-9a-f]{64}$/;

/** The folder Orca installs this plugin's versions in: the publisher (interstellar-code for this repo's releases), then the id. */
const PLUGIN_FOLDER = /^[a-z0-9][a-z0-9-]*\.conductor$/;

/** The folder Orca keeps a plugin's versions in, when `pluginRoot` is one of them; null for any other folder. */
export function versionsFolder(pluginRoot: string, os: NodeJS.Platform = process.platform): string | null {
  const path = os === "win32" ? win32 : posix;
  const parent = path.dirname(pluginRoot);
  const layout = [path.basename(path.dirname(parent)), path.basename(parent), path.basename(pluginRoot)];
  const [plugins, plugin, version] = os === "win32" ? layout.map((part) => part.toLowerCase()) : layout;
  return plugins === "plugins" && PLUGIN_FOLDER.test(plugin) && VERSION_FOLDER.test(version) ? parent : null;
}

/** The other versions of the plugin Orca keeps installed beside `pluginRoot` (an update keeps the one it replaced). */
export function otherVersions(pluginRoot: string, os: NodeJS.Platform = process.platform): string[] {
  const parent = versionsFolder(pluginRoot, os);
  if (!parent) return [];
  const path = os === "win32" ? win32 : posix;
  try {
    const own = path.normalize(pluginRoot);
    return readdirSync(parent, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && VERSION_FOLDER.test(os === "win32" ? entry.name.toLowerCase() : entry.name))
      .map((entry) => path.join(parent, entry.name))
      .filter((root) => os === "win32" ? root.toLowerCase() !== own.toLowerCase() : root !== own);
  } catch {
    return [];
  }
}

/**
 * The plugin's state: sessions, runs, the agents' instruction files. One folder for every version Orca installs, so an
 * update finds the teams that were running; a folder the plugin runs from otherwise (a dev checkout) keeps its own.
 */
export function dataDir(pluginRoot: string, os: NodeJS.Platform = process.platform, home: string = homedir()): string {
  return join(home, STATE_FOLDER, folderKey(versionsFolder(pluginRoot, os) ?? pluginRoot, os));
}

/**
 * The state folders installed versions kept before they shared one (each version used to key its own when the plugin
 * folder was not recognised): this version's own and its siblings', those that exist, newest index first. Empty for a
 * folder that is not one of Orca's installed versions.
 */
export function legacyDataDirs(pluginRoot: string, os: NodeJS.Platform = process.platform, home: string = homedir()): string[] {
  if (!versionsFolder(pluginRoot, os)) return [];
  const mtime = (dir: string) => lstatSync(join(dir, "index.json"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  return [pluginRoot, ...otherVersions(pluginRoot, os)]
    .map((root) => join(home, STATE_FOLDER, folderKey(root, os)))
    .filter((dir) => lstatSync(dir, { throwIfNoEntry: false })?.isDirectory())
    .sort((a, b) => mtime(b) - mtime(a));
}

const unsafeStatePath = (path: string) => new Error(`Unsafe Conductor state path: ${path}; use a real directory`);

function stateStat(path: string) {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch {
    throw unsafeStatePath(path);
  }
}

function stateDirectory(path: string) {
  const stat = stateStat(path);
  if (stat && !stat.isDirectory()) throw unsafeStatePath(path);
  return stat;
}

/** Returns the home state root if absent or safe to use, without following a link. */
export function conductorStateRoot(home: string = homedir()): string {
  const root = join(home, STATE_FOLDER);
  const stat = stateDirectory(root);
  if (stat) {
    const uid = process.getuid?.();
    if (uid !== undefined && (stat.uid !== uid || (stat.mode & 0o077) !== 0)) throw unsafeStatePath(root);
    try {
      accessSync(root, constants.R_OK | constants.X_OK);
    } catch {
      throw unsafeStatePath(root);
    }
  }
  return root;
}

/** Call only after validating the containing directory. Missing managed files are normal. */
export function validateStateFile(file: string): boolean {
  const stat = stateStat(file);
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw unsafeStatePath(file);
  return stat !== undefined;
}

/** Validates a store namespace under a checked root before any reads; returns its usable run paths. */
export function validateStorePaths(dir: string): string[] {
  if (!stateDirectory(dir)) return [];
  const runs = join(dir, "runs");
  const existingRuns = stateDirectory(runs);
  validateStateFile(join(dir, "index.json"));
  if (!existingRuns) return [];
  let names: string[];
  try {
    names = readdirSync(runs);
  } catch {
    throw unsafeStatePath(runs);
  }
  const files: string[] = [];
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const file = join(runs, name);
    if (validateStateFile(file)) files.push(file);
  }
  return files;
}

export type FactoryManagedDir = "items" | "events" | "approvals" | "intake" | "intake-attempts" | "board-inbox-journal" | "work.lock";

/**
 * Validates the F5 managed path chain: the state root (when given), the namespace folder, an optional managed
 * subfolder (`items`, `events`, `approvals`, `intake`, `work.lock`) and an optional regular single-link file inside it. A missing
 * directory or file is not an error and returns false; an unsafe path throws.
 */
export function validateFactoryPaths(
  stateRoot: string | undefined,
  dir: string,
  folder?: FactoryManagedDir,
  file?: string,
): boolean {
  if (stateRoot !== undefined) {
    const rel = relative(stateRoot, dir);
    if (!rel || rel === ".." || rel.includes(sep) || isAbsolute(rel)) throw unsafeStatePath(dir);
    const rootStat = stateDirectory(stateRoot);
    if (rootStat) {
      const uid = process.getuid?.();
      if (uid !== undefined && (rootStat.uid !== uid || (rootStat.mode & 0o077) !== 0)) throw unsafeStatePath(stateRoot);
      try {
        accessSync(stateRoot, constants.R_OK | constants.X_OK);
      } catch {
        throw unsafeStatePath(stateRoot);
      }
    } else {
      return false;
    }
  }
  if (!stateDirectory(dir)) return false;
  if (!folder) return true;
  const folderPath = join(dir, folder);
  if (!stateDirectory(folderPath)) return false;
  if (file === undefined) return true;
  if (!file || file === "." || file === ".." || file.includes("/") || file.includes("\\")) {
    throw unsafeStatePath(join(folderPath, file));
  }
  return validateStateFile(join(folderPath, file));
}

/** Canonical path for a work item file; rejects a non-canonical id before building a path. */
export function workItemFile(dir: string, id: string): string {
  if (!isWorkItemId(id)) throw new Error(`Invalid work item id: ${id}`);
  return join(dir, "items", `${id}.json`);
}

/** Canonical path for an event month file; rejects a non-canonical month before building a path. */
export function eventMonthFile(dir: string, month: string): string {
  if (!isEventMonth(month)) throw new Error(`Invalid event month: ${month}`);
  return join(dir, "events", `${month}.jsonl`);
}

/** The managed lock directory inside a state namespace. */
export function workLockDir(dir: string): string {
  return join(dir, "work.lock");
}

/** The lock's owner record inside a state namespace. */
export function workLockOwnerFile(dir: string): string {
  return join(dir, "work.lock", "owner.json");
}

/** Where the running worker writes its socket and folder down, for commands that can't derive them (current.json). */
export function currentFile(home: string = homedir()): string {
  return join(home, STATE_FOLDER, "current.json");
}

/** Accepts only a discovery record for the Conductor endpoint of its recorded absolute plugin root. */
export function runningSocket(home: string = homedir()): string | null {
  try {
    conductorStateRoot(home);
    const file = currentFile(home);
    if (!validateStateFile(file)) return null;
    const written = JSON.parse(readFileSync(file, "utf8")) as { socket?: unknown; pluginRoot?: unknown } | null;
    const path = process.platform === "win32" ? win32 : posix;
    if (typeof written?.pluginRoot !== "string" || !path.isAbsolute(written.pluginRoot)) return null;
    if (path === win32 && path.parse(written.pluginRoot).root.length < 2) return null;
    const expected = socketPath(written.pluginRoot, process.platform, home);
    return written.socket === expected ? expected : null;
  } catch {
    return null;
  }
}

/** Unsafe roots disable both defaults, including sockets outside the root. Explicit overrides are separate. */
export function defaultConductorSockets(pluginRoot: string | null, home: string = homedir()): [string | null, string | null] {
  try {
    conductorStateRoot(home);
  } catch {
    return [null, null];
  }
  return [pluginRoot ? socketPath(pluginRoot, process.platform, home) : null, runningSocket(home)];
}

/** Environment the plugin gives every agent Orca launches, so `agent-team` works in its shell. */
export const ENV = {
  socket: "AGENT_TEAM_SOCKET",
  bin: "AGENT_TEAM_BIN",
  node: "AGENT_TEAM_NODE",
} as const;
