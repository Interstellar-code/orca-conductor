// `orca-conductor`: drives the Conductor plugin in Orca from any shell, for other agents and people (see
// worker/client.ts for the commands). It sends one request to the plugin's worker over its socket and prints the answer.
//   orca-conductor <command> [arguments] [--json]      orca-conductor help
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import type { ShimResponse } from "../shared/ipc";
import { defaultConductorSockets, socketOwner } from "../shared/paths";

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
  return { mutation, project, details };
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
  const invocation = command.toLowerCase() === "intake" ? intakeInvocation(args) : undefined;
  const mutation = invocation?.mutation;
  const operationId = mutation ? randomUUID() : undefined;
  let stdin: string | undefined;
  if (mutation === "add" && invocation?.details === "-") {
    stdin = await readStdin();
  } else if (command.toLowerCase() !== "intake") {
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
  const request = { command, input: { args, operationId, stdin }, terminalId: null, workspaceId: null, userDataPath: process.env.ORCA_USER_DATA_PATH ?? null, cwd: process.cwd(), client: true };
  const reached = await reach(paths, request, timeoutMs, mutation);
  if (!reached) {
    const message = "orca-conductor: Orca with the Conductor plugin is not running (open Orca and enable the plugin in Settings → Plugins).";
    process.stderr.write(json ? `${JSON.stringify({ ok: false, error: message })}\n` : `${message}\n`);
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
    } else {
      message += " Check with `orca-conductor sessions` before trying again.";
    }
    process.stderr.write(json ? `${JSON.stringify({ ok: false, error: message, ...data })}\n` : `${message}\n`);
    return 3;
  }
  if (json) process.stdout.write(`${JSON.stringify({ ok: !answer.isError, ...((answer.data as object | undefined) ?? { text: answer.text }) }, null, 2)}\n`);
  else (answer.isError ? process.stderr : process.stdout).write(answer.text.endsWith("\n") ? answer.text : `${answer.text}\n`);
  return answer.exitCode ?? (answer.isError ? 1 : 0);
}

main().then(
  (code) => process.exit(code),
  (error) => {
    process.stderr.write(`orca-conductor: ${String(error)}\n`);
    process.exit(1);
  },
);
