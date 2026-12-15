import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createRun } from "../src/shared/collab";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { serializeTeam } from "../src/shared/team";
import type { WorkItemStatus } from "../src/shared/work-items";
import { createEngine } from "../src/worker/engine";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi, type Api } from "../src/worker/api";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const at = "2026-12-10T12:00:00.000Z";
const later = "2026-12-10T12:01:00.000Z";
const fixture = FLOW_PRESETS.find(({ id }) => id === "development")!.flow;
const flow = { ...fixture, blocks: fixture.blocks.map((block) => block.kind === "team" && block.id === "build" ? { ...block, team: "shared" } : block) };
const presets = PRESET_TEAMS.map((p) => ({ ...p, updatedAt: at }));
let dir: string;
let rootA: string;
let rootB: string;
let workspace: string;
let api: Api;
let items: WorkItems;
let store: Store;
let events: EventLog;

async function project(root: string) {
  const flows = join(root, ".conductor/workstreams");
  const teams = join(root, ".conductor/teams");
  await mkdir(flows, { recursive: true });
  await mkdir(teams, { recursive: true });
  await writeFile(join(flows, "development.flow.json"), JSON.stringify(flow));
  await writeFile(join(teams, "shared.team.json"), serializeTeam({ ...PRESET_TEAMS.find((p) => p.id === "plan-build")!.team, name: "Shared builder" }));
  await writeFile(join(teams, "unused.team.json"), serializeTeam({ ...PRESET_TEAMS.find((p) => p.id === "plan-build")!.team, name: "Unused" }));
  await writeFile(join(root, ".conductor/factory.json"), JSON.stringify({ version: 1, commands: [
    { id: "unit", name: "Unit", line: "exit 0" }, { id: "release", name: "Release verification", line: "exit 0" },
    { id: "e2e", name: "E2E", line: "exit 0" },
  ] }));
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "conductor-workstreams-api-"));
  rootA = join(dir, "a");
  rootB = join(dir, "b");
  workspace = join(dir, "item-worktree");
  await Promise.all([project(rootA), project(rootB), project(workspace)]);
  const dirState = join(dir, "state");
  await mkdir(dirState, { mode: 0o700 });
  items = new WorkItems(dirState);
  store = new Store(dirState);
  events = new EventLog(dirState);
  const adapter = { orca: { host: { call: async () => ({ projects: [
    { id: "a", path: rootA, name: "Project A", hostId: "local" }, { id: "b", path: rootB, name: "Project B", hostId: "local" },
    { id: "remote", path: rootB, name: "Remote", hostId: "host-remote" },
  ] }) }, storage: { get: async () => presets } },
  focusedWorkspace: async () => ({ workspaceId: `a::${workspace}` }), listWorkspaces: async () => [{ path: workspace, projectId: "a" }],
  listAgents: async () => [] } as unknown as OrcaAdapter;
  api = createApi({ adapter, store, workItems: items, eventLog: events, stateRoot: dirState,
    settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [] });
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

async function item(projectId: string, block: string, status: WorkItemStatus, runId?: string) {
  const ready = await items.create({ title: `${projectId} ${block} ${status}`, kind: "feature", projectId, source: "manual" }, at);
  const settings = { ...defaultFactorySettings(), commands: [{ id: "unit", name: "Unit", line: "exit 0", timeoutMinutes: 10, scope: null }] };
  const turn = step({ flows: { development: { flow } }, settings, itemId: ready.id, projectId, at }, null,
    { type: "enter", workstream: "development", block, receiptId: "receipt", at });
  await items.setStage(ready.id, { workstream: "development", stage: block, runId: runId ?? null }, at);
  await items.setFlowState(ready.id, turn.state, status, at);
  if (runId) await store.create(createRun({ id: runId, leadAgentId: `${projectId}-lead`, workspaceId: "item", mode: "team", title: ready.title,
    factoryLink: { itemId: ready.id, workstream: "development", block, reworkRound: 1, projectId }, now: at }));
  return ready.id;
}

