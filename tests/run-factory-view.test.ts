import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createRun, endRun } from "../src/shared/collab";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi, type Api } from "../src/worker/api";
import { createEngine, createStageObserver } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const at = "2026-12-10T12:00:00.000Z";
const later = "2026-12-10T12:01:00.000Z";
const original = FLOW_PRESETS.find(({ id }) => id === "support")!.flow;
const flow = { ...original, name: "Renamed Support", blocks: original.blocks.map((block) => block.kind === "team" && block.id === "qa"
  ? { ...block, title: "Renamed QA", reworkMax: 3, exit: { by: "pr-checks" as const } } : block) };
const settings = defaultFactorySettings();
const workstream = "support";
const projectId = "support-project";
const leadAgentId = "qa-lead";
let root: string;
let store: Store;
let items: WorkItems;
let events: EventLog;
let api: Api;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-run-factory-"));
  const namespace = join(root, "worker");
  store = new Store(namespace);
  items = new WorkItems(namespace);
  events = new EventLog(namespace);
  await mkdir(join(root, ".conductor/workstreams"), { recursive: true });
  await writeFile(join(root, ".conductor/workstreams/support.flow.json"), JSON.stringify(flow));
  await writeFile(join(root, ".conductor/factory.json"), JSON.stringify({ ...settings, commands: [{ id: "e2e", name: "E2E", line: "exit 0", timeoutMinutes: 10 }] }));
  const orca = { host: { call: async () => ({ projects: [{ id: projectId, name: "Project", path: root, hostId: "local" }] }) },
    storage: { get: async () => PRESET_TEAMS.map((p) => ({ ...p, updatedAt: at })) } };
  api = createApi({ adapter: { orca, listWorkspaces: async () => [] } as unknown as OrcaAdapter, store, workItems: items, eventLog: events,
    settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [] });
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const runId = (index: number) => `R${index.toString(16).padStart(8, "0").toUpperCase()}`;

async function qaItem() {
  const item = await items.create({ title: "Fix the import timeout", kind: "bug", source: "github", projectId,
    sourceRef: { kind: "github", id: "142", url: null, label: null } }, at);
  return item.id;
}

function qaRun(id: string, itemId: string, round: number, when = at) {
  return createRun({ id, leadAgentId, workspaceId: "stage", title: "QA", mode: "team", now: when,
    factoryLink: { itemId, projectId, workstream, block: "qa", workstreamName: "Support", blockTitle: "QA", reworkRound: round } });
}

