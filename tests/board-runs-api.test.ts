import { describe, expect, it } from "vitest";
import { createBoardRunsApi, type BoardRunsDeps } from "../src/worker/board-runs-api";
import type { RunDetail, RunListEntry } from "../src/shared/views";
import type { LeadSession } from "../src/worker/store";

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
function setup(entries: RunListEntry[], leads: LeadSession[] = [], details: Record<string, RunDetail> = {}) {
  const deps: BoardRunsDeps = {
    runs: async (query) => {
      const matching = entries.filter(row => !query.projectId || row.projectId === query.projectId);
      const offset = Number(query.cursor ?? 0);
      return { entries: matching.slice(offset, offset + 2), total: matching.length, nextCursor: offset + 2 < matching.length ? String(offset + 2) : null };
    },
    runDetail: async ({ runId }) => details[runId] ?? null,
    leads: async () => leads,
    resolveProject: async ({ projectId }) => projectId ?? "A",
    worktreeExists: async (path) => path === "/repo",
    now: () => now,
  };
  return createBoardRunsApi(deps);
}

describe("board runs reads", () => {
  it("scopes starting leads, includes recent runs across pages, and orders live before ended", async () => {
    const rows = [entry("old", "A", "2026-12-07T16:59:59Z"), entry("recent", "A", "2026-12-08T16:00:00Z"),
      entry("live", "A", null), entry("other", "B", null), entry("boundary", "A", "2026-12-07T17:00:00Z")];
    const api = setup(rows, [lead("starting", "A", true), lead("lead-live", "A"), lead("elsewhere", "B")]);
    expect((await api.boardRuns({ projectId: "A" })).map(row => [row.id, row.status])).toEqual([
      ["lead:starting", "needs"], ["live", "working"], ["recent", "ended"], ["boundary", "ended"],
    ]);
    expect((await api.boardRuns({ allProjects: true })).map(row => row.id)).toContain("other");
    expect((await api.boardRuns({ projectId: "A", filter: "needs" })).map(row => row.id)).toEqual(["lead:starting"]);
  });

  it("preserves project identity and reports oldest attention with its latest question", async () => {
    const run = entry("run", "B", null);
    const detail = { id: "run", status: "active", members: [
      { agentId: "a", title: "UI", role: "ui", state: "attention", retired: false, dispatchedAt: "2026-12-08T12:00:00Z" },
    ], posts: [{ agentId: "a", kind: "question", text: "Which?", seq: 3 }] } as RunDetail;
    const api = setup([run], [lead("lead-run", "B")], { run: detail });
    expect(await api.boardRunInfo({ runId: "run", projectId: "B" })).toMatchObject({ runId: "run", projectId: "B", worktreePath: "/repo", worktreeExists: true, canStop: true, ask: { agentId: "a", question: "Which?" } });
    expect(await api.boardRunInfo({ runId: "run", projectId: "A" })).toBeNull();
  });

  it("rejects malformed or contradictory selectors and run ids", async () => {
    const api = setup([]);
    await expect(api.boardRuns({ allProjects: true, projectId: "A" })).rejects.toThrow();
    await expect(api.boardRuns({ filter: "bad" } as never)).rejects.toThrow();
    await expect(api.boardRunInfo({ runId: "" })).rejects.toThrow();
    await expect(api.boardRunInfo({ runId: "r", unexpected: true } as never)).rejects.toThrow();
  });
});
