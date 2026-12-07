import { describe, expect, it } from "vitest";
import type { Api } from "../src/worker/api";
import { handleClient, parseArgs, type ClientDeps } from "../src/worker/client";
import type { LeadView, ProjectView, StartInput } from "../src/shared/views";

const team = { version: 1 as const, name: "web", goal: "", mode: "auto" as const, lead: { agent: "claude", model: undefined, effort: undefined }, roles: [], candidates: [] };

const lead = (over: Partial<LeadView> = {}): LeadView => ({
  terminalId: "term_abc123",
  workspaceId: "w1",
  workspaceName: "app",
  path: "/code/app",
  teamTitle: "web",
  source: ".agents/teams/web.team.json",
  team: team as never,
  configured: "auto",
  override: null,
  locked: null,
  effective: "auto",
  state: "working",
  createdAt: "2026-11-30T00:00:00Z",
  ended: false,
  roles: [],
  members: [],
  pendingBrief: null,
  run: null,
  runCount: 0,
  ...over,
});

const project: ProjectView = { id: "p1", name: "app", path: "/code/app", kind: "git", hostId: "local", teams: [{ file: ".agents/teams/web.team.json", title: "web", errors: [], mode: "auto" }, { file: ".agents/teams/docs.team.json", title: "docs", errors: [], mode: "delegation" }] };

function harness(options: { leads?: LeadView[]; projects?: ProjectView[]; states?: string[]; session?: (calls: number) => LeadView | null; members?: { state: string; collected: boolean }[][] } = {}) {
  const started: StartInput[] = [];
  const sent: [string, string][] = [];
  let clock = 0;
  let stateCalls = 0;
  let sessionCalls = 0;
  let detailCalls = 0;
  const states = options.states ?? [];
  const api = {
    state: async () => ({ leads: options.leads ?? [], projects: options.projects ?? [project], presets: [
      { id: "p-9", team: { ...team, name: "Fast pair", candidates: [{ name: "", agent: "codex", model: "gpt-5.5", notes: "" }] }, updatedAt: "" },
      { id: "p-7", team: { ...team, name: "Fast review", mode: "delegation" }, updatedAt: "" },
      { id: "p-5", team: { ...team, name: "web" }, updatedAt: "" },
    ], settings: { directive: true, defaultTeam: "" } }),
    start: async (input: StartInput) => {
      started.push(input);
      return { terminalId: "term_new", workspaceId: "w1", path: input.workspacePath ?? "/wt/new" };
    },
    session: async () => (options.session ? options.session(sessionCalls++) : (options.leads ?? [])[0] ?? null),
    confirmBrief: async () => ({ ok: true, notified: true }),
    setMode: async () => ({ ok: true }),
    runDetail: async () => (options.members ? { members: options.members[Math.min(detailCalls++, options.members.length - 1)]!.map((member, index) => ({ ...member, title: `m${index}`, retired: false })) } : null),
    openReport: async () => ({ ok: true }),
    endSession: async () => ({ ok: true }),
  } as unknown as Api;
  const deps: ClientDeps = {
    api,
    lastReply: async () => "Done: added the toggle.",
    send: async (id, text) => (sent.push([id, text]), true),
    state: () => states[Math.min(stateCalls++, states.length - 1)] ?? null,
    workspaces: async () => [{ path: "/code/app", projectId: "p1" }, { path: "/wt/feature", projectId: "p1" }],
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => clock,
  };
  const run = (command: string, ...args: string[]) => handleClient({ command, input: { args }, terminalId: null, workspaceId: null, userDataPath: null, cwd: "/", client: true }, deps);
  return { run, started, sent };
}

describe("orca-ensemble's arguments", () => {
  it("takes values only for flags that have them, so a switch never swallows the request", () => {
    expect(parseArgs({ args: ["~/app", "--team", "web", "--wait", "Add", "dark mode"] })).toEqual({ words: ["~/app", "Add", "dark mode"], flags: { team: "web", wait: true } });
    expect(parseArgs({ args: ["--wait", "120", "x"] })).toEqual({ words: ["x"], flags: { wait: "120" } });
    expect(parseArgs({ args: ["--mode=team", "--", "--not-a-flag"] })).toEqual({ words: ["--not-a-flag"], flags: { mode: "team" } });
  });
});

