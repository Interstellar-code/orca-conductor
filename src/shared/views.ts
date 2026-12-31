// What the panel, the team editor and the run report get from the worker.
import type { ApprovalErrorCode, ApprovalRecord, ApprovalState } from "./approvals";
import type { BoardRoute } from "./board-views";
import type { EndReason, PendingBrief, Run, RunMember, RunOutcome, StopSummary, SwapRecord } from "./collab";
import type { DecisionRecord, UndoVerdict } from "./decision-log";
import type { RunEvent } from "./flow";
import type { DecisionFallback, FactorySettings, ResolvedDecisionPoint } from "./factory-settings";
import type { FlowCounts, FlowNeeds } from "./flow-presets";
import type {
  IntakeAbandonedOutcome, IntakeAddFields, IntakeAddOutcome, IntakeAddResult, IntakeAutomationsResult, IntakeIssueFilters, IntakeIssueLink,
  IntakeIssuesResult, IntakeSendOutcome, IntakeSendResult, IntakeSource, IntakeSweepOutcome, IntakeSweepResult, IntakeSweepSkip,
} from "./intake";
import type { LimitAgent, LimitScope } from "./limits";
import type { CollabMode, TeamMode } from "./modes";
import type { RouteOutcome, RouteRequest, RouteTargetOption } from "./routing";
import type { Preset, Team } from "./team";
import type { FactoryEvent, FactoryEventKind, WorkItem, WorkItemKind, WorkItemStatus, WorkItemVisitIdentity } from "./work-items";
import type { ItemAwaiting, QualifiedBlock } from "./item-flow";
import type { Flow, FlowBlock, FlowBlockKind } from "./workstream-flow";
import type { FlowProblem } from "./workstream-validate";

export type { SkillEntry, SkillProblem, SkillsScan, SkillsView } from "./skills";

export interface DecisionView extends Pick<DecisionRecord,
  "id" | "revision" | "projectId" | "itemId" | "runId" | "taskId" | "point" | "pointLabel"
  | "question" | "answer" | "answerText" | "score" | "note" | "outcome" | "at"> {
  itemLabel: string;
  undo: UndoVerdict;
}

export interface DecisionsQuery {
  scope: { projectId: string } | { allProjects: true };
  outcome?: DecisionRecord["outcome"];
  since?: string;
  limit?: number;
  before?: string;
}

export interface DecisionCounts {
  day: string;
  decided: number;
  adviceOnly: number;
  sentToYou: number;
  noAnswer: number;
  undone: number;
  undoable: number;
}

export interface RoundTrip extends Pick<DecisionRecord,
  "id" | "at" | "point" | "question" | "answer" | "score" | "note" | "outcome" | "latencyMs"> {
  itemLabel: string;
}

export interface Advice extends Pick<DecisionRecord, "point" | "note" | "eventId"> {
  answer: string;
  score: number;
  text: string;
}

export interface DecisionsPage {
  unreadableProjects?: string[];
  enabled: boolean;
  rows: DecisionView[];
  total: number;
  nextBefore: string | null;
  counts: DecisionCounts;
  roundTrips: RoundTrip[];
}

export interface DigestCounts {
  shipped: number;
  waiting: number;
  escalated: number;
}

export interface DigestRow {
  id: string;
  label: string;
  title: string;
  workstream: string | null;
  target: BoardRoute | null;
}

export interface DigestSection {
  id: string;
  title: string;
  lines: readonly string[];
}

export interface DigestProjectView {
  projectId: string;
  name: string;
  since: string;
  until: string;
  counts: DigestCounts;
  shipped: DigestRow[];
  waiting: (DigestRow & { why: string; ageMs: number })[];
  escalated: (DigestRow & { why: string; at: string })[];
  fallbackMoves: number;
  stallNudges: number;
  sections?: readonly DigestSection[];
}

export interface DigestView {
  id: string;
  slot: string;
  at: string;
  late: boolean;
  counts: DigestCounts;
  projects: DigestProjectView[];
}

export interface LimitSessionView {
  sessionId: string;
  role: "lead" | "member";
  runId: string | null;
  memberRole: string | null;
  projectId: string | null;
  workspaceId: string | null;
}

export interface LimitView {
  /** Uses the model name as launched; aliases are not merged. */
  key: string;
  agent: LimitAgent;
  model: string | null;
  since: string;
  resetsAt: string | null;
  expiresAt: string;
  source: "screen" | "conversation" | "start-failure" | "manual";
  scope: LimitScope;
  matcherId: string | null;
  quote: string | null;
  hits: number;
  active: boolean;
  sessions: LimitSessionView[];
}

