import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import type { OrcaAdapter, WorkspaceRow } from "../src/worker/adapter";
import { createApi, createApprovalReads } from "../src/worker/api";
import { EventLog } from "../src/worker/event-log";
import { IntakeStore } from "../src/worker/intake-store";
import { ProjectProblems } from "../src/worker/project-problems";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const now = new Date(2026, 11, 8, 17).toISOString();
const earlier = new Date(2026, 11, 8, 14).toISOString();
const later = new Date(2026, 11, 8, 16).toISOString();
const settings = defaultFactorySettings();
const development = FLOW_PRESETS.find(({ id }) => id === "development")!.flow;
const flows = { development: { flow: development } };
let root: string;
let items: WorkItems;
let events: EventLog;
let store: Store;
let focus: string | null;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-factory-summary-"));
  await Promise.all([mkdir(join(root, "a")), mkdir(join(root, "b"))]);
  store = new Store(join(root, "state"));
  items = new WorkItems(store.dir);
  events = new EventLog(store.dir);
  focus = "workspace-a";
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

function apiFor(installedHandoffs?: () => Promise<ReadonlySet<string>>, projectProblems?: Parameters<typeof createApi>[0]["projectProblems"],
  more: Partial<Parameters<typeof createApi>[0]> = {}) {
  const projects = ["a", "b"].map((id) => ({ id, name: id, path: join(root, id), hostId: "local", kind: "folder" }));
  const workspaces: WorkspaceRow[] = projects.map(({ id, name, path }) => ({ id: `workspace-${id}`, name, path,
    kind: "folder", projectId: id, project: name, hostId: "local", branch: null }));
  const adapter = { focusedWorkspace: async () => focus ? { workspaceId: focus } : null, listWorkspaces: async () => workspaces,
    orca: { host: { call: async () => ({ projects }) }, storage: { get: async () => false } } } as unknown as OrcaAdapter;
  const deps = { adapter, store, workItems: items, eventLog: events };
  const approvalReads = createApprovalReads(deps, { clock: () => now, project: async (id) => ({ root: join(root, id), flows, settings }) });
  return createApi({ ...deps, settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [], approvalReads, installedHandoffs, projectProblems, ...more });
}

async function item(projectId: string, title: string) {
  return items.create({ projectId, title, source: "manual", kind: "feature", projectPath: join(root, projectId) }, earlier);
}

async function wait(projectId: string, kind: "flow-problems" | "stage-time") {
  const created = await item(projectId, kind);
  const stage = "qa";
  const flow = step({ at: earlier, projectId, itemId: created.id, settings, flows }, null,
    { type: "enter", receiptId: "seed", workstream: "development", block: stage, at: earlier }).state!;
  return items.setFlowState(created.id, { ...flow, awaiting: { kind: "escalation", code: kind, at: earlier, reason: kind } }, "escalated", earlier,
    { expectedRevision: 0, openVisit: { workstream: "development", stage } });
}

const automation = (projectId: string, action: "sweep-ran" | "handoff-fired" | "stall-nudged", at: string, meta: string) =>
  events.append({ projectId, kind: "automation", action, text: action, actor: "automation", meta }, at);

