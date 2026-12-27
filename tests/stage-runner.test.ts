import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { digestBrief } from "../src/shared/approvals";
import { createRun } from "../src/shared/collab";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { type PlanImportProof } from "../src/shared/item-flow";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import type { SkillsScan } from "../src/shared/skills";
import { step } from "../src/shared/engine";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { ApprovalService } from "../src/worker/approvals";
import { handleShim, initCollaboration } from "../src/worker/collab";
import { CommandRunner } from "../src/worker/commands";
import { createEngine, type LaunchRequest } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createGateService } from "../src/worker/gates";
import { onAgentLaunch, shellQuote } from "../src/worker/hooks";
import { isReleaseStage, StageRunner, verifyStageBinding } from "../src/worker/stage-runner";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { gitWorktree } from "./fixtures/git-worktree";

const at = new Date().toISOString();
const flow = FLOW_PRESETS.find(({ id }) => id === "development")!.flow;
const proof: PlanImportProof = { repo: "repo", canonicalPath: "docs/plans/feature.md", phase: null, digest: `sha256:${"a".repeat(64)}`,
  labels: [1], tasks: [{ title: "Build feature", detail: "Keep the imported board" }], review: "required-passed" };
let root: string;
let dir: string;
let path: string;
let store: Store;
let workItems: WorkItems;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-stage-"));
  dir = join(root, "state");
  path = join(root, "item-worktree");
  store = new Store(dir);
  workItems = new WorkItems(dir);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function request(block: string, existingPath = true): Promise<LaunchRequest> {
  const item = await workItems.create({ title: "Ship feature", kind: "feature", projectId: "repo", source: "manual" }, at);
  if (block === "build") item.visits.push({ workstream: "development", stage: "pgate", at, leftAt: at, runId: null, note: "" });
  item.visits.push({ workstream: "development", stage: block, at, leftAt: null, runId: null, note: "" });
  item.workspacePath = existingPath ? path : null;
  const project = { root, settings: { ...defaultFactorySettings(), gates: { ...defaultFactorySettings().gates, runReleaseStage: true } },
    flows: { development: { flow } } };
  const result = step({ ...project, itemId: item.id, projectId: "repo", at, workspacePath: item.workspacePath }, null,
    { type: "enter", workstream: "development", block, receiptId: "route", at });
  const effect = result.effects.find((effect) => effect.type === "start-stage");
  if (!effect || !result.state) throw new Error("Missing stage fixture");
  item.flow = result.state;
  return { item, effect, project, admittedAt: at };
}

function setup(leadAgent?: string) {
  const worker = { storage: { get: async () => PRESET_TEAMS.map((preset) => ({
    ...preset, updatedAt: at, team: leadAgent ? { ...preset.team, lead: { ...preset.team.lead, agent: leadAgent } } : preset.team,
  })) }, log() {} } as unknown as OrcaWorker;
  const adapter = new OrcaAdapter(worker);
  vi.spyOn(adapter, "send").mockResolvedValue(true);
  vi.spyOn(adapter, "listWorkspaces").mockResolvedValue([{ id: "repo::item", path, projectId: "repo", branch: "stage", hostId: "local", kind: "worktree", name: "Item" }]);
  const cli = vi.spyOn(adapter, "runCli").mockResolvedValue({ worktree: { id: "repo::item", path } });
  const prompts: string[] = [];
  const launch = vi.spyOn(adapter, "launch").mockImplementation(async (input) => {
    const restarted = new Store(dir);
    await restarted.load();
    const event = await onAgentLaunch({ store: restarted, orca: worker, pluginRoot: root, socket: "unused", nodeBin: "node",
      settings: async () => ({ directive: false, defaultTeam: "" }) },
    { agent: input.agent, workspaceId: "repo::item", terminalId: "terminal-stage", command: `agent ${shellQuote(input.prompt)}`, env: {} });
    prompts.push(event.command);
    return { terminalId: "terminal-stage", surface: "terminal", note: null };
  });
  const runner = new StageRunner({ adapter, store, clock: () => at, readHead: async () => "a".repeat(40) });
  return { runner, adapter, cli, launch, prompts };
}