describe("starting a team session", () => {
  it("uses the named team file of the project the path is in, with the request", async () => {
    const { run, started } = harness();
    const answer = await run("start", "/code/app", "--team", "docs", "--mode", "delegation", "Write", "the", "docs");
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain("Lead: term_new");
    expect(started).toEqual([{ workspacePath: "/code/app", team: { kind: "file", file: ".agents/teams/docs.team.json", root: "/code/app" }, request: "Write the docs", mode: "delegation" }]);
  });

  it("runs in the worktree the path is in, takes a preset by name, or a new worktree", async () => {
    const { run, started } = harness();
    await run("start", "/wt/feature/src", "--team", "fast pair", "Fix it");
    expect(started[0]).toMatchObject({ workspacePath: "/wt/feature", team: { kind: "preset", presetId: "p-9" } });
    await run("start", "/code/app", "--team", "web", "--worktree", "dark-mode", "Add it");
    expect(started[1]).toMatchObject({ projectPath: "/code/app", newWorkspace: { name: "dark-mode" } });
  });

  it("asks which team when the project has several, and refuses unknown places, teams and modes", async () => {
    const { run, started } = harness();
    expect((await run("start", "/code/app", "Do it")).text).toContain("name one with --team (web, docs) or a preset with --preset (Fast pair, Fast review, web)");
    expect((await run("start", "/elsewhere", "Do it")).text).toContain("Orca has no project at /elsewhere");
    expect((await run("start", "/code/app", "--team", "nope", "Do it")).text).toContain('No team or preset "nope"');
    expect((await run("start", "/code/app", "--team", "web", "--mode", "solo", "Do it")).isError).toBe(true);
    expect((await run("start", "/code/app", "--team", "web")).text).toContain("Usage");
    expect(started).toEqual([]);
  });
});

describe("the removed --language flag", () => {
  it("fails with a clear error and starts nothing", async () => {
    const { run, started } = harness();
    const answer = await run("start", "/code/app", "--language", "zh", "fix", "X");
    expect(answer.isError).toBe(true);
    expect(answer.text).toBe("--language was removed: agents always work in English.");
    expect(started).toEqual([]);
  });
});

describe("starting from a preset", () => {
  it("takes --preset by id, by name in any case, or by a name it alone starts with", async () => {
    const { run, started } = harness();
    expect((await run("start", "/code/app", "--preset", "p-7", "Review it")).text).toContain("Started the preset Fast review");
    await run("start", "/code/app", "--preset", "FAST PAIR", "Fix it");
    await run("start", "/code/app", "--preset", "fast p", "Fix it");
    expect(started.map((input) => input.team)).toEqual([{ kind: "preset", presetId: "p-7" }, { kind: "preset", presetId: "p-9" }, { kind: "preset", presetId: "p-9" }]);
  });

  it("uses the preset even when a team file has the same name, which --team would pick", async () => {
    const { run, started } = harness();
    await run("start", "/code/app", "--preset", "web", "Do it");
    await run("start", "/code/app", "--team", "web", "Do it");
    expect(started.map((input) => input.team)).toEqual([{ kind: "preset", presetId: "p-5" }, { kind: "file", file: ".agents/teams/web.team.json", root: "/code/app" }]);
  });

  it("refuses an ambiguous or unknown preset, both flags, and an empty --preset", async () => {
    const { run, started } = harness();
    expect((await run("start", "/code/app", "--preset", "fast", "Do it")).text).toContain('"fast" matches 2 presets');
    expect((await run("start", "/code/app", "--preset", "nope", "Do it")).text).toContain('No preset "nope". Presets: "Fast pair", "Fast review", "web"');
    expect((await run("start", "/code/app", "--preset", "p-9", "--team", "web", "Do it")).text).toContain("not both");
    expect((await run("start", "/code/app", "Do it", "--preset")).isError).toBe(true);
    expect(started).toEqual([]);
  });

  it("lists the presets with their lead, roles and candidates", async () => {
    const { run } = harness();
    const answer = await run("presets");
    expect(answer.text).toContain("Fast pair (p-9) · auto · lead claude · 0 roles · candidates codex/gpt-5.5");
    expect((answer.data as { presets: { id: string }[] }).presets.map((preset) => preset.id)).toEqual(["p-9", "p-7", "p-5"]);
  });
});

describe("waiting for the lead", () => {
  it("returns once the lead stopped working after it worked, with its last reply", async () => {
    const { run } = harness({ leads: [lead()], states: ["working", "working", "done"] });
    const answer = await run("wait", "term_abc");
    expect(answer.text).toContain("The lead finished its turn.");
    expect(answer.text).toContain("Done: added the toggle.");
    expect((answer.data as { outcome: string }).outcome).toBe("replied");
  });

  it("stops for a brief waiting for confirmation, and for a permission prompt", async () => {
    const brief = { brief: { title: "Dark mode", goal: "A toggle", requirements: [], acceptance: ["Persists"], constraints: [], outOfScope: [] }, roles: ["ui"], rounds: 2, planApproval: false, tasks: [{ title: "Toggle", detail: "", role: "ui", after: [], files: [] }], at: "", confirmed: false };
    const waiting = harness({ leads: [lead({ pendingBrief: brief })], states: ["done"] });
    const answer = await waiting.run("wait", "term_abc123");
    expect((answer.data as { outcome: string }).outcome).toBe("brief");
    expect(answer.text).toContain("Brief (waiting for confirmation");
    expect(answer.text).toContain("Toggle (ui)");
    const blocked = harness({ leads: [lead()], states: ["blocked"] });
    expect(((await blocked.run("wait", "term_abc123")).data as { outcome: string }).outcome).toBe("blocked");
  });

  it("gives up after the time asked, and doesn't take an idle start for a reply too soon", async () => {
    const { run } = harness({ leads: [lead()], states: ["working"] });
    expect(((await run("wait", "term_abc123", "--timeout", "10")).data as { outcome: string }).outcome).toBe("timeout");
    // Idle from the start (it may still be starting): a reply only after 30 s without work.
    const idle = harness({ leads: [lead({ state: "done" })], states: ["done"] });
    const answer = await idle.run("wait", "term_abc123");
    expect((answer.data as { outcome: string }).outcome).toBe("replied");
  });
});