it("uses captured titles and current QA state through active, waiting and settled, without leaking to an earlier try", async () => {
  const id = await qaItem();
  const old = await store.create(endRun(qaRun(runId(1), id, 1), { endReason: "lead-closed", now: at }));
  await items.setStage(id, { workstream, stage: "qa", runId: old.id }, at);
  const initial = step({ flows: { support: { flow } }, settings, itemId: id, projectId, at: later }, null,
    { type: "enter", workstream, block: "qa", receiptId: "current", at: later });
  await items.setFlowState(id, { ...initial.state!, tries: { "support/qa": 3 }, pendingEffect: null,
    awaiting: { kind: "escalation", code: "rework-limit", reason: "Checks failed", at: later,
      continuation: { kind: "same-stage", target: { workstream, block: "qa" } } } }, "escalated", later);
  const active = qaRun(runId(2), id, 4, later);
  const engine = createEngine({ items, writer: new FactoryWriter(items, events, () => later), state: new FactoryState(root, store.dir), clock: () => later,
    project: async () => ({ root, settings, flows: { support: { flow } } }), start: async () => {
      await store.create(active);
      return { kind: "stage", leadId: leadAgentId, runId: active.id, workspacePath: root };
    }, observe: createStageObserver({ runs: store, terminalAlive: async () => true }) });
  await engine.handle(id, { type: "retry", authorizationId: "owner-retry" });
  await engine.tick();
  const base = { itemId: id, itemTitle: "Fix the import timeout", itemLabel: "#142", workstreamId: "support",
    workstreamName: "Support", blockId: "qa", blockTitle: "QA", stageNumber: "3", round: 4, limit: 3, extra: 1 };
  expect((await api.runDetail({ runId: active.id }))?.factory).toMatchObject({ ...base, waitingOn: null, itemStatus: "working" });
  await store.mutate(active.id, (run) => endRun(run, { endReason: "lead-closed", now: later, lead: { outcome: "done", note: "PR checks still running" } }));
  await engine.observeItem(id);
  expect((await api.runDetail({ runId: active.id }))?.factory).toMatchObject({ ...base, waitingOn: "checks", itemStatus: "waiting" });
  expect((await api.leadRuns({ terminalId: leadAgentId })).find(({ id }) => id === active.id)?.factory).toMatchObject({ ...base, waitingOn: "checks" });
  expect((await api.runDetail({ runId: old.id }))?.factory?.waitingOn).toBeNull();

  for (let n = 3; n < 68; n++) await store.create(endRun(createRun({ id: runId(n), leadAgentId: "other", workspaceId: "w", title: "Unrelated",
    mode: "team", now: new Date(Date.parse(later) + n * 1000).toISOString() }), { endReason: "lead-closed", now: later }));
  const query = { scope: "live", status: "closed", waitingOn: "checks", limit: 1 } as const;
  expect(await api.runs(query)).toEqual({ entries: [expect.objectContaining({ id: active.id, factory: expect.objectContaining({ waitingOn: "checks" }) })], total: 1, nextCursor: null });
  const pending = (await items.get(id))!.flow!.pendingEffect!;
  await engine.handle(id, { type: "checks-result", effectId: pending.id, visit: pending.visit, result: "pass", detail: "All checks passed" });
  expect((await api.runDetail({ runId: active.id }))?.factory?.waitingOn).toBeNull();
  expect(await api.runs(query)).toEqual({ entries: [], total: 0, nextCursor: null });
});

it("resolves legacy names from IDs and omits the factory projection for one-off and missing items", async () => {
  const id = await qaItem();
  const legacy = { ...qaRun(runId(1), id, 2), workstreamName: undefined, blockTitle: undefined };
  const oneOff = createRun({ id: runId(2), leadAgentId, workspaceId: "w", mode: "team", title: "One-off", now: at });
  const missing = qaRun(runId(3), "WFFFFFFFF", 2);
  for (const run of [legacy, oneOff, missing]) await store.create(run);
  expect((await api.runDetail({ runId: legacy.id }))?.factory).toMatchObject({ workstreamName: "Renamed Support", workstreamColor: flow.color, blockTitle: "Renamed QA" });
  expect((await api.runDetail({ runId: legacy.id }))?.boardLocator).toEqual({ projectId, team: null, where: { workstream, block: "qa" } });
  const removed = { ...qaRun(runId(5), id, 1), block: "removed", blockTitle: "Original stage" };
  await store.create(removed);
  expect(await api.runDetail({ runId: removed.id })).toMatchObject({ factory: { blockTitle: "Original stage" }, boardLocator: { projectId } });
  expect((await api.runDetail({ runId: removed.id }))?.boardLocator?.where).toBeUndefined();
  const unresolvable = { ...qaRun(runId(4), id, 1), projectId: "unknown-project" };
  await store.create(unresolvable);
  expect((await api.runDetail({ runId: unresolvable.id }))?.boardLocator?.projectId ?? null).toBeNull();
  const lead = await api.leadRuns({ terminalId: leadAgentId });
  const { entries } = await api.runs();
  for (const run of [oneOff, missing]) {
    expect(await api.runDetail({ runId: run.id })).not.toHaveProperty("factory");
    expect(lead.find(({ id }) => id === run.id)).not.toHaveProperty("factory");
    expect(entries.find(({ id }) => id === run.id)).not.toHaveProperty("factory");
  }
});