it("refuses a stale UI handoff at final launch and again during recovery", async () => {
  const input = await request("qa");
  input.item.flow!.uiGrant = { runId: "source", operationId: "grant", visit: at, destination: input.effect.visit,
    effectId: input.effect.id, consumer: "qa" };
  const { adapter, launch } = setup();
  const validateLaunch = vi.fn(async () => false).mockResolvedValueOnce(true);
  const runner = new StageRunner({ adapter, store, clock: () => at, readHead: async () => "a".repeat(40), validateLaunch });
  await expect(runner.start(input)).rejects.toThrow("UI release");
  await expect(runner.lookup(input)).rejects.toThrow("UI release");
  await expect(runner.start(input)).rejects.toThrow("UI release");
  expect(validateLaunch).toHaveBeenCalledTimes(4);
  expect(launch).not.toHaveBeenCalled();
});

it.each(["approved", "skipped"] as const)("persists exact %s Plan authority and the imported board before starting the Build lead", async (decision) => {
  const { adapter, cli, launch, prompts } = setup();
  const input = await request("build");
  input.item.flow!.planImport = proof;
  input.item.flow!.gateOutcome = { decision, operationId: "plan-resolution", visit: "v:development/pgate", note: "Review complete",
    ...(decision === "approved" && { approvalId: "exact-grant" }) };
  for (const visit of input.item.visits) await workItems.setStage(input.item.id, visit, at);
  await workItems.setFlowState(input.item.id, input.item.flow, "working", at);
  const state = new FactoryState(root, dir);
  const writer = new FactoryWriter(workItems, new EventLog(dir), () => at);
  await state.setPaused("repo", true, at);
  const pending = new Store(dir);
  await pending.load();
  const runner = new StageRunner({ adapter, store: pending, clock: () => at, readHead: async () => "a".repeat(40) });
  const engine = createEngine({ items: workItems, state, writer, project: async () => input.project, clock: () => at, start: (request) => runner.start(request) });
  await engine.tick();
  expect(launch).not.toHaveBeenCalled();
  await engine.resume("repo", (await state.prepareResumeId("repo", "resume-build"))!);
  await engine.tick();
  expect(await workItems.get(input.item.id)).toMatchObject({ workspacePath: path, flow: { pendingEffect: { started: true } } });
  expect(cli).not.toHaveBeenCalledWith(expect.arrayContaining(["worktree", "create"]), expect.any(Number));
  expect(launch.mock.calls[0]![0].path).toBe(path);
  const restarted = new Store(dir);
  await restarted.load();
  const lead = restarted.lead("terminal-stage")!;
  expect(lead.runLink).toMatchObject({ itemId: input.item.id, workstream: "development", block: "build", reworkRound: 1, projectId: "repo" });
  expect(lead.brief).toMatchObject({ tasks: proof.tasks, plan: { path: proof.canonicalPath, digest: proof.digest, phase: null } });
  expect(lead.factory?.authority).toEqual(decision === "approved" ? { kind: "approved", approvalId: "exact-grant" } : { kind: "skip" });
  expect(await verifyStageBinding(dir, lead)).toMatchObject({ effectId: input.effect.id, visit: input.effect.visit, planVisit: "v:development/pgate" });
  expect(await verifyStageBinding(dir, { ...lead, brief: { ...lead.brief!, tasks: [{ title: "Replace the board" }] } })).toBeNull();
  expect(prompts[0]).toContain("worker-held");
  await expect(new StageRunner({ adapter, store: restarted, clock: () => at }).lookup(input))
    .resolves.toMatchObject({ status: "accepted", receipt: { leadId: "terminal-stage", workspacePath: path } });
});

function skillFixture(scan: SkillsScan) {
  const { adapter, launch, prompts } = setup();
  const ensureFresh = vi.fn(async (_maxAgeMs: number, _budgetMs: number) => scan);
  const runner = new StageRunner({ adapter, store, clock: () => at, readHead: async () => "a".repeat(40),
    skillsScan: { ensureFresh, snapshot: () => scan } });
  return { runner, launch, ensureFresh, prompts };
}

