// `agent-team`: how the lead and members reach the plugin from their shell. It sends one request to the plugin's worker
// over its socket, prints the answer and exits non-zero on an error.
//   agent-team <command> '<json>'      agent-team <command> - <<'JSON' ... JSON      agent-team help [command]
import { realpathSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { callerFromStatus, callerHandle, sharedCallerProblem, sharedToolCaller } from "../shared/agents";
import { EVIDENCE_USAGE, parseEvidenceArgs } from "../shared/evidence";
import { jsonInputProblem } from "../shared/json";
import { LEAD_TOOLS, MEMBER_TOOLS, TEAM_BIN } from "../shared/modes";
import { defaultConductorSockets, socketOwner } from "../shared/paths";
import { runOrca } from "./orca-cli";

function pluginRoot(): string {
  const here = dirname(realpathSync(process.argv[1] ?? __filename));
  return realpathSync(join(here, ".."));
}

function readStdin(waitMs: number): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let text = "";
    let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => finish(), waitMs);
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
      timer = setTimeout(finish, 2000);
    });
    process.stdin.on("end", finish);
    process.stdin.on("error", finish);
  });
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const name = args[0];
  const command = !name || name === "--help" || name === "-h" ? "help" : name;
  const rest = args.slice(1);
  let input: unknown = {};
  let problem: string | null = null;
  const parse = (text: string): unknown => {
    const trimmed = text.trim();
    if (!trimmed) return {};
    try {
      return JSON.parse(trimmed);
    } catch (error) {
      // Meant as JSON but broken (often by the shell): say what and where, rather than passing it on as text.
      if (command !== "help" && /^[[{]/.test(trimmed)) problem = jsonInputProblem(trimmed, error);
      // Plain words: a help topic, or text for the command.
      return command === "help" ? { command: trimmed } : { text: trimmed, message: trimmed, result: trimmed };
    }
  };
  if (command === "evidence") {
    try {
      input = parseEvidenceArgs(rest.length && rest[0] !== "-" ? rest : [await readStdin(rest[0] === "-" ? 30_000 : 400)], process.cwd());
    } catch {
      problem = EVIDENCE_USAGE;
    }
  } else if (command === "task" && rest[0] === "done") {
    const [, id, ...flags] = rest;
    const values = new Map<string, string>();
    for (let i = 0; i < flags.length; i += 2) {
      const flag = flags[i], value = flags[i + 1];
      if (!["--attempt", "--result", "--verdict"].includes(flag) || values.has(flag) || !value || value.startsWith("--")) {
        problem = "Invalid task done flag or missing value.";
        break;
      }
      values.set(flag, value);
    }
    if (!id || !values.has("--result")) problem = "Usage: agent-team task done <id> --result <text> [--attempt <binding>] [--verdict pass|fail]";
    input = { action: "done", id, result: values.get("--result"), attempt: values.get("--attempt"), verdict: values.get("--verdict") };
  } else if (rest.length && rest[0] !== "-") input = parse(rest.join(" "));
  else input = parse(await readStdin(rest[0] === "-" ? 30_000 : 400));
  if (problem) {
    process.stderr.write(`agent-team ${command}: ${problem}\n`);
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
      "",
    ].join("\n"));
    return 0;
  }
  // A terminal's handle, or the chat whose shell runs this (ORCA_AGENT_SESSION_ID names it).
  let terminalId = callerHandle(process.env);
  const shared = sharedToolCaller(process.env);
  if (shared) {
    // A chat in a tool process several chats share (antigravity, Hermes) carries a token instead: `orca status` in this
    // shell trades it with Orca and reports the chat it names. The token is left in place, so the Orca commands this
    // runs for the plugin (runOrca) trade it again as the same chat.
    const status = await runOrca(["status"], 30_000);
    terminalId = status.ok ? callerFromStatus(status.result) : null;
    // check-team only reads a file and needs no caller; the worker still wants some handle, so it gets a stand-in.
    if (!terminalId && command === "check-team") terminalId = "shared-tool-process-unresolved";
    if (!terminalId) {
      process.stderr.write(`${sharedCallerProblem(shared.provider, status.ok ? null : status.error)}\n`);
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
    protocol: 2,
  };
  // The launch hook's explicit socket, this bundle's socket, then the active worker's discovery record.
  const paths = [...new Set([process.env.AGENT_TEAM_SOCKET, ...defaultConductorSockets(pluginRoot())].filter((path): path is string => !!path))];
  const warned = new Set<string>();
  const reach = async (): Promise<Outcome> => {
    for (const path of paths) {
      const owner = socketOwner(path);
      if (owner === "foreign" && !warned.has(path)) {
        warned.add(path);
        process.stderr.write(`agent-team: ${path} belongs to another user; not using it.\n`);
      }
      if (owner !== "own") continue;
      const outcome = await send(path, request);
      if (outcome.kind !== "unreachable") return outcome;
    }
    return { kind: "unreachable" };
  };
  // Reading commands are safe to send again when the plugin restarted under them (Orca reloads it on updates).
  const safe = new Set(["help", "status", "wait", "board", "read"]);
  for (let attempt = 0; ; attempt += 1) {
    const outcome = await reach();
    if (outcome.kind === "reply") {
      (outcome.isError ? process.stderr : process.stdout).write(outcome.text.endsWith("\n") ? outcome.text : `${outcome.text}\n`);
      return outcome.exitCode ?? (outcome.isError ? 1 : 0);
    }
    const retry = safe.has(command) && attempt < 8;
    if (outcome.kind === "dropped" && retry) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      continue;
    }
    if (outcome.kind === "unreachable" && retry && attempt < 4) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      continue;
    }
    if (outcome.kind === "dropped") {
      process.stderr.write(`agent-team: the plugin restarted while running "${command}". It may or may not have been done: run \`agent-team status\` to check before trying again.\n`);
      return 3;
    }
    process.stderr.write("agent-team: the Conductor plugin is not running in Orca (enable it in Settings → Plugins), so the team can't be reached.\n");
    return 2;
  }
}

