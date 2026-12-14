// Windows: Orca ships its CLI there as `resources\bin\orca.exe` (a native launcher, not a shell script), Node serves
// local sockets as named pipes, PATH is split by `;` under a key of any case, and workspaces can be in WSL.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, win32 } from "node:path";
import { build } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runOrca } from "../src/cli/orca-cli";
import { cliBeside, cliCommand, cliFromEnv, cliOnPath, listModelsCommand, OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { clientPathsFile, installClientCommand, writeCurrent } from "../src/worker/client-install";
import { onAgentLaunch, onAgentPrompt, type HookDeps } from "../src/worker/hooks";
import { listenRetrying } from "../src/worker/listen";
import { Store } from "../src/worker/store";
import { EventLog } from "../src/worker/event-log";
import { WorkItems } from "../src/worker/work-items";
import { baseName, commandLineTooLong, dataDir, isWslPath, orcaCliName, rootKey, socketPath } from "../src/shared/paths";
import type { AppState, ProjectView } from "../src/shared/views";
import { projectOfFocus } from "../src/ui/team/project";

const worker: OrcaWorker = {
  api: { major: 1, minor: 9 },
  host: { call: async <T,>() => ({}) as T, has: () => true },
  commands: { register: () => ({ dispose() {} }) },
  events: { on: () => ({ dispose() {} }) },
  hooks: { on: () => ({ dispose() {} }) },
  panels: { handle: () => ({ dispose() {} }), post() {} },
  storage: { get: async () => null, set: async () => undefined },
  settings: { get: async () => null },
  log() {},
};
const unexpectedIntakeCall = async (): Promise<never> => {
  throw new Error("Unexpected intake API call in test");
};
const intake = {
  intakeStatus: unexpectedIntakeCall,
  intakeAdd: unexpectedIntakeCall,
  intakeResume: unexpectedIntakeCall,
  intakeAbandon: unexpectedIntakeCall,
  intakeAddOutcome: unexpectedIntakeCall,
  intakeIssues: unexpectedIntakeCall,
  intakeSend: unexpectedIntakeCall,
  intakeSendOutcome: unexpectedIntakeCall,
  intakePending: unexpectedIntakeCall,
  intakeSweep: unexpectedIntakeCall,
  intakeAutomations: unexpectedIntakeCall,
  factoryPending: unexpectedIntakeCall,
};

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "oat-win-"));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("finding Orca's CLI", () => {
  // Deep enough that the five folders cliBeside walks up stay inside the test's own (no /bin/orca from the system).
  const install = () => join(root, "a", "b", "c", "d");
  const ship = (...parts: string[]) => {
    mkdirSync(join(install(), ...parts.slice(0, -1)), { recursive: true });
    writeFileSync(join(install(), ...parts), "");
    return join(install(), ...parts);
  };

  it("takes orca.exe beside Orca.exe on Windows", () => {
    const cli = ship("resources", "bin", "orca.exe");
    expect(cliBeside(join(install(), "Orca.exe"), "win32")).toBe(cli);
  });

  it("looks nowhere else on Windows: the folders above C:\\Program Files\\Orca include C:\\, where any user can add one", () => {
    ship("bin", "orca.exe");
    ship("resources", "bin", "orca.exe");
    expect(cliBeside(join(install(), "app", "Orca.exe"), "win32")).toBeNull();
  });

  it("takes the orca script elsewhere, and never a launcher of the other platform", () => {
    const script = ship("resources", "bin", "orca");
    expect(cliBeside(join(install(), "orca"), "linux")).toBe(script);
    rmSync(script);
    ship("resources", "bin", "orca.exe");
    expect(cliBeside(join(install(), "orca"), "linux")).toBeNull();
  });

  it("names the launcher by platform", () => {
    expect(orcaCliName("win32")).toBe("orca.exe");
    expect(orcaCliName("darwin")).toBe("orca");
    expect(orcaCliName("linux")).toBe("orca");
  });

  it("finds the shim Orca names on Linux, where nothing sits beside the AppImage", () => {
    const shimDir = join(root, "linux-orca-cli-shim");
    mkdirSync(shimDir, { recursive: true });
    const shim = join(shimDir, "orca");
    writeFileSync(shim, "");
    expect(cliFromEnv({ ORCA_CLI_COMMAND: shim }, "linux")).toBe(shim);
    expect(cliFromEnv({ ORCA_CLI_BIN_DIR: shimDir }, "linux")).toBe(shim);
    expect(cliFromEnv({ ORCA_CLI_COMMAND: join(root, "gone"), ORCA_CLI_BIN_DIR: join(root, "gone") }, "linux")).toBeNull();
  });

  it("falls back to the orca on PATH, never on Windows", () => {
    const bin = join(root, "path-bin");
    mkdirSync(bin, { recursive: true });
    const cli = join(bin, "orca");
    writeFileSync(cli, "");
    expect(cliOnPath({ PATH: bin }, "linux")).toBe(cli);
    expect(cliOnPath({ PATH: bin }, "win32")).toBeNull();
    expect(cliOnPath({ PATH: "/nonexistent-orca-path" }, "darwin")).toBeNull();
  });

  it("uses the CLI Orca names when none sits beside its executable", () => {
    const shimDir = join(root, "shim");
    mkdirSync(shimDir, { recursive: true });
    const shim = join(shimDir, "orca");
    writeFileSync(shim, "");
    vi.stubEnv("ORCA_CLI_COMMAND", shim);
    expect(new OrcaAdapter(worker).cliPath).toBe(shim);
  });
});

