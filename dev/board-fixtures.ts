import { defaultFactorySettings, resolveDecisionPoints } from "../src/shared/factory-settings";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { activityFilterOf } from "../src/shared/board-activity";
import type { ActivityPage, ActivityQuery, ActivityRow, BoardOverviewView, BoardProjectView, OverviewEdge, OverviewGroup, OverviewTeam } from "../src/shared/board-views";
import { componentsOf, type RunEvent } from "../src/shared/flow";
import type { ApprovalCard, ApprovalsView, FactorySettingsView, FactoryStatusResult, FactorySummary, RunDetail } from "../src/shared/views";
import type { FactoryEvent } from "../src/shared/work-items";
import type { BoardRunRow } from "../src/worker/board-runs-api";
import type { TeamsView } from "../src/ui/board/teams";
import { workstreamEditScenarios } from "./board-workstream-edit-fixtures";

export const scenarios = [
  "running", "quiet", "paused", "all-projects", "all-paused", "bulk-open-error", "bulk-scope-unresolved", "summary-error", "automation-error",
  "status-unreadable", "settings-error", "settings-rejected", "refresh-held", "no-project", "bad-file", "missing-file", "loading", "long-text",
  "tabs-all", "approvals-only", "approvals-loaded", "approvals-empty", "no-tabs", "leave-guard", "inbox-duplicate", "inbox-resume", "inbox-recovery", "inbox-review",
  "board", "older", "runs-board", "runs-stage-link", "runs-starting", "runs-chat", "runs-archived", "runs-error", "settings", "settings-defaults", "settings-unconfigured",
  "activity-loading", "activity-error", "activity-older-error", "activity-empty", "activity-long-text",
  "settings-history-error", "settings-flow-warning", "settings-hold-route", "settings-preview-error", "settings-refresh-held",
  "teams-loading", "teams-usage-unavailable", "teams-open-error", "teams-start", "teams-changed-outside",
  ...workstreamEditScenarios,
] as const;
export type BoardScenario = (typeof scenarios)[number];