export interface LimitsView {
  ok: boolean;
  now: string;
  limits: LimitView[];
  builtin: Record<LimitAgent, { id: string; text: string; verified: boolean; cliVersions: string | null }[]>;
  problem: string | null;
}

export type ClearLimitResult = { ok: true } | { ok: false; error: string };

/** Project-scoped factory reads never silently widen to all projects. */
export interface ProjectSelector {
  projectId?: string;
  workspacePath?: string;
}

export type ApprovalSelector = ProjectSelector & { allProjects?: boolean };
export type WorkstreamsSelector = ProjectSelector & { allProjects?: boolean };
/** With a `workspaceId` or `workspacePath`, a plan lookup skips approvals bound to another workspace. */
export type ApprovalLookup = ApprovalSelector & ({ planPath: string; phase: number | null; workspaceId?: string } | { itemId: string; blockId: string; visitAt: string });
export type ApprovalView = {
  [K in ApprovalRecord["kind"]]: Omit<Extract<ApprovalRecord, { kind: K }>, "mac" | "history" | "principal">;
}[ApprovalRecord["kind"]] & {
  state: ApprovalState;
  principal: Pick<ApprovalRecord["principal"], "type" | "via">;
  kickoffStatus?: "pending" | "failed";
};

export type OwnerResult<T extends object = Record<never, never>> = ({ ok: true } & T) | { ok: false; code: ApprovalErrorCode; error: string };

export interface GrantRequestView {
  requestId: string;
  action: string;
  target: string;
  detail: string;
  code: string;
  openedAt: string;
  expiresAt: string;
}

export type {
  IntakeAddOutcome, IntakeAddResult, IntakeAutomationsResult, IntakeIssuesResult, IntakeSendOutcome, IntakeSendResult,
  IntakeSweepResult,
} from "./intake";

/** Project aggregation is explicit, never a fallback for an unresolved selector. */
export type IntakeReadSelector = (ProjectSelector & { allProjects?: false }) | {
  allProjects: true; projectId?: never; workspacePath?: never;
};
export type IntakeAddInput = ProjectSelector & { attemptId: string; title: string; kind: WorkItemKind }
  & Partial<Pick<IntakeAddFields, "details" | "goesTo" | "openIssue">>;
export type IntakeAddOutcomeInput = ProjectSelector & { attemptId: string };
export type IntakeResumeInput = ProjectSelector & { requestId: string };
export type IntakeIssuesInput = IntakeReadSelector & IntakeIssueFilters;
export type IntakeSendInput = ProjectSelector & { sendId: string; numbers: number[] };
export type IntakeSendOutcomeInput = ProjectSelector & { sendId: string };
export type IntakeAutomationsInput = ProjectSelector & { create?: boolean };

export interface IntakeStatus {
  manual: { enabled: boolean };
  github: {
    enabled: boolean;
    readiness: "unknown" | "ready" | "failed";
    error: { code: string; message: string } | null;
  };
  paused: boolean;
  pausedReason: string | null;
  hold?: FactoryStartHold | null;
  sweepMinutes: number;
  lastSweepAt: string | null;
  nextSweepAt: string | null;
  sweepResult: IntakeSweepOutcome | null;
  sweepReason: string | null;
}

interface IntakeProjectScope {
  projectId: string;
  projectName: string;
}

export interface ManualPendingRow {
  source: "manual";
  requestId: string;
  title: string;
  kind: WorkItemKind;
  goesTo: IntakeAddFields["goesTo"];
  issue: IntakeIssueLink | null;
  createdAt: string;
}

export interface GithubPendingRow extends IntakeIssueLink {
  source: "github";
  title: string;
  labels: string[];
  labeledAt: string | null;
}

export interface BlockedIntakeRow {
  source: IntakeSource;
  key: string;
  title: string;
  reason: "source-off" | "paused" | "quiet-hours" | "uncertain-send" | "unverified-claim" | "uncertain-create";
  since: string;
  resumeRequestId?: string;
}

export interface FactoryPendingView {
  work: boolean;
  count: number;
  paused: boolean;
  pausedReason: IntakeSweepSkip | null;
  blocked: BlockedIntakeRow[];
  githubError: string | null;
}

type FactoryStartHold = { reason: "paused"; until: null } | { reason: "quiet-hours"; until: string };
export type FactoryStartHoldView = FactoryStartHold & { heldCount: number };