describe("running Orca's CLI", () => {
  const winCli = "C:\\Program Files\\Orca\\resources\\bin\\orca.exe";
  const profile = "C:\\Users\\me\\AppData\\Roaming\\orca";

  it("runs orca.exe itself on Windows, with no console window and a small environment aimed at the profile", () => {
    const env = { SystemRoot: "C:\\Windows", TEMP: "C:\\Temp", APPDATA: "C:\\Users\\me\\AppData\\Roaming", Path: "C:\\other", ELECTRON_RUN_AS_NODE: "1", ORCA_TERMINAL_HANDLE: "term_x" };
    const run = cliCommand(winCli, ["status", "--json"], profile, "win32", env);
    expect(run.file).toBe(winCli);
    expect(run.args).toEqual(["status", "--json"]);
    expect(run.options.windowsHide).toBe(true);
    expect(run.options.env).toEqual({
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Temp",
      APPDATA: "C:\\Users\\me\\AppData\\Roaming",
      PATH: "C:\\Program Files\\Orca\\resources\\bin;C:\\Windows\\System32;C:\\Windows",
      ORCA_USER_DATA_PATH: profile,
    });
  });

  it("finds Windows variables whatever their case", () => {
    const run = cliCommand(winCli, [], profile, "win32", { SYSTEMROOT: "D:\\Win", windir: "D:\\Win" });
    expect(run.options.env).toMatchObject({ SYSTEMROOT: "D:\\Win", windir: "D:\\Win", PATH: "C:\\Program Files\\Orca\\resources\\bin;D:\\Win\\System32;D:\\Win" });
  });

  it("runs the orca script through bash on macOS and Linux, as before", () => {
    const run = cliCommand("/Applications/Orca.app/Contents/Resources/bin/orca", ["status", "--json"], "/Users/me/orca", "darwin", { TMPDIR: "/var/t/" });
    expect(run.file).toBe("/bin/bash");
    expect(run.args).toEqual(["/Applications/Orca.app/Contents/Resources/bin/orca", "status", "--json"]);
    expect(run.options.env).toMatchObject({ PATH: "/Applications/Orca.app/Contents/Resources/bin:/usr/bin:/bin:/usr/sbin:/sbin", TMPDIR: "/var/t/", ORCA_USER_DATA_PATH: "/Users/me/orca" });
  });

  it("asks pi or omp for its models through cmd on Windows, and a login shell elsewhere", () => {
    expect(listModelsCommand("pi", "win32", { ComSpec: "C:\\Windows\\system32\\cmd.exe" })).toEqual({ file: "C:\\Windows\\system32\\cmd.exe", args: ["/d", "/s", "/c", "pi --list-models"] });
    expect(listModelsCommand("omp", "win32", {})).toEqual({ file: "cmd.exe", args: ["/d", "/s", "/c", "omp --list-models"] });
    expect(listModelsCommand("pi", "darwin", {})).toEqual({ file: "/bin/zsh", args: ["-lc", "pi --list-models"] });
  });

  it("names Windows' command-line limit only on Windows", () => {
    expect(commandLineTooLong({ code: "ENAMETOOLONG" }, "win32")).toMatch(/too long for a Windows command line/);
    expect(commandLineTooLong({ code: "ENAMETOOLONG" }, "linux")).toBeNull();
    expect(commandLineTooLong({ code: "E2BIG" }, "win32")).toBeNull();
    expect(commandLineTooLong(null, "win32")).toBeNull();
  });

  it("keeps the error Node throws before the call starts, other than Windows' length limit", async () => {
    const adapter = new OrcaAdapter(worker);
    Object.assign(adapter, { cli: process.execPath });
    await expect(adapter.runCli(["a\0b"])).rejects.toMatchObject({ name: "TypeError", code: "ERR_INVALID_ARG_VALUE" });
  });

  it("answers the plugin when agent-team's own call can't start, instead of crashing agent-team", async () => {
    vi.stubEnv("ORCA_CLI_COMMAND", process.execPath);
    await expect(runOrca(["a\0b"], 5_000)).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/null bytes/) });
  });
});

