import { describe, expect, it } from "vitest";
import { createRun } from "../src/shared/collab";
import type { WorkItem } from "../src/shared/work-items";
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
