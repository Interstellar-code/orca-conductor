import { z } from "zod";
import type { ApprovalsView, ComingUpEntry, DecisionActivity, DecisionsPage, RoundTrip, RunListEntry } from "./views";
import type { EvidenceView, UiCheck } from "./evidence";
import type { ActivityFilter } from "./board-activity";
import type { FactoryEventKind, WorkItem, WorkItemStatus } from "./work-items";
import type { LastResult } from "./command-result";
import type { UsedBy } from "./command-uses";
import type { FactoryCommand, resolveCommandOptions } from "./factory-settings";
import type { UiKind, UiTestSettings } from "./uitest";

export type UiTestView = {
  settings: UiTestSettings;
  /** Known uses are retained, but an empty usedBy list cannot prove a tester is unused. */
  usageIncomplete?: true;
  testers: {
    id: string; kind: UiKind; name: string; ref: string; what: string; best: string;
    /** Agents in neither list have unknown availability, not a confirmed incompatibility. */
    agents: string[]; unavailableFor: string[];
    offered: boolean; usedBy: string[]; note?: string;
  }[];
  commands: { id: string; name: string; kind: "terminal" }[] | null;
  skills: { names: string[] } | null;
  mcp: { names: string[] } | null;
  recordingAvailable: boolean;
};

export type CommandView = FactoryCommand & {
  options: ReturnType<typeof resolveCommandOptions>;
  last: LastResult | null;
  running: { since: string } | null;
  /** The reservation still blocks launch and removal, but the terminal outcome is unknown. */
  guarded?: true;
  usedBy: UsedBy[];
};
export type CommandFailure = { ok: false; error: { code: string; message: string } };
export type CommandsView = CommandFailure | {
  ok: true; projectId: string; root: string; revision: string; live: boolean;
  verdictsUnavailable?: true;
  capabilities: { resultFile: boolean; runNow: boolean; runNowReason: "unauthorized" | null };
  commands: CommandView[];
};
export type CommandRunPreview = Pick<FactoryCommand, "name" | "line" | "scope" | "timeoutMinutes"> & {
  requestId: string; projectId: string; token: string; expiresAt: number; cwd: string; resultPath: string | null;
};
export type CommandRunStatus = { state: "pending" | "running" | "finished" | "refused"; result?: LastResult; reason?: string; summary?: string };
export type CommandRunAnswer = { projectId: string; requestId: string; token: string; approve: boolean };
export type CommandRunDecision = { ok: true; invocationId: string } | { ok: true; declined: true } | { ok: false; code: string; error: string };

export const BOARD_TABS = [
  { id: "overview", label: "Overview" },
  { id: "inbox", label: "Inbox" },
  { id: "approvals", label: "Approvals" },
  { id: "workstreams", label: "Workstreams" },
  { id: "teams", label: "Teams" },
  { id: "runs", label: "Runs" },
  { id: "archive", label: "Archive" },
  { id: "activity", label: "Activity" },
  { id: "settings", label: "Settings" },
] as const;

export type BoardTab = (typeof BOARD_TABS)[number]["id"];

const id = z.string().optional();
const flag = z.literal(true).optional();
export const boardRouteSchema = z.discriminatedUnion("tab", [
  z.strictObject({ tab: z.literal("overview") }),
  z.strictObject({ tab: z.literal("inbox") }),
  z.strictObject({ tab: z.literal("approvals"), card: id, run: id, projectId: id }),
  z.strictObject({ tab: z.literal("workstreams"), workstream: id, block: id, edit: flag, problems: flag, projectId: id }),
  z.strictObject({ tab: z.literal("teams"), team: id, step: z.int().nonnegative().optional(), projectId: id }),
  z.strictObject({ tab: z.literal("runs"), run: id, start: flag }),
  z.strictObject({ tab: z.literal("archive"), run: id }),
  z.strictObject({ tab: z.literal("activity"), item: id, run: id, kind: id, digest: z.string().min(1).optional() }),
  z.strictObject({ tab: z.literal("settings"), section: id, command: id, new: flag }),
]);

export type BoardRoute = z.infer<typeof boardRouteSchema>;

export function normalizeBoardRoute(route: BoardRoute): BoardRoute {
  const parsed = boardRouteSchema.safeParse(route);
  return parsed.success ? parsed.data : { tab: route.tab };
}

export function routeKey(route: BoardRoute): string {
  return JSON.stringify(normalizeBoardRoute(route));
}

const boardLink = z.strictObject({
  conductorBoard: z.literal("factory"),
  projectId: z.string().min(1),
  note: z.string().optional(),
});

export type BoardLink = z.infer<typeof boardLink>;
export type BoardLinkError = { error: "invalid-json" | "invalid-link" };