it("keeps identical flows, teams and presets scoped to each project and links exact runs and approvals", async () => {
  const runA = "R00000001";
  const runB = "R00000002";
  const active = await item("a", "build", "working", runA);
  await item("a", "build", "escalated");
  const other = await item("b", "build", "working", runB);
  const gate = await item("b", "rgate", "needs");
  await writeFile(join(workspace, ".conductor/workstreams/development.flow.json"), JSON.stringify({ ...flow, name: "Wrong worktree flow" }));

  const focus = await api.workstreams();
  expect(await api.workstreams({ workspacePath: workspace })).toEqual(focus);
  const a = focus.workstreams[0]!;
  expect(a).toMatchObject({ projectId: "a", projectName: "Project A", name: "Development", digest: expect.stringMatching(/^[0-9a-f]{64}$/),
    summary: { stages: 4, decisions: 1, commands: 1, gates: 2, inFlight: 2 } });
  expect(a.blocks.find(({ id }) => id === "build")).toMatchObject({ live: { items: 2, state: "escalated" }, team: ".conductor/teams/shared.team.json", exit: { by: "checks-then-jev" } });
  expect(a.running.find(({ itemId }) => itemId === active)?.go).toEqual({ to: "run", projectId: "a", id: runA });
  expect(focus.teams.find(({ teamKey }) => teamKey === ".conductor/teams/unused.team.json")?.stages).toEqual([]);

  const both = await api.workstreams({ allProjects: true });
  const b = both.workstreams.find(({ projectId }) => projectId === "b")!;
  expect(b.blocks.find(({ id }) => id === "build")?.live).toEqual({ items: 1, state: "working" });
  expect(b.running.find(({ itemId }) => itemId === other)?.go).toEqual({ to: "run", projectId: "b", id: runB });
  expect(b.running.find(({ itemId }) => itemId === gate)?.go).toEqual({ to: "approvals", projectId: "b", id: `gate:${gate}:rgate:${at}` });
  for (const projectId of ["a", "b"]) for (const [teamKey, blockId] of [[".conductor/teams/shared.team.json", "build"], ["preset:qa-live", "qa"]]) {
    expect(both.teams.find((team) => team.projectId === projectId && team.teamKey === teamKey)?.stages)
      .toEqual([expect.objectContaining({ projectId, blockId, workstreamId: "development" })]);
  }
  expect(await api.workstreams({ projectId: "b" })).toMatchObject({ workstreams: [b] });
  await expect(api.workstreams({ allProjects: true, projectId: "a" })).rejects.toThrow(/one project or all projects/i);
});

it("keeps healthy projects available and reports the failed project to focused and aggregate readers", async () => {
  const teams = join(rootA, ".conductor/teams");
  await rm(teams, { recursive: true });
  await writeFile(teams, "I am not a directory");
  const message = "Could not read .conductor/teams/ (ENOTDIR).";
  const { focused, projects } = await api.state();
  expect(focused?.projectId).toBe("a");
  expect(projects).toEqual([
    expect.objectContaining({ id: "a", teams: [], teamProblem: message }),
    expect.objectContaining({ id: "b", teams: expect.arrayContaining([expect.objectContaining({ title: "Shared builder" })]) }),
  ]);

  const healthy = await api.workstreams({ projectId: "b" });
  expect(healthy.workstreams[0]?.blocks.find(({ id }) => id === "build")?.team).toBe(".conductor/teams/shared.team.json");
  expect(await api.workstreams({ allProjects: true })).toEqual({
    ...healthy, projectProblems: [{ projectId: "a", projectName: "Project A", message }],
  });
  await expect(api.workstreams()).rejects.toThrow(message);
  await expect(api.flows({ projectId: "a" })).resolves.toMatchObject({ ok: false, error: { code: "read_failed", path: teams, message } });

  await rm(teams);
  await project(rootA);
  const recovered = await api.workstreams({ allProjects: true });
  expect(recovered.projectProblems).toBeUndefined();
  expect(recovered.workstreams.map(({ projectId }) => projectId)).toEqual(["a", "b"]);
});