export interface FactoryStatusView {
  projectId: string;
  paused: boolean;
  pausedSince: string | null;
  heldCount: number;
  hold: FactoryStartHoldView | null;
  sweep: {
    state: "waiting" | "running" | "off";
    pausedReason: "paused" | "intake-off" | "busy" | "quiet-hours" | null;
  };
}

export interface RetryStateView {
  limit: number;
  extra: number;
  used: number;
  nextRound: number;
  pastLimit: boolean;
}

export type FactoryStatusResult = ({ ok: true; changed?: boolean } & FactoryStatusView)
  | { ok: false; error: FactoryServiceError<FactorySettingsViewErrorCode | "state_unreadable" | "state_write_failed" | "resume_pending" | "resume_mismatch"> };

export interface WorkItemFlowView {
  gate: (QualifiedBlock & {
    title: string;
    purpose: NonNullable<Extract<FlowBlock, { kind: "gate" }>["purpose"]> | null;
    visit: string;
    visitAt: string;
    state: "waiting" | "timed-out" | "approved" | "sent-back" | "skipped";
    canSendBack: boolean;
    operationId: string | null;
    note: string | null;
  }) | null;
  escalation: {
    code: ItemAwaiting["code"]; why: string; at: string; retryable: boolean;
    workstream: string | null; block: string | null; visit: string | null; visitAt: string | null;
  } | null;
  held: { next: QualifiedBlock; since: string } | null;
  rework: RetryStateView | null;
}

export interface IntakePendingView extends FactoryPendingView {
  manual: ManualPendingRow[];
  github: GithubPendingRow[];
}

export interface AggregateIntakePendingView extends IntakePendingView {
  manual: (ManualPendingRow & IntakeProjectScope)[];
  github: (GithubPendingRow & IntakeProjectScope)[];
  blocked: (BlockedIntakeRow & IntakeProjectScope)[];
}

export type ProjectIntakeStatus = IntakeStatus & IntakeProjectScope;

export type ProjectIntakeIssues = IntakeIssuesResult & IntakeProjectScope;

/** Project-scoped worker contract shared by the panel and public command client. */
export interface IntakeApi {
  intakeStatus(input?: IntakeReadSelector): Promise<IntakeStatus | ProjectIntakeStatus[]>;
  intakeAdd(input: IntakeAddInput): Promise<IntakeAddResult>;
  intakeResume(input: IntakeResumeInput): Promise<IntakeAddResult>;
  intakeAbandon(input: IntakeResumeInput): Promise<IntakeAbandonedOutcome>;
  intakeAddOutcome(input: IntakeAddOutcomeInput): Promise<IntakeAddOutcome>;
  intakeIssues(input?: IntakeIssuesInput): Promise<IntakeIssuesResult | ProjectIntakeIssues[]>;
  intakeSend(input: IntakeSendInput): Promise<IntakeSendResult>;
  intakeSendOutcome(input: IntakeSendOutcomeInput): Promise<IntakeSendOutcome>;
  intakePending(input?: IntakeReadSelector): Promise<IntakePendingView | AggregateIntakePendingView>;
  intakeSweep(input?: ProjectSelector): Promise<IntakeSweepResult>;
  intakeAutomations(input?: IntakeAutomationsInput): Promise<IntakeAutomationsResult>;
  factoryPending(input?: ProjectSelector): Promise<FactoryPendingView>;
}

export type FactoryRootErrorCode = "no_project" | "remote_project" | "ambiguous" | "invalid_selector" | "host_failed";
export type FactoryServiceError<Code extends string> = { code: Code; path: string; message: string };
export type FactorySettingsViewErrorCode = FactoryRootErrorCode | "invalid_json" | "invalid_settings" | "unsupported_version"
  | "read_failed" | "write_failed" | "invalid_routing_target" | "duplicate_routing_condition" | "routing_rule_not_found"
  | "stale_revision" | "owner_unverified" | "event_failed";
export type FactorySettingsView = {
  ok: true;
  projectId: string;
  root: string;
  path: string;
  source: "file" | "defaults";
  revision: string;
  settings: FactorySettings;
  memberLimitStrategy: SwapRecord["strategy"];
  paused: boolean;
  pausedSince: string | null;
  hold: FactoryStartHoldView | null;
  stateError?: FactoryServiceError<"state_unreadable">;
  decisions: ResolvedDecisionPoint[];
} | { ok: false; error: FactoryServiceError<FactorySettingsViewErrorCode> };