describe.runIf(process.platform === "win32")("running Orca's CLI on Windows", () => {
  it("says when a prompt is too long for a Windows command line (about 32,000 characters)", async () => {
    const adapter = new OrcaAdapter(worker);
    Object.assign(adapter, { cli: process.execPath });
    await expect(adapter.runCli(["agent", "launch", "--prompt", "x".repeat(40_000)])).rejects.toThrow(/too long for a Windows command line/);
  });

  it("says so too for a launch agent-team makes as the lead", async () => {
    vi.stubEnv("ORCA_CLI_COMMAND", process.execPath);
    await expect(runOrca(["agent", "launch", "--prompt", "x".repeat(40_000)], 5_000)).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/too long for a Windows command line/) });
  });
});

describe("the Orca profile the worker aims at", () => {
  it("is the one Orca names in the worker's environment, and an agent can't change it", () => {
    vi.stubEnv("ORCA_USER_DATA_PATH", join(root, "profile-b"));
    const adapter = new OrcaAdapter(worker);
    expect(adapter.profilePath).toBe(join(root, "profile-b"));
    adapter.learnProfile(join(root, "elsewhere"));
    expect(adapter.profilePath).toBe(join(root, "profile-b"));
  });

  it("is learned from an agent when Orca names none", () => {
    vi.stubEnv("ORCA_USER_DATA_PATH", "");
    const adapter = new OrcaAdapter(worker);
    adapter.learnProfile(join(root, "reported"));
    expect(adapter.profilePath).toBe(join(root, "reported"));
  });
});

