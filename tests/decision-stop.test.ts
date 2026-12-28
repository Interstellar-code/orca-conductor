import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished, vi } from "vitest";
import { createRun, upsertMember } from "../src/shared/collab";
import { decisionLabels, type AppliedReceipt } from "../src/shared/decision-log";
import { dataDir } from "../src/shared/paths";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import type { OrcaWorker } from "../src/worker/adapter";
import { CONDUCTOR_PANEL_CONTRIBUTION_ID } from "../src/worker/approval-grants";
import type { StopCleanupPort } from "../src/worker/board-owner";
import { EventLog } from "../src/worker/event-log";
import type { DecisionLogDeps } from "../src/worker/decision-log";
import activate, { deactivate } from "../src/worker/main";
import { Store, type MemberSession } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const projectId = "repo";
const workspaceId = "qa-ws";
const leadId = "lead";
const owned = "owned-member";
const reused = "reused-member";
const changesDuringProbe = "changes-during-probe";
const unproved = "unproved-member";
const runId = "R1234BEEF";
const input = { decisionId: "jev-stop", operationId: "owner-undo", expectedRevision: 1 };
const panel = { panel: { id: "sidebar-1", surface: "panel", contributionId: CONDUCTOR_PANEL_CONTRIBUTION_ID } };

