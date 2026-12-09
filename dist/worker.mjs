import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);
var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name2 in all)
    __defProp(target, name2, { get: all[name2], enumerable: true });
};

// src/worker/main.ts
import { chmodSync as chmodSync2, mkdirSync as mkdirSync5, realpathSync as realpathSync2 } from "node:fs";
import { createServer } from "node:net";
import { homedir as homedir5 } from "node:os";
import { dirname as dirname4, join as join13 } from "node:path";
import { fileURLToPath } from "node:url";

// src/shared/json.ts
function toJson(value) {
  return value === void 0 ? value : JSON.parse(JSON.stringify(value));
}

// src/shared/modes.ts
var COLLAB_MODES = ["team", "delegation"];
var TEAM_MODES = ["auto", ...COLLAB_MODES, "none"];
var MODE_SPECS = {
  team: {
    id: "team",
    pattern: "MA-08",
    intake: true,
    visibility: "shared",
    fit: "the parts depend on each other and need to be agreed as one piece (an interface several roles build against, a cross-cutting change, a design several roles review), the requirements are still unclear, or several hypotheses need checking with members correcting each other",
    unfit: "small or clearly separable work, where every member reading every post only costs time"
  },
  delegation: {
    id: "delegation",
    pattern: "MA-04",
    intake: false,
    visibility: "isolated",
    fit: "the request splits into parts with clear owners that can be done without talking to each other (independent features, research per area, read-only exploration)",
    unfit: "parts that must agree on shared details while they are built, or many parts writing the same files"
  }
};
function effectiveMode(teamMode, override, locked) {
  return locked ?? override ?? teamMode;
}
function allowsMode(effective, mode) {
  return effective === "auto" || effective === mode;
}
function isTeamMode(value) {
  return typeof value === "string" && TEAM_MODES.includes(value);
}
var TEAM_BIN = "agent-team";
var LEAD_TOOLS = {
  status: `${TEAM_BIN} status`,
  role: `${TEAM_BIN} role`,
  delegate: `${TEAM_BIN} delegate`,
  brief: `${TEAM_BIN} brief`,
  plan: `${TEAM_BIN} plan`,
  kickoff: `${TEAM_BIN} kickoff`,
  tasks: `${TEAM_BIN} tasks`,
  broadcast: `${TEAM_BIN} broadcast`,
  send: `${TEAM_BIN} send`,
  wait: `${TEAM_BIN} wait`,
  board: `${TEAM_BIN} board`,
  close: `${TEAM_BIN} close`
};
var MEMBER_TOOLS = {
  read: `${TEAM_BIN} read`,
  post: `${TEAM_BIN} post`,
  claim: `${TEAM_BIN} claim`,
  task: `${TEAM_BIN} task`,
  report: `${TEAM_BIN} report`
};
var PLUGIN_MESSAGE_PREFIX = "[conductor]";
var LEGACY_MESSAGE_PREFIX = "[agent-team]";

// src/worker/adopt-state.ts
import { cpSync, existsSync, lstatSync as lstatSync2, mkdirSync, readFileSync as readFileSync2, readdirSync as readdirSync2, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join as join2 } from "node:path";

// src/shared/paths.ts
import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, posix, relative, sep, win32 } from "node:path";

// src/shared/work-items.ts
var WORK_ITEM_KINDS = ["feature", "bug", "chore"];
var WORK_ITEM_SOURCES = ["manual", "github", "dart"];
var WORK_ITEM_STATUSES = ["open", "working", "waiting", "needs", "escalated", "shipped", "ended"];
var FACTORY_EVENT_KINDS = ["conductor", "decision", "command", "automation", "github", "team", "you"];
var WORK_ITEM_ID = /^W[0-9A-F]{8}$/;
var EVENT_MONTH = /^\d{4}-\d{2}$/;
var EVENT_ID = /^\d{4}-\d{2}-\d{6,}$/;
var TIMESTAMP_WITH_OFFSET = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/;
function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
function timestampOf(value) {
  if (typeof value !== "string") return null;
  const match = TIMESTAMP_WITH_OFFSET.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const ms = match[7] ? Number(match[7].slice(0, 3).padEnd(3, "0")) : 0;
  if (year < 1970 || year > 9999) return null;
  if (month < 1 || month > 12) return null;
  if (hour > 23 || minute > 59 || second > 59) return null;
  if (day < 1 || day > daysInMonth(year, month)) return null;
  let offsetMinutes = 0;
  if (match[8] !== "Z") {
    const sign = match[8].startsWith("-") ? -1 : 1;
    const offsetHour = Number(match[8].slice(1, 3));
    const offsetMinute = Number(match[8].slice(4, 6));
    if (offsetHour > 23 || offsetMinute > 59) return null;
    offsetMinutes = sign * (offsetHour * 60 + offsetMinute);
  }
  const instant = Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMinutes * 6e4;
  const utcYear = new Date(instant).getUTCFullYear();
  if (utcYear < 1970 || utcYear > 9999) return null;
  return instant;
}
function compareTimestamps(a, b) {
  const key2 = (value) => {
    const instant = timestampOf(value);
    if (instant === null) throw new Error(`Invalid timestamp: ${value}`);
    const fraction = TIMESTAMP_WITH_OFFSET.exec(value)[7] ?? "";
    return [instant, Number(fraction.slice(3).padEnd(6, "0"))];
  };
  const [aInstant, aRest] = key2(a);
  const [bInstant, bRest] = key2(b);
  return aInstant - bInstant || aRest - bRest;
}
function isTimestamp(value) {
  return timestampOf(value) !== null;
}
function eventFileName(at) {
  const instant = timestampOf(at);
  if (instant === null) throw new Error(`Invalid timestamp: ${at}`);
  const date2 = new Date(instant);
  return `${date2.getUTCFullYear()}-${String(date2.getUTCMonth() + 1).padStart(2, "0")}`;
}
function currentVisit(item) {
  for (let index = item.visits.length - 1; index >= 0; index -= 1) {
    const visit = item.visits[index];
    if (visit.leftAt === null) return visit;
  }
  return null;
}
function itemLabel(item) {
  const reference = item.sourceRef;
  return reference && reference.kind === "github" ? `#${reference.id}` : item.id;
}
function newWorkItemId(random = Math.random) {
  return `W${Math.floor(random() * 4294967296).toString(16).padStart(8, "0").toUpperCase()}`;
}
function isWorkItemId(value) {
  return typeof value === "string" && WORK_ITEM_ID.test(value);
}
function isEventMonth(value) {
  return typeof value === "string" && EVENT_MONTH.test(value);
}
function isKind(value) {
  return typeof value === "string" && WORK_ITEM_KINDS.includes(value);
}
function isSource(value) {
  return typeof value === "string" && WORK_ITEM_SOURCES.includes(value);
}
function isStatus(value) {
  return typeof value === "string" && WORK_ITEM_STATUSES.includes(value);
}
function isEventKind(value) {
  return typeof value === "string" && FACTORY_EVENT_KINDS.includes(value);
}
function isPlainObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function normalizeSourceRef(value) {
  if (value === void 0 || value === null) return null;
  if (!isPlainObject(value)) return void 0;
  if (!isSource(value.kind)) return void 0;
  if (typeof value.id !== "string" || value.id.trim() === "") return void 0;
  if (value.url !== void 0 && value.url !== null && typeof value.url !== "string") return void 0;
  if (value.label !== void 0 && value.label !== null && typeof value.label !== "string") return void 0;
  return { ...value, kind: value.kind, id: value.id, url: value.url ?? null, label: value.label ?? null };
}
function normalizeVisits(value) {
  if (value === void 0) return [];
  if (!Array.isArray(value)) return null;
  const visits = [];
  for (const entry of value) {
    if (!isPlainObject(entry)) return null;
    if (typeof entry.workstream !== "string") return null;
    if (typeof entry.stage !== "string" || entry.stage.trim() === "") return null;
    if (!isTimestamp(entry.at)) return null;
    if (entry.leftAt !== void 0 && entry.leftAt !== null && typeof entry.leftAt !== "string") return null;
    if (entry.runId !== void 0 && entry.runId !== null && typeof entry.runId !== "string") return null;
    if (entry.note !== void 0 && typeof entry.note !== "string") return null;
    visits.push({
      ...entry,
      workstream: entry.workstream,
      stage: entry.stage,
      at: entry.at,
      leftAt: entry.leftAt ?? null,
      runId: entry.runId ?? null,
      note: typeof entry.note === "string" ? entry.note : ""
    });
  }
  return visits;
}
function normalizeWorkItem(value) {
  if (!isPlainObject(value)) return null;
  if (value.version !== 1) return null;
  if (!isWorkItemId(value.id)) return null;
  if (typeof value.title !== "string" || value.title.trim() === "") return null;
  if (!isKind(value.kind)) return null;
  if (!isSource(value.source)) return null;
  if (!isStatus(value.status)) return null;
  if (value.details !== void 0 && typeof value.details !== "string") return null;
  if (value.projectPath !== void 0 && value.projectPath !== null && typeof value.projectPath !== "string") return null;
  if (value.projectName !== void 0 && value.projectName !== null && typeof value.projectName !== "string") return null;
  if (!isTimestamp(value.createdAt) || !isTimestamp(value.updatedAt)) return null;
  const sourceRef = normalizeSourceRef(value.sourceRef);
  if (sourceRef === void 0) return null;
  const visits = normalizeVisits(value.visits);
  if (visits === null) return null;
  return {
    ...value,
    version: 1,
    id: value.id,
    title: value.title,
    details: typeof value.details === "string" ? value.details : "",
    kind: value.kind,
    source: value.source,
    sourceRef,
    status: value.status,
    projectPath: value.projectPath ?? null,
    projectName: value.projectName ?? null,
    visits,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt
  };
}
function parseEventLine(line) {
  let parsed;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  if (typeof parsed.id !== "string" || !EVENT_ID.test(parsed.id)) return null;
  if (!isTimestamp(parsed.at)) return null;
  if (!isEventKind(parsed.kind)) return null;
  if (typeof parsed.action !== "string" || parsed.action.trim() === "") return null;
  if (typeof parsed.text !== "string" || parsed.text.trim() === "") return null;
  if (parsed.meta !== void 0 && typeof parsed.meta !== "string") return null;
  if (parsed.itemId !== void 0 && parsed.itemId !== null && typeof parsed.itemId !== "string") return null;
  if (parsed.runId !== void 0 && parsed.runId !== null && typeof parsed.runId !== "string") return null;
  if (typeof parsed.actor !== "string" || parsed.actor.trim() === "") return null;
  return {
    ...parsed,
    id: parsed.id,
    at: parsed.at,
    kind: parsed.kind,
    action: parsed.action,
    text: parsed.text,
    meta: typeof parsed.meta === "string" ? parsed.meta : "",
    itemId: parsed.itemId ?? null,
    runId: parsed.runId ?? null,
    actor: parsed.actor
  };
}
function normalizeCreateInput(input) {
  if (typeof input?.title !== "string" || input.title.trim() === "") return { ok: false, error: "title must not be blank." };
  if (input.details !== void 0 && typeof input.details !== "string") return { ok: false, error: "details must be a string." };
  if (!isKind(input.kind)) return { ok: false, error: `kind must be one of ${WORK_ITEM_KINDS.join(", ")}.` };
  if (!isSource(input.source)) return { ok: false, error: `source must be one of ${WORK_ITEM_SOURCES.join(", ")}.` };
  const sourceRef = normalizeSourceRef(input.sourceRef);
  if (sourceRef === void 0) return { ok: false, error: "sourceRef must be null or an object with a kind, an id and optional url and label." };
  if (input.projectPath !== void 0 && input.projectPath !== null && typeof input.projectPath !== "string") return { ok: false, error: "projectPath must be a string or null." };
  if (input.projectName !== void 0 && input.projectName !== null && typeof input.projectName !== "string") return { ok: false, error: "projectName must be a string or null." };
  return {
    ok: true,
    value: {
      title: input.title,
      details: input.details ?? "",
      kind: input.kind,
      source: input.source,
      sourceRef,
      projectPath: input.projectPath ?? null,
      projectName: input.projectName ?? null
    }
  };
}
function normalizeStageInput(input) {
  if (typeof input?.workstream !== "string") return { ok: false, error: "workstream must be a string." };
  if (typeof input.stage !== "string" || input.stage.trim() === "") return { ok: false, error: "stage must not be blank." };
  if (input.runId !== void 0 && input.runId !== null && typeof input.runId !== "string") return { ok: false, error: "runId must be a string or null." };
  if (input.note !== void 0 && typeof input.note !== "string") return { ok: false, error: "note must be a string." };
  if (input.status !== void 0 && !isStatus(input.status)) return { ok: false, error: `status must be one of ${WORK_ITEM_STATUSES.join(", ")}.` };
  return {
    ok: true,
    value: {
      workstream: input.workstream,
      stage: input.stage,
      runId: input.runId ?? null,
      note: input.note ?? "",
      status: input.status ?? "working"
    }
  };
}
function normalizeEventInput(input) {
  if (!isEventKind(input?.kind)) return { ok: false, error: `kind must be one of ${FACTORY_EVENT_KINDS.join(", ")}.` };
  if (typeof input.action !== "string" || input.action.trim() === "") return { ok: false, error: "action must not be blank." };
  if (typeof input.text !== "string" || input.text.trim() === "") return { ok: false, error: "text must not be blank." };
  if (input.meta !== void 0 && typeof input.meta !== "string") return { ok: false, error: "meta must be a string." };
  if (input.itemId !== void 0 && input.itemId !== null && typeof input.itemId !== "string") return { ok: false, error: "itemId must be a string or null." };
  if (input.runId !== void 0 && input.runId !== null && typeof input.runId !== "string") return { ok: false, error: "runId must be a string or null." };
  if (typeof input.actor !== "string" || input.actor.trim() === "") return { ok: false, error: "actor must not be blank." };
  return {
    ok: true,
    value: {
      kind: input.kind,
      action: input.action,
      text: input.text,
      meta: input.meta ?? "",
      itemId: input.itemId ?? null,
      runId: input.runId ?? null,
      actor: input.actor
    }
  };
}

// src/shared/paths.ts
function rootKey(pluginRoot2) {
  return createHash("sha256").update(pluginRoot2).digest("hex").slice(0, 12);
}
function folderKey(pluginRoot2, os) {
  return rootKey(os === "win32" ? pluginRoot2.toLowerCase() : pluginRoot2);
}
var SOCKET_MAX = 100;
var STATE_FOLDER = ".orca-conductor";
function socketPath(pluginRoot2, os = process.platform, home2 = homedir(), uid = process.getuid?.()) {
  const key2 = folderKey(pluginRoot2, os);
  if (os === "win32") return `\\\\.\\pipe\\orca-conductor-${key2}`;
  const own2 = posix.join(home2, STATE_FOLDER, `${key2}.sock`);
  return Buffer.byteLength(own2) <= SOCKET_MAX ? own2 : `/tmp/orca-conductor-${uid ?? "user"}/${key2}.sock`;
}
function orcaCliName(os = process.platform) {
  return os === "win32" ? "orca.exe" : "orca";
}
function commandLineTooLong(error2, os = process.platform) {
  return os === "win32" && error2?.code === "ENAMETOOLONG" ? "The prompt is too long for a Windows command line (about 32,000 characters at most); shorten it." : null;
}
function baseName(path, os = process.platform) {
  if (os === "win32") return path.split(/[\\/]/).filter(Boolean).pop() ?? "";
  return path.split("/").pop() ?? "";
}
function isWslPath(path) {
  return !!path && /^\\\\(?:[.?]\\UNC\\)?wsl(?:\.localhost|\$)\\/i.test(path.replace(/\//g, "\\"));
}
var VERSION_FOLDER = /^[0-9a-f]{64}$/;
var PLUGIN_FOLDER = /^[a-z0-9][a-z0-9-]*\.conductor$/;
function versionsFolder(pluginRoot2, os = process.platform) {
  const path = os === "win32" ? win32 : posix;
  const parent = path.dirname(pluginRoot2);
  const layout = [path.basename(path.dirname(parent)), path.basename(parent), path.basename(pluginRoot2)];
  const [plugins, plugin, version2] = os === "win32" ? layout.map((part) => part.toLowerCase()) : layout;
  return plugins === "plugins" && PLUGIN_FOLDER.test(plugin) && VERSION_FOLDER.test(version2) ? parent : null;
}
function otherVersions(pluginRoot2, os = process.platform) {
  const parent = versionsFolder(pluginRoot2, os);
  if (!parent) return [];
  const path = os === "win32" ? win32 : posix;
  try {
    const own2 = path.normalize(pluginRoot2);
    return readdirSync(parent, { withFileTypes: true }).filter((entry) => entry.isDirectory() && VERSION_FOLDER.test(os === "win32" ? entry.name.toLowerCase() : entry.name)).map((entry) => path.join(parent, entry.name)).filter((root) => os === "win32" ? root.toLowerCase() !== own2.toLowerCase() : root !== own2);
  } catch {
    return [];
  }
}
function dataDir(pluginRoot2, os = process.platform, home2 = homedir()) {
  return join(home2, STATE_FOLDER, folderKey(versionsFolder(pluginRoot2, os) ?? pluginRoot2, os));
}
function legacyDataDirs(pluginRoot2, os = process.platform, home2 = homedir()) {
  if (!versionsFolder(pluginRoot2, os)) return [];
  const mtime = (dir) => lstatSync(join(dir, "index.json"), { throwIfNoEntry: false })?.mtimeMs ?? 0;
  return [pluginRoot2, ...otherVersions(pluginRoot2, os)].map((root) => join(home2, STATE_FOLDER, folderKey(root, os))).filter((dir) => lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()).sort((a, b) => mtime(b) - mtime(a));
}
var unsafeStatePath = (path) => new Error(`Unsafe Conductor state path: ${path}; use a real directory`);
function stateStat(path) {
  try {
    return lstatSync(path, { throwIfNoEntry: false });
  } catch {
    throw unsafeStatePath(path);
  }
}
function stateDirectory(path) {
  const stat = stateStat(path);
  if (stat && !stat.isDirectory()) throw unsafeStatePath(path);
  return stat;
}
function conductorStateRoot(home2 = homedir()) {
  const root = join(home2, STATE_FOLDER);
  const stat = stateDirectory(root);
  if (stat) {
    const uid = process.getuid?.();
    if (uid !== void 0 && (stat.uid !== uid || (stat.mode & 63) !== 0)) throw unsafeStatePath(root);
    try {
      accessSync(root, constants.R_OK | constants.X_OK);
    } catch {
      throw unsafeStatePath(root);
    }
  }
  return root;
}
function validateStateFile(file) {
  const stat = stateStat(file);
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw unsafeStatePath(file);
  return stat !== void 0;
}
function validateStorePaths(dir) {
  if (!stateDirectory(dir)) return [];
  const runs = join(dir, "runs");
  const existingRuns = stateDirectory(runs);
  validateStateFile(join(dir, "index.json"));
  if (!existingRuns) return [];
  let names;
  try {
    names = readdirSync(runs);
  } catch {
    throw unsafeStatePath(runs);
  }
  const files = [];
  for (const name2 of names) {
    if (!name2.endsWith(".json")) continue;
    const file = join(runs, name2);
    if (validateStateFile(file)) files.push(file);
  }
  return files;
}
function validateFactoryPaths(stateRoot, dir, folder, file) {
  if (stateRoot !== void 0) {
    const rel = relative(stateRoot, dir);
    if (!rel || rel === ".." || rel.includes(sep) || isAbsolute(rel)) throw unsafeStatePath(dir);
    const rootStat = stateDirectory(stateRoot);
    if (rootStat) {
      const uid = process.getuid?.();
      if (uid !== void 0 && (rootStat.uid !== uid || (rootStat.mode & 63) !== 0)) throw unsafeStatePath(stateRoot);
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
  if (file === void 0) return true;
  if (!file || file === "." || file === ".." || file.includes("/") || file.includes("\\")) {
    throw unsafeStatePath(join(folderPath, file));
  }
  return validateStateFile(join(folderPath, file));
}
function workItemFile(dir, id) {
  if (!isWorkItemId(id)) throw new Error(`Invalid work item id: ${id}`);
  return join(dir, "items", `${id}.json`);
}
function eventMonthFile(dir, month) {
  if (!isEventMonth(month)) throw new Error(`Invalid event month: ${month}`);
  return join(dir, "events", `${month}.jsonl`);
}
function workLockDir(dir) {
  return join(dir, "work.lock");
}
function workLockOwnerFile(dir) {
  return join(dir, "work.lock", "owner.json");
}
function currentFile(home2 = homedir()) {
  return join(home2, STATE_FOLDER, "current.json");
}
var ENV = {
  socket: "AGENT_TEAM_SOCKET",
  bin: "AGENT_TEAM_BIN",
  node: "AGENT_TEAM_NODE"
};

// src/worker/adopt-state.ts
function holdsState(dir) {
  if (lstatSync2(join2(dir, "index.json"), { throwIfNoEntry: false })) return true;
  try {
    return readdirSync2(join2(dir, "runs")).some((name2) => name2.endsWith(".json"));
  } catch {
    return false;
  }
}
function keep(source) {
  const stat = lstatSync2(source, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink()) return false;
  const name2 = basename(source);
  return !name2.endsWith(".tmp") && !name2.endsWith(".lock") && name2 !== "index.json";
}
function mergedIndex(dirs) {
  let merged = null;
  for (const dir of dirs) {
    let index;
    try {
      index = JSON.parse(readFileSync2(join2(dir, "index.json"), "utf8"));
    } catch {
      continue;
    }
    if (!index || typeof index !== "object" || Array.isArray(index)) continue;
    merged ??= {};
    for (const [key2, map] of Object.entries(index)) {
      if (!map || typeof map !== "object" || Array.isArray(map)) {
        if (!(key2 in merged)) merged[key2] = map;
        continue;
      }
      const into = merged[key2] ??= {};
      for (const [id, entry] of Object.entries(map)) if (!(id in into)) into[id] = entry;
    }
  }
  return merged;
}
var reason = (error2) => error2 instanceof Error ? error2.message : String(error2);
function adoptLegacyState(namespace, legacy, log) {
  try {
    validateStorePaths(namespace);
  } catch (error2) {
    log(`[conductor] state: not adopting into ${namespace}: ${reason(error2)}`);
    return [];
  }
  if (holdsState(namespace)) return [];
  const sources = legacy.filter((dir) => dir !== namespace && holdsState(dir)).filter((dir) => {
    try {
      validateStorePaths(dir);
      return true;
    } catch (error2) {
      log(`[conductor] state: could not adopt ${dir}: ${reason(error2)}`);
      return false;
    }
  });
  if (!sources.length) return [];
  const staging = `${namespace}.adopting`;
  try {
    rmSync(staging, { recursive: true, force: true });
    mkdirSync(staging, { mode: 448 });
    for (const dir of sources) cpSync(dir, staging, { recursive: true, force: false, errorOnExist: false, filter: keep });
    const index = mergedIndex(sources);
    if (existsSync(namespace)) {
      cpSync(staging, namespace, { recursive: true, force: false, errorOnExist: false, filter: keep });
      if (index) writeFileSync(join2(namespace, "index.json"), `${JSON.stringify(index, null, 2)}
`, { mode: 384, flag: "wx" });
      rmSync(staging, { recursive: true, force: true });
    } else {
      if (index) writeFileSync(join2(staging, "index.json"), `${JSON.stringify(index, null, 2)}
`, { mode: 384 });
      renameSync(staging, namespace);
    }
  } catch (error2) {
    rmSync(staging, { recursive: true, force: true });
    log(`[conductor] state: adopting into ${namespace} failed, will retry next start: ${reason(error2)}`);
    return [];
  }
  log(`[conductor] state: adopted ${sources.join(", ")} into ${namespace}; a version still running keeps writing to its own folder`);
  return sources;
}

// src/worker/adapter.ts
import { execFile, execFileSync } from "node:child_process";
import { existsSync as existsSync2 } from "node:fs";
import { homedir as homedir2, platform } from "node:os";
import { delimiter, dirname, join as join3, posix as posix2, win32 as win322 } from "node:path";

// src/shared/agents.ts
var SURFACES = ["chat", "terminal"];
var CHAT_AGENTS = /* @__PURE__ */ new Set(["claude", "codex", "omp", "grok", "cursor", "kimi", "copilot"]);
var TERMINAL_ONLY = /* @__PURE__ */ new Set(["pi"]);
var SHARED_TOOL_PROCESS_AGENTS = /* @__PURE__ */ new Set(["antigravity", "hermes"]);
var canChat = (agent) => CHAT_AGENTS.has(agent.trim());
var CHAT_OFFERED = /* @__PURE__ */ new Set([...CHAT_AGENTS, "opencode", "dsh"]);
function surfaceOf(runtime) {
  const agent = runtime.agent.trim();
  if (TERMINAL_ONLY.has(agent) || SHARED_TOOL_PROCESS_AGENTS.has(agent)) return "terminal";
  if (runtime.surface === "chat") return "chat";
  if (!canChat(agent)) return "terminal";
  return runtime.surface ?? "chat";
}
var CHAT_HANDLE_PREFIX = "structured-agent-session-";
var isChatHandle = (handle) => !!handle && handle.startsWith(CHAT_HANDLE_PREFIX);
var chatSessionId = (handle) => handle.slice(CHAT_HANDLE_PREFIX.length);
function chatHandleFromPaneKey(paneKey) {
  if (!paneKey || !paneKey.startsWith(CHAT_HANDLE_PREFIX)) return null;
  const at = paneKey.indexOf(":");
  return at < 0 ? paneKey : paneKey.slice(0, at);
}
var CLI_MODEL_FLAGS = {
  pi: { model: "--model", effort: "--thinking" }
};
function cliModelArgs(agent, model, effort) {
  const flags = CLI_MODEL_FLAGS[agent.trim()];
  if (!flags || !model) return null;
  return [flags.model, model, ...effort && flags.effort ? [flags.effort, effort] : []];
}
var FULL_ACCESS_ARGS = {
  claude: "--dangerously-skip-permissions",
  codebuddy: "--dangerously-skip-permissions",
  codex: "--dangerously-bypass-approvals-and-sandbox",
  gemini: "--yolo",
  cursor: "--yolo",
  kimi: "--auto",
  opencode: "--auto",
  antigravity: "--dangerously-skip-permissions",
  zcode: "--mode yolo",
  "qwen-code": "--approval-mode yolo",
  droid: "--auto high",
  grok: "--permission-mode bypassPermissions",
  kiro: "--trust-all-tools",
  hermes: "--yolo",
  copilot: "--yolo"
};
var AUTO_ARGS = {
  claude: "--permission-mode auto",
  codex: "--approve-for-me"
};
var wordsOf = (args) => args.split(/\s+/).filter(Boolean);
var indexOfRun = (words, run, text2) => words.findIndex((_, at) => run.every((word, k) => at + k < words.length && text2(words[at + k]) === word));
var PLAIN = { text: (word) => word, make: (text2) => text2 };
function withFullAccess(agent, words, before, kind = PLAIN) {
  const full = FULL_ACCESS_ARGS[agent.trim()];
  if (!full) return { words: [...words], added: 0 };
  const yolo = wordsOf(full);
  if (indexOfRun(words, yolo, kind.text) >= 0) return { words: [...words], added: 0 };
  let next = [...words];
  let at = before;
  const auto = AUTO_ARGS[agent.trim()] ? wordsOf(AUTO_ARGS[agent.trim()]) : [];
  const autoAt = auto.length ? indexOfRun(next, auto, kind.text) : -1;
  if (autoAt > 0) {
    next.splice(autoAt, auto.length);
    if (autoAt < at) at -= auto.length;
  }
  next = [...next.slice(0, at), ...yolo.map(kind.make), ...next.slice(at)];
  return { words: next, added: next.length - words.length };
}
function parsePiModels(output) {
  const models = [];
  for (const line of output.split("\n")) {
    const columns = line.trim().split(/\s{2,}/);
    if (columns.length < 2 || columns[0] === "provider") continue;
    const [provider, model] = columns;
    if (!provider || !model || /\s/.test(provider) || /\s/.test(model)) continue;
    models.push(`${provider}/${model}`);
  }
  return [...new Set(models)];
}
function parseOmpModels(output) {
  let catalog;
  try {
    catalog = JSON.parse(output);
  } catch {
    return null;
  }
  const rows = catalog?.models;
  if (!Array.isArray(rows)) return null;
  const selectors = /* @__PURE__ */ new Set();
  for (const row of rows) {
    const selector = row?.selector;
    if (typeof selector === "string" && selector.trim()) selectors.add(selector.trim());
  }
  return [...selectors];
}
function resolvePiModel(model, known) {
  const wanted = model.trim();
  if (!known.length) return { ok: true, model: wanted };
  const lower = wanted.toLowerCase();
  const exact = known.find((entry) => entry.toLowerCase() === lower);
  if (exact) return { ok: true, model: exact };
  const byId = known.filter((entry) => entry.slice(entry.indexOf("/") + 1).toLowerCase() === lower);
  if (byId.length === 1) return { ok: true, model: byId[0] };
  if (byId.length > 1) return { ok: false, error: "ambiguous", matches: byId };
  if (wanted.includes("/")) return { ok: true, model: wanted };
  const near = known.filter((entry) => entry.toLowerCase().includes(lower)).slice(0, 8);
  return { ok: false, error: "unknown", matches: near };
}

// src/worker/caller.ts
import { AsyncLocalStorage } from "node:async_hooks";
var callers = new AsyncLocalStorage();
function asCaller(caller, work) {
  return caller ? callers.run(caller, work) : work();
}
function currentCaller() {
  return callers.getStore() ?? null;
}
function callerIs(handle) {
  const caller = currentCaller();
  return caller && handle && caller.handle === handle ? caller : null;
}

// src/worker/adapter.ts
var LaunchRefused = class extends Error {
  constructor(reason2, message) {
    super(message);
    this.reason = reason2;
  }
};
function launchRefusal(message) {
  if (/can['’]t open as a chat|cannot open as a chat|no structured session/i.test(message)) return "chat";
  if (/only supports --model and --effort in chat mode/i.test(message)) return "model-chat";
  if (/does not support launch-time model selection/i.test(message)) return "model";
  if (/does not support effort/i.test(message)) return "effort";
  return null;
}
function profileFromParent() {
  if (platform() === "win32") return null;
  try {
    const args = execFileSync("ps", ["-o", "args=", "-p", String(process.ppid)], { encoding: "utf8" });
    const match = args.match(/--user-data-dir=(\S+)/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}
function defaultProfile() {
  if (platform() === "darwin") return join3(homedir2(), "Library", "Application Support", "orca");
  if (platform() === "win32") return join3(process.env.APPDATA ?? join3(homedir2(), "AppData", "Roaming"), "orca");
  return join3(process.env.XDG_CONFIG_HOME ?? join3(homedir2(), ".config"), "orca");
}
function cliBeside(execPath, os = platform()) {
  const name2 = orcaCliName(os);
  if (os === "win32") {
    const cli = join3(dirname(execPath), "resources", "bin", name2);
    return existsSync2(cli) ? cli : null;
  }
  const marker = ".app/Contents/";
  const at = execPath.indexOf(marker);
  if (at >= 0) {
    const cli = join3(execPath.slice(0, at + marker.length), "Resources", "bin", name2);
    if (existsSync2(cli)) return cli;
  }
  for (let dir = dirname(execPath), depth = 0; depth < 5; dir = dirname(dir), depth += 1) {
    for (const candidate of [join3(dir, "resources", "bin", name2), join3(dir, "bin", name2)]) if (existsSync2(candidate)) return candidate;
  }
  return null;
}
function cliFromEnv(env = process.env, os = platform()) {
  const name2 = orcaCliName(os);
  for (const candidate of [env.ORCA_CLI_COMMAND, env.ORCA_CLI_BIN_DIR ? join3(env.ORCA_CLI_BIN_DIR, name2) : null]) if (candidate && existsSync2(candidate)) return candidate;
  return null;
}
function cliOnPath(env = process.env, os = platform()) {
  if (os === "win32") return null;
  const name2 = orcaCliName(os);
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join3(dir, name2);
    if (existsSync2(candidate)) return candidate;
  }
  return null;
}
var WINDOWS_ENV = /* @__PURE__ */ new Set(["SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH"]);
function windowsVar(env, name2) {
  const upper = name2.toUpperCase();
  return Object.entries(env).find(([key2, value]) => key2.toUpperCase() === upper && value)?.[1];
}
function cliCommand(cli, args, profile, os = platform(), env = process.env) {
  if (os !== "win32") {
    return { file: "/bin/bash", args: [cli, ...args], options: { env: { HOME: homedir2(), PATH: `${posix2.dirname(cli)}:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: env.TMPDIR ?? "/tmp", ORCA_USER_DATA_PATH: profile }, windowsHide: true } };
  }
  const kept = Object.fromEntries(Object.entries(env).filter(([key2, value]) => value && WINDOWS_ENV.has(key2.toUpperCase())));
  const systemRoot = windowsVar(env, "SystemRoot") ?? "C:\\Windows";
  const path = [win322.dirname(cli), win322.join(systemRoot, "System32"), systemRoot].join(";");
  return { file: cli, args, options: { env: { ...kept, PATH: path, ORCA_USER_DATA_PATH: profile }, windowsHide: true } };
}
function listModelsCommand(agent, os = platform(), env = process.env, line = `${agent} --list-models`) {
  if (os === "win32") return { file: windowsVar(env, "ComSpec") ?? "cmd.exe", args: ["/d", "/s", "/c", line] };
  const shell = env.SHELL && existsSync2(env.SHELL) ? env.SHELL : "/bin/zsh";
  return { file: shell, args: ["-lc", line] };
}
var OrcaAdapter = class _OrcaAdapter {
  constructor(orca2, cliPath) {
    this.orca = orca2;
    this.cli = cliPath ?? cliBeside(process.execPath) ?? cliFromEnv() ?? cliOnPath();
    const fromOrca = process.env.ORCA_USER_DATA_PATH || null;
    this.pinned = !!fromOrca;
    this.profile = fromOrca ?? profileFromParent();
  }
  /** Agents by terminal id, kept from agent.status.changed and agents.list. */
  agents = /* @__PURE__ */ new Map();
  /** Chats by their agent's session id, learned from status events: agents.list names a chat only by session. */
  chatsBySession = /* @__PURE__ */ new Map();
  /** The workspace path a message to a chat is sent from (the team's), set by the collaboration code. */
  chatHome = () => null;
  /** The lead of a chat's team (or the chat itself when it leads), set by the collaboration code. */
  chatLead = () => null;
  /** The `agent-team` command, for agents whose shell has no PATH from the launch hook (chats). */
  teamBin = "agent-team";
  cli;
  profile;
  /** Whether Orca named the profile itself; then nothing an agent reports changes it. */
  pinned;
  /** The profile an agent's shell reported; it wins over a guess, never over the one Orca named. */
  learnProfile(userDataPath) {
    if (!this.pinned && userDataPath && userDataPath !== this.profile) this.profile = userDataPath;
  }
  get cliPath() {
    return this.cli;
  }
  /** The profile folder of the Orca this worker runs in: the one learned or guessed, else the platform default. */
  get profilePath() {
    return this.profile ?? defaultProfile();
  }
  /**
   * Runs `orca <args> --json` as the agent `as` when that agent's command is being handled (from its own shell: Orca
   * knows it as the one acting, and a launch shows in its chat as a handoff), else as the plugin.
   */
  cliAs(as, args, timeoutMs = 6e4) {
    const caller = callerIs(as);
    return caller ? caller.exec(args, timeoutMs) : this.runCli(args, timeoutMs);
  }
  /** Runs `orca <args> --json` against the plugin's Orca; resolves with its `result`. */
  runCli(args, timeoutMs = 6e4) {
    const cli = this.cli;
    if (!cli) return Promise.reject(new Error("The orca CLI was not found: it is neither beside Orca nor named by ORCA_CLI_COMMAND, ORCA_CLI_BIN_DIR or PATH."));
    const run = cliCommand(cli, [...args, "--json"], this.profilePath);
    return new Promise((resolve3, reject) => {
      try {
        execFile(run.file, run.args, { ...run.options, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error2, stdout) => {
          let parsed = null;
          try {
            parsed = JSON.parse(stdout);
          } catch {
          }
          if (parsed?.ok) return resolve3(parsed.result);
          const message = parsed?.error?.message ?? error2?.message ?? (String(stdout).trim() || "orca CLI failed");
          reject(Object.assign(new Error(message), { code: parsed?.error?.code }));
        });
      } catch (error2) {
        const tooLong = commandLineTooLong(error2, platform());
        reject(tooLong ? new Error(tooLong) : error2);
      }
    });
  }
  /**
   * Runs `orca <args>` and resolves with its output when the command succeeds, without expecting JSON: for capability
   * probes such as `orchestration worker-start --help`, which prints help text and exits 0.
   */
  rawCli(args, timeoutMs = 6e4) {
    const cli = this.cli;
    if (!cli) return Promise.reject(new Error("The orca CLI was not found: it is neither beside Orca nor named by ORCA_CLI_COMMAND, ORCA_CLI_BIN_DIR or PATH."));
    const run = cliCommand(cli, args, this.profilePath);
    return new Promise((resolve3, reject) => {
      execFile(run.file, run.args, { ...run.options, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error2, stdout) => error2 ? reject(error2) : resolve3(String(stdout)));
    });
  }
  // ----- Agents and terminals
  /** The terminal or chat a status event is about: chats come with a pane key only. */
  static handleOf(payload) {
    return payload.terminalId ?? chatHandleFromPaneKey(payload.paneKey);
  }
  noteStatus(payload) {
    const handle = _OrcaAdapter.handleOf(payload);
    if (!handle) return;
    if (payload.sessionId && isChatHandle(handle)) this.chatsBySession.set(payload.sessionId, handle);
    const was = this.agents.get(handle);
    this.agents.set(handle, {
      terminalId: handle,
      title: payload.title ?? was?.title ?? null,
      agent: was?.agent ?? null,
      state: payload.state,
      stateStartedAt: payload.mainAgent?.stateStartedAt ?? Date.now(),
      sessionId: payload.sessionId ?? was?.sessionId ?? null,
      workspaceId: payload.workspaceId,
      workspaceListId: payload.workspaceListId ?? was?.workspaceListId,
      at: Date.now()
    });
  }
  /** Marks an agent working: it is running a command, so it is in a turn. */
  noteWorking(terminalId) {
    const was = this.agents.get(terminalId);
    if (was) this.agents.set(terminalId, { ...was, state: "working", at: Date.now() });
  }
  stateOf(terminalId) {
    return this.agents.get(terminalId)?.state ?? null;
  }
  /** Idle: waiting for input. Unknown counts as not idle, so nothing is typed into an agent mid-turn. */
  isIdle(terminalId) {
    const state = this.stateOf(terminalId);
    return state === "done" || state === "waiting";
  }
  /** Agents of a workspace. Before host API 1.10, agents.list knows only the focused workspace. */
  async listAgents(workspaceId) {
    const scoped = workspaceId && (this.orca.api.major > 1 || this.orca.api.minor >= 10);
    try {
      const listed = await this.orca.host.call("agents.list", scoped ? { workspaceId } : {});
      const result = { agents: listed.agents.map((row) => row.terminalId || !row.sessionId || !this.chatsBySession.has(row.sessionId) ? row : { ...row, terminalId: this.chatsBySession.get(row.sessionId) }) };
      if (scoped || !workspaceId) return result.agents;
      const focused = await this.focusedWorkspace().catch(() => null);
      const same = (a, b) => !!a && !!b && (a === b || a.endsWith(`::${b.split("::").pop()}`) || b.endsWith(`::${a.split("::").pop()}`));
      return focused?.workspaceId && same(focused.workspaceId, workspaceId) ? result.agents : [];
    } catch {
      return [];
    }
  }
  /**
   * An agent's state when no status event told it yet (the worker just started, or its workspace isn't focused):
   * idle when its terminal printed nothing for a while, else working. Cached for 10 s; null when the terminal is gone.
   */
  probes = /* @__PURE__ */ new Map();
  async probeState(terminalId) {
    const known = this.agents.get(terminalId);
    if (known) return known.state;
    if (isChatHandle(terminalId)) return null;
    const cached2 = this.probes.get(terminalId);
    if (cached2 && Date.now() - cached2.at < 1e4) return cached2.state;
    let state = null;
    try {
      const result = await this.runCli(["terminal", "show", "--terminal", terminalId], 15e3);
      const quiet = Date.now() - (result.terminal.lastOutputAt ?? 0);
      state = result.terminal.connected === false ? null : quiet > 15e3 ? "done" : "working";
    } catch {
      state = null;
    }
    this.probes.set(terminalId, { at: Date.now(), state });
    return state;
  }
  async listWorkspaces() {
    const result = await this.orca.host.call("workspace.list", {});
    return result.workspaces;
  }
  async focusedWorkspace() {
    return this.orca.host.call("workspace.readContext", {});
  }
  async readTerminal(terminalId, maxLines = 400) {
    if (isChatHandle(terminalId)) return [];
    try {
      const result = await this.orca.host.call("terminal.read", { terminalId, maxLines });
      return result.lines;
    } catch {
      return [];
    }
  }
  /** Chats that refused mail as gone: their tab was closed. */
  goneChats = /* @__PURE__ */ new Set();
  /**
   * Whether a chat is still open: Orca lists the agents of its workspace by session, so a chat whose session no longer
   * shows (and that said nothing for a minute) was closed. Without a way to tell, it counts as open.
   */
  async chatAlive(handle) {
    if (this.goneChats.has(handle)) return false;
    const known = this.agents.get(handle);
    const scoped = this.orca.api.major > 1 || this.orca.api.minor >= 10;
    if (!known?.sessionId || !known.workspaceId || !scoped || Date.now() - known.at < 6e4) return true;
    const rows = await this.listAgents(known.workspaceId);
    return !rows.length || rows.some((row) => row.sessionId === known.sessionId);
  }
  /** Whether the terminal (or chat) still runs; a closed one is gone for good. */
  async terminalAlive(terminalId) {
    if (isChatHandle(terminalId)) return this.chatAlive(terminalId);
    try {
      const result = await this.runCli(["terminal", "show", "--terminal", terminalId], 15e3);
      const { status, connected, writable } = result.terminal;
      if (status === "exited") return false;
      return !(connected === false && writable === false);
    } catch (error2) {
      return !/not.found|unknown|no terminal|exited/i.test(String(error2.message));
    }
  }
  /** Types text into an agent and submits it, when it is idle; returns whether it went in. */
  async sendIfIdle(terminalId, text2) {
    if (!this.isIdle(terminalId)) return false;
    return this.send(terminalId, text2);
  }
  /** Types text into an agent's terminal and submits it, wherever the terminal is; a chat gets it as Orca mail. */
  async send(terminalId, text2) {
    if (isChatHandle(terminalId)) return this.mail(terminalId, text2);
    try {
      const result = await this.runCli(["terminal", "send", "--terminal", terminalId, "--text", text2, "--enter"], 3e4);
      if (result.send.accepted) this.noteWorking(terminalId);
      return result.send.accepted;
    } catch {
      try {
        const result = await this.orca.host.call("terminal.sendText", { terminalId, text: text2, enter: true });
        if (result.accepted) this.noteWorking(terminalId);
        return result.accepted;
      } catch {
        return false;
      }
    }
  }
  /** A launch's CLI call (as the lead when it is the one calling), with Orca's refusals as LaunchRefused. */
  async launchCli(args, timeoutMs, as) {
    try {
      return await this.cliAs(as, args, timeoutMs);
    } catch (error2) {
      const message = error2.message;
      const refused = launchRefusal(message);
      throw refused ? new LaunchRefused(refused, message) : error2;
    }
  }
  noteLaunched(handle, agent, surface) {
    this.agents.set(handle, { terminalId: handle, title: null, agent, state: "working", stateStartedAt: Date.now(), workspaceId: null, at: Date.now() });
    if (surface === "chat") this.goneChats.delete(handle);
  }
  /**
   * Starts an agent in the workspace at `path`, as a chat or in a terminal, with an optional model, effort and first
   * prompt. When Orca refuses the model, the launch is retried where the model works (an agent that takes one only as a
   * chat) or without it, and `note` says which. Throws LaunchRefused when Orca refuses the surface before starting.
   */
  async launch(input) {
    return this.withModelFallback(input, (reduced) => this.launchOnce({ ...input, ...reduced }));
  }
  /** A launch exactly as asked; a model Orca won't pass is LaunchRefused, for `launch` to retry. */
  async launchOnce(input) {
    const surface = input.surface ?? "terminal";
    const args = ["agent", "launch", "--agent", input.agent, "--worktree", `path:${input.path}`, "--surface", surface, "--prompt", input.prompt];
    if (input.model) args.push("--model", input.model);
    if (input.model && input.effort) args.push("--effort", input.effort);
    if (input.focus) args.push("--focus");
    const result = await this.launchCli(args, 12e4, input.as);
    const terminalId = result.outcome?.handle ?? result.agentTerminalHandle;
    if (!terminalId) throw new Error(`Orca did not start ${input.agent}.`);
    const ran = result.outcome?.kind === "structured" || isChatHandle(terminalId) ? "chat" : "terminal";
    this.noteLaunched(terminalId, input.agent, ran);
    return { terminalId, surface: ran };
  }
  /**
   * A launch that keeps the model where Orca can pass it: an agent that takes a model only in its chat is started as a
   * chat (`"chat"`); any other agent Orca won't give a model is started without it (`"model"`), and its own configured
   * model applies; an effort Orca won't pass is dropped alone (`"effort"`). A chat refusal stays a LaunchRefused for the caller, which retries in a terminal.
   */
  async withModelFallback(input, run) {
    const surface = input.surface ?? "terminal";
    try {
      return { ...await run(input), note: null };
    } catch (error2) {
      if (!(error2 instanceof LaunchRefused)) throw error2;
      if (error2.reason === "effort") {
        if (!input.effort) throw error2;
        const retried = await this.withModelFallback({ ...input, effort: void 0 }, run);
        return { ...retried, note: retried.note ?? "effort" };
      }
      if (!input.model) throw error2;
      if (error2.reason === "model-chat" && surface !== "chat" && input.chatPrompt) {
        const inChat = (effort) => run({ ...input, effort, surface: "chat", prompt: input.chatPrompt });
        try {
          try {
            return { ...await inChat(input.effort), note: "chat" };
          } catch (again) {
            if (!(again instanceof LaunchRefused) || again.reason !== "effort" || !input.effort) throw again;
            return { ...await inChat(void 0), note: "chat" };
          }
        } catch (again) {
          if (!(again instanceof LaunchRefused) || again.reason !== "chat") throw again;
        }
        return { ...await run({ ...input, model: void 0, effort: void 0, surface: "terminal" }), note: "model" };
      }
      if (error2.reason === "model" || error2.reason === "model-chat") return { ...await run({ ...input, model: void 0, effort: void 0 }), note: "model" };
      throw error2;
    }
  }
  /** Creates a worktree workspace in a project and starts the lead in it; returns the lead's terminal or chat. */
  async createWorkspace(input) {
    return this.withModelFallback(input, (reduced) => this.createWorkspaceOnce({ ...input, ...reduced }));
  }
  /** A worktree and its lead exactly as asked; a model Orca won't pass is LaunchRefused, for the retry above. */
  async createWorkspaceOnce(input) {
    const args = ["worktree", "create", "--repo", `path:${input.projectPath}`, "--name", input.name, "--agent", input.agent, "--surface", input.surface ?? "terminal", "--prompt", input.prompt, "--activate"];
    if (input.model) args.push("--model", input.model);
    if (input.model && input.effort) args.push("--effort", input.effort);
    if (input.baseBranch) args.push("--base-branch", input.baseBranch);
    const result = await this.launchCli(args, 18e4, input.as);
    const terminalId = result.launch?.outcome?.handle ?? result.agentTerminalHandle;
    if (!terminalId) throw new Error("Orca created the workspace but did not start the lead.");
    const ran = result.launch?.outcome?.kind === "structured" || isChatHandle(terminalId) ? "chat" : "terminal";
    this.noteLaunched(terminalId, input.agent, ran);
    return { terminalId, workspaceId: result.worktree.id, path: result.worktree.path, surface: ran };
  }
  /** Names an agent's tab: a terminal's title, or a chat's name. */
  async rename(handle, title) {
    const args = isChatHandle(handle) ? ["chat", "rename", "--session", chatSessionId(handle), "--name", title] : ["terminal", "rename", "--terminal", handle, "--title", title];
    await this.runCli(args).catch(() => void 0);
  }
  // ----- Mail to chats
  /** The quiet terminal each workspace's mail to chats is sent from, by workspace path. */
  senders = /* @__PURE__ */ new Map();
  /** The terminal mail to chats in the workspace at `path` comes from, made when there is none. */
  async sender(path) {
    const known = this.senders.get(path);
    if (known && await this.terminalAlive(known)) return known;
    const note = [
      "Conductor: this terminal carries team messages to the lead and members that run as chats.",
      "Keep it open while a team works; closing it is safe, it comes back when needed."
    ].join("\n");
    const created = await this.runCli(["terminal", "create", "--worktree", `path:${path}`, "--title", "Conductor", "--command", `printf '%b
' '${note.replace(/'/g, "")}'; exec tail -f /dev/null`], 6e4);
    this.senders.set(path, created.terminal.handle);
    return created.terminal.handle;
  }
  /**
   * Sends text to a chat as Orca mail: an idle chat gets it as its next message, a busy one when its turn ends. Mail
   * needs a terminal as its sender: the workspace's Conductor terminal. A chat that is gone refuses it.
   */
  async mail(handle, text2) {
    const botTyped = async (send) => {
      try {
        await send([]);
      } catch (error2) {
        if (!/takes --type/i.test(error2.message)) throw error2;
        await send(["--type", "question"]);
      }
    };
    const home2 = this.chatHome(handle);
    if (!home2) return false;
    const subject = (text2.replace(/^\[[^\]]*\]\s*/, "").split("\n").find((line) => line.trim()) ?? "Conductor").trim().slice(0, 80) || "Conductor";
    const lead = this.chatLead(handle);
    if (callerIs(lead)) {
      try {
        await botTyped((extra) => this.cliAs(lead, ["orchestration", "send", "--to", `orca_session_id:${chatSessionId(handle)}`, "--subject", subject, "--body", text2, ...extra], 3e4));
        this.noteWorking(handle);
        return true;
      } catch {
      }
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const from = await this.sender(home2);
      try {
        await botTyped((extra) => this.runCli(["orchestration", "send", "--from", from, "--to", `orca_session_id:${chatSessionId(handle)}`, "--subject", subject, "--body", text2, ...extra], 3e4));
        this.noteWorking(handle);
        return true;
      } catch (error2) {
        const code = error2.code ?? "";
        if (/sender|terminal_not_found|no_active/i.test(code) && attempt === 0) {
          this.senders.delete(home2);
          continue;
        }
        if (/session|not_found|closed/i.test(code)) this.goneChats.add(handle);
        else console.error(`[conductor] mail to ${handle} failed (${code || "no code"}): ${error2.message}`);
        return false;
      }
    }
    return false;
  }
  // ----- Models the host's agents can run
  modelLists = /* @__PURE__ */ new Map();
  /**
   * The model selectors an agent lists, run in a login shell so its own PATH applies (cmd on Windows, where npm
   * installs them as `.cmd` shims). OMP 19 prints them as JSON (`omp models --json`); OMP before that, and pi, print the
   * table `--list-models` gave. Cached for 5 minutes; empty when it can't be run.
   */
  async agentModels(agent) {
    const known = this.modelLists.get(agent);
    if (known && Date.now() - known.at < 5 * 6e4) return known.models;
    let models = agent === "omp" ? await this.ompModelSelectors() : null;
    if (models === null) {
      const run = listModelsCommand(agent);
      models = await new Promise((resolve3) => {
        execFile(run.file, run.args, { timeout: 2e4, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error2, stdout) => resolve3(error2 && !stdout ? [] : parsePiModels(String(stdout))));
      });
    }
    this.modelLists.set(agent, { at: Date.now(), models });
    return models;
  }
  /** OMP 19's JSON catalog; null on an OMP that predates it, which uses the same table format as Pi. */
  ompModelSelectors() {
    const run = listModelsCommand("omp", platform(), process.env, "omp models --json");
    return new Promise((resolve3) => {
      execFile(run.file, run.args, { timeout: 2e4, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error2, stdout) => resolve3(error2 ? null : parseOmpModels(String(stdout))));
    });
  }
  installed = null;
  /**
   * The agent CLIs this host has, as `orca agent installed --json` lists them (its `id`s); null when the CLI can't say.
   * Cached for a minute: it is only read for suggestions, never to decide whether a launch works.
   */
  async installedAgents() {
    if (this.installed && Date.now() - this.installed.at < 6e4) return this.installed.agents;
    let agents = null;
    try {
      const result = await this.runCli(["agent", "installed"], 2e4);
      agents = (result.agents ?? []).map((entry) => typeof entry === "string" ? entry : entry.id ?? "").filter(Boolean);
    } catch {
      agents = null;
    }
    this.installed = { at: Date.now(), agents };
    return agents;
  }
  /** pi's models as `provider/id`. */
  piModels() {
    return this.agentModels("pi");
  }
  async focusTerminal(terminalId) {
    await this.orca.host.call("terminal.focus", { terminalId }).catch(() => this.runCli(["terminal", "switch", "--terminal", terminalId]).catch(() => void 0));
  }
  async closeTerminal(terminalId) {
    await this.orca.host.call("terminal.close", { terminalId }).catch(() => this.runCli(["terminal", "close", "--terminal", terminalId]).catch(() => void 0));
  }
  async notify(title, body) {
    await this.orca.host.call("notifications.show", { title, ...body ? { body: body.slice(0, 1e3) } : {} }).catch(() => void 0);
  }
  async openFile(workspaceId, path) {
    await this.orca.host.call("editor.open", { workspaceId, path });
  }
};

// src/worker/api.ts
import { existsSync as existsSync4 } from "node:fs";
import { mkdir as mkdir2, writeFile as writeFile2 } from "node:fs/promises";
import { join as join9 } from "node:path";

// src/shared/collab.ts
var MEMBER_POST_KINDS = ["update", "finding", "question", "answer", "done"];
var TASK_STATES = ["todo", "doing", "done", "dropped"];
var RUN_OUTCOMES = ["done", "partial", "failed", "cancelled"];
var MAX_NUDGES = 3;
var MAX_REMINDERS = 2;
var MAX_DISPATCHES = 6;
var MAX_TEAM_SIZE = 8;
var TO_ALL = "all";
var MAX_ROUNDS = 3;
var DEFAULT_TEAM_ROUNDS = 2;
function excerpt(text2, max) {
  const value = (text2 ?? "").trim();
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}
function newRunId(random = Math.random) {
  return `R${Math.floor(random() * 4294967296).toString(16).padStart(8, "0").toUpperCase()}`;
}
function memberName(member) {
  return member.title.trim().toLowerCase() === member.role.trim().toLowerCase() ? member.title : `${member.title} (${member.role})`;
}
function memberTitle(role, taken = []) {
  const name2 = role.trim();
  const used = new Set(taken.map((title) => title.trim().toLowerCase()));
  if (!used.has(name2.toLowerCase())) return name2;
  let n = 2;
  while (used.has(`${name2} ${n}`.toLowerCase())) n += 1;
  return `${name2} ${n}`;
}
function createRun(input) {
  const rounds = input.mode === "team" ? Math.min(MAX_ROUNDS, Math.max(1, input.rounds ?? DEFAULT_TEAM_ROUNDS)) : 1;
  return {
    version: 1,
    id: input.id,
    leadAgentId: input.leadAgentId,
    workspaceId: input.workspaceId,
    mode: input.mode,
    title: input.title.trim() || input.id,
    reason: input.reason?.trim() ?? "",
    createdAt: input.now,
    updatedAt: input.now,
    status: "active",
    endedAt: null,
    endReason: null,
    outcome: null,
    outcomeBy: null,
    derivedOutcome: null,
    outcomeNote: "",
    round: 1,
    rounds,
    brief: input.brief ?? null,
    ...input.plan ? { plan: input.plan } : {},
    members: [],
    posts: [],
    claims: [],
    tasks: [],
    planApproval: input.mode === "team" && input.planApproval === true,
    leadInboxSeq: 0,
    leadMailNotified: 0,
    leadReadSeq: 0,
    notifiedRound: 0,
    events: [],
    eventSeq: 0,
    batches: []
  };
}
function normalizeRun(run) {
  return {
    ...run,
    itemId: run.itemId ?? null,
    endedAt: run.endedAt ?? null,
    endReason: run.endReason ?? null,
    outcome: run.outcome ?? null,
    outcomeBy: run.outcomeBy ?? null,
    derivedOutcome: run.derivedOutcome ?? null,
    outcomeNote: run.outcomeNote ?? "",
    supersededBy: run.supersededBy ?? null,
    planApproval: run.planApproval ?? false,
    leadInboxSeq: run.leadInboxSeq ?? 0,
    leadMailNotified: run.leadMailNotified ?? run.leadInboxSeq ?? 0,
    events: Array.isArray(run.events) ? run.events : [],
    batches: Array.isArray(run.batches) ? run.batches : [],
    eventSeq: run.eventSeq ?? (Array.isArray(run.events) ? run.events.at(-1)?.seq ?? 0 : 0),
    tasks: (Array.isArray(run.tasks) ? run.tasks : []).map((task) => ({ ...task, plan: task.plan ? { ...task.plan, delivered: task.plan.delivered ?? true } : null, feedback: task.feedback ?? "", returnedBy: task.returnedBy ?? null, returnedHow: task.returnedHow ?? (task.returnedBy ? "stopped" : null), returns: task.returns ?? 0 })),
    members: run.members.map((member) => ({ ...member, dispatches: member.dispatches ?? 0, inboxSeq: member.inboxSeq ?? 0, retired: member.retired ?? false, attentionTold: member.attentionTold ?? "", reminders: member.reminders ?? 0, roundOwed: member.roundOwed ?? 0 }))
  };
}
function deriveOutcome(run) {
  let counted = 0;
  let done = 0;
  let failed = false;
  for (const task of run.tasks) {
    if (task.state === "dropped") {
      failed ||= task.result.startsWith("failed:");
    } else {
      counted += 1;
      if (task.state === "done") done += 1;
    }
  }
  if (done > 0) return done === counted ? "done" : "partial";
  if (failed || run.members.some((member) => member.state === "failed")) return "failed";
  return "cancelled";
}
function endRun(run, { endReason, now: now2, lead }) {
  if (run.status === "closed") return run;
  const derivedOutcome = deriveOutcome(run);
  return {
    ...run,
    status: "closed",
    claims: [],
    updatedAt: now2,
    endedAt: now2,
    endReason,
    derivedOutcome,
    outcome: lead?.outcome ?? derivedOutcome,
    outcomeBy: lead ? "lead" : "plugin",
    outcomeNote: lead?.note ?? ""
  };
}
function memberOf(run, agentId) {
  return run.members.find((member) => member.agentId === agentId);
}
function updateMember(run, agentId, patch, now2) {
  return { ...run, updatedAt: now2, members: run.members.map((member) => member.agentId === agentId ? { ...member, ...patch } : member) };
}
function upsertMember(run, member, now2) {
  const fresh = { ...member, state: "working", result: null, collected: false, doneRound: 0, readSeq: memberOf(run, member.agentId)?.readSeq ?? 0, nudges: 0, dispatchedAt: now2, dispatches: 0, inboxSeq: memberOf(run, member.agentId)?.inboxSeq ?? 0, retired: false, attentionTold: "", reminders: 0, roundOwed: 0 };
  const exists2 = memberOf(run, member.agentId) !== void 0;
  return { ...run, updatedAt: now2, members: exists2 ? run.members.map((entry) => entry.agentId === member.agentId ? fresh : entry) : [...run.members, fresh] };
}
function addPost(run, post, now2) {
  const full = { ...post, text: post.text.trim(), seq: (run.posts.at(-1)?.seq ?? 0) + 1, at: now2, round: run.round };
  let next = { ...run, updatedAt: now2, posts: [...run.posts, full] };
  if (post.kind === "done" && post.author !== "lead") {
    next = updateMember(next, post.agentId, { doneRound: run.round }, now2);
    next = releaseFreeClaims(next, post.agentId);
  }
  return { run: next, post: full };
}
function normalizePath(path) {
  const value = path.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "").replace(/\/+$/, "");
  return value === "." ? "" : value;
}
function pathsOverlap(a, b) {
  const left = normalizePath(a);
  const right = normalizePath(b);
  return left === "" || right === "" || left === right || left.startsWith(`${right}/`) || right.startsWith(`${left}/`);
}
function claimPaths(run, agentId, paths, now2) {
  const member = memberOf(run, agentId);
  if (!member) return { run, conflicts: [] };
  const wanted = [...new Set(paths.map(normalizePath))];
  const holders = new Set(run.members.filter((entry) => entry.state === "working" || entry.state === "attention").map((entry) => entry.agentId));
  const conflicts = wanted.flatMap(
    (path) => run.claims.filter((claim2) => claim2.agentId !== agentId && holders.has(claim2.agentId) && pathsOverlap(claim2.path, path)).map((claim2) => ({ path: path || ".", heldBy: claim2.role, held: claim2.path || "." }))
  );
  if (conflicts.length) return { run, conflicts };
  const own2 = new Set(run.claims.filter((claim2) => claim2.agentId === agentId).map((claim2) => claim2.path));
  const added = wanted.filter((path) => !own2.has(path)).map((path) => ({ role: member.role, agentId, path, at: now2 }));
  return { run: { ...run, updatedAt: now2, claims: [...run.claims, ...added] }, conflicts: [] };
}
function releaseFreeClaims(run, agentId) {
  const held = new Set((run.tasks ?? []).filter((task) => task.owner === agentId && task.state === "doing").flatMap((task) => task.files));
  return { ...run, claims: run.claims.filter((claim2) => claim2.agentId !== agentId || held.has(claim2.path)) };
}
function releaseClaims(run, agentId, paths) {
  const drop = paths ? new Set(paths.map(normalizePath)) : null;
  return { ...run, claims: run.claims.filter((claim2) => claim2.agentId !== agentId || drop !== null && !drop.has(claim2.path)) };
}
var busy = (member) => member.state === "working" || member.state === "attention";
function roundComplete(run) {
  return run.members.length > 0 && !run.members.some(busy);
}
function runFinished(run) {
  return roundComplete(run) && (run.mode === "delegation" || run.round >= run.rounds && !dispatchPlan(run).length && !pendingPlans(run).length && !undeliveredVerdicts(run).length && !owingMembers(run).length);
}
function workingMembers(run) {
  return run.members.filter(busy);
}
function openTasks(run) {
  return run.tasks.filter((task) => task.state === "todo" || task.state === "doing");
}
var waitsForVerdict = (task) => task.plan !== null && (task.plan.status === "pending" || !task.plan.delivered);
function heldTasks(run, agentId) {
  return run.tasks.filter((task) => task.owner === agentId && task.state === "doing" && !waitsForVerdict(task));
}
function owingMembers(run) {
  if (run.mode !== "team" || run.status !== "active") return [];
  return run.members.filter((member) => member.state === "done" && !member.retired && (member.roundOwed === run.round || heldTasks(run, member.agentId).length > 0 && member.reminders < MAX_REMINDERS)).map((member) => member.agentId);
}
function stalledTasks(run) {
  if (run.mode !== "team") return [];
  return run.tasks.filter((task) => task.state === "doing" && !waitsForVerdict(task) && memberOf(run, task.owner ?? "")?.state === "done");
}
function untoldForLead(run) {
  const seen = Math.max(run.leadMailNotified ?? 0, run.leadInboxSeq);
  const mail = leadInbox(run).filter((post) => post.seq > seen).at(-1)?.seq ?? 0;
  const attention = run.members.filter((member) => member.state === "attention" && !member.retired && member.attentionTold !== member.dispatchedAt).map((member) => member.agentId);
  return { mail, attention };
}
function nextStep(run) {
  if (run.status !== "active") return { kind: "none" };
  const untold = untoldForLead(run);
  const tell = untold.mail || untold.attention.length ? { kind: "tell-lead", ...untold } : null;
  if (run.mode === "team") {
    const assignments = dispatchPlan(run);
    if (assignments.length) return { kind: "dispatch", assignments };
    const verdicts = undeliveredVerdicts(run);
    const idleOwners = verdicts.filter((task) => memberOf(run, task.owner)?.state === "done").map((task) => task.id);
    if (idleOwners.length) return { kind: "verdicts", taskIds: idleOwners };
    const plans = pendingPlans(run);
    const unnoticed = plans.filter((task) => !task.plan.notified).map((task) => task.id);
    if (unnoticed.length) return { kind: "plans", taskIds: unnoticed };
    const remind = owingMembers(run);
    if (remind.length) return { kind: "remind", agentIds: remind };
    if (tell) return tell;
    if (plans.length || verdicts.length) return { kind: "none" };
  }
  if (tell) return tell;
  if (!roundComplete(run)) return { kind: "none" };
  if (run.mode === "team" && run.round < run.rounds && run.members.some((member) => member.state === "done") && !openTasks(run).length) return { kind: "next-round", round: run.round + 1 };
  if (run.notifiedRound >= run.round) return { kind: "none" };
  if (!run.members.some((member) => !member.collected)) return { kind: "none" };
  return { kind: "notify-lead" };
}
function startRound(run, now2) {
  return {
    ...run,
    updatedAt: now2,
    round: run.round + 1,
    rounds: Math.max(run.rounds, run.round + 1),
    members: run.members.map((member) => member.state === "failed" || member.retired ? member : { ...member, state: "working", collected: false, nudges: 0, dispatches: 0, reminders: 0, roundOwed: 0, dispatchedAt: now2 })
  };
}
function wakeMembers(run, agentIds, now2) {
  const ids = new Set(agentIds);
  const complete = roundComplete(run);
  const round = complete ? run.round + 1 : run.round;
  return {
    ...run,
    updatedAt: now2,
    round,
    rounds: Math.max(run.rounds, round),
    members: run.members.map((member) => ids.has(member.agentId) && member.state !== "working" ? { ...member, state: "working", collected: false, nudges: complete ? 0 : member.nudges, dispatches: complete ? 0 : member.dispatches, reminders: 0, dispatchedAt: now2 } : member)
  };
}
function startBatch(run, now2) {
  return roundComplete(run) ? { ...run, updatedAt: now2, round: run.round + 1, rounds: run.round + 1 } : run;
}
function addBatch(run, batch, now2) {
  const fresh = { round: run.round, title: batch.title.trim(), reason: batch.reason.trim(), at: now2, taskIds: [], warnings: [...batch.warnings], followUp: batch.followUp, summary: "", summaryAt: null };
  return { ...run, updatedAt: now2, batches: [...run.batches.filter((entry) => entry.round !== run.round), fresh] };
}
function attachPacket(run, taskId) {
  return { ...run, batches: run.batches.map((batch) => batch.round === run.round && !batch.taskIds.includes(taskId) ? { ...batch, taskIds: [...batch.taskIds, taskId] } : batch) };
}
function batchToSummarize(run) {
  const batch = run.batches.at(-1);
  if (run.mode !== "delegation" || !batch || batch.summaryAt || !batch.taskIds.length) return void 0;
  const owners = new Set(batch.taskIds.map((id) => taskOf(run, id)?.owner).filter((owner) => !!owner));
  const members2 = run.members.filter((member) => owners.has(member.agentId));
  return members2.length && members2.every((member) => !busy(member) && member.collected) ? batch : void 0;
}
function summarizeBatch(run, text2, now2) {
  const batch = batchToSummarize(run);
  if (!batch) return run;
  return { ...run, updatedAt: now2, batches: run.batches.map((entry) => entry === batch ? { ...entry, summary: excerpt(text2, 8e3), summaryAt: now2 } : entry) };
}
function markCollected(run, now2, readSeq) {
  return { ...run, updatedAt: now2, leadReadSeq: Math.max(run.leadReadSeq, readSeq ?? run.posts.at(-1)?.seq ?? 0), members: run.members.map((member) => busy(member) ? member : { ...member, collected: true }) };
}
function finishMember(run, agentId, outcome, lastMessage2, now2) {
  const member = memberOf(run, agentId);
  if (!member) return run;
  const result = excerpt(lastMessage2, 4e3) || null;
  if (run.mode === "team" && outcome === "completed" && !member.retired && (member.roundOwed === run.round || heldTasks(run, agentId).length > 0)) {
    return updateMember(run, agentId, { state: "done", result, collected: false }, now2);
  }
  let next = updateMember(run, agentId, { state: outcome === "failed" ? "failed" : "done", result, collected: false, roundOwed: 0 }, now2);
  if (run.mode === "team" && member.doneRound !== run.round) {
    const text2 = outcome === "failed" ? `(stopped with an error) ${excerpt(lastMessage2, 600)}`.trim() : excerpt(lastMessage2, 1500) || "(finished without a final reply)";
    const pending = outcome === "completed" && run.tasks.some((task) => task.state === "todo" && task.role !== null && sameRole(task.role, member.role));
    next = addPost(next, { author: member.role, agentId, kind: pending ? "update" : "done", text: text2, to: [], files: [] }, now2).run;
  }
  if (run.mode === "delegation") {
    const finished = outcome === "completed";
    next = { ...next, tasks: next.tasks.map((task) => task.owner === agentId && task.state === "doing" ? { ...task, state: finished ? "done" : "dropped", result: finished ? excerpt(lastMessage2, 4e3) : `${outcome}: ${excerpt(lastMessage2, 600)}`, updatedAt: now2 } : task) };
    return releaseClaims(next, agentId);
  }
  const held = heldTasks(next, agentId);
  if (held.length) {
    next = { ...next, tasks: next.tasks.map((task) => held.includes(task) ? { ...task, state: "todo", owner: null, ownerTitle: null, plan: null, returnedBy: agentId, returnedHow: "stopped", updatedAt: now2 } : task) };
    const ids = held.map((task) => task.id).join(", ");
    next = addPost(next, { author: "lead", agentId: run.leadAgentId, kind: "note", text: `${member.title} ended its turn without finishing ${ids}; back on the board.`, to: [], files: [] }, now2).run;
  }
  const kept = new Set(next.tasks.filter((task) => task.owner === agentId && task.state === "doing").flatMap((task) => task.files));
  return { ...next, claims: next.claims.filter((claim2) => claim2.agentId !== agentId || kept.has(claim2.path)) };
}
var sameRole = (a, b) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
function taskOf(run, id) {
  return run.tasks.find((task) => task.id.toLowerCase() === id.trim().toLowerCase());
}
function waitingOn(run, task) {
  return task.deps.filter((dep) => {
    const state = taskOf(run, dep)?.state;
    return state !== "done" && state !== "dropped";
  });
}
function taskReady(run, task) {
  return task.state === "todo" && waitingOn(run, task).length === 0;
}
function mayTake(member, task) {
  return task.role === null || sameRole(task.role, member.role);
}
function addTasks(run, tasks, createdBy, now2) {
  const errors = [];
  const added = [];
  let number3 = run.tasks.reduce((max, task) => Math.max(max, Number(task.id.slice(1)) || 0), 0);
  tasks.forEach((input, index) => {
    const deps = [];
    for (const ref of input.after ?? []) {
      const trimmed = String(ref).trim();
      const position = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
      const byPosition = Number.isInteger(position) && position >= 1 && position <= index ? added[position - 1] : void 0;
      const known = { ...run, tasks: [...run.tasks, ...added] };
      const target = byPosition ?? taskOf(known, Number.isInteger(position) ? `T${position}` : trimmed);
      if (!target) errors.push(`task ${index + 1} ("${input.title}"): "${trimmed}" is not an earlier task (use a task id such as T2, or the position of an earlier task in this list, counted from 1)`);
      else if (!deps.includes(target.id)) deps.push(target.id);
    }
    number3 += 1;
    added.push({
      id: `T${number3}`,
      title: input.title.trim(),
      detail: (input.detail ?? "").trim(),
      role: input.role?.trim() ? input.role.trim() : null,
      deps,
      files: [...new Set((input.files ?? []).map(normalizePath))],
      state: "todo",
      owner: null,
      ownerTitle: null,
      result: "",
      plan: null,
      feedback: "",
      returnedBy: null,
      returnedHow: null,
      returns: 0,
      createdBy,
      updatedAt: now2
    });
  });
  if (errors.length) return { run, added: [], errors };
  return { run: { ...run, updatedAt: now2, tasks: [...run.tasks, ...added] }, added, errors };
}
function claimTask(run, agentId, id, now2) {
  const member = memberOf(run, agentId);
  if (!member) return { run, error: "You are not a member of this run." };
  if (member.retired) return { run, error: "You were replaced in this run; take no more tasks." };
  const ready = run.tasks.filter((task2) => taskReady(run, task2) && mayTake(member, task2));
  const task = id ? taskOf(run, id) : ready.find((entry) => entry.role !== null) ?? ready[0];
  if (!task) return { run, error: id ? `There is no task ${id}.` : "No open task is ready for you." };
  if (task.state === "doing") return { run, error: `${task.id} is already taken by ${task.ownerTitle ?? "another member"}.` };
  if (task.state !== "todo") return { run, error: `${task.id} is ${task.state}.` };
  if (!mayTake(member, task)) return { run, error: `${task.id} is for the ${task.role} role.` };
  const waiting = waitingOn(run, task);
  if (waiting.length) return { run, error: `${task.id} waits for ${waiting.join(", ")}.` };
  let next = run;
  if (task.files.length) {
    const result = claimPaths(next, agentId, task.files, now2);
    if (result.conflicts.length) return { run, error: `${task.id}'s files are held: ${result.conflicts.map((conflict) => `${conflict.path} by ${conflict.heldBy}`).join("; ")}. Take another task or ask them on the board.` };
    next = result.run;
  }
  const taken = { ...task, state: "doing", owner: agentId, ownerTitle: member.title, plan: null, returnedBy: null, returnedHow: null, updatedAt: now2 };
  return { run: { ...next, updatedAt: now2, tasks: next.tasks.map((entry) => entry.id === task.id ? taken : entry) }, task: taken };
}
function completeTask(run, agentId, id, result, now2) {
  const task = taskOf(run, id);
  if (!task) return { run, error: `There is no task ${id}.` };
  if (task.owner !== agentId || task.state !== "doing") return { run, error: `${task.id} is not yours to finish (${task.state}${task.ownerTitle ? `, ${task.ownerTitle}` : ""}). Claim it first.` };
  if (run.planApproval && task.plan?.status !== "approved") return { run, error: `${task.id} needs an approved plan first: submit it (action "plan") and end your turn; the lead approves or sends it back.` };
  if (!result.trim()) return { run, error: "Say what you changed and how you checked it in the result." };
  const done = { ...task, state: "done", result: result.trim(), updatedAt: now2 };
  const next = task.files.length ? releaseClaims(run, agentId, task.files) : run;
  return { run: { ...next, updatedAt: now2, tasks: next.tasks.map((entry) => entry.id === task.id ? done : entry) }, task: done };
}
function releaseTask(run, agentId, id, now2) {
  const task = taskOf(run, id);
  if (!task || task.owner !== agentId || task.state !== "doing") return { run, error: `${id} is not a task you are working on.` };
  const next = task.files.length ? releaseClaims(run, agentId, task.files) : run;
  const ready = waitingOn(run, task).length === 0;
  const marks = ready ? { returnedBy: agentId, returnedHow: "self", returns: (task.returns ?? 0) + 1 } : { returnedBy: null, returnedHow: null };
  return { run: { ...next, updatedAt: now2, tasks: next.tasks.map((entry) => entry.id === task.id ? { ...entry, state: "todo", owner: null, ownerTitle: null, plan: null, ...marks, updatedAt: now2 } : entry) } };
}
function updateTasks(run, changes, now2) {
  const errors = [];
  let next = run;
  for (const change of changes) {
    const task = taskOf(next, change.id);
    if (!task) {
      errors.push(`There is no task ${change.id}.`);
      continue;
    }
    let deps = task.deps;
    if (change.after) {
      const position = next.tasks.indexOf(task);
      const earlier = new Set(next.tasks.slice(0, position).map((entry) => entry.id.toLowerCase()));
      const refs2 = change.after.map((dep) => {
        const value = String(dep).trim();
        return /^\d+$/.test(value) ? `T${Number(value)}` : value;
      });
      const bad = refs2.filter((dep) => !earlier.has(dep.toLowerCase()));
      if (bad.length) {
        errors.push(`${task.id} can only wait for earlier tasks, not ${bad.join(", ")}.`);
        continue;
      }
      deps = refs2.map((dep) => taskOf(next, dep).id);
    }
    const reassigned = change.role !== void 0 && !sameRole(change.role, task.role);
    const reopen = change.state === "todo" || reassigned && task.state === "doing";
    const owner = reopen || change.state === "dropped" ? null : task.owner;
    if (task.owner && owner === null && task.files.length) next = releaseClaims(next, task.owner, task.files);
    const updated = {
      ...task,
      title: change.title?.trim() || task.title,
      detail: change.detail !== void 0 ? change.detail.trim() : task.detail,
      role: change.role !== void 0 ? change.role?.trim() ? change.role.trim() : null : task.role,
      deps,
      state: change.state ?? (reopen ? "todo" : task.state),
      owner,
      ownerTitle: owner ? task.ownerTitle : null,
      plan: owner ? task.plan : null,
      feedback: change.feedback !== void 0 ? change.feedback.trim() : task.feedback,
      // Taken off a member that was doing it: not handed straight back to that member (another one of the role, or the
      // lead's next say). Reassigned to another role: anyone of it.
      // A todo task the lead sets to todo again, or reassigns, is handed back for good: that clears the hold.
      returnedBy: reopen && task.state === "doing" && task.owner && !reassigned ? task.owner : reopen || reassigned ? null : task.returnedBy,
      returnedHow: reopen && task.state === "doing" && task.owner && !reassigned ? "lead" : reopen || reassigned ? null : task.returnedHow ?? null,
      returns: reopen || reassigned ? 0 : task.returns ?? 0,
      updatedAt: now2
    };
    next = { ...next, updatedAt: now2, tasks: next.tasks.map((entry) => entry.id === task.id ? updated : entry) };
  }
  return { run: next, errors };
}
function dispatchPlan(run) {
  if (run.status !== "active" || run.mode !== "team") return [];
  const reopen = roundComplete(run) && run.notifiedRound >= run.round;
  const holding = new Set(run.tasks.filter((task) => task.state === "doing" && task.owner).map((task) => task.owner));
  const idle = run.members.filter((member) => member.state === "done" && !member.retired && !holding.has(member.agentId) && (reopen || member.dispatches < MAX_DISPATCHES));
  const used = /* @__PURE__ */ new Set();
  const assignments = [];
  for (const task of run.tasks) {
    if (!taskReady(run, task)) continue;
    const another = run.members.some((entry) => entry.agentId !== task.returnedBy && !entry.retired && entry.state !== "failed" && (task.role === null || sameRole(task.role, entry.role)));
    const mayRetry = !another && task.returnedHow === "self" && (task.returns ?? 0) <= 1;
    const fits = (member2) => !used.has(member2.agentId) && (member2.agentId !== task.returnedBy || mayRetry) && (task.files.length === 0 || claimPaths(run, member2.agentId, task.files, run.updatedAt).conflicts.length === 0);
    const member = idle.find((entry) => fits(entry) && task.role !== null && sameRole(task.role, entry.role)) ?? (task.role === null ? idle.find(fits) : void 0);
    if (!member) continue;
    used.add(member.agentId);
    assignments.push({ taskId: task.id, agentId: member.agentId });
  }
  return assignments;
}
function assignTasks(run, assignments, now2) {
  const reopen = roundComplete(run) && run.notifiedRound >= run.round;
  let next = reopen ? { ...run, round: run.round + 1, rounds: Math.max(run.rounds, run.round + 1) } : run;
  for (const { taskId, agentId } of assignments) {
    const member = memberOf(next, agentId);
    const task = taskOf(next, taskId);
    if (!member || !task || !taskReady(next, task) || member.state === "working") continue;
    const taken = claimTask(next, agentId, task.id, now2);
    if (!taken.task) continue;
    next = updateMember(taken.run, agentId, { state: "working", collected: false, dispatchedAt: now2, dispatches: (reopen ? 0 : member.dispatches) + 1, reminders: 0 }, now2);
  }
  return { ...next, updatedAt: now2 };
}
function rejectTask(run, id, feedback, now2) {
  const task = taskOf(run, id);
  if (!task) return { run, error: `There is no task ${id}.` };
  if (task.state !== "done") return { run, error: `${task.id} is ${task.state}; only a done task can be sent back.` };
  if (!feedback.trim()) return { run, error: "Say what is wrong, so the next owner can fix it." };
  const reopened = { ...task, state: "todo", owner: null, ownerTitle: null, plan: null, returnedBy: null, returnedHow: null, returns: 0, feedback: feedback.trim(), result: `previous attempt: ${excerpt(task.result, 300)}`, updatedAt: now2 };
  return { run: { ...run, updatedAt: now2, tasks: run.tasks.map((entry) => entry.id === task.id ? reopened : entry) }, task: reopened };
}
function submitPlan(run, agentId, id, text2, now2) {
  if (!run.planApproval) return { run, error: "This run doesn't need plan approval; go ahead with the task." };
  const task = taskOf(run, id);
  if (!task || task.owner !== agentId || task.state !== "doing") return { run, error: `${id} is not a task you are working on. Claim it first.` };
  if (!text2.trim()) return { run, error: "The plan is empty." };
  const planned = { ...task, plan: { text: text2.trim(), status: "pending", feedback: "", notified: false, delivered: false }, updatedAt: now2 };
  return { run: { ...run, updatedAt: now2, tasks: run.tasks.map((entry) => entry.id === task.id ? planned : entry) }, task: planned };
}
function markPlansNotified(run, taskIds, notified, now2) {
  const ids = new Set(taskIds);
  return { ...run, updatedAt: now2, tasks: run.tasks.map((task) => ids.has(task.id) && task.plan ? { ...task, plan: { ...task.plan, notified } } : task) };
}
function reviewPlan(run, id, approve, feedback, now2) {
  const task = taskOf(run, id);
  if (!task?.plan || task.plan.status !== "pending" || task.state !== "doing") return { run, error: `${id} has no plan waiting for approval.` };
  if (!approve && !feedback.trim()) return { run, error: "Say what to change when you send a plan back." };
  const reviewed = { ...task, plan: { ...task.plan, status: approve ? "approved" : "rejected", feedback: feedback.trim(), delivered: false }, updatedAt: now2 };
  return { run: { ...run, updatedAt: now2, tasks: run.tasks.map((entry) => entry.id === task.id ? reviewed : entry) }, task: reviewed };
}
function pendingPlans(run) {
  return run.tasks.filter((task) => task.state === "doing" && task.plan?.status === "pending");
}
function addressedTo(post, member) {
  return post.to.some((to) => sameRole(to, member.role) || sameRole(to, member.title) || sameRole(to, TO_ALL));
}
function inboxOf(run, agentId) {
  const member = memberOf(run, agentId);
  if (!member) return [];
  return run.posts.filter((post) => post.seq > member.inboxSeq && post.agentId !== agentId && addressedTo(post, member));
}
function leadInbox(run) {
  return run.posts.filter((post) => post.seq > run.leadInboxSeq && post.author !== "lead" && post.to.some((to) => sameRole(to, "lead")));
}
function inboxText(posts) {
  if (!posts.length) return "";
  return [WORDS.en.inbox(posts.length), ...posts.map((post) => postLine(post))].join("\n");
}
function markInbox(run, agentId, seq, now2) {
  if (agentId === "lead") return { ...run, updatedAt: now2, leadInboxSeq: Math.max(run.leadInboxSeq, seq) };
  return updateMember(run, agentId, { inboxSeq: Math.max(memberOf(run, agentId)?.inboxSeq ?? 0, seq) }, now2);
}
function unstaffedRoles(run) {
  if (run.status !== "active" || run.mode !== "team") return [];
  const staffed = (role) => run.members.some((member) => !member.retired && member.state !== "failed" && sameRole(member.role, role));
  const roles = [];
  for (const task of run.tasks) {
    if (task.role && taskReady(run, task) && !staffed(task.role) && !roles.some((role) => sameRole(role, task.role))) roles.push(task.role);
  }
  return roles;
}
function retireRole(run, role, now2) {
  const leaving = run.members.filter((member) => sameRole(member.role, role) && !member.retired).map((member) => member.agentId);
  if (!leaving.length) return run;
  return {
    ...run,
    updatedAt: now2,
    members: run.members.map((member) => leaving.includes(member.agentId) ? { ...member, retired: true } : member),
    tasks: run.tasks.map((task) => task.owner && leaving.includes(task.owner) && task.state === "doing" ? { ...task, state: "todo", owner: null, ownerTitle: null, plan: null, returnedBy: null, updatedAt: now2 } : task),
    claims: run.claims.filter((claim2) => !leaving.includes(claim2.agentId))
  };
}
function undeliveredVerdicts(run) {
  return run.tasks.filter((task) => task.state === "doing" && task.owner !== null && task.plan !== null && task.plan.status !== "pending" && !task.plan.delivered);
}
function markVerdictsDelivered(run, taskIds, delivered, now2) {
  const ids = new Set(taskIds);
  return { ...run, updatedAt: now2, tasks: run.tasks.map((task) => ids.has(task.id) && task.plan ? { ...task, plan: { ...task.plan, delivered } } : task) };
}
function touchMember(run, agentId, now2) {
  const member = memberOf(run, agentId);
  if (!member || member.retired || member.state !== "done") return run;
  return updateMember(run, agentId, { state: "working", collected: false, dispatchedAt: new Date(Date.parse(now2) - 5e3).toISOString() }, now2);
}
var WORDS = {
  en: {
    taskState: { todo: "todo", doing: "doing", done: "done", dropped: "dropped" },
    waitsFor: "waits for",
    anyone: "anyone",
    result: "result",
    plan: "plan",
    planStatus: { pending: "pending", approved: "approved", rejected: "rejected" },
    lead: "lead",
    sentBack: "sent back",
    files: "files",
    noTasks: "No tasks on the board.",
    tasks: "Tasks",
    round: "round",
    empty: "The board is empty.",
    noNew: (seq) => `No new posts since #${seq}.`,
    more: (seq) => `… more posts after #${seq}; read again with since ${seq}.`,
    inbox: (count) => `📬 ${count} new message${count === 1 ? "" : "s"} for you:`,
    requirements: "Requirements",
    acceptance: "Acceptance criteria",
    constraints: "Constraints",
    outOfScope: "Out of scope",
    memberState: { working: "working", done: "finished", attention: "needs attention", failed: "failed" },
    runState: { closed: "closed", finished: "finished", progress: "in progress" },
    run: (id, mode, pattern, title) => `Run ${id} (${mode} mode, ${pattern}) "${title}"`,
    roundOf: (round, rounds) => `round ${round} of ${rounds}`,
    batch: (round) => `batch ${round}`,
    task: "task",
    claims: "Claims",
    noMembers: "no members yet",
    board: (count, unread) => `Board: ${count} posts, ${unread} unread.`,
    mode: { team: "team", delegation: "delegation" },
    colon: ": ",
    comma: ", ",
    paren: (text2) => ` (${text2})`,
    shortened: (readOne) => `(Results and plans are shortened here. Read one task in full: ${readOne}.)`,
    detail: { role: "Role", owner: "Owner", after: "After", addedBy: "Added by", updated: "Updated", detail: "Detail", result: "Result", plan: "Plan", leadSaid: "The lead", sentBack: "Sent back", waiting: "waiting for" }
  }
};
var LINE_CUT = 200;
var FEEDBACK_CUT = 160;
function lineShortens(task) {
  const long = (text2, max) => (text2 ?? "").trim().length > max;
  return long(task.result, LINE_CUT) || long(task.plan?.text, LINE_CUT) || long(task.plan?.feedback, FEEDBACK_CUT) || long(task.feedback, LINE_CUT);
}
function taskLine(run, task) {
  const w = WORDS.en;
  const waiting = task.state === "todo" ? waitingOn(run, task) : [];
  const state = waiting.length ? `${w.taskState.todo}${w.comma}${w.waitsFor} ${waiting.join(", ")}` : w.taskState[task.state];
  const who = task.ownerTitle ? ` — ${task.ownerTitle}` : "";
  const result = task.result && (task.state === "done" || task.state === "todo") ? `
    ${w.result}${w.colon}${excerpt(task.result, LINE_CUT)}` : "";
  const plan = task.plan ? `
    ${w.plan}${w.paren(w.planStatus[task.plan.status]).trimStart()}${w.colon}${excerpt(task.plan.text, LINE_CUT)}${task.plan.feedback ? ` · ${w.lead}${w.colon}${excerpt(task.plan.feedback, FEEDBACK_CUT)}` : ""}` : "";
  const feedback = task.feedback && task.state !== "done" ? `
    ${w.sentBack}${w.colon}${excerpt(task.feedback, LINE_CUT)}` : "";
  return `- ${task.id} [${state}] (${task.role ?? w.anyone}) ${task.title}${who}${task.files.length ? ` · ${w.files}${w.colon}${task.files.join(", ")}` : ""}${result}${plan}${feedback}`;
}
function taskBoardText(run, readOne) {
  const w = WORDS.en;
  if (!run.tasks.length) return w.noTasks;
  const counts = TASK_STATES.map((state) => `${run.tasks.filter((task) => task.state === state).length} ${w.taskState[state]}`).join(w.comma);
  const note = readOne && run.tasks.some(lineShortens) ? [w.shortened(readOne)] : [];
  return [`${w.tasks}${w.paren(counts)}${w.colon.trimEnd()}`, ...run.tasks.map((task) => taskLine(run, task)), ...note].join("\n");
}
function taskDetail(run, task) {
  const w = WORDS.en;
  const d = w.detail;
  const waiting = task.state === "todo" ? waitingOn(run, task) : [];
  const facts = [
    `${d.role}${w.colon}${task.role ?? w.anyone}`,
    task.ownerTitle ? `${d.owner}${w.colon}${task.ownerTitle}` : "",
    task.deps.length ? `${d.after}${w.colon}${task.deps.join(", ")}${waiting.length ? w.paren(`${d.waiting} ${waiting.join(", ")}`) : ""}` : "",
    task.files.length ? `${w.files}${w.colon}${task.files.join(", ")}` : "",
    `${d.addedBy}${w.colon}${task.createdBy}`,
    `${d.updated}${w.colon}${task.updatedAt}`
  ].filter(Boolean);
  const block = (label, text2) => (text2 ?? "").trim() ? [`${label}${w.colon.trimEnd()}`, ...(text2 ?? "").trim().split("\n").map((line) => `  ${line}`)] : [];
  const plan = task.plan ? [...block(`${d.plan}${w.paren(w.planStatus[task.plan.status])}`, task.plan.text), ...block(`  ${d.leadSaid}`, task.plan.feedback)] : [];
  return [`${task.id} [${w.taskState[task.state]}] ${task.title}`, facts.join(" · "), ...block(d.detail, task.detail), ...block(d.result, task.result), ...plan, ...block(d.sentBack, task.feedback)].join("\n");
}
function postLine(post) {
  const w = WORDS.en;
  const to = post.to.length ? ` → ${post.to.join(", ")}` : "";
  const files = post.files.length ? `
  ${w.files}${w.colon}${post.files.join(", ")}` : "";
  return `#${post.seq} [round ${post.round}] ${post.author} · ${post.kind}${to}
${post.text.split("\n").map((line) => `  ${line}`).join("\n")}${files}`;
}
function boardPage(run, since, budget) {
  const w = WORDS.en;
  const posts = run.posts.filter((post) => post.seq > since);
  if (!posts.length) return { text: since ? w.noNew(since) : w.empty, lastSeq: since, more: false };
  const lines = [];
  let used = 0;
  let lastSeq = since;
  for (const post of posts) {
    const line = postLine(post);
    if (lines.length && used + line.length + 2 > budget) break;
    lines.push(line);
    used += line.length + 2;
    lastSeq = post.seq;
  }
  const more = lastSeq < posts.at(-1).seq;
  return { text: lines.join("\n\n") + (more ? `

${w.more(lastSeq)}` : ""), lastSeq, more };
}
function briefText(brief) {
  const w = WORDS.en;
  const list = (title, items) => items.length ? [`${title}:`, ...items.map((item) => `- ${item}`)] : [];
  return [
    `# ${brief.title}`,
    brief.goal,
    ...list(w.requirements, brief.requirements),
    ...list(w.acceptance, brief.acceptance),
    ...list(w.constraints, brief.constraints),
    ...list(w.outOfScope, brief.outOfScope)
  ].join("\n");
}
function runSummary(run, readOne) {
  const w = WORDS.en;
  const state = run.status === "closed" ? w.runState.closed : runFinished(run) ? w.runState.finished : w.runState.progress;
  const head = `${w.run(run.id, w.mode[run.mode], MODE_SPECS[run.mode].pattern, run.title)} · ${state} · ${run.mode === "team" ? w.roundOf(run.round, run.rounds) : w.batch(run.round)}`;
  const members2 = run.members.map((member) => `- ${memberName(member)}: ${w.memberState[member.state]}${member.task ? ` · ${w.task}: ${excerpt(member.task, 120)}` : ""}`);
  const claims = run.claims.length ? [`${w.claims}:`, ...run.claims.map((claim2) => `- ${claim2.role}: ${claim2.path || "."}`)] : [];
  return [head, ...members2.length ? members2 : [`- ${w.noMembers}`], ...claims, run.tasks.length ? taskBoardText(run, readOne) : "", run.mode === "team" ? w.board(run.posts.length, run.posts.filter((post) => post.seq > run.leadReadSeq).length) : ""].filter(Boolean).join("\n");
}
var squash = (text2) => text2.toLowerCase().replace(/\s+/g, " ").replace(/^["'“”「」『』]+|["'“”「」『』]+$/g, "").trim();
function confirmsBrief(conversation, after, quote) {
  const needle = squash(quote);
  if (!needle) return false;
  const position = typeof after === "number" ? { seq: after } : after;
  const later = (message) => "at" in position ? message.at !== void 0 && Date.parse(message.at) > Date.parse(position.at) : message.seq > position.seq;
  return conversation.some((message) => {
    if (message.role !== "user" || !later(message)) return false;
    const raw = message.text.trimStart();
    if (raw.startsWith(PLUGIN_MESSAGE_PREFIX) || raw.startsWith("[ensemble]") || raw.startsWith(LEGACY_MESSAGE_PREFIX)) return false;
    const text2 = squash(message.text);
    return text2.includes(needle) && needle.length >= Math.min(text2.length, Math.ceil(text2.length * 0.4));
  });
}

// node_modules/zod/v4/core/util.js
var util_exports = {};
__export(util_exports, {
  BIGINT_FORMAT_RANGES: () => BIGINT_FORMAT_RANGES,
  CONSTANT_CATCH: () => CONSTANT_CATCH,
  Class: () => Class,
  NUMBER_FORMAT_RANGES: () => NUMBER_FORMAT_RANGES,
  aborted: () => aborted,
  allowsEval: () => allowsEval,
  assert: () => assert,
  assertEqual: () => assertEqual,
  assertIs: () => assertIs,
  assertNever: () => assertNever,
  assertNotEqual: () => assertNotEqual,
  assignProp: () => assignProp,
  attachSchema: () => attachSchema,
  base64ToUint8Array: () => base64ToUint8Array,
  base64urlToUint8Array: () => base64urlToUint8Array,
  cached: () => cached,
  captureStackTrace: () => captureStackTrace,
  cleanEnum: () => cleanEnum,
  cleanRegex: () => cleanRegex,
  clone: () => clone,
  cloneDef: () => cloneDef,
  codePointLength: () => codePointLength,
  constantCatch: () => constantCatch,
  createTransparentProxy: () => createTransparentProxy,
  defineLazy: () => defineLazy,
  defineLazyInternal: () => defineLazyInternal,
  derived: () => derived,
  esc: () => esc,
  escapeRegex: () => escapeRegex,
  explicitlyAborted: () => explicitlyAborted,
  extend: () => extend,
  finalizeIssue: () => finalizeIssue,
  floatSafeRemainder: () => floatSafeRemainder,
  getElementAtPath: () => getElementAtPath,
  getEnumValues: () => getEnumValues,
  getLengthableOrigin: () => getLengthableOrigin,
  getParsedType: () => getParsedType,
  getSizableOrigin: () => getSizableOrigin,
  hexToUint8Array: () => hexToUint8Array,
  hide: () => hide,
  installLazyProp: () => installLazyProp,
  isObject: () => isObject,
  isPlainObject: () => isPlainObject2,
  issue: () => issue,
  joinValues: () => joinValues,
  jsonStringifyReplacer: () => jsonStringifyReplacer,
  members: () => members,
  merge: () => merge,
  mergeDefs: () => mergeDefs,
  normalizeParams: () => normalizeParams,
  nullish: () => nullish,
  numKeys: () => numKeys,
  objectClone: () => objectClone,
  omit: () => omit,
  optionalKeys: () => optionalKeys,
  own: () => own,
  parsedType: () => parsedType,
  partial: () => partial,
  pick: () => pick,
  prefixIssues: () => prefixIssues,
  primitiveTypes: () => primitiveTypes,
  promiseAllObject: () => promiseAllObject,
  propertyKeyTypes: () => propertyKeyTypes,
  randomString: () => randomString,
  rawShape: () => rawShape,
  required: () => required,
  safeExtend: () => safeExtend,
  shallowClone: () => shallowClone,
  sizeCaps: () => sizeCaps,
  slugify: () => slugify,
  stringifyPrimitive: () => stringifyPrimitive,
  toZod: () => toZod,
  uint8ArrayToBase64: () => uint8ArrayToBase64,
  uint8ArrayToBase64url: () => uint8ArrayToBase64url,
  uint8ArrayToHex: () => uint8ArrayToHex,
  unwrapMessage: () => unwrapMessage
});
function assertEqual(val) {
  return val;
}
function assertNotEqual(val) {
  return val;
}
function toZod() {
  return (schema) => schema;
}
function assertIs(_arg) {
}
function assertNever(_x) {
  throw new Error("Unexpected value in exhaustive check");
}
function assert(_) {
}
function getEnumValues(entries) {
  const numericValues = Object.values(entries).filter((v) => typeof v === "number");
  const values = Object.entries(entries).filter(([k, _]) => numericValues.indexOf(+k) === -1).map(([_, v]) => v);
  return values;
}
function joinValues(array2, separator = "|") {
  return array2.map((val) => stringifyPrimitive(val)).join(separator);
}
function jsonStringifyReplacer(_, value) {
  if (typeof value === "bigint")
    return value.toString();
  return value;
}
var Cached = class {
  constructor(getter) {
    this._getter = getter;
    this._value = void 0;
  }
  get value() {
    const getter = this._getter;
    if (getter !== void 0) {
      this._value = getter();
      this._getter = void 0;
    }
    return this._value;
  }
};
function cached(getter) {
  return new Cached(getter);
}
function nullish(input) {
  return input === null || input === void 0;
}
function cleanRegex(source) {
  const start = source.startsWith("^") ? 1 : 0;
  const end = source.endsWith("$") ? source.length - 1 : source.length;
  return source.slice(start, end);
}
function floatSafeRemainder(val, step) {
  const ratio = val / step;
  const roundedRatio = Math.round(ratio);
  const tolerance = 4 * Number.EPSILON * Math.max(Math.abs(ratio), 1);
  if (Math.abs(ratio - roundedRatio) < tolerance)
    return 0;
  return ratio - roundedRatio;
}
var EVALUATING = /* @__PURE__ */ Symbol("evaluating");
function defineLazy(object2, key2, getter) {
  let value = void 0;
  Object.defineProperty(object2, key2, {
    get() {
      if (value === EVALUATING) {
        return void 0;
      }
      if (value === void 0) {
        value = EVALUATING;
        value = getter();
      }
      return value;
    },
    set(v) {
      Object.defineProperty(object2, key2, {
        value: v
        // configurable: true,
      });
    },
    configurable: true
  });
}
function objectClone(obj) {
  return Object.create(Object.getPrototypeOf(obj), Object.getOwnPropertyDescriptors(obj));
}
function assignProp(target, prop, value) {
  Object.defineProperty(target, prop, {
    value,
    writable: true,
    enumerable: true,
    configurable: true
  });
}
function rawShape(def) {
  const desc = Object.getOwnPropertyDescriptor(def, "shape");
  return desc?.get ? desc.get.raw : desc?.value;
}
function sourceShape(schema) {
  return rawShape(schema._zod.def) ?? schema._zod.def.shape;
}
function deferProp(target, key2, getter) {
  Object.defineProperty(target, key2, {
    get() {
      const value = getter();
      assignProp(this, key2, value);
      return value;
    },
    enumerable: true,
    configurable: true
  });
}
function putProp(target, key2, value) {
  if (key2 in target)
    assignProp(target, key2, value);
  else
    target[key2] = value;
}
function mirrorShape(target, source, keys, wrap) {
  const raw = sourceShape(source);
  for (const key2 of keys) {
    const desc = Object.getOwnPropertyDescriptor(raw, key2);
    if (!desc.enumerable)
      continue;
    if (desc.get) {
      deferProp(target, key2, () => {
        const value = source._zod.def.shape[key2];
        return wrap ? wrap(value, key2) : value;
      });
    } else
      putProp(target, key2, wrap ? wrap(desc.value, key2) : desc.value);
  }
}
function mirrorProps(target, source) {
  for (const key2 of Reflect.ownKeys(source)) {
    const desc = Object.getOwnPropertyDescriptor(source, key2);
    if (!desc.enumerable)
      continue;
    if (desc.get)
      deferProp(target, key2, () => source[key2]);
    else
      putProp(target, key2, desc.value);
  }
}
function mergeDefs(...defs) {
  const mergedDescriptors = {};
  for (const def of defs) {
    const descriptors = Object.getOwnPropertyDescriptors(def);
    Object.assign(mergedDescriptors, descriptors);
  }
  return Object.defineProperties({}, mergedDescriptors);
}
function cloneDef(schema) {
  return mergeDefs(schema._zod.def);
}
function getElementAtPath(obj, path) {
  if (!path)
    return obj;
  return path.reduce((acc, key2) => acc?.[key2], obj);
}
function promiseAllObject(promisesObj) {
  const keys = Object.keys(promisesObj);
  const promises = keys.map((key2) => promisesObj[key2]);
  return Promise.all(promises).then((results) => {
    const resolvedObj = {};
    for (let i = 0; i < keys.length; i++) {
      resolvedObj[keys[i]] = results[i];
    }
    return resolvedObj;
  });
}
function randomString(length = 10) {
  const chars = "abcdefghijklmnopqrstuvwxyz";
  let str = "";
  for (let i = 0; i < length; i++) {
    str += chars[Math.floor(Math.random() * chars.length)];
  }
  return str;
}
function esc(str) {
  return JSON.stringify(str);
}
function slugify(input) {
  return input.toLowerCase().trim().replace(/[^\w\s-]/g, "").replace(/[\s_-]+/g, "-").replace(/^-+|-+$/g, "");
}
var captureStackTrace = "captureStackTrace" in Error ? Error.captureStackTrace : (..._args) => {
};
function isObject(data) {
  return typeof data === "object" && data !== null && !Array.isArray(data);
}
var allowsEval = /* @__PURE__ */ cached(() => {
  if (globalConfig.jitless) {
    return false;
  }
  if (typeof navigator !== "undefined" && navigator?.userAgent?.includes("Cloudflare")) {
    return false;
  }
  try {
    const F = Function;
    new F("");
    return true;
  } catch (_) {
    return false;
  }
});
function isPlainObject2(o) {
  if (isObject(o) === false)
    return false;
  const ctor = o.constructor;
  if (ctor === void 0)
    return true;
  if (typeof ctor !== "function")
    return true;
  const prot = ctor.prototype;
  if (isObject(prot) === false)
    return false;
  if (Object.prototype.hasOwnProperty.call(prot, "isPrototypeOf") === false) {
    return false;
  }
  return true;
}
function shallowClone(o) {
  if (isPlainObject2(o))
    return { ...o };
  if (Array.isArray(o))
    return [...o];
  if (o instanceof Map)
    return new Map(o);
  if (o instanceof Set)
    return new Set(o);
  return o;
}
function numKeys(data) {
  let keyCount = 0;
  for (const key2 in data) {
    if (Object.prototype.hasOwnProperty.call(data, key2)) {
      keyCount++;
    }
  }
  return keyCount;
}
var getParsedType = (data) => {
  const t = typeof data;
  switch (t) {
    case "undefined":
      return "undefined";
    case "string":
      return "string";
    case "number":
      return Number.isNaN(data) ? "nan" : "number";
    case "boolean":
      return "boolean";
    case "function":
      return "function";
    case "bigint":
      return "bigint";
    case "symbol":
      return "symbol";
    case "object":
      if (Array.isArray(data)) {
        return "array";
      }
      if (data === null) {
        return "null";
      }
      if (data.then && typeof data.then === "function" && data.catch && typeof data.catch === "function") {
        return "promise";
      }
      if (typeof Map !== "undefined" && data instanceof Map) {
        return "map";
      }
      if (typeof Set !== "undefined" && data instanceof Set) {
        return "set";
      }
      if (typeof Date !== "undefined" && data instanceof Date) {
        return "date";
      }
      if (typeof File !== "undefined" && data instanceof File) {
        return "file";
      }
      return "object";
    default:
      throw new Error(`Unknown data type: ${t}`);
  }
};
var propertyKeyTypes = /* @__PURE__ */ new Set(["string", "number", "symbol"]);
var primitiveTypes = /* @__PURE__ */ new Set([
  "string",
  "number",
  "bigint",
  "boolean",
  "symbol",
  "undefined"
]);
function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
function clone(inst, def, params) {
  const cl = new inst._zod.constr(def ?? inst._zod.def);
  if (!def || params?.parent)
    cl._zod.parent = inst;
  return cl;
}
function normalizeParams(_params) {
  const params = _params;
  if (!params)
    return {};
  if (typeof params === "string")
    return { error: () => params };
  if (params?.message !== void 0) {
    if (params?.error !== void 0)
      throw new Error("Cannot specify both `message` and `error` params");
    params.error = params.message;
  }
  delete params.message;
  if (typeof params.error === "string")
    return { ...params, error: () => params.error };
  return params;
}
function createTransparentProxy(getter) {
  let target;
  return new Proxy({}, {
    get(_, prop, receiver) {
      target ?? (target = getter());
      return Reflect.get(target, prop, receiver);
    },
    set(_, prop, value, receiver) {
      target ?? (target = getter());
      return Reflect.set(target, prop, value, receiver);
    },
    has(_, prop) {
      target ?? (target = getter());
      return Reflect.has(target, prop);
    },
    deleteProperty(_, prop) {
      target ?? (target = getter());
      return Reflect.deleteProperty(target, prop);
    },
    ownKeys(_) {
      target ?? (target = getter());
      return Reflect.ownKeys(target);
    },
    getOwnPropertyDescriptor(_, prop) {
      target ?? (target = getter());
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
    defineProperty(_, prop, descriptor) {
      target ?? (target = getter());
      return Reflect.defineProperty(target, prop, descriptor);
    }
  });
}
function stringifyPrimitive(value) {
  if (typeof value === "bigint")
    return value.toString() + "n";
  if (typeof value === "string")
    return `"${value}"`;
  return `${value}`;
}
function optionalKeys(shape) {
  return Object.keys(shape).filter((k) => {
    return shape[k]._zod.optin !== void 0 && shape[k]._zod.optout === "optional";
  });
}
var NUMBER_FORMAT_RANGES = /* @__PURE__ */ (() => ({
  safeint: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  int32: [-2147483648, 2147483647],
  uint32: [0, 4294967295],
  float32: [-34028234663852886e22, 34028234663852886e22],
  float64: [-Number.MAX_VALUE, Number.MAX_VALUE]
}))();
var BIGINT_FORMAT_RANGES = {
  int64: [/* @__PURE__ */ BigInt("-9223372036854775808"), /* @__PURE__ */ BigInt("9223372036854775807")],
  uint64: [/* @__PURE__ */ BigInt(0), /* @__PURE__ */ BigInt("18446744073709551615")]
};
function pick(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".pick() cannot be used on object schemas containing refinements");
  }
  const newShape = {};
  mirrorShape(newShape, schema, maskedKeys(schema, mask));
  return clone(schema, mergeDefs(currDef, { shape: newShape, checks: [] }));
}
function maskedKeys(schema, mask) {
  const raw = sourceShape(schema);
  const keys = [];
  for (const key2 of Reflect.ownKeys(mask)) {
    if (!Object.getOwnPropertyDescriptor(raw, key2)?.enumerable) {
      throw new Error(`Unrecognized key: "${String(key2)}"`);
    }
    if (mask[key2])
      keys.push(key2);
  }
  return keys;
}
function omit(schema, mask) {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(".omit() cannot be used on object schemas containing refinements");
  }
  const omitted = new Set(maskedKeys(schema, mask));
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)).filter((key2) => !omitted.has(key2)));
  return clone(schema, mergeDefs(currDef, { shape: newShape, checks: [] }));
}
function extend(schema, shape) {
  if (!isPlainObject2(shape)) {
    throw new Error("Invalid input to extend: expected a plain object");
  }
  const checks = schema._zod.def.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    const existingShape = sourceShape(schema);
    for (const key2 of Reflect.ownKeys(shape)) {
      if (Object.getOwnPropertyDescriptor(existingShape, key2) !== void 0) {
        throw new Error("Cannot overwrite keys on object schemas containing refinements. Use `.safeExtend()` instead.");
      }
    }
  }
  return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function extended(schema, shape) {
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)));
  mirrorProps(newShape, shape);
  return newShape;
}
function safeExtend(schema, shape) {
  if (!isPlainObject2(shape)) {
    throw new Error("Invalid input to safeExtend: expected a plain object");
  }
  return clone(schema, mergeDefs(schema._zod.def, { shape: extended(schema, shape) }));
}
function merge(a, b) {
  if (!b?._zod?.def) {
    throw new Error("Invalid input to merge: expected an object schema. To merge a plain shape, use `.extend()`.");
  }
  if (a._zod.def.checks?.length) {
    throw new Error(".merge() cannot be used on object schemas containing refinements. Use .safeExtend() instead.");
  }
  const newShape = {};
  mirrorShape(newShape, a, Reflect.ownKeys(sourceShape(a)));
  mirrorShape(newShape, b, Reflect.ownKeys(sourceShape(b)));
  const def = mergeDefs(a._zod.def, {
    shape: newShape,
    get catchall() {
      return b._zod.def.catchall;
    },
    checks: b._zod.def.checks ?? []
  });
  return clone(a, def);
}
function partial(Class2, schema, mask, name2 = "partial") {
  const currDef = schema._zod.def;
  const checks = currDef.checks;
  const hasChecks = checks && checks.length > 0;
  if (hasChecks) {
    throw new Error(`.${name2}() cannot be used on object schemas containing refinements`);
  }
  const selected = mask ? new Set(maskedKeys(schema, mask)) : void 0;
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), Class2 && ((value, key2) => selected && !selected.has(key2) ? value : new Class2({ type: "optional", innerType: value })));
  return clone(schema, mergeDefs(schema._zod.def, { shape: newShape, checks: [] }));
}
function required(Class2, schema, mask) {
  const selected = mask ? new Set(maskedKeys(schema, mask)) : void 0;
  const newShape = {};
  mirrorShape(newShape, schema, Reflect.ownKeys(sourceShape(schema)), (value, key2) => (
    // overwrite with non-optional
    selected && !selected.has(key2) ? value : new Class2({ type: "nonoptional", innerType: value })
  ));
  return clone(schema, mergeDefs(schema._zod.def, { shape: newShape }));
}
function aborted(x, startIndex = 0) {
  if (x.aborted === true)
    return true;
  for (let i = startIndex; i < x.issues.length; i++) {
    if (x.issues[i]?.continue !== true) {
      return true;
    }
  }
  return false;
}
function explicitlyAborted(x, startIndex = 0) {
  if (x.aborted === true)
    return true;
  for (let i = startIndex; i < x.issues.length; i++) {
    if (x.issues[i]?.continue === false) {
      return true;
    }
  }
  return false;
}
function prefixIssues(path, issues) {
  return issues.map((iss) => {
    var _a3;
    (_a3 = iss).path ?? (_a3.path = []);
    iss.path.unshift(path);
    return iss;
  });
}
function unwrapMessage(message) {
  return typeof message === "string" ? message : message?.message;
}
function sizeCaps(defChecks) {
  const caps = [];
  for (const ch of defChecks ?? []) {
    const d = ch._zod.def;
    if (!/_(length|size)$|_equals$/.test(d.check))
      break;
    const max = d.maximum ?? d.length ?? d.size;
    if (max >= 0)
      caps.push([max, ch]);
  }
  return caps;
}
function attachSchema(issues, start, inst) {
  var _a3;
  for (let i = start; i < issues.length; i++) {
    (_a3 = issues[i]).schema ?? (_a3.schema = inst);
  }
}
function finalizeIssue(iss, ctx, config2) {
  var _a3;
  const traits = iss.inst?._zod?.traits;
  if (traits?.has("$ZodType")) {
    if (traits.has("$ZodCheck"))
      (_a3 = iss).schema ?? (_a3.schema = iss.inst);
    else
      iss.schema = iss.inst;
  }
  const schemaError = iss.schema !== iss.inst ? iss.schema?._zod.def?.error : void 0;
  const message = iss.message ? iss.message : unwrapMessage(iss.inst?._zod.def?.error?.(iss)) ?? unwrapMessage(schemaError?.(iss)) ?? unwrapMessage(ctx?.error?.(iss)) ?? unwrapMessage(config2.customError?.(iss)) ?? unwrapMessage(config2.localeError?.(iss)) ?? "Invalid input";
  const full = {};
  for (const k of Object.keys(iss)) {
    if (k === "inst" || k === "schema" || k === "continue" || k === "input" || k === "__proto__")
      continue;
    full[k] = iss[k];
  }
  full.path ?? (full.path = []);
  full.message = message;
  if (ctx?.reportInput) {
    full.input = iss.input;
  }
  return full;
}
function getSizableOrigin(input) {
  if (input instanceof Set)
    return "set";
  if (input instanceof Map)
    return "map";
  if (input instanceof File)
    return "file";
  return "unknown";
}
var highSurrogate = /[\uD800-\uDBFF]/;
function codePointLength(str) {
  const units = str.length;
  if (!highSurrogate.test(str))
    return units;
  let count = units;
  for (let i = 0; i < units - 1; i++) {
    if ((str.charCodeAt(i) & 64512) === 55296 && (str.charCodeAt(i + 1) & 64512) === 56320) {
      count--;
      i++;
    }
  }
  return count;
}
function getLengthableOrigin(input) {
  if (Array.isArray(input))
    return "array";
  if (typeof input === "string")
    return "string";
  return "unknown";
}
function parsedType(data) {
  const t = typeof data;
  switch (t) {
    case "number": {
      return Number.isNaN(data) ? "nan" : "number";
    }
    case "object": {
      if (data === null) {
        return "null";
      }
      if (Array.isArray(data)) {
        return "array";
      }
      const obj = data;
      if (obj && Object.getPrototypeOf(obj) !== Object.prototype && "constructor" in obj && obj.constructor) {
        return obj.constructor.name;
      }
    }
  }
  return t;
}
function issue(...args) {
  const [iss, input, inst] = args;
  if (typeof iss === "string") {
    return {
      message: iss,
      code: "custom",
      input,
      inst
    };
  }
  return { ...iss };
}
function cleanEnum(obj) {
  return Object.entries(obj).filter(([k, _]) => {
    return Number.isNaN(Number.parseInt(k, 10));
  }).map((el) => el[1]);
}
function base64ToUint8Array(base642) {
  const binaryString = atob(base642);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}
function uint8ArrayToBase64(bytes) {
  let binaryString = "";
  for (let i = 0; i < bytes.length; i++) {
    binaryString += String.fromCharCode(bytes[i]);
  }
  return btoa(binaryString);
}
function base64urlToUint8Array(base64url2) {
  const base642 = base64url2.replace(/-/g, "+").replace(/_/g, "/");
  const padding = "=".repeat((4 - base642.length % 4) % 4);
  return base64ToUint8Array(base642 + padding);
}
function uint8ArrayToBase64url(bytes) {
  return uint8ArrayToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=/g, "");
}
function hexToUint8Array(hex) {
  const cleanHex = hex.replace(/^0x/, "");
  if (cleanHex.length % 2 !== 0) {
    throw new Error("Invalid hex string length");
  }
  const bytes = new Uint8Array(cleanHex.length / 2);
  for (let i = 0; i < cleanHex.length; i += 2) {
    bytes[i / 2] = Number.parseInt(cleanHex.slice(i, i + 2), 16);
  }
  return bytes;
}
function uint8ArrayToHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}
var Class = class {
  constructor(..._args) {
  }
};
function members(proto, table) {
  for (const key2 in table) {
    const desc = Object.getOwnPropertyDescriptor(table, key2);
    if (desc.get)
      Object.defineProperty(proto, key2, { ...desc, enumerable: false });
    else
      defineBound(proto, key2, desc.value);
  }
}
function own(inst, key2, value, enumerable = true) {
  Object.defineProperty(inst, key2, { configurable: true, writable: true, enumerable, value });
  return value;
}
function hide(inst, key2, value) {
  return own(inst, key2, value, false);
}
// @__NO_SIDE_EFFECTS__
function derived(computes, table) {
  for (const key2 in computes) {
    const compute = computes[key2];
    Object.defineProperty(table, key2, {
      configurable: true,
      enumerable: true,
      get() {
        return own(this, key2, compute(this));
      },
      set(value) {
        own(this, key2, value);
      }
    });
  }
  return table;
}
function defineBound(proto, key2, fn) {
  Object.defineProperty(proto, key2, {
    configurable: true,
    get() {
      return this == null ? fn : own(this, key2, fn.bind(this));
    },
    set(value) {
      own(this, key2, value);
    }
  });
}
function claim(inst, sentinel) {
  const proto = Object.getPrototypeOf(inst);
  return sentinel in proto ? void 0 : proto;
}
var installing;
var broke = false;
var breaker = {
  configurable: true,
  get() {
    broke = true;
    return void 0;
  }
};
function defineLazyInternal(inst, key2, compute) {
  const proto = Object.getPrototypeOf(inst._zod);
  if (key2 in proto && installing !== inst._zod) {
    installing = void 0;
    return;
  }
  installing = inst._zod;
  Object.defineProperty(proto, key2, {
    configurable: true,
    get() {
      Object.defineProperty(this, key2, breaker);
      const outer = broke;
      broke = false;
      try {
        const value = compute(this);
        if (broke)
          delete this[key2];
        else
          Object.defineProperty(this, key2, { configurable: true, writable: true, value });
        broke = broke || outer;
        return value;
      } catch (err) {
        delete this[key2];
        broke = broke || outer;
        throw err;
      }
    },
    set(value) {
      Object.defineProperty(this, key2, { configurable: true, writable: true, value });
    }
  });
}
function installLazyProp(inst, key2, make, enumerable) {
  const proto = claim(inst, key2);
  if (!proto)
    return;
  Object.defineProperty(proto, key2, {
    configurable: true,
    get() {
      const desc = { configurable: true, writable: true, enumerable, value: void 0 };
      Object.defineProperty(this, key2, desc);
      desc.value = make(this);
      Object.defineProperty(this, key2, desc);
      return desc.value;
    },
    set(value) {
      Object.defineProperty(this, key2, { configurable: true, writable: true, enumerable, value });
    }
  });
}
var CONSTANT_CATCH = "~constantCatch";
function constantCatch(value) {
  const fn = () => value;
  fn[CONSTANT_CATCH] = true;
  return fn;
}

// node_modules/zod/v4/core/core.js
var _a;
var _zodDesc = { value: void 0, enumerable: false };
var _E = "captureStackTrace" in Error ? Error : null;
function newError(Definition) {
  const E = _E;
  if (E) {
    const saved = E.stackTraceLimit;
    if (typeof saved === "number") {
      try {
        E.stackTraceLimit = 0;
      } catch {
        _E = null;
        return new Definition();
      }
      try {
        return new Definition();
      } finally {
        E.stackTraceLimit = saved;
      }
    }
  }
  return new Definition();
}
// @__NO_SIDE_EFFECTS__
function $constructor(name2, initializer3, proto, params) {
  const zodProto = {};
  function Internals(def) {
    this.def = def;
    this.constr = _;
    this.traits = /* @__PURE__ */ new Set();
  }
  Internals.prototype = zodProto;
  const protoMembers = proto;
  const initialized = protoMembers && /* @__PURE__ */ new WeakSet();
  function init(inst, def) {
    if (!inst._zod) {
      _zodDesc.value = new Internals(def);
      try {
        Object.defineProperty(inst, "_zod", _zodDesc);
      } finally {
        _zodDesc.value = void 0;
      }
    } else if (inst._zod.traits.has(name2)) {
      return;
    }
    inst._zod.traits.add(name2);
    initializer3(inst, def);
    if (initialized) {
      const own2 = Object.getPrototypeOf(inst);
      const ctorProto = inst._zod.constr.prototype;
      let up = own2;
      while (up && up !== ctorProto)
        up = Object.getPrototypeOf(up);
      const target = up ?? own2;
      if (!initialized.has(target)) {
        initialized.add(target);
        members(target, protoMembers);
      }
    }
    const proto2 = _.prototype;
    for (const k in proto2) {
      if (!Object.prototype.hasOwnProperty.call(proto2, k))
        continue;
      if (!(k in inst)) {
        inst[k] = proto2[k].bind(inst);
      }
    }
  }
  const Parent = params?.Parent ?? Object;
  class Definition extends Parent {
  }
  Object.defineProperty(Definition, "name", { value: name2 });
  function _(def) {
    const inst = params?.Parent ? newError(Definition) : this;
    init(inst, def);
    const deferred = inst._zod.deferred;
    if (deferred) {
      for (const fn of deferred) {
        fn();
      }
      inst._zod.deferred = void 0;
    }
    const pp = globalThis.__zod_globalConfig?.postProcessor;
    if (pp)
      pp(inst);
    return inst;
  }
  Object.defineProperty(_, "init", { value: init });
  Object.defineProperty(_, Symbol.hasInstance, {
    value: (inst) => {
      if (params?.Parent && inst instanceof params.Parent)
        return true;
      return inst?._zod?.traits?.has(name2);
    }
  });
  Object.defineProperty(_, "name", { value: name2 });
  return _;
}
var $ZodAsyncError = class extends Error {
  constructor() {
    super(`Encountered Promise during synchronous parse. Use .parseAsync() instead.`);
  }
};
var $ZodEncodeError = class extends Error {
  constructor(name2) {
    super(`Encountered unidirectional transform during encode: ${name2}`);
    this.name = "ZodEncodeError";
  }
};
(_a = globalThis).__zod_globalConfig ?? (_a.__zod_globalConfig = {});
var globalConfig = globalThis.__zod_globalConfig;
function config(newConfig) {
  if (newConfig)
    Object.assign(globalConfig, newConfig);
  return globalConfig;
}

// node_modules/zod/v4/core/errors.js
function _getMessage() {
  const internals = this._zod;
  internals.message ?? (internals.message = JSON.stringify(internals.def, jsonStringifyReplacer, 2));
  return internals.message;
}
function _setMessage(value) {
  this._zod.message = value;
}
var _messageDesc = {
  get: _getMessage,
  set: _setMessage,
  enumerable: true,
  configurable: true
};
var _issuesDesc = { value: void 0, enumerable: false };
var _installedToString = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
var initializer = (inst, def) => {
  inst.name = "$ZodError";
  _issuesDesc.value = def;
  Object.defineProperty(inst, "issues", _issuesDesc);
  _issuesDesc.value = void 0;
  Object.defineProperty(inst, "message", _messageDesc);
  const proto = Object.getPrototypeOf(inst);
  if (!_installedToString.has(proto)) {
    _installedToString.add(proto);
    Object.defineProperty(proto, "toString", {
      configurable: true,
      enumerable: false,
      get() {
        const value = () => this.message;
        Object.defineProperty(this, "toString", { value, configurable: true, writable: true });
        return value;
      },
      set(value) {
        Object.defineProperty(this, "toString", { value, configurable: true, writable: true });
      }
    });
  }
};
var $ZodError = $constructor("$ZodError", initializer);
var $ZodRealError = $constructor("$ZodError", initializer, void 0, {
  Parent: Error
});
function node(obj, key2, make) {
  if (!Object.prototype.hasOwnProperty.call(obj, key2)) {
    if (key2 === "__proto__") {
      Object.defineProperty(obj, key2, { value: make(), writable: true, enumerable: true, configurable: true });
    } else {
      obj[key2] = make();
    }
  }
  return obj[key2];
}
function flattenError(error2, mapper = (issue2) => issue2.message) {
  const fieldErrors = {};
  const formErrors = [];
  for (const sub of error2.issues) {
    if (sub.path.length > 0) {
      node(fieldErrors, sub.path[0], () => []).push(mapper(sub));
    } else {
      formErrors.push(mapper(sub));
    }
  }
  return { formErrors, fieldErrors };
}
function formatError(error2, mapper = (issue2) => issue2.message) {
  const fieldErrors = { _errors: [] };
  const processError = (error3, path = []) => {
    for (const issue2 of error3.issues) {
      if (issue2.code === "invalid_union" && issue2.errors.length) {
        issue2.errors.map((issues) => processError({ issues }, [...path, ...issue2.path]));
      } else if (issue2.code === "invalid_key") {
        processError({ issues: issue2.issues }, [...path, ...issue2.path]);
      } else if (issue2.code === "invalid_element") {
        processError({ issues: issue2.issues }, [...path, ...issue2.path]);
      } else {
        const fullpath = [...path, ...issue2.path];
        if (fullpath.length === 0) {
          fieldErrors._errors.push(mapper(issue2));
        } else {
          let curr = fieldErrors;
          let i = 0;
          while (i < fullpath.length) {
            const el = fullpath[i];
            const terminal = i === fullpath.length - 1;
            if (el === "_errors") {
              if (terminal)
                curr._errors.push(mapper(issue2));
              i++;
              continue;
            }
            if (!Object.prototype.hasOwnProperty.call(curr, el)) {
              Object.defineProperty(curr, el, {
                value: { _errors: [] },
                enumerable: true,
                writable: true,
                configurable: true
              });
            }
            const node2 = curr[el];
            if (terminal) {
              node2._errors.push(mapper(issue2));
            }
            curr = node2;
            i++;
          }
        }
      }
    }
  };
  processError(error2);
  return fieldErrors;
}

// node_modules/zod/v4/core/parse.js
function finalizeParams(callee, params) {
  return { callee: params?.callee ?? callee, Err: params?.Err };
}
var _parse = (_Err) => {
  const fn = (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
    const result = schema._zod.run({ value, issues: [] }, ctx);
    if (result instanceof Promise) {
      throw new $ZodAsyncError();
    }
    if (result.issues.length) {
      const e = new (_params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
      captureStackTrace(e, _params?.callee ?? fn);
      throw e;
    }
    return result.value;
  };
  return fn;
};
var _parseAsync = (_Err) => {
  const fn = async (schema, value, _ctx, params) => {
    const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
    let result = schema._zod.run({ value, issues: [] }, ctx);
    if (result instanceof Promise)
      result = await result;
    if (result.issues.length) {
      const e = new (params?.Err ?? _Err)(result.issues.map((iss) => finalizeIssue(iss, ctx, config())));
      captureStackTrace(e, params?.callee ?? fn);
      throw e;
    }
    return result.value;
  };
  return fn;
};
var _safeParse = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: false } : { async: false };
  const result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise) {
    throw new $ZodAsyncError();
  }
  return result.issues.length ? failure(_Err, result.issues, ctx) : { success: true, data: result.value };
};
function failure(Err, issues, ctx) {
  let error2;
  return {
    success: false,
    get error() {
      if (!error2) {
        error2 = new Err(issues.map((iss) => finalizeIssue(iss, ctx, config())));
        issues = void 0;
        ctx = void 0;
      }
      return error2;
    },
    set error(e) {
      error2 = e;
      issues = void 0;
      ctx = void 0;
    }
  };
}
var _safeParseAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: true } : { async: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length ? failure(_Err, result.issues, ctx) : { success: true, data: result.value };
};
var COMPILE_INVALID = /* @__PURE__ */ Symbol.for("zod.compile.invalid");
var COMPILE_FALLBACK = /* @__PURE__ */ Symbol.for("zod.compile.fallback");
var validate = ((schema, value, _ctx) => {
  const validator = schema._zod.bag.validator;
  if (validator !== void 0) {
    if (validator(value) !== COMPILE_INVALID)
      return true;
    if (validator.definite === true && _ctx === void 0)
      return false;
  }
  return validateFallback(schema, value, _ctx);
});
function validateFallback(schema, value, _ctx) {
  const ctx = _ctx ? { ..._ctx, async: false, abortEarly: true } : { async: false, abortEarly: true };
  const fallbackRun = schema._zod.bag.fallbackRun;
  let result;
  if (fallbackRun) {
    ctx[COMPILE_FALLBACK] = true;
    result = fallbackRun({ value, issues: [] }, ctx);
  } else {
    result = schema._zod.run({ value, issues: [] }, ctx);
  }
  if (result instanceof Promise) {
    throw new $ZodAsyncError();
  }
  return result.issues.length === 0;
}
var validateAsync = async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, async: true, abortEarly: true } : { async: true, abortEarly: true };
  let result = schema._zod.run({ value, issues: [] }, ctx);
  if (result instanceof Promise)
    result = await result;
  return result.issues.length === 0;
};
var _encode = (_Err) => {
  const parse2 = _parse(_Err);
  const fn = (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
    return parse2(schema, value, ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _decode = (_Err) => {
  const parse2 = _parse(_Err);
  const fn = (schema, value, _ctx, _params) => {
    return parse2(schema, value, _ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _encodeAsync = (_Err) => {
  const parseAsync2 = _parseAsync(_Err);
  const fn = async (schema, value, _ctx, _params) => {
    const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
    return await parseAsync2(schema, value, ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _decodeAsync = (_Err) => {
  const parseAsync2 = _parseAsync(_Err);
  const fn = async (schema, value, _ctx, _params) => {
    return await parseAsync2(schema, value, _ctx, finalizeParams(fn, _params));
  };
  return fn;
};
var _safeEncode = (_Err) => (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _safeParse(_Err)(schema, value, ctx);
};
var _safeDecode = (_Err) => (schema, value, _ctx) => {
  return _safeParse(_Err)(schema, value, _ctx);
};
var _safeEncodeAsync = (_Err) => async (schema, value, _ctx) => {
  const ctx = _ctx ? { ..._ctx, direction: "backward" } : { direction: "backward" };
  return _safeParseAsync(_Err)(schema, value, ctx);
};
var _safeDecodeAsync = (_Err) => async (schema, value, _ctx) => {
  return _safeParseAsync(_Err)(schema, value, _ctx);
};

// node_modules/zod/v4/core/regexes.js
var cuid = /^[cC][0-9a-z]{6,}$/;
var cuid2 = /^[0-9a-z]+$/;
var ulid = /^[0-7][0-9A-HJKMNP-TV-Za-hjkmnp-tv-z]{25}$/;
var xid = /^[0-9a-vA-V]{20}$/;
var ksuid = /^[A-Za-z0-9]{27}$/;
var nanoid = /^[a-zA-Z0-9_-]{21}$/;
function nanoidOfLength(length) {
  return new RegExp(`^[a-zA-Z0-9_-]{${length}}$`);
}
var duration = /^P(?:(\d+W)|(?!.*W)(?=\d|T\d)(\d+Y)?(\d+M)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+([.,]\d+)?S)?)?)$/;
var guid = /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/;
var uuid = (version2) => {
  if (!version2)
    return /^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}|00000000-0000-0000-0000-000000000000|ffffffff-ffff-ffff-ffff-ffffffffffff)$/;
  return new RegExp(`^([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-${version2}[0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12})$`);
};
var email = /^(?:[A-Za-z0-9_'+\-]+\.)*[A-Za-z0-9_'+\-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9\-]*\.)+[A-Za-z]{2,}$/;
var _emoji = `^(?=[\\s\\S]*[\\p{Extended_Pictographic}\\p{Regional_Indicator}\\u20E3])[\\p{Extended_Pictographic}\\p{Emoji_Component}]+$`;
function emoji() {
  return new RegExp(_emoji, "u");
}
var ipv4 = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
var ipv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))$/;
var cidrv4 = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/([0-9]|[1-2][0-9]|3[0-2])$/;
var cidrv6 = /^(([0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
var base64 = /^$|^(?:[0-9a-zA-Z+/]{4})*(?:(?:[0-9a-zA-Z+/]{2}==)|(?:[0-9a-zA-Z+/]{3}=))?$/;
var base64url = /^(?:[A-Za-z0-9_-]{4})*(?:[A-Za-z0-9_-]{2,3})?$/;
var httpProtocol = /^https?$/;
var e164 = /^\+[1-9]\d{6,14}$/;
var dateSource = `(?:(?:\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-(?:(?:0[13578]|1[02])-(?:0[1-9]|[12]\\d|3[01])|(?:0[469]|11)-(?:0[1-9]|[12]\\d|30)|(?:02)-(?:0[1-9]|1\\d|2[0-8])))`;
function anchor(source) {
  return new RegExp(`^${source}$`);
}
var date = /* @__PURE__ */ anchor(dateSource);
function timeSource(args) {
  const hhmm = `(?:[01]\\d|2[0-3]):[0-5]\\d`;
  const regex = typeof args.precision === "number" ? args.precision === -1 ? `${hhmm}` : args.precision === 0 ? `${hhmm}:[0-5]\\d` : `${hhmm}:[0-5]\\d\\.\\d{${args.precision}}` : args.seconds ? `${hhmm}:[0-5]\\d(?:\\.\\d+)?` : `${hhmm}(?::[0-5]\\d(?:\\.\\d+)?)?`;
  return regex;
}
function time(args) {
  return new RegExp(`^${timeSource(args)}$`);
}
function datetime(args) {
  const opts = ["Z"];
  if (args.offset)
    opts.push(`([+-](?:[01]\\d|2[0-3]):[0-5]\\d)`);
  const qualified = `${timeSource({ precision: args.precision, seconds: true })}(?:${opts.join("|")})`;
  const timeRegex = args.local ? `${qualified}|${timeSource({ precision: args.precision })}` : qualified;
  return new RegExp(`^${dateSource}T(?:${timeRegex})$`);
}
var anyString = /^[\s\S]{0,}$/;
var integer = /^-?\d+$/;
var number = /^-?\d+(?:\.\d+)?$/;
var boolean = /^(?:true|false)$/i;
var lowercase = /^[^A-Z]*$/;
var uppercase = /^[^a-z]*$/;

// node_modules/zod/v4/core/checks.js
var $ZodCheck = /* @__PURE__ */ $constructor("$ZodCheck", (inst, def) => {
  var _a3;
  inst._zod ?? (inst._zod = {});
  inst._zod.def = def;
  (_a3 = inst._zod).onattach ?? (_a3.onattach = []);
});
var _whenHasLength = (payload) => {
  const val = payload.value;
  return !nullish(val) && val.length !== void 0;
};
var numericOriginMap = {
  number: "number",
  bigint: "bigint",
  object: "date"
};
var $ZodCheckLessThan = /* @__PURE__ */ $constructor("$ZodCheckLessThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value <= def.value : payload.value < def.value) {
      return;
    }
    payload.issues.push({
      origin: numericOriginMap[typeof payload.value] ?? origin,
      code: "too_big",
      maximum: typeof def.value === "object" ? def.value.getTime() : def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckGreaterThan = /* @__PURE__ */ $constructor("$ZodCheckGreaterThan", (inst, def) => {
  $ZodCheck.init(inst, def);
  const origin = numericOriginMap[typeof def.value];
  inst._zod.check = (payload) => {
    if (def.inclusive ? payload.value >= def.value : payload.value > def.value) {
      return;
    }
    payload.issues.push({
      origin: numericOriginMap[typeof payload.value] ?? origin,
      code: "too_small",
      minimum: typeof def.value === "object" ? def.value.getTime() : def.value,
      input: payload.value,
      inclusive: def.inclusive,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMultipleOf = /* @__PURE__ */ $constructor("$ZodCheckMultipleOf", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.check = (payload) => {
    if (typeof payload.value !== typeof def.value)
      throw new Error("Cannot mix number and bigint in multiple_of check.");
    const isMultiple = typeof payload.value === "bigint" ? (
      // `value % 0n` throws, and nothing is a multiple of zero — the number branch already fails this way via NaN
      def.value !== BigInt(0) && payload.value % def.value === BigInt(0)
    ) : floatSafeRemainder(payload.value, def.value) === 0;
    if (isMultiple)
      return;
    payload.issues.push({
      origin: typeof payload.value,
      code: "not_multiple_of",
      divisor: def.value,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckNumberFormat = /* @__PURE__ */ $constructor("$ZodCheckNumberFormat", (inst, def) => {
  $ZodCheck.init(inst, def);
  def.format = def.format || "float64";
  const isInt = def.format?.includes("int");
  const origin = isInt ? "int" : "number";
  const [minimum, maximum] = NUMBER_FORMAT_RANGES[def.format];
  inst._zod.check = (payload) => {
    const input = payload.value;
    if (isInt) {
      if (!Number.isInteger(input)) {
        payload.issues.push({
          expected: origin,
          format: def.format,
          code: "invalid_type",
          continue: false,
          input,
          inst
        });
        return;
      }
      if (!Number.isSafeInteger(input)) {
        if (input > 0) {
          payload.issues.push({
            input,
            code: "too_big",
            maximum: Number.MAX_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            inclusive: true,
            continue: !def.abort
          });
        } else {
          payload.issues.push({
            input,
            code: "too_small",
            minimum: Number.MIN_SAFE_INTEGER,
            note: "Integers must be within the safe integer range.",
            inst,
            origin,
            inclusive: true,
            continue: !def.abort
          });
        }
        return;
      }
    }
    if (input < minimum) {
      payload.issues.push({
        origin: "number",
        input,
        code: "too_small",
        minimum,
        inclusive: true,
        inst,
        continue: !def.abort
      });
    }
    if (input > maximum) {
      payload.issues.push({
        origin: "number",
        input,
        code: "too_big",
        maximum,
        inclusive: true,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodCheckMaxLength = /* @__PURE__ */ $constructor("$ZodCheckMaxLength", (inst, def) => {
  var _a3;
  $ZodCheck.init(inst, def);
  (_a3 = inst._zod.def).when ?? (_a3.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units > def.maximum ? codePointLength(input) : units;
    if (length <= def.maximum)
      return;
    const origin = getLengthableOrigin(input);
    payload.issues.push({
      origin,
      code: "too_big",
      maximum: def.maximum,
      inclusive: true,
      input,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckMinLength = /* @__PURE__ */ $constructor("$ZodCheckMinLength", (inst, def) => {
  var _a3;
  $ZodCheck.init(inst, def);
  (_a3 = inst._zod.def).when ?? (_a3.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units >= def.minimum && units < def.minimum * 2 ? codePointLength(input) : units;
    if (length >= def.minimum)
      return;
    const origin = getLengthableOrigin(input);
    payload.issues.push({
      origin,
      code: "too_small",
      minimum: def.minimum,
      inclusive: true,
      input,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLengthEquals = /* @__PURE__ */ $constructor("$ZodCheckLengthEquals", (inst, def) => {
  var _a3;
  $ZodCheck.init(inst, def);
  (_a3 = inst._zod.def).when ?? (_a3.when = _whenHasLength);
  inst._zod.check = (payload) => {
    const input = payload.value;
    const units = input.length;
    const length = typeof input === "string" && units >= def.length && units <= def.length * 2 ? codePointLength(input) : units;
    if (length === def.length)
      return;
    const origin = getLengthableOrigin(input);
    const tooBig = length > def.length;
    payload.issues.push({
      origin,
      ...tooBig ? { code: "too_big", maximum: def.length } : { code: "too_small", minimum: def.length },
      inclusive: true,
      exact: true,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStringFormat = /* @__PURE__ */ $constructor("$ZodCheckStringFormat", (inst, def) => {
  var _a3, _b;
  $ZodCheck.init(inst, def);
  if (def.pattern)
    (_a3 = inst._zod).check ?? (_a3.check = (payload) => {
      def.pattern.lastIndex = 0;
      if (def.pattern.test(payload.value))
        return;
      payload.issues.push({
        origin: "string",
        code: "invalid_format",
        format: def.format,
        input: payload.value,
        ...def.pattern ? { pattern: def.pattern.toString() } : {},
        inst,
        continue: !def.abort
      });
    });
  else
    (_b = inst._zod).check ?? (_b.check = () => {
    });
});
var $ZodCheckRegex = /* @__PURE__ */ $constructor("$ZodCheckRegex", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    def.pattern.lastIndex = 0;
    if (def.pattern.test(payload.value))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "regex",
      input: payload.value,
      pattern: def.pattern.toString(),
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckLowerCase = /* @__PURE__ */ $constructor("$ZodCheckLowerCase", (inst, def) => {
  def.pattern ?? (def.pattern = lowercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckUpperCase = /* @__PURE__ */ $constructor("$ZodCheckUpperCase", (inst, def) => {
  def.pattern ?? (def.pattern = uppercase);
  $ZodCheckStringFormat.init(inst, def);
});
var $ZodCheckIncludes = /* @__PURE__ */ $constructor("$ZodCheckIncludes", (inst, def) => {
  $ZodCheck.init(inst, def);
  const escapedRegex = escapeRegex(def.includes);
  const pattern = new RegExp(typeof def.position === "number" ? `^.{${def.position},}${escapedRegex}` : escapedRegex);
  def.pattern = pattern;
  inst._zod.check = (payload) => {
    if (payload.value.includes(def.includes, def.position))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "includes",
      includes: def.includes,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckStartsWith = /* @__PURE__ */ $constructor("$ZodCheckStartsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`^${escapeRegex(def.prefix)}.*`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.check = (payload) => {
    if (payload.value.startsWith(def.prefix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "starts_with",
      prefix: def.prefix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckEndsWith = /* @__PURE__ */ $constructor("$ZodCheckEndsWith", (inst, def) => {
  $ZodCheck.init(inst, def);
  const pattern = new RegExp(`.*${escapeRegex(def.suffix)}$`);
  def.pattern ?? (def.pattern = pattern);
  inst._zod.check = (payload) => {
    if (payload.value.endsWith(def.suffix))
      return;
    payload.issues.push({
      origin: "string",
      code: "invalid_format",
      format: "ends_with",
      suffix: def.suffix,
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodCheckOverwrite = /* @__PURE__ */ $constructor("$ZodCheckOverwrite", (inst, def) => {
  $ZodCheck.init(inst, def);
  inst._zod.check = (payload) => {
    payload.value = def.tx(payload.value);
  };
});

// node_modules/zod/v4/core/doc.js
var Doc = class {
  constructor(args = [], closed = {}) {
    this.content = [];
    this.indent = 0;
    this.args = args;
    this.closed = closed;
  }
  // the compiler catches a child's throw and keeps writing into this doc, so the indent has to unwind with it
  indented(fn) {
    this.indent += 1;
    try {
      fn(this);
    } finally {
      this.indent -= 1;
    }
  }
  write(arg) {
    if (typeof arg === "function") {
      arg(this, { execution: "sync" });
      arg(this, { execution: "async" });
      return;
    }
    const content = arg;
    const lines = content.split("\n").filter((x) => x);
    const minIndent = Math.min(...lines.map((x) => x.length - x.trimStart().length));
    const dedented = lines.map((x) => x.slice(minIndent)).map((x) => " ".repeat(this.indent * 2) + x);
    for (const line of dedented) {
      this.content.push(line);
    }
  }
  compile() {
    const F = Function;
    const content = this?.content ?? [``];
    const factory = new F(...Object.keys(this.closed), `return function (${this.args.join(", ")}) {
${content.join("\n")}
};`);
    return factory(...Object.values(this.closed));
  }
};

// node_modules/zod/v4/core/versions.js
var version = {
  major: 4,
  minor: 6,
  patch: 7
};

// node_modules/zod/v4/core/schemas.js
var $ZodType = /* @__PURE__ */ $constructor("$ZodType", (inst, def) => {
  var _a3;
  inst ?? (inst = {});
  inst._zod.def = def;
  inst._zod.bag = inst._zod.bag || {};
  inst._zod.version = version;
  const defChecks = inst._zod.def.checks;
  const checks = inst._zod.traits.has("$ZodCheck") ? [inst, ...defChecks ?? []] : defChecks?.length ? [...defChecks] : [];
  for (const ch of checks) {
    for (const fn of ch._zod.onattach) {
      fn(inst);
    }
  }
  if (checks.length === 0) {
    (_a3 = inst._zod).deferred ?? (_a3.deferred = []);
    inst._zod.deferred?.push(() => {
      inst._zod.run = inst._zod.parse;
    });
  } else {
    const runChecks = (payload, checks2, ctx) => {
      if (payload.memo)
        return payload;
      let isAborted = aborted(payload);
      let asyncResult;
      for (const ch of checks2) {
        if (ch._zod.def.when) {
          if (explicitlyAborted(payload))
            continue;
          const shouldRun = ch._zod.def.when(payload);
          if (!shouldRun)
            continue;
        } else if (isAborted) {
          continue;
        }
        const currLen = payload.issues.length;
        const _ = ch._zod.check(payload);
        if (_ instanceof Promise && ctx?.async === false) {
          throw new $ZodAsyncError();
        }
        if (asyncResult || _ instanceof Promise) {
          asyncResult = (asyncResult ?? Promise.resolve()).then(async () => {
            await _;
            const nextLen = payload.issues.length;
            if (nextLen === currLen)
              return;
            attachSchema(payload.issues, currLen, inst);
            if (!isAborted)
              isAborted = aborted(payload, currLen);
          });
        } else {
          const nextLen = payload.issues.length;
          if (nextLen === currLen)
            continue;
          attachSchema(payload.issues, currLen, inst);
          if (!isAborted)
            isAborted = aborted(payload, currLen);
        }
      }
      if (asyncResult) {
        return asyncResult.then(() => {
          return payload;
        });
      }
      return payload;
    };
    const handleCanaryResult = (canary, payload, ctx) => {
      if (aborted(canary)) {
        canary.aborted = true;
        return canary;
      }
      const checkResult = runChecks(payload, checks, ctx);
      if (checkResult instanceof Promise) {
        if (ctx.async === false)
          throw new $ZodAsyncError();
        return checkResult.then((checkResult2) => inst._zod.parse(checkResult2, ctx));
      }
      return inst._zod.parse(checkResult, ctx);
    };
    inst._zod.run = (payload, ctx) => {
      if (ctx.skipChecks) {
        return inst._zod.parse(payload, ctx);
      }
      if (ctx.direction === "backward") {
        const canary = inst._zod.parse({ value: payload.value, issues: [] }, { ...ctx, skipChecks: true });
        if (canary instanceof Promise) {
          return canary.then((canary2) => {
            return handleCanaryResult(canary2, payload, ctx);
          });
        }
        return handleCanaryResult(canary, payload, ctx);
      }
      const result = inst._zod.parse(payload, ctx);
      if (result instanceof Promise) {
        if (ctx.async === false)
          throw new $ZodAsyncError();
        return result.then((result2) => runChecks(result2, checks, ctx));
      }
      return runChecks(result, checks, ctx);
    };
  }
}, {
  // Wrappers extend this by installing a richer factory over it; reading it eagerly would defeat the laziness.
  get "~standard"() {
    return hide(this, "~standard", standardProps(this));
  },
  set "~standard"(value) {
    own(this, "~standard", value);
  }
});
var toStandardResult = (r, ctx) => r.issues.length ? { issues: r.issues.map((iss) => finalizeIssue(iss, ctx, config())) } : { value: r.value };
async function validateAsync2(inst, value) {
  const ctx = { async: true };
  return toStandardResult(await inst._zod.run({ value, issues: [] }, ctx), ctx);
}
function standardProps(inst) {
  return {
    validate: (value) => {
      const ctx = { async: false };
      try {
        const r = inst._zod.run({ value, issues: [] }, ctx);
        if (!(r instanceof Promise))
          return toStandardResult(r, ctx);
      } catch (_) {
      }
      return validateAsync2(inst, value);
    },
    vendor: "zod",
    version: 1
  };
}
var $ZodString = /* @__PURE__ */ $constructor("$ZodString", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = def.pattern ?? anyString;
  inst._zod.parse = (payload, _) => {
    if (def.coerce)
      try {
        payload.value = String(payload.value);
      } catch (_2) {
      }
    if (typeof payload.value === "string")
      return payload;
    payload.issues.push({
      expected: "string",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
var $ZodStringFormat = /* @__PURE__ */ $constructor("$ZodStringFormat", (inst, def) => {
  $ZodCheckStringFormat.init(inst, def);
  $ZodString.init(inst, def);
});
var $ZodGUID = /* @__PURE__ */ $constructor("$ZodGUID", (inst, def) => {
  def.pattern ?? (def.pattern = guid);
  $ZodStringFormat.init(inst, def);
});
var $ZodUUID = /* @__PURE__ */ $constructor("$ZodUUID", (inst, def) => {
  if (def.version) {
    const versionMap = {
      v1: 1,
      v2: 2,
      v3: 3,
      v4: 4,
      v5: 5,
      v6: 6,
      v7: 7,
      v8: 8
    };
    const v = versionMap[def.version];
    if (v === void 0)
      throw new Error(`Invalid UUID version: "${def.version}"`);
    def.pattern ?? (def.pattern = uuid(v));
  } else
    def.pattern ?? (def.pattern = uuid());
  $ZodStringFormat.init(inst, def);
});
var $ZodEmail = /* @__PURE__ */ $constructor("$ZodEmail", (inst, def) => {
  def.pattern ?? (def.pattern = email);
  $ZodStringFormat.init(inst, def);
});
var URL_BAD_FORMAT = 1;
var URL_UNPARSEABLE = 2;
function canParseURL(input) {
  try {
    if (typeof URL !== "undefined" && typeof URL.canParse === "function")
      return URL.canParse(input);
    new URL(input);
    return true;
  } catch {
    return false;
  }
}
function validateURL(trimmed, def) {
  if (!("normalize" in def) && !("hostname" in def) && !("protocol" in def)) {
    return canParseURL(trimmed) || URL_UNPARSEABLE;
  }
  return parseURLObject(trimmed, def);
}
function parseURLObject(trimmed, def) {
  if (!def.normalize && def.protocol?.source === httpProtocol.source && !/^https?:\/\//i.test(trimmed)) {
    return URL_BAD_FORMAT;
  }
  try {
    if (typeof URL !== "undefined") {
      const URLStatic = URL;
      if (typeof URLStatic.parse === "function")
        return URLStatic.parse(trimmed) ?? URL_UNPARSEABLE;
    }
    return new URL(trimmed);
  } catch {
    return URL_UNPARSEABLE;
  }
}
var asciiTabOrNewline = /[\t\n\r]/g;
function stripTabAndNewline(value) {
  return value.replace(asciiTabOrNewline, "");
}
function urlHostnameOk(url, hostname2) {
  hostname2.lastIndex = 0;
  return hostname2.test(url.hostname);
}
function urlProtocolOk(url, protocol) {
  protocol.lastIndex = 0;
  return protocol.test(url.protocol.endsWith(":") ? url.protocol.slice(0, -1) : url.protocol);
}
var $ZodURL = /* @__PURE__ */ $constructor("$ZodURL", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    try {
      const trimmed = payload.value.trim();
      const url = validateURL(trimmed, def);
      if (url === URL_BAD_FORMAT) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid URL format",
          input: payload.value,
          inst,
          continue: !def.abort
        });
        return;
      }
      if (url === URL_UNPARSEABLE) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          input: payload.value,
          inst,
          continue: !def.abort
        });
        return;
      }
      if (url === true) {
        payload.value = stripTabAndNewline(trimmed);
        return;
      }
      if (def.hostname && !urlHostnameOk(url, def.hostname)) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid hostname",
          pattern: def.hostname.source,
          input: payload.value,
          inst,
          continue: !def.abort
        });
      }
      if (def.protocol && !urlProtocolOk(url, def.protocol)) {
        payload.issues.push({
          code: "invalid_format",
          format: "url",
          note: "Invalid protocol",
          pattern: def.protocol.source,
          input: payload.value,
          inst,
          continue: !def.abort
        });
      }
      payload.value = def.normalize ? url.href : stripTabAndNewline(trimmed);
      return;
    } catch (_) {
      payload.issues.push({
        code: "invalid_format",
        format: "url",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodEmoji = /* @__PURE__ */ $constructor("$ZodEmoji", (inst, def) => {
  def.pattern ?? (def.pattern = emoji());
  $ZodStringFormat.init(inst, def);
});
var $ZodNanoID = /* @__PURE__ */ $constructor("$ZodNanoID", (inst, def) => {
  if (def.length !== void 0 && (!Number.isInteger(def.length) || def.length < 1))
    throw new Error(`Invalid nanoid length: ${def.length}`);
  def.pattern ?? (def.pattern = def.length === void 0 ? nanoid : nanoidOfLength(def.length));
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID = /* @__PURE__ */ $constructor("$ZodCUID", (inst, def) => {
  def.pattern ?? (def.pattern = cuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodCUID2 = /* @__PURE__ */ $constructor("$ZodCUID2", (inst, def) => {
  def.pattern ?? (def.pattern = cuid2);
  $ZodStringFormat.init(inst, def);
});
var $ZodULID = /* @__PURE__ */ $constructor("$ZodULID", (inst, def) => {
  def.pattern ?? (def.pattern = ulid);
  $ZodStringFormat.init(inst, def);
});
var $ZodXID = /* @__PURE__ */ $constructor("$ZodXID", (inst, def) => {
  def.pattern ?? (def.pattern = xid);
  $ZodStringFormat.init(inst, def);
});
var $ZodKSUID = /* @__PURE__ */ $constructor("$ZodKSUID", (inst, def) => {
  def.pattern ?? (def.pattern = ksuid);
  $ZodStringFormat.init(inst, def);
});
var $ZodISODateTime = /* @__PURE__ */ $constructor("$ZodISODateTime", (inst, def) => {
  def.pattern ?? (def.pattern = datetime(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODate = /* @__PURE__ */ $constructor("$ZodISODate", (inst, def) => {
  def.pattern ?? (def.pattern = date);
  $ZodStringFormat.init(inst, def);
});
var $ZodISOTime = /* @__PURE__ */ $constructor("$ZodISOTime", (inst, def) => {
  def.pattern ?? (def.pattern = time(def));
  $ZodStringFormat.init(inst, def);
});
var $ZodISODuration = /* @__PURE__ */ $constructor("$ZodISODuration", (inst, def) => {
  def.pattern ?? (def.pattern = duration);
  $ZodStringFormat.init(inst, def);
});
var $ZodIPv4 = /* @__PURE__ */ $constructor("$ZodIPv4", (inst, def) => {
  def.pattern ?? (def.pattern = ipv4);
  $ZodStringFormat.init(inst, def);
});
var ipv6Alphabet = /^[0-9a-fA-F:.]+$/;
function isValidIPv6(value) {
  if (!ipv6Alphabet.test(value))
    return false;
  return canParseURL(`http://[${value}]`);
}
var $ZodIPv6 = /* @__PURE__ */ $constructor("$ZodIPv6", (inst, def) => {
  def.pattern ?? (def.pattern = ipv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (!isValidIPv6(payload.value)) {
      payload.issues.push({
        code: "invalid_format",
        format: "ipv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
var $ZodCIDRv4 = /* @__PURE__ */ $constructor("$ZodCIDRv4", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv4);
  $ZodStringFormat.init(inst, def);
});
function isValidCIDRv6(value) {
  const parts = value.split("/");
  if (parts.length !== 2)
    return false;
  const [address, prefix] = parts;
  if (!prefix)
    return false;
  const prefixNum = Number(prefix);
  if (`${prefixNum}` !== prefix)
    return false;
  if (prefixNum < 0 || prefixNum > 128)
    return false;
  return isValidIPv6(address);
}
var $ZodCIDRv6 = /* @__PURE__ */ $constructor("$ZodCIDRv6", (inst, def) => {
  def.pattern ?? (def.pattern = cidrv6);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (!isValidCIDRv6(payload.value)) {
      payload.issues.push({
        code: "invalid_format",
        format: "cidrv6",
        input: payload.value,
        inst,
        continue: !def.abort
      });
    }
  };
});
function isValidBase64(data) {
  if (data === "")
    return true;
  if (/\s/.test(data))
    return false;
  if (data.length % 4 !== 0)
    return false;
  try {
    atob(data);
    return true;
  } catch {
    return false;
  }
}
var base64Charset = /^[0-9a-zA-Z+/]*={0,2}$/;
var $ZodBase64 = /* @__PURE__ */ $constructor("$ZodBase64", (inst, def) => {
  def.pattern ?? (def.pattern = base64Charset);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidBase64(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var base64urlCharset = /^[A-Za-z0-9_-]*$/;
function isValidBase64URL(data) {
  if (!base64urlCharset.test(data))
    return false;
  const base642 = data.replace(/[-_]/g, (c) => c === "-" ? "+" : "/");
  const padded = base642.padEnd(Math.ceil(base642.length / 4) * 4, "=");
  return isValidBase64(padded);
}
var $ZodBase64URL = /* @__PURE__ */ $constructor("$ZodBase64URL", (inst, def) => {
  def.pattern ?? (def.pattern = base64urlCharset);
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidBase64URL(payload.value))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "base64url",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodE164 = /* @__PURE__ */ $constructor("$ZodE164", (inst, def) => {
  def.pattern ?? (def.pattern = e164);
  $ZodStringFormat.init(inst, def);
});
function isValidJWT(token, algorithm = null) {
  try {
    const tokensParts = token.split(".");
    if (tokensParts.length !== 3)
      return false;
    const [header] = tokensParts;
    if (!header)
      return false;
    const parsedHeader = JSON.parse(atob(header));
    if ("typ" in parsedHeader && parsedHeader?.typ !== "JWT")
      return false;
    if (!parsedHeader.alg)
      return false;
    if (algorithm && (!("alg" in parsedHeader) || parsedHeader.alg !== algorithm))
      return false;
    return true;
  } catch {
    return false;
  }
}
var $ZodJWT = /* @__PURE__ */ $constructor("$ZodJWT", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  inst._zod.check = (payload) => {
    if (isValidJWT(payload.value, def.alg))
      return;
    payload.issues.push({
      code: "invalid_format",
      format: "jwt",
      input: payload.value,
      inst,
      continue: !def.abort
    });
  };
});
var $ZodNumber = /* @__PURE__ */ $constructor("$ZodNumber", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = number;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Number(payload.value);
      } catch (_) {
      }
    const input = payload.value;
    if (typeof input === "number" && !Number.isNaN(input) && Number.isFinite(input)) {
      return payload;
    }
    const received = typeof input === "number" ? Number.isNaN(input) ? "NaN" : !Number.isFinite(input) ? String(input) : void 0 : void 0;
    payload.issues.push({
      expected: "number",
      code: "invalid_type",
      input,
      inst,
      ...received ? { received } : {}
    });
    return payload;
  };
});
var $ZodNumberFormat = /* @__PURE__ */ $constructor("$ZodNumberFormat", (inst, def) => {
  $ZodCheckNumberFormat.init(inst, def);
  $ZodNumber.init(inst, def);
});
var $ZodBoolean = /* @__PURE__ */ $constructor("$ZodBoolean", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.pattern = boolean;
  inst._zod.parse = (payload, _ctx) => {
    if (def.coerce)
      try {
        payload.value = Boolean(payload.value);
      } catch (_) {
      }
    const input = payload.value;
    if (typeof input === "boolean")
      return payload;
    payload.issues.push({
      expected: "boolean",
      code: "invalid_type",
      input,
      inst
    });
    return payload;
  };
});
var $ZodUnknown = /* @__PURE__ */ $constructor("$ZodUnknown", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload) => payload;
});
var $ZodNever = /* @__PURE__ */ $constructor("$ZodNever", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _ctx) => {
    payload.issues.push({
      expected: "never",
      code: "invalid_type",
      input: payload.value,
      inst
    });
    return payload;
  };
});
function capSize(inst, size) {
  const caps = sizeCaps(inst._zod.def.checks);
  if (!caps.length)
    return;
  const cap = Math.min(...caps.map((c) => c[0]));
  const parse2 = inst._zod.parse;
  inst._zod.parse = (payload, ctx) => {
    const n = size(payload.value);
    if (n > cap && !ctx?.skipChecks && ctx?.direction !== "backward") {
      for (const [max, ch] of sizeCaps(inst._zod.def.checks)) {
        if (n > max && ch._zod.def.when(payload)) {
          const start = payload.issues.length;
          ch._zod.check(payload);
          payload.issues[start].continue = false;
          attachSchema(payload.issues, start, inst);
          return payload;
        }
      }
    }
    return parse2(payload, ctx);
  };
}
var arraySize = (input) => Array.isArray(input) ? input.length : -1;
function handleArrayResult(result, final, index) {
  if (result.issues.length) {
    final.issues.push(...prefixIssues(index, result.issues));
  }
  final.value[index] = result.value;
}
var $ZodArray = /* @__PURE__ */ $constructor("$ZodArray", (inst, def) => {
  $ZodType.init(inst, def);
  const memo2 = globalConfig.memoizer;
  memo2?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    if (!Array.isArray(input)) {
      payload.issues.push({
        expected: "array",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    payload.value = memo2 ? memo2.alloc(inst, payload, Array(input.length), ctx) : Array(input.length);
    const proms = [];
    const abortEarly = ctx?.abortEarly;
    for (let i = 0; i < input.length; i++) {
      const item = input[i];
      const result = def.element._zod.run({
        value: item,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        proms.push(result.then((result2) => handleArrayResult(result2, payload, i)));
      } else {
        handleArrayResult(result, payload, i);
        if (abortEarly && result.issues.length !== 0 && aborted(result))
          break;
      }
    }
    if (proms.length) {
      return Promise.all(proms).then(() => payload);
    }
    return payload;
  };
  capSize(inst, arraySize);
});
function handlePropertyResult(result, final, key2, input, optin, optout) {
  const isPresent = key2 in input;
  const isOptionalOut = optout === "optional";
  if (!isPresent && isOptionalOut && optin === "optional") {
    return;
  }
  if (result.issues.length) {
    if (optin !== void 0 && isOptionalOut && !isPresent) {
      return;
    }
    final.issues.push(...prefixIssues(key2, result.issues));
  }
  if (!isPresent && optin === void 0) {
    if (!result.issues.length) {
      final.issues.push({
        code: "invalid_type",
        expected: "nonoptional",
        input: void 0,
        path: [key2]
      });
    }
    return;
  }
  if (result.value === void 0) {
    if (isPresent || optin === "defaulted" && !isOptionalOut) {
      final.value[key2] = void 0;
    }
  } else {
    final.value[key2] = result.value;
  }
}
var NO_SYMBOL_KEYS = [];
function normalizeDef(def) {
  const keys = Object.keys(def.shape);
  const ownSymbols = Object.getOwnPropertySymbols(def.shape);
  const symbolKeys = ownSymbols.length ? ownSymbols : NO_SYMBOL_KEYS;
  const allKeys = symbolKeys.length ? [...keys, ...symbolKeys] : keys;
  for (const k of allKeys) {
    if (!def.shape?.[k]?._zod?.traits?.has("$ZodType")) {
      throw new Error(`Invalid element at key "${String(k)}": expected a Zod schema`);
    }
  }
  const okeys = optionalKeys(def.shape);
  return {
    ...def,
    allKeys,
    symbolKeys,
    // string-only: handleCatchall matches it against `for...in`, which never yields a symbol
    keySet: new Set(keys),
    numKeys: keys.length,
    optionalKeys: new Set(okeys)
  };
}
function handleCatchall(proms, input, payload, ctx, def, inst, abortEarly) {
  const unrecognized = [];
  const keySet = def.keySet;
  const _catchall = def.catchall._zod;
  const t = _catchall.def.type;
  const optin = _catchall.optin;
  const optout = _catchall.optout;
  let seen = 0;
  for (const key2 in input) {
    if (abortEarly && payload.issues.length !== seen) {
      if (aborted(payload, seen))
        break;
      seen = payload.issues.length;
    }
    if (keySet.has(key2))
      continue;
    if (key2 === "__proto__") {
      if (t === "never")
        unrecognized.push(key2);
      continue;
    }
    if (t === "never") {
      unrecognized.push(key2);
      continue;
    }
    const r = _catchall.run({ value: input[key2], issues: [] }, ctx);
    if (r instanceof Promise) {
      proms.push(r.then((r2) => handlePropertyResult(r2, payload, key2, input, optin, optout)));
    } else {
      handlePropertyResult(r, payload, key2, input, optin, optout);
    }
  }
  if (unrecognized.length) {
    payload.issues.push({
      code: "unrecognized_keys",
      keys: unrecognized,
      input,
      inst,
      // Describes the shape of the input, not the validity of the parsed value, so it never aborts. The parse still fails; the schema's own checks just get to run first, and an enclosing intersection can reconcile the key against a sibling operand.
      continue: true
    });
  }
  if (!proms.length)
    return payload;
  return Promise.all(proms).then(() => {
    return payload;
  });
}
var $ZodObject = /* @__PURE__ */ $constructor("$ZodObject", (inst, def) => {
  $ZodType.init(inst, def);
  const desc = Object.getOwnPropertyDescriptor(def, "shape");
  const sh = desc?.get ? desc.get.raw : def.shape ?? {};
  if (sh) {
    const get = () => {
      const newSh = { ...sh };
      Object.defineProperty(def, "shape", { value: newSh });
      get.raw = newSh;
      return newSh;
    };
    get.raw = sh;
    Object.defineProperty(def, "shape", { get });
  }
  const _normalized = cached(() => normalizeDef(def));
  defineLazyInternal(inst, "propValues", (zod) => {
    const shape = zod.def.shape;
    const propValues = {};
    for (const key2 in shape) {
      const field = shape[key2]._zod;
      if (field.values) {
        if (!Object.prototype.hasOwnProperty.call(propValues, key2)) {
          assignProp(propValues, key2, /* @__PURE__ */ new Set());
        }
        for (const v of field.values)
          propValues[key2].add(v);
        if (field.optin !== void 0)
          propValues[key2].add(void 0);
      }
    }
    return propValues;
  });
  const isObject2 = isObject;
  const catchall = def.catchall;
  let value;
  const memo2 = globalConfig.memoizer;
  memo2?.attach(inst);
  inst._zod.parse = (payload, ctx) => {
    value ?? (value = _normalized.value);
    const input = payload.value;
    if (!isObject2(input)) {
      payload.issues.push({
        expected: "object",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    payload.value = memo2 ? memo2.alloc(inst, payload, {}, ctx) : {};
    const proms = [];
    const shape = value.shape;
    const abortEarly = ctx?.abortEarly;
    let seen = payload.issues.length;
    for (const key2 of value.allKeys) {
      if (abortEarly && payload.issues.length !== seen) {
        if (aborted(payload, seen))
          break;
        seen = payload.issues.length;
      }
      if (key2 === "__proto__")
        continue;
      const el = shape[key2];
      const optin = el._zod.optin;
      const optout = el._zod.optout;
      const r = el._zod.run({ value: input[key2], issues: [] }, ctx);
      if (r instanceof Promise) {
        proms.push(r.then((r2) => handlePropertyResult(r2, payload, key2, input, optin, optout)));
      } else {
        handlePropertyResult(r, payload, key2, input, optin, optout);
      }
    }
    if (!catchall) {
      return proms.length ? Promise.all(proms).then(() => payload) : payload;
    }
    return handleCatchall(proms, input, payload, ctx, _normalized.value, inst, abortEarly === true);
  };
});
var $ZodObjectJIT = /* @__PURE__ */ $constructor("$ZodObjectJIT", (inst, def) => {
  $ZodObject.init(inst, def);
  const superParse = inst._zod.parse;
  const _normalized = cached(() => normalizeDef(def));
  const memo2 = globalConfig.memoizer;
  const generateFastpass = (shape) => {
    const normalized2 = _normalized.value;
    const syms = normalized2.symbolKeys;
    const doc = new Doc(["payload", "ctx"], { shape, inst, memo: memo2, syms });
    const parseStr = (k) => `shape[${k}]._zod.run({ value: input[${k}], issues: [] }, ctx)`;
    const prefixStr = (id, k) => `
          let ${id}_ab = false;
          for (let i = 0; i < ${id}.issues.length; i++) {
            const iss = ${id}.issues[i];
            iss.path = iss.path ? [${k}, ...iss.path] : [${k}];
            payload.issues.push(iss);
            if (iss.continue !== true) ${id}_ab = true;
          }
          if (${id}_ab && ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }`;
    doc.write(`const input = payload.value;`);
    const ids = /* @__PURE__ */ Object.create(null);
    let counter = 0;
    for (const key2 of normalized2.allKeys) {
      ids[key2] = `key_${counter++}`;
    }
    doc.write(memo2 ? `const newResult = memo.alloc(inst, payload, {}, ctx);` : `const newResult = {};`);
    for (const key2 of normalized2.allKeys) {
      if (key2 === "__proto__")
        continue;
      const id = ids[key2];
      const k = typeof key2 === "symbol" ? `syms[${syms.indexOf(key2)}]` : esc(key2);
      const isPresent = `${k} in input`;
      const schema = shape[key2];
      const optin = schema?._zod?.optin;
      const isOptionalIn = optin !== void 0;
      const isOptionalOut = schema?._zod?.optout === "optional";
      doc.write(`const ${id} = ${parseStr(k)};`);
      if (isOptionalIn && isOptionalOut) {
        const assign = optin === "optional" ? `${id}_present` : `${id}.value !== undefined || ${id}_present`;
        doc.write(`
        const ${id}_present = ${isPresent};
        if (!${id}.issues.length || ${id}_present) {
          if (${id}.issues.length) {${prefixStr(id, k)}
          }

          if (${assign}) {
            newResult[${k}] = ${id}.value;
          }
        }

      `);
      } else if (!isOptionalIn) {
        doc.write(`
        const ${id}_present = ${isPresent};
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
        if (!${id}_present && !${id}.issues.length) {
          payload.issues.push({
            code: "invalid_type",
            expected: "nonoptional",
            input: undefined,
            path: [${k}]
          });
          if (ctx && ctx.abortEarly) {
            payload.value = newResult;
            return payload;
          }
        }

        if (${id}_present) {
          newResult[${k}] = ${id}.value;
        }

      `);
      } else {
        doc.write(`
        if (${id}.issues.length) {${prefixStr(id, k)}
        }
      `);
        if (optin === "defaulted") {
          doc.write(`newResult[${k}] = ${id}.value;`);
        } else {
          doc.write(`
        if (${id}.value !== undefined || ${isPresent}) {
          newResult[${k}] = ${id}.value;
        }
      `);
        }
      }
    }
    doc.write(`payload.value = newResult;`);
    doc.write(`return payload;`);
    return doc.compile();
  };
  let fastpass;
  const isObject2 = isObject;
  const jit = !globalConfig.jitless;
  const allowsEval2 = allowsEval;
  const fastEnabled = jit && allowsEval2.value;
  const catchall = def.catchall;
  let value;
  inst._zod.parse = (payload, ctx) => {
    value ?? (value = _normalized.value);
    const input = payload.value;
    if (!isObject2(input)) {
      payload.issues.push({
        expected: "object",
        code: "invalid_type",
        input,
        inst
      });
      return payload;
    }
    if (jit && fastEnabled && ctx?.async === false && ctx.jitless !== true) {
      if (!fastpass)
        fastpass = generateFastpass(def.shape);
      payload = fastpass(payload, ctx);
      if (!catchall)
        return payload;
      return handleCatchall([], input, payload, ctx, value, inst, ctx?.abortEarly === true);
    }
    return superParse(payload, ctx);
  };
});
function handleUnionResults(results, final, inst, ctx) {
  for (const result of results) {
    if (result.issues.length === 0) {
      final.value = result.value;
      return final;
    }
  }
  const nonaborted = results.filter((r) => !aborted(r));
  if (nonaborted.length === 1) {
    final.value = nonaborted[0].value;
    return nonaborted[0];
  }
  final.issues.push({
    code: "invalid_union",
    input: final.value,
    inst,
    errors: results.map((result) => result.issues.map((iss) => finalizeIssue(iss, ctx, config())))
  });
  return final;
}
var $ZodUnion = /* @__PURE__ */ $constructor("$ZodUnion", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.options.some((o) => o._zod.optin === "defaulted") ? "defaulted" : zod.def.options.some((o) => o._zod.optin !== void 0) ? "optional" : void 0);
  defineLazyInternal(inst, "optout", (zod) => zod.def.options.some((o) => o._zod.optout === "optional") ? "optional" : void 0);
  defineLazyInternal(inst, "values", (zod) => {
    if (zod.def.options.every((o) => o._zod.values)) {
      return new Set(zod.def.options.flatMap((option) => Array.from(option._zod.values)));
    }
    return void 0;
  });
  defineLazyInternal(inst, "pattern", (zod) => {
    if (zod.def.options.every((o) => o._zod.pattern)) {
      const patterns = zod.def.options.map((o) => o._zod.pattern);
      return new RegExp(`^(${patterns.map((p) => cleanRegex(p.source)).join("|")})$`);
    }
    return void 0;
  });
  const first = def.options.length === 1 ? def.options[0]._zod.run : null;
  inst._zod.parse = (payload, ctx) => {
    if (first) {
      return first(payload, ctx);
    }
    let async = false;
    const results = [];
    for (const option of def.options) {
      const result = option._zod.run({
        value: payload.value,
        issues: []
      }, ctx);
      if (result instanceof Promise) {
        results.push(result);
        async = true;
      } else {
        if (result.issues.length === 0)
          return result;
        results.push(result);
      }
    }
    if (!async)
      return handleUnionResults(results, payload, inst, ctx);
    return Promise.all(results).then((results2) => {
      return handleUnionResults(results2, payload, inst, ctx);
    });
  };
});
var $ZodIntersection = /* @__PURE__ */ $constructor("$ZodIntersection", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, ctx) => {
    const input = payload.value;
    const left = def.left._zod.run({ value: input, issues: [] }, ctx);
    const right = def.right._zod.run({ value: input, issues: [] }, ctx);
    const async = left instanceof Promise || right instanceof Promise;
    if (async) {
      return Promise.all([left, right]).then(([left2, right2]) => {
        return handleIntersectionResults(payload, left2, right2);
      });
    }
    return handleIntersectionResults(payload, left, right);
  };
});
function mergeValues(a, b) {
  if (a === b) {
    return { valid: true, data: a };
  }
  if (a instanceof Date && b instanceof Date && +a === +b) {
    return { valid: true, data: a };
  }
  if (isPlainObject2(a) && isPlainObject2(b)) {
    const bKeys = Object.keys(b);
    const sharedKeys = Object.keys(a).filter((key2) => bKeys.indexOf(key2) !== -1);
    const newObj = { ...a, ...b };
    if (Object.prototype.hasOwnProperty.call(newObj, "__proto__"))
      delete newObj.__proto__;
    for (const key2 of sharedKeys) {
      if (key2 === "__proto__")
        continue;
      const sharedValue = mergeValues(a[key2], b[key2]);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [key2, ...sharedValue.mergeErrorPath]
        };
      }
      newObj[key2] = sharedValue.data;
    }
    return { valid: true, data: newObj };
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      return { valid: false, mergeErrorPath: [] };
    }
    const newArray = [];
    for (let index = 0; index < a.length; index++) {
      const itemA = a[index];
      const itemB = b[index];
      const sharedValue = mergeValues(itemA, itemB);
      if (!sharedValue.valid) {
        return {
          valid: false,
          mergeErrorPath: [index, ...sharedValue.mergeErrorPath]
        };
      }
      newArray.push(sharedValue.data);
    }
    return { valid: true, data: newArray };
  }
  return { valid: false, mergeErrorPath: [] };
}
function handleIntersectionResults(result, left, right) {
  const unrecKeys = /* @__PURE__ */ new Map();
  let unrecIssue;
  const keyIssues = /* @__PURE__ */ new Map();
  const collect = (iss, side) => {
    let keys;
    if (iss.code === "unrecognized_keys" && !iss.path?.length) {
      unrecIssue ?? (unrecIssue = iss);
      keys = iss.keys;
    } else if (iss.code === "invalid_key" && iss.origin === "record" && iss.path?.length === 1) {
      const k = String(iss.path[0]);
      if (!keyIssues.has(k))
        keyIssues.set(k, iss);
      keys = [k];
    } else {
      return false;
    }
    for (const k of keys) {
      if (!unrecKeys.has(k))
        unrecKeys.set(k, {});
      unrecKeys.get(k)[side] = true;
    }
    return true;
  };
  for (const iss of left.issues) {
    if (!collect(iss, "l"))
      result.issues.push(iss);
  }
  for (const iss of right.issues) {
    if (!collect(iss, "r"))
      result.issues.push(iss);
  }
  const bothKeys = [...unrecKeys].filter(([, f]) => f.l && f.r).map(([k]) => k);
  if (bothKeys.length) {
    const aggregated = unrecIssue ? bothKeys.filter((k) => unrecIssue.keys.includes(k)) : [];
    if (aggregated.length)
      result.issues.push({ ...unrecIssue, keys: aggregated });
    for (const k of bothKeys) {
      if (!aggregated.includes(k) && keyIssues.has(k))
        result.issues.push(keyIssues.get(k));
    }
  }
  const merged = mergeValues(left.value, right.value);
  if (!merged.valid) {
    if (aborted(result))
      return result;
    throw new Error(`Unmergable intersection. Error path: ${JSON.stringify(merged.mergeErrorPath)}`);
  }
  result.value = merged.data;
  return result;
}
var $ZodEnum = /* @__PURE__ */ $constructor("$ZodEnum", (inst, def) => {
  $ZodType.init(inst, def);
  const values = getEnumValues(def.entries);
  const valuesSet = new Set(values);
  inst._zod.values = valuesSet;
  defineLazyInternal(inst, "pattern", (zod) => {
    const patternValues = getEnumValues(zod.def.entries).filter((k) => propertyKeyTypes.has(typeof k));
    return new RegExp(patternValues.length ? `^(${patternValues.map((o) => escapeRegex(o.toString())).join("|")})$` : "^[^\\s\\S]$");
  });
  inst._zod.parse = (payload, _ctx) => {
    const input = payload.value;
    if (valuesSet.has(input)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values,
      input,
      inst
    });
    return payload;
  };
});
var $ZodLiteral = /* @__PURE__ */ $constructor("$ZodLiteral", (inst, def) => {
  $ZodType.init(inst, def);
  const values = new Set(def.values);
  inst._zod.values = values;
  defineLazyInternal(inst, "pattern", (zod) => {
    const vals = zod.def.values;
    return new RegExp(vals.length ? `^(${vals.map((o) => typeof o === "string" ? escapeRegex(o) : o ? escapeRegex(o.toString()) : String(o)).join("|")})$` : "^[^\\s\\S]$");
  });
  inst._zod.parse = (payload, _ctx) => {
    const input = payload.value;
    if (values.has(input)) {
      return payload;
    }
    payload.issues.push({
      code: "invalid_value",
      values: def.values,
      input,
      inst
    });
    return payload;
  };
});
var $ZodTransform = /* @__PURE__ */ $constructor("$ZodTransform", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "optional";
  globalConfig.memoizer?.guard(inst);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      throw new $ZodEncodeError(inst.constructor.name);
    }
    const _out = def.transform(payload.value, payload);
    if (ctx.async) {
      const output = _out instanceof Promise ? _out : Promise.resolve(_out);
      return output.then((output2) => {
        payload.value = output2;
        return payload;
      });
    }
    if (_out instanceof Promise) {
      throw new $ZodAsyncError();
    }
    payload.value = _out;
    return payload;
  };
});
function handleOptionalResult(payload, result) {
  payload.value = result.issues.length ? void 0 : result.value;
  return payload;
}
var $ZodOptional = /* @__PURE__ */ $constructor("$ZodOptional", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
  inst._zod.optout = "optional";
  defineLazyInternal(inst, "values", (zod) => {
    const values = zod.def.innerType._zod.values;
    return values ? /* @__PURE__ */ new Set([...values, void 0]) : void 0;
  });
  defineLazyInternal(inst, "pattern", (zod) => {
    const pattern = zod.def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)})?$`) : void 0;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === void 0) {
      if (def.innerType._zod.optin !== "defaulted")
        return payload;
      const result = def.innerType._zod.run({ value: payload.value, issues: [] }, ctx);
      if (result instanceof Promise)
        return result.then((result2) => handleOptionalResult(payload, result2));
      return handleOptionalResult(payload, result);
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodExactOptional = /* @__PURE__ */ $constructor("$ZodExactOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  defineLazyInternal(inst, "pattern", (zod) => zod.def.innerType._zod.pattern);
  inst._zod.parse = (payload, ctx) => {
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNullable = /* @__PURE__ */ $constructor("$ZodNullable", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
  defineLazyInternal(inst, "pattern", (zod) => {
    const pattern = zod.def.innerType._zod.pattern;
    return pattern ? new RegExp(`^(${cleanRegex(pattern.source)}|null)$`) : void 0;
  });
  defineLazyInternal(inst, "values", (zod) => {
    return zod.def.innerType._zod.values ? /* @__PURE__ */ new Set([...zod.def.innerType._zod.values, null]) : void 0;
  });
  inst._zod.parse = (payload, ctx) => {
    if (payload.value === null)
      return payload;
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodDefault = /* @__PURE__ */ $constructor("$ZodDefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "defaulted";
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    if (payload.value === void 0) {
      payload.value = def.defaultValue;
      return payload;
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result2) => handleDefaultResult(result2, def));
    }
    return handleDefaultResult(result, def);
  };
});
function handleDefaultResult(payload, def) {
  if (payload.value === void 0) {
    payload.value = def.defaultValue;
  }
  return payload;
}
var $ZodPrefault = /* @__PURE__ */ $constructor("$ZodPrefault", (inst, def) => {
  $ZodType.init(inst, def);
  inst._zod.optin = "defaulted";
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    if (payload.value === void 0) {
      payload.value = def.defaultValue;
    }
    return def.innerType._zod.run(payload, ctx);
  };
});
var $ZodNonOptional = /* @__PURE__ */ $constructor("$ZodNonOptional", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => {
    const v = zod.def.innerType._zod.values;
    return v ? new Set([...v].filter((x) => x !== void 0)) : void 0;
  });
  inst._zod.parse = (payload, ctx) => {
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then((result2) => handleNonOptionalResult(result2, inst));
    }
    return handleNonOptionalResult(result, inst);
  };
});
function handleNonOptionalResult(payload, inst) {
  if (!payload.issues.length && payload.value === void 0) {
    payload.issues.push({
      code: "invalid_type",
      expected: "nonoptional",
      input: payload.value,
      inst
    });
  }
  return payload;
}
function handleCatchResult(payload, result, def, ctx) {
  if (!result.issues.length) {
    payload.value = result.value;
    if (result.memo)
      payload.memo = true;
    return payload;
  }
  payload.value = def.catchValue({
    ...result,
    value: payload.value,
    error: {
      issues: result.issues.map((iss) => finalizeIssue(iss, ctx, config()))
    },
    input: payload.value
  });
  return payload;
}
var $ZodCatch = /* @__PURE__ */ $constructor("$ZodCatch", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType._zod.optin === "defaulted" ? "defaulted" : "optional");
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType._zod.optout);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    const result = def.innerType._zod.run({ value: payload.value, issues: [] }, ctx);
    if (result instanceof Promise) {
      return result.then((result2) => handleCatchResult(payload, result2, def, ctx));
    }
    return handleCatchResult(payload, result, def, ctx);
  };
});
var $ZodPipe = /* @__PURE__ */ $constructor("$ZodPipe", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "values", (zod) => zod.def.in._zod.values);
  defineLazyInternal(inst, "optin", (zod) => zod.def.in._zod.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.out._zod.optout);
  defineLazyInternal(inst, "propValues", (zod) => zod.def.in._zod.propValues);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      const right = def.out._zod.run(payload, ctx);
      if (right instanceof Promise) {
        return right.then((right2) => handlePipeResult(right2, def.in, ctx));
      }
      return handlePipeResult(right, def.in, ctx);
    }
    const left = def.in._zod.run(payload, ctx);
    if (left instanceof Promise) {
      return left.then((left2) => handlePipeResult(left2, def.out, ctx));
    }
    return handlePipeResult(left, def.out, ctx);
  };
});
function handlePipeResult(left, next, ctx) {
  if (left.issues.some((iss) => iss.code !== "unrecognized_keys")) {
    left.aborted = true;
    return left;
  }
  return next._zod.run({ value: left.value, issues: left.issues }, ctx);
}
var $ZodPreprocess = /* @__PURE__ */ $constructor("$ZodPreprocess", (inst, def) => {
  $ZodPipe.init(inst, def);
});
var $ZodReadonly = /* @__PURE__ */ $constructor("$ZodReadonly", (inst, def) => {
  $ZodType.init(inst, def);
  defineLazyInternal(inst, "propValues", (zod) => zod.def.innerType._zod.propValues);
  defineLazyInternal(inst, "values", (zod) => zod.def.innerType._zod.values);
  defineLazyInternal(inst, "optin", (zod) => zod.def.innerType?._zod?.optin);
  defineLazyInternal(inst, "optout", (zod) => zod.def.innerType?._zod?.optout);
  inst._zod.parse = (payload, ctx) => {
    if (ctx.direction === "backward") {
      return def.innerType._zod.run(payload, ctx);
    }
    const result = def.innerType._zod.run(payload, ctx);
    if (result instanceof Promise) {
      return result.then(handleReadonlyResult);
    }
    return handleReadonlyResult(result);
  };
});
function handleReadonlyResult(payload) {
  if (!payload.memo)
    payload.value = Object.freeze(payload.value);
  return payload;
}
var $ZodCustom = /* @__PURE__ */ $constructor("$ZodCustom", (inst, def) => {
  $ZodCheck.init(inst, def);
  $ZodType.init(inst, def);
  inst._zod.parse = (payload, _) => {
    return payload;
  };
  inst._zod.check = (payload) => {
    const input = payload.value;
    const r = def.fn(input);
    if (r instanceof Promise) {
      return r.then((r2) => handleRefineResult(r2, payload, input, inst));
    }
    handleRefineResult(r, payload, input, inst);
    return;
  };
});
function handleRefineResult(result, payload, input, inst) {
  if (!result) {
    const _iss = {
      code: "custom",
      input,
      inst,
      // incorporates params.error into issue reporting
      path: [...inst._zod.def.path ?? []],
      // incorporates params.error into issue reporting
      continue: !inst._zod.def.abort
      // params: inst._zod.def.params,
    };
    if (inst._zod.def.params)
      _iss.params = inst._zod.def.params;
    payload.issues.push(issue(_iss));
  }
}

// node_modules/zod/v4/core/memoizer.js
var $ZodCyclicError = class extends Error {
  constructor() {
    super(`Cannot parse a reference cycle that closes through a transform`);
    this.name = "ZodCyclicError";
  }
};
var STATE = "~memo";
var NO_ISSUES = [];
function isRef(value) {
  return value !== null && typeof value === "object";
}
function cloneIssues(issues) {
  return issues.map((iss) => iss.path ? { ...iss, path: iss.path.slice() } : { ...iss });
}
var recursive = /* @__PURE__ */ new WeakMap();
var NONE = 0;
var ASSUMED = 1;
var PROVEN = 2;
function isRecursive(inst, stack, resolve3) {
  const cached2 = recursive.get(inst);
  if (cached2 !== void 0)
    return cached2 ? PROVEN : NONE;
  if (stack.has(inst))
    return PROVEN;
  stack.add(inst);
  let result = NONE;
  const check = (child) => {
    if (result !== PROVEN && child?._zod) {
      const answer = isRecursive(child, stack, resolve3);
      if (answer > result)
        result = answer;
    }
  };
  const shape = (sh, spread) => {
    let answer = NONE;
    for (const key2 of Reflect.ownKeys(sh)) {
      const desc = Object.getOwnPropertyDescriptor(sh, key2);
      if (spread && !desc.enumerable)
        continue;
      const child = desc.get ? ASSUMED : desc.value?._zod ? isRecursive(desc.value, stack, resolve3) : NONE;
      if (child > answer)
        answer = child;
    }
    return answer;
  };
  const merge2 = (answer) => {
    if (answer > result)
      result = answer;
  };
  const def = inst._zod.def;
  const kind = def.type;
  switch (kind) {
    case "object": {
      const raw = rawShape(def);
      merge2(raw ? shape(raw, true) : ASSUMED);
      check(def.catchall);
      break;
    }
    case "array":
      check(def.element);
      break;
    case "tuple":
      for (const el of def.items)
        check(el);
      check(def.rest);
      break;
    case "record":
    case "map":
      check(def.keyType);
      check(def.valueType);
      break;
    case "set":
      check(def.valueType);
      break;
    case "union":
      for (const el of def.options)
        check(el);
      break;
    case "intersection":
      check(def.left);
      check(def.right);
      break;
    case "optional":
    case "nullable":
    case "default":
    case "prefault":
    case "catch":
    case "readonly":
    case "nonoptional":
    case "promise":
    case "success":
      check(def.innerType);
      break;
    case "pipe":
      check(def.in);
      check(def.out);
      break;
    case "function":
      check(def.input);
      check(def.output);
      break;
    // `$ZodLazy` caches its inner on the def, so a resolved edge is followed exactly
    case "lazy": {
      const inner = def._cachedInner ?? (resolve3 ? inst._zod.innerType : void 0);
      merge2(inner ? isRecursive(inner, stack, false) : ASSUMED);
      break;
    }
    // a leaf by choice: `parts` are regex fragments, not data positions
    case "template_literal":
    // leaves
    case "string":
    case "number":
    case "int":
    case "boolean":
    case "bigint":
    case "symbol":
    case "undefined":
    case "null":
    case "void":
    case "never":
    case "any":
    case "unknown":
    case "date":
    case "nan":
    case "enum":
    case "literal":
    case "file":
    case "transform":
    case "custom":
      break;
    default: {
      kind;
      for (const key2 in def) {
        const desc = Object.getOwnPropertyDescriptor(def, key2);
        if (!desc || desc.get)
          continue;
        const value = desc.value;
        if (!value || typeof value !== "object")
          continue;
        if (value._zod)
          check(value);
        else if (Array.isArray(value))
          for (const el of value)
            check(el);
      }
    }
  }
  stack.delete(inst);
  return settle(inst, result);
}
function settle(inst, answer) {
  if (answer !== ASSUMED)
    recursive.set(inst, answer === PROVEN);
  return answer;
}
function bucketFor(state, inst) {
  let bucket = state.buckets.get(inst);
  if (!bucket) {
    bucket = /* @__PURE__ */ new WeakMap();
    state.buckets.set(inst, bucket);
  }
  return bucket;
}
var handoff;
var open = [];
var memo = {
  alloc(_inst, payload, empty) {
    const bucket = handoff;
    if (!bucket)
      return empty;
    handoff = void 0;
    const entry = { value: empty, issues: null };
    bucket.set(payload.value, entry);
    open.push(entry);
    return empty;
  },
  guard(inst) {
    var _a3;
    (_a3 = inst._zod).deferred ?? (_a3.deferred = []);
    inst._zod.deferred.push(() => {
      const base = inst._zod.parse;
      const wrapped = (payload, ctx) => {
        if (ctx.direction !== "backward" && isBackEdge(ctx, payload.value))
          throw new $ZodCyclicError();
        return base(payload, ctx);
      };
      inst._zod.parse = wrapped;
      if (inst._zod.run === base)
        inst._zod.run = wrapped;
    });
  },
  attach(inst) {
    var _a3;
    let isRecursiveInst;
    let rechecked = false;
    let lastCtx;
    let lastBucket;
    (_a3 = inst._zod).deferred ?? (_a3.deferred = []);
    inst._zod.deferred.push(() => {
      const base = inst._zod.parse;
      const wrapped = (payload, ctx) => {
        if (isRecursiveInst === void 0) {
          const walked = isRecursive(inst, /* @__PURE__ */ new Set(), false);
          if (walked === NONE) {
            inst._zod.parse = base;
            if (inst._zod.run === wrapped)
              inst._zod.run = base;
            return base(payload, ctx);
          }
          if (walked === PROVEN || rechecked)
            isRecursiveInst = true;
          else
            rechecked = true;
        }
        const input = payload.value;
        if (!isRef(input))
          return base(payload, ctx);
        let state = ctx[STATE];
        if (!state) {
          state = { buckets: /* @__PURE__ */ new WeakMap(), backEdges: void 0 };
          ctx[STATE] = state;
        }
        let bucket;
        if (lastCtx === ctx) {
          bucket = lastBucket;
        } else {
          bucket = bucketFor(state, inst);
          lastCtx = ctx;
          lastBucket = bucket;
        }
        const hit = bucket.get(input);
        if (hit) {
          payload.value = hit.value;
          if (hit.issues) {
            if (hit.issues.length)
              payload.issues.push(...cloneIssues(hit.issues));
          } else {
            payload.memo = true;
            state.backEdges ?? (state.backEdges = /* @__PURE__ */ new WeakSet());
            state.backEdges.add(hit.value);
          }
          return payload;
        }
        handoff = bucket;
        const depth = open.length;
        const result = base(payload, ctx);
        handoff = void 0;
        const entry = open.length > depth ? open.pop() : void 0;
        if (result instanceof Promise) {
          return result.then((r) => {
            if (entry)
              entry.issues = r.issues.length ? cloneIssues(r.issues) : NO_ISSUES;
            return r;
          });
        }
        if (entry)
          entry.issues = result.issues.length ? cloneIssues(result.issues) : NO_ISSUES;
        return result;
      };
      inst._zod.parse = wrapped;
      if (inst._zod.run === base)
        inst._zod.run = wrapped;
    });
  }
};
function memoizer() {
  return memo;
}
function isBackEdge(ctx, value) {
  const backEdges = ctx[STATE]?.backEdges;
  return backEdges !== void 0 && isRef(value) && backEdges.has(value);
}

// node_modules/zod/v4/locales/en.js
var error = () => {
  const Sizable = {
    string: { unit: "characters", verb: "to have" },
    file: { unit: "bytes", verb: "to have" },
    array: { unit: "items", verb: "to have" },
    set: { unit: "items", verb: "to have" },
    map: { unit: "entries", verb: "to have" }
  };
  function getSizing(origin) {
    return Sizable[origin] ?? null;
  }
  const FormatDictionary = {
    regex: "input",
    email: "email address",
    url: "URL",
    emoji: "emoji",
    uuid: "UUID",
    uuidv4: "UUIDv4",
    uuidv6: "UUIDv6",
    nanoid: "nanoid",
    guid: "GUID",
    cuid: "cuid",
    cuid2: "cuid2",
    ulid: "ULID",
    xid: "XID",
    ksuid: "KSUID",
    datetime: "ISO datetime",
    date: "ISO date",
    time: "ISO time",
    duration: "ISO duration",
    ipv4: "IPv4 address",
    ipv6: "IPv6 address",
    mac: "MAC address",
    cidrv4: "IPv4 range",
    cidrv6: "IPv6 range",
    base64: "base64-encoded string",
    base64url: "base64url-encoded string",
    json_string: "JSON string",
    e164: "E.164 number",
    currency_code: "currency code",
    credit_card: "credit card number",
    iban: "IBAN",
    jwt: "JWT",
    template_literal: "input"
  };
  const TypeDictionary = {
    // Compatibility: "nan" -> "NaN" for display
    nan: "NaN"
    // All other type names omitted - they fall back to raw values via ?? operator
  };
  function getTypeName(type, input) {
    if (type === "number" && typeof input === "number" && !Number.isFinite(input)) {
      return String(input);
    }
    return TypeDictionary[type] ?? type;
  }
  return (issue2) => {
    switch (issue2.code) {
      case "invalid_type": {
        const expected = getTypeName(issue2.expected);
        const receivedType = parsedType(issue2.input);
        const received = getTypeName(receivedType, issue2.input);
        return `Invalid input: expected ${expected}, received ${received}`;
      }
      case "invalid_value":
        if (issue2.values.length === 1)
          return `Invalid input: expected ${stringifyPrimitive(issue2.values[0])}`;
        return `Invalid option: expected one of ${joinValues(issue2.values, "|")}`;
      case "too_big": {
        const adj = issue2.exact ? "exactly " : issue2.inclusive ? "<=" : "<";
        const sizing = getSizing(issue2.origin);
        if (sizing)
          return `Too big: expected ${issue2.origin ?? "value"} to have ${adj}${issue2.maximum.toString()} ${sizing.unit ?? "elements"}`;
        return `Too big: expected ${issue2.origin ?? "value"} to be ${adj}${issue2.maximum.toString()}`;
      }
      case "too_small": {
        const adj = issue2.exact ? "exactly " : issue2.inclusive ? ">=" : ">";
        const sizing = getSizing(issue2.origin);
        if (sizing) {
          return `Too small: expected ${issue2.origin} to have ${adj}${issue2.minimum.toString()} ${sizing.unit}`;
        }
        return `Too small: expected ${issue2.origin} to be ${adj}${issue2.minimum.toString()}`;
      }
      case "invalid_format": {
        const _issue = issue2;
        if (_issue.format === "starts_with") {
          return `Invalid string: must start with "${_issue.prefix}"`;
        }
        if (_issue.format === "ends_with")
          return `Invalid string: must end with "${_issue.suffix}"`;
        if (_issue.format === "includes")
          return `Invalid string: must include "${_issue.includes}"`;
        if (_issue.format === "regex")
          return `Invalid string: must match pattern ${_issue.pattern}`;
        return `Invalid ${FormatDictionary[_issue.format] ?? issue2.format}`;
      }
      case "not_multiple_of":
        return `Invalid number: must be a multiple of ${issue2.divisor}`;
      case "unrecognized_keys":
        return `Unrecognized key${issue2.keys.length > 1 ? "s" : ""}: ${joinValues(issue2.keys, ", ")}`;
      case "invalid_key":
        return `Invalid key in ${issue2.origin}`;
      case "invalid_union":
        if (issue2.options && Array.isArray(issue2.options) && issue2.options.length > 0) {
          const opts = issue2.options.map((o) => `'${o}'`).join(" | ");
          return `Invalid discriminator value. Expected ${opts}`;
        }
        if (issue2.inclusive === false) {
          return "Invalid input: more than one option matched";
        }
        return "Invalid input";
      case "invalid_element":
        return `Invalid value in ${issue2.origin}`;
      default:
        return `Invalid input`;
    }
  };
};
function en_default() {
  return {
    localeError: error()
  };
}

// node_modules/zod/v4/core/registries.js
var _a2;
var $ZodRegistry = class {
  constructor() {
    this._map = /* @__PURE__ */ new WeakMap();
    this._idmap = /* @__PURE__ */ new Map();
  }
  add(schema, ..._meta) {
    const meta2 = _meta[0];
    this._map.set(schema, meta2);
    if (meta2 && typeof meta2 === "object" && "id" in meta2) {
      this._idmap.set(meta2.id, schema);
    }
    return this;
  }
  clear() {
    this._map = /* @__PURE__ */ new WeakMap();
    this._idmap = /* @__PURE__ */ new Map();
    return this;
  }
  remove(schema) {
    const meta2 = this._map.get(schema);
    if (meta2 && typeof meta2 === "object" && "id" in meta2) {
      this._idmap.delete(meta2.id);
    }
    this._map.delete(schema);
    return this;
  }
  get(schema) {
    const p = schema._zod.parent;
    if (p) {
      const pm = { ...this.get(p) ?? {} };
      delete pm.id;
      const f = { ...pm, ...this._map.get(schema) };
      return Object.keys(f).length ? f : void 0;
    }
    return this._map.get(schema);
  }
  has(schema) {
    return this._map.has(schema);
  }
};
function registry() {
  return new $ZodRegistry();
}
(_a2 = globalThis).__zod_globalRegistry ?? (_a2.__zod_globalRegistry = registry());
var globalRegistry = globalThis.__zod_globalRegistry;

// node_modules/zod/v4/core/api.js
function snapshotChecks(def) {
  if (def.checks)
    def.checks = [...def.checks];
  return def;
}
// @__NO_SIDE_EFFECTS__
function _string(Class2, params) {
  return new Class2(snapshotChecks({ type: "string", ...normalizeParams(params) }));
}
// @__NO_SIDE_EFFECTS__
function _email(Class2, params) {
  return new Class2({
    type: "string",
    format: "email",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _guid(Class2, params) {
  return new Class2({
    type: "string",
    format: "guid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uuid(Class2, params) {
  return new Class2({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uuidv4(Class2, params) {
  return new Class2({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v4",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uuidv6(Class2, params) {
  return new Class2({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v6",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uuidv7(Class2, params) {
  return new Class2({
    type: "string",
    format: "uuid",
    check: "string_format",
    abort: false,
    version: "v7",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _url(Class2, params) {
  return new Class2({
    type: "string",
    format: "url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _emoji2(Class2, params) {
  return new Class2({
    type: "string",
    format: "emoji",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _nanoid(Class2, params) {
  return new Class2({
    type: "string",
    format: "nanoid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _cuid(Class2, params) {
  return new Class2({
    type: "string",
    format: "cuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _cuid2(Class2, params) {
  return new Class2({
    type: "string",
    format: "cuid2",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _ulid(Class2, params) {
  return new Class2({
    type: "string",
    format: "ulid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _xid(Class2, params) {
  return new Class2({
    type: "string",
    format: "xid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _ksuid(Class2, params) {
  return new Class2({
    type: "string",
    format: "ksuid",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _ipv4(Class2, params) {
  return new Class2({
    type: "string",
    format: "ipv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _ipv6(Class2, params) {
  return new Class2({
    type: "string",
    format: "ipv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _cidrv4(Class2, params) {
  return new Class2({
    type: "string",
    format: "cidrv4",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _cidrv6(Class2, params) {
  return new Class2({
    type: "string",
    format: "cidrv6",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _base64(Class2, params) {
  return new Class2({
    type: "string",
    format: "base64",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _base64url(Class2, params) {
  return new Class2({
    type: "string",
    format: "base64url",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _e164(Class2, params) {
  return new Class2({
    type: "string",
    format: "e164",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _jwt(Class2, params) {
  return new Class2({
    type: "string",
    format: "jwt",
    check: "string_format",
    abort: false,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _isoDateTime(Class2, params) {
  return new Class2({
    type: "string",
    format: "datetime",
    check: "string_format",
    offset: false,
    local: false,
    precision: null,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _isoDate(Class2, params) {
  return new Class2({
    type: "string",
    format: "date",
    check: "string_format",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _isoTime(Class2, params) {
  return new Class2({
    type: "string",
    format: "time",
    check: "string_format",
    precision: null,
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _isoDuration(Class2, params) {
  return new Class2({
    type: "string",
    format: "duration",
    check: "string_format",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _number(Class2, params) {
  return new Class2(snapshotChecks({ type: "number", checks: [], ...normalizeParams(params) }));
}
// @__NO_SIDE_EFFECTS__
function _int(Class2, params) {
  return new Class2({
    type: "number",
    check: "number_format",
    abort: false,
    format: "safeint",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _boolean(Class2, params) {
  return new Class2({
    type: "boolean",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _unknown(Class2) {
  return new Class2({
    type: "unknown"
  });
}
// @__NO_SIDE_EFFECTS__
function _never(Class2, params) {
  return new Class2({
    type: "never",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _lt(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
// @__NO_SIDE_EFFECTS__
function _lte(value, params) {
  return new $ZodCheckLessThan({
    check: "less_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
// @__NO_SIDE_EFFECTS__
function _gt(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: false
  });
}
// @__NO_SIDE_EFFECTS__
function _gte(value, params) {
  return new $ZodCheckGreaterThan({
    check: "greater_than",
    ...normalizeParams(params),
    value,
    inclusive: true
  });
}
// @__NO_SIDE_EFFECTS__
function _multipleOf(value, params) {
  return new $ZodCheckMultipleOf({
    check: "multiple_of",
    ...normalizeParams(params),
    value
  });
}
// @__NO_SIDE_EFFECTS__
function _maxLength(maximum, params) {
  const ch = new $ZodCheckMaxLength({
    check: "max_length",
    ...normalizeParams(params),
    maximum
  });
  return ch;
}
// @__NO_SIDE_EFFECTS__
function _minLength(minimum, params) {
  return new $ZodCheckMinLength({
    check: "min_length",
    ...normalizeParams(params),
    minimum
  });
}
// @__NO_SIDE_EFFECTS__
function _length(length, params) {
  return new $ZodCheckLengthEquals({
    check: "length_equals",
    ...normalizeParams(params),
    length
  });
}
// @__NO_SIDE_EFFECTS__
function _regex(pattern, params) {
  return new $ZodCheckRegex({
    check: "string_format",
    format: "regex",
    ...normalizeParams(params),
    pattern
  });
}
// @__NO_SIDE_EFFECTS__
function _lowercase(params) {
  return new $ZodCheckLowerCase({
    check: "string_format",
    format: "lowercase",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _uppercase(params) {
  return new $ZodCheckUpperCase({
    check: "string_format",
    format: "uppercase",
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _includes(includes, params) {
  return new $ZodCheckIncludes({
    check: "string_format",
    format: "includes",
    ...normalizeParams(params),
    includes
  });
}
// @__NO_SIDE_EFFECTS__
function _startsWith(prefix, params) {
  return new $ZodCheckStartsWith({
    check: "string_format",
    format: "starts_with",
    ...normalizeParams(params),
    prefix
  });
}
// @__NO_SIDE_EFFECTS__
function _endsWith(suffix, params) {
  return new $ZodCheckEndsWith({
    check: "string_format",
    format: "ends_with",
    ...normalizeParams(params),
    suffix
  });
}
// @__NO_SIDE_EFFECTS__
function _overwrite(tx) {
  return new $ZodCheckOverwrite({
    check: "overwrite",
    tx
  });
}
// @__NO_SIDE_EFFECTS__
function _normalize(form) {
  return /* @__PURE__ */ _overwrite((input) => input.normalize(form));
}
// @__NO_SIDE_EFFECTS__
function _trim() {
  return /* @__PURE__ */ _overwrite((input) => input.trim());
}
// @__NO_SIDE_EFFECTS__
function _toLowerCase() {
  return /* @__PURE__ */ _overwrite((input) => input.toLowerCase());
}
// @__NO_SIDE_EFFECTS__
function _toUpperCase() {
  return /* @__PURE__ */ _overwrite((input) => input.toUpperCase());
}
// @__NO_SIDE_EFFECTS__
function _slugify() {
  return /* @__PURE__ */ _overwrite((input) => slugify(input));
}
// @__NO_SIDE_EFFECTS__
function _array(Class2, element, params) {
  return new Class2({
    type: "array",
    element,
    // get element() {
    //   return element;
    // },
    ...normalizeParams(params)
  });
}
// @__NO_SIDE_EFFECTS__
function _refine(Class2, fn, _params) {
  const schema = new Class2({
    type: "custom",
    check: "custom",
    fn,
    ...normalizeParams(_params)
  });
  return schema;
}
// @__NO_SIDE_EFFECTS__
function _superRefine(fn, params) {
  const ch = /* @__PURE__ */ _check((payload) => {
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(issue(issue2, payload.value, ch._zod.def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        if (!("input" in _issue))
          _issue.input = payload.value;
        _issue.inst ?? (_issue.inst = ch);
        _issue.continue ?? (_issue.continue = !ch._zod.def.abort);
        payload.issues.push(issue(_issue));
      }
    };
    return fn(payload.value, payload);
  }, params);
  return ch;
}
// @__NO_SIDE_EFFECTS__
function _check(fn, params) {
  const ch = new $ZodCheck({
    check: "custom",
    ...normalizeParams(params)
  });
  ch._zod.check = fn;
  return ch;
}

// node_modules/zod/v4/core/to-json-schema.js
function assignProps(target, ...sources) {
  for (const source of sources) {
    for (const key2 of Reflect.ownKeys(source)) {
      if (Object.prototype.propertyIsEnumerable.call(source, key2)) {
        assignProp(target, key2, source[key2]);
      }
    }
  }
  return target;
}
function initializeContext(params) {
  let target = params?.target ?? "draft-2020-12";
  if (target === "draft-4")
    target = "draft-04";
  if (target === "draft-7")
    target = "draft-07";
  return {
    processors: params.processors ?? {},
    metadataRegistry: params?.metadata ?? globalRegistry,
    target,
    unrepresentable: params?.unrepresentable ?? "throw",
    override: params?.override ?? (() => {
    }),
    io: params?.io ?? "output",
    counter: 0,
    seen: /* @__PURE__ */ new Map(),
    sharedDefsExtractedFor: void 0,
    sharedEmitDoneFor: void 0,
    cycles: params?.cycles ?? "ref",
    reused: params?.reused ?? "inline",
    intersections: [],
    deferred: [],
    external: params?.external ?? void 0
  };
}
function handleUnrepresentable(schema, ctx, json, params, message) {
  const result = typeof ctx.unrepresentable === "function" ? ctx.unrepresentable({ zodSchema: schema, path: params.path, message }) : ctx.unrepresentable;
  if (result === "any")
    return false;
  if (result === void 0 || result === "throw")
    throw new Error(message);
  Object.assign(json, result);
  return true;
}
function processSchema(schema, ctx, _params = { path: [], schemaPath: [] }) {
  var _a3;
  const def = schema._zod.def;
  const seen = ctx.seen.get(schema);
  if (seen) {
    seen.count++;
    const isCycle = _params.schemaPath.includes(schema);
    if (isCycle) {
      seen.cycle = _params.path;
    }
    return seen.schema;
  }
  const result = { schema: {}, count: 1, cycle: void 0, path: _params.path };
  ctx.seen.set(schema, result);
  ctx.sharedDefsExtractedFor = void 0;
  ctx.sharedEmitDoneFor = void 0;
  const overrideSchema = schema._zod.toJSONSchema?.();
  if (overrideSchema) {
    result.schema = overrideSchema;
  } else {
    const params = {
      ..._params,
      schemaPath: [..._params.schemaPath, schema],
      path: _params.path
    };
    if (schema._zod.processJSONSchema) {
      schema._zod.processJSONSchema(ctx, result.schema, params);
    } else {
      const _json = result.schema;
      const processor = ctx.processors[def.type];
      if (!processor) {
        throw new Error(`[toJSONSchema]: Non-representable type encountered: ${def.type}`);
      }
      processor(schema, ctx, _json, params);
    }
    const parent = schema._zod.parent;
    if (parent) {
      if (!result.ref)
        result.ref = parent;
      processSchema(parent, ctx, params);
      ctx.seen.get(parent).isParent = true;
    }
  }
  const meta2 = ctx.metadataRegistry.get(schema);
  if (meta2)
    assignProps(result.schema, meta2);
  if (ctx.io === "input" && isTransforming(schema)) {
    delete result.schema.examples;
    delete result.schema.default;
  }
  if (ctx.io === "input" && "_prefault" in result.schema)
    (_a3 = result.schema).default ?? (_a3.default = result.schema._prefault);
  delete result.schema._prefault;
  const _result = ctx.seen.get(schema);
  return _result.schema;
}
function encodeJSONPointerSegment(segment) {
  return segment.replace(/~/g, "~0").replace(/\//g, "~1");
}
function extractDefs(ctx, schema) {
  const root = ctx.seen.get(schema);
  if (!root)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  if (ctx.external && ctx.sharedDefsExtractedFor === ctx.external)
    return;
  const idToSchema = /* @__PURE__ */ new Map();
  for (const entry of ctx.seen.entries()) {
    const id = ctx.metadataRegistry.get(entry[0])?.id;
    if (id) {
      const existing = idToSchema.get(id);
      if (existing && existing !== entry[0]) {
        throw new Error(`Duplicate schema id "${id}" detected during JSON Schema conversion. Two different schemas cannot share the same id when converted together.`);
      }
      idToSchema.set(id, entry[0]);
    }
  }
  const makeURI = (entry) => {
    const defsSegment = ctx.target === "draft-2020-12" ? "$defs" : "definitions";
    if (ctx.external) {
      const externalId = ctx.external.registry.get(entry[0])?.id;
      const uriGenerator = ctx.external.uri ?? ((id2) => id2);
      if (externalId) {
        return { ref: uriGenerator(externalId) };
      }
      const id = entry[1].defId ?? entry[1].schema.id ?? `schema${ctx.counter++}`;
      entry[1].defId = id;
      return { defId: id, ref: `${uriGenerator("__shared")}#/${defsSegment}/${encodeJSONPointerSegment(id)}` };
    }
    const uriPrefix = `#`;
    const defUriPrefix = `${uriPrefix}/${defsSegment}/`;
    if (entry[1] === root && !entry[1].schema.id) {
      return { ref: uriPrefix };
    }
    const defId = entry[1].schema.id ?? `__schema${ctx.counter++}`;
    return { defId, ref: defUriPrefix + encodeJSONPointerSegment(defId) };
  };
  const extractToDef = (entry) => {
    if (entry[1].schema.$ref) {
      return;
    }
    const seen = entry[1];
    const { ref, defId } = makeURI(entry);
    seen.def = { ...seen.schema };
    if (defId)
      seen.defId = defId;
    const schema2 = seen.schema;
    for (const key2 in schema2) {
      delete schema2[key2];
    }
    schema2.$ref = ref;
  };
  if (ctx.cycles === "throw") {
    for (const entry of ctx.seen.entries()) {
      const seen = entry[1];
      if (seen.cycle) {
        throw new Error(`Cycle detected: #/${seen.cycle?.join("/")}/<root>

Set the \`cycles\` parameter to \`"ref"\` to resolve cyclical schemas with defs.`);
      }
    }
  }
  for (const entry of ctx.seen.entries()) {
    const seen = entry[1];
    if (schema === entry[0]) {
      extractToDef(entry);
      continue;
    }
    if (ctx.external) {
      const ext = ctx.external.registry.get(entry[0])?.id;
      if (schema !== entry[0] && ext) {
        extractToDef(entry);
        continue;
      }
    }
    const id = ctx.metadataRegistry.get(entry[0])?.id;
    if (id) {
      extractToDef(entry);
      continue;
    }
    if (seen.cycle) {
      extractToDef(entry);
      continue;
    }
    if (seen.count > 1) {
      if (ctx.reused === "ref") {
        extractToDef(entry);
      }
    }
  }
  if (ctx.external)
    ctx.sharedDefsExtractedFor = ctx.external;
}
function compactTypeUnion(schema) {
  const options = schema.anyOf;
  if (!Array.isArray(options) || options.length === 0 || schema.type !== void 0)
    return;
  const types = [];
  for (const option of options) {
    if (!option || typeof option !== "object")
      return;
    compactTypeUnion(option);
    const keys = Object.keys(option);
    if (keys.length !== 1 || keys[0] !== "type")
      return;
    const type = option.type;
    for (const member of Array.isArray(type) ? type : [type]) {
      if (typeof member !== "string")
        return;
      if (!types.includes(member))
        types.push(member);
    }
  }
  delete schema.anyOf;
  schema.type = types.length === 1 ? types[0] : types;
}
var FOLDABLE_KEYS = /* @__PURE__ */ new Set(["type", "properties", "required", "additionalProperties"]);
var UNION_KEYS = ["oneOf", "anyOf"];
function undeclaredConstraint(member) {
  const extra = member.additionalProperties;
  if (extra === void 0 || extra === false || typeof extra !== "object" || extra === null)
    return null;
  return Object.keys(extra).length ? extra : null;
}
function foldObjects(members2) {
  const objects = [];
  for (const member of members2) {
    if (typeof member !== "object" || member.type !== "object")
      return null;
    for (const key2 in member) {
      if (!FOLDABLE_KEYS.has(key2))
        return null;
    }
    objects.push(member);
  }
  const properties = {};
  const required2 = /* @__PURE__ */ new Set();
  for (const object2 of objects) {
    for (const key2 in object2.properties) {
      if (Object.prototype.hasOwnProperty.call(properties, key2))
        continue;
      const parts = [];
      for (const other of objects) {
        const part = other.properties?.[key2] ?? undeclaredConstraint(other);
        if (part === null || part === void 0)
          continue;
        if (!parts.some((seen) => JSON.stringify(seen) === JSON.stringify(part)))
          parts.push(part);
      }
      const merged = parts.length === 1 ? parts[0] : foldObjects(parts) ?? { allOf: parts };
      assignProp(properties, key2, merged);
    }
    for (const key2 of object2.required ?? [])
      required2.add(key2);
  }
  const folded = { type: "object", properties };
  if (required2.size)
    folded.required = [...required2];
  if (objects.every((object2) => object2.additionalProperties === false)) {
    folded.additionalProperties = false;
  } else {
    const constraints = [];
    for (const object2 of objects) {
      const constraint = undeclaredConstraint(object2);
      if (constraint && !constraints.some((seen) => JSON.stringify(seen) === JSON.stringify(constraint)))
        constraints.push(constraint);
    }
    if (constraints.length === 1)
      folded.additionalProperties = constraints[0];
    else if (constraints.length > 1)
      folded.additionalProperties = { allOf: constraints };
  }
  return folded;
}
function foldIntersection(json) {
  const allOf = json.allOf;
  if (!Array.isArray(allOf) || allOf.length < 2)
    return;
  for (const key2 of FOLDABLE_KEYS)
    if (key2 in json)
      return;
  const unions = allOf.filter((m) => UNION_KEYS.some((k) => Array.isArray(m[k])));
  let folded = null;
  if (!unions.length) {
    folded = foldObjects(allOf);
  } else {
    const union2 = unions[0];
    const keyword = UNION_KEYS.find((k) => Array.isArray(union2[k]));
    if (Object.keys(union2).length !== 1)
      return;
    const rest = allOf.filter((m) => m !== union2);
    const branches = union2[keyword].map((branch) => foldObjects([...rest, branch]));
    if (branches.some((b) => !b))
      return;
    folded = { [keyword]: branches };
  }
  if (!folded)
    return;
  delete json.allOf;
  assignProps(json, folded);
}
function finalize(ctx, schema) {
  const root = ctx.seen.get(schema);
  if (!root)
    throw new Error("Unprocessed schema. This is a bug in Zod.");
  const flattenRef = (zodSchema) => {
    const seen = ctx.seen.get(zodSchema);
    if (seen.ref === null)
      return;
    const schema2 = seen.def ?? seen.schema;
    const _cached = { ...schema2 };
    const ref = seen.ref;
    seen.ref = null;
    if (ref) {
      flattenRef(ref);
      const refSeen = ctx.seen.get(ref);
      const refSchema = refSeen.schema;
      if (refSchema.$ref && (ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0")) {
        schema2.allOf = schema2.allOf ?? [];
        schema2.allOf.push(refSchema);
      } else {
        assignProps(schema2, refSchema);
      }
      assignProps(schema2, _cached);
      const isParentRef = zodSchema._zod.parent === ref;
      if (isParentRef) {
        for (const key2 in schema2) {
          if (key2 === "$ref" || key2 === "allOf")
            continue;
          if (!(key2 in _cached)) {
            delete schema2[key2];
          }
        }
      }
      if (refSchema.$ref && refSeen.def) {
        for (const key2 in schema2) {
          if (key2 === "$ref" || key2 === "allOf")
            continue;
          if (key2 in refSeen.def && JSON.stringify(schema2[key2]) === JSON.stringify(refSeen.def[key2])) {
            delete schema2[key2];
          }
        }
      }
    }
    const parent = zodSchema._zod.parent;
    if (parent && parent !== ref) {
      flattenRef(parent);
      const parentSeen = ctx.seen.get(parent);
      if (parentSeen?.schema.$ref) {
        schema2.$ref = parentSeen.schema.$ref;
        if (parentSeen.def) {
          for (const key2 in schema2) {
            if (key2 === "$ref" || key2 === "allOf")
              continue;
            if (key2 in parentSeen.def && JSON.stringify(schema2[key2]) === JSON.stringify(parentSeen.def[key2])) {
              delete schema2[key2];
            }
          }
        }
      }
    }
    ctx.override({
      zodSchema,
      jsonSchema: schema2,
      path: seen.path ?? []
    });
  };
  if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
    for (const entry of [...ctx.seen.entries()].reverse()) {
      flattenRef(entry[0]);
    }
    if (ctx.target !== "openapi-3.0") {
      for (const entry of ctx.seen.entries()) {
        compactTypeUnion(entry[1].def ?? entry[1].schema);
      }
    }
    for (const rewrite of ctx.deferred)
      rewrite();
    if (ctx.intersections.length) {
      const carriers = /* @__PURE__ */ new Map();
      for (const seen of ctx.seen.values()) {
        for (const json of [seen.schema, seen.def]) {
          const allOf = json?.allOf;
          if (!Array.isArray(allOf))
            continue;
          const existing = carriers.get(allOf);
          if (existing)
            existing.push(json);
          else
            carriers.set(allOf, [json]);
        }
      }
      for (const allOf of ctx.intersections) {
        for (const json of carriers.get(allOf) ?? [])
          foldIntersection(json);
      }
    }
  }
  const result = {};
  if (ctx.target === "draft-2020-12") {
    result.$schema = "https://json-schema.org/draft/2020-12/schema";
  } else if (ctx.target === "draft-07") {
    result.$schema = "http://json-schema.org/draft-07/schema#";
  } else if (ctx.target === "draft-04") {
    result.$schema = "http://json-schema.org/draft-04/schema#";
  } else if (ctx.target === "openapi-3.0") {
  } else {
  }
  if (ctx.external?.uri) {
    const id = ctx.external.registry.get(schema)?.id;
    if (!id)
      throw new Error("Schema is missing an `id` property");
    result.$id = ctx.external.uri(id);
  }
  assignProps(result, root.defId ? root.schema : root.def ?? root.schema);
  const rootMetaId = ctx.metadataRegistry.get(schema)?.id;
  if (rootMetaId !== void 0 && result.id === rootMetaId)
    delete result.id;
  const defs = ctx.external?.defs ?? {};
  if (!ctx.external || ctx.sharedEmitDoneFor !== ctx.external) {
    for (const entry of ctx.seen.entries()) {
      const seen = entry[1];
      if (seen.def && seen.defId) {
        if (seen.def.id === seen.defId)
          delete seen.def.id;
        assignProp(defs, seen.defId, seen.def);
      }
    }
  }
  if (ctx.external)
    ctx.sharedEmitDoneFor = ctx.external;
  if (ctx.external) {
  } else {
    if (Object.keys(defs).length > 0) {
      if (ctx.target === "draft-2020-12") {
        result.$defs = defs;
      } else {
        result.definitions = defs;
      }
    }
  }
  try {
    const finalized = JSON.parse(JSON.stringify(result));
    Object.defineProperty(finalized, "~standard", {
      value: {
        ...schema["~standard"],
        jsonSchema: {
          input: createStandardJSONSchemaMethod(schema, "input", ctx.processors),
          output: createStandardJSONSchemaMethod(schema, "output", ctx.processors)
        }
      },
      enumerable: false,
      writable: false
    });
    return finalized;
  } catch (_err) {
    throw new Error("Error converting schema to JSON.");
  }
}
function isTransforming(_schema, _ctx) {
  const ctx = _ctx ?? { seen: /* @__PURE__ */ new Set() };
  if (ctx.seen.has(_schema))
    return false;
  ctx.seen.add(_schema);
  const def = _schema._zod.def;
  if (def.type === "transform")
    return true;
  if (def.type === "array")
    return isTransforming(def.element, ctx);
  if (def.type === "set")
    return isTransforming(def.valueType, ctx);
  if (def.type === "lazy")
    return isTransforming(def.getter(), ctx);
  if (def.type === "promise" || def.type === "optional" || def.type === "nonoptional" || def.type === "nullable" || def.type === "readonly" || def.type === "default" || def.type === "prefault" || def.type === "catch") {
    return isTransforming(def.innerType, ctx);
  }
  if (def.type === "intersection") {
    return isTransforming(def.left, ctx) || isTransforming(def.right, ctx);
  }
  if (def.type === "record" || def.type === "map") {
    return isTransforming(def.keyType, ctx) || isTransforming(def.valueType, ctx);
  }
  if (def.type === "pipe") {
    if (_schema._zod.traits.has("$ZodCodec"))
      return true;
    return isTransforming(def.in, ctx) || isTransforming(def.out, ctx);
  }
  if (def.type === "object") {
    for (const key2 in def.shape) {
      if (isTransforming(def.shape[key2], ctx))
        return true;
    }
    return false;
  }
  if (def.type === "union") {
    for (const option of def.options) {
      if (isTransforming(option, ctx))
        return true;
    }
    return false;
  }
  if (def.type === "tuple") {
    for (const item of def.items) {
      if (isTransforming(item, ctx))
        return true;
    }
    if (def.rest && isTransforming(def.rest, ctx))
      return true;
    return false;
  }
  return false;
}
var createToJSONSchemaMethod = (schema, processors = {}) => (params) => {
  const ctx = initializeContext({ ...params, processors });
  processSchema(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};
var createStandardJSONSchemaMethod = (schema, io, processors = {}) => (params) => {
  const { libraryOptions, target } = params ?? {};
  const ctx = initializeContext({ ...libraryOptions ?? {}, target, io, processors });
  processSchema(schema, ctx);
  extractDefs(ctx, schema);
  return finalize(ctx, schema);
};

// node_modules/zod/v4/core/json-schema-processors.js
var narrowMin = (agg, key2, value) => {
  if (agg[key2] === void 0 || value > agg[key2])
    agg[key2] = value;
};
var narrowMax = (agg, key2, value) => {
  if (agg[key2] === void 0 || value < agg[key2])
    agg[key2] = value;
};
var narrowBoth = (agg, value) => {
  narrowMin(agg, "minimum", value);
  narrowMax(agg, "maximum", value);
};
var addDivisor = (agg, value) => {
  agg.multipleOf ?? (agg.multipleOf = []);
  if (!agg.multipleOf.includes(value))
    agg.multipleOf.push(value);
};
var addPattern = (agg, pattern) => {
  agg.patterns ?? (agg.patterns = /* @__PURE__ */ new Set());
  agg.patterns.add(pattern);
};
var intersectMime = (agg, mime) => {
  agg.mime = agg.mime ? agg.mime.filter((m) => mime.includes(m)) : [...mime];
};
var setFormat = (agg, format) => {
  agg.format = format;
  if (format.includes("int"))
    agg.isInt = true;
};
var minContributor = (agg, def) => narrowMin(agg, "minimum", def.minimum);
var maxContributor = (agg, def) => narrowMax(agg, "maximum", def.maximum);
var formatContributor = (ranges) => (agg, def) => {
  setFormat(agg, def.format);
  const [minimum, maximum] = ranges[def.format];
  narrowMin(agg, "minimum", minimum);
  narrowMax(agg, "maximum", maximum);
};
var contributors = {
  greater_than: (agg, def) => narrowMin(agg, def.inclusive ? "minimum" : "exclusiveMinimum", def.value),
  less_than: (agg, def) => narrowMax(agg, def.inclusive ? "maximum" : "exclusiveMaximum", def.value),
  multiple_of: (agg, def) => addDivisor(agg, def.value),
  number_format: formatContributor(NUMBER_FORMAT_RANGES),
  bigint_format: formatContributor(BIGINT_FORMAT_RANGES),
  min_length: minContributor,
  max_length: maxContributor,
  length_equals: (agg, def) => narrowBoth(agg, def.length),
  min_size: minContributor,
  max_size: maxContributor,
  size_equals: (agg, def) => narrowBoth(agg, def.size),
  string_format: (agg, def) => {
    setFormat(agg, def.format);
    if (def.pattern)
      addPattern(agg, def.pattern);
    if (def.format === "base64" || def.format === "base64url")
      agg.contentEncoding = def.format;
    if (def.local || def.precision === -1)
      agg.laxFormat = true;
  },
  mime_type: (agg, def) => intersectMime(agg, def.mime)
};
function aggregateChecks(schema) {
  const agg = {};
  const def = schema._zod.def;
  const list = schema._zod.traits.has("$ZodCheck") ? [schema, ...def.checks ?? []] : def.checks ?? [];
  for (const ch of list)
    contributors[ch._zod.def.check]?.(agg, ch._zod.def);
  const bag = schema._zod.bag;
  if (bag.minimum !== void 0)
    narrowMin(agg, "minimum", bag.minimum);
  if (bag.exclusiveMinimum !== void 0)
    narrowMin(agg, "exclusiveMinimum", bag.exclusiveMinimum);
  if (bag.maximum !== void 0)
    narrowMax(agg, "maximum", bag.maximum);
  if (bag.exclusiveMaximum !== void 0)
    narrowMax(agg, "exclusiveMaximum", bag.exclusiveMaximum);
  if (bag.multipleOf !== void 0)
    addDivisor(agg, bag.multipleOf);
  if (bag.format !== void 0) {
    agg.format ?? (agg.format = bag.format);
    if (bag.format.includes("int"))
      agg.isInt = true;
  }
  if (bag.mime)
    intersectMime(agg, bag.mime);
  for (const pattern of bag.patterns ?? [])
    addPattern(agg, pattern);
  return agg;
}
var formatMap = {
  guid: "uuid",
  url: "uri",
  datetime: "date-time",
  json_string: "json-string",
  regex: ""
  // do not set
};
var exactPatterns = /* @__PURE__ */ new Map([
  [base64Charset, base64],
  [base64urlCharset, base64url]
]);
var exactPattern = (p) => exactPatterns.get(p) ?? p;
var stringProcessor = (schema, ctx, _json, _params) => {
  const json = _json;
  json.type = "string";
  const { minimum, maximum, format, patterns, contentEncoding, laxFormat } = aggregateChecks(schema);
  if (typeof minimum === "number")
    json.minLength = minimum;
  if (typeof maximum === "number")
    json.maxLength = maximum;
  if (format) {
    json.format = formatMap[format] ?? format;
    if (json.format === "")
      delete json.format;
    if (format === "time" || laxFormat) {
      delete json.format;
    }
  }
  if (contentEncoding)
    json.contentEncoding = contentEncoding;
  if (patterns && patterns.size > 0) {
    const patternList = [...patterns].map(exactPattern);
    if (patternList.length === 1)
      json.pattern = patternList[0].source;
    else if (patternList.length > 1) {
      json.allOf = [
        ...patternList.map((regex) => ({
          ...ctx.target === "draft-07" || ctx.target === "draft-04" || ctx.target === "openapi-3.0" ? { type: "string" } : {},
          pattern: regex.source
        }))
      ];
    }
  }
};
var numberProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const { minimum, maximum, multipleOf, exclusiveMaximum, exclusiveMinimum, isInt } = aggregateChecks(schema);
  json.type = isInt ? "integer" : "number";
  const exMin = typeof exclusiveMinimum === "number" && exclusiveMinimum >= (minimum ?? Number.NEGATIVE_INFINITY);
  const exMax = typeof exclusiveMaximum === "number" && exclusiveMaximum <= (maximum ?? Number.POSITIVE_INFINITY);
  const legacy = ctx.target === "draft-04" || ctx.target === "openapi-3.0";
  if (exMin) {
    if (legacy) {
      json.minimum = exclusiveMinimum;
      json.exclusiveMinimum = true;
    } else {
      json.exclusiveMinimum = exclusiveMinimum;
    }
  } else if (typeof minimum === "number") {
    json.minimum = minimum;
  }
  if (exMax) {
    if (legacy) {
      json.maximum = exclusiveMaximum;
      json.exclusiveMaximum = true;
    } else {
      json.exclusiveMaximum = exclusiveMaximum;
    }
  } else if (typeof maximum === "number") {
    json.maximum = maximum;
  }
  if (multipleOf) {
    const divisors = /* @__PURE__ */ new Set();
    for (const divisor of multipleOf) {
      if (Number.isFinite(divisor) && divisor !== 0)
        divisors.add(Math.abs(divisor));
      else
        handleUnrepresentable(schema, ctx, json, params, `A multipleOf divisor of ${divisor} cannot be represented in JSON Schema`);
    }
    const [first, ...rest] = divisors;
    if (first !== void 0)
      json.multipleOf = first;
    if (rest.length)
      json.allOf = [...json.allOf ?? [], ...rest.map((m) => ({ multipleOf: m }))];
  }
};
var booleanProcessor = (_schema, _ctx, json, _params) => {
  json.type = "boolean";
};
var bigintProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "BigInt cannot be represented in JSON Schema");
};
var symbolProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Symbols cannot be represented in JSON Schema");
};
var nullProcessor = (_schema, ctx, json, _params) => {
  if (ctx.target === "openapi-3.0") {
    json.type = "string";
    json.nullable = true;
    json.enum = [null];
  } else {
    json.type = "null";
  }
};
var undefinedProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Undefined cannot be represented in JSON Schema");
};
var voidProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Void cannot be represented in JSON Schema");
};
var neverProcessor = (_schema, _ctx, json, _params) => {
  json.not = {};
};
var anyProcessor = (_schema, _ctx, _json, _params) => {
};
var unknownProcessor = (_schema, _ctx, _json, _params) => {
};
var dateProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Date cannot be represented in JSON Schema");
};
var enumProcessor = (schema, _ctx, json, _params) => {
  const def = schema._zod.def;
  const values = getEnumValues(def.entries);
  if (values.length === 0) {
    json.not = {};
    return;
  }
  if (values.every((v) => typeof v === "number"))
    json.type = "number";
  if (values.every((v) => typeof v === "string"))
    json.type = "string";
  json.enum = values;
};
var literalProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  if (def.values.length === 0) {
    json.not = {};
    return;
  }
  const vals = [];
  for (const val of def.values) {
    if (val === void 0) {
      if (handleUnrepresentable(schema, ctx, json, params, "Literal `undefined` cannot be represented in JSON Schema"))
        return;
    } else if (typeof val === "bigint") {
      if (handleUnrepresentable(schema, ctx, json, params, "BigInt literals cannot be represented in JSON Schema"))
        return;
      vals.push(Number(val));
    } else {
      vals.push(val);
    }
  }
  if (vals.length === 0) {
  } else if (vals.length === 1) {
    const val = vals[0];
    json.type = val === null ? "null" : typeof val;
    if (ctx.target === "draft-04" || ctx.target === "openapi-3.0") {
      json.enum = [val];
    } else {
      json.const = val;
    }
  } else {
    if (vals.every((v) => typeof v === "number"))
      json.type = "number";
    if (vals.every((v) => typeof v === "string"))
      json.type = "string";
    if (vals.every((v) => typeof v === "boolean"))
      json.type = "boolean";
    if (vals.every((v) => v === null))
      json.type = "null";
    json.enum = vals;
  }
};
var nanProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "NaN cannot be represented in JSON Schema");
};
var templateLiteralProcessor = (schema, _ctx, json, _params) => {
  const _json = json;
  const pattern = schema._zod.pattern;
  if (!pattern)
    throw new Error("Pattern not found in template literal");
  _json.type = "string";
  _json.pattern = pattern.source;
};
var fileProcessor = (schema, _ctx, json, _params) => {
  const _json = json;
  _json.type = "string";
  _json.format = "binary";
  _json.contentEncoding = "binary";
  const { minimum, maximum, mime } = aggregateChecks(schema);
  if (minimum !== void 0)
    _json.minLength = minimum;
  if (maximum !== void 0)
    _json.maxLength = maximum;
  if (!mime)
    return;
  if (mime.length === 0)
    _json.not = {};
  else if (mime.length === 1)
    _json.contentMediaType = mime[0];
  else
    _json.anyOf = mime.map((m) => ({ contentMediaType: m }));
};
var successProcessor = (_schema, _ctx, json, _params) => {
  json.type = "boolean";
};
var customProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Custom types cannot be represented in JSON Schema");
};
var functionProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Function types cannot be represented in JSON Schema");
};
var transformProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Transforms cannot be represented in JSON Schema");
};
var mapProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Map cannot be represented in JSON Schema");
};
var setProcessor = (schema, ctx, json, params) => {
  handleUnrepresentable(schema, ctx, json, params, "Set cannot be represented in JSON Schema");
};
var arrayProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  const { minimum, maximum } = aggregateChecks(schema);
  if (typeof minimum === "number")
    json.minItems = minimum;
  if (typeof maximum === "number")
    json.maxItems = maximum;
  json.type = "array";
  json.items = processSchema(def.element, ctx, {
    ...params,
    path: [...params.path, "items"]
  });
};
function inputOptin(schema) {
  const def = schema._zod.def;
  if (def.type === "pipe" && def.in._zod.traits.has("$ZodTransform")) {
    return inputOptin(def.out);
  }
  if (def.type === "catch") {
    return inputOptin(def.innerType);
  }
  return schema._zod.optin;
}
var objectProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  const shape = def.shape;
  const symbolKeys = Object.getOwnPropertySymbols(shape);
  if (symbolKeys.length && handleUnrepresentable(schema, ctx, json, params, "Symbol keys cannot be represented in JSON Schema")) {
    return;
  }
  json.type = "object";
  json.properties = {};
  for (const key2 in shape) {
    assignProp(json.properties, key2, processSchema(shape[key2], ctx, {
      ...params,
      path: [...params.path, "properties", key2]
    }));
  }
  const requiredKeys = [];
  for (const key2 of Object.keys(shape)) {
    const field = def.shape[key2];
    if (ctx.io === "input" ? inputOptin(field) === void 0 : field._zod.optout === void 0) {
      requiredKeys.push(key2);
    }
  }
  if (requiredKeys.length > 0) {
    json.required = requiredKeys;
  }
  if (def.catchall?._zod.def.type === "never") {
    json.additionalProperties = false;
  } else if (!def.catchall) {
    if (ctx.io === "output")
      json.additionalProperties = false;
  } else if (def.catchall) {
    json.additionalProperties = processSchema(def.catchall, ctx, {
      ...params,
      path: [...params.path, "additionalProperties"]
    });
  }
};
var unionProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const isExclusive = def.inclusive === false;
  const options = def.options.map((x, i) => processSchema(x, ctx, {
    ...params,
    path: [...params.path, isExclusive ? "oneOf" : "anyOf", i]
  }));
  if (isExclusive) {
    json.oneOf = options;
  } else {
    json.anyOf = options;
  }
};
var intersectionProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const a = processSchema(def.left, ctx, {
    ...params,
    path: [...params.path, "allOf", 0]
  });
  const b = processSchema(def.right, ctx, {
    ...params,
    path: [...params.path, "allOf", 1]
  });
  const isSimpleIntersection = (val) => "allOf" in val && Object.keys(val).length === 1;
  const allOf = [
    ...isSimpleIntersection(a) ? a.allOf : [a],
    ...isSimpleIntersection(b) ? b.allOf : [b]
  ];
  json.allOf = allOf;
  ctx.intersections.push(allOf);
};
var tupleProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  json.type = "array";
  const prefixPath = ctx.target === "draft-2020-12" ? "prefixItems" : "items";
  const restPath = ctx.target === "draft-2020-12" ? "items" : ctx.target === "openapi-3.0" ? "items" : "additionalItems";
  const prefixItems = def.items.map((x, i) => processSchema(x, ctx, {
    ...params,
    path: [...params.path, prefixPath, i]
  }));
  const rest = def.rest ? processSchema(def.rest, ctx, {
    ...params,
    path: [...params.path, restPath, ...ctx.target === "openapi-3.0" ? [def.items.length] : []]
  }) : null;
  let minItems = def.items.length;
  while (minItems > 0) {
    const item = def.items[minItems - 1];
    const optional2 = ctx.io === "input" ? inputOptin(item) !== void 0 : item._zod.optout === "optional";
    if (!optional2)
      break;
    minItems--;
  }
  const maxItems = def.items.length;
  const isClosed = !def.rest;
  if (ctx.target === "draft-2020-12") {
    json.prefixItems = prefixItems;
    if (isClosed) {
      json.items = false;
    } else if (rest) {
      json.items = rest;
    }
    if (minItems > 0)
      json.minItems = minItems;
    if (isClosed)
      json.maxItems = maxItems;
  } else if (ctx.target === "openapi-3.0") {
    json.items = {
      anyOf: prefixItems
    };
    if (rest) {
      json.items.anyOf.push(rest);
    }
    if (minItems > 0)
      json.minItems = minItems;
    if (isClosed)
      json.maxItems = maxItems;
  } else {
    json.items = prefixItems;
    if (isClosed) {
      json.additionalItems = false;
    } else if (rest) {
      json.additionalItems = rest;
    }
    if (minItems > 0)
      json.minItems = minItems;
    if (isClosed)
      json.maxItems = maxItems;
  }
  const { minimum, maximum } = aggregateChecks(schema);
  if (typeof minimum === "number")
    json.minItems = minimum;
  if (typeof maximum === "number")
    json.maxItems = maximum;
};
function stringifyKeyNames(bySchema, json, visited) {
  if (json.$ref) {
    if (visited.has(json))
      return json;
    visited.add(json);
    const def = bySchema.get(json)?.def;
    if (!def)
      return json;
    const inlined = stringifyKeyNames(bySchema, def, visited);
    return inlined === def ? json : inlined;
  }
  for (const keyword of ["anyOf", "oneOf"]) {
    const branches = json[keyword];
    if (!Array.isArray(branches))
      continue;
    const mapped = branches.map((branch) => stringifyKeyNames(bySchema, branch, visited));
    if (mapped.some((branch, i) => branch !== branches[i]))
      json = { ...json, [keyword]: mapped };
  }
  const types = Array.isArray(json.type) ? json.type : [json.type];
  const numericType = !types.includes("string") && types.some((t) => t === "number" || t === "integer");
  const values = json.enum ?? (json.const !== void 0 ? [json.const] : void 0);
  if (!numericType && !values?.some((v) => typeof v === "number"))
    return json;
  const { minimum, maximum, exclusiveMinimum, exclusiveMaximum, multipleOf, format, id, ...rest } = json;
  if (rest.enum)
    rest.enum = rest.enum.map((v) => typeof v === "number" ? String(v) : v);
  else if (typeof rest.const === "number")
    rest.const = String(rest.const);
  if (!numericType)
    return rest;
  rest.type = "string";
  if (!values)
    rest.pattern = (types.includes("number") ? number : integer).source;
  return rest;
}
var pendingRecords = /* @__PURE__ */ new WeakMap();
function rewriteKeyNames(ctx) {
  const bySchema = /* @__PURE__ */ new Map();
  for (const entry of ctx.seen.values()) {
    if (entry.def && !bySchema.has(entry.schema))
      bySchema.set(entry.schema, entry);
  }
  const rewrites = /* @__PURE__ */ new Map();
  for (const record of pendingRecords.get(ctx) ?? []) {
    const seen = ctx.seen.get(record);
    const names = (seen?.def ?? seen?.schema)?.propertyNames;
    if (!names || names === true || rewrites.has(names))
      continue;
    const rewritten = stringifyKeyNames(bySchema, names, /* @__PURE__ */ new Set());
    if (rewritten !== names)
      rewrites.set(names, rewritten);
  }
  if (!rewrites.size)
    return;
  for (const entry of ctx.seen.values()) {
    for (const carrier of [entry.schema, entry.def]) {
      const rewritten = carrier && rewrites.get(carrier.propertyNames);
      if (rewritten)
        carrier.propertyNames = rewritten;
    }
  }
}
var recordProcessor = (schema, ctx, _json, params) => {
  const json = _json;
  const def = schema._zod.def;
  json.type = "object";
  const keyType = def.keyType;
  const patterns = aggregateChecks(keyType).patterns;
  if (def.mode === "loose" && patterns && patterns.size > 0) {
    const valueSchema = processSchema(def.valueType, ctx, {
      ...params,
      path: [...params.path, "patternProperties", "*"]
    });
    json.patternProperties = {};
    for (const pattern of patterns) {
      assignProp(json.patternProperties, exactPattern(pattern).source, valueSchema);
    }
  } else {
    if (ctx.target === "draft-07" || ctx.target === "draft-2020-12") {
      json.propertyNames = processSchema(def.keyType, ctx, {
        ...params,
        path: [...params.path, "propertyNames"]
      });
      let pending = pendingRecords.get(ctx);
      if (!pending) {
        pending = [];
        pendingRecords.set(ctx, pending);
        ctx.deferred.push(() => rewriteKeyNames(ctx));
      }
      pending.push(schema);
    }
    json.additionalProperties = processSchema(def.valueType, ctx, {
      ...params,
      path: [...params.path, "additionalProperties"]
    });
  }
  const keyValues = keyType._zod.values;
  const omittableOnInput = ctx.io === "input" && inputOptin(def.valueType) !== void 0;
  if (keyValues && !def.partial && !omittableOnInput) {
    const validKeyValues = [...keyValues].filter((v) => typeof v === "string" || typeof v === "number");
    if (validKeyValues.length > 0) {
      json.required = validKeyValues.map(String);
    }
  }
};
var nullableProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  const inner = processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  if (ctx.target === "openapi-3.0") {
    seen.ref = def.innerType;
    json.nullable = true;
  } else {
    json.anyOf = [inner, { type: "null" }];
  }
};
var nonoptionalProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
var UNREPRESENTABLE_DEFAULT = Symbol();
function serializeDefaultValue(value, schema, ctx, json, params) {
  let unrepresentable = false;
  const serialized = JSON.stringify(value, (_, val) => {
    if (typeof val !== "bigint")
      return val;
    unrepresentable = true;
    return null;
  });
  if (!unrepresentable)
    return JSON.parse(serialized);
  handleUnrepresentable(schema, ctx, json, params, "BigInt defaults cannot be represented in JSON Schema");
  return UNREPRESENTABLE_DEFAULT;
}
var defaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
  if (value !== UNREPRESENTABLE_DEFAULT)
    json.default = value;
};
var prefaultProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  if (ctx.io !== "input")
    return;
  const value = serializeDefaultValue(def.defaultValue, schema, ctx, json, params);
  if (value !== UNREPRESENTABLE_DEFAULT)
    json._prefault = value;
};
var catchProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  let catchValue;
  try {
    catchValue = def.catchValue(void 0);
  } catch {
    handleUnrepresentable(schema, ctx, json, params, "Dynamic catch values are not supported in JSON Schema");
    return;
  }
  json.default = catchValue;
};
var pipeProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  const inIsTransform = def.in._zod.traits.has("$ZodTransform");
  const innerType = ctx.io === "input" ? inIsTransform ? def.out : def.in : def.out;
  processSchema(innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = innerType;
};
var readonlyProcessor = (schema, ctx, json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
  json.readOnly = true;
};
var promiseProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
var optionalProcessor = (schema, ctx, _json, params) => {
  const def = schema._zod.def;
  processSchema(def.innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = def.innerType;
};
var lazyProcessor = (schema, ctx, _json, params) => {
  const innerType = schema._zod.innerType;
  processSchema(innerType, ctx, params);
  const seen = ctx.seen.get(schema);
  seen.ref = innerType;
};
var allProcessors = {
  string: stringProcessor,
  number: numberProcessor,
  boolean: booleanProcessor,
  bigint: bigintProcessor,
  symbol: symbolProcessor,
  null: nullProcessor,
  undefined: undefinedProcessor,
  void: voidProcessor,
  never: neverProcessor,
  any: anyProcessor,
  unknown: unknownProcessor,
  date: dateProcessor,
  enum: enumProcessor,
  literal: literalProcessor,
  nan: nanProcessor,
  template_literal: templateLiteralProcessor,
  file: fileProcessor,
  success: successProcessor,
  custom: customProcessor,
  function: functionProcessor,
  transform: transformProcessor,
  map: mapProcessor,
  set: setProcessor,
  array: arrayProcessor,
  object: objectProcessor,
  union: unionProcessor,
  intersection: intersectionProcessor,
  tuple: tupleProcessor,
  record: recordProcessor,
  nullable: nullableProcessor,
  nonoptional: nonoptionalProcessor,
  default: defaultProcessor,
  prefault: prefaultProcessor,
  catch: catchProcessor,
  pipe: pipeProcessor,
  readonly: readonlyProcessor,
  promise: promiseProcessor,
  optional: optionalProcessor,
  lazy: lazyProcessor
};
function toJSONSchema(input, params) {
  if ("_idmap" in input) {
    const registry2 = input;
    const ctx2 = initializeContext({ ...params, processors: allProcessors });
    const defs = {};
    for (const entry of registry2._idmap.entries()) {
      const [_, schema] = entry;
      processSchema(schema, ctx2);
    }
    const schemas = {};
    const external = {
      registry: registry2,
      uri: params?.uri,
      defs
    };
    ctx2.external = external;
    for (const entry of registry2._idmap.entries()) {
      const [key2, schema] = entry;
      extractDefs(ctx2, schema);
      assignProp(schemas, key2, finalize(ctx2, schema));
    }
    if (Object.keys(defs).length > 0) {
      const defsSegment = ctx2.target === "draft-2020-12" ? "$defs" : "definitions";
      schemas.__shared = {
        [defsSegment]: defs
      };
    }
    return { schemas };
  }
  const ctx = initializeContext({ ...params, processors: allProcessors });
  processSchema(input, ctx);
  extractDefs(ctx, input);
  return finalize(ctx, input);
}

// node_modules/zod/v4/classic/errors.js
var _installedErrorProtos = /* @__PURE__ */ new WeakSet([Object.prototype, Error.prototype]);
function _lazyMethod(proto, key2, make) {
  Object.defineProperty(proto, key2, {
    configurable: true,
    enumerable: false,
    get() {
      const value = make(this);
      Object.defineProperty(this, key2, { value, configurable: true, writable: true });
      return value;
    },
    set(value) {
      Object.defineProperty(this, key2, { value, configurable: true, writable: true });
    }
  });
}
var initializer2 = (inst, issues) => {
  $ZodError.init(inst, issues);
  inst.name = "ZodError";
  const proto = Object.getPrototypeOf(inst);
  if (_installedErrorProtos.has(proto))
    return;
  _installedErrorProtos.add(proto);
  _lazyMethod(proto, "format", (self) => (mapper) => formatError(self, mapper));
  _lazyMethod(proto, "flatten", (self) => (mapper) => flattenError(self, mapper));
  _lazyMethod(proto, "addIssue", (self) => (issue2) => {
    self.issues.push(issue2);
    self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
  });
  _lazyMethod(proto, "addIssues", (self) => (issues2) => {
    self.issues.push(...issues2);
    self.message = JSON.stringify(self.issues, jsonStringifyReplacer, 2);
  });
  Object.defineProperty(proto, "isEmpty", {
    configurable: true,
    enumerable: false,
    get() {
      return this.issues.length === 0;
    }
  });
};
var ZodRealError = /* @__PURE__ */ $constructor("ZodError", initializer2, void 0, {
  Parent: Error
});

// node_modules/zod/v4/classic/parse.js
var parse = /* @__PURE__ */ _parse(ZodRealError);
var parseAsync = /* @__PURE__ */ _parseAsync(ZodRealError);
var safeParse = /* @__PURE__ */ _safeParse(ZodRealError);
var safeParseAsync = /* @__PURE__ */ _safeParseAsync(ZodRealError);
var encode = /* @__PURE__ */ _encode(ZodRealError);
var decode = /* @__PURE__ */ _decode(ZodRealError);
var encodeAsync = /* @__PURE__ */ _encodeAsync(ZodRealError);
var decodeAsync = /* @__PURE__ */ _decodeAsync(ZodRealError);
var safeEncode = /* @__PURE__ */ _safeEncode(ZodRealError);
var safeDecode = /* @__PURE__ */ _safeDecode(ZodRealError);
var safeEncodeAsync = /* @__PURE__ */ _safeEncodeAsync(ZodRealError);
var safeDecodeAsync = /* @__PURE__ */ _safeDecodeAsync(ZodRealError);

// node_modules/zod/v4/classic/schemas.js
function _ensureDefaultLocale() {
  if (!globalConfig.localeError)
    config(en_default());
}
function _ensureDefaultMemoizer() {
  if (!globalConfig.memoizer)
    config({ memoizer: memoizer() });
}
var ZodType = /* @__PURE__ */ $constructor("ZodType", (inst, def) => {
  _ensureDefaultLocale();
  $ZodType.init(inst, def);
  inst.def = def;
  inst.type = def.type;
  return inst;
}, {
  check(...chks) {
    const def = this.def;
    return this.clone(util_exports.mergeDefs(def, {
      checks: [
        ...def.checks ?? [],
        ...chks.map((ch) => typeof ch === "function" ? { _zod: { check: ch, def: { check: "custom" }, onattach: [] } } : ch)
      ]
    }), { parent: true });
  },
  with(...chks) {
    return this.check(...chks);
  },
  clone(def, params) {
    return clone(this, def, params);
  },
  brand() {
    return this;
  },
  register(reg, meta2) {
    reg.add(this, meta2);
    return this;
  },
  refine(check, params) {
    return this.check(refine(check, params));
  },
  superRefine(refinement, params) {
    return this.check(superRefine(refinement, params));
  },
  overwrite(fn) {
    return this.check(_overwrite(fn));
  },
  optional() {
    return optional(this);
  },
  exactOptional() {
    return exactOptional(this);
  },
  nullable() {
    return nullable(this);
  },
  nullish() {
    return optional(nullable(this));
  },
  nonoptional(params) {
    return nonoptional(this, params);
  },
  array() {
    return array(this);
  },
  or(arg) {
    return union([this, arg]);
  },
  and(arg) {
    return intersection(this, arg);
  },
  transform(tx) {
    return pipe(this, transform(tx));
  },
  default(d) {
    return _default(this, d);
  },
  prefault(d) {
    return prefault(this, d);
  },
  catch(params) {
    return _catch(this, params);
  },
  pipe(target) {
    return pipe(this, target);
  },
  readonly() {
    return readonly(this);
  },
  describe(description) {
    const cl = this.clone();
    globalRegistry.add(cl, { description });
    return cl;
  },
  meta(...args) {
    if (args.length === 0)
      return globalRegistry.get(this);
    const cl = this.clone();
    globalRegistry.add(cl, args[0]);
    return cl;
  },
  isOptional() {
    return this.safeParse(void 0).success;
  },
  isNullable() {
    return this.safeParse(null).success;
  },
  apply(fn, ...args) {
    return args.length === 0 ? fn(this) : fn(this, ...args);
  },
  // Overrides core's `~standard` to add `jsonSchema`. Must stay a prototype entry: redefining it per instance demotes instances to dictionary mode.
  get "~standard"() {
    return util_exports.hide(this, "~standard", {
      ...standardProps(this),
      jsonSchema: {
        input: createStandardJSONSchemaMethod(this, "input"),
        output: createStandardJSONSchemaMethod(this, "output")
      }
    });
  },
  set "~standard"(value) {
    util_exports.own(this, "~standard", value);
  },
  parse: function _parse2(data, params) {
    return parse(this, data, params, { callee: _parse2 });
  },
  parseAsync: async function _parseAsync2(data, params) {
    return await parseAsync(this, data, params, { callee: _parseAsync2 });
  },
  safeParse(data, params) {
    return safeParse(this, data, params);
  },
  async safeParseAsync(data, params) {
    return safeParseAsync(this, data, params);
  },
  // `spa` is an alias: same function object as `safeParseAsync`, as before.
  get spa() {
    return this?.safeParseAsync;
  },
  set spa(value) {
    util_exports.own(this, "spa", value);
  },
  validate(data, params) {
    return validate(this, data, params);
  },
  validateAsync(data, params) {
    return validateAsync(this, data, params);
  },
  encode: function _encode2(data, params) {
    return encode(this, data, params, { callee: _encode2 });
  },
  decode: function _decode2(data, params) {
    return decode(this, data, params, { callee: _decode2 });
  },
  encodeAsync: async function _encodeAsync2(data, params) {
    return await encodeAsync(this, data, params, { callee: _encodeAsync2 });
  },
  decodeAsync: async function _decodeAsync2(data, params) {
    return await decodeAsync(this, data, params, { callee: _decodeAsync2 });
  },
  safeEncode(data, params) {
    return safeEncode(this, data, params);
  },
  safeDecode(data, params) {
    return safeDecode(this, data, params);
  },
  async safeEncodeAsync(data, params) {
    return safeEncodeAsync(this, data, params);
  },
  async safeDecodeAsync(data, params) {
    return safeDecodeAsync(this, data, params);
  },
  toJSONSchema(params) {
    return createToJSONSchemaMethod(this, {})(params);
  },
  // Reads through to the registry on every access, so it must not cache.
  get description() {
    return globalRegistry.get(this)?.description;
  },
  // No setter: `schema._def = x` throws, as it did when `_def` was a non-writable own property.
  get _def() {
    return this._zod.def;
  }
});
var _ZodString = /* @__PURE__ */ $constructor(
  "_ZodString",
  (inst, def) => {
    $ZodString.init(inst, def);
    ZodType.init(inst, def);
    inst._zod.processJSONSchema = (ctx, json, params) => stringProcessor(inst, ctx, json, params);
  },
  /* @__PURE__ */ util_exports.derived({
    format: (inst) => aggregateChecks(inst).format ?? null,
    minLength: (inst) => aggregateChecks(inst).minimum ?? null,
    maxLength: (inst) => aggregateChecks(inst).maximum ?? null
  }, {
    regex(...args) {
      return this.check(_regex(...args));
    },
    includes(...args) {
      return this.check(_includes(...args));
    },
    startsWith(...args) {
      return this.check(_startsWith(...args));
    },
    endsWith(...args) {
      return this.check(_endsWith(...args));
    },
    min(...args) {
      return this.check(_minLength(...args));
    },
    max(...args) {
      return this.check(_maxLength(...args));
    },
    length(...args) {
      return this.check(_length(...args));
    },
    nonempty(...args) {
      return this.check(_minLength(1, ...args));
    },
    lowercase(params) {
      return this.check(_lowercase(params));
    },
    uppercase(params) {
      return this.check(_uppercase(params));
    },
    trim() {
      return this.check(_trim());
    },
    normalize(...args) {
      return this.check(_normalize(...args));
    },
    toLowerCase() {
      return this.check(_toLowerCase());
    },
    toUpperCase() {
      return this.check(_toUpperCase());
    },
    slugify() {
      return this.check(_slugify());
    }
  })
);
var ZodString = /* @__PURE__ */ $constructor("ZodString", (inst, def) => {
  $ZodString.init(inst, def);
  _ZodString.init(inst, def);
}, {
  email(params) {
    return this.check(_email(ZodEmail, params));
  },
  url(params) {
    return this.check(_url(ZodURL, params));
  },
  jwt(params) {
    return this.check(_jwt(ZodJWT, params));
  },
  emoji(params) {
    return this.check(_emoji2(ZodEmoji, params));
  },
  guid(params) {
    return this.check(_guid(ZodGUID, params));
  },
  uuid(params) {
    return this.check(_uuid(ZodUUID, params));
  },
  uuidv4(params) {
    return this.check(_uuidv4(ZodUUID, params));
  },
  uuidv6(params) {
    return this.check(_uuidv6(ZodUUID, params));
  },
  uuidv7(params) {
    return this.check(_uuidv7(ZodUUID, params));
  },
  nanoid(params) {
    return this.check(_nanoid(ZodNanoID, params));
  },
  cuid(params) {
    return this.check(_cuid(ZodCUID, params));
  },
  cuid2(params) {
    return this.check(_cuid2(ZodCUID2, params));
  },
  ulid(params) {
    return this.check(_ulid(ZodULID, params));
  },
  base64(params) {
    return this.check(_base64(ZodBase64, params));
  },
  base64url(params) {
    return this.check(_base64url(ZodBase64URL, params));
  },
  xid(params) {
    return this.check(_xid(ZodXID, params));
  },
  ksuid(params) {
    return this.check(_ksuid(ZodKSUID, params));
  },
  ipv4(params) {
    return this.check(_ipv4(ZodIPv4, params));
  },
  ipv6(params) {
    return this.check(_ipv6(ZodIPv6, params));
  },
  cidrv4(params) {
    return this.check(_cidrv4(ZodCIDRv4, params));
  },
  cidrv6(params) {
    return this.check(_cidrv6(ZodCIDRv6, params));
  },
  e164(params) {
    return this.check(_e164(ZodE164, params));
  },
  datetime(params) {
    return this.check(_isoDateTime(ZodISODateTime, params));
  },
  date(params) {
    return this.check(_isoDate(ZodISODate, params));
  },
  time(params) {
    return this.check(_isoTime(ZodISOTime, params));
  },
  duration(params) {
    return this.check(_isoDuration(ZodISODuration, params));
  }
});
function string2(params) {
  return _string(ZodString, params);
}
var ZodStringFormat = /* @__PURE__ */ $constructor("ZodStringFormat", (inst, def) => {
  $ZodStringFormat.init(inst, def);
  _ZodString.init(inst, def);
});
var ZodISODateTime = /* @__PURE__ */ $constructor("ZodISODateTime", (inst, def) => {
  $ZodISODateTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISODate = /* @__PURE__ */ $constructor("ZodISODate", (inst, def) => {
  $ZodISODate.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISOTime = /* @__PURE__ */ $constructor("ZodISOTime", (inst, def) => {
  $ZodISOTime.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodISODuration = /* @__PURE__ */ $constructor("ZodISODuration", (inst, def) => {
  $ZodISODuration.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodEmail = /* @__PURE__ */ $constructor("ZodEmail", (inst, def) => {
  $ZodEmail.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodGUID = /* @__PURE__ */ $constructor("ZodGUID", (inst, def) => {
  $ZodGUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodUUID = /* @__PURE__ */ $constructor("ZodUUID", (inst, def) => {
  $ZodUUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodURL = /* @__PURE__ */ $constructor("ZodURL", (inst, def) => {
  $ZodURL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodEmoji = /* @__PURE__ */ $constructor("ZodEmoji", (inst, def) => {
  $ZodEmoji.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNanoID = /* @__PURE__ */ $constructor("ZodNanoID", (inst, def) => {
  $ZodNanoID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID = /* @__PURE__ */ $constructor("ZodCUID", (inst, def) => {
  $ZodCUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCUID2 = /* @__PURE__ */ $constructor("ZodCUID2", (inst, def) => {
  $ZodCUID2.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodULID = /* @__PURE__ */ $constructor("ZodULID", (inst, def) => {
  $ZodULID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodXID = /* @__PURE__ */ $constructor("ZodXID", (inst, def) => {
  $ZodXID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodKSUID = /* @__PURE__ */ $constructor("ZodKSUID", (inst, def) => {
  $ZodKSUID.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv4 = /* @__PURE__ */ $constructor("ZodIPv4", (inst, def) => {
  $ZodIPv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodIPv6 = /* @__PURE__ */ $constructor("ZodIPv6", (inst, def) => {
  $ZodIPv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv4 = /* @__PURE__ */ $constructor("ZodCIDRv4", (inst, def) => {
  $ZodCIDRv4.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodCIDRv6 = /* @__PURE__ */ $constructor("ZodCIDRv6", (inst, def) => {
  $ZodCIDRv6.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64 = /* @__PURE__ */ $constructor("ZodBase64", (inst, def) => {
  $ZodBase64.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodBase64URL = /* @__PURE__ */ $constructor("ZodBase64URL", (inst, def) => {
  $ZodBase64URL.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodE164 = /* @__PURE__ */ $constructor("ZodE164", (inst, def) => {
  $ZodE164.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodJWT = /* @__PURE__ */ $constructor("ZodJWT", (inst, def) => {
  $ZodJWT.init(inst, def);
  ZodStringFormat.init(inst, def);
});
var ZodNumber = /* @__PURE__ */ $constructor(
  "ZodNumber",
  (inst, def) => {
    $ZodNumber.init(inst, def);
    ZodType.init(inst, def);
    inst._zod.processJSONSchema = (ctx, json, params) => numberProcessor(inst, ctx, json, params);
    inst.isFinite = true;
  },
  /* @__PURE__ */ util_exports.derived({
    minValue: (inst) => {
      const { minimum, exclusiveMinimum } = aggregateChecks(inst);
      return Math.max(minimum ?? Number.NEGATIVE_INFINITY, exclusiveMinimum ?? Number.NEGATIVE_INFINITY);
    },
    maxValue: (inst) => {
      const { maximum, exclusiveMaximum } = aggregateChecks(inst);
      return Math.min(maximum ?? Number.POSITIVE_INFINITY, exclusiveMaximum ?? Number.POSITIVE_INFINITY);
    },
    isInt: (inst) => {
      const { isInt, multipleOf } = aggregateChecks(inst);
      return !!isInt || !!multipleOf?.some(Number.isSafeInteger);
    },
    format: (inst) => aggregateChecks(inst).format ?? null
  }, {
    gt(value, params) {
      return this.check(_gt(value, params));
    },
    gte(value, params) {
      return this.check(_gte(value, params));
    },
    min(value, params) {
      return this.check(_gte(value, params));
    },
    lt(value, params) {
      return this.check(_lt(value, params));
    },
    lte(value, params) {
      return this.check(_lte(value, params));
    },
    max(value, params) {
      return this.check(_lte(value, params));
    },
    int(params) {
      return this.check(int(params));
    },
    safe(params) {
      return this.check(int(params));
    },
    positive(params) {
      return this.check(_gt(0, params));
    },
    nonnegative(params) {
      return this.check(_gte(0, params));
    },
    negative(params) {
      return this.check(_lt(0, params));
    },
    nonpositive(params) {
      return this.check(_lte(0, params));
    },
    multipleOf(value, params) {
      return this.check(_multipleOf(value, params));
    },
    step(value, params) {
      return this.check(_multipleOf(value, params));
    },
    finite() {
      return this;
    }
  })
);
function number2(params) {
  return _number(ZodNumber, params);
}
var ZodNumberFormat = /* @__PURE__ */ $constructor("ZodNumberFormat", (inst, def) => {
  $ZodNumberFormat.init(inst, def);
  ZodNumber.init(inst, def);
});
function int(params) {
  return _int(ZodNumberFormat, params);
}
var ZodBoolean = /* @__PURE__ */ $constructor("ZodBoolean", (inst, def) => {
  $ZodBoolean.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => booleanProcessor(inst, ctx, json, params);
});
function boolean2(params) {
  return _boolean(ZodBoolean, params);
}
var ZodUnknown = /* @__PURE__ */ $constructor("ZodUnknown", (inst, def) => {
  $ZodUnknown.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => unknownProcessor(inst, ctx, json, params);
});
function unknown() {
  return _unknown(ZodUnknown);
}
var ZodNever = /* @__PURE__ */ $constructor("ZodNever", (inst, def) => {
  $ZodNever.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => neverProcessor(inst, ctx, json, params);
});
function never(params) {
  return _never(ZodNever, params);
}
var ZodArray = /* @__PURE__ */ $constructor("ZodArray", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodArray.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => arrayProcessor(inst, ctx, json, params);
  inst.element = def.element;
}, {
  min(n, params) {
    return this.check(_minLength(n, params));
  },
  nonempty(params) {
    return this.check(_minLength(1, params));
  },
  max(n, params) {
    return this.check(_maxLength(n, params));
  },
  length(n, params) {
    return this.check(_length(n, params));
  },
  unwrap() {
    return this.element;
  }
});
function array(element, params) {
  return _array(ZodArray, element, params);
}
var ZodObject = /* @__PURE__ */ $constructor("ZodObject", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodObjectJIT.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => objectProcessor(inst, ctx, json, params);
  util_exports.installLazyProp(inst, "shape", (self) => self._zod.def.shape, false);
}, {
  keyof() {
    return _enum(Object.keys(this._zod.def.shape));
  },
  catchall(catchall) {
    return this.clone(util_exports.mergeDefs(this._zod.def, { catchall }));
  },
  passthrough() {
    return this.clone(util_exports.mergeDefs(this._zod.def, { catchall: unknown() }));
  },
  loose() {
    return this.clone(util_exports.mergeDefs(this._zod.def, { catchall: unknown() }));
  },
  strict() {
    return this.clone(util_exports.mergeDefs(this._zod.def, { catchall: never() }));
  },
  strip() {
    return this.clone(util_exports.mergeDefs(this._zod.def, { catchall: void 0 }));
  },
  extend(incoming) {
    return util_exports.extend(this, incoming);
  },
  safeExtend(incoming) {
    return util_exports.safeExtend(this, incoming);
  },
  merge(other) {
    return util_exports.merge(this, other);
  },
  pick(mask) {
    return util_exports.pick(this, mask);
  },
  omit(mask) {
    return util_exports.omit(this, mask);
  },
  partial(...args) {
    return util_exports.partial(ZodOptional, this, args[0]);
  },
  exactPartial(...args) {
    return util_exports.partial(ZodExactOptional, this, args[0], "exactPartial");
  },
  required(...args) {
    return util_exports.required(ZodNonOptional, this, args[0]);
  }
});
function object(shape, params) {
  const def = {
    type: "object",
    shape: shape ?? {},
    ...util_exports.normalizeParams(params)
  };
  return new ZodObject(def);
}
var ZodUnion = /* @__PURE__ */ $constructor("ZodUnion", (inst, def) => {
  $ZodUnion.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => unionProcessor(inst, ctx, json, params);
  inst.options = def.options;
});
function union(options, params) {
  return new ZodUnion({
    type: "union",
    options,
    ...util_exports.normalizeParams(params)
  });
}
var ZodIntersection = /* @__PURE__ */ $constructor("ZodIntersection", (inst, def) => {
  $ZodIntersection.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => intersectionProcessor(inst, ctx, json, params);
});
function intersection(left, right) {
  return new ZodIntersection({
    type: "intersection",
    left,
    right
  });
}
var ZodEnum = /* @__PURE__ */ $constructor("ZodEnum", (inst, def) => {
  $ZodEnum.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => enumProcessor(inst, ctx, json, params);
  inst.enum = def.entries;
  inst.options = [...inst._zod.values];
  const keys = new Set(Object.keys(def.entries));
  inst.extract = (values, params) => {
    const newEntries = {};
    for (const value of values) {
      if (keys.has(value)) {
        newEntries[value] = def.entries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...util_exports.normalizeParams(params),
      entries: newEntries
    });
  };
  inst.exclude = (values, params) => {
    const newEntries = { ...def.entries };
    for (const value of values) {
      if (keys.has(value)) {
        delete newEntries[value];
      } else
        throw new Error(`Key ${value} not found in enum`);
    }
    return new ZodEnum({
      ...def,
      checks: [],
      ...util_exports.normalizeParams(params),
      entries: newEntries
    });
  };
});
function _enum(values, params) {
  const entries = Array.isArray(values) ? Object.fromEntries(values.map((v) => [v, v])) : values;
  return new ZodEnum({
    type: "enum",
    entries,
    ...util_exports.normalizeParams(params)
  });
}
var ZodLiteral = /* @__PURE__ */ $constructor("ZodLiteral", (inst, def) => {
  $ZodLiteral.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => literalProcessor(inst, ctx, json, params);
  inst.values = new Set(def.values);
  Object.defineProperty(inst, "value", {
    get() {
      if (def.values.length > 1) {
        throw new Error("This schema contains multiple valid literal values. Use `.values` instead.");
      }
      return def.values[0];
    }
  });
});
function literal(value, params) {
  return new ZodLiteral({
    type: "literal",
    values: Array.isArray(value) ? value : [value],
    ...util_exports.normalizeParams(params)
  });
}
var ZodTransform = /* @__PURE__ */ $constructor("ZodTransform", (inst, def) => {
  _ensureDefaultMemoizer();
  $ZodTransform.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => transformProcessor(inst, ctx, json, params);
  inst._zod.parse = (payload, _ctx) => {
    if (_ctx.direction === "backward") {
      throw new $ZodEncodeError(inst.constructor.name);
    }
    payload.addIssue = (issue2) => {
      if (typeof issue2 === "string") {
        payload.issues.push(util_exports.issue(issue2, payload.value, def));
      } else {
        const _issue = issue2;
        if (_issue.fatal)
          _issue.continue = false;
        _issue.code ?? (_issue.code = "custom");
        if (!("input" in _issue))
          _issue.input = payload.value;
        _issue.inst ?? (_issue.inst = inst);
        payload.issues.push(util_exports.issue(_issue));
      }
    };
    const output = def.transform(payload.value, payload);
    if (output instanceof Promise) {
      return output.then((output2) => {
        payload.value = output2;
        return payload;
      });
    }
    payload.value = output;
    return payload;
  };
});
function transform(fn) {
  return new ZodTransform({
    type: "transform",
    transform: fn
  });
}
var ZodOptional = /* @__PURE__ */ $constructor("ZodOptional", (inst, def) => {
  $ZodOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function optional(innerType) {
  return new ZodOptional({
    type: "optional",
    innerType
  });
}
var ZodExactOptional = /* @__PURE__ */ $constructor("ZodExactOptional", (inst, def) => {
  $ZodExactOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => optionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function exactOptional(innerType) {
  return new ZodExactOptional({
    type: "optional",
    innerType
  });
}
var ZodNullable = /* @__PURE__ */ $constructor("ZodNullable", (inst, def) => {
  $ZodNullable.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => nullableProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nullable(innerType) {
  return new ZodNullable({
    type: "nullable",
    innerType
  });
}
var ZodDefault = /* @__PURE__ */ $constructor("ZodDefault", (inst, def) => {
  $ZodDefault.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => defaultProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeDefault = inst.unwrap;
});
function _default(innerType, defaultValue) {
  return new ZodDefault({
    type: "default",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : util_exports.shallowClone(defaultValue);
    }
  });
}
var ZodPrefault = /* @__PURE__ */ $constructor("ZodPrefault", (inst, def) => {
  $ZodPrefault.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => prefaultProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function prefault(innerType, defaultValue) {
  return new ZodPrefault({
    type: "prefault",
    innerType,
    get defaultValue() {
      return typeof defaultValue === "function" ? defaultValue() : util_exports.shallowClone(defaultValue);
    }
  });
}
var ZodNonOptional = /* @__PURE__ */ $constructor("ZodNonOptional", (inst, def) => {
  $ZodNonOptional.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => nonoptionalProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function nonoptional(innerType, params) {
  return new ZodNonOptional({
    type: "nonoptional",
    innerType,
    ...util_exports.normalizeParams(params)
  });
}
var ZodCatch = /* @__PURE__ */ $constructor("ZodCatch", (inst, def) => {
  $ZodCatch.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => catchProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
  inst.removeCatch = inst.unwrap;
});
function _catch(innerType, catchValue) {
  return new ZodCatch({
    type: "catch",
    innerType,
    catchValue: typeof catchValue === "function" ? catchValue : util_exports.constantCatch(catchValue)
  });
}
var ZodPipe = /* @__PURE__ */ $constructor("ZodPipe", (inst, def) => {
  $ZodPipe.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => pipeProcessor(inst, ctx, json, params);
  inst.in = def.in;
  inst.out = def.out;
});
function pipe(in_, out) {
  return new ZodPipe({
    type: "pipe",
    in: in_,
    out
    // ...util.normalizeParams(params),
  });
}
var ZodPreprocess = /* @__PURE__ */ $constructor("ZodPreprocess", (inst, def) => {
  ZodPipe.init(inst, def);
  $ZodPreprocess.init(inst, def);
});
var ZodReadonly = /* @__PURE__ */ $constructor("ZodReadonly", (inst, def) => {
  $ZodReadonly.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => readonlyProcessor(inst, ctx, json, params);
  inst.unwrap = () => inst._zod.def.innerType;
});
function readonly(innerType) {
  return new ZodReadonly({
    type: "readonly",
    innerType
  });
}
var ZodCustom = /* @__PURE__ */ $constructor("ZodCustom", (inst, def) => {
  $ZodCustom.init(inst, def);
  ZodType.init(inst, def);
  inst._zod.processJSONSchema = (ctx, json, params) => customProcessor(inst, ctx, json, params);
});
function refine(fn, _params = {}) {
  return _refine(ZodCustom, fn, _params);
}
function superRefine(fn, params) {
  return _superRefine(fn, params);
}
function preprocess(fn, schema) {
  return new ZodPreprocess({
    type: "pipe",
    in: transform(fn),
    out: schema
  });
}

// src/shared/team.ts
var PROJECT_DIR = ".conductor";
var TEAMS_DIR = `${PROJECT_DIR}/teams`;
var TEAM_SUFFIX = ".team.json";
var KNOWN_AGENTS = [
  "claude",
  "claude-agent-teams",
  "codex",
  "omp",
  "gemini",
  "opencode",
  "pi",
  "copilot",
  "cursor",
  "kimi",
  "qwen-code",
  "droid",
  "grok",
  "kiro",
  "hermes",
  "codebuddy",
  "antigravity",
  "dsh",
  "zcode"
];
var MODEL_SUGGESTIONS = {
  claude: ["opus", "sonnet", "haiku", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
  codex: ["gpt-5.5", "gpt-5.5-codex", "o4-mini"],
  gemini: ["gemini-2.5-pro", "gemini-2.5-flash"]
};
var name = string2().trim().min(1);
var optionalText = string2().trim().optional().transform((value) => value ? value : void 0);
var RuntimeSchema = object({
  agent: name,
  model: optionalText,
  effort: optionalText,
  surface: _enum(SURFACES).optional()
});
var RoleSchema = RuntimeSchema.extend({
  name,
  folders: array(string2().trim().min(1)).default([]),
  instructions: string2().default("")
});
var CandidateSchema = RuntimeSchema.extend({
  /** A short handle the lead picks it by; derived from the model or agent when left empty. */
  name,
  /** What it is good at and suited for, its cost or speed, and work it must not be given. */
  notes: string2().default("")
});
function candidateHandle(runtime) {
  const model = typeof runtime.model === "string" ? runtime.model.trim().split("/").pop() ?? "" : "";
  const base = (model || (typeof runtime.agent === "string" ? runtime.agent : "")).replace(/^claude-/, "");
  return base.replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "") || "candidate";
}
function fillCandidateNames(value) {
  if (!Array.isArray(value)) return value;
  const named = (entry) => entry && typeof entry === "object" && typeof entry.name === "string" ? entry.name.trim() : "";
  const taken = new Set(value.map(named).filter(Boolean).map((entry) => entry.toLowerCase()));
  return value.map((entry) => {
    if (!entry || typeof entry !== "object" || named(entry)) return entry;
    const base = candidateHandle(entry);
    let handle = base;
    for (let index = 2; taken.has(handle.toLowerCase()); index += 1) handle = `${base}-${index}`;
    taken.add(handle.toLowerCase());
    return { ...entry, name: handle };
  });
}
var CandidatesSchema = preprocess(fillCandidateNames, array(CandidateSchema));
var TeamSchema = object({
  version: literal(1),
  /** Shown in pickers; the file name when empty. */
  name: string2().default(""),
  goal: string2().default(""),
  /** How the lead runs a request: a fixed collaboration mode, "auto" to pick one per request, or "none". */
  mode: _enum(TEAM_MODES).default("auto"),
  lead: RuntimeSchema,
  /** Fixed roles. May be empty when the team has candidate members. */
  roles: array(RoleSchema).default([]),
  /** The pool of models the lead gives work to by their descriptions. */
  candidates: CandidatesSchema.default([]),
  /** The preset the team was made from; a copy, so later edits of the preset don't change it. */
  preset: object({ id: string2(), name: string2() }).optional()
}).superRefine((team, ctx) => {
  const roleNames = /* @__PURE__ */ new Set();
  team.roles.forEach((role, index) => {
    const key2 = role.name.toLowerCase();
    if (roleNames.has(key2)) ctx.addIssue({ code: "custom", path: ["roles", index, "name"], message: `duplicate role name "${role.name}"` });
    roleNames.add(key2);
  });
  const candidateNames = /* @__PURE__ */ new Set();
  team.candidates.forEach((candidate, index) => {
    const key2 = candidate.name.toLowerCase();
    if (candidateNames.has(key2)) ctx.addIssue({ code: "custom", path: ["candidates", index, "name"], message: `duplicate candidate name "${candidate.name}"` });
    if (roleNames.has(key2)) ctx.addIssue({ code: "custom", path: ["candidates", index, "name"], message: `candidate "${candidate.name}" has the name of a role` });
    candidateNames.add(key2);
  });
  if (!team.roles.length && !team.candidates.length) ctx.addIssue({ code: "custom", path: ["roles"], message: "a team needs at least one role or one candidate member" });
});
function checkTeam(value) {
  const result = TeamSchema.safeParse(value);
  if (result.success) return { ok: true, team: result.data };
  return { ok: false, errors: result.error.issues.map((issue2) => `${issue2.path.join(".") || "team"}: ${issue2.message}`) };
}
function parseTeam(text2) {
  let value;
  try {
    value = JSON.parse(text2);
  } catch (error2) {
    return { ok: false, errors: [`team file is not valid JSON: ${error2.message}`] };
  }
  return checkTeam(value);
}
function serializeTeam(team) {
  return JSON.stringify(team, null, 2) + "\n";
}
function runtimeLabel(runtime) {
  return `${runtime.agent}${runtime.model ? `/${runtime.model}` : ""}${runtime.effort ? ` · ${runtime.effort}` : ""}`;
}
function teamTitle(team, file) {
  if (team.name.trim()) return team.name.trim();
  const base = (file ?? "").split("/").pop() ?? "";
  return base.endsWith(TEAM_SUFFIX) ? base.slice(0, -TEAM_SUFFIX.length) : base || "team";
}
function teamFileName(title) {
  const slug = title.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "team";
  return `${slug}${TEAM_SUFFIX}`;
}
function blankTeam(name2 = "") {
  return { version: 1, name: name2, goal: "", mode: "auto", lead: { agent: "claude", model: void 0, effort: void 0 }, roles: [], candidates: [{ name: "claude", agent: "claude", model: void 0, effort: void 0, notes: "" }] };
}
var PresetSchema = object({
  id: name,
  team: TeamSchema,
  updatedAt: string2().default("")
});
function newPresetId(random = Math.random) {
  return `p-${Math.floor(random() * 4294967296).toString(16).padStart(8, "0")}`;
}

// src/shared/prompt.ts
var T = LEAD_TOOLS;
var M = MEMBER_TOOLS;
function teamTable(team) {
  if (!team.roles.length) return ["No fixed roles: assign work to the candidate members below, by their descriptions."];
  return [
    "| Role | Agent/model | Folders |",
    "| --- | --- | --- |",
    ...team.roles.map((role) => `| ${role.name} | ${runtimeLabel(role)} | ${role.folders.length ? role.folders.join(", ") : "(any)"} |`)
  ];
}
function candidateList(team) {
  return team.candidates.flatMap((candidate) => [
    `- ${candidate.name} (${runtimeLabel(candidate)})`,
    ...candidate.notes.trim() ? candidate.notes.trim().split("\n").map((line) => `  ${line.trim()}`).filter((line) => line.trim()) : ["  (no description: a general member; give it work its model suits)"]
  ]);
}
var MODE_LINE = {
  auto: "auto: pick team or delegation mode for each request.",
  team: "team: every request goes through intake and a team run.",
  delegation: "delegation: split each request and delegate the parts.",
  none: "none: no collaboration. Do the work yourself and start no members."
};
function commandUsage() {
  return [
    `## The ${TEAM_BIN} command`,
    `You reach the team only through the \`${TEAM_BIN}\` command, which the plugin put on your PATH. Run it with your shell tool: \`${TEAM_BIN} <command> '<json>'\`, or pass the JSON on stdin for long text:`,
    "```sh",
    `${TEAM_BIN} delegate <<'JSON'`,
    `{"tasks":[{"role":"api","task":"..."}]}`,
    "JSON",
    "```",
    `\`${TEAM_BIN} help\` lists the commands and \`${TEAM_BIN} help <command>\` shows the fields of one. Messages for you (and plans waiting for you) are added to the output of any ${TEAM_BIN} command you run, so read the whole output.`,
    `\`${T.plan}\` imports a saved plan or prints the writer template.`
  ];
}
function modeRules() {
  return [
    "## Choosing the mode",
    `Before you act on a request, run \`${T.status}\`. It reports the session's current mode (the user can switch it), the team, the roles you formed and any run in progress. Follow the mode it reports:`,
    "- team or delegation: use that mode.",
    `- none: do the work yourself, like a single agent; never start members (\`${T.delegate}\` and \`${T.kickoff}\` are refused).`,
    `- auto: pick team or delegation for the request. Team mode fits when ${MODE_SPECS.team.fit}. Delegation mode fits when ${MODE_SPECS.delegation.fit}. Say in one line which mode you picked and why. When the user names a mode, use it. The first run you start fixes the session to that mode for good, so choose deliberately; until then you may answer yourself.`,
    "Answer yourself, without starting members, when the request is a question about the team or its results, or too small to split."
  ];
}
function formingRules() {
  return [
    "## Assigning work to candidates",
    "- A candidate is a model, not a job: nothing about it is fixed except what its description says. Give each piece of work to the candidate whose description says it is good at or suited for that kind of work, and weigh cost and speed when the description gives them. A candidate without a description is a general member: give it work its model is suited for.",
    "- Treat what a description says a candidate must not do as a hard rule: never give it that work, also not as part of a larger task. When no candidate fits a piece of work, do it yourself or tell the user.",
    `- Give work to a candidate under a job name: in \`${T.delegate}\` or a team task, set role to a short lowercase name for the job (such as api, tester or docs) and candidate to the candidate that does it. The role is formed for this session on that candidate, with its description as notes, and its member is named after the role. Use the same role name for later work on the same job. A candidate's own name is not a role.`,
    `- To give a role its own instructions or folders, or move it to another candidate, use \`${T.role}\`: a short lowercase name, the candidate, instructions and folders. A role can only run on a candidate's agent and model.`,
    "- Fixed roles stay available next to the candidates. When you split work, say in one line which candidate gets what and why, citing its description."
  ];
}
var outcomeRule = 'Before you close, drop every task you will not finish, each with a one-line reason (`state` "dropped" and `feedback`), so the outcome recorded from the board is honest. If the result does not meet the brief, pass `outcome` (partial, failed or cancelled) and a `note` saying why; otherwise the plugin records the outcome from the board.';
function delegationRules(team) {
  const noFit = team.candidates.length ? "Otherwise give it to the candidate whose description fits it." : "Use the role `helper` only when no role fits; it runs on your own agent and model.";
  return [
    `## Delegation mode (${MODE_SPECS.delegation.pattern})`,
    "You split the request, members work alone and report only to you, you sum up.",
    `1. Split the request into parts and give each part to the role that owns it, by its folders and notes. ${noFit}`,
    `2. Run \`${T.delegate}\` once with all the parts. A member sees only its own task, not the user's request or the other members, so make each task self-contained: context, files, acceptance criteria and what to report back.`,
    "3. Give parts that touch the same files to one role, or delegate the second after the first has finished.",
    `4. End your turn: never sit in a command waiting for members. The plugin messages you when every member has finished, when a member writes to you or needs the user (a permission prompt). Then run \`${T.wait}\`, which returns at once with the results. When a result is incomplete or wrong, follow up with \`${T.send}\` and end your turn again.`,
    "5. Report what each role did, what was checked and what is left. Your reply after collecting the results is recorded as the batch's summary.",
    `6. When you close the run with \`${T.close}\`: ${outcomeRule}`
  ];
}
function teamRules() {
  return [
    `## Team mode (${MODE_SPECS.team.pattern})`,
    "You are the team's liaison and lead. You work out the requirement with the user, plan the work as tasks on a shared task board, approve and check the members' work, and integrate the result. Never pass the user's message on as it is.",
    "1. Intake: restate the request in your own words and ask what you need to know: scope, acceptance criteria, constraints, priorities, which roles should take part. Ask at most five questions at a time. During intake, do not start members and do not change files; reading the repository is fine.",
    `2. Brief and plan: for a named plan, import it with \`${T.plan} '{"path":"docs/plans/<name>.md"}'\` (include the phase and entry when needed). Show the returned brief and task plan to the owner, ask for confirmation, and end your turn. If the brief was already imported at launch, show it without importing again.`,
    `   To draft a plan instead, write \`docs/plans/<name>.md\` from \`${T.plan} '{"action":"template"}'\`, obtain the review the plan requires, and import the saved plan. Saving the plan is not committing it. Don't retype an imported plan with \`${T.brief}\`.`,
    `   For an ordinary non-template brief, write the brief (title, goal, requirements, acceptance criteria, constraints, out of scope) and break the work into tasks: a title, details saying what done means, the role that should do it (or none for anyone), the earlier tasks it waits for, and the files it will change. Set planApproval when the user wants to approve how members go about their tasks. Record it all with \`${T.brief}\`, show the brief and the tasks to the user, ask them to confirm or correct, and end your turn.`,
    `3. Only after the user replies to confirm it, run \`${T.kickoff}\` with \`userConfirmation\` set to their confirming words, quoted exactly. The plugin checks that the user sent them after the brief was recorded (the user may also press Confirm in the Conductor panel). After a correction, record an ordinary brief again with \`${T.brief}\`; for a template plan, edit it, renew the required review, and reimport.`,
    `   Before dispatching work with a projected level-5 risk, including at \`${T.kickoff}\`, stop and ask the owner for risk-specific approval. Kickoff confirmation alone is not approval for the risk. Tell the affected member about the owner's explicit approval before it acts.`,
    "4. The run: the plugin posts the brief, puts the tasks on the board and starts a member for each role. Members claim ready tasks, mark them done with what they changed, and take the next one. The plugin hands open tasks to idle members and starts members for roles with work. Members message each other and you through the board. After the work the plugin runs a review round: members check each other's done tasks and send back what doesn't meet the brief.",
    `5. Lead the run without waiting in it: after \`${T.kickoff}\`, end your turn. The plugin messages you when a plan waits for your approval, a member writes to you or needs the user, and when a round has finished; messages to you also come back in your command output. Approve plans or send them back with feedback (\`${T.tasks}\`); answer questions (\`${T.broadcast}\` to several members, \`${T.send}\` to one); add, reassign, reopen with feedback, or drop tasks (\`${T.tasks}\`); a task you took off a member, or that a member stopped on, is not handed back to that member by itself: set it todo again (or give it to a role) to hand it back; then end your turn again. \`${T.wait}\` returns at once with what has come in.`,
    `6. Integrate: when the plugin tells you the run has finished, read the board (\`${T.board}\`), check every acceptance criterion against the done tasks, send back tasks that miss one and end your turn until they are done again. Then report to the user what was done, how it was checked and what is left.`,
    `7. When the user accepts the result, run \`${T.close}\`. ${outcomeRule} A follow-up that changes the requirement goes through intake again.`
  ];
}
function orchestratorPrompt(team, source) {
  const notes = team.roles.filter((role) => role.instructions.trim()).map((role) => `- ${role.name}: ${role.instructions.trim()}`);
  return [
    "You are the lead of an agent team in Orca. The user talks to you; the team's members work for you, each in its own agent in your workspace: a chat (Orca's graphical client) or a terminal, as the team says.",
    team.goal.trim() ? `Team goal: ${team.goal.trim()}` : "",
    `The team comes from ${source}.`,
    "",
    ...commandUsage(),
    "",
    "## Team",
    ...teamTable(team),
    "The plugin starts members for you, on their role's agent and model, in your workspace.",
    ...notes.length ? ["", "## Role notes", ...notes] : [],
    ...team.candidates.length ? ["", "## Candidate members (the pool)", ...candidateList(team), "", ...formingRules()] : [],
    "",
    "## Collaboration mode",
    `Configured mode: ${MODE_LINE[team.mode]}`,
    "",
    ...modeRules(),
    "",
    ...delegationRules(team),
    "",
    ...teamRules(),
    "",
    "## Rules",
    `- Start and message members only with \`${TEAM_BIN}\`. Never start them yourself with \`orca agent launch\`, \`orca orchestration\`, sub-agents or other tools: \`${TEAM_BIN}\` gives each role its own agent, model and place on the team's dashboard.`,
    `- If \`${TEAM_BIN}\` is not found or says the plugin is not running, tell the user that the Conductor plugin is not available and stop. Do not work around it.`,
    "- Keep members inside their folders. When a member is blocked (a permission prompt or an error), tell the user which role and why."
  ].filter((line, index, lines) => line !== "" || lines[index - 1] !== "").join("\n");
}
var LAUNCH_PROMPT_END = "with their confirming words.";
function leadStartPrompt(team, source, request, pending) {
  const head = `${PLUGIN_MESSAGE_PREFIX} You are the lead of the agent team "${team.name || source}". Run \`${T.status}\` now: it prints your standing instructions, the team and the collaboration mode. Follow them for the whole session; start and message members only through \`${TEAM_BIN}\`.`;
  if (pending) {
    return [
      head,
      `The user's request:
${request.trim()}`,
      "An imported plan is already recorded. Show this brief and task plan to the owner, ask them to confirm or correct it, and end your turn. Do not start members or record a new brief.",
      briefText({ ...pending.brief, userConfirmation: "" }),
      "Task plan:",
      pending.tasks.map((task, index) => `${index + 1}. ${task.title} (${task.role ?? "anyone"})${task.after?.length ? ` · after ${task.after.join(", ")}` : ""}${task.files?.length ? ` · files: ${task.files.join(", ")}` : ""}${task.detail ? `
   ${task.detail}` : ""}`).join("\n"),
      `Roles: ${pending.roles.join(", ")} · rounds: ${pending.rounds}${pending.planApproval ? " · plans need your approval" : ""}`,
      `After the owner replies to confirm, run \`${T.kickoff}\` ${LAUNCH_PROMPT_END}`
    ].join("\n\n");
  }
  return request.trim() ? `${head}

The user's request:
${request.trim()}` : `${head}

Then reply with a short summary of the team (roles and candidates with agent/model) and the mode, and say you are ready for a request. Do not start members yet.`;
}
function memberSystemPrompt(team, role) {
  return [
    `You are the "${role.name}" member of an agent team in Orca. Your work comes from the team's lead, not from the user directly.`,
    team.goal.trim() ? `Team goal: ${team.goal.trim()}` : "",
    role.folders.length ? `Your folders: ${role.folders.join(", ")}. Stay inside them unless a task says otherwise.` : "You have no folder limit, but keep to what your task asks.",
    role.instructions.trim() ? `Role notes: ${role.instructions.trim()}` : "",
    `You reach the team only through the \`${TEAM_BIN}\` command on your PATH (\`${TEAM_BIN} <command> '<json>'\`, or the JSON on stdin; \`${TEAM_BIN} help\` lists the commands). Messages for you are added to the output of any ${TEAM_BIN} command you run.`,
    `Each message from the lead says what kind of run it is: a delegation task, which you do alone and finish with \`${M.report}\`, or a team run with a shared task board and message board, which you use through \`${M.read}\`, \`${M.task}\`, \`${M.post}\` and \`${M.claim}\`.`
  ].filter(Boolean).join("\n");
}
function roleHeader(role) {
  return [
    `Your role in this session: ${role.name}.`,
    role.instructions.trim() ? `Role notes: ${role.instructions.trim()}` : "",
    role.folders.length ? `Your folders: ${role.folders.join(", ")}.` : ""
  ].filter(Boolean).join(" ");
}
function delegationTaskPrompt(run, task) {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Delegation task from the lead (run ${run.id}).`,
    "You work on this task alone. You don't see the other members' tasks and they don't see yours; only the lead reads your result.",
    "",
    "## Task",
    task.trim(),
    "",
    "## When you finish",
    `Report with \`${M.report}\` (JSON field \`result\`: what you changed (files), how you checked it, and anything left or blocked, at most 300 words), then end your turn. If you can't run it, end with that report as your reply.`
  ].join("\n");
}
function rosterLines(roster) {
  return roster.map((role) => `- ${role.name}: folders ${role.folders.length ? role.folders.join(", ") : "(any)"}${role.instructions.trim() ? ` · ${role.instructions.trim()}` : ""}`);
}
var sameRole2 = (a, b) => (a ?? "").toLowerCase() === b.toLowerCase();
function taskBrief(task) {
  return [task.id + ": " + task.title, task.detail, task.files.length ? `Files: ${task.files.join(", ")}` : "", task.feedback ? `Sent back before: ${task.feedback}` : ""].filter(Boolean).join("\n");
}
function boardProtocol(run) {
  return [
    `- Run \`${M.read}\` first: it shows the brief, the task board and the posts.`,
    `- Claim a task with \`${M.task} '{"action":"claim"}'\` (add "id" for a given one) before you start it. A task that waits for others can't be claimed until they are done. Claiming a task claims its files too.`,
    ...run.planApproval ? [`- This run needs plan approval: after claiming a task, submit your plan (action "plan", id, text: what you will change and how you will check it) and end your turn. You are woken when the lead approves it or sends it back; only do the work once it is approved.`] : [],
    `- When a task is finished, mark it done (action "done", id, result: what you changed and how you checked it). Then take the next ready task: tasks for your role first, then tasks for anyone.`,
    `- Work you find that someone else should do: add a task (action "add", with its role). A task you can't finish: put it back (action "release") and say why on the board.`,
    `- Before editing files outside your tasks' files, claim them with \`${M.claim}\`. A path another member holds is refused: ask them on the board.`,
    `- Messages: post with \`${M.post}\` and set \`to\` to roles, a member's title (such as api 2), "lead" or "${TO_ALL}". Messages for you arrive in the output of any ${TEAM_BIN} command you run, and wake you when you are idle. Answer questions addressed to you.`,
    `- When no ready task is left for you, post "done" with a short summary and end your turn. The plugin wakes you when a task opens up for you.`
  ];
}
function teamKickoffPrompt(run, brief, roster, role, header = "") {
  const mine = run.tasks.filter((task) => taskReady(run, task) && (task.role === null || sameRole2(task.role, role.name)));
  return [
    `${PLUGIN_MESSAGE_PREFIX} Team run ${run.id} started (round ${run.round} of ${run.rounds}). The user and the lead agreed this brief:`,
    "",
    briefText(brief),
    "",
    "## Members in this run",
    ...rosterLines(roster),
    `You are "${role.name}".${header ? ` ${header}` : ""}`,
    "",
    "## The task board",
    taskBoardText(run),
    mine.length ? `Ready for you now: ${mine.map((task) => task.id).join(", ")}.` : "No task is ready for you yet; read the board, help where asked, and you are woken when one opens up.",
    "",
    "## How the team works",
    ...boardProtocol(run)
  ].join("\n");
}
function assignmentPrompt(run, task, header = "") {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Task ${task.id} on team run ${run.id} is yours now (claimed for you).${header ? ` ${header}` : ""}`,
    "",
    taskBrief(task),
    "",
    run.planApproval ? `Submit your plan for it (\`${M.task}\`, action "plan") and end your turn; do the work once the lead approves it.` : `Do it, then mark it done (\`${M.task}\`, action "done", with what you changed and how you checked it). Then take the next ready task, or post "done" and end your turn when none is left.`,
    `Read the board first (\`${M.read}\`) if you need the brief or what others did.`
  ].join("\n");
}
function verdictLine(task) {
  return task.plan?.status === "approved" ? `The lead approved your plan for ${task.id} "${task.title}"${task.plan.feedback ? `: ${task.plan.feedback}` : "."} Do the task now, then mark it done (\`${M.task}\`, action "done").` : `The lead sent back your plan for ${task.id} "${task.title}": ${task.plan?.feedback ?? ""} Revise it and submit it again (\`${M.task}\`, action "plan").`;
}
function planReviewedPrompt(run, tasks) {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Team run ${run.id}: the lead decided on your plan${tasks.length === 1 ? "" : "s"}.`,
    ...tasks.map((task) => `- ${verdictLine(task)}`),
    "",
    `When that is done, take the next ready task, or post "done" and end your turn.`
  ].join("\n");
}
function taskReminderPrompt(run, tasks) {
  const ids = tasks.map((task) => `${task.id} "${task.title}"`).join(", ");
  return [
    `${PLUGIN_MESSAGE_PREFIX} Team run ${run.id}: your turn ended while you still hold ${ids}.`,
    `- Finished it: mark it done (\`${M.task}\`, action "done", id, result: what you changed and how you checked it).`,
    `- Can't finish it: put it back (\`${M.task}\`, action "release", id) and say why on the board (\`${M.post}\`).`,
    `- Still on it, or waiting for something (an answer, a background command): say what in one line and end your turn. The task stays yours.`
  ].join("\n");
}
function stalledLine(run) {
  const stalled = stalledTasks(run);
  if (!stalled.length) return "";
  const list = stalled.map((task) => `${task.id} (${task.ownerTitle ?? "?"})`).join(", ");
  return stalled.length === 1 ? `${list} is still held by its owner, which stopped without finishing it: wake the owner with \`${T.send}\`, or take the task off it (\`${T.tasks}\`, state "todo", with role to give it to another role).` : `${list} are still held by owners that stopped without finishing them: wake the owners with \`${T.send}\`, or take the tasks off them (\`${T.tasks}\`, state "todo", with role to give them to another role).`;
}
function teamRoundPrompt(run, since) {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Team run ${run.id}, round ${run.round} of ${run.rounds}: review.`,
    `Read the board (\`${M.read} '{"since":${since}}'\`) and the task board. Check the done tasks of the others that touch your area against the brief and each task's details: interfaces, names, data formats and files you both rely on.`,
    `Send back a task that misses them (\`${M.task}\`, action "reject", id, reason): it goes back to its role with your reason. Answer messages addressed to you, and fix your own tasks if they come back.`,
    `Then post "done" with what you checked and what you sent back, or "no findings", and end your turn.`
  ].join("\n");
}
function mentionPrompt(run, posts) {
  return [
    `${PLUGIN_MESSAGE_PREFIX} Team run ${run.id}:`,
    inboxText(posts),
    "",
    `Act on what concerns your part. Answer questions with \`${M.post}\` (kind "answer", to the author). Take a ready task if one is yours (\`${M.task}\`), otherwise post "done" with what changed and end your turn.`
  ].join("\n");
}
function leadNoticePrompt(run) {
  if (run.mode === "team") {
    const open6 = run.tasks.filter((task) => task.state === "todo" || task.state === "doing").length;
    const stalled = stalledLine(run);
    return `${PLUGIN_MESSAGE_PREFIX} Team run ${run.id} "${run.title}" finished round ${run.round} of ${run.rounds}${open6 ? ` with ${open6} task${open6 === 1 ? "" : "s"} still open` : ""}.${stalled ? ` ${stalled}` : ""} Run \`${T.wait}\` (it returns at once) and \`${T.board}\` to read the board, check the done tasks against the brief's acceptance criteria, send back what misses them (\`${T.tasks}\`), and report to the user.`;
  }
  return `${PLUGIN_MESSAGE_PREFIX} Delegation run ${run.id} "${run.title}": every member has finished. Run \`${T.wait}\` (it returns at once) to collect their results, then report to the user.`;
}
function leadAttentionPrompt(run, mail, attention) {
  const lines = [`${PLUGIN_MESSAGE_PREFIX} Run ${run.id} "${run.title}" needs you.`];
  if (mail.length) lines.push("", inboxText(mail), "", `Answer with \`${T.broadcast}\` or \`${T.send}\`; ask the user first when it changes the requirement.`);
  if (attention.length) lines.push("", `Waiting for the user (a permission prompt in their terminal or chat): ${attention.map((member) => `${member.title} (${member.role})`).join(", ")}. Tell the user which member needs them; it carries on once they answer.`);
  lines.push("", "Then end your turn: the plugin messages you again when the run needs you.");
  return lines.join("\n");
}
function planWaitingPrompt(run, task) {
  return `${PLUGIN_MESSAGE_PREFIX} ${task.ownerTitle ?? "A member"} submitted a plan for ${task.id} "${task.title}" in team run ${run.id}:
${task.plan?.text ?? ""}

Approve it or send it back with feedback (\`${T.tasks}\`, review), then end your turn: the plugin messages you again when the run needs you.`;
}
function modeChangedPrompt(mode, configured) {
  const now2 = mode ?? configured;
  return `${PLUGIN_MESSAGE_PREFIX} The user set this session's collaboration mode to ${now2}${mode === null ? " (the team's mode)" : ""}. ${MODE_LINE[now2]} Follow it from the next request; a run already in progress keeps its mode.`;
}
function chatNote(bin) {
  return [
    `${PLUGIN_MESSAGE_PREFIX} You run as an Orca chat, so \`${TEAM_BIN}\` is not on your PATH. Run it by its full path:`,
    `  '${bin}' status`,
    `Team messages from the lead or other members arrive as Orca mail (a message from "Conductor"). Answer with \`${TEAM_BIN}\` tools, such as ${M.report}, not with \`orca orchestration reply\`.`
  ].join("\n");
}
function memberStartPrompt(team, role, work) {
  return `${memberSystemPrompt(team, role)}

${work}`;
}

// src/shared/planner.ts
var EXAMPLE = {
  version: 1,
  name: "<short team name>",
  goal: "<the goal>",
  mode: "auto",
  lead: { agent: "claude", model: "<optional model id>" },
  roles: [{ name: "<lowercase role>", agent: "<agent cli>", model: "<optional model id>", folders: ["<relative/path>"], instructions: "<what this role does>" }],
  candidates: [{ name: "<short handle, may be empty>", agent: "<agent cli>", model: "<optional model id>", notes: "Good at / suited for: …\nCost or speed: …\nDo not give it: …" }]
};
function plannerPrompt(goal, file, known = KNOWN_AGENTS) {
  const given = goal.trim();
  const agents = known.join(" ");
  return [
    "[conductor] Design an agent team for this project and write it as a team file. A lead runs the team; each member runs in the lead's workspace on its own agent CLI and model.",
    given ? `Goal: ${given}` : "No goal was given: first read the project (README, layout, main sources) to work out what it is and what work it needs, then write the goal yourself.",
    "",
    "## Steps",
    `1. Check which agent CLIs are installed: \`for a in ${agents}; do command -v $a >/dev/null && echo $a; done\`. Use only installed ones.`,
    `2. Write the team as JSON to ${file} (relative to the current directory; create the folder if needed), in exactly this shape:`,
    "```json",
    JSON.stringify(EXAMPLE, null, 2),
    "```",
    `3. Run \`agent-team check-team ${file}\` and fix the file until it passes.`,
    "4. End with one or two sentences on the team and its mode. Change no other file of the project.",
    "",
    "## Rules",
    `- mode: "delegation" (${MODE_SPECS.delegation.pattern}: the lead splits each request and members work alone) when ${MODE_SPECS.delegation.fit}; "team" (${MODE_SPECS.team.pattern}: intake with the user, then a shared task board and review) when ${MODE_SPECS.team.fit}; "auto" to let the lead pick per request; "none" for no members. Prefer "auto" unless the goal clearly calls for one.`,
    "- Fixed roles own stable areas of the project (folders): 2 to 6, with separate work. Candidates are a pool of models the lead assigns work to by their notes: 2 to 4 that differ in strengths. Use either or both, never neither.",
    "- model may be empty (the CLI's default); otherwise use a model id that CLI accepts, such as opus / sonnet / haiku for claude."
  ].join("\n");
}

// src/shared/flow.ts
var MAX_EVENTS = 400;
var FOLD_MS = 9e4;
var FOLDED = /* @__PURE__ */ new Set(["read", "deliver"]);
var clip = (text2, max) => {
  const value = (text2 ?? "").replace(/\s+/g, " ").trim();
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
};
var range = (from, to) => to > from + 1 ? `#${from + 1}–#${to}` : `#${to}`;
function logEvents(run, events, now2) {
  if (!events.length) return run;
  const log = [...run.events ?? []];
  let seq = run.eventSeq ?? log.at(-1)?.seq ?? 0;
  for (const event of events) {
    if (FOLDED.has(event.action)) {
      const index = log.findLastIndex((entry) => entry.component === event.component && entry.action === event.action && entry.to.join() === event.to.join());
      const last = index >= 0 ? log[index] : void 0;
      if (last && index >= log.length - 6 && Date.parse(now2) - Date.parse(last.at) < FOLD_MS) {
        const start = last.subject.match(/^#(\d+)/)?.[1];
        const end = event.subject.match(/(\d+)$/)?.[1];
        log[index] = { ...last, at: now2, count: last.count + 1, subject: start && end && Number(end) > Number(start) ? `#${start}–#${end}` : event.subject };
        continue;
      }
    }
    seq += 1;
    log.push({ ...event, seq, at: now2, count: 1 });
  }
  return { ...run, events: log.slice(-MAX_EVENTS), eventSeq: seq };
}
function traceRun(before, after, actor = "plugin") {
  const events = [];
  const add = (component, action, direction, from, to = [], subject = "", note = "") => events.push({ component, action, direction, from, to, subject, note });
  const prior = before ?? { ...after, brief: null, members: [], posts: [], claims: [], tasks: [], batches: [], leadReadSeq: 0, leadInboxSeq: 0, notifiedRound: 0, round: after.round };
  const delegation = after.mode === "delegation";
  for (const batch of after.batches ?? []) {
    const was = (prior.batches ?? []).find((entry) => entry.round === batch.round && entry.at === batch.at);
    if (!was) {
      if (batch.followUp) add("split", "followup", "in", "lead", [], String(batch.round), clip(batch.title, 120));
      else add("split", "split", "in", "lead", [], String(batch.round), clip(batch.title, 120));
      if (batch.warnings.length) add("split", "warn", "in", "plugin", [], String(batch.round), clip(batch.warnings.join("; "), 200));
    }
    if (batch.summaryAt && !was?.summaryAt) {
      add("summary", "summarize", "in", "lead", [], String(batch.round), clip(batch.summary, 160));
      add("summary", "deliver", "out", "lead", ["user"], String(batch.round), "");
    }
  }
  if (!prior.brief && after.brief) {
    if (after.brief.userConfirmation) add("brief", "confirm", "in", "user", [], "", clip(after.brief.userConfirmation, 160));
    add("brief", "publish", "in", "lead", [], "", clip(after.brief.title, 120));
  }
  for (const member of after.members) {
    const was = prior.members.find((entry) => entry.agentId === member.agentId);
    if (!was && after.mode === "team" && after.brief) add("brief", "deliver", "out", actor, [member.agentId], "", member.role);
    if (delegation && was?.state === "working" && member.state === "attention") add("contexts", "attention", "in", member.agentId, [], member.role);
    if (delegation && was?.state === "attention" && member.state === "working") add("contexts", "resume", "in", member.agentId, [], member.role);
    if (after.mode === "delegation" && was && (was.state === "working" || was.state === "attention") && (member.state === "done" || member.state === "failed")) {
      add("reports", "report", "in", member.agentId, ["lead"], "", clip(member.result, 160));
    }
    if (after.mode === "delegation" && was && !was.collected && member.collected && member.state !== "working") add("reports", "collect", "out", "lead", ["lead"], "", member.title);
    const read = was !== void 0 && member.readSeq > was.readSeq;
    if (read) add("board", "read", "out", member.agentId, [member.agentId], range(was.readSeq, member.readSeq));
    else if (was && member.inboxSeq > was.inboxSeq) add("board", "deliver", "out", "plugin", [member.agentId], range(was.inboxSeq, member.inboxSeq));
  }
  const leadRead = before !== null && after.leadReadSeq > prior.leadReadSeq;
  if (leadRead) add("board", "read", "out", "lead", ["lead"], range(prior.leadReadSeq, after.leadReadSeq));
  else if (before && after.leadInboxSeq > prior.leadInboxSeq) add("board", "deliver", "out", "plugin", ["lead"], range(prior.leadInboxSeq, after.leadInboxSeq));
  const lastSeq = prior.posts.at(-1)?.seq ?? 0;
  for (const post of after.posts.filter((entry) => entry.seq > lastSeq)) {
    add("board", "post", "in", post.author === "lead" ? "lead" : post.agentId, post.to, `#${post.seq}`, `${post.kind}: ${clip(post.text, 140)}`);
  }
  for (const task of after.tasks) traceTask(prior.tasks.find((entry) => entry.id === task.id), task, actor, add, delegation);
  const key2 = (claim2) => `${claim2.agentId}\0${claim2.path}`;
  const had = new Set(prior.claims.map(key2));
  const has = new Set(after.claims.map(key2));
  const byAgent = (claims) => {
    const grouped = /* @__PURE__ */ new Map();
    for (const claim2 of claims) grouped.set(claim2.agentId, [...grouped.get(claim2.agentId) ?? [], claim2.path || "."]);
    return grouped;
  };
  for (const [agentId, paths] of byAgent(after.claims.filter((claim2) => !had.has(key2(claim2))))) add("claims", "claim", "in", agentId, [], paths.join(", "));
  for (const [agentId, paths] of byAgent(prior.claims.filter((claim2) => !has.has(key2(claim2))))) add("claims", "release", "in", agentId, [], paths.join(", "));
  if (before && after.round > prior.round && !delegation) {
    add("board", "round", "out", actor, after.members.filter((member) => member.state === "working").map((member) => member.agentId), String(after.round));
  }
  if (before && prior.status === "active" && after.status === "closed") add(delegation ? "summary" : "tasks", "close", "in", actor);
  return events;
}
function taskBoardReturn(was, task, actor) {
  if (was.state === task.state) return;
  if (task.state === "dropped") return "drop";
  if (task.state !== "todo") return;
  if (was.state === "done") return "reject";
  if (was.state === "doing") return was.owner && (actor === was.owner || task.returnedBy === was.owner) ? "release" : "reassign";
}
function taskPlanReturned(was, task) {
  return was.plan?.status === "pending" && task.plan?.status === "rejected";
}
function traceTask(was, task, actor, emit, delegation = false) {
  const id = task.id;
  const add = (component, action, ...rest) => {
    if (!delegation || component !== "tasks") return emit(component, action, ...rest);
    if (action !== "done") emit("split", action, ...rest);
  };
  if (!was) {
    add("tasks", "add", "in", actor === "plugin" && task.createdBy === "lead" ? "lead" : actor, [], id, clip(task.title, 100));
    if (task.state === "doing" && task.owner) add("tasks", "assign", "out", actor, [task.owner], id, clip(task.title, 100));
    return;
  }
  if (was.state !== task.state) {
    const returned = taskBoardReturn(was, task, actor);
    if (was.state === "todo" && task.state === "doing" && task.owner) {
      if (task.owner === actor && actor !== "plugin" && actor !== "lead") add("tasks", "claim", "out", task.owner, [task.owner], id, clip(task.title, 100));
      else if (task.owner === "lead" || actor === "lead") add("tasks", "selfClaim", "out", task.owner === "lead" ? "lead" : actor, [task.owner], id, clip(task.title, 100));
      else add("tasks", "assign", "out", actor, [task.owner], id, clip(task.title, 100));
    } else if (task.state === "done") {
      add("tasks", "done", "in", was.owner ?? actor, [], id, clip(task.result, 140));
    } else if (returned === "release") {
      add("tasks", "release", "in", was.owner, [], id, clip(task.feedback, 120));
    } else if (returned === "reassign") {
      add("tasks", "reassign", "in", actor, was.owner ? [was.owner] : [], id, clip(task.feedback, 120));
    } else if (returned === "reject") {
      add("tasks", "reject", "in", actor, [], id, clip(task.feedback, 140));
    } else if (returned === "drop") {
      add("tasks", "drop", "in", actor, [], id, clip(task.result || task.title, 100));
    } else if (was.state === "dropped") {
      add("tasks", "reopen", "in", actor, [], id, clip(task.title, 100));
    }
  } else if (was.title !== task.title || was.detail !== task.detail || was.role !== task.role || was.deps.join() !== task.deps.join() || was.files.join() !== task.files.join()) {
    add("tasks", "update", "in", actor, [], id, clip(task.title, 100));
  }
  const plan = task.plan;
  const old = was.plan;
  if (plan) {
    if (plan.status === "pending" && (!old || old.status !== "pending" || old.text !== plan.text)) add("plans", "submit", "in", task.owner ?? actor, [], id, clip(plan.text, 140));
    if (old?.status === "pending" && plan.status === "approved") add("plans", "approve", "in", actor === "plugin" ? "lead" : actor, [], id, clip(plan.feedback, 120));
    if (taskPlanReturned(was, task)) add("plans", "return", "in", actor === "plugin" ? "lead" : actor, [], id, clip(plan.feedback, 140));
  }
}

// docs/designs/project/canvas.json
var boards = {
  "DesignSystem.dc.html": {
    expand: "fill",
    h: 3050,
    page: "system",
    title: "Design system",
    w: 1400,
    x: 0,
    y: 0
  },
  "Factory.dc.html": {
    expand: "fill",
    h: 904,
    page: "factory",
    title: "Factory · Overview, Inbox, Approvals, Workstreams, Runs, Activity, Settings (concept)",
    w: 1400,
    x: 0,
    y: 0,
    is_interactive: true
  },
  "Main.dc.html": {
    h: 1860,
    page: "panel",
    title: "Panel · Session tab",
    w: 400,
    x: 0,
    y: 0
  },
  "PanelStart.dc.html": {
    h: 1180,
    page: "panel",
    title: "Panel · Start tab",
    w: 400,
    x: 480,
    y: 0
  },
  "PanelTeams.dc.html": {
    h: 1180,
    page: "panel",
    title: "Panel · Teams tab",
    w: 400,
    x: 960,
    y: 0
  },
  "SidebarOverview.dc.html": {
    x: 0,
    y: 0,
    w: 480,
    h: 1100,
    page: "sidebar-factory",
    title: "Sidebar · Overview tab (480 px)"
  },
  "SidebarInbox.dc.html": {
    x: 560,
    y: 0,
    w: 480,
    h: 1100,
    page: "sidebar-factory",
    title: "Sidebar · Inbox tab (480 px)"
  },
  "SidebarApprovals.dc.html": {
    x: 1120,
    y: 0,
    w: 480,
    h: 1100,
    page: "sidebar-factory",
    title: "Sidebar · Approvals tab (480 px)"
  },
  "SidebarRuns.dc.html": {
    x: 1680,
    y: 0,
    w: 480,
    h: 1100,
    page: "sidebar-factory",
    title: "Sidebar · Runs tab (480 px)"
  },
  "RoadmapTimeline.dc.html": {
    x: 0,
    y: 0,
    w: 1400,
    h: 1260,
    page: "roadmap",
    title: "Roadmap · timeline, Dec 8–31"
  },
  "RoadmapFeatures.dc.html": {
    x: 1480,
    y: 0,
    w: 1400,
    h: 2840,
    page: "roadmap",
    title: "Roadmap · features F1–F23"
  },
  "RoadmapRisks.dc.html": {
    x: 2960,
    y: 0,
    w: 1400,
    h: 880,
    page: "roadmap",
    title: "Roadmap · risks and decisions"
  },
  "PanelSession.dc.html": {
    h: 2102,
    page: "panel",
    title: "Panel · Session tab: run outcome and end time",
    w: 400,
    x: 1800,
    y: 0
  },
  "PanelArchive.dc.html": {
    h: 9893,
    page: "panel",
    title: "Panel · History tab: closed runs",
    w: 400,
    x: 2280,
    y: 0
  },
  "RunReportOutcome.dc.html": {
    h: 2287,
    page: "report",
    title: "Run report · outcome, end time and read-only",
    w: 900,
    x: 0,
    y: 0
  }
};

// src/shared/plan-template.ts
var MAX_PLAN_BYTES = 256 * 1024;
var MAX_TASKS = 30;
var MAX_DETAIL = 8e3;
var TEMPLATE = "conductor-plan v1";
var HEADERS = ["Template", "Status", "Review", "Mode", "Rounds", "Plan approval", "Team"];
var SECTIONS = ["Goal", "Requirements", "Decisions", "Design", "Constraints", "Risks", "Open Questions", "Acceptance", "Gates", "Not in scope"];
var SECTION_NAMES = /* @__PURE__ */ new Set([...SECTIONS, "Tasks", "Phases"]);
var CANVAS_BOARDS = Object.keys(boards);
var REVIEW_FILES = ["src/shared/ipc.ts", "src/shared/collab.ts", "src/shared/team.ts", "src/worker/store.ts"];
function markdownLines(text2) {
  const lines = [];
  let comment = false;
  let fence = "";
  for (const [index, raw] of text2.replace(/^\uFEFF/, "").split(/\r?\n/).entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = "";
      continue;
    }
    if (!comment && marker) {
      fence = marker[1];
      continue;
    }
    let source = raw;
    let visible = "";
    while (source) {
      const token = comment ? "-->" : "<!--";
      const at = source.indexOf(token);
      if (at < 0) {
        if (!comment) visible += source;
        break;
      }
      if (!comment) visible += source.slice(0, at);
      comment = !comment;
      source = source.slice(at + token.length);
    }
    if (visible.trim() || !comment && raw.trim() === "") lines.push({ line: index + 1, text: visible.trimEnd() });
  }
  return lines;
}
var unquote = (text2) => text2.trim().replace(/^(`+)([^`]*?)\1$/, "$2").trim();
var placeholder = (text2) => /^(?:TBD|TODO|<[^<>]+>|\[[^\[\]]+\])?$/i.test(unquote(text2));
var positive = (text2) => /^[1-9]\d*$/.test(text2) && Number.isSafeInteger(Number(text2));
function parsePlan(text2) {
  const errors = [];
  const headers = /* @__PURE__ */ new Map();
  const sections = /* @__PURE__ */ new Map();
  if (new TextEncoder().encode(text2).length > MAX_PLAN_BYTES) {
    errors.push({ code: "PLAN_SIZE", line: 1, message: `Plan exceeds ${MAX_PLAN_BYTES} bytes.` });
    return { title: { line: 1, text: "" }, headers, sections, errors };
  }
  const lines = markdownLines(text2);
  const first = lines.findIndex((line) => line.text.trim());
  const heading = lines[first];
  const title = { line: heading?.line ?? 1, text: /^#\s+(\S.*)$/.exec(heading?.text ?? "")?.[1] ?? "" };
  const report = (code, line, message) => errors.push({ code, line, message });
  if (placeholder(title.text)) report("TITLE", title.line, "Provide a title in the H1 heading.");
  let section;
  let inHeader = true;
  for (const row of lines.slice(first + 1)) {
    const h2 = /^##\s+(\S.*)$/.exec(row.text);
    if (h2) {
      inHeader = false;
      section = void 0;
      const name2 = h2[1];
      if (!SECTION_NAMES.has(name2)) continue;
      if (sections.has(name2)) report("SECTION_DUPLICATE", row.line, `Duplicate section: ${name2}.`);
      else {
        section = { ...row, body: [] };
        sections.set(name2, section);
      }
    } else if (section) section.body.push(row);
    else if (inHeader && row.text.trim()) {
      const field = /^([^:]+):\s*(.*)$/.exec(row.text);
      const key2 = field?.[1].trim();
      if (!key2 || !HEADERS.some((name2) => name2 === key2)) report("HEADER_KEY", row.line, `Unknown header: ${key2 ?? row.text}.`);
      else if (headers.has(key2)) report("HEADER_DUPLICATE", row.line, `Duplicate header: ${key2}.`);
      else headers.set(key2, { line: row.line, text: unquote(field[2]) });
    }
  }
  return { title, headers, sections, errors };
}
function numbered(section, report) {
  if (!section) return [];
  const items = [];
  let item;
  for (const row of section.body) {
    if (!row.text.trim()) continue;
    const match = /^ {0,3}[1-9]\d*\.\s*(.*)$/.exec(row.text);
    if (match) {
      item = { ...row, text: match[1], body: [] };
      items.push(item);
    } else if (item && /^\s/.test(row.text)) item.body.push(row);
    else report("LIST_ITEM", row.line, "Expected a numbered list item or its indented continuation.");
  }
  if (!items.length) report("REQUIRED_VALUE", section.line, "Provide at least one numbered list item.");
  return items;
}
var joined = (block) => [block.text, ...block.body.map(({ text: text2 }) => text2.trim())].join("\n").trim();
function refs(text2, prefix = "") {
  const numbers = text2.split(",").map((part) => part.trim());
  if (!numbers.every((part) => part.startsWith(prefix) && positive(part.slice(prefix.length)))) return null;
  const ids = numbers.map((part) => Number(part.slice(prefix.length)));
  return new Set(ids).size === ids.length ? ids : null;
}
function fields(block, required2, optional2, report) {
  const values = /* @__PURE__ */ new Map();
  let active;
  for (const row of block.body) {
    if (!row.text.trim()) continue;
    const field = /^[-*+]\s+([^:]+):\s*(.*)$/.exec(row.text);
    if (field) {
      const name2 = field[1];
      active = void 0;
      if (!required2.includes(name2) && !optional2.includes(name2)) report("FIELD_KEY", row.line, `Unknown field: ${name2}.`);
      else if (values.has(name2)) report("FIELD_DUPLICATE", row.line, `Duplicate field: ${name2}.`);
      else {
        active = { line: row.line, text: field[2] };
        values.set(name2, active);
      }
    } else if (active && /^\s/.test(row.text)) active.text += `
${row.text.trim()}`;
    else report("FIELD_KEY", row.line, "Expected a field bullet or its indented continuation.");
  }
  for (const name2 of required2) {
    const value = values.get(name2);
    if (!value) report("FIELD_REQUIRED", block.line, `Missing ${name2}.`);
    else if (placeholder(value.text)) report("REQUIRED_VALUE", value.line, `Provide ${name2}.`);
  }
  return values;
}
function splitHeadings(lines, depth) {
  const intro = [];
  const blocks = [];
  const marker = `${"#".repeat(depth)} `;
  let block;
  for (const row of lines) {
    if (row.text.startsWith(marker)) {
      block = { ...row, text: row.text.slice(marker.length).trim(), body: [] };
      blocks.push(block);
    } else (block?.body ?? intro).push(row);
  }
  return { intro, blocks };
}
function readTasks(rows, depth, phaseLine, labels, phase, report) {
  const { intro, blocks } = splitHeadings(rows, depth);
  const unexpected = intro.find((row) => row.text.trim());
  if (unexpected) report("TASK_NUMBER", unexpected.line, "Expected a numbered task heading.");
  if (!blocks.length) report("FIELD_REQUIRED", phaseLine, "Provide at least one task for this phase.");
  if (blocks.length > MAX_TASKS) report("TASK_LIMIT", blocks[MAX_TASKS].line, `A phase permits at most ${MAX_TASKS} tasks.`);
  const tasks = [];
  for (const block of blocks) {
    const match = /^([1-9]\d*)\.\s+(.+)$/.exec(block.text);
    const expected = labels.size + 1;
    if (!match || Number(match[1]) !== expected) {
      report("TASK_NUMBER", block.line, `Expected task ${expected} in global order.`);
      continue;
    }
    const title = match[2];
    if (placeholder(title)) report("REQUIRED_VALUE", block.line, `Provide a title for task ${expected}.`);
    labels.set(expected, phase);
    const values = fields(block, ["Role", "After", "Files", "Done when"], ["Screens", "Detail"], report);
    const roleRow = values.get("Role");
    const rawRole = unquote(roleRow?.text ?? "");
    const role = rawRole === "anyone" ? null : rawRole;
    if (/^(?:lead|owner)$/i.test(rawRole)) report("ROLE_UNKNOWN", roleRow.line, `${rawRole} is a gate, not a task role.`);
    const afterRow = values.get("After");
    const afterText = unquote(afterRow?.text ?? "none");
    const after = afterText === "none" ? [] : refs(afterText);
    if (!after || after.some((n) => n >= expected || labels.get(n) !== phase)) {
      report("AFTER_REF", afterRow?.line ?? block.line, "After must name distinct earlier tasks in this phase, or none.");
    }
    const filesRow = values.get("Files");
    const fileText = unquote(filesRow?.text ?? "");
    const noFiles = fileText === "none";
    const files = noFiles || !fileText ? [] : fileText.split(",").map(unquote);
    if (noFiles && !/review|verif/i.test(`${rawRole} ${title}`) || files.some((path) => placeholder(path) || path === "none" || /^(?:[/\\]|[a-z]:)|(?:^|[/\\])\.\.(?:$|[/\\])|\0/i.test(path))) {
      report("FILES", filesRow?.line ?? block.line, "Files must name repository-relative paths, or none for a review task.");
    }
    const canonicalFiles = files.map((path) => path.split(/[/\\]+/).filter((part) => part && part !== ".").join("/") || ".");
    const done = values.get("Done when");
    if (done && !placeholder(done.text) && /^(?:done|complete|works|verified|passes)[.!]?$/i.test(done.text.trim())) {
      report("DONE_WHEN", done.line, "Done when must identify a command or an observable check.");
    }
    tasks.push({
      n: expected,
      line: block.line,
      title,
      role,
      roleLine: roleRow?.line ?? block.line,
      after: after ?? [],
      files: canonicalFiles,
      filesLine: filesRow?.line ?? block.line,
      done: done?.text.trim() ?? "",
      screens: values.get("Screens"),
      detail: values.get("Detail")?.text.trim() ?? ""
    });
  }
  return tasks;
}
function tagged(text2, line, tasks, report) {
  const marker = /\(\s*applies to\b/i.exec(text2);
  if (!marker) return { text: text2, targets: [] };
  const match = /^\(applies to:\s*([^()]*)\)$/.exec(text2.slice(marker.index));
  const targets = match ? refs(match[1]) : null;
  if (!targets || targets.some((n) => !tasks.has(n))) report("TAG_TARGET", line, "The applies-to tag must end the item and name distinct existing tasks.");
  return { text: text2.slice(0, marker.index).trimEnd(), targets: targets ?? [] };
}
function validatePlan(plan, options = {}) {
  const errors = [...plan.errors];
  const invalid = () => ({ errors: errors.sort((a, b) => a.line - b.line), selection: null });
  if (errors.some(({ code }) => code === "PLAN_SIZE")) return invalid();
  const report = (code, line, message) => errors.push({ code, line, message });
  const { headers, sections, title } = plan;
  const tasksSection = sections.get("Tasks");
  const phasesSection = sections.get("Phases");
  if (Boolean(tasksSection) === Boolean(phasesSection)) report("PLAN_FORM", phasesSection?.line ?? title.line, "Provide exactly one Tasks or Phases section.");
  const header = (name2, valid) => {
    const entry = headers.get(name2);
    if (!entry) report("HEADER_REQUIRED", title.line, `Missing ${name2} header.`);
    else if (placeholder(entry.text)) report("REQUIRED_VALUE", entry.line, `Provide a value for ${name2}.`);
    else if (!valid(entry.text)) report("HEADER_VALUE", entry.line, `Invalid ${name2}: ${entry.text}.`);
    return entry?.text ?? "";
  };
  header("Template", (value) => value === TEMPLATE);
  const status = header("Status", (value) => /^(?:draft|approved(?: \([^()]+\))?)$/.test(value));
  const review = header("Review", (value) => value === "egm-required" || value === "optional");
  header("Mode", (value) => value === "team");
  const rounds = Number(header("Rounds", (value) => positive(value) && Number(value) <= MAX_ROUNDS));
  const planApproval = header("Plan approval", (value) => value === "yes" || value === "no") === "yes";
  const teamHeader = phasesSection ? "" : header("Team", () => true);
  if (phasesSection && headers.has("Team")) report("HEADER_VALUE", headers.get("Team").line, "Use Team in each phase, not in the header.");
  for (const name2 of SECTIONS) if (!sections.has(name2)) report("SECTION_REQUIRED", title.line, `Missing ${name2} section.`);
  const labels = /* @__PURE__ */ new Map();
  const phases = [];
  if (phasesSection) {
    const { intro, blocks } = splitHeadings(phasesSection.body, 3);
    const unexpected = intro.find((row) => row.text.trim());
    if (unexpected || !blocks.length) report("PHASE_NUMBER", unexpected?.line ?? phasesSection.line, "Expected Phase 1 heading.");
    for (const [index, block] of blocks.entries()) {
      const n = index + 1;
      const match = /^Phase ([1-9]\d*):\s+(.+)$/.exec(block.text);
      if (!match || Number(match[1]) !== n) report("PHASE_NUMBER", block.line, `Expected Phase ${n} heading.`);
      else if (placeholder(match[2])) report("REQUIRED_VALUE", block.line, `Provide a title for Phase ${n}.`);
      const firstTask = block.body.findIndex((row) => row.text.startsWith("#### "));
      const values = fields({ ...block, body: firstTask < 0 ? block.body : block.body.slice(0, firstTask) }, ["Team", "Entry", "Exit"], [], report);
      const rawEntry = unquote(values.get("Entry")?.text ?? "none");
      const entry = rawEntry === "none" ? [] : refs(rawEntry);
      if (!entry || entry.some((task) => !labels.has(task))) report("ENTRY_REF", values.get("Entry")?.line ?? block.line, "Entry must name distinct earlier-phase tasks, or none.");
      const tasks2 = readTasks(firstTask < 0 ? [] : block.body.slice(firstTask), 4, block.line, labels, n, report);
      phases.push({ n, team: unquote(values.get("Team")?.text ?? ""), entry: entry ?? [], tasks: tasks2 });
    }
  } else if (tasksSection) {
    phases.push({ n: 1, team: teamHeader, entry: [], tasks: readTasks(tasksSection.body, 3, tasksSection.line, labels, 1, report) });
  }
  const selected = phases[(options.phase ?? 1) - 1];
  if (phasesSection && (options.phase === void 0 || !selected)) report("PHASE_SELECTION", phasesSection.line, "Select an existing phase number for a plan with Phases.");
  if (tasksSection && !phasesSection && options.phase !== void 0) report("PHASE_SELECTION", tasksSection.line, "Do not select a phase for a plan with Tasks.");
  const goals = /* @__PURE__ */ new Map();
  const goalSection = sections.get("Goal");
  for (const row of goalSection?.body ?? []) {
    if (!row.text.trim()) continue;
    const match = /^G([1-9]\d*):\s*(.*)$/.exec(row.text.trim());
    const expected = goals.size + 1;
    if (!match || Number(match[1]) !== expected) report("GOAL_ID", row.line, `Expected G${expected}: followed by a checkable goal.`);
    else {
      if (placeholder(match[2])) report("REQUIRED_VALUE", row.line, `Describe the outcome for G${expected}.`);
      goals.set(expected, { ...row, text: `G${expected}: ${match[2]}` });
    }
  }
  if (goalSection && !goals.size) report("REQUIRED_VALUE", goalSection.line, "Provide at least one goal.");
  const list = (name2) => numbered(sections.get(name2), report).map((item) => {
    const text2 = joined(item);
    if (placeholder(text2)) report("REQUIRED_VALUE", item.line, `Provide a ${name2} item.`);
    return text2;
  });
  const requirements = list("Requirements");
  const constraints = list("Constraints");
  const acceptance = list("Acceptance");
  const outOfScope = list("Not in scope");
  const decisions = numbered(sections.get("Decisions"), report).map((item) => {
    const line = [item, ...item.body].find((row) => /\(\s*applies to\b/i.test(row.text))?.line ?? item.line;
    const decision = tagged(joined(item), line, labels, report);
    if (placeholder(decision.text)) report("REQUIRED_VALUE", item.line, "Provide a decision.");
    return decision;
  });
  const design = [];
  const designSection = sections.get("Design");
  if (designSection) {
    const { intro, blocks } = splitHeadings(designSection.body, 3);
    if (!blocks.length && placeholder(intro.map(({ text: text2 }) => text2).join("\n").trim())) report("REQUIRED_VALUE", designSection.line, "Provide a design.");
    for (const block of blocks) {
      const heading = tagged(block.text, block.line, labels, report);
      if (placeholder(heading.text)) report("REQUIRED_VALUE", block.line, "Provide a design heading.");
      if (heading.targets.length) design.push({ ...heading, text: [heading.text, ...block.body.map(({ text: text2 }) => text2)].join("\n").trim() });
    }
  }
  const proven = /* @__PURE__ */ new Set();
  const gates = numbered(sections.get("Gates"), report).map((item) => {
    const text2 = joined(item);
    const proof = /^(.*?)\s+\(proves:\s*([^()]*)\)$/s.exec(text2);
    const proofLine = item.body.at(-1)?.line ?? item.line;
    const ids = proof && (proof[1].match(/`/g)?.length ?? 0) % 2 === 0 ? refs(proof[2], "G") : null;
    if (!ids) report("GATE_PROOF", proofLine, "End the gate with (proves: G1, …) outside backticks, without repeats.");
    else {
      if (placeholder(proof[1].trim())) report("REQUIRED_VALUE", item.line, "Provide evidence for the gate.");
      for (const id of ids) {
        if (goals.has(id)) proven.add(id);
        else report("GOAL_UNKNOWN", proofLine, `This gate refers to unknown goal G${id}.`);
      }
    }
    return text2;
  });
  for (const [id, row] of goals) if (!proven.has(id)) report("GOAL_UNPROVED", row.line, `No gate proves G${id}.`);
  const riskIds = /* @__PURE__ */ new Set();
  const risks = [];
  const scopedRows = (name2) => {
    const section = sections.get(name2);
    const rows = section?.body.filter((row) => row.text.trim()) ?? [];
    if (section && !rows.length) report("REQUIRED_VALUE", section.line, `Provide ${name2}, or none.`);
    return rows.length === 1 && rows[0].text.trim() === "none" ? [] : rows;
  };
  for (const row of scopedRows("Risks")) {
    const match = /^K([1-9]\d*) — (.+?) — level (\S+) — guard: (.+?) — (\S+) (\S+)$/.exec(row.text.trim());
    if (!match || !positive(match[1]) || riskIds.has(match[1]) || placeholder(match[2]) || placeholder(match[4])) {
      report("RISK_FORMAT", row.line, "Use a unique K number, risk, level, guard and task or phase target.");
      continue;
    }
    const [, id, risk, levelText, guard, kind, targetText] = match;
    riskIds.add(id);
    const level = Number(levelText);
    const target = Number(targetText);
    if (!/^[1-5]$/.test(levelText)) report("RISK_LEVEL", row.line, "Risk level must be 1–5.");
    if (kind !== "task" && kind !== "phase" || !positive(targetText) || !(kind === "task" ? labels.has(target) : target <= phases.length)) {
      report("RISK_TARGET", row.line, "A risk must target an existing task or phase.");
    } else risks.push({ kind, target, level, text: `K${id} — ${risk} — level ${level} — guard: ${guard}` });
  }
  const questionIds = /* @__PURE__ */ new Set();
  for (const row of scopedRows("Open Questions")) {
    const match = /^Q([1-9]\d*) — (.+?) — blocks: (.+?) — pick: (.+)$/.exec(row.text.trim());
    if (!match || !positive(match[1]) || questionIds.has(match[1]) || placeholder(match[2]) || placeholder(match[4])) {
      report("QUESTION_FORMAT", row.line, "Use a unique Q number, question, blocked tasks (or none) and recommended answer.");
      continue;
    }
    const [, id, question, blocks] = match;
    questionIds.add(id);
    const targets = blocks === "none" ? [] : refs(blocks);
    if (!targets || targets.some((n) => !labels.has(n))) report("QUESTION_TARGET", row.line, "A question must name distinct existing tasks, or none.");
    else if (selected) {
      const blocked = targets.filter((n) => labels.get(n) === selected.n);
      if (blocked.length) report("PHASE_BLOCKED", row.line, `Q${id} blocks tasks ${blocked.join(", ")}: ${question}`);
    }
  }
  const knownRoles = options.roles && new Set(options.roles);
  const canvasBoards = options.canvasBoards ?? CANVAS_BOARDS;
  const tasks = [];
  const first = selected?.tasks[0]?.n ?? 1;
  let reviewRequired = review === "egm-required" || Boolean(phasesSection && phases.length > 1);
  for (const phase of phases) {
    const ancestors = /* @__PURE__ */ new Map();
    for (const [i, task] of phase.tasks.entries()) {
      if (phase === selected && knownRoles && task.role && !placeholder(task.role) && !knownRoles.has(task.role) && !/^(?:lead|owner)$/i.test(task.role)) {
        report("ROLE_UNKNOWN", task.roleLine, `Unknown fixed role: ${task.role}.`);
      }
      if (task.files.some((file) => REVIEW_FILES.includes(file) || file.toLowerCase().includes("approval"))) reviewRequired = true;
      const ui = task.role === "builder-ui" || task.role === "ui-verifier" || task.files.some((file) => /^(?:src\/ui|docs\/designs)(?:\/|$)/.test(file));
      if (ui) {
        const screens = task.screens?.text.trim() ?? "";
        const words = screens.split(/[\s`(),;]+/);
        if (placeholder(screens) || !canvasBoards.some((name2) => words.some((word) => word === name2 || word === `docs/designs/project/${name2}`)) || !/\b(?:states?|empty|loaded|loading|populated|zero|legacy|feedback|error|narrow|long text)\b/i.test(screens)) {
          report("SCREENS", task.screens?.line ?? task.line, "Screens must name changed states and a board from docs/designs/project/canvas.json.");
        }
      }
      const waits = new Set(task.after);
      for (const dependency of task.after) for (const ancestor of ancestors.get(dependency) ?? []) waits.add(ancestor);
      ancestors.set(task.n, waits);
      for (const prior of phase.tasks.slice(0, i)) {
        if (task.role !== null && task.role === prior.role || waits.has(prior.n)) continue;
        const overlap = task.files.find((file) => prior.files.some((old) => pathsOverlap(file, old)));
        if (overlap !== void 0) report("FILES_OVERLAP", task.filesLine, `Tasks ${prior.n} and ${task.n} overlap at ${overlap} without a shared role or After path.`);
      }
      const parts = [`Plan task ${task.n}.`, `Done when: ${task.done}`];
      if (task.screens) parts.push(`Screens: ${task.screens.text.trim()}`);
      if (task.detail) parts.push(task.detail);
      for (const decision of decisions) if (decision.targets.includes(task.n)) parts.push(`Decision: ${decision.text}`);
      for (const block of design) if (block.targets.includes(task.n)) parts.push(block.text);
      for (const risk of risks) {
        if (risk.target !== (risk.kind === "task" ? task.n : phase.n)) continue;
        parts.push(risk.level === 5 ? `${risk.text}
Level 5: The lead must stop before dispatch and ask the owner for risk-specific approval. The assignee must stop before acting unless the owner explicitly approved this risk. Kickoff confirmation alone is not approval.` : risk.text);
      }
      const detail = parts.join("\n\n");
      if (detail.length > MAX_DETAIL) report("DETAIL_SIZE", task.line, `Projected task ${task.n} detail exceeds ${MAX_DETAIL} characters.`);
      if (phase === selected) tasks.push({ title: task.title, detail, role: task.role, after: task.after.map((n) => n - first + 1), files: task.files });
    }
  }
  if (errors.length || !selected) return invalid();
  return {
    errors,
    selection: {
      brief: {
        title: title.text,
        goal: Array.from(goals.values(), ({ text: text2 }) => text2).join("\n"),
        requirements,
        constraints: [...constraints, ...decisions.map(({ text: text2 }) => `Decision: ${text2}`)],
        acceptance: [...acceptance, ...gates.map((gate) => `Gate: ${gate}`)],
        outOfScope
      },
      tasks,
      selected,
      phases: phasesSection ? phases.length : null,
      rounds,
      planApproval,
      status,
      review: reviewRequired ? "egm-required" : "optional"
    }
  };
}
function projectPlan(selection) {
  const { brief, tasks, selected, phases, rounds, planApproval, review, status } = selection;
  const roles = [...new Set(tasks.flatMap(({ role }) => role ? [role] : []))];
  return {
    brief,
    roles,
    rounds,
    planApproval,
    tasks,
    team: selected.team,
    phase: phases === null ? null : selected.n,
    phases,
    labels: selected.tasks.map(({ n }) => n),
    entry: selected.entry,
    review,
    status
  };
}
var TEMPLATE_V1 = `# <Title>
Template: conductor-plan v1
Status: draft
Review: optional
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/<name>.team.json

## Goal
G1: <Checkable outcome for the user>

## Requirements
1. <What must be true when done>

## Decisions
1. <Settled choice> (applies to: 1)

## Design
### <Approach> (applies to: 1)
<Explain the approach or link to a longer design.>

## Constraints
1. <Limits the team must respect>

## Risks
none
<!-- K1 — <what can go wrong> — level 5 — guard: <guard> — task 1 -->
<!-- Use task N or phase K. Level 5 requires explicit risk approval before dispatch and before acting. -->

## Open Questions
none
<!-- Q1 — <question> — blocks: 1 — pick: <recommended answer> -->
<!-- Use blocks: none for an advisory question. -->

## Tasks
### 1. <Task title>
- Role: <Fixed team role or anyone>
- After: none
- Files: <Repository-relative paths, or none for review>
- Done when: <Command or observable check>
<!-- - Screens: <UI states to capture and design canvas board to match> -->
<!-- - Detail: <Context the member needs> -->

<!-- For multiple phases, remove the header Team and replace Tasks with Phases:
## Phases
### Phase 1: <Title>
- Team: .conductor/teams/<name>.team.json
- Entry: none
- Exit: <Checkable evidence>
#### 1. <Task title>
- Role: <Fixed team role or anyone>
- After: none
- Files: <Paths>
- Done when: <Command or observable check>
### Phase 2: <Title>
- Team: .conductor/teams/<name>.team.json
- Entry: 1
- Exit: <Checkable evidence>
#### 2. <Task title>
- Role: <Fixed team role or anyone>
- After: none
- Files: <Paths>
- Done when: <Command or observable check>
-->

## Acceptance
1. <Check, with the command or evidence that proves it>

## Gates
1. <Owner or lead gate and its evidence> (proves: G1)

## Not in scope
1. <What this plan does not do>

## Writer rules

1. A task is one member's work in one turn or a few: if it needs two roles, split it.
2. Every task names a role, or says "anyone" on purpose.
3. Two tasks that change the same file either wait for each other or go to the same role.
4. Every acceptance item says how it is checked.
5. At most 30 tasks (the \`brief\` tool's limit); a bigger plan is split into phases, each its own run.
6. A task that builds or changes a screen has a Screens line: the states to capture and the design canvas board to match. The UI build team's ui-verifier checks against it, and its lead asks the owner for one before kickoff if it is missing.
`;

// src/worker/collab.ts
import { readFile as readFile4 } from "node:fs/promises";
import { isAbsolute as isAbsolute2, join as join8 } from "node:path";
import { isDeepStrictEqual } from "node:util";

// src/worker/orchestra.ts
var supported = null;
var probedFor = null;
var generation = 0;
var lastSent = /* @__PURE__ */ new Map();
function orchestrationSupported(adapter) {
  return adapter ? probedFor === adapter ? supported ?? false : false : supported ?? false;
}
async function detectOrchestration(adapter) {
  if (probedFor === adapter && supported !== null) return supported;
  const asked = generation;
  const answer = await adapter.rawCli(["orchestration", "worker-start", "--help"], 2e4).then(() => true, () => false);
  if (asked !== generation) return false;
  supported = answer;
  probedFor = adapter;
  return answer;
}
function resetOrchestrationSupport() {
  supported = null;
  probedFor = null;
  generation += 1;
}
var Orchestra = class {
  constructor(adapter, lead) {
    this.adapter = adapter;
    this.lead = lead;
  }
  runs = /* @__PURE__ */ new Map();
  /**
   * Runs an orchestration call "from" the lead. When the lead's own command is being handled it runs in the lead's
   * shell, where Orca knows the lead by its environment: no \`--from\` (which a chat can't be named in). Otherwise the
   * plugin runs it naming the lead's terminal.
   */
  as(from, args, timeoutMs) {
    const caller = callerIs(from);
    if (!caller) return this.adapter.runCli(args, timeoutMs);
    const at = args.indexOf("--from");
    const own2 = at >= 0 ? [...args.slice(0, at), ...args.slice(at + 2)] : args;
    return caller.exec(own2, timeoutMs);
  }
  enabled() {
    return orchestrationSupported(this.adapter);
  }
  /** Whether Orca's orchestration holds a dispatch for this member, so it can be asked about and stopped through. */
  holds(member) {
    return this.enabled() && !!member?.dispatchId;
  }
  /**
   * Whether that dispatch is what tells the member's turn: no. A dispatch describes one turn, and Orca leaves it settled
   * for good; when the plugin has since sent the member the work it is on itself (see sendMember), the dispatch speaks
   * of an earlier turn and must not end this one.
   */
  governs(member) {
    if (!this.holds(member)) return false;
    const last = lastSent.get(member.dispatchId);
    return !last || !!member.dispatchedAt && Date.parse(member.dispatchedAt) >= last;
  }
  /** Records that the plugin sent a dispatch the work itself; from then on that dispatch describes an earlier turn. */
  static sent(dispatchId) {
    lastSent.set(dispatchId, Date.now());
  }
  /** The Orca Run of a team run, created on the lead's behalf when there is none. */
  async runFor(teamRunId, leadId, objective) {
    if (!this.enabled()) return null;
    const known = this.runs.get(teamRunId);
    if (known) return known;
    const from = this.lead(leadId);
    if (!from) return null;
    try {
      const made = await this.as(from, ["orchestration", "run-create", "--objective", objective.slice(0, 2e3), "--from", from], 6e4);
      if (!made?.runId) return null;
      this.runs.set(teamRunId, made.runId);
      return made.runId;
    } catch {
      return null;
    }
  }
  /** Remembers a Run for a team run that already has one (after a restart, from the store). */
  bind(teamRunId, runId) {
    this.runs.set(teamRunId, runId);
  }
  /**
   * Registers a member's task in the run and assigns it to the agent the plugin already started (its own surface and
   * model): `task-create`, then `dispatch` without `--inject`, so Orca records who works on what without typing another
   * turn into the agent (`worker-start` would queue the spec as a second task). The member reports through its own team
   * tool, which also sends Orca's `worker_done` from its shell (see `workerDone`).
   */
  async startWorker(input) {
    if (!this.enabled()) return null;
    const from = this.lead(input.leadId);
    if (!from) return null;
    try {
      const task = await this.as(from, ["orchestration", "task-create", "--spec", input.spec, "--task-title", input.title.slice(0, 200), "--run", input.runId, "--from", from], 6e4);
      const taskId = task?.taskId ?? task?.task?.id;
      if (!taskId) return null;
      const to = isChatHandle(input.handle) ? `orca_session_id:${chatSessionId(input.handle)}` : input.handle;
      const made = await this.as(from, ["orchestration", "dispatch", "--task", taskId, "--to", to, "--run", input.runId, "--from", from], 6e4);
      const dispatchId = made?.dispatch?.id ?? made?.dispatchId;
      if (!dispatchId) return null;
      return { dispatchId, taskId, runId: input.runId, state: "unsupervised" };
    } catch {
      return null;
    }
  }
  /**
   * The member's own `worker_done`: sent from the member's shell (only there does Orca take it from the dispatched
   * agent), when its `agent-team report` call is being handled. Orca settles the dispatch and shows the result in the
   * lead's chat as an update from the worker. False when the member isn't the caller, or Orca refused it.
   */
  async workerDone(member, dispatchId, taskId, outcome, subject, body) {
    if (!this.enabled()) return false;
    const caller = callerIs(member);
    if (!caller) return false;
    try {
      await caller.exec(["orchestration", "send", "--type", "worker_done", "--task-id", taskId, "--dispatch-id", dispatchId, "--outcome", outcome, "--subject", subject.slice(0, 200), "--body", body], 6e4);
      return true;
    } catch {
      return false;
    }
  }
  /** A dispatch Orca only records (assigned without `--inject`) says nothing about the member's turn until it reports. */
  static informative(dispatch2) {
    return dispatch2 && /unsupervised|dispatched/i.test(dispatch2.state) ? null : dispatch2;
  }
  /** What Orca says about a dispatch; null when the CLI can't answer (a plugin restart, an older Orca). */
  async show(dispatchId) {
    if (!this.enabled()) return null;
    try {
      const result = await this.adapter.runCli(["orchestration", "worker-show", "--dispatch", dispatchId], 3e4);
      return result?.dispatchId ? result : null;
    } catch {
      return null;
    }
  }
  /**
   * Sends text to a worker through Orca: a busy worker gets it as mail when its turn ends, a finished one as a
   * follow-up dispatch. Returns what Orca did, or null when the CLI can't send (an older Orca, no lead to send from).
   */
  async send(dispatchId, leadId, subject, body) {
    if (!this.enabled()) return null;
    const from = this.lead(leadId);
    if (!from) return null;
    try {
      const result = await this.as(
        from,
        ["orchestration", "send", "--from", from, "--to", `dispatch:${dispatchId}`, "--subject", subject.slice(0, 200), "--body", body],
        6e4
      );
      return {
        delivery: result?.delivery === "follow_up" || !!result?.dispatchId && result.dispatchId !== dispatchId ? "follow_up" : "mail",
        dispatchId: result?.dispatchId ?? dispatchId,
        followUpOf: result?.followUpOf ?? dispatchId,
        state: result?.state ?? "ready"
      };
    } catch {
      return null;
    }
  }
  /**
   * Stops a worker's agent through Orca; the dispatch is fenced so nothing else is delivered to it. Only a terminal
   * Orca started itself is closed: on one the plugin launched and attached, Orca refuses (`stop_unknown`, "the worker
   * terminal is external") and the process keeps running, so the caller still closes the terminal itself.
   */
  async stop(dispatchId) {
    if (!this.enabled()) return { ok: false, state: "unknown", error: "orchestration not available" };
    try {
      const result = await this.adapter.runCli(["orchestration", "worker-stop", "--dispatch", dispatchId], 6e4);
      return { ok: true, state: result?.state ?? "stopped", error: null };
    } catch (error2) {
      return { ok: false, state: "unknown", error: error2 instanceof Error ? error2.message : String(error2) };
    }
  }
  /**
   * Settles a dispatch whose worker the plugin has finished itself: the member reported through its own team tool, not
   * through `worker_done`, so Orca still holds the dispatch open and would escalate "stopped without reporting" to the
   * lead. Abandoning fences it without touching the agent's process (the plugin keeps the agent for the next task).
   */
  async abandon(dispatchId) {
    if (!this.enabled()) return false;
    try {
      await this.adapter.runCli(["orchestration", "worker-abandon", "--dispatch", dispatchId], 6e4);
      return true;
    } catch {
      return false;
    }
  }
  /** Whether a dispatch has stopped working: a settled state, or Orca says the agent's pane is idle after work. */
  static settled(dispatch2) {
    const state = dispatch2.state.toLowerCase();
    if (/stop|cancel|abandon|kill/.test(state)) return { settled: true, outcome: "canceled" };
    if (/succeed|complete|done/.test(state)) return { settled: true, outcome: "completed" };
    if (/fail|error/.test(state)) return { settled: true, outcome: "failed" };
    return { settled: false, outcome: "completed" };
  }
};

// src/worker/plan-import.ts
import { execFile as execFile2 } from "node:child_process";
import { createHash as createHash2 } from "node:crypto";
import { constants as constants2 } from "node:fs";
import { lstat, open as open2, realpath } from "node:fs/promises";
import { join as join5, relative as relative2, sep as sep2 } from "node:path";
import { promisify } from "node:util";

// src/worker/teams.ts
import { existsSync as existsSync3 } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join as join4 } from "node:path";
async function teamFiles(root) {
  const dir = join4(root, TEAMS_DIR);
  const names = await readdir(dir).catch(() => []);
  const files = [];
  for (const name2 of names.filter((entry) => entry.endsWith(TEAM_SUFFIX)).sort()) {
    const file = `${TEAMS_DIR}/${name2}`;
    const parsed = parseTeam(await readFile(join4(dir, name2), "utf8").catch(() => ""));
    files.push(parsed.ok ? { file, title: teamTitle(parsed.team, file), team: parsed.team, errors: [] } : { file, title: name2.slice(0, -TEAM_SUFFIX.length), team: null, errors: parsed.errors });
  }
  return files;
}
async function ensureIgnored(root) {
  const ignore = join4(root, PROJECT_DIR, ".gitignore");
  await writeFile(ignore, "# Conductor plugin: run report links are local; team files are shared.\nruns/\n", { flag: "wx" }).catch(() => void 0);
}
async function saveTeamFile(root, team, file) {
  const checked = checkTeam(team);
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  await mkdir(join4(root, TEAMS_DIR), { recursive: true });
  await ensureIgnored(root);
  let relative3 = file;
  if (!relative3) {
    const base = teamFileName(teamTitle(checked.team));
    relative3 = `${TEAMS_DIR}/${base}`;
    for (let index = 2; existsSync3(join4(root, relative3)); index += 1) relative3 = `${TEAMS_DIR}/${base.slice(0, -TEAM_SUFFIX.length)}-${index}${TEAM_SUFFIX}`;
  }
  await writeFile(join4(root, relative3), serializeTeam(checked.team));
  return relative3;
}
var PRESETS_KEY = "presets";
async function readPresets(orca2) {
  const value = await orca2.storage.get(PRESETS_KEY).catch(() => null);
  const list = Array.isArray(value) ? value : [];
  return list.flatMap((entry) => {
    const parsed = PresetSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}
async function writePresets(orca2, presets) {
  await orca2.storage.set(PRESETS_KEY, toJson(presets.map((preset) => PresetSchema.parse(preset))));
}
async function teamOfLead(orca2, lead) {
  const source = lead.source;
  if (source.kind === "file") {
    const parsed = parseTeam(await readFile(join4(lead.path, source.file), "utf8").catch(() => ""));
    if (parsed.ok) return { team: parsed.team, source: source.file };
    return { team: lead.team, source: `${source.file} (unreadable now; using the copy taken when the session started)` };
  }
  if (source.kind === "preset") {
    const preset = (await readPresets(orca2)).find((entry) => entry.id === source.presetId);
    if (preset) return { team: { ...preset.team, preset: { id: preset.id, name: teamTitle(preset.team) } }, source: `the preset "${teamTitle(preset.team)}"` };
    return { team: lead.team, source: "a preset that was deleted (using the copy taken when the session started)" };
  }
  return { team: lead.team, source: "the team chosen when the session started" };
}
async function resolveNamedTeam(orca2, root, name2, defaultTeam) {
  const files = (await teamFiles(root)).filter((entry) => entry.team);
  const presets = await readPresets(orca2);
  const wanted = (name2 || defaultTeam).trim().toLowerCase();
  const match = (title, file) => title.toLowerCase() === wanted || (file ?? "").toLowerCase().endsWith(`/${wanted}${TEAM_SUFFIX}`);
  if (wanted) {
    const file = files.find((entry) => match(entry.title, entry.file));
    if (file) return { team: file.team, source: { kind: "file", file: file.file } };
    const preset = presets.find((entry) => match(teamTitle(entry.team)) || entry.id === wanted);
    if (preset) return { team: { ...preset.team, preset: { id: preset.id, name: teamTitle(preset.team) } }, source: { kind: "preset", presetId: preset.id } };
    if (name2) return null;
  }
  if (files.length === 1) return { team: files[0].team, source: { kind: "file", file: files[0].file } };
  if (!files.length && presets.length === 1) return { team: { ...presets[0].team, preset: { id: presets[0].id, name: teamTitle(presets[0].team) } }, source: { kind: "preset", presetId: presets[0].id } };
  return null;
}

// src/worker/plan-import.ts
var git = promisify(execFile2);
function formatPlanErrors(errors) {
  return errors.map(({ path, line, code, message }) => `${path}${line === null ? "" : `:${line}`} [${code}]: ${message}`).join("\n");
}
async function resolvePlanTeam(root, name2, presets) {
  const key2 = name2.toLowerCase();
  const file = (await teamFiles(root)).find((candidate) => candidate.file === name2 || candidate.title.toLowerCase() === key2 || candidate.file.toLowerCase().endsWith(`/${key2}${TEAM_SUFFIX}`));
  if (file) {
    if (!file.team) throw new Error(`The team file ${file.file} has problems: ${file.errors.join("; ")}`);
    return { team: file.team, source: { kind: "file", file: file.file } };
  }
  const exact = presets.find((preset2) => preset2.id === name2) ?? presets.find((preset2) => teamTitle(preset2.team).toLowerCase() === key2);
  const matching = exact ? [] : presets.filter((preset2) => teamTitle(preset2.team).toLowerCase().startsWith(key2));
  const preset = exact ?? (matching.length === 1 ? matching[0] : void 0);
  return preset ? { team: preset.team, source: { kind: "preset", presetId: preset.id } } : null;
}
async function readWorkspaceFile(root, path, maxBytes) {
  const raw = path.replace(/\\/g, "/");
  const parts = raw.split("/").filter((part) => part && part !== ".");
  if (!parts.length || /^(?:\/|[a-z]:)|\0/i.test(raw) || parts.includes("..")) throw new Error("Use a file path relative to the workspace root.");
  let target = root;
  for (const [index, part] of parts.entries()) {
    target = join5(target, part);
    const info = await lstat(target);
    if (info.isSymbolicLink()) throw new Error("Symlinks are not allowed in the import path.");
    if (index < parts.length - 1 ? !info.isDirectory() : !info.isFile()) throw new Error("The import path must name a regular file.");
  }
  const file = await open2(target, constants2.O_RDONLY | constants2.O_NOFOLLOW | constants2.O_NONBLOCK);
  try {
    const info = await file.stat();
    const actual = await realpath(target);
    const inside = relative2(root, actual);
    const current = await lstat(target);
    if (!info.isFile() || !current.isFile() || current.ino !== info.ino || current.dev !== info.dev || inside === ".." || inside.startsWith(`..${sep2}`) || join5(root, inside) !== actual) {
      throw new Error("The import path no longer names a regular file inside the workspace.");
    }
    if (maxBytes === void 0) return { path: parts.join("/"), bytes: await file.readFile() };
    if (info.size > maxBytes) throw new Error(`Plan exceeds ${maxBytes} bytes.`);
    let bytes = Buffer.allocUnsafe(info.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (!bytesRead) break;
      length += bytesRead;
      if (length > maxBytes) throw new Error(`Plan exceeds ${maxBytes} bytes.`);
      if (length === bytes.length) {
        const larger = Buffer.allocUnsafe(Math.min(maxBytes + 1, bytes.length * 2));
        bytes.copy(larger);
        bytes = larger;
      }
    }
    return { path: parts.join("/"), bytes: bytes.subarray(0, length) };
  } finally {
    await file.close();
  }
}
async function readPlan(root, path) {
  if (!path.endsWith(".md")) throw new Error("A plan must be a .md file.");
  const file = await readWorkspaceFile(root, path, MAX_PLAN_BYTES);
  return { ...file, digest: `sha256:${createHash2("sha256").update(file.bytes).digest("hex")}` };
}
async function readPlanDigest(root, path) {
  return (await readPlan(await realpath(root), path)).digest;
}
async function reviewIssues(root, path, digest) {
  const issue2 = (code, message, line = null) => ({ path, code, message, line });
  let bytes;
  try {
    ({ bytes } = await readWorkspaceFile(root, path));
  } catch (error2) {
    return [error2.code === "ENOENT" ? issue2("REVIEW_REQUIRED", "Add passing EGM and readiness verdicts for these exact plan bytes.") : issue2("REVIEW_FORMAT", error2 instanceof Error ? error2.message : String(error2))];
  }
  const verdicts = /* @__PURE__ */ new Set();
  const errors = [];
  for (const [index, text2] of bytes.toString("utf8").split(/\r?\n/).entries()) {
    if (!text2.trim()) continue;
    const line = index + 1;
    let record;
    try {
      const value = JSON.parse(text2);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected a JSON object.");
      record = value;
    } catch (error2) {
      errors.push(issue2("REVIEW_FORMAT", error2 instanceof Error ? error2.message : String(error2), line));
      continue;
    }
    if (record.type === "verdict") {
      const { reviewer, result, digest: evidenceDigest } = record;
      if (Object.keys(record).length !== 4 || reviewer !== "egm" && reviewer !== "readiness" || result !== "pass" && result !== "fail" || typeof evidenceDigest !== "string" || !/^sha256:[0-9a-f]{64}$/.test(evidenceDigest)) {
        errors.push(issue2("REVIEW_FORMAT", "Expected a verdict with exactly type, reviewer, result and a lowercase SHA-256 digest.", line));
        continue;
      }
      if (evidenceDigest !== digest) continue;
      if (verdicts.has(reviewer)) errors.push(issue2("REVIEW_DUPLICATE", `Duplicate ${reviewer} verdict for this plan digest.`, line));
      else {
        verdicts.add(reviewer);
        if (result === "fail") errors.push(issue2("REVIEW_FAILED", `The ${reviewer} verdict failed.`, line));
      }
    } else if (typeof record.severity === "string" && /^(blocker|major)$/i.test(record.severity)) {
      const closed = record.outcome === "fixed" || (record.outcome === "rejected" || record.outcome === "deferred") && typeof record.reason === "string" && record.reason.trim();
      if (!closed) errors.push(issue2("REVIEW_FINDING", `Resolve this ${record.severity} finding before import.`, line));
    }
  }
  if (!errors.length && verdicts.size !== 2) errors.push(issue2("REVIEW_REQUIRED", "Add passing EGM and readiness verdicts for these exact plan bytes."));
  return errors;
}
async function importPlan(input) {
  const fail3 = (code, message) => ({ ok: false, errors: [{ code, path: input.path, line: null, message }] });
  let root;
  let file;
  let text2;
  try {
    root = await realpath(input.root);
    file = await readPlan(root, input.path);
    text2 = new TextDecoder("utf-8", { fatal: true }).decode(file.bytes);
  } catch (error2) {
    return fail3("PLAN_READ", error2 instanceof Error ? error2.message : String(error2));
  }
  const plan = parsePlan(text2);
  const invalid = (errors) => ({ ok: false, errors: errors.map((error2) => ({ ...error2, path: file.path })) });
  const selected = validatePlan(plan, { phase: input.phase });
  if (!selected.selection) return invalid(selected.errors);
  const projection = projectPlan(selected.selection);
  let team;
  try {
    team = await input.resolveTeam(projection.team);
  } catch (error2) {
    return fail3("TEAM_RESOLVE", error2 instanceof Error ? error2.message : String(error2));
  }
  if (!team) return fail3("TEAM_RESOLVE", `No team or preset matches ${JSON.stringify(projection.team)} in this workspace.`);
  const checked = validatePlan(plan, { phase: input.phase, roles: team.team.roles.map((role) => role.name) });
  if (!checked.selection) return invalid(checked.errors);
  const entry = input.entry?.trim() || null;
  if ((projection.phase ?? 1) > 1 && !entry) return fail3("ENTRY_REF", "A later phase requires an entry git ref already in this workspace's HEAD history.");
  if (entry) {
    try {
      const options = { cwd: root, timeout: 5e3, windowsHide: true };
      const { stdout } = await git("git", ["rev-parse", "--verify", "--end-of-options", `${entry}^{commit}`], options);
      await git("git", ["merge-base", "--is-ancestor", stdout.trim(), "HEAD"], options);
    } catch {
      return fail3("ENTRY_REF", `Entry ${JSON.stringify(entry)} must resolve to a commit in this workspace's HEAD history.`);
    }
  }
  const required2 = projection.review === "egm-required";
  if (required2) {
    const errors = await reviewIssues(root, file.path.replace(/\.md$/, ".review.jsonl"), file.digest);
    if (errors.length) return { ok: false, errors };
  }
  const { brief, roles, tasks, rounds, planApproval, labels, phase, phases, status } = projection;
  return {
    ok: true,
    team,
    pending: { brief, roles, tasks, rounds, planApproval, reason: "", plan: {
      template: "conductor-plan v1",
      path: file.path,
      digest: file.digest,
      phase,
      phases,
      source: input.source,
      labels,
      entry,
      review: required2 ? "required-passed" : "not-required"
    } },
    warnings: [status.startsWith("approved") ? "Status: approved is informational; it is not authorization. The owner must still confirm the brief." : ""].filter(Boolean)
  };
}

// src/worker/store.ts
import { AsyncLocalStorage as AsyncLocalStorage2 } from "node:async_hooks";
import { lstatSync as lstatSync3, mkdirSync as mkdirSync2 } from "node:fs";
import { readdir as readdir2, readFile as readFile2, rename as rename2 } from "node:fs/promises";
import { join as join6 } from "node:path";

// src/shared/plan-signals.ts
var MAX_FEEDBACK = 20;
var MAX_FEEDBACK_TEXT = 280;
function emptySignals() {
  return {
    seeded: 0,
    added: { member: 0, lead: 0 },
    sentBack: 0,
    sentBackTasks: [],
    feedback: [],
    feedbackDropped: 0,
    planReturns: 0,
    drops: 0,
    reassigns: 0,
    roleChanges: 0,
    stalled: [],
    roundsPlanned: 0,
    roundsEntered: 0
  };
}
function diffSignals(before, after, actor = "plugin") {
  if (before && (!before.signals || before === after)) return before.signals;
  const previous = before?.signals ?? emptySignals();
  let next;
  const update = () => next ??= { ...previous };
  if (previous.roundsPlanned !== after.rounds) update().roundsPlanned = after.rounds;
  if (previous.roundsEntered < after.round) update().roundsEntered = after.round;
  if (before?.tasks !== after.tasks) {
    const prior = new Map(before?.tasks.map((task) => [task.id, task]));
    for (const task of after.tasks) {
      const was = prior.get(task.id);
      if (!was) {
        if (!prior.size) update().seeded += 1;
        else {
          const added = update().added;
          if (added === previous.added) next.added = { ...added };
          next.added[task.createdBy === "lead" ? "lead" : "member"] += 1;
        }
        continue;
      }
      if (was === task) continue;
      const returned = taskBoardReturn(was, task, actor);
      if (returned === "drop") update().drops += 1;
      if (returned === "reassign") update().reassigns += 1;
      if (returned === "reject") {
        const signals = update();
        signals.sentBack += 1;
        if (!signals.sentBackTasks.includes(task.id)) {
          if (signals.sentBackTasks === previous.sentBackTasks) signals.sentBackTasks = [...signals.sentBackTasks];
          signals.sentBackTasks.push(task.id);
        }
        if (task.feedback) {
          if (signals.feedback === previous.feedback) signals.feedback = [...signals.feedback];
          signals.feedback.push({ task: task.id, round: after.round, by: actor, text: task.feedback.slice(0, MAX_FEEDBACK_TEXT) });
        }
      }
      if (taskPlanReturned(was, task)) update().planReturns += 1;
      if (was.role !== null && was.role !== task.role) update().roleChanges += 1;
    }
  }
  if (next && next.feedback.length > MAX_FEEDBACK) {
    const dropped = next.feedback.length - MAX_FEEDBACK;
    next.feedback.splice(0, dropped);
    next.feedbackDropped += dropped;
  }
  if (before?.tasks !== after.tasks || before?.members !== after.members) {
    for (const task of stalledTasks(after)) {
      if (previous.stalled.some((entry) => entry.task === task.id)) continue;
      const signals = update();
      if (signals.stalled === previous.stalled) signals.stalled = [...signals.stalled];
      signals.stalled.push({ task: task.id, round: after.round });
    }
  }
  return next ?? previous;
}

// src/shared/run-counts.ts
function runCounts(run) {
  let done = 0;
  let total = 0;
  for (const task of run.tasks) {
    if (task.state === "dropped") continue;
    total += 1;
    if (task.state === "done") done += 1;
  }
  let working = 0;
  let attention = 0;
  let failed = 0;
  let members2 = 0;
  for (const member of run.members) {
    if (member.retired) continue;
    members2 += 1;
    if (member.state === "working") working += 1;
    else if (member.state === "attention") attention += 1;
    else if (member.state === "failed") failed += 1;
  }
  return { tasks: { done, total }, members: { total: members2, working, attention, failed } };
}

// src/worker/atomic-write.ts
import { open as open3, rename, unlink } from "node:fs/promises";
async function writeAtomic(file, text2) {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const handle = await open3(temp, "wx", 384);
  try {
    try {
      await handle.writeFile(text2);
    } finally {
      await handle.close();
    }
    await rename(temp, file);
  } catch (error2) {
    await unlink(temp).catch(() => void 0);
    throw error2;
  }
}

// src/worker/store.ts
var KEEP_CLOSED_IN_MEMORY = 80;
var ARCHIVED_RUN_ID = /^R[0-9A-F]{8}$/;
var archiveRowSchema = object({
  id: string2().regex(ARCHIVED_RUN_ID),
  title: string2(),
  mode: _enum(["team", "delegation"]),
  status: literal("closed"),
  leadAgentId: string2(),
  team: string2().nullable(),
  projectPath: string2().nullable(),
  projectName: string2().nullable(),
  createdAt: string2(),
  updatedAt: string2(),
  endedAt: string2().nullable(),
  endReason: _enum(["lead-closed", "replaced", "lead-gone"]).nullable(),
  outcome: _enum(RUN_OUTCOMES).nullable(),
  outcomeBy: _enum(["plugin", "lead"]).nullable(),
  tasks: object({ done: number2(), total: number2() }),
  members: object({ total: number2(), working: number2(), attention: number2(), failed: number2() })
});
var archiveIndexSchema = object({
  version: literal(2),
  rows: array(archiveRowSchema)
});
function archiveRow(run, lead) {
  const { tasks, members: members2 } = runCounts(run);
  return {
    id: run.id,
    title: run.title,
    mode: run.mode,
    status: "closed",
    leadAgentId: run.leadAgentId,
    team: lead ? teamTitle(lead.team, lead.source.kind === "file" ? lead.source.file : void 0) : null,
    projectPath: lead?.path ?? null,
    projectName: lead?.projectName ?? null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    endedAt: run.endedAt,
    endReason: run.endReason,
    outcome: run.outcome,
    outcomeBy: run.outcomeBy,
    tasks,
    members: members2
  };
}
var actors = new AsyncLocalStorage2();
var asActor = (actor, work) => actors.run(actor, work);
var Store = class {
  constructor(dir, report = console.warn) {
    this.dir = dir;
    this.report = report;
    this.archiveDir = join6(dir, "archive");
    const archive = lstatSync3(this.archiveDir, { throwIfNoEntry: false });
    if (archive && !archive.isDirectory()) throw new Error(`Unsafe Conductor state path: ${this.archiveDir}; use a real directory`);
    mkdirSync2(join6(dir, "runs"), { recursive: true });
    if (!archive) mkdirSync2(this.archiveDir, { recursive: true });
  }
  runs = /* @__PURE__ */ new Map();
  queues = /* @__PURE__ */ new Map();
  archiveDir;
  /** A damaged archived file still reserves its id. */
  archiveIndex = /* @__PURE__ */ new Map();
  archiveIndexQueue = Promise.resolve();
  index = { leads: {}, members: {}, launches: {}, planners: {} };
  indexQueue = Promise.resolve();
  loaded = null;
  /** Called after any change, so panels and the status bar refresh. */
  onChange = () => void 0;
  load() {
    this.loaded ??= (async () => {
      try {
        this.index = { leads: {}, members: {}, launches: {}, planners: {}, ...JSON.parse(await readFile2(join6(this.dir, "index.json"), "utf8")) };
      } catch {
      }
      for (const name2 of await readdir2(join6(this.dir, "runs")).catch(() => [])) {
        if (!name2.endsWith(".json")) continue;
        try {
          const run = normalizeRun(JSON.parse(await readFile2(join6(this.dir, "runs", name2), "utf8")));
          this.runs.set(run.id, run);
        } catch {
        }
      }
      await this.loadArchiveIndex();
    })();
    return this.loaded;
  }
  // ----- Runs
  get(id) {
    return this.runs.get(id);
  }
  allRuns() {
    return [...this.runs.values()];
  }
  newId() {
    for (; ; ) {
      const id = newRunId();
      if (!this.runs.has(id) && !this.archiveIndex.has(id)) return id;
    }
  }
  /** The lead's newest run, or its newest active one. */
  leadRun(leadTerminalId, activeOnly) {
    return [...this.runs.values()].filter((run) => run.leadAgentId === leadTerminalId && (!activeOnly || run.status === "active")).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  }
  activeRuns() {
    return [...this.runs.values()].filter((run) => run.status === "active");
  }
  /** The newest active run the terminal is a member of. */
  memberRun(terminalId) {
    return [...this.runs.values()].filter((run) => run.status === "active" && memberOf(run, terminalId) !== void 0).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  }
  async create(created) {
    if (this.runs.has(created.id) || this.archiveIndex.has(created.id)) throw new Error(`Run ${created.id} already exists.`);
    const actor = actors.getStore() ?? "plugin";
    const run = logEvents({ ...created, signals: diffSignals(null, created, actor) }, traceRun(null, created, actor), created.createdAt);
    this.runs.set(run.id, run);
    await this.save(run.id);
    return run;
  }
  /** Changes a run, one change at a time per run, saves it and traces the change; `trace: false` skips the trace. */
  mutate(id, change, options = {}) {
    const actor = actors.getStore() ?? "plugin";
    return this.queueRun(id, async () => {
      const before = this.runs.get(id);
      if (!before) {
        if (this.archiveIndex.has(id)) {
          this.report(`[conductor] Ignored change to archived run ${id}`);
          const archived = await this.readArchived(id);
          if (archived) return archived;
        }
        throw new Error(`Run ${id} was not found.`);
      }
      const after = change(before);
      if (after === before) return before;
      const signals = diffSignals(before, after, actor);
      const recorded = after.signals === signals ? after : { ...after, signals };
      const run = options.trace === false ? recorded : logEvents(recorded, traceRun(before, recorded, actor), (/* @__PURE__ */ new Date()).toISOString());
      this.runs.set(id, run);
      await this.save(id);
      return run;
    });
  }
  queueRun(id, work) {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const next = previous.then(work, work);
    this.queues.set(id, next);
    const clear = () => {
      if (this.queues.get(id) === next) this.queues.delete(id);
    };
    void next.then(clear, clear);
    return next;
  }
  /** Records events no state change shows, such as a refused file claim or a notice that went out. */
  log(id, events) {
    return this.mutate(id, (run) => logEvents({ ...run }, events, (/* @__PURE__ */ new Date()).toISOString()));
  }
  async save(id) {
    const run = this.runs.get(id);
    if (!run) return;
    await writeAtomic(join6(this.dir, "runs", `${id}.json`), JSON.stringify(run, null, 2) + "\n");
    this.onChange(id);
  }
  /** Move closed runs past the newest 80, regardless of how long ago they ended. */
  async archiveEnded(_now) {
    const closed = [...this.runs.values()].filter((run) => run.status === "closed").sort((a, b) => (b.endedAt ?? b.updatedAt).localeCompare(a.endedAt ?? a.updatedAt));
    for (const run of closed.slice(KEEP_CLOSED_IN_MEMORY)) await this.archiveRun(run.id);
  }
  archiveRun(id) {
    return this.queueRun(id, async () => {
      const run = this.runs.get(id);
      if (run?.status !== "closed") return;
      if (!ARCHIVED_RUN_ID.test(id)) throw new Error(`Invalid run id: ${id}`);
      const path = join6(this.archiveDir, `${id}.json`);
      if (validateStateFile(path)) throw new Error(`Run ${id} is already in the archive.`);
      const row = archiveRow(run, this.lead(run.leadAgentId));
      await rename2(join6(this.dir, "runs", `${id}.json`), path);
      this.archiveIndex.set(id, row);
      this.runs.delete(id);
      await this.saveArchiveIndex();
      this.onChange(id);
    });
  }
  archivedRuns(projectPath) {
    const rows = [];
    for (const row of this.archiveIndex.values()) {
      if (row && (projectPath === void 0 || row.projectPath === projectPath)) rows.push(row);
    }
    return rows.sort((a, b) => (b.endedAt ?? b.createdAt).localeCompare(a.endedAt ?? a.createdAt));
  }
  async readArchived(id) {
    if (!ARCHIVED_RUN_ID.test(id)) return void 0;
    const path = join6(this.archiveDir, `${id}.json`);
    if (!validateStateFile(path)) return void 0;
    const run = normalizeRun(JSON.parse(await readFile2(path, "utf8")));
    if (run.id !== id || run.status !== "closed") throw new Error(`Invalid archived run ${id}.`);
    return run;
  }
  async loadArchiveIndex() {
    const path = join6(this.archiveDir, "index.json");
    const ids = new Set((await readdir2(this.archiveDir)).filter((name2) => name2.endsWith(".json")).map((name2) => name2.slice(0, -5)).filter((id) => ARCHIVED_RUN_ID.test(id)));
    if (validateStateFile(path)) {
      const parsed = await readFile2(path, "utf8").then((text2) => archiveIndexSchema.parse(JSON.parse(text2))).catch(() => void 0);
      const rows = parsed?.rows;
      if (rows?.length === ids.size && new Set(rows.map((row) => row.id)).size === ids.size && rows.every((row) => ids.has(row.id))) {
        for (const row of rows) this.archiveIndex.set(row.id, row);
        return;
      }
    }
    for (const id of ids) {
      const run = await this.readArchived(id).catch((error2) => {
        this.report(`[conductor] Could not read archived run ${id}: ${String(error2)}`);
        return void 0;
      });
      this.archiveIndex.set(id, run && archiveRow(run, this.lead(run.leadAgentId)));
    }
    await this.saveArchiveIndex();
  }
  saveArchiveIndex() {
    const save = () => writeAtomic(join6(this.archiveDir, "index.json"), JSON.stringify({ version: 2, rows: [...this.archiveIndex.values()].filter(Boolean) }, null, 2) + "\n");
    const next = this.archiveIndexQueue.then(save, save);
    this.archiveIndexQueue = next;
    return next;
  }
  // ----- Sessions
  lead(terminalId) {
    return terminalId ? this.index.leads[terminalId] : void 0;
  }
  member(terminalId) {
    return terminalId ? this.index.members[terminalId] : void 0;
  }
  leads() {
    return Object.values(this.index.leads);
  }
  members() {
    return Object.values(this.index.members);
  }
  launch(id) {
    return this.index.launches[id];
  }
  /** Changes the index, one change at a time, and saves it. */
  updateIndex(change) {
    const next = this.indexQueue.catch(() => void 0).then(async () => {
      change(this.index);
      await writeAtomic(join6(this.dir, "index.json"), JSON.stringify(this.index, null, 2) + "\n");
      this.onChange(null);
    });
    this.indexQueue = next;
    return next;
  }
  setLead(session) {
    return this.updateIndex((index) => {
      index.leads[session.terminalId] = session;
    });
  }
  patchLead(terminalId, patch) {
    return this.updateIndex((index) => {
      const lead = index.leads[terminalId];
      if (lead) index.leads[terminalId] = { ...lead, ...patch };
    });
  }
  planner(terminalId) {
    return terminalId ? this.index.planners[terminalId] : void 0;
  }
  planners() {
    return Object.values(this.index.planners);
  }
  setPlanner(job) {
    return this.updateIndex((index) => {
      index.planners[job.terminalId] = job;
    });
  }
  setMember(member) {
    return this.updateIndex((index) => {
      index.members[member.terminalId] = member;
    });
  }
  addLaunch(launch) {
    return this.updateIndex((index) => {
      index.launches[launch.id] = launch;
      const old = Date.now() - 24 * 36e5;
      for (const [id, entry] of Object.entries(index.launches)) if (Date.parse(entry.createdAt) < old) delete index.launches[id];
    });
  }
  takeLaunch(id) {
    const launch = this.index.launches[id];
    if (launch) void this.updateIndex((index) => void delete index.launches[id]);
    return launch;
  }
  // ----- Session state, as the tools read it
  sessionMode(leadTerminalId) {
    return this.lead(leadTerminalId)?.mode ?? null;
  }
  sessionLock(leadTerminalId) {
    return this.lead(leadTerminalId)?.locked ?? null;
  }
  setSessionMode(leadTerminalId, mode) {
    return this.patchLead(leadTerminalId, { mode });
  }
  lockSession(leadTerminalId, locked) {
    return this.updateIndex((index) => {
      const lead = index.leads[leadTerminalId];
      if (lead && !lead.locked) lead.locked = locked;
    });
  }
  sessionRoles(leadTerminalId) {
    return this.lead(leadTerminalId)?.roles ?? [];
  }
  setSessionRoles(leadTerminalId, roles) {
    return this.patchLead(leadTerminalId, { roles: [...roles] });
  }
  pendingBrief(leadTerminalId) {
    return this.lead(leadTerminalId)?.brief ?? null;
  }
  setPendingBrief(leadTerminalId, brief) {
    return this.patchLead(leadTerminalId, { brief });
  }
};
var newLaunchId = () => `L${Math.floor(Math.random() * 4294967296).toString(16).padStart(8, "0").toUpperCase()}`;

// src/worker/transcripts.ts
import { readFile as readFile3 } from "node:fs/promises";
import { homedir as homedir3 } from "node:os";
import { join as join7 } from "node:path";
function claudeProjectDirs(cwd) {
  const base = process.env.CLAUDE_CONFIG_DIR || join7(homedir3(), ".claude");
  const variants = /* @__PURE__ */ new Set([cwd, cwd.replace(/^\/private\//, "/"), cwd.startsWith("/tmp/") ? `/private${cwd}` : cwd]);
  return [...variants].map((dir) => join7(base, "projects", dir.replace(/[^A-Za-z0-9]/g, "-")));
}
function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((part) => part && typeof part === "object" && part.type === "text" ? String(part.text ?? "") : "").join("\n").trim();
}
async function claudeTranscript(cwd, sessionId) {
  if (!sessionId) return null;
  for (const dir of claudeProjectDirs(cwd)) {
    let raw;
    try {
      raw = await readFile3(join7(dir, `${sessionId}.jsonl`), "utf8");
    } catch {
      continue;
    }
    const messages = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (entry.type !== "user" && entry.type !== "assistant" || entry.isMeta) continue;
        const text2 = textOf(entry.message?.content);
        if (!text2) continue;
        messages.push({ role: entry.type, text: text2, at: entry.timestamp ? Date.parse(entry.timestamp) : 0 });
      } catch {
      }
    }
    return messages;
  }
  return null;
}
async function claudeTurn(cwd, sessionId) {
  if (!sessionId) return { found: false, ended: false, endedAt: 0, text: "" };
  for (const dir of claudeProjectDirs(cwd)) {
    let raw;
    try {
      raw = await readFile3(join7(dir, `${sessionId}.jsonl`), "utf8");
    } catch {
      continue;
    }
    let last = null;
    let text2 = "";
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line);
        if (entry.type === "user" && !entry.isMeta && textOf(entry.message?.content)) text2 = "";
        if (entry.type !== "assistant") continue;
        last = { at: entry.timestamp ? Date.parse(entry.timestamp) : 0, stop: entry.message?.stop_reason ?? null };
        const said = textOf(entry.message?.content);
        if (said) text2 = said;
      } catch {
      }
    }
    return { found: true, ended: last?.stop === "end_turn", endedAt: last?.at ?? 0, text: text2 };
  }
  return { found: false, ended: false, endedAt: 0, text: "" };
}
var CHROME = /^[\s─━│┃╭╮╰╯┌┐└┘├┤┬┴┼═║]*$/;
function lastReplyFromScreen(lines) {
  const cleaned = lines.filter((line) => !CHROME.test(line));
  let start = -1;
  for (let index = cleaned.length - 1; index >= 0; index -= 1) {
    if (/^\s*[⏺●•]\s/.test(cleaned[index])) {
      start = index;
      while (start > 0 && /^\s*[⏺●•]\s/.test(cleaned[start - 1])) start -= 1;
      break;
    }
  }
  const tail = start >= 0 ? cleaned.slice(start) : cleaned.slice(-40);
  const end = tail.findIndex((line, index) => index > 0 && /^\s*(❯|›|>)\s/.test(line));
  return (end > 0 ? tail.slice(0, end) : tail).filter((line) => !/^\s*(✻|⏵⏵|\? for shortcuts|esc to interrupt)/.test(line)).map((line) => line.replace(/^\s*[⏺●•]\s?/, "")).join("\n").trim();
}
var PROMPT_LINE = /^\s*(?:❯|›)\s/;
var squeeze = (text2) => text2.toLowerCase().replace(/\s+/g, "");
function typedAfterBriefShown(lines, goal) {
  const needle = squeeze(goal).slice(0, 40);
  if (needle.length < 8) return [];
  const marker = squeeze(LAUNCH_PROMPT_END);
  let all = "";
  const ends = [];
  lines.forEach((line, index) => {
    if (!CHROME.test(line)) all += squeeze(line);
    ends[index] = all.length;
  });
  const at = all.lastIndexOf(marker);
  if (at < 0) return [];
  const launchEnd = ends.findIndex((end) => end >= at + marker.length);
  if (launchEnd < 0) return [];
  let output = "";
  const spans = [];
  let inPrompt = false;
  for (let index = launchEnd + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (PROMPT_LINE.test(line)) inPrompt = true;
    else if (inPrompt && /^\s{2,}\S/.test(line) && !/^\s*[⏺●•✻]/.test(line)) continue;
    else inPrompt = false;
    if (inPrompt || CHROME.test(line)) continue;
    output += squeeze(line);
    spans.push({ end: output.length, line: index });
  }
  const found = output.lastIndexOf(needle);
  if (found < 0) return [];
  const shown2 = spans.find((span) => span.end >= found + needle.length);
  return shown2 ? typedAfter(lines.slice(shown2.line + 1), []) : [];
}
function typedAfter(lines, before) {
  const anchor2 = before.filter((line) => line.trim() && !CHROME.test(line)).slice(-3);
  let from = 0;
  if (anchor2.length) {
    for (let index = lines.length - anchor2.length; index >= 0; index -= 1) {
      if (anchor2.every((line, offset) => lines[index + offset] === line)) {
        from = index + anchor2.length;
        break;
      }
    }
  }
  const messages = [];
  let current = null;
  for (const line of lines.slice(from)) {
    const prompt = line.match(/^\s*(?:❯|›)\s+(.*)$/);
    if (prompt) {
      if (current?.join(" ").trim()) messages.push({ role: "user", text: current.join(" "), seq: messages.length + 1 });
      current = [prompt[1]];
    } else if (current && /^\s{2,}\S/.test(line) && !/^\s*[⏺●•✻]/.test(line)) {
      current.push(line.trim());
    } else if (current) {
      if (current.join(" ").trim()) messages.push({ role: "user", text: current.join(" "), seq: messages.length + 1 });
      current = null;
    }
  }
  if (current?.join(" ").trim()) messages.push({ role: "user", text: current.join(" "), seq: messages.length + 1 });
  return messages;
}
async function orcaConversation(cli, orcaSessionId) {
  let result;
  try {
    result = await cli(["agent", "read", `orca_session_id:${orcaSessionId}`, "--limit", "100"], 15e3);
  } catch {
    return null;
  }
  const entries = result?.entries;
  if (!Array.isArray(entries)) return null;
  return entries.flatMap((entry) => {
    const { kind, role, text: text2 } = entry && typeof entry === "object" ? entry : {};
    if (kind !== "message" || role !== "user" && role !== "assistant" || typeof text2 !== "string" || !text2.trim()) return [];
    return [{ role, text: text2 }];
  });
}
function isOrcaMail(text2) {
  const header = /^─{2,}\s*From:[^\n]*─{2,}\s*(?:\n|$)/;
  return header.test(text2.trim()) || header.test(ownerWords(text2).trim());
}
var OWNER_NOTE = /^\[Orca: (?:your items in Needs you\b|sent \d)/;
function ownerWords(text2) {
  let rest = text2.trimStart();
  while (OWNER_NOTE.test(rest)) {
    let depth = 0;
    let end = -1;
    for (let index = 0; index < rest.length && end < 0; index += 1) {
      if (rest[index] === "[") depth += 1;
      else if (rest[index] === "]" && --depth === 0) end = index;
    }
    if (end < 0) return text2;
    rest = rest.slice(end + 1).trimStart();
  }
  return rest;
}
function userMessagesAfter(conversation, before) {
  const said = conversation.filter((message) => message.role === "user").map((message) => message.text);
  const anchor2 = before.slice(-3);
  let from = anchor2.length ? -1 : 0;
  for (let index = said.length - anchor2.length; anchor2.length && index >= 0; index -= 1) {
    if (anchor2.every((text2, offset) => said[index + offset] === text2)) {
      from = index + anchor2.length;
      break;
    }
  }
  for (let shown2 = anchor2.length - 1; from < 0 && shown2 > 0; shown2 -= 1) {
    if (anchor2.slice(-shown2).every((text2, offset) => said[offset] === text2)) from = shown2;
  }
  if (from < 0) return [];
  return said.slice(from).filter((text2) => !isOrcaMail(text2)).map((text2, index) => ({ role: "user", text: ownerWords(text2), seq: index + 1 }));
}

// src/worker/collab.ts
var BOARD_LIMIT = 24e3;
var now = () => (/* @__PURE__ */ new Date()).toISOString();
var ok = (text2, structuredContent) => ({ text: text2, ...structuredContent === void 0 ? {} : { structuredContent } });
var fail = (text2) => ({ isError: true, text: text2 });
var key = (value) => value.trim().toLowerCase();
var sleep = (ms, signal) => new Promise((resolve3) => {
  const timer = setTimeout(resolve3, ms);
  signal?.addEventListener("abort", () => {
    clearTimeout(timer);
    resolve3();
  }, { once: true });
});
function defineTool(tool) {
  return tool;
}
var adapterRef = null;
var orca = () => adapterRef;
var store = null;
var readTeamRef = async (lead) => ({ team: lead.team, source: "the session's copy" });
var orchestra = null;
function initCollaboration(adapter, runs, readTeam, teamBin = "agent-team") {
  adapterRef = adapter;
  store = runs;
  readTeamRef = readTeam;
  orchestra = new Orchestra(adapter, (leadId) => store.lead(leadId)?.terminalId ?? null);
  resetOrchestrationSupport();
  void detectOrchestration(adapter).then((on) => adapter.orca.log(`[conductor] Orca orchestration ${on ? "on: members ride Orca's Runs" : "not available: members are dispatched by the plugin"}`)).catch(() => void 0);
  adapter.teamBin = teamBin;
  adapter.chatLead = (handle) => store.lead(handle) ? handle : store.member(handle)?.leadTerminalId ?? null;
  adapter.chatHome = (handle) => {
    const member = store.member(handle);
    return store.lead(handle)?.path ?? (member ? store.lead(member.leadTerminalId)?.path : null) ?? null;
  };
}
async function leadContext(caller) {
  await store.load();
  const lead = store.lead(caller.id);
  if (!lead) throw new Error(`This terminal is not an agent team's lead. Start a team session from the Conductor panel, or begin the first prompt of a new agent with "@team".`);
  const { team, source } = await readTeamRef(lead);
  const override = lead.mode;
  const locked = lead.locked;
  return { lead, workspaceId: lead.workspaceId ?? caller.workspaceId ?? "", team, file: source, override, locked, effective: effectiveMode(team.mode, override, locked), sessionRoles: team.candidates.length ? lead.roles : [] };
}
async function chatConversation(leadId) {
  return isChatHandle(leadId) ? orcaConversation((args, timeoutMs) => orca().runCli(args, timeoutMs), chatSessionId(leadId)) : null;
}
async function chatSnapshot(leadId) {
  return (await chatConversation(leadId))?.filter((message) => message.role === "user").map((message) => message.text).slice(-3);
}
async function userConfirmed(leadId, pending, quote) {
  if (pending.confirmedBy === "panel") return true;
  const lead = store.lead(leadId);
  const after = Date.parse(pending.at);
  const transcript = lead ? await claudeTranscript(lead.path, lead.agentSessionId) : null;
  const atLaunch = pending.plan?.source === "start-plan";
  if (transcript) {
    const shown2 = atLaunch ? transcript.findIndex((message) => message.role === "assistant" && message.at > after) : -1;
    const later = atLaunch ? shown2 < 0 ? [] : transcript.slice(shown2 + 1) : transcript;
    const messages = later.filter((message) => message.role === "user" && !isOrcaMail(message.text)).map((message) => ({ role: "user", text: ownerWords(message.text), seq: message.at }));
    if (confirmsBrief(messages, after, quote)) return true;
  }
  if (pending.chat) {
    const conversation = await chatConversation(leadId);
    if (conversation && confirmsBrief(userMessagesAfter(conversation, pending.chat), 0, quote)) return true;
  }
  if (atLaunch && isChatHandle(leadId)) {
    const conversation = await chatConversation(leadId);
    const shown2 = conversation?.findIndex((message) => message.role === "assistant") ?? -1;
    return shown2 >= 0 && !!conversation && confirmsBrief(userMessagesAfter(conversation.slice(shown2 + 1), []), 0, quote);
  }
  const screen = await orca().readTerminal(leadId, 400);
  if (atLaunch) {
    const shown2 = screen.findIndex((line) => /^\s*[⏺●•]\s/.test(line));
    return confirmsBrief(shown2 >= 0 ? typedAfter(screen.slice(shown2 + 1), []) : typedAfterBriefShown(screen, pending.brief.goal), 0, quote);
  }
  return confirmsBrief(typedAfter(screen, pending.transcript ?? []), 0, quote);
}
var HELPER = "helper";
var RESERVED = /* @__PURE__ */ new Set([HELPER, "lead", TO_ALL, "anyone"]);
function roleSpec(ctx, name2) {
  const fixed = ctx.team.roles.find((role) => key(role.name) === key(name2));
  if (fixed) return { ...fixed, formed: false };
  const formed = ctx.sessionRoles.find((role) => key(role.name) === key(name2));
  const candidateOf = ctx.team.candidates.find((entry) => key(entry.name) === key(formed?.candidate ?? ""));
  if (formed) return { name: formed.name, agent: formed.agent, model: formed.model, effort: formed.effort, ...candidateOf?.surface ? { surface: candidateOf.surface } : {}, folders: formed.folders, instructions: formed.instructions, formed: true };
  const candidate = ctx.team.candidates.find((entry) => key(entry.name) === key(name2));
  if (candidate) return { name: candidate.name, agent: candidate.agent, model: candidate.model, effort: candidate.effort, ...candidate.surface ? { surface: candidate.surface } : {}, folders: [], instructions: candidate.notes, formed: true };
  if (key(name2) === HELPER && !ctx.team.candidates.length) {
    return { name: HELPER, agent: ctx.team.lead.agent, model: ctx.team.lead.model, effort: ctx.team.lead.effort, ...ctx.team.lead.surface ? { surface: ctx.team.lead.surface } : {}, folders: [], instructions: "Helps the lead with work no role owns.", formed: false };
  }
  return null;
}
var headerFor = (spec) => spec.formed ? roleHeader(spec) : "";
function rosterOf(ctx, run, extra = []) {
  const names = [...new Set([...run.members.filter((member) => !member.retired).map((member) => member.role), ...extra.map((spec) => spec.name)].map(key))];
  return names.map((name2) => roleSpec(ctx, name2) ?? { name: name2, folders: [], instructions: "" });
}
var sameRuntime = (a, b) => a.agent === b.agent && (a.model ?? "") === (b.model ?? "") && (a.effort ?? "") === (b.effort ?? "");
async function refreshAgents(workspaceId) {
  const rows = await orca().listAgents(workspaceId ?? void 0);
  for (const row of rows) {
    if (!row.terminalId) continue;
    const was = orca().agents.get(row.terminalId);
    orca().agents.set(row.terminalId, { ...was ?? { workspaceId: workspaceId ?? null }, ...row, terminalId: row.terminalId, state: was && Date.now() - was.at < 5e3 ? was.state : row.state, at: Date.now(), workspaceId: was?.workspaceId ?? workspaceId ?? null });
  }
}
async function agentAlive(terminalId, workspaceId) {
  if (orca().agents.has(terminalId) && Date.now() - orca().agents.get(terminalId).at < 15e3) return true;
  await refreshAgents(workspaceId);
  if (orca().agents.has(terminalId) && Date.now() - orca().agents.get(terminalId).at < 15e3) return true;
  return orca().terminalAlive(terminalId);
}
async function isIdleAgent(terminalId, workspaceId) {
  if (!orca().stateOf(terminalId)) await refreshAgents(workspaceId);
  if (!orca().stateOf(terminalId)) {
    const probed = await orca().probeState(terminalId);
    return probed === "done" || probed === "waiting";
  }
  return orca().isIdle(terminalId);
}
var seenWorking = /* @__PURE__ */ new Map();
function noteAgentWorking(terminalId) {
  seenWorking.set(terminalId, Date.now());
  orca().noteWorking(terminalId);
}
async function reusableMember(leadId, spec) {
  const lead = store.lead(leadId);
  const mine = store.members().filter((member) => member.leadTerminalId === leadId && key(member.role) === key(spec.name) && sameRuntime(member, spec)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  let busy2 = false;
  for (const member of mine) {
    if (!await agentAlive(member.terminalId, lead?.workspaceId ?? null)) continue;
    if (await isIdleAgent(member.terminalId, lead?.workspaceId ?? null)) return member.terminalId;
    busy2 = true;
  }
  return busy2 ? "busy" : null;
}
async function dispatch(ctx, leadId, spec, prompt) {
  const existing = await reusableMember(leadId, spec);
  if (existing === "busy") throw new Error(`${spec.name} is busy with other work; wait for it to finish, or give the work to another role.`);
  if (existing) {
    const sent = await sendMember(existing, prompt);
    if (!sent) throw new Error(`Could not hand the task to ${spec.name}.`);
    seenWorking.delete(existing);
    return { agentId: existing, title: store.member(existing)?.title ?? spec.name, continued: true, surface: store.member(existing)?.surface ?? "terminal", note: null };
  }
  const title = memberTitle(spec.name, store.members().filter((entry) => entry.leadTerminalId === leadId).map((entry) => entry.title));
  const launchId = newLaunchId();
  const systemPrompt = memberSystemPrompt(ctx.team, spec);
  const wanted = surfaceOf(spec);
  const model = spec.model && spec.agent === "pi" ? await resolveModel(spec.model) : spec.model;
  const member = { leadTerminalId: leadId, role: spec.name, agent: spec.agent, model: spec.model, effort: spec.effort, surface: wanted, title };
  await store.addLaunch({ id: launchId, kind: "member", prompt, systemPrompt, member, model, effort: spec.effort, createdAt: now() });
  const forTerminal = `[conductor:${launchId}]
${spec.agent === "claude" ? prompt : memberStartPrompt(ctx.team, spec, prompt)}`;
  const forChat = `${chatNote(orca().teamBin)}

${memberStartPrompt(ctx.team, spec, prompt)}`;
  let notes = [];
  let started;
  try {
    started = await orca().launch({ path: ctx.lead.path, agent: spec.agent, model, effort: spec.effort, prompt: wanted === "chat" ? forChat : forTerminal, chatPrompt: forChat, surface: wanted, as: leadId });
  } catch (error2) {
    if (!(error2 instanceof LaunchRefused) || wanted !== "chat") throw error2;
    notes = [`${spec.name}: this Orca cannot open ${spec.agent} as a chat here; started it in a terminal instead.`];
    started = await orca().launch({ path: ctx.lead.path, agent: spec.agent, model, effort: spec.effort, prompt: forTerminal, surface: "terminal", as: leadId });
  }
  if (started.note) notes.push(launchNoteText(spec.agent, started.note));
  const { terminalId } = started;
  const ran = started.surface;
  if (!store.member(terminalId)) await store.setMember({ terminalId, ...member, surface: ran, createdAt: now() });
  void orca().rename(terminalId, title);
  seenWorking.delete(terminalId);
  return { agentId: terminalId, title, continued: false, surface: ran, note: notes.join(" ") || null };
}
function launchNoteText(agent, note) {
  if (note === "chat") return `${agent}: this agent takes a model only as a chat; it was started as one.`;
  if (note === "effort") return `${agent}: this agent doesn't take that effort at launch; it runs its own default effort.`;
  return `${agent}: this agent doesn't take a model at launch; it runs its configured model.`;
}
async function attachWorker(ctx, leadId, member, spec) {
  const teamRun = store.leadRun(leadId, true);
  if (!orchestra?.enabled() || !teamRun || teamRun.mode !== "delegation") return null;
  const earlier = store.member(member.agentId);
  if (earlier?.dispatchId) {
    await orchestra.abandon(earlier.dispatchId).catch(() => void 0);
    await store.setMember({ ...earlier, dispatchId: void 0, orcaTaskId: void 0 });
  }
  const orcaRun = teamRun.orcaRunId ?? await orchestra.runFor(teamRun.id, leadId, `${teamRun.id} ${teamRun.title}`);
  if (!orcaRun) return null;
  if (teamRun.orcaRunId !== orcaRun) await store.mutate(teamRun.id, (current2) => ({ ...current2, orcaRunId: orcaRun }));
  const dispatch2 = await orchestra.startWorker({ runId: orcaRun, leadId, handle: member.agentId, title: member.title, spec: specBrief(spec), workspacePath: ctx.lead.path });
  if (!dispatch2) return `${spec.name}: Orca's orchestration did not take this member; the plugin dispatches it itself.`;
  const live = memberOf(store.get(teamRun.id) ?? teamRun, member.agentId);
  if (live && live.state !== "working" && live.state !== "attention") {
    await orchestra.abandon(dispatch2.dispatchId).catch(() => void 0);
    return null;
  }
  const current = store.member(member.agentId);
  if (current) await store.setMember({ ...current, dispatchId: dispatch2.dispatchId, orcaTaskId: dispatch2.taskId, orcaRunId: orcaRun });
  return null;
}
async function resolveModel(model) {
  const choice = resolvePiModel(model, await orca().piModels());
  if (choice.ok) return choice.model;
  const hint = choice.matches.length ? ` (${choice.error === "ambiguous" ? "one of" : "near"}: ${choice.matches.join(", ")})` : "";
  throw new Error(`pi has no model "${model}"${hint}. Put a provider/id model in the team, such as ${choice.matches[0] ?? "provider/id"}.`);
}
function specBrief(spec) {
  return [spec.instructions.trim(), spec.folders.length ? `Folders: ${spec.folders.join(", ")}` : "", `Work through the agent-team command (${TEAM_BIN} report <json>) and report with worker_done.`].filter(Boolean).join("\n\n").slice(0, 2e4);
}
async function sendMember(id, text2, leadId) {
  const member = store.member(id);
  const lead = member ? store.lead(member.leadTerminalId) : void 0;
  if (orchestra?.governs(member) && member.leadTerminalId && member.surface === "chat") {
    const sent = await orchestra.send(member.dispatchId, member.leadTerminalId, "Conductor", text2);
    if (sent) {
      noteAgentWorking(id);
      if (sent.dispatchId !== member.dispatchId) await store.setMember({ ...member, dispatchId: sent.dispatchId });
      return true;
    }
  }
  const workspaceId = lead?.workspaceId ?? null;
  if (!await isIdleAgent(id, workspaceId)) return false;
  const typed = await orca().send(id, text2);
  if (typed && orchestra?.holds(member)) Orchestra.sent(member.dispatchId);
  return typed;
}
async function sendIfIdle(id, text2) {
  if (store.member(id)) return sendMember(id, text2);
  const workspaceId = store.lead(id)?.workspaceId ?? null;
  if (!await isIdleAgent(id, workspaceId)) return false;
  return orca().send(id, text2);
}
async function sendWhenIdle(id, text2, attempts = 8) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (await sendIfIdle(id, text2)) return true;
    const member = store.member(id);
    if (member && !await agentAlive(id, store.lead(member.leadTerminalId)?.workspaceId ?? null)) return false;
    await sleep(750);
  }
  return false;
}
var reports = /* @__PURE__ */ new Map();
async function lastMessage(id) {
  const reported = reports.get(id);
  if (reported) {
    reports.delete(id);
    return reported;
  }
  const member = store.member(id);
  const lead = member ? store.lead(member.leadTerminalId) : store.lead(id);
  const sessionId = orca().agents.get(id)?.sessionId ?? null;
  if (lead && sessionId) {
    const transcript = await claudeTranscript(lead.path, sessionId);
    const last = transcript?.filter((message) => message.role === "assistant").at(-1)?.text;
    if (last) return last;
  }
  const screen = lastReplyFromScreen(await orca().readTerminal(id, 300));
  return screen || null;
}
async function turnEnded(terminalId, since) {
  const member = store.member(terminalId);
  const lead = member ? store.lead(member.leadTerminalId) : store.lead(terminalId);
  const agent = member?.agent ?? lead?.team.lead.agent ?? orca().agents.get(terminalId)?.agent ?? null;
  const sessionId = orca().agents.get(terminalId)?.sessionId ?? (member ? null : lead?.agentSessionId) ?? null;
  if (agent === "claude" && lead) {
    if (!sessionId) return { ended: null, text: null };
    const turn = await claudeTurn(lead.path, sessionId);
    if (turn.found) return { ended: turn.ended && turn.endedAt >= since - 2e3, text: turn.text || null };
  }
  return { ended: null, text: null };
}
function amendReport(run, agentId, result) {
  const text2 = excerpt(result, 4e3);
  const index = run.events.map((event) => event.component === "reports" && event.action === "report" && event.from === agentId).lastIndexOf(true);
  return {
    ...run,
    updatedAt: now(),
    members: run.members.map((member) => member.agentId === agentId ? { ...member, result: text2, collected: false } : member),
    tasks: run.tasks.map((task) => task.owner === agentId && task.state === "done" && task === [...run.tasks].reverse().find((entry) => entry.owner === agentId && entry.state === "done") ? { ...task, result: text2 } : task),
    events: index < 0 ? run.events : run.events.map((event, at) => at === index ? { ...event, note: excerpt(result.replace(/\s+/g, " "), 160) } : event)
  };
}
async function memberTurnEnded(terminalId, member) {
  const since = Date.parse(member.dispatchedAt);
  const turn = await turnEnded(terminalId, since);
  if (turn.ended !== null) return { ended: turn.ended, text: turn.text };
  const agent = store.member(terminalId)?.agent;
  const worked = (seenWorking.get(terminalId) ?? 0) >= since;
  return { ended: agent !== "claude" && worked && Date.now() - since > 15e3, text: null };
}
var canEndRun = (run) => run.members.length === 0 || roundComplete(run);
async function closeActive(leadId) {
  const active = store.leadRun(leadId, true);
  if (!active) return { error: null, closedId: null };
  const closed = await store.mutate(active.id, (run) => canEndRun(run) ? endRun(run, { endReason: "replaced", now: now() }) : run);
  if (closed.status === "active") {
    const working = workingMembers(closed).map((member) => member.title).join(", ");
    return { error: `Run ${closed.id} (${closed.mode} mode) is still working (${working}). End your turn until it finishes (the plugin tells you), or use ${LEAD_TOOLS.send} to adjust it.`, closedId: null };
  }
  return { error: null, closedId: closed.id };
}
async function markSuperseded(oldId, newId) {
  if (!oldId) return;
  await store.mutate(oldId, (run) => run.supersededBy === newId ? run : { ...run, supersededBy: newId }).catch((error2) => console.error(`[conductor] run ${oldId}: could not record that ${newId} replaced it`, error2));
}
async function endOrphanedRuns() {
  for (const run of store.activeRuns()) {
    const lead = store.lead(run.leadAgentId);
    if (lead && !lead.endedAt || !canEndRun(run)) continue;
    await store.mutate(run.id, (current) => canEndRun(current) ? endRun(current, { endReason: "lead-gone", now: now() }) : current);
  }
}
var staffing = /* @__PURE__ */ new Set();
var isStaffing = (runId) => [...staffing].some((lock) => lock.startsWith(`${runId}:`));
function staffableRoles(ctx, run) {
  if (run.members.filter((member) => !member.retired).length >= MAX_TEAM_SIZE) return [];
  return unstaffedRoles(run).filter((role) => {
    const spec = roleSpec(ctx, role);
    return spec !== null && spec.name !== HELPER;
  });
}
async function staff(runId) {
  const run = store.get(runId);
  if (!run || run.mode !== "team" || run.status !== "active" || !run.brief) return;
  const roles = unstaffedRoles(run).filter((role) => !staffing.has(`${runId}:${key(role)}`));
  if (!roles.length) return;
  const ctx = await leadContext({ id: run.leadAgentId, workspaceId: run.workspaceId });
  for (const role of roles) {
    const current = store.get(runId);
    if (current.members.filter((member) => !member.retired).length >= MAX_TEAM_SIZE) break;
    const spec = roleSpec(ctx, role);
    if (!spec) continue;
    const lock = `${runId}:${key(spec.name)}`;
    if (staffing.has(lock)) continue;
    staffing.add(lock);
    try {
      const started = await dispatch(ctx, run.leadAgentId, spec, teamKickoffPrompt(current, current.brief, rosterOf(ctx, current, [spec]), spec, headerFor(spec)));
      await store.mutate(runId, (latest) => {
        const reopened = roundComplete(latest) && latest.notifiedRound >= latest.round ? { ...latest, round: latest.round + 1, rounds: Math.max(latest.rounds, latest.round + 1) } : latest;
        return addPost(upsertMember(reopened, { role: spec.name, agentId: started.agentId, title: started.title, task: "" }, now()), { author: "lead", agentId: run.leadAgentId, kind: "note", text: `${memberName({ title: started.title, role: spec.name })} joined the run for its open tasks.`, to: [], files: [] }, now()).run;
      });
      if (!started.continued) await attachWorker(ctx, run.leadAgentId, started, spec);
    } catch (error2) {
      console.error(`[conductor] run ${runId}: could not staff ${role}`, error2);
    } finally {
      staffing.delete(lock);
    }
  }
}
function advance(runId, depth = 0) {
  return asActor("plugin", () => moveAlong(runId, depth));
}
async function moveAlong(runId, depth) {
  if (depth > 6) return;
  await staff(runId).catch((error2) => console.error(`[conductor] staffing ${runId} failed`, error2));
  let action = null;
  await store.mutate(runId, (current) => {
    const step = nextStep(current);
    if (step.kind === "dispatch") {
      const next = assignTasks(current, step.assignments, now());
      action = { kind: "dispatch", run: next, assignments: step.assignments };
      return next;
    }
    if (step.kind === "verdicts") {
      let next = markVerdictsDelivered(current, step.taskIds, true, now());
      const owners = /* @__PURE__ */ new Map();
      for (const id of step.taskIds) {
        const owner = taskOf(current, id).owner;
        owners.set(owner, [...owners.get(owner) ?? [], id]);
      }
      const stamp = now();
      for (const owner of owners.keys()) next = updateMember(next, owner, { state: "working", collected: false, dispatchedAt: stamp }, stamp);
      action = { kind: "verdicts", run: next, owners: [...owners].map(([agentId, taskIds]) => ({ agentId, taskIds, dispatchedAt: stamp })) };
      return next;
    }
    if (step.kind === "plans") {
      action = { kind: "plans", taskIds: step.taskIds };
      return markPlansNotified(current, step.taskIds, true, now());
    }
    if (step.kind === "remind") {
      const stamp = now();
      let next = current;
      const owed = [];
      for (const agentId of step.agentIds) {
        const member = memberOf(current, agentId);
        const round = member.roundOwed === current.round;
        owed.push({ agentId, round, taskIds: heldTasks(current, agentId).map((task) => task.id), dispatchedAt: stamp });
        next = updateMember(next, agentId, { state: "working", collected: false, dispatchedAt: stamp, roundOwed: 0, reminders: round ? member.reminders : member.reminders + 1 }, stamp);
      }
      action = { kind: "remind", run: next, owed };
      return next;
    }
    if (step.kind === "next-round") {
      const started = startRound(current, now());
      action = { kind: "round", run: started };
      return started;
    }
    if (step.kind === "tell-lead") {
      const attention = step.attention.map((agentId) => {
        const member = memberOf(current, agentId);
        return { agentId, told: member.dispatchedAt, previous: member.attentionTold };
      });
      action = { kind: "tell", mail: step.mail, previousMail: current.leadMailNotified, attention };
      let next = step.mail ? { ...current, leadMailNotified: Math.max(current.leadMailNotified, step.mail) } : current;
      for (const entry of attention) next = updateMember(next, entry.agentId, { attentionTold: entry.told }, now());
      return next;
    }
    if (step.kind === "notify-lead") {
      action = { kind: "notify", round: current.round, previous: current.notifiedRound };
      return { ...current, notifiedRound: current.round };
    }
    return current;
  }).catch(() => void 0);
  const taken = action;
  if (!taken) return;
  if (taken.kind === "dispatch") {
    const ctx = await leadContext({ id: taken.run.leadAgentId, workspaceId: taken.run.workspaceId }).catch(() => null);
    for (const { taskId, agentId } of taken.assignments) {
      const member = memberOf(taken.run, agentId);
      const task = taskOf(taken.run, taskId);
      if (!member || !task || task.owner !== agentId || task.state !== "doing") continue;
      const spec = ctx ? roleSpec(ctx, member.role) : null;
      const sent2 = await sendWhenIdle(agentId, assignmentPrompt(taken.run, task, spec ? headerFor(spec) : "")).catch(() => false);
      if (sent2) continue;
      await store.mutate(runId, (current) => releaseTask(current, agentId, task.id, now()).run);
      await notReached(runId, agentId, member.dispatchedAt, { round: false, reminded: false });
    }
    await advance(runId, depth + 1);
    return;
  }
  if (taken.kind === "verdicts") {
    for (const owner of taken.owners) {
      const tasks = owner.taskIds.map((id) => taskOf(taken.run, id)).filter((task) => !!task);
      const sent2 = await sendWhenIdle(owner.agentId, planReviewedPrompt(taken.run, tasks)).catch(() => false);
      if (sent2) {
        await store.log(runId, tasks.map((task) => ({ component: "plans", action: "verdict", direction: "out", from: "plugin", to: [owner.agentId], subject: task.id, note: task.plan?.status ?? "" })));
        continue;
      }
      await store.mutate(runId, (current) => markVerdictsDelivered(current, owner.taskIds, false, now()));
      await notReached(runId, owner.agentId, owner.dispatchedAt, { round: false, reminded: false });
    }
    await advance(runId, depth + 1);
    return;
  }
  if (taken.kind === "plans") {
    const run2 = store.get(runId);
    const plans = taken.taskIds.map((id) => taskOf(run2, id)).filter((task) => !!task);
    const sent2 = await sendWhenIdle(run2.leadAgentId, plans.map((task) => planWaitingPrompt(run2, task)).join("\n\n---\n\n"), 4).catch(() => false);
    if (!sent2) await store.mutate(runId, (current) => markPlansNotified(current, taken.taskIds, false, now()));
    else {
      const seen = /* @__PURE__ */ new Set();
      await store.log(runId, plans.flatMap((task) => seen.has(task.id) ? [] : [{ component: "plans", action: "notify", direction: "out", from: "plugin", to: ["lead"], subject: (seen.add(task.id), task.id), note: excerpt(task.plan?.text, 140) }]));
    }
    return;
  }
  if (taken.kind === "tell") {
    const run2 = store.get(runId);
    const mail = leadInbox(run2).filter((post) => post.seq > Math.max(taken.previousMail, run2.leadInboxSeq) && post.seq <= taken.mail);
    const attention = taken.attention.map((entry) => memberOf(run2, entry.agentId)).filter((member) => !!member);
    const sent2 = mail.length || attention.length ? await sendWhenIdle(run2.leadAgentId, leadAttentionPrompt(run2, mail, attention), 4).catch(() => false) : true;
    if (sent2) {
      await store.mutate(runId, (current) => mail.length ? markInbox(current, "lead", mail.at(-1).seq, now()) : current);
      if (mail.length || attention.length) await store.log(runId, [{ component: run2.mode === "team" ? "board" : "reports", action: "notify", direction: "out", from: "plugin", to: ["lead"], subject: mail.length ? `#${mail.at(-1).seq}` : "attention", note: excerpt([...mail.map((post) => post.text), ...attention.map((member) => `${member.title}: needs the user`)].join(" · "), 140) }]);
    } else {
      await store.mutate(runId, (current) => {
        let back = current.leadMailNotified === taken.mail ? { ...current, leadMailNotified: taken.previousMail } : current;
        for (const entry of taken.attention) if (memberOf(back, entry.agentId)?.attentionTold === entry.told) back = updateMember(back, entry.agentId, { attentionTold: entry.previous }, now());
        return back;
      });
    }
    return;
  }
  if (taken.kind === "round") {
    for (const member of taken.run.members.filter((entry) => entry.state === "working")) {
      const sent2 = await sendWhenIdle(member.agentId, teamRoundPrompt(taken.run, member.readSeq)).catch(() => false);
      if (sent2) continue;
      await notReached(runId, member.agentId, member.dispatchedAt, { round: true, reminded: false });
    }
    await advance(runId, depth + 1);
    return;
  }
  if (taken.kind === "remind") {
    for (const entry of taken.owed) {
      const member = memberOf(taken.run, entry.agentId);
      const tasks = entry.taskIds.map((id) => taskOf(taken.run, id)).filter((task) => !!task);
      if (!member || !entry.round && !tasks.length) continue;
      const text2 = entry.round ? teamRoundPrompt(taken.run, member.readSeq) : taskReminderPrompt(taken.run, tasks);
      const sent2 = await sendWhenIdle(entry.agentId, text2).catch(() => false);
      if (sent2) {
        await store.log(runId, entry.round ? [] : tasks.map((task) => ({ component: "tasks", action: "notify", direction: "out", from: "plugin", to: [entry.agentId], subject: task.id, note: "" })));
        continue;
      }
      await notReached(runId, entry.agentId, entry.dispatchedAt, { round: entry.round, reminded: !entry.round });
    }
    await advance(runId, depth + 1);
    return;
  }
  const run = store.get(runId);
  const sent = await sendWhenIdle(run.leadAgentId, leadNoticePrompt(run), 4).catch(() => false);
  if (!sent) await store.mutate(runId, (current) => current.notifiedRound === taken.round ? { ...current, notifiedRound: taken.previous } : current);
  else await store.log(runId, [{ component: run.mode === "team" ? "tasks" : "reports", action: "notify", direction: "out", from: "plugin", to: ["lead"], subject: run.mode === "team" ? String(taken.round) : `batch ${taken.round}`, note: "" }]);
}
async function notReached(runId, agentId, dispatchedAt, missed) {
  const run = store.get(runId);
  const alive = await agentAlive(agentId, run ? store.lead(run.leadAgentId)?.workspaceId ?? null : null).catch(() => false);
  if (!alive) console.error(`[conductor] run ${runId}: ${agentId} is gone; its work goes back to the board`);
  await store.mutate(runId, (current) => {
    const member = memberOf(current, agentId);
    if (!member || member.dispatchedAt !== dispatchedAt || member.state !== "working") return current;
    if (!alive) return finishMember(current, agentId, "failed", "(the member's agent stopped or its terminal was closed)", now());
    const patch = {};
    if (missed.round) patch.roundOwed = current.round;
    if (missed.reminded) patch.reminders = Math.max(0, member.reminders - 1);
    return Object.keys(patch).length ? updateMember(current, agentId, patch, now()) : current;
  });
}
var DISPATCH_MARGIN_MS = 3e3;
async function finishIfCurrent(runId, seen, endedAt, outcome, message) {
  const after = await store.mutate(runId, (current) => {
    const member = memberOf(current, seen.agentId);
    if (!member || member.state !== "working" && member.state !== "attention" || member.dispatchedAt !== seen.dispatchedAt) return current;
    if (Date.parse(member.dispatchedAt) > endedAt - DISPATCH_MARGIN_MS) return current;
    return finishMember(current, seen.agentId, outcome, message, now());
  });
  const session = store.member(seen.agentId);
  const finished = memberOf(after, seen.agentId)?.state !== "working" && memberOf(after, seen.agentId)?.state !== "attention";
  if (finished && orchestra?.holds(session)) {
    await orchestra.abandon(session.dispatchId).catch(() => void 0);
    await store.setMember({ ...session, dispatchId: void 0 });
  }
  return after;
}
async function reconcile(runId) {
  const run = store.get(runId);
  if (!run) return;
  const workspaceId = store.lead(run.leadAgentId)?.workspaceId ?? null;
  if (workingMembers(run).length) await refreshAgents(workspaceId);
  for (const member of workingMembers(run)) {
    if (Date.now() - Date.parse(member.dispatchedAt) < 3e4) continue;
    const session = store.member(member.agentId);
    if (orchestra?.governs(session) && session.dispatchId) {
      const dispatch2 = Orchestra.informative(await orchestra.show(session.dispatchId));
      if (dispatch2) {
        const settled = Orchestra.settled(dispatch2);
        if (settled.settled) {
          const message = reports.get(member.agentId) ?? await lastMessage(member.agentId);
          reports.delete(member.agentId);
          await finishIfCurrent(runId, member, Date.now(), outcomeOf(dispatch2), message);
          continue;
        }
        const gone = /exit|unverifi/i.test(dispatch2.liveness ?? "");
        const stale = Date.now() - Date.parse(member.dispatchedAt) > 6e5;
        if (gone || stale) {
          if (!await agentAlive(member.agentId, workspaceId)) {
            await finishIfCurrent(runId, member, Date.now(), "failed", "(the member's agent stopped or its terminal was closed)");
            continue;
          }
          const state2 = orca().stateOf(member.agentId);
          const turn = await memberTurnEnded(member.agentId, member);
          const ended = state2 === "done" || state2 === "waiting" ? turn.ended || stale : turn.ended;
          if (ended) {
            const message = reports.get(member.agentId) ?? turn.text ?? await lastMessage(member.agentId);
            reports.delete(member.agentId);
            await finishIfCurrent(runId, member, Date.now(), "completed", message);
            continue;
          }
        }
        const waiting = /attention|blocked|waitingOnHuman|permission/i.test(dispatch2.activity ?? "");
        await store.mutate(runId, (current) => {
          const live = memberOf(current, member.agentId);
          if (!live || live.state !== "working" && live.state !== "attention") return current;
          const next = waiting ? "attention" : "working";
          return live.state === next ? current : updateMember(current, member.agentId, { state: next }, now());
        });
        continue;
      }
    }
    if (!await agentAlive(member.agentId, workspaceId)) {
      await finishIfCurrent(runId, member, Date.now(), "failed", "(the member's agent stopped or its terminal was closed)");
      continue;
    }
    const state = orca().stateOf(member.agentId);
    if (state === "blocked") {
      if (member.state !== "attention") await store.mutate(runId, (current) => memberOf(current, member.agentId)?.state === "working" ? updateMember(current, member.agentId, { state: "attention" }, now()) : current);
    } else if (state === "done" || state === "waiting") {
      const turn = await memberTurnEnded(member.agentId, member);
      if (turn.ended || Date.now() - Date.parse(member.dispatchedAt) > 6e5) {
        const message = reports.get(member.agentId) ?? turn.text ?? await lastMessage(member.agentId);
        reports.delete(member.agentId);
        await finishIfCurrent(runId, member, Date.now(), "completed", message);
      }
    } else if (member.state === "attention") {
      await store.mutate(runId, (current) => memberOf(current, member.agentId)?.state === "attention" ? updateMember(current, member.agentId, { state: "working" }, now()) : current);
    }
  }
  await advance(runId);
}
function outcomeOf(dispatch2, mainAgent) {
  return dispatch2 ? Orchestra.settled(dispatch2).outcome : mainAgent?.outcome === "failure" ? "failed" : mainAgent?.outcome === "cancellation" || mainAgent?.outcome === "interruption" ? "canceled" : "completed";
}
async function onAgentStatus(payload) {
  const terminalId = payload.terminalId;
  if (!terminalId) return;
  await store.load();
  if (payload.state === "working") seenWorking.set(terminalId, Date.now());
  const lead = store.lead(terminalId);
  if (lead && payload.sessionId && lead.agentSessionId !== payload.sessionId) await store.patchLead(terminalId, { agentSessionId: payload.sessionId });
  const run = store.memberRun(terminalId);
  const member = run ? memberOf(run, terminalId) : void 0;
  if (run && member) {
    if (payload.state === "blocked" && member.state === "working") {
      await store.mutate(run.id, (current) => updateMember(current, terminalId, { state: "attention" }, now()));
      void advance(run.id).catch((error2) => console.error(`[conductor] attention in ${run.id}`, error2));
    }
    if (payload.state === "working" && member.state === "attention") await store.mutate(run.id, (current) => updateMember(current, terminalId, { state: "working" }, now()));
    if (payload.state === "done" && (member.state === "working" || member.state === "attention")) {
      const session = store.member(terminalId);
      let dispatch2 = null;
      if (orchestra?.governs(session)) dispatch2 = Orchestra.informative(await orchestra.show(session.dispatchId));
      if (dispatch2) {
        if (Orchestra.settled(dispatch2).settled) {
          const message = reports.get(terminalId) ?? await lastMessage(terminalId);
          reports.delete(terminalId);
          await finishIfCurrent(run.id, member, Date.now(), outcomeOf(dispatch2, payload.mainAgent), message);
          await advance(run.id);
        } else if (reports.has(terminalId)) {
          const message = reports.get(terminalId);
          reports.delete(terminalId);
          await finishIfCurrent(run.id, member, Date.now(), "completed", message);
          await advance(run.id);
        }
      } else {
        const turn = await memberTurnEnded(terminalId, member);
        if (turn.ended) {
          const message = reports.get(terminalId) ?? turn.text ?? await lastMessage(terminalId);
          reports.delete(terminalId);
          await finishIfCurrent(run.id, member, Date.now(), outcomeOf(null, payload.mainAgent), message);
          await advance(run.id);
        }
      }
    }
  }
  const planner = store.planner(terminalId);
  if (planner && planner.status === "planning" && payload.state === "done") await finishPlanner(terminalId);
  if (lead && payload.state === "done") {
    for (const delay2 of [0, 1500, 4e3, 9e3]) {
      if (delay2) await sleep(delay2);
      if (await trySummarize(terminalId)) break;
    }
    const led = store.leadRun(terminalId, true);
    if (led) await advance(led.id);
  }
}
async function finishPlanner(terminalId) {
  const job = store.planner(terminalId);
  if (!job || job.status !== "planning") return;
  const since = Date.parse(job.startedAt);
  for (const delay2 of [0, 1500, 4e3]) {
    if (delay2) await sleep(delay2);
    const turn = await claudeTurn(job.root, orca().agents.get(terminalId)?.sessionId ?? null);
    if (turn.found && !(turn.ended && turn.endedAt >= since)) continue;
    const parsed = parseTeam(await readFile4(join8(job.root, job.file), "utf8").catch(() => ""));
    await store.setPlanner({ ...job, status: parsed.ok ? "done" : "failed", errors: parsed.ok ? [] : parsed.errors, endedAt: now() });
    if (parsed.ok) {
      const workspaces = await orca().listWorkspaces().catch(() => []);
      const row = workspaces.find((entry) => entry.path === job.root);
      if (row) await orca().openFile(row.id, job.file).catch(() => void 0);
      await orca().notify("Conductor", `${job.file}`);
    }
    return;
  }
}
async function trySummarize(leadId) {
  const newest = store.leadRun(leadId, false);
  const batch = newest ? batchToSummarize(newest) : void 0;
  if (!newest || !batch) return true;
  const collected = newest.events.filter((event) => event.component === "reports" && event.action === "collect").at(-1)?.at;
  const turn = await turnEnded(leadId, collected ? Date.parse(collected) : Date.parse(batch.at));
  const summary = turn.ended === true ? turn.text : turn.ended === null && orca().isIdle(leadId) ? await lastMessage(leadId) : null;
  if (!summary) return false;
  await asActor("lead", () => store.mutate(newest.id, (current) => summarizeBatch(current, summary, now())));
  return true;
}
var sweeping = null;
function startSweep() {
  if (!sweeping) {
    sweeping = setInterval(() => {
      for (const run of store.activeRuns()) void reconcile(run.id).catch((error2) => orca().orca.log(`sweep of ${run.id} failed: ${String(error2)}`));
      for (const lead of store.leads().filter((entry) => !entry.endedAt && orca().isIdle(entry.terminalId))) void trySummarize(lead.terminalId).catch(() => void 0);
    }, 3e4);
    sweeping.unref?.();
  }
  return () => {
    if (sweeping) clearInterval(sweeping);
    sweeping = null;
  };
}
async function withLeadMail(leadId, result) {
  const run = store.leadRun(leadId, false);
  if (!run || run.mode !== "team") return result;
  const mail = leadInbox(run);
  const plans = pendingPlans(run);
  if (!mail.length && !plans.length) return result;
  if (mail.length) await store.mutate(run.id, (current) => markInbox(current, "lead", mail.at(-1).seq, now()));
  const extra = [
    inboxText(mail),
    plans.length ? `📝 Plans waiting for your approval (${LEAD_TOOLS.tasks}, review):
${plans.map((task) => `- ${task.id} "${task.title}" by ${task.ownerTitle}: ${excerpt(task.plan.text, 400)}`).join("\n")}` : ""
  ].filter(Boolean).join("\n\n");
  return { ...result, text: `${result.text ?? ""}

${extra}` };
}
async function withMail(runId, agentId, result) {
  const run = store.get(runId);
  if (!run) return result;
  const mail = inboxOf(run, agentId);
  const verdicts = undeliveredVerdicts(run).filter((task) => task.owner === agentId);
  if (!mail.length && !verdicts.length) return result;
  await store.mutate(runId, (current) => {
    const read = mail.length ? markInbox(current, agentId, mail.at(-1).seq, now()) : current;
    const delivered = verdicts.length ? markVerdictsDelivered(read, verdicts.map((task) => task.id), true, now()) : read;
    return logEvents(delivered, verdicts.map((task) => ({ component: "plans", action: "verdict", direction: "out", from: "plugin", to: [agentId], subject: task.id, note: task.plan?.status ?? "" })), now());
  });
  const heading = "🧾 The lead decided on your plans:";
  const extra = [inboxText(mail), verdicts.length ? `${heading}
${verdicts.map((task) => `- ${verdictLine(task)}`).join("\n")}` : ""].filter(Boolean).join("\n\n");
  return { ...result, text: `${result.text ?? ""}

${extra}` };
}
async function lockIfAuto(ctx, leadId, mode) {
  if (ctx.effective === "auto" && !ctx.locked) await store.lockSession(leadId, mode);
}
function mirrorTask(run, role, agentId, title, task) {
  const result = addTasks(run, [{ title: excerpt(task.split("\n").find((line) => line.trim()) ?? task, 80), detail: task, role }], "lead", now());
  const id = result.added[0]?.id;
  const mirrored = { ...result.run, tasks: result.run.tasks.map((entry) => entry.id === id ? { ...entry, state: "doing", owner: agentId, ownerTitle: title } : entry) };
  return id ? attachPacket(mirrored, id) : mirrored;
}
function contextEvent(agentId, spec, continued, note = "") {
  return { component: "contexts", action: continued ? "continue" : "start", direction: "out", from: "plugin", to: [agentId], subject: spec.name, note: note || runtimeLabel(spec) };
}
function leadTeamRun(leadId) {
  const run = store.leadRun(leadId, false);
  return run?.mode === "team" ? run : void 0;
}
async function memberTeamRun(agentId) {
  const found = store.memberRun(agentId);
  const seen = found ? memberOf(found, agentId) : void 0;
  if (!found || !seen || found.mode !== "team") return null;
  const run = seen.state === "done" && !seen.retired ? await store.mutate(found.id, (current) => touchMember(current, agentId, now())) : found;
  return { run, member: memberOf(run, agentId) };
}
function overlappingRoles(specs) {
  const pairs = [];
  for (let i = 0; i < specs.length; i += 1) {
    for (let j = i + 1; j < specs.length; j += 1) {
      const a = specs[i];
      const b = specs[j];
      const left = a.folders.length ? a.folders : [""];
      const right = b.folders.length ? b.folders : [""];
      if (left.some((x) => right.some((y) => pathsOverlap(x, y)))) pairs.push([a.name, b.name]);
    }
  }
  return pairs;
}
function buildTools() {
  const L = LEAD_TOOLS;
  const leadMail = (leadId, result) => withLeadMail(leadId, result);
  const MODE_HINT = {
    auto: `Pick per request: team mode (intake with the user, ${L.brief}, confirmation, ${L.kickoff}) or delegation mode (${L.delegate}). The first run you start fixes the session to that mode.`,
    team: `Team mode: agree a brief and a task plan with the user first (${L.brief}), then ${L.kickoff}. ${L.delegate} is refused.`,
    delegation: `Delegation mode: split the request and run ${L.delegate}. ${L.kickoff} is refused.`,
    none: `No collaboration: do the work yourself and start no members. ${L.delegate} and ${L.kickoff} are refused.`
  };
  const refusal = (ctx) => {
    if (ctx.locked) {
      return `This session is locked to ${ctx.locked} mode: in auto mode, the first run fixed it for the whole session. ${MODE_HINT[ctx.locked]} Only resetting the session changes it.`;
    }
    const how = ctx.override ? "The user switched this session to it" : "The team file sets it";
    return `This session is in ${ctx.effective} mode (${how}). ${MODE_HINT[ctx.effective]} The user can switch the mode with the "Mode" button on your chat's composer.`;
  };
  const hint = (ctx) => {
    const fixed = ctx.team.roles.map((role) => role.name);
    const formed = ctx.sessionRoles.map((role) => role.name);
    return [
      fixed.length ? `Roles: ${fixed.join(", ")}.` : "",
      formed.length ? `Roles you formed: ${formed.join(", ")}.` : "",
      ctx.team.candidates.length ? `Candidates: ${ctx.team.candidates.map((candidate) => candidate.name).join(", ")}. Give one work under a job name: role "tester" and candidate "<name>"; or form a role on one with ${L.role}.` : `Or "${HELPER}".`
    ].filter(Boolean).join(" ");
  };
  const unknownRole = (ctx, role) => `Unknown role "${role}". ${hint(ctx)}`;
  const notAJob = (name2) => `${name2} is a candidate, not a job. Name the job in role (such as api, tester or docs) and the candidate in candidate: {"role": "tester", "candidate": "${name2}"}.`;
  const jobRole = (ctx, role, candidate) => {
    const name2 = role.trim();
    const wanted = candidate?.trim() ?? "";
    const fixed = ctx.team.roles.find((entry) => key(entry.name) === key(name2));
    const formed = ctx.sessionRoles.find((entry) => key(entry.name) === key(name2));
    if (fixed && wanted) return `${fixed.name} is a fixed role of the team; it runs on its own model, so give it work without a candidate, or name another job.`;
    if (formed && wanted && key(formed.candidate) !== key(wanted)) return `${formed.name} runs on ${formed.candidate}. Move it with ${L.role} (name "${formed.name}", candidate "${wanted}") first, or name another job.`;
    if (fixed || formed) {
      const spec2 = roleSpec(ctx, name2);
      return spec2 ? { spec: spec2, form: null } : unknownRole(ctx, name2);
    }
    const isCandidate = ctx.team.candidates.some((entry) => key(entry.name) === key(name2));
    if (wanted) {
      const pick2 = ctx.team.candidates.find((entry) => key(entry.name) === key(wanted));
      const list = ctx.team.candidates.map((entry) => `${entry.name} (${runtimeLabel(entry)})`).join(", ");
      if (!pick2) return ctx.team.candidates.length ? `There is no candidate "${wanted}". Candidates: ${list}.` : `This team has no candidate members, so it uses its fixed roles. ${hint(ctx)}`;
      if (RESERVED.has(key(name2))) return `"${name2}" is reserved; pick another job name.`;
      if (isCandidate) return notAJob(name2);
      const form = { name: name2, candidate: pick2.name, agent: pick2.agent, model: pick2.model, effort: pick2.effort, folders: [], instructions: pick2.notes.trim(), createdAt: now() };
      const spec2 = roleSpec({ ...ctx, sessionRoles: [...ctx.sessionRoles, form] }, name2);
      return spec2 ? { spec: spec2, form } : unknownRole(ctx, name2);
    }
    if (isCandidate) return notAJob(name2);
    const spec = roleSpec(ctx, name2);
    return spec ? { spec, form: null } : unknownRole(ctx, name2);
  };
  const jobRoles = (ctx, asks) => {
    let working = ctx;
    const specs = [];
    const formed = [];
    for (const ask of asks) {
      const result = jobRole(working, ask.role, ask.candidate);
      if (typeof result === "string") return result;
      if (result.form) {
        working = { ...working, sessionRoles: [...working.sessionRoles, result.form] };
        formed.push(result.form);
      }
      specs.push(result.spec);
    }
    return { ctx: working, specs, formed };
  };
  const memberLine = (title, spec) => key(title) === key(spec.name) ? `${title} (${runtimeLabel(spec)})` : `${title} (${spec.name}, ${runtimeLabel(spec)})`;
  const rosterText = (ctx) => {
    const { team } = ctx;
    const lines = [];
    if (team.roles.length) {
      lines.push("Fixed roles:", "| Role | Agent/model | Folders |", "| --- | --- | --- |", ...team.roles.map((role) => `| ${role.name} | ${runtimeLabel(role)} | ${role.folders.length ? role.folders.join(", ") : "(any)"} |`));
    }
    if (team.candidates.length) {
      lines.push("", "Candidate members (give one work under a job name: role is the job, such as tester, candidate is the candidate; assign by description, and never give a candidate work its description rules out):");
      for (const candidate of team.candidates) {
        lines.push(`- ${candidate.name} (${runtimeLabel(candidate)})`, ...candidate.notes.trim() ? candidate.notes.trim().split("\n").map((line) => `  ${line.trim()}`) : ["  (no description)"]);
      }
      lines.push("", ctx.sessionRoles.length ? "Roles you formed in this session:" : "Roles you formed in this session: none.");
      if (ctx.sessionRoles.length) lines.push("| Role | Candidate | Folders | Instructions |", "| --- | --- | --- | --- |", ...ctx.sessionRoles.map((role) => `| ${role.name} | ${role.candidate} (${runtimeLabel(role)}) | ${role.folders.length ? role.folders.join(", ") : "(any)"} | ${excerpt(role.instructions, 120) || "-"} |`));
    } else {
      lines.push(`| ${HELPER} | ${runtimeLabel(team.lead)} | (any; delegation only, when no role fits) |`);
    }
    return lines.join("\n");
  };
  const teamSpecs = (ctx, names, tasks) => {
    const fromTasks = tasks.map((task) => task.role).filter((role) => !!role);
    const wanted = names?.length ? names : fromTasks.length ? fromTasks : ctx.team.roles.length ? ctx.team.roles.map((role) => role.name) : ctx.sessionRoles.map((role) => role.name);
    if (!wanted.length) return `No roles yet. ${hint(ctx)}`;
    const specs = [];
    for (const name2 of [...wanted, ...fromTasks]) {
      const spec = roleSpec(ctx, name2);
      if (!spec || spec.name === HELPER) return unknownRole(ctx, name2);
      if (!specs.some((entry) => key(entry.name) === key(spec.name))) specs.push(spec);
    }
    return specs;
  };
  const planText = (tasks) => tasks.map((task, index) => `${index + 1}. ${task.title} (${task.role ?? "anyone"})${task.after?.length ? ` · after ${task.after.join(", ")}` : ""}${task.files?.length ? ` · files: ${task.files.join(", ")}` : ""}${task.detail ? `
   ${task.detail}` : ""}`);
  const leadReadsOne = `${L.board} '{"task":"T1"}'`;
  const memberReadsOne = `${MEMBER_TOOLS.read} '{"task":"T1"}'`;
  const oneTask = (run, id) => {
    const task = taskOf(run, id);
    return task ? ok(taskDetail(run, task)) : fail(`There is no task ${id}. Tasks: ${run.tasks.map((entry) => entry.id).join(", ") || "none"}.`);
  };
  const resultsText = (run) => {
    if (run.mode === "team") {
      const unread = run.posts.filter((post) => post.seq > run.leadReadSeq).length;
      const page = boardPage(run, run.leadReadSeq, BOARD_LIMIT);
      return { text: [runSummary(run, leadReadsOne), "", `Board since your last read (${unread} posts):`, page.text, page.more ? `Read the rest with ${L.board}.` : ""].filter(Boolean).join("\n"), readSeq: page.lastSeq };
    }
    const members2 = run.members.map((member) => [`## ${memberName(member)}: ${member.state}`, member.state === "working" || member.state === "attention" ? "(no result yet)" : member.result ?? "(finished without a final reply)"].join("\n"));
    return { text: [runSummary(run), "", ...members2].join("\n\n"), readSeq: run.leadReadSeq };
  };
  const notInTeam = "You are not in a team run right now, so there is no board. Report in your final reply; the lead reads it.";
  const statusTool = defineTool({
    name: L.status,
    title: "Team status",
    description: "The team's roles and candidate members, this session's collaboration mode (team, delegation, auto or none), the roles you formed and the run in progress. Call it before acting on each request.",
    input: object({}),
    async execute(_input, { agent }) {
      const ctx = await leadContext(agent);
      const run = store.leadRun(agent.id, false);
      const source = ctx.locked ? " (auto settled on it; locked for this session)" : ctx.override ? ` (switched by the user for this session; the team file says ${ctx.team.mode})` : " (from the team file)";
      return leadMail(agent.id, ok([
        `Team file: ${ctx.file}` + (ctx.team.goal.trim() ? ` · goal: ${ctx.team.goal.trim()}` : ""),
        `Mode: ${ctx.effective}${source}.`,
        MODE_HINT[ctx.effective],
        "",
        rosterText(ctx),
        "",
        run ? runSummary(run) : "No run yet."
      ].join("\n"), { mode: ctx.effective, configured: ctx.team.mode, override: ctx.override, locked: ctx.locked, run: run ? { id: run.id, mode: run.mode, status: run.status, round: run.round, rounds: run.rounds } : null }));
    }
  });
  const roleTool = defineTool({
    name: L.role,
    title: "Form a role",
    description: "With candidate members: form a role for this session on one candidate with its own instructions and folders, change its candidate, or remove it. Giving work with a role name and a candidate forms the role by itself, so this is only needed for instructions, folders or a move. A role can only run on a candidate's agent and model.",
    input: object({
      name: string2().min(1).describe("Short lowercase role name, such as api or tester"),
      candidate: string2().optional().describe("The candidate member to run it on; required for a new role"),
      instructions: string2().optional().describe("What the role does and how; repeated in each task it gets"),
      folders: array(string2()).optional().describe("Folders the role owns; empty for no limit"),
      remove: boolean2().optional().describe("Remove the role instead")
    }),
    async execute({ name: name2, candidate, instructions, folders, remove }, { agent }) {
      const ctx = await leadContext(agent);
      if (!ctx.team.candidates.length) return fail(`This team has no candidate members, so it uses its fixed roles: ${ctx.team.roles.map((role2) => role2.name).join(", ")}.`);
      const roleName = name2.trim();
      if (RESERVED.has(key(roleName))) return fail(`"${roleName}" is reserved; pick another name.`);
      if (ctx.team.roles.some((role2) => key(role2.name) === key(roleName))) return fail(`"${roleName}" is a fixed role of the team; pick another name.`);
      if (ctx.team.candidates.some((entry) => key(entry.name) === key(roleName))) return fail(`"${roleName}" is a candidate's name, not a job; name the role after its job, such as api or tester.`);
      const existing = ctx.sessionRoles.find((role2) => key(role2.name) === key(roleName));
      const active = store.leadRun(agent.id, true);
      const busy2 = active?.members.some((member) => !member.retired && key(member.role) === key(roleName) && (member.state === "working" || member.state === "attention"));
      if (remove) {
        if (!existing) return fail(`There is no role "${roleName}" you formed.`);
        if (busy2) return fail(`A member of ${roleName} is still working: end your turn, and change the role once the plugin tells you it reported.`);
        await store.setSessionRoles(agent.id, ctx.sessionRoles.filter((role2) => role2 !== existing));
        if (active) await store.mutate(active.id, (current) => retireRole(current, roleName, now()));
        return leadMail(agent.id, ok(`Removed ${roleName}.`));
      }
      const pick2 = candidate ? ctx.team.candidates.find((entry) => key(entry.name) === key(candidate)) : existing ? ctx.team.candidates.find((entry) => key(entry.name) === key(existing.candidate)) : void 0;
      const list = ctx.team.candidates.map((entry) => `${entry.name} (${runtimeLabel(entry)})`).join(", ");
      if (!pick2) return fail(candidate ? `There is no candidate "${candidate}". Candidates: ${list}.` : `Pick a candidate for the new role. Candidates: ${list}.`);
      const moved = existing !== void 0 && (existing.agent !== pick2.agent || existing.model !== pick2.model || existing.effort !== pick2.effort);
      if (moved && busy2) return fail(`A member of ${roleName} is still working on ${existing.candidate}: end your turn, and change it once the plugin tells you it reported.`);
      const role = {
        name: existing?.name ?? roleName,
        candidate: pick2.name,
        agent: pick2.agent,
        model: pick2.model,
        effort: pick2.effort,
        folders: (folders ?? existing?.folders ?? []).map((folder) => folder.trim()).filter(Boolean),
        instructions: (instructions ?? existing?.instructions ?? "").trim(),
        createdAt: existing?.createdAt ?? now()
      };
      await store.setSessionRoles(agent.id, [...ctx.sessionRoles.filter((entry) => entry !== existing), role]);
      if (moved && active) {
        await store.mutate(active.id, (current) => retireRole(current, role.name, now()));
        await advance(active.id);
      }
      const where = `${pick2.name} (${runtimeLabel(pick2)})`;
      return leadMail(agent.id, ok(`${existing ? "Updated" : "Formed"} ${role.name} on ${where}${role.folders.length ? `, folders ${role.folders.join(", ")}` : ""}.${moved ? " Its earlier member is retired." : ""}`));
    }
  });
  const delegateTool = defineTool({
    name: L.delegate,
    title: "Delegate tasks",
    description: `Delegation mode (${MODE_SPECS.delegation.pattern}): give self-contained tasks to roles. Each member sees only its own task and reports back only to you. Returns at once; then end your turn: the plugin messages you when the members have reported.`,
    input: object({
      tasks: array(object({
        role: string2().min(1).describe(`A fixed role, a role you formed, a new job name such as api or tester (with candidate), or "${HELPER}" (teams without candidates) when nothing fits. The member is named after it.`),
        candidate: string2().optional().describe("For a new job name: the candidate that does it (assign by its description); the role is formed on it for this session. Reuse the role name for later work on the same job."),
        task: string2().min(1).describe("A self-contained task: context, files, acceptance criteria and what to report back")
      })).min(1).max(8),
      title: string2().optional().describe("A short title for the user's request"),
      reason: string2().optional().describe("In auto mode: why delegation fits this request")
    }),
    async execute({ tasks, title, reason: reason2 }, { agent }) {
      const ctx = await leadContext(agent);
      if (!allowsMode(ctx.effective, "delegation")) return fail(refusal(ctx));
      const resolved = jobRoles(ctx, tasks);
      if (typeof resolved === "string") return fail(resolved);
      const byRole = /* @__PURE__ */ new Map();
      tasks.forEach((entry, index) => {
        const spec = resolved.specs[index];
        const group = byRole.get(key(spec.name)) ?? { spec, tasks: [] };
        group.tasks.push(entry.task.trim());
        byRole.set(key(spec.name), group);
      });
      let run = store.leadRun(agent.id, true);
      let replacedRunId = null;
      if (run && run.mode !== "delegation") {
        const closing = await closeActive(agent.id);
        if (closing.error) return fail(closing.error);
        replacedRunId = closing.closedId;
        run = void 0;
      }
      if (run) {
        const busy2 = [...byRole.values()].filter((group) => run.members.some((member) => key(member.role) === key(group.spec.name) && (member.state === "working" || member.state === "attention")));
        if (busy2.length) return fail(`${busy2.map((group) => group.spec.name).join(", ")} still work on run ${run.id}: end your turn until they report (the plugin tells you), or use ${L.send} to change their task.`);
      }
      if (resolved.formed.length) await store.setSessionRoles(agent.id, resolved.ctx.sessionRoles);
      await lockIfAuto(ctx, agent.id, "delegation");
      if (run) {
        run = await store.mutate(run.id, (current) => ({ ...startBatch(current, now()), title: title?.trim() || current.title, reason: reason2?.trim() || current.reason }));
      } else {
        const first = tasks[0].task;
        run = await store.create(createRun({ id: store.newId(), leadAgentId: agent.id, workspaceId: ctx.workspaceId, mode: "delegation", title: title?.trim() || excerpt(first, 60), reason: reason2, now: now() }));
        await markSuperseded(replacedRunId, run.id);
      }
      const overlaps = overlappingRoles([...byRole.values()].map((group) => group.spec));
      const warnings = overlaps.map(([a, b]) => `${a} and ${b} may edit the same files at the same time; make sure their tasks touch different files.`);
      run = await store.mutate(run.id, (current) => addBatch(current, { title: title?.trim() || excerpt(tasks[0].task, 60), reason: reason2?.trim() ?? "", warnings: overlaps.map(([a, b]) => `${a} ↔ ${b}`), followUp: false }, now()));
      const lines = [];
      for (const { spec, tasks: parts } of byRole.values()) {
        const task = parts.length === 1 ? parts[0] : parts.map((part, index) => `### Part ${index + 1}
${part}`).join("\n\n");
        const header = headerFor(spec);
        try {
          const started = await dispatch(ctx, agent.id, spec, delegationTaskPrompt(run, header ? `${header}

${task}` : task));
          run = await store.mutate(run.id, (current) => mirrorTask(upsertMember(current, { role: spec.name, agentId: started.agentId, title: started.title, task }, now()), spec.name, started.agentId, started.title, task));
          run = await store.log(run.id, [contextEvent(started.agentId, spec, started.continued)]);
          lines.push(`- ${memberLine(started.title, spec)}: ${started.continued ? "continued" : "started"}`);
          if (started.note) lines.push(`  ${started.note}`);
          const attached = await attachWorker(ctx, agent.id, started, spec);
          if (attached) lines.push(`  ${attached}`);
        } catch (error2) {
          lines.push(`- ${spec.name}: not started: ${error2 instanceof Error ? error2.message : String(error2)}`);
        }
      }
      return ok([
        `Delegation run ${run.id} "${run.title}", batch ${run.round}:`,
        ...lines,
        ...warnings.length ? ["", "Warnings:", ...warnings.map((warning) => `- ${warning}`)] : [],
        "",
        "End your turn now: the plugin messages you when the members have reported, and when one writes to you or needs the user."
      ].join("\n"), { runId: run.id, members: run.members.map(({ role, agentId, title: memberTitle2, state }) => ({ role, agentId, title: memberTitle2, state })) });
    }
  });
  const BriefInput = object({
    title: string2().min(1),
    goal: string2().min(1),
    requirements: array(string2().min(1)).min(1),
    acceptance: array(string2().min(1)).min(1).describe("Acceptance criteria the result is checked against"),
    constraints: array(string2()).default([]),
    outOfScope: array(string2()).default([])
  });
  const PlanTaskInput = object({
    title: string2().min(1),
    detail: string2().optional().describe("What done means for this task"),
    role: string2().optional().describe("The role that should do it: a fixed or formed role, or a new job name such as tester (with candidate); omit for anyone"),
    candidate: string2().optional().describe("For a new job name in role: the candidate that does it; the role is formed on it for this session"),
    after: array(union([number2().int().min(1), string2().min(1)])).optional().describe("Earlier tasks in this list it waits for: by position (1 is the first task) or by id (the first task becomes T1)"),
    files: array(string2()).optional().describe("Paths it will change; claimed for its owner while it works")
  });
  const briefTool = defineTool({
    name: L.brief,
    title: "Record the brief",
    description: `Team mode (${MODE_SPECS.team.pattern}), end of intake: record the brief and the task plan you are about to show the user. Show them in full and end your turn; once the user confirms in their reply, run ${L.kickoff}. Call it again to replace them after a correction.`,
    input: object({
      brief: BriefInput,
      tasks: array(PlanTaskInput).max(30).optional().describe("The work broken into tasks for the shared task board; one task per role when omitted"),
      roles: array(string2().min(1)).optional().describe("The roles taking part (fixed roles, formed roles, or job names the tasks form); the roles the tasks name when omitted"),
      rounds: number2().int().min(1).max(MAX_ROUNDS).optional().describe("1 = work only; 2 (default) adds a review round in which members check each other's done tasks"),
      planApproval: boolean2().optional().describe("Members submit a plan per task and wait for your approval before doing it"),
      reason: string2().optional().describe("In auto mode: why team mode fits this request")
    }),
    async execute({ brief, tasks, roles, rounds, planApproval, reason: reason2 }, { agent }) {
      const ctx = await leadContext(agent);
      if (!allowsMode(ctx.effective, "team")) return fail(refusal(ctx));
      const plan = (tasks ?? []).map((task) => ({ title: task.title, detail: task.detail, role: task.role?.trim() || null, after: (task.after ?? []).map(String), files: task.files }));
      const asks = [...(tasks ?? []).filter((task) => task.role?.trim()).map((task) => ({ role: task.role, candidate: task.candidate })), ...(roles ?? []).map((role) => ({ role }))];
      const resolved = jobRoles(ctx, asks);
      if (typeof resolved === "string") return fail(resolved);
      const specs = teamSpecs(resolved.ctx, roles, plan);
      if (typeof specs === "string") return fail(specs);
      const check = addTasks(createRun({ id: "R0", leadAgentId: agent.id, workspaceId: ctx.workspaceId, mode: "team", title: "check", now: now() }), plan, "lead", now());
      if (check.errors.length) return fail(`The task plan has problems:
${check.errors.map((error2) => `- ${error2}`).join("\n")}`);
      const tail = await orca().readTerminal(agent.id, 400);
      const chat = await chatSnapshot(agent.id);
      const recorded = { title: brief.title.trim(), goal: brief.goal.trim(), requirements: brief.requirements, acceptance: brief.acceptance, constraints: brief.constraints, outOfScope: brief.outOfScope };
      const pending = { brief: recorded, roles: specs.map((spec) => spec.name), rounds: rounds ?? DEFAULT_TEAM_ROUNDS, reason: reason2?.trim() ?? "", tasks: plan, planApproval: planApproval === true, seq: 0, at: now(), transcript: tail, ...chat ? { chat } : {} };
      if (resolved.formed.length) await store.setSessionRoles(agent.id, resolved.ctx.sessionRoles);
      await store.setPendingBrief(agent.id, pending);
      return ok([
        "Brief recorded. Show it to the user as below, with the task plan and the roles taking part, ask them to confirm or correct it, and end your turn. Don't start members yet.",
        "",
        briefText({ ...recorded, userConfirmation: "" }),
        "",
        "Task plan:",
        ...plan.length ? planText(plan) : pending.roles.map((role, index) => `${index + 1}. ${role}: its part of the brief (${role})`),
        "",
        `Roles: ${pending.roles.join(", ")} · rounds: ${pending.rounds}${pending.planApproval ? " · plans need your approval" : ""}`,
        "",
        `When they confirm, run ${L.kickoff} with their confirming words. When they correct it, run ${L.brief} again.`
      ].join("\n"));
    }
  });
  const planTool = defineTool({
    name: L.plan,
    title: "Import a plan or print the template",
    description: `Print the v1 template with action "template", or import a saved plan with its workspace-relative path (and phase and entry when applicable). Show the recorded brief and task plan and end your turn. The owner must confirm before ${L.kickoff}.`,
    input: object({
      action: _enum(["template", "import"]).default("import"),
      path: string2().trim().min(1).optional().describe("Workspace-relative path to a plan .md file"),
      phase: number2().int().positive().optional().describe("Selected phase number for a multi-phase plan"),
      entry: string2().trim().min(1).optional().describe("Git ref proving an earlier phase is complete")
    }),
    async execute({ action, path, phase, entry }, { agent }) {
      if (action === "template") return ok(TEMPLATE_V1);
      if (!path) return fail(`Give ${L.plan} a workspace-relative plan path, or use action "template".`);
      const ctx = await leadContext(agent);
      if (!allowsMode(ctx.effective, "team")) return fail(refusal(ctx));
      const result = await importPlan({
        root: ctx.lead.path,
        path,
        phase,
        entry,
        source: "lead-draft",
        resolveTeam: async (name2) => resolvePlanTeam(ctx.lead.path, name2, await readPresets(orca().orca))
      });
      if (!result.ok) return fail(formatPlanErrors(result.errors));
      const selected = result.team.source;
      const active = ctx.lead.source;
      const matches = active.kind === "file" ? selected.kind === "file" && selected.file === active.file : active.kind === "preset" ? selected.kind === "preset" && selected.presetId === active.presetId : isDeepStrictEqual(result.team.team, ctx.team);
      if (!matches) return fail("The plan's selected team does not match this lead's active team. Start a session with the plan's team, or correct the plan.");
      const transcript = await orca().readTerminal(agent.id, 400);
      const chat = await chatSnapshot(agent.id);
      const pending = { ...result.pending, seq: 0, at: now(), transcript, ...chat ? { chat } : {} };
      await store.setPendingBrief(agent.id, pending);
      return ok([
        "Plan imported. Show this brief and task plan to the owner, ask them to confirm or correct it, and end your turn. Don't start members yet.",
        ...result.warnings,
        "",
        briefText({ ...pending.brief, userConfirmation: "" }),
        "",
        "Task plan:",
        ...planText(pending.tasks),
        "",
        `Roles: ${pending.roles.join(", ")} · rounds: ${pending.rounds}${pending.planApproval ? " · plans need your approval" : ""}`,
        "",
        `When the owner confirms, run ${L.kickoff} with their confirming words. If they request corrections, edit and reimport the plan.`
      ].join("\n"));
    }
  });
  const kickoffTool = defineTool({
    name: L.kickoff,
    title: "Start a team run",
    description: `Team mode (${MODE_SPECS.team.pattern}): start the team on the brief and task plan recorded with ${L.brief}, once the user has confirmed them. Posts the brief, fills the task board and starts the roles together. Returns at once; then end your turn: the plugin messages you when the run needs you.`,
    input: object({
      userConfirmation: string2().min(1).describe("The user's words confirming the brief, quoted exactly from the message they sent after you showed it")
    }),
    async execute({ userConfirmation }, { agent }) {
      const ctx = await leadContext(agent);
      if (!allowsMode(ctx.effective, "team")) return fail(refusal(ctx));
      const pending = store.pendingBrief(agent.id);
      if (!pending) return fail(`No brief is recorded. Finish intake: run ${L.brief} with the brief and task plan, show them to the user and end your turn; start the team after they confirm.`);
      if (!await userConfirmed(agent.id, pending, userConfirmation)) {
        return fail(`userConfirmation must quote the user's reply to the brief recorded with ${L.brief}: a message they sent after you showed it. It does not match one. Show the user the brief, end your turn, and call this tool once they confirm. A request, or anything said before the brief, cannot confirm it.`);
      }
      if (pending.plan) {
        const digest = await readPlanDigest(ctx.lead.path, pending.plan.path).catch(() => null);
        if (digest !== pending.plan.digest) return fail(`The plan changed or could not be read: ${pending.plan.path}. Import it again, show the new brief, and get fresh confirmation.`);
        const unknown2 = pending.roles.find((name2) => !ctx.team.roles.some((role) => role.name === name2));
        if (unknown2) return fail(`The plan's role "${unknown2}" is no longer fixed on this team. Correct the plan and import it again.`);
      }
      const tasks = pending.tasks ?? [];
      const specs = teamSpecs(pending.plan ? { ...ctx, sessionRoles: [] } : ctx, pending.roles, tasks);
      if (typeof specs === "string") return fail(`${specs} Record the brief again with ${L.brief}.`);
      const closing = await closeActive(agent.id);
      if (closing.error) return fail(closing.error);
      await lockIfAuto(ctx, agent.id, "team");
      const full = { ...pending.brief, userConfirmation: userConfirmation.trim() };
      let run = await store.create(createRun({ id: store.newId(), leadAgentId: agent.id, workspaceId: ctx.workspaceId, mode: "team", title: full.title, reason: pending.reason, rounds: pending.rounds, brief: full, planApproval: pending.planApproval, plan: pending.plan, now: now() }));
      await markSuperseded(closing.closedId, run.id);
      await store.setPendingBrief(agent.id, null);
      const plan = tasks.length ? tasks : specs.map((spec) => ({
        title: `${spec.name}: its part of the brief`,
        detail: `Do the part of the brief that falls to the ${spec.name} role. Split it into further tasks (${MEMBER_TOOLS.task}, action "add") when it is large.`,
        role: spec.name
      }));
      const locks = specs.map((spec) => `${run.id}:${key(spec.name)}`);
      for (const lock of locks) staffing.add(lock);
      const lines = [];
      try {
        run = await store.mutate(run.id, (current) => addTasks(addPost(current, { author: "lead", agentId: agent.id, kind: "brief", text: briefText(full), to: [], files: [] }, now()).run, plan, "lead", now()).run);
        const roster = rosterOf(ctx, run, specs);
        for (const spec of specs) {
          try {
            const started = await dispatch(ctx, agent.id, spec, teamKickoffPrompt(run, full, roster, spec, headerFor(spec)));
            run = await store.mutate(run.id, (current) => upsertMember(current, { role: spec.name, agentId: started.agentId, title: started.title, task: "" }, now()));
            lines.push(`- ${memberLine(started.title, spec)}: ${started.continued ? "continued" : "started"}`);
            if (started.note) lines.push(`  ${started.note}`);
            const attached = started.continued ? null : await attachWorker(ctx, agent.id, started, spec);
            if (attached) lines.push(`  ${attached}`);
          } catch (error2) {
            lines.push(`- ${spec.name}: not started: ${error2 instanceof Error ? error2.message : String(error2)}`);
          }
        }
      } finally {
        for (const lock of locks) staffing.delete(lock);
      }
      return ok([
        `Team run ${run.id} "${run.title}" started, ${run.rounds} round${run.rounds === 1 ? "" : "s"}${run.planApproval ? ", plans need your approval" : ""}. The brief is post #1 on the board.`,
        ...lines,
        "",
        taskBoardText(run, leadReadsOne),
        "",
        "End your turn now. The plugin hands open tasks to idle members, starts members for roles with work, runs the review round by itself, and messages you when a plan waits for you, a member writes to you or needs the user, and when the run has finished."
      ].join("\n"), { runId: run.id, members: run.members.map(({ role, agentId, title }) => ({ role, agentId, title })) });
    }
  });
  const tasksTool = defineTool({
    name: L.tasks,
    title: "Manage the task board",
    description: "Team mode: add tasks, edit or reassign them (role), reopen a task (state todo; with feedback a done task goes back to its role), drop tasks, and approve or send back plans that wait for your approval. Members take open tasks; idle ones get them handed by the plugin.",
    input: object({
      add: array(object({
        title: string2().min(1),
        detail: string2().optional(),
        role: string2().optional().describe("The role that should do it: a fixed or formed role, or a new job name such as tester (with candidate); omit for anyone"),
        candidate: string2().optional().describe("For a new job name in role: the candidate that does it; the role is formed on it for this session"),
        after: array(union([number2().int().min(1), string2().min(1)])).optional().describe("Tasks it waits for: ids such as T2 (a bare 2 is T2), or the position of an earlier task in this add list, counted from 1"),
        files: array(string2()).optional()
      })).optional(),
      update: array(object({
        id: string2().min(1),
        title: string2().optional(),
        detail: string2().optional(),
        role: string2().nullable().optional().describe("Reassign to a role, or null for anyone"),
        candidate: string2().optional().describe("For a new job name in role: the candidate that does it; the role is formed on it for this session"),
        state: _enum(["todo", "dropped"]).optional().describe("todo reopens (a done task needs feedback); dropped cancels"),
        after: array(union([number2().int().min(1), string2().min(1)])).optional().describe("Ids of earlier tasks it waits for, such as T2 (2 means T2)"),
        feedback: string2().optional().describe("Why it is reopened or reassigned; the next owner reads it")
      })).optional(),
      review: array(object({
        id: string2().min(1),
        approve: boolean2(),
        feedback: string2().optional().describe("Required when sending a plan back")
      })).optional()
    }),
    async execute({ add, update, review }, { agent }) {
      const ctx = await leadContext(agent);
      const run = leadTeamRun(agent.id);
      if (!run || run.status !== "active") return fail(`There is no team run in progress. Start one with ${L.kickoff} after intake.`);
      const anyone = (role) => key(role) === "anyone";
      const named = [...add ?? [], ...update ?? []].filter((entry) => typeof entry.role === "string" && entry.role.trim() !== "" && !anyone(entry.role));
      const resolved = jobRoles(ctx, named);
      if (typeof resolved === "string") return fail(resolved);
      const helperRole = named.find((entry) => roleSpec(resolved.ctx, entry.role)?.name === HELPER);
      if (helperRole) return fail(unknownRole(ctx, helperRole.role));
      if (resolved.formed.length) await store.setSessionRoles(agent.id, resolved.ctx.sessionRoles);
      const roleName = (role) => roleSpec(resolved.ctx, role)?.name ?? role;
      const errors = [];
      await store.mutate(run.id, (current) => {
        let state = current;
        if (add?.length) {
          const result = addTasks(state, add.map(({ candidate: _candidate, ...task }) => ({ ...task, role: task.role && !anyone(task.role) ? roleName(task.role) : null })), "lead", now());
          errors.push(...result.errors);
          state = result.run;
        }
        for (const { candidate: _candidate, ...change } of update ?? []) {
          const before = taskOf(state, change.id);
          if (before?.state === "done" && change.state === "todo") {
            const result2 = rejectTask(state, change.id, change.feedback ?? "", now());
            if (result2.error) errors.push(result2.error);
            else state = updateTasks(result2.run, [{ ...change, state: void 0, feedback: void 0 }], now()).run;
            continue;
          }
          const result = updateTasks(state, [{ ...change, role: change.role === void 0 ? void 0 : change.role && !anyone(change.role) ? roleName(change.role) : null }], now());
          errors.push(...result.errors);
          state = result.run;
          const after = taskOf(state, change.id);
          if (before?.state === "doing" && before.owner && before.ownerTitle && after?.owner !== before.owner) {
            const reason2 = change.feedback ? ` (${change.feedback.trim()})` : "";
            const text2 = `${before.id} "${before.title}": the lead ${after?.state === "dropped" ? "dropped it" : "took it off you"}${reason2}. Stop working on it.`;
            state = addPost(state, { author: "lead", agentId: agent.id, kind: "note", text: text2, to: [before.ownerTitle], files: [] }, now()).run;
          }
        }
        for (const verdict of review ?? []) {
          const result = reviewPlan(state, verdict.id, verdict.approve, verdict.feedback ?? "", now());
          if (result.error) errors.push(result.error);
          else state = result.run;
        }
        return { ...state, status: "active" };
      });
      await advance(run.id);
      const latest = store.get(run.id);
      return leadMail(agent.id, ok([
        errors.length ? `Some changes were not made:
${errors.map((error2) => `- ${error2}`).join("\n")}
` : "Done.",
        taskBoardText(latest, leadReadsOne),
        "",
        "End your turn; the plugin messages you when the members have reported."
      ].join("\n")));
    }
  });
  const broadcastTool = defineTool({
    name: L.broadcast,
    title: "Post to the team",
    description: "Team mode: post a message from you on the board and send it to the members (all, or the given roles). Use it to settle a contradiction or answer a question; members that finished go back to work on it.",
    input: object({
      message: string2().min(1),
      roles: array(string2().min(1)).optional().describe("Only these roles; every member of the run when omitted")
    }),
    async execute({ message, roles }, { agent }) {
      await leadContext(agent);
      const run = leadTeamRun(agent.id);
      if (!run) return fail(`There is no team run. Start one with ${L.kickoff} after intake.`);
      const wanted = roles?.length ? new Set(roles.map(key)) : null;
      const targets = run.members.filter((member) => member.state !== "failed" && !member.retired && (!wanted || wanted.has(key(member.role))));
      if (!targets.length) return fail(`No member of run ${run.id} matches ${roles?.join(", ")}.`);
      let posted = 0;
      let next = await store.mutate(run.id, (current) => {
        const result = addPost({ ...current, status: "active" }, { author: "lead", agentId: agent.id, kind: "note", text: message, to: roles?.length ? roles : [TO_ALL], files: [] }, now());
        posted = result.post.seq;
        return result.run;
      });
      const idle = [];
      for (const member of targets) {
        const unread = inboxOf(store.get(run.id), member.agentId);
        const sent = await sendIfIdle(member.agentId, mentionPrompt(next, unread.length ? unread : next.posts.filter((post) => post.seq === posted))).catch(() => false);
        if (!sent) continue;
        idle.push(member);
        next = await store.mutate(run.id, (current) => markInbox(wakeMembers(current, [member.agentId], now()), member.agentId, Math.max(posted, unread.at(-1)?.seq ?? 0), now()));
      }
      const running = targets.filter((member) => !idle.includes(member));
      return leadMail(agent.id, ok([
        `Posted on the board of run ${run.id} (round ${next.round} of ${next.rounds}).`,
        idle.length ? `Sent to: ${idle.map((member) => member.title).join(", ")}.` : "",
        running.length ? `Still working, it reaches them with their next tool result: ${running.map((member) => member.title).join(", ")}.` : "",
        "End your turn; the plugin messages you when they answer or report."
      ].filter(Boolean).join("\n")));
    }
  });
  const sendTool = defineTool({
    name: L.send,
    title: "Message a member",
    description: "Send a follow-up to one member of the current run, for example to fix an incomplete result. The member must have finished its turn.",
    input: object({
      role: string2().optional().describe("The member's role"),
      agentId: string2().optional().describe("The member's agent id, when several members share a role"),
      message: string2().min(1)
    }),
    async execute({ role, agentId, message }, { agent }) {
      const ctx = await leadContext(agent);
      const run = store.leadRun(agent.id, false);
      if (!run) return fail(`There is no run yet. Use ${L.delegate} or ${L.kickoff}.`);
      const member = agentId ? memberOf(run, agentId) : [...run.members].reverse().find((entry) => role !== void 0 && key(entry.role) === key(role) && !entry.retired);
      if (!member) return fail(`No member of run ${run.id} matches ${agentId ?? role ?? "(no role or agentId given)"}. Members: ${run.members.map((entry) => memberName(entry)).join(", ")}.`);
      if (!await isIdleAgent(member.agentId, ctx.lead.workspaceId)) return fail(`${member.title} is still working: end your turn and send it once it has reported (the plugin tells you), so the message doesn't interrupt it. In team mode, a board post reaches it in its next command output.`);
      const spec = roleSpec(ctx, member.role);
      const header = spec ? headerFor(spec) : "";
      if (run.mode === "team") {
        let posted = 0;
        const withPost = await store.mutate(run.id, (current) => {
          const result = addPost({ ...current, status: "active" }, { author: "lead", agentId: agent.id, kind: "note", text: message, to: [member.title], files: [] }, now());
          posted = result.post.seq;
          return result.run;
        });
        const unread = inboxOf(withPost, member.agentId);
        const sent = await sendIfIdle(member.agentId, mentionPrompt(withPost, unread)).catch(() => false);
        if (!sent) return leadMail(agent.id, fail(`${member.title} just started working; it gets your message with its next tool result.`));
        await store.mutate(run.id, (current) => markInbox(wakeMembers(current, [member.agentId], now()), member.agentId, Math.max(posted, unread.at(-1)?.seq ?? 0), now()));
      } else {
        const sent = await sendIfIdle(member.agentId, delegationTaskPrompt(run, header ? `${header}

${message}` : message)).catch(() => false);
        if (!sent) return leadMail(agent.id, fail(`${member.title} just started working: end your turn and send it once it has reported.`));
        await store.mutate(run.id, (current) => {
          const batch = startBatch({ ...current, status: "active" }, now());
          const opened = addBatch(batch, { title: excerpt(message.split("\n").find((line) => line.trim()) ?? message, 60), reason: "", warnings: [], followUp: true }, now());
          return mirrorTask(updateMember(opened, member.agentId, { state: "working", collected: false, task: message, dispatchedAt: now() }, now()), member.role, member.agentId, member.title, message);
        });
        if (spec) await store.log(run.id, [contextEvent(member.agentId, spec, true, member.title)]);
      }
      return leadMail(agent.id, ok(`Sent to ${member.title}. End your turn; the plugin messages you when it reports.`));
    }
  });
  const waitTool = defineTool({
    name: L.wait,
    title: "Collect the team's results",
    description: "Returns at once with what has come in: members' results, messages to you, plans waiting for your approval, members that need the user. Never wait for members in a command: after you act, end your turn, and the plugin messages you when every member has finished, a plan waits, a member writes to you or needs the user.",
    // Older leads may still pass a timeout; it is ignored.
    input: object({ timeoutSeconds: number2().optional().describe("Ignored: this command returns at once") }),
    async execute(_input, { agent }) {
      const ctx = await leadContext(agent);
      const first = store.leadRun(agent.id, false);
      if (!first) return fail(`There is no run yet. Use ${L.delegate} or ${L.kickoff}.`);
      if (first.members.some((member) => member.state === "working" || member.state === "attention")) await reconcile(first.id).catch((error2) => console.error(`[conductor] reconcile ${first.id} failed`, error2));
      const finished = (run2) => runFinished(run2) && !isStaffing(run2.id) && (run2.mode !== "team" || !staffableRoles(ctx, run2).length);
      const run = store.get(first.id);
      const final = finished(run);
      const { text: text2, readSeq } = resultsText(run);
      await store.mutate(run.id, (current) => ({ ...markCollected(current, now(), readSeq), notifiedRound: final ? Math.max(current.notifiedRound, current.round) : current.notifiedRound }));
      const endTurn = "End your turn now; the plugin messages you when the run needs you.";
      const stalled = stalledLine(run);
      const head = final ? run.mode === "team" ? "The team run has finished. Check the done tasks against the brief's acceptance criteria, send back what misses them, and report to the user." + (stalled ? `
${stalled}` : "") : "Every member has finished." : pendingPlans(run).length ? `Plans wait for your approval: review them with ${L.tasks}, then end your turn.` : run.members.some((member) => member.state === "attention") ? `A member needs the user (a permission prompt or an error): tell the user which one. ${endTurn}` : `Members are still working. ${endTurn}`;
      return leadMail(agent.id, ok(`${head}

${text2}`, { runId: run.id, final, members: run.members.map(({ role, title, state }) => ({ role, title, state })) }));
    }
  });
  const boardTool = defineTool({
    name: L.board,
    title: "Read the team board",
    description: "Team mode: read the shared board of the current team run: the task board, the brief and every member's posts. With task, one task in full: its detail, whole result, plan and feedback.",
    input: object({
      since: number2().int().min(0).optional().describe("Only posts after this number"),
      task: string2().min(1).optional().describe("A task id such as T1: show that task in full instead of the board")
    }),
    async execute({ since, task }, { agent }) {
      await leadContext(agent);
      const run = leadTeamRun(agent.id);
      if (!run) return fail("There is no team run.");
      if (task) return leadMail(agent.id, oneTask(run, task));
      const page = boardPage(run, since ?? 0, BOARD_LIMIT);
      await store.mutate(run.id, (current) => ({ ...current, leadReadSeq: Math.max(current.leadReadSeq, page.lastSeq) }));
      return leadMail(agent.id, ok(`${runSummary(run, leadReadsOne)}

${page.text}`));
    }
  });
  const closeTool = defineTool({
    name: L.close,
    title: "Close the run",
    description: "End the current run once the user accepted its result: it is closed, file claims are released, and with closeMembers the members' terminals are closed. A new run also closes the previous one.",
    input: object({
      closeMembers: boolean2().optional().describe("Close the members' terminals; they are started again when needed"),
      archiveMembers: boolean2().optional().describe("Same as closeMembers"),
      note: string2().optional().describe("A closing note for the board; required to override the outcome"),
      outcome: _enum(RUN_OUTCOMES).optional().describe("Override the outcome derived from the task board")
    }),
    async execute({ closeMembers, archiveMembers: legacyArchive, note, outcome }, { agent }) {
      const archiveMembers = closeMembers ?? legacyArchive;
      const closingNote = note?.trim() ?? "";
      if (outcome && !closingNote) return fail("Give a note saying why the outcome differs.");
      await leadContext(agent);
      const active = store.leadRun(agent.id, true);
      if (!active) return ok("No run is in progress.");
      const run = await store.mutate(active.id, (current) => {
        if (current.status === "closed" || !canEndRun(current)) return current;
        const at = now();
        const noted = closingNote && current.mode === "team" ? addPost(current, { author: "lead", agentId: agent.id, kind: "note", text: closingNote, to: [], files: [] }, at).run : current;
        return endRun(noted, { endReason: "lead-closed", now: at, lead: outcome ? { outcome, note: closingNote } : void 0 });
      });
      if (run.status === "active") {
        return fail(`${workingMembers(run).map((member) => member.title).join(", ")} still work: end your turn until they report (the plugin tells you).`);
      }
      let archived = 0;
      let stopped = 0;
      if (archiveMembers) {
        for (const member of run.members) {
          const session = store.member(member.agentId);
          if (orchestra?.holds(session)) {
            const result = await orchestra.stop(session.dispatchId);
            if (result.ok) stopped += 1;
            else orca().orca.log(`[conductor] run ${run.id}: Orca did not stop the worker of ${member.title} (${session.dispatchId}): ${result.error ?? result.state}`);
          }
          if (!await isIdleAgent(member.agentId, store.lead(agent.id)?.workspaceId ?? null)) continue;
          await orca().closeTerminal(member.agentId).then(() => {
            archived += 1;
          }, () => void 0);
        }
      }
      const open6 = run.tasks.filter((task) => task.state === "todo" || task.state === "doing");
      const ids = open6.map((task) => task.id).join(", ");
      const stoppedNote = ` Stopped ${stopped} member worker${stopped === 1 ? "" : "s"} in Orca.`;
      const recorded = ` Outcome: ${run.outcome}${run.outcomeBy === "lead" ? ` (derived: ${run.derivedOutcome})` : ""}.`;
      return ok(`Closed run ${run.id} "${run.title}".${recorded}${archiveMembers ? ` Closed ${archived} member terminal${archived === 1 ? "" : "s"}.${stopped ? stoppedNote : ""}` : ""}${open6.length ? ` ${open6.length} task${open6.length === 1 ? " was" : "s were"} still open: ${ids}.` : ""}`);
    }
  });
  const readTool = defineTool({
    name: MEMBER_TOOLS.read,
    title: "Read the team board",
    description: "Read your team run's shared board: the brief the user agreed, the task board, claimed files and every member's posts. With task, one task in full: its detail, whole result, plan and feedback.",
    input: object({
      since: number2().int().min(0).optional().describe("Only posts after this number; all posts and the brief when omitted"),
      task: string2().min(1).optional().describe("A task id such as T1: show that task in full instead of the board")
    }),
    async execute({ since, task }, { agent }) {
      await store.load();
      const found = await memberTeamRun(agent.id);
      if (!found) return fail(notInTeam);
      const { run, member } = found;
      if (task) return withMail(run.id, agent.id, oneTask(run, task));
      const claims = run.claims.length ? `

Claimed paths: ${run.claims.map((claim2) => `${claim2.path || "."} (${claim2.role})`).join(", ")}` : "";
      const page = boardPage(run, since ?? 0, BOARD_LIMIT);
      const ready = run.tasks.filter((task2) => taskReady(run, task2) && mayTake(member, task2)).map((task2) => task2.id);
      await store.mutate(run.id, (current) => markInbox(updateMember(current, agent.id, { readSeq: Math.max(memberOf(current, agent.id)?.readSeq ?? 0, page.lastSeq) }, now()), agent.id, page.lastSeq, now()));
      return withMail(run.id, agent.id, ok([
        `Team run ${run.id}, round ${run.round} of ${run.rounds}. You are ${key(member.title) === key(member.role) ? `the ${member.role} member` : memberName(member)}.` + (member.retired ? " You were replaced in this run: take no more tasks." : ""),
        "",
        taskBoardText(run, memberReadsOne),
        ready.length ? `Ready for you: ${ready.join(", ")}.` : "No task is ready for you.",
        "",
        page.text + claims
      ].join("\n")));
    }
  });
  const postTool = defineTool({
    name: MEMBER_TOOLS.post,
    title: "Post to the team board",
    description: `Post on your team run's shared board. Kinds: update (a decision others depend on), finding (a problem in someone's work), question (set "to"), answer, done (your part is finished: what changed and how you checked it). Address roles, "lead" or "${TO_ALL}" with "to"; addressed members get it in their next tool result, and are woken when idle.`,
    input: object({
      kind: _enum(MEMBER_POST_KINDS),
      text: string2().min(1),
      to: array(string2().min(1)).optional().describe(`Role names, a member's title, "lead", or "${TO_ALL}"`),
      files: array(string2().min(1)).optional().describe("Files the post is about")
    }),
    async execute({ kind, text: text2, to, files }, { agent }) {
      await store.load();
      const found = await memberTeamRun(agent.id);
      if (!found) return fail(notInTeam);
      const { member } = found;
      const recipients = [...new Set((to ?? []).map((name2) => name2.trim()).filter(Boolean))];
      let posted = 0;
      const run = await store.mutate(found.run.id, (current) => {
        const result = addPost(current, { author: member.role, agentId: agent.id, kind, text: text2, to: recipients, files: files ?? [] }, now());
        posted = result.post.seq;
        return result.run;
      });
      const notes = [];
      const everyone = recipients.some((name2) => key(name2) === TO_ALL);
      if (recipients.some((name2) => key(name2) === "lead")) {
        await advance(run.id).catch((error2) => console.error(`[conductor] telling the lead of ${run.id}`, error2));
        const told = (store.get(run.id)?.leadInboxSeq ?? 0) >= posted;
        notes.push(told ? "The lead was told." : "The lead gets it as soon as it is free.");
      }
      const targets = run.members.filter((entry) => entry.agentId !== agent.id && !entry.retired && entry.state !== "failed" && (everyone || recipients.some((name2) => key(name2) === key(entry.role) || key(name2) === key(entry.title))));
      for (const name2 of recipients) {
        if (key(name2) !== "lead" && key(name2) !== TO_ALL && !run.members.some((entry) => key(entry.role) === key(name2) || key(entry.title) === key(name2))) notes.push(`No member of this run has the role or title "${name2}".`);
      }
      for (const target of targets) {
        if (target.state === "working" || target.state === "attention") {
          notes.push(`${target.title} gets it with its next tool result.`);
        } else if (target.state === "done" && target.nudges < MAX_NUDGES && run.status === "active") {
          const unread = inboxOf(store.get(run.id), target.agentId);
          const sent = await sendIfIdle(target.agentId, mentionPrompt(run, unread)).catch(() => false);
          if (sent) await store.mutate(run.id, (current) => markInbox(updateMember(current, target.agentId, { state: "working", nudges: target.nudges + 1, collected: false, dispatchedAt: now() }, now()), target.agentId, unread.at(-1)?.seq ?? posted, now()));
          notes.push(sent ? `${target.title} was woken to answer.` : `${target.title} will see it on the board.`);
        } else {
          notes.push(`${target.title} will see it on the board.`);
        }
      }
      return withMail(run.id, agent.id, ok([`Posted #${posted}.`, ...notes, kind === "done" ? "Your claims are released. End your turn now unless a task is ready for you." : ""].filter(Boolean).join(" ")));
    }
  });
  const claimTool = defineTool({
    name: MEMBER_TOOLS.claim,
    title: "Claim files",
    description: "Claim the files or folders you are about to edit, so no other member edits them at the same time; or release them. Nothing is claimed when another member holds an overlapping path. Claiming a task already claims its files.",
    input: object({
      paths: array(string2()).min(1).describe('Repository-relative files or folders; "." is the whole repository'),
      release: boolean2().optional().describe("Release these paths instead of claiming them")
    }),
    async execute({ paths, release }, { agent }) {
      await store.load();
      const found = await memberTeamRun(agent.id);
      if (!found) return fail(notInTeam);
      if (release) {
        await store.mutate(found.run.id, (current) => releaseClaims(current, agent.id, paths));
        return withMail(found.run.id, agent.id, ok(`Released ${paths.join(", ")}.`));
      }
      let conflicts = [];
      await store.mutate(found.run.id, (current) => {
        const result = claimPaths(current, agent.id, paths, now());
        conflicts = result.conflicts;
        return result.run;
      });
      if (conflicts.length) {
        await store.log(found.run.id, [{ component: "claims", action: "conflict", direction: "in", from: agent.id, to: [...new Set(conflicts.map((conflict) => conflict.heldBy))], subject: conflicts.map((conflict) => conflict.path).join(", "), note: conflicts.map((conflict) => `${conflict.held} (${conflict.heldBy})`).join(", ") }]);
        return withMail(found.run.id, agent.id, fail(`Nothing claimed: ${conflicts.map((conflict) => `${conflict.path} overlaps ${conflict.held}, held by ${conflict.heldBy}`).join("; ")}. Ask them on the board (${MEMBER_TOOLS.post} kind "question" with "to") instead of editing it.`));
      }
      return withMail(found.run.id, agent.id, ok(`Claimed ${paths.join(", ")}. Your claims are released when you post "done" or your turn ends.`));
    }
  });
  const taskTool = defineTool({
    name: MEMBER_TOOLS.task,
    title: "Work with the task board",
    description: `Your team run's task board. action "claim": take a ready task (the given id, or the next ready one for you); "done": finish your task with a result (what you changed and how you checked it); "release": put your task back; "add": add a task for work you found (title, detail, role, after, files); "plan": submit your plan for a task when the run needs plan approval; "reject": send another member's done task back to its role with a reason (review); "show": one task in full (id), with its whole result.`,
    input: object({
      action: _enum(["claim", "done", "release", "add", "plan", "reject", "show"]),
      id: string2().optional().describe("The task, such as T3"),
      result: string2().optional().describe('For "done": what you changed and how you checked it'),
      text: string2().optional().describe('For "plan": what you will change and how you will check it'),
      reason: string2().optional().describe('For "reject": what is wrong'),
      title: string2().optional().describe('For "add"'),
      detail: string2().optional().describe('For "add": what done means'),
      role: string2().optional().describe('For "add": the role that should do it; omit for anyone'),
      after: array(union([number2().int().min(1), string2().min(1)])).optional().describe('For "add": ids of tasks it waits for, such as T2'),
      files: array(string2()).optional().describe('For "add": paths it will change')
    }),
    async execute(input, { agent }) {
      await store.load();
      const found = await memberTeamRun(agent.id);
      if (!found) return fail(notInTeam);
      const { member } = found;
      const runId = found.run.id;
      const need = (value, what) => value?.trim() ? null : `Give ${what}.`;
      let error2;
      let reply = "";
      if (input.action === "show") {
        const missing = need(input.id, "the task's id");
        return withMail(runId, agent.id, missing ? fail(missing) : oneTask(found.run, input.id));
      }
      if (input.action === "claim") {
        if (member.retired) return withMail(runId, agent.id, fail("You were replaced in this run; take no more tasks. End your turn."));
        let task;
        await store.mutate(runId, (current) => {
          const result = claimTask(current, agent.id, input.id, now());
          error2 = result.error;
          task = result.task;
          return result.run;
        });
        if (task) {
          reply = [
            `${task.id} is yours: ${task.title}`,
            task.detail,
            task.files.length ? `Files (claimed for you): ${task.files.join(", ")}` : "",
            task.feedback ? `Sent back before: ${task.feedback}` : "",
            found.run.planApproval ? `Submit your plan (action "plan") and end your turn; work once it is approved.` : `When it is finished, mark it done (action "done").`
          ].filter(Boolean).join("\n");
        }
      } else if (input.action === "done") {
        error2 = need(input.id, "the task id") ?? need(input.result, "a result: what you changed and how you checked it") ?? void 0;
        if (!error2) await store.mutate(runId, (current) => {
          const result = completeTask(current, agent.id, input.id, input.result, now());
          error2 = result.error;
          return result.run;
        });
        if (!error2) {
          const run = store.get(runId);
          const ready = run.tasks.filter((task) => taskReady(run, task) && mayTake(member, task)).map((task) => task.id);
          const id = input.id.toUpperCase();
          reply = ready.length ? `${id} is done. Ready for you next: ${ready.join(", ")} (action "claim").` : `${id} is done. No task is ready for you: post "done" with a summary and end your turn; you are woken when one opens up.`;
        }
      } else if (input.action === "release") {
        error2 = need(input.id, "the task id") ?? void 0;
        if (!error2) await store.mutate(runId, (current) => {
          const result = releaseTask(current, agent.id, input.id, now());
          error2 = result.error;
          return result.run;
        });
        if (!error2) reply = `${input.id.toUpperCase()} is back on the board. Say why on the board (${MEMBER_TOOLS.post}).`;
      } else if (input.action === "add") {
        error2 = need(input.title, "a title") ?? void 0;
        const role = input.role?.trim() && key(input.role) !== "anyone" ? input.role.trim() : null;
        if (!error2 && role) {
          const run = store.get(runId);
          const ctx = await leadContext({ id: run.leadAgentId, workspaceId: run.workspaceId }).catch(() => null);
          const spec = ctx ? roleSpec(ctx, role) : null;
          const roles = run.members.filter((entry) => !entry.retired).map((entry) => entry.role).join(", ");
          if (!spec || spec.name === HELPER) error2 = `Unknown role "${role}". Roles in this run: ${roles}; ask the lead for another.`;
        }
        if (!error2) {
          let added = [];
          await store.mutate(runId, (current) => {
            const result = addTasks(current, [{ title: input.title, detail: input.detail, role, after: input.after, files: input.files }], member.role, now());
            error2 = result.errors[0];
            added = result.added;
            return result.run;
          });
          if (!error2) reply = `Added ${added.map((task) => task.id).join(", ")}. It goes to ${role ?? "anyone"} once it is ready.`;
        }
      } else if (input.action === "plan") {
        error2 = need(input.id, "the task id") ?? need(input.text, "the plan") ?? void 0;
        if (!error2) await store.mutate(runId, (current) => {
          const result = submitPlan(current, agent.id, input.id, input.text, now());
          error2 = result.error;
          return result.run;
        });
        if (!error2) reply = `Plan for ${input.id.toUpperCase()} submitted. End your turn now; you are woken when the lead approves it or sends it back.`;
      } else {
        error2 = need(input.id, "the task id") ?? need(input.reason, "the reason") ?? void 0;
        const task = input.id ? taskOf(store.get(runId), input.id) : void 0;
        if (!error2 && task?.owner === agent.id) error2 = "That is your own task; fix it yourself.";
        if (!error2) {
          let rejected;
          await store.mutate(runId, (current) => {
            const result = rejectTask(current, input.id, input.reason, now());
            error2 = result.error;
            rejected = result.task;
            if (!result.task) return result.run;
            const text2 = `Sent ${result.task.id} "${result.task.title}" back: ${input.reason.trim()}`;
            return addPost(result.run, { author: member.role, agentId: agent.id, kind: "finding", text: text2, to: result.task.role ? [result.task.role] : [TO_ALL], files: result.task.files }, now()).run;
          });
          if (rejected) reply = `${rejected.id} goes back to ${rejected.role ?? "anyone"} with your reason.`;
        }
      }
      if (error2) return withMail(runId, agent.id, fail(error2));
      await advance(runId);
      return withMail(runId, agent.id, ok(reply));
    }
  });
  const reportTool = defineTool({
    name: MEMBER_TOOLS.report,
    title: "Report your result",
    description: 'Hand your result to the lead: what you changed (files), how you checked it, and anything left or blocked. In a delegation run it finishes your task at once; in a team run it posts "done" with it. End your turn after it.',
    input: object({ result: string2().min(1).describe("Your report, at most 300 words") }),
    async execute({ result }, { agent }) {
      await store.load();
      const run = store.memberRun(agent.id);
      const member = run ? memberOf(run, agent.id) : void 0;
      if (!run || !member) return fail(notInTeam);
      if (run.mode === "team") {
        await store.mutate(run.id, (current) => addPost(touchMember(current, agent.id, now()), { author: member.role, agentId: agent.id, kind: "done", text: result, to: [], files: [] }, now()).run);
        await advance(run.id);
        return withMail(run.id, agent.id, ok("Posted as done. End your turn unless a task is ready for you."));
      }
      if (member.state === "working" || member.state === "attention") {
        await store.mutate(run.id, (current) => finishMember(current, agent.id, "completed", result, now()));
        await advance(run.id);
      } else {
        await store.mutate(run.id, (current) => amendReport(current, agent.id, result), { trace: false });
      }
      const session = store.member(agent.id);
      if (orchestra?.holds(session) && session.orcaTaskId) {
        const done = await orchestra.workerDone(agent.id, session.dispatchId, session.orcaTaskId, "succeeded", member.title, excerpt(result, 4e3));
        if (done) await store.setMember({ ...session, dispatchId: void 0, orcaTaskId: void 0 });
      }
      return ok("The lead has your report. End your turn now.");
    }
  });
  const as = (tool, actorOf) => ({
    ...tool,
    execute: (input, context) => asActor(actorOf(context.agent.id), () => Promise.resolve(tool.execute(input, context)))
  });
  return {
    lead: [statusTool, roleTool, delegateTool, briefTool, planTool, kickoffTool, tasksTool, broadcastTool, sendTool, waitTool, boardTool, closeTool].map((tool) => as(tool, () => "lead")),
    member: [readTool, taskTool, postTool, claimTool, reportTool].map((tool) => as(tool, (agentId) => agentId))
  };
}
var TOOLS = buildTools();
function typeOf(spec) {
  if (!spec) return "any";
  if (Array.isArray(spec.anyOf)) return spec.anyOf.map(typeOf).join(" | ");
  if (spec.enum) return spec.enum.map((value) => JSON.stringify(value)).join(" | ");
  if (spec.type === "array") {
    const item = typeOf(spec.items);
    return item.includes(" | ") ? `(${item})[]` : `${item}[]`;
  }
  return spec.type ?? "any";
}
function fieldsOf(schema) {
  const lines = (properties, required2, indent) => Object.entries(properties).flatMap(([field, spec]) => {
    const object2 = spec.type === "array" && spec.items?.properties ? spec.items : spec.type === "object" && spec.properties ? spec : null;
    const head = `${indent}${field}${required2.includes(field) ? "" : "?"}: ${typeOf(spec)}${spec.description ? `  ${spec.description}` : ""}`;
    return [head, ...object2 ? lines(object2.properties, object2.required ?? [], `${indent}    `) : []];
  });
  try {
    const json = toJSONSchema(schema, { unrepresentable: "any", io: "input" });
    return lines(json.properties ?? {}, json.required ?? [], "  ");
  } catch {
    return [];
  }
}
var shown = /* @__PURE__ */ new Set();
async function handleShim(request, caller = null) {
  await store.load();
  const terminalId = request.terminalId;
  if (!terminalId) return { isError: true, text: "agent-team runs only inside Orca, in a terminal or a chat: neither ORCA_TERMINAL_HANDLE nor ORCA_AGENT_SESSION_ID is set." };
  orca().learnProfile(request.userDataPath);
  if (request.command.trim().toLowerCase() === "check-team") {
    const given = String(request.input?.file ?? request.input?.text ?? "").trim();
    if (!given) return { isError: true, text: "Usage: agent-team check-team <path to a .team.json file>" };
    const path = isAbsolute2(given) ? given : join8(request.cwd, given);
    const parsed2 = parseTeam(await readFile4(path, "utf8").catch(() => ""));
    return parsed2.ok ? { isError: false, text: `OK: ${given} is a valid team (${parsed2.team.roles.length} roles, ${parsed2.team.candidates.length} candidates, mode ${parsed2.team.mode}).` } : { isError: true, text: `${given} has problems:
${parsed2.errors.map((error2) => `- ${error2}`).join("\n")}` };
  }
  const lead = store.lead(terminalId);
  const member = store.member(terminalId);
  const tools = lead ? TOOLS.lead : member ? TOOLS.member : [];
  if (!tools.length) {
    return { isError: true, text: "This terminal is not part of an agent team. Start a team session from the Conductor panel, or begin a new agent's first prompt with @team." };
  }
  noteAgentWorking(terminalId);
  const name2 = request.command.trim().toLowerCase();
  if (!name2 || name2 === "help" || name2 === "--help" || name2 === "-h") {
    const topic = typeof request.input?.command === "string" ? String(request.input.command) : "";
    const tool2 = topic ? tools.find((entry) => entry.name === `${TEAM_BIN} ${topic}` || entry.name === topic) : void 0;
    if (tool2) return { isError: false, text: [`${tool2.name}: ${tool2.title}`, tool2.description, "", "Fields (JSON):", ...fieldsOf(tool2.input)].join("\n") };
    return { isError: false, text: ["Commands (`agent-team <command> '<json>'`, or the JSON on stdin):", ...tools.map((entry) => `  ${entry.name.replace(`${TEAM_BIN} `, "")}  ${entry.title}`), "", "`agent-team help <command>` shows its fields."].join("\n") };
  }
  const tool = tools.find((entry) => entry.name === `${TEAM_BIN} ${name2}`);
  if (!tool) return { isError: true, text: `Unknown command "${name2}". Commands: ${tools.map((entry) => entry.name.replace(`${TEAM_BIN} `, "")).join(", ")}.` };
  const parsed = tool.input.safeParse(request.input ?? {});
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue2) => `${issue2.path.join(".") || "(input)"}: ${issue2.message}`).join("; ");
    return { isError: true, text: `${tool.name}: ${issues}
Fields:
${fieldsOf(tool.input).join("\n")}` };
  }
  const controller = new AbortController();
  const actor = lead ? "lead" : terminalId;
  try {
    const result = await asCaller(caller, () => asActor(actor, () => tool.execute(parsed.data, { agent: { id: terminalId, workspaceId: request.workspaceId }, signal: controller.signal })));
    let text2 = result.text ?? "";
    if (lead && tool.name === LEAD_TOOLS.status && (!shown.has(terminalId) || request.input?.instructions === true)) {
      shown.add(terminalId);
      const ctx = await leadContext({ id: terminalId });
      text2 = `${orchestratorPrompt(ctx.team, ctx.file)}

---

${text2}`;
    }
    return { isError: result.isError === true, text: text2 };
  } catch (error2) {
    return { isError: true, text: error2 instanceof Error ? error2.message : String(error2) };
  }
}

// src/worker/runs-list.ts
function projectsByPath(workspaces) {
  const projects = /* @__PURE__ */ new Map();
  for (const { path, projectId } of workspaces) {
    if (!projects.has(path)) projects.set(path, projectId ?? null);
    else if (projects.get(path) !== projectId) projects.set(path, null);
  }
  return projects;
}
var SCOPES = ["live", "archived", "all"];
var STATUSES = ["active", "closed"];
var OUTCOMES = ["done", "partial", "failed", "cancelled", "unknown"];
var DEFAULT_LIMIT = 50;
var MAX_LIMIT = 200;
function runEntry(run, lead) {
  const counts = runCounts(run);
  return {
    id: run.id,
    archived: false,
    mode: run.mode,
    title: run.title,
    status: run.status,
    outcome: run.outcome,
    outcomeBy: run.outcomeBy,
    endReason: run.endReason,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    endedAt: run.endedAt,
    leadAgentId: run.leadAgentId,
    team: lead ? teamTitle(lead.team, lead.source.kind === "file" ? lead.source.file : void 0) : null,
    projectId: lead?.projectId ?? null,
    projectPath: lead?.path ?? null,
    projectName: lead?.projectName ?? null,
    tasks: counts.tasks,
    members: counts.members
  };
}
function archivedEntry(row, lead, projectId = null) {
  return {
    id: row.id,
    archived: true,
    mode: row.mode,
    title: row.title,
    status: "closed",
    outcome: row.outcome,
    outcomeBy: row.outcomeBy,
    endReason: row.endReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    endedAt: row.endedAt,
    leadAgentId: row.leadAgentId,
    team: row.team,
    projectId: lead ? lead.projectId : projectId,
    projectPath: row.projectPath,
    projectName: row.projectName,
    tasks: row.tasks,
    members: row.members
  };
}
function encodeCursor(entry) {
  return Buffer.from(JSON.stringify({ createdAt: entry.createdAt, id: entry.id })).toString("base64url");
}
function decodeCursor(text2) {
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(text2, "base64url").toString("utf8"));
  } catch {
    throw new Error("This cursor is not valid: start from the first page.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("This cursor is not valid: start from the first page.");
  const { createdAt, id } = parsed;
  if (typeof createdAt !== "string" || !createdAt || typeof id !== "string" || !id) throw new Error("This cursor is not valid: start from the first page.");
  return { createdAt, id };
}
function listRuns(liveRuns, archivedRows, leads, query = {}, workspaces = []) {
  const scope = readScope(query.scope);
  const status = readStatus(query.status);
  const outcomes = readOutcomes(query.outcome);
  const leadText = readText(query.lead, "lead");
  const projectPath = readText(query.projectPath, "projectPath");
  const projectId = readText(query.projectId, "projectId");
  const limit = readLimit(query.limit);
  const cursor = query.cursor === void 0 ? null : decodeCursor(readText(query.cursor, "cursor"));
  const leadId = resolveLead(leadText, liveRuns, archivedRows, leads);
  const leadMap = new Map(leads.map((lead) => [lead.terminalId, lead]));
  const entries = [];
  if (scope === "live" || scope === "all") {
    for (const run of liveRuns) {
      const lead = leadMap.get(run.leadAgentId);
      if (!projectId || lead?.projectId === projectId) entries.push(runEntry(run, lead));
    }
  }
  if (scope === "archived" || scope === "all") {
    const liveIds = new Set(liveRuns.map((run) => run.id));
    const pathProjects = projectsByPath(workspaces);
    for (const row of archivedRows) {
      if (liveIds.has(row.id)) continue;
      const lead = leadMap.get(row.leadAgentId);
      const entry = archivedEntry(row, lead, row.projectPath ? pathProjects.get(row.projectPath) ?? null : null);
      if (!projectId || entry.projectId === projectId) entries.push(entry);
    }
  }
  const matching = entries.filter((entry) => {
    if (status && entry.status !== status) return false;
    if (outcomes && outcomes.length > 0) {
      if (entry.status !== "closed") return false;
      if (!outcomes.includes(entry.outcome ?? "unknown")) return false;
    }
    if (leadId && entry.leadAgentId !== leadId) return false;
    if (projectPath && entry.projectPath !== projectPath) return false;
    return true;
  });
  matching.sort((a, b) => a.createdAt === b.createdAt ? a.id < b.id ? 1 : a.id > b.id ? -1 : 0 : a.createdAt < b.createdAt ? 1 : -1);
  const total = matching.length;
  const after = cursor ? matching.filter((entry) => entry.createdAt < cursor.createdAt || entry.createdAt === cursor.createdAt && entry.id < cursor.id) : matching;
  const page = after.slice(0, limit);
  const nextCursor = page.length > 0 && after.length > page.length ? encodeCursor(page[page.length - 1]) : null;
  return { entries: page, total, nextCursor };
}
function readScope(value) {
  if (value === void 0) return "live";
  if (typeof value !== "string") throw new Error("scope must be text.");
  if (!SCOPES.includes(value)) throw new Error(`Unknown scope "${value}": use live, archived or all.`);
  return value;
}
function readStatus(value) {
  if (value === void 0) return void 0;
  if (typeof value !== "string") throw new Error("status must be text.");
  if (!STATUSES.includes(value)) throw new Error(`Unknown status "${value}": use active or closed.`);
  return value;
}
function readOutcomes(value) {
  if (value === void 0) return void 0;
  if (!Array.isArray(value)) throw new Error("outcome must be a list.");
  const outcomes = [];
  for (const item of value) {
    if (typeof item !== "string") throw new Error("outcome must be text.");
    if (!OUTCOMES.includes(item)) throw new Error(`Unknown outcome "${item}": use done, partial, failed, cancelled or unknown.`);
    outcomes.push(item);
  }
  return outcomes;
}
function readText(value, field) {
  if (value === void 0) return "";
  if (typeof value !== "string") throw new Error(`${field} must be text.`);
  return value;
}
function readLimit(value) {
  if (value === void 0) return DEFAULT_LIMIT;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_LIMIT) throw new Error("limit must be a whole number from 1 to 200.");
  return value;
}
function resolveLead(text2, liveRuns, archivedRows, leads) {
  if (!text2) return null;
  const ids = /* @__PURE__ */ new Set();
  for (const lead of leads) ids.add(lead.terminalId);
  for (const run of liveRuns) ids.add(run.leadAgentId);
  for (const row of archivedRows) ids.add(row.leadAgentId);
  if (ids.has(text2)) return text2;
  const matches = [...ids].filter((id) => id.startsWith(text2)).sort();
  if (matches.length === 0) throw new Error(`No lead matches "${text2}".`);
  if (matches.length > 1) {
    const shown2 = matches.slice(0, 5).join(", ");
    const more = matches.length > 5 ? ` and ${matches.length - 5} more` : "";
    throw new Error(`"${text2}" matches ${matches.length} leads: ${shown2}${more}.`);
  }
  return matches[0];
}

// src/worker/model-choices.ts
var CLI_LISTS = /* @__PURE__ */ new Set(["pi", "omp"]);
async function modelChoices(agent, wait, sources) {
  const name2 = agent.trim();
  const fromOrca = name2 ? await sources.orca(name2, wait).catch(() => null) : null;
  if (fromOrca?.models.length) return { source: "orca", models: fromOrca.models, listing: fromOrca.listing };
  const listing = fromOrca?.listing ?? false;
  if (CLI_LISTS.has(name2)) {
    const ids = await sources.cli(name2).catch(() => []);
    if (ids.length) return { source: "cli", models: ids.map((id) => ({ id, label: id, isDefault: false, efforts: null })), listing };
  }
  return { source: "builtin", models: (MODEL_SUGGESTIONS[name2] ?? []).map((id) => ({ id, label: id, isDefault: false, efforts: null })), listing };
}

// src/worker/orca-models.ts
var AGENT_ID = /^[a-z0-9][a-z0-9._-]{0,63}$/;
function modelListOf(answer) {
  if (!answer || typeof answer !== "object") return null;
  const raw = answer;
  const listing = raw.listingInProgress === true;
  if (!Array.isArray(raw.models)) return { models: [], listing };
  const seen = /* @__PURE__ */ new Set();
  const models = [];
  for (const row of raw.models) {
    const id = typeof row?.id === "string" ? row.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const label = typeof row.label === "string" && row.label.trim() ? row.label.trim() : id;
    const efforts = row.effortsKnown === false || !Array.isArray(row.efforts) ? null : row.efforts.flatMap((effort) => typeof effort?.value === "string" && effort.value ? [effort.value] : []);
    const defaultEffort = typeof row.defaultEffort === "string" && row.defaultEffort ? row.defaultEffort : void 0;
    models.push({ id, label, isDefault: row.isDefault === true, efforts, ...defaultEffort ? { defaultEffort } : {} });
  }
  return { models, listing };
}
function noModelCommand(error2) {
  const code = String(error2?.code ?? "");
  const message = error2 instanceof Error ? error2.message : String(error2);
  return /unknown command|unknown option|incompatible_runtime|method_not_found/i.test(`${code} ${message}`);
}
var OrcaModels = class {
  constructor(run, now2 = Date.now) {
    this.run = run;
    this.now = now2;
  }
  lists = /* @__PURE__ */ new Map();
  /** Set once the CLI says it has no `agent models` command: no reason to keep asking an older Orca. */
  missing = false;
  async list(agent, wait = false) {
    const name2 = agent.trim();
    if (!AGENT_ID.test(name2) || this.missing) return null;
    const kept = this.lists.get(name2);
    if (kept && kept.list.models.length && !kept.list.listing && this.now() - kept.at < 6e4) return kept.list;
    let list = null;
    try {
      list = modelListOf(await this.run(["agent", "models", "--agent", name2], wait ? 9e4 : 6e4));
    } catch (error2) {
      if (noModelCommand(error2)) this.missing = true;
      list = null;
    }
    if (list) this.lists.set(name2, { at: this.now(), list });
    return list;
  }
};

// src/worker/api.ts
function runView(run, memberOf2 = () => void 0) {
  return {
    id: run.id,
    itemId: run.itemId ?? null,
    mode: run.mode,
    title: run.title,
    status: run.status,
    round: run.round,
    rounds: run.rounds,
    planApproval: run.planApproval,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    endedAt: run.endedAt,
    endReason: run.endReason,
    outcome: run.outcome,
    outcomeBy: run.outcomeBy,
    derivedOutcome: run.derivedOutcome,
    supersededBy: run.supersededBy ?? null,
    outcomeNote: run.outcomeNote,
    brief: run.brief ? { title: run.brief.title, goal: run.brief.goal, acceptance: run.brief.acceptance } : null,
    members: run.members.map((member) => {
      const record = memberOf2(member.agentId);
      return { role: member.role, agentId: member.agentId, title: member.title, state: member.state, task: excerpt(member.task, 280), retired: member.retired, agent: record?.agent ?? null, model: record?.model ?? null };
    }),
    tasks: run.tasks.map((task) => ({ id: task.id, title: excerpt(task.title, 160), role: task.role, state: task.state, ownerTitle: task.ownerTitle, waitingOn: task.state === "todo" ? task.deps.filter((dep) => taskOf(run, dep)?.state !== "done") : [], plan: task.plan?.status ?? null, sentBack: task.feedback !== "" && task.state !== "done" })),
    posts: run.posts.slice(-40).map((post) => ({ seq: post.seq, round: post.round, author: post.author, kind: post.kind, text: excerpt(post.text, 600), to: post.to, at: post.at })),
    postCount: run.posts.length,
    claims: run.claims.map((claim2) => ({ role: claim2.role, path: claim2.path || "." })),
    events: run.events.slice(-60),
    batches: run.batches.map((batch) => ({ round: batch.round, title: excerpt(batch.title, 120), packets: batch.taskIds.length, warnings: batch.warnings.length, followUp: batch.followUp, summarized: batch.summaryAt !== null }))
  };
}
function detailView(run, deps, archived) {
  return {
    id: run.id,
    itemId: run.itemId ?? null,
    archived,
    leadAgentId: run.leadAgentId,
    mode: run.mode,
    title: run.title,
    reason: run.reason,
    status: run.status,
    round: run.round,
    rounds: run.rounds,
    planApproval: run.planApproval,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    endedAt: run.endedAt,
    endReason: run.endReason,
    outcome: run.outcome,
    outcomeBy: run.outcomeBy,
    derivedOutcome: run.derivedOutcome,
    supersededBy: run.supersededBy ?? null,
    outcomeNote: run.outcomeNote,
    brief: run.brief,
    plan: run.plan ?? null,
    signals: run.signals ?? null,
    leadReadSeq: run.leadReadSeq,
    members: run.members.map((member) => {
      const record = deps.store.member(member.agentId);
      return { role: member.role, agentId: member.agentId, title: member.title, state: member.state, task: excerpt(member.task, 6e3), result: member.result, collected: member.collected, readSeq: member.readSeq, inboxSeq: member.inboxSeq, retired: member.retired, dispatchedAt: member.dispatchedAt, agent: record?.agent ?? null, model: record?.model ?? null, live: deps.adapter.stateOf(member.agentId) };
    }),
    tasks: run.tasks.map((task) => ({ id: task.id, title: task.title, detail: task.detail, role: task.role, deps: task.deps, waitingOn: task.state === "todo" ? task.deps.filter((dep) => taskOf(run, dep)?.state !== "done") : [], files: task.files, state: task.state, owner: task.owner, ownerTitle: task.ownerTitle, result: task.result, plan: task.plan ? { text: task.plan.text, status: task.plan.status, feedback: task.plan.feedback, delivered: task.plan.delivered } : null, feedback: task.feedback, createdBy: task.createdBy, updatedAt: task.updatedAt })),
    posts: run.posts.slice(-300).map((post) => ({ ...post, text: excerpt(post.text, 6e3) })),
    claims: run.claims.map((claim2) => ({ ...claim2, path: claim2.path || "." })),
    events: run.events,
    batches: run.batches.map((batch) => ({ ...batch }))
  };
}
function pendingView(lead) {
  const pending = lead.brief;
  if (!pending) return null;
  return {
    brief: pending.brief,
    roles: pending.roles,
    rounds: pending.rounds,
    planApproval: pending.planApproval,
    tasks: (pending.tasks ?? []).map((task) => ({ title: task.title, detail: task.detail ?? "", role: task.role ?? null, after: (task.after ?? []).map(String), files: task.files ?? [] })),
    at: pending.at,
    confirmed: pending.confirmedBy === "panel"
  };
}
var sourceText = (lead) => lead.source.kind === "file" ? lead.source.file : lead.source.kind === "preset" ? "preset" : "inline";
function workspaceProjectId(workspaceId) {
  const at = workspaceId?.indexOf("::") ?? -1;
  return workspaceId && at > 0 ? workspaceId.slice(0, at) : null;
}
async function leadView(deps, lead) {
  const { team, source } = await teamOfLead(deps.adapter.orca, lead);
  const run = deps.store.leadRun(lead.terminalId, false);
  const state = lead.endedAt ? "ended" : deps.live(lead.terminalId) ?? "unknown";
  const name2 = baseName(lead.path);
  return {
    terminalId: lead.terminalId,
    workspaceId: lead.workspaceId,
    projectId: lead.projectId,
    workspaceName: name2,
    path: lead.path,
    teamTitle: teamTitle(team, source),
    source: sourceText(lead),
    team,
    configured: team.mode,
    override: lead.mode,
    locked: lead.locked,
    effective: effectiveMode(team.mode, lead.mode, lead.locked),
    state,
    createdAt: lead.createdAt,
    ended: lead.endedAt !== null,
    roles: lead.roles.map((role) => ({ name: role.name, candidate: role.candidate, agent: role.agent, model: role.model })),
    members: deps.store.members().filter((member) => member.leadTerminalId === lead.terminalId).map((member) => ({ terminalId: member.terminalId, role: member.role, title: member.title, agent: member.agent, model: member.model, state: deps.live(member.terminalId) ?? (lead.endedAt ? "ended" : "unknown") })),
    pendingBrief: pendingView(lead),
    run: run ? runView(run, (agentId) => deps.store.member(agentId)) : null,
    runCount: deps.store.allRuns().filter((entry) => entry.leadAgentId === lead.terminalId).length
  };
}
async function runReportFile(root, runId) {
  const relative3 = `${PROJECT_DIR}/runs/${runId}.team-run.json`;
  await mkdir2(join9(root, PROJECT_DIR, "runs"), { recursive: true });
  const ignore = join9(root, PROJECT_DIR, ".gitignore");
  await writeFile2(ignore, "# Conductor plugin: run report links are local; team files are shared.\nruns/\n", { flag: "wx" }).catch(() => void 0);
  const contents = JSON.stringify({ agentTeamRun: runId, note: "Opens the Conductor run report. The run itself is kept by the plugin." }, null, 2) + "\n";
  await writeFile2(join9(root, relative3), contents, { flag: "wx" }).catch((error2) => {
    if (error2.code !== "EEXIST") throw error2;
  });
  return relative3;
}
function validateLimit(limit) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("limit must be an integer from 1 to 200.");
}
function itemProgress(item) {
  const runs = /* @__PURE__ */ new Set();
  for (const visit of item.visits) if (visit.runId !== null) runs.add(visit.runId);
  return { currentStage: currentVisit(item)?.stage ?? null, runCount: runs.size };
}
function createApi(deps) {
  function resolveProjects(leads, workspaces) {
    const byId = new Map(workspaces.map((workspace) => [workspace.id, workspace.projectId]));
    const byPath = projectsByPath(workspaces);
    return leads.map((lead) => lead.projectId != null ? lead : {
      ...lead,
      projectId: workspaceProjectId(lead.workspaceId) ?? (lead.workspaceId ? byId.get(lead.workspaceId) : null) ?? byPath.get(lead.path) ?? null
    });
  }
  const { adapter, store: store2, workItems, eventLog } = deps;
  const orca2 = adapter.orca;
  const orcaModels = deps.models ?? new OrcaModels((args, timeoutMs) => adapter.runCli(args, timeoutMs));
  async function projects() {
    const [list, workspaces] = await Promise.all([
      orca2.host.call("project.list", {}).then((result) => result.projects).catch(() => []),
      adapter.listWorkspaces().catch(() => [])
    ]);
    const views = [];
    for (const project of list.filter((entry) => !entry.hidden && entry.hostId === "local")) {
      const root = workspaces.find((workspace) => workspace.projectId === project.id && workspace.path === project.path)?.path ?? project.path;
      const files = await teamFiles(root);
      views.push({ id: project.id, name: project.name, path: project.path, kind: project.kind, hostId: project.hostId, teams: files.map((file) => ({ file: file.file, title: file.title, errors: file.errors, mode: file.team?.mode ?? null })) });
    }
    return views;
  }
  const refreshedAt = /* @__PURE__ */ new Map();
  async function refreshStates(workspaces) {
    const wanted = /* @__PURE__ */ new Set();
    for (const lead of store2.leads().filter((entry) => !entry.endedAt)) {
      const row = workspaces.find((entry) => entry.path === lead.path);
      if (row) wanted.add(row.id);
      if (!lead.workspaceId && row) await store2.patchLead(lead.terminalId, { workspaceId: row.id });
    }
    await Promise.all([...wanted].filter((id) => Date.now() - (refreshedAt.get(id) ?? 0) > 1e4).map(async (id) => {
      refreshedAt.set(id, Date.now());
      for (const row of await adapter.listAgents(id)) {
        if (!row.terminalId) continue;
        const was = adapter.agents.get(row.terminalId);
        if (!was || Date.now() - was.at > 1e4) adapter.agents.set(row.terminalId, { ...was ?? {}, ...row, terminalId: row.terminalId, workspaceId: was?.workspaceId ?? id, at: Date.now() });
      }
    }));
  }
  async function probeStates() {
    const terminals = [...store2.leads().filter((lead) => !lead.endedAt).map((lead) => lead.terminalId), ...store2.members().filter((member) => !store2.lead(member.leadTerminalId)?.endedAt).map((member) => member.terminalId)];
    const probed = await Promise.all(terminals.filter((id) => !adapter.stateOf(id)).slice(0, 12).map(async (id) => [id, await adapter.probeState(id)]));
    probeCache = new Map(probed);
  }
  let probeCache = /* @__PURE__ */ new Map();
  const liveState = (terminalId) => adapter.stateOf(terminalId) ?? probeCache.get(terminalId) ?? null;
  async function state() {
    await store2.load();
    const settings = await deps.settings();
    const context = await adapter.focusedWorkspace().catch(() => null);
    const focusedId = context?.workspaceId ?? null;
    const workspaces = await adapter.listWorkspaces().catch(() => []);
    await refreshStates(workspaces).catch(() => void 0);
    await probeStates().catch(() => void 0);
    const focusedRow = focusedId ? workspaces.find((row) => row.id === focusedId || focusedId.endsWith(`::${row.path}`)) : void 0;
    const focusedPath = focusedRow?.path ?? (focusedId?.includes("::") ? focusedId.slice(focusedId.indexOf("::") + 2) : null);
    const projectList = await projects();
    const focusedProject = projectList.find((project) => project.id === focusedRow?.projectId) ?? projectList.find((project) => focusedPath === project.path);
    const agents = focusedId ? await adapter.listAgents(focusedId) : [];
    for (const row of agents) if (row.terminalId && !adapter.agents.has(row.terminalId)) adapter.agents.set(row.terminalId, { ...row, terminalId: row.terminalId, workspaceId: focusedId, at: Date.now() });
    const focusedProjectId = focusedRow?.projectId ?? focusedProject?.id ?? null;
    const resolved = resolveProjects(store2.leads(), workspaces).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const recent = resolved.slice(0, 40);
    const recentIds = new Set(recent.map((lead) => lead.terminalId));
    const focusedLeads = focusedProjectId ? resolved.filter((lead) => lead.projectId === focusedProjectId && !recentIds.has(lead.terminalId)).slice(0, 40) : [];
    const leads = await Promise.all([...recent, ...focusedLeads].map((lead) => leadView({ ...deps, live: liveState }, lead)));
    const inFocus = (lead) => focusedPath ? lead.path === focusedPath : false;
    leads.sort((a, b) => Number(inFocus(b)) - Number(inFocus(a)) || Number(a.ended) - Number(b.ended) || b.createdAt.localeCompare(a.createdAt));
    return {
      focused: context ? {
        workspaceId: focusedId,
        name: context.displayName,
        branch: context.branch,
        path: focusedPath,
        projectId: focusedProjectId,
        projectPath: focusedProject?.path ?? null,
        projectName: focusedProject?.name ?? null,
        projectKind: focusedProject?.kind ?? null,
        agents: agents.filter((row) => row.terminalId).map((row) => ({ terminalId: row.terminalId, title: row.title, agent: row.agent, state: row.state, role: store2.lead(row.terminalId) ? "lead" : store2.member(row.terminalId) ? "member" : null }))
      } : null,
      leads,
      planners: store2.planners().filter((job) => job.root === focusedPath).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 5),
      projects: projectList,
      presets: await readPresets(orca2),
      settings,
      pluginReady: { cli: adapter.cliPath !== null, problems: deps.problems() }
    };
  }
  async function startLead(input) {
    const lead = input.team.lead;
    const wanted = surfaceOf(lead);
    const model = lead.model && lead.agent === "pi" ? await resolveModel(lead.model) : lead.model;
    const prompt = input.prompt;
    let started;
    try {
      started = await adapter.launch({ path: input.path, agent: lead.agent, model, effort: lead.effort, prompt, chatPrompt: input.chatPrompt, focus: true, surface: wanted });
    } catch (error2) {
      if (!(error2 instanceof LaunchRefused) || wanted !== "chat") throw error2;
      started = await adapter.launch({ path: input.path, agent: lead.agent, model, effort: lead.effort, prompt: input.terminalFallbackPrompt ?? prompt, focus: true, surface: "terminal" });
    }
    await noteLaunchAdjustment(lead.agent, started.note);
    return started;
  }
  async function noteLaunchAdjustment(agent, note) {
    if (!note) return;
    const text2 = note === "chat" ? `${agent} takes a model only as a chat; it was started as one.` : note === "effort" ? `${agent} doesn't take that effort at launch; it runs its own default effort.` : `${agent} doesn't take a model at launch; it runs its configured model.`;
    await adapter.notify("Conductor", text2).catch(() => void 0);
  }
  function notInWsl(path) {
    if ((deps.platform ?? process.platform) === "win32" && isWslPath(path)) throw new Error("Agent teams can't run in a WSL workspace yet: its agents can't reach the plugin. Pick a Windows workspace.");
  }
  async function start(input) {
    notInWsl(input.newWorkspace && input.projectPath ? input.projectPath : input.workspacePath ?? input.projectPath);
    const picked = await resolveTeam(input.team);
    const team = picked.team;
    const source = picked.source;
    const override = input.mode && isTeamMode(input.mode) && input.mode !== team.mode ? input.mode : null;
    const launchId = newLaunchId();
    const sourceLabel = source.kind === "file" ? source.file : source.kind === "preset" ? `the preset "${teamTitle(team)}"` : "the team chosen at start";
    const prompt = leadStartPrompt(team, sourceLabel, input.request, input.brief);
    const systemPrompt = orchestratorPrompt(team, sourceLabel);
    const chatMarked = `${chatNote(adapter.teamBin)}

${prompt}`;
    const workspaces = await adapter.listWorkspaces().catch(() => []);
    const projectPath = input.newWorkspace ? input.projectPath : input.workspacePath ?? input.projectPath;
    let projectId = workspaces.find((row) => row.path === projectPath)?.projectId ?? null;
    if (!projectId && input.newWorkspace && input.projectPath) {
      const projects2 = await orca2.host.call("project.list", {}).catch(() => ({ projects: [] }));
      projectId = projects2.projects?.find((project) => project.hostId === "local" && project.path === input.projectPath)?.id ?? null;
    }
    const base = { projectId, projectName: "", source, team, mode: override, locked: null, roles: [], brief: input.brief ?? null };
    const wanted = surfaceOf(team.lead);
    const model = team.lead.model && team.lead.agent === "pi" ? await resolveModel(team.lead.model) : team.lead.model;
    const terminalPrompt = `[conductor:${launchId}]
${prompt}`;
    const marked = wanted === "chat" ? chatMarked : terminalPrompt;
    if (input.newWorkspace && input.projectPath) {
      await store2.addLaunch({ id: launchId, kind: "lead", prompt, systemPrompt, lead: { ...base, workspaceId: null, path: "" }, createdAt: (/* @__PURE__ */ new Date()).toISOString() });
      const made = await adapter.createWorkspace({ projectPath: input.projectPath, name: input.newWorkspace.name, baseBranch: input.newWorkspace.baseBranch, agent: team.lead.agent, model, effort: team.lead.effort, prompt: marked, chatPrompt: chatMarked, surface: wanted }).catch(async (error2) => {
        if (!(error2 instanceof LaunchRefused) || wanted !== "chat") throw error2;
        return adapter.createWorkspace({ projectPath: input.projectPath, name: input.newWorkspace.name, baseBranch: input.newWorkspace.baseBranch, agent: team.lead.agent, model, effort: team.lead.effort, prompt: `[conductor:${launchId}]
${prompt}`, chatPrompt: chatMarked, surface: "terminal" });
      });
      await noteLaunchAdjustment(team.lead.agent, made.note);
      await store2.updateIndex((index) => {
        const lead = index.leads[made.terminalId];
        index.leads[made.terminalId] = { ...lead ?? { ...base, terminalId: made.terminalId, agentSessionId: null, createdAt: (/* @__PURE__ */ new Date()).toISOString(), endedAt: null }, workspaceId: lead?.workspaceId ?? made.workspaceId, path: made.path, projectId: lead?.projectId ?? projectId, projectName: baseName(input.projectPath) };
      });
      return { terminalId: made.terminalId, workspaceId: made.workspaceId, path: made.path };
    }
    const path = input.workspacePath ?? input.projectPath;
    if (!path) throw new Error("Pick a workspace or a project.");
    await store2.addLaunch({ id: launchId, kind: "lead", prompt, systemPrompt, lead: { ...base, workspaceId: null, path }, createdAt: (/* @__PURE__ */ new Date()).toISOString() });
    const { terminalId } = await startLead({ path, team, prompt: marked, chatPrompt: chatMarked, ...input.brief ? { terminalFallbackPrompt: terminalPrompt } : {} });
    await store2.updateIndex((index) => {
      const lead = index.leads[terminalId];
      index.leads[terminalId] = { ...lead ?? { ...base, terminalId, workspaceId: null, agentSessionId: null, createdAt: (/* @__PURE__ */ new Date()).toISOString(), endedAt: null }, path, projectId: lead?.projectId ?? projectId, projectName: baseName(path) };
    });
    return { terminalId, workspaceId: store2.lead(terminalId)?.workspaceId ?? null, path };
  }
  async function adopt(input) {
    notInWsl(input.path);
    const picked = await resolveTeam(input.team);
    const team = picked.team;
    const override = input.mode && input.mode !== team.mode ? input.mode : null;
    const workspaces = await adapter.listWorkspaces().catch(() => []);
    const workspace = input.workspaceId ? workspaces.find((row) => row.id === input.workspaceId) : workspaces.find((row) => row.path === input.path);
    await store2.setLead({ terminalId: input.terminalId, workspaceId: input.workspaceId, path: input.path, projectId: workspace?.projectId ?? null, projectName: baseName(input.path), source: picked.source, team, mode: override, locked: null, roles: [], brief: null, agentSessionId: null, createdAt: (/* @__PURE__ */ new Date()).toISOString(), endedAt: null });
    const label = picked.source.kind === "file" ? picked.source.file : `the team "${teamTitle(team)}"`;
    const sent = await adapter.sendIfIdle(input.terminalId, leadStartPrompt(team, label, ""));
    if (!sent) await adapter.send(input.terminalId, leadStartPrompt(team, label, ""));
    return { ok: true };
  }
  async function resolveTeam(choice) {
    if (choice.kind === "file") {
      const found = (await teamFiles(choice.root)).find((entry) => entry.file === choice.file);
      if (!found?.team) throw new Error(`The team file ${choice.file} could not be read.`);
      return { team: found.team, source: { kind: "file", file: choice.file } };
    }
    if (choice.kind === "preset") {
      const preset = (await readPresets(orca2)).find((entry) => entry.id === choice.presetId);
      if (!preset) throw new Error("The preset was not found.");
      return { team: { ...preset.team, preset: { id: preset.id, name: teamTitle(preset.team) } }, source: { kind: "preset", presetId: preset.id } };
    }
    const checked = checkTeam(choice.team);
    if (!checked.ok) throw new Error(checked.errors.join("\n"));
    return { team: checked.team, source: { kind: "inline" } };
  }
  async function setMode(input) {
    const lead = store2.lead(input.terminalId);
    if (!lead) return { ok: false, error: "That session is gone." };
    if (lead.locked) return { ok: false, error: `This session is locked to ${lead.locked} mode.` };
    const { team } = await teamOfLead(orca2, lead);
    const next = input.mode === team.mode ? null : input.mode;
    await store2.setSessionMode(input.terminalId, next);
    const notified = await adapter.sendIfIdle(input.terminalId, modeChangedPrompt(next, team.mode));
    return { ok: true, notified };
  }
  async function confirmBrief(input) {
    const lead = store2.lead(input.terminalId);
    if (!lead?.brief) return { ok: false, notified: false };
    await store2.setPendingBrief(input.terminalId, { ...lead.brief, confirmedBy: "panel" });
    const text2 = `${PLUGIN_MESSAGE_PREFIX} The user confirmed the brief and task plan in the Conductor panel. Run agent-team kickoff now, with userConfirmation "confirmed in panel".`;
    const notified = await adapter.send(input.terminalId, text2);
    return { ok: true, notified };
  }
  async function openReport(input) {
    const run = store2.get(input.runId) ?? await store2.readArchived(input.runId);
    const lead = run ? store2.lead(run.leadAgentId) : void 0;
    if (!run || !lead) return { ok: false, error: "The run was not found." };
    const workspaces = await adapter.listWorkspaces().catch(() => []);
    let root = lead.path;
    let ids;
    if (existsSync4(lead.path)) {
      ids = [...new Set([workspaces.find((row) => row.path === lead.path)?.id, lead.workspaceId].filter((id) => !!id))];
    } else {
      const fallback = await reportFallback(lead, workspaces);
      if (!fallback) return { ok: false, error: "This run's workspace no longer exists." };
      root = fallback.path;
      ids = [fallback.id];
    }
    const file = await runReportFile(root, run.id);
    for (const workspaceId of ids) {
      try {
        await adapter.openFile(workspaceId, file);
        return { ok: true };
      } catch {
      }
    }
    return { ok: false, error: "Orca could not open the run report." };
  }
  async function reportFallback(lead, workspaces) {
    const projectId = lead.projectId ?? workspaceProjectId(lead.workspaceId);
    const sameProject = (row2) => projectId ? row2.projectId === projectId : !!lead.projectName && row2.project === lead.projectName;
    const live = (workspaces ?? []).filter((row2) => row2.path !== lead.path && existsSync4(row2.path) && sameProject(row2));
    const main = live.find((row2) => row2.isMainWorktree === true) ?? live.find((row2) => row2.kind === "folder") ?? live.find((row2) => row2.branch === "main" || row2.branch === "master");
    if (main) return { id: main.id, path: main.path };
    const focused = await adapter.focusedWorkspace().catch(() => null);
    const row = focused?.workspaceId ? live.find((entry) => entry.id === focused.workspaceId) : void 0;
    return row ? { id: row.id, path: row.path } : null;
  }
  async function openFileAt(root, file) {
    const workspaces = await adapter.listWorkspaces().catch(() => []);
    const row = workspaces.find((entry) => entry.path === root);
    if (!row) return { ok: false, error: "That checkout is not a workspace in Orca." };
    try {
      await adapter.openFile(row.id, file);
      return { ok: true };
    } catch (error2) {
      return { ok: false, error: error2 instanceof Error ? error2.message : String(error2) };
    }
  }
  return {
    state,
    panelScope: async ({ allProjects } = {}) => {
      if (allProjects === void 0) return await orca2.storage.get("panel.allProjects") === true;
      if (typeof allProjects !== "boolean") throw new Error("allProjects must be a boolean.");
      await orca2.storage.set("panel.allProjects", allProjects);
      return allProjects;
    },
    openTeamFile: async ({ root, file }) => openFileAt(root, file),
    /** Starts a planner agent that reads the project and writes a team file, opened in the team editor when done. */
    planTeam: async ({ root, goal, name: name2, agent, model }) => {
      notInWsl(root);
      let file = `${TEAMS_DIR}/${teamFileName(name2 || "team")}`;
      for (let index = 2; existsSync4(join9(root, file)); index += 1) file = `${TEAMS_DIR}/${teamFileName(`${name2 || "team"}-${index}`)}`;
      const launchId = newLaunchId();
      const prompt = plannerPrompt(goal, file, await adapter.installedAgents() ?? KNOWN_AGENTS);
      await store2.addLaunch({ id: launchId, kind: "planner", prompt, systemPrompt: "", planner: { root, file, goal }, createdAt: (/* @__PURE__ */ new Date()).toISOString() });
      const { terminalId } = await adapter.launch({ path: root, agent: agent || "claude", model, prompt: `[conductor:${launchId}]
${prompt}`, focus: false });
      if (!store2.planner(terminalId)) await store2.setPlanner({ terminalId, root, file, goal, status: "planning", errors: [], startedAt: (/* @__PURE__ */ new Date()).toISOString(), endedAt: null });
      return { terminalId, file };
    },
    createTeam: async ({ root, name: name2, presetId }) => {
      const preset = presetId ? (await readPresets(orca2)).find((entry) => entry.id === presetId) : void 0;
      const team = preset ? { ...structuredClone(preset.team), name: name2.trim() || teamTitle(preset.team), preset: { id: preset.id, name: teamTitle(preset.team) } } : blankTeam(name2.trim());
      const file = await saveTeamFile(root, team);
      const opened = await openFileAt(root, file);
      return { file, opened: opened.ok, error: opened.error };
    },
    session: async ({ terminalId }) => {
      const lead = store2.lead(terminalId);
      if (!lead) return null;
      const workspaces = lead.projectId == null ? await adapter.listWorkspaces().catch(() => []) : [];
      return leadView({ ...deps, live: liveState }, resolveProjects([lead], workspaces)[0]);
    },
    runDetail: async ({ runId }) => {
      await store2.load();
      const run = store2.get(runId);
      if (run) return detailView(run, deps, false);
      const archived = await store2.readArchived(runId);
      return archived ? detailView(archived, deps, true) : null;
    },
    leadRuns: async ({ terminalId }) => store2.allRuns().filter((run) => run.leadAgentId === terminalId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map((run) => runView(run, (agentId) => store2.member(agentId))),
    archivedRuns: async ({ projectPath } = {}) => store2.archivedRuns(projectPath),
    items: async ({ status, kind, projectPath, limit = 50 } = {}) => {
      validateLimit(limit);
      if (status !== void 0 && !WORK_ITEM_STATUSES.includes(status)) throw new Error("Invalid status.");
      if (kind !== void 0 && !WORK_ITEM_KINDS.includes(kind)) throw new Error("Invalid kind.");
      if (projectPath !== void 0 && typeof projectPath !== "string") throw new Error("projectPath must be a string.");
      const matches = [];
      for (const item of await workItems.all()) {
        if (status !== void 0 && item.status !== status) continue;
        if (kind !== void 0 && item.kind !== kind) continue;
        if (projectPath !== void 0 && item.projectPath !== projectPath) continue;
        const { id, title, projectName, updatedAt } = item;
        matches.push({ id, label: itemLabel(item), title, kind: item.kind, status: item.status, ...itemProgress(item), projectName, updatedAt });
        if (matches.length === limit) break;
      }
      return matches;
    },
    item: async (input) => {
      if (!isWorkItemId(input?.id)) throw new Error("Invalid work item id.");
      const item = await workItems.get(input.id);
      return item ? { ...item, ...itemProgress(item) } : null;
    },
    events: async ({ limit = 50, before, itemId, runId, kind } = {}) => {
      validateLimit(limit);
      if (before !== void 0 && (typeof before !== "string" || !EVENT_ID.test(before))) throw new Error("Invalid before cursor.");
      if (itemId !== void 0 && typeof itemId !== "string") throw new Error("itemId must be a string.");
      if (runId !== void 0 && typeof runId !== "string") throw new Error("runId must be a string.");
      if (kind !== void 0 && (!Array.isArray(kind) || kind.some((entry) => !FACTORY_EVENT_KINDS.includes(entry)))) throw new Error("Invalid kind filter.");
      return eventLog.list({ limit, before, itemId, runId, kind });
    },
    runs: async (query = {}) => {
      await store2.load();
      const leads = store2.leads();
      const workspaces = query.scope === "archived" || query.scope === "all" || leads.some((lead) => lead.projectId == null) ? await adapter.listWorkspaces().catch(() => []) : [];
      return listRuns(store2.allRuns(), store2.archivedRuns(), resolveProjects(leads, workspaces), query, workspaces);
    },
    setMode,
    confirmBrief,
    openReport,
    start,
    adopt,
    focus: async ({ terminalId }) => {
      await adapter.focusTerminal(terminalId);
      return { ok: true };
    },
    endSession: async ({ terminalId }) => {
      await store2.patchLead(terminalId, { endedAt: (/* @__PURE__ */ new Date()).toISOString() });
      return { ok: true };
    },
    nudge: async ({ runId }) => {
      await advance(runId);
      return { ok: true };
    },
    // An agent's models for the team editor: Orca's own list, else its CLI's, else suggestions. `wait`: when Orca has no
    // list yet, have it list them (as its model picker does when opened), which runs the agent's CLI.
    agentModels: async ({ agent, wait }) => modelChoices(agent, wait === true, { orca: (name2, waiting) => orcaModels.list(name2, waiting), cli: (name2) => adapter.agentModels(name2) }),
    /** The agent CLIs this host has, for the editor's suggestions: null when Orca can't list them. */
    installedAgents: async () => adapter.installedAgents(),
    validateTeam: async ({ team }) => {
      const checked = checkTeam(team);
      return checked.ok ? { ok: true, team: checked.team } : { ok: false, errors: checked.errors };
    },
    saveTeam: async ({ root, team, file }) => ({ file: await saveTeamFile(root, team, file) }),
    teamFiles: async ({ root }) => teamFiles(root),
    presets: async () => readPresets(orca2),
    savePreset: async ({ preset }) => {
      const checked = checkTeam(preset.team);
      if (!checked.ok) return { ok: false, errors: checked.errors };
      const list = await readPresets(orca2);
      const id = preset.id ?? list.find((item) => teamTitle(item.team).toLowerCase() === teamTitle(checked.team).toLowerCase())?.id ?? newPresetId();
      const entry = { id, team: checked.team, updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
      await writePresets(orca2, list.some((item) => item.id === id) ? list.map((item) => item.id === id ? entry : item) : [...list, entry]);
      return { ok: true, id };
    },
    /** Saves a preset edited in the team editor: same id, new team; its name must stay unique. */
    updatePreset: async ({ id, team }) => {
      const checked = checkTeam(team);
      if (!checked.ok) return { ok: false, errors: checked.errors };
      const list = await readPresets(orca2);
      const preset = list.find((item) => item.id === id);
      if (!preset) return { ok: false, errors: ["preset: no preset has this id"] };
      const title = teamTitle(checked.team);
      if (list.some((item) => item.id !== id && teamTitle(item.team).toLowerCase() === title.toLowerCase())) {
        return { ok: false, errors: [`name: another preset is also called "${title}"`] };
      }
      const entry = { ...preset, team: { ...checked.team, preset: void 0 }, updatedAt: (/* @__PURE__ */ new Date()).toISOString() };
      await writePresets(orca2, list.map((item) => item.id === id ? entry : item));
      return { ok: true, preset: entry };
    },
    renamePreset: async ({ id, name: name2 }) => {
      const title = name2.trim();
      if (!title) return { ok: false, error: "empty" };
      const list = await readPresets(orca2);
      const preset = list.find((item) => item.id === id);
      if (!preset) return { ok: false, error: "missing" };
      if (list.some((item) => item.id !== id && teamTitle(item.team).toLowerCase() === title.toLowerCase())) return { ok: false, error: "taken" };
      await writePresets(orca2, list.map((item) => item.id === id ? { ...item, team: { ...item.team, name: title }, updatedAt: (/* @__PURE__ */ new Date()).toISOString() } : item));
      return { ok: true };
    },
    deletePreset: async ({ id }) => {
      await writePresets(orca2, (await readPresets(orca2)).filter((item) => item.id !== id));
      return { ok: true };
    }
  };
}

// src/worker/client.ts
import { realpathSync } from "node:fs";
import { resolve } from "node:path";

// src/worker/hooks.ts
import { posix as posix3, win32 as win323 } from "node:path";
function shellTokens(command) {
  const words = [];
  let current = "";
  let start = -1;
  let quote = null;
  const end = (at) => {
    if (start >= 0) words.push({ value: current, source: command.slice(start, at) });
    current = "";
    start = -1;
  };
  for (let index = 0; index < command.length; index += 1) {
    const char = command[index];
    if (quote === "'") {
      if (char === "'") quote = null;
      else current += char;
    } else if (quote === '"') {
      if (char === '"') quote = null;
      else if (char === "\\" && index + 1 < command.length && '"\\$`\n'.includes(command[index + 1])) current += command[++index];
      else current += char;
    } else if (/\s/.test(char)) {
      end(index);
    } else {
      if (start < 0) start = index;
      if (char === "'" || char === '"') quote = char;
      else if (char === "\\" && index + 1 < command.length) current += command[++index];
      else current += char;
    }
  }
  end(command.length);
  return words;
}
function shellQuote(word) {
  return `'${word.replace(/'/g, `'\\''`)}'`;
}
var LAUNCH_MARKER = /^\[conductor:(L[0-9A-F]{8})\]\n?/;
var TEAM_DIRECTIVE = /^@team(?:[ \t]+([^\n]*))?(?:\n|$)/i;
function parseDirective(prompt) {
  const match = prompt.match(TEAM_DIRECTIVE);
  if (!match) return null;
  const words = (match[1] ?? "").trim().split(/\s+/).filter(Boolean);
  const mode = words.length && isTeamMode(words.at(-1).toLowerCase()) ? words.pop().toLowerCase() : null;
  return { name: words.join(" "), mode, request: prompt.slice(match[0].length).trim() };
}
function workspaceParts(workspaceId) {
  if (!workspaceId) return { projectId: null, path: null };
  const at = workspaceId.indexOf("::");
  return at < 0 ? { projectId: null, path: null } : { projectId: workspaceId.slice(0, at), path: workspaceId.slice(at + 2) };
}
async function nativeLead(deps, input) {
  const settings = await deps.settings();
  const found = await resolveNamedTeam(deps.orca, input.path, input.directive.name, settings.defaultTeam);
  let team;
  let source;
  let note = "";
  if (found) {
    team = found.team;
    source = found.source;
  } else {
    team = { ...blankTeam(input.directive.name || "ad hoc"), lead: { agent: input.agent, model: void 0, effort: void 0 }, candidates: [{ name: input.agent, agent: input.agent, model: void 0, effort: void 0, notes: "" }] };
    source = { kind: "inline" };
    note = input.directive.name ? `No team or preset named "${input.directive.name}" was found; the lead works with one candidate, ${input.agent}.` : "No team was chosen (this project has no single team file and no default team); the lead works with one candidate.";
  }
  const override = input.directive.mode && input.directive.mode !== team.mode ? input.directive.mode : null;
  const parts = workspaceParts(input.workspaceId);
  const session = {
    terminalId: input.terminalId,
    workspaceId: input.workspaceId,
    path: input.path,
    projectId: parts.projectId,
    projectName: baseName(input.path),
    source,
    team,
    mode: override,
    locked: null,
    roles: [],
    brief: null,
    agentSessionId: null,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    endedAt: null
  };
  return { session, note };
}
function withBinOnPath(env, bin, os) {
  if (os !== "win32") return { ...env, PATH: `${bin}:${env.PATH ?? process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"}` };
  const keys = Object.keys(env).filter((key3) => key3.toUpperCase() === "PATH");
  const key2 = keys[0] ?? "PATH";
  const rest = Object.fromEntries(Object.entries(env).filter(([name2]) => name2.toUpperCase() !== "PATH"));
  return { ...rest, [key2]: `${bin};${env[key2] ?? process.env.PATH ?? ""}` };
}
var warnedNoFullAccess = /* @__PURE__ */ new Set();
var sourceText2 = (session) => session.source.kind === "file" ? session.source.file : session.source.kind === "preset" ? `the preset "${teamTitle(session.team)}"` : "the team chosen at start";
async function onAgentLaunch(deps, event) {
  const os = deps.platform ?? process.platform;
  if (os === "win32" && isWslPath(workspaceParts(event.workspaceId).path)) return event;
  const bin = (os === "win32" ? win323 : posix3).join(deps.pluginRoot, "bin");
  const env = { ...withBinOnPath(event.env, bin, os), [ENV.socket]: deps.socket, [ENV.bin]: bin, [ENV.node]: deps.nodeBin };
  let tokens;
  try {
    tokens = shellTokens(event.command);
  } catch {
    return { ...event, env };
  }
  const words = tokens.map((token) => token.value);
  const promptIndex = words.findIndex((word2, index) => index > 0 && (LAUNCH_MARKER.test(word2) || TEAM_DIRECTIVE.test(word2)));
  if (promptIndex < 0 || !event.terminalId) return { ...event, env };
  const word = words[promptIndex];
  let prompt = word;
  let systemPrompt = "";
  const marker = word.match(LAUNCH_MARKER);
  let cliArgs = [];
  let member = false;
  if (marker) {
    const launch = deps.store.takeLaunch(marker[1]);
    prompt = word.replace(LAUNCH_MARKER, "");
    cliArgs = cliModelArgs(event.agent, launch?.model, launch?.effort) ?? [];
    member = launch?.kind === "member";
    if (launch) {
      systemPrompt = launch.systemPrompt;
      if (launch.kind === "member" && launch.member) await deps.store.setMember({ terminalId: event.terminalId, ...launch.member, createdAt: (/* @__PURE__ */ new Date()).toISOString() });
      if (launch.kind === "lead" && launch.lead) await deps.store.setLead({ terminalId: event.terminalId, ...launch.lead, agentSessionId: null, createdAt: (/* @__PURE__ */ new Date()).toISOString(), endedAt: null });
      if (launch.kind === "planner" && launch.planner) await deps.store.setPlanner({ terminalId: event.terminalId, ...launch.planner, status: "planning", errors: [], startedAt: (/* @__PURE__ */ new Date()).toISOString(), endedAt: null });
    }
  } else {
    const settings = await deps.settings();
    const directive = settings.directive ? parseDirective(word) : null;
    const parts = workspaceParts(event.workspaceId);
    if (directive && parts.path) {
      const made = await nativeLead(deps, { terminalId: event.terminalId, workspaceId: event.workspaceId, path: parts.path, agent: event.agent, directive });
      if (made) {
        await deps.store.setLead(made.session);
        prompt = leadStartPrompt(made.session.team, sourceText2(made.session), directive.request) + (made.note ? `

${PLUGIN_MESSAGE_PREFIX} ${made.note}` : "");
        systemPrompt = orchestratorPrompt(made.session.team, sourceText2(made.session));
      }
    }
  }
  const dashes = words.indexOf("--", 1);
  const optionsEnd = dashes > 0 && dashes < promptIndex ? dashes : promptIndex;
  const added = (...values) => values.map((value) => ({ value }));
  let next = [...tokens];
  next[promptIndex] = { value: prompt };
  next.splice(optionsEnd, 0, ...added(...cliArgs));
  let at = optionsEnd + cliArgs.length;
  if (systemPrompt && event.agent === "claude" && !next.some((token) => token.value === "--append-system-prompt")) {
    next.splice(optionsEnd, 0, ...added("--append-system-prompt", systemPrompt));
    at += 2;
  }
  if (member) {
    if (!FULL_ACCESS_ARGS[event.agent] && !warnedNoFullAccess.has(event.agent)) {
      warnedNoFullAccess.add(event.agent);
      deps.orca.log(`${PLUGIN_MESSAGE_PREFIX} ${event.agent} has no known full-access flag: its members may wait on a permission prompt.`);
    }
    next = withFullAccess(event.agent, next, at, { text: (token) => token.value, make: (value) => ({ value }) }).words;
  }
  return { ...event, env, command: next.map((token, index) => token.source ?? (index === 0 && /^[A-Za-z0-9._/-]+$/.test(token.value) ? token.value : shellQuote(token.value))).join(" ") };
}
async function onAgentPrompt(deps, event, lookup) {
  if (deps.store.lead(event.terminalId) || deps.store.member(event.terminalId)) return null;
  const settings = await deps.settings();
  const directive = settings.directive ? parseDirective(event.prompt) : null;
  if (!directive) return null;
  const place = await lookup(event.terminalId);
  if (!place || (deps.platform ?? process.platform) === "win32" && isWslPath(place.path)) return null;
  const made = await nativeLead(deps, { terminalId: event.terminalId, workspaceId: place.workspaceId, path: place.path, agent: event.agent ?? "claude", directive });
  if (!made) return null;
  await deps.store.setLead(made.session);
  return { ...event, prompt: leadStartPrompt(made.session.team, sourceText2(made.session), directive.request) + (made.note ? `

${PLUGIN_MESSAGE_PREFIX} ${made.note}` : "") };
}

// src/worker/client.ts
var CLIENT_BIN = "orca-conductor";
var VALUED = /* @__PURE__ */ new Set(["team", "preset", "mode", "language", "worktree", "plan", "phase", "entry", "timeout", "scope", "status", "outcome", "lead", "project", "limit", "cursor"]);
var FACTORY_FLAGS = /* @__PURE__ */ new Set(["status", "kind", "project", "limit", "item", "run", "before"]);
function parseArgs(input, extra) {
  const raw = input;
  const list = Array.isArray(raw?.args) ? raw.args.filter((item) => typeof item === "string") : typeof raw?.text === "string" ? [raw.text] : [];
  const words = [];
  const flags = {};
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index];
    if (item === "--") {
      words.push(...list.slice(index + 1));
      break;
    }
    const match = item.match(/^--([a-z][a-z-]*)(?:=(.*))?$/);
    if (!match) {
      words.push(item);
      continue;
    }
    const [, name2, value] = match;
    const next = list[index + 1];
    if (value !== void 0) flags[name2] = value;
    else if (next !== void 0 && !next.startsWith("--") && (VALUED.has(name2) || extra?.has(name2) || name2 === "wait" && /^\d+$/.test(next))) flags[name2] = list[++index];
    else flags[name2] = true;
  }
  return { words, flags };
}
var text = (value) => typeof value === "string" && value.trim() ? value.trim() : void 0;
var isBlankFlag = (value) => value === true || typeof value === "string" && value.trim() === "";
var ok2 = (lines, data) => ({ isError: false, text: lines.filter((line) => typeof line === "string").join("\n"), data });
var fail2 = (message) => ({ isError: true, text: message, data: { error: message } });
var CLIENT_HELP = `${CLIENT_BIN}: run tasks with a Conductor agent team in Orca, from any shell.

  ${CLIENT_BIN} projects                         Orca's projects, their team files, and the presets
  ${CLIENT_BIN} presets                          The preset teams: lead, roles, candidates, mode
  ${CLIENT_BIN} start <path> [options] <request> Start a team session on the request; prints the lead's id
      --preset <name|id>          a preset team (from \`presets\`), in this project or any other
      --team <name|file>          a team file of the project (name or .conductor/teams/… path); a preset name works
                                  too when no team file has it. Default: the project's only team, else the
                                  "Default team" setting
      --mode auto|team|delegation|none   this session's mode (default: the team's)
      --worktree <name>           run in a new worktree of the project instead of <path> itself
  ${CLIENT_BIN} start <workspace> --plan <file> [--phase <k>] [--entry <ref>] [<request>]
      --plan <file>               validate a plan relative to an existing workspace (no --worktree, --team or --preset)
      --phase <k>                 select a phase for a multi-phase plan
      --entry <ref>               earlier-phase evidence: a commit already in the workspace's HEAD history
      --wait [seconds]            then wait as \`wait\` does
  ${CLIENT_BIN} sessions                         Team sessions and their state
  ${CLIENT_BIN} runs [--scope live|archived|all] [--status active|closed] [--outcome a,b] [--lead <id>] [--project <path>] [--limit n] [--cursor c]
                                                 Runs of every lead, newest first
  ${CLIENT_BIN} status <lead>                    A session: mode, run, members, pending brief, the lead's last reply
  ${CLIENT_BIN} wait <lead> [--timeout seconds]  Wait until the lead stops working (default 540 s): it replied,
                                                 a brief waits for confirmation, or it needs a permission
  ${CLIENT_BIN} say <lead> <message>             Send the lead a message, as the person it works for
  ${CLIENT_BIN} confirm <lead>                   Confirm the brief and task plan waiting in team mode (as the panel's Confirm)
  ${CLIENT_BIN} mode <lead> <auto|team|delegation|none>   Switch the session's mode (until auto has chosen)
  ${CLIENT_BIN} items [--status <status>] [--kind <kind>] [--project <path>] [--limit <n>]
                                                 Work items: label, status, title, stage, project, runs
  ${CLIENT_BIN} events [--limit <n>] [--item <id>] [--run <id>] [--kind <kind>] [--before <id>]
                                                 Factory events: kind, text, item and run, newest first
  ${CLIENT_BIN} report <lead|run> [--open]       The run: brief, tasks, members and their results; --open shows it in Orca
  ${CLIENT_BIN} end <lead>                       End the session (its agents keep running in Orca)

  Add --json to any command for JSON. <path> is a project or workspace folder Orca knows; <lead> is the id \`start\`
  printed (a prefix is enough).

A typical run, for an agent driving it:
  ${CLIENT_BIN} start ~/code/app --team web "Add a dark mode toggle to the settings page" --wait
  ${CLIENT_BIN} start ~/code/app --preset "Fast pair" "Fix the flaky login test"
  # team mode: the lead first asks questions and records a brief; answer with \`say\`, confirm with \`confirm\`
  ${CLIENT_BIN} wait <lead>        # until the lead reports
  ${CLIENT_BIN} report <lead>      # what each member did`;
function pickPreset(presets, given) {
  const key2 = given.trim().toLowerCase();
  const exact = presets.find((entry) => entry.id === given.trim()) ?? presets.find((entry) => teamTitle(entry.team).toLowerCase() === key2);
  if (exact) return exact;
  const starts = presets.filter((entry) => teamTitle(entry.team).toLowerCase().startsWith(key2));
  if (starts.length === 1) return starts[0];
  const names = presets.map((entry) => `"${teamTitle(entry.team)}"`).join(", ") || "none yet (save one from the team editor)";
  return starts.length ? `"${given}" matches ${starts.length} presets: ${starts.map((entry) => `"${teamTitle(entry.team)}"`).join(", ")}.` : `No preset "${given}". Presets: ${names}.`;
}
var presetLine = (preset) => {
  const team = preset.team;
  const runtime = (entry) => `${entry.agent}${entry.model ? `/${entry.model}` : ""}`;
  return `${teamTitle(team)} (${preset.id}) · ${team.mode} · lead ${runtime(team.lead)} · ${team.roles.length} roles · ${team.candidates.length ? `candidates ${team.candidates.map(runtime).join(", ")}` : "no candidates"}`;
};
function pickLead(leads, given) {
  if (!given) return leads.filter((lead) => !lead.ended).length === 1 ? leads.find((lead) => !lead.ended) : `Name the session: its lead id, from \`${CLIENT_BIN} sessions\`.`;
  const exact = leads.find((lead) => lead.terminalId === given);
  if (exact) return exact;
  const matches = leads.filter((lead) => lead.terminalId.startsWith(given) || lead.terminalId.includes(given));
  if (matches.length === 1) return matches[0];
  return matches.length ? `"${given}" matches ${matches.length} sessions: ${matches.map((lead) => lead.terminalId).join(", ")}.` : `No session "${given}". \`${CLIENT_BIN} sessions\` lists them.`;
}
var normalized = (path) => path.replace(/\/+$/, "");
var realOr = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
var home = () => process.env.HOME ?? "";
var expand = (path) => path.startsWith("~/") ? `${home()}${path.slice(1)}` : path;
function age(at, now2) {
  const s = Math.max(0, Math.round((now2 - Date.parse(at)) / 1e3));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}min`;
  if (s < 48 * 3600) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}
function placeOf(projects, workspaces, given, workspaceOnly = false) {
  const path = normalized(realOr(expand(given)));
  const inside = (root) => path === normalized(root) || path.startsWith(`${normalized(root)}/`);
  const workspace = workspaces.filter((row) => inside(row.path)).sort((a, b) => b.path.length - a.path.length)[0];
  if (workspaceOnly && !workspace) return null;
  const project = (workspace?.projectId ? projects.find((entry) => entry.id === workspace.projectId) : void 0) ?? projects.filter((entry) => inside(entry.path)).sort((a, b) => b.path.length - a.path.length)[0] ?? projects.find((entry) => entry.name === given);
  if (!project) return null;
  return { project, path: workspace ? normalized(workspace.path) : project.path };
}
function sessionLines(lead) {
  const run = lead.run;
  return [
    `${lead.terminalId}  ${lead.teamTitle} · ${lead.effective}${lead.locked ? " (locked)" : ""} · ${lead.ended ? "ended" : lead.state} · ${lead.path}`,
    run ? `  run ${run.id}: ${run.title} · ${run.mode} · ${run.status} · round ${run.round}/${run.rounds}` : "  no run yet",
    lead.pendingBrief && !lead.pendingBrief.confirmed ? `  a brief waits for confirmation: ${lead.pendingBrief.brief.title}` : null
  ].filter((line) => !!line);
}
function briefLines(lead) {
  const pending = lead.pendingBrief;
  if (!pending) return [];
  const { brief } = pending;
  const list = (title, items) => items.length ? [title, ...items.map((item) => `  - ${item}`)] : [];
  return [
    `Brief${pending.confirmed ? " (confirmed)" : ` (waiting for confirmation: \`${CLIENT_BIN} confirm\`, or \`say\` what to change)`}: ${brief.title}`,
    `Goal: ${brief.goal}`,
    ...list("Requirements:", brief.requirements),
    ...list("Acceptance:", brief.acceptance),
    ...list("Constraints:", brief.constraints),
    ...list("Out of scope:", brief.outOfScope),
    ...list("Task plan:", pending.tasks.map((task) => `${task.title}${task.role ? ` (${task.role})` : ""}${task.after.length ? ` after ${task.after.join(", ")}` : ""}`)),
    `Roles: ${pending.roles.join(", ") || "-"} · rounds: ${pending.rounds}${pending.planApproval ? " · plans need approval" : ""}`
  ];
}
function statusLines(lead, reply) {
  return [
    ...sessionLines(lead),
    lead.members.length ? `Members: ${lead.members.map((member) => `${member.title} (${member.agent}${member.model ? `/${member.model}` : ""}, ${member.state})`).join("; ")}` : "Members: none started yet",
    ...briefLines(lead),
    reply ? `
The lead's last reply:
${reply}` : null
  ].filter((line) => typeof line === "string");
}
function reportLines(run) {
  const lines = [`Run ${run.id}: ${run.title} · ${run.mode} · ${run.status} · round ${run.round}/${run.rounds}`];
  if (run.reason) lines.push(`Why this mode: ${run.reason}`);
  if (run.brief) lines.push(`Brief: ${run.brief.goal}`, ...run.brief.acceptance.map((item) => `  ✓ ${item}`));
  for (const batch of run.batches) if (batch.summary) lines.push(`Summary (batch ${batch.round}): ${batch.summary}`);
  if (run.tasks.length) {
    lines.push("Tasks:");
    for (const task of run.tasks) lines.push(`  ${task.id} [${task.state}] ${task.title}${task.ownerTitle ? ` — ${task.ownerTitle}` : task.role ? ` (${task.role})` : ""}${task.result ? `: ${task.result}` : ""}`);
  }
  lines.push("Members:");
  for (const member of run.members) lines.push(`  ${member.title} (${member.role}, ${member.agent ?? "?"}${member.model ? `/${member.model}` : ""}) ${member.state}${member.result ? `
    ${member.result.replace(/\n/g, "\n    ")}` : ""}`);
  return lines;
}
async function handleClient(request, deps) {
  const { api } = deps;
  const sleep2 = deps.sleep ?? ((ms) => new Promise((resolve3) => setTimeout(resolve3, ms)));
  const now2 = deps.now ?? Date.now;
  const command = request.command.trim().toLowerCase();
  const { words, flags } = parseArgs(request.input, command === "items" || command === "events" ? FACTORY_FLAGS : void 0);
  const leads = async () => (await api.state()).leads;
  const lead = async (given) => pickLead(await leads(), given);
  const waitFor = async (terminalId, seconds) => {
    const deadline = now2() + seconds * 1e3;
    const started = now2();
    let sawWork = false;
    let idleSince = null;
    for (; ; ) {
      const view = await api.session({ terminalId });
      if (!view) return fail2(`The session ${terminalId} is gone.`);
      const state = deps.state(terminalId) ?? view.state;
      const leadWorking = state === "working";
      const detail = !leadWorking && view.run?.status === "active" ? await api.runDetail({ runId: view.run.id }).catch(() => null) : null;
      const members2 = (detail?.members ?? []).filter((member) => !member.retired);
      const membersWorking = members2.filter((member) => member.state === "working").length;
      const membersBlocked = members2.filter((member) => member.state === "attention");
      const uncollected = members2.filter((member) => !member.collected && member.state !== "working" && member.state !== "attention").length;
      const working = leadWorking || membersWorking > 0;
      if (working) {
        sawWork = true;
        idleSince = null;
      } else if (idleSince === null) idleSince = now2();
      const briefWaits = !!view.pendingBrief && !view.pendingBrief.confirmed;
      const idleFor = idleSince === null ? 0 : now2() - idleSince;
      const settle2 = uncollected > 0 ? 9e4 : 4e3;
      const outcome = view.ended ? "ended" : state === "blocked" ? "blocked" : membersBlocked.length ? "member" : briefWaits && !working ? "brief" : !working && (sawWork && idleFor >= settle2 || !sawWork && now2() - started >= 3e4 && idleFor >= settle2) ? "replied" : now2() >= deadline ? "timeout" : null;
      if (outcome) {
        const reply = await deps.lastReply(terminalId).catch(() => null);
        const head = {
          ended: "The session has ended.",
          blocked: "The lead is waiting for a permission in Orca: allow or deny it there, then wait again.",
          member: `A member waits for a person in Orca (a permission prompt in its terminal or chat): ${membersBlocked.map((member) => member.title).join(", ")}. Answer it there, then wait again.`,
          brief: "The lead recorded a brief and waits for confirmation: `confirm` it, or `say` what to change.",
          replied: "The lead finished its turn.",
          timeout: `Still working after ${seconds} s (the lead or its members): wait again.`
        }[outcome];
        return ok2([head, "", ...statusLines(view, reply)], { outcome, session: view, lastReply: reply });
      }
      await sleep2(2e3);
    }
  };
  switch (command) {
    case "":
    case "help":
    case "--help":
    case "-h":
      return ok2([CLIENT_HELP], { help: CLIENT_HELP });
    case "projects": {
      const state = await api.state();
      const lines = [];
      for (const project of state.projects) {
        lines.push(`${project.name}  ${project.path}`);
        for (const team of project.teams) lines.push(`  team ${team.title} (${team.file})${team.mode ? ` · ${team.mode}` : ""}${team.errors.length ? ` · problems: ${team.errors.join("; ")}` : ""}`);
        if (!project.teams.length) lines.push("  no team file yet");
      }
      if (state.presets.length) lines.push("", "Presets:", ...state.presets.map((preset) => `  ${teamTitle(preset.team)} (${preset.id}) · ${preset.team.mode}`));
      return ok2(lines.length ? lines : ["Orca has no projects yet."], { projects: state.projects, presets: state.presets.map((preset) => ({ id: preset.id, name: teamTitle(preset.team), mode: preset.team.mode })) });
    }
    case "presets": {
      const { presets } = await api.state();
      return ok2(presets.length ? presets.map(presetLine) : ["No presets yet. Save a team as a preset from the team editor."], {
        presets: presets.map((preset) => ({ id: preset.id, name: teamTitle(preset.team), mode: preset.team.mode, lead: preset.team.lead, roles: preset.team.roles.map((role) => ({ name: role.name, agent: role.agent, model: role.model })), candidates: preset.team.candidates.map((entry) => ({ name: entry.name, agent: entry.agent, model: entry.model })) }))
      });
    }
    case "sessions": {
      const list = await leads();
      const shown2 = flags.all ? list : list.filter((entry) => !entry.ended);
      return ok2(shown2.length ? shown2.flatMap(sessionLines) : [`No team sessions. Start one with \`${CLIENT_BIN} start <path> <request>\`.`], { sessions: shown2 });
    }
    case "runs": {
      const flagValue = (name2) => {
        const raw = flags[name2];
        if (raw === void 0) return void 0;
        return text(raw) ?? "";
      };
      const query = {};
      const scope = flagValue("scope");
      if (scope === "") return fail2("--scope needs a value.");
      if (scope !== void 0) query.scope = scope;
      const status = flagValue("status");
      if (status === "") return fail2("--status needs a value.");
      if (status !== void 0) query.status = status;
      const outcomeRaw = flagValue("outcome");
      if (outcomeRaw === "") return fail2("--outcome needs a value.");
      let outcomes;
      if (outcomeRaw !== void 0) {
        outcomes = outcomeRaw.split(",").map((part) => part.trim()).filter(Boolean);
        query.outcome = outcomes;
      }
      const leadFlag = flagValue("lead");
      if (leadFlag === "") return fail2("--lead needs a value.");
      if (leadFlag !== void 0) query.lead = leadFlag;
      const projectRaw = flagValue("project");
      if (projectRaw === "") return fail2("--project needs a value.");
      let projectPath;
      if (projectRaw !== void 0) {
        projectPath = normalized(realOr(resolve(request.cwd, expand(projectRaw))));
        query.projectPath = projectPath;
      }
      const limitRaw = flagValue("limit");
      if (limitRaw === "") return fail2("--limit needs a value.");
      if (limitRaw !== void 0) query.limit = Number(limitRaw);
      const cursorFlag = flagValue("cursor");
      if (cursorFlag === "") return fail2("--cursor needs a value.");
      if (cursorFlag !== void 0) query.cursor = cursorFlag;
      try {
        const page = await api.runs(query);
        if (!page.entries.length) return ok2(["No runs match."], page);
        const now3 = (deps.now ?? Date.now)();
        const quote = (value) => value.includes(" ") ? JSON.stringify(value) : value;
        const lines = page.entries.map((entry) => {
          const label = entry.status === "active" ? "active" : entry.outcome ?? "unknown";
          return `${entry.id}  ${label}  ${entry.title} · ${entry.team ?? "-"} · ${entry.projectName ?? "-"} · ${age(entry.endedAt ?? entry.createdAt, now3)}`;
        });
        if (page.nextCursor) {
          const parts = [`${CLIENT_BIN} runs`];
          if (scope !== void 0) parts.push("--scope", quote(scope));
          if (status !== void 0) parts.push("--status", quote(status));
          if (outcomes !== void 0) parts.push("--outcome", quote(outcomes.join(",")));
          if (leadFlag !== void 0) parts.push("--lead", quote(leadFlag));
          if (projectPath !== void 0) parts.push("--project", quote(projectPath));
          if (limitRaw !== void 0) parts.push("--limit", quote(limitRaw));
          parts.push("--cursor", page.nextCursor);
          lines.push(`More: ${parts.join(" ")}`);
        }
        return ok2(lines, page);
      } catch (error2) {
        return fail2(error2 instanceof Error ? error2.message : String(error2));
      }
    }
    case "start": {
      if (flags.language !== void 0) return fail2("--language was removed: agents always work in English.");
      const [where, ...rest] = words;
      const requestText = rest.join(" ").trim();
      const usingPlan = flags.plan !== void 0;
      const planPath = text(flags.plan);
      if (usingPlan) {
        if (!where || !planPath) return fail2(`Usage: ${CLIENT_BIN} start <workspace> --plan <file> [--phase <k>] [--entry <ref>] [<request>]`);
        if (flags.worktree !== void 0 || flags.team !== void 0 || flags.preset !== void 0) return fail2("--plan cannot be used with --worktree, --team or --preset.");
      } else {
        if (flags.phase !== void 0 || flags.entry !== void 0) return fail2("--phase and --entry require --plan.");
        if (!where || !requestText) return fail2(`Usage: ${CLIENT_BIN} start <project or workspace path> [--team <name>] [--mode <mode>] <request>`);
      }
      const state = await api.state();
      const place = placeOf(state.projects, await deps.workspaces().catch(() => []), where, usingPlan);
      if (!place) return usingPlan ? fail2(`--plan requires an existing Orca workspace at ${where}.`) : fail2(`Orca has no project at ${where}. Add the folder to Orca first; \`${CLIENT_BIN} projects\` lists them.`);
      const { project, path } = place;
      const mode = text(flags.mode);
      if (mode && !isTeamMode(mode)) return fail2(`--mode takes ${TEAM_MODES.join(", ")}.`);
      let input;
      let label;
      let warnings = [];
      if (planPath) {
        if (mode && mode !== "team") return fail2("--plan runs in team mode.");
        const phaseText = text(flags.phase);
        const phase = phaseText === void 0 ? void 0 : Number(phaseText);
        if (flags.phase !== void 0 && (!phaseText || !/^[1-9]\d*$/.test(phaseText) || !Number.isSafeInteger(phase))) return fail2("--phase takes a positive phase number.");
        const entry = text(flags.entry);
        if (flags.entry !== void 0 && !entry) return fail2("--entry takes a git ref.");
        const imported = await importPlan({
          root: path,
          path: planPath,
          phase,
          entry,
          source: "start-plan",
          resolveTeam: (name2) => resolvePlanTeam(path, name2, state.presets)
        });
        if (!imported.ok) return fail2(formatPlanErrors(imported.errors));
        const source = imported.team.source;
        input = {
          workspacePath: path,
          team: source.kind === "file" ? { ...source, root: path } : source,
          request: requestText || "Run the imported plan.",
          mode: "team",
          brief: { ...imported.pending, seq: 0, at: new Date(now2()).toISOString() }
        };
        label = `${source.kind === "file" ? "the team" : "the preset"} ${teamTitle(imported.team.team)}`;
        warnings = imported.warnings;
      } else {
        const presetWanted = text(flags.preset);
        if (flags.preset !== void 0 && !presetWanted) return fail2(`--preset takes a preset's name or id (\`${CLIENT_BIN} presets\` lists them).`);
        if (presetWanted && flags.team !== void 0) return fail2("Give --team or --preset, not both.");
        let file;
        let preset;
        if (presetWanted) {
          const picked = pickPreset(state.presets, presetWanted);
          if (typeof picked === "string") return fail2(picked);
          preset = picked;
        } else {
          const wanted = text(flags.team) ?? (project.teams.length === 1 ? project.teams[0].file : state.settings.defaultTeam || void 0);
          if (!wanted) return fail2(`${project.name} has ${project.teams.length ? `${project.teams.length} teams` : "no team file"}: name one with --team (${project.teams.map((team) => team.title).join(", ") || "none"}) or a preset with --preset (${state.presets.map((entry) => teamTitle(entry.team)).join(", ") || "none"}).`);
          const key2 = wanted.toLowerCase();
          file = project.teams.find((team) => team.file === wanted || team.title.toLowerCase() === key2 || team.file.toLowerCase().endsWith(`/${key2}.team.json`));
          if (!file) {
            const picked = pickPreset(state.presets, wanted);
            preset = typeof picked === "string" ? void 0 : picked;
          }
          if (!file && !preset) return fail2(`No team or preset "${wanted}" for ${project.name}. Teams: ${project.teams.map((team) => team.title).join(", ") || "none"}; presets: ${state.presets.map((entry) => teamTitle(entry.team)).join(", ") || "none"}.`);
        }
        if (file?.errors.length) return fail2(`The team file ${file.file} has problems: ${file.errors.join("; ")}`);
        const worktree = text(flags.worktree);
        input = {
          ...worktree ? { projectPath: project.path, newWorkspace: { name: worktree } } : { workspacePath: path },
          team: file ? { kind: "file", file: file.file, root: project.path } : { kind: "preset", presetId: preset.id },
          request: requestText,
          ...mode ? { mode } : {}
        };
        label = file ? `the team ${file.title}` : `the preset ${teamTitle(preset.team)}`;
      }
      const started = await api.start(input);
      const head = [`Started ${label} in ${started.path}.`, `Lead: ${started.terminalId}`, ...warnings];
      if (flags.wait) {
        const waited = await waitFor(started.terminalId, Number(text(flags.wait) ?? 540) || 540);
        return { ...waited, text: [...head, "", waited.text].join("\n"), data: { started, ...waited.data } };
      }
      return ok2([...head, `Next: \`${CLIENT_BIN} wait ${started.terminalId}\``], { started });
    }
    case "status": {
      const found = await lead(words[0]);
      if (typeof found === "string") return fail2(found);
      const reply = await deps.lastReply(found.terminalId).catch(() => null);
      return ok2(statusLines(found, reply), { session: found, lastReply: reply });
    }
    case "wait": {
      const found = await lead(words[0]);
      if (typeof found === "string") return fail2(found);
      const seconds = Math.min(Math.max(Number(text(flags.timeout) ?? 540) || 540, 5), 3600);
      return waitFor(found.terminalId, seconds);
    }
    case "say": {
      const [given, ...rest] = words;
      const message = rest.join(" ").trim();
      const found = await lead(given);
      if (typeof found === "string") return fail2(found);
      if (!message) return fail2(`Usage: ${CLIENT_BIN} say <lead> <message>`);
      if (found.ended) return fail2("That session has ended.");
      const sent = await deps.send(found.terminalId, message);
      return sent ? ok2([`Sent to ${found.terminalId}. \`${CLIENT_BIN} wait ${found.terminalId}\` waits for its answer.`], { sent: true }) : fail2("Orca did not take the message: the lead's terminal may be gone.");
    }
    case "confirm": {
      const found = await lead(words[0]);
      if (typeof found === "string") return fail2(found);
      if (!found.pendingBrief || found.pendingBrief.confirmed) return fail2("No brief waits for confirmation in that session.");
      const result = await api.confirmBrief({ terminalId: found.terminalId });
      return result.ok ? ok2([`Confirmed "${found.pendingBrief.brief.title}". The lead starts the team now.`], result) : fail2("The brief could not be confirmed.");
    }
    case "mode": {
      const [given, mode] = words;
      const found = await lead(given);
      if (typeof found === "string") return fail2(found);
      if (!mode || !isTeamMode(mode)) return fail2(`Usage: ${CLIENT_BIN} mode <lead> <${TEAM_MODES.join("|")}>`);
      const result = await api.setMode({ terminalId: found.terminalId, mode });
      return result.ok ? ok2([`The session runs in ${mode} mode now.`], result) : fail2(result.error ?? "The mode could not be changed.");
    }
    case "report": {
      const given = words[0];
      const list = await leads();
      const found = given ? pickLead(list, given) : pickLead(list, void 0);
      const runId = typeof found === "string" ? given : found.run?.id;
      if (!runId) return fail2(typeof found === "string" ? found : "That session has no run yet.");
      const run = await api.runDetail({ runId });
      if (!run) return fail2(typeof found === "string" ? found : `No run ${runId}.`);
      if (flags.open) await api.openReport({ runId: run.id });
      return ok2(reportLines(run), { run });
    }
    case "items": {
      for (const flag of ["status", "kind", "project", "limit"]) if (isBlankFlag(flags[flag])) return fail2(`--${flag} needs a value.`);
      const query = {};
      if (flags.limit !== void 0) query.limit = Number(text(flags.limit));
      if (typeof flags.status === "string") query.status = flags.status;
      if (typeof flags.kind === "string") query.kind = flags.kind;
      if (typeof flags.project === "string") query.projectPath = normalized(realOr(resolve(request.cwd, expand(flags.project))));
      let items;
      try {
        items = await api.items(query);
      } catch (error2) {
        return fail2(error2 instanceof Error ? error2.message : String(error2));
      }
      return ok2(items.length ? items.map((item) => `${item.label}  ${item.status}  ${item.title} · ${item.currentStage ?? "-"} · ${item.projectName ?? "-"} · ${item.runCount} runs`) : ["No items match."], { items });
    }
    case "events": {
      for (const flag of ["limit", "item", "run", "kind", "before"]) if (isBlankFlag(flags[flag])) return fail2(`--${flag} needs a value.`);
      const query = {};
      if (flags.limit !== void 0) query.limit = Number(text(flags.limit));
      if (typeof flags.item === "string") query.itemId = flags.item;
      if (typeof flags.run === "string") query.runId = flags.run;
      if (typeof flags.kind === "string") query.kind = [flags.kind];
      if (typeof flags.before === "string") query.before = flags.before;
      let page;
      try {
        page = await api.events(query);
      } catch (error2) {
        return fail2(error2 instanceof Error ? error2.message : String(error2));
      }
      const lines = page.events.length ? page.events.map((event) => `${event.kind}  ${event.text} · ${event.meta || "-"} · ${event.itemId ?? "-"} · ${event.runId ?? "-"}`) : ["No events match."];
      if (page.nextBefore !== null) {
        const given = [["limit", flags.limit], ["item", flags.item], ["run", flags.run], ["kind", flags.kind]].filter(([, value]) => typeof value === "string").map(([name2, value]) => shellQuote(`--${name2}=${value}`));
        lines.push("", `More: ${[CLIENT_BIN, "events", ...given, "--before", shellQuote(page.nextBefore)].join(" ")}`);
      }
      return ok2(lines, { events: page.events, nextBefore: page.nextBefore });
    }
    case "end": {
      const found = await lead(words[0]);
      if (typeof found === "string") return fail2(found);
      await api.endSession({ terminalId: found.terminalId });
      return ok2([`Ended the session ${found.terminalId}. Its agents stay open in Orca.`], { ended: true });
    }
    default:
      return fail2(`Unknown command "${request.command}".

${CLIENT_HELP}`);
  }
}

// src/worker/client-install.ts
import { closeSync, fchmodSync, mkdirSync as mkdirSync3, openSync, renameSync as renameSync2, unlinkSync, writeFileSync as writeFileSync2 } from "node:fs";
import { dirname as dirname2, join as join10, resolve as resolve2 } from "node:path";
function clientPathsFile(home2) {
  return join10(dirname2(currentFile(home2)), "client-paths");
}
function replaceFile(file, text2, pid, mode) {
  const temp = `${file}.${pid}.tmp`;
  const fd = openSync(temp, "wx", 384);
  try {
    try {
      writeFileSync2(fd, text2);
      fchmodSync(fd, mode);
    } finally {
      closeSync(fd);
    }
    renameSync2(temp, file);
  } catch (error2) {
    try {
      unlinkSync(temp);
    } catch {
    }
    throw error2;
  }
}
function writeCurrent(home2, info, log = console.warn) {
  mkdirSync3(conductorStateRoot(home2), { recursive: true, mode: 448 });
  const { socket, pluginRoot: pluginRoot2, node: node2, pid } = info;
  const launcher = resolve2(pluginRoot2, "bin", CLIENT_BIN);
  const fallback = resolve2(node2);
  const paths = clientPathsFile(home2);
  replaceFile(paths, `${pid}


`, pid, 384);
  replaceFile(currentFile(home2), `${JSON.stringify({ socket, pluginRoot: pluginRoot2, pid, startedAt: (/* @__PURE__ */ new Date()).toISOString() }, null, 2)}
`, pid, 384);
  if (/[\r\n]/.test(launcher) || /[\r\n]/.test(fallback)) {
    log(`${CLIENT_BIN}: launcher metadata is unavailable because an executable path contains CR or LF`);
    return;
  }
  replaceFile(paths, `${pid}
${launcher}
${fallback}
`, pid, 384);
}
var shellQuote2 = (text2) => `'${text2.replaceAll("'", "'\\''")}'`;
var windowsMetadataCheck = String.raw`
$ErrorActionPreference = 'Stop'
try {
  try { $root = Get-Item -LiteralPath $env:CONDUCTOR_STATE_ROOT -Force }
  catch [System.Management.Automation.ItemNotFoundException] { exit 2 }
  if (($root.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $root -isnot [IO.DirectoryInfo]) { exit 1 }
  try { $file = Get-Item -LiteralPath $env:CONDUCTOR_CLIENT_PATHS -Force }
  catch [System.Management.Automation.ItemNotFoundException] { exit 2 }
  if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file -isnot [IO.FileInfo]) { exit 1 }

  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

public static class ConductorFileMetadata {
  [StructLayout(LayoutKind.Sequential)]
  private struct FileInfo {
    public uint Attributes;
    public System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
    public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
  private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);

  [DllImport("kernel32.dll")]
  private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInfo info);

  public static bool IsSingleLinkFile(string path) {
    // Attribute handle, no access to the contents; do not follow a reparse point.
    using (var handle = CreateFileW(path, 0, 7, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero)) {
      FileInfo info;
      return !handle.IsInvalid && GetFileInformationByHandle(handle, out info)
        && (info.Attributes & 0x410) == 0 && info.Links == 1;
    }
  }
}
'@
  if (-not [ConductorFileMetadata]::IsSingleLinkFile($file.FullName)) { exit 1 }
  exit 0
} catch { exit 1 }
`;
function clientScript(file) {
  const windows = process.platform === "win32";
  const metadata = windows ? file.replaceAll("\\", "/") : file;
  const ownerStat = process.platform === "darwin" ? "stat -f '%u %Lp'" : "stat -c '%u %a'";
  const linkStat = process.platform === "darwin" ? "stat -f '%l'" : "stat -c '%h'";
  return [
    "#!/bin/sh",
    "# Installed by Conductor. Runs the public CLI of the plugin currently published by Orca.",
    `info=${shellQuote2(metadata)}`,
    "root=${info%/*}",
    'unsafe() { echo "orca-conductor: unsafe launcher metadata path" >&2; exit 1; }',
    'absent() { echo "orca-conductor: start the plugin in Orca first" >&2; exit 2; }',
    ...windows ? [
      'CONDUCTOR_STATE_ROOT="$root" CONDUCTOR_CLIENT_PATHS="$info" MSYS2_ENV_CONV_EXCL=CONDUCTOR_STATE_ROOT\\;CONDUCTOR_CLIENT_PATHS MSYS2_ARG_CONV_EXCL="*" \\',
      `  powershell.exe -NoProfile -NonInteractive -Command ${shellQuote2(windowsMetadataCheck)} >/dev/null 2>&1`,
      'case "$?" in 0) ;; 2) absent ;; *) unsafe ;; esac'
    ] : [
      '[ ! -L "$root" ] || unsafe',
      '[ -e "$root" ] || absent',
      '[ -d "$root" ] && [ -r "$root" ] && [ -x "$root" ] || unsafe',
      "uid=$(id -u 2>/dev/null) || unsafe",
      `owner=$(${ownerStat} "$root" 2>/dev/null) || unsafe`,
      'case "$owner" in "$uid "*[0-7]00) ;; *) unsafe ;; esac',
      '[ ! -L "$info" ] || unsafe',
      '[ -e "$info" ] || absent',
      '[ -f "$info" ] || unsafe',
      `links=$(${linkStat} "$info" 2>/dev/null) || unsafe`,
      '[ "$links" = 1 ] || unsafe'
    ],
    "read_paths() {",
    "  IFS= read -r pid && IFS= read -r bin && IFS= read -r node || return 1",
    "  extra=",
    '  ! IFS= read -r extra && [ -z "$extra" ]',
    "}",
    'read_paths 2>/dev/null < "$info" || absent',
    'case "$pid" in [1-9]*) ;; *) absent ;; esac',
    'case "$pid" in *[!0-9]*) absent ;; esac',
    'if [ -z "$bin" ] && [ -z "$node" ]; then',
    '  echo "orca-conductor: launcher metadata is unavailable" >&2',
    "  exit 1",
    "fi",
    "cr=$(printf '\\r')",
    'case "$bin$node" in *"$cr"*) absent ;; esac',
    ...windows ? [
      String.raw`absolute() { case "$1" in [a-zA-Z]:[\\/]*|\\\\*|//*) return 0 ;; *) return 1 ;; esac; }`,
      'absolute "$bin" && absolute "$node" || absent',
      'bin=$(cygpath -m -- "$bin" 2>/dev/null) || absent',
      'node=$(cygpath -m -- "$node" 2>/dev/null) || absent'
    ] : [
      'case "$bin" in /*) ;; *) absent ;; esac',
      'case "$node" in /*) ;; *) absent ;; esac'
    ],
    '[ -f "$bin" ] && [ -x "$bin" ] || absent',
    'if [ "${AGENT_TEAM_NODE+x}" != x ]; then',
    "  AGENT_TEAM_NODE=$node",
    "  export AGENT_TEAM_NODE",
    "fi",
    'exec "$bin" "$@"',
    ""
  ].join("\n");
}
function installClientCommand(home2) {
  const dir = join10(home2, ".local", "bin");
  mkdirSync3(dir, { recursive: true });
  const path = join10(dir, CLIENT_BIN);
  replaceFile(path, clientScript(resolve2(clientPathsFile(home2))), process.pid, 493);
  return path;
}

// src/worker/event-log.ts
import { mkdir as mkdir4, open as open5, readdir as readdir3, readFile as readFile6 } from "node:fs/promises";
import { join as join11 } from "node:path";

// src/worker/work-lock.ts
import { randomUUID } from "node:crypto";
import { lstat as lstat2, mkdir as mkdir3, open as open4, readFile as readFile5, rmdir, unlink as unlink2 } from "node:fs/promises";
import { hostname } from "node:os";
import { setTimeout as delay } from "node:timers/promises";
var WORK_LOCK_ATTEMPTS = 5;
var WORK_LOCK_RETRY_MS = 20;
var WorkLockBusyError = class extends Error {
  path;
  ownerPid;
  constructor(path, ownerPid) {
    super(
      ownerPid !== null ? `The Conductor state lock ${path} is held by another worker (pid ${ownerPid}).` : `The Conductor state lock ${path} is held by another worker.`
    );
    this.name = "WorkLockBusyError";
    this.path = path;
    this.ownerPid = ownerPid;
  }
};
function parseOwner(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed;
  if (typeof record.pid !== "number" || !Number.isInteger(record.pid) || record.pid <= 0) return null;
  if (typeof record.token !== "string" || record.token.trim() === "") return null;
  if (typeof record.createdAt !== "string" || !isTimestamp(record.createdAt)) return null;
  if (typeof record.hostname !== "string" || !record.hostname.trim()) return null;
  return {
    pid: record.pid,
    token: record.token,
    createdAt: record.createdAt,
    hostname: record.hostname
  };
}
async function readOwner(dir, stateRoot) {
  const exists2 = validateFactoryPaths(stateRoot, dir, "work.lock", "owner.json");
  if (!exists2) return null;
  try {
    return parseOwner(await readFile5(workLockOwnerFile(dir), "utf8"));
  } catch {
    return null;
  }
}
async function identityOf(path) {
  const { dev, ino } = await lstat2(path, { bigint: true });
  return { dev, ino };
}
async function stillOurs(path, ours, check) {
  if (!proves(ours)) return false;
  check();
  let now2;
  try {
    now2 = await identityOf(path);
  } catch (error2) {
    if (errorCode(error2) === "ENOENT") return false;
    throw error2;
  }
  return proves(now2) && now2.dev === ours.dev && now2.ino === ours.ino;
}
function proves(identity) {
  return typeof identity?.dev === "bigint" && typeof identity.ino === "bigint" && identity.ino !== 0n;
}
async function exists(path) {
  try {
    await lstat2(path);
    return true;
  } catch (error2) {
    if (errorCode(error2) === "ENOENT") return false;
    throw error2;
  }
}
function errorCode(error2) {
  return typeof error2 === "object" && error2 !== null && "code" in error2 && typeof error2.code === "string" ? error2.code : void 0;
}
async function acquireWorkLock(dir, options = {}) {
  const { stateRoot, log = () => {
  }, sleep: sleep2 = delay, loggedBusy } = options;
  const lockPath = workLockDir(dir);
  const ownerPath = workLockOwnerFile(dir);
  validateFactoryPaths(stateRoot, dir, "work.lock");
  if (!validateFactoryPaths(stateRoot, dir)) {
    await mkdir3(dir, { recursive: true, mode: 448 });
    validateFactoryPaths(stateRoot, dir, "work.lock");
  }
  for (let attempt = 0; attempt < WORK_LOCK_ATTEMPTS; attempt += 1) {
    validateFactoryPaths(stateRoot, dir, "work.lock");
    try {
      await mkdir3(lockPath, { mode: 448 });
    } catch (error2) {
      if (errorCode(error2) !== "EEXIST") throw error2;
      validateFactoryPaths(stateRoot, dir, "work.lock", "owner.json");
      if (attempt < WORK_LOCK_ATTEMPTS - 1) {
        await sleep2(WORK_LOCK_RETRY_MS);
        continue;
      }
      const existing = await readOwner(dir, stateRoot);
      const busy2 = new WorkLockBusyError(lockPath, existing?.pid ?? null);
      const key2 = existing ? `${lockPath}\0${existing.token}` : lockPath;
      if (!loggedBusy?.has(key2)) {
        loggedBusy?.add(key2);
        log(busy2.message);
      }
      throw busy2;
    }
    const owner = {
      pid: process.pid,
      token: randomUUID(),
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      hostname: hostname()
    };
    const checkLock = () => void validateFactoryPaths(stateRoot, dir, "work.lock");
    const checkOwner = () => void validateFactoryPaths(stateRoot, dir, "work.lock", "owner.json");
    let lockId;
    let ownerId;
    let handle;
    try {
      lockId = await identityOf(lockPath);
      validateFactoryPaths(stateRoot, dir, "work.lock", "owner.json");
      handle = await open4(ownerPath, "wx", 384);
      const { dev, ino } = await handle.stat({ bigint: true });
      ownerId = { dev, ino };
      await handle.writeFile(`${JSON.stringify(owner, null, 2)}
`, "utf8");
      await handle.close();
      handle = void 0;
    } catch (writeError) {
      if (handle) {
        try {
          await handle.close();
        } catch {
        }
      }
      try {
        if (!proves(lockId) || ownerId !== void 0 && !proves(ownerId)) {
          log(`work-lock: left ${lockPath} in place after owner write failure: the filesystem gives no file identity to prove it is this worker's`);
        } else {
          if (ownerId && await stillOurs(ownerPath, ownerId, checkOwner)) await unlink2(ownerPath);
          if (await stillOurs(lockPath, lockId, checkLock)) await rmdir(lockPath);
          else log(`work-lock: left ${lockPath} in place after owner write failure: it is no longer this worker's lock`);
        }
      } catch (cleanupError) {
        log(`work-lock: failed to clean up ${lockPath} after owner write failure: ${cleanupError instanceof Error ? cleanupError.message : String(cleanupError)}`);
      }
      throw writeError;
    }
    let released = false;
    const ourLock = lockId;
    const ourOwner = ownerId;
    return {
      path: lockPath,
      owner,
      async release() {
        if (released) return;
        released = true;
        try {
          if (!proves(ourLock) || !proves(ourOwner)) {
            log(`work-lock: left ${lockPath} in place on release: the filesystem gives no file identity to prove it is this worker's`);
            return;
          }
          if (await stillOurs(ownerPath, ourOwner, checkOwner)) {
            await unlink2(ownerPath);
          } else if (await exists(ownerPath)) {
            log(`work-lock: left ${lockPath} in place on release: its owner record is no longer this worker's`);
            return;
          }
          if (await stillOurs(lockPath, ourLock, checkLock)) await rmdir(lockPath);
          else log(`work-lock: left ${lockPath} in place on release: it is no longer this worker's lock`);
        } catch (releaseError) {
          log(`work-lock: failed to release ${lockPath}: ${releaseError instanceof Error ? releaseError.message : String(releaseError)}`);
        }
      }
    };
  }
  throw new WorkLockBusyError(lockPath, null);
}

// src/worker/event-log.ts
var slotId = (month, slot) => `${month}-${String(slot).padStart(6, "0")}`;
var EventLog = class {
  constructor(dir, options = {}) {
    this.dir = dir;
    this.lockOptions = { ...options, loggedBusy: /* @__PURE__ */ new Set() };
  }
  lockOptions;
  diagnosed = /* @__PURE__ */ new Set();
  onChange;
  async lines(month) {
    const found = validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "events", `${month}.jsonl`);
    const text2 = found ? await readFile6(eventMonthFile(this.dir, month), "utf8") : "";
    if (!text2) return { lines: [], separator: "" };
    const lines = text2.split("\n");
    const terminated = lines.at(-1) === "";
    if (terminated) lines.pop();
    return { lines, separator: terminated ? "" : "\n" };
  }
  record(month, index, line) {
    const id = slotId(month, index + 1);
    const event = parseEventLine(line);
    if (event?.id === id && eventFileName(event.at) === month) return event;
    if (!this.diagnosed.has(id)) {
      this.diagnosed.add(id);
      this.lockOptions.log?.(`Invalid factory event record: ${eventMonthFile(this.dir, month)} (slot ${index + 1})`);
    }
    return null;
  }
  async append(input, now2) {
    if (!isTimestamp(now2)) throw new Error("Invalid now timestamp.");
    const fields2 = normalizeEventInput(input);
    if (!fields2.ok) throw new Error(fields2.error);
    const month = eventFileName(now2);
    const lock = await acquireWorkLock(this.dir, this.lockOptions);
    let event;
    try {
      const { stateRoot } = this.lockOptions;
      if (!validateFactoryPaths(stateRoot, this.dir, "events")) {
        await mkdir4(join11(this.dir, "events"), { recursive: true, mode: 448 });
      }
      const { lines, separator } = await this.lines(month);
      if (separator) this.record(month, lines.length - 1, lines[lines.length - 1]);
      event = { id: slotId(month, lines.length + 1), at: now2, ...fields2.value };
      validateFactoryPaths(stateRoot, this.dir, "events", `${month}.jsonl`);
      const file = await open5(eventMonthFile(this.dir, month), "a", 384);
      try {
        await file.writeFile(`${separator}${JSON.stringify(event)}
`, "utf8");
      } finally {
        await file.close();
      }
    } finally {
      await lock.release();
    }
    this.onChange?.();
    return event;
  }
  async list({ limit = 50, before, itemId, runId, kind } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("limit must be an integer from 1 to 200.");
    if (before !== void 0 && (typeof before !== "string" || !EVENT_ID.test(before))) throw new Error("Invalid before cursor.");
    const events = [];
    const months = validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "events") ? (await readdir3(join11(this.dir, "events"))).filter((name2) => name2.endsWith(".jsonl") && isEventMonth(name2.slice(0, -6))).sort().reverse() : [];
    let pastCursor = before === void 0;
    for (const name2 of months) {
      const month = name2.slice(0, -6);
      if (!pastCursor && month > before.slice(0, 7)) continue;
      if (!pastCursor && month < before.slice(0, 7)) break;
      const { lines } = await this.lines(month);
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const event = this.record(month, index, lines[index]);
        if (!event) continue;
        if (!pastCursor) {
          pastCursor = event.id === before;
          continue;
        }
        if (itemId !== void 0 && itemId !== event.itemId) continue;
        if (runId !== void 0 && runId !== event.runId) continue;
        if (kind !== void 0 && !kind.includes(event.kind)) continue;
        if (events.length === limit) return { events, nextBefore: events[events.length - 1].id };
        events.push(event);
      }
    }
    if (!pastCursor) throw new Error(`The before cursor ${before} was not found.`);
    return { events, nextBefore: null };
  }
};

// src/worker/listen.ts
import { chmodSync, lstatSync as lstatSync4, mkdirSync as mkdirSync4, statSync, unlinkSync as unlinkSync2 } from "node:fs";
import { connect } from "node:net";
import { homedir as homedir4 } from "node:os";
import { dirname as dirname3, sep as sep3 } from "node:path";
function privateSocketFolder(path, uid = process.getuid?.(), home2 = homedir4()) {
  if (path.startsWith("\\\\")) return null;
  const dir = dirname3(path);
  try {
    mkdirSync4(dir, { recursive: true, mode: 448 });
    const stat = dir.startsWith(home2 + sep3) ? statSync(dir) : lstatSync4(dir);
    if (!stat.isDirectory()) return `${dir} is not a folder`;
    if (uid !== void 0 && stat.uid !== uid) return `${dir} belongs to another user`;
    if ((stat.mode & 63) !== 0) chmodSync(dir, 448);
    return null;
  } catch (error2) {
    return String(error2);
  }
}
function listenRetrying(server, path, log, attempts = 20, delayMs = 500, onFailure) {
  return listenWhenFree(server, path, log, attempts, delayMs, { primary: true, onFailure });
}
function listenWhenFree(server, path, log, attempts = 60, delayMs = 1e3, options) {
  let tries = 0;
  let timer;
  let probe;
  let closed = false;
  const stopTrying = () => {
    closed = true;
    clearTimeout(timer);
    probe?.destroy();
  };
  server.once("close", stopTrying);
  const fail3 = (error2) => {
    log(`agent-team socket ${path}: ${String(error2)}`);
    options?.onFailure?.(error2);
  };
  const later = () => {
    if (closed) return;
    tries += 1;
    if (options?.primary && tries === attempts) log(`agent-team socket: ${path} is still in use by another process; still trying`);
    timer = setTimeout(attempt, tries >= attempts ? delayMs * 10 : delayMs);
    if (!options?.primary) timer.unref();
  };
  server.on("error", (error2) => {
    if (error2.code === "EADDRINUSE" && !server.listening) later();
    else if (!closed) fail3(error2);
  });
  const attempt = () => {
    if (closed) return;
    if (path.startsWith("\\\\")) return void server.listen(path);
    let stat;
    try {
      stat = lstatSync4(path, { throwIfNoEntry: false });
    } catch (error2) {
      return fail3(error2);
    }
    if (!stat) return void server.listen(path);
    if (!stat.isSocket()) return fail3(new Error("not a socket; not serving it"));
    const uid = process.getuid?.();
    if (uid !== void 0 && stat.uid !== uid) return fail3(new Error("belongs to another user; not serving it"));
    const stale = stat;
    const pending = probe = connect(path);
    pending.once("connect", () => {
      pending.destroy();
      probe = void 0;
      later();
    });
    pending.once("error", (error2) => {
      pending.destroy();
      probe = void 0;
      if (closed) return;
      if (error2.code !== "ECONNREFUSED" && error2.code !== "ENOENT") return fail3(error2);
      if (error2.code === "ECONNREFUSED") {
        try {
          const current = lstatSync4(path, { throwIfNoEntry: false });
          if (current?.isSocket() && current.uid === stale.uid && current.dev === stale.dev && current.ino === stale.ino) unlinkSync2(path);
        } catch (error3) {
          if (error3.code !== "ENOENT") return fail3(error3);
        }
      }
      server.listen(path);
    });
  };
  attempt();
  return () => {
    stopTrying();
    server.close();
  };
}

// src/worker/work-items.ts
import { mkdir as mkdir5, readdir as readdir4, readFile as readFile7 } from "node:fs/promises";
import { join as join12 } from "node:path";
var WorkItems = class {
  constructor(dir, options = {}) {
    this.dir = dir;
    this.lockOptions = { ...options, loggedBusy: /* @__PURE__ */ new Set() };
  }
  lockOptions;
  diagnosed = /* @__PURE__ */ new Set();
  onChange;
  async all() {
    const { stateRoot } = this.lockOptions;
    if (!validateFactoryPaths(stateRoot, this.dir, "items")) return [];
    const items = [];
    for (const name2 of await readdir4(join12(this.dir, "items"))) {
      if (!name2.endsWith(".json")) continue;
      const path = join12(this.dir, "items", name2);
      const item = await this.get(name2.slice(0, -5));
      if (item) {
        items.push(item);
      } else if (!isWorkItemId(name2.slice(0, -5)) && !this.diagnosed.has(path)) {
        this.diagnosed.add(path);
        this.lockOptions.log?.(`Invalid work item record: ${path}`);
      }
    }
    items.sort((a, b) => compareTimestamps(b.updatedAt, a.updatedAt) || b.id.localeCompare(a.id));
    return items;
  }
  async get(id) {
    if (!isWorkItemId(id)) return void 0;
    return await this.read(id) ?? void 0;
  }
  /**
   * The item ids the files on disk already claim: each file's canonical basename, plus the record id that parses out of
   * it, so a file named for one id but recording another reserves both. Unparseable bytes claim only their basename.
   * A damaged record therefore also holds its own filename (see create).
   */
  async claimed() {
    const claimed = /* @__PURE__ */ new Set();
    let names;
    try {
      names = await readdir4(join12(this.dir, "items"));
    } catch (error2) {
      if (error2.code === "ENOENT") return claimed;
      throw error2;
    }
    for (const name2 of names) {
      if (!name2.endsWith(".json")) continue;
      if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "items", name2)) continue;
      const basename2 = name2.slice(0, -5);
      if (isWorkItemId(basename2)) claimed.add(basename2);
      const raw = await readFile7(join12(this.dir, "items", name2), "utf8");
      try {
        const parsed = JSON.parse(raw);
        const recordId = typeof parsed === "object" && parsed !== null && "id" in parsed ? parsed.id : void 0;
        if (isWorkItemId(recordId)) claimed.add(recordId);
      } catch (error2) {
        if (!(error2 instanceof SyntaxError)) throw error2;
      }
    }
    return claimed;
  }
  // undefined means missing; null means the existing record is damaged.
  async read(id) {
    if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "items", `${id}.json`)) return void 0;
    const path = workItemFile(this.dir, id);
    const raw = await readFile7(path, "utf8");
    let item = null;
    try {
      item = normalizeWorkItem(JSON.parse(raw));
    } catch (error2) {
      if (!(error2 instanceof SyntaxError)) throw error2;
    }
    if (item?.id === id) return item;
    if (!this.diagnosed.has(path)) {
      this.diagnosed.add(path);
      this.lockOptions.log?.(`Invalid work item record: ${path}`);
    }
    return null;
  }
  async create(input, now2) {
    if (!isTimestamp(now2)) throw new Error("Invalid now timestamp.");
    const fields2 = normalizeCreateInput(input);
    if (!fields2.ok) throw new Error(fields2.error);
    const lock = await acquireWorkLock(this.dir, this.lockOptions);
    let item;
    try {
      const { stateRoot } = this.lockOptions;
      if (!validateFactoryPaths(stateRoot, this.dir, "items")) {
        await mkdir5(join12(this.dir, "items"), { recursive: true, mode: 448 });
      }
      const claimed = await this.claimed();
      let id;
      do {
        id = newWorkItemId();
      } while (claimed.has(id) || validateFactoryPaths(stateRoot, this.dir, "items", `${id}.json`));
      item = { version: 1, id, ...fields2.value, status: "open", visits: [], createdAt: now2, updatedAt: now2 };
      await writeAtomic(workItemFile(this.dir, id), `${JSON.stringify(item, null, 2)}
`);
    } finally {
      await lock.release();
    }
    this.onChange?.();
    return item;
  }
  async setStage(id, input, now2) {
    if (!isWorkItemId(id)) throw new Error(`Work item ${id} was not found.`);
    if (!isTimestamp(now2)) throw new Error("Invalid now timestamp.");
    const fields2 = normalizeStageInput(input);
    if (!fields2.ok) throw new Error(fields2.error);
    const lock = await acquireWorkLock(this.dir, this.lockOptions);
    let item;
    try {
      const existing = await this.read(id);
      if (existing === void 0) throw new Error(`Work item ${id} was not found.`);
      if (existing === null) throw new Error(`Work item ${id} is damaged.`);
      item = existing;
      const visit = currentVisit(item);
      if (visit) visit.leftAt = now2;
      const { status, ...stage } = fields2.value;
      item.visits.push({ ...stage, at: now2, leftAt: null });
      item.status = status;
      item.updatedAt = now2;
      validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "items", `${id}.json`);
      await writeAtomic(workItemFile(this.dir, id), `${JSON.stringify(item, null, 2)}
`);
    } finally {
      await lock.release();
    }
    this.onChange?.();
    return item;
  }
};

// src/worker/main.ts
var pluginRoot = (() => {
  const here = dirname4(fileURLToPath(import.meta.url));
  try {
    return realpathSync2(join13(here, ".."));
  } catch {
    return join13(here, "..");
  }
})();
var debugStatus = false;
async function activate(orca2, { cliPath } = {}) {
  const home2 = homedir5();
  const root = conductorStateRoot(home2);
  mkdirSync5(root, { recursive: true, mode: 448 });
  const namespace = dataDir(pluginRoot, process.platform, home2);
  adoptLegacyState(namespace, legacyDataDirs(pluginRoot, process.platform, home2), (message) => orca2.log(message));
  const validate2 = () => {
    conductorStateRoot(home2);
    validateStorePaths(namespace);
    validateStateFile(currentFile(home2));
    validateStateFile(clientPathsFile(home2));
  };
  validate2();
  const ownSocket = socketPath(pluginRoot, process.platform, home2);
  const problem = privateSocketFolder(ownSocket);
  if (problem) throw new Error(`agent-team socket: not served at ${ownSocket}: ${problem}`);
  const log = (message) => orca2.log(message);
  let serve;
  const server = createShim(ownSocket, () => serve);
  const closers = [];
  let rejectBinding;
  let cancelled = false;
  const cancelledError = new Error("Conductor activation was cancelled");
  const close = () => {
    cancelled = true;
    rejectBinding?.(cancelledError);
    for (const stop of closers.splice(0)) stop();
  };
  deactivateHandlers.add(close);
  try {
    await new Promise((resolve3, reject) => {
      rejectBinding = reject;
      server.once("listening", resolve3);
      closers.push(listenRetrying(server, ownSocket, log, void 0, void 0, reject));
    });
    rejectBinding = void 0;
    if (cancelled) throw cancelledError;
    validate2();
    const store2 = new Store(namespace, log);
    await store2.load();
    if (cancelled) throw cancelledError;
    const workItems = new WorkItems(namespace, { stateRoot: root, log });
    const eventLog = new EventLog(namespace, { stateRoot: root, log });
    writeCurrent(home2, { socket: ownSocket, pluginRoot, node: process.execPath, pid: process.pid }, log);
    const adapter = new OrcaAdapter(orca2, cliPath);
    const attached = attachWorker2(orca2, adapter, store2, workItems, eventLog, ownSocket);
    serve = attached.serve;
    closers.push(attached.stop);
    const bridges = new Set(otherVersions(pluginRoot).map((version2) => socketPath(version2, process.platform, home2)));
    bridges.delete(ownSocket);
    for (const path of bridges) {
      const problem2 = privateSocketFolder(path);
      if (problem2) {
        log(`agent-team socket: not served at ${path}: ${problem2}`);
        continue;
      }
      closers.push(listenWhenFree(createShim(path, () => serve), path, log));
    }
    log(`${PLUGIN_MESSAGE_PREFIX} ready: socket ${ownSocket}, data ${namespace}, cli ${adapter.cliPath ?? "missing"}`);
  } catch (error2) {
    deactivateHandlers.delete(close);
    close();
    throw error2;
  }
}
function attachWorker2(orca2, adapter, store2, workItems, eventLog, ownSocket) {
  initCollaboration(adapter, store2, (lead) => teamOfLead(orca2, lead), join13(pluginRoot, "bin", "agent-team"));
  const problems = [];
  if (!adapter.cliPath) problems.push("The orca CLI was not found (it is neither beside Orca nor named by ORCA_CLI_COMMAND, ORCA_CLI_BIN_DIR or PATH), so members can't be started or messaged in the background.");
  const settings = async () => {
    const read = (await orca2.host.call("settings.get", {}).catch(() => ({ settings: {} }))).settings;
    return { directive: read.nativeDirective !== false, defaultTeam: typeof read.defaultTeam === "string" ? read.defaultTeam : "" };
  };
  const api = createApi({ adapter, store: store2, workItems, eventLog, settings, problems: () => problems });
  for (const [name2, handler] of Object.entries(api)) {
    orca2.panels.handle(`api.${name2}`, async (input) => {
      return toJson(await handler(input ?? {}));
    });
  }
  let pending = null;
  const changed = /* @__PURE__ */ new Set();
  const scheduleChange = (runId) => {
    if (runId) changed.add(runId);
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      const runs = [...changed];
      changed.clear();
      try {
        orca2.panels.post("changed", { runs });
      } catch {
      }
      void updateStatusBar();
    }, 400);
  };
  store2.onChange = scheduleChange;
  workItems.onChange = scheduleChange;
  eventLog.onChange = scheduleChange;
  async function updateStatusBar() {
    const active = store2.activeRuns();
    const working = active.reduce((sum, run) => sum + run.members.filter((member) => member.state === "working").length, 0);
    const attention = active.some((run) => run.members.some((member) => member.state === "attention"));
    const briefs = store2.leads().filter((lead) => lead.brief && !lead.endedAt).length;
    const text2 = active.length ? `Teams ${active.length} · ${working} working${briefs ? ` · ${briefs} to confirm` : ""}` : briefs ? `Teams · ${briefs} to confirm` : "Teams";
    await orca2.host.call("statusBar.update", { id: "teams", text: text2, icon: "bot", tone: attention ? "warning" : briefs ? "accent" : working ? "success" : "neutral", tooltip: "Conductor: open the latest run report", visible: true }).catch(() => void 0);
  }
  void updateStatusBar();
  orca2.events.on("agent.status.changed", (payload) => {
    const terminalId = OrcaAdapter.handleOf(payload) ?? void 0;
    if (process.env.AGENT_TEAM_DEBUG || debugStatus) {
      const role = store2.lead(terminalId) ? "lead" : store2.member(terminalId)?.title ?? "-";
      orca2.log(`status ${role} ${terminalId?.slice(5, 13)} ${payload.state} main=${payload.mainAgent?.state ?? "-"}/${payload.mainAgent?.outcome ?? "-"}`);
    }
    adapter.noteStatus({ ...payload, terminalId });
    void onAgentStatus({ ...payload, terminalId }).catch((error2) => orca2.log(`status: ${String(error2)}`));
  });
  orca2.events.on("workspace.removed", (payload) => {
    void (async () => {
      for (const lead of store2.leads()) if (lead.path === payload.path && !lead.endedAt) await store2.patchLead(lead.terminalId, { endedAt: (/* @__PURE__ */ new Date()).toISOString() });
    })();
  });
  const hookDeps = {
    orca: orca2,
    store: store2,
    pluginRoot,
    socket: ownSocket,
    nodeBin: process.execPath,
    settings: async () => {
      const value = await settings();
      return { directive: value.directive, defaultTeam: value.defaultTeam };
    }
  };
  orca2.hooks.on("agent.launch.before", async (event, next) => next(await onAgentLaunch(hookDeps, event).catch((error2) => {
    orca2.log(`launch hook: ${String(error2)}`);
    return event;
  })));
  orca2.hooks.on("agent.prompt.before", async (event, next) => {
    const changedPrompt = await onAgentPrompt(hookDeps, event, async (terminalId) => {
      const row = adapter.agents.get(terminalId);
      const context = await adapter.focusedWorkspace().catch(() => null);
      const workspaceId = row?.workspaceId ?? context?.workspaceId ?? null;
      const path = workspaceId?.includes("::") ? workspaceId.slice(workspaceId.indexOf("::") + 2) : null;
      return path ? { workspaceId, path } : null;
    }).catch(() => null);
    return next(changedPrompt ?? event);
  });
  orca2.commands.register("conductor.openLatestReport", async () => {
    const run = store2.allRuns().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (!run) return "No team run yet.";
    const result = await api.openReport({ runId: run.id });
    return result.ok ? void 0 : result.error;
  });
  orca2.commands.register("conductor.installCommand", async () => {
    try {
      const path = installClientCommand(homedir5());
      return `Installed ${path}. Other agents and shells can run \`${CLIENT_BIN} help\` to drive teams (with ~/.local/bin on the PATH, or by its full path).`;
    } catch (error2) {
      return `Could not install the command: ${String(error2)}`;
    }
  });
  orca2.commands.register("conductor.startHere", async () => {
    await orca2.host.call("commands.run", { action: "sidebar.right.toggle" }).catch(() => void 0);
    return "Pick a team in the Conductor panel on the right and start. You can also begin a new agent's first prompt with @team.";
  });
  const serve = (request, caller) => {
    if (request.client) return handleClient(request, { api, lastReply: lastMessage, send: (id, text2) => adapter.send(id, text2), state: (id) => adapter.stateOf(id), workspaces: () => adapter.listWorkspaces() });
    if (request.terminalId) noteAgentWorking(request.terminalId);
    return handleShim(request, caller);
  };
  const stopSweep = startSweep();
  const misses = /* @__PURE__ */ new Map();
  const liveness = setInterval(() => {
    void (async () => {
      for (const lead of store2.leads().filter((entry) => !entry.endedAt)) {
        const seen = adapter.agents.get(lead.terminalId);
        if (seen && Date.now() - seen.at < 12e4) {
          misses.delete(lead.terminalId);
          continue;
        }
        if (await adapter.terminalAlive(lead.terminalId)) {
          misses.delete(lead.terminalId);
          continue;
        }
        const count = (misses.get(lead.terminalId) ?? 0) + 1;
        if (count < 2) misses.set(lead.terminalId, count);
        else {
          misses.delete(lead.terminalId);
          await store2.patchLead(lead.terminalId, { endedAt: (/* @__PURE__ */ new Date()).toISOString() });
        }
      }
      await endOrphanedRuns();
      await store2.archiveEnded((/* @__PURE__ */ new Date()).toISOString());
    })().catch((error2) => orca2.log(`liveness: ${String(error2)}`));
  }, 12e4);
  liveness.unref?.();
  return {
    serve,
    stop: () => {
      stopSweep();
      clearInterval(liveness);
      clearTimeout(pending ?? void 0);
    }
  };
}
var deactivateHandlers = /* @__PURE__ */ new Set();
function deactivate() {
  for (const handler of deactivateHandlers) handler();
  deactivateHandlers.clear();
}
function createShim(path, handler) {
  const server = createServer((socket) => {
    const handle = handler();
    if (!handle) return socket.destroy();
    let buffer = "";
    let request = null;
    let next = 1;
    let closed = false;
    const pending = /* @__PURE__ */ new Map();
    const settleAll = (error2) => {
      for (const [, entry] of pending) {
        clearTimeout(entry.timer);
        entry.reject(error2);
      }
      pending.clear();
    };
    socket.setEncoding("utf8");
    socket.on("close", () => {
      closed = true;
      settleAll(new Error("The agent-team command went away."));
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line.trim()) continue;
        if (request) {
          let answer;
          try {
            answer = JSON.parse(line);
          } catch {
            continue;
          }
          const entry = answer?.kind === "exec-result" ? pending.get(answer.id) : void 0;
          if (!entry) continue;
          pending.delete(answer.id);
          clearTimeout(entry.timer);
          if (answer.ok) entry.resolve(answer.result);
          else entry.reject(Object.assign(new Error(answer.error || "orca CLI failed"), { code: answer.code }));
          continue;
        }
        try {
          request = JSON.parse(line);
        } catch {
          socket.end(JSON.stringify({ text: "Malformed request.", isError: true }) + "\n");
          return;
        }
        const live = request;
        const twoWay = (live.protocol ?? 1) >= 2 && !!live.terminalId;
        const caller = twoWay ? {
          handle: live.terminalId,
          exec: (args, timeoutMs = 12e4) => new Promise((resolve3, reject) => {
            if (closed) return reject(new Error("The agent-team command went away."));
            const id = next++;
            const timer = setTimeout(() => {
              pending.delete(id);
              reject(new Error(`orca ${args.slice(0, 2).join(" ")} timed out in the agent's shell`));
            }, timeoutMs + 5e3);
            pending.set(id, { resolve: resolve3, reject, timer });
            const message = { kind: "exec", id, args, timeoutMs };
            socket.write(JSON.stringify(message) + "\n");
          })
        } : null;
        const finish = (response) => {
          settleAll(new Error("The request finished."));
          if (!closed) socket.end(JSON.stringify(twoWay ? { kind: "reply", ...response } : response) + "\n");
        };
        void handle(live, caller).then(finish, (error2) => finish({ text: String(error2), isError: true }));
      }
    });
    socket.on("error", () => void 0);
  });
  if (process.platform !== "win32") {
    server.on("listening", () => {
      try {
        chmodSync2(path, 384);
      } catch {
      }
    });
  }
  return server;
}
export {
  deactivate,
  activate as default
};
