"use strict";

// src/cli/orca-conductor.ts
var import_node_crypto2 = require("node:crypto");
var import_node_fs2 = require("node:fs");
var import_node_net = require("node:net");
var import_node_path2 = require("node:path");

// src/shared/paths.ts
var import_node_crypto = require("node:crypto");
var import_node_fs = require("node:fs");
var import_node_os = require("node:os");
var import_node_path = require("node:path");
function rootKey(pluginRoot2) {
  return (0, import_node_crypto.createHash)("sha256").update(pluginRoot2).digest("hex").slice(0, 12);
}
function folderKey(pluginRoot2, os) {
  return rootKey(os === "win32" ? pluginRoot2.toLowerCase() : pluginRoot2);
}
var SOCKET_MAX = 100;
var STATE_FOLDER = ".orca-conductor";
function socketPath(pluginRoot2, os = process.platform, home = (0, import_node_os.homedir)(), uid = process.getuid?.()) {
  const key = folderKey(pluginRoot2, os);
  if (os === "win32") return `\\\\.\\pipe\\orca-conductor-${key}`;
  const own = import_node_path.posix.join(home, STATE_FOLDER, `${key}.sock`);
  return Buffer.byteLength(own) <= SOCKET_MAX ? own : `/tmp/orca-conductor-${uid ?? "user"}/${key}.sock`;
}
function socketOwner(path, uid = process.getuid?.()) {
  if (path.startsWith("\\\\")) return "own";
  try {
    const stat = (0, import_node_fs.lstatSync)(path);
    if (!stat.isSocket()) return "none";
    return uid === void 0 || stat.uid === uid ? "own" : "foreign";
  } catch {
    return "none";
  }
}
var unsafeStatePath = (path) => new Error(`Unsafe Conductor state path: ${path}; use a real directory`);
function stateStat(path) {
  try {
    return (0, import_node_fs.lstatSync)(path, { throwIfNoEntry: false });
  } catch {
    throw unsafeStatePath(path);
  }
}
function stateDirectory(path) {
  const stat = stateStat(path);
  if (stat && !stat.isDirectory()) throw unsafeStatePath(path);
  return stat;
}
function conductorStateRoot(home = (0, import_node_os.homedir)()) {
  const root = (0, import_node_path.join)(home, STATE_FOLDER);
  const stat = stateDirectory(root);
  if (stat) {
    const uid = process.getuid?.();
    if (uid !== void 0 && (stat.uid !== uid || (stat.mode & 63) !== 0)) throw unsafeStatePath(root);
    try {
      (0, import_node_fs.accessSync)(root, import_node_fs.constants.R_OK | import_node_fs.constants.X_OK);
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
function currentFile(home = (0, import_node_os.homedir)()) {
  return (0, import_node_path.join)(home, STATE_FOLDER, "current.json");
}
function runningSocket(home = (0, import_node_os.homedir)()) {
  try {
    conductorStateRoot(home);
    const file = currentFile(home);
    if (!validateStateFile(file)) return null;
    const written = JSON.parse((0, import_node_fs.readFileSync)(file, "utf8"));
    const path = process.platform === "win32" ? import_node_path.win32 : import_node_path.posix;
    if (typeof written?.pluginRoot !== "string" || !path.isAbsolute(written.pluginRoot)) return null;
    if (path === import_node_path.win32 && path.parse(written.pluginRoot).root.length < 2) return null;
    const expected = socketPath(written.pluginRoot, process.platform, home);
    return written.socket === expected ? expected : null;
  } catch {
    return null;
  }
}
function defaultConductorSockets(pluginRoot2, home = (0, import_node_os.homedir)()) {
  try {
    conductorStateRoot(home);
  } catch {
    return [null, null];
  }
  return [pluginRoot2 ? socketPath(pluginRoot2, process.platform, home) : null, runningSocket(home)];
}

// src/cli/orca-conductor.ts
function pluginRoot() {
  try {
    return (0, import_node_fs2.realpathSync)((0, import_node_path2.join)((0, import_node_path2.dirname)((0, import_node_fs2.realpathSync)(process.argv[1] ?? __filename)), ".."));
  } catch {
    return null;
  }
}
function socketsOf(named) {
  return [...new Set([named, process.env.ORCA_CONDUCTOR_SOCKET, ...defaultConductorSockets(pluginRoot())].filter((path) => !!path))];
}
async function reach(paths, request, timeoutMs, mutation) {
  for (const path of paths) {
    const owner = socketOwner(path);
    if (owner === "foreign") process.stderr.write(`orca-conductor: ${path} belongs to another user; not using it.
`);
    if (owner !== "own") continue;
    const answer = await send(path, request, timeoutMs, mutation);
    if (answer !== "unreachable") return { answer, path };
  }
  return null;
}
function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let text = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => text += chunk);
    process.stdin.on("end", () => resolve(text));
    process.stdin.on("error", () => resolve(text));
  });
}
function isIntakeMutationReply(reply, mutation) {
  if (!reply || typeof reply.text !== "string" || typeof reply.isError !== "boolean") return false;
  if (reply.exitCode !== void 0 && reply.exitCode !== (reply.isError ? 1 : 0)) return false;
  const data = reply.data;
  if (reply.isError && typeof data?.error === "string") return true;
  return mutation === "add" ? !reply.isError && typeof data?.request?.id === "string" && typeof data.request.title === "string" : Array.isArray(data?.results) && typeof data?.labelled === "number";
}
function send(path, request, timeoutMs, mutation) {
  return new Promise((resolve) => {
    const socket = (0, import_node_net.connect)(path);
    let buffer = "";
    let connected = false;
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setEncoding("utf8");
    socket.setTimeout(timeoutMs, () => finish("dropped"));
    socket.on("connect", () => {
      connected = true;
      socket.write(`${JSON.stringify(request)}
`);
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      try {
        const reply = JSON.parse(buffer.slice(0, end));
        finish(mutation && !isIntakeMutationReply(reply, mutation) ? "dropped" : reply);
      } catch {
        finish(mutation ? "dropped" : { text: "The plugin sent an answer that is not JSON.", isError: true });
      }
    });
    socket.on("error", () => finish(connected ? "dropped" : "unreachable"));
    socket.on("close", () => finish(connected ? "dropped" : "unreachable"));
  });
}
function intakeInvocation(args) {
  let action;
  let project;
  let details;
  let lookup = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === "--") {
      action ??= args[index + 1];
      break;
    }
    const flag = /^--([a-z][a-z-]*)(?:=(.*))?$/.exec(arg);
    if (!flag) {
      if (arg.startsWith("--details=")) details = arg.slice("--details=".length);
      else action ??= arg;
      continue;
    }
    const [, name, inline] = flag;
    if (name === "outcome") lookup = true;
    if (!["details", "kind", "goes-to", "project", "filter", "search", "limit", "outcome"].includes(name)) continue;
    const next = args[index + 1];
    const value = inline ?? (next !== void 0 && !next.startsWith("--") ? args[++index] : void 0);
    if (name === "project") project = value?.trim() || void 0;
    if (name === "details") details = value;
  }
  const mutation = !lookup && (action === "add" || action === "send") ? action : void 0;
  return { mutation, project, details };
}
async function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes("--json");
  let named;
  const args = [];
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index];
    if (item === "--json") continue;
    if (item === "--socket" && index + 1 < argv.length) {
      named = argv[++index];
      continue;
    }
    if (item.startsWith("--socket=")) {
      named = item.slice("--socket=".length);
      continue;
    }
    args.push(item);
  }
  const command = args.shift() ?? "help";
  const invocation = command.toLowerCase() === "intake" ? intakeInvocation(args) : void 0;
  const mutation = invocation?.mutation;
  const operationId = mutation ? (0, import_node_crypto2.randomUUID)() : void 0;
  let stdin;
  if (mutation === "add" && invocation?.details === "-") {
    stdin = await readStdin();
  } else if (command.toLowerCase() !== "intake") {
    const dash = args.indexOf("-");
    if (dash >= 0) args.splice(dash, 1, (await readStdin()).trim());
  }
  const paths = socketsOf(named);
  const valueOf = (flag) => {
    const at = args.indexOf(flag);
    return at >= 0 ? Number(args[at + 1]) : Number.NaN;
  };
  const asked = Number.isFinite(valueOf("--timeout")) ? valueOf("--timeout") : valueOf("--wait");
  const timeoutMs = ((Number.isFinite(asked) && asked > 0 ? asked : 540) + 120) * 1e3;
  const request = { command, input: { args, operationId, stdin }, terminalId: null, workspaceId: null, userDataPath: process.env.ORCA_USER_DATA_PATH ?? null, cwd: process.cwd(), client: true };
  const reached = await reach(paths, request, timeoutMs, mutation);
  if (!reached) {
    const message = "orca-conductor: Orca with the Conductor plugin is not running (open Orca and enable the plugin in Settings → Plugins).";
    process.stderr.write(json ? `${JSON.stringify({ ok: false, error: message })}
` : `${message}
`);
    return 2;
  }
  const { answer, path } = reached;
  if (answer === "dropped") {
    let message = `orca-conductor: the plugin stopped answering during "${command}" (Orca may have reloaded it).`;
    let data = {};
    if (mutation && operationId) {
      const quote = (arg) => `'${arg.replace(/'/g, "'\\''")}'`;
      const scope = invocation?.project ? ` --project=${quote(invocation.project)}` : "";
      const recoveryCommand = `cd -- ${quote(request.cwd)} && orca-conductor --socket ${quote(path)} intake ${mutation} --outcome ${quote(operationId)}${scope}`;
      const identity = mutation === "add" ? "attemptId" : "sendId";
      data = { [identity]: operationId, recoveryCommand };
      message += `
The outcome is unknown (${identity}: ${operationId}). Do not resubmit. Look it up:
  ${recoveryCommand}`;
    } else {
      message += " Check with `orca-conductor sessions` before trying again.";
    }
    process.stderr.write(json ? `${JSON.stringify({ ok: false, error: message, ...data })}
` : `${message}
`);
    return 3;
  }
  if (json) process.stdout.write(`${JSON.stringify({ ok: !answer.isError, ...answer.data ?? { text: answer.text } }, null, 2)}
`);
  else (answer.isError ? process.stderr : process.stdout).write(answer.text.endsWith("\n") ? answer.text : `${answer.text}
`);
  return answer.exitCode ?? (answer.isError ? 1 : 0);
}
main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`orca-conductor: ${String(error)}
`);
    process.exit(1);
  }
);
