// `orca-conductor`: drives the Conductor plugin in Orca from any shell, for other agents and people (see
// worker/client.ts for the commands). It sends one request to the plugin's worker over its socket and prints the answer.
//   orca-conductor <command> [arguments] [--json]      orca-conductor help
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { version } from "../../package.json";
import { callerHandle, sharedToolCaller } from "../shared/agents";
import { CLIENT_BIN, CLIENT_HELP } from "../shared/client-help";
import type { ShimResponse } from "../shared/ipc";
import { defaultConductorSockets, socketOwner } from "../shared/paths";
import { stringifyStrict } from "../shared/text";

function pluginRoot(): string | null {
  try {
    return realpathSync(join(dirname(realpathSync(process.argv[1] ?? __filename)), ".."));
  } catch {
    return null;
  }
}

/**
 * Where the worker may listen, in order: the socket named (--socket, $ORCA_CONDUCTOR_SOCKET), this plugin folder's, and
 * the one the running plugin wrote down.
 */
function socketsOf(named: string | undefined): string[] {
  return [...new Set([named, process.env.ORCA_CONDUCTOR_SOCKET, ...defaultConductorSockets(pluginRoot())].filter((path): path is string => !!path))];
}

type TerminalReply = ShimResponse | "unreachable" | "dropped";
interface OwnerTerminalIO {
  send(command: string, input: unknown): Promise<TerminalReply>;
  prompt(expiresAt: string): Promise<string | null>;
  report(text: string): void;
}

export function ownerTerminalAllowed(isTTY: boolean, env: NodeJS.ProcessEnv): boolean {
  return isTTY && !callerHandle(env) && !sharedToolCaller(env) && env.AGENT_TEAM_SOCKET === undefined;
}

const terminalRefusal = (code: "GRANT_FORBIDDEN" | "GRANT_REQUEST_EXPIRED", message: string): ShimResponse => ({
  isError: true, text: `${code}: ${message}`, data: { ok: false, code, error: message },
});

/** Reused by owner verbs: only the frozen request id and interactive code cross on redemption. */
export async function requestOwnerAction(input: unknown, io: OwnerTerminalIO): Promise<TerminalReply> {
  const opened = await io.send("owner-action-request", input);
  if (typeof opened === "string" || opened.isError) return opened;
  const data = opened.data as { requestId?: unknown; expiresAt?: unknown; digest?: unknown } | undefined;
  if (!data || typeof data.requestId !== "string" || typeof data.expiresAt !== "string" || !Number.isFinite(Date.parse(data.expiresAt))) {
    return terminalRefusal("GRANT_REQUEST_EXPIRED", "Open a new request and check the Conductor panel.");
  }
  const digest = typeof data.digest === "string" && /^sha256:[0-9a-f]{8}$/.test(data.digest) ? ` (${data.digest})` : "";
  io.report(`This request needs the one-time code shown in the Conductor panel${digest}.`);
  for (let attempt = 0; ; attempt++) {
    const code = await io.prompt(data.expiresAt);
    if (code === null) return terminalRefusal("GRANT_REQUEST_EXPIRED", "No code was entered. Open a new request if needed.");
    const answer = await io.send("owner-action-redeem", { requestId: data.requestId, code });
    if (typeof answer === "string" || !answer.isError || attempt === 2 || (answer.data as { code?: string } | undefined)?.code !== "GRANT_CODE_INVALID") {
      return answer;
    }
    io.report("The code was not accepted. Check the code in the Conductor panel.");
  }
}

async function promptOwnerCode(expiresAt: string): Promise<string | null> {
  const remaining = Date.parse(expiresAt) - Date.now();
  if (remaining <= 0) return null;
  // Readline owns the TTY's raw mode and handles editing; discard its echo and history.
  const quiet = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const reader = createInterface({ input: process.stdin, output: quiet, terminal: true, historySize: 0 });
  const abort = new AbortController();
  reader.once("SIGINT", () => abort.abort());
  reader.once("close", () => abort.abort());
  const timer = setTimeout(() => abort.abort(), Math.min(remaining, 120_000));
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

async function promptOwnerNote(): Promise<string> {
  const reader = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
  try {
    return (await reader.question("Send back note: ")).trim();
  } finally {
    reader.close();
  }
}

/**
 * Sends the request to the first of `paths` that is this user's socket and answers (another user's may stand where the
 * plugin's was, see socketOwner); "unreachable" when none does.
 */
type IntakeMutation = "add" | "send";

async function reach(paths: readonly string[], request: unknown, timeoutMs: number, mutation?: IntakeMutation) {
  for (const path of paths) {
    const owner = socketOwner(path);
    if (owner === "foreign") process.stderr.write(`orca-conductor: ${path} belongs to another user; not using it.\n`);
    if (owner !== "own") continue;
    const answer = await send(path, request, timeoutMs, mutation);
    if (answer !== "unreachable") return { answer, path };
  }
  return null;
}

function readStdin(): Promise<string> {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve("");
    let text = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => (text += chunk));
    process.stdin.on("end", () => resolve(text));
    process.stdin.on("error", () => resolve(text));
  });
}

