import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FlowSchema } from "../src/shared/workstream-flow";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { CONDUCTOR_PANEL_CONTRIBUTION_ID, OWNER_ACTION_NAMES, createOwnerRegistry, type OwnerApi } from "../src/worker/approval-grants";
import { ApprovalService } from "../src/worker/approvals";
import { handleOwnerAction, type ClientDeps } from "../src/worker/client";
import { createEngine, type EngineDeps } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { registerGatePass } from "../src/worker/main";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const started = "2026-12-01T00:00:00.000Z";
const resumed = "2026-12-01T05:00:00.000Z";
const projectId = "project-a";
const project = { projectId };
const settings = defaultFactorySettings();
const pos = { x: 0, y: 0 };
const graph = FlowSchema.parse({ version: 1, name: "Delivery", color: "#123456", blocks: [
  { ...pos, id: "start", kind: "start", title: "Start", sub: "" },
  { ...pos, id: "review", kind: "gate", title: "Review", purpose: "review", who: "owner" },
  { ...pos, id: "command", kind: "command", title: "Verify", mode: "run", oneOff: "printf done" },
  { ...pos, id: "team", kind: "team", title: "Work", team: "builder", skills: [], exit: { by: "checks" } },
  { ...pos, id: "end", kind: "end", title: "End", sub: "" },
], links: [
  { id: "first", from: "start", to: "review", on: "next" },
  { id: "approve", from: "review", to: "command", on: "approved" },
  { id: "change", from: "review", to: "team", on: "changes" },
  { id: "verified", from: "command", to: "end", on: "next" },
  { id: "worked", from: "team", to: "end", on: "next" },
] });
let root: string;
let namespace: string;
let checkout: string;
let items: WorkItems;
let state: FactoryState;
let events: EventLog;
let writer: FactoryWriter;
let now: string;

function restart() {
  items = new WorkItems(namespace, { stateRoot: root });
  events = new EventLog(namespace, { stateRoot: root });
  writer = new FactoryWriter(items, events, () => now);
  state = new FactoryState(root, namespace, { items, writer });
}

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-factory-api-"));
  namespace = join(root, "conductor");
  checkout = join(root, "project");
  const flows = join(checkout, ".conductor/workstreams");
  await mkdir(flows, { recursive: true });
  await writeFile(join(flows, "delivery.flow.json"), JSON.stringify(graph));
  now = started;
  restart();
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

function api(running = false) {
  const adapter = { orca: { host: { call: async () => ({ projects: [{ id: projectId, hostId: "local", path: checkout }] }) } },
    listWorkspaces: async () => [], focusedWorkspace: async () => null } as unknown as OrcaAdapter;
  return createApi({ adapter, store: new Store(namespace), factoryState: state, workItems: items, eventLog: events, factoryWriter: writer,
    settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [], intakeSweepRunning: (id) => id === projectId && running });
}

function engine(project: EngineDeps["project"] = async () => null, start?: EngineDeps["start"]) {
  const deps = { items, writer, state, project, clock: () => now, start };
  const driver = createEngine(deps);
  registerGatePass(driver, deps, async () => { await deps.state.recoverAudit(); });
  return driver;
}

async function activity() {
  return (await events.list({})).events.filter(({ action }) => action === "paused" || action === "resumed");
}

it("records the trusted pause entry point through audit recovery", async () => {
  vi.spyOn(writer, "recordOnce").mockRejectedValueOnce(new Error("interrupted"));
  expect(await api().pause(project, "panel")).toMatchObject({ ok: false, error: { code: "event_failed" } });
  restart();
  await state.recoverAudit();
  expect(await activity()).toMatchObject([{ kind: "you", actor: "user", action: "paused", text: "Factory paused", data: { source: "panel" } }]);
});

it("identifies an unverified socket pause without attributing it to the owner", async () => {
  expect(await api().pause(project)).toMatchObject({ ok: true, paused: true });
  expect(await activity()).toMatchObject([
    { kind: "conductor", actor: "socket", action: "paused", text: "Factory paused by an unverified socket request", data: { source: "socket" } },
  ]);
});

