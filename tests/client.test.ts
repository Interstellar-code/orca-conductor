import { execFileSync, spawnSync, type SpawnSyncReturns } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { buildSync } from "esbuild";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { version as packageVersion } from "../package.json";
import { requestOwnerAction } from "../src/cli/orca-conductor";
import { defaultFactorySettings, resolveDecisionPoints } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { LEAD_TOOLS, MEMBER_TOOLS } from "../src/shared/modes";
import { blankTeam, checkTeam, serializeTeam, type Preset } from "../src/shared/team";
import { step } from "../src/shared/engine";
import type { OrcaAdapter, WorkspaceRow } from "../src/worker/adapter";
import { createApi, createApprovalReads, type Api } from "../src/worker/api";
import { CONDUCTOR_PANEL_CONTRIBUTION_ID, createOwnerRegistry } from "../src/worker/approval-grants";
import { createApprovalOwnerActions } from "../src/worker/approval-owner-actions";
import { ApprovalService } from "../src/worker/approvals";
import { createRouting } from "../src/worker/routing";
import { ApprovalJournal } from "../src/worker/approvals-log";
import { EventLog } from "../src/worker/event-log";
import { listWorkstreamFlows } from "../src/worker/workstream-flows";
import { FactoryWriter } from "../src/worker/factory-writer";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { handleClient, handleOwnerAction, parseArgs, type ClientDeps } from "../src/worker/client";
import { shellWords } from "../src/worker/hooks";
import { clientPathsFile, currentFile, installClientCommand, writeCurrent } from "../src/worker/client-install";
import type { LeadView, ProjectView, RunListPage, RunListQuery, SkillsView, StartInput } from "../src/shared/views";
import type { FactoryEvent } from "../src/shared/work-items";
import type { EventsQuery, IntakeApi, ItemsQuery, WorkItemSummary } from "../src/shared/views";
import { intakeIssuesFixture, intakePendingFixture, partialIntakeSweepFixture } from "./fixtures/intake-view";
import { factoryWorkstreamsView } from "./fixtures/factory-run-view";
import { APPROVALS_FIXTURES } from "./fixtures/approvals-view";

const team = { version: 1 as const, name: "web", goal: "", mode: "auto" as const, lead: { agent: "claude", model: undefined, effort: undefined }, roles: [], candidates: [] };