describe("waiting while the lead is idle and its members work", () => {
  const active = { id: "R1", status: "active" } as LeadView["run"];
  it("keeps waiting until the members reported and the lead took their results", async () => {
    const { run } = harness({
      leads: [lead({ run: active })],
      states: ["working", "done", "done", "done", "working", "done"],
      members: [[{ state: "working", collected: false }], [{ state: "working", collected: false }], [{ state: "done", collected: false }], [{ state: "done", collected: true }]],
    });
    const answer = await run("wait", "term_abc123");
    expect((answer.data as { outcome: string }).outcome).toBe("replied");
  });

  it("stops for a member that waits for a person in Orca", async () => {
    const { run } = harness({ leads: [lead({ run: active })], states: ["done"], members: [[{ state: "attention", collected: false }]] });
    const answer = await run("wait", "term_abc123");
    expect((answer.data as { outcome: string }).outcome).toBe("member");
    expect(answer.text).toContain("A member waits for a person in Orca");
  });

  it("times out rather than calling a session with uncollected results done at once", async () => {
    const { run } = harness({ leads: [lead({ run: active })], states: ["working", "done"], members: [[{ state: "done", collected: false }]] });
    expect(((await run("wait", "term_abc123", "--timeout", "60")).data as { outcome: string }).outcome).toBe("timeout");
  });
});

describe("talking to a session", () => {
  it("sends a message as the person, confirms a brief, and finds a session by a prefix", async () => {
    const brief = { brief: { title: "Dark mode", goal: "", requirements: [], acceptance: [], constraints: [], outOfScope: [] }, roles: [], rounds: 1, planApproval: false, tasks: [], at: "", confirmed: false };
    const { run, sent } = harness({ leads: [lead({ pendingBrief: brief }), lead({ terminalId: "term_zzz", ended: true })] });
    expect((await run("say", "term_ab", "Keep", "it", "simple")).isError).toBe(false);
    expect(sent).toEqual([["term_abc123", "Keep it simple"]]);
    expect((await run("confirm", "term_abc")).text).toContain('Confirmed "Dark mode"');
    expect((await run("say", "term_q", "hi")).text).toContain('No session "term_q"');
    // One open session: no id needed.
    expect((await run("status")).text).toContain("term_abc123");
  });

  it("lists sessions and projects, and explains itself", async () => {
    const { run } = harness({ leads: [lead()] });
    expect((await run("sessions")).text).toContain("term_abc123  web · auto · working · /code/app");
    expect((await run("projects")).text).toContain("team docs (.agents/teams/docs.team.json) · delegation");
    expect((await run("help")).text).toContain("orca-ensemble start <path>");
    expect((await run("nonsense")).isError).toBe(true);
  });
});

describe("the command installed in ~/.local/bin", () => {
  it("runs the orca-ensemble of the plugin Orca runs now, with its socket and Node", async () => {
    const { mkdtempSync, writeFileSync, mkdirSync, rmSync, statSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { execFileSync } = await import("node:child_process");
    const { installClientCommand, writeCurrent, removeCurrent, currentFile } = await import("../src/worker/client-install");
    const home = mkdtempSync(join(tmpdir(), "ens-home-"));
    try {
      const installed = installClientCommand(home);
      expect(statSync(installed).mode & 0o777).toBe(0o755);
      // No plugin running: a clear error.
      expect(() => execFileSync("/bin/sh", [installed, "sessions"], { env: { HOME: home, PATH: "/usr/bin:/bin" }, stdio: "pipe" })).toThrow();
      // A plugin folder whose orca-ensemble prints what it got.
      const root = join(home, "plugin dir");
      mkdirSync(join(root, "bin"), { recursive: true });
      writeFileSync(join(root, "bin", "orca-ensemble"), '#!/bin/sh\necho "$ORCA_ENSEMBLE_SOCKET|$AGENT_TEAM_NODE|$*"\n', { mode: 0o755 });
      writeCurrent(home, { socket: "/tmp/x.sock", pluginRoot: root, node: "/Apps/Orca", pid: 4242 });
      expect(statSync(currentFile(home)).mode & 0o777).toBe(0o600);
      const out = execFileSync("/bin/sh", [installed, "start", "/code/app", "Add dark mode"], { env: { HOME: home, PATH: "/usr/bin:/bin" } }).toString();
      expect(out.trim()).toBe("/tmp/x.sock|/Apps/Orca|start /code/app Add dark mode");
      // Only the process that wrote it removes it.
      removeCurrent(home, 1);
      expect(statSync(currentFile(home)).isFile()).toBe(true);
      removeCurrent(home, 4242);
      expect(() => statSync(currentFile(home))).toThrow();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
