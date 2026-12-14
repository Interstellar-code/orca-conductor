import { describe, expect, it } from "vitest";
import type { RunListEntry } from "../src/shared/views";
import { createBoardArchiveApi, type BoardArchiveDeps } from "../src/worker/board-archive-api";

function entry(id: string, title: string, endedAt: string, team: string, outcome: RunListEntry["outcome"]): RunListEntry {
  return { id, title, endedAt, team, outcome, status: "closed", archived: false, mode: "team", outcomeBy: "lead", endReason: "lead-closed", createdAt: endedAt, updatedAt: endedAt, leadAgentId: "lead", projectId: "project", projectPath: null, projectName: null, tasks: { done: 0, total: 0 }, members: { total: 0, working: 0, attention: 0, failed: 0 } };
}

describe("board archive", () => {
  it("filters across all fetched pages before paginating and keeps facets unfiltered", async () => {
    const entries = [entry("a", "First", "2026-01-01T00:00:00Z", "Alpha", "done"), entry("b", "Second", "2026-01-02T00:00:00Z", "Beta", "failed"), entry("c", "Third", "2026-01-03T00:00:00Z", "Alpha", "done")];
    const deps: BoardArchiveDeps = {
      rows: async () => entries.map(row => ({ ...row, itemId: null, itemLabel: null, itemTitle: null, itemRuns: 0, workstream: null, stage: null, followUpOf: null, notes: "", round: 0, rounds: 0 })),
      row: async () => null, journey: async () => [],
      runDetail: async () => null, rawRun: async () => null, item: async () => null, events: async () => [], liveRuns: async () => [], resolveProject: async () => "project",
    };
    const api = createBoardArchiveApi(deps);
    const first = await api.archiveRuns({ team: "Alpha", limit: 1 });
    expect(first.rows.map(row => row.id)).toEqual(["c"]);
    expect(first.total).toBe(2);
    expect(first.facets.teams).toEqual([{ title: "Alpha", count: 2 }, { title: "Beta", count: 1 }]);
    const second = await api.archiveRuns({ team: "Alpha", limit: 1, cursor: first.nextCursor! });
    expect(second.rows.map(row => row.id)).toEqual(["a"]);
    expect(second.nextCursor).toBeNull();
    expect((await api.archiveRuns({ q: "second" })).rows.map(row => row.id)).toEqual(["b"]);
  });
  it("rejects cross-project detail and exports before reading run contents", async () => {
    const deps: BoardArchiveDeps = {
      rows: async () => [], row: async (_id, projectId) => projectId === "project-b" ? { ...entry("b", "Private", "2026-01-02T00:00:00Z", "Beta", "done"), itemId: null, itemLabel: null, itemTitle: null, itemRuns: 0, workstream: null, stage: null, followUpOf: null, notes: "", round: 0, rounds: 0 } : null,
      journey: async () => [], runDetail: async () => { throw new Error("unexpected detail"); },
      rawRun: async () => { throw new Error("unexpected contents read"); }, item: async () => null,
      events: async () => [], liveRuns: async () => [], resolveProject: async id => id ?? "project-a",
    };
    const api = createBoardArchiveApi(deps);
    expect(await api.archiveDetail({ runId: "b", projectId: "project-a" })).toBeNull();
    await expect(api.archiveExport({ runId: "b", projectId: "project-a", format: "json" })).rejects.toThrow("Run not found");
    await expect(api.archiveExport({ runId: "b", projectId: "project-a", format: "markdown" })).rejects.toThrow("Run not found");
  });
});