it("reports exact stage names and project links without mixing root checkouts and worktrees", async () => {
  const relative = ".conductor/teams/shared.team.json";
  const twoStages = flow.blocks.map((block) => block.kind === "team" && block.id === "plan"
    ? { ...block, team: relative } : block);
  await writeFile(join(rootA, ".conductor/workstreams/development.flow.json"), JSON.stringify({ ...flow, blocks: twoStages }));
  await writeFile(join(workspace, ".conductor/workstreams/development.flow.json"), JSON.stringify({ ...flow, name: "Wrong worktree" }));
  const a = await api.boardTeams({ projectId: "a" });
  expect(a.usage).toEqual({ [relative]: [
    { workstreamId: "development", blockId: "plan", label: "Development › Planning" },
    { workstreamId: "development", blockId: "build", label: "Development › Build" },
  ] });
  expect((await api.boardTeams({ projectId: "b" })).usage).toEqual({ [relative]: [
    { workstreamId: "development", blockId: "build", label: "Development › Build" },
  ] });
  await expect(api.boardTeams({ projectId: "remote" })).rejects.toThrow();
});

it("does not claim teams are unused when one workstream file cannot be read", async () => {
  const path = join(rootA, ".conductor/workstreams/failed.flow.json");
  await writeFile(path, "{broken");
  const a = await api.boardTeams({ projectId: "a" });
  expect(a.files.map(({ title }) => title)).toContain("Shared builder");
  expect(a.usage).toBeNull();
  await rm(path);
  expect((await api.boardTeams({ projectId: "a" })).usage).not.toBeNull();
});

it("deletes only an unused, current team when usage can be read", async () => {
  const unused = ".conductor/teams/unused.team.json";
  const shared = ".conductor/teams/shared.team.json";
  const revision = await api.boardTeamRead({ projectId: "a", file: unused });
  const usedRevision = await api.boardTeamRead({ projectId: "a", file: shared });
  if (!revision.ok || !usedRevision.ok) throw new Error("Team fixture could not be read");
  const remove = { projectId: "a", file: unused, baseDigest: revision.digest };
  await expect(api.boardTeamDelete({ projectId: "a", file: shared, baseDigest: usedRevision.digest })).resolves.toMatchObject({
    ok: false, error: "team-in-use", usedBy: [{ workstreamId: "development", blockId: "build", label: "Development › Build" }],
  });
  await expect(api.boardTeamDelete({ ...remove, file: "../unused.team.json" })).resolves.toMatchObject({ ok: false, error: "outside-teams-dir" });
  await expect(api.boardTeamDelete({ ...remove, file: ".conductor/teams/missing.team.json" })).resolves.toMatchObject({ ok: false, error: "missing" });
  await expect(api.boardTeamDelete({ ...remove, baseDigest: "0".repeat(64) })).resolves.toMatchObject({ ok: false, error: "changed-outside", digest: revision.digest });
  const broken = join(rootA, ".conductor/workstreams/broken.flow.json");
  await writeFile(broken, "{broken");
  await expect(api.boardTeamDelete(remove)).resolves.toMatchObject({ ok: false, error: "usage-unavailable" });
  expect(await readFile(join(rootA, unused), "utf8")).toBe(revision.text);
  await rm(broken);
  await expect(api.boardTeamDelete(remove)).resolves.toEqual({ ok: true });
  await expect(readFile(join(rootA, unused))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await readFile(join(rootB, unused), "utf8")).toBe(revision.text);
});