it.each(["verified", "unavailable", "wrong-worktree"] as const)("cleans up only recorded endpoints through activated Undo (%s)", async mode => {
  const home = await mkdtemp(join(await realpath(tmpdir()), "jev-stop-"));
  onTestFinished(async () => {
    await deactivate();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    await rm(home, { force: true, recursive: true });
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-19T12:00:10.000Z"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  const root = join(home, ".orca-conductor");
  const checkout = join(home, "repo");
  await Promise.all([mkdir(root, { mode: 0o700 }), mkdir(checkout)]);
  const workerRoot = await realpath(fileURLToPath(new URL("../src", import.meta.url)));
  const namespace = dataDir(workerRoot, process.platform, home);
  const store = new Store(namespace);
  const items = new WorkItems(namespace, { stateRoot: root });
  const events = new EventLog(namespace, { stateRoot: root });
  const at = "2026-12-19T12:00:00.000Z";
  const item = await items.create({ title: "Exit decision", kind: "bug", source: "manual", projectId, projectPath: checkout }, at);
  const flows = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }]));
  const entered = step({ settings: defaultFactorySettings(), flows, itemId: item.id, projectId, at }, null,
    { type: "enter", receiptId: "seed", workstream: "development", block: "build", at });
  await items.setFlowState(item.id, entered.state!, "working", at,
    { expectedRevision: 0, openVisit: { workstream: "development", stage: "build" } });
  await store.setLead({ terminalId: leadId, projectId, projectName: "Repo", workspaceId, path: checkout,
    team: PRESET_TEAMS[0]!.team, source: { kind: "inline" }, mode: null, locked: "team", roles: [], brief: null,
    agentSessionId: "lead-session", launchId: "lead-launch", incarnationId: "lead-incarnation", createdAt: at, endedAt: null });
  let run: ReturnType<typeof createRun> = { ...createRun({ id: runId, leadAgentId: leadId, workspaceId,
    mode: "team", title: "Jev-started QA", now: at }),
    projectId, leadCreatedAt: at };
  const member = (id: string, proven: boolean): MemberSession => ({ terminalId: id, leadTerminalId: leadId, role: "build",
    agent: "codex", title: id, createdAt: at, incarnationId: `${id}-incarnation`, agentSessionId: `${id}-session`,
    ...(proven && { acceptedLaunch: true, launchedFor: { runId, runCreatedAt: at, leadCreatedAt: at, launchId: `${id}-launch` } }) });
  for (const id of [owned, reused, changesDuringProbe, unproved]) {
    run = upsertMember(run, { agentId: id, title: id, role: "build", task: "QA" }, at);
    await store.setMember(member(id, id !== unproved));
  }
  await store.create(run);
  const pending = new Map<string, AppliedReceipt>([[input.decisionId, { decisionId: input.decisionId, projectId, itemId: item.id,
    runId, taskId: null, check: null, resolutionGeneration: null, point: "exit", ...decisionLabels("exit", "pass"),
    question: "Can QA proceed?", answer: "pass", score: 0.9, note: null, outcome: "decided", effect: { kind: "exit",
      visitId: at, afterId: "next", revision: 1, startedRunId: runId,
      before: { workstream: "development", block: "build", stageRunId: "R11223344" } },
    revision: 1, commitSequence: 1, at, latencyMs: 42 }]]);
  const reopenAtPoint = vi.fn<NonNullable<DecisionLogDeps["reopenAtPoint"]>>(async (_effect, { visitAt, save }) => {
    const current = (await items.get(item.id))!;
    if (!save) throw new Error("Missing engine transition");
    await save(current.id, { ...current.flow!, pendingEffect: null, awaiting: {
      kind: "decision", code: "decision-sent-to-you", point: "exit", at: visitAt, reason: "Waiting for you",
    } }, "needs", visitAt);
    return { reopenedAt: visitAt };
  });
  const reassign = (id: string) => ({ ...member(id, true), incarnationId: "replacement-incarnation",
    launchedFor: { runId: "RCAFEBABE", leadCreatedAt: at, runCreatedAt: at, launchId: "new-launch" } });
  let activeStore: Store | undefined;
  const probes = vi.fn<StopCleanupPort["probe"]>(async target => {
    if (target.id === reused) return { reason: "Original terminal departure unconfirmed" };
    if (target.id === changesDuringProbe) await activeStore!.setMember(reassign(target.id));
    return "live";
  });
  const interrupt = vi.fn<StopCleanupPort["interrupt"]>(async () => "closed");
  const stopCleanup = { probe: probes, interrupt, fenceAttached: async () => "settled" as const };
  const handlers = new Map<string, (input: unknown, context: unknown) => Promise<unknown>>();
  const register = () => ({ dispose() {} });
  const host = { api: { major: 1, minor: 9 }, host: { has: () => true, call: vi.fn(async (verb: string) => {
    if (verb === "project.list") return { projects: [{ id: projectId, path: checkout, name: "Repo", kind: "folder", hostId: "local" }] };
    if (verb === "workspace.list") return { workspaces: [
      { id: workspaceId, projectId, path: mode === "wrong-worktree" ? home : checkout, kind: "worktree", hostId: "local" },
    ] };
    if (verb === "settings.get") return { settings: {} };
    return null;
  }) }, panels: { post() {}, handle(name: string, fn: (input: unknown, context: unknown) => Promise<unknown>) {
    handlers.set(name, fn); return register();
  } }, storage: { get: async () => null, set: async () => {} }, settings: { get: async () => null },
  hooks: { on: register }, events: { on: register }, commands: { register }, log() {} };
  const options = { scheduledIntake: false, stopCleanup: mode === "unavailable" ? null : stopCleanup, decisionPorts: { reopenAtPoint, receipts: {
    pending: async () => [...pending.values()], async complete(_project: string, id: string) { pending.delete(id); },
  } } };
  const boot = () => activate(host as unknown as OrcaWorker, options);
  const durable = async () => { const reader = new Store(namespace); await reader.load(); return reader; };
  const audit = async () => (await events.list({ scope: { projectId } })).events.filter(row => row.action === "jev-undone");
  const load = Store.prototype.load;
  const loading = vi.spyOn(Store.prototype, "load").mockImplementation(async function (this: Store) {
    activeStore = this;
    return load.call(this);
  });
  try {
    await boot();
  } finally {
    loading.mockRestore();
  }
  const result = await handlers.get("api.undoJevDecision")!(input, panel);
  expect(result).toMatchObject({ kind: "ok-with-cleanup-pending", workspaceId, failures: expect.any(Array) });
  expect((await durable()).get(runId)).toMatchObject({ status: "closed", endReason: "stopped",
    decisionStop: { decisionId: input.decisionId, operationId: input.operationId, reason: "jev-undone" } });
  expect(await items.get(item.id)).toMatchObject({ status: "needs", flow: { awaiting: { code: "decision-sent-to-you" } } });
  expect(await audit()).toHaveLength(1);
  if (mode !== "verified") {
    expect(probes).not.toHaveBeenCalled();
    expect(interrupt).not.toHaveBeenCalled();
    expect(host.host.call.mock.calls.map(([verb]) => verb)).not.toContain("terminal.close");
    return;
  }
  expect(result).toMatchObject({ failures: expect.arrayContaining([
    expect.stringContaining(reused), expect.stringContaining(changesDuringProbe), expect.stringContaining(unproved),
  ]) });
  expect(interrupt.mock.calls.map(([endpoint]) => endpoint.id).sort()).toEqual([leadId, owned].sort());
  expect(interrupt.mock.calls.find(([endpoint]) => endpoint.id === owned)).toMatchObject([
    { id: owned, launchId: `${owned}-launch`, incarnationId: `${owned}-incarnation`, createdAt: at },
    { runId, workspaceId, worktreePath: checkout, leadId },
  ]);
  expect(probes.mock.calls.map(([endpoint]) => endpoint.id)).toEqual(expect.arrayContaining([reused, changesDuringProbe]));
  expect(probes.mock.calls.map(([endpoint]) => endpoint.id)).not.toContain(unproved);
  expect((await durable()).member(changesDuringProbe)).toMatchObject(reassign(changesDuringProbe));
  probes.mockClear();
  await deactivate();
  const index = await durable();
  await index.setMember(reassign(reused));
  const reassigned = index.member(reused);
  vi.setSystemTime(new Date(Date.now() + 60_000));
  await boot();
  expect(await handlers.get("api.undoJevDecision")!(input, panel)).toMatchObject({
    kind: "ok-with-cleanup-pending", failures: expect.arrayContaining([expect.stringContaining(reused)]),
  });
  expect(interrupt.mock.calls.map(([endpoint]) => endpoint.id).sort()).toEqual([leadId, owned].sort());
  expect(probes.mock.calls.map(([endpoint]) => endpoint.id)).not.toContain(reused);
  expect((await durable()).member(reused)).toEqual(reassigned);
  expect(host.host.call.mock.calls.map(([verb]) => verb)).not.toContain("terminal.close");
  expect(await audit()).toHaveLength(1);
  expect(reopenAtPoint).toHaveBeenCalledOnce();
});