function isIntakeMutationReply(reply: ShimResponse | null, mutation: IntakeMutation): boolean {
  if (!reply || typeof reply.text !== "string" || typeof reply.isError !== "boolean") return false;
  if (reply.exitCode !== undefined && reply.exitCode !== (reply.isError ? 1 : 0)) return false;
  const data = reply.data as { error?: unknown; request?: { id?: unknown; title?: unknown }; results?: unknown; labelled?: unknown } | null | undefined;
  if (reply.isError && typeof data?.error === "string") return true;
  return mutation === "add"
    ? !reply.isError && typeof data?.request?.id === "string" && typeof data.request.title === "string"
    : Array.isArray(data?.results) && typeof data?.labelled === "number";
}

function send(path: string, request: unknown, timeoutMs: number, mutation?: IntakeMutation): Promise<ShimResponse | "unreachable" | "dropped"> {
  return new Promise((resolve) => {
    const socket = connect(path);
    let buffer = "";
    let connected = false;
    let settled = false;
    const finish = (value: ShimResponse | "unreachable" | "dropped") => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setEncoding("utf8");
    socket.setTimeout(timeoutMs, () => finish("dropped"));
    socket.on("connect", () => {
      connected = true;
      socket.write(`${JSON.stringify(request)}\n`);
    });
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end < 0) return;
      try {
        const reply: ShimResponse = JSON.parse(buffer.slice(0, end));
        finish(mutation && !isIntakeMutationReply(reply, mutation) ? "dropped" : reply);
      } catch {
        finish(mutation ? "dropped" : { text: "The plugin sent an answer that is not JSON.", isError: true });
      }
    });
    socket.on("error", () => finish(connected ? "dropped" : "unreachable"));
    socket.on("close", () => finish(connected ? "dropped" : "unreachable"));
  });
}