it("distinguishes a missing team directory, a directory read failure, and malformed or unreadable files", async () => {
  const teams = join(rootA, ".conductor/teams");
  const invalid = ".conductor/teams/invalid.team.json";
  const unreadable = ".conductor/teams/unreadable.team.json";
  await writeFile(join(rootA, invalid), "{broken");
  await mkdir(join(rootA, unreadable));
  const result = await api.boardTeams({ projectId: "a" });
  expect(result.files).toEqual(expect.arrayContaining([
    expect.objectContaining({ file: invalid, team: null, errors: [expect.stringMatching(/json/i)] }),
    expect.objectContaining({ file: unreadable, team: null, unreadable: true, errors: ["Not a regular file."] }),
  ]));
  expect(result.files.find(({ file }) => file === invalid)?.unreadable).toBeUndefined();
  expect(result.usage).toBeNull();
  await expect(api.boardTeamRead({ projectId: "a", file: invalid })).resolves.toMatchObject({ ok: true, text: "{broken" });
  await expect(api.openBoardTeam({ projectId: "a", file: invalid })).resolves.toMatchObject({ ok: false, error: expect.stringContaining("View its source") });
  await rm(teams, { recursive: true });
  await expect(api.boardTeams({ projectId: "a" })).resolves.toMatchObject({ files: [], usage: {} });
  await writeFile(teams, "I am not a directory");
  await expect(api.boardTeams({ projectId: "a" })).rejects.toThrow(/Could not read .*teams.*ENOTDIR/);
});

it("links owner decisions and escalations instead of a prior run, but does not link a quiet hold", async () => {
  const decision = await item("a", "pcheck", "needs");
  const held = await item("a", "pcheck", "waiting");
  const stopped = await item("b", "build", "escalated", "R00000003");
  const states = [
    { id: decision, kind: "decision", code: "decision-sent-to-you" },
    { id: held, kind: "decision", code: "decision-held" },
    { id: stopped, kind: "escalation", code: "stage-time" },
  ] as const;
  for (const { id, kind, code } of states) {
    const saved = (await items.get(id))!;
    await items.setFlowState(id, { ...saved.flow!, awaiting: { kind, code, at: later, reason: "Awaiting a decision" }, pendingEffect: null }, saved.status, later);
  }
  const rows = (await api.workstreams({ allProjects: true })).workstreams.flatMap(({ running }) => running);
  expect(rows.find(({ itemId }) => itemId === decision)?.go).toEqual({ to: "approvals", projectId: "a", id: `decision:${decision}:${later}` });
  expect(rows.find(({ itemId }) => itemId === stopped)?.go).toEqual({ to: "approvals", projectId: "b", id: `escalation:${stopped}:${later}` });
  expect(rows.find(({ itemId }) => itemId === held)?.go).toBeNull();
});

it("resolves preset-qualified teams by exact ID without letting a local file shadow them", async () => {
  const preset = presets.find(({ id }) => id === "qa-live")!;
  await writeFile(join(rootA, ".conductor/teams/qa-live.team.json"), serializeTeam({ ...preset.team, name: "Local QA" }));
  const withTeam = (team: string) => ({ ...flow, blocks: flow.blocks.map((block) =>
    block.kind === "team" && block.id === "qa" ? { ...block, team } : block) });
  await writeFile(join(rootA, ".conductor/workstreams/development.flow.json"), JSON.stringify(withTeam("preset:qa-live")));
  await writeFile(join(rootB, ".conductor/workstreams/development.flow.json"), JSON.stringify(withTeam("preset:shared")));
  const view = await api.workstreams({ allProjects: true });
  const [a, b] = ["a", "b"].map((projectId) => view.workstreams.find((row) => row.projectId === projectId)!);
  expect(a.blocks.find(({ id }) => id === "qa")?.team).toBe("preset:qa-live");
  expect(view.teams.find(({ projectId, teamKey }) => projectId === "a" && teamKey === ".conductor/teams/qa-live.team.json")?.stages).toEqual([]);
  expect(b.blocks.find(({ id }) => id === "qa")?.team).toBeNull();
  expect(b.problems).toContainEqual(expect.objectContaining({ blockId: "qa" }));
});

