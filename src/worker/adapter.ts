// The worker's view of Orca: the host API it was granted, plus Orca's own CLI for what the host API leaves out (typing
// into a terminal of a workspace that isn't focused, launching an agent with a model and effort, mailing a chat). The
// CLI is the one Orca ships beside the worker's own executable, aimed at the same Orca profile.
//
// An agent runs in a terminal or as a chat (Orca's graphical client). A chat has no terminal: it is reached by Orca's
// orchestration mail, which Orca delivers when its current turn ends, and which needs a terminal as the sender. The
// plugin keeps one quiet terminal per workspace for that ("Conductor"), made when a chat first needs a message.
import { execFile, execFileSync } from "node:child_process";
import { accessSync, constants, existsSync } from "node:fs";
import { homedir, platform } from "node:os";
import { delimiter, dirname, join, posix, win32 } from "node:path";
import { chatHandleFromPaneKey, chatSessionId, isChatHandle, parseOmpModels, parsePiModels, type Surface } from "../shared/agents";
import { commandLineTooLong, orcaCliName } from "../shared/paths";
import { cutText } from "../shared/text";
import { callerIs } from "./caller";

/** The `orca` object Orca passes to the worker's activate(). Only what this plugin uses. */
export interface OrcaWorker {
  api: { major: number; minor: number };
  host: { call<T = unknown>(method: string, params?: unknown, options?: { signal?: AbortSignal }): Promise<T>; has(method: string): boolean };
  commands: { register(id: string, handler: (args: unknown) => unknown): { dispose(): void } };
  events: { on(event: string, handler: (payload: any) => unknown): { dispose(): void } };
  hooks: { on(hook: string, handler: (event: any, next: (event: any) => unknown) => unknown): { dispose(): void } };
  panels: { handle(name: string, handler: (input: any, context: { panel?: string; signal?: AbortSignal }) => unknown): { dispose(): void }; post(name: string, data: unknown, options?: { panel?: string }): void };
  storage: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<void>; onDidChange?(handler: (change: { key: string }) => void): { dispose(): void } };
  settings: { get(key: string): Promise<unknown> };
  log(message: string): void;
}

export type AgentState = "working" | "blocked" | "waiting" | "done";

export interface AgentRow {
  terminalId: string | null;
  title: string | null;
  agent: string | null;
  state: AgentState;
  stateStartedAt: number;
  sessionId?: string | null;
}

/**
 * Why Orca refused a launch: the agent can't be a chat there ("chat"), Orca can't give it a model at launch ("model"),
 * or it takes a model only in its chat ("model-chat"; dsh is one), or it doesn't take the effort asked ("effort").
 */
export type LaunchRefusal = "chat" | "model" | "model-chat" | "effort" | "not-started";

/** A refused launch, by why. */
export class LaunchRefused extends Error {
  constructor(readonly reason: LaunchRefusal, message: string) {
    super(message);
  }
}

/** What a retried launch gave up: the model ("model"), the effort ("effort"), or the terminal it was asked for ("chat"). */
export type LaunchNote = "model" | "effort" | "chat" | null;

/** Orca refusing a launch before it started anything: as a chat, or with a model it can't pass to this agent. */
export function launchRefusal(message: string): LaunchRefusal | null {
  if (/can['’]t open as a chat|cannot open as a chat|no structured session/i.test(message)) return "chat";
  if (/only supports --model and --effort in chat mode/i.test(message)) return "model-chat";
  if (/does not support launch-time model selection/i.test(message)) return "model";
  if (/does not support effort/i.test(message)) return "effort";
  return null;
}

export interface WorkspaceRow {
  id: string;
  kind: "worktree" | "folder";
  name: string;
  project?: string | null;
  projectId?: string | null;
  path: string;
  branch: string | null;
  hostId: string | null;
  /** Orca marks a repo's main checkout (not a linked worktree). */
  isMainWorktree?: boolean;
}

/** The Orca profile folder Orca was started with: its --user-data-dir, else the platform default. */
function profileFromParent(): string | null {
  if (platform() === "win32") return null;
  try {
    const args = execFileSync("ps", ["-o", "args=", "-p", String(process.ppid)], { encoding: "utf8" });
    const match = args.match(/--user-data-dir=(\S+)/);
    return match?.[1] ?? null;
  } catch {
    return null;
  }
}

function defaultProfile(): string {
  if (platform() === "darwin") return join(homedir(), "Library", "Application Support", "orca");
  if (platform() === "win32") return join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "orca");
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "orca");
}

/**
 * The `orca` CLI Orca ships beside the worker's executable (macOS: Contents/Resources/bin/orca; Windows:
 * resources\bin\orca.exe beside Orca.exe). On Windows only there: the folders above an install in C:\Program Files
 * include C:\, where any signed-in user can create one.
 */
