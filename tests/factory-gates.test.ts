// The flow test for F9's gates: both preset graphs, real engine, gate service and GatePass, with a fake
// Orca host and a fake clock. It covers the gate decisions, timeout, Retry, pause and resume end to end.
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { step } from "../src/shared/engine";
import { createRun } from "../src/shared/collab";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { FlowSchema, type Flow } from "../src/shared/workstream-flow";
import { currentVisit, type WorkItem } from "../src/shared/work-items";
import { ApprovalService } from "../src/worker/approvals";
import { CommandResults } from "../src/worker/command-results";
import { CommandRunner, type CommandContext } from "../src/worker/commands";
import { createEngine, type EngineDeps, type EngineProject, type LaunchRequest } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { gatePass } from "../src/worker/gate-pass";
import { Store } from "../src/worker/store";
import { createGateService } from "../src/worker/gates";
import { WorkItems } from "../src/worker/work-items";

const initial = "2026-12-01T00:00:00.000Z";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const projectId = "repo";
const devFlow = FLOW_PRESETS.find(({ id }) => id === "development")!.flow;
const supportFlow = FLOW_PRESETS.find(({ id }) => id === "support")!.flow;
const point = { x: 0, y: 0 };
const commandReceipt = (line: string) => ({
  kind: "command" as const,
  handle: { terminalId: "cmd-terminal", line, token: "token", startedAt: 0, timeoutMinutes: 10 },
});

let root: string;
let namespace: string;
let items: WorkItems;
let state: FactoryState;
let log: EventLog;
let writer: FactoryWriter;
let now: string;
let project: EngineProject;
let starts: LaunchRequest[];

/** A restart reopens the same durable storage with fresh readers, as the worker does after a crash. */
function reopen() {
  items = new WorkItems(namespace, { stateRoot: root });
  log = new EventLog(namespace, { stateRoot: root });
  writer = new FactoryWriter(items, log, () => now);
  state = new FactoryState(root, namespace, { items, writer });
}

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-factory-gates-"));
  namespace = join(root, "conductor");
  now = initial;
  reopen();
  starts = [];
  const runFlow: Flow = FlowSchema.parse({ version: 1, name: "Run", color: "#123456", blocks: [
    { ...point, id: "start", kind: "start", title: "Start", sub: "" },
    { ...point, id: "verify", kind: "command", title: "Verify", mode: "run", command: "e2e", onFail: "stop" },
    { ...point, id: "end", kind: "end", title: "End", sub: "" },
  ], links: [
    { id: "e1", from: "start", to: "verify", on: "next" },
    { id: "e2", from: "verify", to: "end", on: "next" },
  ] });
  project = { root, settings: defaultFactorySettings(), flows: {
    development: { flow: devFlow }, support: { flow: supportFlow }, run: { flow: runFlow },
  } };
  await mkdir(join(root, ".conductor"));
  project.settings.commands = [
    { id: "unit", name: "Unit tests", line: "npm test", timeoutMinutes: 5, scope: null },
    { id: "e2e", name: "E2E", line: "npm run e2e", timeoutMinutes: 5, scope: null },
    { id: "release", name: "Verify release", line: "npm run typecheck", timeoutMinutes: 5, scope: null },
    { id: "links", name: "Link check", line: "npm run links", timeoutMinutes: 5, scope: null },
  ];
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: project.settings.commands }));
  await new CommandResults(namespace, () => Date.parse(now), root, undefined, { bootstrap: async () => true }).initialize();
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

