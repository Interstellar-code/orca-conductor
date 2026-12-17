import { describe, expect, it } from "vitest";
import { createBoardRunsApi, projectDirectRuns, type BoardRunsDeps } from "../src/worker/board-runs-api";
import type { RunDetail, RunListEntry } from "../src/shared/views";
import type { LeadSession } from "../src/worker/store";
import { runWaitingOnChecks } from "./fixtures/factory-run-view";

const now = Date.parse("2026-12-08T17:00:00Z");
function entry(id: string, projectId: string | null, endedAt: string | null, createdAt = "2026-12-08T12:00:00Z"): RunListEntry {
  return { id, projectId, endedAt, createdAt, updatedAt: createdAt, leadAgentId: `lead-${id}`, archived: false,
    mode: "team", title: id, status: endedAt ? "closed" : "active", outcome: null, outcomeBy: null, endReason: null,
    team: "Web", projectPath: "/repo", projectName: "Repo", tasks: { done: 1, total: 2 },
    members: { total: 1, working: 1, attention: 0, failed: 0 } };
}
function lead(id: string, projectId: string, brief = false): LeadSession {
  return { terminalId: id, projectId, projectName: "Repo", workspaceId: null, path: "/repo", source: { kind: "inline" },
    team: { name: "Web" } as LeadSession["team"], mode: null, locked: null, roles: [], agentSessionId: null,
    createdAt: "2026-12-08T15:00:00Z", endedAt: null,
    brief: brief ? { brief: { title: "Brief" }, confirmedBy: undefined } as LeadSession["brief"] : null };
}
function setup(entries: RunListEntry[], leads: LeadSession[] = [], details: Record<string, RunDetail> = {}, overrides: Partial<BoardRunsDeps> = {}) {
  const deps: BoardRunsDeps = {
    runs: async (query) => {
      if (query.status === undefined || (query.status === "closed" && query.endedAfter === undefined)) {
        throw new Error("Unbounded history should not be read by Runs.");
      }
      const matching = entries.filter(row => (!query.projectId || row.projectId === query.projectId)
        && row.status === query.status && (!query.endedAfter || (row.endedAt !== null && Date.parse(row.endedAt) >= Date.parse(query.endedAfter))));
      const offset = Number(query.cursor ?? 0);
      return { entries: matching.slice(offset, offset + 2), total: matching.length, nextCursor: offset + 2 < matching.length ? String(offset + 2) : null };
    },
    runEntry: async (runId, projectId) => entries.find(row => row.id === runId && (projectId === undefined || row.projectId === projectId)) ?? null,
    runDetail: async ({ runId }) => details[runId] ?? null,
    leadsWithoutRuns: async () => leads.filter(value => !entries.some(row => row.leadAgentId === value.terminalId)),
    lead: async (leadId) => leads.find(value => value.terminalId === leadId),
    resolveProject: async ({ projectId }) => projectId ?? "A",
    worktreeExists: async (path) => path === "/repo",
    openWorktree: async () => { throw new Error("Unexpected attempt to open a worktree."); },
    now: () => now,
    ...overrides,
  };
  return createBoardRunsApi(deps);
}