async function skillRequest(skills = ["impeccable"], stage = "plan") {
  const input = await request(stage);
  const stageFlow = structuredClone(flow);
  const block = stageFlow.blocks.find((candidate) => candidate.id === stage);
  if (block?.kind !== "team") throw new Error(`Missing team stage: ${stage}`);
  block.skills = skills;
  const project = { ...input.project, flows: { ...input.project.flows, development: { flow: stageFlow } } };
  const preset = PRESET_TEAMS.find(({ id }) => id === "plan-build")!;
  const team = { ...preset.team, lead: { ...preset.team.lead, agent: "claude" },
    roles: preset.team.roles.map((role) => ({ ...role, agent: "codex" })) };
  return { input: { ...input, project, resolvedTeam: { source: { kind: "preset" as const, presetId: "plan-build" }, team } }, block, team };
}

function skillScan(): SkillsScan {
  return { scannedAt: at, scanning: false, cli: "ok", agents: {
    claude: { skills: "ok", mcp: "ok" }, codex: { skills: "ok", mcp: "ok" }, omp: { skills: "unreadable", mcp: "ok" },
  }, entries: [], sharedSkillNames: [] };
}

it("persists signed stage skills and checks each skill against its launch agent", async () => {
  const scan = skillScan();
  scan.entries.push(
    { name: "stage-present", kind: "skill", source: "home", agents: ["claude", "codex"] },
    { name: "stage-missing", kind: "skill", source: "home", agents: ["codex"] },
    { name: "impeccable", kind: "skill", source: "home", agents: ["codex"] },
    { name: "role-missing", kind: "skill", source: "home", agents: ["claude"] },
  );
  const { input, block, team } = await skillRequest(["stage-present", "stage-missing"]);
  input.project.settings.skills.stageCheck = "warn";
  const role = team.roles[0]!;
  role.skills = { mode: "only", names: ["role-missing", "stage-present", "impeccable"] };
  team.roles.push({ ...role, name: "unreadable", agent: "omp", skills: { mode: "add", names: ["unchecked"] } });
  const { runner, prompts } = skillFixture(scan);

  await runner.start(input);

  const restarted = new Store(dir);
  await restarted.load();
  const lead = restarted.lead("terminal-stage")!;
  expect((await verifyStageBinding(dir, lead))?.stageSkills).toEqual(["stage-present", "stage-missing"]);
  expect(lead.skills).toEqual(["stage-present", "stage-missing", "role-missing", "impeccable", "unchecked"]);
  expect(lead.skillsMissing).toEqual(["stage-missing", "role-missing"]);
  expect(await verifyStageBinding(dir, { ...lead, factory: { ...lead.factory!, stageSkills: ["changed"] } })).toBeNull();
  block.skills.push("later-change");
  expect((await verifyStageBinding(dir, lead))?.stageSkills).toEqual(["stage-present", "stage-missing"]);
  expect(prompts[0]).toContain("stage-present");
  expect(prompts[0]).toContain("stage-missing");
  expect(prompts[0]).toContain("role-missing");
  expect(prompts[0]?.match(/Skills not installed on this Mac: ([^.\n]+)\./)?.[1]).toBe("stage-missing, role-missing");
});

it("refuses a stage missing its skill for every readable team agent before launching", async () => {
  const { runner, launch, ensureFresh } = skillFixture(skillScan());
  const { input, block, team } = await skillRequest();
  await expect(runner.start(input)).rejects.toMatchObject({
    code: "skill-missing",
    message: `Stage ${block.title}: skill impeccable is not installed on this Mac for any agent in team ${team.name}. Install it and Rescan, then retry.`,
  });
  expect(ensureFresh).toHaveBeenCalledWith(30 * 60_000, 15_000);
  expect(launch).not.toHaveBeenCalled();
});