export function parseBoardLink(text: string): { projectId: string } | BoardLinkError {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { error: "invalid-json" };
  }
  const link = boardLink.safeParse(value);
  return link.success ? { projectId: link.data.projectId } : { error: "invalid-link" };
}

// Local project identity for the project picker and selectors (M2 F5.6).
export interface BoardProjectView {
  projectId: string;
  name: string;
}

export interface ActivityQuery {
  filter?: ActivityFilter;
  itemId?: string;
  runId?: string;
  before?: string;
  through?: string;
  limit?: number;
  tabs?: BoardTab[];
  projectId?: string;
  workspacePath?: string;
  allProjects?: boolean;
}

export interface ActivityRow {
  undo?: DecisionActivity;
  id: string;
  at: string;
  kind: FactoryEventKind;
  filter: Exclude<ActivityFilter, "all">;
  text: string;
  meta: string;
  actor: string;
  itemId: string | null;
  itemLabel: string | null;
  runId: string | null;
  target: BoardRoute | null;
}

export interface ActivityPage {
  hasDecisions?: true;
  unreadableProjects?: string[];
  rows: ActivityRow[];
  nextBefore: string | null;
  count: number | null;
  item: { id: string; label: string; title: string } | null;
}

// Status names set by the workstream engine and gates (M2 F8 and F9).
export const ITEM_STATE_ICONS = {
  working: "▶",
  waiting: "◷",
  needs: "!",
  escalated: "▲",
  shipped: "✓",
} as const;

export const HANDOFF_LIVE_MS = 30_000;
export type OverviewNodeId = "github" | "manual" | "conductor" | "you" | "automation" | `team:${string}` | `run:${string}`;
export type OverviewEdgeKind = "issues" | "requests" | "waiting" | "approved" | "start" | "done" | "escalated" | "shipped" | "tick";
export interface OverviewEdge {
  id: string;
  from: OverviewNodeId;
  to: OverviewNodeId;
  kind: OverviewEdgeKind;
  count: number;
  lastAt: string | null;
}
export type OverviewTeamState = "working" | "waiting" | "limited" | "needs" | "escalated" | "idle";
export interface OverviewTeam {
  name: string;
  state: OverviewTeamState;
  roles: number;
  item: { label: string; title: string; stage: string; since: string; round: number | null; tasks: { done: number; total: number } | null;
    go: { to: "run" | "approvals"; id: string } | null; reason?: "out-of-credits"; resetsAt?: string } | null;
  extra: number;
  last: { label: string; title: string; at: string; runId: string | null } | null;
}
export interface OverviewGroup {
  id: string;
  name: string;
  color: string | null;
  shared: boolean;
  teams: OverviewTeam[];
}
export interface OverviewDirectRun {
  id: string;
  team: string | null;
  title: string;
  status: "working" | "waiting" | "needs";
  startedAt: string;
  tasks: { done: number; total: number };
}
export interface BoardOverviewView {
  jev?: ({ live: true } & Pick<DecisionsPage, "counts" | "roundTrips">) | { live: true; error: string };
  at: string;
  since: string;
  truncated: boolean;
  scope: { projectId: string | null; projectName: string | null; allProjects: boolean; reason: "no-focused-project" | null };
  intake: { github: { enabled: boolean; label: string | null; today: number }; manual: { enabled: boolean; today: number } };
  conductor: { routedToday: number; handoffsToday: number; reworkLimit: number };
  you: { waiting: number; approvedToday: number };
  automation: { name: string; everyMinutes: number; state: "ran" | "skipped" | "error" | "never"; reason: string | null; lastRunAt: string | null; nextAt: string | null; paused: boolean; quietUntil?: string | null; stallWatchEnabled?: boolean };
  groups: OverviewGroup[];
  directRuns: OverviewDirectRun[];
  edges: OverviewEdge[];
  errors: { events: string | null; teams: string | null; directRuns: string | null };
}

export interface CapacityView {
  projectId: string;
  inFlight: { used: number; max: number | null };
  workstreams: { id: string; name: string; used: number; cap: number | null }[];
  agents: { agent: string; used: number; max: number | null; on: boolean }[];
  waiting: {
    itemId: string;
    label: string;
    title: string;
    workstreamId: string;
    since: string;
    limit: "items" | "workstream" | "agent" | "settings";
    text: string;
    kind: "start" | "handoff";
  }[];
}

export interface TakenOverRow {
  projectId: string;
  itemId: string;
  label: string;
  title: string;
  workstream: string;
  block: string | null;
  parkedAt: string;
  parkedBy: "taken-over" | "stopped";
  worktreePath: string | null;
  workspaceId: string | null;
  seq: number;
  canReturn: boolean;
  why: string | null;
  lands: "block" | "inbox";
}