describe("the agent-team socket", () => {
  it("is a named pipe on Windows and a Unix socket in the user's ~/.orca-conductor elsewhere", () => {
    const key = rootKey("/plugins/conductor");
    expect(socketPath("/plugins/conductor", "win32")).toBe(`\\\\.\\pipe\\orca-conductor-${key}`);
    expect(socketPath("/plugins/conductor", "darwin", "/Users/me")).toBe(`/Users/me/.orca-conductor/${key}.sock`);
  });

  it("names the same pipe however the plugin folder's path is cased on Windows, where paths ignore case", () => {
    expect(socketPath("C:\\Users\\Me\\Plugins\\Conductor", "win32")).toBe(socketPath("c:\\users\\me\\plugins\\conductor", "win32"));
    expect(socketPath("/Users/Me/plugins", "darwin")).not.toBe(socketPath("/users/me/plugins", "darwin"));
  });

  const testPath = () => (process.platform === "win32" ? `\\\\.\\pipe\\conductor-test-${randomUUID()}` : join(root, `${randomUUID().slice(0, 8)}.sock`));
  const held = async (path: string): Promise<Server> => {
    const holder = createServer();
    await new Promise<void>((resolve) => holder.listen(path, resolve));
    return holder;
  };

  it("is waited for while another worker holds it (Orca can start a new worker before the old one lets go)", async () => {
    const path = testPath();
    const old = await held(path);
    const next = createServer();
    const logs: string[] = [];
    const listening = new Promise<void>((resolve) => next.once("listening", resolve));
    listenRetrying(next, path, (message) => logs.push(message), 40, 50);
    setTimeout(() => old.close(), 300);
    await listening;
    expect(logs).toEqual([]);
    next.close();
  });

  it("says once when it is still taken after the tries, and still takes it when it is let go", async () => {
    const path = testPath();
    const holder = await held(path);
    const next = createServer();
    const listen = process.platform === "win32" ? vi.spyOn(next, "listen") : undefined;
    const logs: string[] = [];
    await new Promise<void>((resolve) => listenRetrying(next, path, (message) => (logs.push(message), resolve()), 3, 20));
    if (listen) expect(listen).toHaveBeenCalledTimes(3);
    expect(logs).toEqual([expect.stringContaining("still trying")]);
    const listening = new Promise<void>((resolve) => next.once("listening", resolve));
    holder.close();
    await listening;
    expect(logs).toHaveLength(1);
    next.close();
  });

  it("is not taken by a worker that closed while it waited", async () => {
    const path = testPath();
    const holder = await held(path);
    const next = createServer();
    listenRetrying(next, path, () => undefined, 40, 30);
    await new Promise((resolve) => setTimeout(resolve, 80));
    next.close();
    await new Promise<void>((resolve) => holder.close(() => resolve()));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(next.listening).toBe(false);
    const after = createServer();
    await new Promise<void>((resolve, reject) => {
      after.once("error", reject);
      after.listen(path, resolve);
    });
    after.close();
  });
});

it.skipIf(process.platform !== "win32")("uses the actual installed wrapper in native Git Bash and refuses linked bootstrap paths", async () => {
  const gitRoots = [process.env.ProgramFiles, process.env.ProgramW6432, process.env["ProgramFiles(x86)"]]
    .filter((path): path is string => !!path)
    .map((path) => join(path, "Git"));
  if (process.env.LOCALAPPDATA) gitRoots.push(join(process.env.LOCALAPPDATA, "Programs", "Git"));
  const git = gitRoots.find((path) => existsSync(join(path, "bin", "bash.exe")));
  if (!git) throw new Error("Native Git Bash is required to exercise the Conductor wrapper");
  const msys = (path: string) => path.replaceAll("\\", "/");
  const home = join(root, "profile with spaces");
  const shellHome = join(root, "different shell home");
  mkdirSync(shellHome);
  const installed = installClientCommand(home);
  const pluginRoot = join(root, "plugin with spaces");
  const launcher = join(pluginRoot, "bin", "orca-conductor");
  mkdirSync(dirname(launcher), { recursive: true });
  copyFileSync(join(__dirname, "../bin/orca-conductor"), launcher);
  await build({
    entryPoints: [join(__dirname, "../src/cli/orca-conductor.ts")], outfile: join(pluginRoot, "dist", "orca-conductor.cjs"),
    bundle: true, platform: "node", format: "cjs", logLevel: "silent",
  });
  const socketPathForFixture = socketPath(pluginRoot, "win32", home);
  const pipe = createServer((socket) => socket.once("data", () => socket.end('{"text":"native pipe","isError":false}\n')));
  const listening = once(pipe, "listening");
  pipe.listen(socketPathForFixture);
  await listening;
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(?:path|home|userprofile|agent_team_node|orca_conductor_socket)$/i.test(key),
  ));
  const system = process.env.SystemRoot ?? "C:\\Windows";
  const path = [join(git, "usr", "bin"), join(system, "System32", "WindowsPowerShell", "v1.0")].join(";");
  const run = () => new Promise<{ code: number; out: string; err: string }>((resolve) => {
    const script = 'case "$HOME" in *"different shell home"*) ;; *) exit 98 ;; esac; command -v node >/dev/null 2>&1 && exit 99; exec "$@"';
    execFile(join(git, "bin", "bash.exe"), ["--noprofile", "--norc", "-c", script, "--", msys(installed), "sessions"], {
      env: { ...env, USERPROFILE: home, HOME: msys(shellHome), PATH: path }, timeout: 10_000, windowsHide: true,
    }, (error, out, err) => resolve({ code: error ? Number(error.code ?? 1) : 0, out, err }));
  });
  try {
    writeCurrent(home, { socket: socketPathForFixture, pluginRoot, node: process.execPath, pid: process.pid });
    expect(await run()).toMatchObject({ code: 0, out: "native pipe\n", err: "" });
    const paths = clientPathsFile(home);
    const linked = join(root, "linked bootstrap");
    linkSync(paths, linked);
    expect(await run()).toMatchObject({ code: 1, err: "orca-conductor: unsafe launcher metadata path\n" });
    rmSync(linked);
    const state = win32.dirname(paths);
    const legacy = join(home, ".orca-ensemble");
    renameSync(state, legacy);
    symlinkSync(legacy, state, "junction");
    expect(await run()).toMatchObject({ code: 1, err: "orca-conductor: unsafe launcher metadata path\n" });
  } finally {
    pipe.close();
  }
}, 35_000);

