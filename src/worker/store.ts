// The plugin's state on disk, under ~/.orca-conductor/<namespace>: one file per run, and an index of lead sessions,
// members and launches in flight. Changes to a run go one at a time and are traced into its data flow.
import { AsyncLocalStorage } from "node:async_hooks";
import { closingOf } from "../shared/archive-detail";
import { grantUiWork } from "../shared/collab";
import { uiPending } from "../shared/evidence";
import { lstatSync, mkdirSync } from "node:fs";
import { readdir, readFile, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import type { Surface } from "../shared/agents";
import * as z from "zod";
import { END_REASONS, memberOf, newRunId, normalizeRun, RUN_OUTCOMES, type FactoryRunLink, type ModelRef, type PendingBrief, type Run, type StopBinding, type StopEndpoint } from "../shared/collab";
import { logEvents, traceRun, type FlowParty, type NewEvent } from "../shared/flow";
import type { CollabMode, TeamMode } from "../shared/modes";
import { diffSignals } from "../shared/plan-signals";
import { validateStateFile } from "../shared/paths";
import { runCounts } from "../shared/run-counts";
import { teamTitle, type Team } from "../shared/team";
import type { ApprovalCounts, EventsQuery } from "../shared/views";
import { writeAtomic } from "./atomic-write";
import type { EventLog } from "./event-log";

/** Where a session's team comes from: a team file of the project (re-read on every status), a preset, or a copy. */
export type TeamSource = { kind: "file"; file: string } | { kind: "preset"; presetId: string } | { kind: "inline" };

/** A role the lead formed from a candidate during its session. */
export interface SessionRole {
  name: string;
  candidate: string;
  agent: string;
  model?: string;
  effort?: string;
  folders: string[];
  instructions: string;
  createdAt: string;
}

/** Set by worker launches, never by an agent's brief, plan or kickoff input. */
export interface FactoryLaunch {
  itemId: string;
  blockId: string;
  briefDigest: string;
  visitAt?: string;
  stageSkills?: string[];
  authority?: { kind: "approved"; approvalId: string } | { kind: "skip" }
    | { kind: "retry"; authorizationId: string; priorRunId: string }
    | { kind: "replacement"; authorizationId: string; priorRunId: string; successorRunId: string };
}

/** A lead's session: the terminal it runs in, its team and its mode. */
export interface OwnerQuestion {
  id: string;
  text: string;
  at: string;
  /** The run in progress when it was asked: the question goes away with it, and when a new run starts. */
  runId: string | null;
  /** A chat lead's last user messages when it asked; what the owner says after them is the answer. */
  chat?: string[];
}

export interface LeadSession {
  terminalId: string;
  workspaceId: string | null;
  /** The lead's checkout; members run here too. */
  path: string;
  projectId: string | null;
  projectName: string;
  source: TeamSource;
  team: Team;
  mode: TeamMode | null;
  locked: CollabMode | null;
  roles: SessionRole[];
  brief: (PendingBrief & { confirmedBy?: "panel" | "cli"; transcript?: string[]; chat?: string[] }) | null;
  /** What the lead asked the owner with `agent-team ask-owner`, until the owner answers. */
  ownerQuestion?: OwnerQuestion | null;
  /** Accepted owner card confirmation and its audit outbox; legacy confirms never set this. */
  ownerBriefConfirmation?: { operationId: string; revision: string; at: string; projectId: string; title: string; via?: "panel" | "cli"; audited?: true };
  factory?: FactoryLaunch;
  /** Durable first-save payload, written before any grant can be consumed. */
  factoryKickoff?: { effectId: string; run: Run };
  /** Worker-held display snapshot carried through PendingLaunch.lead to kickoff. */
  runLink?: FactoryRunLink;
  followUpOf?: string;
  agentSessionId: string | null;
  /** Worker-owned launch receipt, not set on native or adopted leads. */
  launchId?: string;
  incarnationId?: string;
  stoppedRunId?: string;
  runtime?: ModelRef;
  skills?: string[];
  skillsMissing?: string[];
  closePending?: true;
  createdAt: string;
  endedAt: string | null;
}

/** A member: the terminal it runs in and the lead it works for. */
export interface MemberSession {
  /** Its terminal's handle, or a chat's handle (`structured-agent-session-…`). */
  terminalId: string;
  leadTerminalId: string;
  /** The exact run for which this endpoint was launched. Reuse does not transfer launch ownership. */
  launchedFor?: { runId: string; runCreatedAt: string; leadCreatedAt: string; launchId: string };
  acceptedLaunch?: true;
  /** Present only for an isolated UI role at launch, not inferred from later team edits. */
  uiLaunch?: true;
  incarnationId?: string;
  /** The exact run which owns the current attached dispatch, independently of terminal ownership. */
  dispatchedFor?: string;
  followUpOfDispatch?: string;
  role: string;
  agent: string;
  model?: string;
  effort?: string;
  /** Chat or terminal; records from before this field run in terminals. */
  surface?: Surface;
  /** Host-reported session identity, which can differ from the chat handle suffix. */
  agentSessionId?: string;
  /** Its worker in Orca's orchestration: the dispatch Orca supervises, and the team run's Orca Run. */
  dispatchId?: string;
  orcaRunId?: string;
  /** The Orca task its dispatch is for: its `worker_done` names it. */
  orcaTaskId?: string;
  skills?: string[];
  skillsMissing?: string[];
  title: string;
  createdAt: string;
}

/** A planner agent writing a team file. */
export interface PlannerJob {
  terminalId: string;
  root: string;
  file: string;
  goal: string;
  status: "planning" | "done" | "failed";
  errors: string[];
  startedAt: string;
  endedAt: string | null;
}

/** A launch the plugin started, until Orca's launch hook ties it to a terminal. */
export interface PendingLaunch {
  id: string;
  kind: "lead" | "member" | "planner";
  /** The first prompt the agent should get instead of the launch marker. */
  prompt: string;
  /** Standing instructions, for agents that take an appended system prompt. */
  systemPrompt: string;
  lead?: Omit<LeadSession, "terminalId" | "createdAt" | "endedAt" | "agentSessionId">;
  member?: Omit<MemberSession, "terminalId" | "createdAt">;
  planner?: { root: string; file: string; goal: string };
  /** The model and effort to put on the agent's own command line when Orca's launch couldn't take them (see agents.ts). */
  model?: string;
  effort?: string;
  factory?: FactoryLaunch;
  createdAt: string;
}

interface Index {
  leads: Record<string, LeadSession>;
  members: Record<string, MemberSession>;
  launches: Record<string, PendingLaunch>;
  planners: Record<string, PlannerJob>;
}

const KEEP_CLOSED_IN_MEMORY = 80;
const ARCHIVED_RUN_ID = /^R[0-9A-F]{8}$/;
const archiveRowSchema = z.object({
  id: z.string().regex(ARCHIVED_RUN_ID),
  title: z.string(),
  mode: z.enum(["team", "delegation"]),
  status: z.literal("closed"),
  leadAgentId: z.string(),
  team: z.string().nullable(),
  projectPath: z.string().nullable(),
  projectName: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  endedAt: z.string().nullable(),
  endReason: z.enum(END_REASONS).nullable(),
  outcome: z.enum(RUN_OUTCOMES).nullable(),
  outcomeBy: z.enum(["plugin", "lead"]).nullable(),
  tasks: z.object({ done: z.number(), total: z.number() }),
  members: z.object({ total: z.number(), working: z.number(), attention: z.number(), failed: z.number() }),
  archiveSummary: z.object({
    itemId: z.string().nullable(), projectId: z.string().nullable(), workstream: z.string().nullable(),
    block: z.string().nullable(), workstreamName: z.string().nullable(), blockTitle: z.string().nullable(),
    notes: z.string(), round: z.number(), rounds: z.number(),
    followUpOf: z.string().nullable().optional(),
  }).optional(),
});
const archiveRetryReceiptSchema = z.object({
  runId: z.string().regex(ARCHIVED_RUN_ID),
  itemId: z.string(),
  authorizationId: z.string(),
});
const archiveRetryReceiptsSchema = z.array(archiveRetryReceiptSchema);
const archiveIndexSchema = z.object({
  version: z.literal(2),
  rows: z.array(archiveRowSchema),
  retryReceipts: z.unknown().optional(),
});
export type ArchivedRunRow = z.infer<typeof archiveRowSchema>;

export function archiveSummary(run: Run) {
  return {
    itemId: run.itemId ?? null, projectId: run.stop?.binding.projectId ?? run.projectId ?? null,
    workstream: run.workstream ?? null, block: run.block ?? null,
    workstreamName: run.workstreamName ?? null, blockTitle: run.blockTitle ?? null,
    notes: closingOf(run).text, round: run.round, rounds: run.rounds,
    followUpOf: run.followUpOf ?? null,
  };
}

function archiveRow(run: Run, lead: LeadSession | undefined): ArchivedRunRow {
  const { tasks, members } = runCounts(run);
  return {
    id: run.id,
    title: run.title,
    mode: run.mode,
    status: "closed",
    leadAgentId: run.leadAgentId,
    team: lead ? teamTitle(lead.team, lead.source.kind === "file" ? lead.source.file : undefined) : null,
    projectPath: run.stop?.binding.worktreePath ?? lead?.path ?? null,
    projectName: lead?.projectName ?? null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    endedAt: run.endedAt,
    endReason: run.endReason,
    outcome: run.outcome,
    outcomeBy: run.outcomeBy,
    archiveSummary: archiveSummary(run),
    tasks,
    members,
  };
}

/** Who is changing runs right now: "lead", a member's terminal, or the plugin moving a run along. */
const actors = new AsyncLocalStorage<FlowParty>();
export const asActor = <T>(actor: FlowParty, work: () => Promise<T>): Promise<T> => actors.run(actor, work);

export function sameStopLead(lead: LeadSession | undefined, binding: StopBinding): lead is LeadSession {
  return !!lead && lead.terminalId === binding.leadId && lead.createdAt === binding.leadCreatedAt
    && lead.workspaceId === binding.workspaceId && lead.path === binding.worktreePath && lead.projectId === binding.projectId
    && (binding.leadSessionId === null || lead.agentSessionId === binding.leadSessionId);
}

interface MutationOptions {
  trace?: boolean;
  stopOperationId?: string;
  decisionOperationId?: string;
}

export class Store {
  private readonly runs = new Map<string, Run>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly takingLaunches = new Set<string>();
  private readonly archiveDir: string;
  /** A damaged archived file still reserves its id. */
  private readonly archiveIndex = new Map<string, ArchivedRunRow | undefined>();
  /** Private replay evidence derived from archived runs, never included in the public archive rows. */
  private readonly archivedRetryReceipts: z.infer<typeof archiveRetryReceiptSchema>[] = [];
  private archiveIndexQueue: Promise<void> = Promise.resolve();
  private index: Index = { leads: {}, members: {}, launches: {}, planners: {} };
  private indexQueue: Promise<unknown> = Promise.resolve();
  private loaded: Promise<void> | null = null;
  private voteEvents?: Pick<EventLog, "appendOnce">;
  /** Called after any change, so panels and the status bar refresh. */
  onChange: (runId: string | null) => void = () => undefined;

  constructor(readonly dir: string, private readonly report: (message: string) => void = console.warn) {
    this.archiveDir = join(dir, "archive");
    const archive = lstatSync(this.archiveDir, { throwIfNoEntry: false });
    if (archive && !archive.isDirectory()) throw new Error(`Unsafe Conductor state path: ${this.archiveDir}; use a real directory`);
    mkdirSync(join(dir, "runs"), { recursive: true });
    if (!archive) mkdirSync(this.archiveDir, { recursive: true });
  }

  load(): Promise<void> {
    this.loaded ??= (async () => {
      try {
        this.index = { leads: {}, members: {}, launches: {}, planners: {}, ...JSON.parse(await readFile(join(this.dir, "index.json"), "utf8")) };
      } catch {
        // First start.
      }
      for (const name of await readdir(join(this.dir, "runs")).catch(() => [] as string[])) {
        if (!name.endsWith(".json")) continue;
        try {
          const run = normalizeRun(JSON.parse(await readFile(join(this.dir, "runs", name), "utf8")) as Run);
          this.runs.set(run.id, run);
        } catch {
          // A broken run file is skipped.
        }
      }
      await this.loadArchiveIndex();
    })();
    return this.loaded;
  }

  // ----- Runs

  get(id: string): Run | undefined {
    return this.runs.get(id);
  }

  /** Recovery checks the actual reserved file, not just the store's in-memory index. */
  async readReservedRun(id: string): Promise<Run | undefined> {
    if (!ARCHIVED_RUN_ID.test(id)) throw new Error("Invalid reserved run id.");
    const path = join(this.dir, "runs", `${id}.json`);
    if (!validateStateFile(path)) return (await this.readArchived(id)) ?? undefined;
    const run = normalizeRun(JSON.parse(await readFile(path, "utf8")) as Run);
    if (run.id !== id) throw new Error("The reserved run file has a different identity.");
    return run;
  }

  allRuns(): Run[] {
    return [...this.runs.values()];
  }

  newId(): string {
    for (;;) {
      const id = newRunId();
      if (!this.runs.has(id) && !this.archiveIndex.has(id)
        && !Object.values(this.index.leads).some((lead) => lead.factoryKickoff?.run.id === id)) return id;
    }
  }

  /** The lead's newest run, or its newest active one. */
  leadRun(leadTerminalId: string, activeOnly: boolean): Run | undefined {
    return [...this.runs.values()].filter((run) => run.leadAgentId === leadTerminalId && (!activeOnly || run.status === "active")).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  }

  activeRuns(): Run[] {
    return [...this.runs.values()].filter((run) => run.status === "active" && !run.stop);
  }

  stopsLead(lead: LeadSession | undefined): boolean {
    if (!lead) return false;
    if (lead.stoppedRunId) return true;
    for (const run of this.runs.values()) {
      if (run.leadAgentId === lead.terminalId && run.stop?.binding.leadCreatedAt === lead.createdAt) return true;
    }
    return false;
  }

  /** Host calls still running in this process. A record that outlives its call is unresolved, and the owner accounts for it. */
  private readonly openAgentEffects = new Set<string>();

  agentEffectOpen(id: string): boolean {
    return this.openAgentEffects.has(id);
  }

  /** The host call returned without an identity: keep the record, but stop treating it as a launch in progress. */
  leaveAgentEffectUnresolved(id: string): void {
    this.openAgentEffects.delete(id);
  }

  async admitAgentEffect(run: Run, effect: StopEndpoint): Promise<boolean> {
    let admitted = false;
    await this.mutate(run.id, (current) => {
      if (current.status !== "active" || current.createdAt !== run.createdAt) return current;
      admitted = true;
      this.openAgentEffects.add(effect.id);
      return { ...current, pendingAgentEffects: [...(current.pendingAgentEffects ?? []), effect] };
    }, { trace: false });
    return admitted;
  }

  /** Move only an already admitted effect into this run's Stop, never into its successor. */
  async settleAgentEffect(runId: string, id: string, endpoint?: StopEndpoint): Promise<void> {
    const settle = (current: Run): Run => {
      const remaining = current.pendingAgentEffects?.filter((effect) => effect.id !== id);
      if (remaining?.length === current.pendingAgentEffects?.length) return current;
      const stop = current.stop;
      if (!stop) return { ...current, pendingAgentEffects: remaining?.length ? remaining : undefined };
      const targets = stop.targets.filter((target) => !(target.kind === "launch" && target.id === id));
      if (endpoint && !targets.some((target) => target.kind === endpoint.kind && target.id === endpoint.id)) targets.push(endpoint);
      return { ...current, pendingAgentEffects: remaining?.length ? remaining : undefined, stop: { ...stop, targets } };
    };
    const operationId = this.get(runId)?.stop?.operationId;
    const run = await this.mutate(runId, settle, { trace: false, stopOperationId: operationId });
    if (run.stop && run.stop.operationId !== operationId) {
      await this.mutate(runId, settle, { trace: false, stopOperationId: run.stop.operationId });
    }
    this.openAgentEffects.delete(id);
  }

  /** Queued alongside ordinary Close, replacement and every other mutation of this run. */
  claimStop(binding: StopBinding, operationId: string, approvedAt: string, targets: (run: Run, lead: LeadSession) => StopEndpoint[]): Promise<Run> {
    return this.mutate(binding.runId, (run) => {
      const lead = this.lead(binding.leadId);
      if (run.stop || run.uiLedger?.undo || run.status !== "active" || run.createdAt !== binding.runCreatedAt || run.leadCreatedAt !== binding.leadCreatedAt
        || run.leadAgentId !== binding.leadId || run.workspaceId !== binding.workspaceId || this.leadRun(binding.leadId, false) !== run
        || !sameStopLead(lead, binding) || lead.endedAt || lead.agentSessionId !== binding.leadSessionId) return run;
      return { ...run, stop: { operationId, approvedAt, binding, phase: "claimed", targets: targets(run, lead) } };
    });
  }

  endStopLead(binding: StopBinding, at: string): Promise<void> {
    return this.updateIndex((index) => {
      const lead = index.leads[binding.leadId];
      if (!sameStopLead(lead, binding) || lead.stoppedRunId === binding.runId) return false;
      index.leads[binding.leadId] = { ...lead, endedAt: at, stoppedRunId: binding.runId };
    }, true);
  }

  /** The newest active run the terminal is a member of. */
  memberRun(terminalId: string): Run | undefined {
    return [...this.runs.values()].filter((run) => run.status === "active" && !run.stop && memberOf(run, terminalId) !== undefined).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  }

  create(created: Run): Promise<Run> {
    return this.queueRun(created.id, async () => {
      if (this.runs.has(created.id) || this.archiveIndex.has(created.id) || validateStateFile(join(this.dir, "runs", `${created.id}.json`))) {
        throw new Error(`Run ${created.id} already exists.`);
      }
      const lead = this.lead(created.leadAgentId);
      if (this.stopsLead(lead) || (created.leadCreatedAt && lead?.createdAt !== created.leadCreatedAt)) {
        throw new Error("The lead session changed or its run is stopping.");
      }
      const actor = actors.getStore() ?? "plugin";
      const run = logEvents({ ...created, signals: diffSignals(null, created, actor) }, traceRun(null, created, actor), created.createdAt);
      await this.save(run);
      await this.dropOwnerQuestion(run.leadAgentId);
      return run;
    });
  }

  /** Lock order: engine lease, then this run queue. The scoped writer must never reacquire either. */
  withDecisionRun<T>(id: string, work: (locked: Pick<Store, "mutate">) => Promise<T>): Promise<T> {
    return this.queueRun(id, async () => {
      let active = true;
      try {
        return await work({ mutate: (runId, change, options) => {
          if (!active || runId !== id || !this.runs.has(id)) throw new Error("Run is not writable.");
          return this.mutateLocked(id, change, options);
        } });
      } finally { active = false; }
    });
  }

  /** Serialize changes and trace unless `trace: false`. Async transitions may await local state only, never a host. */
  mutate(id: string, change: (run: Run) => Run | Promise<Run>, options: MutationOptions = {}): Promise<Run> {
    return this.queueRun(id, () => this.mutateLocked(id, change, options));
  }

  private async mutateLocked(id: string, change: (run: Run) => Run | Promise<Run>, options: MutationOptions = {}): Promise<Run> {
    const actor = actors.getStore() ?? "plugin";
    const before = this.runs.get(id);
    if (!before) {
      if (this.archiveIndex.has(id)) {
        this.report(`[conductor] Ignored change to archived run ${id}`);
        const archived = await this.readArchived(id);
        if (archived) return archived;
      }
      throw new Error(`Run ${id} was not found.`);
    }
    // An accepted Stop owns the run until completion; even old callbacks must not reopen it afterward.
    if (before.stop?.operationId !== options.stopOperationId) return before;
    if (before.decisionStop?.phase === "claimed" && before.decisionStop.operationId !== options.decisionOperationId) return before;
    const result = change(before);
    const proposed = result instanceof Promise ? await result : result;
    if (proposed === before) return before;
    const after = grantUiWork(before, proposed);
    const signals = diffSignals(before, after, actor);
    const recorded = after.signals === signals ? after : { ...after, signals };
    const run = options.trace === false ? recorded : logEvents(recorded, traceRun(before, recorded, actor), new Date().toISOString());
    await this.save(run);
    if (before.status === "active" && run.status === "closed") await this.dropOwnerQuestion(run.leadAgentId, run.id);
    return run;
  }

  /** Recovery runs before worker commands are attached; a failed write leaves the intent for another drain. */
  async recoverPlanVotes(events: Pick<EventLog, "appendOnce">): Promise<void> {
    await this.load();
    this.voteEvents = events;
    for (const run of this.runs.values()) {
      if (!run.planVoteOutbox?.length) continue;
      try {
        await this.flushPlanVotes(run.id);
      } catch (error) {
        this.report(`[conductor] Plan vote events for ${run.id} are pending: ${String(error)}`);
      }
    }
  }

  /** The run lock is not held while the event log appends or adopts a previously written event. */
  async flushPlanVotes(id: string): Promise<void> {
    const run = this.runs.get(id);
    if (!run?.planVoteOutbox?.length) return;
    const events = this.voteEvents;
    if (!events) throw new Error("Plan vote event log is not ready.");
    const recorded = new Set<string>();
    for (const vote of run.planVoteOutbox) {
      await events.appendOnce(vote.operationId, {
        kind: "team", action: "plan-approved", actor: run.leadAgentId, runId: run.id,
        projectId: vote.projectId, itemId: run.itemId, text: `Approved the plan for ${vote.taskId} "${vote.title}"`,
      }, vote.at);
      recorded.add(vote.operationId);
    }
    await this.mutate(id, (current) => {
      const outbox = current.planVoteOutbox;
      if (!outbox?.some(({ operationId }) => recorded.has(operationId))) return current;
      const pending = outbox.filter(({ operationId }) => !recorded.has(operationId));
      return { ...current, planVoteOutbox: pending.length ? pending : undefined };
    }, { trace: false, stopOperationId: run.stop?.operationId });
  }

  /** Serialize command handoff with Stop; work must not call mutate on this run. */
  withActiveRun<T>(id: string, work: (run: Run) => Promise<T>): Promise<T> {
    return this.queueRun(id, async () => {
      const run = this.runs.get(id);
      if (!run || run.status !== "active" || run.stop) throw new Error("Run is no longer active.");
      return work(run);
    });
  }

  private queueRun<T>(id: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(id) ?? Promise.resolve();
    const next = previous.then(work, work);
    this.queues.set(id, next);
    const clear = () => {
      if (this.queues.get(id) === next) this.queues.delete(id);
    };
    void next.then(clear, clear);
    return next;
  }

  /** Records events no state change shows, such as a refused file claim or a notice that went out. */
  log(id: string, events: readonly NewEvent[]): Promise<Run> {
    return this.mutate(id, (run) => logEvents({ ...run }, events, new Date().toISOString()));
  }

  private async save(run: Run): Promise<void> {
    // Keep the original disk shape for one-offs without changing the published run.
    const saved = run.itemId === null ? { ...run, itemId: undefined } : run;
    const path = join(this.dir, "runs", `${run.id}.json`);
    try {
      await writeAtomic(path, JSON.stringify(saved, null, 2) + "\n", undefined,
        !!run.stop || !!run.decisionStop || !!run.pendingAgentEffects?.length || !!run.uiLedger || !!run.decisionReceipts || run.tasks.some(task => task.uiAssignment));
    } catch (error) {
      // A rename can succeed before directory sync fails. Keep the durable fence if the new file is visible.
      if (run.stop || run.decisionStop || run.uiLedger || run.decisionReceipts || run.tasks.some(task => task.uiAssignment)) {
        const actual = await this.readReservedRun(run.id);
        if (actual && actual.stop?.operationId === run.stop?.operationId) this.runs.set(run.id, actual);
      }
      throw error;
    }
    this.runs.set(run.id, run);
    this.onChange(run.id);
  }

  decisionArchiveBlocked?: (run: Run) => Promise<boolean>;
  roleDecisionLive?: (run: Run) => Promise<boolean>;
  stuckDecision?: import("./stuck-decision").StuckDecision;

  /** Move closed runs past the newest 80 eligible runs. Kept runs do not consume those slots. */
  async archiveEnded(_now: string, keep?: (run: Run) => boolean): Promise<void> {
    const closed = [...this.runs.values()].filter((run) => run.status === "closed" && !run.planVoteOutbox?.length && !uiPending(run)
      && (!run.stop || run.stop.phase === "complete") && !keep?.(run))
      .sort((a, b) => (b.endedAt ?? b.updatedAt).localeCompare(a.endedAt ?? a.updatedAt));
    for (const run of closed.slice(KEEP_CLOSED_IN_MEMORY)) await this.archiveRun(run.id, true);
  }

  archiveRun(id: string, automatic = false): Promise<void> {
    return this.queueRun(id, async () => {
      const run = this.runs.get(id);
      if (run?.status !== "closed") return;
      const stop = run.decisionStop;
      if (run.decisionReceipts?.length || run.uiLedger?.undo
        || (stop && stop.phase !== "complete" && !(stop.phase === "residual" && stop.failures?.length))
        || await this.decisionArchiveBlocked?.(run)) {
        if (automatic) return;
        throw new Error(`Run ${id} has pending Jev decisions or Undo.`);
      }
      if (run.planVoteOutbox?.length) throw new Error(`Run ${id} has pending plan vote events.`);
      if (uiPending(run)) throw new Error(`Run ${id} has pending UI check events or cleanup.`);
      if (run.stop && run.stop.phase !== "complete") throw new Error(`Run ${id} has pending Stop cleanup.`);
      if (!ARCHIVED_RUN_ID.test(id)) throw new Error(`Invalid run id: ${id}`);
      const path = join(this.archiveDir, `${id}.json`);
      if (validateStateFile(path)) throw new Error(`Run ${id} is already in the archive.`);
      const row = archiveRow(run, this.lead(run.leadAgentId));
      await rename(join(this.dir, "runs", `${id}.json`), path);
      this.archiveIndex.set(id, row);
      this.rememberArchivedRetry(run);
      this.runs.delete(id);
      await this.saveArchiveIndex();
      this.onChange(id);
    });
  }

  removeEvidence?: (runId: string) => Promise<void>;

  withEvidenceRun<T>(id: string, operation: (run: Run | undefined) => Promise<T>): Promise<T> {
    return this.queueRun(id, async () => {
      const run = await this.readReservedRun(id);
      if (!run && (this.runs.has(id) || this.archiveIndex.has(id))) throw new Error(`Missing run record: ${id}`);
      return operation(run);
    });
  }

  /** Only retention removes archive files; archiveRun and archiveEnded only move them. */
  removeArchived(id: string): Promise<void> {
    if (!ARCHIVED_RUN_ID.test(id)) return Promise.reject(new Error(`Invalid run id: ${id}`));
    return this.queueRun(id, async () => {
      if (this.runs.has(id) || validateStateFile(join(this.dir, "runs", `${id}.json`))) {
        throw new Error(`Run ${id} is still in runs.`);
      }
      const path = join(this.archiveDir, `${id}.json`);
      if (!validateStateFile(path) || !this.archiveIndex.get(id)) throw new Error(`Archived run ${id} was not found.`);
      const run = await this.readArchived(id);
      if (!run || uiPending(run) || run.tasks.some(task => task.uiRetiring || task.uiCheck?.state === "waiting")) {
        throw new Error(`Run ${id} has pending UI work.`);
      }
      await this.removeEvidence?.(id);
      await unlink(path);
      this.archiveIndex.delete(id);
      for (let i = this.archivedRetryReceipts.length - 1; i >= 0; i--) {
        if (this.archivedRetryReceipts[i].runId === id) this.archivedRetryReceipts.splice(i, 1);
      }
      await this.saveArchiveIndex();
      this.onChange(id);
    });
  }

  /** Refuse retention if load skipped or could not account for any run file. */
  async retentionRuns(): Promise<{ archived: ArchivedRunRow[]; runs: Run[] }> {
    const archived = this.archivedRuns();
    const archivedNames = (await readdir(this.archiveDir)).filter((name) => name !== "index.json" && name.endsWith(".json"));
    if (archivedNames.length !== archived.length || archivedNames.some((name) =>
      !ARCHIVED_RUN_ID.test(name.slice(0, -5)) || !this.archiveIndex.get(name.slice(0, -5)))) {
      throw new Error("Archive contains unreadable or unindexed runs.");
    }
    for (const row of archived) {
      const path = join(this.archiveDir, `${row.id}.json`);
      if (!validateStateFile(path)) throw new Error(`Archived run ${row.id} is missing.`);
      const raw: unknown = JSON.parse(await readFile(path, "utf8"));
      if (!raw || typeof raw !== "object" || !("id" in raw) || raw.id !== row.id
        || !("status" in raw) || raw.status !== "closed"
        || !("updatedAt" in raw) || typeof raw.updatedAt !== "string"
        || ("supersededBy" in raw && raw.supersededBy !== null && typeof raw.supersededBy !== "string")) {
        throw new Error(`Invalid archived run ${row.id}.`);
      }
    }
    const names = (await readdir(join(this.dir, "runs"))).filter((name) => name.endsWith(".json"));
    if (names.length !== this.runs.size || names.some((name) =>
      !ARCHIVED_RUN_ID.test(name.slice(0, -5)) || !this.runs.has(name.slice(0, -5)))) {
      throw new Error("Runs contain unreadable or unindexed records.");
    }
    for (const name of names) {
      const id = name.slice(0, -5);
      if (!validateStateFile(join(this.dir, "runs", name))) throw new Error(`Run ${id} is missing.`);
      const raw: unknown = JSON.parse(await readFile(join(this.dir, "runs", name), "utf8"));
      if (!raw || typeof raw !== "object" || !("id" in raw) || raw.id !== id
        || !("status" in raw) || (raw.status !== "active" && raw.status !== "closed")
        || !("updatedAt" in raw) || typeof raw.updatedAt !== "string"
        || ("supersededBy" in raw && raw.supersededBy !== null && typeof raw.supersededBy !== "string")) {
        throw new Error(`Invalid run ${id}.`);
      }
    }
    return { archived, runs: this.allRuns() };
  }

  hasFactoryRetry(itemId: string, authorizationId: string): boolean {
    for (const run of this.runs.values()) {
      if (run.itemId === itemId && run.factoryRetryId === authorizationId) return true;
    }
    return this.archivedRetryReceipts.some((receipt) => receipt.itemId === itemId && receipt.authorizationId === authorizationId);
  }

  private rememberArchivedRetry(run: Run): void {
    if (run.itemId && run.factoryRetryId) {
      this.archivedRetryReceipts.push({ runId: run.id, itemId: run.itemId, authorizationId: run.factoryRetryId });
    }
  }

  archivedRuns(projectPath?: string): ArchivedRunRow[] {
    const rows: ArchivedRunRow[] = [];
    for (const row of this.archiveIndex.values()) {
      if (row && (projectPath === undefined || row.projectPath === projectPath)) rows.push(row);
    }
    return rows.sort((a, b) => (b.endedAt ?? b.createdAt).localeCompare(a.endedAt ?? a.createdAt));
  }

  async readArchived(id: string): Promise<Run | undefined> {
    if (!ARCHIVED_RUN_ID.test(id)) return undefined;
    const path = join(this.archiveDir, `${id}.json`);
    if (!validateStateFile(path)) return undefined;
    const run = normalizeRun(JSON.parse(await readFile(path, "utf8")) as Run);
    if (run.id !== id || run.status !== "closed") throw new Error(`Invalid archived run ${id}.`);
    return run;
  }

  private async loadArchiveIndex(): Promise<void> {
    const path = join(this.archiveDir, "index.json");
    const ids = new Set((await readdir(this.archiveDir)).filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -5)).filter((id) => ARCHIVED_RUN_ID.test(id)));
    let keepRows = false;
    let keepReceipts = false;
    if (validateStateFile(path)) {
      const parsed = await readFile(path, "utf8")
        .then((text) => archiveIndexSchema.parse(JSON.parse(text))).catch(() => undefined);
      const { rows } = parsed ?? {};
      if (rows?.length === ids.size && new Set(rows.map((row) => row.id)).size === ids.size && rows.every((row) => ids.has(row.id))) {
        keepRows = true;
        for (const row of rows) this.archiveIndex.set(row.id, row);
        const receipts = archiveRetryReceiptsSchema.safeParse(parsed?.retryReceipts);
        if (receipts.success && receipts.data.every((receipt) => ids.has(receipt.runId))) {
          for (const receipt of receipts.data) this.archivedRetryReceipts.push(receipt);
          keepReceipts = true;
          if (rows.every((row) => row.archiveSummary)) return;
        }
      }
    }
    // Older v2 indexes have valid display rows but no private retry receipts.
    for (const id of ids) {
      const existing = this.archiveIndex.get(id);
      if (keepRows && keepReceipts && existing?.archiveSummary) continue;
      const run = await this.readArchived(id).catch((error) => {
        this.report(`[conductor] Could not read archived run ${id}: ${String(error)}`);
        return undefined;
      });
      if (!keepRows) this.archiveIndex.set(id, run && archiveRow(run, this.lead(run.leadAgentId)));
      else if (existing && run && !existing.archiveSummary) this.archiveIndex.set(id, { ...existing, archiveSummary: archiveSummary(run) });
      if (run && !keepReceipts) this.rememberArchivedRetry(run);
    }
    await this.saveArchiveIndex();
  }

  private saveArchiveIndex(): Promise<void> {
    const save = () => writeAtomic(join(this.archiveDir, "index.json"), JSON.stringify({
      version: 2, rows: [...this.archiveIndex.values()].filter(Boolean), retryReceipts: this.archivedRetryReceipts,
    }, null, 2) + "\n");
    const next = this.archiveIndexQueue.then(save, save);
    this.archiveIndexQueue = next;
    return next;
  }

  // ----- Sessions

  lead(terminalId: string | null | undefined): LeadSession | undefined {
    return terminalId ? this.index.leads[terminalId] : undefined;
  }

  member(terminalId: string | null | undefined): MemberSession | undefined {
    return terminalId ? this.index.members[terminalId] : undefined;
  }

  leads(): LeadSession[] {
    return Object.values(this.index.leads);
  }

  members(): MemberSession[] {
    return Object.values(this.index.members);
  }

  launch(id: string): PendingLaunch | undefined {
    return this.index.launches[id];
  }

  /** Changes the index, one change at a time, and saves it. */
  updateIndex(change: (index: Index) => void | false, durable = false): Promise<void> {
    const next = this.indexQueue.catch(() => undefined).then(async () => {
      const draft = { leads: { ...this.index.leads }, members: { ...this.index.members }, launches: { ...this.index.launches }, planners: { ...this.index.planners } };
      if (change(draft) === false) return;
      await writeAtomic(join(this.dir, "index.json"), JSON.stringify(draft, null, 2) + "\n", undefined, durable);
      this.index = draft;
      this.onChange(null);
    });
    this.indexQueue = next;
    return next;
  }

  setLead(session: LeadSession): Promise<void> {
    return this.updateIndex((index) => {
      index.leads[session.terminalId] = session;
    });
  }

  patchLead(terminalId: string, patch: Partial<LeadSession>): Promise<void> {
    return this.updateIndex((index) => {
      const lead = index.leads[terminalId];
      if (lead && !this.stopsLead(lead)) index.leads[terminalId] = { ...lead, ...patch };
    });
  }

  planner(terminalId: string | null | undefined): PlannerJob | undefined {
    return terminalId ? this.index.planners[terminalId] : undefined;
  }

  planners(): PlannerJob[] {
    return Object.values(this.index.planners);
  }

  setPlanner(job: PlannerJob): Promise<void> {
    return this.updateIndex((index) => {
      index.planners[job.terminalId] = job;
    });
  }

  setMember(member: MemberSession): Promise<void> {
    return this.updateIndex((index) => {
      index.members[member.terminalId] = member;
    });
  }

  /** A delayed launch hook must never publish an agent as a member of another generation. */
  bindMemberLaunch(member: MemberSession): Promise<void> {
    const origin = member.launchedFor;
    if (!origin) return this.setMember(member);
    return this.updateIndex((index) => {
      const run = this.get(origin.runId);
      if (run?.status !== "active" || run.stop || run.createdAt !== origin.runCreatedAt
        || index.leads[member.leadTerminalId]?.createdAt !== origin.leadCreatedAt) return;
      const prior = index.members[member.terminalId];
      if (!prior) index.members[member.terminalId] = member;
      else if (prior.launchedFor?.launchId === origin.launchId && member.acceptedLaunch) {
        index.members[member.terminalId] = { ...prior, surface: member.surface, acceptedLaunch: true };
      }
    });
  }

  addLaunch(launch: PendingLaunch): Promise<void> {
    return this.updateIndex((index) => {
      index.launches[launch.id] = launch.factory && launch.lead
        ? { ...launch, lead: { ...launch.lead, factory: launch.factory } } : launch;
      // Launches that never reached the hook (Orca refused them) are dropped after a day.
      const old = Date.now() - 24 * 3600_000;
      for (const [id, entry] of Object.entries(index.launches)) if (Date.parse(entry.createdAt) < old) delete index.launches[id];
    });
  }

  takeLaunch(id: string): PendingLaunch | undefined {
    const launch = this.index.launches[id];
    if (!launch || this.takingLaunches.has(id)) return undefined;
    this.takingLaunches.add(id);
    void this.updateIndex((index) => void delete index.launches[id])
      .catch(() => this.report("Could not save the consumed launch marker."))
      .finally(() => this.takingLaunches.delete(id));
    return launch;
  }

  // ----- Session state, as the tools read it

  setSessionMode(leadTerminalId: string, mode: TeamMode | null): Promise<void> {
    return this.patchLead(leadTerminalId, { mode });
  }

  lockSession(leadTerminalId: string, locked: CollabMode): Promise<void> {
    return this.updateIndex((index) => {
      const lead = index.leads[leadTerminalId];
      if (lead && !lead.locked) lead.locked = locked;
    });
  }

  sessionRoles(leadTerminalId: string): SessionRole[] {
    return this.lead(leadTerminalId)?.roles ?? [];
  }

  setSessionRoles(leadTerminalId: string, roles: SessionRole[]): Promise<void> {
    return this.patchLead(leadTerminalId, { roles: [...roles] });
  }

  pendingBrief(leadTerminalId: string): LeadSession["brief"] {
    return this.lead(leadTerminalId)?.brief ?? null;
  }

  reserveFactoryKickoff(terminalId: string, mark: FactoryLaunch, effectId: string, run: Run): Promise<void> {
    return this.updateIndex((index) => {
      const lead = index.leads[terminalId];
      if (!lead || lead.endedAt || lead.factory !== mark || lead.factoryKickoff) throw new Error("Factory kickoff authority changed before reservation.");
      index.leads[terminalId] = { ...lead, factoryKickoff: { effectId, run } };
    });
  }

  setPendingBrief(leadTerminalId: string, brief: LeadSession["brief"]): Promise<void> {
    return this.patchLead(leadTerminalId, { brief });
  }

  setOwnerQuestion(leadTerminalId: string, ownerQuestion: OwnerQuestion): Promise<void> {
    return this.patchLead(leadTerminalId, { ownerQuestion });
  }

  /** The lead's open question, unless its run has ended or another has started since. */
  ownerQuestion(leadTerminalId: string): OwnerQuestion | null {
    const lead = this.lead(leadTerminalId);
    const question = lead?.endedAt ? null : lead?.ownerQuestion;
    return question && question.runId === (this.leadRun(leadTerminalId, true)?.id ?? null) ? question : null;
  }

  /** A new run, or the end of the run it was asked in, settles a question. The run is saved already, so a failure is only reported. */
  private async dropOwnerQuestion(leadTerminalId: string, runId?: string): Promise<void> {
    const question = this.lead(leadTerminalId)?.ownerQuestion;
    if (!question || (runId !== undefined && question.runId !== runId)) return;
    await this.clearOwnerQuestion(leadTerminalId, question.id).catch((error: unknown) => this.report(`[conductor] Could not clear the question of ${leadTerminalId}: ${String(error)}`));
  }

  /** Clears only the question that was answered: the lead may have asked a newer one meanwhile. */
  clearOwnerQuestion(leadTerminalId: string, questionId: string): Promise<void> {
    return this.updateIndex((index) => {
      const lead = index.leads[leadTerminalId];
      if (lead?.ownerQuestion?.id === questionId) index.leads[leadTerminalId] = { ...lead, ownerQuestion: null };
    });
  }
}

/** Counts events, including those from closed or archived runs, in the local calendar day. */
export async function countApprovalsToday(
  events: Pick<EventLog, "list">,
  scope: NonNullable<EventsQuery["scope"]>,
  now: Date,
): Promise<ApprovalCounts["approvedToday"]> {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();
  const since = start.toISOString();
  const counts = { byYou: 0, byLeads: 0 };
  let before: string | undefined;
  do {
    const page = await events.list({ scope, since, before, kind: ["team", "you"], limit: 200 });
    for (const event of page.events) {
      if (Date.parse(event.at) >= end) continue;
      if (event.kind === "team" && event.action === "plan-approved") counts.byLeads++;
      if (event.kind === "you" && (event.action === "gate-approved" || event.action === "brief-confirmed")) counts.byYou++;
    }
    before = page.nextBefore ?? undefined;
  } while (before);
  return counts;
}

export const newLaunchId = () => `L${Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0").toUpperCase()}`;