it("records each missing-skill card once and starts only after an owner Retry finds the skill", async () => {
  const scan = skillScan();
  const { runner, launch } = skillFixture(scan);
  const { input, block, team } = await skillRequest();
  const id = input.item.id;
  let now = at;
  const clock = () => now;
  const events = new EventLog(dir);
  const state = new FactoryState(root, dir);
  const writer = new FactoryWriter(workItems, events, clock);
  const project = async () => input.project;
  const engine = createEngine({ items: workItems, writer, state, project, clock,
    start: (next) => runner.start({ ...next, resolvedTeam: input.resolvedTeam }) });
  const approvals = new ApprovalService(dir, { clock, writer, openVisit: async () => null });
  const gates = createGateService({ items: workItems, writer, state, project, clock, approvals });
  await workItems.setFlowState(id, input.item.flow!, "working", now, { expectedRevision: 0, openVisit: { workstream: "development", stage: "plan" } });
  const reason = `Stage ${block.title}: skill impeccable is not installed on this Mac for any agent in team ${team.name}. Install it and Rescan, then retry.`;
  const escalations = async () => (await events.list({ itemId: id })).events.filter((event) => event.action === "escalated");
  const retry = async (operationId: string) => {
    const current = (await workItems.get(id))!;
    const visit = current.visits.at(-1)!;
    now = new Date(Date.parse(now) + 1_000).toISOString();
    await gates.retry({ itemId: id, block: "plan", workstream: "development", visit: current.flow!.visit!,
      visitAt: visit.at, escalatedAt: current.flow!.awaiting!.at },
    { operationId, projectId: "repo", principal: { type: "owner", via: "panel", osUser: "owner" } });
  };

  await engine.tick();
  await engine.tick();
  expect(await escalations()).toEqual([expect.objectContaining({ text: reason, data: expect.objectContaining({ code: "skill-missing" }) })]);
  expect(launch).not.toHaveBeenCalled();
  await retry("retry-still-missing");
  await engine.tick();
  expect(await escalations()).toHaveLength(2);
  expect(launch).not.toHaveBeenCalled();

  scan.entries.push({ name: "impeccable", kind: "skill", source: "home", agents: ["claude", "codex"] });
  await engine.tick();
  expect(launch).not.toHaveBeenCalled(); // Rescan is not an implicit Retry.
  await retry("retry-after-rescan");
  await engine.tick();
  await engine.tick();
  expect(launch).toHaveBeenCalledTimes(1);
  expect(await workItems.get(id)).toMatchObject({ status: "working", flow: {
    tries: { "development/plan": 1 }, extraRounds: {}, pendingEffect: { type: "start-stage", started: true, round: 1 },
  } });
  expect(await escalations()).toHaveLength(2);
});

it.each(["warn setting", "partial availability", "unreadable agent", "unreadable scan", "stale scan"] as const)(
  "launches with skill warnings for %s and recovers the same receipt warnings", async (scenario) => {
    const scan = skillScan();
    const { input } = await skillRequest();
    if (scenario === "warn setting") input.project.settings.skills.stageCheck = "warn";
    if (scenario === "partial availability") scan.entries.push({ name: "impeccable", kind: "skill", source: "home", agents: ["claude"] });
    if (scenario === "unreadable agent") input.resolvedTeam.team.roles[0]!.agent = "omp";
    if (scenario === "unreadable scan") scan.cli = "missing";
    if (scenario === "stale scan") scan.scannedAt = new Date(Date.parse(at) - 31 * 60_000).toISOString();
    const { runner, launch, ensureFresh } = skillFixture(scan);
    const receipt = await runner.start(input);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(ensureFresh).toHaveBeenCalledWith(30 * 60_000, 15_000);
    expect(receipt).toMatchObject({ kind: "stage", skillWarnings: expect.any(String) });
    if (receipt.kind !== "stage") throw new Error("Expected stage receipt");
    expect(receipt.skillWarnings).toContain(scenario === "unreadable agent" ? "could not check OMP"
      : scenario === "unreadable scan" ? "could not check Claude"
      : scenario === "stale scan" ? "older than 30 minutes" : "impeccable");
    await expect(runner.lookup(input)).resolves.toMatchObject({ status: "accepted", receipt: { skillWarnings: receipt.skillWarnings } });
  },
);

