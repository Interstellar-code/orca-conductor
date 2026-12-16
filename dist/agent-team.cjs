"use strict";

// src/cli/agent-team.ts
var import_node_fs3 = require("node:fs");
var import_node_net = require("node:net");
var import_node_path3 = require("node:path");

// src/shared/agents.ts
var CHAT_AGENTS = /* @__PURE__ */ new Set(["claude", "codex", "omp", "grok", "cursor", "kimi", "copilot"]);
var CHAT_OFFERED = /* @__PURE__ */ new Set([...CHAT_AGENTS, "opencode", "dsh"]);
var CHAT_HANDLE_PREFIX = "structured-agent-session-";
function callerHandle(env) {
  if (env.ORCA_TERMINAL_HANDLE) return env.ORCA_TERMINAL_HANDLE;
  if (env.ORCA_AGENT_SESSION_ID) return `${CHAT_HANDLE_PREFIX}${env.ORCA_AGENT_SESSION_ID}`;
  return null;
}
function sharedToolCaller(env) {
  if (callerHandle(env)) return null;
  const provider = env.ORCA_SHARED_TOOL_PROCESS_PROVIDER?.trim() || null;
  if (provider || env.ORCA_AGENT_SESSION_TOOL_TOKEN?.trim()) return { provider };
  return null;
}
function callerFromStatus(result) {
  const caller = result?.caller;
  if (!caller || typeof caller !== "object" || caller.refusal || caller.live === false) return null;
  const id = typeof caller.orcaSessionId === "string" ? caller.orcaSessionId.trim() : "";
  return id ? `${CHAT_HANDLE_PREFIX}${id}` : null;
}
function sharedCallerProblem(provider, detail) {
  const agent = provider ?? "this agent";
  const why = detail ? ` (${detail.replace(/\s+/g, " ").trim()})` : "";
  return `agent-team: Orca runs this chat in a tool process several chats share (${provider ? `ORCA_SHARED_TOOL_PROCESS_PROVIDER=${provider}` : "ORCA_AGENT_SESSION_TOOL_TOKEN"}), and Orca could not tell which chat ran agent-team${why}, so nothing was sent to the team. Start ${agent} in a terminal, not a chat (for a team role, "surface": "terminal"), and start the session again.`;
}

// src/shared/json.ts
function jsonInputProblem(text, error) {
  const message = (error instanceof Error ? error.message : String(error)).replace(/\.$/, "");
  const at = /at position (\d+)/.exec(message);
  const lines = [`The input is not valid JSON: ${message}`];
  if (at) {
    const position = Math.min(Number(at[1]), text.length);
    const before = text.slice(0, position);
    const line = before.split("\n").length;
    const column = position - before.lastIndexOf("\n");
    if (!/line \d+ column \d+/.test(message)) lines[0] += ` (line ${line} column ${column})`;
    const source = text.split("\n")[line - 1] ?? "";
    const start = Math.max(0, column - 41);
    lines.push(`  ${source.slice(start, start + 80)}`, `  ${" ".repeat(column - 1 - start)}^`);
  }
  lines[0] += ".";
  lines.push("Check how your shell passed it: inside '…' a single quote ends the argument, and a backslash in a JSON string is written twice (\\\\). Long input is safest on stdin, in a quoted heredoc: <command> - <<'JSON' … JSON.");
  return lines.join("\n");
}