/** Extract only the intake flags that affect dispatch and recovery. The worker validates the command. */
function intakeInvocation(args: string[]) {
  let action: string | undefined;
  let project: string | undefined;
  let details: string | undefined;
  let lookup = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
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
    if (!["details", "kind", "goes-to", "project", "filter", "search", "limit", "outcome"].includes(name!)) continue;
    const next = args[index + 1];
    const value = inline ?? (next !== undefined && !next.startsWith("--") ? args[++index] : undefined);
    if (name === "project") project = value?.trim() || undefined;
    if (name === "details") details = value;
  }
  const mutation: IntakeMutation | undefined = !lookup && (action === "add" || action === "send") ? action : undefined;
  return { action, mutation, project, details };
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const json = argv.includes("--json");
  let named: string | undefined;
  const args: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const item = argv[index]!;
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
    const help = `${CLIENT_HELP}\n\n  ${CLIENT_BIN} version | --version               Print this CLI bundle's version (works offline)`;
    process.stdout.write(`${json ? JSON.stringify({ ok: true, help }, null, 2) : help}\n`);
    return 0;
  }
  if (verb === "version" || verb === "--version") {
    process.stdout.write(`${json ? JSON.stringify({ ok: true, version }, null, 2) : version}\n`);
    return 0;
  }
  const invocation = verb === "intake" ? intakeInvocation(args) : undefined;
  const approvalsAction = verb === "approvals" && ["approve", "send-back", "retry", "take-over", "undo", "answer", "route"].includes(args[0]);
  const decisionUndo = verb === "decisions" && args[0] === "undo";
  const pinnedAction = approvalsAction || decisionUndo;
  const ownerVerb = decisionUndo ? "decisions" : approvalsAction ? "approvals" : invocation?.action === "route" ? "intake-route"
    : verb === "factory" && args[0] === "resume" ? "factory-resume"
    : verb === "factory" && args[0] === "pause" && args.includes("--owner") ? "factory-pause"
    : verb === "approve" || verb === "revoke" || verb === "undo" ? verb : null;
  if (ownerVerb && !ownerTerminalAllowed(process.stdin.isTTY === true, process.env)) {
    const refusal = terminalRefusal("GRANT_FORBIDDEN", "Use an interactive owner terminal outside an Orca agent session.");
    process.stderr.write(json ? `${JSON.stringify(refusal.data)}\n` : `${refusal.text}\n`);
    return 1;
  }
  const mutation = invocation?.mutation;
  const operationId = mutation ? randomUUID() : undefined;
  let stdin: string | undefined;
  if (mutation === "add" && invocation?.details === "-") {
    stdin = await readStdin();
  } else if (approvalsAction && args[0] === "send-back") {
    const note = args.indexOf("--note");
    const inline = args.indexOf("--note=-");
    if (inline >= 0) args[inline] = `--note=${await promptOwnerNote()}`;
    else if (note >= 0 && args[note + 1] === "-") args.splice(note, 2, `--note=${await promptOwnerNote()}`);
  } else if (verb !== "intake" && verb !== "approvals") {
    // Existing commands use `-` for a long request or message, trimmed as before.
    const dash = args.indexOf("-");
    if (dash >= 0) args.splice(dash, 1, (await readStdin()).trim());
  }
  const paths = socketsOf(named);
  // `wait` and `start --wait` may take as long as asked, and a little longer.
  const valueOf = (flag: string) => {
    const at = args.indexOf(flag);
    return at >= 0 ? Number(args[at + 1]) : Number.NaN;
  };
  const asked = Number.isFinite(valueOf("--timeout")) ? valueOf("--timeout") : valueOf("--wait");
  const timeoutMs = ((Number.isFinite(asked) && asked > 0 ? asked : 540) + 120) * 1000;
  let approvalSocket: string | undefined;
  const wire = async (cmd: string, input: unknown): Promise<TerminalReply> => {
    const res = await reach(approvalSocket ? [approvalSocket] : paths, {
      command: cmd, input, terminalId: null, workspaceId: null, userDataPath: process.env.ORCA_USER_DATA_PATH ?? null, cwd: process.cwd(), client: true,
    }, timeoutMs);
    if (pinnedAction && res) approvalSocket = res.path;
    return res ? res.answer : pinnedAction && cmd === "owner-action-redeem" ? "dropped" : "unreachable";
  };
  const separator = args.indexOf("--");
  const list = args.indexOf("--list");
  const request = { command, input: verb === "intake" ? { args, operationId, stdin } : { args }, terminalId: null, workspaceId: null, userDataPath: process.env.ORCA_USER_DATA_PATH ?? null, cwd: process.cwd(), client: true };
  let reached: { answer: ShimResponse | "dropped"; path: string } | null;
  if (verb === "approve" && list >= 0 && (separator < 0 || list < separator)) {
    const answer = await wire("approval-records", { args: args.filter((_arg, index) => index !== list) });
    reached = answer === "unreachable" ? null : { answer, path: "" };
  } else if (ownerVerb) {
    const answer = await requestOwnerAction({ verb: ownerVerb, args }, {
      send: wire, prompt: promptOwnerCode, report: (text) => process.stderr.write(`${text}\n`),
    });
    reached = answer === "unreachable" ? null : { answer, path: "" };
  } else {
    reached = await reach(paths, request, timeoutMs, mutation);
  }
  if (!reached) {
    const message = "orca-conductor: Orca with the Conductor plugin is not running (open Orca and enable the plugin in Settings → Plugins).";
    const data = pinnedAction ? { ok: false, error: "transport-failed", message } : { ok: false, error: message };
    process.stderr.write(json ? `${stringifyStrict(data)}\n` : `${message}\n`);
    return 2;
  }
  const { answer, path } = reached;
  if (answer === "dropped") {
    let message = `orca-conductor: the plugin stopped answering during "${command}" (Orca may have reloaded it).`;
    let data: { attemptId?: string; sendId?: string; recoveryCommand?: string } = {};
    if (mutation && operationId) {
      const quote = (arg: string) => `'${arg.replace(/'/g, "'\\''")}'`;
      const scope = invocation?.project ? ` --project=${quote(invocation.project)}` : "";
      const recoveryCommand = `cd -- ${quote(request.cwd)} && orca-conductor --socket ${quote(path)} intake ${mutation} --outcome ${quote(operationId)}${scope}`;
      const identity = mutation === "add" ? "attemptId" : "sendId";
      data = { [identity]: operationId, recoveryCommand };
      message += `\nThe outcome is unknown (${identity}: ${operationId}). Do not resubmit. Look it up:\n  ${recoveryCommand}`;
    } else if (decisionUndo) {
      message += " The outcome is unknown. Check `orca-conductor decisions list --all` before trying again.";
    } else if (approvalsAction) {
      message += ` The outcome is unknown. Refresh the approvals queue before trying again.`;
    } else {
      message += " Check with `orca-conductor sessions` before trying again.";
    }
    process.stderr.write(json ? `${stringifyStrict(pinnedAction ? { ok: false, error: "transport-failed", message } : { ok: false, error: message, ...data })}\n` : `${message}\n`);
    return 3;
  }
  const exactView = !answer.isError && (verb === "approvals" && !approvalsAction || verb === "factory" && args[0] === "summary"
    || verb === "decisions" && (args[0] === "list" || decisionUndo));
  if (json) process.stdout.write(`${stringifyStrict(exactView ? answer.data : { ok: !answer.isError, ...((answer.data as object | undefined) ?? { text: answer.text }) }, 2)}\n`);
  else (answer.isError ? process.stderr : process.stdout).write(answer.text.endsWith("\n") ? answer.text : `${answer.text}\n`);
  return answer.exitCode ?? (answer.isError ? 1 : 0);
}

if (typeof require !== "undefined" && require.main === module) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      process.stderr.write(`orca-conductor: ${String(error)}\n`);
      process.exit(1);
    },
  );
}