describe("board runs reads", () => {
  it("scopes starting leads, includes recent runs across pages, and orders live before ended", async () => {
    const rows = [entry("old", "A", "2026-12-07T16:59:59Z"), entry("recent", "A", "2026-12-08T16:00:00Z"),
      entry("live", "A", null), entry("other", "B", null), entry("boundary", "A", "2026-12-07T17:00:00Z")];
    const api = setup(rows, [lead("starting", "A", true), lead("lead-live", "A"), lead("lead-old", "A"), lead("elsewhere", "B")]);
    expect((await api.boardRuns({ projectId: "A" })).map(row => [row.id, row.status])).toEqual([
      ["lead:starting", "needs"], ["live", "working"], ["recent", "ended"], ["boundary", "ended"],
    ]);
    expect((await api.boardRuns({ allProjects: true })).map(row => row.id)).toContain("other");
    expect(await api.boardRuns({ projectId: "A", filter: "needs" })).toEqual([
      expect.objectContaining({ id: "lead:starting", leadId: "starting", briefCardId: "brief:starting" }),
    ]);
  });

  it("keeps a factory-starting lead in Runs but out of direct runs", async () => {
    const factory = { ...lead("factory", "A", true), factory: { itemId: "W000001", blockId: "build", briefDigest: "digest" } };
    const api = setup([], [factory, lead("direct", "A", true)]);
    const rows = await api.boardRuns({ projectId: "A" });
    expect(rows).toMatchObject([
      { id: "lead:factory", kind: "starting", status: "needs", factory: null, factoryStarted: true },
      { id: "lead:direct", kind: "starting", status: "needs", briefCardId: "brief:direct" },
    ]);
    expect(projectDirectRuns(rows).map(({ id }) => id)).toEqual(["lead:direct"]);
  });

  it("does not list a starting lead beside a run recorded during the read", async () => {
    const starting = lead("lead-direct", "A", true);
    const api = setup([entry("direct", "A", null)], [], {}, { leadsWithoutRuns: async () => [starting] });
    expect(projectDirectRuns(await api.boardRuns({ projectId: "A" })).map(({ id }) => id)).toEqual(["direct"]);
  });

  it("counts only the closed visit that still awaits checks as Working", async () => {
    const earlier = { ...entry("earlier", "A", "2026-12-08T14:00:00Z"), factory: { ...runWaitingOnChecks, waitingOn: null } };
    const latest = { ...entry("latest", "A", "2026-12-08T15:00:00Z"), factory: runWaitingOnChecks };
    const api = setup([earlier, latest]);
    expect((await api.boardRuns({ projectId: "A" })).map(({ id, status }) => [id, status])).toEqual([["latest", "waiting"], ["earlier", "ended"]]);
    expect((await api.boardRuns({ projectId: "A", filter: "working" })).map(({ id }) => id)).toEqual(["latest"]);
  });

  it("shows a run once as ended when it closes between list reads", async () => {
    const active = entry("closing", "A", null);
    const closed = entry("closing", "A", "2026-12-08T16:00:00Z");
    const api = setup([], [], {}, {
      runs: async (query) => ({ entries: [query.status === "closed" ? closed : active], total: 1, nextCursor: null }),
    });
    expect((await api.boardRuns()).map(({ id, status }) => [id, status])).toEqual([["closing", "ended"]]);
  });

  it("preserves project identity and reports oldest attention with its latest question", async () => {
    const run = entry("run", "B", null);
    const detail = { id: "run", status: "active", members: [
      { agentId: "a", title: "UI", role: "ui", state: "attention", retired: false, dispatchedAt: "2026-12-08T12:00:00Z" },
    ], posts: [{ agentId: "a", kind: "question", text: "Which?", seq: 3 }] } as RunDetail;
    const detailReads: string[] = [];
    const api = setup([run], [lead("lead-run", "B")], {}, {
      runs: async () => { throw new Error("Unrelated runs should not be read for detail."); },
      runDetail: async ({ runId }) => { detailReads.push(runId); return detail; },
    });
    expect(await api.boardRunInfo({ runId: "run", projectId: "B" })).toMatchObject({ runId: "run", projectId: "B", worktreePath: "/repo", worktreeExists: true, ask: { agentId: "a", question: "Which?" } });
    expect(await api.boardRunInfo({ runId: "run", projectId: "A" })).toBeNull();
    expect(detailReads).toEqual(["run"]);
    expect(await api.boardRunDetail({ runId: "run", projectId: "A" })).toBeNull();
    expect(await api.boardRunDetail({ runId: "missing", allProjects: true })).toBeNull();
    expect(detailReads).toEqual(["run"]);
    expect(await api.boardRunDetail({ runId: "run", allProjects: true })).toBe(detail);
    expect(detailReads).toEqual(["run", "run"]);
  });

  it("opens only the stored worktree for a run in scope", async () => {
    const opened: [string, string | null][] = [];
    const api = setup([entry("owned", "B", null), { ...entry("gone", "B", null), projectPath: "/gone" },
      { ...entry("legacy", "B", null), projectPath: null }], [lead("starting", "B")], {}, {
      openWorktree: async (path, leadId) => { opened.push([path, leadId]); return true; },
    });
    expect(await api.openRunWorktree({ runId: "owned", projectId: "B" })).toEqual({ ok: true, opened: true, path: "/repo" });
    expect(await api.openRunWorktree({ runId: "lead:starting", projectId: "B" })).toEqual({ ok: true, opened: true, path: "/repo" });
    expect(await api.openRunWorktree({ runId: "lead:starting", projectId: "A" })).toMatchObject({ ok: false });
    expect(await api.openRunWorktree({ runId: "owned", projectId: "A" })).toMatchObject({ ok: false });
    expect(await api.openRunWorktree({ runId: "legacy", projectId: "B" })).toMatchObject({ ok: false });
    expect(await api.openRunWorktree({ runId: "gone", projectId: "B" })).toEqual({ ok: false, error: "The worktree is gone: /gone" });
    await expect(api.openRunWorktree({ runId: "owned", projectId: "B", path: "/wrong" } as never)).rejects.toThrow();
    expect(opened).toEqual([["/repo", "lead-owned"], ["/repo", "starting"]]);
  });

  it("returns the path without claiming to open a checkout Orca could not show", async () => {
    const api = setup([entry("owned", "B", null)], [], {}, { openWorktree: async () => false });
    expect(await api.openRunWorktree({ runId: "owned", projectId: "B" })).toEqual({ ok: true, opened: false, path: "/repo" });
  });

  it("rejects malformed or contradictory selectors and run ids", async () => {
    const api = setup([]);
    await expect(api.boardRuns({ allProjects: true, projectId: "A" })).rejects.toThrow();
    await expect(api.boardRuns({ filter: "bad" } as never)).rejects.toThrow();
    await expect(api.boardRunInfo({ runId: "" })).rejects.toThrow();
    await expect(api.boardRunInfo({ runId: "r", unexpected: true } as never)).rejects.toThrow();
  });
});