describe("the plugin's state folder", () => {
  it("is one folder however the plugin folder's path is cased on Windows, as the pipe is", () => {
    expect(dataDir("C:\\Users\\Me\\Plugins\\Conductor", "win32")).toBe(dataDir("c:\\users\\me\\plugins\\conductor", "win32"));
    expect(dataDir("/Users/Me/plugins", "darwin")).not.toBe(dataDir("/users/me/plugins", "darwin"));
  });
});

describe("project names", () => {
  it("are the last folder of a Windows path with either separator", () => {
    expect(baseName("C:\\Users\\me\\web", "win32")).toBe("web");
    expect(baseName("C:/Users/me/web", "win32")).toBe("web");
    expect(baseName("C:\\Users\\me\\web\\", "win32")).toBe("web");
    expect(baseName("C:\\", "win32")).toBe("C:");
  });

  it("split at / only on macOS and Linux, as before, where \\ is part of a name", () => {
    expect(baseName("/srv/qa\\release", "linux")).toBe("qa\\release");
    expect(baseName("/home/me/web", "darwin")).toBe("web");
    expect(baseName("/home/me/web/", "darwin")).toBe("");
  });
});

describe("starting a team from the panel on Windows", () => {
  it("refuses a WSL workspace, whose agents can't reach the plugin", async () => {
    const dir = join(root, ".data");
    const api = createApi({ adapter: new OrcaAdapter(worker), store: new Store(dir), workItems: new WorkItems(dir), eventLog: new EventLog(dir), intake, settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [], platform: "win32" });
    await expect(api.start({ workspacePath: "\\\\wsl.localhost\\Ubuntu\\repo", team: { preset: "any" }, request: "go" } as never)).rejects.toThrow(/WSL/);
    await expect(api.start({ projectPath: "//wsl$/Ubuntu/repo", newWorkspace: { name: "w" }, team: { preset: "any" }, request: "go" } as never)).rejects.toThrow(/WSL/);
    await expect(api.adopt({ terminalId: "t", workspaceId: null, path: "\\\\wsl$\\Ubuntu\\repo", team: { preset: "any" } } as never)).rejects.toThrow(/WSL/);
    // A new worktree is made in the project, whatever workspace is named beside it; else the lead runs in the workspace.
    await expect(api.start({ workspacePath: "C:\\repo", projectPath: "\\\\wsl$\\Ubuntu\\repo", newWorkspace: { name: "w" }, team: { preset: "any" }, request: "go" } as never)).rejects.toThrow(/WSL/);
    await expect(api.start({ workspacePath: "\\\\wsl$\\Ubuntu\\repo", projectPath: "C:\\repo", team: { preset: "any" }, request: "go" } as never)).rejects.toThrow(/WSL/);
    // The planner checks the team file it writes with agent-team.
    await expect(api.planTeam({ root: "\\\\wsl.localhost\\Ubuntu\\repo", goal: "a team", name: "team" })).rejects.toThrow(/WSL/);
  });
});