export interface RoutingRuleView {
  id: string;
  when: string;
  workstreamId: string;
  workstream: string;
  firstStage: string | null;
  active: boolean;
  problem: string | null;
}

export type RoutingFailure = { ok: false; error: FactoryServiceError<string> };
export type RoutingView = {
  ok: true;
  projectId: string;
  rules: RoutingRuleView[];
  fallback: DecisionFallback;
  manual: { when: string; workstream: string; firstStage: string };
} | RoutingFailure;
export type RoutesByProject = RoutingView | { ok: true; projects: (RoutingView & { projectId: string })[] };
export type RoutingTestView = { ok: true; projectId: string; outcome: RouteOutcome } | RoutingFailure;
export type RouteTargetsView = {
  ok: true;
  projectId: string;
  options: RouteTargetOption[];
  item?: { expectedRevision: number; expectedVisit: WorkItemVisitIdentity | null };
} | RoutingFailure;
export interface OwnerRouteInput extends ProjectSelector {
  itemId: string;
  request: Exclude<RouteRequest, { mode: "use-stored-target" }>;
  expectedRevision: number;
  expectedVisit: WorkItemVisitIdentity | null;
}

export type FlowFileErrorCode = "invalid_json" | "invalid_flow" | "read_failed";
export type FlowServiceErrorCode = FactorySettingsViewErrorCode | FlowFileErrorCode | "exists" | "invalid_id" | "unknown_preset";

export interface FlowFileView {
  id: string;
  path: string;
  flow: Flow;
  problems: FlowProblem[];
  stageNumbers: Record<string, string>;
  counts: FlowCounts;
  digest: string;
  modifiedAt: string;
}

export interface BadFlow extends FactoryServiceError<FlowFileErrorCode> {
  id: string;
  issuePath?: string;
}

export interface FlowPresetView {
  id: string;
  name: string;
  color: string;
  installed: boolean;
  needs: FlowNeeds;
  counts: FlowCounts;
}

export type FlowsView = {
  ok: true;
  projectId: string;
  root: string;
  flows: FlowFileView[];
  bad: BadFlow[];
  presets: FlowPresetView[];
} | { ok: false; error: FactoryServiceError<FlowServiceErrorCode> };

export type FlowWriteView = (FlowFileView & { ok: true; projectId: string; root: string })
  | { ok: false; error: FactoryServiceError<FlowServiceErrorCode> };

export type WorkstreamLiveState = "escalated" | "needs" | "waiting" | "working" | "idle";

export interface WorkstreamBlockView {
  id: string;
  kind: FlowBlockKind;
  stage: string | null;
  title: string;
  team: string | null;
  lead: { agent: string; model: string | null } | null;
  roles: number | null;
  skills: string[];
  exit: Extract<FlowBlock, { kind: "team" }>["exit"] | null;
  reworkMax: number | null;
  live: { items: number; state: WorkstreamLiveState } | null;
  last?: { ok: boolean; text: string; at: string } | null;
}

export interface WorkstreamRunningItem {
  projectId: string;
  itemId: string;
  label: string;
  title: string;
  blockId: string;
  stageTitle: string;
  team: string | null;
  state: Exclude<WorkstreamLiveState, "idle">;
  awaiting: ItemAwaiting["kind"] | null;
  since: string;
  round: number | null;
  rounds: number | null;
  go: { to: "run" | "approvals"; id: string; projectId: string } | null;
}

export interface WorkstreamTeamUsage {
  projectId: string;
  teamKey: string;
  stages: { projectId: string; workstreamId: string; workstream: string; blockId: string; stageTitle: string }[];
}

export interface WorkstreamsView {
  workstreams: {
    projectId: string;
    projectName: string;
    id: string;
    name: string;
    color: string;
    digest: string;
    summary: { stages: number; decisions: number; commands: number; gates: number; inFlight: number | null };
    blocks: WorkstreamBlockView[];
    problems: FlowProblem[];
    running: WorkstreamRunningItem[];
  }[];
  teams: WorkstreamTeamUsage[];
  projectProblems?: { projectId: string; projectName: string; message: string }[];
}

/** Present only when the run's factory item can be joined. */
export interface RunFactory {
  itemId: string;
  itemLabel: string;
  itemTitle: string;
  itemStatus: WorkItemStatus;
  workstreamId: string | null;
  workstreamName: string | null;
  workstreamColor: string | null;
  blockId: string | null;
  blockTitle: string | null;
  stageNumber: string | null;
  round: number | null;
  limit: number | null;
  extra: number;
  waitingOn: "checks" | null;
}

