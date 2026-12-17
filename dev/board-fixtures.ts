import { defaultFactorySettings, FactorySettingsSchema, resolveDecisionPoints } from "../src/shared/factory-settings";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { activityFilterOf } from "../src/shared/board-activity";
import type { ActivityPage, ActivityQuery, ActivityRow, BoardOverviewView, BoardProjectView, OverviewEdge, OverviewGroup, OverviewTeam } from "../src/shared/board-views";
import { componentsOf, type RunEvent } from "../src/shared/flow";
import type { ApprovalCard, ApprovalsView, FactorySettingsView, FactoryStatusResult, FactorySummary, RunDetail, RunFactory } from "../src/shared/views";
import type { FactoryEvent } from "../src/shared/work-items";
import { projectDirectRuns, type BoardRunRow } from "../src/worker/board-runs-api";
import type { TeamsView } from "../src/ui/board/teams";
import { atOnceAgents, boardCapacityScenarios } from "./board-capacity-fixtures";
import { boardAgentSettings, boardLimitsScenarios, limitsApproval } from "./board-limits-fixtures";
import { boardNotifyScenarios, setNotifyFixture } from "./board-notify-fixtures";
import { workstreamEditScenarios } from "./board-workstream-edit-fixtures";
import { skillMissingApproval } from "../tests/fixtures/approvals-view";
import { buildSkillsGivenTo, type SkillsScan, type SkillsView } from "../src/shared/skills";
import { FLOW_PRESETS } from "../src/shared/flow-presets";

export const scenarios = [
  "running", "quiet", "paused", "all-projects", "all-paused", "bulk-open-error", "bulk-scope-unresolved", "summary-error", "automation-error",
  "status-unreadable", "settings-error", "settings-rejected", "refresh-held", "no-project", "bad-file", "missing-file", "loading", "long-text",
  "tabs-all", "approvals-only", "approvals-loaded", "approvals-empty", "no-tabs", "leave-guard", "inbox-duplicate", "inbox-resume", "inbox-recovery", "inbox-review",
  "board", "older", "runs-board", "runs-stage-link", "runs-starting", "runs-chat", "runs-archived", "runs-delegation", "runs-error", "runs-empty", "runs-filtered-empty", "runs-loading", "runs-long-text", "runs-not-in-list", "settings", "settings-defaults", "settings-unconfigured",
  "activity-loading", "activity-error", "activity-older-error", "activity-empty", "activity-long-text",
  "settings-history-error", "settings-flow-warning", "settings-hold-route", "settings-preview-error", "settings-refresh-held",
  "teams-loading", "teams-usage-unavailable", "teams-open-error", "teams-start", "teams-changed-outside",
  "skills-board", "skills-never-scanned", "skills-scanning", "skills-rescan-failed-after-good", "skills-cli-missing", "skills-agent-unreadable", "skills-mcp-off", "skills-filtered-claude", "skills-empty-given-to", "skills-long-given-to", "skills-on-missing-warn", "skills-rescan-timeout", "skills-worker-unavailable",
  "role-skill-missing", "role-mcp-missing", "role-agent-changed-missing", "role-unknown-scan", "ws-block-skill-missing", "ws-block-skill-partial", "stage-skill-warned", "stage-skill-unchecked", "skill-missing",
  "role-fallback", "role-fallback-none", "role-fallback-invalid", "role-fallback-lead-reassign", "role-fallback-settings-error",
  "agents-at-once",
  "quiet-hours", "stall-off", "quiet-banner", "quiet-banner-all-projects", "paused-wins", "escalation-stalled", "stall-rows",
  "automations-quiet-off", "automations-quiet-on", "automations-quiet-invalid",
  "automations-stall-off", "automations-stall-nudged", "automations-stall-never", "gates-three-limits", "gates-three-limits-quiet",
  ...workstreamEditScenarios,
  ...boardCapacityScenarios,
  ...boardLimitsScenarios,
  ...boardNotifyScenarios,
] as const;
export type BoardScenario = (typeof scenarios)[number];

