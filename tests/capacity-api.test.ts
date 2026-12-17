import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import type { EngineInput } from "../src/shared/engine";
import { TeamSchema } from "../src/shared/team";
import type { WorkItemSourceRef } from "../src/shared/work-items";
import { FlowSchema } from "../src/shared/workstream-flow";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi, type Api } from "../src/worker/api";
import { createCapacityAdmission } from "../src/worker/capacity";
import { createEngine, type EngineDeps } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { readFactorySettings } from "../src/worker/factory-settings";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { gatePass } from "../src/worker/gate-pass";
import { createReturnToFactory } from "../src/worker/return-to-factory";
import { StageRefused } from "../src/worker/stage-runner";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const early = "2026-12-10T12:00:00.000Z";
const later = "2026-12-10T12:01:00.000Z";
const point = { x: 0, y: 0 };
const start = { ...point, id: "in", kind: "start", title: "Intake", sub: "" };
const work = { ...point, id: "work", kind: "team", title: "Work", team: "builder", skills: [], exit: { by: "checks" } };
const end = { ...point, id: "end", kind: "end", title: "Done", sub: "" };
const flow = (name: string, destination: string) => FlowSchema.parse({ version: 1, name, color: "#123456", blocks: [start, work, end],
  links: [{ id: "in-work", from: "in", to: "work", on: "next" }, { id: "work-next", from: "work", to: destination, on: "next" }] });
const flows = { alpha: { flow: flow("Alpha", "beta/work") }, beta: { flow: flow("Beta", "end") }, gamma: { flow: flow("Gamma", "end") } };
const team = TeamSchema.parse({ version: 2, lead: { agent: "claude" },
  roles: [{ name: "Reviewer", agent: "codex", start: { kind: "lead" } }] });
const buildTeam = TeamSchema.parse({ ...team, lead: { agent: "codex" } });
let teamAvailable: boolean;
let projectFlows: typeof flows;
const resolveTeam = async (_root: string, ref: string) => {
  if (!teamAvailable) throw new StageRefused("The builder team could not be resolved.", "flow-problems");
  return { team: ref === "implement" ? buildTeam : team, source: { kind: "preset" as const, presetId: ref } };
};
let root: string;
let stateRoot: string;
let items: WorkItems;
let state: FactoryState;
let writer: FactoryWriter;
let api: Api;
let store: Store;
let now: string;
let engine: { tick(): Promise<void>; handle(id: string, input: EngineInput): Promise<unknown> };
let launch: Mock<NonNullable<EngineDeps["start"]>>;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-capacity-api-"));
  stateRoot = join(root, "state");
  const projectRoot = join(root, "a");
  const otherRoot = join(root, "b");
  for (const path of [projectRoot, otherRoot]) {
    await mkdir(join(path, ".conductor/workstreams"), { recursive: true });
    for (const [id, entry] of Object.entries(flows)) await writeFile(join(path, `.conductor/workstreams/${id}.flow.json`), JSON.stringify(entry.flow));
    await writeFile(join(path, ".conductor/factory.json"), JSON.stringify({ version: 1,
      capacity: { itemsInFlight: 2, perWorkstream: { alpha: 3, beta: 1 } }, agents: { claude: { on: true, atOnce: 3 } } }));
  }
  items = new WorkItems(stateRoot);
  store = new Store(stateRoot);
  const eventLog = new EventLog(stateRoot);
  state = new FactoryState(root, stateRoot);
  now = early;
  teamAvailable = true;
  projectFlows = flows;
  writer = new FactoryWriter(items, eventLog, () => now);
  const adapter = { orca: { host: { call: async () => ({ projects: [
    { id: "a", path: projectRoot, name: "A", hostId: "local" }, { id: "b", path: otherRoot, name: "B", hostId: "local" },
  ] }) }, storage: { get: async () => [] } }, focusedWorkspace: async () => ({ workspaceId: `a::${projectRoot}` }),
  listWorkspaces: async () => [], listAgents: async () => [] } as unknown as OrcaAdapter;
  api = createApi({ adapter, store, workItems: items, eventLog, factoryState: state, stateRoot, resolveStageTeam: resolveTeam,
    settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [] });
  launch = vi.fn<NonNullable<EngineDeps["start"]>>(async ({ item }) => ({ kind: "stage", leadId: `lead-${item.id}`,
    workspacePath: projectRoot, runId: "R00000001" }));
  engine = createEngine({ items, state, writer, clock: () => now, start: launch, resolveTeam,
    capacity: createCapacityAdmission({
      project: async (id) => ({ root: id === "a" ? projectRoot : otherRoot, workstreams: Object.keys(flows) }),
      readSettings: readFactorySettings, items, store, log: vi.fn(),
    }),
    project: async (id) => {
      const root = id === "a" ? projectRoot : otherRoot;
      const config = await readFactorySettings(root);
      return config.ok ? { root, settings: config.settings, flows: projectFlows } : null;
    },
  });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function route(title: string, workstream: keyof typeof flows, at = now, sourceRef?: WorkItemSourceRef) {
  const item = await items.create({ title, kind: "bug", source: sourceRef?.kind ?? "manual", sourceRef, projectId: "a" }, at);
  const receipt = await items.route(item.id, { origin: "intake", operationId: `route-${item.id}`, projectId: "a" }, at, () => ({
    outcome: { outcome: "routed", target: { workstream, block: "work" }, via: "rule", reason: "Routed" }, stage: "work",
  }));
  await writer.recordOnce(receipt.auditKey, receipt.event, receipt.at);
  await items.acknowledgeRoute(receipt);
  return item;
}

