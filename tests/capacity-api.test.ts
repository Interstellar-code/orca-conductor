import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi, type Mock } from "vitest";
import type { EngineInput } from "../src/shared/engine";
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
      capacity: { itemsInFlight: 2, perWorkstream: { beta: 3 } }, agents: { claude: { on: true, atOnce: 1 } } }));
  }
  items = new WorkItems(stateRoot);
  store = new Store(stateRoot);
  const eventLog = new EventLog(stateRoot);
  state = new FactoryState(root, stateRoot);
  now = early;
  writer = new FactoryWriter(items, eventLog, () => now);
  const adapter = { orca: { host: { call: async () => ({ projects: [
    { id: "a", path: projectRoot, name: "A", hostId: "local" }, { id: "b", path: otherRoot, name: "B", hostId: "local" },
  ] }) }, storage: { get: async () => [] } }, focusedWorkspace: async () => ({ workspaceId: `a::${projectRoot}` }),
  listWorkspaces: async () => [], listAgents: async () => [] } as unknown as OrcaAdapter;
  api = createApi({ adapter, store, workItems: items, eventLog, factoryState: state, stateRoot,
    settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [] });
  launch = vi.fn<NonNullable<EngineDeps["start"]>>(async ({ item }) => ({ kind: "stage", leadId: `lead-${item.id}`,
    workspacePath: projectRoot, runId: "R00000001" }));
  engine = createEngine({ items, state, writer, clock: () => now, start: launch,
    project: async (id) => {
      const root = id === "a" ? projectRoot : otherRoot;
      const config = await readFactorySettings(root);
      return config.ok ? { root, settings: config.settings, flows } : null;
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
  expect(view.inFlight).toEqual({ used: 2, max: null });
  expect(view.workstreams).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "alpha", name: "Alpha", used: 1, cap: 1 }),
    expect.objectContaining({ id: "beta", name: "Beta", used: 1, cap: 1 }),
    expect.objectContaining({ id: "gamma", name: "Gamma", used: 0, cap: 1 }),
  ]));
  expect(view.agents).toEqual(expect.arrayContaining([expect.objectContaining({ agent: "claude", max: null, on: true })]));
  expect(view.agents.every((agent) => agent.max === null)).toBe(true);
  const tieOrder = [source.id, tied.id].sort();
  expect(view.waiting.map((entry) => entry.itemId)).toEqual([queued.id, ...tieOrder]);
  expect(view.waiting).toEqual(expect.arrayContaining([
    expect.objectContaining({ itemId: source.id, title: source.title, workstreamId: "beta", since: later, kind: "handoff", limit: "workstream", text: "Waiting for a free slot (1 of 1 slots)" }),
    expect.objectContaining({ itemId: queued.id, label: "#51", title: queued.title, workstreamId: "beta", since: early, kind: "start", limit: "workstream", text: "Waiting for a free slot (1 of 1 slots)" }),
  ]));
  expect(view.waiting.some((entry) => entry.itemId === free.id || entry.itemId === blocker.id)).toBe(false);
  await engine.tick();
  expect(launch.mock.calls.map(([arg]) => arg.item.id)).toContain(free.id);
  expect((await items.get(free.id))?.flow?.workstream).toBe("gamma");
  const after = await api.capacity({ projectId: "a" });
  expect(after.waiting.map((entry) => entry.itemId)).toEqual(view.waiting.map((entry) => entry.itemId));
  expect(after.inFlight).toEqual({ used: 3, max: null });
  expect(after.workstreams.find((entry) => entry.id === "gamma")?.used).toBe(1);
  expect((await items.get(queued.id))?.flow).toBeNull();
  expect((await items.get(tied.id))?.flow).toBeNull();
  expect((await items.get(source.id))?.flow?.awaiting?.code).toBe("handoff-capacity");
  const canAdmit = createCapacityAdmission({
    project: async () => ({ root: join(root, "a"), workstreams: Object.keys(flows) }),
    readSettings: readFactorySettings, items, store, log: vi.fn(),
  });
  await expect(canAdmit("a", "gamma")).resolves.toEqual({ ok: false, limit: "items", used: after.inFlight.used, max: 2 });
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
  expect(all.find((entry) => entry.projectId === "b")?.inFlight).toEqual({ used: 0, max: null });
});