type RunEndFields = Pick<Run, "endedAt" | "endReason" | "outcome" | "outcomeBy" | "derivedOutcome" | "outcomeNote" | "supersededBy">;
type RunLimitFields = Pick<Run, "swaps" | "roleRuntime" | "limitWait" | "restart">;
type RunMemberLaunchFields = Pick<RunMember, "limit" | "replacedBy" | "replaces" | "skills" | "skillsMissing">;

export interface RunView extends RunEndFields, RunLimitFields {
  id: string;
  stopCleanup?: StopSummary;
  itemId: string | null;
  factory?: RunFactory;
  mode: CollabMode;
  title: string;
  status: "active" | "closed";
  round: number;
  rounds: number;
  planApproval: boolean;
  createdAt: string;
  updatedAt: string;
  brief: { title: string; goal: string; acceptance: string[] } | null;
  members: (RunMemberLaunchFields & { role: string; agentId: string; title: string; state: RunMember["state"]; task: string; retired: boolean; agent: string | null; model: string | null })[];
  tasks: { id: string; title: string; role: string | null; state: "todo" | "doing" | "done" | "dropped"; ownerTitle: string | null; waitingOn: string[]; plan: "pending" | "approved" | "rejected" | null; sentBack: boolean }[];
  posts: { seq: number; round: number; author: string; kind: string; text: string; to: string[]; at: string }[];
  postCount: number;
  claims: { role: string; path: string }[];
  /** The latest events; `eventCount` is how many the run has kept. */
  events: RunEvent[];
  eventCount: number;
  batches: { round: number; title: string; packets: number; warnings: number; followUp: boolean; summarized: boolean }[];
}

/** A work item as the board lists it: the plugin's id, its label and its state. */
export interface WorkItemSummary extends Pick<WorkItem, "projectId" | "workspaceId" | "labels" | "goesTo"> {
  id: string;
  label: string;
  title: string;
  kind: WorkItemKind;
  status: WorkItemStatus;
  /** The stage the item is in now, or null when it is in none. */
  currentStage: string | null;
  projectName: string | null;
  /** The number of distinct runs that served the item's stages. */
  runCount: number;
  updatedAt: string;
  flow: WorkItemFlowView | null;
}

/** A work item in full, with the stage it is in and the runs that served it. */
export interface WorkItemView extends Omit<WorkItem, "flow"> {
  currentStage: string | null;
  runCount: number;
  flow: WorkItemFlowView | null;
}

/** What the items list is asked for. */
export interface ItemsQuery {
  status?: WorkItemStatus;
  kind?: WorkItemKind;
  /** Exact match on the item's project path. */
  projectPath?: string;
  /** Exact match on the Orca project id. */
  projectId?: string;
  /** 1 to 200, default 50. */
  limit?: number;
}

/** What the event log is asked for. */
export interface EventsQuery {
  /** An integer from 1 to 200, default 50. */
  limit?: number;
  /** The id of the last event of the previous page; the next page is strictly older. */
  before?: string;
  /** An exact item id. */
  itemId?: string;
  /** An exact run id. */
  runId?: string;
  /** One or more of the seven kinds. An empty array matches nothing. */
  kind?: FactoryEventKind[];
  /** Explicit factory-feed scope; omitted only for legacy unscoped reads. */
  scope?: { projectId: string; allProjects?: never } | { allProjects: true; projectId?: never };
  /** Inclusive lower timestamp bound. */
  since?: string;
}

export interface DecisionActivity extends Pick<UndoVerdict, "state" | "reason" | "message"> {
  decisionId: string;
  revision: number;
}

/** One page of factory events, newest first. */
export interface FactoryEventPage {
  unreadableProjects?: string[];
  events: (FactoryEvent & { undo?: DecisionActivity })[];
  /** The id to page from next, or null when the page is the last one. */
  nextBefore: string | null;
}

