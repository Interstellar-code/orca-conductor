import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { addTasks, createRun, endRun } from "../src/shared/collab";
import type { FactoryEvent, WorkItem } from "../src/shared/work-items";
import { UITEST_DEFAULTS } from "../src/shared/uitest";
import { deletedNote } from "../src/ui/evidence/model";
import { boardActivity } from "../src/worker/board-activity-api";
import { createEvidenceStore, createEvidenceSweeper } from "../src/worker/evidence";
import { createEvidenceApi } from "../src/worker/evidence-api";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import type { ArchiveRow } from "../src/shared/board-views";
import { createBoardArchiveApi, type BoardArchiveDeps } from "../src/worker/board-archive-api";

function entry(id: string, title: string, endedAt: string, team: string, outcome: ArchiveRow["outcome"]): ArchiveRow {
  return { id, title, endedAt, team, outcome, status: "closed", archived: false, mode: "team", outcomeBy: "lead", endReason: "lead-closed", createdAt: endedAt, updatedAt: endedAt, leadAgentId: "lead", projectId: "project", projectPath: null, projectName: null, tasks: { done: 0, total: 0 }, members: { total: 0, working: 0, attention: 0, failed: 0 },
    itemId: null, itemLabel: null, itemTitle: null, itemRuns: 0, workstream: null, stage: null, followUpOf: null, notes: "", round: 0, rounds: 0 };
}

function archiveList(rows: ArchiveRow[]) {
  return createBoardArchiveApi({
    rows: async () => rows, row: async () => null, journey: async () => [],
    member: () => null, rawRun: async () => null, lead: () => null, workspaceExists: () => false,
    item: async () => null, events: async () => [], liveRuns: async () => [], resolveProject: async () => "project",
  }).archiveRuns;
}

async function evidenceFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "archive-evidence-")));
  onTestFinished(async () => { vi.restoreAllMocks(); await rm(root, { force: true, recursive: true }); });
  const dir = join(root, "ns"), runId = "R00000001", projectId = "project";
  const old = "2026-01-01T12:00:00.000Z", now = "2026-07-14T12:00:00.000Z";
  const row = entry(runId, "QA", old, "team", null);
  const run = endRun(addTasks(createRun({ id: runId, leadAgentId: "lead", workspaceId: "ws", mode: "team", title: "QA", now: old }),
    [{ title: "First", role: "ui" }, { title: "Second" }], "lead", old).run, { now: old, endReason: "lead-closed" });
  run.projectId = projectId;
  run.uiLedger = { attempts: [{ taskId: "T2", check: 1, retired: true }, { taskId: "T3", check: 1, retired: true }], resolutions: [], outbox: [] };
  const items = new WorkItems(dir, { stateRoot: root });
  const store = new Store(dir);
  await store.load();
  await store.create(run);
  await store.archiveRun(runId);
  async function boot() {
    const store = new Store(dir);
    await store.load();
    const events = new EventLog(dir, { stateRoot: root });
    const writer = new FactoryWriter(items, events, () => now);
    const evidence = createEvidenceStore({ root: dir, clock: () => new Date(old), log: vi.fn() });
    const history = async () => (await events.list({ runId })).events;
    const api = createEvidenceApi(store, history, evidence);
    const archive = createBoardArchiveApi({ rows: async () => [row], row: async () => row, journey: async () => [],
      rawRun: async () => await store.readArchived(runId) ?? null, member: () => null, lead: () => null, workspaceExists: () => false,
      item: async () => null, events: history, liveRuns: async () => [], resolveProject: async () => projectId, evidence: api.view });
    const activity = boardActivity({ eventLog: events, store, workItems: items, resolveProject: async () => projectId, approvalCards: async () => new Map() });
    const sweep = (period: "30" | "90" | "keep") => createEvidenceSweeper({ store, evidence, stateRoot: root, clock: () => now, log: vi.fn(),
      eventLog: writer, project: async () => ({ root, projectId }), period: async () => period });
    const detail = () => archive.archiveDetail({ runId });
    async function both() {
      const report = await api.handlers.runEvidence({ runId });
      expect((await detail())?.evidence).toEqual(report);
      return report;
    }
    return { evidence, writer, sweep, detail, both, activity, api, archive };
  }
  return { root, dir, runId, projectId, run, boot, old, now, row };
}

