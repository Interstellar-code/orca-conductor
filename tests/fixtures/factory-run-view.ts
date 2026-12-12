import type { RunDetail, RunFactory, RunListEntry, RunListQuery, RunView, WorkstreamsView } from "../../src/shared/views";

export const factoryViewNow = "2026-12-10T12:15:00.000Z";
const startedAt = "2026-12-10T12:00:00.000Z";
const endedAt = "2026-12-10T12:10:00.000Z";
const projectId = "project-support";
const runId = "R00000142";

export const runWaitingOnChecks: RunFactory = {
  itemId: "WI-0142", itemLabel: "#142", itemTitle: "Fix the import timeout", itemStatus: "waiting",
  workstreamId: "support", workstreamName: "Support", workstreamColor: "#576deb", blockId: "qa", blockTitle: "QA",
  stageNumber: "3a", round: 3, limit: 2, extra: 1, waitingOn: "checks",
};

const run = {
  id: runId, mode: "team", title: "QA: Fix the import timeout", status: "closed", createdAt: startedAt, updatedAt: endedAt, endedAt,
  endReason: "lead-closed", outcome: "done", outcomeBy: "lead", factory: runWaitingOnChecks,
} as const;
const runBody = {
  itemId: runWaitingOnChecks.itemId, round: 1, rounds: 1, planApproval: false, brief: null, members: [], tasks: [], posts: [],
  claims: [], events: [], batches: [], derivedOutcome: "done" as const, outcomeNote: "PR opened; checks are still running.", supersededBy: null,
};
export const closedStageRunView: RunView = { ...run, ...runBody, postCount: 0, eventCount: 0 };
export const closedStageRunDetail: RunDetail = {
  ...run, ...runBody,
  archived: false, leadAgentId: "qa-lead", reason: "", plan: null, signals: null, leadReadSeq: 0,
};
export const closedStageRunEntry: RunListEntry = {
  ...run, archived: false, leadAgentId: "qa-lead", team: "QA", projectId, projectPath: "/worktrees/wi-0142", projectName: "Example",
  tasks: { done: 1, total: 1 }, members: { total: 1, working: 0, attention: 0, failed: 0 },
};
export const waitingOnChecksQuery: RunListQuery = { scope: "live", status: "closed", waitingOn: "checks" };

export const factoryWorkstreamsView: WorkstreamsView = {
  workstreams: [{
    projectId, projectName: "Example", id: "support", name: "Support", color: "#576deb", digest: `sha256:${"a".repeat(64)}`,
    summary: { stages: 1, decisions: 0, commands: 0, gates: 0, inFlight: 1 }, problems: [],
    blocks: [{
      id: "qa", kind: "team", stage: "3a", title: "QA", team: "preset:qa", lead: { agent: "claude", model: null },
      roles: 1, skills: [], exit: { by: "pr-checks" }, reworkMax: 2, live: { items: 1, state: "waiting" },
    }],
    running: [{
      projectId, itemId: runWaitingOnChecks.itemId, label: "#142", title: runWaitingOnChecks.itemTitle, blockId: "qa", stageTitle: "QA",
      team: "preset:qa", state: "waiting", awaiting: "checks", since: endedAt, round: 3, rounds: 3,
      go: { to: "run", id: runId, projectId },
    }],
  }],
  teams: [{ projectId, teamKey: "preset:qa", stages: [{ projectId, workstreamId: "support", workstream: "Support", blockId: "qa", stageTitle: "QA" }] }],
};