export interface RunDetail extends RunEndFields, RunLimitFields {
  id: string;
  itemId: string | null;
  factory?: RunFactory;
  stopCleanup?: StopSummary;
  /** Navigation context resolved from persisted run/session identity, never from the focused workspace. */
  boardLocator?: {
    projectId: string | null;
    team: { title: string; file: string | null } | null;
    where?: { workstream: string; block: string };
  };
  archived: boolean;
  /** The lead's terminal. */
  leadAgentId: string;
  mode: CollabMode;
  title: string;
  reason: string;
  status: "active" | "closed";
  round: number;
  rounds: number;
  planApproval: boolean;
  createdAt: string;
  updatedAt: string;
  brief: { title: string; goal: string; requirements: string[]; acceptance: string[]; constraints: string[]; outOfScope: string[]; userConfirmation: string } | null;
  plan: NonNullable<Run["plan"]> | null;
  signals: NonNullable<Run["signals"]> | null;
  leadReadSeq: number;
  members: (RunMemberLaunchFields & { role: string; agentId: string; title: string; state: RunMember["state"]; task: string; result: string | null; collected: boolean; readSeq: number; inboxSeq: number; retired: boolean; dispatchedAt: string; agent: string | null; model: string | null; live: string | null })[];
  tasks: { id: string; title: string; detail: string; role: string | null; deps: string[]; waitingOn: string[]; files: string[]; state: "todo" | "doing" | "done" | "dropped"; owner: string | null; ownerTitle: string | null; result: string; plan: { text: string; status: "pending" | "approved" | "rejected"; feedback: string; delivered: boolean } | null; feedback: string; createdBy: string; updatedAt: string }[];
  posts: { seq: number; round: number; author: string; agentId: string; kind: string; text: string; to: string[]; files: string[]; at: string }[];
  claims: { role: string; agentId: string; path: string; at: string }[];
  events: RunEvent[];
  batches: { round: number; title: string; reason: string; at: string; taskIds: string[]; warnings: string[]; followUp: boolean; summary: string; summaryAt: string | null }[];
}

export interface ArchivedRunView extends Pick<RunView, "id" | "title" | "mode" | "createdAt" | "endedAt" | "endReason" | "outcome"> {
  projectPath: string | null;
  projectName: string | null;
  status: "closed";
  leadAgentId: string;
  team: string | null;
  outcomeBy: "plugin" | "lead" | null;
  updatedAt: string;
  members: { total: number; working: number; attention: number; failed: number };
  tasks: { done: number; total: number };
}

/** Which runs a list covers: the ones in memory, the archived ones, or both. */
export type RunScope = "live" | "archived" | "all";

export interface RunListQuery {
  scope?: RunScope;
  /** Activity picker: active first, then most recently updated. */
  order?: "activity";
  status?: "active" | "closed";
  /** Inclusive ISO end-time boundary; entries without an end time do not match. */
  endedAfter?: string;
  waitingOn?: "checks";
  /** Outcomes to match; "unknown" is a closed run with no outcome. */
  outcome?: (RunOutcome | "unknown")[];
  /** A lead id, or a unique prefix of one. */
  lead?: string;
  /** The Orca project id, shared by all worktrees of the repository. */
  projectId?: string;
  /** The lead's checkout path, matched exactly. */
  projectPath?: string;
  /** How many entries a page holds, 1 to 200. */
  limit?: number;
  /** The nextCursor of the previous page. */
  cursor?: string;
}

export type ApprovalKind = "brief" | "plan-gate" | "release-gate" | "generic-gate" | "ui-check" | "escalation" | "held" | "decision" | "route";
export type ApprovalFilter = "all" | "plans" | "ui" | "escalations";
export type EscalationReason = "rework-limit" | "gate-timeout" | "stage-time" | "lead-never-started" | "approval-missing" | "flow-problems" | "command-stopped" | "handoff-capacity-cycle"
  | "out-of-credits" | "agent-off" | "stalled" | "skill-missing" | "ui-check-waiting";

export interface ApprovalsQuery extends ApprovalSelector {
  filter?: ApprovalFilter;
  runId?: string;
  limit?: number;
  comingUpLimit?: number;
  actionableOnly?: boolean;
  cardId?: string;
}

export interface ApprovalLink {
  kind: "plan" | "run" | "run-report" | "lead" | "item";
  label: string;
}

export interface ApprovalAction {
  name: "confirm-brief" | "approve" | "send-back" | "retry" | "take-over" | "answer-yes" | "answer-no" | "route";
  label: string;
  enabled: boolean;
  why: string | null;
  needsNote: boolean;
}

/** F9's resolved outcome for approving this exact waiting gate visit. */
export type ApprovalContinuation =
  | { kind: "ship" }
  | { kind: "team"; workstream: string; block: string; label: string }
  | { kind: "command"; workstream: string; block: string; label: string }
  | { kind: "end"; workstream: string; block: string; label: string };