it("keeps persisted Jev decisions in run detail and Markdown after disconnect and restart", async () => {
  const { boot, runId, projectId, old, now } = await evidenceFixture();
  const first = await boot();
  const decision = { kind: "decision", actor: "jev", action: "jev-below-threshold", projectId, runId,
    text: "UI check: Pass", data: { decisionId: "d", point: "uicheck", answer: "pass", score: 0.62, outcome: "sent-to-you" } } as const;
  await first.writer.recordOnce("other", { ...decision, runId: "R00000002", text: "Other run" }, old);
  await first.writer.recordOnce("decision", decision, old);
  await first.writer.recordOnce("gate", { projectId, runId, kind: "you", actor: "user", action: "gate-approved", text: "Owner gate" }, old);
  const rows = (await first.detail())?.decisions;
  expect(rows).toEqual([{ at: old, by: "you", text: "Owner gate", result: "approved" },
    { at: old, by: "jev", text: decision.text, score: 0.62, outcome: "sent-to-you", result: "unsure" }]);
  await first.writer.recordOnce("disconnect", { projectId, kind: "you", actor: "user", action: "jev-disconnected", text: "Disconnected" }, now);
  const restarted = await boot();
  expect((await restarted.detail())?.decisions).toEqual(rows);
  const { text } = await restarted.archive.archiveExport({ runId, format: "markdown" });
  expect(text).toContain("UI check: Pass (by Jev · 0.62 · unsure)");
  expect(text).toContain("Owner gate: approved (by you)");
  expect(text).not.toContain("Other run");
});