it("audits opt-in CLI pause as an owner action only after the panel challenge is redeemed", async () => {
  const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
  const factory = api();
  const registry = createOwnerRegistry({
    approvals: new ApprovalService(namespace, { stateRoot: root, writer, clock: () => now, openVisit: async () => null }),
    store: new Store(namespace),
    workspace: async () => ({ ok: true, projectId, root: checkout }),
    resolveTeam: async () => null, notify: async () => false, changed: () => undefined,
    actions: { pauseAsOwner: { execute: async (_, { projectId, principal }) => ({ ...await factory.pause({ projectId }, principal.via) }) } },
  });
  registry.registerPanels({ handle(name, handler) { handlers.set(name, handler); return { dispose() {} }; } });
  try {
    const client = { client: true, cwd: checkout, terminalId: null, workspaceId: null, userDataPath: null };
    expect(await handleOwnerAction({
      ...client, command: "owner-action-request", input: { verb: "factory-pause", args: ["pause", "--owner", "--project", projectId] },
    }, registry)).toMatchObject({ isError: false, data: { action: "pauseAsOwner", target: projectId } });
    expect(await factory.factoryStatus(project)).toMatchObject({ ok: true, paused: false });
    expect(await activity()).toEqual([]);
    const [{ requestId, code }] = await handlers.get("api.pendingGrants")!({}, {
      panel: { surface: "panel", contributionId: CONDUCTOR_PANEL_CONTRIBUTION_ID },
    }) as [{ requestId: string; code: string }];
    expect(await handleOwnerAction({ ...client, command: "owner-action-redeem", input: { requestId, code } }, registry))
      .toMatchObject({ isError: false, data: { paused: true } });
    expect(await activity()).toMatchObject([
      { kind: "you", actor: "user", action: "paused", text: "Factory paused from the CLI", data: { source: "cli" } },
    ]);
  } finally {
    registry.dispose();
  }
});

it("reports corrupt pause state as a typed failure rather than an owner Pause", async () => {
  await writeFile(join(root, "factory-state.json"), "{broken");
  expect(await api().factoryStatus(project)).toEqual({ ok: false, error: { code: "state_unreadable",
    path: join(root, "factory-state.json"), message: expect.any(String) } });
  expect(await api().pause(project)).toMatchObject({ ok: false, error: { code: "state_unreadable" } });
  expect(await activity()).toEqual([]);
});

it("reports a running sweep from live state and rejects an all-project Pause", async () => {
  expect(await api(true).factoryStatus({ workspacePath: checkout })).toMatchObject({ ok: true, projectId, paused: false,
    pausedSince: null, heldCount: 0, sweep: { state: "running", pausedReason: "busy" } });
  expect(await api().pause({ ...project, ...{ allProjects: true } })).toMatchObject({ ok: false, error: { code: "invalid_selector" } });
  expect(await activity()).toEqual([]);
});

it("replays a Pause committed before append once with the persisted timestamp, including an empty project", async () => {
  vi.spyOn(writer, "recordOnce").mockRejectedValueOnce(new Error("interrupted before append"));
  expect(await api().pause(project)).toMatchObject({ ok: false, error: { code: "event_failed" } });
  const saved = await state.isPaused(projectId);
  expect(saved).toMatchObject({ paused: true, since: expect.any(String) });
  expect(await activity()).toEqual([]);
  restart();
  expect(await state.recoverAudit()).toEqual({ ok: true });
  expect(await state.recoverAudit()).toEqual({ ok: true });
  expect(await api().pause(project)).toMatchObject({ ok: true, changed: false, paused: true, pausedSince: saved.since, heldCount: 0 });
  expect(await activity()).toMatchObject([{ kind: "conductor", actor: "socket", action: "paused", at: saved.since,
    projectId, itemId: null, data: { heldCount: 0, source: "socket" } }]);
});

it("replays Resume after clearance and deduplicates an append that succeeded before its acknowledgment", async () => {
  expect(await api().pause(project)).toMatchObject({ ok: true, changed: true });
  const record = writer.recordOnce.bind(writer);
  vi.spyOn(writer, "recordOnce").mockRejectedValueOnce(new Error("crash before Resume audit append"));
  now = resumed;
  const resumeId = (await state.prepareResumeId(projectId, "resume-operation"))!;
  await expect(engine().resume(projectId, resumeId)).rejects.toThrow("crash before Resume audit append");
  expect(await state.isPaused(projectId)).toMatchObject({ paused: false, resume: null });
  expect((await activity()).map(({ action }) => action)).toEqual(["paused"]);
  vi.spyOn(writer, "recordOnce").mockImplementationOnce(async (...args) => {
    await record(...args);
    throw new Error("crash before Resume audit acknowledgment");
  });
  await expect(state.recoverAudit()).rejects.toThrow("crash before Resume audit acknowledgment");
  restart();
  await state.recoverAudit();
  await state.recoverAudit();
  expect(await engine().resume(projectId, resumeId)).toMatchObject({ ok: true, changed: false });
  const rows = await activity();
  expect(rows).toHaveLength(2);
  expect(rows.filter(({ action }) => action === "resumed")).toMatchObject([{ projectId, itemId: null, kind: "you", actor: "user",
    at: resumed, data: { heldCount: 0 } }]);
});