export function cliBeside(execPath: string, os: NodeJS.Platform = platform()): string | null {
  const name = orcaCliName(os);
  if (os === "win32") {
    const cli = join(dirname(execPath), "resources", "bin", name);
    return existsSync(cli) ? cli : null;
  }
  const marker = ".app/Contents/";
  const at = execPath.indexOf(marker);
  if (at >= 0) {
    const cli = join(execPath.slice(0, at + marker.length), "Resources", "bin", name);
    if (existsSync(cli)) return cli;
  }
  for (let dir = dirname(execPath), depth = 0; depth < 5; dir = dirname(dir), depth += 1) {
    for (const candidate of [join(dir, "resources", "bin", name), join(dir, "bin", name)]) if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * The `orca` CLI Orca names in the worker's own environment. Linux ships its CLI as a shim in the user-data folder
 * (nothing named `orca` sits beside the AppImage) and exports it to every process it starts as ORCA_CLI_COMMAND, with
 * ORCA_CLI_BIN_DIR as its folder.
 */
export function cliFromEnv(env: NodeJS.ProcessEnv = process.env, os: NodeJS.Platform = platform()): string | null {
  const name = orcaCliName(os);
  for (const candidate of [env.ORCA_CLI_COMMAND, env.ORCA_CLI_BIN_DIR ? join(env.ORCA_CLI_BIN_DIR, name) : null]) if (candidate && existsSync(candidate)) return candidate;
  return null;
}

/**
 * The `orca` on PATH, for a host that ships no CLI beside Orca and names none: Linux AppImage puts its shim first on the
 * PATH of everything Orca starts. Not on Windows, where any signed-in user can create a C:\orca.exe.
 */
export function cliOnPath(env: NodeJS.ProcessEnv = process.env, os: NodeJS.Platform = platform()): string | null {
  if (os === "win32") return null;
  const name = orcaCliName(os);
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** The Windows variables a program needs to start and find its folders; the worker's others stay behind. */
const WINDOWS_ENV = new Set(["SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "HOMEDRIVE", "HOMEPATH"]);

/** A Windows variable by name in any case, as Windows reads them; a plain object (not process.env) is case-sensitive. */
function windowsVar(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const upper = name.toUpperCase();
  return Object.entries(env).find(([key, value]) => key.toUpperCase() === upper && value)?.[1];
}

/**
 * How the worker runs Orca's CLI, with a small environment of its own aimed at the plugin's Orca profile (none of the
 * worker's ORCA_* variables, which would make the CLI act for someone else): the shell script macOS and Linux ship
 * through bash, the native launcher Windows ships directly, without a console window flashing up for each call.
 */
export function cliCommand(cli: string, args: string[], profile: string, os: NodeJS.Platform = platform(), env: NodeJS.ProcessEnv = process.env): { file: string; args: string[]; options: { env: NodeJS.ProcessEnv; windowsHide: boolean } } {
  if (os !== "win32") {
    return { file: "/bin/bash", args: [cli, ...args], options: { env: { HOME: homedir(), PATH: `${posix.dirname(cli)}:/usr/bin:/bin:/usr/sbin:/sbin`, TMPDIR: env.TMPDIR ?? "/tmp", ORCA_USER_DATA_PATH: profile }, windowsHide: true } };
  }
  const kept = Object.fromEntries(Object.entries(env).filter(([key, value]) => value && WINDOWS_ENV.has(key.toUpperCase())));
  const systemRoot = windowsVar(env, "SystemRoot") ?? "C:\\Windows";
  const path = [win32.dirname(cli), win32.join(systemRoot, "System32"), systemRoot].join(";");
  return { file: cli, args, options: { env: { ...kept, PATH: path, ORCA_USER_DATA_PATH: profile }, windowsHide: true } };
}

/**
 * How to ask pi or omp for its models (`<agent> --list-models`, or another fixed command line of the plugin's own, such
 * as `omp models --json`): in a login shell so its own PATH applies, or cmd on Windows.
 */
export function listModelsCommand(agent: "pi" | "omp", os: NodeJS.Platform = platform(), env: NodeJS.ProcessEnv = process.env, line = `${agent} --list-models`): { file: string; args: string[] } {
  if (os === "win32") return { file: windowsVar(env, "ComSpec") ?? "cmd.exe", args: ["/d", "/s", "/c", line] };
  const shell = env.SHELL && existsSync(env.SHELL) ? env.SHELL : "/bin/zsh";
  return { file: shell, args: ["-lc", line] };
}

/** Only for proven local pre-dispatch failures; never for host responses after a possible launch. */
export class CommandLaunchRejected extends Error {}

// Identify only runInTerminal calls, without changing runCli's arguments or other launch policies.
const commandLaunches = new WeakSet<string[]>();
const notStarted = () => new CommandLaunchRejected("The Orca CLI could not start the command terminal.");

function refusedSpawn(error: unknown, file: string): boolean {
  return error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "EACCES")
    && "path" in error && error.path === file && "syscall" in error && error.syscall === `spawn ${file}`;
}

export class OrcaAdapter {
  /** OrcaWorker exposes no authenticated deployment proof excluding dev requests, even on Git installs. */
  trustedCommandOwner(): boolean { return false; }
  /** Agents by terminal id, kept from agent.status.changed and agents.list. */
  readonly agents = new Map<string, AgentRow & { workspaceId: string | null; workspaceListId?: string; at: number }>();
  /** Chats by their agent's session id, learned from status events: agents.list names a chat only by session. */
  private readonly chatsBySession = new Map<string, string>();
  /** The workspace path a message to a chat is sent from (the team's), set by the collaboration code. */
  chatHome: (handle: string) => string | null = () => null;
  /** The lead of a chat's team (or the chat itself when it leads), set by the collaboration code. */
  chatLead: (handle: string) => string | null = () => null;
  /** The `agent-team` command, for agents whose shell has no PATH from the launch hook (chats). */
  teamBin = "agent-team";
  private cli: string | null;
  private profile: string | null;
  /** Whether Orca named the profile itself; then nothing an agent reports changes it. */
  private readonly pinned: boolean;

  constructor(readonly orca: OrcaWorker, cliPath?: string) {
    // Beside Orca's own executable on macOS and Windows; on Linux, the shim Orca names in this worker's environment.
    this.cli = cliPath ?? cliBeside(process.execPath) ?? cliFromEnv() ?? cliOnPath();
    // Orca names its profile folder in every plugin worker's environment; older Orcas leave it to a guess.
    const fromOrca = process.env.ORCA_USER_DATA_PATH || null;
    this.pinned = !!fromOrca;
    this.profile = fromOrca ?? profileFromParent();
  }

  /** The profile an agent's shell reported; it wins over a guess, never over the one Orca named. */
  learnProfile(userDataPath: string | null | undefined): void {
    if (!this.pinned && userDataPath && userDataPath !== this.profile) this.profile = userDataPath;
  }

  get cliPath(): string | null {
    return this.cli;
  }

  /** The profile folder of the Orca this worker runs in: the one learned or guessed, else the platform default. */
  get profilePath(): string {
    return this.profile ?? defaultProfile();
  }

  /**
   * Runs `orca <args> --json` as the agent `as` when that agent's command is being handled (from its own shell: Orca
   * knows it as the one acting, and a launch shows in its chat as a handoff), else as the plugin.
   */
  cliAs<T = any>(as: string | null | undefined, args: string[], timeoutMs = 60_000): Promise<T> {
    const caller = callerIs(as);
    return caller ? caller.exec<T>(args, timeoutMs) : this.runCli<T>(args, timeoutMs);
  }

  /** Runs `orca <args> --json` against the plugin's Orca; resolves with its `result`. */
  runCli<T = any>(args: string[], timeoutMs = 60_000): Promise<T> {
    const cli = this.cli;
    const command = commandLaunches.delete(args);
    if (command) {
      if (!cli || args.some(arg => arg.includes("\0"))) return Promise.reject(notStarted());
      // Bash can run a readable, non-executable shim. A later exit 126/127 is not proof of refusal.
      if (platform() !== "win32" && posix.isAbsolute(cli)) {
        try { accessSync(cli, constants.R_OK); }
        catch { return Promise.reject(notStarted()); }
      }
    }
    if (!cli) return Promise.reject(new Error("The orca CLI was not found: it is neither beside Orca nor named by ORCA_CLI_COMMAND, ORCA_CLI_BIN_DIR or PATH."));
    const run = cliCommand(cli, [...args, "--json"], this.profilePath);
    return new Promise((resolve, reject) => {
      try {
        execFile(run.file, run.args, { ...run.options, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => {
          if (command && error && !stdout && !error.killed && !error.signal && refusedSpawn(error, run.file)) {
            return reject(notStarted());
          }
          let parsed: any = null;
          try {
            parsed = JSON.parse(stdout);
          } catch {
            // Not JSON: fall through to the error below.
          }
          if (parsed?.ok) return resolve(parsed.result as T);
          const message = parsed?.error?.message ?? error?.message ?? (String(stdout).trim() || "orca CLI failed");
          const code = parsed?.error?.code ?? (typeof error?.code === "string" ? error.code : undefined);
          const cliFailure = error?.killed && error.signal === "SIGTERM" && error.code == null ? "timeout"
            : !error && parsed?.ok !== false && !parsed?.error ? "unreadable" : undefined;
          reject(Object.assign(new Error(message), { code }, cliFailure ? { cliFailure } : undefined));
        });
      } catch (error) {
        if (command && refusedSpawn(error, run.file)) return reject(notStarted());
        // Node throws some failures before the call starts; Windows' length limit gets its own message, others stay as they are.
        const tooLong = commandLineTooLong(error as { code?: unknown }, platform());
        reject(tooLong ? new Error(tooLong) : error);
      }
    });
  }

  /**
   * Runs `orca <args>` and resolves with its output when the command succeeds, without expecting JSON: for capability
   * probes such as `orchestration worker-start --help`, which prints help text and exits 0.
   */
  rawCli(args: string[], timeoutMs = 60_000): Promise<string> {
    const cli = this.cli;
    if (!cli) return Promise.reject(new Error("The orca CLI was not found: it is neither beside Orca nor named by ORCA_CLI_COMMAND, ORCA_CLI_BIN_DIR or PATH."));
    const run = cliCommand(cli, args, this.profilePath);
    return new Promise((resolve, reject) => {
      execFile(run.file, run.args, { ...run.options, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 }, (error, stdout) => (error ? reject(error) : resolve(String(stdout))));
    });
  }

  // ----- Agents and terminals

  /** The terminal or chat a status event is about: chats come with a pane key only. */
  static handleOf(payload: { terminalId?: string; paneKey?: string }): string | null {
    return payload.terminalId ?? chatHandleFromPaneKey(payload.paneKey);
  }

  noteStatus(payload: { terminalId?: string; paneKey?: string; workspaceId: string | null; workspaceListId?: string; title?: string; state: AgentState; sessionId?: string; mainAgent?: { stateStartedAt: number } }): void {
    const handle = OrcaAdapter.handleOf(payload);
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
      at: Date.now(),
    });
  }

  /** Marks an agent working: it is running a command, so it is in a turn. */
  noteWorking(terminalId: string): void {
    const was = this.agents.get(terminalId);
    if (was) this.agents.set(terminalId, { ...was, state: "working", at: Date.now() });
  }

  stateOf(terminalId: string): AgentState | null {
    return this.agents.get(terminalId)?.state ?? null;
  }

  /** Idle: waiting for input. Unknown counts as not idle, so nothing is typed into an agent mid-turn. */
  isIdle(terminalId: string): boolean {
    const state = this.stateOf(terminalId);
    return state === "done" || state === "waiting";
  }

  /** Agents of a workspace. Before host API 1.10, agents.list knows only the focused workspace. */
  async listAgents(workspaceId?: string): Promise<AgentRow[]> {
    const scoped = workspaceId && (this.orca.api.major > 1 || this.orca.api.minor >= 10);
    try {
      const listed = await this.orca.host.call<{ agents: AgentRow[] }>("agents.list", scoped ? { workspaceId } : {});
      const result = { agents: listed.agents.map((row) => (row.terminalId || !row.sessionId || !this.chatsBySession.has(row.sessionId) ? row : { ...row, terminalId: this.chatsBySession.get(row.sessionId)! })) };
      if (scoped || !workspaceId) return result.agents;
      const focused = await this.focusedWorkspace().catch(() => null);
      const same = (a?: string | null, b?: string | null) => !!a && !!b && (a === b || a.endsWith(`::${b.split("::").pop()}`) || b.endsWith(`::${a.split("::").pop()}`));
      return focused?.workspaceId && same(focused.workspaceId, workspaceId) ? result.agents : [];
    } catch {
      return [];
    }
  }

  /**
   * An agent's state when no status event told it yet (the worker just started, or its workspace isn't focused):
   * idle when its terminal printed nothing for a while, else working. Cached for 10 s; null when the terminal is gone.
   */
  private probes = new Map<string, { at: number; state: AgentState | null }>();
  async probeState(terminalId: string): Promise<AgentState | null> {
    const known = this.agents.get(terminalId);
    if (known) return known.state;
    if (isChatHandle(terminalId)) return null;
    const cached = this.probes.get(terminalId);
    if (cached && Date.now() - cached.at < 10_000) return cached.state;
    let state: AgentState | null = null;
    try {
      const result = await this.runCli<{ terminal: { connected?: boolean; lastOutputAt?: number; agentIdentity?: string | null } }>(["terminal", "show", "--terminal", terminalId], 15_000);
      const { connected, lastOutputAt } = result.terminal;
      if (connected === true && typeof lastOutputAt === "number" && Number.isFinite(lastOutputAt) && lastOutputAt > 0) {
        state = Date.now() - lastOutputAt > 15_000 ? "done" : "working";
      }
    } catch {
      state = null;
    }
    this.probes.set(terminalId, { at: Date.now(), state });
    return state;
  }

  async listWorkspaces(): Promise<WorkspaceRow[]> {
    const result = await this.orca.host.call<{ workspaces: WorkspaceRow[] }>("workspace.list", {});
    return result.workspaces;
  }

  async focusedWorkspace(): Promise<{ workspaceId?: string; branch: string; displayName: string; terminals: { id: string; title?: string }[] } | null> {
    return this.orca.host.call("workspace.readContext", {});
  }

  async readTerminal(terminalId: string, maxLines = 400, strict = false): Promise<string[]> {
    if (isChatHandle(terminalId)) return [];
    try {
      const result = await this.orca.host.call<{ lines: string[] }>("terminal.read", { terminalId, maxLines });
      return result.lines;
    } catch (error) {
      if (strict) throw error;
      return [];
    }
  }

  async readScreen(terminalId: string): Promise<string[]> {
    const result = await this.runCli<{ terminal?: { source?: string; tail?: string[]; tailRows?: { wrapped?: boolean; trailingSpaces?: number }[] } }>(
      ["terminal", "read", "--screen", "--terminal", terminalId], 15_000);
    const { source, tail, tailRows } = result?.terminal ?? {};
    if (source !== "screen") throw new Error(`Terminal screen is unavailable (${source ?? "missing source"}).`);
    if (!Array.isArray(tail) || tail.some((line) => typeof line !== "string")) throw new Error("Terminal screen is missing its tail.");
    if (!Array.isArray(tailRows)) return tail;
    const lines: string[] = [];
    for (let index = 0; index < tail.length; index++) {
      if (tailRows[index]?.wrapped && lines.length) {
        const spaces = tailRows[index - 1]?.trailingSpaces ?? 0;
        lines[lines.length - 1] += " ".repeat(spaces) + tail[index];
      } else {
        lines.push(tail[index]);
      }
    }
    return lines;
  }

  /** Chats that refused mail as gone: their tab was closed. */
  private readonly goneChats = new Set<string>();

  /**
   * Whether a chat is still open: Orca lists the agents of its workspace by session, so a chat whose session no longer
   * shows (and that said nothing for a minute) was closed. Without a way to tell, it counts as open.
   */
  private async chatAlive(handle: string): Promise<boolean> {
    if (this.goneChats.has(handle)) return false;
    const known = this.agents.get(handle);
    const scoped = this.orca.api.major > 1 || this.orca.api.minor >= 10;
    if (!known?.sessionId || !known.workspaceId || !scoped || Date.now() - known.at < 60_000) return true;
    const rows = await this.listAgents(known.workspaceId);
    return !rows.length || rows.some((row) => row.sessionId === known.sessionId);
  }

  /** Unlike terminalAlive, transport uncertainty cannot establish command ownership. */
  async terminalStatus(terminalId: string) {
    try {
      type Identity = { handle: string; worktreePath: string; incarnationId: string };
      const { terminal } = await this.runCli<{ terminal: Identity }>(["terminal", "show", "--terminal", terminalId], 15_000);
      if (terminal.handle !== terminalId || typeof terminal.incarnationId !== "string" || !terminal.incarnationId
        || typeof terminal.worktreePath !== "string" || !terminal.worktreePath) throw new Error("Unverified terminal identity.");
      const { terminals } = await this.runCli<{ terminals: (Identity & { verdict: string })[] }>(
        ["terminal", "list", "--worktree", `path:${terminal.worktreePath}`], 15_000);
      const matches = terminals.filter(row => row.handle === terminalId);
      if (matches.length !== 1 || matches[0].incarnationId !== terminal.incarnationId
        || matches[0].worktreePath !== terminal.worktreePath) throw new Error("Terminal ownership changed.");
      return matches[0];
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "terminal_not_found") return null;
      throw error;
    }
  }

  /** Whether the terminal (or chat) still runs; a closed one is gone for good. */
  async terminalAlive(terminalId: string): Promise<boolean> {
    if (isChatHandle(terminalId)) return this.chatAlive(terminalId);
    try {
      const result = await this.runCli<{ terminal: { status?: string; connected?: boolean; writable?: boolean } }>(["terminal", "show", "--terminal", terminalId], 15_000);
      const { status, connected, writable } = result.terminal;
      // A closed terminal (worktree removed, process killed) still shows, with no status and neither connected nor writable.
      // "orphaned" alone is not enough: live terminals can carry it while connected and writable.
      if (status === "exited") return false;
      return !(connected === false && writable === false);
    } catch (error) {
      const failure = error as { code?: string; message?: string } | null;
      if (failure?.code === "terminal_not_found") return false;
      // A transport failure (including a missing Orca CLI) does not prove that the terminal exited.
      const message = (failure?.message ?? "").replace(/^error:\s*/i, "");
      if (/^(?:terminal(?: handle)? (?:not found|(?:has )?exited)|no such terminal|unknown terminal)(?:[.!:]|$)/i.test(message)) return false;
      const named = /^terminal(?: handle)? (\S+) (?:not found|(?:has )?exited)(?:[.!:]|$)/i.exec(message);
      return named?.[1] !== terminalId;
    }
  }

  /**
   * Whether Orca no longer knows this terminal handle. On its own this does not prove that the terminal closed, so
   * terminalAlive still says yes; the caller needs its own evidence, such as a removed workspace.
   */
  async terminalStale(terminalId: string): Promise<boolean> {
    if (isChatHandle(terminalId)) return false;
    try {
      await this.runCli(["terminal", "show", "--terminal", terminalId], 15_000);
      return false;
    } catch (error) {
      return (error as { code?: string } | null)?.code === "terminal_handle_stale";
    }
  }

  /** Types text into an agent and submits it, when it is idle; returns whether it went in. */
  async sendIfIdle(terminalId: string, text: string): Promise<boolean> {
    if (!this.isIdle(terminalId)) return false;
    return this.send(terminalId, text);
  }

  /** Types text into an agent's terminal and submits it, wherever the terminal is; a chat gets it as Orca mail. */
  async send(terminalId: string, text: string): Promise<boolean> {
    if (isChatHandle(terminalId)) return this.mail(terminalId, text);
    try {
      const result = await this.runCli<{ send: { accepted: boolean } }>(["terminal", "send", "--terminal", terminalId, "--text", text, "--enter"], 30_000);
      if (result.send.accepted) this.noteWorking(terminalId);
      return result.send.accepted;
    } catch {
      // The host API reaches a terminal of the focused workspace without the CLI.
      try {
        const result = await this.orca.host.call<{ accepted: boolean }>("terminal.sendText", { terminalId, text, enter: true });
        if (result.accepted) this.noteWorking(terminalId);
        return result.accepted;
      } catch {
        return false;
      }
    }
  }

  /** A launch's CLI call (as the lead when it is the one calling), with Orca's refusals as LaunchRefused. */
  private async launchCli<T>(args: string[], timeoutMs: number, as?: string | null): Promise<T> {
    try {
      return await this.cliAs<T>(as, args, timeoutMs);
    } catch (error) {
      const message = (error as Error).message;
      const code = (error as NodeJS.ErrnoException).code;
      const refused = code === "ENOENT" || code === "EACCES" ? "not-started" : launchRefusal(message);
      throw refused ? new LaunchRefused(refused, message) : error;
    }
  }

  private noteLaunched(handle: string, agent: string, surface: Surface): void {
    this.agents.set(handle, { terminalId: handle, title: null, agent, state: "working", stateStartedAt: Date.now(), workspaceId: null, at: Date.now() });
    if (surface === "chat") this.goneChats.delete(handle);
  }

  /**
   * Starts an agent in the workspace at `path`, as a chat or in a terminal, with an optional model, effort and first
   * prompt. When Orca refuses the model, the launch is retried where the model works (an agent that takes one only as a
   * chat) or without it, and `note` says which. A strict model can change surface or drop effort, but never changes model.
   */
  async launch(input: { path: string; agent: string; model?: string; effort?: string; prompt: string; chatPrompt?: string; focus?: boolean; surface?: Surface; as?: string | null; strictModel?: boolean }): Promise<{ terminalId: string; surface: Surface; note: LaunchNote }> {
    return this.withModelFallback(input, (reduced) => this.launchOnce({ ...input, ...reduced }));
  }

  /** A launch exactly as asked; a model Orca won't pass is LaunchRefused, for `launch` to retry. */
  private async launchOnce(input: { path: string; agent: string; model?: string; effort?: string; prompt: string; focus?: boolean; surface?: Surface; as?: string | null }): Promise<{ terminalId: string; surface: Surface }> {
    const surface = input.surface ?? "terminal";
    const args = ["agent", "launch", "--agent", input.agent, "--worktree", `path:${input.path}`, "--surface", surface, "--prompt", input.prompt];
    if (input.model) args.push("--model", input.model);
    if (input.model && input.effort) args.push("--effort", input.effort);
    if (input.focus) args.push("--focus");
    const result = await this.launchCli<{ outcome: { kind: string; handle?: string }; agentTerminalHandle?: string }>(args, 120_000, input.as);
    const terminalId = result.outcome?.handle ?? result.agentTerminalHandle;
    if (!terminalId) throw new Error(`Orca did not start ${input.agent}.`);
    // Orca may still open a terminal when it couldn't check that the agent can be a chat there.
    const ran: Surface = result.outcome?.kind === "structured" || isChatHandle(terminalId) ? "chat" : "terminal";
    this.noteLaunched(terminalId, input.agent, ran);
    return { terminalId, surface: ran };
  }

  /**
   * A launch that keeps the model where Orca can pass it: an agent that takes a model only in its chat is started as a
   * chat (`"chat"`); any other agent Orca won't give a model is started without it (`"model"`), and its own configured
   * model applies; an effort Orca won't pass is dropped alone (`"effort"`). A chat refusal stays a LaunchRefused for the caller, which retries in a terminal.
   */
  private async withModelFallback<R extends { terminalId: string; surface: Surface }>(input: { model?: string; effort?: string; surface?: Surface; chatPrompt?: string; strictModel?: boolean }, run: (input: { model?: string; effort?: string; surface?: Surface; prompt?: string }) => Promise<R>): Promise<R & { note: LaunchNote }> {
    const surface = input.surface ?? "terminal";
    try {
      return { ...(await run(input)), note: null };
    } catch (error) {
      if (!(error instanceof LaunchRefused)) throw error;
      // The agent won't take this effort (Orca: "Agent <a> model <m> does not support effort <e>"): keep the model, drop the
      // effort, and its own default applies. A model refusal on the retry is handled as usual.
      if (error.reason === "effort") {
        if (!input.effort) throw error;
        const retried = await this.withModelFallback({ ...input, effort: undefined }, run);
        return { ...retried, note: retried.note ?? "effort" };
      }
      if (!input.model) throw error;
      // A chat gets a chat's prompt: the marker means nothing there, and the member needs the plugin's path in it.
      if (error.reason === "model-chat" && surface !== "chat" && input.chatPrompt) {
        const inChat = (effort: string | undefined) => run({ ...input, effort, surface: "chat", prompt: input.chatPrompt });
        try {
          try {
            return { ...(await inChat(input.effort)), note: "chat" };
          } catch (again) {
            // Same as above: an effort the chat won't take is dropped alone, the model stays.
            if (!(again instanceof LaunchRefused) || again.reason !== "effort" || !input.effort) throw again;
            return { ...(await inChat(undefined)), note: "chat" };
          }
        } catch (again) {
          if (input.strictModel || !(again instanceof LaunchRefused) || again.reason !== "chat") throw again;
        }
        return { ...(await run({ ...input, model: undefined, effort: undefined, surface: "terminal" })), note: "model" };
      }
      if (!input.strictModel && (error.reason === "model" || error.reason === "model-chat")) {
        return { ...(await run({ ...input, model: undefined, effort: undefined })), note: "model" };
      }
      throw error;
    }
  }

  /** Creates a worktree workspace in a project and starts the lead in it; returns the lead's terminal or chat. */
  async createWorkspace(input: { projectPath: string; name: string; agent: string; model?: string; effort?: string; prompt: string; chatPrompt?: string; baseBranch?: string; surface?: Surface; as?: string | null }): Promise<{ terminalId: string; workspaceId: string; path: string; surface: Surface; note: LaunchNote }> {
    return this.withModelFallback(input, (reduced) => this.createWorkspaceOnce({ ...input, ...reduced }));
  }

  /** A worktree and its lead exactly as asked; a model Orca won't pass is LaunchRefused, for the retry above. */
  private async createWorkspaceOnce(input: { projectPath: string; name: string; agent: string; model?: string; effort?: string; prompt: string; baseBranch?: string; surface?: Surface; as?: string | null }): Promise<{ terminalId: string; workspaceId: string; path: string; surface: Surface }> {
    const args = ["worktree", "create", "--repo", `path:${input.projectPath}`, "--name", input.name, "--agent", input.agent, "--surface", input.surface ?? "terminal", "--prompt", input.prompt, "--activate"];
    if (input.model) args.push("--model", input.model);
    if (input.model && input.effort) args.push("--effort", input.effort);
    if (input.baseBranch) args.push("--base-branch", input.baseBranch);
    const result = await this.launchCli<{ worktree: { id: string; path: string }; launch?: { outcome?: { kind?: string; handle?: string } }; agentTerminalHandle?: string }>(args, 180_000, input.as);
    const terminalId = result.launch?.outcome?.handle ?? result.agentTerminalHandle;
    if (!terminalId) throw new Error("Orca created the workspace but did not start the lead.");
    const ran: Surface = result.launch?.outcome?.kind === "structured" || isChatHandle(terminalId) ? "chat" : "terminal";
    this.noteLaunched(terminalId, input.agent, ran);
    return { terminalId, workspaceId: result.worktree.id, path: result.worktree.path, surface: ran };
  }

  /** Leave the finished command's screen open until the polling worker has read its exit marker. */
  async runInTerminal(path: string, line: string, title: string): Promise<string> {
    const args = ["terminal", "create", "--worktree", `path:${path}`, "--title", title, "--command", `${line}\nexec tail -f /dev/null`];
    commandLaunches.add(args);
    try {
      const result = await this.runCli<{ terminal: { handle: string } }>(args, 60_000);
      const handle = result?.terminal?.handle;
      if (typeof handle === "string" && handle.trim()) return handle;
    } catch (error) {
      if (error instanceof CommandLaunchRejected) throw error;
      // CLI errors may contain the entire shell command and workspace path.
    }
    throw new Error("Orca did not confirm the command terminal launch.");
  }

  /** Names an agent's tab: a terminal's title, or a chat's name. */
  async rename(handle: string, title: string): Promise<void> {
    const args = isChatHandle(handle) ? ["chat", "rename", "--session", chatSessionId(handle), "--name", title] : ["terminal", "rename", "--terminal", handle, "--title", title];
    await this.runCli(args).catch(() => undefined);
  }

  // ----- Mail to chats

  /** The quiet terminal each workspace's mail to chats is sent from, by workspace path. */
  private readonly senders = new Map<string, string>();

  /** The terminal mail to chats in the workspace at `path` comes from, made when there is none. */
  private async sender(path: string): Promise<string> {
    const known = this.senders.get(path);
    if (known && (await this.terminalAlive(known))) return known;
    const note = [
      "Conductor: this terminal carries team messages to the lead and members that run as chats.",
      "Keep it open while a team works; closing it is safe, it comes back when needed.",
    ].join("\n");
    const created = await this.runCli<{ terminal: { handle: string } }>(["terminal", "create", "--worktree", `path:${path}`, "--title", "Conductor", "--command", `printf '%b\n' '${note.replace(/'/g, "")}'; exec tail -f /dev/null`], 60_000);
    this.senders.set(path, created.terminal.handle);
    return created.terminal.handle;
  }

  /**
   * Sends text to a chat as Orca mail: an idle chat gets it as its next message, a busy one when its turn ends. Mail
   * needs a terminal as its sender: the workspace's Conductor terminal. A chat that is gone refuses it.
   */
  async mail(handle: string, text: string): Promise<boolean> {
    // A chat that belongs to an Orca bot refuses an untyped message ("A bot takes --type question ..."); a question wakes it.
    // The bot answers a question by mail to the sender, which the plugin does not read; "question" is used only because it wakes the bot.
    const botTyped = async (send: (extra: string[]) => Promise<unknown>): Promise<void> => {
      try {
        await send([]);
      } catch (error) {
        if (!/takes --type/i.test((error as Error).message)) throw error;
        await send(["--type", "question"]);
      }
    };
    const home = this.chatHome(handle);
    if (!home) return false;
    const subject = cutText((text.replace(/^\[[^\]]*\]\s*/, "").split("\n").find((line) => line.trim()) ?? "Conductor").trim(), 80) || "Conductor";
    // The lead is calling: the message goes out from the lead's own shell, as the lead (no sender terminal needed).
    const lead = this.chatLead(handle);
    if (callerIs(lead)) {
      try {
        await botTyped((extra) => this.cliAs(lead, ["orchestration", "send", "--to", `orca_session_id:${chatSessionId(handle)}`, "--subject", subject, "--body", text, ...extra], 30_000));
        this.noteWorking(handle);
        return true;
      } catch {
        // Fall back to the workspace's sender terminal below.
      }
    }
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const from = await this.sender(home);
      try {
        await botTyped((extra) => this.runCli(["orchestration", "send", "--from", from, "--to", `orca_session_id:${chatSessionId(handle)}`, "--subject", subject, "--body", text, ...extra], 30_000));
        this.noteWorking(handle);
        return true;
      } catch (error) {
        const code = (error as { code?: string }).code ?? "";
        if (/sender|terminal_not_found|no_active/i.test(code) && attempt === 0) {
          this.senders.delete(home);
          continue;
        }
        if (/session|not_found|closed/i.test(code)) this.goneChats.add(handle);
        else console.error(`[conductor] mail to ${handle} failed (${code || "no code"}): ${(error as Error).message}`);
        return false;
      }
    }
    return false;
  }

  // ----- Models the host's agents can run

  private modelLists = new Map<string, { at: number; models: string[] }>();

  /**
   * The model selectors an agent lists, run in a login shell so its own PATH applies (cmd on Windows, where npm
   * installs them as `.cmd` shims). OMP 19 prints them as JSON (`omp models --json`); OMP before that, and pi, print the
   * table `--list-models` gave. Cached for 5 minutes; empty when it can't be run.
   */
  async agentModels(agent: "pi" | "omp"): Promise<string[]> {
    const known = this.modelLists.get(agent);
    if (known && Date.now() - known.at < 5 * 60_000) return known.models;
    let models = agent === "omp" ? await this.ompModelSelectors() : null;
    if (models === null) {
      const run = listModelsCommand(agent);
      models = await new Promise<string[]>((resolve) => {
        execFile(run.file, run.args, { timeout: 20_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout) => resolve(error && !stdout ? [] : parsePiModels(String(stdout))));
      });
    }
    this.modelLists.set(agent, { at: Date.now(), models });
    return models;
  }

  /** OMP 19's JSON catalog; null on an OMP that predates it, which uses the same table format as Pi. */
  private ompModelSelectors(): Promise<string[] | null> {
    const run = listModelsCommand("omp", platform(), process.env, "omp models --json");
    return new Promise((resolve) => {
      execFile(run.file, run.args, { timeout: 20_000, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout) => resolve(error ? null : parseOmpModels(String(stdout))));
    });
  }

  private installed: { at: number; agents: string[] | null } | null = null;

  /**
   * The agent CLIs this host has, as `orca agent installed --json` lists them (its `id`s); null when the CLI can't say.
   * Cached for a minute: it is only read for suggestions, never to decide whether a launch works.
   */
  async installedAgents(): Promise<string[] | null> {
    if (this.installed && Date.now() - this.installed.at < 60_000) return this.installed.agents;
    let agents: string[] | null = null;
    try {
      const result = await this.runCli<{ agents?: Array<{ id?: string } | string> }>(["agent", "installed"], 20_000);
      agents = (result.agents ?? []).map((entry) => (typeof entry === "string" ? entry : entry.id ?? "")).filter(Boolean);
    } catch {
      agents = null;
    }
    this.installed = { at: Date.now(), agents };
    return agents;
  }

  /** Orca lists all skill providers in one call, not one call per agent. */
  skillsInstalled(): Promise<unknown> {
    return this.runCli<unknown>(["skills", "installed"], 20_000);
  }

  mcpServers(): Promise<unknown> {
    return this.runCli<unknown>(["mcp", "list"], 20_000);
  }

  /** pi's models as `provider/id`. */
  piModels(): Promise<string[]> {
    return this.agentModels("pi");
  }

  async focusTerminal(terminalId: string): Promise<void> {
    try {
      await this.orca.host.call("terminal.focus", { terminalId });
    } catch {
      const result = await this.runCli<{ navigated?: boolean }>(["terminal", "switch", "--terminal", terminalId]);
      if (!result?.navigated) throw new Error("Orca could not show that terminal.");
    }
  }

  async closeTerminal(terminalId: string): Promise<void> {
    await this.orca.host.call("terminal.close", { terminalId }).catch(() => this.runCli(["terminal", "close", "--terminal", terminalId]));
  }

  async notify(title: string, body?: string): Promise<{ ok: true } | { ok: false; error: string }> {
    try {
      await this.orca.host.call("notifications.show", { title, ...(body ? { body: cutText(body, 1000) } : {}) });
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async openFile(workspaceId: string, path: string): Promise<void> {
    await this.orca.host.call("editor.open", { workspaceId, path });
  }
}