function engine(overrides: Partial<EngineDeps> = {}) {
  const start: NonNullable<EngineDeps["start"]> = async (request) => {
    starts.push(request);
    return request.effect.type === "start-stage"
      ? { kind: "stage", leadId: `lead-${starts.length}`, workspacePath: root, runId: `R${String(starts.length).padStart(8, "0")}` }
      : commandReceipt(request.effect.type === "run-command" ? request.effect.line : "stage exit command");
  };
  const journal = new CommandResults(namespace, () => Date.parse(now), root, undefined, { bootstrap: async () => true });
  const runner = new CommandRunner({ runInTerminal: async () => "cmd-terminal", readTerminal: async () => [],
    terminalAlive: async () => true, closeTerminal: async () => {} }, () => Date.parse(now), journal);
  const commandAdmission: NonNullable<EngineDeps["commandAdmission"]> = async (request, lease, admission) => {
    if (request.effect.type === "start-stage" || admission.state === "reconcile") return null;
    const effect = request.effect;
    const commandId = effect.type === "run-command" ? effect.command : "release";
    const context: CommandContext = { projectId, commandId, invocationId: admission.invocationId,
      trigger: effect.type === "run-command" ? "block" : "exit", actor: "conductor", resultPolicy: "exit-only" };
    const claim = { kind: "engine" as const, itemId: request.item.id, effectId: effect.id, visit: effect.visit };
    await journal.prepareFlowDispatch(context, claim, root, lease, admission.state);
    const handle = await runner.startAdmittedFlow({ path: root, projectRoot: root, commandId, context }, {
      reserveTarget: target => journal.reserveTarget(context, target, lease),
      dispatch: () => journal.fenceFlowDispatch(context, claim, lease, admission.state === "waiting"
        ? { state: "waiting", persistFence: admission.persistFence } : { state: "fenced" }),
      authorized: () => true, accepted: handle => journal.acceptFlowReceipt(context, handle, lease),
    });
    starts.push(request);
    return { kind: "command", handle };
  };
  return createEngine({ items, state, writer, project: async () => project, clock: () => now, start, commandAdmission, ...overrides });
}

it("starts a named command once without an admission port and does not relaunch after restart", async () => {
  const item = await enter("run", "verify");
  await engine({ commandAdmission: undefined }).tick();
  const launched = (await items.routeSnapshot(item.id))!.launch!;
  expect(launched.admissionWait).toBeUndefined();
  expect(launched.receipt).toMatchObject({ kind: "command", handle: { line: "npm run e2e" } });
  expect(starts.map(({ item: started }) => started.id)).toEqual([item.id]);
  reopen();
  await engine({ commandAdmission: undefined }).tick();
  expect((await items.routeSnapshot(item.id))!.launch).toEqual(launched);
  expect(starts.map(({ item: started }) => started.id)).toEqual([item.id]);
});

function gates() {
  const approvals = new ApprovalService(namespace, { stateRoot: root, writer, clock: () => now,
    openVisit: async (repo, itemId, blockId) => {
      const item = await items.get(itemId);
      const visit = item && currentVisit(item);
      return item?.projectId === repo && visit?.stage === blockId ? visit.at : null;
    } });
  return { approvals, service: createGateService({ items, state, writer, approvals, project: async () => project, clock: () => now }) };
}

function owner(operationId: string) {
  return { operationId, projectId, principal: { type: "owner", via: "panel", osUser: "owner" } } as const;
}

/** Enter a real preset block directly: the preset's own graph and edges then drive every later transition. */
async function enter(workstream: string, block: string, at = initial): Promise<WorkItem> {
  const item = await items.create({ title: `${workstream}/${block}`, projectId, kind: "bug", source: "manual" }, at);
  const entered = step({ ...project, itemId: item.id, projectId, at }, null,
    { type: "enter", receiptId: `entry-${item.id}`, workstream, block, at });
  return items.setFlowState(item.id, entered.state, entered.status, at, { expectedRevision: 0, openVisit: { workstream, stage: block } });
}

function gateVisit(item: WorkItem) {
  const visit = currentVisit(item)!;
  return { itemId: item.id, workstream: visit.workstream, block: visit.stage, visit: item.flow!.visit!, visitAt: visit.at };
}

async function actions(itemId: string) {
  return (await log.list({ itemId, limit: 100 })).events.filter(({ action }) => action !== "approval-granted" && action !== "approval-used");
}