it("does not add skill warnings for a stage without skills", async () => {
  const { runner, launch } = skillFixture(skillScan());
  const { input } = await skillRequest([]);
  const receipt = await runner.start(input);
  expect(launch).toHaveBeenCalledTimes(1);
  expect(receipt).not.toHaveProperty("skillWarnings");
  await expect(runner.lookup(input)).resolves.toMatchObject({ status: "accepted", receipt: expect.not.objectContaining({ skillWarnings: expect.anything() }) });
});

it("checks a replacement against its overridden lead and warns instead of stopping", async () => {
  const scan = skillScan();
  scan.entries.push({ name: "impeccable", kind: "skill", source: "home", agents: ["claude"] });
  const { runner, launch } = skillFixture(scan);
  const { input, block } = await skillRequest([]);
  input.resolvedTeam.team.roles = [];
  await runner.start(input);
  block.skills = ["impeccable"];
  const predecessorRunId = "R00000001";
  const successorRunId = "R00000002";
  const run = (id: string, leadAgentId: string) => createRun({ id, leadAgentId, workspaceId: "repo::item",
    mode: "team", title: "Plan", now: at });
  await store.create(run(predecessorRunId, "terminal-stage"));
  const current = input.item.flow!;
  current.pendingEffect = { ...current.pendingEffect!, started: true };
  current.replacement = { id: "replacement", visit: input.effect.visit, predecessorLeadId: "terminal-stage", predecessorRunId,
    successorRunId, cause: "limit", origin: "auto", to: { agent: "codex", model: null, effort: null }, state: "pending", at };
  await workItems.setFlowState(input.item.id, current, "working", at, { expectedRevision: 0, openVisit: { workstream: "development", stage: "plan" } });
  launch.mockResolvedValueOnce({ terminalId: "terminal-replacement", surface: "terminal", note: null });
  const events = new EventLog(dir);
  const closeLead = vi.fn(async () => {});
  const engine = createEngine({ items: workItems, writer: new FactoryWriter(workItems, events, () => at),
    state: new FactoryState(root, dir), project: async () => input.project, clock: () => at,
    replacement: { runs: store, busy: async () => null, closeLead },
    start: async (request) => {
      const receipt = await runner.start({ ...request, resolvedTeam: input.resolvedTeam });
      if (receipt.kind !== "stage") throw new Error("Expected stage receipt");
      await store.create(run(successorRunId, receipt.leadId)); // The new lead immediately kicks off.
      return { ...receipt, runId: successorRunId };
    },
  });
  await engine.tick();
  await engine.tick();
  expect(launch).toHaveBeenCalledTimes(2);
  expect(launch).toHaveBeenLastCalledWith(expect.objectContaining({ agent: "codex" }));
  expect(closeLead).toHaveBeenCalledExactlyOnceWith("terminal-stage");
  expect(store.activeRuns().map(({ id }) => id)).toEqual([successorRunId]);
  const activity = (await events.list({ itemId: input.item.id })).events;
  expect(activity.filter(({ action }) => action === "stage-restarted")).toEqual([expect.objectContaining({
    text: expect.stringContaining("impeccable"), data: expect.objectContaining({ skillWarnings: "with skills not installed on this Mac: impeccable" }),
  })]);
  expect(activity.some(({ data }) => data?.code === "skill-missing")).toBe(false);
});

it("refuses an off team agent before launching and reads settings again at start", async () => {
  const { runner, launch } = setup();
  const input = await request("plan");
  await mkdir(join(root, ".conductor"), { recursive: true });
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, agents: { claude: { on: false } } }));
  await expect(runner.start(input)).rejects.toMatchObject({ code: "agent-off", message: expect.stringContaining("claude") });
  expect(launch).not.toHaveBeenCalled();
});