export interface ApprovalCard {
  id: string;
  kind: ApprovalKind;
  revision: string;
  project: { id: string | null; name: string | null; path: string | null };
  where: { workstream: string | null; stage: string | null; text: string };
  item: { id: string; label: string; title: string } | null;
  title: string;
  /** When the owner's wait began. For a timed-out gate this is the gate visit, not the timeout. */
  since: string;
  waitingSeconds: number;
  /** When a gate timed out into an escalation, if that differs from `since`. */
  escalatedAt?: string;
  summary: string;
  brief: { goal: string; acceptance: number; roles: string[]; tasks: number } | null;
  plan: { path: string; digest: string; phase: number | null; review: string | null } | null;
  continuation: ApprovalContinuation | null;
  escalation: { reason: EscalationReason; round: number; retry: RetryStateView | null; lastFinding: string | null; workstreamId?: string } | null;
  decision: { point: string | null; question: string } | null;
  route: { code: string; choices: { workstream: string; block: string | null; label: string }[] } | null;
  evidence: {
    items: { id: string; label: string; step: number | null; failed: boolean; check: number | null }[];
    total: number;
    recording: { id: string; seconds: number } | null;
    source: string;
    failedStep: number | null;
  } | null;
  advice: { point: string; answer: string; score: number | null; text: string; note: string | null; eventId?: string } | null;
  run: { id: string; leadAgentId: string; team: string | null; round: number; rounds: number; progress: { done: number; total: number } } | null;
  worktreePath: string | null;
  links: ApprovalLink[];
  actions: ApprovalAction[];
  retryModel: string | null;
}

export interface ApprovalCounts {
  waitingOnYou: number;
  byKind: Record<ApprovalKind, number>;
  byFilter: Record<ApprovalFilter, number>;
  actionableByKind: Record<ApprovalKind, number>;
  actionableByFilter: Record<ApprovalFilter, number>;
  escalated: number;
  waitingOnLeads: number;
  oldestSince: string | null;
  approvedToday: { byYou: number; byLeads: number };
}

export interface ApprovalLast {
  actionId: string;
  cardId: string;
  message: string;
  at: string;
  undoable: boolean;
  undoUntil: "next-block-start" | null;
  worktreePath?: string;
  workspaceId?: string;
}

export interface ComingUpEntry {
  item: NonNullable<ApprovalCard["item"]>;
  gate: string;
  gateKind: "plan-gate" | "release-gate" | "generic-gate" | "ui-check";
  after: string | null;
  hops: number;
  uncertain: boolean;
  run: { id: string; team: string | null; progress: { done: number; total: number } } | null;
}

export interface MemberPlanRow {
  taskId: string;
  title: string;
  role: string | null;
  member: string | null;
  status: "pending" | "approved" | "rejected";
  text: string;
  verdict: string;
  delivered: boolean;
  updatedAt: string;
}

export interface MemberPlanRun {
  runId: string;
  title: string;
  team: string | null;
  item: { id: string; label: string } | null;
  counts: { waiting: number; sentBack: number; approved: number };
  plans: MemberPlanRow[];
}

export interface ApprovalsView {
  scope: { projectId: string | null; allProjects: boolean; reason: "no-focused-project" | null };
  filter: ApprovalFilter;
  cards: ApprovalCard[];
  counts: ApprovalCounts;
  last: ApprovalLast | null;
  comingUp: { entries: ComingUpEntry[]; total: number };
  memberPlans: MemberPlanRun[];
  problems: string[];
  at: string;
}

export type ApprovalError = "stale" | "gone" | "note-required" | "unsupported" | "not-owner" | "final" | "grant-failed" | "host-failed" | "failed";
export type ApprovalResult =
  | { ok: true; message: string; last: ApprovalLast | null; worktreePath?: string; workspaceId?: string; cleanupFailures?: string[]; briefConfirmation?: { saved: boolean; notified: boolean; started: boolean } }
  | { ok: false; error: ApprovalError; message: string };

export type AutomationName = "Intake sweep" | "GitHub label trigger" | "Stage hand-off" | "Stall watch" | "Daily digest";

export interface FactorySummary {
  scope: ApprovalsView["scope"];
  intake: number;
  automations: {
    name: AutomationName;
    enabled: boolean;
    lastRunAt: string | null;
    nextAt: string | null;
    state: "ran" | "skipped" | "error" | "never";
    reason: string | null;
    detail: string | null;
  }[];
  inFlight: number;
  shippedThisWeek: number;
  escalations: number;
  waitingOnYou: number;
  /** Projects whose factory settings could not be read; their automations are left out. Absent when there are none. */
  problems?: string[];
  at: string;
}

