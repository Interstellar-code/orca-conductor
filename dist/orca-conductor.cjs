"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/cli/orca-conductor.ts
var orca_conductor_exports = {};
__export(orca_conductor_exports, {
  ownerTerminalAllowed: () => ownerTerminalAllowed,
  requestOwnerAction: () => requestOwnerAction
});
module.exports = __toCommonJS(orca_conductor_exports);
var import_node_crypto2 = require("node:crypto");
var import_node_fs2 = require("node:fs");
var import_node_net = require("node:net");
var import_node_path2 = require("node:path");
var import_promises = require("node:readline/promises");
var import_node_stream = require("node:stream");

// package.json
var version = "0.15.12";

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

// src/shared/client-help.ts
var CLIENT_BIN = "orca-conductor";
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
  ${CLIENT_BIN} status <lead>                    A session: mode, run, members, pending brief, open question, last reply
  ${CLIENT_BIN} wait <lead> [--timeout seconds]  Wait until the lead stops working (default 540 s): it replied,
                                                 a brief waits for a person to confirm it, or it needs a permission.
                                                 A question from the lead to you ends the wait at once
  ${CLIENT_BIN} say <lead> <message>             Send the lead a message, as the person it works for;
                                                 it also answers the lead's open question
  ${CLIENT_BIN} confirm <lead>                   Confirm the brief and task plan waiting in team mode (as the panel's Confirm)
  ${CLIENT_BIN} approve <plan> [--phase <k>] [--entry <ref>] [--ttl 4h] [--project <id|path>]
  ${CLIENT_BIN} approve --list [--project <id|path>]  List approval records in the selected project
  ${CLIENT_BIN} revoke <id> | undo <id> [--project <id|path>]
                                                 In an owner terminal, enter the code shown in the Conductor panel
  ${CLIENT_BIN} approvals [--filter all|plans|ui|escalations] [--project <id|path> | --all-projects] [--limit n]
  ${CLIENT_BIN} approvals show <card-id>              Read one card in the same project scope
  ${CLIENT_BIN} approvals approve <card-id> [--revision <r>]
  ${CLIENT_BIN} approvals send-back <card-id> --note <text|->
  ${CLIENT_BIN} approvals retry <card-id> [--model <agent:model>]
  ${CLIENT_BIN} approvals take-over <card-id>
  ${CLIENT_BIN} approvals answer <card-id> yes|no
  ${CLIENT_BIN} approvals route <card-id> <workstream>[/<block>]
  ${CLIENT_BIN} approvals undo                       Undo the last eligible action
                                                 Changes need the panel-shown code in an owner terminal
  ${CLIENT_BIN} decisions list [--outcome decided|advice|sent-to-you|no-answer] [--limit n] [--all] [--json]
  ${CLIENT_BIN} decisions undo <id>                  Undo a Jev decision with the sidebar code in an owner terminal
  ${CLIENT_BIN} mode <lead> <auto|team|delegation|none>   Switch the session's mode (until auto has chosen)
  ${CLIENT_BIN} items [--status <status>] [--kind <kind>] [--project <path>] [--limit <n>]
                                                 Work items: label, status, title, stage, project, runs
  ${CLIENT_BIN} events [--limit <n>] [--item <id>] [--run <id>] [--kind <kind>] [--before <id>]
                                                 Factory events: kind, text, item and run, newest first
  ${CLIENT_BIN} digest [--send] [--json]         Print the latest digest; --send builds and queues one now
  ${CLIENT_BIN} commands list [--project <id|path>] [--json]
                                                 Named commands: id, name, scope, last result and use count
  ${CLIENT_BIN} skills [--project <id|path>] [--json]
                                                 Show scanned skills and MCP servers, with project assignments if selected
  ${CLIENT_BIN} skills rescan [--project <id|path>] [--json]
                                                 Refresh and show the machine's skills and MCP server scan
  ${CLIENT_BIN} limits [--json]                  List this machine's active model limits, earliest expiry first
  ${CLIENT_BIN} limits clear <model|key>         Clear one limit by its exact launch model or agent:model key
                                                 Model aliases are not merged
  ${CLIENT_BIN} factory settings [--project <id|path>]  Read the project's current factory settings
  ${CLIENT_BIN} factory status|pause [--project <id|path>]  Read or pause one factory
  ${CLIENT_BIN} factory summary [--project <id|path> | --all-projects]  Read the factory header counts
  ${CLIENT_BIN} factory pause --owner [--project <id|path>]   Pause with the one-time owner code and record verified CLI attribution
  ${CLIENT_BIN} factory resume [--project <id|path>]   Resume with the one-time owner code shown in the panel
  ${CLIENT_BIN} factory pending [--project <id|path>]   Check actionable intake without listing it
                                                 Exits 4 when there is no actionable work and no overriding error.
  ${CLIENT_BIN} intake add "<title>" [--details <text|->] [--kind feature|bug|chore] [--goes-to conductor|<workstream>/<block>] [--open-issue] [--project <id|path>]
  ${CLIENT_BIN} intake resume <request-id> [--project <id|path>]   Resume the original open-issue request, not a second Add
  ${CLIENT_BIN} intake abandon <request-id> --project <id|path>    Stop reconciling an unresolved create; the GitHub issue may exist
  ${CLIENT_BIN} intake issues [--filter not-in|in|all] [--search <title>] [--limit <n>] [--project <id|path>]
  ${CLIENT_BIN} intake send <n…> [--project <id|path>]   Add the factory label to open issues
  ${CLIENT_BIN} intake add|send --outcome <id> [--project <id|path>]   Look up the original operation without resubmitting
  ${CLIENT_BIN} intake pending [--project <id|path> | --all-projects]
                                                 Exits 4 when there is no actionable work and no overriding error.
  ${CLIENT_BIN} intake sweep [--project <id|path>]
                                                 Sweep exits 1 if it reports any errors, even when skipped.
                                                 Otherwise it exits 4 if skipped (e.g. paused, quiet hours, off, busy or receipt-unwired), or 0 if completed, even with zero items.
  ${CLIENT_BIN} intake route <id> <workstream>[/<block>] | --auto [--project <id|path>]
                                                 Route with a one-time code from the Conductor panel
  ${CLIENT_BIN} routing list [--project <id|path> | --all-projects]
  ${CLIENT_BIN} routing test [--label <a,b>] [--kind feature|bug|chore] [--files <p,q>] [--project <id|path>]
  ${CLIENT_BIN} intake automations [--create] [--project <id|path>]
  ${CLIENT_BIN} workstreams list|check [<id>]|presets|install <preset> [--as <id>] [--project <id|path>]
                                                 List, check or install project flows without overwriting existing files
  ${CLIENT_BIN} workstreams show [<id>] [--project <id|path> | --all-projects] [--json]
                                                 Show stages, live item counts and flow problems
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

// src/shared/text.ts
function stringifyStrict(value, space) {
  return JSON.stringify(value, (_key, entry) => typeof entry === "string" ? entry.replace(new RegExp("\\p{Surrogate}", "gu"), "�") : entry, space);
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
function ownerTerminalAllowed(isTTY, env) {
  return isTTY && !callerHandle(env) && !sharedToolCaller(env) && env.AGENT_TEAM_SOCKET === void 0;
}
var terminalRefusal = (code, message) => ({
  isError: true,
  text: `${code}: ${message}`,
  data: { ok: false, code, error: message }
});
async function requestOwnerAction(input, io) {
  const opened = await io.send("owner-action-request", input);
  if (typeof opened === "string" || opened.isError) return opened;
  const data = opened.data;
  if (!data || typeof data.requestId !== "string" || typeof data.expiresAt !== "string" || !Number.isFinite(Date.parse(data.expiresAt))) {
    return terminalRefusal("GRANT_REQUEST_EXPIRED", "Open a new request and check the Conductor panel.");
  }
  const digest = typeof data.digest === "string" && /^sha256:[0-9a-f]{8}$/.test(data.digest) ? ` (${data.digest})` : "";
  io.report(`This request needs the one-time code shown in the Conductor panel${digest}.`);
  for (let attempt = 0; ; attempt++) {
    const code = await io.prompt(data.expiresAt);
    if (code === null) return terminalRefusal("GRANT_REQUEST_EXPIRED", "No code was entered. Open a new request if needed.");
    const answer = await io.send("owner-action-redeem", { requestId: data.requestId, code });
    if (typeof answer === "string" || !answer.isError || attempt === 2 || answer.data?.code !== "GRANT_CODE_INVALID") {
      return answer;
    }
    io.report("The code was not accepted. Check the code in the Conductor panel.");
  }
}
async function promptOwnerCode(expiresAt) {
  const remaining = Date.parse(expiresAt) - Date.now();
  if (remaining <= 0) return null;
  const quiet = new import_node_stream.Writable({ write(_chunk, _encoding, done) {
    done();
  } });
  const reader = (0, import_promises.createInterface)({ input: process.stdin, output: quiet, terminal: true, historySize: 0 });
  const abort = new AbortController();
  reader.once("SIGINT", () => abort.abort());
  reader.once("close", () => abort.abort());
  const timer = setTimeout(() => abort.abort(), Math.min(remaining, 12e4));
  process.stderr.write("Code: ");
  try {
    return (await reader.question("", { signal: abort.signal })).trim();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    reader.close();
    process.stderr.write("\n");
  }
}
async function promptOwnerNote() {
  const reader = (0, import_promises.createInterface)({ input: process.stdin, output: process.stderr, terminal: true });
  try {
    return (await reader.question("Send back note: ")).trim();
  } finally {
    reader.close();
  }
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
  return { action, mutation, project, details };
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
  const verb = command.trim().toLowerCase();
  if (!verb || verb === "help" || verb === "--help" || verb === "-h") {
    const help = `${CLIENT_HELP}

  ${CLIENT_BIN} version | --version               Print this CLI bundle's version (works offline)`;
    process.stdout.write(`${json ? JSON.stringify({ ok: true, help }, null, 2) : help}
`);
    return 0;
  }
  if (verb === "version" || verb === "--version") {
    process.stdout.write(`${json ? JSON.stringify({ ok: true, version }, null, 2) : version}
`);
    return 0;
  }
  const invocation = verb === "intake" ? intakeInvocation(args) : void 0;
  const approvalsAction = verb === "approvals" && ["approve", "send-back", "retry", "take-over", "undo", "answer", "route"].includes(args[0]);
  const decisionUndo = verb === "decisions" && args[0] === "undo";
  const pinnedAction = approvalsAction || decisionUndo;
  const ownerVerb = decisionUndo ? "decisions" : approvalsAction ? "approvals" : invocation?.action === "route" ? "intake-route" : verb === "factory" && args[0] === "resume" ? "factory-resume" : verb === "factory" && args[0] === "pause" && args.includes("--owner") ? "factory-pause" : verb === "approve" || verb === "revoke" || verb === "undo" ? verb : null;
  if (ownerVerb && !ownerTerminalAllowed(process.stdin.isTTY === true, process.env)) {
    const refusal = terminalRefusal("GRANT_FORBIDDEN", "Use an interactive owner terminal outside an Orca agent session.");
    process.stderr.write(json ? `${JSON.stringify(refusal.data)}
` : `${refusal.text}
`);
    return 1;
  }
  const mutation = invocation?.mutation;
  const operationId = mutation ? (0, import_node_crypto2.randomUUID)() : void 0;
  let stdin;
  if (mutation === "add" && invocation?.details === "-") {
    stdin = await readStdin();
  } else if (approvalsAction && args[0] === "send-back") {
    const note = args.indexOf("--note");
    const inline = args.indexOf("--note=-");
    if (inline >= 0) args[inline] = `--note=${await promptOwnerNote()}`;
    else if (note >= 0 && args[note + 1] === "-") args.splice(note, 2, `--note=${await promptOwnerNote()}`);
  } else if (verb !== "intake" && verb !== "approvals") {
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
  let approvalSocket;
  const wire = async (cmd, input) => {
    const res = await reach(approvalSocket ? [approvalSocket] : paths, {
      command: cmd,
      input,
      terminalId: null,
      workspaceId: null,
      userDataPath: process.env.ORCA_USER_DATA_PATH ?? null,
      cwd: process.cwd(),
      client: true
    }, timeoutMs);
    if (pinnedAction && res) approvalSocket = res.path;
    return res ? res.answer : pinnedAction && cmd === "owner-action-redeem" ? "dropped" : "unreachable";
  };
  const separator = args.indexOf("--");
  const list = args.indexOf("--list");
  const request = { command, input: verb === "intake" ? { args, operationId, stdin } : { args }, terminalId: null, workspaceId: null, userDataPath: process.env.ORCA_USER_DATA_PATH ?? null, cwd: process.cwd(), client: true };
  let reached;
  if (verb === "approve" && list >= 0 && (separator < 0 || list < separator)) {
    const answer2 = await wire("approval-records", { args: args.filter((_arg, index) => index !== list) });
    reached = answer2 === "unreachable" ? null : { answer: answer2, path: "" };
  } else if (ownerVerb) {
    const answer2 = await requestOwnerAction({ verb: ownerVerb, args }, {
      send: wire,
      prompt: promptOwnerCode,
      report: (text) => process.stderr.write(`${text}
`)
    });
    reached = answer2 === "unreachable" ? null : { answer: answer2, path: "" };
  } else {
    reached = await reach(paths, request, timeoutMs, mutation);
  }
  if (!reached) {
    const message = "orca-conductor: Orca with the Conductor plugin is not running (open Orca and enable the plugin in Settings → Plugins).";
    const data = pinnedAction ? { ok: false, error: "transport-failed", message } : { ok: false, error: message };
    process.stderr.write(json ? `${stringifyStrict(data)}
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
    } else if (decisionUndo) {
      message += " The outcome is unknown. Check `orca-conductor decisions list --all` before trying again.";
    } else if (approvalsAction) {
      message += ` The outcome is unknown. Refresh the approvals queue before trying again.`;
    } else {
      message += " Check with `orca-conductor sessions` before trying again.";
    }
    process.stderr.write(json ? `${stringifyStrict(pinnedAction ? { ok: false, error: "transport-failed", message } : { ok: false, error: message, ...data })}
` : `${message}
`);
    return 3;
  }
  const exactView = !answer.isError && (verb === "approvals" && !approvalsAction || verb === "factory" && args[0] === "summary" || verb === "decisions" && (args[0] === "list" || decisionUndo));
  if (json) process.stdout.write(`${stringifyStrict(exactView ? answer.data : { ok: !answer.isError, ...answer.data ?? { text: answer.text } }, 2)}
`);
  else (answer.isError ? process.stderr : process.stdout).write(answer.text.endsWith("\n") ? answer.text : `${answer.text}
`);
  return answer.exitCode ?? (answer.isError ? 1 : 0);
}
if (typeof require !== "undefined" && require.main === module) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`orca-conductor: ${String(error)}
`);
      process.exit(1);
    }
  );
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  ownerTerminalAllowed,
  requestOwnerAction
});