async function pending(id: string) {
  const effect = (await items.get(id))!.flow!.pendingEffect!;
  return { effectId: effect.id, visit: effect.visit };
}

async function handoff(id: string) {
  await engine.handle(id, { ...await pending(id), type: "stage-closed", runId: "R00000001", outcome: "done", by: "lead",
    endReason: "lead-closed", tasks: [{ state: "done" }], note: "Done", at: now });
  await engine.handle(id, { ...await pending(id), type: "exit-result", result: "pass", detail: "Passed" });
}

it("reports the engine's applied limits and waiting order across starts and handoffs", async () => {
  const source = await route("Pending handoff", "alpha");
  const blocker = await route("Busy destination", "beta");
  await engine.tick();
  now = later;
  await handoff(source.id);
  const queued = await route("Queued earlier", "beta", early, { kind: "github", id: "51", url: null, label: null });
  const tied = await route("Queued at handoff time", "beta", later);
  const free = await route("Available destination", "gamma", later);
  const view = await api.capacity({ projectId: "a" });
  expect(view.inFlight).toEqual({ used: 2, max: 2 });
  expect(view.workstreams).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "alpha", name: "Alpha", used: 1, cap: 3 }),
    expect.objectContaining({ id: "beta", name: "Beta", used: 1, cap: 1 }),
    expect.objectContaining({ id: "gamma", name: "Gamma", used: 0, cap: 1 }),
  ]));
  expect(view.agents).toEqual(expect.arrayContaining([expect.objectContaining({ agent: "claude", max: 3, on: true })]));
  const tieOrder = [source.id, tied.id].sort();
  expect(view.waiting.map((entry) => entry.itemId)).toEqual([queued.id, ...[...tieOrder, free.id].sort()]);
  expect(view.waiting).toEqual(expect.arrayContaining([
    expect.objectContaining({ itemId: source.id, title: source.title, workstreamId: "beta", since: later, kind: "handoff", limit: "workstream", text: "Waiting for a free slot (1 of 1 slots)" }),
    expect.objectContaining({ itemId: queued.id, label: "#51", title: queued.title, workstreamId: "beta", since: early, kind: "start", limit: "items", text: "Waiting for a free slot (2 of 2 slots)" }),
    expect.objectContaining({ itemId: free.id, workstreamId: "gamma", kind: "start", limit: "items", text: "Waiting for a free slot (2 of 2 slots)" }),
  ]));
  expect(view.waiting.some((entry) => entry.itemId === blocker.id)).toBe(false);
  await engine.tick();
  expect(launch.mock.calls.map(([arg]) => arg.item.id)).not.toContain(free.id);
  expect((await items.get(free.id))?.flow).toBeNull();
  const after = await api.capacity({ projectId: "a" });
  expect(after.waiting.map((entry) => entry.itemId)).toEqual(view.waiting.map((entry) => entry.itemId));
  expect(after.inFlight).toEqual({ used: 2, max: 2 });
  expect(after.workstreams.find((entry) => entry.id === "gamma")?.used).toBe(0);
  expect((await items.get(queued.id))?.flow).toBeNull();
  expect((await items.get(tied.id))?.flow).toBeNull();
  expect((await items.get(source.id))?.flow?.awaiting?.code).toBe("handoff-capacity");
  const canAdmit = createCapacityAdmission({
    project: async () => ({ root: join(root, "a"), workstreams: Object.keys(flows) }),
    readSettings: readFactorySettings, items, store, log: vi.fn(),
  });
  await expect(canAdmit("a", "gamma")).resolves.toEqual({ ok: false, limit: "items", used: after.inFlight.used, max: 2 });
});

