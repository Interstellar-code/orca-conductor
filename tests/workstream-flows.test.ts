import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { blankTeam, serializeTeam } from "../src/shared/team";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi, type Api } from "../src/worker/api";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const unexpectedIntakeCall = async (): Promise<never> => { throw new Error("Unexpected intake API call in test"); };
const intake = {
  intakeStatus: unexpectedIntakeCall, intakeAdd: unexpectedIntakeCall, intakeResume: unexpectedIntakeCall, intakeAbandon: unexpectedIntakeCall,
  intakeAddOutcome: unexpectedIntakeCall, intakeIssues: unexpectedIntakeCall, intakeSend: unexpectedIntakeCall,
  intakeSendOutcome: unexpectedIntakeCall, intakePending: unexpectedIntakeCall, intakeSweep: unexpectedIntakeCall,
  intakeAutomations: unexpectedIntakeCall, factoryPending: unexpectedIntakeCall,
};

const projectId = "project-a";
const selector = { projectId };
const owner = Symbol("verified owner action");
const at = "2026-03-01T10:00:00Z";
const folder = (root: string) => join(root, ".conductor", "workstreams");
const preset = FLOW_PRESETS[0];
const stage = { id: "build", kind: "team", title: "Build", x: 1, y: 0, team: "", skills: [], exit: { by: "command" } };
const decide = { id: "decide", kind: "decision", title: "Decide", x: 2, y: 0, question: "Passed?", by: "rules-then-jev" };
const draft = { version: 1, name: "Draft", color: "#60a5fa", blocks: [
  { id: "in", kind: "start", title: "Intake", x: 0, y: 0, sub: "Features" }, stage, decide,
  { id: "done", kind: "end", title: "Done", x: 3, y: 0, sub: "Ready" },
], links: [
  { id: "a", from: "in", to: "build", on: "next" }, { id: "b", from: "build", to: "decide", on: "next" },
  { id: "c", from: "decide", to: "done", on: "yes" },
] };

let dir: string;
let root: string;
let workspace: string;
let api: Api;
let state: FactoryState;
let changed: Mock;
let loadPresets: Mock<() => Promise<unknown>>;

