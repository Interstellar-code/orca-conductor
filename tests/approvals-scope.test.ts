import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { checkTeam } from "../src/shared/team";
import type { ApprovalsQuery } from "../src/shared/views";
import { OrcaAdapter, type OrcaWorker, type WorkspaceRow } from "../src/worker/adapter";
import { createApi, createApprovalReads, type Api } from "../src/worker/api";
import { EventLog } from "../src/worker/event-log";
import { Store, type LeadSession } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const at = "2026-12-08T15:00:00.000Z";
const now = "2026-12-08T17:00:00.000Z";
const flow = FLOW_PRESETS.find(({ id }) => id === "development")!.flow;
let root: string;
let saved: boolean;
let focus: string | null;
let rows: WorkspaceRow[];
let api: Pick<Api, "approvals" | "panelScope" | "boardActivity">;
let ids: { first: string; second: string; legacy: string };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "approval-scope-"));
  saved = false;
  focus = "ws-first";
  const first = join(root, "first");
  const second = join(root, "second");
  rows = [
    { id: "ws-first", kind: "folder", name: "First", projectId: "first", path: first, branch: null, hostId: "local" },
    { id: "ws-second", kind: "folder", name: "Second", projectId: "second", path: second, branch: null, hostId: "local" },
  ];
  const disposable = () => ({ dispose() {} });
  const host: OrcaWorker = {
    api: { major: 1, minor: 9 },
    host: { has: () => true, async call<T>(method: string): Promise<T> {
      if (method === "project.list") return { projects: rows.map(({ projectId, name, path }) => ({ id: projectId, name, path, hostId: "local" })) } as T;
      if (method === "workspace.list") return { workspaces: rows } as T;
      if (method === "workspace.readContext") return (focus ? { workspaceId: focus, branch: "main", displayName: focus, terminals: [] } : null) as T;
      return {} as T;
    } },
    commands: { register: disposable }, events: { on: disposable }, hooks: { on: disposable },
    panels: { handle: disposable, post() {} },
    storage: { get: async () => saved, set: async (_key, value) => { saved = value === true; } },
    settings: { get: async () => null }, log() {},
  };
  const adapter = new OrcaAdapter(host);
  const store = new Store(join(root, "data"));
  await store.load();
  const workItems = new WorkItems(store.dir);
  const eventLog = new EventLog(store.dir);
  const settings = defaultFactorySettings();
  const project = (path: string) => ({ root: path, settings, flows: { development: { flow } } });
  const reads = createApprovalReads({ adapter, store, workItems, eventLog }, {
    clock: () => now, project: async (id) => id === "first" ? project(first) : id === "second" ? project(second) : null,
  });
  api = createApi({ adapter, store, workItems, eventLog, approvalReads: reads, intake: {} as never,
    settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });

  async function parked(title: string, projectId: string | null, projectPath: string) {
    const item = await workItems.create({ title, kind: "feature", source: "manual", projectId, projectPath }, at);
    const result = step({ ...project(projectPath), itemId: item.id, projectId: projectId ?? "second", at }, null,
      { type: "enter", receiptId: "seed", workstream: "development", block: "rgate", at });
    if (!result.state) throw new Error("Cannot seed waiting item");
    await workItems.setFlowState(item.id, result.state, "needs", at,
      { expectedRevision: 0, openVisit: { workstream: "development", stage: "rgate" } });
    return item.id;
  }
  ids = { first: await parked("First item", "first", first), second: await parked("Second item", "second", second),
    legacy: await parked("Legacy item", null, second) };
  for (const projectId of ["first", "second"] as const) {
    await eventLog.append({ kind: "conductor", action: "gate-waiting", text: "Waiting for release", actor: "conductor", projectId, itemId: ids[projectId] }, at);
  }
  const checked = checkTeam({ version: 1, name: "scope", mode: "team", lead: { agent: "claude" }, roles: [
    { name: "writer", agent: "claude", folders: ["notes"], instructions: "Write notes." },
  ] });
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  const lead = (terminalId: string, projectId: string | null, path: string, workspaceId: string): LeadSession => ({
    terminalId, workspaceId, path, projectId, projectName: "Scope", source: { kind: "inline" }, team: checked.team,
    mode: null, locked: null, roles: [], agentSessionId: null, createdAt: at, endedAt: null,
    brief: { brief: { title: terminalId, goal: "A goal", requirements: [], acceptance: [], constraints: [], outOfScope: [] },
      roles: [], rounds: 1, reason: "", tasks: [], planApproval: false, seq: 0, at },
  });
  await store.setLead(lead("first-lead", "first", first, "ws-first"));
  await store.setLead(lead("second-lead", null, second, "ws-second"));
  await store.setLead(lead("unknown-lead", null, join(root, "unknown"), "unknown"));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it("links Activity to real waiting cards in its requested project, not the saved panel scope", async () => {
  await api.panelScope({ allProjects: true });
  const first = { tab: "approvals", card: `gate:${ids.first}:rgate:${at}` };
  const second = { tab: "approvals", card: `gate:${ids.second}:rgate:${at}`, projectId: "second" };
  expect((await api.boardActivity({ projectId: "first" })).rows.map((row) => row.target)).toEqual([first]);
  expect((await api.boardActivity({ allProjects: true })).rows.map((row) => row.target)).toEqual([second, { ...first, projectId: "first" }]);
  expect((await api.boardActivity({ projectId: "first", tabs: ["activity"] })).rows.map((row) => row.target)).toEqual([null]);
});

it("scopes cards and counts by focused project, selectors, and the saved switch", async () => {
  async function verify(query: ApprovalsQuery, expected: string[], waiting: number, scope: { projectId: string | null; allProjects: boolean; reason: string | null }) {
    const view = await api.approvals(query);
    expect(view.problems).toEqual([]);
    expect(view.scope).toEqual(scope);
    expect(view.cards.map((card) => card.id).sort()).toEqual(expected.sort());
    expect(view.counts.byFilter.all).toBe(expected.length);
    expect(view.counts.waitingOnYou).toBe(waiting);
  }
  const first = [`brief:first-lead`, `gate:${ids.first}:rgate:${at}`];
  const second = [`brief:second-lead`, `gate:${ids.second}:rgate:${at}`, `gate:${ids.legacy}:rgate:${at}`];
  const all = [...first, ...second, "brief:unknown-lead"];
  const scoped = (projectId: string) => ({ projectId, allProjects: false, reason: null });
  const unscoped = { projectId: null, allProjects: true, reason: null };
  await verify({}, first, 2, scoped("first"));
  await verify({ allProjects: true }, all, 5, unscoped);
  await verify({ projectId: "second" }, second, 2, scoped("second"));
  await verify({ workspacePath: join(root, "second", "subdir") }, second, 2, scoped("second"));
  await api.panelScope({ allProjects: true });
  await verify({}, all, 5, unscoped);
  await verify({ projectId: "first" }, first, 2, scoped("first"));
  await verify({ allProjects: false }, first, 2, scoped("first"));
  await api.panelScope({ allProjects: false });
  focus = null;
  await verify({}, [], 0, { projectId: null, allProjects: false, reason: "no-focused-project" });
});
