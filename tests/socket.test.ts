// The agent-team socket lives in a folder of this user's alone, and the commands connect only to a socket this user
// owns: another local user can't stand in for the plugin (as they could at the /tmp path of versions before 0.5.9).
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { once } from "node:events";
import { connect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { currentFile, rootKey, socketOwner, socketPath } from "../src/shared/paths";
import type { ShimRequest } from "../src/shared/ipc";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi, type Api } from "../src/worker/api";
import { handleClient } from "../src/worker/client";
import { clientPathsFile, installClientCommand, writeCurrent } from "../src/worker/client-install";
import { checkTeam } from "../src/shared/team";
import type { ShimResponse } from "../src/shared/ipc";
import type { GrantRequestView } from "../src/shared/views";
import { CONDUCTOR_PANEL_CONTRIBUTION_ID, createOwnerRegistry } from "../src/worker/approval-grants";
import { ApprovalService } from "../src/worker/approvals";
import { handleOwnerAction } from "../src/worker/client";
import { CommandResults } from "../src/worker/command-results";
import { commandReader } from "../src/worker/commands-api";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { GithubError, type GithubIssue } from "../src/worker/github";
import { shellQuote } from "../src/worker/hooks";
import { IntakeService, type IntakeServiceDeps } from "../src/worker/intake";
import { IntakeStore } from "../src/worker/intake-store";
import { IntakeSweep } from "../src/worker/intake-sweep";
import { privateSocketFolder } from "../src/worker/listen";
import { createLimits } from "../src/worker/limits";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const uid = process.getuid?.();
let base: string;
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(uid === undefined ? tmpdir() : "/tmp", "oe-sock-")));
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const serve = (path: string, answer: (line: string) => string | null | Promise<string | null> = () => '{"text":"pong","isError":false}'): Promise<Server> =>
  new Promise((resolve) => {
    const server = createServer((socket) => {
      socket.setEncoding("utf8");
      let buffer = "";
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        const end = buffer.indexOf("\n");
        if (end >= 0) void Promise.resolve(answer(buffer.slice(0, end))).then(
          (line) => line === null ? socket.destroy() : socket.end(`${line}\n`),
          () => socket.destroy(),
        );
      });
    });
    server.listen(path, () => resolve(server));
  });

describe("where the socket is", () => {
  it("is in the user's ~/.orca-conductor, or a folder of the user's in /tmp when that path is too long", () => {
    const key = rootKey("/plugins/ensemble");
    expect(socketPath("/plugins/ensemble", "linux", "/home/me", 501)).toBe(`/home/me/.orca-conductor/${key}.sock`);
    expect(socketPath("/plugins/ensemble", "linux", `/home/${"x".repeat(90)}`, 501)).toBe(`/tmp/orca-conductor-501/${key}.sock`);
    expect(socketPath("/plugins/ensemble", "win32", "C:\\Users\\me")).toBe(`\\\\.\\pipe\\orca-conductor-${key}`);
  });
});

describe.skipIf(uid === undefined)("whose socket it is", () => {
  it("is this user's own socket, another user's, or nothing", async () => {
    const path = join(base, "s.sock");
    expect(socketOwner(path)).toBe("none");
    const server = await serve(path);
    try {
      expect(socketOwner(path)).toBe("own");
      expect(socketOwner(path, uid! + 1)).toBe("foreign");
    } finally {
      server.close();
    }
    writeFileSync(join(base, "file"), "");
    expect(socketOwner(join(base, "file"))).toBe("none");
    expect(socketOwner("\\\\.\\pipe\\orca-conductor-x")).toBe("own");
  });

  it("is served only from a folder of this user's alone", () => {
    const home = join(base, "home");
    mkdirSync(home);
    // Made private, or tightened when it already exists.
    expect(privateSocketFolder(join(home, ".orca-conductor", "k.sock"), uid, home)).toBeNull();
    expect(statSync(join(home, ".orca-conductor")).mode & 0o777).toBe(0o700);
    chmodSync(join(home, ".orca-conductor"), 0o755);
    expect(privateSocketFolder(join(home, ".orca-conductor", "k.sock"), uid, home)).toBeNull();
    expect(statSync(join(home, ".orca-conductor")).mode & 0o777).toBe(0o700);
    // Outside the home folder: a link, or someone else's folder, is refused.
    mkdirSync(join(base, "theirs"));
    symlinkSync(join(base, "theirs"), join(base, "link"));
    expect(privateSocketFolder(join(base, "link", "k.sock"), uid, home)).toContain("is not a folder");
    expect(privateSocketFolder(join(base, "theirs", "k.sock"), uid! + 1, home)).toContain("belongs to another user");
  });
});