describe("the project the start dialog picks", () => {
  const project = (id: string, path: string): ProjectView => ({ id, name: id.toLowerCase(), path, kind: "git", hostId: "local", teams: [] });
  const focus = (path: string, projectId: string | null): AppState["focused"] => ({ workspaceId: null, name: "feature", branch: "feature", path, projectId, projectPath: null, projectName: null, projectKind: "git", agents: [] });
  const a = project("A", "C:\\src\\a");
  const b = project("B", "C:\\src\\b");

  it("is the focused workspace's own project, wherever its worktree is", () => {
    expect(projectOfFocus([a, b], focus("D:\\worktrees\\feature", "B"))).toBe(b);
    expect(projectOfFocus([a, b], focus("C:\\src\\a\\.worktrees\\feature", "B"))).toBe(b);
  });

  it("contains the focused worktree, in a Windows path with either separator", () => {
    expect(projectOfFocus([a, b], focus("C:\\src\\b\\.worktrees\\feature", null))).toBe(b);
    expect(projectOfFocus([a, b], focus("C:/src/b/.worktrees/feature", null))).toBe(b);
    expect(projectOfFocus([project("A", "/src/a"), project("B", "/src/b")], focus("/src/b/.worktrees/feature", null))?.id).toBe("B");
  });

  it("compares Windows paths in any case, with or without a trailing separator", () => {
    expect(projectOfFocus([a, project("B", "C:\\Src\\B")], focus("c:/src/b/.worktrees/feature", null))?.id).toBe("B");
    expect(projectOfFocus([a, project("B", "C:\\src\\b\\")], focus("C:\\src\\b\\.worktrees\\feature", null))?.id).toBe("B");
    expect(projectOfFocus([a, project("B", "C:\\src\\b\\")], focus("C:\\src\\b", null))?.id).toBe("B");
    expect(projectOfFocus([a, project("D", "D:\\")], focus("D:\\feature", null))?.id).toBe("D");
    // git on Windows prints a share's worktree with /.
    expect(projectOfFocus([a, project("N", "\\\\NAS\\Code\\Repo")], focus("//NAS/Code/Repo/.worktrees/feature", null))?.id).toBe("N");
  });

  it("compares macOS and Linux paths as before: \\ and case are part of a name, and / holds only itself", () => {
    const posixA = project("A", "/src/a");
    expect(projectOfFocus([posixA, project("B", "/src/a\\b")], focus("/src/a\\b/feature", null))?.id).toBe("B");
    expect(projectOfFocus([posixA, project("B", "/Src/B")], focus("/src/b/feature", null))?.id).toBe("A");
    expect(projectOfFocus([project("R", "/"), project("B", "/src/b")], focus("/src/b/feature", null))?.id).toBe("B");
  });
});