it("reports a Codex-blocked Build launch as a handoff, excludes its wait from stage time and starts it when capacity returns", async () => {
  const projectRoot = join(root, "a");
  const planThenBuild = FlowSchema.parse({ ...flows.alpha.flow, blocks: [start, { ...work, title: "Plan" },
    { ...work, id: "build", title: "Build", team: "implement" }, end],
    links: [{ id: "in-work", from: "in", to: "work", on: "next" }, { id: "work-next", from: "work", to: "build", on: "next" },
      { id: "build-end", from: "build", to: "end", on: "next" }] });
  projectFlows = { ...flows, alpha: { flow: planThenBuild } };
  await writeFile(join(projectRoot, ".conductor/workstreams/alpha.flow.json"), JSON.stringify(planThenBuild));
  const settingsFile = join(projectRoot, ".conductor/factory.json");
  await writeFile(settingsFile, JSON.stringify({ version: 1, agents: { codex: { atOnce: 0 } } }));
  const item = await route("Build waits after Plan", "alpha");
  await engine.tick();
  expect(launch.mock.calls.map(([arg]) => arg.effect)).toEqual([expect.objectContaining({ block: "work" })]);
  await handoff(item.id);
  await engine.tick();
  expect(launch).toHaveBeenCalledTimes(1);
  expect((await items.routeSnapshot(item.id))?.launch).toBeUndefined();
  const view = await api.capacity({ projectId: "a" });
  expect(view.waiting).toContainEqual(expect.objectContaining({
    itemId: item.id, kind: "handoff", limit: "agent", text: "Waiting for a free Codex session (0 of 0 at once)",
  }));

  now = "2026-12-20T12:00:00.000Z";
  const config = await readFactorySettings(projectRoot);
  if (!config.ok) throw new Error(config.error.message);
  await gatePass({ items, writer, state, clock: () => now,
    project: async () => ({ root: projectRoot, flows: projectFlows, settings: config.settings }) });
  expect(await items.get(item.id)).toMatchObject({ status: "working", flow: { block: "build" } });
  await writeFile(settingsFile, JSON.stringify({ version: 1, agents: { codex: { atOnce: 1 } } }));
  await engine.tick();
  expect(launch.mock.calls.map(([arg]) => arg.effect)).toEqual([
    expect.objectContaining({ block: "work" }), expect.objectContaining({ block: "build" }),
  ]);
  expect((await items.get(item.id))?.flow?.clockFrom).toBe(now);
  expect((await api.capacity({ projectId: "a" })).waiting.some((entry) => entry.itemId === item.id)).toBe(false);
});

it("commits a handoff at the item cap ahead of an older queued entry", async () => {
  const source = await route("Handoff", "alpha");
  await writeFile(join(root, "a/.conductor/factory.json"), JSON.stringify({ version: 1, capacity: { itemsInFlight: 1 } }));
  await engine.tick();
  const older = await route("Older entry", "beta");
  now = later;
  await handoff(source.id);
  await engine.tick();
  expect((await items.get(source.id))?.flow).toMatchObject({ workstream: "beta", pendingHandoff: null });
  expect((await items.get(older.id))?.flow).toBeNull();
  expect((await api.capacity({ projectId: "a" })).inFlight).toEqual({ used: 1, max: 1 });
});

it("keeps the source slot during a wait and moves the handoff after its destination frees", async () => {
  const source = await route("Handoff", "alpha");
  const existing = await route("Destination", "beta");
  await engine.tick();
  now = later;
  await handoff(source.id);
  await engine.tick();
  expect((await items.get(source.id))?.flow).toMatchObject({ workstream: "alpha", pendingHandoff: { target: { workstream: "beta" } } });
  await items.setStatus(existing.id, "ended", now);
  await engine.tick();
  expect((await items.get(source.id))?.flow).toMatchObject({ workstream: "beta", pendingHandoff: null });
});

