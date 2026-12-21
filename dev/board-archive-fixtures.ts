import type { ArchiveDetail, ArchivePage, ArchiveQuery, ArchiveRow } from "../src/shared/board-views";
import { flowFixtures } from "./board-workstreams-fixtures";

import { runEvidenceFixture } from "./board-evidence-fixtures";

export type ArchiveScenario = "empty" | "paged" | "waiting-checks" | "evidence" | `evidence-${string}`;

export function archiveFixture(projectId: string, scenario?: ArchiveScenario) {
  const development = { id: "development", name: "Development", color: flowFixtures.development.flow.color };
  const support = { id: "support", name: "Support", color: flowFixtures.support.flow.color };
  const base = {
    projectId, projectName: "Web", projectPath: "/fixtures/web", leadAgentId: "lead", mode: "team" as const, status: "closed" as const,
    endReason: "lead-closed" as const, outcomeBy: "plugin" as const, derivedOutcome: null, outcomeNote: "", itemRuns: 1,
    members: { total: 0, working: 0, attention: 0, failed: 0 }, tasks: { total: 0, done: 0 }, round: 1, rounds: 2, notes: "",
    followUpOf: null, archived: true, updatedAt: "2026-12-08T10:12:00Z",
  };
  const current: ArchiveRow = { ...base, id: "R41", title: "Plan review", itemTitle: "Intake through Orca automations", itemId: "W41", itemLabel: "#41", itemRuns: 2,
    createdAt: "2026-12-08T09:00:00Z", endedAt: "2026-12-08T10:12:00Z", outcome: "done", team: "plan-review", workstream: development,
    stage: "Planning", stageId: "plan", round: 2, tasks: { total: 4, done: 4 }, followUpOf: "R40" };
  const mediaScene = scenario?.startsWith("evidence");
  if (mediaScene) current.id = "R8B9E4100";
  let retried = false;
  const original: ArchiveRow = { ...current, id: "R40", title: "Original intake", itemTitle: "Original intake", team: "plan-build", stage: "Build", stageId: "build",
    createdAt: "2026-10-28T09:00:00Z", endedAt: "2026-10-28T10:12:00Z", followUpOf: null };
  const rows: ArchiveRow[] = scenario === "empty" ? [] : [current,
    { ...base, id: "R38", title: "Fix sidebar", itemTitle: "Sidebar navigation loses the selected tab after refresh", itemId: "W38", itemLabel: "#38",
      createdAt: "2026-12-07T13:00:00Z", endedAt: "2026-12-07T13:44:00Z", outcome: "partial", team: "bug-fix", workstream: support, stage: "Fix", stageId: "fix", tasks: { total: 5, done: 3 } },
    { ...base, id: "R35", title: "QA live", itemTitle: "Reviewer effort not passed to the OMP agent", itemId: "W35", itemLabel: "#35",
      createdAt: "2026-12-06T08:00:00Z", endedAt: "2026-12-06T09:30:00Z", outcome: "failed", team: "qa-live", workstream: support, stage: "QA", stageId: "qa", mode: "delegation", tasks: { total: 2, done: 1 } },
    { ...base, id: "R30", title: "One-off cleanup", itemTitle: null, itemId: null, itemLabel: null, itemRuns: 0, workstream: null, stage: null,
      createdAt: "2026-12-05T08:00:00Z", endedAt: "2026-12-05T08:20:00Z", outcome: "cancelled", team: "release" }, original,
  ];
  if (scenario === "paged") {
    const seed = rows[3];
    rows.splice(4, 0, ...Array.from({ length: 48 }, (_, index) => ({
      ...seed, id: `routine-${index}`, title: `Routine maintenance ${index + 1}`,
      endedAt: new Date(Date.parse("2026-12-04T10:00:00Z") - index * 60_000).toISOString(),
      createdAt: "2026-12-04T09:00:00Z",
    })));
  }
  let firstQuery: string | undefined;
  const facets = {
    none: rows.filter(row => !row.workstream).length, unknown: 0,
    workstreams: [development, support].map(flow => ({ ...flow, count: rows.filter(row => row.workstream?.id === flow.id).length })).filter(flow => flow.count),
    teams: [...new Set(rows.map(row => row.team))].flatMap(title => title ? [{ title, count: rows.filter(row => row.team === title).length }] : []),
  };
  return {
    list({ cursor, limit, ...filters }: ArchiveQuery): ArchivePage {
      const key = JSON.stringify(filters);
      if (cursor && key !== firstQuery) throw new Error("Cursor sent with filters from another request.");
      if (!cursor) firstQuery = key;
      const q = filters.q?.toLowerCase();
      const matching = rows.filter(row => (!q || `${row.title} ${row.itemTitle} ${row.stage}`.toLowerCase().includes(q))
        && (!filters.endedAfter || Date.parse(row.endedAt!) >= Date.parse(filters.endedAfter))
        && (!filters.team || row.team === filters.team)
        && (!filters.workstream || (row.workstream?.id ?? "none") === filters.workstream)
        && (!filters.outcome?.length || filters.outcome.includes(row.outcome ?? "unknown")));
      if (filters.sort === "oldest") matching.reverse();
      const start = cursor ? Number(cursor) : 0;
      const end = start + (limit ?? 50);
      return { rows: matching.slice(start, end), total: matching.length, nextCursor: end < matching.length ? String(end) : null, facets };
    },
    detail(runId: string): ArchiveDetail | null {
      const row = rows.find(row => row.id === runId);
      if (!row) return null;
      const evidence = mediaScene && row === current ? runEvidenceFixture(retried ? "evidence" : scenario!, runId) : undefined;
      if (evidence?.problem) retried = true;
      return {
        evidence,
        row, lead: { agent: "claude-code", model: "opus" }, teamFile: `.conductor/teams/${row.team}.team.json`,
        closing: { text: row === current ? [
          "# Intake through Orca automations",
          "",
          "**All four tasks merged.** An Orca automation now checks the intake queue every five minutes.",
          "",
          "- Route queued requests to their workstream.",
          "- Skip the sweep while the factory is paused.",
        ].join("\n") : `Closing note for ${row.title}.`, source: "lead" },
        hasBrief: true, criteria: [
          { index: 0, text: "Sweep runs on a schedule", verdict: { met: true, evidence: evidence?.checks.some(check => check.historicalCount === 9) ? "UI check · 9 screenshots" : "automation log" } },
          { index: 1, text: "Paused factory skips the sweep", verdict: { met: null, evidence: "" } },
          { index: 2, text: "Errors reach the Inbox", verdict: { met: false, evidence: "no banner yet" } },
        ],
        journey: row.itemId === current.itemId ? [original, current] : [],
        now: !row.itemId ? null : scenario === "waiting-checks"
          ? { kind: "moved", status: "waiting", workstream: "development", stage: "verify-release", runId: null }
          : { kind: "live", workstream: "development", stage: "build", runId: "second" },
        members: [{ role: "api", agent: "codex", model: "gpt-5", state: "done", result: "merged" }, { role: "tester", agent: "claude-code", model: "sonnet", state: "done", result: "passed" }],
        tasks: [{ id: "T1", title: "Route intake", state: "done", owner: "api", result: "merged", sentBack: false }],
        decisions: [{ at: row.createdAt, text: "Approve plan", result: "approved", by: "you" }], changes: [], timeline: [], problems: [],
        followUp: { ok: false, reason: scenario === "waiting-checks" ? "item-moved" : "item-live" },
        reopen: { ok: false, reason: !row.itemId ? "no-item" : scenario === "waiting-checks" ? "item-moved" : "item-live" },
      };
    },
  };
}