describe.skipIf(uid === undefined)("the commands", () => {
  /** Builds a command into a plugin folder of its own, and runs it there with this home. */
  const command = async (name: "agent-team" | "orca-conductor", root: string) => {
    const file = join(root, "dist", `${name}.cjs`);
    await build({ entryPoints: [join(__dirname, "..", "src", "cli", `${name}.ts`)], bundle: true, platform: "node", format: "cjs", outfile: file, logLevel: "silent" });
    return (args: string[], env: Record<string, string>, timeout = 15_000, stdin?: string, cwd?: string) =>
      new Promise<{ code: number; out: string; err: string }>((resolve) => {
        const child = execFile(process.execPath, [file, ...args], { timeout, cwd, env: { PATH: process.env.PATH ?? "", ...env } }, (error, stdout, stderr) => resolve({ code: error ? Number(error.code ?? 1) : 0, out: String(stdout), err: String(stderr) }));
        child.stdin?.end(stdin);
      });
  };

  it("carries the complete limits API response and clear requests through the real CLI socket", async () => {
    const home = join(base, "home");
    mkdirSync(home, { mode: 0o700 });
    const run = await command("orca-conductor", join(base, "plugin"));
    const socket = join(base, "limits.sock");
    const since = "2026-12-16T10:05:00.000Z";
    const stored = { since, source: "screen", matcherId: "example", quote: "usage limit", hits: 1, lastHitAt: since, projectId: null, runId: null };
    writeFileSync(join(home, "limits.json"), JSON.stringify({ version: 1, limits: [
      { ...stored, key: "claude:haiku", agent: "claude", model: "haiku", resetsAt: null },
      { ...stored, key: "omp:default", agent: "omp", model: null, resetsAt: "2026-12-16T10:35:00.000Z" },
    ] }));
    const events = new EventLog(home);
    const limits = createLimits({
      dir: home, now: () => new Date(since), sessionOf: () => undefined, ownerSettings: () => undefined,
      readScreen: async () => [], readConversation: async () => [], alive: async () => true, endedByWorker: () => false,
      appendEvent: (entry, at) => events.append(entry, at), log: () => {},
    });
    const api = createApi({ adapter: {} as OrcaAdapter, store: new Store(home), workItems: new WorkItems(home), eventLog: events, limits,
      settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
    const server = await serve(socket, async (line) => JSON.stringify(await handleClient(JSON.parse(line) as ShimRequest, {
      api, lastReply: async () => null, send: async () => false, state: () => null, workspaces: async () => [],
    })));
    const env = { HOME: home, ORCA_CONDUCTOR_SOCKET: socket };
    try {
      const json = await run(["limits", "--json"], env);
      expect(json).toMatchObject({ code: 0, err: "" });
      const view = await api.limits();
      expect(view.limits.map(({ key }) => key)).toEqual(["omp:default", "claude:haiku"]);
      expect(JSON.parse(json.out)).toEqual(view);
      const text = await run(["limits"], env);
      expect(text).toMatchObject({ code: 0, err: "" });
      expect(text.out.trim().split("\n").map((line) => line.split(" limited since")[0])).toEqual(["default", "haiku"]);
      expect(await run(["limits", "clear", "haiku"], env)).toMatchObject({ code: 0, err: "" });
      expect((await api.limits()).limits.map(({ key }) => key)).toEqual(["omp:default"]);
      expect(await run(["limits", "clear", "omp:default"], env)).toMatchObject({ code: 0 });
      expect(await run(["limits"], env)).toMatchObject({ code: 0, out: expect.stringContaining("No model is limited.") });
      expect(await run(["limits", "clear", "haiku"], env)).toMatchObject({ code: 1, err: expect.stringContaining("No such limit.") });
      writeFileSync(join(home, "limits.json"), "{damaged");
      const damaged = await api.limits();
      expect(damaged.problem).toMatch(/invalid.json/i);
      expect(await run(["limits"], env)).toEqual({ code: 0, out: `No model is limited.\n${damaged.problem}\n`, err: "" });
      expect(readFileSync(join(home, "limits.json"), "utf8")).toBe("{damaged");
    } finally {
      limits.stop();
      server.close();
    }
  });

  it("lists saved commands over the CLI socket in text and JSON, but cannot run them", async () => {
    const home = join(base, "home");
    const root = join(base, "checkout");
    const namespace = join(home, "state");
    mkdirSync(home, { mode: 0o700 });
    mkdirSync(namespace, { mode: 0o700 });
    mkdirSync(join(root, ".conductor"), { recursive: true });
    writeFileSync(join(root, ".conductor", "factory.json"), JSON.stringify({
      version: 1, commands: [{ id: "unit", name: "Unit tests", line: "echo 'not part of the list'" }],
    }));
    const adapter = new OrcaAdapter({
      host: { call: async () => ({ projects: [{ id: "p", path: root, hostId: "local" }] }) },
    } as unknown as OrcaWorker);
    const results = new CommandResults(namespace, Date.now, home);
    const api = createApi({ adapter, store: new Store(namespace), workItems: new WorkItems(namespace), eventLog: new EventLog(namespace),
      settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [] });
    const run = await command("orca-conductor", join(base, "plugin"));
    const socket = join(base, "commands.sock");
    const server = await serve(socket, async (line) => JSON.stringify(await handleClient(JSON.parse(line) as ShimRequest, {
      api, readCommands: commandReader(adapter, results, "cli"), lastReply: async () => null, send: async () => false,
      state: () => null, workspaces: async () => [],
    })));
    const env = { HOME: home, ORCA_CONDUCTOR_SOCKET: socket };
    try {
      expect(await run(["commands", "list", "--project", "p"], env, 15_000, undefined, root))
        .toEqual({ code: 0, out: "unit · Unit tests · Factory · not run yet · Used by 0\n", err: "" });
      const json = await run(["commands", "list", "--project", "p", "--json"], env, 15_000, undefined, root);
      expect(json).toMatchObject({ code: 0, err: "" });
      expect(JSON.parse(json.out)).toEqual({ ok: true, projectId: "p",
        commands: [{ id: "unit", name: "Unit tests", scope: null, usedBy: 0, last: null }],
      });
      const denied = await run(["commands", "run", "unit"], env, 15_000, undefined, root);
      expect(denied).toMatchObject({ code: 1, out: "", err: expect.stringContaining("commands list") });
      expect(await results.executions()).toEqual([]);
    } finally { server.close(); }
  });

  it("agent-team honors explicit response exit codes without changing output streams", async () => {
    const home = join(base, "home");
    mkdirSync(home);
    const run = await command("agent-team", join(base, "plugin"));
    const socket = join(base, "exit.sock");
    let response = { text: "pending", isError: false, exitCode: 4 };
    const server = await serve(socket, () => JSON.stringify(response));
    try {
      const env = { HOME: home, AGENT_TEAM_SOCKET: socket };
      expect(await run(["brief", "{}"], env)).toEqual({ code: 4, out: "pending\n", err: "" });
      response = { text: "failed", isError: true, exitCode: 7 };
      expect(await run(["brief", "{}"], env)).toEqual({ code: 7, out: "", err: "failed\n" });
      response = { text: "ordinary", isError: true, exitCode: 0 };
      expect(await run(["brief", "{}"], env)).toEqual({ code: 0, out: "", err: "ordinary\n" });
    } finally { server.close(); }
  });

  it("agent-team falls back from an old socket to the plugin's own, and never uses another user's", async () => {
    const root = join(base, "plugin");
    const home = join(base, "home");
    mkdirSync(home);
    const run = await command("agent-team", root);
    const own = socketPath(root, process.platform, home);
    expect(privateSocketFolder(own, uid, home)).toBeNull();
    const server = await serve(own);
    try {
      // An agent started by an older version names the /tmp socket, which is gone now.
      const old = await run(["status", "{}"], { HOME: home, ORCA_TERMINAL_HANDLE: "term_x", AGENT_TEAM_SOCKET: join(base, "gone.sock") });
      expect(old).toMatchObject({ code: 0, out: "pong\n" });
      // The named socket answers first when it is there.
      const named = join(base, "named.sock");
      const other = await serve(named, () => '{"text":"named","isError":false}');
      try {
        expect((await run(["status", "{}"], { HOME: home, ORCA_TERMINAL_HANDLE: "term_x", AGENT_TEAM_SOCKET: named })).out).toBe("named\n");
      } finally {
        other.close();
      }
    } finally {
      server.close();
    }
    const none = await run(["status", "{}"], { HOME: home, ORCA_TERMINAL_HANDLE: "term_x", AGENT_TEAM_SOCKET: join(base, "gone.sock") });
    expect(none.code).toBe(2);
    expect(none.err).toContain("the Conductor plugin is not running in Orca");
  }, 60_000);

  it("agent-team sends explicit and piped help topics to the worker", async () => {
    const root = join(base, "plugin");
    const home = join(base, "home");
    mkdirSync(home);
    const run = await command("agent-team", root);
    const path = join(base, "topics.sock");
    const server = await serve(path, (line) => {
      const request = JSON.parse(line) as ShimRequest;
      const { input } = request;
      return request.command === "help" && input && typeof input === "object" && "command" in input && input.command === "brief"
        ? '{"text":"Worker brief help","isError":false}'
        : '{"text":"Not a brief help request","isError":true}';
    });
    try {
      const topic = '{"command":"brief"}';
      const env = { HOME: home, AGENT_TEAM_SOCKET: path, ORCA_TERMINAL_HANDLE: "term_x" };
      for (const [args, stdin] of [
        [["help", "brief"], undefined],
        [["--help", topic], undefined],
        [["-h", "brief"], undefined],
        [["help"], topic],
        [["help", "-"], topic],
        [[], topic],
      ] as const) {
        expect(await run([...args], env, 2_500, stdin), JSON.stringify(args)).toEqual({ code: 0, out: "Worker brief help\n", err: "" });
      }
    } finally {
      server.close();
    }
  });

  it("agent-team reaches the running plugin when an update moved it to another folder", async () => {
    const root = join(base, "plugin");
    const home = join(base, "home");
    mkdirSync(home);
    const run = await command("agent-team", root);
    // The running version serves a socket of its own folder's, and writes it down.
    const pluginRoot = join(base, "newer");
    const running = socketPath(pluginRoot, process.platform, home);
    expect(privateSocketFolder(running, uid, home)).toBeNull();
    writeFileSync(currentFile(home), JSON.stringify({ socket: running, pluginRoot }));
    const server = await serve(running, () => '{"text":"newer","isError":false}');
    try {
      const moved = await run(["status", "{}"], { HOME: home, ORCA_TERMINAL_HANDLE: "term_x", AGENT_TEAM_SOCKET: socketPath(root, process.platform, home) });
      expect(moved).toMatchObject({ code: 0, out: "newer\n" });
    } finally {
      server.close();
    }
  }, 60_000);

  it.each(["agent-team", "orca-conductor"] as const)("%s skips unsafe discovery records and an answering Ensemble endpoint unless named explicitly", async (name) => {
    const home = join(base, "home");
    const discoveredRoot = join(base, "updated-plugin");
    const file = currentFile(home);
    const legacy = join(home, ".orca-ensemble");
    mkdirSync(legacy, { recursive: true, mode: 0o700 });
    const legacySocket = join(legacy, "legacy.sock");
    const record = JSON.stringify({ socket: legacySocket, pluginRoot: discoveredRoot });
    const legacyFile = join(legacy, "current.json");
    writeFileSync(legacyFile, record);
    const run = await command(name, join(base, "plugin"));
    let contacts = 0;
    const old = await serve(legacySocket, () => {
      contacts++;
      return '{"text":"legacy","isError":false}';
    });
    const currentSocket = socketPath(discoveredRoot, process.platform, home);
    expect(privateSocketFolder(currentSocket, uid, home)).toBeNull();
    const current = await serve(currentSocket, () => '{"text":"Conductor","isError":false}');
    const env = { HOME: home, ORCA_TERMINAL_HANDLE: "term_x" };
    // Use a non-retrying command so the deadline catches a blocked FIFO read, not normal reconnect backoff.
    const args = name === "agent-team" ? ["brief", "{}"] : ["sessions"];
    const invoke = (override = {}) => run(args, { ...env, ...override }, 2_000);
    try {
      expect((await invoke()).code).toBe(2);
      writeFileSync(file, record);
      expect((await invoke()).code).toBe(2);
      rmSync(file);
      // These records would reach a healthy endpoint if the CLI followed the link.
      const linked = join(legacy, "linked-current.json");
      const valid = JSON.stringify({ socket: currentSocket, pluginRoot: discoveredRoot });
      writeFileSync(linked, valid);
      for (const link of [symlinkSync, linkSync]) {
        link(linked, file);
        expect((await invoke()).code).toBe(2);
        rmSync(file);
      }
      execFileSync("mkfifo", [file]);
      expect(await invoke()).toMatchObject({ code: 2, err: expect.stringContaining("Conductor plugin is not running") });
      expect(contacts).toBe(0);
      const override = name === "agent-team" ? "AGENT_TEAM_SOCKET" : "ORCA_CONDUCTOR_SOCKET";
      expect(await invoke({ [override]: legacySocket })).toMatchObject({ code: 0, out: "legacy\n" });
      expect(contacts).toBe(1);
      expect(readFileSync(legacyFile, "utf8")).toBe(record);
      expect(readFileSync(linked, "utf8")).toBe(valid);
    } finally {
      old.close();
      current.close();
    }
  });

  it.each(["agent-team", "orca-conductor"] as const)("%s skips even its out-of-home default socket when the Conductor root is linked", async (name) => {
    const home = join(base, "home".repeat(25));
    const root = join(base, "plugin");
    const legacy = join(home, ".orca-ensemble");
    mkdirSync(legacy, { recursive: true, mode: 0o700 });
    symlinkSync(legacy, join(home, ".orca-conductor"));
    const own = socketPath(root, process.platform, home);
    expect(own).toContain(`/tmp/orca-conductor-${uid}/`);
    expect(privateSocketFolder(own, uid, home)).toBeNull();
    const server = await serve(own);
    try {
      const run = await command(name, root);
      const env = { HOME: home, ORCA_TERMINAL_HANDLE: "term_x" };
      const args = name === "agent-team" ? ["brief", "{}"] : ["sessions"];
      expect(await run(args, env, 2_000)).toMatchObject({ code: 2, err: expect.stringContaining("Conductor plugin is not running") });
      const override = name === "agent-team" ? "AGENT_TEAM_SOCKET" : "ORCA_CONDUCTOR_SOCKET";
      expect(await run(args, { ...env, [override]: own }, 2_000)).toMatchObject({ code: 0, out: "pong\n" });
    } finally {
      server.close();
    }
  });

  it("orca-conductor falls back from a stale override to the plugin's own and ignores the legacy override", async () => {
    const root = join(base, "plugin");
    const home = join(base, "home");
    mkdirSync(home);
    const run = await command("orca-conductor", root);
    const own = socketPath(root, process.platform, home);
    expect(privateSocketFolder(own, uid, home)).toBeNull();
    const server = await serve(own, () => '{"text":"sessions here","isError":false}');
    const ignored = join(base, "legacy.sock");
    const legacy = await serve(ignored, () => '{"text":"legacy","isError":false}');
    try {
      expect(await run(["sessions"], { HOME: home, ORCA_CONDUCTOR_SOCKET: join(base, "stale.sock"), ORCA_ENSEMBLE_SOCKET: ignored })).toMatchObject({ code: 0, out: "sessions here\n" });
    } finally {
      server.close();
      legacy.close();
    }
  }, 60_000);

  it("recovers a durable open-issue request over a new socket and preserves the public exit contract", async () => {
    const home = join(base, "home");
    const projectPath = join(base, "project");
    const namespace = join(base, "state");
    mkdirSync(home);
    mkdirSync(join(projectPath, ".conductor"), { recursive: true });
    const repository = "acme/app";
    writeFileSync(join(projectPath, ".conductor", "factory.json"), JSON.stringify({ version: 1, intake: { github: { repository } } }));
    const run = await command("orca-conductor", join(base, "plugin"));
    const socket = join(base, "intake.sock");
    const env = { HOME: home, ORCA_CONDUCTOR_SOCKET: socket };
    const call = (args: string[], stdin?: string) => run([...args, "--project", "app"], env, 20_000, stdin);
    const state = new FactoryState(base, namespace);
    const at = "2026-12-10T09:00:00.000Z";
    let remote: GithubIssue | null = null;
    let createCount = 0;
    let unavailable = false;
    const gh: ReturnType<NonNullable<IntakeServiceDeps["github"]>> = {
      listIssues: async () => {
        if (unavailable) throw new GithubError("gh-missing", "gh is missing");
        return remote ? [remote] : [];
      },
      getIssue: async () => remote,
      findIssuesByMarkers: async (markers) => new Map(markers.map((marker) => [marker, remote?.body.split("\n").includes(marker) ? [remote] : []])),
      ensureLabel: async () => {}, addLabel: async () => {},
      createIssue: async (title, body, label) => {
        createCount++;
        remote = { number: 44, title, body, labels: [label], state: "open", author: "octocat", createdAt: at,
          url: "https://github.com/acme/app/issues/44" };
        throw new GithubError("network", "The create response was lost.", true);
      },
    };
    const start = () => {
      const store = new IntakeStore(namespace);
      const items = new WorkItems(namespace);
      const writer = new FactoryWriter(items, new EventLog(namespace), () => at);
      const intake = new IntakeService({ store, items, writer, clock: () => at, isPaused: (id) => state.isPaused(id),
        resolveProject: async ({ projectId = "app" }) => ({ projectId, projectPath, projectName: "App" }), github: () => gh });
      const api = {
        intakeAdd: intake.add.bind(intake), intakeResume: intake.resume.bind(intake),
        intakeAbandon: intake.abandon.bind(intake),
        intakePending: intake.pending.bind(intake), factoryPending: intake.factoryPending.bind(intake),
      } as Api;
      return serve(socket, async (line) => JSON.stringify(await handleClient(JSON.parse(line) as ShimRequest, {
        api, lastReply: async () => null, send: async () => false, state: () => null, workspaces: async () => [],
      })));
    };
    const stop = async (server: Server) => { const closed = once(server, "close"); server.close(); await closed; };
    expect(await call(["factory", "pending"])).toMatchObject({ code: 2, out: "" });
    const drops = await serve(socket, () => null);
    try { expect(await call(["intake", "pending"])).toMatchObject({ code: 3, err: expect.stringContaining("stopped answering") }); }
    finally { await stop(drops); }

    let server = await start();
    try {
      expect(await call(["factory", "pending", "--json"])).toMatchObject({ code: 4, out: expect.stringContaining('"ok": true') });
      unavailable = true;
      expect(await call(["factory", "pending"])).toMatchObject({ code: 1, err: expect.stringContaining("gh is missing") });
      unavailable = false;
      const body = " First line \n--not-a-flag\n";
      const failed = await call(["intake", "add", "Export Markdown", "--kind", "chore", "--details", "-", "--open-issue", "--json"], body);
      expect(failed.code).toBe(1);
      expect(JSON.parse(failed.out)).toMatchObject({ ok: false, code: "network", requestId: expect.stringMatching(/^I[0-9A-F]{8}$/) });
      const { requestId } = JSON.parse(failed.out) as { requestId: string };
      expect(await call(["intake", "pending"])).toMatchObject({ code: 0, out: expect.stringContaining("Manual · chore") });
      await stop(server);
      server = await start();
      expect(await call(["intake", "resume", requestId, "--kind", "bug"])).toMatchObject({ code: 1, err: expect.stringContaining("Unknown flag --kind") });
      const resumed = await call(["intake", "resume", requestId, "--json"]);
      expect(resumed.code).toBe(0);
      expect(JSON.parse(resumed.out)).toMatchObject({ ok: true, request: { id: requestId, title: "Export Markdown", kind: "chore", issue: { number: 44 } } });
      expect(await call(["intake", "resume", requestId])).toMatchObject({ code: 0, out: expect.stringContaining(`${requestId}  Export Markdown · #44 https://github.com/acme/app/issues/44`) });
      expect(createCount).toBe(1);
      await expect(gh.getIssue(44)).resolves.toMatchObject({ body: expect.stringContaining(`${body}\n\n<!-- conductor-intake:`) });
      await state.setPaused("app", true, at);
      expect(await call(["factory", "pending"])).toMatchObject({ code: 4, out: expect.stringContaining("The factory is paused, so the sweep waits.") });
      writeFileSync(join(base, "factory-state.json"), "{broken");
      expect(await call(["factory", "pending"])).toMatchObject({ code: 1, err: expect.stringContaining("Factory state is unreadable") });
    } finally { if (server.listening) await stop(server); }
  }, 20_000);

  it("recovers dropped and malformed mutation replies without Pending or a second write", async () => {
    const home = join(base, "owner home");
    const projectPath = join(base, "owner's project");
    const relativeProject = "./owner's project";
    const namespace = join(base, "state");
    const bundle = join(base, "plugin");
    const socket = join(base, "owner's.sock");
    const at = "2026-12-10T09:00:00.000Z";
    const repository = "acme/app";
    mkdirSync(home);
    mkdirSync(join(projectPath, ".conductor"), { recursive: true });
    writeFileSync(join(projectPath, ".conductor", "factory.json"), JSON.stringify({ version: 1, intake: { github: { repository } } }));
    const run = await command("orca-conductor", bundle);
    const bin = join(base, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "orca-conductor"),
      `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(join(bundle, "dist", "orca-conductor.cjs"))} "$@"\n`, { mode: 0o700 });
    const replay = (script: string) => new Promise<{ code: number; out: string; err: string }>((resolve) => {
      execFile("/bin/sh", ["-c", `${script} --json`], { cwd: home, env: { HOME: home, PATH: bin }, timeout: 20_000 },
        (error, out, err) => resolve({ code: error ? Number(error.code ?? 1) : 0, out, err }));
    });
    const call = (args: string[]) => run(["--socket", socket, "intake", ...args], { HOME: home }, 20_000, undefined, base);
    const makeIssue = (number: number, labels: string[], title = `Issue ${number}`, body = ""): GithubIssue => ({
      number, title, labels, body, state: "open", author: "octocat", createdAt: at,
      url: `https://github.com/acme/app/issues/${number}`,
    });
    const remote = new Map<number, GithubIssue>([[45, makeIssue(45, [])], [46, makeIssue(46, [])]]);
    let creates = 0;
    let labels = 0;
    const ids = new Map<string, string>();
    const gh: ReturnType<NonNullable<IntakeServiceDeps["github"]>> = {
      listIssues: async (query) => [...remote.values()].filter((row) => !query?.label || row.labels.includes(query.label)),
      getIssue: async (number) => remote.get(number) ?? null,
      findIssuesByMarkers: async () => new Map(),
      ensureLabel: async () => {},
      addLabel: async (number, label) => { labels++; remote.get(number)!.labels.push(label); },
      createIssue: async (title, body, label) => {
        creates++;
        const row = makeIssue(44, [label], title, body);
        remote.set(row.number, row);
        return row;
      },
    };
    const state = new FactoryState(base, namespace);
    const items = new WorkItems(namespace);
    const writer = new FactoryWriter(items, new EventLog(namespace), () => at);
    const service = new IntakeService({
      store: new IntakeStore(namespace), items, writer, clock: () => at, isPaused: (id) => state.isPaused(id),
      resolveProject: async (input) => {
        if (input.workspacePath !== projectPath) throw new Error("Lookup used the wrong checkout.");
        return { projectId: "app", projectPath, projectName: "App" };
      },
      github: () => gh,
    });
    const api = {
      intakeAdd: service.add.bind(service), intakeAddOutcome: service.addOutcome.bind(service),
      intakeSend: service.send.bind(service), intakeSendOutcome: service.sendOutcome.bind(service),
      intakePending: service.pending.bind(service),
    } as Api;
    const sweep = new IntakeSweep({ intake: service, items, writer, receipt: { route: async () => "routed" } });
    const server = await serve(socket, async (line) => {
      const request = JSON.parse(line) as ShimRequest;
      if (request.command === "sessions") return null;
      const reply = await handleClient(request, {
        api, lastReply: async () => null, send: async () => false, state: () => null, workspaces: async () => [],
      });
      const { args, operationId } = request.input as { args: string[]; operationId?: string };
      if (!reply.isError && operationId) {
        if (args.includes("--open-issue")) {
          ids.set("add", operationId);
          await sweep.run({ workspacePath: projectPath });
          return null;
        }
        ids.set("send", operationId);
        return args.includes("45") ? "not JSON" : '{"text":"looks successful","isError":false}';
      }
      return JSON.stringify(reply);
    });
    try {
      const dropped = await call(["--project", relativeProject, "add", "Export Markdown", "--open-issue", "--json"]);
      expect(dropped).toMatchObject({ code: 3, out: "" });
      const addError = JSON.parse(dropped.err);
      expect(addError).toMatchObject({ ok: false, attemptId: ids.get("add"), error: expect.stringContaining("Do not resubmit.") });
      const pending = await call(["pending", "--project", relativeProject, "--json"]);
      expect(pending.code).toBe(4);
      expect(JSON.parse(pending.out)).toMatchObject({ count: 0, manual: [], github: [], blocked: [] });
      const recovered = await replay(addError.recoveryCommand);
      expect(recovered.code).toBe(0);
      expect(JSON.parse(recovered.out)).toMatchObject({ ok: true, state: "committed", request: { title: "Export Markdown", issue: { number: 44 } } });
      expect(creates).toBe(1);

      for (const number of [45, 46]) {
        const result = await call(["send", String(number), "--project", relativeProject, ...(number === 45 ? ["--json"] : [])]);
        expect(result).toMatchObject({ code: 3, out: "" });
        const sendId = ids.get("send");
        expect(sendId).toMatch(/^[a-f\d-]{36}$/);
        const recoveryCommand = number === 45 ? JSON.parse(result.err).recoveryCommand : result.err.trim().split("\n").at(-1)?.trim();
        if (number === 45) expect(JSON.parse(result.err)).toMatchObject({ ok: false, sendId });
        expect(result.err).toContain(`sendId: ${sendId}`);
        expect(result.err).toContain("Do not resubmit.");
        const outcome = await replay(recoveryCommand);
        expect(outcome.code).toBe(0);
        expect(JSON.parse(outcome.out)).toEqual({ ok: true, state: "committed", results: [{ number, result: "labelled" }] });
      }
      expect(labels).toBe(2);
      expect(await run(["--socket", socket, "sessions"], { HOME: home }, 20_000)).toEqual({
        code: 3, out: "",
        err: 'orca-conductor: the plugin stopped answering during "sessions" (Orca may have reloaded it). Check with `orca-conductor sessions` before trying again.\n',
      });
    } finally {
      const closed = once(server, "close");
      server.close();
      await closed;
    }
  }, 20_000);

  it("installed orca-conductor honors explicit and bundle-local sockets before discovery", async () => {
    const home = join(base, "home");
    const bundleRoot = join(base, "selected plugin");
    const otherRoot = join(base, "discovered plugin");
    const localPath = socketPath(bundleRoot, process.platform, home);
    const discoveryPath = socketPath(otherRoot, process.platform, home);
    const bundled = await command("orca-conductor", bundleRoot);
    const internal = await command("agent-team", bundleRoot);
    const launcher = join(bundleRoot, "bin", "orca-conductor");
    mkdirSync(dirname(launcher), { recursive: true });
    copyFileSync(join(__dirname, "../bin/orca-conductor"), launcher);
    chmodSync(launcher, 0o755);
    const installed = installClientCommand(home);
    writeCurrent(home, { pluginRoot: bundleRoot, socket: localPath, node: process.execPath, pid: process.pid });
    writeFileSync(currentFile(home), JSON.stringify({ socket: discoveryPath, pluginRoot: otherRoot }));
    const local = await serve(localPath, () => '{"text":"bundle-local","isError":false}');
    const discovered = await serve(discoveryPath, () => '{"text":"discovered","isError":false}');
    const toolPath = join(base, "tools");
    mkdirSync(toolPath);
    for (const tool of ["dirname", "id", "stat"]) symlinkSync(`/usr/bin/${tool}`, join(toolPath, tool));
    const run = (args: string[], env = {}) => new Promise<{ code: number; out: string; err: string }>((resolve) =>
      execFile("/bin/sh", [installed, ...args], { timeout: 20_000, env: { HOME: home, PATH: toolPath, ...env } }, (error, out, err) =>
        resolve({ code: error ? Number(error.code ?? 1) : 0, out, err }),
      ),
    );
    try {
      expect(await run(["sessions"])).toEqual({ code: 0, out: "bundle-local\n", err: "" });
      expect(await run(["sessions"], { ORCA_CONDUCTOR_SOCKET: discoveryPath })).toMatchObject({ code: 0, out: "discovered\n" });
      expect(await run(["--socket", localPath, "sessions"], { ORCA_CONDUCTOR_SOCKET: discoveryPath })).toMatchObject({ code: 0, out: "bundle-local\n" });
      const closed = once(local, "close");
      local.close();
      await closed;
      expect(await run(["sessions"])).toMatchObject({ code: 0, out: "discovered\n" });
      writeCurrent(home, { pluginRoot: otherRoot, socket: discoveryPath, node: `${process.execPath}\ninvalid`, pid: process.pid }, () => {});
      expect(await run(["--socket", discoveryPath, "sessions"])).toEqual({ code: 1, out: "", err: "orca-conductor: launcher metadata is unavailable\n" });
      expect(await bundled(["sessions"], { HOME: home })).toMatchObject({ code: 0, out: "discovered\n" });
      expect(await internal(["status", "{}"], { HOME: home, ORCA_TERMINAL_HANDLE: "term_x" })).toMatchObject({ code: 0, out: "discovered\n" });
    } finally {
      if (local.listening) local.close();
      discovered.close();
    }
  });
});

describe.skipIf(uid === undefined)("activation when discovery publication fails", () => {
  let bundleDir: string;
  beforeAll(async () => {
    bundleDir = mkdtempSync(join(tmpdir(), "conductor-bundle-"));
    await build({
      entryPoints: [join(__dirname, "../src/worker/main.ts")], outfile: join(bundleDir, "worker.mjs"),
      bundle: true, platform: "node", format: "esm", target: "node20", logLevel: "silent",
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    });
  });
  afterAll(() => rmSync(bundleDir, { recursive: true, force: true }));

  it.each(["ready", "deactivate", "failure"])("retains startup requests until %s", async (mode) => {
    const team = join(base, "startup.team.json");
    writeFileSync(team, JSON.stringify({
      version: 1, mode: "team", name: "Startup", lead: { agent: "the assistant" },
      roles: [{ name: "builder", agent: "the assistant", folders: [], instructions: "Build" }],
    }));
    const home = join(base, "home");
    const root = join(base, "plugin");
    mkdirSync(join(root, "dist"), { recursive: true });
    copyFileSync(join(bundleDir, "worker.mjs"), join(root, "dist", "worker.mjs"));
    await build({ entryPoints: [join(__dirname, "../src/cli/agent-team.ts")], bundle: true, platform: "node",
      format: "cjs", outfile: join(root, "dist", "agent-team.cjs"), logLevel: "silent" });
    const socket = socketPath(root, process.platform, home);
    const fixture = String.raw`
import { spawn } from "node:child_process";
import { connect, createServer } from "node:net";
import { pathToFileURL } from "node:url";
const [worker, cli, socket, mode, team] = process.argv.slice(1);
// The bundle is copied into a runtime-selected plugin root.
const module = await import(pathToFileURL(worker));
let release, entered;
const recovering = new Promise(resolve => { entered = resolve; });
const gate = new Promise(resolve => { release = resolve; });
const register = () => ({ dispose() {} });
const orca = {
  api: { major: 1, minor: 9 },
  host: { has: () => true, call: async method => {
    if (method === "settings.get") return { settings: {} };
    if (method === "workspace.list") return { workspaces: [] };
    if (method === "project.list") { entered(); await gate; return { projects: [] }; }
    return null;
  } },
  storage: { get: async () => null, set: async () => {} }, log() {},
  commands: { register }, hooks: { on: register }, events: { on: register },
  panels: { handle: mode === "failure" ? () => { throw new Error("activation seam"); } : register, post() {} },
};
const activation = module.default(orca).then(() => "ready", error => String(error));
await recovering;
let received;
const requestArrived = new Promise(resolve => { received = resolve; });
const proxy = createServer(clientSocket => {
  const upstream = connect(socket);
  clientSocket.once("data", data => { upstream.write(data, received); clientSocket.pipe(upstream); });
  upstream.pipe(clientSocket);
});
const proxyPath = socket + ".proxy";
await new Promise(resolve => proxy.listen(proxyPath, resolve));
const client = spawn(process.execPath, [cli, "check-team", JSON.stringify({ file: team })], {
  env: { ...process.env, AGENT_TEAM_SOCKET: proxyPath, ORCA_TERMINAL_HANDLE: "startup-check" }, stdio: ["ignore", "pipe", "pipe"],
});
let out = "", err = "";
client.stdout.on("data", chunk => { out += chunk; });
client.stderr.on("data", chunk => { err += chunk; });
const result = new Promise(resolve => client.on("close", resolve));
await requestArrived;
if (mode === "deactivate") await module.deactivate();
release();
const activated = await activation;
const code = await result;
proxy.close();
await module.deactivate();
console.log(JSON.stringify({ code, out, err, activated }));
`;
    const result = await new Promise<{ code: number | null; out: string; err: string }>((resolve) =>
      execFile(process.execPath, ["--input-type=module", "-e", fixture, join(root, "dist", "worker.mjs"),
        join(root, "dist", "agent-team.cjs"), socket, mode, team], { env: { HOME: home, PATH: process.env.PATH ?? "" }, timeout: 20_000 },
      (error, out, err) => resolve({ code: error ? Number(error.code ?? 1) : 0, out, err })));
    expect(result.code, result.err).toBe(0);
    const observed = JSON.parse(result.out);
    if (mode === "ready") {
      expect(observed.activated).toBe("ready");
      expect(observed.code, observed.err).toBe(0);
      expect(observed.out).toContain("is a valid team");
      expect(observed.err).not.toContain("plugin restarted");
    } else {
      expect(observed.code).not.toBe(0);
      expect(observed.err).toContain("Conductor activation was cancelled or failed.");
    }
  }, 30_000);

  it.each([1, 2, 3])("fails safely at discovery replacement %i", (failure) => {
    const home = join(base, "owner home");
    const active = join(base, "incumbent");
    const failing = join(base, "failing");
    for (const root of [active, failing]) {
      mkdirSync(join(root, "dist"), { recursive: true });
      mkdirSync(join(root, "bin"));
      copyFileSync(join(bundleDir, "worker.mjs"), join(root, "dist", "worker.mjs"));
      writeFileSync(join(root, "bin", "orca-conductor"), `#!/bin/sh\nprintf '%s\\n' '${root === active ? "incumbent launcher" : "failing launcher"}'\n`, { mode: 0o755 });
    }
    const installed = installClientCommand(home);
    const current = currentFile(home);
    const metadata = clientPathsFile(home);
    const activeSocket = socketPath(active, process.platform, home);
    const failedSocket = socketPath(failing, process.platform, home);
    const fixture = String.raw`
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { connect } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const [oldRoot, newRoot, current, paths, wrapper, activeSocket, failedSocket, failAt] = process.argv.slice(1);
// Both paths are runtime-selected install locations, with independent worker globals.
const incumbent = await import(pathToFileURL(join(oldRoot, "dist", "worker.mjs")));
const replacement = await import(pathToFileURL(join(newRoot, "dist", "worker.mjs")));
function fakeHost() {
  const active = new Set();
  const register = (name) => {
    active.add(name);
    return { dispose() { active.delete(name); } };
  };
  const orca = {
    api: { major: 1, minor: 9 },
    host: { has: () => true, call: async (method) => {
      if (method === "settings.get") return { settings: {} };
      if (method === "workspace.list") return { workspaces: [] };
      if (method === "project.list") return { projects: [] };
      return null;
    } },
    storage: { get: async () => null, set: async () => {} },
    log() {},
    commands: { register }, hooks: { on: register }, events: { on: register },
    panels: { handle: register, post() {} },
  };
  return { orca, active };
}
const files = () => [fs.readFileSync(current, "utf8"), fs.readFileSync(paths, "utf8")];
const probe = async (path) => {
  const socket = connect(path);
  socket.setTimeout(20_000, () => socket.destroy(new Error("worker did not answer")));
  socket.write('{"command":"sessions","client":true,"input":{},"terminalId":null}\n');
  try {
    let response = "";
    for await (const chunk of socket) {
      response += chunk;
      if (response.includes("\n")) return JSON.parse(response.trim());
    }
    return "empty";
  } catch (error) {
    return error.code ?? String(error);
  } finally { socket.destroy(); }
};
const oldHost = fakeHost();
await incumbent.default(oldHost.orca);
const previous = files();
const beforeRegistered = oldHost.active.size;
const newHost = fakeHost();
const renames = [];
const rename = fs.renameSync;
fs.renameSync = (src, dest) => {
  if (dest === current || dest === paths) {
    renames.push(dest);
    if (renames.length === Number(failAt)) throw new Error("publication seam");
  }
  return rename(src, dest);
};
syncBuiltinESMExports();
let activation = "resolved";
try {
  await replacement.default(newHost.orca);
} catch (error) {
  activation = String(error);
} finally {
  fs.renameSync = rename;
  syncBuiltinESMExports();
}
const published = files();
const { status, stdout, stderr } = spawnSync("/bin/sh", [wrapper, "sessions"], {
  env: { HOME: process.env.HOME, PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 2000,
});
const oldAnswer = await probe(activeSocket);
const failedAnswer = await probe(failedSocket);
const registrations = [beforeRegistered, oldHost.active.size, newHost.active.size];
await Promise.all([replacement.deactivate(), incumbent.deactivate()]);
console.log(JSON.stringify({ previous, published, afterShutdown: files(), renames, activation,
  wrapper: { status, stdout, stderr }, oldAnswer, failedAnswer, registrations }));
`;
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", fixture, active, failing,
      current, metadata, installed, activeSocket, failedSocket, String(failure)], {
      env: { HOME: home, PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 25_000,
    });
    expect(result.status, result.stderr).toBe(0);
    const observed = JSON.parse(result.stdout);
    const [previousCurrent, previousBootstrap] = observed.previous;
    const [publishedCurrent, publishedBootstrap] = observed.published;
    const previousRecord = JSON.parse(previousCurrent);
    expect(previousRecord).toMatchObject({ pluginRoot: active, socket: activeSocket });
    expect(previousBootstrap).toBe(`${previousRecord.pid}\n${join(active, "bin", "orca-conductor")}\n${process.execPath}\n`);
    expect(observed.activation).toContain("publication seam");
    expect(observed.renames).toEqual([metadata, current, metadata].slice(0, failure));
    if (failure === 3) {
      expect(JSON.parse(publishedCurrent)).toMatchObject({ pluginRoot: failing, socket: failedSocket });
    } else {
      expect(publishedCurrent).toBe(previousCurrent);
    }
    if (failure === 1) {
      expect(publishedBootstrap).toBe(previousBootstrap);
      expect(observed.wrapper).toEqual({ status: 0, stdout: "incumbent launcher\n", stderr: "" });
    } else {
      expect(publishedBootstrap).toBe(`${previousRecord.pid}\n\n\n`);
      expect(observed.wrapper).toEqual({ status: 1, stdout: "", stderr: "orca-conductor: launcher metadata is unavailable\n" });
    }
    expect(observed.oldAnswer).toMatchObject({ isError: false, text: expect.stringContaining("No team sessions") });
    expect(["ENOENT", "ECONNREFUSED"]).toContain(observed.failedAnswer);
    expect(observed.registrations[0]).toBeGreaterThan(0);
    expect(observed.registrations.slice(1)).toEqual([observed.registrations[0], 0]);
    expect(observed.afterShutdown).toEqual(observed.published);
  }, 30_000);
});
describe.skipIf(uid === undefined)("owner approval boundary over a real Unix socket", () => {
  const sendJson = (path: string, request: ShimRequest): Promise<ShimResponse> =>
    new Promise((resolve, reject) => {
      const socket = connect(path);
      socket.setEncoding("utf8");
      let buffer = "";
      socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        const end = buffer.indexOf("\n");
        if (end < 0) return;
        socket.destroy();
        resolve(JSON.parse(buffer.slice(0, end)) as ShimResponse);
      });
      socket.on("error", reject);
    });

  it("rejects direct unauthenticated owner actions and redeems a valid panel-code challenge", async () => {
    const namespace = join(base, "state");
    const workspace = join(base, "repo");
    const planPath = "docs/plans/build.md";
    const startedAt = "2026-12-10T12:00:00.000Z";
    mkdirSync(join(workspace, "docs/plans"), { recursive: true });
    writeFileSync(join(workspace, planPath), [
      "# Checked plan",
      "Template: conductor-plan v1",
      "Status: approved",
      "Review: optional",
      "Mode: team",
      "Rounds: 1",
      "Plan approval: no",
      "Team: Plan Build",
      "## Goal", "G1: Owner approves over socket.",
      "## Requirements", "1. Verify code.",
      "## Decisions", "1. Panel code only.",
      "## Design", "Use named dispatcher.",
      "## Constraints", "1. Fail closed.",
      "## Risks", "none",
      "## Open Questions", "none",
      "## Tasks", "### 1. Ship", "- Role: builder", "- After: none", "- Files: src/a.ts", "- Done when: Tests pass.",
      "## Acceptance", "1. Record saved.",
      "## Gates", "1. Tests pass. (proves: G1)",
      "## Not in scope", "1. Remote.",
    ].join("\n"));
    const checked = checkTeam({
      version: 1, mode: "team", name: "Plan Build", lead: { agent: "the assistant" },
      roles: [{ name: "builder", agent: "the assistant", folders: [], instructions: "Build" }],
    });
    if (!checked.ok) throw new Error(checked.errors.join("\n"));
    const store = new Store(namespace, () => undefined);
    await store.load();
    const events = new EventLog(namespace, { stateRoot: base });
    const approvals = new ApprovalService(namespace, {
      stateRoot: base, clock: () => startedAt, openVisit: async () => startedAt,
      writer: { recordOnce: (key, event, at) => events.appendOnce(key, event, at) },
    });
    const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
    const registry = createOwnerRegistry({
      approvals, store, notify: async () => true, changed: () => undefined, ownerUser: () => "owner",
      workspace: async () => ({ ok: true, projectId: "repo", root: workspace }),
      resolveTeam: async () => ({ team: checked.team, source: { kind: "file", file: "build.team.json" } }),
    });
    registry.registerPanels({
      handle(name, handler) {
        handlers.set(name, handler);
        return { dispose() { handlers.delete(name); } };
      },
    });
    const sock = join(base, "owner.sock");
    const server = await new Promise<Server>((resolve) => {
      const s = createServer((socket) => {
        socket.setEncoding("utf8");
        let buffer = "";
        socket.on("data", (chunk: string) => {
          buffer += chunk;
          const end = buffer.indexOf("\n");
          if (end < 0) return;
          const req = JSON.parse(buffer.slice(0, end)) as ShimRequest;
          const answer = handleOwnerAction(req, registry) ?? Promise.resolve<ShimResponse>({ isError: true, text: `Unknown command "${req.command}"` });
          void answer.then((res) => socket.end(`${JSON.stringify(res)}\n`));
        });
      });
      s.listen(sock, () => resolve(s));
    });
    try {
      const direct = await sendJson(sock, {
        command: "approve", client: true, terminalId: "term_agent", workspaceId: null, userDataPath: null, cwd: workspace,
        input: { planPath, principal: { type: "owner", via: "panel" }, via: "cli" },
      });
      expect(direct).toMatchObject({ isError: true, data: { ok: false, code: "GRANT_FORBIDDEN" } });
      const directGrant = await sendJson(sock, {
        command: "grantApproval", client: true, terminalId: null, workspaceId: null, userDataPath: null, cwd: workspace,
        input: { planPath },
      });
      expect(directGrant).toMatchObject({ isError: true, data: { ok: false, code: "GRANT_FORBIDDEN" } });
      const directPending = await sendJson(sock, {
        command: "pendingGrants", client: true, terminalId: null, workspaceId: null, userDataPath: null, cwd: workspace,
        input: {},
      });
      expect(directPending).toMatchObject({ isError: true, data: { ok: false, code: "GRANT_FORBIDDEN" } });
      expect(await approvals.readApprovalRecords()).toEqual([]);
      const refusalEvents = (await events.list({ limit: 50 })).events;
      expect(refusalEvents.some((event) => event.action === "approval-refused")).toBe(true);

      // Valid two-stage challenge over the named socket dispatcher, redeemed with the panel code.
      const opened = await sendJson(sock, {
        command: "owner-action-request", client: true, terminalId: null, workspaceId: null, userDataPath: null, cwd: workspace,
        input: { action: "grantApproval", input: { planPath } },
      });
      expect(opened).toMatchObject({ isError: false, data: { ok: true, requestId: expect.any(String) } });
      expect(JSON.stringify(opened)).not.toContain('"code"');
      const [pending] = await handlers.get("api.pendingGrants")!({}, { panel: { surface: "panel", contributionId: CONDUCTOR_PANEL_CONTRIBUTION_ID } }) as GrantRequestView[];
      expect(pending?.code).toMatch(/^\d{6}$/);
      const redeemed = await sendJson(sock, {
        command: "owner-action-redeem", client: true, terminalId: null, workspaceId: null, userDataPath: null, cwd: workspace,
        input: { requestId: pending!.requestId, code: pending!.code },
      });
      expect(redeemed).toMatchObject({ isError: false, data: { ok: true, record: { id: expect.stringMatching(/^APR-/), principal: { via: "cli" } } } });
      expect(await approvals.readApprovalRecords()).toHaveLength(1);
    } finally {
      registry.dispose();
      server.close();
    }
  });
});