it.each(["30", "90"] as const)("retains attempts and the original %s-day notice across evidence deletion and restart", async period => {
  const { boot, root, dir, projectId, runId, old, now } = await evidenceFixture();
  const first = await boot();
  const settings = { ...structuredClone(UITEST_DEFAULTS), evidence: { ...UITEST_DEFAULTS.evidence, recording: true } };
  async function seed(taskId: string, check: number, label: string, clip = false) {
    const file = join(root, clip ? "clip.webm" : `${label}.png`);
    await writeFile(file, clip ? Buffer.from("1a45dfa39f4282847765626d", "hex")
      : Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
    await first.evidence.add({ runId, projectId, taskId, check, worktree: root, settings, role: "ui" },
      { action: "add", file, attempt: "own", label, ...(clip ? { seconds: 2, failed: true } : {}) });
  }
  await seed("T1", 1, "First"); await seed("T1", 1, "Clip", true);
  await seed("T1", 2, "Retry"); await seed("T1", 2, "Other");
  await seed("T2", 1, "Second"); await seed("T3", 1, "Retired");
  for (const [taskId, check, screenshotCount, action] of [
    ["T1", 1, 1, "ui-check-sent-back"], ["T1", 2, 2, "ui-check-passed"], ["T2", 1, 1, "ui-check-passed"],
    ["T4", 1, 0, "ui-check-passed"], ["T5", 1, null, "ui-check-sent-back"],
  ] as const) {
    await first.writer.recordOnce(`${taskId}-${check}`, { kind: "you", actor: "user", action, text: "Review", projectId, runId,
      data: { taskId, check, ...(screenshotCount === null ? {} : { screenshotCount, resolutionGeneration: 1 }) } }, old);
  }
  const before = await first.both();
  expect(before.checks).toMatchObject([
    { taskId: "T1", check: 1, verdict: "sent-back", total: 1, recording: { id: "E2", seconds: 2 }, items: [{ label: "First" }] },
    { taskId: "T1", check: 2, verdict: "passed", total: 2, historicalCount: 2 },
    { taskId: "T2", check: 1, retired: true, verdict: "passed", total: 1, items: [{ label: "Second" }] },
    { taskId: "T3", check: 1, retired: true, verdict: null, by: null, total: 1, items: [{ label: "Retired" }] },
    { taskId: "T4", historicalCount: 0 }, { taskId: "T5", verdict: "sent-back", historicalCount: null },
  ]);
  expect((await first.detail())?.decisions).toEqual([]);
  await rm(join(dir, "evidence", runId, "E4.png"));
  expect((await first.both()).checks[1]).toMatchObject({ total: 1, historicalCount: 2, items: [{ label: "Retry" }] });
  if (period === "30") vi.spyOn(first.writer, "recordOnce").mockRejectedValueOnce(new Error("interrupted"));
  await first.sweep(period).run(now);
  const restarted = await boot();
  if (period === "30") {
    expect((await restarted.both()).deletedOn).toBeNull();
    await restarted.sweep("keep").recover();
  }
  const after = await restarted.both();
  expect(after.deletedPeriod).toBe(period);
  expect(deletedNote(after)).toBe(`Deleted on 14 Jul: Settings › Archive deletes screenshots after ${period} days.`);
  expect(after.checks).toEqual(before.checks.map(check => ({ ...check, items: [], total: 0, recording: null })));
  const { rows } = await restarted.activity({ projectId });
  expect(rows.map(row => row.text)).toContain("UI check passed · 2 screenshots");
  expect(rows.map(row => row.text)).toContain("UI check sent back to ui");
  vi.spyOn(restarted.evidence, "index").mockRejectedValue(new Error("broken"));
  expect((await restarted.both()).problem).toBe("Could not read this run's evidence");
  expect((await restarted.detail())?.row.title).toBe("QA");
});

it("rejects bad identities, folds legacy and delayed resolutions and honors the committed Undo before its audit", async () => {
  const { runId, run, old, row, boot } = await evidenceFixture();
  const event = (data: FactoryEvent["data"], patch: Partial<FactoryEvent> = {}): FactoryEvent => ({
    id: "2026-01-000001", at: old, kind: "you", action: "ui-check-passed", actor: "user", text: "Pass",
    itemId: null, projectId: "project", runId, meta: "", data, ...patch,
  });
  const key = { taskId: "T1", check: 1 };
  const legacy = event(key);
  const prior = event({ ...key, resolutionGeneration: 1, decisionId: "d", screenshotCount: 4 }, { actor: "jev" });
  const replacement = event({ ...key, resolutionGeneration: 2, screenshotCount: 3 }, { action: "ui-check-sent-back" });
  const undo = event({ decisionId: "d" }, { kind: "decision", action: "jev-undone" });
  const events = [event({ ...key, check: "1" }), event({ taskId: 1, check: 1 }), event({ check: 1 }),
    event({ ...key, check: 0 }), event({ ...key, resolutionGeneration: 9 }, { runId: "R00000002" }), legacy];
  async function read() {
    const { api } = await boot();
    const archive = createBoardArchiveApi({ rows: async () => [row], row: async () => row, journey: async () => [],
      rawRun: async () => run, member: () => null, lead: () => null, workspaceExists: () => false,
      item: async () => null, events: async () => events, liveRuns: async () => [], resolveProject: async () => "project", evidence: api.view });
    const report = await api.view(run, events);
    expect((await archive.archiveDetail({ runId }))?.evidence).toEqual(report);
    expect(report.checks.map(check => check.taskId)).toEqual(["T1", "T2", "T3"]);
    return report.checks[0];
  }
  expect(await read()).toMatchObject({ verdict: "passed", by: "user", historicalCount: null });
  events.unshift(prior);
  expect(await read()).toMatchObject({ verdict: "passed", by: null, historicalCount: 4 });
  run.tasks[0].uiCheck = { state: "waiting", role: "ui", check: 1, since: old, evidenceCount: 4, resolutionGeneration: 1,
    undoneResolution: { decisionId: "d", resolutionGeneration: 1 } };
  expect(await read()).toMatchObject({ verdict: null, by: null, historicalCount: null });
  events.unshift(replacement);
  const expected = { verdict: "sent-back", by: "user", historicalCount: 3 };
  expect(await read()).toMatchObject(expected);
  delete run.tasks[0].uiCheck;
  events.unshift(undo, prior);
  expect(await read()).toMatchObject(expected);
  events.splice(0, events.length, prior, undo);
  expect(await read()).toMatchObject({ verdict: null, historicalCount: null });
});

describe("board archive", () => {
  it("filters across all fetched pages before paginating and keeps facets unfiltered", async () => {
    const entries = [entry("a", "First", "2026-01-01T00:00:00Z", "Alpha", "done"), entry("b", "Second", "2026-01-02T00:00:00Z", "Beta", "failed"), entry("c", "Third", "2026-01-03T00:00:00Z", "Alpha", "done")];
    const archiveRuns = archiveList(entries);
    const first = await archiveRuns({ team: "Alpha", limit: 1 });
    expect(first.rows.map(row => row.id)).toEqual(["c"]);
    expect(first.total).toBe(2);
    expect(first.facets.teams).toEqual([{ title: "Alpha", count: 2 }, { title: "Beta", count: 1 }]);
    const second = await archiveRuns({ team: "Alpha", limit: 1, cursor: first.nextCursor! });
    expect(second.rows.map(row => row.id)).toEqual(["a"]);
    expect(second.nextCursor).toBeNull();
    const cursor = first.nextCursor!;
    await expect(archiveRuns({ team: "Alpha", sort: "oldest", cursor })).rejects.toThrow("Invalid archive cursor");
    await expect(archiveRuns({ team: "Alpha", allProjects: true, cursor })).rejects.toThrow("Invalid archive cursor");
    await expect(archiveRuns({ cursor })).rejects.toThrow("Invalid archive cursor");
    entries.splice(entries.findIndex(({ id }) => id === "c"), 1);
    expect((await archiveRuns({ team: "Alpha", cursor })).rows.map(row => row.id)).toEqual(["a"]);
    expect((await archiveRuns({ q: "second" })).rows.map(row => row.id)).toEqual(["b"]);
  });
  it("sorts and pages legacy archive dates at UTC midnight without losing fractional ordering", async () => {
    const archiveRuns = archiveList([
      { ...entry("legacy", "Legacy", "2026-01-02", "Alpha", "done"), archived: true },
      entry("offset", "Same midnight", "2026-01-01T19:00:00-05:00", "Alpha", "done"),
      entry("later", "Later", "2026-01-02T00:00:00.0009Z", "Alpha", "done"),
      entry("sooner", "Sooner", "2026-01-02T00:00:00.0001Z", "Alpha", "done"),
      { ...entry("older", "Created yesterday", "2026-01-01", "Alpha", "done"), endedAt: "invalid" },
      entry("undated", "Unknown date", "invalid", "Alpha", "done"),
    ]);
    const first = await archiveRuns({ endedAfter: "2026-01-02", sort: "oldest", limit: 1 });
    expect(first.rows.map(row => row.id)).toEqual(["legacy"]);
    expect(first.total).toBe(4);
    const second = await archiveRuns({ endedAfter: "2026-01-02T00:00:00Z", sort: "oldest", cursor: first.nextCursor! });
    expect(second.rows.map(row => row.id)).toEqual(["offset", "sooner", "later"]);
    expect((await archiveRuns()).rows.map(row => row.id)).toEqual(["later", "sooner", "offset", "legacy", "older", "undated"]);
    const unfiltered = await archiveRuns({ sort: "oldest", limit: 1 });
    expect(unfiltered.rows.map(row => row.id)).toEqual(["undated"]);
    expect((await archiveRuns({ sort: "oldest", cursor: unfiltered.nextCursor! })).rows.map(row => row.id)).toEqual(["older", "legacy", "offset", "sooner", "later"]);
  });
  it("rejects cross-project detail and exports before reading run contents", async () => {
    const deps: BoardArchiveDeps = {
      rows: async () => [], row: async (_id, projectId) => projectId === "project-b" ? entry("b", "Private", "2026-01-02T00:00:00Z", "Beta", "done") : null,
      journey: async () => [], member: () => { throw new Error("unexpected detail"); },
      rawRun: async () => { throw new Error("unexpected contents read"); }, item: async () => null,
      lead: () => { throw new Error("unexpected lead read"); }, workspaceExists: () => false,
      events: async () => [], liveRuns: async () => [], resolveProject: async id => id ?? "project-a",
    };
    const api = createBoardArchiveApi(deps);
    expect(await api.archiveDetail({ runId: "b", projectId: "project-a" })).toBeNull();
    await expect(api.archiveExport({ runId: "b", projectId: "project-a", format: "json" })).rejects.toThrow("Run not found");
    await expect(api.archiveExport({ runId: "b", projectId: "project-a", format: "markdown" })).rejects.toThrow("Run not found");
  });
  it("reports historical lead metadata and checks the item's current lifecycle before offering actions", async () => {
    const run = { ...createRun({ id: "original", leadAgentId: "lead", workspaceId: "w", mode: "team", title: "Closed", now: "2026-01-01T00:00:00Z" }),
      status: "closed" as const, itemId: "W000001", projectId: "project" };
    const row = { ...entry(run.id, run.title, run.createdAt, "Team", "done"), itemId: run.itemId,
      itemLabel: "#1", itemTitle: "Closed", itemRuns: 1, workstream: null, stage: null, followUpOf: null, notes: "", round: 1, rounds: 1 };
    let item: WorkItem | null = { id: run.itemId, projectId: run.projectId, status: "ended", flow: null, visits: [{ runId: run.id }] } as WorkItem;
    let live: ReturnType<typeof createRun>[] = [];
    let workspaceExists = true;
    let unreadable = false;
    let journeyUnavailable = false;
    const reopened: string[] = [];
    let launches = 0;
    let holdReads = false;
    let reads = 0;
    let enterFirst!: () => void;
    let enterOverlap!: () => void;
    let releaseFirst!: () => void;
    let releaseOverlap!: () => void;
    const firstEntered = new Promise<void>(resolve => { enterFirst = resolve; });
    const overlapEntered = new Promise<void>(resolve => { enterOverlap = resolve; });
    const firstRead = new Promise<void>(resolve => { releaseFirst = resolve; });
    const overlapRead = new Promise<void>(resolve => { releaseOverlap = resolve; });
    const api = createBoardArchiveApi({
      reopen: async (target) => { reopened.push(target.runId); return { ok: true }; },
      followUp: async () => { launches++; return { ok: true, terminalId: "follow-up" }; },
      rows: async () => [row], row: async () => row,
      journey: async () => { if (journeyUnavailable) throw new Error("archive index unavailable"); return [row]; },
      rawRun: async () => run, member: () => null,
      lead: () => ({ agent: "claude-code", model: "opus", path: "/checkout", projectId: "project" }),
      workspaceExists: () => workspaceExists,
      item: async () => {
        if (holdReads) {
          if (++reads === 1) { enterFirst(); await firstRead; }
          else { enterOverlap(); await overlapRead; }
        }
        if (unreadable) throw new Error("unreadable item");
        return item;
      },
      events: async () => [], liveRuns: async () => live, resolveProject: async () => "project",
    });
    const read = () => api.archiveDetail({ runId: run.id });
    expect(await read()).toMatchObject({ lead: { agent: "claude-code", model: "opus" }, followUp: { ok: true }, reopen: { ok: true } });
    expect(await api.archiveReopen({ runId: run.id })).toEqual({ ok: true });
    expect(reopened).toEqual([run.id]);
    holdReads = true;
    const first = api.archiveFollowUp({ runId: run.id });
    await firstEntered;
    const overlap = api.archiveFollowUp({ runId: run.id, allProjects: true });
    // If the second request enters its read, hold it until the first launch has already finished.
    await Promise.race([overlap, overlapEntered]);
    releaseFirst();
    expect(await first).toEqual({ ok: true, terminalId: "follow-up" });
    holdReads = false;
    releaseOverlap();
    expect(await overlap).toMatchObject({ ok: false, reason: "busy" });
    expect(launches).toBe(1);
    workspaceExists = false;
    expect(await read()).toMatchObject({ followUp: { ok: false, reason: "workspace-gone" }, reopen: { ok: true } });
    expect(await api.archiveFollowUp({ runId: run.id })).toMatchObject({ ok: false, reason: "workspace-gone" });
    workspaceExists = true;
    expect(await api.archiveFollowUp({ runId: run.id })).toEqual({ ok: true, terminalId: "follow-up" });
    item = { ...item, status: "working" };
    live = [{ ...run, id: "next", status: "active" }];
    expect(await read()).toMatchObject({ now: { kind: "live", runId: "next" }, followUp: { ok: false, reason: "item-live" }, reopen: { ok: false, reason: "item-live" } });
    expect(await api.archiveReopen({ runId: run.id })).toMatchObject({ ok: false, reason: "item-live" });
    expect(reopened).toEqual([run.id]);
    live = [];
    item = { ...item, status: "ended", visits: [{ runId: "newer" }] } as WorkItem;
    expect(await read()).toMatchObject({ followUp: { ok: false, reason: "item-moved" }, reopen: { ok: false, reason: "item-moved" } });
    item = { ...item, status: "shipped" };
    expect(await read()).toMatchObject({ followUp: { ok: false, reason: "item-shipped" }, reopen: { ok: false, reason: "item-shipped" } });
    item = null;
    expect(await read()).toMatchObject({ now: { kind: "gone" }, followUp: { ok: true }, reopen: { ok: false, reason: "item-gone" } });
    unreadable = true;
    journeyUnavailable = true;
    expect(await read()).toMatchObject({ now: null, journey: [], problems: [expect.objectContaining({ part: "item" }), expect.objectContaining({ part: "journey" })],
      followUp: { ok: false, reason: "item-unavailable" }, reopen: { ok: false, reason: "item-unavailable" } });
  });
});