export interface BoardInboxItem {
  itemId: string;
  projectId: string;
  label: string;
  title: string;
  route?: Pick<NonNullable<WorkItem["route"]>, "source" | "score" | "jev">;
  duplicate?: WorkItem["duplicate"];
  flow: { awaiting: { kind: "held"; code: "duplicate-suspected" } } | null;
  revision: number | null;
  issueNumber: number | null;
}

export function hasJevRouteLabel(route: BoardInboxItem["route"]): boolean {
  if (!route) return false;
  const { source, score, jev } = route;
  if (source === "jev") return score !== null || !!jev?.answer.trim();
  return source === "owner" && !!jev?.answer.trim() && jev.score < jev.threshold;
}

export interface BoardInboxItemsView {
  scope: ApprovalsView["scope"];
  rows: BoardInboxItem[];
}

export interface TakenOverView {
  scope: ApprovalsView["scope"];
  rows: TakenOverRow[];
}

export interface BoardComingUpView {
  scope: ApprovalsView["scope"];
  entries: ComingUpEntry[];
  total: number;
}

export type GithubUrlResult = { url: string; reason: null } | { url: null; reason: string };

// Archive views (M4 F12.4).
export interface ArchiveQuery {
  q?: string;
  workstream?: string;
  team?: string;
  outcome?: ("done" | "partial" | "failed" | "cancelled" | "unknown")[];
  endedAfter?: string;
  sort?: "newest" | "oldest";
  projectId?: string | null;
  limit?: number;
  cursor?: string;
}

export interface ArchiveRow extends RunListEntry {
  itemId: string | null;
  itemLabel: string | null;
  itemTitle: string | null;
  itemRuns: number;
  workstream: { id: string; name: string; color: string } | null;
  stage: string | null;
  stageId?: string;
  followUpOf: string | null;
  notes: string;
  round: number;
  rounds: number;
}

export interface ArchivePage {
  rows: ArchiveRow[];
  total: number;
  nextCursor: string | null;
  facets: {
    workstreams: { id: string; name: string; color: string; count: number }[];
    none: number;
    teams: { title: string; count: number }[];
    unknown: number;
  };
}

export type ArchiveAction = { ok: true } | { ok: false; reason: "item-live" | "item-moved" | "item-shipped" | "no-item" | "item-gone" | "item-unavailable" | "team-gone" | "workspace-gone" };
export interface ItemNow {
  kind: "inbox" | "live" | "moved" | "shipped" | "ended" | "gone";
  runId: string | null;
  status?: WorkItemStatus;
  workstream?: string | null;
  stage?: string | null;
}
export interface ArchiveCriterion { index: number; text: string; verdict: { met: boolean | null; evidence: string } | null }
export type ArchiveDecision = { at: string; text: string } & (
  | { result: "pass" | "fail" | "unclear" | "approved" | "sent back" | "escalated" | "cancelled" | "warned"; by: "you" | "exit code" | "result file" }
  | { by: "jev"; score: number | null; outcome: RoundTrip["outcome"]; result: "decided" | "advice" | "unsure" | "no answer" }
);
export interface ArchiveTimelineEntry { at: string; text: string }
export type EvidenceImageResult =
  | { ok: true; mime: "image/png" | "image/jpeg" | "image/webp"; dataUrl: string; bytes: number }
  | { ok: false; reason: "missing" | "too-large" | "read-failed" };

export interface UiCheckView extends Pick<EvidenceView, "items" | "total" | "recording"> {
  runId: string;
  taskId: string;
  check: number;
  retired: boolean;
  historicalCount: number | null;
  verdict: Exclude<UiCheck["state"], "waiting"> | null;
  by: "user" | "exit-code" | null;
}

export interface RunEvidenceView {
  checks: UiCheckView[];
  deletedOn: string | null;
  deletedPeriod: "30" | "90" | null;
  problem: string | null;
  canOpen: boolean;
  canReveal: boolean;
}

export interface ArchiveDetail {
  row: ArchiveRow;
  lead: { agent: string | null; model: string | null } | null;
  teamFile?: string;
  closing: { text: string; source: "lead" | "plugin" };
  hasBrief: boolean;
  criteria: ArchiveCriterion[];
  journey: ArchiveRow[];
  now: ItemNow | null;
  members: { role: string; agent: string | null; model: string | null; state: "done" | "failed" | "working" | "attention" | "retired"; result: string | null }[];
  tasks: { id: string; title: string; state: "done" | "dropped" | "open"; owner: string | null; result: string; sentBack: boolean }[];
  decisions: ArchiveDecision[];
  evidence?: RunEvidenceView;
  changes: string[];
  timeline: ArchiveTimelineEntry[];
  followUp: ArchiveAction;
  reopen: ArchiveAction;
  problems: { part: string; message: string }[];
}