describe("the launch hook on Windows", () => {
  let store: Store;
  beforeEach(async () => {
    store = new Store(join(root, ".data"));
    await store.load();
  });
  const deps = (): HookDeps => ({ orca: worker, store, pluginRoot: "C:\\plugins\\conductor", socket: "\\\\.\\pipe\\orca-conductor-x", nodeBin: "C:\\Orca\\Orca.exe", platform: "win32", settings: async () => ({ directive: true, defaultTeam: "" }) });

  it("puts agent-team first on PATH with Windows' separator", async () => {
    const event = await onAgentLaunch(deps(), { agent: "codex", workspaceId: "p::C:\\repo", terminalId: "t1", command: "codex", env: {} });
    expect(event.env.PATH?.startsWith("C:\\plugins\\conductor\\bin;")).toBe(true);
    expect(event.env.AGENT_TEAM_SOCKET).toBe("\\\\.\\pipe\\orca-conductor-x");
  });

  it("keeps one path key, whatever its case, and what an earlier hook put on it", async () => {
    const event = await onAgentLaunch(deps(), { agent: "codex", workspaceId: "p::C:\\repo", terminalId: "t1", command: "codex", env: { Path: "C:\\tools" } });
    expect(Object.keys(event.env).filter((key) => key.toLowerCase() === "path")).toEqual(["Path"]);
    expect(event.env.Path).toBe("C:\\plugins\\conductor\\bin;C:\\tools");
  });

  it("sends one path key when earlier hooks set it twice, in different case", async () => {
    const launch = (env: Record<string, string>) => onAgentLaunch(deps(), { agent: "codex", workspaceId: "p::C:\\repo", terminalId: "t1", command: "codex", env });
    const upper = await launch({ PATH: "C:\\b", Path: "C:\\a" });
    expect(Object.keys(upper.env).filter((key) => key.toLowerCase() === "path")).toEqual(["PATH"]);
    expect(upper.env.PATH).toBe("C:\\plugins\\conductor\\bin;C:\\b");
    const mixed = await launch({ Path: "C:\\a", PATH: "C:\\b" });
    expect(Object.keys(mixed.env).filter((key) => key.toLowerCase() === "path")).toEqual(["Path"]);
    expect(mixed.env.Path).toBe("C:\\plugins\\conductor\\bin;C:\\a");
  });

  it("doesn't make a WSL agent a lead when its prompt starts with @team after start, as the launch doesn't", async () => {
    const event = { agent: "claude", terminalId: "t3", prompt: "@team\nfix the bug", inputKind: "user" };
    expect(await onAgentPrompt(deps(), event, async () => ({ workspaceId: "p::\\\\wsl$\\Ubuntu\\repo", path: "\\\\wsl$\\Ubuntu\\repo" }))).toBeNull();
    expect(store.lead("t3")).toBeFalsy();
  });

  it("knows WSL paths only on Windows: on macOS and Linux a // path is a local one", async () => {
    const event = await onAgentLaunch({ ...deps(), platform: "linux", pluginRoot: "/plugins/conductor" }, { agent: "codex", workspaceId: "p:://wsl.localhost/project", terminalId: "t1", command: "codex", env: {} });
    expect(event.env.PATH?.startsWith("/plugins/conductor/bin:")).toBe(true);
  });

  it("leaves a WSL launch exactly as it was: the desktop's paths, pipe and command rewrites mean nothing there", async () => {
    await store.addLaunch({ id: "L0000AAAA", kind: "member", prompt: "the task", systemPrompt: "You are writer", member: { leadTerminalId: "lead1", role: "writer", agent: "claude", model: "haiku", title: "writer#1" }, createdAt: new Date().toISOString() });
    const devicePaths = ["\\\\?\\UNC\\wsl.localhost\\Ubuntu\\repo", "\\\\?\\UNC\\wsl$\\Ubuntu\\repo", "\\\\.\\UNC\\wsl$\\Ubuntu\\repo", "//?/UNC/wsl.localhost/Ubuntu/repo", "//./UNC/wsl.localhost/Ubuntu/repo", "\\\\?\\UNC/wsl$/Ubuntu/repo"];
    for (const path of ["\\\\wsl.localhost\\Ubuntu\\home\\me\\repo", "\\\\WSL$\\Ubuntu\\repo", "//wsl.localhost/Ubuntu/repo", "//wsl$/Ubuntu/repo", "\\\\wsl$/Ubuntu/repo", ...devicePaths]) {
      expect(isWslPath(path)).toBe(true);
      const launch = { agent: "claude", workspaceId: `p::${path}`, terminalId: "t2", command: `claude '[conductor:L0000AAAA]\nthe task'`, env: {} };
      expect(await onAgentLaunch(deps(), { ...launch, env: {} })).toEqual(launch);
    }
    expect(store.launch("L0000AAAA")).toBeDefined();
    expect(store.member("t2")).toBeFalsy();
    for (const path of ["C:\\repo", "\\\\server\\wsl$\\repo", "\\\\wslhost\\share", "\\\\?\\C:\\wsl$\\repo", "\\\\.\\pipe\\wsl$\\x"]) expect(isWslPath(path)).toBe(false);
    expect(isWslPath(null)).toBe(false);
  });
});