describe("factory summary", () => {
  it("agrees with actionable sidebar counts but includes Open-only escalations in the header strip", async () => {
    await item("a", "New intake");
    const flowProblems = await wait("a", "flow-problems");
    await wait("b", "stage-time");
    const shipped = await item("a", "Shipped");
    await items.setStatus(shipped.id, "shipped", now);
    await events.append({ kind: "conductor", action: "shipped", text: "Shipped", projectId: "a", itemId: shipped.id, actor: "conductor" }, later);
    await events.append({ kind: "conductor", action: "shipped", text: "Last week", projectId: "a", itemId: flowProblems.id, actor: "conductor" }, new Date(2026, 11, 6, 16).toISOString());
    const api = apiFor();
    const sidebar = await api.approvals({ actionableOnly: true });
    const summary = await api.factorySummary();
    expect(sidebar.cards).toEqual([]);
    expect(summary).toMatchObject({ scope: { projectId: "a" }, intake: 1, inFlight: 1, shippedThisWeek: 1, escalations: 1, waitingOnYou: sidebar.counts.waitingOnYou });
    expect(await api.factorySummary({ allProjects: true })).toMatchObject({ inFlight: 2, escalations: 2, waitingOnYou: 1 });
    expect(await api.factorySummary({ workspacePath: join(root, "b") })).toMatchObject({ scope: { projectId: "b" }, inFlight: 1, escalations: 1, waitingOnYou: 1, shippedThisWeek: 0 });
    focus = null;
    expect(await api.factorySummary()).toMatchObject({ scope: { reason: "no-focused-project" }, intake: 0, inFlight: 0, escalations: 0, waitingOnYou: 0, automations: [] });
  });

  it("selects each supported installed automation's latest qualified event rather than a neighboring project or a newer sweep", async () => {
    await automation("a", "handoff-fired", earlier, "A handoff");
    await automation("a", "sweep-ran", later, "A sweep");
    await automation("a", "handoff-fired", new Date(2026, 11, 8, 13).toISOString(), "Older backfilled handoff");
    await automation("b", "handoff-fired", now, "B handoff");
    await automation("b", "sweep-ran", now, "B sweep");
    await automation("a", "stall-nudged", earlier, "A nudge");
    await automation("b", "stall-nudged", now, "B nudge");
    events = new EventLog(store.dir);
    const api = apiFor(async () => new Set(["a"]));
    const focused = await api.factorySummary();
    expect(focused.automations).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Intake sweep", lastRunAt: later, nextAt: new Date(Date.parse(later) + settings.intake.sweepMinutes * 60_000).toISOString(), detail: "A sweep" }),
      expect.objectContaining({ name: "Stage hand-off", lastRunAt: earlier, nextAt: null, detail: "A handoff" }),
      expect.objectContaining({ name: "Stall watch", lastRunAt: earlier, detail: "1 nudge" }),
    ]));
    expect((await api.factorySummary({ allProjects: true })).automations).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Intake sweep", lastRunAt: now, detail: "B sweep" }),
      expect.objectContaining({ name: "Stage hand-off", lastRunAt: earlier, detail: "A handoff" }),
      expect.objectContaining({ name: "Stall watch", lastRunAt: now, detail: "1 nudge" }),
    ]));
    expect((await api.factorySummary({ projectId: "b" })).automations.map(({ name }) => name)).not.toContain("Stage hand-off");
    expect((await apiFor().factorySummary()).automations.map(({ name }) => name)).not.toContain("Stage hand-off");
  });

  it("shows a saved sweep that wrote no event, in the summary and on the Overview, instead of the older failure", async () => {
    const failedAt = new Date(2026, 11, 8, 15).toISOString();
    await events.append({ projectId: "a", kind: "automation", action: "sweep-ran", text: "Intake sweep ran", actor: "automation", meta: "Offline",
      data: { result: "error", reason: "network", claimed: 0, automation: "Intake sweep" } }, failedAt);
    const intake = new IntakeStore(store.dir);
    const api = apiFor(undefined, undefined, { sweepStates: () => intake.sweepStates() });
    const sweep = async () => (await api.factorySummary()).automations.find(({ name }) => name === "Intake sweep");
    expect(await sweep()).toMatchObject({ state: "error", lastRunAt: failedAt, reason: "network" });
    await intake.recordSweep("a", { at: later, result: "ran", reason: null });
    expect(await sweep()).toMatchObject({ state: "ran", lastRunAt: later, reason: null, detail: "Nothing new to route" });
    // The Overview reads the real clock.
    const ran = new Date().toISOString();
    await intake.recordSweep("a", { at: ran, result: "ran", reason: null });
    const overview = await api.boardOverview({ projectId: "a" });
    expect(overview.automation).toMatchObject({ state: "ran", lastRunAt: ran });
    expect(overview.edges.find(({ id }) => id === "tick")).toMatchObject({ lastAt: ran });
  });

  it("bounds its event queries with sweep-only history and still reports the latest sweep", async () => {
    await mkdir(join(store.dir, "events"), { recursive: true });
    const old = Array.from({ length: 2400 }, (_, i) => JSON.stringify({
      id: `2026-11-${String(i + 1).padStart(6, "0")}`, at: "2026-11-30T12:00:00.000Z",
      kind: "automation", action: "sweep-ran", text: "Old sweep", actor: "automation",
      projectId: "a", itemId: null, runId: null, meta: "", data: null,
    })).join("\n");
    await writeFile(join(store.dir, "events", "2026-11.jsonl"), `${old}\n`);
    await automation("a", "sweep-ran", later, "Recent sweep");
    await automation("a", "sweep-ran", new Date(2026, 11, 6, 16).toISOString(), "Backfilled old sweep");
    const list = vi.spyOn(events, "list");
    const result = await apiFor().factorySummary();
    expect(result.automations).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Intake sweep", detail: "Recent sweep" }),
      expect.objectContaining({ name: "Stall watch", lastRunAt: null, detail: "No nudges" }),
    ]));
    expect(list.mock.calls.filter(([query]) => query?.kind?.includes("automation"))).toHaveLength(0);
    const summaryCalls = list.mock.calls.filter(([query]) => query?.kind?.includes("conductor"));
    expect(summaryCalls).toHaveLength(1);
    expect(summaryCalls[0]?.[0]).toMatchObject({ since: new Date(2026, 11, 7).toISOString() });
  });

  it("retains the latest historical automation and handles later backfilled events", async () => {
    await automation("a", "sweep-ran", new Date(2026, 10, 29, 10).toISOString(), "Old sweep");
    const api = apiFor();
    expect((await api.factorySummary()).automations).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Intake sweep", detail: "Old sweep" }),
    ]));
    await automation("a", "sweep-ran", new Date(2026, 10, 28, 10).toISOString(), "Older backfill");
    expect((await api.factorySummary()).automations).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Intake sweep", detail: "Old sweep" }),
    ]));
    await automation("a", "sweep-ran", later, "New sweep");
    expect((await api.factorySummary()).automations).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Intake sweep", detail: "New sweep" }),
    ]));
  });

  it("ignores future automation events without losing the latest event before the summary time", async () => {
    await automation("a", "sweep-ran", later, "Current sweep");
    await automation("a", "sweep-ran", new Date(2026, 11, 9, 10).toISOString(), "Future sweep");
    const api = apiFor();
    expect((await api.factorySummary()).automations).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Intake sweep", detail: "Current sweep" }),
    ]));
  });

  it("reports one project's unreadable factory.json and still counts the others", async () => {
    await wait("a", "flow-problems");
    await wait("b", "stage-time");
    await automation("a", "sweep-ran", later, "A sweep");
    await mkdir(join(root, "b", ".conductor"), { recursive: true });
    await writeFile(join(root, "b", ".conductor", "factory.json"), "{ not json");
    const api = apiFor();
    const all = await api.factorySummary({ allProjects: true });
    expect(all).toMatchObject({ inFlight: 2, escalations: 2, waitingOnYou: 1 });
    expect(all.problems).toEqual([expect.stringContaining("Project b:")]);
    expect(all.automations).toEqual(expect.arrayContaining([expect.objectContaining({ name: "Intake sweep", lastRunAt: later })]));
    const healthy = await api.factorySummary({ projectId: "a" });
    expect(healthy.problems).toBeUndefined();
    expect((await api.factorySummary({ projectId: "b" })).problems).toEqual([expect.stringContaining("Project b:")]);
  });

  it("lists a project the engine skips, once, and leaves out one that has its own problem line", async () => {
    const problems = new ProjectProblems();
    problems.set("a", "root-missing", "The checkout moved.", now);
    problems.set("b", "settings-unreadable", "Factory settings are not valid JSON.", now);
    await mkdir(join(root, "b", ".conductor"), { recursive: true });
    await writeFile(join(root, "b", ".conductor", "factory.json"), "{ not json");
    const api = apiFor(undefined, problems);
    const all = await api.factorySummary({ allProjects: true });
    expect(all.problems).toEqual([expect.stringContaining("Project a: the engine skips it (root-missing)"), expect.stringMatching(/^Project b: (?!the engine)/)]);
    expect((await api.factorySummary({ projectId: "b" })).problems).toHaveLength(1);
  });
});