it("suppresses live counts for invalid flows and projects the latest scoped command result", async () => {
  const command = await item("a", "xcheck", "working");
  const other = await item("b", "xcheck", "working");
  await events.append({ kind: "command", action: "finished", projectId: "a", itemId: command, actor: "conductor", text: "Unit failed",
    data: { workstream: "development", blockId: "xcheck", command: "unit", exitCode: 1 } }, at);
  await events.append({ kind: "command", action: "finished", projectId: "a", itemId: command, actor: "conductor", text: "Unit passed",
    data: { workstream: "development", blockId: "xcheck", command: "unit", exitCode: 0 } }, later);
  await events.append({ kind: "command", action: "finished", projectId: "b", itemId: other, actor: "conductor", text: "Other project",
    data: { workstream: "development", blockId: "xcheck", command: "unit", exitCode: 1 } }, later);
  await writeFile(join(rootA, ".conductor/workstreams/broken.flow.json"), "not JSON");
  await writeFile(join(rootB, ".conductor/workstreams/development.flow.json"), JSON.stringify({ ...flow, blocks: flow.blocks.map((block) =>
    block.kind === "team" && block.id === "build" ? { ...block, team: "missing" } : block) }));
  const { workstreams } = await api.workstreams({ allProjects: true });
  expect(workstreams.find((row) => row.id === "broken")).toMatchObject({ problems: [expect.anything()], summary: { inFlight: null }, blocks: [] });
  const valid = workstreams.find((row) => row.projectId === "a" && row.id === "development")!;
  expect(valid.blocks.find(({ id }) => id === "xcheck")?.last).toEqual({ ok: true, text: "Unit passed", at: later });
  const invalid = workstreams.find((row) => row.projectId === "b")!;
  expect(invalid.problems).not.toEqual([]);
  expect(invalid.summary.inFlight).toBeNull();
  expect(invalid.running).toEqual([]);
  expect(invalid.blocks.every(({ live }) => live === null)).toBe(true);
});

it("distinguishes reused commands at the same timestamp and ignores an ambiguous legacy event", async () => {
  const id = await item("a", "xcheck", "working");
  const first = flow.blocks.find((block) => block.id === "xcheck")!;
  const repeated = { ...flow, blocks: [...flow.blocks, { ...first, id: "confirm", title: "Confirm" }],
    links: [...flow.links.map((link) => link.from === "xcheck" && link.on === "yes" ? { ...link, to: "confirm" } : link),
      { id: "confirm-yes", from: "confirm", to: "qa", on: "yes" as const }, { id: "confirm-no", from: "confirm", to: "build", on: "no" as const }] };
  await writeFile(join(rootA, ".conductor/workstreams/development.flow.json"), JSON.stringify(repeated));
  const config = { ...defaultFactorySettings(), commands: [{ id: "unit", name: "Unit", line: "exit 0", timeoutMinutes: 10, scope: null }] };
  const engine = createEngine({ items, writer: new FactoryWriter(items, events, () => at), state: new FactoryState(dir, store.dir), clock: () => at,
    project: async () => ({ root: rootA, settings: config, flows: { development: { flow: repeated } } }),
    start: async () => ({ kind: "command", handle: { terminalId: "term", token: "token", line: "exit 0", timeoutMinutes: 10, startedAt: Date.parse(at) } }),
  });
  for (const exitCode of [0, 1]) {
    await engine.tick();
    const pending = (await items.get(id))!.flow!.pendingEffect!;
    await engine.handle(id, { type: "command-result", effectId: pending.id, visit: pending.visit, exitCode, timedOut: false, durationMs: 1 });
  }
  await events.append({ kind: "command", action: "finished", actor: "conductor", itemId: id, projectId: "a", text: "Ambiguous older event",
    data: { command: "unit", exitCode: 0 } }, at);
  const { workstreams: [row] } = await api.workstreams({ projectId: "a" });
  expect(row!.blocks.find(({ id }) => id === "xcheck")?.last).toEqual({ ok: true, text: "Tests pass? exited 0", at });
  expect(row!.blocks.find(({ id }) => id === "confirm")?.last).toEqual({ ok: false, text: "Confirm exited 1", at });
});