type Outcome = { kind: "reply"; text: string; isError: boolean; exitCode?: number } | { kind: "dropped" } | { kind: "unreachable" };

/** One request over the socket: the plugin's reply, the connection dropped before one, or no plugin listening. */
function send(path: string, request: unknown): Promise<Outcome> {
  return new Promise((resolve) => {
    const socket = connect(path);
    let buffer = "";
    let reply: { text: string; isError: boolean; exitCode?: number } | null = null;
    let connected = false;
    socket.setEncoding("utf8");
    socket.setTimeout(620_000, () => {
      socket.destroy();
      resolve({ kind: "dropped" });
    });
    socket.on("connect", () => {
      connected = true;
      socket.write(JSON.stringify(request) + "\n");
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (!line.trim()) continue;
        let message: { kind?: string; id?: number; args?: string[]; timeoutMs?: number; text?: string; isError?: boolean; exitCode?: number };
        try {
          message = JSON.parse(line);
        } catch {
          continue;
        }
        if (message.kind === "exec" && typeof message.id === "number" && Array.isArray(message.args)) {
          const id = message.id;
          void runOrca(message.args, message.timeoutMs ?? 120_000).then((answer) => {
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
          const last = JSON.parse(buffer) as { text: string; isError: boolean; exitCode?: number };
          if (typeof last.text === "string") reply = { text: last.text, isError: last.isError === true, exitCode: last.exitCode };
        } catch {
          // Not a reply.
        }
      }
      if (reply) resolve({ kind: "reply", ...reply });
      else resolve(connected ? { kind: "dropped" } : { kind: "unreachable" });
    });
    socket.on("error", () => undefined);
  });
}

void main().then((code) => process.exit(code));