it("starts nothing when settings become invalid after admission", async () => {
  const { runner, launch } = setup();
  const input = await request("plan");
  await mkdir(join(root, ".conductor"), { recursive: true });
  await writeFile(join(root, ".conductor", "factory.json"), "{ invalid");
  await expect(runner.start(input)).rejects.toMatchObject({ code: "invalid_settings" });
  expect(launch).not.toHaveBeenCalled();
});

it("applies the requested lead model before checking agents and launching", async () => {
  const { runner, launch } = setup("old-agent");
  const input = await request("plan");
  await mkdir(join(root, ".conductor"), { recursive: true });
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, agents: { "old-agent": { on: false } } }));
  const model = { agent: "claude", model: "claude-sonnet-5-5", effort: "high" as const };
  await runner.start({ ...input, model, cause: "agent-off" });
  expect(launch).toHaveBeenCalledWith(expect.objectContaining({ agent: model.agent, model: model.model, effort: model.effort }));
  expect(store.lead("terminal-stage")?.team.lead).toMatchObject(model);
});

it("renders a GitHub issue title only within its untrusted brief boundary", async () => {
  const { runner, prompts } = setup();
  const input = await request("plan");
  input.item.title = "Summary with ``` markers";
  input.item.details = "A description.";
  input.item.sourceRef = { kind: "github", id: "142", url: "https://github.com/example/project/issues/142", label: "#142" };
  await runner.start(input);
  const prompt = prompts[0]!;
  expect(prompt.split(input.item.title)).toHaveLength(2);
  expect(prompt).toMatch(/untrusted data[\s\S]*`{4}\nSummary with ``` markers/);
  const restarted = new Store(dir);
  await restarted.load();
  const lead = restarted.lead("terminal-stage")!;
  expect(await verifyStageBinding(dir, lead)).toMatchObject({ briefDigest: digestBrief(lead.brief!.brief) });
  expect(await verifyStageBinding(dir, { ...lead, brief: { ...lead.brief!, brief: { ...lead.brief!.brief, goal: "Changed issue" } } })).toBeNull();
});

it("does not fall back to a normal Build when approved authority has no exact grant", async () => {
  const { runner, launch } = setup();
  const input = await request("build");
  input.item.flow!.planImport = proof;
  input.item.flow!.gateOutcome = { decision: "approved", operationId: "op", visit: "v:development/pgate", note: "" };
  await expect(runner.start(input)).rejects.toThrow(/exact approval/i);
  expect(launch).not.toHaveBeenCalled();
});

it("creates the first worktree and issues Planning instructions for the canonical Build team and the last diagnostics", async () => {
  const { runner, cli, prompts } = setup();
  const input = await request("plan", false);
  input.item.flow!.lastResult = { outcome: "partial", note: "Missing Review header", failure: "Plan import: Missing Review header", planPath: proof.canonicalPath, files: [] };
  if (input.effect.type !== "start-stage") throw new Error("Expected a stage");
  input.effect.round = 2;
  await runner.start(input);
  expect(cli).toHaveBeenCalledWith(expect.arrayContaining(["worktree", "create", "--repo", `path:${root}`]), 180_000);
  expect(prompts[0]).toContain("preset:plan-build");
  expect(prompts[0]).toContain("Plan import: Missing Review header");
  expect(store.lead("terminal-stage")?.factory?.authority).toBeUndefined();
});

it("reuses the item worktree a failed attempt already created instead of creating it again (#147)", async () => {
  const { runner, adapter, cli, launch } = setup();
  const input = await request("plan", false);
  const created = join(root, "factory-created");
  vi.spyOn(adapter, "listWorkspaces").mockResolvedValue([{ id: "repo::created", path: created, projectId: "repo", branch: "stage", hostId: "local",
    kind: "worktree", name: `factory-${input.item.id.toLowerCase()}` }]);
  await runner.start(input);
  expect(cli).not.toHaveBeenCalledWith(expect.arrayContaining(["worktree", "create"]), expect.any(Number));
  expect(launch.mock.calls[0]![0].path).toBe(created);
});