/** One run as a list row: what a run needs to be listed, and nothing more. */
export interface RunListEntry extends Pick<Run, "limitWait"> {
  id: string;
  factory?: RunFactory;
  archived: boolean;
  mode: CollabMode;
  title: string;
  status: "active" | "closed";
  outcome: RunOutcome | null;
  outcomeBy: "plugin" | "lead" | null;
  endReason: EndReason | null;
  createdAt: string;
  updatedAt: string;
  endedAt: string | null;
  leadAgentId: string;
  /** The team's title, from the lead session. */
  team: string | null;
  /** The Orca project id, if known. */
  projectId: string | null;
  /** The lead's checkout. */
  projectPath: string | null;
  projectName: string | null;
  tasks: { done: number; total: number };
  members: { total: number; working: number; attention: number; failed: number };
}

export interface RunListPage {
  entries: RunListEntry[];
  /** Entries matching the scope and the filters, before the cursor and the limit. */
  total: number;
  /** The cursor of the next page; null on the last one. */
  nextCursor: string | null;
}

export interface PendingBriefView {
  factory?: true;
  brief: { title: string; goal: string; requirements: string[]; acceptance: string[]; constraints: string[]; outOfScope: string[] };
  roles: string[];
  rounds: number;
  planApproval: boolean;
  tasks: { title: string; detail: string; role: string | null; after: string[]; files: string[] }[];
  at: string;
  revision?: string;
  plan?: NonNullable<PendingBrief["plan"]> | null;
  confirmed: boolean;
}

/** The part of a lead's team the panel shows: its mode, lead runtime and preset. Role instructions stay in the worker. */
export type LeadTeamView = Pick<Team, "mode" | "lead" | "preset">;

/** A lead session as the panel lists it. */
export interface LeadView {
  terminalId: string;
  workspaceId: string | null;
  /** The Orca project id, if known. */
  projectId: string | null;
  workspaceName: string;
  path: string;
  teamTitle: string;
  source: string;
  team: LeadTeamView;
  configured: TeamMode;
  override: TeamMode | null;
  locked: CollabMode | null;
  effective: TeamMode;
  state: "working" | "blocked" | "waiting" | "done" | "ended" | "unknown";
  createdAt: string;
  ended: boolean;
  roles: { name: string; candidate: string; agent: string; model?: string }[];
  members: { terminalId: string; role: string; title: string; agent: string; model?: string; state: string }[];
  pendingBrief: PendingBriefView | null;
  /** The lead's open question to the owner; absent when it has none. */
  ownerQuestion?: { id: string; text: string; at: string };
  run: RunView | null;
  runCount: number;
}

export interface ProjectView {
  id: string;
  name: string;
  path: string;
  kind: "git" | "folder";
  hostId: string;
  teams: { file: string; title: string; errors: string[]; mode: TeamMode | null }[];
  /** Team inventory could not be read; the empty list is not authoritative. */
  teamProblem?: string;
}

export interface WorkspaceAgentView {
  terminalId: string;
  title: string | null;
  agent: string | null;
  state: string;
  role: "lead" | "member" | null;
}

export interface AppState {
  /** The focused workspace, with its agents. */
  focused: { workspaceId: string | null; name: string; branch: string; path: string | null; projectId: string | null; projectPath: string | null; projectName: string | null; projectKind: "git" | "folder" | null; agents: WorkspaceAgentView[] } | null;
  leads: LeadView[];
  /** Planner agents writing team files in the focused checkout, newest first. */
  planners: { terminalId: string; file: string; goal: string; status: "planning" | "done" | "failed"; errors: string[]; startedAt: string }[];
  projects: ProjectView[];
  presets: Preset[];
  /** A preset read failed; an empty preset list is not authoritative. */
  presetProblem?: string;
  settings: { directive: boolean; defaultTeam: string };
  pluginReady: { cli: boolean; problems: string[] };
  /** Set when older sessions were left out so the answer stays under the host's 1 MiB limit. */
  trimmed?: { leads: number };
}

export interface StartInput {
  /** A project (new worktree) or an existing workspace path. */
  projectPath?: string;
  workspacePath?: string;
  newWorkspace?: { name: string; baseBranch?: string };
  team: { kind: "file"; file: string; root: string } | { kind: "preset"; presetId: string } | { kind: "inline"; team: Team };
  request: string;
  mode?: TeamMode;
  brief?: PendingBrief;
}