describe("the Development Release gate", () => {
  it("ships immediately for its approved team target while the Release stage is off, and emits shipped once", async () => {
    const item = await enter("development", "rgate");
    const driver = engine();
    await driver.tick();
    // Waiting at the gate: no owner event yet, and nothing shipped.
    expect(await items.get(item.id)).toMatchObject({ status: "needs", flow: { block: "rgate" } });
    expect((await actions(item.id)).some(({ action }) => action === "shipped")).toBe(false);

    const { service } = gates();
    const approved = await service.approve(gateVisit(item), owner("release-approved"));
    expect(approved).toMatchObject({ status: "shipped", flow: { terminal: "shipped" } });
    // F8 alone ships, on the approved edge, and only once.
    const rows = await actions(item.id);
    expect(rows.filter(({ action }) => action === "shipped")).toHaveLength(1);
    expect(rows.filter(({ action }) => action === "gate-approved")).toHaveLength(1);
    // No team stage was started for the approved target.
    expect(starts.filter(({ effect }) => effect.type === "start-stage" && effect.block === "rel")).toEqual([]);
  });

  it("runs the Release team when the switch is on, and ships only after that team's own exit command passes", { timeout: 20_000 }, async () => {
    project.settings.gates.runReleaseStage = true;
    const item = await enter("development", "rgate");
    const driver = engine();
    await driver.tick();
    const { service } = gates();
    const approved = await service.approve(gateVisit(item), owner("release-run"));
    expect(approved).toMatchObject({ status: "working", flow: { block: "rel" } });
    // Approval alone never ships: the team target is a durable pending start.
    expect((await actions(item.id)).some(({ action }) => action === "shipped")).toBe(false);
    expect(approved.flow?.pendingEffect).toMatchObject({ type: "start-stage", block: "rel" });

    await driver.tick();
    expect(starts.find(({ effect }) => effect.type === "start-stage" && effect.block === "rel")).toBeDefined();
    const stage = (await items.get(item.id))!.flow!.pendingEffect!;
    expect(stage.type).toBe("start-stage");
    const launched = (await items.routeSnapshot(item.id))!.launch!.receipt;
    if (!launched || launched.kind !== "stage") throw new Error("Expected a stage launch receipt.");
    await driver.handle(item.id, { type: "stage-closed", effectId: stage.id, visit: stage.visit, runId: launched.runId ?? "",
      outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Released", at: now });
    await driver.tick();
    const exit = (await items.get(item.id))!.flow!.pendingEffect!;
    expect(exit).toMatchObject({ type: "evaluate-exit", how: "command", started: true });
    await driver.handle(item.id, { type: "exit-command-result", effectId: exit.id, visit: exit.visit, command: "release",
      exitCode: 0, durationMs: 10, timedOut: false });
    expect(await items.get(item.id)).toMatchObject({ status: "shipped", flow: { terminal: "shipped" } });
    expect((await actions(item.id)).filter(({ action }) => action === "shipped")).toHaveLength(1);
  });
});

describe("Support's End and a custom Release edge", () => {
  it("follows Support's approved End traversal and ships once, with project and item scope on every row", async () => {
    const item = await enter("support", "rgate");
    const driver = engine();
    await driver.tick();
    const { service } = gates();
    await service.approve(gateVisit(item), owner("support-release"));
    expect(await items.get(item.id)).toMatchObject({ status: "shipped", flow: { terminal: "shipped" } });
    const rows = await actions(item.id);
    expect(rows.filter(({ action }) => action === "shipped")).toHaveLength(1);
    // Every item-scoped row names its project and item; none is project-only.
    for (const row of rows) {
      expect(row.projectId).toBe(projectId);
      expect(row.itemId).toBe(item.id);
    }
  });

  it("follows a custom Release approved edge to a command even with the switch false, without shipping", { timeout: 20_000 }, async () => {
    const custom: Flow = FlowSchema.parse({ ...supportFlow, links: supportFlow.links.map((link) =>
      link.id === "e10" ? { ...link, to: "xcheck" } : link) });
    project.flows = { ...project.flows, support: { flow: custom } };
    const item = await enter("support", "rgate");
    const driver = engine();
    await driver.tick();
    const { service } = gates();
    const approved = await service.approve(gateVisit(item), owner("custom-release"));
    expect(approved).toMatchObject({ status: "working", flow: { block: "xcheck", awaiting: { code: "command" } } });
    expect((await actions(item.id)).some(({ action }) => action === "shipped")).toBe(false);
    await driver.tick();
    expect(starts.find(({ effect }) => effect.type === "run-command" && effect.command === "e2e")).toBeDefined();
    expect((await actions(item.id)).some(({ action }) => action === "shipped")).toBe(false);
  });
});

describe("gate timeout", () => {
  it("keeps a stuck owner hold quiet past timeout and worker restart, but times out other decisions", async () => {
    const held = await enter("development", "build");
    const other = await enter("support", "fix");
    const setDecision = async (item: WorkItem, point: string) => items.setFlowState(item.id, {
      ...item.flow!, pendingEffect: null,
      awaiting: { kind: "decision", code: "decision-held", point, reason: "Waiting for you", at: initial,
        continuation: { kind: "same-stage", target: { workstream: item.flow!.workstream!, block: item.flow!.block! } } },
    }, "waiting", initial);
    const saved = await setDecision(held, "stuck");
    await setDecision(other, "route");
    now = new Date(Date.parse(initial) + 10 * DAY).toISOString();
    await gatePass({ items, writer, project: async () => project, clock: () => now, state });
    reopen();
    await gatePass({ items, writer, project: async () => project, clock: () => now, state });
    expect(await items.get(held.id)).toEqual(saved);
    expect((await actions(held.id)).filter(({ action }) => action === "escalated")).toEqual([]);
    expect(await items.get(other.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "stage-time" } } });
  });

  it.each([
    ["before floor", 1, 3, 4, 0],
    ["crossing floor", 2, 6, 4, 2],
    ["after floor", 5, 7, 4, 2],
    ["contains floor", 1, 8, 4, 4],
  ] as const)("excludes persisted role wait %s without resetting the quiet floor", async (_label, start, end, floor, excluded) => {
    project.settings.gates.escalateAfterHours = 1;
    const item = await enter("support", "fix");
    await engine().tick();
    const active = (await items.get(item.id))!;
    const runId = currentVisit(active)!.runId!;
    let runs = new Store(namespace);
    await runs.load();
    const base = Date.parse(initial);
    await runs.create({ ...createRun({ id: runId, mode: "team", workspaceId: "w", leadAgentId: "lead", title: "Stage", now: initial,
      factoryLink: { itemId: item.id, projectId, workstream: "support", block: "fix", reworkRound: 1 } }),
      startChecks: { tester: { state: "pass", tries: 1, at: new Date(base + start * HOUR).toISOString(), detail: "wait", boardSeq: 0,
        token: JSON.stringify({ admission: { invocationId: "op", commandId: "unit", until: base + end * HOUR } }) } } });
    await items.setFlowState(item.id, { ...active.flow!, clockFrom: new Date(base + floor * HOUR).toISOString() }, active.status, initial);
    runs = new Store(namespace);
    await runs.load();
    const deps = { items, writer, project: async () => project, clock: () => now, state, runs };
    now = new Date(base + (floor + excluded + 1) * HOUR).toISOString();
    await gatePass(deps);
    expect((await items.get(item.id))!.status).not.toBe("escalated");
    now = new Date(Date.parse(now) + 1).toISOString();
    await gatePass(deps);
    expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "stage-time" } } });
  });

  it("does not escalate a stage when its referenced run is unavailable", async () => {
    const item = await enter("support", "fix");
    await engine().tick();
    const runs = new Store(namespace);
    await runs.load();
    now = new Date(Date.parse(initial) + 10 * DAY).toISOString();
    await expect(gatePass({ items, writer, project: async () => project, clock: () => now, state, runs })).rejects.toThrow("Stage run is unavailable");
    expect((await items.get(item.id))!.status).toBe("working");
  });

  it("times an owner gate after a fenced role wait, but not an open wait", async () => {
    const item = await enter("development", "pgate");
    const runId = "R00000001";
    const flow = item.flow!;
    await items.setFlowState(item.id, { ...flow, awaiting: { ...flow.awaiting!, runId } }, item.status, initial);
    let runs = new Store(namespace);
    await runs.load();
    await runs.create({ ...createRun({ id: runId, mode: "team", workspaceId: "w", leadAgentId: "lead", title: "Stage", now: initial,
      factoryLink: { itemId: item.id, projectId, workstream: "development", block: "pgate", reworkRound: 1 } }),
      startChecks: { tester: { state: "running", tries: 1, at: initial, detail: "wait", boardSeq: 0,
        token: JSON.stringify({ admission: { invocationId: "op", commandId: "unit" } }) } } });
    const deps = () => ({ items, writer, project: async () => project, clock: () => now, state, runs });
    now = new Date(Date.parse(initial) + 10 * DAY).toISOString();
    await gatePass(deps());
    expect((await items.get(item.id))!.status).toBe("needs");
    await runs.mutate(runId, run => ({ ...run, startChecks: { ...run.startChecks, tester: { ...run.startChecks!.tester!,
      token: JSON.stringify({ admission: { invocationId: "op", commandId: "unit", until: Date.parse(initial) + HOUR } }) } } }));
    runs = new Store(namespace);
    await runs.load();
    await gatePass(deps());
    expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "gate-timeout" } } });
  });

  it("does not reset a stage deadline for a failed manual command on the same item and run", async () => {
    const item = await enter("support", "fix");
    await engine().tick();
    const runId = currentVisit((await items.get(item.id))!)!.runId!;
    expect(runId).toBeTruthy();
    await log.append({ kind: "command", action: "finished", actor: "user", projectId, itemId: item.id, runId,
      text: "Manual command failed", data: { trigger: "manual", from: "runs", commandId: "unit",
        invocationId: "manual-deadline", outcome: "failed", exitCode: 1, durationMs: 1 } }, initial);
    now = new Date(Date.parse(initial) + 10 * DAY).toISOString();
    reopen();
    await gatePass({ items, writer, project: async () => project, clock: () => now, state });
    expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "stage-time" } } });
    expect((await actions(item.id)).filter(({ action }) => action === "escalated")).toHaveLength(1);
  });

  it("escalates a Development Plan gate after ten days and never approves it, once", async () => {
    const item = await enter("development", "pgate");
    const deps = { items, writer, project: async () => project, clock: () => now, state };
    now = new Date(Date.parse(initial) + 10 * DAY).toISOString();
    await gatePass(deps);
    const escalated = await items.get(item.id);
    expect(escalated).toMatchObject({ status: "escalated", flow: { block: "pgate",
      awaiting: { kind: "escalation", code: "gate-timeout" } } });
    const rows = await actions(item.id);
    expect(rows.filter(({ action }) => action === "escalated")).toEqual([
      expect.objectContaining({ projectId, itemId: item.id, data: expect.objectContaining({ code: "gate-timeout" }) }),
    ]);
    expect(rows.some(({ action }) => action === "gate-approved")).toBe(false);
    // A second pass is idempotent: one escalation, still unapproved.
    await gatePass(deps);
    expect((await actions(item.id)).filter(({ action }) => action === "escalated")).toHaveLength(1);
    expect((await actions(item.id)).some(({ action }) => action === "gate-approved")).toBe(false);
  });

  it("still waits at the Release gate with Plan approval switched off", async () => {
    project.settings.gates.planApproval = false;
    const plan = await enter("development", "pgate");
    const release = await enter("development", "rgate");
    const driver = engine();
    await driver.tick();
    await driver.tick();
    // The Plan gate was skipped by the setting, with its own event and no grant.
    expect(await items.get(plan.id)).toMatchObject({ status: "working", flow: { gateOutcome: { decision: "skipped" } } });
    expect((await actions(plan.id)).filter(({ action }) => action === "gate-skipped")).toHaveLength(1);
    expect((await actions(plan.id)).some(({ action }) => action === "gate-approved")).toBe(false);
    // The Release gate is not covered by the setting and still waits.
    expect(await items.get(release.id)).toMatchObject({ status: "needs", flow: { block: "rgate", awaiting: { code: "gate-waiting" } } });
    const { approvals } = gates();
    expect(await approvals.readApprovalRecords()).toEqual([]);
  });
});