// src/shared/modes.ts
var COLLAB_MODES = ["team", "delegation"];
var TEAM_MODES = ["auto", ...COLLAB_MODES, "none"];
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
function orcaCliName(os = process.platform) {
  return os === "win32" ? "orca.exe" : "orca";
}
function commandLineTooLong(error, os = process.platform) {
  return os === "win32" && error?.code === "ENAMETOOLONG" ? "The prompt is too long for a Windows command line (about 32,000 characters at most); shorten it." : null;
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

// src/cli/orca-cli.ts
var import_node_child_process = require("node:child_process");
var import_node_fs2 = require("node:fs");
var import_node_path2 = require("node:path");
function orcaCli() {
  if (process.env.ORCA_CLI_COMMAND && (0, import_node_fs2.existsSync)(process.env.ORCA_CLI_COMMAND)) return process.env.ORCA_CLI_COMMAND;
  const beside = process.env.ORCA_CLI_BIN_DIR ? (0, import_node_path2.join)(process.env.ORCA_CLI_BIN_DIR, orcaCliName()) : null;
  if (beside && (0, import_node_fs2.existsSync)(beside)) return beside;
  return "orca";
}
function runOrca(args, timeoutMs) {
  return new Promise((resolve) => {
    try {
      (0, import_node_child_process.execFile)(orcaCli(), [...args, "--json"], { env: process.env, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
        let parsed = null;
        try {
          const text = String(stdout).trim();
          parsed = JSON.parse(text.startsWith("{") ? text : text.slice(text.lastIndexOf("\n{") + 1));
        } catch {
          parsed = null;
        }
        if (parsed?.ok) return resolve({ ok: true, result: parsed.result });
        resolve({ ok: false, error: parsed?.error?.message ?? (String(stderr).trim() || error?.message || "orca CLI failed"), code: parsed?.error?.code });
      });
    } catch (error) {
      const failure = error;
      resolve({ ok: false, error: commandLineTooLong(failure) ?? (failure.message || "orca CLI failed") });
    }
  });
}

// src/cli/agent-team.ts
function pluginRoot() {
  const here = (0, import_node_path3.dirname)((0, import_node_fs3.realpathSync)(process.argv[1] ?? __filename));
  return (0, import_node_fs3.realpathSync)((0, import_node_path3.join)(here, ".."));
}
function readStdin(waitMs) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let text = "";
    let timer = setTimeout(() => finish(), waitMs);
    const finish = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      process.stdin.pause();
      resolve(text);
    };
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      text += chunk;
      if (timer) clearTimeout(timer);
      timer = setTimeout(finish, 2e3);
    });
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}
async function main() {
  const args = process.argv.slice(2);
  const name = args[0];
  const command = !name || name === "--help" || name === "-h" ? "help" : name;
  const rest = args.slice(1);
  let input = {};
  let problem = null;
  const parse = (text) => {
    const trimmed = text.trim();
    if (!trimmed) return {};
    try {
      return JSON.parse(trimmed);
    } catch (error) {
      if (command !== "help" && /^[[{]/.test(trimmed)) problem = jsonInputProblem(trimmed, error);
      return command === "help" ? { command: trimmed } : { text: trimmed, message: trimmed, result: trimmed };
    }
  };
  if (rest.length && rest[0] !== "-") input = parse(rest.join(" "));
  else input = parse(await readStdin(rest[0] === "-" ? 3e4 : 400));
  if (problem) {
    process.stderr.write(`agent-team ${command}: ${problem}
`);
    return 1;
  }
  if (command === "help" && !(input && typeof input === "object" && "command" in input && typeof input.command === "string" && input.command)) {
    process.stdout.write([
      `Usage: ${TEAM_BIN} <command> '<json>' (or pass JSON on stdin)`,
      "",
      "Lead commands:",
      ...Object.values(LEAD_TOOLS).map((tool) => `  ${tool}`),
      "",
      "Member commands:",
      ...Object.values(MEMBER_TOOLS).map((tool) => `  ${tool}`),
      "",
      `  ${TEAM_BIN} check-team <path>   Validate a team file.`,
      `  ${TEAM_BIN} help <command>    Show command fields (requires Orca).`,
      ""
    ].join("\n"));
    return 0;
  }
  let terminalId = callerHandle(process.env);
  const shared = sharedToolCaller(process.env);
  if (shared) {
    const status = await runOrca(["status"], 3e4);
    terminalId = status.ok ? callerFromStatus(status.result) : null;
    if (!terminalId && command === "check-team") terminalId = "shared-tool-process-unresolved";
    if (!terminalId) {
      process.stderr.write(`${sharedCallerProblem(shared.provider, status.ok ? null : status.error)}
`);
      return 1;
    }
  }
  const request = {
    command,
    input,
    terminalId,
    workspaceId: process.env.ORCA_WORKSPACE_ID ?? process.env.ORCA_WORKTREE_ID ?? null,
    userDataPath: process.env.ORCA_USER_DATA_PATH ?? null,
    cwd: process.cwd(),
    // This command can run Orca's CLI for the plugin, as this agent (see runOrca).
    protocol: 2
  };
  const paths = [...new Set([process.env.AGENT_TEAM_SOCKET, ...defaultConductorSockets(pluginRoot())].filter((path) => !!path))];
  const warned = /* @__PURE__ */ new Set();
  const reach = async () => {
    for (const path of paths) {
      const owner = socketOwner(path);
      if (owner === "foreign" && !warned.has(path)) {
        warned.add(path);
        process.stderr.write(`agent-team: ${path} belongs to another user; not using it.
`);
      }
      if (owner !== "own") continue;
      const outcome = await send(path, request);
      if (outcome.kind !== "unreachable") return outcome;
    }
    return { kind: "unreachable" };
  };
  const safe = /* @__PURE__ */ new Set(["help", "status", "wait", "board", "read"]);
  for (let attempt = 0; ; attempt += 1) {
    const outcome = await reach();
    if (outcome.kind === "reply") {
      (outcome.isError ? process.stderr : process.stdout).write(outcome.text.endsWith("\n") ? outcome.text : `${outcome.text}
`);
      return outcome.exitCode ?? (outcome.isError ? 1 : 0);
    }
    const retry = safe.has(command) && attempt < 8;
    if (outcome.kind === "dropped" && retry) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      continue;
    }
    if (outcome.kind === "unreachable" && retry && attempt < 4) {
      await new Promise((resolve) => setTimeout(resolve, 2e3));
      continue;
    }
    if (outcome.kind === "dropped") {
      process.stderr.write(`agent-team: the plugin restarted while running "${command}". It may or may not have been done: run \`agent-team status\` to check before trying again.
`);
      return 3;
    }
    process.stderr.write("agent-team: the Conductor plugin is not running in Orca (enable it in Settings → Plugins), so the team can't be reached.\n");
    return 2;
  }
}
function send(path, request) {
  return new Promise((resolve) => {
    const socket = (0, import_node_net.connect)(path);
    let buffer = "";
    let reply = null;
    let connected = false;
    socket.setEncoding("utf8");
    socket.setTimeout(62e4, () => {
      socket.destroy();
      resolve({ kind: "dropped" });
    });
    socket.on("connect", () => {
      connected = true;
      socket.write(JSON.stringify(request) + "\n");
    });
    socket.on("data", (chunk) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line.trim()) continue;
        let message;
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.kind === "exec" && typeof message.id === "number" && Array.isArray(message.args)) {
          const id = message.id;
          void runOrca(message.args, message.timeoutMs ?? 12e4).then((answer) => {
            if (!socket.destroyed) socket.write(JSON.stringify({ kind: "exec-result", id, ...answer }) + "\n");
          });
        } else if (typeof message.text === "string") {
          reply = { text: message.text, isError: message.isError === true, exitCode: message.exitCode };
        }
      }
    });
    socket.on("close", () => {
      if (!reply && buffer.trim()) {
        try {
          const last = JSON.parse(buffer);
          if (typeof last.text === "string") reply = { text: last.text, isError: last.isError === true, exitCode: last.exitCode };
        } catch {
        }
      }
      if (reply) resolve({ kind: "reply", ...reply });
      else resolve(connected ? { kind: "dropped" } : { kind: "unreachable" });
    });
    socket.on("error", () => void 0);
  });
}
void main().then((code) => process.exit(code));