const lead = (over: Partial<LeadView> = {}): LeadView => ({
  terminalId: "term_abc123",
  workspaceId: "w1",
  projectId: "p1",
  workspaceName: "app",
  path: "/code/app",
  teamTitle: "web",
  source: ".conductor/teams/web.team.json",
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

const project: ProjectView = { id: "p1", name: "app", path: "/code/app", kind: "git", hostId: "local", teams: [{ file: ".conductor/teams/web.team.json", title: "web", errors: [], mode: "auto" }, { file: ".conductor/teams/docs.team.json", title: "docs", errors: [], mode: "delegation" }] };
/** A page the `runs` stub returns: two entries, the second page behind `c1`. */
const runsPage: RunListPage = {
  entries: [
    { id: "R00000002", archived: false, mode: "team", title: "Dark mode", status: "active", outcome: null, outcomeBy: null, endReason: null, createdAt: "2026-12-08T11:58:00Z", updatedAt: "2026-12-08T11:58:00Z", endedAt: null, leadAgentId: "lead1", team: "web", projectId: "p1", projectPath: "/code/app", projectName: "app", tasks: { done: 1, total: 2 }, members: { total: 2, working: 1, attention: 0, failed: 0 } },
    { id: "R00000001", archived: true, mode: "delegation", title: "Fix login", status: "closed", outcome: "failed", outcomeBy: "plugin", endReason: "lead-closed", createdAt: "2026-12-07T09:00:00Z", updatedAt: "2026-12-07T10:00:00Z", endedAt: "2026-12-07T10:00:00Z", leadAgentId: "lead2", team: null, projectId: null, projectPath: null, projectName: null, tasks: { done: 0, total: 1 }, members: { total: 1, working: 0, attention: 0, failed: 1 } },
  ],
  total: 2,
  nextCursor: "c1",
};

function harness(options: { leads?: LeadView[]; projects?: ProjectView[]; presets?: Preset[]; presetProblem?: string; workspaces?: { path: string; projectId: string }[]; states?: string[]; session?: (calls: number) => LeadView | null; members?: { state: string; collected: boolean }[][]; now?: number; cwd?: string; page?: RunListPage; runsError?: Error; items?: WorkItemSummary[]; events?: FactoryEvent[]; nextBefore?: string | null; accepts?: boolean; answered?: ClientDeps["answered"]; typedAnswer?: ClientDeps["typedAnswer"] } = {}) {
  const started: StartInput[] = [];
  const sent: [string, string][] = [];
  const queries: RunListQuery[] = [];
  const states = options.states ?? [];
  let clock = 0;
  let stateCalls = 0;
  let sessionCalls = 0;
  let detailCalls = 0;
  const factory: { items: ItemsQuery[]; events: EventsQuery[] } = { items: [], events: [] };
  const api = {
    state: async () => ({ leads: options.leads ?? [], projects: options.projects ?? [project], presets: options.presets ?? [
      { id: "p-9", team: { ...team, name: "Fast pair", candidates: [{ name: "", agent: "codex", model: "gpt-5.5", notes: "" }] }, updatedAt: "" },
      { id: "p-7", team: { ...team, name: "Fast review", mode: "delegation" }, updatedAt: "" },
      { id: "p-5", team: { ...team, name: "web" }, updatedAt: "" },
    ], presetProblem: options.presetProblem, settings: { directive: true, defaultTeam: "" } }),
    start: async (input: StartInput) => {
      started.push(input);
      return { terminalId: "term_new", workspaceId: "w1", path: input.workspacePath ?? "/wt/new" };
    },
    session: async () => (options.session ? options.session(sessionCalls++) : (options.leads ?? [])[0] ?? null),
    confirmBrief: async () => ({ ok: true, notified: true }),
    setMode: async () => ({ ok: true }),
    runDetail: async () => (options.members ? { members: options.members[Math.min(detailCalls++, options.members.length - 1)]!.map((member, index) => ({ ...member, title: `m${index}`, retired: false })) } : null),
    openReport: async () => ({ ok: true }),
    items: async (query: ItemsQuery = {}) => (factory.items.push(query), options.items ?? []),
    events: async (query: EventsQuery = {}) => (factory.events.push(query), { events: options.events ?? [], nextBefore: options.nextBefore ?? null }),
    endSession: async () => ({ ok: true }),
    runs: async (query: RunListQuery) => {
      if (options.runsError) throw options.runsError;
      queries.push(query);
      return options.page ?? runsPage;
    },
  } as unknown as Api;
  const deps: ClientDeps = {
    api,
    lastReply: async () => "Done: added the toggle.",
    send: async (id, text) => (sent.push([id, text]), options.accepts ?? true),
    answered: options.answered,
    typedAnswer: options.typedAnswer,
    state: () => states[Math.min(stateCalls++, states.length - 1)] ?? null,
    workspaces: async () => options.workspaces ?? [{ path: "/code/app", projectId: "p1" }, { path: "/wt/feature", projectId: "p1" }],
    sleep: async (ms) => {
      clock += ms;
    },
    now: () => options.now ?? clock,
  };
  const run = (command: string, ...args: string[]) => handleClient({ command, input: { args }, terminalId: null, workspaceId: null, userDataPath: null, cwd: options.cwd ?? "/", client: true }, deps);
  return { run, started, sent, queries, factory };
}

describe("limits CLI", () => {
  const since = "2026-12-16T10:05:00.000Z";
  const reset = "2026-12-16T15:04:00.000Z";
  const expiry = "2026-12-16T16:07:00.000Z";
  const time = (value: string) => {
    const date = new Date(value);
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  };
  const entry = (key: string, model: string, resetsAt: string | null, active = true) => ({
    key, agent: key.split(":")[0], model, since, resetsAt, expiresAt: resetsAt ?? expiry,
    source: "screen", matcherId: "example", quote: "limit reached", hits: 2, active, sessions: [],
  });
  const entries = [entry("claude:haiku", "haiku", reset), entry("codex:gpt-5.5", "gpt-5.5", null), entry("omp:old", "old", reset, false)];
  const view = { ok: true, now: since, limits: entries, builtin: { claude: [], codex: [], gemini: [], opencode: [], omp: [] }, problem: "Limits file is damaged." };
  const commands = (limits = view) => {
    const clearLimit = vi.fn(async ({ key }: { key: string }) => key === "missing" ? { ok: false, error: "No such limit." } : { ok: true });
    const api = { limits: async () => limits, clearLimit } as unknown as Api;
    const run = (...args: string[]) => handleClient({ command: "limits", input: { args }, terminalId: null, workspaceId: null, userDataPath: null, cwd: "/", client: true },
      { api, lastReply: async () => null, send: async () => false, state: () => null, workspaces: async () => [] });
    return { run, clearLimit };
  };

  it("lists active model labels with local reset times and the problem", async () => {
    const { run } = commands();
    const result = await run();
    expect(result.isError).toBe(false);
    const lines = result.text.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("haiku");
    expect(lines[0]).toContain(`limited since ${since}`);
    expect(lines[0]).toContain(`resets at ${time(reset)}`);
    expect(lines[1]).toContain("gpt-5.5");
    expect(lines[1]).toContain(`limited since ${since}`);
    expect(lines[1]).toContain(`reset time unknown, assumed free by ${time(expiry)}`);
    expect(result.text).not.toContain("old");
    expect(result.text).toContain(view.problem);
    expect((await run("--json")).data).toEqual(view);
  });

  it("reports no active limits without hiding a problem", async () => {
    const { run } = commands({ ...view, limits: [entries[2]!] });
    expect(await run()).toMatchObject({ isError: false, text: expect.stringContaining("No model is limited.") });
    expect((await run()).text).toContain(view.problem);
  });

  it("clears exact keys or unambiguous model names and refuses ambiguity or unknown names", async () => {
    const { run, clearLimit } = commands({ ...view, limits: [...entries, entry("omp:haiku", "haiku", null)] });
    const ambiguous = await run("clear", "haiku");
    expect(ambiguous.isError).toBe(true);
    expect(ambiguous.text).toContain("claude:haiku");
    expect(ambiguous.text).toContain("omp:haiku");
    expect(clearLimit).not.toHaveBeenCalled();
    expect((await run("clear", "claude:haiku")).isError).toBe(false);
    expect((await run("clear", "gpt-5.5")).isError).toBe(false);
    expect(clearLimit.mock.calls).toEqual([[{ key: "claude:haiku" }], [{ key: "codex:gpt-5.5" }]]);
    expect(await run("clear", "missing")).toMatchObject({ isError: true, text: expect.stringContaining("No such limit.") });
  });

  it("advertises list and clear in client help", async () => {
    const help = (await harness().run("help")).text;
    expect(help).toContain("orca-conductor limits");
    expect(help).toContain("orca-conductor limits clear <model|key>");
  });
});

describe("skills CLI", () => {
  const entries: SkillsView["entries"] = [
    { name: "review", kind: "skill", source: "user", agents: ["claude"] },
    { name: "codegraph", kind: "mcp", source: "user", agents: ["codex"] },
  ];
  const view: SkillsView = {
    scan: {
      scannedAt: "2026-12-16T10:00:00.000Z", scanning: false, cli: "ok",
      agents: { claude: { skills: "ok", mcp: "off" }, codex: { skills: "ok", mcp: "ok" } },
      entries, sharedSkillNames: [],
    },
    entries,
    givenTo: {
      review: [{ label: "Builders · reviewer", route: { tab: "teams", projectId: "p1", team: "web" } }],
      codegraph: [{ label: "stage Build", route: { tab: "workstreams", projectId: "p1", workstream: "dev", block: "build" } }],
    },
    problems: [],
  };
  const commands = (rejectRescan = false) => {
    const skills = vi.fn(async (_selector: unknown) => view);
    const skillsRescan = vi.fn(async (_selector: unknown) => {
      if (rejectRescan) throw new Error("Scan failed");
      return view;
    });
    const api = { skills, skillsRescan } as unknown as Api;
    const run = (...args: string[]) => handleClient(
      { command: "skills", input: { args }, terminalId: null, workspaceId: null, userDataPath: null, cwd: "/work/place", client: true },
      { api, lastReply: async () => null, send: async () => false, state: () => null, workspaces: async () => [] },
    );
    return { run, skills, skillsRescan };
  };

  it("returns the exact view and defaults to a machine-only query", async () => {
    const { run, skills, skillsRescan } = commands();
    expect(await run("--json")).toMatchObject({ isError: false, data: view });
    expect(skills).toHaveBeenCalledExactlyOnceWith({});
    expect(skillsRescan).not.toHaveBeenCalled();
  });

  it("forwards explicit project ids and caller-relative paths to both operations", async () => {
    const { run, skills, skillsRescan } = commands();
    expect(await run("--project", "p1", "--json")).toMatchObject({ isError: false, data: view });
    expect(await run("rescan", "--project", "src/../app", "--json")).toMatchObject({ isError: false, data: view });
    expect(skills).toHaveBeenCalledExactlyOnceWith({ projectId: "p1" });
    expect(skillsRescan).toHaveBeenCalledExactlyOnceWith({ workspacePath: "/work/place/app" });
    expect(await run("rescan", "--json")).toMatchObject({ isError: false, data: view });
    expect(skillsRescan).toHaveBeenLastCalledWith({});
  });

  it("prints names and their use labels", async () => {
    const { run } = commands();
    const result = await run("--project", "p1");
    expect(result.isError).toBe(false);
    for (const text of ["review", "codegraph", "Builders · reviewer", "stage Build"]) {
      expect(result.text).toContain(text);
    }
  });

  it("reports a rejected rescan as an error", async () => {
    const { run, skillsRescan } = commands(true);
    const result = await run("rescan", "--project", "p1");
    expect(result).toMatchObject({ isError: true, text: expect.stringContaining("Scan failed") });
    expect(skillsRescan).toHaveBeenCalledExactlyOnceWith({ projectId: "p1" });
  });
});

describe("orca-conductor's arguments", () => {
  it("takes values only for flags that have them, so a switch never swallows the request", () => {
    expect(parseArgs({ args: ["~/app", "--team", "web", "--wait", "Add", "dark mode"] })).toEqual({ words: ["~/app", "Add", "dark mode"], flags: { team: "web", wait: true } });
    expect(parseArgs({ args: ["--wait", "120", "x"] })).toEqual({ words: ["x"], flags: { wait: "120" } });
    expect(parseArgs({ args: ["--mode=team", "--", "--not-a-flag"] })).toEqual({ words: ["--not-a-flag"], flags: { mode: "team" } });
  });
});

describe("offline CLI bundles", () => {
  function withBundle(name: "orca-conductor" | "agent-team", test: (invoke: (...args: string[]) => SpawnSyncReturns<string>) => void) {
    const root = mkdtempSync(join(tmpdir(), "conductor-offline-"));
    try {
      const outfile = join(root, "dist", `${name}.cjs`);
      const home = join(root, "home");
      mkdirSync(home);
      buildSync({ entryPoints: [`src/cli/${name}.ts`], outfile, platform: "node", format: "cjs", bundle: true });
      const env = { HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot };
      test((...args) => spawnSync(process.execPath, [outfile, ...args], { encoding: "utf8", input: "", env, timeout: 10_000 }));
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  }

  it.each(["orca-conductor", "agent-team"] as const)("%s prints general help without a worker", (name) => {
    withBundle(name, (invoke) => {
      for (const args of [["help"], ["--help"], ["-h"], []]) {
        const result = invoke(...args);
        expect(result).toMatchObject({ status: 0, stderr: "" });
        if (name === "orca-conductor") {
          expect(result.stdout).toContain("orca-conductor start <path>");
          expect(result.stdout).toContain("orca-conductor skills [--project <id|path>] [--json]");
          expect(result.stdout).toContain("orca-conductor skills rescan [--project <id|path>] [--json]");
        } else {
          expect(result.stdout).toMatch(/Lead commands:[\s\S]*agent-team brief[\s\S]*Member commands:[\s\S]*agent-team task/);
          expect(result.stdout).toContain("agent-team check-team");
          expect(result.stdout).toContain("agent-team help <command>");
          expect(result.stdout).not.toMatch(/agent-team limits\b/);
        }
      }
    });
  }, 15_000);

  it("reports the external bundle's version in text and JSON", () => {
    withBundle("orca-conductor", (invoke) => {
      for (const spelling of ["version", "--version"]) {
        expect(invoke(spelling)).toMatchObject({ status: 0, stderr: "", stdout: `${packageVersion}\n` });
      }
      const result = invoke("version", "--json");
      expect(result).toMatchObject({ status: 0, stderr: "" });
      expect(JSON.parse(result.stdout)).toEqual({ ok: true, version: packageVersion });
    });
  });

  it("advertises version in the external launcher's JSON help", () => {
    withBundle("orca-conductor", (invoke) => {
      const result = invoke("help", "--json");
      expect(result).toMatchObject({ status: 0, stderr: "" });
      expect(JSON.parse(result.stdout)).toEqual({ ok: true, help: expect.stringContaining("orca-conductor version | --version") });
    });
  });

  it.each([["orca-conductor", "projects"], ["agent-team", "check-team"]] as const)("%s %s still fails without a worker", (name, command) => {
    withBundle(name, (invoke) => {
      expect(invoke(command)).toMatchObject({ status: 2, stdout: "", stderr: expect.stringContaining("not running") });
    });
  });
});

it("attributes intake exit codes to the pending and sweep commands, not automations", async () => {
  const { run } = harness();
  const reply = await run("help");
  expect(reply).toMatchObject({ isError: false, data: { help: reply.text } });
  expect(reply.text).not.toContain("orca-conductor version");
  const section = (command: string) => reply.text.split(`  orca-conductor ${command} `)[1]?.split("\n  orca-conductor ")[0];
  const pending = /exit(?:s)? 4\b.*no actionable work.*no overriding error/i;
  expect(section("factory pending")).toMatch(pending);
  expect(section("factory pending")).not.toContain("--all-projects");
  expect(section("intake pending")).toContain("--all-projects");
  expect(section("intake pending")).toMatch(pending);
  const sweep = section("intake sweep");
  expect(sweep).toMatch(/sweep.*exits 1.*errors.*even.*skipped/i);
  expect(sweep).toMatch(/otherwise.*exits 4.*skipped.*0.*completed.*zero items/i);
  expect(section("intake automations")).not.toMatch(/exit/i);
});

describe("starting a team session", () => {
  it("reports inventory failures when listing or selecting a local team without falling through to a preset", async () => {
    const teamProblem = "Could not read .conductor/teams/ (ENOTDIR).";
    const { run, started } = harness({ projects: [{ ...project, teams: [], teamProblem }] });
    const listing = await run("projects");
    expect(listing.text).toContain(teamProblem);
    expect(listing.text).not.toContain("no team file yet");
    const refusal = await run("start", "/code/app", "--team", "web", "Do it");
    expect(refusal.isError).toBe(true);
    expect(refusal.text).toContain(teamProblem);
    await run("start", "/code/app", "--preset", "web", "Do it");
    expect(started).toHaveLength(1);
    expect(started[0]?.team).toEqual({ kind: "preset", presetId: "p-5" });
  });

  it("uses the named team file of the project the path is in, with the request", async () => {
    const { run, started } = harness();
    const answer = await run("start", "/code/app", "--team", "docs", "--mode", "delegation", "Write", "the", "docs");
    expect(answer.isError).toBe(false);
    expect(answer.text).toContain("Lead: term_new");
    expect(started).toEqual([{ workspacePath: "/code/app", team: { kind: "file", file: ".conductor/teams/docs.team.json", root: "/code/app" }, request: "Write the docs", mode: "delegation" }]);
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

describe("starting an imported plan", () => {
  const at = "2026-12-09T14:00:00.000Z";
  const path = "docs/plans/feature.md";
  const plan = `# Make the checked change
Template: conductor-plan v1
Status: approved
Review: optional
Mode: team
Rounds: 2
Plan approval: no
## Goal
G1: The owner sees the checked change.
## Requirements
1. Record it before kickoff.
## Decisions
1. Keep confirmation.
## Design
Read the draft as-is.
## Constraints
1. No launch on failure.
## Risks
none
## Open Questions
none
## Phases
### Phase 1: Build
- Team: Worktree Build
- Entry: none
- Exit: Tests pass.
#### 1. Save draft
- Role: builder
- After: none
- Files: src/draft.ts
- Done when: Draft tests pass.
### Phase 2: Review
- Team: Review Team
- Entry: 1
- Exit: The reviewer finds no blocker.
#### 2. Review draft
- Role: reviewer
- After: none
- Files: none
- Done when: The reviewer finds no blocker.
## Acceptance
1. The owner sees it.
## Gates
1. Draft tests pass. (proves: G1)
## Not in scope
1. Live deployment.
`;
  let root: string;
  const start = () => harness({ projects: [project], workspaces: [{ path: root, projectId: project.id }], now: Date.parse(at) });

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "conductor-client-plan-")));
    mkdirSync(join(root, "docs/plans"), { recursive: true });
    mkdirSync(join(root, ".conductor/teams"), { recursive: true });
    writeFileSync(join(root, path), plan);
    const checked = checkTeam({ ...team, name: "Worktree Build", roles: [{ name: "builder", agent: "claude" }] });
    if (!checked.ok) throw new Error(checked.errors.join("; "));
    writeFileSync(join(root, ".conductor/teams/build.team.json"), serializeTeam(checked.team));
    const digest = `sha256:${createHash("sha256").update(plan).digest("hex")}`;
    writeFileSync(join(root, "docs/plans/feature.review.jsonl"), JSON.stringify({ type: "verdict", reviewer: "review", result: "pass", digest }));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("uses the selected phase team from the existing workspace and sends a dated pending brief without starting another worktree", async () => {
    const { run, started } = start();
    const answer = await run("start", root, "--plan", path, "--phase", "1");
    expect(answer).toMatchObject({ isError: false, text: expect.stringMatching(/approved is informational/) });
    expect(started).toMatchObject([{
      workspacePath: root, mode: "team", request: "Run the imported plan.",
      team: { kind: "file", root, file: ".conductor/teams/build.team.json" },
      brief: { at, roles: ["builder"], plan: { source: "start-plan", phase: 1, phases: 2, labels: [1], path } },
    }]);
    expect(started[0]).not.toHaveProperty("newWorkspace");
  });

  it("keeps project-file plans usable and reports the store error for preset plans", async () => {
    const presetProblem = "The preset store uses unsupported version 2. Update Conductor.";
    const { run, started } = harness({ projects: [project], workspaces: [{ path: root, projectId: project.id }], presets: [], presetProblem });
    expect(await run("start", root, "--plan", path, "--phase", "1")).toMatchObject({ isError: false });
    expect(await run("start", root, "--plan", path, "--phase", "2", "--entry", "HEAD")).toMatchObject({
      isError: true, text: expect.stringContaining(`[TEAM_RESOLVE]: ${presetProblem}`),
    });
    expect(started).toHaveLength(1);
  });

  it("does not call start when flags conflict, the workspace is not registered, or plan validation fails", async () => {
    const { run, started } = start();
    for (const [args, expected] of [
      [[root, "--plan", path, "--worktree", "new"], /--worktree/],
      [[root, "--plan", path, "--team", "web"], /--team/],
      [[root, "--plan", path, "--preset", "p-5"], /--preset/],
      [["--plan", path], /workspace/],
      [["/code/app", "--plan", path, "--phase", "1"], /workspace/],
      [[root, "--plan", path, "--phase", "0"], /positive/],
      [[root, "--plan", path], /PHASE_SELECTION/],
      [[root, "--plan", "missing.md", "--phase", "1"], /PLAN_READ/],
    ] as const) {
      expect(await run("start", ...args)).toMatchObject({ isError: true, text: expect.stringMatching(expected) });
    }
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
    expect(started.map((input) => input.team)).toEqual([{ kind: "preset", presetId: "p-5" }, { kind: "file", file: ".conductor/teams/web.team.json", root: "/code/app" }]);
  });

  it("refuses an ambiguous or unknown preset, both flags, and an empty --preset", async () => {
    const { run, started } = harness();
    expect((await run("start", "/code/app", "--preset", "fast", "Do it")).text).toContain('"fast" matches 2 presets');
    expect((await run("start", "/code/app", "--preset", "nope", "Do it")).text).toContain('No preset "nope". Presets: "Fast pair", "Fast review", "web"');
    expect((await run("start", "/code/app", "--preset", "p-9", "--team", "web", "Do it")).text).toContain("not both");
    expect((await run("start", "/code/app", "Do it", "--preset")).isError).toBe(true);
    expect(started).toEqual([]);
  });

  it.each([
    { flag: "--preset", wanted: "FAST REVIEW" },
    { flag: "--team", wanted: "FAST REVIEW" },
    { flag: "--preset", wanted: "fast r" },
    { flag: "--team", wanted: "fast r" },
  ])("lists titles and IDs for ambiguous $flag $wanted instead of starting", async ({ flag, wanted }) => {
    const presets = [
      { id: "p-7", team: blankTeam("Fast review"), updatedAt: "" },
      { id: "p-9", team: blankTeam("fast REVIEW"), updatedAt: "" },
    ];
    const { run, started } = harness({ presets });
    expect(await run("start", "/code/app", flag, wanted, "Review it")).toMatchObject({
      isError: true, text: expect.stringMatching(/"Fast review" \(p-7\).*"fast REVIEW" \(p-9\).*use.*ID/i),
    });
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
    expect((await waiting.run("status", "term_abc123")).text).toContain("a brief waits for confirmation: Dark mode");
    const answer = await waiting.run("wait", "term_abc123");
    expect((answer.data as { outcome: string }).outcome).toBe("brief");
    expect(answer.text).toContain("Brief (waiting for confirmation");
    expect(answer.text).toContain("Toggle (ui)");
    const factory = harness({ leads: [lead({ pendingBrief: { ...brief, factory: true } })], states: ["done"] });
    const status = await factory.run("status", "term_abc123");
    expect(status.text).toContain("a factory brief is recorded; the factory starts the team itself: Dark mode");
    expect(status.text).toContain("Brief (started by the factory): Dark mode");
    expect(status.text).not.toContain("confirm");
    const result = await factory.run("wait", "term_abc123", "--timeout", "1");
    expect(result.data).toMatchObject({ outcome: "timeout" });
    expect(result.text).not.toContain("confirm");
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

describe("a question from the lead to the owner (#296)", () => {
  const ownerQuestion = { id: "q1", text: "May the api member change src/shared/types.ts?", at: "2026-12-31T12:00:00Z" };
  const active = { id: "R1", status: "active" } as LeadView["run"];

  it.each(["working", "done"])("ends the wait at once while members work and the lead is %s", async (state) => {
    const { run } = harness({ leads: [lead({ run: active, ownerQuestion })], states: [state], members: [[{ state: "working", collected: false }]] });
    const answer = await run("wait", "term_abc123", "--timeout", "5");
    expect(answer.data).toMatchObject({ outcome: "question" });
    expect(answer.text).toContain("orca-conductor say term_abc123");
    expect(answer.text).toContain(ownerQuestion.text);
  });

  it("ends a wait that already runs when the question comes in", async () => {
    const { run } = harness({ leads: [lead()], states: ["working"], session: (calls) => lead(calls < 3 ? {} : { ownerQuestion }) });
    expect((await run("wait", "term_abc123")).data).toMatchObject({ outcome: "question" });
  });

  it("shows in status until `say` reaches the lead", async () => {
    const answered: string[][] = [];
    const reached = harness({ leads: [lead({ ownerQuestion })], answered: async (...given) => void answered.push(given) });
    expect((await reached.run("status", "term_abc123")).text).toContain(`the lead asks you: ${ownerQuestion.text}`);
    expect((await reached.run("say", "term_abc123", "Yes")).isError).toBe(false);
    expect(answered).toEqual([["term_abc123", "q1"]]);
    const lost = harness({ leads: [lead({ ownerQuestion })], accepts: false, answered: async (...given) => void answered.push(given) });
    expect((await lost.run("say", "term_abc123", "Yes")).isError).toBe(true);
    expect(answered).toHaveLength(1);
  });

  it("goes on waiting when the owner already answered in the lead's own terminal", async () => {
    const { run } = harness({ leads: [lead({ ownerQuestion })], states: ["working", "done"], typedAnswer: async () => true });
    expect((await run("status", "term_abc123")).text).not.toContain("asks you");
    const answer = await run("wait", "term_abc123");
    expect(answer.data).toMatchObject({ outcome: "replied" });
    expect(answer.text).not.toContain(ownerQuestion.text);
  });

  it("reports a delivered answer as sent when closing the question fails", async () => {
    const { run } = harness({ leads: [lead({ ownerQuestion })], answered: async () => { throw new Error("busy"); } });
    expect(await run("say", "term_abc123", "Yes")).toMatchObject({ isError: false, data: { sent: true } });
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
    expect((await run("projects")).text).toContain("team docs (.conductor/teams/docs.team.json) · delegation");
    expect((await run("help")).text).toContain("orca-conductor start <path>");
    expect((await run("nonsense")).isError).toBe(true);
  });
});

describe("listing runs across leads", () => {
  it("prints one line per entry and the cursor to pass next, and gives the page as data", async () => {
    const { run, queries } = harness({ now: Date.parse("2026-12-08T12:00:00Z") });
    const answer = await run("runs");

    expect(answer.isError).toBe(false);
    expect(answer.text).toBe([
      "R00000002  active  Dark mode · web · app · 2min",
      "R00000001  failed  Fix login · - · - · 26h",
      "More: orca-conductor runs --cursor c1",
    ].join("\n"));
    expect(queries).toEqual([{}]);
    expect(answer.data).toEqual(runsPage);
  });

  it("repeats the flags it was given, in a fixed order, on the More line", async () => {
    const { run } = harness();
    const answer = await run("runs", "--scope", "all", "--outcome", "failed,partial");

    expect(answer.text).toContain("More: orca-conductor runs --scope all --outcome failed,partial --cursor c1");
  });

  it("passes a lead prefix through as the query's lead, for the list to resolve", async () => {
    const { run, queries } = harness();
    await run("runs", "--lead", "lead");

    expect(queries).toEqual([{ lead: "lead" }]);
  });

  it("splits --outcome on commas, trims each part and drops the empty ones", async () => {
    const { run, queries } = harness();
    await run("runs", "--outcome", " failed , partial ,");

    expect(queries).toEqual([{ outcome: ["failed", "partial"] }]);
  });

  it("sends an empty query when no flag is given, so no limit key is added", async () => {
    const { run, queries } = harness();
    await run("runs");

    expect(queries[0]).toEqual({});
    expect(Object.keys(queries[0]!)).not.toContain("limit");
  });

  it("resolves --project against the request's working directory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "conductor-runs-"));
    mkdirSync(join(dir, "sub"));
    try {
      const { run, queries } = harness({ cwd: dir });
      await run("runs", "--project", "sub");

      expect(queries).toEqual([{ projectPath: join(realpathSync(dir), "sub") }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes --limit through as a number, NaN included, for the list to reject", async () => {
    const { run, queries } = harness();
    await run("runs", "--limit", "10");
    await run("runs", "--limit", "10x");

    expect(queries[0]).toEqual({ limit: 10 });
    expect(Number.isNaN(queries[1]!.limit)).toBe(true);
  });

  it("fails a valued flag that was given with no value", async () => {
    const { run, queries } = harness();

    expect((await run("runs", "--lead")).text).toBe("--lead needs a value.");
    expect((await run("runs", "--scope")).text).toBe("--scope needs a value.");
    expect(queries).toEqual([]);
  });

  it("reports an error from the worker as the command's error", async () => {
    const { run } = harness({ runsError: new Error("x") });
    const answer = await run("runs");

    expect(answer.isError).toBe(true);
    expect(answer.text).toBe("x");
  });

  it("says no runs match when the page is empty, and still gives the page", async () => {
    const { run } = harness({ page: { entries: [], total: 0, nextCursor: null } });
    const answer = await run("runs", "--scope", "archived");

    expect(answer.text).toBe("No runs match.");
    expect(answer.data).toEqual({ entries: [], total: 0, nextCursor: null });
  });

  it("lists itself in the help", async () => {
    const { run } = harness();

    expect((await run("help")).text).toContain("orca-conductor runs [--scope live|archived|all]");
    expect((await run("help")).text).toContain("Runs of every lead, newest first");
  });
});

describe.skipIf(process.platform === "win32")("the installed Unix command", () => {
  let base: string;
  let home: string;
  let installed: string;
  let pluginRoot: string;
  let launcher: string;
  let toolPath: string;
  let marker: string;
  const missing = { status: 2, stderr: "orca-conductor: start the plugin in Orca first\n" };
  const unsafe = { status: 1, stderr: "orca-conductor: unsafe launcher metadata path\n" };
  const unavailable = { status: 1, stderr: "orca-conductor: launcher metadata is unavailable\n" };

  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), "conductor-client-"));
    home = join(base, "owner's home");
    installed = installClientCommand(home);
    pluginRoot = join(base, "plugin dir\\with slash");
    launcher = join(pluginRoot, "bin", "orca-conductor");
    marker = join(base, "marker");
    mkdirSync(dirname(launcher), { recursive: true });
    writeFileSync(launcher, '#!/bin/sh\nprintf "%s\\n" "$ORCA_CONDUCTOR_SOCKET" "$AGENT_TEAM_NODE" "$@"\n: > "$TEST_MARKER"\n', { mode: 0o755 });
    toolPath = join(base, "tools");
    mkdirSync(toolPath);
    for (const command of ["id", "stat"]) symlinkSync(`/usr/bin/${command}`, join(toolPath, command));
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  const run = (args = ["sessions"], env = {}) => spawnSync("/bin/sh", [installed, ...args], {
    env: { HOME: join(base, "not the owner home"), PATH: toolPath, TEST_MARKER: marker, ...env },
    encoding: "utf8", timeout: 2_000,
  });
  const publish = (changes = {}) => writeCurrent(home, {
    pluginRoot, socket: join(base, "socket"), node: join(base, "runtime dir\\with slash", "node"), pid: 4242, ...changes,
  });

  it("uses the embedded home and raw bootstrap paths, passing arguments and no socket override", () => {
    const node = join(base, "runtime dir\\with slash", "node");
    expect(lstatSync(installed).mode & 0o777).toBe(0o755);
    expect(run(["--socket", "/tmp/direct.sock", "sessions"])).toMatchObject(missing);
    publish();
    expect(readFileSync(clientPathsFile(home), "utf8")).toBe(`4242\n${launcher}\n${node}\n`);
    expect(lstatSync(currentFile(home)).mode & 0o777).toBe(0o600);
    expect(lstatSync(clientPathsFile(home)).mode & 0o777).toBe(0o600);
    const args = ["--socket", "/tmp/direct.sock", "start", "/code/app", "Add dark mode"];
    expect(run(args)).toMatchObject({ status: 0, stdout: ["", node, ...args, ""].join("\n"), stderr: "" });
    expect(run(args, { AGENT_TEAM_NODE: "/chosen node", ORCA_CONDUCTOR_SOCKET: "/chosen socket" })).toMatchObject({
      status: 0, stdout: ["/chosen socket", "/chosen node", ...args, ""].join("\n"),
    });
  });

  it("distinguishes malformed, missing, stale, and explicitly unavailable bootstrap records", () => {
    publish();
    const file = clientPathsFile(home);
    const valid = readFileSync(file, "utf8");
    for (const malformed of ["bad\n/bin/x\n/bin/y\n", "4242\n/bin/x\n", valid.slice(0, -1), valid + "extra\n", `4242\n./relative\n${process.execPath}\n`]) {
      writeFileSync(file, malformed);
      expect(run()).toMatchObject(missing);
    }
    writeFileSync(file, valid);
    chmodSync(launcher, 0o644);
    expect(run()).toMatchObject(missing);
    rmSync(launcher);
    expect(run()).toMatchObject(missing);
    writeFileSync(file, "4242\n\n\n");
    expect(run(["--socket", "/tmp/direct.sock", "sessions"])).toMatchObject(unavailable);
    rmSync(file);
    expect(run()).toMatchObject(missing);
  });

  it("publishes socket discovery but invalidates a prior launcher's bootstrap for CR or LF in either executable path", () => {
    const file = clientPathsFile(home);
    const diagnostics: string[] = [];
    for (const invalid of ["\n", "\r"]) {
      for (const field of ["pluginRoot", "node"] as const) {
        publish();
        const info = { pluginRoot, socket: join(base, "new.sock"), node: process.execPath, pid: 4243 };
        info[field] += invalid + "invalid";
        writeCurrent(home, info, (message) => diagnostics.push(message));
        expect(readFileSync(file, "utf8")).toBe("4243\n\n\n");
        expect(JSON.parse(readFileSync(currentFile(home), "utf8"))).toMatchObject({ pid: info.pid, pluginRoot: info.pluginRoot, socket: info.socket });
        expect(run()).toMatchObject(unavailable);
      }
    }
    expect(diagnostics).toEqual(Array(4).fill(expect.stringContaining("contains CR or LF")));
  });

  it("does not execute the marker launcher through a public root, file links, or a FIFO", () => {
    publish();
    const file = clientPathsFile(home);
    const root = dirname(file);
    const target = join(base, "legacy bootstrap");
    const bytes = readFileSync(file);
    writeFileSync(target, bytes);
    chmodSync(root, 0o750);
    expect(run()).toMatchObject(unsafe);
    chmodSync(root, 0o700);
    rmSync(file);
    for (const link of [symlinkSync, linkSync]) {
      link(target, file);
      expect(run()).toMatchObject(unsafe);
      rmSync(file);
    }
    execFileSync("mkfifo", [file]);
    expect(run()).toMatchObject(unsafe);
    rmSync(root, { recursive: true });
    const legacy = join(home, ".orca-ensemble");
    symlinkSync(legacy, root);
    expect(run()).toMatchObject(unsafe);
    mkdirSync(legacy, { mode: 0o700 });
    writeFileSync(join(legacy, "client-paths"), bytes);
    expect(run()).toMatchObject(unsafe);
    expect(() => lstatSync(marker)).toThrow(expect.objectContaining({ code: "ENOENT" }));
    expect(readFileSync(target)).toEqual(bytes);
    expect(readFileSync(join(legacy, "client-paths"))).toEqual(bytes);
  });

  it("replaces a destination symlink but never touches an old executable or linked temporary collision", () => {
    const legacy = join(dirname(installed), "orca-ensemble");
    const bytes = Buffer.from("#!/bin/sh\nexit 42\n");
    writeFileSync(legacy, bytes, { mode: 0o711 });
    rmSync(installed);
    symlinkSync(legacy, installed);
    expect(installClientCommand(home)).toBe(installed);
    expect(lstatSync(installed).isFile()).toBe(true);
    expect(lstatSync(installed).mode & 0o777).toBe(0o755);
    const tmp = `${installed}.${process.pid}.tmp`;
    const originalWrapper = readFileSync(installed);
    linkSync(legacy, tmp);
    expect(() => installClientCommand(home)).toThrow(expect.objectContaining({ code: "EEXIST" }));
    expect(readFileSync(installed)).toEqual(originalWrapper);
    expect(readFileSync(tmp)).toEqual(bytes);
    expect(lstatSync(legacy).nlink).toBe(2);
    expect(readFileSync(legacy)).toEqual(bytes);
    expect(lstatSync(legacy).mode & 0o777).toBe(0o711);
  });

  it.each([clientPathsFile, currentFile])("keeps a linked publication temporary and its target unchanged (%s)", (destination) => {
    publish();
    const record = destination(home);
    const previous = readFileSync(record);
    const target = join(base, "legacy record");
    const tmp = `${record}.4242.tmp`;
    writeFileSync(target, "untouched");
    linkSync(target, tmp);
    expect(() => publish()).toThrow(expect.objectContaining({ code: "EEXIST" }));
    expect(readFileSync(record)).toEqual(previous);
    expect(readFileSync(target, "utf8")).toBe("untouched");
    expect(readFileSync(tmp, "utf8")).toBe("untouched");
    expect(lstatSync(tmp).nlink).toBe(2);
  });
});

describe("the factory read commands", () => {
  const item = (over: Partial<WorkItemSummary> = {}): WorkItemSummary => ({ id: "W00000001", label: "W00000001", title: "Ship F5", kind: "feature", status: "open", currentStage: null, projectName: null, projectId: null, workspaceId: null, labels: [], goesTo: null, flow: null, runCount: 0, updatedAt: "2026-12-08T18:00:00Z", ...over });
  const event = (over: Partial<FactoryEvent> = {}): FactoryEvent => ({ id: "2026-12-000001", at: "2026-12-08T18:00:00Z", kind: "conductor", action: "routed", text: "Routed it", meta: "", itemId: null, runId: null, projectId: null, data: null, actor: "conductor", ...over });
  const line = (text: string) => text.split("\n");

  it("prints items in the documented shape and sends only the filters given", async () => {
    const { run, factory: queries } = harness({ items: [item({ label: "#51", status: "working", title: "Fix login", currentStage: "Build", projectName: "app", runCount: 2 })] });
    const answer = await run("items", "--status", "working", "--limit", "5");
    expect(answer.isError).toBe(false);
    expect(line(answer.text)).toEqual(["#51  working  Fix login · Build · app · 2 runs"]);
    expect(answer.data).toEqual({ items: [item({ label: "#51", status: "working", title: "Fix login", currentStage: "Build", projectName: "app", runCount: 2 })] });
    expect(queries.items).toEqual([{ status: "working", limit: 5 }]);
  });

  it("prints events with a POSIX-quoted continuation, and empty pages say so", async () => {
    const { run, factory: queries } = harness({ events: [event({ kind: "team", text: "Built it", meta: "ready", itemId: "W00000001", runId: "--json" })], nextBefore: "2026-12-000001" });
    const answer = await run("events", "--limit", "1", "--kind", "team", "--item", "W00000001");
    const [eventLine, blank, more] = line(answer.text);
    expect(eventLine).toBe("team  Built it · ready · W00000001 · --json");
    expect(blank).toBe("");
    expect(more).toBe("More: orca-conductor events '--limit=1' '--item=W00000001' '--kind=team' --before '2026-12-000001'");
    expect(answer.data).toEqual({ events: [event({ kind: "team", text: "Built it", meta: "ready", itemId: "W00000001", runId: "--json" })], nextBefore: "2026-12-000001" });
    expect(queries.events).toEqual([{ limit: 1, itemId: "W00000001", kind: ["team"] }]);
    expect((await harness().run("events")).text).toBe("No events match.");
    expect((await harness().run("items")).text).toBe("No items match.");
  });

  it("resolves a relative project against the caller's cwd, keeps exact ids, and replays the continuation line", async () => {
    const cwd = "/work/place";
    const { run, factory: queries } = harness({ cwd, events: [event()], nextBefore: "2026-12-000001" });
    await run("items", "--project", "src/../app", "--kind", "bug");
    expect(queries.items).toEqual([{ kind: "bug", projectPath: "/work/place/app" }]);
    const answer = await run("events", "--limit", "2", "--before", "2026-12-000009", "--item", "W00000001", "--run=id with spaces' quote", "--kind=team");
    expect(answer.isError).toBe(false);
    expect(queries.events.at(-1)).toEqual({ limit: 2, before: "2026-12-000009", itemId: "W00000001", runId: "id with spaces' quote", kind: ["team"] });
    // Exact ids keep their surrounding whitespace, so the replay sends the same query.
    await run("events", "--item= W00000009 ", "--run= R11111111 ");
    expect(queries.events.at(-1)).toEqual({ itemId: " W00000009 ", runId: " R11111111 " });
    const more = line(answer.text).at(-1)!;
    expect(more).toBe("More: orca-conductor events '--limit=2' '--item=W00000001' '--run=id with spaces'\\'' quote' '--kind=team' --before '2026-12-000001'");
    expect(more).not.toContain("2026-12-000009");
    // Replaying the printed line through the command sends the same filters with the one new --before.
    const replay = (printed: string) => run("events", ...shellWords(printed.replace(/^More: orca-conductor events /, "")));
    expect((await replay(more)).isError).toBe(false);
    expect(queries.events.at(-1)).toEqual({ limit: 2, itemId: "W00000001", runId: "id with spaces' quote", kind: ["team"], before: "2026-12-000001" });
    // A run id of --json stays one --name=value token, so neither the launcher nor the parser can take it apart.
    const jsonRun = await run("events", "--run=--json", "--kind", "team");
    expect(queries.events.at(-1)).toEqual({ runId: "--json", kind: ["team"] });
    const jsonMore = line(jsonRun.text).at(-1)!;
    expect(jsonMore).toBe("More: orca-conductor events '--run=--json' '--kind=team' --before '2026-12-000001'");
    expect((await replay(jsonMore)).isError).toBe(false);
    expect(queries.events.at(-1)).toEqual({ runId: "--json", kind: ["team"], before: "2026-12-000001" });
  });

  it("fails a valued flag with no value and keeps the parser local to the new commands", async () => {
    const { run, factory: queries } = harness();
    expect((await run("items", "--limit")).text).toBe("--limit needs a value.");
    expect((await run("events", "--before", "")).text).toBe("--before needs a value.");
    expect((await run("events", "--kind", "--json")).text).toBe("--kind needs a value.");
    expect((await run("events", "--run=--json")).isError).toBe(false);
    expect((await run("events", "--item", "   ")).text).toBe("--item needs a value.");
    expect((await run("items", "--project=")).text).toBe("--project needs a value.");
    expect(queries.events).toEqual([{ runId: "--json" }]);
    expect(parseArgs({ args: ["lead1", "--kind", "draft"] })).toEqual({ words: ["lead1", "draft"], flags: { kind: true } });
    expect(parseArgs({ args: ["--kind", "draft"] }, new Set(["kind"]))).toEqual({ words: [], flags: { kind: "draft" } });
    // Driven through the command: say keeps "draft" as the message word, since --kind is valued only for events.
    const talk = harness({ leads: [lead()] });
    expect((await talk.run("say", "term_abc123", "--kind", "draft")).isError).toBe(false);
    expect(talk.sent).toEqual([["term_abc123", "draft"]]);
    for (const name of ["nothing-like-this", "boardInbox", "inboxReview", "answerInbox", "api.answerInbox"]) {
      expect((await run(name)).text).toContain("Unknown command");
    }
  });
});

describe("factory settings and workstreams CLI", () => {
  const development = FLOW_PRESETS[0];
  const root = resolve("/code/app");
  const cwd = resolve("/wt/stage");
  const file = { id: development.id, path: join(root, ".conductor", "workstreams", "development.flow.json"), flow: development.flow,
    counts: development.counts, problems: [{ blockId: "xcheck", code: "PICK_COMMAND", text: "Tests pass?: pick a command" }], stageNumbers: {}, digest: "fixture", modifiedAt: "" };

  function commands(liveView = factoryWorkstreamsView) {
    const calls: [string, unknown][] = [];
    const settings = defaultFactorySettings();
    const settingsView = { ok: true, projectId: "p1", root, path: join(root, ".conductor", "factory.json"), source: "defaults",
      paused: true, pausedSince: null, settings, memberLimitStrategy: "lead-reassign", revision: "defaults", decisions: resolveDecisionPoints(settings) } as const;
    const status = { ok: true, projectId: "p1", paused: false, pausedSince: null, heldCount: 0,
      sweep: { state: "running", pausedReason: "busy" } } as const;
    const list = { ok: true, projectId: "p1", root, flows: [file], bad: [],
      presets: FLOW_PRESETS.map(({ flow: _flow, ...preset }) => ({ ...preset, installed: preset.id === "development" })) } as const;
    const api = {
      factorySettings: async (input: unknown) => (calls.push(["factorySettings", input]), settingsView),
      factoryStatus: async (input: unknown) => (calls.push(["factoryStatus", input]), status),
      pause: async (input: unknown) => (calls.push(["pause", input]), { ...status, changed: true, paused: true,
        pausedSince: "2026-12-01T10:00:00Z", sweep: { state: "waiting", pausedReason: "paused" } }),
      flows: async (input: unknown) => (calls.push(["flows", input]), list),
      workstreams: async (input: unknown) => (calls.push(["workstreams", input]), liveView),
      installFlowPreset: async (input: unknown) => (calls.push(["installFlowPreset", input]), { ...file, ok: true, projectId: "p1", root }),
      saveFactorySettings: async (input: unknown) => (calls.push(["saveFactorySettings", input]), { ok: true }),
      saveFlow: async (input: unknown) => (calls.push(["saveFlow", input]), { ok: true }),
      routing: async (input: { allProjects?: boolean }) => {
        calls.push(["routing", input]);
        const view = { ok: true, projectId: "p1", fallback: "send-to-owner", rules: [
          { id: "bug-label", when: "label: bug", workstreamId: "support", workstream: "Support", firstStage: "Triage", active: true, problem: null },
        ], manual: { when: "Manual request", workstream: "Use the selected target, otherwise the first matching rule", firstStage: "Stage of the target" } };
        return input.allProjects ? { ok: true, projects: [view] } : view;
      },
      routingTest: async (input: unknown) => (calls.push(["routingTest", input]), {
        ok: true, projectId: "p1", outcome: { outcome: "routed", target: { workstream: "support", block: null }, via: "rule", ruleIndex: 0, reason: "Matched routing rule bug-label" },
      }),
    } as unknown as Api;
    function run(command: string, ...args: string[]) {
      return handleClient({ command, input: { args }, terminalId: null, workspaceId: null, userDataPath: null, cwd, client: true },
        { api, lastReply: async () => null, send: async () => false, state: () => null, workspaces: async () => [] });
    }
    return { run, calls, settingsView };
  }

  it("uses the same project selector for all commands and serves JSON and named problems", async () => {
    const { run, calls, settingsView } = commands();
    expect(await run("factory", "settings", "--project", "p1", "--json")).toMatchObject({
      isError: false, text: expect.stringContaining("Paused"), data: settingsView,
    });
    expect(await run("workstreams", "list", "--project", cwd)).toMatchObject({
      isError: false, text: expect.stringContaining("Development · 4 stages · 1 decision · 1 command · 2 gates · 1 problem"),
    });
    expect(await run("workstreams", "check", "development")).toMatchObject({ isError: true, text: expect.stringContaining("Tests pass?: pick a command") });
    expect(await run("workstreams", "presets", "--project", "p1")).toMatchObject({ isError: false, text: expect.stringContaining("Development") });
    expect(await run("workstreams", "install", "development", "--as", "renamed", "--project", "p1")).toMatchObject({ isError: false });
    expect(calls).toEqual([
      ["factorySettings", { projectId: "p1" }], ["flows", { workspacePath: join(cwd) }], ["flows", { workspacePath: join(cwd) }],
      ["flows", { projectId: "p1" }], ["installFlowPreset", { projectId: "p1", preset: "development", id: "renamed" }],
    ]);
  });

  it("shows each workstream as a readable table and preserves the exact JSON view", async () => {
    const { run, calls } = commands();
    const reply = await run("workstreams", "show", "support", "--project", "p1");
    expect(reply).toMatchObject({ isError: false, text: expect.stringMatching(/Stage\s+Title\s+Kind\s+Team\s+Exit\s+Items\s+State/) });
    expect(reply.text).toMatch(/3a\s+QA\s+team\s+preset:qa\s+pr-checks\s+1\s+waiting/);
    expect(await run("workstreams", "show", "--all-projects", "--json")).toMatchObject({ isError: false, data: factoryWorkstreamsView });
    expect(calls).toEqual([["workstreams", { projectId: "p1" }], ["workstreams", { allProjects: true }]]);
    expect(await run("workstreams", "show", "missing")).toMatchObject({ isError: true, text: 'No workstream "missing".' });
    expect(await run("help")).toMatchObject({ text: expect.stringContaining("workstreams show [<id>]") });
  });

  it("shows a partial workstream read alongside healthy workstreams", async () => {
    const view = { ...factoryWorkstreamsView, projectProblems: [
      { projectId: "broken", projectName: "Broken", message: "Could not read .conductor/teams/ (ENOTDIR)." },
    ] };
    const { run } = commands(view);
    const output = await run("workstreams", "show", "--all-projects");
    expect(output.text).toContain("Example · Support (support)");
    expect(output.text).toContain("Broken: Could not read .conductor/teams/ (ENOTDIR).");
    expect(await run("workstreams", "show", "--all-projects", "--json")).toMatchObject({ isError: false, data: view });
    expect(await run("workstreams", "show", "missing", "--all-projects")).toMatchObject({
      isError: true, text: expect.stringContaining('No readable workstream "missing".'),
    });
  });

  it("reports selected flow problems without inventing counts on the path selector", async () => {
    const [valid] = factoryWorkstreamsView.workstreams;
    const invalid = { ...valid, id: "broken", problems: file.problems, summary: { ...valid.summary, inFlight: null },
      blocks: valid.blocks.map((block) => ({ ...block, live: null })), running: [] };
    const { run, calls } = commands({ ...factoryWorkstreamsView, workstreams: [valid, invalid] });
    const reply = await run("workstreams", "show", "broken", "--project", cwd);
    expect(reply).toMatchObject({ isError: false, text: expect.stringContaining("Problems:\n- Tests pass?: pick a command") });
    expect(reply.text).not.toContain("(support)");
    expect(calls).toEqual([["workstreams", { workspacePath: cwd }]]);
  });

  it("allows only scoped Pause from the ordinary shell factory controls", async () => {
    const { run, calls } = commands();
    expect(await run("factory", "status", "--project", "p1")).toMatchObject({
      isError: false, text: expect.stringContaining("Factory running."), data: { projectId: "p1", paused: false, sweep: { state: "running" } },
    });
    expect(await run("factory", "pause", "--project", cwd)).toMatchObject({
      isError: false, text: expect.stringContaining("Factory paused since 2026-12-01T10:00:00Z."),
      data: { projectId: "p1", paused: true, changed: true },
    });
    expect(calls).toEqual([["factoryStatus", { projectId: "p1" }], ["pause", { workspacePath: cwd }]]);
  });

  it("refuses direct Resume, all-project Pause and factory configuration writes", async () => {
    const { run, calls } = commands();
    for (const [command, ...args] of [
      ["factory", "set"], ["factory", "save"], ["factory", "resume"], ["factory", "pause", "--all-projects"],
      ["factory", "settings", "--all-projects"], ["factory", "settings", "--settings", "{}"],
      ["workstreams", "save", "development"], ["workstreams", "show", "development", "--all-projects", "--project", "p1"],
      ["workstreams", "install", "development", "--overwrite"], ["workstreams", "check", "--all-projects"],
    ]) expect((await run(command, ...args)).isError).toBe(true);
    expect(calls).toEqual([]);
    const agentCommands = [...Object.values(LEAD_TOOLS), ...Object.values(MEMBER_TOOLS)];
    expect(agentCommands).not.toContain("agent-team save-factory-settings");
    expect(agentCommands).not.toContain("agent-team save-flow");
  });

  it("reads scoped or all-project routing and tests facts without CLI rule writes", async () => {
    const { run, calls } = commands();
    const routes = await run("routing", "list", "--project", "p1");
    expect(routes).toMatchObject({ isError: false, text: expect.stringContaining("label: bug → Support › Triage") });
    expect(routes.text).toContain("Manual request: Use the selected target, otherwise the first matching rule.");
    expect(await run("routing", "list", "--all-projects")).toMatchObject({ isError: false, data: { projects: [{ projectId: "p1" }] } });
    expect(await run("routing", "test", "--label", "Bug, feature", "--files", "src/ui/a.tsx,docs/a.md", "--kind", "chore"))
      .toMatchObject({ isError: false, text: expect.stringContaining("Routed to support") });
    for (const action of ["add", "remove", "move"]) {
      expect(await run("routing", action)).toMatchObject({ isError: true });
    }
    expect(await run("routing", "test", "--files")).toMatchObject({ isError: true });
    expect(await run("routing", "list", "--all-projects", "--project", "p1")).toMatchObject({ isError: true });
    expect(calls).toEqual([
      ["routing", { projectId: "p1" }], ["routing", { allProjects: true }],
      ["routingTest", { workspacePath: cwd, kind: "chore", labels: ["Bug", "feature"], files: ["src/ui/a.tsx", "docs/a.md"] }],
    ]);
  });

  it("sends a title pick or auto route only to the verified owner challenge", async () => {
    const { run, calls } = commands();
    expect(await run("intake", "route", "W00000000", "Support/Triage")).toMatchObject({ isError: true, text: expect.stringContaining("verified owner") });
    const owner = {
      request: vi.fn(async () => ({ ok: false as const, code: "GRANT_FORBIDDEN" as const, error: "refused" })),
      redeem: vi.fn(async () => ({ ok: false as const, code: "GRANT_FORBIDDEN" as const, error: "refused" })),
      refuseDirect: vi.fn(async () => ({ ok: false as const, code: "GRANT_FORBIDDEN" as const, error: "refused" })),
    };
    const request = (args: string[], terminalId: string | null = null) => handleOwnerAction({
      command: "owner-action-request", input: { verb: "intake-route", args }, client: true, terminalId, workspaceId: null, userDataPath: null, cwd,
    }, owner);
    await request(["route", "W00000000", "Support/Triage", "--project", "p1"]);
    await request(["route", "W00000000", "--auto", "--project", "p1"]);
    await request(["route", "W00000000", "--auto", "Support/Triage"]);
    await request(["route", "W00000000", "Support/Triage"], "agent");
    expect(owner.request.mock.calls).toEqual([
      [{ action: "routeCard", input: { projectId: "p1", itemId: "W00000000", mode: "pick-target", targetText: "Support/Triage" } }],
      [{ action: "routeCard", input: { projectId: "p1", itemId: "W00000000", mode: "force-rules" } }],
    ]);
    expect(owner.refuseDirect).toHaveBeenCalledOnce();
    expect(calls).toEqual([]);
  });
});

describe("approvals CLI", () => {
  const projectId = "queue-project";
  const at = "2026-12-08T17:00:00.000Z";
  const context = { panel: { surface: "panel", contributionId: CONDUCTOR_PANEL_CONTRIBUTION_ID } };

  it("refuses an actual non-TTY approval action before contacting a worker", () => {
    const root = mkdtempSync(join(tmpdir(), "conductor-approvals-cli-"));
    try {
      const outfile = join(root, "conductor.cjs");
      buildSync({ entryPoints: ["src/cli/orca-conductor.ts"], outfile, platform: "node", format: "cjs", bundle: true });
      const result = spawnSync(process.execPath, [outfile, "--json", "--socket", join(root, "missing.sock"), "approvals", "approve", "brief:lead"], { encoding: "utf8", input: "" });
      expect(result.status).toBe(1);
      expect(JSON.parse(result.stderr)).toMatchObject({ ok: false, code: "GRANT_FORBIDDEN" });
      expect(result.stdout).toBe("");
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });

  it("renders queue and summary reads with the unmodified typed response as JSON data", async () => {
    const view = APPROVALS_FIXTURES.sidebar;
    const summary = APPROVALS_FIXTURES.summary;
    const api = { approvals: vi.fn(async () => view), factorySummary: vi.fn(async () => summary) };
    const run = (command: string, ...args: string[]) => handleClient({
      command, input: { args }, terminalId: null, workspaceId: null, userDataPath: null, cwd: "/code/app", client: true,
    }, { api: api as unknown as Api, lastReply: async () => null, send: async () => false, state: () => null, workspaces: async () => [] });
    expect(await run("approvals", "--all-projects")).toMatchObject({ isError: false, text: expect.stringContaining(`Coming up: ${view.comingUp.total}`), data: view });
    const card = view.cards[0];
    expect(await run("approvals", "show", card.id, "--project", projectId)).toMatchObject({
      isError: false, text: expect.stringContaining(`Revision: ${card.revision}\nWaiting since: ${card.since}`), data: view,
    });
    expect(api.approvals.mock.calls[1]).toEqual([expect.objectContaining({ cardId: card.id, projectId })]);
    expect(await run("factory", "summary", "--all-projects")).toMatchObject({ isError: false, text: expect.stringContaining("Shipped this week:"), data: summary });
    expect(api.factorySummary.mock.calls).toEqual([[{ allProjects: true }]]);
  });

  it("uses the stored brief and normalized route payload; a valid code cannot redeem a substituted destination", async () => {
    const root = mkdtempSync(join(tmpdir(), "conductor-approval-wire-"));
    const dir = join(root, "state");
    const store = new Store(dir);
    const items = new WorkItems(dir);
    const events = new EventLog(dir);
    const journal = new ApprovalJournal(dir);
    const writer = new FactoryWriter(items, events, () => at);
    const approvals = new ApprovalService(dir, { writer, clock: () => at, openVisit: async () => null });
    const spaces: WorkspaceRow[] = [{ id: "ws", name: "Repository", kind: "folder", project: "Repository", projectId, path: root, hostId: "local", branch: null }];
    const adapter = { orca: { host: { call: async () => ({ projects: [{ id: projectId, name: "Repository", kind: "folder", path: root, hostId: "local" }] }) } },
      listWorkspaces: async () => spaces } as unknown as OrcaAdapter;
    const support = FLOW_PRESETS.find(({ id }) => id === "support")!.flow;
    const configPath = join(root, ".conductor", "factory.json");
    const flowsPath = join(root, ".conductor", "workstreams");
    mkdirSync(flowsPath, { recursive: true });
    writeFileSync(join(flowsPath, "support.flow.json"), JSON.stringify(support));
    const setRule = (block: string) => writeFileSync(configPath, JSON.stringify({
      version: 1, routing: { rules: [{ id: "route-chore", when: { kinds: ["chore"] }, goesTo: { workstream: "support", block } }] },
    }));
    const project = { ok: true, projectId, root } as const;
    const factory = { root, settings: defaultFactorySettings(), flows: { support: { flow: support } } };
    const routing = createRouting({ items, writer, project: async () => project, clock: () => at, readFlows: (selected) => listWorkstreamFlows(selected, async () => true) });
    const reads = createApprovalReads({ adapter, store, workItems: items, eventLog: events, routing }, { clock: () => at, project: async () => factory });
    const api = createApi({ adapter, store, workItems: items, eventLog: events, routing, approvalReads: reads,
      problems: () => [], settings: async () => ({ directive: false, defaultTeam: "" }) });
    const fail = async (): Promise<never> => { throw new Error("Unexpected gate action"); };
    const itemActions = createApprovalOwnerActions({ items, journal, store, gates: { retry: fail },
      engine: { answerOwner: fail, recover: fail }, routing, events, terminals: { alive: fail, close: fail }, clock: () => at });
    const itemAction = vi.fn(itemActions.perform);
    const notify = vi.fn(async () => true);
    const registry = createOwnerRegistry({ store, approvals, notify, changed: () => undefined, resolveTeam: async () => null, ownerUser: () => "owner",
      workspace: async () => project,
      routeDraft: { snapshot: (id) => items.routeSnapshot(id), targets: (id) => api.routeTargets({ projectId: id }), previewRules: routing.previewRules },
      queue: { reads, journal, writer, clock: () => at, leads: () => store.leads(),
        gates: { last: async () => null, prepareUndo: fail, perform: fail, recover: fail }, items: { perform: itemAction, recover: fail } },
    });
    const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
    registry.registerPanels({ handle(name, handler) { handlers.set(name, handler); return { dispose() {} }; } });
    try {
      await store.load();
      const brief = { title: "Shortcuts", goal: "Explain the shortcuts", requirements: [], acceptance: [], constraints: [], outOfScope: [] };
      await store.setLead({ terminalId: "lead", workspaceId: "ws", path: root, projectId, projectName: "Repository", source: { kind: "inline" },
        team: team as never, mode: null, locked: "team", roles: [], agentSessionId: null, createdAt: at, endedAt: null,
        brief: { brief, roles: [], tasks: [], rounds: 1, reason: "", planApproval: false, seq: 0, at } });
      const item = await items.create({ kind: "chore", title: "Route needed", source: "manual", projectId }, at);
      const entered = step({ ...factory, itemId: item.id, projectId, at }, null, { type: "enter", receiptId: "seed", workstream: "support", block: "route", at }).state!;
      await items.setFlowState(item.id, { ...entered, workstream: null, block: null, awaiting: { kind: "route", code: "no-rule", at, reason: "No rule" } }, "needs", at);
      const wire = async (command: string, input: unknown) => {
        const request = { command, input, client: true, terminalId: null, workspaceId: null, userDataPath: null, cwd: root };
        return await (handleOwnerAction(request, registry, api) ?? handleClient(request, {
          api, lastReply: async () => null, send: async () => false, state: () => null, workspaces: async () => [],
        }));
      };
      const pending = async () => await handlers.get("api.pendingGrants")!({}, context) as { requestId: string; code: string; detail: string; action: string }[];
      const payload = (detail: string) => JSON.parse(detail.slice(detail.indexOf("\n") + 1));
      const [briefCard] = (await reads.read({ projectId })).cards.filter(({ kind }) => kind === "brief");
      let prompts = 0;
      const confirmed = await requestOwnerAction({ verb: "approvals", args: ["approve", briefCard.id, "--project", projectId] }, {
        send: (command, input) => {
          if (command === "owner-action-redeem") expect(Object.keys(input as object).sort()).toEqual(["code", "requestId"]);
          return wire(command, input);
        },
        prompt: async () => {
          const [challenge] = await pending();
          expect(challenge).toMatchObject({ action: "confirmBriefCard", detail: expect.stringContaining(briefCard.revision) });
          expect(store.lead("lead")?.brief?.confirmedBy).toBeUndefined();
          return prompts++ === 0 ? (challenge.code === "000000" ? "000001" : "000000") : challenge.code;
        },
        report: () => undefined,
      });
      expect(prompts).toBe(2);
      expect(confirmed).toMatchObject({ isError: false, data: { ok: true, briefConfirmation: { saved: true, notified: true, started: false } } });
      expect(notify).toHaveBeenCalledOnce();
      expect(await approvals.readApprovalRecords()).toEqual([]);
      const [route] = (await reads.read({ projectId })).cards;
      expect(await wire("owner-action-request", { verb: "approvals", args: ["route", route.id, "support/tri", "--project", projectId] })).toMatchObject({
        isError: false, data: { action: "routeCard" },
      });
      const [challenge] = await pending();
      expect(challenge.detail).toContain('"destination":{"block":"tri","workstream":"support"}');
      expect(challenge.detail).toContain(route.revision);
      expect(await wire("owner-action-redeem", { requestId: challenge.requestId, code: challenge.code, input: { revision: route.revision, destination: { workstream: "support", block: "fix" } } })).toMatchObject({
        isError: true, data: { ok: false, code: "GRANT_FORBIDDEN" },
      });
      expect(itemAction).not.toHaveBeenCalled();
      expect(await wire("owner-action-redeem", { requestId: challenge.requestId, code: challenge.code })).toMatchObject({ isError: false });
      expect(itemAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: "route", revision: route.revision,
        destination: { workstream: "support", block: "tri" } }), expect.objectContaining({ principal: { type: "owner", via: "cli", osUser: "owner" } }));
      expect(await pending()).toEqual([]);

      const waiting = await items.create({ kind: "chore", title: "No applicable rule", source: "manual", projectId }, at);
      expect((await routing.routeIntake(waiting.id, projectId, "initial-needs")).outcome).toMatchObject({ outcome: "needs", code: "no-rule" });
      setRule("tri");
      const auto = (id: string) => ["route", id, "--auto", "--project", projectId];
      expect(await wire("intake", { args: auto(waiting.id) })).toMatchObject({ isError: true, text: expect.stringContaining("verified owner") });
      await expect(routing.routeIntake(waiting.id, projectId, "cannot-bypass")).rejects.toMatchObject({ code: "not-routable" });
      const snapshot = await items.routeSnapshot(waiting.id);
      expect(await wire("owner-action-request", { verb: "intake-route", args: auto(waiting.id) })).toMatchObject({ isError: false });
      const [oldAuto] = await pending();
      expect(payload(oldAuto.detail)).toMatchObject({ mode: "force-rules", destination: { workstream: "support", block: "tri" }, expectedRevision: snapshot!.revision });
      setRule("fix");
      expect(await wire("owner-action-redeem", { requestId: oldAuto.requestId, code: oldAuto.code })).toMatchObject({
        isError: true, text: "stale: This route no longer resolves to the reviewed destination. Review the route again.",
      });
      expect(await items.routeSnapshot(waiting.id)).toEqual(snapshot);
      expect(await wire("owner-action-request", { verb: "intake-route", args: auto(waiting.id) })).toMatchObject({ isError: false });
      const [newAuto] = await pending();
      const reviewed = payload(newAuto.detail);
      expect(reviewed).toMatchObject({ mode: "force-rules", destination: { workstream: "support", block: "fix" }, revision: payload(oldAuto.detail).revision });
      expect(await wire("owner-action-redeem", { requestId: newAuto.requestId, code: newAuto.code })).toMatchObject({ isError: false, text: "Item routed" });
      const operation = { origin: "owner", operationId: reviewed.operationId, projectId, expectedRevision: snapshot!.revision, expectedVisit: snapshot!.visit,
        request: { mode: "force-rules", expectedTarget: { workstream: "support", block: "fix" } } } as const;
      expect(await items.routeReceipt(waiting.id, operation)).toMatchObject({ outcome: { outcome: "routed", via: "rule" } });

      const retryItem = await items.create({ kind: "chore", title: "Retry stage", source: "manual", projectId }, at);
      const retryFlow = step({ ...factory, itemId: retryItem.id, projectId, at }, null,
        { type: "enter", receiptId: "retry-seed", workstream: "support", block: "tri", at }).state!;
      await items.setFlowState(retryItem.id, { ...retryFlow, awaiting: {
        kind: "escalation", code: "rework-limit", reason: "Failed twice", at, round: 2, limit: 2,
        continuation: { kind: "same-stage", target: { workstream: "support", block: "tri" } },
      } }, "escalated", at, { expectedRevision: 0, openVisit: { workstream: "support", stage: "tri" } });
      const retryCard = (await reads.read({ projectId })).cards.find((card) => card.item?.id === retryItem.id)!;
      const retryArgs = ["retry", retryCard.id, "--model", "claude:sonnet", "--project", projectId];
      const direct = { command: "approvals", input: { args: retryArgs }, client: false, terminalId: "agent", workspaceId: null, userDataPath: null, cwd: root };
      expect(await handleOwnerAction(direct, registry, api)).toMatchObject({ isError: true, data: { code: "GRANT_FORBIDDEN" } });
      itemAction.mockClear();
      itemAction.mockResolvedValueOnce({ ok: true, message: "Retried", last: null });
      const retried = await requestOwnerAction({ verb: "approvals", args: retryArgs }, {
        send: (command, body) => wire(command, body),
        prompt: async () => {
          const [challenge] = await pending();
          expect(challenge.action).toBe("retryCard");
          expect(payload(challenge.detail)).toMatchObject({ name: "retry", cardId: retryCard.id, revision: retryCard.revision, model: "claude:sonnet" });
          expect(itemAction).not.toHaveBeenCalled();
          return challenge.code;
        },
        report: () => undefined,
      });
      expect(retried).toMatchObject({ isError: false });
      expect(itemAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        name: "retry", cardId: retryCard.id, revision: retryCard.revision, model: "claude:sonnet",
      }), expect.objectContaining({ principal: { type: "owner", via: "cli", osUser: "owner" } }));

      const legacy = await items.create({ kind: "chore", title: "Open Inbox item", source: "manual", projectId }, at);
      expect(await wire("owner-action-request", { verb: "intake-route", args: ["route", legacy.id, "Support/Triage", "--project", projectId] })).toMatchObject({ isError: false });
      const [legacyCode] = await pending();
      expect(await wire("owner-action-redeem", { requestId: legacyCode.requestId, code: legacyCode.code })).toMatchObject({ isError: false });
      expect(await items.get(legacy.id)).toMatchObject({ visits: [{ stage: "tri" }] });
      expect(await wire("owner-action-request", { verb: "intake-route", args: auto(legacy.id) })).toMatchObject({ isError: true });
      const fresh = await items.create({ kind: "chore", title: "New intake", source: "manual", projectId }, at);
      expect((await routing.routeIntake(fresh.id, projectId, "initial-routed")).outcome).toMatchObject({
        outcome: "routed", via: "rule", target: { workstream: "support", block: "fix" },
      });
    } finally {
      registry.dispose();
      rmSync(root, { force: true, recursive: true });
    }
  });
});

describe("intake CLI outcomes", () => {
  const command = (handlers: Partial<IntakeApi & Pick<Api, "flows">>, name: string, ...args: string[]) => handleClient({
    command: name, input: { args, operationId: "cli-attempt" }, terminalId: null, workspaceId: null,
    userDataPath: null, cwd: "/code/app", client: true,
  }, {
    api: handlers as Api, lastReply: async () => null, send: async () => false, state: () => null, workspaces: async () => [],
  });

  it("looks up the original operation without invoking Add or Send", async () => {
    const api: Partial<IntakeApi> = {
      intakeAddOutcome: async (input) => {
        expect(input).toEqual({ projectId: "p1", attemptId: "lost-add" });
        return { state: "incomplete", requestId: "IABCDEF12", code: "network", message: "Create unconfirmed." };
      },
      intakeSendOutcome: async (input) => {
        expect(input).toEqual({ workspacePath: "/code/app", sendId: "lost-send" });
        return { state: "incomplete", results: [{ number: 44, result: "uncertain" }, { number: 45, result: "unattempted" }] };
      },
    };
    expect(await command(api, "intake", "add", "--outcome", "lost-add", "--project", "p1")).toMatchObject({
      exitCode: 0, text: expect.stringContaining("Do not submit a new Add."),
      data: { state: "incomplete", requestId: "IABCDEF12" },
    });
    expect(await command(api, "intake", "send", "--outcome=lost-send")).toMatchObject({
      exitCode: 0, text: "Send incomplete.\n#44  uncertain\n#45  unattempted",
    });
    expect(await command({ intakeAddOutcome: async () => ({ state: "not-seen" }) }, "intake", "add", "--outcome", "not-bound"))
      .toMatchObject({ exitCode: 0, data: { state: "not-seen" } });
    expect(await command({}, "intake", "add", "--outcome", "lost-add", "--open-issue")).toMatchObject({ exitCode: 1 });
    expect(await command({}, "intake", "send", "--outcome=lost-send", "44")).toMatchObject({ exitCode: 1 });
    expect(await command({}, "intake", "send", "--outcome")).toMatchObject({ exitCode: 1 });
  });

  it("resolves workstream and block titles to IDs and refuses unknown targets before adding", async () => {
    const { id, flow, counts } = FLOW_PRESETS[0];
    const block = flow.blocks[0]!;
    let additions = 0;
    const api: Partial<IntakeApi & Pick<Api, "flows">> = {
      flows: async () => ({ ok: true, projectId: "p1", root: "/code/app", bad: [], presets: [],
        flows: [{ id, flow, counts, path: "", digest: "", modifiedAt: "", problems: [], stageNumbers: {} }] }),
      intakeAdd: async ({ title, kind, goesTo, projectId }) => {
        additions++;
        expect(projectId).toBe("p1");
        expect(goesTo).toEqual({ workstream: id, block: block.id });
        return { ok: true, request: { id: "IABCDEF12", title, kind, goesTo: goesTo!, issue: null, createdAt: "2026-12-10T09:00:00.000Z" } };
      },
    };
    const add = (target: string) => command(api, "intake", "add", "Export Markdown", "--project", "p1", "--goes-to", target);
    expect(await add(`${flow.name.toUpperCase()}/${block.title.toUpperCase()}`)).toMatchObject({ exitCode: 0 });
    expect(await add(`${id}/${block.id}`)).toMatchObject({ exitCode: 0 });
    expect(await add(`${id}/not-a-block`)).toMatchObject({ exitCode: 1, text: expect.stringContaining("Unknown or ambiguous block") });
    expect(additions).toBe(2);
  });

  it("uses the project selector and reports issue counts independently of the displayed rows", async () => {
    const api: Partial<IntakeApi> = { intakeIssues: async (input) => {
      expect(input).toEqual({ projectId: "p1", filter: "in", search: "tab", limit: 1 });
      return intakeIssuesFixture;
    } };
    const result = await command(api, "intake", "issues", "--filter=in", "--search", "tab", "--limit", "1", "--project", "p1");
    expect(result).toMatchObject({ isError: false, exitCode: 0, data: intakeIssuesFixture });
    expect(result.text).toContain("#44  Remember the last tab · in-factory · Triage");
    expect(result.text).toContain("1 not in factory · 1 in factory · 2 open");
    expect(await command({}, "intake", "issues", "--filter", "closed")).toMatchObject({ isError: true, exitCode: 1 });
  });

  it("distinguishes no work, paused, partial discovery and error without dropping blocked work", async () => {
    const { manual: _, github: _github, ...base } = intakePendingFixture;
    const api = (work: boolean, paused: boolean, githubError: string | null): Partial<IntakeApi> => ({
      factoryPending: async () => ({ ...base, count: work ? 1 : 0, work, paused, pausedReason: paused ? "paused" : null, githubError }),
    });
    expect(await command(api(false, false, null), "factory", "pending")).toMatchObject({ exitCode: 4, isError: false, text: expect.stringContaining("Nothing waiting.") });
    expect(await command(api(false, true, null), "factory", "pending")).toMatchObject({ exitCode: 4, text: expect.stringContaining("The factory is paused, so the sweep waits.") });
    expect(await command(api(true, false, "gh unavailable"), "factory", "pending")).toMatchObject({ exitCode: 0, text: expect.stringContaining("gh unavailable") });
    expect(await command(api(false, false, "gh unavailable"), "factory", "pending")).toMatchObject({
      exitCode: 1, isError: true, text: expect.stringContaining("resume I1234ABCE"),
    });
  });

  it("keeps successful Send and sweep results visible on exit 1", async () => {
    const api: Partial<IntakeApi> = {
      intakeSend: async (input) => {
        expect(input).toEqual({ workspacePath: "/code/app", numbers: [44, 45], sendId: "cli-attempt" });
        return { labelled: 1, results: [{ number: 44, result: "labelled" }, { number: 45, result: "error", error: "label rejected" }] };
      },
      intakeSweep: async () => partialIntakeSweepFixture,
    };
    expect(await command(api, "intake", "send", "44", "45")).toMatchObject({
      exitCode: 1, text: "#44  labelled\n#45  error · label rejected\n1 labelled.",
    });
    expect(await command(api, "intake", "sweep")).toMatchObject({ exitCode: 1, isError: true, data: partialIntakeSweepFixture });
    expect(await command({}, "intake", "resume", "I1234ABCD", "--kind", "bug")).toMatchObject({ exitCode: 1, text: expect.stringContaining("Unknown flag --kind") });
    expect(await command({}, "intake", "add", "x", "--open-issue=false")).toMatchObject({ exitCode: 1, text: expect.stringContaining("does not take a value") });
  });

  it("keeps read-only automation reporting distinct from an unverified installation", async () => {
    const api: Partial<IntakeApi> = { intakeAutomations: async () => ({
      automations: [{ name: "Intake sweep", command: "/bin/conductor intake sweep", trigger: "Every 5 min", precheck: null, runs: "command", status: "unknown" }],
      reason: "Automation setup is unverified.",
    }) };
    expect(await command(api, "intake", "automations")).toMatchObject({ exitCode: 0 });
    expect(await command(api, "intake", "automations", "--create")).toMatchObject({ exitCode: 1, text: expect.stringContaining("unverified") });
  });
});