describe("Retry of a stopped command across Pause, restart and Resume", () => {
  it("authenticates Retry while paused, relaunches the same command exactly once after Resume, and escalates a new stop afresh", { timeout: 20_000 }, async () => {
    const item = await enter("run", "verify");
    const driver = engine();
    await driver.tick();
    expect(starts.filter(({ effect }) => effect.type === "run-command")).toHaveLength(1);

    // Stop the command, then pause: the Retry is authenticated during the pause.
    const journal = new CommandResults(namespace, () => Date.parse(now), root, undefined, { bootstrap: async () => true });
    const handle = (await items.routeSnapshot(item.id))!.launch!.receipt!;
    if (handle.kind !== "command" || !handle.handle.context) throw new Error("Missing command receipt");
    await journal.finish(handle.handle.context, { exitCode: 1, timedOut: false, durationMs: 10 }, "failed");
    await journal.cleanup(handle.handle, true);
    await state.setPaused(projectId, true, now);
    const first = (await items.get(item.id))!.flow!.pendingEffect!;
    const stopped = await driver.handle(item.id, { type: "command-result", effectId: first.id, visit: first.visit,
      exitCode: 1, durationMs: 10, timedOut: false });
    expect(stopped).toMatchObject({ status: "escalated", flow: { awaiting: { code: "command-stopped" } } });
    const visit = currentVisit(stopped!)!;
    const { service } = gates();
    const held = await service.retry({ itemId: item.id, workstream: visit.workstream, block: visit.stage, visit: stopped!.flow!.visit!,
      visitAt: visit.at, escalatedAt: stopped!.flow!.awaiting!.at }, owner("retry-command"));
    expect(held).toMatchObject({ status: "open", flow: { held: { reason: "paused" }, retry: { authorizationId: "retry-command" } } });
    expect(starts).toHaveLength(1);

    // Restart the worker: nothing launches while paused, and Resume then launches the same command once.
    reopen();
    const restarted = engine();
    await restarted.tick();
    expect(starts).toHaveLength(1);
    now = new Date(Date.parse(initial) + 2 * HOUR).toISOString();
    await restarted.resume(projectId, (await state.prepareResumeId(projectId, "resume-after-retry"))!);
    await restarted.tick();
    expect(starts).toHaveLength(2);
    const relaunched = starts[1]!.effect;
    expect(relaunched).toMatchObject({ type: "run-command", command: "e2e" });
    expect(starts[1]!.effect.visit).not.toBe(first.visit);
    // Exactly one relaunch, even after another tick.
    await restarted.tick();
    expect(starts).toHaveLength(2);

    // The command stops again: a fresh escalation, and the consumed authorization is refused.
    const second = (await items.get(item.id))!.flow!.pendingEffect!;
    const stoppedAgain = await restarted.handle(item.id, { type: "command-result", effectId: second.id, visit: second.visit,
      exitCode: 1, durationMs: 10, timedOut: false });
    expect(stoppedAgain).toMatchObject({ status: "escalated", flow: {
      appliedRetryAuthorizationIds: ["retry-command"], awaiting: { code: "command-stopped" } } });
    await expect(service.retry({ itemId: item.id, workstream: visit.workstream, block: visit.stage, visit: stopped!.flow!.visit!,
      visitAt: visit.at, escalatedAt: stopped!.flow!.awaiting!.at }, owner("retry-command")))
      .rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
    expect((await actions(item.id)).filter(({ action }) => action === "retried")).toHaveLength(1);
  });
});