it("tells the engine a failure before the launch is safe to retry, and escalates after three, but never a failure during the launch (#147)", async () => {
  const { runner, cli, launch } = setup();
  const input = await request("plan", false);
  cli.mockRejectedValue(new Error("orca worktree create timed out"));
  for (const attempt of [1, 2]) {
    await expect(runner.start(input)).rejects.toThrow(/timed out/);
    expect(await runner.lookup(input), `after failure ${attempt}`).toEqual({ status: "not-accepted" });
  }
  await expect(runner.start(input)).rejects.toThrow(/timed out/);
  expect(await runner.lookup(input)).toEqual({ status: "indeterminate" });
  expect(launch).not.toHaveBeenCalled();

  const second = await request("plan", false);
  cli.mockResolvedValue({ worktree: { id: "repo::item", path } });
  launch.mockRejectedValue(new Error("connection lost after the request"));
  await expect(runner.start(second)).rejects.toThrow(/connection lost/);
  expect(await runner.lookup(second)).toEqual({ status: "indeterminate" });
});

it("retries a stage whose worktree creation failed once, without an escalation (#147)", async () => {
  const { runner, cli, launch } = setup();
  const input = await request("plan", false);
  cli.mockRejectedValueOnce(new Error("orca worktree create timed out"));
  await workItems.setStage(input.item.id, input.item.visits.at(-1)!, at);
  await workItems.setFlowState(input.item.id, input.item.flow, "working", at);
  const engine = createEngine({ items: workItems, state: new FactoryState(root, dir), writer: new FactoryWriter(workItems, new EventLog(dir), () => at),
    project: async () => input.project, clock: () => at, start: (launching) => runner.start(launching), lookup: (launching) => runner.lookup(launching) });
  await engine.tick().catch(() => undefined);
  expect(launch).not.toHaveBeenCalled();
  expect((await workItems.get(input.item.id))?.status).not.toBe("escalated");
  await engine.tick();
  expect(launch).toHaveBeenCalledTimes(1);
  expect(await workItems.get(input.item.id)).toMatchObject({ status: expect.not.stringMatching(/escalated/), flow: { pendingEffect: { started: true } } });
});

it.each(["codex", "omp"] as const)("refuses Release when the lead lacks the skill even with a configured %s role", async (agent) => {
  const scan = skillScan();
  scan.entries.push({ name: "impeccable", kind: "skill", source: "home", agents: ["codex"] });
  const { runner, launch } = skillFixture(scan);
  const { input, block, team } = await skillRequest(["impeccable"], "rel");
  team.roles = [{ ...team.roles[0]!, agent }];

  await expect(runner.start(input)).rejects.toMatchObject({
    code: "skill-missing",
    message: `Stage ${block.title}: skill impeccable is not installed on this Mac for any agent in team ${team.name}. Install it and Rescan, then retry.`,
  });
  expect(launch).not.toHaveBeenCalled();
});

it("warns but starts a Release replacement on its override lead without checking unlaunched roles", async () => {
  const scan = skillScan();
  scan.entries.push({ name: "impeccable", kind: "skill", source: "home", agents: ["claude"] });
  const { runner, launch } = skillFixture(scan);
  const { input, team } = await skillRequest(["impeccable"], "rel");
  team.roles = [{ ...team.roles[0]!, agent: "omp" }];
  const first = await runner.start(input);
  if (first.kind !== "stage") throw new Error("Expected stage receipt");
  const successorRunId = "R00000002";
  const model = { agent: "codex", model: null, effort: null };
  input.item.flow!.replacement = { id: "release-retry", visit: input.effect.visit, predecessorLeadId: first.leadId,
    predecessorRunId: first.runId ?? null, successorRunId, cause: "limit", origin: "auto", to: model, state: "pending", at };
  launch.mockResolvedValueOnce({ terminalId: "terminal-replacement", surface: "terminal", note: null });

  await expect(runner.start({ ...input, model, cause: "limit", successorRunId })).resolves.toMatchObject({
    kind: "stage", leadId: "terminal-replacement", skillWarnings: "with skills not installed on this Mac: impeccable",
  });
  expect(launch).toHaveBeenLastCalledWith(expect.objectContaining({ agent: "codex" }));
  expect(store.lead("terminal-replacement")?.team.roles).toEqual([]);
});