const now = Date.parse("2026-12-08T17:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const projectId = "web";

export const quietHold = { reason: "quiet-hours", until: "2026-12-09T07:00:00.000Z", heldCount: 2 } as const;

export const stalledApproval = {
  id: "escalation:stalled-40", kind: "escalation", revision: ago(5),
  project: { id: projectId, name: "web", path: null },
  where: { workstream: "Development", stage: "Test", text: "Development › Test" },
  item: { id: "W000040", label: "#40", title: "Keep report filters after a refresh" },
  title: "#40 Keep report filters after a refresh", since: ago(5), waitingSeconds: 300,
  summary: "No progress for 45 min; 2 nudges got no answer.",
  escalation: { reason: "stalled", round: 1, retry: null, lastFinding: null },
  plan: null, brief: null, continuation: null, decision: null, route: null,
  evidence: null, advice: null, run: null, worktreePath: null, links: [], retryModel: null,
  actions: [{ name: "take-over", label: "Take over", enabled: true, why: null, needsNote: false }],
} satisfies ApprovalCard;

export function boardSkillsView(scenario: string): SkillsView {
  const entries: SkillsScan["entries"] = [
    { name: "codegraph", kind: "mcp", source: "CodeGraph MCP server and CLI", agents: ["codex"] },
    { name: "egm-draft", kind: "plugin-skill", source: "EGM plugin for Claude Code", agents: ["claude"] },
    { name: "egm-review", kind: "plugin-skill", source: "EGM plugin for Claude Code", agents: ["claude"] },
    { name: "test-driven-development", kind: "plugin-skill", source: "superpowers plugin for Claude Code", agents: ["claude"] },
    { name: "impeccable", kind: "skill", source: "Personal skills", agents: ["codex"] },
    { name: "archify", kind: "skill", source: "Personal skills", agents: ["claude"] },
    { name: "orca-cli", kind: "skill", source: "Orca, bundled", agents: ["claude", "codex"] },
    { name: "orchestration", kind: "skill", source: "Orca, bundled", agents: ["claude", "codex"] },
    { name: "orca-conductor", kind: "skill", source: "orca-skills repo", agents: ["claude", "codex"] },
  ];
  const isPartial = scenario === "ws-block-skill-partial";
  const missing = scenario === "ws-block-skill-missing" ? "missing-stage-skill" : "impeccable";
  const route = { tab: "workstreams" as const, projectId, workstream: "development", block: "build" };
  const roleRoute = { tab: "teams" as const, projectId, team: ".conductor/teams/plan-build.team.json" };
  const planningRoute = { ...roleRoute, team: ".conductor/teams/plan-review.team.json" };
  const designRoute = { ...roleRoute, team: ".conductor/teams/ui-polish.team.json" };
  const givenTo: SkillsView["givenTo"] = scenario === "skills-empty-given-to" ? {} : {
    codegraph: [{ label: "Build · builder", route: roleRoute }, { label: "stage Build", route }],
    impeccable: [{ label: "stage UI fix", route: { ...route, workstream: "support", block: "ui" } }],
    orchestration: [{ label: "plan-review · planner", route: planningRoute }],
    "accessibility-review": [{ label: "ui-polish · designer", route: designRoute }],
  };
  if (scenario === "skills-long-given-to") {
    const build = boardTeamsFixture.files.find(({ file }) => file === roleRoute.team)!;
    const team = build.team!;
    givenTo.codegraph = buildSkillsGivenTo(projectId, [{ file: build.file, team: { ...team, roles: team.roles.map((role) => ({
      ...role, mcp: { mode: "add", names: ["codegraph"] },
    })) } }], FLOW_PRESETS).codegraph!;
  }
  const problems: SkillsView["problems"] = scenario.startsWith("ws-block-skill-")
    ? [{ name: missing, kind: "skill", agents: isPartial ? ["claude"] : ["claude", "codex"], allMissing: !isPartial, label: "stage Build", route }]
    : scenario === "skills-empty-given-to" ? [] : [{ name: "accessibility-review", kind: "skill", agents: ["claude"], allMissing: true, label: "ui-polish · designer", route: designRoute }];
  const skillFailure = scenario === "skills-agent-unreadable" ? { kind: "unreadable" as const, text: "The Orca CLI returned unreadable output." }
    : scenario === "skills-rescan-failed-after-good" ? { kind: "failed" as const, text: "The Orca CLI call failed." } : null;
  const never = scenario === "skills-never-scanned" || scenario === "role-unknown-scan";
  const failed = skillFailure !== null;
  const scan: SkillsScan = {
    scannedAt: never ? null : ago(2), scanning: scenario === "skills-scanning", cli: scenario === "skills-cli-missing" ? "missing" : "ok",
    agents: {
      claude: { skills: failed ? "unreadable" : "ok", mcp: scenario === "skills-mcp-off" ? "off" : "ok", ...(skillFailure ? { skillsError: skillFailure } : {}) },
      codex: { skills: failed ? "unreadable" : "ok", mcp: scenario === "skills-mcp-off" ? "off" : "ok", ...(skillFailure ? { skillsError: skillFailure } : {}) },
      gemini: { skills: "unsupported", mcp: "unsupported" }, opencode: { skills: "unsupported", mcp: "unsupported" }, omp: { skills: "unsupported", mcp: "unsupported" },
    },
    entries: never ? [] : scenario === "skills-agent-unreadable" ? entries.filter((entry) => entry.kind === "mcp") : scenario === "skills-mcp-off" ? entries.filter((entry) => entry.kind !== "mcp") : entries,
    sharedSkillNames: [],
  };
  const confirmed = never || scenario === "skills-cli-missing" || failed ? [] : problems;
  const entriesWithMissing = confirmed.some((problem) => problem.name === "accessibility-review")
    ? [...scan.entries, { name: "accessibility-review", kind: "skill" as const, source: "", agents: [] }] : scan.entries;
  return { scan, entries: entriesWithMissing, givenTo, problems: confirmed };
}

export function fixtureFor(scenario: BoardScenario) {
  const digestLinks = scenario === "activity-digest-row" || (scenario.startsWith("digest-") && !scenario.startsWith("digest-row-") && scenario !== "digest-time-invalid");
  const allProjects = digestLinks || scenario === "all-projects" || scenario === "all-paused" || scenario === "bulk-open-error" || scenario === "slots-all-projects" || scenario === "quiet-banner-all-projects";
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
        detail: long ? "The automation could not read the upstream source after refreshing its local configuration." : scenario.startsWith("settings") ? "3 new · 3 routed" : null },
      { name: "Stage hand-off", enabled: true, lastRunAt: ago(4), nextAt: null, state: "ran", reason: null, detail: null },
    ],
    inFlight: quiet || scenario === "capacity-no-workstreams" ? 0 : 6, shippedThisWeek: quiet ? 0 : 1,
    escalations: quiet ? 0 : 1, waitingOnYou: quiet ? 0 : 3, at: ago(2),
  };
  if (scenario.startsWith("automations-")) {
    const nudged = scenario === "automations-stall-nudged";
    summary.automations.push({ name: "Stall watch", enabled: scenario !== "automations-stall-off",
      lastRunAt: nudged ? ago(6) : null, nextAt: null, state: nudged ? "ran" : "never", reason: null, detail: nudged ? "1 nudge" : "No nudges" });
  }
  if (scenario === "settings-flow-warning") {
    summary.problems = ["Project web: the engine skips it (invalid-flow): Support is invalid."];
    summary.automations.push({ name: "GitHub label trigger", enabled: true, lastRunAt: null, nextAt: null, state: "never", reason: null, detail: null });
  }
  const missing = { ok: false, error: { code: "no_project", path: "", message: "Project not found." } } as const;
  function status(id: string): FactoryStatusResult {
    if (!projects.some((project) => project.projectId === id)) return missing;
    if (scenario === "status-unreadable") return { ok: false, error: { code: "state_unreadable", path: "", message: "The factory state could not be read." } };
    const paused = scenario === "all-paused" || (id === projectId && ["paused", "all-projects", "paused-wins"].includes(scenario));
    const quiet = (id === projectId && ["quiet-hours", "quiet-banner"].includes(scenario))
      || (scenario === "quiet-banner-all-projects" && id !== "docs");
    const hold = paused ? { reason: "paused" as const, until: null, heldCount: 0 } : quiet ? quietHold : null;
    return { ok: true, projectId: id, paused, pausedSince: paused ? ago(120) : null, heldCount: hold?.heldCount ?? 0, hold,
      sweep: { state: paused ? "off" : "waiting", pausedReason: hold?.reason ?? null } };
  }
  function settings(id: string): FactorySettingsView {
    if (scenario === "settings-error" || scenario === "capacity-file-damaged" || scenario === "notifications-file-damaged") return { ok: false, error: { code: "invalid_json", path: `/fixtures/${id}/.conductor/factory.json`, message: "The settings could not be read." } };
    if (!projects.some((project) => project.projectId === id)) return missing;
    const settings = defaultFactorySettings();
    if (scenario === "skills-on-missing-warn") settings.skills.stageCheck = "warn";
    if (scenario === "capacity" || scenario.startsWith("capacity-")) settings.capacity = {
      itemsInFlight: scenario === "capacity-low" ? 2 : 6,
      perWorkstream: { development: 3, support: scenario === "capacity-low" ? 0 : 3 },
    };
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
    const resolved = boardAgentSettings(scenario, settings);
    setNotifyFixture(scenario, resolved);
    if (state.ok && (state.hold?.reason === "quiet-hours" || scenario === "paused-wins")) resolved.quietHours = { enabled: true, from: "22:00", to: "07:00" };
    if (scenario === "stall-off") resolved.stallWatch = { enabled: false, silentMinutes: 15, maxNudges: 2 };
    if (["automations-quiet-on", "automations-quiet-invalid", "gates-three-limits-quiet"].includes(scenario)) resolved.quietHours.enabled = true;
    if (scenario === "automations-stall-off") resolved.stallWatch = { enabled: false, silentMinutes: 25, maxNudges: 2 };
    if (scenario.startsWith("gates-three-limits")) {
      resolved.gates.reworkLimit = 3;
      resolved.gates.escalateAfterHours = 4;
    }
    if (scenario === "agents-at-once") resolved.agents = FactorySettingsSchema.shape.agents.parse(Object.fromEntries(
      atOnceAgents.map(({ agent, on, max }) => [agent, { ...resolved.agents[agent], on, atOnce: max }]),
    ));
    if (scenario.startsWith("role-fallback") && id === projectId) resolved.agents.codex = { on: false, models: [], defaultEffort: null, atOnce: null, limitPhrases: [] };
    const decisions = resolveDecisionPoints(resolved);
    return { ok: true, projectId: id, root: `/fixtures/${id}`, path: `/fixtures/${id}/.conductor/factory.json`,
      memberLimitStrategy: scenario.startsWith("role-fallback") && scenario !== "role-fallback-lead-reassign" ? "replace" : "lead-reassign",
      source: scenario === "settings-defaults" ? "defaults" : "file", revision: "fixture", settings: resolved, paused: state.ok && state.paused,
      pausedSince: state.ok ? state.pausedSince : null, hold: state.ok ? state.hold : null, decisions: scenario === "decisions-stuck-hidden" ? decisions.filter(({ id }) => id !== "stuck") : decisions };
  }
  function approvals(input: { allProjects?: boolean; projectId?: string; cardId?: string; runId?: string; limit?: number }): ApprovalsView {
    let cards: ApprovalCard[] = [];
    const approvalProject = digestLinks ? "api" : projectId;
    if ((scenario === "approvals-loaded" || scenario === "runs-board" || scenario === "runs-starting" || digestLinks) && (input.allProjects || input.projectId === approvalProject)) {
      const base = {
        revision: "1", project: { id: approvalProject, name: approvalProject, path: null }, where: { workstream: null, stage: null, text: "" },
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
      if (scenario === "runs-board") cards.push({
        ...base, id: "ui-check-first", kind: "ui-check", title: "Review the dark mode UI check", summary: "Check the proposed appearance controls.", brief: null,
        run: { id: "first", leadAgentId: "lead-first", team: "one-off team", round: 2, rounds: 2, progress: { done: 1, total: 2 } },
        plan: null,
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
    if (scenario === "skill-missing" && (input.allProjects || input.projectId === projectId)) cards.push({ ...skillMissingApproval(), project: { id: projectId, name: "web", path: null } });
    const limitApproval = limitsApproval(scenario);
    if (limitApproval && (input.allProjects || input.projectId === projectId)) cards.push(limitApproval);
    if (scenario === "escalation-stalled" && (input.allProjects || input.projectId === projectId)) cards.push(stalledApproval);
    if (input.runId) cards = cards.filter((card) => card.run?.id === input.runId);
    const byKind = { brief: cards.filter(({ kind }) => kind === "brief").length, "plan-gate": cards.filter(({ kind }) => kind === "plan-gate").length,
      "release-gate": 0, "generic-gate": 0, "ui-check": cards.filter(({ kind }) => kind === "ui-check").length, escalation: cards.filter(({ kind }) => kind === "escalation").length, held: cards.filter(({ kind }) => kind === "held").length, decision: 0, route: 0 };
    const byFilter = { all: cards.length, plans: byKind["plan-gate"], ui: byKind["ui-check"], escalations: byKind.escalation };
    return {
      scope: { allProjects: !!input.allProjects, projectId: input.allProjects ? null : input.projectId ?? null, reason: null },
      filter: "all", cards: (input.cardId ? cards.filter(({ id }) => id === input.cardId) : cards).slice(0, input.limit),
      counts: { waitingOnYou: cards.length, byKind, byFilter, actionableByKind: byKind, actionableByFilter: byFilter,
        escalated: limitApproval || scenario === "escalation-stalled" ? byKind.escalation : 0, waitingOnLeads: 0, oldestSince: cards[0]?.since ?? null, approvedToday: { byYou: 0, byLeads: 0 } },
      last: null, comingUp: { entries: [], total: 0 },
      memberPlans: [], problems: [], at: ago(0),
    };
  }
  return { allProjects, projects, link, summary, status, settings, approvals };
}

const runFactory = (item: number, title: string, workstream: string | null, stage: string | null, status: "needs" | "working" | "waiting" | "escalated" | "shipped", round: number | null = null, limit: number | null = 2) => ({
  itemId: `W${String(item).padStart(6, "0")}`, itemLabel: `#${item}`, itemTitle: title, itemStatus: status,
  workstreamId: workstream?.toLowerCase() ?? null, workstreamName: workstream, workstreamColor: null, blockId: stage?.toLowerCase() ?? null, blockTitle: stage,
  stageNumber: null, round, limit, extra: 0, waitingOn: status === "waiting" ? "checks" as const : null,
});

interface RunSeed { id: string; title: string; status: BoardRunRow["status"]; team: string; factory?: RunFactory; detail: string | null; minutes: number; tasks?: { done: number; total: number }; ended?: number }
const boardRunSeed: RunSeed[] = [
  { id: "first", title: "Dark mode for the settings page", status: "needs", team: "one-off team", factory: runFactory(52, "Dark mode for the settings page", null, null, "needs", 2), detail: "UI check waiting on you", minutes: 26 },
  { id: "second", title: "Rebrand Ensemble to Conductor", status: "working", team: "plan-build", factory: { ...runFactory(36, "Rebrand Ensemble to Conductor", "Development", "Build", "working", 1), blockId: "old-build", blockTitle: "Original Build stage" }, detail: null, minutes: 70, tasks: { done: 4, total: 11 } },
  { id: "plan-review", title: "Intake through Orca automations", status: "working", team: "plan-review", factory: runFactory(51, "Intake through Orca automations", "Development", "Planning", "working", 1), detail: "Review round 2", minutes: 40 },
  { id: "triage", title: "Dev load fails on .codegraph/daemon.sock", status: "working", team: "bug-triage", factory: runFactory(43, "Dev load fails on .codegraph/daemon.sock", "Support", "Triage", "working", 1), detail: "reproducing", minutes: 12 },
  { id: "waiting", title: "Fork inventory fields still talk about rebasing", status: "waiting", team: "bug-fix", factory: runFactory(40, "Fork inventory fields still talk about rebasing", "Support", "Fix", "waiting", 2), detail: "PR #61 checks running", minutes: 120 },
  { id: "escalated", title: "Reviewer effort not passed to the OMP agent", status: "escalated", team: "qa-live", factory: runFactory(46, "Reviewer effort not passed to the OMP agent", "Support", "QA", "escalated", 2), detail: "2 failed rounds", minutes: 200 },
  { id: "ended", title: "Start team runs from an approved plan, without chat confirmation", status: "ended", team: "plan-review", factory: runFactory(53, "Start team runs from an approved plan, without chat confirmation", "Development", "Planning", "working", 1), detail: "plan sent back to Planning", minutes: 432, ended: 12 },
  { id: "shipped", title: "Remove Chinese language support", status: "shipped", team: "release", factory: runFactory(34, "Remove Chinese language support", "Development", "Release", "shipped", 1, 1), detail: "v0.5.16", minutes: 468, ended: 28 },
];

const directRunSeed: RunSeed[] = [
  { id: "direct-review", title: "Review the release notes", status: "needs", team: "editorial", detail: null, minutes: 24, tasks: { done: 3, total: 8 } },
  { id: "direct-qa", title: "Verify the release candidate", status: "working", team: "qa-live", detail: null, minutes: 10, tasks: { done: 2, total: 5 } },
  { id: "direct-long", title: `Investigate a long-running direct task ${"unbrokenword".repeat(12)}`, status: "working", team: "investigation", detail: null, minutes: 12 },
  { id: "lead:direct-start", title: "Starting direct run", status: "working", team: "starter", detail: null, minutes: 14 },
  { id: "direct-five", title: "Check deployment", status: "waiting", team: "deploy", detail: null, minutes: 16 },
  { id: "direct-six", title: "Update documentation", status: "working", team: "docs-write", detail: null, minutes: 18 },
  { id: "direct-seven", title: "Inspect logs", status: "working", team: "operations", detail: null, minutes: 20 },
];

export const boardRunsFixture: BoardRunRow[] = boardRunSeed.map((seed) => ({
  id: seed.id, leadId: seed.id === "second" ? "starting" : `lead-${seed.id}`, title: seed.factory && !seed.title.startsWith(seed.factory.itemLabel) ? `${seed.factory.itemLabel} ${seed.title}` : seed.title, status: seed.status, kind: "run", team: seed.team, archived: false, projectId,
  factory: seed.factory ?? null, meta: { where: seed.factory?.workstreamName && seed.factory?.blockTitle ? `${seed.factory.workstreamName} › ${seed.factory.blockTitle}` : null, detail: seed.detail }, round: seed.factory?.round && seed.factory.limit ? { round: seed.factory.round, limit: seed.factory.limit, extra: 0 } : null,
  tasks: seed.tasks ?? { done: 0, total: 0 }, endReason: null, endedAt: seed.ended ? ago(seed.ended) : null, startedAt: ago(seed.minutes),
}));

export const directRunsFixture: BoardRunRow[] = directRunSeed.map((seed) => ({
  id: seed.id, leadId: seed.id === "lead:direct-start" ? "direct-start" : `lead-${seed.id}`, title: seed.title,
  status: seed.status, kind: seed.id === "lead:direct-start" ? "starting" : "run", team: seed.team, archived: false, projectId,
  factory: null, meta: { where: null, detail: seed.detail }, round: null, tasks: seed.tasks ?? { done: 0, total: 0 },
  endReason: null, endedAt: null, startedAt: ago(seed.minutes),
}));

const fullReport = "first";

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
    { file: ".conductor/teams/plan-review.team.json", title: "plan-review", team: { ...PRESET_TEAMS.find(({ id }) => id === "plan-review")!.team, name: "plan-review" }, errors: [], digest: "fixture" },
    { file: ".conductor/teams/ui-polish.team.json", title: "ui-polish", team: { ...planBuildPreset.team, name: "ui-polish", roles: [{ ...planBuildPreset.team.roles[0]!, name: "designer" }] }, errors: [], digest: "fixture" },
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

export function boardRunDetail(id: string, rows: readonly BoardRunRow[] = boardRunsFixture): RunDetail | null {
  const row = rows.find((run) => run.id === id);
  if (!row || row.kind === "starting") return null;
  return {
    id, title: row.title, mode: "team", archived: false, itemId: row.factory?.itemId ?? null, leadAgentId: row.leadId,
    reason: id === fullReport ? "Several roles touch shared files (API, UI, styles); they need a shared board and review." : "",
    ...(row.factory ? { factory: row.factory } : {}),
    boardLocator: { projectId: row.projectId, team: { title: row.team ?? "Build", file: buildTeamFile } },
    status: row.endedAt ? "closed" : "active", round: id === fullReport ? 2 : 1, rounds: 2, planApproval: id === fullReport, createdAt: row.startedAt,
    updatedAt: row.endedAt ?? row.startedAt, endedAt: row.endedAt, endReason: null, outcome: null, outcomeBy: null,
    derivedOutcome: null, outcomeNote: "", supersededBy: null,
    brief: id === fullReport ? { title: row.title, goal: "Users can switch the app between light, dark and system themes from Settings, and the choice sticks across reloads.", requirements: ["Persist the selected theme"], acceptance: ["Theme survives reload"], constraints: ["Use existing settings controls"], outOfScope: [], userConfirmation: "Keep the setting choice across reloads." } : null,
    plan: id === fullReport ? { template: "conductor-plan v1", path: "docs/plans/M2F5.5-PlanTemplate.md", digest: "4c0ffee91b62", phase: 2, phases: 2, source: "lead-draft", labels: [1, 2], entry: "Dark mode", review: "required-passed" } : null,
    signals: id === fullReport ? { seeded: 4, added: { member: 2, lead: 1 }, sentBack: 3, sentBackTasks: ["T1", "T2"], feedback: [], feedbackDropped: 0, planReturns: 1, drops: 1, reassigns: 2, roleChanges: 1, stalled: [{ task: "T2", round: 1 }], roundsPlanned: 2, roundsEntered: 2 } : null,
    leadReadSeq: 0,
    members: id === fullReport ? [
      { role: "api", agentId: "api-member", title: "API", state: "done", task: "Add theme preference support", result: "Implemented the preference endpoint.", collected: true, readSeq: 3, inboxSeq: 3, retired: false, dispatchedAt: ago(18), agent: "claude-code", model: "opus", live: null },
      { role: "ui", agentId: "ui-member", title: "UI", state: "attention", task: "Update appearance controls", result: null, collected: false, readSeq: 2, inboxSeq: 2, retired: false, dispatchedAt: ago(16), agent: "codex", model: "gpt-5", live: "working" },
      { role: "tester", agentId: "tester-member", title: "Tester", state: "working", task: "Verify theme persistence", result: null, collected: false, readSeq: 1, inboxSeq: 1, retired: false, dispatchedAt: ago(10), agent: "claude-code", model: "sonnet", live: "working" },
      { role: "reviewer", agentId: "reviewer-member", title: "Reviewer", state: "working", task: "Review the appearance controls", result: null, collected: false, readSeq: 1, inboxSeq: 1, retired: false, dispatchedAt: ago(8), agent: "codex", model: "gpt-5-codex", live: "working" },
    ] : id === "ended" ? [
      { role: "lead", agentId: "lead-ended", title: "Lead", state: "done", task: "Draft the plan", result: "Plan sent back to Planning.", collected: true, readSeq: 4, inboxSeq: 4, retired: false, dispatchedAt: ago(418), agent: "claude-code", model: "opus-5.5", live: null },
      { role: "builder", agentId: "builder-ended", title: "Builder", state: "done", task: "Prepare the implementation", result: "Delivered after the plan was approved.", collected: true, readSeq: 3, inboxSeq: 3, retired: false, dispatchedAt: ago(400), agent: "claude-code", model: "sonnet-5.5", live: null },
      { role: "reviewer", agentId: "reviewer-ended", title: "Reviewer", state: "failed", task: "Review the plan", result: "Sent the plan back to Planning.", collected: true, readSeq: 2, inboxSeq: 2, retired: false, dispatchedAt: ago(300), agent: "codex", model: "gpt-5.5-codex", live: null },
      { role: "checker", agentId: "checker-ended", title: "Checker", state: "done", task: "Confirm each finding is settled", result: "All findings settled.", collected: true, readSeq: 1, inboxSeq: 1, retired: false, dispatchedAt: ago(120), agent: "gemini", model: "gemini-2.5-pro", live: null },
    ] : [],
    tasks: id === fullReport ? [
      { id: "T1", title: "Add theme setting to preferences API", detail: "Persist light, dark and system choices.", role: "api", deps: [], waitingOn: [], files: ["src/api/preferences.ts"], state: "done", owner: "api-member", ownerTitle: "API", result: "Done", plan: { text: "Implement the endpoint first.", status: "approved", feedback: "", delivered: true }, feedback: "", createdBy: "lead", updatedAt: ago(9) },
      { id: "T2", title: "Build appearance selector", detail: "Add accessible controls in Settings.", role: "ui", deps: ["T1"], waitingOn: [], files: ["src/ui/settings.tsx"], state: "doing", owner: "ui-member", ownerTitle: "UI", result: "", plan: { text: "Use the existing segmented control.", status: "pending", feedback: "", delivered: false }, feedback: "", createdBy: "lead", updatedAt: ago(4) },
    ] : [],
    posts: id === fullReport ? [
      { seq: 1, round: 1, author: "lead", agentId: "lead-first", kind: "brief", text: "Please keep the setting choice across reloads.", to: ["all"], files: [], at: ago(19) },
      { seq: 2, round: 1, author: "ui", agentId: "ui-member", kind: "question", text: "Should system mode follow OS changes immediately?", to: ["lead"], files: [], at: ago(3) },
    ] : [],
    claims: id === fullReport ? [{ role: "api", agentId: "api-member", path: "src/api/preferences.ts", at: ago(12) }] : [],
    events: id === fullReport ? Array.from({ length: 13 }, (_, index) => ({ seq: index + 1, at: ago(20 - index), component: componentsOf("team")[index % 5]!, action: (["confirm", "assign", "done", "post", "claim"] as RunEvent["action"][])[index % 5]!, direction: index % 2 ? "in" as const : "out" as const, from: "lead" as const, to: index % 2 ? [] : ["plugin"], subject: `#${index + 1}`, note: "", count: 1 })) : [],
    batches: [],
  };
}

const activityItem = { id: "W000001", label: "#1", title: "Keep report filters after a refresh" };

const quietRows: ActivityRow[] = [
  { id: "2026-12-000103", at: ago(6), kind: "automation", actor: "conductor", filter: "automation",
    text: "Stall watch nudged bug-fix", meta: "#40 · no progress for 15 min after the e2e failure",
    itemId: stalledApproval.item.id, itemLabel: stalledApproval.item.label, runId: "waiting", target: { tab: "runs", run: "waiting" } },
  { id: "2026-12-000102", at: ago(600), kind: "conductor", actor: "conductor", filter: "conductor",
    text: "Quiet hours ended: held work starts", meta: "2 held", itemId: null, itemLabel: null, runId: null, target: null },
  { id: "2026-12-000101", at: ago(1140), kind: "conductor", actor: "conductor", filter: "conductor",
    text: "Quiet hours began: nothing new starts until 07:00", meta: "2 held", itemId: null, itemLabel: null, runId: null, target: null },
];

export function quietActivityPage(input: ActivityQuery): ActivityPage {
  const item = input.itemId === stalledApproval.item.id ? stalledApproval.item : null;
  const rows = quietRows.filter((row) => (!input.filter || input.filter === "all" || input.filter === row.filter)
    && (!input.itemId || input.itemId === row.itemId));
  return { rows: input.before ? [] : rows.slice(0, input.limit), nextBefore: null, count: item ? rows.length : null, item };
}

export function activityPage(input: ActivityQuery, long: boolean): ActivityPage {
  const events: (Pick<FactoryEvent, "kind" | "actor" | "action" | "text"> & Pick<ActivityRow, "meta" | "target" | "itemId">)[] = [
    { kind: "conductor", actor: "conductor", action: "routed", text: "#1 routed to Development", meta: "Workstream · Development", target: { tab: "workstreams", workstream: "development" }, itemId: activityItem.id },
    { kind: "you", actor: "user", action: "paused", text: "Factory paused", meta: "Nothing new starts", target: null, itemId: null },
    { kind: "team", actor: "lead", action: "started", text: long ? "Long unbroken label " + "release".repeat(90) : "Build started", meta: "Team · Build", target: { tab: "runs", run: "second" }, itemId: activityItem.id },
    { kind: "automation", actor: "automation", action: "sweep-ran", text: "GitHub sweep completed", meta: "3 results", target: { tab: "settings", section: "automations" }, itemId: null },
    { kind: "command", actor: "user", action: "started", text: "Factory command started", meta: "Command · Review", target: null, itemId: null },
    { kind: "github", actor: "github", action: "labeled", text: "#4 labeled factory", meta: "Repository · orca-conductor", target: { tab: "inbox" }, itemId: null },
    { kind: "you", actor: "user", action: "approval-granted", text: "approval-granted", meta: "", target: null, itemId: null },
    { kind: "decision", actor: "jev", action: "sent-to-you", text: "Jev", meta: "", target: null, itemId: null },
  ];
  const rows = events.flatMap(({ action, ...event }, index) => {
    const filter = activityFilterOf({ action, ...event });
    return filter && (!input.filter || input.filter === "all" || input.filter === filter) && (!input.itemId || input.itemId === event.itemId)
      ? [{ ...event, filter, id: `2026-12-00000${8 - index}`, at: ago(index < 5 ? index * 6 + 4 : 1800),
        itemLabel: event.itemId ? activityItem.label : null, runId: null }] : [];
  });
  const item = input.itemId === activityItem.id ? activityItem : null;
  return { rows: input.limit === 0 || input.before ? [] : rows, nextBefore: null, count: item ? 2 : null, item };
}

export function activityRunDetail(id: string): RunDetail | null {
  const run = boardRunDetail(id);
  if (!run) return null;
  if (id === "first") return { ...run, brief: null, plan: null, signals: null, planApproval: false, members: [], tasks: [], posts: [], claims: [], events: [], batches: [] };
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
    edge(`start:${qaLive.name}`, "conductor", `team:${qaLive.name}`, "start", 0, null),
    edge("back:release:shipped", "team:release", "conductor", "shipped", 1, ago(80)),
    edge("tick", "automation", "conductor", "tick", 1, ago(1)),
  ],
  directRuns: [],
  errors: { events: null, teams: null, directRuns: null },
};

export function fixtureOverviewProject(view: BoardOverviewView, project: BoardProjectView | undefined): BoardOverviewView {
  if (!project || view.scope.projectId === null || project.projectId === view.scope.projectId) return view;
  const name = `${project.projectId}-maintenance`;
  return {
    ...view,
    scope: { ...view.scope, projectId: project.projectId, projectName: project.name },
    directRuns: [],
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

const quietAutomation = { ...board.automation, state: "skipped" as const, reason: "quiet-hours", nextAt: null, quietUntil: quietHold.until };
const stallOffAutomation = { ...board.automation, stallWatchEnabled: false };

export const OVERVIEW_FIXTURES = {
  board,
  "quiet-hours": { ...board, automation: quietAutomation },
  "stall-off": { ...board, automation: stallOffAutomation },
  "paused-wins": { ...board, automation: { ...quietAutomation, paused: true, quietUntil: null } },
  "board-sample": { ...board, groups: sampleGroups },
  "direct-demo": { ...board, directRuns: projectDirectRuns(directRunsFixture.slice(0, 2)) },
  "direct-refresh": { ...board, directRuns: projectDirectRuns(directRunsFixture.slice(0, 1)) },
  "direct-seven": { ...board, groups: sampleGroups, directRuns: projectDirectRuns(directRunsFixture) },
  "direct-error": { ...board, errors: { ...board.errors, directRuns: "Run storage is unavailable." } },
  "direct-no-teams": { ...board, groups: [], edges: board.edges.filter((e) => !e.from.startsWith("team:") && !e.to.startsWith("team:")), directRuns: projectDirectRuns(directRunsFixture.slice(0, 2)) },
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