describe("project pause and resume events", () => {
  it("writes exactly one project-only event per actual change, idempotently", async () => {
    const pause = async () => { await state.setPaused(projectId, true, now); await state.recoverAudit(); };
    let resumeId: string;
    const resume = async () => {
      resumeId ??= (await state.prepareResumeId(projectId, "resume-1"))!;
      await state.beginResume(projectId, resumeId, now);
      await state.finishResume(projectId, resumeId, now);
      await state.recoverAudit();
    };
    await pause();
    await pause();
    await resume();
    await resume();
    const projectRows = (await log.list({ limit: 50 })).events.filter(({ action }) => action === "paused" || action === "resumed");
    expect(projectRows.map(({ action }) => action).sort()).toEqual(["paused", "resumed"]);
    expect(projectRows.find(({ action }) => action === "paused")).toMatchObject({ projectId, itemId: null, kind: "conductor", actor: "socket" });
    expect(projectRows.find(({ action }) => action === "resumed")).toMatchObject({ projectId, itemId: null, kind: "you", actor: "user" });
  });

  it("writes the same single project-only event for an empty project", async () => {
    await state.setPaused(projectId, true, now);
    await state.recoverAudit();
    await state.recoverAudit();
    const rows = (await log.list({ limit: 50 })).events.filter(({ action }) => action === "paused");
    expect(rows).toEqual([expect.objectContaining({ projectId, itemId: null, data: expect.objectContaining({ heldCount: 0 }) })]);
  });
});