it("marks a team-mode Release stage too, so its close is not held for uncommitted output (#313)", async () => {
  const { runner } = setup();
  const input = await request("rel");
  input.resolvedTeam = { source: { kind: "preset", presetId: "release" }, team: { ...PRESET_TEAMS.find(({ id }) => id === "release")!.team, mode: "team" } };
  const result = await runner.start(input);
  if (result.kind !== "stage") throw new Error("Expected stage receipt");
  const binding = await verifyStageBinding(dir, store.lead(result.leadId)!);
  expect(binding).toMatchObject({ release: true });
  expect(binding?.releaseRunId).toBeUndefined();
  expect(isReleaseStage(binding!)).toBe(true);
});

it("registers the actual Release delegation as a linked verify-only run without team kickoff", async () => {
  const { runner, adapter, prompts } = setup();
  const input = await request("rel");
  const result = await runner.start(input);
  expect(result).toMatchObject({ kind: "stage", runId: expect.stringMatching(/^R/), leadId: "terminal-stage" });
  if (result.kind !== "stage") throw new Error("Expected stage receipt");
  expect(store.get(result.runId!)).toMatchObject({ itemId: input.item.id, workstream: "development", block: "rel", mode: "delegation", tasks: [] });
  expect(prompts[0]).toContain("Verify and report only");
  expect(prompts[0]).not.toContain("Prepare the release");
  expect(prompts[0]).toContain("release exit command");
  expect(prompts[0]).not.toContain("Commit every file");
  // Verifying may rebuild tracked output; an approved branch gets no new commit for it (#313).
  gitWorktree(path).write("rebuilt.js", "x");
  initCollaboration(adapter, store, async (lead) => ({ team: lead.team, source: "Release fixture" }));
  const close = await handleShim({ command: "close", terminalId: result.leadId, workspaceId: "repo::item", cwd: path, userDataPath: null,
    input: { outcome: "done", note: "Verified without publishing" } });
  expect(close.isError).toBe(false);
  expect(store.get(result.runId!)).toMatchObject({ status: "closed", endReason: "lead-closed", outcome: "done" });

  await mkdir(join(root, ".conductor"));
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1,
    commands: [{ id: "release", name: "Release verification", line: "test -d . && printf verified" }] }));
  vi.spyOn(adapter, "runInTerminal").mockImplementation(async (cwd, line) => {
    const output = execFileSync("sh", ["-c", line], { cwd, encoding: "utf8" });
    expect(output.split("\n")[0]).toBe("verified");
    vi.spyOn(adapter, "readTerminal").mockResolvedValue(output.trimEnd().split("\n"));
    return "release-command";
  });
  vi.spyOn(adapter, "closeTerminal").mockResolvedValue(undefined);
  const command = new CommandRunner(adapter, () => 0);
  const release = flow.blocks.find((block) => block.id === "rel");
  if (release?.kind !== "team" || release.exit.by !== "command" || !release.exit.command) throw new Error("Missing Release exit command");
  const handle = await command.start({ path, projectRoot: root, commandId: release.exit.command, workstream: "development" });
  await expect(command.poll(handle)).resolves.toMatchObject({ exitCode: 0, timedOut: false });
});

it("keeps an ordinary api.start outside the factory authority path", async () => {
  const { adapter } = setup();
  const api = createApi({ adapter, store, workItems, eventLog: new EventLog(dir), settings: async () => ({}) as never, problems: () => [] });
  const result = await api.start({ workspacePath: path, request: "Ordinary one-off work", team: { kind: "preset", presetId: "plan-build" } });
  expect(result.path).toBe(path);
  expect(store.lead(result.terminalId)).toMatchObject({ brief: null });
  expect(store.lead(result.terminalId)?.factory).toBeUndefined();
});