beforeEach(async () => {
  dir = await mkdtemp(join(await realpath(tmpdir()), "workstream-flows-"));
  root = join(dir, "project");
  workspace = join(dir, "stage-worktree");
  await mkdir(root);
  await mkdir(workspace);
  const namespace = join(dir, "worker");
  const store = new Store(namespace);
  const workItems = new WorkItems(namespace);
  const eventLog = new EventLog(namespace);
  state = new FactoryState(dir, namespace);
  changed = vi.fn();
  loadPresets = vi.fn<() => Promise<unknown>>(async () => []);
  const adapter = {
    orca: {
      host: { call: async () => ({ projects: [{ id: projectId, path: root, hostId: "local" }] }) },
      panels: { post: changed }, storage: { get: loadPresets },
    },
    listWorkspaces: async () => [{ path: workspace, projectId }],
  } as unknown as OrcaAdapter;
  api = createApi({ adapter, store, workItems, eventLog, intake, factoryState: state, factoryWriter: new FactoryWriter(workItems, eventLog, () => at),
    authorizeFactoryWrite: async (request, context) => request.projectId === projectId && context === owner,
    settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [],
  });
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function writeFlow(checkout: string, id: string, input: unknown): Promise<string> {
  await mkdir(folder(checkout), { recursive: true });
  const path = join(folder(checkout), `${id}.flow.json`);
  await writeFile(path, JSON.stringify(input));
  return path;
}

describe("project workstreams", () => {
  it("serves every screen view field from the root, never the active worktree", async () => {
    const path = await writeFlow(root, "development", preset.flow);
    await writeFlow(workspace, "workspace-only", { ...preset.flow, name: "Wrong file" });
    const config = join(root, ".conductor", "factory.json");
    const defaults = defaultFactorySettings();
    const command = { id: "links", name: "Link check", line: "exit 0", timeoutMinutes: 8, scope: "docs" };
    const settings = { ...defaults,
      intake: { github: { enabled: true, label: "pilot", repository: "org/project" }, sweepMinutes: 7, manual: { enabled: false } },
      gates: { planApproval: true, reworkLimit: 3, escalateAfterHours: 6, runReleaseStage: true },
      decisions: { route: { fallback: "hold" } }, commands: [command],
    };
    await writeFile(config, JSON.stringify(settings));
    const teams = join(root, ".conductor", "teams");
    await mkdir(teams);
    await writeFile(join(teams, "plan-build.team.json"), serializeTeam(blankTeam("Build team")));
    await state.setPaused(projectId, true, at);
    const list = await api.flows({ workspacePath: workspace });
    expect(list).toMatchObject({ ok: true, projectId, root, bad: [], presets: [
      { id: "development", name: "Development", color: "#60a5fa", installed: true, needs: { teams: expect.arrayContaining(["plan-build"]), commands: ["unit", "release"] } },
      { id: "support", installed: false }, { id: "docs", installed: false },
    ] });
    if (!list.ok) throw new Error(list.error.message);
    expect(list.flows).toHaveLength(1);
    expect(list.flows[0]).toMatchObject({
      id: "development", path, modifiedAt: expect.any(String),
      digest: createHash("sha256").update(await readFile(path)).digest("hex"),
      flow: { name: "Development", color: "#60a5fa", blocks: expect.arrayContaining([{ ...preset.flow.blocks[1], stage: "1" }]) },
      stageNumbers: { plan: "1", build: "2", qa: "3", rel: "4" }, counts: { stages: 4, decisions: 1, commands: 1, gates: 2 },
      problems: expect.arrayContaining([expect.objectContaining({ text: "Tests pass?: pick a command" })]),
    });
    expect(list.flows[0].problems.map(({ text }) => text)).not.toContain("Build: pick a team");
    const settingsView = await api.factorySettings({ workspacePath: workspace });
    expect(settingsView).toMatchObject({
      ok: true, projectId, root, path: config, source: "file", paused: true, pausedSince: at, settings, memberLimitStrategy: "lead-reassign",
      decisions: expect.arrayContaining([expect.objectContaining({ id: "route", fallback: "hold" })]),
    });
    expect(settingsView).not.toHaveProperty("settings.memberLimitStrategy");
    await writeFile(config, "{");
    const failed = await api.factorySettings({ workspacePath: workspace });
    expect(failed).toMatchObject({ ok: false, error: { code: "invalid_json" } });
    expect(failed).not.toHaveProperty("memberLimitStrategy");
    expect(await api.flows({ projectId, allProjects: true } as never)).toMatchObject({ ok: false, error: { code: "invalid_selector" } });
  });

  it("reports an ambiguous preset on its block without blocking other flows or saves", async () => {
    loadPresets.mockResolvedValue([
      { id: "p-one", team: blankTeam("Review") }, { id: "p-two", team: blankTeam("review") },
    ]);
    const review = { ...draft, blocks: draft.blocks.map((block) => block.id === "build" ? { ...stage, team: "REVIEW" } : block) };
    const exact = { ...draft, blocks: draft.blocks.map((block) => block.id === "build" ? { ...stage, team: "p-one" } : block) };
    await writeFlow(root, "review", review);
    await writeFlow(root, "exact", exact);
    const problem = { blockId: "build", text: expect.stringMatching(/"Review" \(p-one\).*"review" \(p-two\).*use.*ID/i) };

    const catalog = await api.flows(selector);
    expect(catalog).toMatchObject({ ok: true, flows: [
      expect.objectContaining({ id: "exact", problems: expect.not.arrayContaining([expect.objectContaining(problem)]) }),
      expect.objectContaining({ id: "review", problems: expect.arrayContaining([expect.objectContaining(problem)]) }),
    ] });
    expect(await api.saveFlow({ ...selector, id: "exact", flow: { ...exact, name: "Edited" } }, owner))
      .toMatchObject({ ok: true, flow: { name: "Edited" } });
    expect(await api.workstreams(selector)).toMatchObject({ workstreams: [
      expect.objectContaining({ name: "Edited", blocks: expect.arrayContaining([expect.objectContaining({ id: "build", team: "preset:p-one" })]) }),
      expect.objectContaining({ name: "Draft", problems: expect.arrayContaining([expect.objectContaining(problem)]) }),
    ] });
  });

  it("does not read or write a flow as valid when team storage has an unexpected read failure", async () => {
    const flow = { ...draft, blocks: draft.blocks.map((block) => block.id === "build" ? { ...stage, team: "Review" } : block) };
    const path = await writeFlow(root, "review", flow);
    const before = await readFile(path, "utf8");
    loadPresets.mockRejectedValue(new Error("storage connection lost"));
    expect(await api.flows(selector)).toMatchObject({ ok: false, error: { code: "read_failed" } });
    expect(await api.saveFlow({ ...selector, id: "review", flow: { ...flow, name: "Edited" } }, owner))
      .toMatchObject({ ok: false, error: { code: "read_failed" } });
    expect(await readFile(path, "utf8")).toBe(before);
  });

  it("installs a preset with exclusive create, restricts save, and never overwrites damaged rows", async () => {
    const custom = await writeFlow(root, "chosen", { ...preset.flow, name: "My edited flow" });
    const bytes = await readFile(custom, "utf8");
    expect(await api.installFlowPreset({ ...selector, preset: "development", id: "chosen" })).toMatchObject({ ok: false, error: { code: "exists" } });
    expect(await api.saveFlow({ ...selector, id: "chosen", flow: draft })).toMatchObject({ ok: false, error: { code: "owner_unverified" } });
    const config = join(root, ".conductor", "factory.json");
    expect(await api.installFlowPreset({ ...selector, preset: "support" })).toMatchObject({ ok: false, error: { code: "invalid_flow" } });
    expect(await readdir(folder(root))).toEqual(["chosen.flow.json"]);
    expect(await readFile(custom, "utf8")).toBe(bytes);
    await expect(readFile(config)).rejects.toMatchObject({ code: "ENOENT" });

    const commands = [{ id: "e2e", name: "End-to-end tests", line: "npm run e2e", timeoutMinutes: 10, scope: null }];
    await writeFile(config, JSON.stringify({ ...defaultFactorySettings(), commands }));
    const contenders = await Promise.all([api.installFlowPreset({ ...selector, preset: "support" }), api.installFlowPreset({ ...selector, preset: "support" })]);
    expect(contenders.filter((result) => result.ok)).toHaveLength(1);
    expect(contenders.filter((result) => !result.ok)).toEqual([expect.objectContaining({ error: expect.objectContaining({ code: "exists" }) })]);
    const damaged = join(folder(root), "bad.flow.json");
    await writeFile(damaged, "{broken");
    expect(await api.flows(selector)).toMatchObject({ ok: true, bad: [{ id: "bad", path: damaged, code: "invalid_json" }] });
    expect(await api.saveFlow({ ...selector, id: "bad", flow: draft }, owner)).toMatchObject({ ok: false, error: { code: "invalid_json" } });
    expect(await readFile(damaged, "utf8")).toBe("{broken");
  });

  it("saves incomplete drafts with exact problems and rejects structural errors without touching the old file", async () => {
    for (const fields of [{}, { point: "", command: "" }]) {
      const flow = { ...draft, blocks: [draft.blocks[0], { ...stage, exit: { ...stage.exit, command: fields.command } }, { ...decide, point: fields.point }, draft.blocks[3]] };
      expect(await api.saveFlow({ ...selector, id: "draft", flow }, owner)).toMatchObject({ ok: true, id: "draft", problems: expect.arrayContaining([
        { blockId: "build", code: "PICK_EXIT_COMMAND", text: "Build: pick an exit command" },
        { blockId: "decide", code: "PICK_DECISION_POINT", text: "Decide: pick a decision point" },
      ]) });
    }
    const path = join(folder(root), "draft.flow.json");
    const bytes = await readFile(path, "utf8");
    expect(await api.saveFlow({ ...selector, id: "draft", flow: { ...draft, links: [{ id: "bad", from: "in", to: "not-there", on: "next" }] } }, owner))
      .toMatchObject({ ok: false, error: { code: "invalid_flow" } });
    expect(await readFile(path, "utf8")).toBe(bytes);
    expect(changed).toHaveBeenCalledWith("changed", { runs: [] });
  });

  it("does not replace a file damaged while the save is validating dependencies", async () => {
    const path = await writeFlow(root, "active", preset.flow);
    loadPresets.mockImplementationOnce(async () => {
      await writeFile(path, "{changed externally");
      return [];
    });
    expect(await api.saveFlow({ ...selector, id: "active", flow: preset.flow }, owner))
      .toMatchObject({ ok: false, error: { code: "invalid_json" } });
    expect(await readFile(path, "utf8")).toBe("{changed externally");
  });

  it("does not follow linked flow files or read oversized files as valid", async () => {
    const outside = await writeFlow(workspace, "target", preset.flow);
    await mkdir(folder(root), { recursive: true });
    const huge = join(folder(root), "huge.flow.json");
    await writeFile(huge, " ".repeat(256 * 1024 + 1));
    if (process.platform !== "win32") await symlink(outside, join(folder(root), "linked.flow.json"));
    const bad = [expect.objectContaining({ id: "huge", code: "invalid_flow" })];
    if (process.platform !== "win32") bad.push(expect.objectContaining({ id: "linked", code: "read_failed" }));
    expect(await api.flows(selector)).toMatchObject({ ok: true, flows: [], bad });
  });

  it("validates changed routing targets against real root flows and preserves unchanged stale rules", async () => {
    await writeFlow(root, "development", preset.flow);
    await writeFlow(workspace, "wrong-checkout", preset.flow);
    const defaults = defaultFactorySettings();
    const current = { ...defaults, routing: { rules: [defaults.routing.rules[2], defaults.routing.rules[0],
      { id: "new", when: { labels: ["new"] }, goesTo: { workstream: "development", block: "build" } },
    ] } };
    const previous = await api.factorySettings(selector);
    if (!previous.ok) throw new Error(previous.error.message);
    expect(previous).toMatchObject({ source: "defaults", memberLimitStrategy: "lead-reassign" });
    const saved = await api.saveFactorySettings({ ...selector, settings: current, expectedRevision: previous.revision }, owner);
    if (!saved.ok) throw new Error(saved.error.message);
    expect(saved).toMatchObject({ source: "file", memberLimitStrategy: "lead-reassign" });
    const path = join(root, ".conductor", "factory.json");
    const bytes = await readFile(path, "utf8");
    expect(JSON.parse(bytes)).not.toHaveProperty("memberLimitStrategy");
    for (const goesTo of [{ workstream: "development", block: "missing" }, { workstream: "wrong-checkout", block: null }]) {
      const settings = { ...current, routing: { rules: current.routing.rules.map((rule) => rule.id === "new" ? { ...rule, goesTo } : rule) } };
      expect(await api.saveFactorySettings({ ...selector, settings, expectedRevision: saved.revision }, owner)).toMatchObject({ ok: false, error: { code: "invalid_routing_target" } });
      expect(await readFile(path, "utf8")).toBe(bytes);
    }
  });
});