it("allows Return to factory past a queued item that cannot start at the item cap", async () => {
  const parked = await route("Taken over", "beta");
  await engine.tick();
  const active = (await items.get(parked.id))!;
  const flow = active.flow!;
  await items.setFlowState(parked.id, { ...flow, takenOver: { at: early, worktreePath: null } }, "open", early);
  await route("Active", "alpha");
  const projectRoot = join(root, "a");
  await writeFile(join(projectRoot, ".conductor/factory.json"), JSON.stringify({ version: 1, capacity: { itemsInFlight: 1 } }));
  await engine.tick();
  const queued = await route("Queued earlier", "beta");
  const capacity = createCapacityAdmission({ items, store, readSettings: readFactorySettings, project: async () => ({
    root: projectRoot, workstreams: Object.keys(flows),
  }), log: vi.fn() });
  const returnToFactory = createReturnToFactory({ items, writer, clock: () => later, capacity, project: async () => {
    const config = await readFactorySettings(projectRoot);
    return config.ok ? { root: projectRoot, settings: config.settings, flows } : null;
  } });
  await expect(returnToFactory({ itemId: parked.id, projectId: "a", seq: flow.seq })).resolves.toEqual({ ok: true, lands: "block" });
  expect((await items.get(queued.id))?.flow).toBeNull();
  expect((await api.capacity({ projectId: "a" })).inFlight).toEqual({ used: 2, max: 1 });
});

it("escalates a missing team after entry or handoff without waiting for agent capacity", async () => {
  const source = await route("Handoff", "alpha");
  await engine.tick();
  now = later;
  await handoff(source.id);
  const queued = await route("Queued", "gamma", early);
  teamAvailable = false;
  await writeFile(join(root, "a/.conductor/factory.json"), JSON.stringify({ version: 1,
    agents: { claude: { atOnce: 0 } } }));
  await engine.tick();
  for (const id of [queued.id, source.id]) {
    expect(await items.get(id)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "flow-problems" } } });
  }
  expect(launch.mock.calls.map(([arg]) => arg.item.id)).toEqual([source.id]);
});

it("excludes escalated handoffs and gives pause precedence over slot reasons", async () => {
  const source = await route("Handoff", "alpha");
  await route("Busy", "beta");
  await engine.tick();
  await handoff(source.id);
  const queued = await route("Queued", "beta");
  const item = (await items.get(source.id))!;
  await items.setFlowState(source.id, item.flow!, "escalated", now);
  expect((await api.capacity({ projectId: "a" })).waiting.map((entry) => entry.itemId)).toEqual([queued.id]);
  await state.setPaused("a", true, now);
  expect((await api.capacity({ projectId: "a" })).waiting).toEqual([]);
});

it("projects the same quiet hold in status and settings without changing paused", async () => {
  const file = join(root, "a/.conductor/factory.json");
  const config = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...config, quietHours: { enabled: true, from: "22:00", to: "07:00" } }));
  const time = new Date(2026, 11, 10, 23);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(time);
    const hold = { reason: "quiet-hours", until: new Date(2026, 11, 11, 7).toISOString(), heldCount: 0 };
    expect(await api.factoryStatus({ projectId: "a" })).toMatchObject({ ok: true, paused: false, hold });
    expect(await api.factorySettings({ projectId: "a" })).toMatchObject({ ok: true, paused: false, hold });
    await state.setPaused("a", true, time.toISOString());
    expect(await api.factoryStatus({ projectId: "a" })).toMatchObject({ ok: true, paused: true, hold: { reason: "paused", until: null } });
  } finally {
    vi.useRealTimers();
  }
});

it("reports unreadable settings without changing the file and lists each project once", async () => {
  const queued = await route("Waiting for settings", "beta");
  const file = join(root, "a/.conductor/factory.json");
  const damaged = "{ not valid JSON";
  await writeFile(file, damaged);
  await engine.tick();
  expect((await items.get(queued.id))?.flow).toBeNull();
  const view = await api.capacity({ projectId: "a" });
  expect(view.inFlight.max).toBeNull();
  expect(view.workstreams.every((entry) => entry.cap === null)).toBe(true);
  expect(view.agents.every((entry) => entry.max === null)).toBe(true);
  expect(view.waiting).toEqual([expect.objectContaining({ itemId: queued.id, kind: "start", limit: "settings", text: "Waiting: factory.json cannot be read" })]);
  expect(await readFile(file, "utf8")).toBe(damaged);
  const all = await api.capacity({ allProjects: true });
  expect(all.map((entry) => entry.projectId).sort()).toEqual(["a", "b"]);
  expect(all.find((entry) => entry.projectId === "b")?.inFlight).toEqual({ used: 0, max: 2 });
});