const now = Date.parse("2026-12-08T17:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const projectId = "web";

export function fixtureFor(scenario: BoardScenario) {
  const allProjects = scenario === "all-projects" || scenario === "all-paused" || scenario === "bulk-open-error";
  const quiet = scenario === "quiet";
  const long = scenario === "long-text";
  const projects: BoardProjectView[] = [
    { projectId, name: long ? "Factory migration and integration infrastructure engineering" : "web" },
    { projectId: "api", name: "api" },
    { projectId: "docs", name: "docs" },
  ];
  const linkProject = scenario === "no-project" ? "removed" : projectId;
  const link = scenario === "bad-file" ? "{broken" : JSON.stringify({ conductorBoard: "factory", projectId: linkProject });
  const summary: FactorySummary = {
    scope: { projectId: allProjects ? null : projectId, allProjects, reason: null },
    intake: quiet ? 0 : 4,
    automations: quiet ? [] : [
      { name: "Intake sweep", enabled: true, lastRunAt: ago(1), nextAt: null,
        state: long || scenario === "automation-error" ? "error" : "ran", reason: null,
        detail: long ? "The automation could not read the upstream source after refreshing its local configuration." : null },
      { name: "Stage hand-off", enabled: true, lastRunAt: ago(4), nextAt: null, state: "ran", reason: null, detail: null },
    ],
    inFlight: quiet ? 0 : 6, shippedThisWeek: quiet ? 0 : 1,
    escalations: quiet ? 0 : 1, waitingOnYou: quiet ? 0 : 3, at: ago(2),
  };
  if (scenario === "settings-flow-warning") {
    summary.problems = ["Project web: the engine skips it (invalid-flow): Support is invalid."];
    summary.automations.push({ name: "GitHub label trigger", enabled: true, lastRunAt: null, nextAt: null, state: "never", reason: null, detail: null });
  }
  const missing = { ok: false, error: { code: "no_project", path: "", message: "Project not found." } } as const;
  function status(id: string): FactoryStatusResult {
    if (!projects.some((project) => project.projectId === id)) return missing;
    if (scenario === "status-unreadable") return { ok: false, error: { code: "state_unreadable", path: "", message: "The factory state could not be read." } };
    const paused = scenario === "all-paused" || (id === projectId && (scenario === "paused" || scenario === "all-projects"));
    return { ok: true, projectId: id, paused, pausedSince: paused ? ago(120) : null, heldCount: 0,
      sweep: { state: paused ? "off" : "waiting", pausedReason: paused ? "paused" : null } };
  }
  function settings(id: string): FactorySettingsView {
    if (scenario === "settings-error") return { ok: false, error: { code: "invalid_json", path: `/fixtures/${id}/.conductor/factory.json`, message: "The settings could not be read." } };
    if (!projects.some((project) => project.projectId === id)) return missing;
    const settings = defaultFactorySettings();
    settings.intake.github.enabled = !quiet;
    settings.intake.manual.enabled = !quiet;
    if (scenario === "settings-hold-route") settings.decisions.route = { fallback: "hold" };
    if (scenario.startsWith("settings") && scenario !== "settings-defaults") {
      settings.gates.reworkLimit = 2;
      settings.gates.escalateAfterHours = 4;
      if (scenario !== "settings-unconfigured") {
        settings.intake.github.repository = "example/software";
        settings.archive = { keepDays: 45, keepAtLeast: 150 };
        settings.routing.rules.push({ id: "long-path", when: { filesUnder: [`src/${"deeply-nested-directory/".repeat(7)}`] }, goesTo: { workstream: "docs", block: null } });
      }
    }
    const state = status(id);
    return { ok: true, projectId: id, root: `/fixtures/${id}`, path: `/fixtures/${id}/.conductor/factory.json`,
      source: scenario === "settings-defaults" ? "defaults" : "file", revision: "fixture", settings, paused: state.ok && state.paused,
      pausedSince: state.ok ? state.pausedSince : null, decisions: resolveDecisionPoints(settings) };
  }
  function approvals(input: { allProjects?: boolean; projectId?: string; cardId?: string; runId?: string; limit?: number }): ApprovalsView {
    let cards: ApprovalCard[] = [];
    if ((scenario === "approvals-loaded" || scenario === "runs-board" || scenario === "runs-starting") && (input.allProjects || input.projectId === projectId)) {
      const base = {
        revision: "1", project: { id: projectId, name: "web", path: null }, where: { workstream: null, stage: null, text: "" },
        item: null, since: ago(5), waitingSeconds: 300, continuation: null, escalation: null, decision: null, route: null,
        evidence: null, advice: null, run: null, worktreePath: null, links: [], retryModel: null,
      };
      cards.push({
        ...base, id: scenario === "runs-starting" ? "brief:starting" : "brief", kind: "brief", title: "Confirm the migration brief", summary: "", plan: null,
        brief: { goal: "Keep Sidebar approval working", acceptance: 2, roles: ["fixer"], tasks: 3 },
        actions: [{ name: "confirm-brief", enabled: true, label: "Confirm and start", why: null, needsNote: false }],
      }, {
        ...base, id: "gate", kind: "plan-gate", title: "Review the migration plan", summary: "Check the proposed rollout.", brief: null,
        run: scenario === "runs-board" ? { id: "second", leadAgentId: "starting", team: "Build", round: 1, rounds: 2, progress: { done: 0, total: 0 } } : null,
        plan: { path: "docs/plans/migration.md", digest: "sha256:example", phase: null, review: null },
        actions: [
          { name: "approve", enabled: true, label: "Approve", why: null, needsNote: false },
          { name: "send-back", enabled: true, label: "Send back", why: null, needsNote: true },
        ],
      });
    }
    if (scenario === "edit-from-escalation" && (input.allProjects || input.projectId === projectId)) {
      cards.push({
        id: "escalation:flow-problems", kind: "escalation", revision: "1",
        project: { id: projectId, name: "web", path: null },
        where: { workstream: "Development", stage: "Planning", text: "Development › Planning" },
        item: { id: "I00000046", label: "#46", title: "QA request 46" }, title: "#46 QA request 46",
        since: ago(5), waitingSeconds: 300, summary: "Planning: pick a team",
        escalation: { reason: "flow-problems", workstreamId: "development", round: 1, retry: null, lastFinding: null },
        plan: null, brief: null, continuation: null, decision: null, route: null, evidence: null, advice: null,
        run: null, worktreePath: null, links: [], actions: [], retryModel: null,
      });
    }
    if (input.runId) cards = cards.filter((card) => card.run?.id === input.runId);
    const byKind = { brief: cards.filter(({ kind }) => kind === "brief").length, "plan-gate": cards.filter(({ kind }) => kind === "plan-gate").length,
      "release-gate": 0, "generic-gate": 0, "ui-check": 0, escalation: cards.filter(({ kind }) => kind === "escalation").length, decision: 0, route: 0 };
    const byFilter = { all: cards.length, plans: byKind["plan-gate"], ui: 0, escalations: byKind.escalation };
    return {
      scope: { allProjects: !!input.allProjects, projectId: input.allProjects ? null : input.projectId ?? null, reason: null },
      filter: "all", cards: (input.cardId ? cards.filter(({ id }) => id === input.cardId) : cards).slice(0, input.limit),
      counts: { waitingOnYou: cards.length, byKind, byFilter, actionableByKind: byKind, actionableByFilter: byFilter,
        escalated: 0, waitingOnLeads: 0, oldestSince: cards[0]?.since ?? null, approvedToday: { byYou: 0, byLeads: 0 } },
      last: null, comingUp: { entries: [], total: 0 },
      memberPlans: [], problems: [], at: ago(0),
    };
  }
  return { allProjects, projects, link, summary, status, settings, approvals };
}

export const boardRunsFixture: BoardRunRow[] = [
  { id: "first", title: "First live run", status: "needs" },
  { id: "second", title: "Second live run", status: "working" },
  { id: "ended", title: "Ended run", status: "ended" },
].map(({ id, title, status }) => ({
  id, leadId: id === "second" ? "starting" : `lead-${id}`, title, status: status as BoardRunRow["status"], kind: "run", team: "Build", archived: false, projectId,
  factory: id === "second" ? {
    itemId: "W000001", itemLabel: "#1", itemTitle: "Second live run", itemStatus: "working",
    workstreamId: "development", workstreamName: "Development", workstreamColor: null, blockId: "old-build", blockTitle: "Original Build stage",
    stageNumber: null, round: null, limit: null, extra: 0, waitingOn: null,
  } : null,
  meta: { where: null, detail: null }, round: null, tasks: { done: 0, total: 0 }, endReason: null, startedAt: ago(60),
  endedAt: status === "ended" ? ago(5) : null,
}));

const planBuildPreset = PRESET_TEAMS.find(({ id }) => id === "plan-build")!;
const buildTeamFile = ".conductor/teams/plan-build.team.json";
export const brokenTeamFile = ".conductor/teams/broken.team.json";
export const brokenTeamSource = '{ "name": "Broken", "goal": ';
export const emptyBoardTeams: TeamsView = { files: [], presets: [], usage: {} };
export const boardTeamsFixture: TeamsView = {
  files: [
    { file: buildTeamFile, title: "Build", team: { ...planBuildPreset.team, name: "Build",
      goal: "Implement the requested change.", roles: [
        { ...planBuildPreset.team.roles[0]!, folders: ["src/"], instructions: "Build the approved change." },
        { ...planBuildPreset.team.roles[2]!, instructions: "Check correctness and regression coverage." },
      ] }, errors: [], digest: "fixture" },
    { file: ".conductor/teams/qa-unused.team.json", title: "QA spare", team: { ...planBuildPreset.team, name: "QA spare",
      goal: "Verify the delivered change.", roles: [] }, errors: [], digest: "fixture" },
    { file: brokenTeamFile, title: "broken", team: null, errors: ["Invalid JSON: unexpected end of input."], digest: "fixture" },
  ],
  presets: [{ ...PRESET_TEAMS[0]!, updatedAt: new Date(now).toISOString() }],
  usage: {
    [buildTeamFile]: [
      { workstreamId: "development", blockId: "build", label: "Development › Build" },
    ],
  },
};

export function boardRunDetail(id: string): RunDetail | null {
  const row = boardRunsFixture.find((run) => run.id === id);
  if (!row) return null;
  return {
    id, title: row.title, mode: "team", archived: false, itemId: row.factory?.itemId ?? null, leadAgentId: row.leadId, reason: "",
    ...(row.factory ? { factory: row.factory } : {}),
    boardLocator: { projectId: row.projectId, team: { title: "Build", file: buildTeamFile } },
    status: row.endedAt ? "closed" : "active", round: 1, rounds: 2, planApproval: false, createdAt: row.startedAt,
    updatedAt: row.endedAt ?? row.startedAt, endedAt: row.endedAt, endReason: null, outcome: null, outcomeBy: null,
    derivedOutcome: null, outcomeNote: "", supersededBy: null, brief: null, plan: null, signals: null, leadReadSeq: 0,
    members: [], tasks: [], posts: [], claims: [], events: [], batches: [],
  };
}

const activityItem = { id: "W000001", label: "#1", title: "Keep report filters after a refresh" };

export function activityPage(input: ActivityQuery, long: boolean): ActivityPage {
  const events: (Pick<FactoryEvent, "kind" | "actor" | "action" | "text"> & Pick<ActivityRow, "meta" | "target" | "itemId">)[] = [
    { kind: "conductor", actor: "conductor", action: "routed", text: "#1 routed to Development", meta: "Workstream · Development", target: { tab: "workstreams", workstream: "development" }, itemId: activityItem.id },
    { kind: "you", actor: "user", action: "paused", text: "Factory paused", meta: "Nothing new starts", target: null, itemId: null },
    { kind: "team", actor: "lead", action: "started", text: long ? "Long unbroken label " + "release".repeat(90) : "Build started", meta: "Team · Build", target: { tab: "runs", run: "second" }, itemId: activityItem.id },
    { kind: "automation", actor: "automation", action: "sweep-ran", text: "GitHub sweep completed", meta: "3 results", target: { tab: "settings", section: "automations" }, itemId: null },
    { kind: "github", actor: "github", action: "labeled", text: "#4 labeled factory", meta: "Repository · orca-conductor", target: { tab: "inbox" }, itemId: null },
    { kind: "you", actor: "user", action: "approval-granted", text: "approval-granted", meta: "", target: null, itemId: null },
    { kind: "decision", actor: "jev", action: "sent-to-you", text: "Jev", meta: "", target: null, itemId: null },
  ];
  const rows = events.flatMap(({ action, ...event }, index) => {
    const filter = activityFilterOf({ action, ...event });
    return filter && (!input.filter || input.filter === "all" || input.filter === filter) && (!input.itemId || input.itemId === event.itemId)
      ? [{ ...event, filter, id: `2026-12-00000${7 - index}`, at: ago(index < 4 ? index * 6 + 4 : 1800),
        itemLabel: event.itemId ? activityItem.label : null, runId: null }] : [];
  });
  const item = input.itemId === activityItem.id ? activityItem : null;
  return { rows: input.limit === 0 || input.before ? [] : rows, nextBefore: null, count: item ? 2 : null, item };
}

export function activityRunDetail(id: string): RunDetail | null {
  const run = boardRunDetail(id);
  if (!run || id === "first") return run;
  const mode = id === "ended" ? "delegation" : "team";
  const actions: RunEvent["action"][] = mode === "team" ? ["confirm", "assign", "approve", "post", "claim"] : ["split", "deliver", "report", "summarize"];
  const components = componentsOf(mode);
  const events: RunEvent[] = Array.from({ length: mode === "team" ? 68 : 12 }, (_, i) => ({
    seq: i + 1, at: ago(68 - i), component: components[i % components.length]!, action: actions[i % actions.length]!,
    direction: i % 2 ? "in" : "out", from: "lead", to: i % 2 ? [] : ["plugin"], subject: `#${i + 1}`, note: "", count: 1,
  }));
  const factory = boardRunsFixture.find((row) => row.id === id)?.factory;
  return { ...run, mode, events, ...(factory && { factory }) };
}

const secondsAgo = (seconds: number) => new Date(now - seconds * 1_000).toISOString();
const team = (name: string, roles: number, state: OverviewTeam["state"], label: string, title: string): OverviewTeam => ({
  name, roles, state,
  item: state === "idle" ? null : {
    label, title, stage: "Build", since: ago(20), round: 1, tasks: { done: 4, total: 11 },
    go: { to: "run", id: `run-${name}` },
  },
  extra: 0,
  last: state === "idle" ? { label, title, at: ago(80), runId: `run-${name}` } : null,
});
const group = (id: string, name: string, color: string | null, teams: OverviewTeam[], shared = false): OverviewGroup =>
  ({ id, name, color, shared, teams });
const edge = (id: string, from: OverviewEdge["from"], to: OverviewEdge["to"], kind: OverviewEdge["kind"], count: number, lastAt: string | null): OverviewEdge =>
  ({ id, from, to, kind, count, lastAt });

const planReview = team("plan-review", 3, "working", "#51", "Intake through Orca automations");
const planBuild = team("plan-build", 4, "working", "#36", "Rebrand Ensemble to Conductor");
const release = team("release", 2, "idle", "#34", "Ship the release");
const bugTriage = team("bug-triage", 2, "waiting", "#52", "Triage a report");
const bugFix = team("bug-fix", 3, "working", "#53", "Fix a report");
const qaLive = team("qa-live", 3, "idle", "#33", "Verify the release");
const uiPolish = team("ui-polish", 2, "idle", "#32", "Polish the interface");
const docsWrite = team("docs-write", 2, "idle", "#31", "Update the documentation");

const board: BoardOverviewView = {
  at: new Date(now).toISOString(), since: "2026-12-08T00:00:00.000Z", truncated: false,
  scope: { projectId, projectName: "web", allProjects: false, reason: null },
  intake: { github: { enabled: true, label: "factory", today: 3 }, manual: { enabled: true, today: 1 } },
  conductor: { routedToday: 2, handoffsToday: 14, reworkLimit: 2 },
  you: { waiting: 3, approvedToday: 1 },
  automation: { name: "Intake sweep", everyMinutes: 5, state: "ran", reason: null, lastRunAt: ago(1), nextAt: new Date(now + 4 * 60_000).toISOString(), paused: false },
  groups: [
    group("development", "Development", "#60a5fa", [planReview, planBuild, release]),
    group("support", "Support", "#f472b6", [bugTriage, bugFix, uiPolish]),
    group("docs", "Docs", "#34d399", [docsWrite]),
    group("shared", "Shared", null, [qaLive], true),
  ],
  edges: [
    edge("intake-github", "github", "conductor", "issues", 3, ago(2)),
    edge("intake-manual", "manual", "conductor", "requests", 1, ago(2)),
    edge("to-you", "conductor", "you", "waiting", 3, ago(2)),
    edge("from-you", "you", "conductor", "approved", 1, ago(2)),
    ...[planReview, planBuild, release, bugTriage, bugFix, uiPolish, docsWrite].map((t) =>
      edge(`start:${t.name}`, "conductor", `team:${t.name}`, "start", 1, ago(2))),
    edge("back:release:shipped", "team:release", "conductor", "shipped", 1, ago(80)),
    edge("tick", "automation", "conductor", "tick", 1, ago(1)),
  ],
  errors: { events: null, teams: null },
};

export function fixtureOverviewProject(view: BoardOverviewView, project: BoardProjectView | undefined): BoardOverviewView {
  if (!project || view.scope.projectId === null || project.projectId === view.scope.projectId) return view;
  const name = `${project.projectId}-maintenance`;
  return {
    ...view,
    scope: { ...view.scope, projectId: project.projectId, projectName: project.name },
    groups: [group(project.projectId, project.name, null, [team(name, 2, "idle", "#8", `Maintain ${project.name}`)])],
    edges: view.edges.filter((edge) => !edge.from.startsWith("team:") && !edge.to.startsWith("team:")),
  };
}

const sampleGroups = [
  group("development", "Development", "#60a5fa", [planReview, planBuild]),
  group("support", "Support", "#f472b6", [bugTriage, bugFix]),
  group("shared", "Shared", null, [qaLive, release], true),
];
const quietTeams = (groups: OverviewGroup[]) => groups.map((g) => ({
  ...g, teams: g.teams.map((t) => ({ ...t, state: "idle" as const, item: null, extra: 0, last: null })),
}));

export const OVERVIEW_FIXTURES = {
  board,
  "board-sample": { ...board, groups: sampleGroups },
  live: { ...board, edges: board.edges.map((e) => ({
    ...e, lastAt: e.id === "intake-github" ? secondsAgo(31)
      : e.id === "from-you" ? secondsAgo(29)
      : ["intake-manual", "to-you", "start:plan-build", "start:bug-triage"].includes(e.id) ? secondsAgo(10) : e.lastAt,
  })) },
  quiet: { ...board, intake: { github: { ...board.intake.github, today: 0 }, manual: { enabled: true, today: 0 } },
    conductor: { ...board.conductor, routedToday: 0, handoffsToday: 0 }, you: { waiting: 0, approvedToday: 0 },
    groups: quietTeams(board.groups), edges: board.edges.filter((e) => !["done", "escalated", "shipped"].includes(e.kind)).map((e) => ({ ...e, count: 0, lastAt: null })) },
  paused: { ...board, automation: { ...board.automation, paused: true, nextAt: null },
    edges: board.edges.map((e) => ({ ...e, lastAt: null })) },
  "intake-off": { ...board, intake: { github: { ...board.intake.github, enabled: false, today: 0 }, manual: { enabled: false, today: 0 } },
    edges: board.edges.map((e) => e.id.startsWith("intake-") ? { ...e, count: 0, lastAt: null } : e) },
  escalated: { ...board, groups: board.groups.map((g) => ({ ...g, teams: g.teams.map((t) =>
    t.name === "qa-live" ? { ...team("qa-live", 3, "escalated", "#54", "A check needs attention"), extra: 1 } : t) })),
    edges: [...board.edges, edge("back:qa-live:escalated", "team:qa-live", "conductor", "escalated", 1, ago(2))] },
  "needs-you": { ...board, you: { ...board.you, waiting: 5 },
    groups: board.groups.map((g) => ({ ...g, teams: g.teams.map((t) => t.name === "plan-review" && t.item
      ? { ...t, state: "needs" as const, item: { ...t.item, go: { to: "approvals" as const, id: "approval-51" } } } : t) })),
    edges: board.edges.map((e) => e.id === "to-you" ? { ...e, count: 5 } : e) },
  "many-teams": { ...board, groups: board.groups.map((g, index) => ({ ...g,
    teams: Array.from({ length: 3 }, (_, i) => g.teams[i] ?? team(`extra-${index}-${i}`, 2, "idle", "#30", "Previous item")) })) },
  "long-text": { ...board, groups: board.groups.map((g, index) => index ? g : { ...g, teams: g.teams.map((t, i) =>
    i || !t.item ? t : { ...t, name: "very-long-team-name-for-layout-testing-01", item: { ...t.item,
      label: `#${"1".repeat(59)}`, title: "Long item title ".repeat(6) } }) }) },
  "no-teams": { ...board, groups: [], edges: board.edges.filter((e) => !e.from.startsWith("team:") && !e.to.startsWith("team:")) },
  "no-project": { ...board, scope: { projectId: null, projectName: null, allProjects: false, reason: "no-focused-project" } },
  "events-error": { ...board, errors: { ...board.errors, events: "Events could not be read." } },
  "teams-error": { ...board, groups: [], errors: { ...board.errors, teams: "Teams could not be read." } },
  "call-error": board,
  loading: board,
  "tip-dismissed": board,
  "workstreams-off": board,
  truncated: { ...board, truncated: true, intake: { ...board.intake, github: { ...board.intake.github, today: 4000 } },
    conductor: { ...board.conductor, handoffsToday: 4000 } },
} satisfies Record<string, BoardOverviewView>;
export type OverviewScenario = keyof typeof OVERVIEW_FIXTURES;