it("projects exact gate and held state without exposing internal flow state or owner APIs", async () => {
  const neverOwner: Extract<keyof ClientDeps, keyof OwnerApi> extends never ? true : never = true;
  expect(neverOwner).toBe(true);
  const client = api();
  for (const action of OWNER_ACTION_NAMES) expect(client).not.toHaveProperty(action);
  const item = await items.create({ title: "Review", projectId, kind: "bug", source: "manual" }, started);
  const context = { itemId: item.id, projectId, at: started, settings, flows: { delivery: { flow: graph } } };
  const entered = step(context, null, { type: "enter", receiptId: "entry", block: "review", workstream: "delivery", at: started });
  await items.setFlowState(item.id, entered.state, entered.status, started,
    { expectedRevision: 0, openVisit: { workstream: "delivery", stage: "review" } });
  expect((await client.item({ id: item.id }))?.flow).toEqual({
    gate: { workstream: "delivery", block: "review", title: "Review", purpose: "review", visit: entered.state!.visit,
      visitAt: started, state: "waiting", canSendBack: true, note: null, operationId: null },
    escalation: null, held: null, rework: { limit: settings.gates.reworkLimit, extra: 0, used: 1, nextRound: 2, pastLimit: false },
  });
  const held = step({ ...context, paused: true }, entered.state, { type: "gate-resolved", authority: "worker", visit: entered.state!.visit!,
    operationId: "accepted", decision: "approved", note: "Reviewed" });
  await items.setFlowState(item.id, held.state, held.status, started);
  expect(await client.items(project)).toMatchObject([{ status: "open", flow: { gate: { state: "approved", canSendBack: false },
    held: { next: { workstream: "delivery", block: "command" }, since: started } } }]);
  expect(await client.pause(project)).toMatchObject({ ok: true, heldCount: 1 });
  expect(await activity()).toMatchObject([{ projectId, itemId: null, data: { heldCount: 1 } }]);
});

it("recovers interrupted clock stamping without losing an occupied handoff or launching younger work first", async () => {
  const blockedFlow = { ...graph, links: graph.links.map((link) => link.id === "approve" ? { ...link, to: "hub/team" } : link) };
  const flows = { delivery: { flow: graph }, blocked: { flow: blockedFlow }, younger: { flow: graph }, hub: { flow: graph } };
  async function seed(workstream: string, block: string, at: string) {
    const item = await items.create({ title: workstream, projectId, kind: "bug", source: "manual" }, at);
    const context = { itemId: item.id, projectId, settings, flows, at };
    const result = step(context, null, { type: "enter", receiptId: `entry-${item.id}`, workstream, block, at });
    const parked = block === "review" ? step({ ...context, paused: true }, result.state, { type: "gate-resolved", authority: "worker",
      visit: result.state!.visit!, operationId: `held-${item.id}`, decision: "approved", note: "Approved" }) : result;
    return items.setFlowState(item.id, parked.state, parked.status, at, { expectedRevision: 0, openVisit: { workstream, stage: block } });
  }
  await state.setPaused(projectId, true, started);
  const dest = await seed("hub", "team", started);
  await items.setFlowState(dest.id, { ...dest.flow!, pendingEffect: null }, "working", started);
  const first = await seed("delivery", "review", "2026-12-01T00:01:00.000Z");
  const blocked = await seed("blocked", "review", "2026-12-01T00:02:00.000Z");
  const last = await seed("younger", "review", "2026-12-01T00:03:00.000Z");
  const selected = async () => ({ root: checkout, settings, flows });
  const admitted: string[] = [];
  const start: NonNullable<EngineDeps["start"]> = async ({ item }) => {
    admitted.push(item.id);
    return { kind: "command", handle: { startedAt: 0, terminalId: item.id, token: "token", line: "printf done", timeoutMinutes: 10 } };
  };
  const save = items.withFlowLock.bind(items);
  const interrupted = vi.spyOn(items, "withFlowLock").mockImplementation((apply) => save((write, lease) =>
    apply(async (...args) => { await write(...args); throw new Error("crash after a clock stamp"); }, lease)));
  now = resumed;
  await expect(engine(selected, start).resume(projectId, (await state.prepareResumeId(projectId, "resume-occupied"))!)).rejects.toThrow("crash after a clock stamp");
  interrupted.mockRestore();
  expect(await state.isPaused(projectId)).toMatchObject({ paused: true });
  expect(admitted).toEqual([]);
  restart();
  const recovered = engine(selected, start);
  await recovered.tick();
  expect(admitted).toEqual([]);
  for (const item of [first, blocked, last, dest]) expect((await items.get(item.id))?.flow?.clockFrom).toBe(resumed);
  await recovered.tick();
  expect(admitted).toEqual([first.id, last.id]);
  expect(await items.get(blocked.id)).toMatchObject({ flow: { pendingHandoff: { target: { workstream: "hub", block: "team" } } } });
  expect((await activity()).filter(({ action }) => action === "resumed")).toMatchObject([{ projectId, itemId: null, at: resumed, data: { heldCount: 3 } }]);
});

it("fences a new command during persisted Resume and admits it once across overlapping ticks", async () => {
  function latch() {
    let release!: () => void;
    const wait = new Promise<void>((ready) => { release = ready; });
    return { wait, release };
  }

  const flows = { delivery: { flow: graph } };
  const item = await items.create({ title: "Verify", projectId, kind: "bug", source: "manual" }, started);
  const entered = step({ itemId: item.id, projectId, settings, flows, at: started }, null,
    { type: "enter", receiptId: `entry-${item.id}`, workstream: "delivery", block: "command", at: started });
  await items.setFlowState(item.id, entered.state, entered.status, started,
    { expectedRevision: 0, openVisit: { workstream: "delivery", stage: "command" } });
  await state.setPaused(projectId, true, started);
  now = resumed;
  const resumeId = (await state.prepareResumeId(projectId, "resume-concurrent"))!;
  await state.beginResume(projectId, resumeId, resumed);
  restart();

  const clearing = latch();
  const clear = latch();
  const finishResume = state.finishResume.bind(state);
  vi.spyOn(state, "finishResume").mockImplementationOnce(async (...args) => {
    clearing.release();
    await clear.wait;
    return finishResume(...args);
  });
  const launching = latch();
  const completeLaunch = latch();
  let holdLaunch = false;
  const start = vi.fn<NonNullable<EngineDeps["start"]>>(async () => {
    launching.release();
    if (holdLaunch) await completeLaunch.wait;
    return { kind: "command", handle: { startedAt: 0, terminalId: item.id, token: "token", line: "printf done", timeoutMinutes: 10 } };
  });
  const driver = engine(async () => ({ root: checkout, settings, flows }), start);
  const recovery = driver.tick();
  try {
    await Promise.race([clearing.wait, recovery.then(() => { throw new Error("Tick returned without recovering Resume"); })]);
    expect(await state.isPaused(projectId)).toMatchObject({ paused: true, resume: { operationId: resumeId } });
    expect(await items.get(item.id)).toMatchObject({ flow: { clockFrom: resumed } });
    expect((await items.routeSnapshot(item.id))?.launch).toBeUndefined();
    expect(start).not.toHaveBeenCalled();
  } finally {
    clear.release();
    await recovery;
  }
  expect(await state.isPaused(projectId)).toMatchObject({ paused: false, resume: null });
  expect(start).not.toHaveBeenCalled();
  holdLaunch = true;

  const running = driver.tick();
  await Promise.race([launching.wait, running.then(() => { throw new Error("No command start following Resume"); })]);
  const overlapping = driver.tick();
  try {
    const admission = (await items.routeSnapshot(item.id))?.launch;
    expect(admission).toMatchObject({ effectId: entered.state!.pendingEffect!.id, visit: entered.state!.visit, at: resumed });
    expect(admission?.receipt).toBeUndefined();
  } finally {
    completeLaunch.release();
    await Promise.all([running, overlapping]);
  }
  await driver.tick();
  expect(start).toHaveBeenCalledTimes(1);
  expect(await items.routeSnapshot(item.id)).toMatchObject({ launch: { effectId: entered.state!.pendingEffect!.id,
    visit: entered.state!.visit, at: resumed, receipt: { kind: "command" } } });
  const commandStarts = (await events.list({ itemId: item.id })).events.filter(({ kind, action }) => kind === "command" && action === "started");
  expect(commandStarts).toHaveLength(1);
});
