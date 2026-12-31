// The team on Orca: lead and members are agent CLIs in Orca terminals; they reach the plugin through `agent-team`
// commands, served here. This module holds the lead's context, starting and messaging members, moving a run along
// (staffing, handing out tasks, review rounds, notices), and the commands themselves.
import * as z from "zod";
import { ApprovalError, digestBrief, type ApprovalErrorCode } from "../shared/approvals";
import {
  addBatch, addPost, addTasks, assignTasks, attachPacket, batchToSummarize, briefText, claimPaths, claimTask, completeTask, confirmsBrief, createRun,
  DEFAULT_TEAM_ROUNDS, deriveOutcome, endRun, excerpt, finishMember, heldTasks, inboxOf, inboxText, leadInbox, markCollected, markInbox, markPlansNotified, markVerdictsDelivered, MAX_NUDGES,
  MAX_ROUNDS, MAX_TEAM_SIZE, MEMBER_POST_KINDS, memberName, memberOf, memberTitle, nextStep, pathsOverlap, pendingPlans, rejectTask, releaseClaims, releaseTask,
  retireMember, retireRole, reviewPlan, roundComplete, RUN_OUTCOMES, runFinished, runSummary, startBatch, startRound, submitPlan, summarizeBatch, taskBoardText, taskDetail, taskOf,
  taskReady, TO_ALL, touchMember, undeliveredVerdicts, unstaffedRoles, updateMember, updateTasks, upsertMember, wakeMembers, waitingOn, workingMembers, mayTake,
  acceptTasks, boardPage, canResumeMember, closeMember, homeRole, linkSwapSuccessor, markMemberLimit, memberLimitPending,
  releaseRoles, resumeLimitedMember, roleMovedAfterLimit, servesRole, swapMember, taskNeedsLimitReassignment,
  type BoardTask, type Brief, type ModelRef, type NewTask, type PendingBrief, type Run, type RunMember, type StopEndpoint, type SwapRecord,
} from "../shared/collab";
import { effectiveFallback } from "../shared/decision-fallbacks";
import type { ReplacementIntent } from "../shared/item-flow";
import { checksPass } from "../shared/exit-checks";
import { logEvents, type FlowParty, type NewEvent } from "../shared/flow";
import { allowsMode, effectiveMode, LEAD_TOOLS, MEMBER_TOOLS, MODE_SPECS, PLUGIN_MESSAGE_PREFIX, TEAM_BIN, type CollabMode, type TeamMode } from "../shared/modes";
import * as P from "../shared/prompt";
import type { RoleNote } from "../shared/prompt";
import type { ShimRequest, ShimResponse } from "../shared/ipc";
import { TEMPLATE_V1 } from "../shared/plan-template";
import { cutText } from "../shared/text";
import { closableMembers, openRole, roleGate, waitingOnRole } from "../shared/role-start";
import { skillStatus, type SkillsScan } from "../shared/skills";
import { parseTeam, runtimeLabel, sessionsOf, startSummary, tabAliases, type Team } from "../shared/team";
import { currentVisit, type AppendFactoryEventInput, type LimitEventData, type WorkItem, type WorkItemVisit } from "../shared/work-items";
import { defaultFactorySettings, resolveM6Settings, type FactorySettings } from "../shared/factory-settings";
import { capabilityPlan } from "../shared/capabilities";
import { capabilityCatalog } from "./capability-catalog";
import { uiAdded, type UiTestSettings } from "../shared/uitest";
import { evidenceInput, EVIDENCE_USAGE, uiLedger } from "../shared/evidence";
import { uiBlocked } from "../shared/role-start";
import { createEvidenceStore, type EvidenceStore } from "./evidence";
import type { AppUnderTest } from "./app-under-test";
import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { chatSessionId, isChatHandle, resolvePiModel, surfaceOf, type Surface } from "../shared/agents";
import { LaunchRefused, type AgentRow, type AgentState, type LaunchNote, type OrcaAdapter, type WorkspaceRow } from "./adapter";
import type { LeadLimited } from "./engine";
import type { ApprovalFactoryVisit, ApprovalKickoffIntent, ApprovalService } from "./approvals";
import { asCaller, type Caller as ShellCaller } from "./caller";
import { detectOrchestration, Orchestra, resetOrchestrationSupport } from "./orchestra";
import { formatPlanErrors, importPlan, readPlanDigest, resolvePlanTeam } from "./plan-import";
import { isReleaseStage, verifyStageBinding, type StageBinding } from "./stage-runner";
import { readWorktreeWork, uncommittedText } from "./worktree-work";
import type { CommandRunner } from "./commands";
import { factoryRoot } from "./factory-root";
import { readFactorySettings } from "./factory-settings";
import { checkAgents, decideOnLimit, fallbackReasonSentence, leadRuntime, limitReason, modelKey, resolveFallback, SWAP_STRATEGY, type LimitLookup } from "./fallback";
import type { LimitHit } from "./limits";
import type { ModelChoice } from "./model-choices";
import { createRoleStartCheck } from "./role-start-check";
import { asActor, newLaunchId, type FactoryLaunch, type LeadSession, type SessionRole, type Store } from "./store";
import { recordStopIncarnation } from "./stop-cleanup";
import { readPresets } from "./teams";
import { claudeTranscript, claudeTurn, isOrcaMail, lastReplyFromScreen, orcaConversation, isOwnerMessage, ownerWords, typedAfter, typedAfterBriefShown, userMessagesAfter } from "./transcripts";

const BOARD_LIMIT = 24_000;

const now = () => new Date().toISOString();
export interface Result {
  text?: string;
  isError?: boolean;
  structuredContent?: unknown;
}
const ok = (text: string, structuredContent?: unknown): Result => ({ text, ...(structuredContent === undefined ? {} : { structuredContent }) });
const fail = (text: string): Result => ({ isError: true, text });
const key = (value: string) => value.trim().toLowerCase();
const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

/** The caller of a command: the Orca terminal it runs in. */
interface Caller {
  id: string;
  workspaceId: string | null;
}

interface ToolDef<S extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  title: string;
  description: string;
  input: S;
  execute(input: z.output<S>, context: { agent: Caller; signal: AbortSignal }): Promise<Result>;
}
function defineTool<S extends z.ZodTypeAny>(tool: ToolDef<S>): ToolDef {
  return tool as unknown as ToolDef;
}

let adapterRef: OrcaAdapter | null = null;
const orca = (): OrcaAdapter => adapterRef!;
let store: Store = null as unknown as Store;
let evidence: EvidenceStore;
let uiApp: AppUnderTest | undefined;

/** Reads a team for a lead: its team file again (edits apply), a preset, or the copy taken when the session started. */
let readTeamRef: (lead: LeadSession) => Promise<{ team: Team; source: string }> = async (lead) => ({ team: lead.team, source: "the session's copy" });

/** Orca's own orchestration: one Run per team run, every member a supervised dispatch of it. */
let orchestra: Orchestra | null = null;

export interface ApprovalKickoffDeps {
  approvals: ApprovalService;
  item(id: string): Promise<WorkItem | undefined>;
  admitStaffing?(run: Run): Promise<boolean>;
  refreshGate?(itemId: string, code: ApprovalErrorCode): void | Promise<void>;
  consumeFactoryPlan?(intent: ApprovalKickoffIntent): Promise<unknown>;
  rejectContinuation?(itemId: string, effectId: string, code: ApprovalErrorCode): Promise<void>;
  refusePlanStart?(itemId: string, effectId: string, visit: string, code: ApprovalErrorCode): Promise<void>;
  kickoffChanged?(): void;
}
let approvalKickoff: ApprovalKickoffDeps | undefined;
const starting = new Set<string>();
let roleChecks: ReturnType<typeof createRoleStartCheck> | undefined;

export type LimitSettings = { ok: true; settings: FactorySettings } | { ok: false; message: string };

export interface MemberLimitsDeps {
  settings(run: Run): Promise<LimitSettings>;
  leadSettings?(lead: LeadSession): Promise<LimitSettings>;
  leadLimited?(itemId: string, input: LeadLimited): Promise<unknown>;
  isLimited: LimitLookup;
  choices?(agent: string): Promise<readonly ModelChoice[]>;
  appendEvent(input: AppendFactoryEventInput, at: string): Promise<unknown> | unknown;
  strategy?: SwapRecord["strategy"];
  /** Opt in only after direct shutdown is proven on the host. */
  shutdown?: boolean;
}

let memberLimits: MemberLimitsDeps | undefined;
let skillsSnapshot: (() => SkillsScan) | undefined;
const LIMIT_CLAIMS_HELD = "Your usage limit is still pending. Your tasks and claims stay with you until this turn settles or the wait ends.";
const limitRecovery = new Set<string>();
const chatMisses = new Map<string, number>();
const scopedChatMisses = new Map<string, number>();
const closingLeads = new Set<string>();

export function initCollaboration(adapter: OrcaAdapter, runs: Store, readTeam: typeof readTeamRef, teamBin = "agent-team",
  approvals?: ApprovalKickoffDeps, commands?: CommandRunner, limits?: MemberLimitsDeps, snapshot?: () => SkillsScan,
  app?: AppUnderTest, evidenceStore?: EvidenceStore): void {
  uiApp = app;
  adapterRef = adapter;
  store = runs;
  evidence = evidenceStore ?? createEvidenceStore({ root: runs.dir, clock: () => new Date(), log: message => adapter.orca.log(message) });
  readTeamRef = readTeam;
  approvalKickoff = approvals;
  memberLimits = limits;
  skillsSnapshot = snapshot;
  chatMisses.clear();
  scopedChatMisses.clear();
  roleChecks = commands && createRoleStartCheck({ store: runs, commands, settings: readFactorySettings,
    advance, log: (message) => adapter.orca.log(message) });
  orchestra = new Orchestra(adapter, (leadId) => store.lead(leadId)?.terminalId ?? null);
  // A probe belongs to the Orca it asked: a second init (another Orca, or a test) asks again.
  resetOrchestrationSupport();
  void detectOrchestration(adapter).then((on) => adapter.orca.log(`[conductor] Orca orchestration ${on ? "on: members ride Orca's Runs" : "not available: members are dispatched by the plugin"}`)).catch(() => undefined);
  adapter.teamBin = teamBin;
  // A chat's team lead: the chat itself when it leads, else its member's lead.
  adapter.chatLead = (handle) => (store.lead(handle) ? handle : store.member(handle)?.leadTerminalId ?? null);
  // Mail to a chat leaves from the team's workspace: the lead's path, else its member's.
  adapter.chatHome = (handle) => {
    const member = store.member(handle);
    return store.lead(handle)?.path ?? (member ? store.lead(member.leadTerminalId)?.path : null) ?? null;
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// The lead and its members

interface LeadContext {
  lead: LeadSession;
  workspaceId: string;
  team: Team;
  file: string;
  override: TeamMode | null;
  locked: CollabMode | null;
  effective: TeamMode;
  sessionRoles: SessionRole[];
}

async function leadContext(caller: { id: string; workspaceId?: string | null }): Promise<LeadContext> {
  await store.load();
  const lead = store.lead(caller.id);
  if (!lead) throw new Error(`This terminal is not an agent team's lead. Start a team session from the Conductor panel, or begin the first prompt of a new agent with "@team".`);
  const { team, source } = await readTeamRef(lead);
  if (store.stopsLead(lead)) throw new Error("This lead's run is stopping or has been stopped.");
  const override = lead.mode;
  const locked = lead.locked;
  return { lead, workspaceId: lead.workspaceId ?? caller.workspaceId ?? "", team, file: source, override, locked, effective: effectiveMode(team.mode, override, locked), sessionRoles: team.candidates.length ? lead.roles : [] };
}

/** A chat's conversation as Orca keeps it, whatever agent runs the chat; null for a terminal, or when it can't be read. */
async function chatConversation(leadId: string) {
  return isChatHandle(leadId) ? orcaConversation((args, timeoutMs) => orca().runCli(args, timeoutMs), chatSessionId(leadId)) : null;
}

/** A chat lead's last messages when its brief is recorded: only what the user says after them can confirm it. */
async function chatSnapshot(leadId: string): Promise<string[] | undefined> {
  return (await chatConversation(leadId))?.filter((message) => message.role === "user").map((message) => message.text).slice(-3);
}

/**
 * Closes the lead's open question when the owner answered in the lead's own chat or Claude terminal, which Orca doesn't
 * report to the plugin. Other terminals have no conversation to read: there `say` or the lead closes it.
 */
async function closeAnsweredQuestion(leadId: string): Promise<boolean> {
  const lead = store.lead(leadId);
  const question = store.ownerQuestion(leadId);
  if (!lead || !question) return false;
  const transcript = await claudeTranscript(lead.path, lead.agentSessionId, true);
  const said = transcript ? transcript.filter((message) => message.role === "user" && message.at > Date.parse(question.at))
    : question.chat ? userMessagesAfter((await chatConversation(leadId)) ?? [], question.chat) : [];
  if (!said.some((message) => isOwnerMessage(message.text))) return false;
  await store.clearOwnerQuestion(leadId, question.id);
  return true;
}

/**
 * Whether the user confirmed the brief: Confirm in the panel, or their own words in the lead's Claude transcript, in its
 * chat (any agent's, as Orca keeps it) or on its screen.
 */
async function userConfirmed(leadId: string, pending: PendingBrief & { confirmedBy?: string; transcript?: string[]; chat?: string[] }, quote: string): Promise<boolean> {
  if (pending.confirmedBy === "panel" || pending.confirmedBy === "cli") return true;
  const lead = store.lead(leadId);
  const after = Date.parse(pending.at);
  const transcript = lead ? await claudeTranscript(lead.path, lead.agentSessionId) : null;
  // A lead keeps its follow-up link after a revision, but recording a brief replaces the launch anchor with a screen snapshot.
  const atLaunch = pending.plan?.source === "start-plan" || (!!lead?.followUpOf && pending.transcript === undefined);
  const revisedFollowUp = !!lead?.followUpOf && !atLaunch;
  const goal = pending.brief.goal.toLowerCase().replace(/\s+/g, "").slice(0, 40);
  const showsRevision = (text: string) => goal.length >= 8 && text.toLowerCase().replace(/\s+/g, "").includes(goal);
  if (transcript) {
    let shown = -1;
    if (atLaunch || revisedFollowUp) {
      for (let index = 0; index < transcript.length; index += 1) {
        const message = transcript[index]!;
        if (message.role === "assistant" && message.at > after && (!revisedFollowUp || showsRevision(message.text))) {
          shown = index;
          if (!revisedFollowUp) break;
        }
      }
    }
    const later = atLaunch || revisedFollowUp ? (shown < 0 ? [] : transcript.slice(shown + 1)) : transcript;
    const messages = later.filter((message) => message.role === "user" && !isOrcaMail(message.text)).map((message) => ({ role: "user" as const, text: ownerWords(message.text), seq: message.at }));
    if (confirmsBrief(messages, after, quote)) return true;
  }
  // A chat has no screen: what the user said after the messages it had when the brief was recorded.
  if (pending.chat) {
    const conversation = await chatConversation(leadId);
    if (conversation && revisedFollowUp) {
      const users = conversation.flatMap((message, index) => message.role === "user" ? [{ text: message.text, index }] : []);
      const anchor = pending.chat.slice(-3);
      let end = -1;
      for (let index = users.length - anchor.length; anchor.length && index >= 0; index -= 1) {
        if (anchor.every((text, offset) => users[index + offset]?.text === text)) {
          end = users[index + anchor.length - 1]!.index;
          break;
        }
      }
      let shown = -1;
      for (let index = end + 1; end >= 0 && index < conversation.length; index += 1) {
        const message = conversation[index]!;
        if (message.role === "assistant" && showsRevision(message.text)) shown = index;
      }
      if (shown >= 0 && confirmsBrief(userMessagesAfter(conversation.slice(shown + 1), []), 0, quote)) return true;
    } else if (conversation && confirmsBrief(userMessagesAfter(conversation, pending.chat), 0, quote)) return true;
  }
  // A preloaded launch has no old conversation snapshot. The opening request is not confirmation.
  if (atLaunch && isChatHandle(leadId)) {
    const conversation = await chatConversation(leadId);
    const shown = conversation?.findIndex((message) => message.role === "assistant") ?? -1;
    return shown >= 0 && !!conversation && confirmsBrief(userMessagesAfter(conversation.slice(shown + 1), []), 0, quote);
  }
  if (revisedFollowUp && isChatHandle(leadId)) return false;
  const screen = await orca().readTerminal(leadId, 400);
  if (revisedFollowUp) {
    const anchor = (pending.transcript ?? []).filter((line) => line.trim() && !/^[\s─━│┃╭╮╰╯┌┐└┘├┤┬┴┼═║]*$/.test(line)).slice(-3);
    for (let index = screen.length - anchor.length; anchor.length && index >= 0; index -= 1) {
      if (anchor.every((line, offset) => screen[index + offset] === line)) {
        return confirmsBrief(typedAfterBriefShown(screen.slice(index + anchor.length), pending.brief.goal, false), 0, quote);
      }
    }
    return false;
  }
  if (atLaunch) {
    const shown = screen.findIndex((line) => /^\s*[⏺●•]\s/.test(line));
    // Replies without a marker (OMP and other TUIs): the brief counts as shown where its goal appears in agent output.
    return confirmsBrief(shown >= 0 ? typedAfter(screen.slice(shown + 1), []) : typedAfterBriefShown(screen, pending.brief.goal), 0, quote);
  }
  return confirmsBrief(typedAfter(screen, pending.transcript ?? []), 0, quote);
}

interface MemberSpec extends RoleNote {
  agent: string;
  model?: string;
  effort?: string;
  /** Chat (Orca's graphical client) or terminal; unset is a chat when the agent can be one. */
  surface?: Surface;
  formed: boolean;
  fallback?: { agent: string; model: string };
}

const HELPER = "helper";
const RESERVED = new Set([HELPER, "lead", TO_ALL, "anyone"]);

/**
 * A fixed role of the team, a role the lead formed from a candidate, a candidate itself, or the helper (on the lead's
 * model), which only a team without candidates has: with a preset pool, every model comes from the pool.
 */
function roleSpec(ctx: LeadContext, name: string, run?: Run): MemberSpec | null {
  const spec = configuredRole(ctx, name);
  const runtime = run?.roleRuntime?.[key(homeRole(run, name) ?? name)];
  return spec && runtime
    ? { ...spec, agent: runtime.agent, model: runtime.model ?? undefined, effort: runtime.effort ?? undefined }
    : spec;
}

function configuredRole(ctx: LeadContext, name: string): MemberSpec | null {
  const fixed = ctx.team.roles.find((role) => key(role.name) === key(name));
  if (fixed) return { ...fixed, formed: false };
  const formed = ctx.sessionRoles.find((role) => key(role.name) === key(name));
  const candidateOf = ctx.team.candidates.find((entry) => key(entry.name) === key(formed?.candidate ?? ""));
  if (formed) return { name: formed.name, agent: formed.agent, model: formed.model, effort: formed.effort, ...(candidateOf?.surface ? { surface: candidateOf.surface } : {}), folders: formed.folders, instructions: formed.instructions, formed: true };
  // Work can go straight to a candidate: its member runs on the candidate's model, with its description as notes.
  const candidate = ctx.team.candidates.find((entry) => key(entry.name) === key(name));
  if (candidate) return { name: candidate.name, agent: candidate.agent, model: candidate.model, effort: candidate.effort, ...(candidate.surface ? { surface: candidate.surface } : {}), folders: [], instructions: candidate.notes, formed: true };
  if (key(name) === HELPER && !ctx.team.candidates.length) {
    return { name: HELPER, agent: ctx.team.lead.agent, model: ctx.team.lead.model, effort: ctx.team.lead.effort, ...(ctx.team.lead.surface ? { surface: ctx.team.lead.surface } : {}), folders: [], instructions: "Helps the lead with work no role owns.", formed: false };
  }
  return null;
}

/**
 * The spec of the member that serves a role when roles share tabs (`aliases`, from the team at kickoff or from the run):
 * the role that leads the tab, with the instructions and folders of the roles it covers added, so one member knows each
 * role's notes. Without aliases it is the role's own spec.
 */
function tabSpec(ctx: LeadContext, aliases: Record<string, string>, name: string, run?: Run): MemberSpec | null {
  const home = aliases[key(name)] ?? name;
  const spec = roleSpec(ctx, home, run);
  if (!spec || spec.formed) return spec;
  const covered = ctx.team.roles.filter((role) => key(aliases[key(role.name)] ?? "") === key(spec.name));
  if (!covered.length) return spec;
  const notes = covered.map((role) => [`When a task names the ${role.name} role, act as that role.`, role.instructions.trim(), role.folders.length ? `Its folders: ${role.folders.join(", ")}.` : ""].filter(Boolean).join(" "));
  return { ...spec, folders: [...new Set([...spec.folders, ...covered.flatMap((role) => role.folders)])], instructions: [spec.instructions.trim(), ...notes].filter(Boolean).join("\n\n") };
}

const headerFor = (spec: MemberSpec) => (spec.formed ? P.roleHeader(spec) : "");

async function uiSettings(run: Run) {
  if (memberLimits) {
    const result = await memberLimits.settings(run);
    if (!result.ok) throw new Error(result.message);
    return resolveM6Settings(result.settings).uitest;
  }
  const { projectRoot } = await roleCheckLocation(run);
  if (!projectRoot) throw new Error("Could not resolve the project for UI testing.");
  const config = await readFactorySettings(projectRoot);
  if (!config.ok) throw new Error(config.error.message);
  return resolveM6Settings(config.settings).uitest;
}

async function withUiCapabilities(run: Run, spec: MemberSpec, settings?: UiTestSettings): Promise<MemberSpec> {
  const added = uiAdded(spec, settings ?? await uiSettings(run));
  const scan = skillsSnapshot?.();
  const catalog = scan ? await capabilityCatalog(orca(), scan).catch(() => null) : null;
  return { ...spec, capabilities: capabilityPlan(spec, {
    skills: catalog?.skills ?? null, mcp: catalog?.mcp ?? null, unknownAgents: catalog?.unknownAgents, added,
  }) };
}

/** The roles of a run as prompts list them: its active members' roles, plus `extra`. */
function rosterOf(ctx: LeadContext, run: Run, extra: readonly MemberSpec[] = []): RoleNote[] {
  const names = [...new Set([...run.members.filter((member) => !member.retired).map((member) => member.role), ...extra.map((spec) => spec.name)].map(key))];
  return names.map((name) => tabSpec(ctx, run.tabs ?? {}, name, run) ?? { name, folders: [], instructions: "" });
}

// ---------------------------------------------------------------------------------------------------------------------
// Members: started in Orca terminals of the lead's workspace

const sameRuntime = (a: { agent: string; model?: string; effort?: string }, b: { agent: string; model?: string; effort?: string }) =>
  a.agent === b.agent && (a.model ?? "") === (b.model ?? "") && (a.effort ?? "") === (b.effort ?? "");

/** Agents of a workspace, refreshed into the adapter's map; Orca lists only agents that still run. */
async function refreshAgents(workspaceId: string | null | undefined): Promise<void> {
  const rows = await orca().listAgents(workspaceId ?? undefined);
  for (const row of rows) {
    if (!row.terminalId) continue;
    const was = orca().agents.get(row.terminalId);
    // A working agent's state comes from events; agents.list confirms it runs and fills in what events didn't.
    orca().agents.set(row.terminalId, { ...(was ?? { workspaceId: workspaceId ?? null }), ...row, terminalId: row.terminalId, state: was && Date.now() - was.at < 5000 ? was.state : row.state, at: Date.now(), workspaceId: was?.workspaceId ?? workspaceId ?? null });
  }
}

/** Whether the agent in a terminal still runs. */
async function agentAlive(terminalId: string, workspaceId: string | null): Promise<boolean> {
  if (orca().agents.has(terminalId) && Date.now() - orca().agents.get(terminalId)!.at < 15_000) return true;
  await refreshAgents(workspaceId);
  if (orca().agents.has(terminalId) && Date.now() - orca().agents.get(terminalId)!.at < 15_000) return true;
  return orca().terminalAlive(terminalId);
}

/** Idle: waiting for input. */
async function isIdleAgent(terminalId: string, workspaceId: string | null): Promise<boolean> {
  if (!orca().stateOf(terminalId)) await refreshAgents(workspaceId);
  if (!orca().stateOf(terminalId)) {
    const probed = await orca().probeState(terminalId);
    return probed === "done" || probed === "waiting";
  }
  return orca().isIdle(terminalId);
}

/** When each member was last seen working since it was given work; a "done" before that is the idle start, not an end. */
const seenWorking = new Map<string, number>();

export function noteAgentWorking(terminalId: string): void {
  seenWorking.set(terminalId, Date.now());
  orca().noteWorking(terminalId);
}

const noUi = "This role has no UI testing; ask the lead.";
const staleUi = "This UI attempt is missing or no longer active.";
const notReadyUi = "App not ready. Check evidence status and retry with the same attempt.";

async function uiReadiness(run: Run, agentId?: string) {
  const projectId = run.projectId ?? store.lead(run.leadAgentId)?.projectId;
  if (!projectId || !uiApp) throw new Error("UI testing is unavailable for this project.");
  const status = await uiApp.ensure(projectId, run.id, agentId);
  if (status.state === "waiting") return `Waiting for ${status.holder} to finish UI testing.`;
  if (status.state === "failed") return `App not ready: ${status.reason}.`;
  return null;
}

function mayDispatchUi(run: Run, member: RunMember) {
  if (!store.member(member.agentId)?.uiLaunch) return true;
  return !!uiMember(run, member.agentId) && !!uiApp?.ready(run.id);
}

function isolatedRole(run: Run, role: string) {
  return servesRole(run, role, role) && !Object.entries(run.tabs ?? {}).some(([alias, home]) => key(home) === key(role) && key(alias) !== key(role));
}

function uiMember(run: Run, agentId: string) {
  const session = store.member(agentId);
  const member = memberOf(run, agentId);
  if (!member || member.retired || memberLimitPending(member) || !session?.uiLaunch || !session.launchedFor
    || session.leadTerminalId !== run.leadAgentId || session.launchedFor.leadCreatedAt !== store.lead(run.leadAgentId)?.createdAt
    || key(session.role) !== key(member.role) || !isolatedRole(run, member.role)) return;
  return { role: member.role, launchId: session.launchedFor.launchId };
}

function bindUiAssignments(before: Run, after: Run): Run {
  if (before === after) return after;
  let changed = false;
  const tasks = after.tasks.map(task => {
    if (task.state !== "doing" || !task.owner || taskOf(before, task.id)?.state === "doing") return task;
    const member = uiMember(after, task.owner);
    if (!member) {
      if (!task.uiAssignment) return task;
      changed = true;
      return { ...task, uiAssignment: undefined };
    }
    changed = true;
    const check = task.uiReserved ?? (task.uiHighWater ?? 0) + 1;
    return { ...task, uiHighWater: check, uiReserved: undefined, uiAssignment: { binding: randomUUID(), member: task.owner,
      launchId: member.launchId, generation: (task.uiAssignment?.generation ?? 0) + 1, check } };
  });
  return changed ? { ...after, tasks } : after;
}

function boundUiTask(run: Run, agentId: string, binding: string | undefined) {
  const member = uiMember(run, agentId);
  if (!member || !binding || run.mode !== "team" || run.status !== "active" || run.stop) return;
  return run.tasks.find(task => !task.uiRetiring && (task.state === "doing" || (task.uiCheck?.state === "waiting"
    && task.uiCheck.check === task.uiAssignment?.check)) && task.owner === agentId && task.uiAssignment?.member === agentId
    && task.uiAssignment.launchId === member.launchId && task.uiAssignment.binding === binding
    && (!task.role || (key(task.role) === key(member.role) && servesRole(run, member.role, task.role))));
}

/** The role's idle member for this lead on the role's agent and model. */
async function reusableMember(leadId: string, spec: MemberSpec): Promise<string | "busy" | null> {
  const lead = store.lead(leadId);
  const mine = store.members().filter((member) => member.leadTerminalId === leadId
    && (!member.launchedFor || member.launchedFor.leadCreatedAt === lead?.createdAt)
    && !!member.uiLaunch === !!spec.ui?.on
    && key(member.role) === key(spec.name) && sameRuntime(member, spec)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const run = store.leadRun(leadId, false);
  let busy = false;
  for (const member of mine) {
    const previousId = member.dispatchedFor ?? member.launchedFor?.runId;
    const previous = previousId && store.get(previousId);
    const entry = (run && memberOf(run, member.terminalId)) || (previous ? memberOf(previous, member.terminalId) : undefined);
    if (spec.ui?.on && (!member.launchedFor || (previous && !isolatedRole(previous, member.role)) || entry?.retired)) continue;
    if (closingMembers.has(member.terminalId) || entry?.closedAt || (entry?.limit && (entry.retired || memberLimitPending(entry)))) continue;
    if (!(await agentAlive(member.terminalId, lead?.workspaceId ?? null))) continue;
    if (await isIdleAgent(member.terminalId, lead?.workspaceId ?? null)) return member.terminalId;
    busy = true;
  }
  return busy ? "busy" : null;
}

/**
 * Continues the role's idle member with the prompt, or starts one in the lead's workspace, as a chat or in a terminal.
 * Orca's own launch takes the model; where it refuses one for an agent (pi before 1.4.261), the agent is started in a
 * terminal and the launch hook adds the CLI's own model flags, after resolving the model against the agent's list.
 */
async function dispatch(ctx: LeadContext, run: Run, spec: MemberSpec, prompt: string): Promise<
  Pick<RunMember, "agentId" | "title" | "skills" | "skillsMissing"> & { continued: boolean; surface: Surface; note: string | null }> {
  const leadId = run.leadAgentId;
  const role = key(spec.name);
  const pending = run.swaps?.findLast(row => row.role && key(row.role) === role && row.outcome === "swapped");
  const swap = pending?.decisionId && !pending.toAgentId ? pending : undefined;
  const valid = () => {
    const current = store.get(run.id);
    if (!current || !admitsAgentWork(run, ctx.lead) || (spec.ui?.on && !uiApp?.ready(run.id))) return false;
    if (swap && (!memberLimits || current.roleRuntime?.[role] !== run.roleRuntime?.[role]
      || current.swaps?.findLast(row => row.role && key(row.role) === role) !== swap
      || memberLimits.isLimited(spec.agent, spec.model))) return false;
    if (current.mode !== "team" || !current.uiLedger) return true;
    if (current.uiLedger.undo || !openRole(current)(spec.name)) return false;
    return run.tasks.every(task => !task.uiCheck || task.uiCheck.state !== "passed" ||
      taskOf(current, task.id)?.uiCheck === task.uiCheck);
  };
  if (spec.ui?.on && run.mode !== "team") {
    const blocked = await uiReadiness(run);
    if (blocked) throw new Error(blocked);
  }
  if (!valid()) throw new Error("The run is no longer admitting members.");
  if (spec.ui?.on) {
    if (!isolatedRole(run, spec.name)) throw new Error(noUi);
    const settings = await uiSettings(run);
    spec = await withUiCapabilities(run, spec, settings);
    if (run.mode === "team") prompt += `\n\n${P.evidenceInstructions(settings)}`;
  }
  const eligible = async () => !!memberLimits && !!await checkLaterRole(run, spec, memberLimits, swap) && valid();
  const existing = await reusableMember(leadId, spec);
  if (existing === "busy") throw new Error(`${spec.name} is busy with other work; wait for it to finish, or give the work to another role.`);
  if (existing) {
    // Through sendMember, so a reused member's dispatch stops speaking for its next turn: a typed new task leaves the
    // old dispatch settled, and reading it would finish the member before it started.
    const work = spec.capabilities ? `${prompt}\n\n${P.currentCapabilityAdvice(spec)}` : prompt;
    if (swap && !await eligible()) throw new Error("The selected replacement is no longer available.");
    const sent = await sendMember(existing, work, valid);
    if (!sent) throw new Error(`Could not hand the task to ${spec.name}.`);
    seenWorking.delete(existing);
    const record = store.member(existing);
    return { agentId: existing, title: record?.title ?? spec.name, continued: true, surface: record?.surface ?? "terminal", note: null,
      skills: record?.skills, skillsMissing: record?.skillsMissing };
  }
  // Named after its role; a lead's second member of a role (a retired one's successor) gets a number.
  const title = memberTitle(spec.name, store.members().filter((entry) => entry.leadTerminalId === leadId).map((entry) => entry.title));
  const launchId = newLaunchId();
  const systemPrompt = P.memberSystemPrompt(ctx.team, spec);
  const wanted = surfaceOf(spec);
  const strictModel = !!run.roleRuntime?.[key(spec.name)];
  const model = spec.model && spec.agent === "pi" ? await resolveModel(spec.model) : spec.model;
  const launchedFor = { runId: run.id, runCreatedAt: run.createdAt, leadCreatedAt: ctx.lead.createdAt, launchId };
  const skills = spec.capabilities?.skills.names.map(entry => entry.name) ?? spec.skills?.names ?? [];
  const scan = skills.length ? skillsSnapshot?.() ?? null : null;
  const skillsMissing = skills.filter((name) => skillStatus(scan, spec.agent, name) === "missing");
  const member = { leadTerminalId: leadId, role: spec.name, agent: spec.agent, model: spec.model, effort: spec.effort,
    surface: wanted, title, launchedFor, skills, skillsMissing, ...(spec.ui?.on ? { uiLaunch: true as const } : {}) };
  await store.addLaunch({ id: launchId, kind: "member", prompt, systemPrompt, member, model, effort: spec.effort, createdAt: now() });
  if (!valid() || !await store.admitAgentEffect(run, { kind: "launch", id: launchId, name: `${title} launch` })) {
    throw new Error("The run is no longer admitting members.");
  }
  // The marker lets the launch hook tie this launch to its terminal; agents without a system prompt get the
  // standing instructions in their first message. A chat has no launch hook: it gets the instructions and the command's
  // full path in its first message, and no marker.
  const forTerminal = `[conductor:${launchId}]\n${spec.agent === "claude" ? prompt : P.memberStartPrompt(ctx.team, spec, prompt)}`;
  const forChat = `${P.chatNote(orca().teamBin)}\n\n${P.memberStartPrompt(ctx.team, spec, prompt)}`;
  let notes: string[] = [];
  let started: { terminalId: string; surface: Surface; note: LaunchNote };
  const requireEligible = async () => {
    try {
      if (!await eligible()) throw new Error("The selected replacement is no longer available.");
    } catch (error) {
      await store.settleAgentEffect(run.id, launchId);
      throw error;
    }
  };
  if (swap) await requireEligible();
  if (!valid()) {
    await store.settleAgentEffect(run.id, launchId);
    throw new Error("The run is no longer admitting members.");
  }
  try {
    // As the lead when it is the one calling: the launch then shows in its chat as a handoff to this member.
    started = await orca().launch({ path: ctx.lead.path, agent: spec.agent, model, effort: spec.effort, prompt: wanted === "chat" ? forChat : forTerminal, chatPrompt: forChat, surface: wanted, as: leadId, strictModel });
  } catch (error) {
    if (!(error instanceof LaunchRefused)) {
      store.leaveAgentEffectUnresolved(launchId); // The host may have accepted it; retain the admission.
      throw error;
    }
    if (error.reason === "not-started" || wanted !== "chat" || strictModel && error.reason !== "chat" || !valid()) {
      await store.settleAgentEffect(run.id, launchId);
      throw error;
    }
    if (swap) await requireEligible();
    notes = [`${spec.name}: this Orca cannot open ${spec.agent} as a chat here; started it in a terminal instead.`];
    try {
      started = await orca().launch({ path: ctx.lead.path, agent: spec.agent, model, effort: spec.effort, prompt: forTerminal, surface: "terminal", as: leadId, strictModel });
    } catch (fallbackError) {
      if (fallbackError instanceof LaunchRefused) await store.settleAgentEffect(run.id, launchId);
      else store.leaveAgentEffectUnresolved(launchId);
      throw fallbackError;
    }
  }
  if (started.note) notes.push(launchNoteText(spec.agent, started.note));
  if (skillsMissing.length) notes.push(`${title}: skills not installed on this Mac: ${skillsMissing.join(", ")}.`);
  const { terminalId } = started;
  const ran = started.surface;
  const prior = store.member(terminalId);
  const record = { terminalId, ...member, surface: ran, acceptedLaunch: true as const,
    createdAt: prior?.launchedFor?.launchId === launchId ? prior.createdAt : now() };
  const endpoint: StopEndpoint = { kind: ran === "chat" || isChatHandle(terminalId) ? "chat" : "terminal",
    id: terminalId, name: title, createdAt: record.createdAt, launchId };
  const bound = store.bindMemberLaunch(record);
  recordStopIncarnation(orca(), store, terminalId, ctx.lead.path, launchId, bound);
  await bound;
  await store.settleAgentEffect(run.id, launchId, endpoint);
  if (!valid()) throw new Error("The member launch belongs to a run that is no longer active.");
  void orca().rename(terminalId, title);
  seenWorking.delete(terminalId);
  return { agentId: terminalId, title, continued: false, surface: ran, note: notes.join(" ") || null, skills, skillsMissing };
}

/** What a retried launch gave up (the model, or the terminal), for the lead and the run's report. */
function launchNoteText(agent: string, note: Exclude<LaunchNote, null>): string {
  if (note === "chat") return `${agent}: this agent takes a model only as a chat; it was started as one.`;
  if (note === "effort") return `${agent}: this agent doesn't take that effort at launch; it runs its own default effort.`;
  return `${agent}: this agent doesn't take a model at launch; it runs its configured model.`;
}

/**
 * Puts a newly started member under Orca's orchestration: the team run's one Orca Run, the member a supervised worker
 * of it. Called once the member is in the team run, so its first `agent-team` call finds its run even while Orca waits
 * for its turn to start. A member that has already finished by then has its dispatch settled at once. Returns a note
 * for the lead when Orca would not take the member (the plugin then dispatches it itself), else null.
 */
async function attachWorker(ctx: LeadContext, teamRun: Run, member: { agentId: string; title: string }, spec: MemberSpec): Promise<string | null> {
  const leadId = teamRun.leadAgentId;
  const valid = () => admitsAgentWork(teamRun, ctx.lead);
  // A delegation task is one turn and one report, which is what an Orca dispatch is. A team member works many turns
  // (claims, reviews, mentions), each of which would end without worker_done and have Orca escalate it to the lead.
  if (!orchestra?.enabled() || teamRun.mode !== "delegation" || !valid()) return null;
  // A reused member's earlier dispatch that never settled is closed before the new task gets its own.
  const earlier = store.member(member.agentId);
  if (earlier?.dispatchId) {
    await orchestra.abandon(earlier.dispatchId).catch(() => undefined);
    if (!valid()) return null;
    await store.updateIndex((index) => {
      if (valid() && index.members[member.agentId] === earlier) index.members[member.agentId] = { ...earlier, dispatchId: undefined, orcaTaskId: undefined };
    });
  }
  if (!valid()) return null;
  const orcaRun = teamRun.orcaRunId ?? (await orchestra.runFor(teamRun.id, leadId, `${teamRun.id} ${teamRun.title}`));
  if (!orcaRun || !valid()) return null;
  if (teamRun.orcaRunId !== orcaRun) await store.mutate(teamRun.id, (current) => ({ ...current, orcaRunId: orcaRun }));
  // The spec is the role, not the task: Orca queues it as another turn, and the task is already in the launch prompt.
  const effectId = randomUUID();
  if (!await store.admitAgentEffect(teamRun, { kind: "launch", id: effectId, name: `${member.title} dispatch` })) return null;
  if (!valid()) {
    await store.settleAgentEffect(teamRun.id, effectId);
    return null;
  }
  const dispatch = await orchestra.startWorker({ runId: orcaRun, leadId, handle: member.agentId, title: member.title, spec: specBrief(spec),
    workspacePath: ctx.lead.path, beforeDispatch: valid });
  if (!dispatch || dispatch === "unknown") {
    if (!dispatch) await store.settleAgentEffect(teamRun.id, effectId);
    else store.leaveAgentEffectUnresolved(effectId);
    return `${spec.name}: Orca's orchestration did not take this member; the plugin dispatches it itself.`;
  }
  const endpoint: StopEndpoint = { kind: "dispatch", id: dispatch.dispatchId, name: member.title, agentId: member.agentId, orcaRunId: orcaRun, taskId: dispatch.taskId };
  if (!valid()) {
    await store.settleAgentEffect(teamRun.id, effectId, endpoint);
    return null;
  }
  const live = memberOf(store.get(teamRun.id) ?? teamRun, member.agentId);
  if (live && live.state !== "working" && live.state !== "attention") {
    // It reported before Orca saw it start: nothing will settle the dispatch, so settle it now.
    await orchestra.abandon(dispatch.dispatchId).catch(() => undefined);
    await store.settleAgentEffect(teamRun.id, effectId, endpoint);
    return null;
  }
  const current = store.member(member.agentId);
  if (current && valid()) await store.updateIndex((index) => {
    if (valid() && index.members[member.agentId] === current) index.members[member.agentId] = { ...current, dispatchId: dispatch.dispatchId,
      orcaTaskId: dispatch.taskId, orcaRunId: orcaRun, dispatchedFor: teamRun.id, followUpOfDispatch: undefined };
  });
  await store.settleAgentEffect(teamRun.id, effectId, endpoint);
  return null;
}

/** A pi model as Orca passes it: a bare id one provider lists is completed to that provider; near matches name the choices. */
export async function resolveModel(model: string): Promise<string> {
  const choice = resolvePiModel(model, await orca().piModels());
  if (choice.ok) return choice.model;
  const hint = choice.matches.length ? ` (${choice.error === "ambiguous" ? "one of" : "near"}: ${choice.matches.join(", ")})` : "";
  throw new Error(`pi has no model "${model}"${hint}. Put a provider/id model in the team, such as ${choice.matches[0] ?? "provider/id"}.`);
}

/** A worker's task for Orca: what it is, and that the team's own tools carry its work and its report. */
function specBrief(spec: MemberSpec): string {
  return cutText([spec.instructions.trim(), spec.folders.length ? `Folders: ${spec.folders.join(", ")}` : "", `Work through the agent-team command (${TEAM_BIN} report <json>) and report with worker_done.`].filter(Boolean).join("\n\n"), 20_000);
}

/**
 * Sends to a member, never interrupting a turn.
 *
 * A chat member goes through Orca's dispatch when it has one: mail reaches a chat at its turn's end, and the dispatch
 * is what Orca wakes it from. A terminal member keeps the plugin's own typed message (idle check, then `send`) even
 * when it has a dispatch. The premise a fallback here would rest on — that a terminal worker only gets a "run
 * orchestration check" notice and never executes the message — does not hold: verified against Orca 1.4,
 * `orchestration send --to dispatch:<id>` to a terminal worker makes a *follow-up* dispatch whose body Orca injects into
 * the agent as a fresh `=== TASK ===` turn, which the worker executes (subject and `--type` are dropped, and each send
 * burns a new task). That is right for a task, not for the messages the plugin sends mid-run (board mentions, verdicts,
 * wake-ups), which a running member reads in its next tool result anyway. Its dispatch still reports the member's end of
 * turn (see onAgentStatus).
 *
 * Without Orca's orchestration (an older Orca) every member takes the plugin's path.
 */
async function sendMember(id: string, text: string, valid: () => boolean = () => true, resume?: "terminal" | "idle-chat"): Promise<boolean> {
  const member = store.member(id);
  const lead = member ? store.lead(member.leadTerminalId) : undefined;
  const run = lead && store.leadRun(lead.terminalId, false);
  const allowed = () => {
    const current = run && store.get(run.id);
    const entry = current && memberOf(current, id);
    if (entry?.limit && (entry.retired || (!resume && memberLimitPending(entry)))) return false;
    return valid() && !store.stopsLead(lead)
      && (!lead || (store.lead(lead.terminalId)?.createdAt === lead.createdAt
        && store.leadRun(lead.terminalId, false)?.id === run?.id));
  };
  let pendingFallback: { runId: string; effectId: string } | undefined;
  if (orchestra?.governs(member) && member.leadTerminalId && member.surface === "chat") {
    if (!allowed()) return false;
    const effectId = run?.status === "active" ? randomUUID() : undefined;
    if (effectId && !await store.admitAgentEffect(run!, { kind: "launch", id: effectId, name: `${member.title} follow-up` })) return false;
    if (!allowed()) {
      if (effectId) await store.settleAgentEffect(run!.id, effectId);
      return false;
    }
    let unknown = false;
    const sent = await orchestra.send(member.dispatchId, member.leadTerminalId, "Conductor", text, () => { unknown = true; });
    if (sent) {
      const changed = sent.dispatchId !== member.dispatchId;
      const receipt = changed && !member.orcaRunId ? await orchestra.show(sent.dispatchId) : null;
      const orcaRunId = member.orcaRunId ?? (receipt?.dispatchId === sent.dispatchId ? receipt.runId : undefined) ?? run?.orcaRunId ?? undefined;
      const taskId = sent.taskId ?? (receipt?.dispatchId === sent.dispatchId ? receipt.taskId : undefined);
      const endpoint: StopEndpoint | undefined = changed && orcaRunId
        ? { kind: "dispatch", id: sent.dispatchId, name: member.title, agentId: id, orcaRunId,
          taskId, followUpOf: member.dispatchId } : undefined;
      // Do not publish a follow-up that belongs to a run fenced while the host was answering.
      if (changed && allowed()) await store.updateIndex((index) => {
        if (allowed() && index.members[id] === member) index.members[id] = { ...member, dispatchId: sent.dispatchId,
          orcaTaskId: taskId, orcaRunId, followUpOfDispatch: member.dispatchId, dispatchedFor: run?.id };
      });
      if (effectId && !unknown && (!changed || endpoint)) await store.settleAgentEffect(run!.id, effectId, endpoint);
      else if (effectId) store.leaveAgentEffectUnresolved(effectId);
      if (allowed()) noteAgentWorking(id);
      return true;
    }
    if (effectId) {
      if (unknown) {
        pendingFallback = { runId: run!.id, effectId };
        store.leaveAgentEffectUnresolved(effectId);
      } else await store.settleAgentEffect(run!.id, effectId);
    }
  }
  const workspaceId = lead?.workspaceId ?? null;
  if ((resume !== "idle-chat" && !await isIdleAgent(id, workspaceId)) || !allowed()) return false;
  const typed = await orca().send(id, text);
  if (typed && pendingFallback) await store.settleAgentEffect(pendingFallback.runId, pendingFallback.effectId);
  // Typed into the agent by the plugin: its dispatch speaks of an earlier turn from now on.
  if (typed && allowed() && orchestra?.holds(member)) Orchestra.sent(member.dispatchId);
  // The generation check fences bookkeeping, not a delivery already acknowledged by Orca.
  return typed;
}

/** Sends to an idle agent only, so a message never interrupts a turn; returns whether it went in. */
async function sendIfIdle(id: string, text: string, valid: () => boolean = () => true): Promise<boolean> {
  if (store.member(id)) return sendMember(id, text, valid);
  const lead = store.lead(id);
  if (!(await isIdleAgent(id, lead?.workspaceId ?? null)) || !valid() || lead?.endedAt || store.stopsLead(lead)
    || leadUnavailable(store.leadRun(id, true))
    || store.lead(id)?.createdAt !== lead?.createdAt) return false;
  return orca().send(id, text);
}

/** Like sendIfIdle, but gives an agent whose turn just ended a few seconds to report idle. */
async function sendWhenIdle(id: string, text: string, attempts = 8, valid: () => boolean = () => true): Promise<boolean> {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (!valid()) return false;
    if (await sendIfIdle(id, text, valid)) return true;
    if (!valid()) return false;
    const member = store.member(id);
    if (member && !(await agentAlive(id, store.lead(member.leadTerminalId)?.workspaceId ?? null))) return false;
    await sleep(750);
  }
  return false;
}

/** What a member said last: its report, its Claude transcript, or its screen. */
const reports = new Map<string, string>();
async function lastMessage(id: string): Promise<string | null> {
  const reported = reports.get(id);
  if (reported) {
    reports.delete(id);
    return reported;
  }
  const member = store.member(id);
  const lead = member ? store.lead(member.leadTerminalId) : store.lead(id);
  const sessionId = orca().agents.get(id)?.sessionId ?? null;
  if (lead && sessionId) {
    const transcript = await claudeTranscript(lead.path, sessionId);
    const last = transcript?.filter((message) => message.role === "assistant").at(-1)?.text;
    if (last) return last;
  }
  const screen = lastReplyFromScreen(await orca().readTerminal(id, 300));
  return screen || null;
}

/**
 * Whether an agent's turn that began at `since` has ended, and what it said: from Claude's transcript (its last message
 * ended the turn), null when that can't be told. Orca's "done" alone isn't enough: an agent reports idle while it starts.
 */
async function turnEnded(terminalId: string, since: number): Promise<{ ended: boolean | null; text: string | null }> {
  const member = store.member(terminalId);
  const lead = member ? store.lead(member.leadTerminalId) : store.lead(terminalId);
  const agent = member?.agent ?? lead?.team.lead.agent ?? orca().agents.get(terminalId)?.agent ?? null;
  const sessionId = orca().agents.get(terminalId)?.sessionId ?? (member ? null : lead?.agentSessionId) ?? null;
  if (agent === "claude" && lead) {
    if (!sessionId) return { ended: null, text: null };
    const turn = await claudeTurn(lead.path, sessionId);
    if (turn.found) return { ended: turn.ended && turn.endedAt >= since - 2000, text: turn.text || null };
  }
  return { ended: null, text: null };
}

/** Replaces a finished member's result with its own report, in the member, its delegated task and the flow. */
function amendReport(run: Run, agentId: string, result: string): Run {
  const text = excerpt(result, 4000);
  const index = run.events.map((event) => event.component === "reports" && event.action === "report" && event.from === agentId).lastIndexOf(true);
  return {
    ...run,
    updatedAt: now(),
    members: run.members.map((member) => (member.agentId === agentId ? { ...member, result: text, collected: false } : member)),
    tasks: run.tasks.map((task) => (task.owner === agentId && task.state === "done" && task === [...run.tasks].reverse().find((entry) => entry.owner === agentId && entry.state === "done") ? { ...task, result: text } : task)),
    events: index < 0 ? run.events : run.events.map((event, at) => (at === index ? { ...event, note: excerpt(result.replace(/\s+/g, " "), 160) } : event)),
  };
}

function recordDelegationVerdict(run: Run, taskId: string | undefined, verdict: BoardTask["verdict"]): Run {
  const task = taskId ? taskOf(run, taskId) : undefined;
  if (!task || task.state !== "done") return run;
  const done = verdict === undefined || verdict === task.verdict ? task : { ...task, verdict };
  return noteRoleVerdict(done === task ? run : { ...run, tasks: run.tasks.map((entry) => entry === task ? done : entry) }, done);
}

/** A member's turn has ended: its transcript says so, or (no transcript) it worked since its dispatch and went idle. */
async function memberTurnEnded(terminalId: string, member: RunMember): Promise<{ ended: boolean; text: string | null }> {
  const since = Date.parse(member.dispatchedAt);
  const turn = await turnEnded(terminalId, since);
  if (turn.ended !== null) return { ended: turn.ended, text: turn.text };
  const agent = store.member(terminalId)?.agent;
  const worked = (seenWorking.get(terminalId) ?? 0) >= since;
  // Claude without a transcript yet: wait for the next event; other agents: idle after work, past a short start.
  return { ended: agent !== "claude" && worked && Date.now() - since > 15_000, text: null };
}

const factoryStaffingInFlight = (run: Run) => Boolean(run.itemId) && isStaffing(run.id);
const canEndRun = (run: Run) => !run.stop && !run.restarting && !factoryStaffingInFlight(run) && !run.tasks.some(uiBlocked)
  && (run.members.length === 0 || roundComplete(run));

function admitsAgentWork(run: Run, lead: LeadSession): boolean {
  const latest = store.get(run.id);
  return latest?.status === "active" && !latest.stop && !latest.restarting && latest.createdAt === run.createdAt
    && store.leadRun(run.leadAgentId, false)?.id === run.id && store.lead(run.leadAgentId)?.createdAt === lead.createdAt;
}

/** Closes the lead's active run so a new one can start; refuses while its members still work. */
async function closeActive(leadId: string, runs = store): Promise<{ error: string | null; closedId: string | null }> {
  const active = runs.leadRun(leadId, true);
  if (!active) return { error: null, closedId: null };
  const closed = await runs.mutate(active.id, (run) => canEndRun(run) ? endRun(run, { endReason: "replaced", now: now() }) : run);
  if (closed.stop) return { error: "The run is stopping or has been stopped.", closedId: null };
  if (closed.status === "active") {
    if (factoryStaffingInFlight(closed)) return { error: "Members are still starting. Wait for staffing to finish.", closedId: null };
    const working = workingMembers(closed).map((member) => member.title).join(", ");
    return { error: `Run ${closed.id} (${closed.mode} mode) is still working (${working}). End your turn until it finishes (the plugin tells you), or use ${LEAD_TOOLS.send} to adjust it.`, closedId: null };
  }
  return { error: null, closedId: closed.id };
}

/** Records on a run that ended as "replaced" which run replaced it. */
async function markSuperseded(oldId: string | null, newId: string, runs = store): Promise<void> {
  if (!oldId) return;
  // The new run exists already: a failure here must not fail the tool (a retry would start a second run).
  await runs.mutate(oldId, (run) => (run.supersededBy === newId ? run : { ...run, supersededBy: newId })).catch((error) => logFailure(`[conductor] run ${oldId}: could not record that ${newId} replaced it`, error));
}

async function activeFactoryVisit(deps: ApprovalKickoffDeps, repo: string, mark: Pick<FactoryLaunch, "itemId" | "blockId" | "visitAt">): Promise<{ item: WorkItem; visit: WorkItemVisit } | undefined> {
  const item = await deps.item(mark.itemId);
  if (!item || item.projectId !== repo || item.status === "ended" || item.status === "shipped" || item.flow?.takenOver) return undefined;
  const visit = currentVisit(item);
  if (visit?.stage !== mark.blockId || (mark.visitAt !== undefined && visit.at !== mark.visitAt)) return undefined;
  return { item, visit };
}

async function refuseKickoff(code: ApprovalErrorCode, factory?: FactoryLaunch): Promise<never> {
  await approvalKickoff?.approvals.recordRefusal(code);
  if (factory) {
    await approvalKickoff?.refreshGate?.(factory.itemId, code);
    if ("effectId" in factory && typeof factory.effectId === "string") {
      await approvalKickoff?.rejectContinuation?.(factory.itemId, factory.effectId, code);
    }
  }
  throw new ApprovalError(code);
}

async function selectedFactoryVisit(ctx: LeadContext, pending: PendingBrief, mark: StageBinding): Promise<ApprovalFactoryVisit> {
  const deps = approvalKickoff;
  if (!deps || !ctx.lead.projectId) return refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark);
  const current = await activeFactoryVisit(deps, ctx.lead.projectId, mark);
  const flow = current?.item.flow;
  if (!current || !flow || flow.visit !== mark.visit || flow.pendingEffect?.id !== mark.effectId || current.visit.workstream !== mark.workstream) {
    return refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark);
  }
  const { authority } = mark;
  if (!!pending.plan !== !!authority) return refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark);
  if (authority) {
    const gate = flow.gateOutcome;
    const plan = flow.planImport;
    if (!pending.plan || !mark.planGate || !mark.planVisit || gate?.visit !== mark.planVisit
      || plan?.repo !== ctx.lead.projectId || plan.canonicalPath !== pending.plan.path || plan.digest !== pending.plan.digest
      || plan.phase !== pending.plan.phase || !isDeepStrictEqual(plan.tasks, pending.tasks)
      || !isDeepStrictEqual(plan.labels, pending.plan.labels)
      || (authority.kind === "skip" ? gate.decision !== "skipped" : gate.decision !== "approved")
      || (authority.kind === "approved" && gate.approvalId !== authority.approvalId)) {
      if (authority.kind === "approved") await deps.refusePlanStart?.(mark.itemId, mark.effectId, mark.visit, "APPROVAL_SCOPE_MISMATCH");
      return refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark);
    }
    if (authority.kind === "retry" || authority.kind === "replacement") {
      const prior = store.get(authority.priorRunId) ?? await store.readArchived(authority.priorRunId);
      const priorLead = prior && store.lead(prior.leadAgentId);
      const admissible = authority.kind === "retry"
        ? authority.authorizationId === mark.effectId && prior && checksPass(prior).result === "pass"
        : authority.successorRunId === mark.successorRunId && authority.successorRunId !== authority.priorRunId;
      if (!admissible || !prior || !priorLead
        || prior.itemId !== mark.itemId || prior.projectId !== ctx.lead.projectId || prior.workstream !== mark.workstream
        || prior.block !== mark.blockId || !isDeepStrictEqual(prior.plan, pending.plan)
        || (await verifyStageBinding(store.dir, priorLead))?.planVisit !== mark.planVisit) {
        return refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark);
      }
      if (store.hasFactoryRetry(mark.itemId, authority.authorizationId)) return refuseKickoff("APPROVAL_USED");
    }
  }
  return { itemId: mark.itemId, blockId: mark.blockId, visitAt: current.visit.at };
}

function snapshotRoleStarts(team: Team): Pick<Run, "roleStart"> {
  const starts = team.roles.flatMap(({ name, start }) => start && start.kind !== "lead" ? [[key(name), start] as const] : []);
  return starts.length ? { roleStart: Object.fromEntries(starts) } : {};
}

function initialTeamRoles(run: Run, roles: readonly string[], lazy: boolean): string[] {
  const gate = openRole(run);
  const ready = new Set(unstaffedRoles(run, gate).map(key));
  return roles.filter((role) => ready.has(key(role)) || (gate(role) && (!lazy || !run.tasks.some((task) =>
    task.state !== "dropped" && task.role !== null && key(homeRole(run, task.role) ?? "") === key(role)))));
}

function releaseRoleStarts(run: Run, roles: readonly string[], actor: string): Run {
  let next = run;
  for (const role of roles) {
    const released = releaseRoles(next, [role], now());
    if (released !== next) next = addPost(released, { author: "lead", agentId: actor, kind: "note",
      text: `The lead started ${role}.`, to: [], files: [] }, now()).run;
  }
  return next;
}

function noteRoleVerdict(run: Run, task: BoardTask | undefined): Run {
  if (!task?.role || task.verdict === "pass") return run;
  const waiting = waitingOnRole(run, task.role).filter(({ result }) => result === "passed");
  if (!waiting.length) return run;
  const text = task.verdict === "fail"
    ? `${task.role} finished ${task.id} with a failing result; ${waiting.map(({ role }) => role).join(", ")} waits for Passed.`
    : `${task.role} finished ${task.id} without saying pass or fail.`;
  return run.posts.some((post) => post.author === "plugin" && post.text === text) ? run
    : addPost(run, { author: "plugin", agentId: "plugin", kind: "note", text, to: ["lead"], files: [] }, now()).run;
}

/** Older signed reservations did not save their initial roster. Recover it from the bound brief and cached team. */
function recoverInitialStaffing(run: Run, lead: LeadSession): Run {
  if (run.initialStaffing || !lead.brief) return run;
  const teamRoles = lead.team.roles;
  const roles = new Set<string>();
  for (const name of [...lead.brief.roles, ...run.tasks.flatMap(({ role }) => role ? [role] : [])]) {
    const home = homeRole(run, name);
    const role = teamRoles.find(({ name }) => home !== null && key(name) === key(home));
    if (role) roles.add(role.name);
  }
  const initialStaffing = initialTeamRoles(run, [...roles], sessionsOf(lead.team).lazyStart);
  return initialStaffing.length ? { ...run, initialStaffing } : run;
}

class KickoffNotStarted extends ApprovalError {}

export function kickoffDisposition(result: Run | ApprovalError): ApprovalErrorCode | "pending" | void {
  if (result instanceof KickoffNotStarted) return result.code;
  if (result instanceof ApprovalError) return "pending";
}

/** Adopt only the reserved durable run, otherwise recheck bytes before publishing its complete initial board. */
export async function materializeApprovalKickoff(runs: Store, intent: ApprovalKickoffIntent, deps: ApprovalKickoffDeps): Promise<Run | ApprovalError> {
  const { run, approvalId, factoryGrant, workspaceRoot, repo } = intent;
  const refuse = async (code: ApprovalErrorCode, absentRun = false): Promise<ApprovalError> => {
    await deps.approvals.recordRefusal(code);
    if (factoryGrant) await deps.refreshGate?.(factoryGrant.itemId, code);
    if (absentRun && binding) await deps.rejectContinuation?.(binding.itemId, binding.effectId, code);
    return absentRun ? new KickoffNotStarted(code) : new ApprovalError(code);
  };
  const lead = factoryGrant && runs.lead(run.leadAgentId);
  const binding = lead ? await verifyStageBinding(runs.dir, lead) : null;
  const originalScope = run.itemId === factoryGrant?.itemId && run.factoryVisit?.blockId === factoryGrant?.blockId
    && run.factoryVisit?.visitAt === factoryGrant?.visitAt;
  const signedScope = factoryGrant && binding?.authority?.kind === "approved" && binding.authority.approvalId === approvalId
    && binding.itemId === run.itemId && binding.itemId === factoryGrant.itemId && binding.planGate?.blockId === factoryGrant.blockId
    && binding.planGate.visitAt === factoryGrant.visitAt && run.factoryVisit?.blockId === binding.blockId
    && run.factoryVisit?.visitAt === binding.visitAt && lead?.factoryKickoff?.run.id === run.id;
  if (!run.plan || !run.brief || run.approvalId !== approvalId || (factoryGrant && !originalScope && !signedScope)) {
    return refuse("APPROVAL_SCOPE_MISMATCH");
  }
  let persisted: Run | undefined;
  try { persisted = await runs.readReservedRun(run.id); } catch { return refuse("APPROVAL_UNREADABLE"); }
  if (persisted) {
    if (persisted.approvalId !== approvalId || persisted.leadAgentId !== run.leadAgentId || persisted.workspaceId !== run.workspaceId
      || persisted.createdAt !== run.createdAt || (persisted.itemId ?? null) !== (run.itemId ?? null)
      || !isDeepStrictEqual(persisted.factoryVisit, run.factoryVisit) || !isDeepStrictEqual(persisted.plan, run.plan)
      || !isDeepStrictEqual(persisted.tasks, run.tasks) || !isDeepStrictEqual(persisted.brief, run.brief)) {
      return refuse("APPROVAL_SCOPE_MISMATCH");
    }
  } else {
    if (factoryGrant) {
      const active = await activeFactoryVisit(deps, repo, signedScope ? binding! : factoryGrant);
      if (!active || (signedScope && (active.item.flow?.visit !== binding!.visit || active.item.flow.gateOutcome?.visit !== binding!.planVisit))) {
        return refuse("APPROVAL_SCOPE_MISMATCH", true);
      }
    }
    let digest: string;
    try { digest = await readPlanDigest(workspaceRoot, run.plan.path); } catch { return refuse("APPROVAL_PLAN_UNREADABLE", true); }
    if (digest !== run.plan.digest) return refuse("APPROVAL_DIGEST_MISMATCH", true);
    const closing = await closeActive(run.leadAgentId, runs);
    if (closing.error) return refuse("APPROVAL_SCOPE_MISMATCH", true);
    persisted = await runs.create(signedScope && lead ? recoverInitialStaffing(run, lead) : run);
    await markSuperseded(closing.closedId, persisted.id, runs);
  }
  const pending = runs.pendingBrief(run.leadAgentId);
  const { userConfirmation: _confirmation, ...brief } = run.brief;
  if (!binding && pending && isDeepStrictEqual(pending.plan, run.plan) && isDeepStrictEqual(pending.brief, brief)) {
    await runs.updateIndex((index) => {
      const lead = index.leads[run.leadAgentId];
      if (lead?.brief === pending) index.leads[run.leadAgentId] = { ...lead, brief: null };
    });
  }
  return persisted;
}

/** Whether a lead's workspace is gone from both Orca and the disk. An unreadable or partial list proves nothing. */
async function workspaceRemoved(lead: LeadSession, workspaces: readonly WorkspaceRow[] | null): Promise<boolean> {
  const project = workspaces?.filter((row) => row.projectId && row.projectId === lead.projectId) ?? [];
  // A workspace on another host can be missing from the list, and its path never exists on this disk.
  if (!project.length || project.some((row) => row.hostId !== "local")) return false;
  if (workspaces!.some((row) => row.id === lead.workspaceId || row.path === lead.path)) return false;
  return stat(lead.path).then(() => false, (error: NodeJS.ErrnoException) => error.code === "ENOENT");
}

/** Members still recorded as working that may be given up: never in a run that is being stopped, replaced or staffed. */
function abandonable(run: Run | undefined): RunMember[] {
  if (!run || run.status !== "active" || run.stop || run.restarting || factoryStaffingInFlight(run)) return [];
  return workingMembers(run).filter((member) => !memberLimitPending(member));
}

/** End runs whose leads are gone, once their members stop working. Leave the members' terminals alone. */
export async function endOrphanedRuns(): Promise<void> {
  let workspaces: Promise<WorkspaceRow[] | null> | undefined;
  for (const run of store.activeRuns()) {
    const lead = store.lead(run.leadAgentId);
    if (lead && !lead.endedAt) continue;
    // Orca forgets the handles of a removed workspace, so reconcile never learns that these members stopped.
    if (lead && abandonable(run).length) {
      workspaces ??= orca().listWorkspaces().catch(() => null);
      if (await workspaceRemoved(lead, await workspaces)) {
        for (const { agentId } of abandonable(store.get(run.id))) {
          if (!(await orca().terminalStale(agentId))) continue;
          const member = abandonable(store.get(run.id)).find((entry) => entry.agentId === agentId);
          if (member) await finishIfCurrent(run.id, member, Date.now(), "failed", "(the member's terminal is gone with its workspace)");
        }
      }
    }
    const latest = store.get(run.id);
    if (!latest || !canEndRun(latest)) continue;
    await store.mutate(run.id, (current) => canEndRun(current) ? endRun(current, { endReason: "lead-gone", now: now() }) : current);
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Moving a run along

const staffing = new Set<string>();
function isStaffing(runId: string): boolean {
  const prefix = `${runId}:`;
  for (const lock of staffing) if (lock.startsWith(prefix)) return true;
  return false;
}

/** Roles with ready work and no member that the plugin can still staff: known roles, while the run has room. */
function staffableRoles(ctx: LeadContext, run: Run): string[] {
  if (run.members.filter((member) => !member.retired).length >= MAX_TEAM_SIZE) return [];
  return unstaffedRoles(run, openRole(run)).filter((role) => { const spec = tabSpec(ctx, run.tabs ?? {}, role); return spec !== null && spec.name !== HELPER; });
}

async function dispatchForRun(ctx: LeadContext, run: Run, spec: MemberSpec, prompt: string): Promise<Awaited<ReturnType<typeof dispatch>> | null> {
  if (run.itemId) {
    if (!await approvalKickoff?.admitStaffing?.(run) || store.get(run.id)?.status !== "active") return null;
  }
  if (spec.ui?.on && await uiReadiness(run)) return null;
  try {
    return await dispatch(ctx, run, spec, prompt);
  } catch (error) {
    await failInitialStaffing(run, spec.name, error instanceof Error ? error.message : String(error));
    throw error;
  }
}

function staffedInitialRole(run: Run, role: string): Run {
  if (!run.initialStaffing?.includes(role)) return run;
  const remaining = run.initialStaffing.filter((name) => name !== role);
  return { ...run, initialStaffing: remaining.length ? remaining : undefined };
}

async function failInitialStaffing(run: Run, role: string, reason: string): Promise<void> {
  if (!run.initialStaffing?.includes(role)) return;
  await store.mutate(run.id, (current) => {
    const next = staffedInitialRole(current, role);
    return next === current ? current : addPost(next, { author: "plugin", agentId: "plugin",
      kind: "note", text: `${role} could not start: ${reason}`, to: ["lead"], files: [] }, now()).run;
  });
}

const resumedStaffing = new Set<string>();

function wakeResumedStaffing(runId: string): Promise<void> | undefined {
  if (!resumedStaffing.has(runId) || isStaffing(runId)) return;
  resumedStaffing.delete(runId);
  return advance(runId).catch((error) => orca().orca.log(`Factory staffing after Resume (${runId}): ${String(error)}`));
}

export async function resumeFactoryStaffing(projectId: string): Promise<void> {
  const started: Promise<void>[] = [];
  for (const run of store.activeRuns()) {
    if (!run.itemId || run.projectId !== projectId) continue;
    resumedStaffing.add(run.id);
    const wake = wakeResumedStaffing(run.id);
    if (wake) started.push(wake);
  }
  await Promise.all(started);
}

async function checkLaterRole(run: Run, spec: MemberSpec, deps: MemberLimitsDeps, expected?: SwapRecord): Promise<MemberSpec | null> {
  const config = await deps.settings(run);
  const role = key(spec.name);
  const swap = run.swaps?.findLast(row => row.role && key(row.role) === role && row.outcome === "swapped");
  if (expected || swap?.decisionId && !swap.toAgentId) {
    if (!config.ok || !swap?.decisionId || swap.toAgentId || !swap.to || expected && swap !== expected
      || !sameRuntime(spec, { agent: swap.to.agent, model: swap.to.model ?? undefined, effort: swap.to.effort ?? undefined })
      || modelKey(spec) !== swap.from.selectedFallback || !run.roleRuntime?.[role]
      || store.get(run.id)?.swaps?.findLast(row => row.role && key(row.role) === role) !== swap) return null;
    const pick = resolveFallback({ from: swap.from, settings: config.settings, isLimited: deps.isLimited,
      roleFallback: roleFallbackOf(run, spec.name), tried: triedFallbacks(run, swap.fromAgentId) });
    return pick.ok && modelKey(pick.next) === swap.from.selectedFallback ? spec : null;
  }
  if (config.ok && !checkAgents(config.settings, { roles: [spec] }).length) return spec;
  const from = { agent: spec.agent, model: spec.model ?? null, effort: spec.effort ?? null };
  const fromKey = modelKey(from);
  const pick = config.ok ? await pickFallback(run, from, config.settings, deps, spec.fallback) : null;
  const to = pick?.ok ? pick.next : null;
  const reason = !config.ok ? `invalid_settings: ${config.message}` : pick && !pick.ok ? fallbackReasonSentence(pick.reasons) : "";
  const id = `${run.id}/agent-off/${key(spec.name)}/${fromKey}`;
  let admitted = false;
  await store.mutate(run.id, (current) => {
    if (current.stop || current.status !== "active" || current.roleRuntime?.[key(spec.name)] !== run.roleRuntime?.[key(spec.name)]
      || current.members.some((member) => servesRole(current, member.role, spec.name) && memberLimitPending(member))) return current;
    const existing = current.swaps?.find((swap) => swap.id === `${id}/exhausted`);
    const next = staffedInitialRole(current, spec.name);
    if (!to && existing?.outcome === "exhausted") return next;
    const at = now();
    const record: SwapRecord = { id: `${id}/${to ? "swapped" : "exhausted"}`, at, scope: "member", role: spec.name, cause: "agent-off", source: "agent-off",
      from, to, fromAgentId: "", toAgentId: null, resetsAt: null, strategy: deps.strategy ?? SWAP_STRATEGY,
      taskIds: current.tasks.filter((task) => task.state === "todo" && servesRole(current, spec.name, task.role)).map((task) => task.id),
      outcome: to ? "swapped" : "exhausted" };
    const swaps = [...current.swaps ?? [], record];
    if (!to) return limitPost({ ...next, swaps }, `${spec.name} cannot start on ${fromKey}. ${reason} Its tasks stay open.`, at);
    admitted = true;
    return { ...next, updatedAt: at, swaps, roleRuntime: { ...next.roleRuntime, [key(spec.name)]: to } };
  });
  return admitted && to ? { ...spec, agent: to.agent, model: to.model ?? undefined, effort: to.effort ?? undefined } : null;
}

/** Starts held initial roles and roles with ready work, up to MAX_TEAM_SIZE. */
async function staff(runId: string): Promise<void> {
  const run = store.get(runId);
  if (!run || run.stop || leadUnavailable(run) || run.mode !== "team" || run.status !== "active" || !run.brief) return;
  const readyRoles = unstaffedRoles(run, openRole(run));
  if (!readyRoles.length && !run.initialStaffing?.length) return;
  const roles = run.initialStaffing ? new Set([...run.initialStaffing, ...readyRoles]) : readyRoles;
  const ctx = await leadContext({ id: run.leadAgentId, workspaceId: run.workspaceId });
  for (const role of roles) {
    const current = store.get(runId);
    if (!current || current.stop || current.status !== "active" || leadUnavailable(current)) break;
    const gate = openRole(current);
    if (!gate(role) && !unstaffedRoles(current, gate).some((name) => key(name) === key(role))) continue;
    if (!current.initialStaffing?.includes(role) && current.members.filter((member) => !member.retired).length >= MAX_TEAM_SIZE) continue;
    let spec = tabSpec(ctx, current.tabs ?? {}, role, current);
    if (!spec) {
      // The task stays open; a removed initial role must not keep the whole run waiting.
      await failInitialStaffing(current, role, "Role is no longer configured.");
      continue;
    }
    const lock = `${runId}:${key(spec.name)}`;
    const roleName = spec.name;
    if (staffing.has(lock) || current.members.some((member) => key(member.role) === key(roleName)
      && (memberLimitPending(member) || !member.retired && member.state !== "failed"))) continue;
    const tasks = current.tasks.filter((task) => task.state === "todo" && servesRole(current, roleName, task.role));
    if (tasks.length && tasks.every((task) => taskNeedsLimitReassignment(current, task))) continue;
    if (current.members.some((member) => key(member.role) === key(roleName) && member.limit && member.retired)
      && !current.roleRuntime?.[key(roleName)] && !unstaffedRoles(current, gate).some((name) => key(name) === key(roleName))) continue;
    staffing.add(lock);
    let launchingFallback = false;
    try {
      if (memberLimits) spec = await checkLaterRole(current, spec, memberLimits);
      const ready = store.get(runId);
      if (!spec || !ready || !ready.brief || ready.stop || ready.status !== "active" || leadUnavailable(ready)) continue;
      if (ready.members.some((member) => key(member.role) === key(roleName) && memberLimitPending(member))) continue;
      const replacement = ready.roleRuntime?.[key(roleName)];
      const limited = replacement && memberLimits?.isLimited(spec.agent, spec.model);
      if (replacement && limited) {
        const text = `${roleName} cannot start: ${modelKey(replacement)} is still limited. Its tasks stay open and staffing will retry when the limit clears.`;
        await store.mutate(runId, (current) => current.stop || current.status !== "active"
          || current.roleRuntime?.[key(roleName)] !== replacement || current.posts.some((post) => post.author === "plugin" && post.text === text)
          ? current : limitPost(current, text, now()));
        continue;
      }
      const title = memberTitle(spec.name, store.members().filter((entry) => entry.leadTerminalId === ready.leadAgentId).map((entry) => entry.title));
      if (replacement && ready.pendingAgentEffects?.some((effect) => effect.name === `${title} launch`)) continue;
      launchingFallback = !!replacement;
      const swap = replacement && ready.swaps?.findLast((entry) => entry.outcome === "swapped" && entry.role && key(entry.role) === key(roleName));
      const priorSkills = swap && !swap.toAgentId && swap.fromAgentId ? memberOf(ready, swap.fromAgentId)?.skills : undefined;
      if (priorSkills) spec = { ...spec, skills: priorSkills.length ? { ...spec.skills, mode: spec.skills?.mode ?? "add", names: priorSkills } : undefined };
      const started = await dispatchForRun(ctx, ready, spec, P.teamKickoffPrompt(ready, ready.brief, rosterOf(ctx, ready, [spec]), spec, headerFor(spec)));
      launchingFallback = false;
      if (!started) continue;
      let linked: SwapRecord | undefined;
      const joined = await store.mutate(runId, (latest) => {
        // New work after the lead was told the run finished opens a new round, so the lead hears back again.
        const reopened = roundComplete(latest) && latest.notifiedRound >= latest.round ? { ...latest, round: latest.round + 1, rounds: Math.max(latest.rounds, latest.round + 1) } : latest;
        const at = now();
        const member = upsertMember(staffedInitialRole(reopened, roleName), { role: roleName, agentId: started.agentId, title: started.title,
          task: "", skills: started.skills, skillsMissing: started.skillsMissing }, at);
        const next = replacement && replacement === latest.roleRuntime?.[key(roleName)] ? linkSwapSuccessor(member, roleName, started.agentId, at) : member;
        if (next !== member) linked = next.swaps?.findLast((swap) => swap.toAgentId === started.agentId);
        const note = `${memberName({ title: started.title, role: roleName })} joined the run for its open tasks.`;
        return addPost(next, { author: "lead", agentId: run.leadAgentId, kind: "note",
          text: started.note ? `${note} ${started.note}` : note, to: [], files: [] }, at).run;
      });
      if (!started.continued) await attachWorker(ctx, joined, started, spec);
      if (linked) await emitSwap(joined, linked, spec.fallback && modelKey(spec.fallback) === modelKey(spec) ? "role" : "project");
    } catch (error) {
      logFailure(`[conductor] run ${runId}: could not staff ${role}`, error);
      if (launchingFallback) {
        const text = `${roleName}'s replacement could not start: ${String(error)}. Its tasks stay open.`;
        await store.mutate(runId, (current) => current.posts.some((post) => post.author === "plugin" && post.text === text) ? current : limitPost(current, text, now()));
      }
    } finally {
      staffing.delete(lock);
      void wakeResumedStaffing(runId);
    }
  }
}

type Action =
  | { kind: "dispatch"; run: Run; assignments: { taskId: string; agentId: string }[] }
  | { kind: "verdicts"; run: Run; owners: { agentId: string; taskIds: string[]; dispatchedAt: string }[] }
  | { kind: "plans"; taskIds: string[] }
  | { kind: "round"; run: Run }
  | { kind: "remind"; run: Run; owed: { agentId: string; round: boolean; taskIds: string[]; dispatchedAt: string }[] }
  | { kind: "tell"; mail: number; previousMail: number; attention: { agentId: string; told: string; previous: string }[] }
  | { kind: "notify"; round: number; previous: number };

/**
 * After a change: staff roles that have work, hand open tasks to idle members, tell the lead about plans waiting for it,
 * start the next team round, or tell an idle lead that its run needs it. Whether to act is decided inside the run's
 * serialized update, so two callers racing (a hook and the sweep's reconcile) never act twice.
 */
function advance(runId: string, depth = 0): Promise<void> {
  return asActor("plugin", () => moveAlong(runId, depth));
}

async function roleCheckLocation(run: Run): Promise<{ path: string; projectRoot?: string }> {
  const lead = store.lead(run.leadAgentId);
  const path = lead?.path ?? "";
  if (!isAbsolute(path)) return { path };
  const projectId = run.projectId ?? lead?.projectId;
  const project = await factoryRoot(orca(), projectId ? { projectId } : { workspacePath: path }).catch((error) => {
    orca().orca.log(`[conductor] run ${run.id}: could not resolve project root: ${String(error)}`);
    return undefined;
  });
  return project?.ok ? { path, projectRoot: project.root } : { path };
}

function limitPost(run: Run, text: string, at: string): Run {
  return addPost(run, { author: "plugin", agentId: "plugin", kind: "note", text, to: ["lead"], files: [] }, at).run;
}

function limitHandoff(run: Run, record: SwapRecord, reason = ""): string {
  const role = record.role ?? "member";
  const reset = record.resetsAt ? ` It resets at ${record.resetsAt}.` : "";
  const lead = store.sessionRoles(run.leadAgentId).some((entry) => key(entry.name) === key(role));
  const options = `Give the work to another role${lead ? ", move the role to another model" : ""}, or reopen it after the reset.`;
  const status = record.outcome === "asked" ? "The policy asks you to choose." : reason;
  const pending = record.outcome === "asked" || record.outcome === "exhausted" && run.members.some((member) => member.agentId === record.fromAgentId && !member.retired);
  const tasks = run.mode === "delegation"
    ? `${pending ? "Once the member stops, the packet will be marked failed" : "The packet failed"}; delegate it again.`
    : `${pending ? "Once the member stops, its tasks will be open for you." : "Its tasks are open for you."} ${options}`;
  return `${role} hit its usage limit on ${modelKey(record.from)}.${reset} ${[status, tasks].filter(Boolean).join(" ")}`;
}

async function emitLimitEvent<Action extends "member-swapped" | "limit-wait" | "limit-resumed">(
  run: Run, action: Action, text: string, data: LimitEventData[Action], at: string,
): Promise<void> {
  const projectId = run.projectId ?? store.lead(run.leadAgentId)?.projectId;
  if (!projectId) return;
  await memberLimits?.appendEvent({ kind: "conductor", action, actor: "conductor", projectId,
    itemId: run.itemId, runId: run.id, text, data }, at);
}

async function emitSwap(run: Run, record: SwapRecord, chain: "project" | "role" | null): Promise<void> {
  const { cause, source, fromAgentId, toAgentId, resetsAt, strategy } = record;
  const role = record.role ?? "member";
  const from = modelKey(record.from);
  const to = record.to ? modelKey(record.to) : null;
  await emitLimitEvent(run, "member-swapped", to ? `${role} switched from ${from} to ${to}` : `${role} stopped on ${from}; work returned to the lead`,
    { role, from, to, cause, source, resetsAt, taskIds: record.taskIds.join(","), fromAgentId, toAgentId, strategy, chain }, now());
}

async function swapSettings(run: Run, deps: MemberLimitsDeps): Promise<FactorySettings> {
  const config = await deps.settings(run);
  if (config.ok) return config.settings;
  orca().orca.log(`limits: invalid_settings for ${run.id}: ${config.message}`);
  return defaultFactorySettings();
}

function triedFallbacks(run: Run, agentId: string | undefined): string[] {
  const tried: string[] = [];
  let previous = agentId;
  while (previous) {
    const swap = run.swaps?.find((record) => record.toAgentId === previous);
    if (!swap) break;
    tried.push(modelKey(swap.from));
    previous = swap.fromAgentId;
  }
  return tried;
}

function roleFallbackOf(run: Run, roleName: string): MemberSpec["fallback"] {
  const role = store.lead(run.leadAgentId)?.team.roles.find(({ name }) => key(name) === key(roleName));
  const spec: MemberSpec | undefined = role && { ...role, formed: false };
  return spec?.fallback;
}

async function pickFallback(run: Run | undefined, from: ModelRef, settings: FactorySettings, deps: MemberLimitsDeps,
  roleFallback?: MemberSpec["fallback"], agentId?: string) {
  const input = { from, settings, isLimited: deps.isLimited, roleFallback, tried: run ? triedFallbacks(run, agentId) : undefined };
  let pick = resolveFallback(input);
  if (!from.effort || !deps.choices) return pick;
  const choices: Record<string, Awaited<ReturnType<NonNullable<MemberLimitsDeps["choices"]>>>> = {};
  while (pick.ok && !Object.hasOwn(choices, pick.next.agent)) {
    choices[pick.next.agent] = await deps.choices(pick.next.agent);
    pick = resolveFallback({ ...input, choices });
  }
  return pick;
}

const leadWait = (run: Run | undefined) => run?.limitWait?.find(({ agentId }) => agentId === run.leadAgentId);
const leadUnavailable = (run: Run | undefined) => !!run?.restarting || !!leadWait(run);

async function onLeadLimit(runId: string | null, hit: LimitHit, deps: MemberLimitsDeps) {
  const lead = store.lead(hit.sessionId);
  if (!lead || lead.endedAt) return;
  const run = runId ? store.get(runId) : store.leadRun(lead.terminalId, true);
  if ((runId && !run) || (run && (run.leadAgentId !== hit.sessionId || run.status !== "active" || run.stop || leadUnavailable(run)))) return;
  const from = { ...leadRuntime(lead), agent: hit.agent, model: hit.model };
  const id = `lead-limit:${hit.key}:${hit.since}`;
  if (!lead.factory && run?.swaps?.some((swap) => swap.id === id)) return;
  const at = now();
  const mark = lead.factory && await verifyStageBinding(store.dir, lead);
  if (lead.factory && (!mark || !deps.leadLimited)) return;
  if (!mark && !run) return;
  const settings = mark ? await (run ? deps.settings(run) : deps.leadSettings?.(lead)) : undefined;
  if (mark && !settings?.ok) {
    orca().orca.log(`limits: invalid_settings for ${mark.itemId}: ${settings?.message ?? "project settings unavailable"}`);
    return;
  }
  const policy = settings?.ok
    ? decideOnLimit(settings.settings.onLimit, hit.resetsAt, new Date(at), hit.key,
      run?.swaps?.filter((swap) => swap.scope === "lead" && swap.outcome === "waiting").map((swap) => modelKey(swap.from)) ?? [])
    : { kind: "ask" as const };
  const until = policy.kind === "wait" && run ? policy.until : null;
  const pick = settings?.ok && !until && policy.kind !== "ask" ? await pickFallback(run, from, settings.settings, deps) : null;
  const to = pick?.ok ? pick.next : null;
  if (run && !to) {
    let written = false;
    const next = await store.mutate(run.id, (current) => {
      if (current.status !== "active" || current.stop || leadUnavailable(current)) return current;
      // The shared model limit may retain its original `since` after this lead's wait has completed.
      const prior = current.swaps?.find((swap) => swap.id === id);
      const recordId = mark && prior?.outcome === "waiting" ? `${id}:after-wait` : id;
      if (current.swaps?.some((swap) => swap.id === recordId)) return current;
      const record: SwapRecord = { id: recordId, at, scope: "lead", role: null, cause: "limit", source: hit.source, from, to: null,
        fromAgentId: hit.sessionId, toAgentId: null, resetsAt: hit.resetsAt, taskIds: [], strategy: deps.strategy ?? SWAP_STRATEGY,
        outcome: until ? "waiting" : policy.kind === "ask" ? "asked" : "exhausted" };
      written = true;
      return { ...current, updatedAt: at, swaps: [...current.swaps ?? [], record],
        ...(until && { limitWait: [...current.limitWait ?? [], { agentId: hit.sessionId, modelKey: hit.key, until }] }) };
    });
    if (until && written) await emitLimitEvent(next, "limit-wait", `The lead waits for ${hit.key} to reset`,
      { role: "lead", modelKey: hit.key, until }, at);
  }
  if (!mark || until || !settings?.ok) return;
  const label = !to && (await deps.choices?.(from.agent))?.find((choice) => from.model === null ? choice.isDefault : choice.id === from.model)?.label;
  await deps.leadLimited!(mark.itemId, { type: "lead-limited", leadId: hit.sessionId, runId: run?.id ?? null,
    visit: mark.visit, effectId: mark.effectId, successorRunId: mark.successorRunId, from, to, at,
    hold: effectiveFallback("stuck", settings.settings) === "hold",
    reason: limitReason(hit, label || undefined, policy.kind === "ask") });
}

/** Persist the first decision before any normal turn settlement can release this member's claims. */
export async function onMemberLimit(runId: string | null, hit: LimitHit): Promise<void> {
  const deps = memberLimits;
  if (!deps) return;
  if (await store.stuckDecision?.(runId, hit, deps, {
    roleFallbackOf, triedFallbacks, sessionId: isChatHandle(hit.sessionId) ? orca().agents.get(hit.sessionId)?.sessionId : undefined,
  })) return;
  if (hit.role === "lead") return onLeadLimit(runId, hit, deps);
  if (!runId) return;
  const run = store.get(runId);
  const member = run && memberOf(run, hit.sessionId);
  if (!run || run.stop || run.restarting || run.status !== "active" || !member || member.retired || member.limit || run.leadAgentId === hit.sessionId) return;
  const config = await swapSettings(run, deps);
  const from = { agent: hit.agent, model: hit.model, effort: store.member(hit.sessionId)?.effort ?? null };
  const strategy = deps.strategy ?? SWAP_STRATEGY;
  const at = now();
  let wrote = false;
  const next = await store.mutate(runId, (current) => {
    const existing = memberOf(current, hit.sessionId);
    if (current.stop || current.restarting || current.status !== "active" || !existing || existing.retired || existing.limit) return current;
    const activeWait = current.limitWait?.find((entry) => entry.modelKey === hit.key && entry.until > at);
    const waited = current.swaps?.filter((swap) => swap.outcome === "waiting").map((swap) => modelKey(swap.from)) ?? [];
    const decision = decideOnLimit(config.onLimit, hit.resetsAt, new Date(at), hit.key, waited);
    const mayWait = config.onLimit.policy === "wait-or-switch" && canResumeMember(current, hit.sessionId);
    const until = mayWait ? activeWait?.until ?? (decision.kind === "wait" ? decision.until : null) : null;
    const pick = !until && decision.kind !== "ask" && current.mode === "team"
      ? resolveFallback({ from, settings: config, isLimited: deps.isLimited,
        roleFallback: roleFallbackOf(current, existing.role), tried: triedFallbacks(current, existing.agentId) }) : null;
    const outcome = decision.kind === "ask" ? "asked" : pick && !pick.ok ? "exhausted" : "stopping";
    const sessionId = isChatHandle(existing.agentId) ? orca().agents.get(existing.agentId)?.sessionId ?? undefined : undefined;
    const marked = markMemberLimit(current, { agentId: hit.sessionId, modelKey: hit.key, from,
      source: hit.source, resetsAt: hit.resetsAt, strategy, sessionId },
    until ? { outcome: "waiting", until } : { outcome }, at);
    if (marked === current) return current;
    wrote = true;
    if (until || outcome === "stopping") return marked;
    const record = marked.swaps!.at(-1)!;
    return limitPost(marked, limitHandoff(marked, record, pick && !pick.ok ? fallbackReasonSentence(pick.reasons) : ""), at);
  });
  if (!wrote) return;
  const wait = next.limitWait?.find((entry) => entry.agentId === hit.sessionId);
  if (wait) await emitLimitEvent(next, "limit-wait", `${member.role} waits for ${hit.key} to reset`,
    { role: member.role, modelKey: hit.key, until: wait.until }, at);
}

/** An empty host listing never proves a chat was closed. Idle is sufficient to swap, but not to abandon a wait. */
async function chatLimitState(run: Run, member: RunMember, workspaceId: string | null, onTick: boolean): Promise<"idle" | "gone" | null> {
  const id = member.agentId;
  const missKey = `${run.id}/${id}`;
  const cached = orca().agents.get(id);
  const idle = cached?.state === "done" || cached?.state === "waiting";
  const fresh = cached && Date.now() - cached.at < 15_000;
  if (fresh || (idle && member.limit?.outcome !== "waiting")) {
    chatMisses.delete(missKey);
    return idle ? "idle" : null;
  }
  const sessionId = member.limit?.sessionId;
  if (!onTick || !sessionId || !workspaceId) return null;
  const rows = await orca().listAgents(workspaceId);
  const row = rows.find((entry) => entry.sessionId === sessionId);
  if (row || !rows.length) {
    chatMisses.delete(missKey);
    return row?.state === "done" || row?.state === "waiting" ? "idle" : null;
  }
  const misses = (chatMisses.get(missKey) ?? 0) + 1;
  chatMisses.set(missKey, misses);
  return misses >= 2 ? "gone" : null;
}

async function stoppedForLimit(run: Run, member: RunMember, onTick: boolean, deps: MemberLimitsDeps): Promise<boolean> {
  if (member.closedAt) return true;
  const workspaceId = run.workspaceId ?? store.lead(run.leadAgentId)?.workspaceId ?? null;
  const id = member.agentId;
  if (isChatHandle(id)) {
    const state = await chatLimitState(run, member, workspaceId, onTick);
    // Chat idleness itself proves the fence. Optional cleanup neither proves it nor delays the swap.
    if (state === "idle" && deps.shutdown && member.limit?.outcome === "stopping") {
      void orca().closeTerminal(id).catch((error) => orca().orca.log(`limits: could not close idle chat ${id}: ${String(error)}`));
    }
    return state !== null;
  }
  if (!(await agentAlive(id, workspaceId))) return true;
  if (!deps.shutdown && !await isIdleAgent(id, workspaceId)) return false;
  const result = await closeMemberTab(run.id, id, false, deps.shutdown ? "shutdown" : "limit-idle");
  return result.closed;
}

async function recoverMemberLimit(runId: string, agentId: string, onTick: boolean, ended = false): Promise<boolean> {
  const deps = memberLimits;
  const run = store.get(runId);
  const member = run && memberOf(run, agentId);
  const limit = member?.limit;
  if (!deps || !run || run.status !== "active" || run.stop || !member || !limit) return false;
  const lock = `${runId}/${agentId}`;
  if (limitRecovery.has(lock)) return false;
  limitRecovery.add(lock);
  const valid = () => {
    const current = store.get(runId);
    return current?.status === "active" && !current.stop && memberOf(current, agentId)?.limit === limit ? current : undefined;
  };
  try {
    if (limit.outcome === "waiting") {
      const wait = run.limitWait?.find((entry) => entry.agentId === agentId);
      const at = now();
      if (!onTick || run.restarting || !wait || wait.until > at) return false;
      const shouldSend = canResumeMember(run, agentId);
      const eligible = () => {
        const current = valid();
        return !!current && !current.restarting && canResumeMember(current, agentId);
      };
      let gone = !!member.closedAt;
      if (shouldSend && !gone) {
        const workspaceId = run.workspaceId ?? store.lead(run.leadAgentId)?.workspaceId ?? null;
        const chat = isChatHandle(agentId);
        // An idle proof is required before either delivery route; count at most one chat miss per tick.
        const chatState = chat ? await chatLimitState(run, member, workspaceId, onTick) : null;
        const sent = (!chat || chatState === "idle") && await sendMember(agentId,
          `${PLUGIN_MESSAGE_PREFIX} The usage limit on ${wait.modelKey} has reset. Continue your open work.`, eligible, chat ? "idle-chat" : "terminal");
        if (!sent && eligible()) {
          gone = chat ? chatState === "gone" : !await agentAlive(agentId, workspaceId);
          if (!gone) {
            if (!chat || limit.sessionId || limit.stopTold || Date.now() - Date.parse(wait.until) < 10 * 60_000) return false;
            let posted = false;
            await store.mutate(runId, (current) => {
              if (current.stop || memberOf(current, agentId)?.limit !== limit || !canResumeMember(current, agentId)) return current;
              posted = true;
              return limitPost(updateMember(current, agentId, { limit: { ...limit, stopTold: true } }, at),
                `${member.title} could not be resumed after the limit on ${wait.modelKey}. Its session id is missing, so the plugin cannot confirm it stopped. Its tasks remain claimed.`, at);
            });
            return posted;
          }
        }
      }
      chatMisses.delete(lock);
      let resumed = false;
      let failed = false;
      const next = await store.mutate(runId, (current) => {
        if (current.stop || memberOf(current, agentId)?.limit !== limit) return current;
        const cleared = resumeLimitedMember(current, agentId, at);
        if (!canResumeMember(current, agentId)) return cleared;
        if (gone) {
          failed = true;
          const text = `${member.title} stopped before it could resume after the limit on ${wait.modelKey}.`;
          const settled = finishMember(cleared, agentId, "failed", text, at);
          return limitPost(closeMember(retireMember(settled, agentId, at), agentId, at), text, at);
        }
        resumed = true;
        return cleared;
      });
      if (resumed) await emitLimitEvent(next, "limit-resumed", `${member.role} resumed on ${wait.modelKey}`,
        { role: member.role, modelKey: wait.modelKey }, at);
      return failed;
    }
    if (limit.outcome === "asked" || limit.outcome === "exhausted") {
      const workspaceId = run.workspaceId ?? store.lead(run.leadAgentId)?.workspaceId ?? null;
      const settled = ended || member.closedAt || (isChatHandle(agentId)
        ? await stoppedForLimit(run, member, onTick, deps)
        : await isIdleAgent(agentId, workspaceId) || !await agentAlive(agentId, workspaceId));
      if (member.retired || !settled) return false;
      let ready = false;
      await store.mutate(runId, (current) => {
        if (current.stop || memberOf(current, agentId)?.limit !== limit) return current;
        const next = staffedInitialRole(finishMember(current, agentId, "failed", null, now()), member.role);
        ready = next !== current;
        return next;
      });
      return ready;
    }
    if (limit.outcome !== "stopping") return false;
    const record = run.swaps?.find((entry) => entry.fromAgentId === agentId && entry.outcome === "stopping");
    if (!record) return false;
    const pick = !run.restarting && run.mode === "team" && record.strategy === "replace"
      ? await pickFallback(run, record.from, await swapSettings(run, deps), deps, roleFallbackOf(run, member.role), agentId) : null;
    if (!valid()) return false;
    if (!await stoppedForLimit(run, member, onTick, deps)) {
      if (limit.stopTold || Date.now() - Date.parse(limit.at) < 10 * 60_000) return false;
      let posted = false;
      await store.mutate(runId, (current) => {
        if (memberOf(current, agentId)?.limit !== limit) return current;
        const at = now();
        const why = isChatHandle(agentId) && !limit.sessionId ? "its session id is missing, so the plugin cannot confirm it stopped" : "the plugin could not confirm it stopped";
        posted = true;
        return limitPost(updateMember(current, agentId, { limit: { ...limit, stopTold: true } }, at),
          `${member.title} is still stopping: ${why}. Its tasks remain claimed.`, at);
      });
      return posted;
    }
    chatMisses.delete(lock);
    let completed = false;
    const next = await store.mutate(runId, (current) => {
      if (current.stop || memberOf(current, agentId)?.limit !== limit) return current;
      const at = now();
      const completion = !pick || current.restarting ? { outcome: "lead-reassign" as const }
        : pick.ok ? { outcome: "swapped" as const, to: pick.next } : { outcome: "exhausted" as const };
      const swapped = swapMember(current, agentId, completion, at);
      completed = swapped !== current;
      if (!completed || completion.outcome === "swapped") return swapped;
      const reason = pick && !pick.ok ? fallbackReasonSentence(pick.reasons) : "";
      return limitPost(staffedInitialRole(swapped, member.role), limitHandoff(swapped, { ...record, outcome: completion.outcome }, reason), at);
    });
    if (completed && !pick) await emitSwap(next, record, null);
    return completed;
  } finally {
    limitRecovery.delete(lock);
  }
}

async function scopedChatState(id: string, key: string, workspaceId: string | null, savedSessionId?: string | null,
  inferredSessionId?: string): Promise<AgentState | "gone" | null> {
  const adapter = orca();
  const known = adapter.agents.get(id);
  if (known && Date.now() - known.at < 15_000) {
    scopedChatMisses.delete(key);
    return known.state;
  }
  const { api, host } = adapter.orca;
  const sessionId = savedSessionId ?? known?.sessionId;
  const lookup = sessionId ?? inferredSessionId;
  if (!workspaceId || !lookup || !(api.major > 1 || api.minor >= 10)) return null;
  try {
    const { agents } = await host.call<{ agents: AgentRow[] }>("agents.list", { workspaceId });
    const row = agents.find((agent) => agent.sessionId === lookup);
    if (row) {
      scopedChatMisses.delete(key);
      return row.state;
    }
    // A handle suffix can match a present row, but its absence is not evidence that the actual session is gone.
    if (!sessionId) return null;
    const misses = (scopedChatMisses.get(key) ?? 0) + 1;
    scopedChatMisses.set(key, misses);
    return misses >= 2 ? "gone" : null;
  } catch (error) {
    scopedChatMisses.delete(key);
    adapter.orca.log(`limits: could not read agents in the workspace: ${String(error)}`);
    return null;
  }
}

async function leadLimitState(lead: LeadSession): Promise<"idle" | "gone" | null> {
  const id = lead.terminalId;
  const adapter = orca();
  if (!isChatHandle(id)) {
    if (!await adapter.terminalAlive(id)) return "gone";
    return await isIdleAgent(id, lead.workspaceId) && (adapter.stateOf(id) ?? await adapter.probeState(id)) === "done" ? "idle" : null;
  }
  const state = await scopedChatState(id, `${id}/${lead.createdAt}`, lead.workspaceId, lead.agentSessionId);
  return state === "done" ? "idle" : state === "gone" ? state : null;
}

export async function replacementBusy(intent: ReplacementIntent): Promise<string | null> {
  const run = intent.predecessorRunId ? store.get(intent.predecessorRunId) : undefined;
  if (intent.predecessorRunId && !run) return `The predecessor team (${intent.predecessorRunId})`;
  if (run) {
    const adapter = orca();
    // Closure ends Conductor's bookkeeping, not the agents' turns.
    const closed = run.status === "closed";
    for (const member of run.members) {
      if (member.limit?.outcome === "stopping" && (!closed || limitRecovery.has(`${run.id}/${member.agentId}`))) return member.title;
      if (member.closedAt) continue;
      const id = member.agentId;
      const assigned = member.state === "working" || member.state === "attention";
      if (isChatHandle(id)) {
        const handleSession = chatSessionId(id);
        const sessionId = adapter.agents.get(id)?.sessionId ?? store.member(id)?.agentSessionId ?? member.limit?.sessionId;
        const live = await scopedChatState(id, `${run.id}/${id}`, run.workspaceId, sessionId,
          /^[^\s:]+$/.test(handleSession) ? handleSession : undefined);
        if (live !== "gone" && (closed ? live !== "done" : live === null || assigned || live === "working" || live === "blocked")) return member.title;
      } else {
        if (!await adapter.terminalAlive(id)) continue;
        if (!closed && assigned) return member.title;
        const live = adapter.stateOf(id)
          ?? (run.workspaceId ? (await adapter.listAgents(run.workspaceId)).find((row) => row.terminalId === id)?.state : null)
          ?? await adapter.probeState(id);
        if (live !== "done" && live !== "waiting") return member.title;
      }
    }
    if (isStaffing(run.id)) return "A teammate still starting";
  }
  const lead = store.lead(intent.predecessorLeadId);
  if (!lead || !await leadLimitState(lead)) return `The lead (${lead ? modelKey(leadRuntime(lead)) : intent.predecessorLeadId})`;
  return null;
}

export async function closeReplacedLead(id: string): Promise<void> {
  const lead = store.lead(id);
  if (!lead?.closePending || closingLeads.has(id)) return;
  closingLeads.add(id);
  try {
    if (isChatHandle(id) || await orca().terminalAlive(id)) await orca().closeTerminal(id);
    await store.patchLead(id, { closePending: undefined });
  } catch (error) {
    orca().orca.log(`limits: could not close replaced lead ${id}: ${String(error)}`);
    if (isChatHandle(id)) await store.patchLead(id, { closePending: undefined });
  } finally {
    closingLeads.delete(id);
  }
}

async function resumeLeadLimit(run: Run): Promise<boolean> {
  const wait = leadWait(run);
  const at = now();
  const lead = store.lead(run.leadAgentId);
  if (!wait || wait.until > at || run.restarting || run.stop || !lead) return false;
  const state = lead.endedAt ? "gone" : await leadLimitState(lead);
  const valid = (current: Run | undefined) => current?.status === "active" && !current.stop && !current.restarting && leadWait(current) === wait;
  if (!state || !valid(store.get(run.id))) return false;
  const sent = state === "idle" && await orca().send(lead.terminalId, `${PLUGIN_MESSAGE_PREFIX} The usage limit on ${wait.modelKey} has reset. Continue your open work.`);
  if (state === "idle" && !sent) return false;
  const next = await store.mutate(run.id, (current) => valid(current) ? { ...current, updatedAt: at,
    limitWait: current.limitWait!.filter((entry) => entry !== wait) } : current);
  if (sent) await emitLimitEvent(next, "limit-resumed", `The lead resumed on ${wait.modelKey}`,
    { role: "lead", modelKey: wait.modelKey }, at);
  return sent;
}

export async function reconcileMemberLimits(): Promise<void> {
  if (!memberLimits) return;
  for (const lead of store.leads()) if (lead.closePending) await closeReplacedLead(lead.terminalId);
  for (const run of store.activeRuns()) {
    let changed = await resumeLeadLimit(run);
    for (const member of run.members) {
      // A parked run must not resume a wait, but a finished turn still needs to release its work.
      if (!memberLimitPending(member) || (run.restarting && member.limit?.outcome === "waiting")) continue;
      try {
        changed = await recoverMemberLimit(run.id, member.agentId, true) || changed;
      } catch (error) {
        orca().orca.log(`limits: recovery ${run.id}/${member.agentId}: ${String(error)}`);
      }
    }
    if (!changed && run.swaps?.length) {
      const ready = unstaffedRoles(run, openRole(run));
      changed = ready.some((role) => run.roleRuntime?.[key(role)] || run.swaps?.some((swap) => swap.role && key(swap.role) === key(role)
        && swap.cause === "agent-off" && swap.outcome === "exhausted"));
    }
    if (changed) {
      await advance(run.id);
    }
  }
}

const closingMembers = new Set<string>();

async function closeMemberTab(runId: string, agentId: string, automatic: boolean,
  gate?: "shutdown" | "limit-idle"): Promise<{ closed: boolean; stopped: boolean }> {
  let stopped = false;
  const unchanged = () => ({ closed: false, stopped });
  if (closingMembers.has(agentId)) return unchanged();
  const canClose = () => {
    const run = store.get(runId);
    if (!run || run.stop) return;
    const member = memberOf(run, agentId);
    if (!member || member.closedAt) return;
    if (gate) return member.limit?.outcome === "stopping" ? run : undefined;
    return member.state !== "working" && member.state !== "attention" && !memberLimitPending(member)
      && (!automatic || closableMembers(run).some((entry) => entry.agentId === agentId)) ? run : undefined;
  };
  closingMembers.add(agentId);
  try {
    let run = canClose();
    if (!run) return unchanged();
    const workspaceId = store.lead(run.leadAgentId)?.workspaceId ?? null;
    const session = store.member(agentId);
    if (automatic && session?.surface === "chat") return unchanged();
    if ((gate !== "shutdown" && !(await isIdleAgent(agentId, workspaceId))) || !canClose()) return unchanged();
    if (orchestra?.holds(session)) {
      const result = await orchestra.stop(session.dispatchId);
      if (!result.ok) throw new Error(result.error ?? result.state);
      stopped = true;
    }
    run = canClose();
    if (!run || (gate !== "shutdown" && !(await isIdleAgent(agentId, workspaceId))) || !canClose()) return unchanged();
    await orca().closeTerminal(agentId);
    await store.mutate(runId, (current) => {
      const next = closeMember(current, agentId, now());
      if (next === current || !automatic) return next;
      const member = memberOf(current, agentId)!;
      return addPost(next, { author: "lead", agentId: current.leadAgentId, kind: "note",
        text: `Closed ${member.title}'s tab after its work was accepted.`, to: [], files: [] }, now()).run;
    });
    return { closed: true, stopped };
  } catch (error) {
    orca().orca.log(`[conductor] run ${runId}: could not close member ${agentId}: ${String(error)}`);
    return unchanged();
  } finally { closingMembers.delete(agentId); }
}

function logFailure(message: string, error: unknown): void {
  orca().orca.log(`${message}: ${error instanceof Error ? error.message : String(error)}`);
}

async function moveAlong(runId: string, depth: number): Promise<void> {
  if (depth > 6) return;
  const runAtStart = store.get(runId);
  if (!runAtStart || runAtStart.stop || leadUnavailable(runAtStart) || runAtStart.status !== "active") return;
  await staff(runId).catch((error) => logFailure(`[conductor] staffing ${runId} failed`, error));
  const tester = runAtStart.members.find(member => !member.retired && store.member(member.agentId)?.uiLaunch);
  if (tester && runAtStart.mode === "team") {
    await uiReadiness(runAtStart, tester.agentId).catch(error => orca().orca.log(`UI dispatch blocked for ${runId}: ${String(error)}`));
  }
  const location = runAtStart.roleStart ? await roleCheckLocation(runAtStart) : undefined;
  if (roleChecks && location && Object.values(runAtStart.roleStart ?? {}).some((start) => start.kind === "condition" && start.check === "command")) {
    for (const role of Object.keys(runAtStart.roleStart ?? {})) await roleChecks.evaluate(runAtStart, role, location);
  }
  const settings = !roleChecks && location?.projectRoot ? await readFactorySettings(location.projectRoot) : undefined;
  const fallback = roleChecks && location ? await roleChecks.fallback(location.projectRoot)
    : settings?.ok && settings.settings.decisions.rolestart?.fallback === "hold" ? "hold" : "team-lead";
  let action: Action | null = null;
  try {
    await store.mutate(runId, (current) => {
    if (leadUnavailable(current) || current.members.some((member) => closingMembers.has(member.agentId))) return current;
    const step = nextStep(current, { fallback, commandNotices: !!roleChecks, mayDispatch: member => mayDispatchUi(current, member) });
    if (step.kind === "dispatch") {
      const next = bindUiAssignments(current, assignTasks(current, step.assignments, now()));
      action = { kind: "dispatch", run: next, assignments: step.assignments };
      return next;
    }
    if (step.kind === "verdicts") {
      // The owners wait idle for the lead's verdict: they go back to work with it now.
      let next = markVerdictsDelivered(current, step.taskIds, true, now());
      const owners = new Map<string, string[]>();
      for (const id of step.taskIds) {
        const owner = taskOf(current, id)!.owner!;
        owners.set(owner, [...(owners.get(owner) ?? []), id]);
      }
      const stamp = now();
      for (const owner of owners.keys()) next = updateMember(next, owner, { state: "working", collected: false, dispatchedAt: stamp }, stamp);
      action = { kind: "verdicts", run: next, owners: [...owners].map(([agentId, taskIds]) => ({ agentId, taskIds, dispatchedAt: stamp })) };
      return next;
    }
    if (step.kind === "plans") {
      action = { kind: "plans", taskIds: step.taskIds };
      return markPlansNotified(current, step.taskIds, true, now());
    }
    if (step.kind === "remind") {
      // Idle members that still owe work go back to it: the round's prompt that missed them, or a reminder of their task.
      const stamp = now();
      let next = current;
      const owed: { agentId: string; round: boolean; taskIds: string[]; dispatchedAt: string }[] = [];
      for (const agentId of step.agentIds) {
        const member = memberOf(current, agentId)!;
        const round = member.roundOwed === current.round;
        owed.push({ agentId, round, taskIds: heldTasks(current, agentId).map((task) => task.id), dispatchedAt: stamp });
        next = updateMember(next, agentId, { state: "working", collected: false, dispatchedAt: stamp, roundOwed: 0, reminders: round ? member.reminders : member.reminders + 1 }, stamp);
      }
      action = { kind: "remind", run: next, owed };
      return next;
    }
    if (step.kind === "next-round") {
      const started = startRound(current, now());
      action = { kind: "round", run: started };
      return started;
    }
    if (step.kind === "tell-lead") {
      // Marked as told before sending, so two callers never send it twice; given back below when it isn't sent.
      const attention = step.attention.map((agentId) => {
        const member = memberOf(current, agentId)!;
        return { agentId, told: member.dispatchedAt, previous: member.attentionTold };
      });
      action = { kind: "tell", mail: step.mail, previousMail: current.leadMailNotified, attention };
      let next: Run = step.mail ? { ...current, leadMailNotified: Math.max(current.leadMailNotified, step.mail) } : current;
      for (const entry of attention) next = updateMember(next, entry.agentId, { attentionTold: entry.told }, now());
      return next;
    }
    if (step.kind === "notify-lead") {
      action = { kind: "notify", round: current.round, previous: current.notifiedRound };
      return { ...current, notifiedRound: current.round };
    }
    return current;
    });
  } catch (error) {
    logFailure(`[conductor] advancing ${runId} failed`, error);
    return;
  }
  const taken = action as Action | null;
  const stillWorking = () => {
    const current = store.get(runId);
    return current?.status === "active" && !current.stop && !leadUnavailable(current);
  };
  if (taken?.kind !== "dispatch") {
    const current = store.get(runId);
    if (current) for (const member of closableMembers(current)) await closeMemberTab(runId, member.agentId, true);
  }
  if (!taken) return;
  if (taken.kind === "dispatch") {
    const ctx = await leadContext({ id: taken.run.leadAgentId, workspaceId: taken.run.workspaceId }).catch(() => null);
    for (const { taskId, agentId } of taken.assignments) {
      const member = memberOf(taken.run, agentId);
      const task = taskOf(taken.run, taskId);
      // assignTasks skips an assignment that went stale between planning and applying it.
      if (!member || !task || task.owner !== agentId || task.state !== "doing") continue;
      const spec = ctx ? roleSpec(ctx, member.role, taken.run) : null;
      const sameAssignment = (current: Run) => taskOf(current, task.id) === task
        && memberOf(current, agentId)?.dispatchedAt === member.dispatchedAt;
      const valid = () => {
        const current = store.get(runId);
        const currentMember = current && memberOf(current, agentId);
        return !!current && !current.stop && !leadUnavailable(current) && current.status === "active" && sameAssignment(current)
          && currentMember?.state === "working" && !currentMember.retired && !memberLimitPending(currentMember)
          && mayDispatchUi(current, currentMember)
          && waitingOn(current, task).length === 0 && openRole(current)(task.role ?? member.role);
      };
      let sent = false;
      try {
        const header = spec?.ui?.on ? P.currentCapabilityAdvice(await withUiCapabilities(taken.run, spec)) : spec ? headerFor(spec) : "";
        sent = await sendWhenIdle(agentId, P.assignmentPrompt(taken.run, task, header), 8, valid);
      } catch (error) {
        orca().orca.log(`[conductor] could not assign ${task.id}: ${String(error)}`);
      }
      if (sent) continue;
      const stale = !valid();
      await store.mutate(runId, (current) => {
        if (!sameAssignment(current) || memberLimitPending(memberOf(current, agentId))) return current;
        const released = releaseTask(current, agentId, task.id, now()).run;
        return stale ? updateMember(released, agentId, { state: "done" }, now()) : released;
      });
      if (!stale) await notReached(runId, agentId, member.dispatchedAt, { round: false, reminded: false });
    }
    await advance(runId, depth + 1);
    return;
  }
  if (taken.kind === "verdicts") {
    for (const owner of taken.owners) {
      const tasks = owner.taskIds.map((id) => taskOf(taken.run, id)).filter((task): task is BoardTask => !!task);
      const sent = await sendWhenIdle(owner.agentId, P.planReviewedPrompt(taken.run, tasks), 8, stillWorking).catch(() => false);
      if (sent) {
        await store.log(runId, tasks.map((task) => ({ component: "plans", action: "verdict", direction: "out", from: "plugin", to: [owner.agentId], subject: task.id, note: task.plan?.status ?? "" })));
        continue;
      }
      // Not delivered: keep the verdicts for the owner's next tool result, or for when its turn ends.
      await store.mutate(runId, (current) => markVerdictsDelivered(current, owner.taskIds, false, now()));
      await notReached(runId, owner.agentId, owner.dispatchedAt, { round: false, reminded: false });
    }
    await advance(runId, depth + 1);
    return;
  }
  if (taken.kind === "plans") {
    const run = store.get(runId)!;
    const plans = taken.taskIds.map((id) => taskOf(run, id)).filter((task): task is BoardTask => !!task);
    const sent = await sendWhenIdle(run.leadAgentId, plans.map((task) => P.planWaitingPrompt(run, task)).join("\n\n---\n\n"), 4).catch(() => false);
    // Not sent (the lead is busy): agent-team wait shows them, and the lead's turn end or the sweep tries again.
    if (!sent) await store.mutate(runId, (current) => markPlansNotified(current, taken.taskIds, false, now()));
    else {
      const seen = new Set<string>();
      await store.log(runId, plans.flatMap((task) => (seen.has(task.id) ? [] : [{ component: "plans" as const, action: "notify" as const, direction: "out" as const, from: "plugin" as const, to: ["lead"], subject: (seen.add(task.id), task.id), note: excerpt(task.plan?.text, 140) }])));
    }
    return;
  }
  if (taken.kind === "tell") {
    const run = store.get(runId)!;
    const mail = leadInbox(run).filter((post) => post.seq > Math.max(taken.previousMail, run.leadInboxSeq) && post.seq <= taken.mail);
    const attention = taken.attention.map((entry) => memberOf(run, entry.agentId)).filter((member): member is RunMember => !!member);
    const sent = mail.length || attention.length ? await sendWhenIdle(run.leadAgentId, P.leadAttentionPrompt(run, mail, attention), 4).catch(() => false) : true;
    if (sent) {
      await store.mutate(runId, (current) => (mail.length ? markInbox(current, "lead", mail.at(-1)!.seq, now()) : current));
      if (mail.length || attention.length) await store.log(runId, [{ component: run.mode === "team" ? "board" : "reports", action: "notify", direction: "out", from: "plugin", to: ["lead"], subject: mail.length ? `#${mail.at(-1)!.seq}` : "attention", note: excerpt([...mail.map((post) => post.text), ...attention.map((member) => `${member.title}: needs the user`)].join(" · "), 140) }]);
    } else {
      // The lead is busy: give the notice back, so its turn end or the sweep sends it (mail also rides its command output).
      await store.mutate(runId, (current) => {
        let back: Run = current.leadMailNotified === taken.mail ? { ...current, leadMailNotified: taken.previousMail } : current;
        for (const entry of taken.attention) if (memberOf(back, entry.agentId)?.attentionTold === entry.told) back = updateMember(back, entry.agentId, { attentionTold: entry.previous }, now());
        return back;
      });
    }
    return;
  }
  if (taken.kind === "round") {
    for (const member of taken.run.members.filter((entry) => entry.state === "working")) {
      const sent = await sendWhenIdle(member.agentId, P.teamRoundPrompt(taken.run, member.readSeq), 8, stillWorking).catch(() => false);
      if (sent) continue;
      // Busy in a turn of its own: it gets the round's prompt once that turn ends. Gone: it fails.
      await notReached(runId, member.agentId, member.dispatchedAt, { round: true, reminded: false });
    }
    await advance(runId, depth + 1);
    return;
  }
  if (taken.kind === "remind") {
    for (const entry of taken.owed) {
      const member = memberOf(taken.run, entry.agentId);
      const tasks = entry.taskIds.map((id) => taskOf(taken.run, id)).filter((task): task is BoardTask => !!task);
      if (!member || (!entry.round && !tasks.length)) continue;
      const text = entry.round ? P.teamRoundPrompt(taken.run, member.readSeq) : P.taskReminderPrompt(taken.run, tasks);
      const sent = await sendWhenIdle(entry.agentId, text, 8, stillWorking).catch(() => false);
      if (sent) {
        await store.log(runId, entry.round ? [] : tasks.map((task) => ({ component: "tasks" as const, action: "notify" as const, direction: "out" as const, from: "plugin" as const, to: [entry.agentId], subject: task.id, note: "" })));
        continue;
      }
      await notReached(runId, entry.agentId, entry.dispatchedAt, { round: entry.round, reminded: !entry.round });
    }
    await advance(runId, depth + 1);
    return;
  }
  const run = store.get(runId)!;
  const sent = await sendWhenIdle(run.leadAgentId, P.leadNoticePrompt(run, fallback), 4).catch(() => false);
  // Not sent (the lead is busy): give the notice back, so the lead's turn end or the sweep sends it.
  if (!sent) await store.mutate(runId, (current) => (current.notifiedRound === taken.round ? { ...current, notifiedRound: taken.previous } : current));
  else await store.log(runId, [{ component: run.mode === "team" ? "tasks" : "reports", action: "notify", direction: "out", from: "plugin", to: ["lead"], subject: run.mode === "team" ? String(taken.round) : `batch ${taken.round}`, note: "" }]);
}

/**
 * A prompt the plugin had for a member didn't go in. A member whose agent is alive is busy in a turn of its own (a
 * background command woke it, or it went on by itself): it stays at work, and the end of that turn brings it back. It
 * then still gets the round's prompt (`round`), and a reminder that didn't reach it isn't counted (`reminded`). A member
 * whose agent is gone fails, and its tasks go back on the board.
 */
async function notReached(runId: string, agentId: string, dispatchedAt: string, missed: { round: boolean; reminded: boolean }): Promise<void> {
  const run = store.get(runId);
  const alive = await agentAlive(agentId, run ? (store.lead(run.leadAgentId)?.workspaceId ?? null) : null).catch(() => false);
  if (!alive) orca().orca.log(`[conductor] run ${runId}: ${agentId} is gone; its work goes back to the board`);
  await store.mutate(runId, (current) => {
    const member = memberOf(current, agentId);
    if (!member || member.dispatchedAt !== dispatchedAt || member.state !== "working" || memberLimitPending(member)) return current;
    if (!alive) return finishMember(current, agentId, "failed", "(the member's agent stopped or its terminal was closed)", now());
    const patch: Partial<RunMember> = {};
    if (missed.round) patch.roundOwed = current.round;
    if (missed.reminded) patch.reminders = Math.max(0, member.reminders - 1);
    return Object.keys(patch).length ? updateMember(current, agentId, patch, now()) : current;
  });
}

/**
 * Finishes a member only if it is still on the work it had when the caller looked, and was given that work well before
 * the turn ended, so a late event for an earlier turn can't end newer work. A real turn takes longer than the margin; a
 * turn that really was shorter is caught up by reconcile.
 */
const DISPATCH_MARGIN_MS = 3000;
/**
 * Finishes a member's current turn. When it did finish and Orca's orchestration holds a dispatch for it, that dispatch
 * is abandoned: the plugin ended the turn from the member's own report, so Orca would otherwise keep the worker open and
 * escalate "stopped without reporting" to the lead. Abandoning fences the dispatch and leaves the agent running, ready
 * for the next task.
 */
async function finishIfCurrent(runId: string, seen: RunMember, endedAt: number, outcome: "completed" | "failed" | "canceled", message: string | null): Promise<Run> {
  const after = await store.mutate(runId, (current) => {
    const member = memberOf(current, seen.agentId);
    if (!member || (member.state !== "working" && member.state !== "attention") || member.dispatchedAt !== seen.dispatchedAt) return current;
    if (Date.parse(member.dispatchedAt) > endedAt - DISPATCH_MARGIN_MS) return current;
    return finishMember(current, seen.agentId, outcome, message, now());
  });
  const session = store.member(seen.agentId);
  const finished = memberOf(after, seen.agentId)?.state !== "working" && memberOf(after, seen.agentId)?.state !== "attention";
  if (finished && !after.stop && orchestra?.holds(session) && (!session.dispatchedFor || session.dispatchedFor === runId)) {
    await orchestra.abandon(session.dispatchId).catch(() => undefined);
    await store.updateIndex((index) => {
      if (!store.get(runId)?.stop && index.members[seen.agentId] === session) index.members[seen.agentId] = { ...session, dispatchId: undefined };
    });
  }
  return after;
}

/** Catches up members whose lifecycle events were missed, for example while the plugin reloaded. */
async function reconcile(runId: string): Promise<void> {
  const run = store.get(runId);
  if (!run || run.stop) return;
  if (roleChecks && Object.values(run.roleStart ?? {}).some((start) => start.kind === "condition" && start.check === "command")) {
    const location = await roleCheckLocation(run);
    await roleChecks.poll(run, location);
  }
  const workspaceId = store.lead(run.leadAgentId)?.workspaceId ?? null;
  if (workingMembers(run).length) await refreshAgents(workspaceId);
  for (const member of workingMembers(run)) {
    if (memberLimitPending(member) || Date.now() - Date.parse(member.dispatchedAt) < 30_000) continue;
    // Orca's orchestration supervises the member: the dispatch's state is the answer, not the agent's screen — as long
    // as its dispatch still speaks of the work it is on (the plugin types work into terminal members itself).
    const session = store.member(member.agentId);
    if (orchestra?.governs(session) && session.dispatchId) {
      const dispatch = Orchestra.informative(await orchestra.show(session.dispatchId));
      if (dispatch) {
        const settled = Orchestra.settled(dispatch);
        if (settled.settled) {
          const message = reports.get(member.agentId) ?? (await lastMessage(member.agentId));
          reports.delete(member.agentId);
          await finishIfCurrent(runId, member, Date.now(), outcomeOf(dispatch), message);
          continue;
        }
        // A dispatch only settles through worker_done or a stop: a member that reports with its own tool, ends a
        // wake-up turn, or loses its agent leaves it open. The agent is then the better witness.
        const gone = /exit|unverifi/i.test(dispatch.liveness ?? "");
        const stale = Date.now() - Date.parse(member.dispatchedAt) > 600_000;
        if (gone || stale) {
          if (!(await agentAlive(member.agentId, workspaceId))) {
            await finishIfCurrent(runId, member, Date.now(), "failed", "(the member's agent stopped or its terminal was closed)");
            continue;
          }
          const state = orca().stateOf(member.agentId);
          const turn = await memberTurnEnded(member.agentId, member);
          const ended = state === "done" || state === "waiting" ? turn.ended || stale : turn.ended;
          if (ended) {
            const message = reports.get(member.agentId) ?? turn.text ?? (await lastMessage(member.agentId));
            reports.delete(member.agentId);
            await finishIfCurrent(runId, member, Date.now(), "completed", message);
            continue;
          }
        }
        // Orca's own "waiting on a human" is attention; a plain wait for input is not.
        const waiting = /attention|blocked|waitingOnHuman|permission/i.test(dispatch.activity ?? "");
        await store.mutate(runId, (current) => {
          const live = memberOf(current, member.agentId);
          if (!live || (live.state !== "working" && live.state !== "attention")) return current;
          const next = waiting ? "attention" : "working";
          return live.state === next ? current : updateMember(current, member.agentId, { state: next }, now());
        });
        continue;
      }
    }
    if (!(await agentAlive(member.agentId, workspaceId))) {
      await finishIfCurrent(runId, member, Date.now(), "failed", "(the member's agent stopped or its terminal was closed)");
      continue;
    }
    const state = orca().stateOf(member.agentId);
    if (state === "blocked") {
      if (member.state !== "attention") await store.mutate(runId, (current) => (memberOf(current, member.agentId)?.state === "working" ? updateMember(current, member.agentId, { state: "attention" }, now()) : current));
    } else if (state === "done" || state === "waiting") {
      // Its turn ended, or it has been idle for long enough that it never will.
      const turn = await memberTurnEnded(member.agentId, member);
      if (turn.ended || Date.now() - Date.parse(member.dispatchedAt) > 600_000) {
        const message = reports.get(member.agentId) ?? turn.text ?? (await lastMessage(member.agentId));
        reports.delete(member.agentId);
        await finishIfCurrent(runId, member, Date.now(), "completed", message);
      }
    } else if (member.state === "attention") {
      await store.mutate(runId, (current) => (memberOf(current, member.agentId)?.state === "attention" ? updateMember(current, member.agentId, { state: "working" }, now()) : current));
    }
  }
  await advance(runId);
}

/** What a member's finished turn comes to, from Orca's dispatch when that says it, else from the agent's own status. */
function outcomeOf(dispatch: { state: string } | null, mainAgent?: { outcome?: string }): "completed" | "failed" | "canceled" {
  return dispatch ? Orchestra.settled(dispatch).outcome : mainAgent?.outcome === "failure" ? "failed" : mainAgent?.outcome === "cancellation" || mainAgent?.outcome === "interruption" ? "canceled" : "completed";
}

/** An agent's status changed: a member's turn ended or it needs attention; a lead's turn ended. */
export async function onAgentStatus(payload: { terminalId?: string; state: string; sessionId?: string; mainAgent?: { outcome?: string } }): Promise<void> {
  const terminalId = payload.terminalId;
  if (!terminalId) return;
  await store.load();
  if (payload.state === "working") seenWorking.set(terminalId, Date.now());
  const lead = store.lead(terminalId);
  if (lead && payload.sessionId && lead.agentSessionId !== payload.sessionId) await store.patchLead(terminalId, { agentSessionId: payload.sessionId });
  const sessionId = payload.sessionId;
  const chatMember = sessionId && isChatHandle(terminalId) ? store.member(terminalId) : undefined;
  if (sessionId && chatMember && chatMember.agentSessionId !== sessionId) {
    await store.updateIndex((index) => {
      const current = index.members[terminalId];
      if (!current || current.createdAt !== chatMember.createdAt || current.launchedFor?.launchId !== chatMember.launchedFor?.launchId
        || current.agentSessionId === sessionId) return false;
      index.members[terminalId] = { ...current, agentSessionId: sessionId };
    });
  }
  const run = store.memberRun(terminalId);
  const member = run ? memberOf(run, terminalId) : undefined;
  if (run && member) {
    if (memberLimitPending(member)) {
      if (member.limit?.outcome === "waiting") {
        if (payload.state === "done") await store.mutate(run.id,
          (current) => memberOf(current, terminalId)?.limit?.outcome === "waiting"
            ? finishMember(current, terminalId, outcomeOf(null, payload.mainAgent), null, now()) : current);
      } else {
        const ended = (payload.state === "done" || payload.state === "waiting") && orca().isIdle(terminalId);
        await recoverMemberLimit(run.id, terminalId, false, ended);
        // The decision and stop proof have settled. A busy lead's mail retries must not hold subsequent status events.
        void advance(run.id).catch((error) => orca().orca.log(`limits: advance ${run.id}: ${String(error)}`));
      }
      return;
    }
    if (member.limit && member.retired) return;
    if (payload.state === "blocked" && member.state === "working") {
      await store.mutate(run.id, (current) => updateMember(current, terminalId, { state: "attention" }, now()));
      // The lead isn't waiting in a command: wake it, so it can tell the user who waits for them.
      void advance(run.id).catch((error) => logFailure(`[conductor] attention in ${run.id}`, error));
    }
    if (payload.state === "working" && member.state === "attention") await store.mutate(run.id, (current) => updateMember(current, terminalId, { state: "working" }, now()));
    if (payload.state === "done" && (member.state === "working" || member.state === "attention")) {
      // Orca's orchestration supervises the member: its dispatch is what says the work is over and how it ended, and
      // the agent's screen is only a heuristic next to it. A dispatch that can't be read leaves the plugin's reading.
      const session = store.member(terminalId);
      let dispatch: Awaited<ReturnType<Orchestra["show"]>> = null;
      if (orchestra?.governs(session)) dispatch = Orchestra.informative(await orchestra.show(session.dispatchId));
      if (dispatch) {
        // Settled: Orca knows the turn is over. Open: the agent went idle without a worker_done (it reported through
        // its own tool, or the turn was a wake-up), which is not proof of anything by itself — the sweep decides, and
        // finishes the member once its agent is idle.
        if (Orchestra.settled(dispatch).settled) {
          const message = reports.get(terminalId) ?? (await lastMessage(terminalId));
          reports.delete(terminalId);
          await finishIfCurrent(run.id, member, Date.now(), outcomeOf(dispatch, payload.mainAgent), message);
          await advance(run.id);
        } else if (reports.has(terminalId)) {
          // The member's own report is in: that is its result, whatever Orca's dispatch says.
          const message = reports.get(terminalId)!;
          reports.delete(terminalId);
          await finishIfCurrent(run.id, member, Date.now(), "completed", message);
          await advance(run.id);
        }
      } else {
        const turn = await memberTurnEnded(terminalId, member);
        if (turn.ended) {
          const message = reports.get(terminalId) ?? turn.text ?? (await lastMessage(terminalId));
          reports.delete(terminalId);
          await finishIfCurrent(run.id, member, Date.now(), outcomeOf(null, payload.mainAgent), message);
          await advance(run.id);
        }
      }
    }
  }
  const planner = store.planner(terminalId);
  if (planner && planner.status === "planning" && payload.state === "done") await finishPlanner(terminalId);
  if (lead && payload.state === "done") {
    // A delegation lead that collected every report of a batch ends its turn with the batch's summary.
    // The transcript may trail the status by a moment: try again shortly.
    for (const delay of [0, 1500, 4000, 9000]) {
      if (delay) await sleep(delay);
      if (await trySummarize(terminalId)) break;
    }
    const led = store.leadRun(terminalId, true);
    if (led) await advance(led.id);
  }
}

/** A planner's turn ended: check the team file it wrote, and open it in the team editor. */
async function finishPlanner(terminalId: string): Promise<void> {
  const job = store.planner(terminalId);
  if (!job || job.status !== "planning") return;
  const since = Date.parse(job.startedAt);
  for (const delay of [0, 1500, 4000]) {
    if (delay) await sleep(delay);
    const turn = await claudeTurn(job.root, orca().agents.get(terminalId)?.sessionId ?? null);
    if (turn.found && !(turn.ended && turn.endedAt >= since)) continue;
    const parsed = parseTeam(await readFile(join(job.root, job.file), "utf8").catch(() => ""));
    await store.setPlanner({ ...job, status: parsed.ok ? "done" : "failed", errors: parsed.ok ? [] : parsed.errors, endedAt: now() });
    if (parsed.ok) {
      const workspaces = await orca().listWorkspaces().catch(() => []);
      const row = workspaces.find((entry) => entry.path === job.root);
      if (row) await orca().openFile(row.id, job.file).catch(() => undefined);
      await orca().notify("Conductor", `${job.file}`);
    }
    return;
  }
}

/** Records a delegation lead's last reply as its batch's summary, once its turn ended after the reports were collected. */
async function trySummarize(leadId: string): Promise<boolean> {
  const newest = store.leadRun(leadId, false);
  const batch = newest ? batchToSummarize(newest) : undefined;
  if (!newest || !batch) return true;
  const collected = newest.events.filter((event) => event.component === "reports" && event.action === "collect").at(-1)?.at;
  const turn = await turnEnded(leadId, collected ? Date.parse(collected) : Date.parse(batch.at));
  const summary = turn.ended === true ? turn.text : turn.ended === null && orca().isIdle(leadId) ? await lastMessage(leadId) : null;
  if (!summary) return false;
  await asActor("lead", () => store.mutate(newest.id, (current) => summarizeBatch(current, summary, now())));
  await advance(newest.id);
  return true;
}

/** Reconciles runs and registered factory duties on the same interval. */
let sweeping: NodeJS.Timeout | null = null;
const sweepFlights = new Set<Promise<void>>();
export function startSweep(onTick?: () => void | Promise<void>): () => Promise<void> {
  if (!sweeping) {
    const run = () => {
      const work: Promise<unknown>[] = [];
      for (const run of store.activeRuns()) work.push(reconcile(run.id).catch((error) => orca().orca.log(`sweep of ${run.id} failed: ${String(error)}`)));
      for (const lead of store.leads().filter((entry) => !entry.endedAt && orca().isIdle(entry.terminalId))) work.push(trySummarize(lead.terminalId).catch(() => undefined));
      const tick = (async () => {
        try { await onTick?.(); } catch (error) { orca().orca.log(`factory sweep: ${String(error)}`); }
      })();
      // Shutdown waits for the background work too; the tick itself does not.
      const flight: Promise<void> = Promise.allSettled([...work, tick]).then(() => { sweepFlights.delete(flight); });
      sweepFlights.add(flight);
      return tick;
    };
    sweeping = setInterval(run, 30_000);
    sweeping.unref?.();
  }
  const timer = sweeping;
  return async () => {
    if (sweeping === timer) {
      clearInterval(sweeping);
      sweeping = null;
    }
    await Promise.allSettled([...sweepFlights]);
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Mail: messages addressed to an agent arrive with its next team tool result, so they reach it mid-turn without an
// interruption; an idle recipient is also woken (see agent-team post).

/** Appends the lead's unread messages and the plans waiting for it to a tool result. */
async function withLeadMail(leadId: string, result: Result): Promise<Result> {
  const run = store.leadRun(leadId, false);
  if (!run || run.mode !== "team" || leadUnavailable(run) || store.lead(leadId)?.endedAt) return result;
  const mail = leadInbox(run);
  const plans = pendingPlans(run);
  if (!mail.length && !plans.length) return result;
  if (mail.length) await store.mutate(run.id, (current) => markInbox(current, "lead", mail.at(-1)!.seq, now()));
  const extra = [
    inboxText(mail),
    plans.length
      ? `📝 Plans waiting for your approval (${LEAD_TOOLS.tasks}, review):\n${plans.map((task) => `- ${task.id} "${task.title}" by ${task.ownerTitle}: ${excerpt(task.plan!.text, 400)}`).join("\n")}`
      : "",
  ].filter(Boolean).join("\n\n");
  return { ...result, text: `${result.text ?? ""}\n\n${extra}` };
}

/** Appends the member's unread messages, and the lead's verdicts on its plans, to a tool result. */
async function withMail(runId: string, agentId: string, result: Result): Promise<Result> {
  const run = store.get(runId);
  if (!run || memberLimitPending(memberOf(run, agentId)) || (memberOf(run, agentId)?.retired && memberOf(run, agentId)?.limit)) return result;
  const restored = run.tasks.filter(task => task.uiAssignment?.addOnly && task.uiCheck?.state === "waiting"
    && boundUiTask(run, agentId, task.uiAssignment.binding) === task);
  if (restored.length) result = { ...result, text: [result.text, ...restored.map(task =>
    `${task.id} was restored for owner review. Add evidence only. UI attempt binding: ${task.uiAssignment!.binding}`)].join("\n") };
  const mail = inboxOf(run, agentId);
  const verdicts = undeliveredVerdicts(run).filter((task) => task.owner === agentId);
  if (!mail.length && !verdicts.length) return result;
  await store.mutate(runId, (current) => {
    const read = mail.length ? markInbox(current, agentId, mail.at(-1)!.seq, now()) : current;
    const delivered = verdicts.length ? markVerdictsDelivered(read, verdicts.map((task) => task.id), true, now()) : read;
    return logEvents(delivered, verdicts.map((task) => ({ component: "plans", action: "verdict", direction: "out", from: "plugin", to: [agentId], subject: task.id, note: task.plan?.status ?? "" })), now());
  });
  const heading = "🧾 The lead decided on your plans:";
  const extra = [inboxText(mail), verdicts.length ? `${heading}\n${verdicts.map((task) => `- ${P.verdictLine(task)}`).join("\n")}` : ""].filter(Boolean).join("\n\n");
  return { ...result, text: `${result.text ?? ""}\n\n${extra}` };
}

/** In auto mode, the first run fixes the session's mode for good. */
async function lockIfAuto(ctx: LeadContext, leadId: string, mode: CollabMode): Promise<void> {
  if (ctx.effective === "auto" && !ctx.locked) await store.lockSession(leadId, mode);
}

/** Mirrors a delegated task on the run's task board, owned by its member, so the dashboard shows it. */
function mirrorTask(run: Run, role: string, agentId: string, title: string, task: string): Run {
  const result = addTasks(run, [{ title: excerpt(task.split("\n").find((line) => line.trim()) ?? task, 80), detail: task, role }], "lead", now());
  const id = result.added[0]?.id;
  const mirrored = { ...result.run, tasks: result.run.tasks.map((entry) => (entry.id === id ? { ...entry, state: "doing" as const, owner: agentId, ownerTitle: title } : entry)) };
  return id ? attachPacket(mirrored, id) : mirrored;
}

/** A sub-agent's context in a delegation run: started for the packet, or an idle member continued with what it already knows. */
function contextEvent(agentId: string, spec: MemberSpec, continued: boolean, note = ""): NewEvent {
  return { component: "contexts", action: continued ? "continue" : "start", direction: "out", from: "plugin", to: [agentId], subject: spec.name, note: note || runtimeLabel(spec) };
}

function leadTeamRun(leadId: string): Run | undefined {
  const run = store.leadRun(leadId, false);
  return run?.mode === "team" ? run : undefined;
}

/** The caller's team run; a member that is idle in the run's view but calls a tool is in a turn, so it is marked working. */
async function memberTeamRun(agentId: string, touch = true): Promise<{ run: Run; member: RunMember } | null> {
  const found = store.memberRun(agentId);
  const seen = found ? memberOf(found, agentId) : undefined;
  if (!found || !seen || found.mode !== "team") return null;
  const run = touch && seen.state === "done" && !seen.retired && !memberLimitPending(seen)
    ? await store.mutate(found.id, (current) => memberLimitPending(memberOf(current, agentId)) ? current : touchMember(current, agentId, now()))
    : found;
  return { run, member: memberOf(run, agentId)! };
}

/** Roles in one batch whose folders overlap, which then edit the same files at the same time. */
function overlappingRoles(specs: readonly MemberSpec[]): [string, string][] {
  const pairs: [string, string][] = [];
  for (let i = 0; i < specs.length; i += 1) {
    for (let j = i + 1; j < specs.length; j += 1) {
      const a = specs[i]!;
      const b = specs[j]!;
      const left = a.folders.length ? a.folders : [""];
      const right = b.folders.length ? b.folders : [""];
      if (left.some((x) => right.some((y) => pathsOverlap(x, y)))) pairs.push([a.name, b.name]);
    }
  }
  return pairs;
}

/**
 * The team tools: descriptions, parameter notes and every result an agent reads, all in English. Built once; the lead
 * gets the lead tools and members the member tools.
 */
function buildTools(): { lead: ToolDef[]; member: ToolDef[] } {
  const L = LEAD_TOOLS;
  const leadMail = (leadId: string, result: Result) => withLeadMail(leadId, result);

  const MODE_HINT: Record<TeamMode, string> = {
    auto: `Pick per request: team mode (intake with the user, ${L.brief}, confirmation, ${L.kickoff}) or delegation mode (${L.delegate}). The first run you start fixes the session to that mode.`,
    team: `Team mode: agree a brief and a task plan with the user first (${L.brief}), then ${L.kickoff}. ${L.delegate} is refused.`,
    delegation: `Delegation mode: split the request and run ${L.delegate}. ${L.kickoff} is refused.`,
    none: `No collaboration: do the work yourself and start no members. ${L.delegate} and ${L.kickoff} are refused.`,
  };

  const refusal = (ctx: LeadContext): string => {
    if (ctx.locked) {
      return `This session is locked to ${ctx.locked} mode: in auto mode, the first run fixed it for the whole session. ${MODE_HINT[ctx.locked]} Only resetting the session changes it.`;
    }
    const how = ctx.override ? "The user switched this session to it" : "The team file sets it";
    return `This session is in ${ctx.effective} mode (${how}). ${MODE_HINT[ctx.effective]} The user can switch the mode with the "Mode" button on your chat's composer.`;
  };

  const hint = (ctx: LeadContext): string => {
    const fixed = ctx.team.roles.map((role) => role.name);
    const formed = ctx.sessionRoles.map((role) => role.name);
    return [
      fixed.length ? `Roles: ${fixed.join(", ")}.` : "",
      formed.length ? `Roles you formed: ${formed.join(", ")}.` : "",
      ctx.team.candidates.length
        ? `Candidates: ${ctx.team.candidates.map((candidate) => candidate.name).join(", ")}. Give one work under a job name: role "tester" and candidate "<name>"; or form a role on one with ${L.role}.`
        : `Or "${HELPER}".`,
    ].filter(Boolean).join(" ");
  };
  const unknownRole = (ctx: LeadContext, role: string) => `Unknown role "${role}". ${hint(ctx)}`;
  const notAJob = (name: string) => `${name} is a candidate, not a job. Name the job in role (such as api, tester or docs) and the candidate in candidate: {"role": "tester", "candidate": "${name}"}.`;

  /**
   * The role the lead names for a piece of work: a fixed role or one it formed, or, with `candidate`, a new role on that
   * candidate, formed for the session with the candidate's description as its notes (`form`, for the caller to save). A
   * candidate's own name is not a job, so its member would carry the model's name: that is refused.
   */
  const jobRole = (ctx: LeadContext, role: string, candidate?: string): { spec: MemberSpec; form: SessionRole | null } | string => {
    const name = role.trim();
    const wanted = candidate?.trim() ?? "";
    const fixed = ctx.team.roles.find((entry) => key(entry.name) === key(name));
    const formed = ctx.sessionRoles.find((entry) => key(entry.name) === key(name));
    if (fixed && wanted) return `${fixed.name} is a fixed role of the team; it runs on its own model, so give it work without a candidate, or name another job.`;
    if (formed && wanted && key(formed.candidate) !== key(wanted)) return `${formed.name} runs on ${formed.candidate}. Move it with ${L.role} (name "${formed.name}", candidate "${wanted}") first, or name another job.`;
    if (fixed || formed) {
      const spec = roleSpec(ctx, name);
      return spec ? { spec, form: null } : unknownRole(ctx, name);
    }
    const isCandidate = ctx.team.candidates.some((entry) => key(entry.name) === key(name));
    if (wanted) {
      const pick = ctx.team.candidates.find((entry) => key(entry.name) === key(wanted));
      const list = ctx.team.candidates.map((entry) => `${entry.name} (${runtimeLabel(entry)})`).join(", ");
      if (!pick) return ctx.team.candidates.length ? `There is no candidate "${wanted}". Candidates: ${list}.` : `This team has no candidate members, so it uses its fixed roles. ${hint(ctx)}`;
      if (RESERVED.has(key(name))) return `"${name}" is reserved; pick another job name.`;
      if (isCandidate) return notAJob(name);
      const form: SessionRole = { name, candidate: pick.name, agent: pick.agent, model: pick.model, effort: pick.effort, folders: [], instructions: pick.notes.trim(), createdAt: now() };
      const spec = roleSpec({ ...ctx, sessionRoles: [...ctx.sessionRoles, form] }, name);
      return spec ? { spec, form } : unknownRole(ctx, name);
    }
    if (isCandidate) return notAJob(name);
    const spec = roleSpec(ctx, name);
    return spec ? { spec, form: null } : unknownRole(ctx, name);
  };

  /** Resolves the roles one call names, forming new ones as it goes; returns the context with them, or the first problem. */
  const jobRoles = (ctx: LeadContext, asks: readonly { role: string; candidate?: string }[]): { ctx: LeadContext; specs: MemberSpec[]; formed: SessionRole[] } | string => {
    let working = ctx;
    const specs: MemberSpec[] = [];
    const formed: SessionRole[] = [];
    for (const ask of asks) {
      const result = jobRole(working, ask.role, ask.candidate);
      if (typeof result === "string") return result;
      if (result.form) {
        working = { ...working, sessionRoles: [...working.sessionRoles, result.form] };
        formed.push(result.form);
      }
      specs.push(result.spec);
    }
    return { ctx: working, specs, formed };
  };

  /** A member as the lead's tool output names it: its title, with its role when the title is not just the role. */
  const memberLine = (title: string, spec: MemberSpec) => (key(title) === key(spec.name) ? `${title} (${runtimeLabel(spec)})` : `${title} (${spec.name}, ${runtimeLabel(spec)})`);

  const rosterText = (ctx: LeadContext): string => {
    const { team } = ctx;
    const lines: string[] = [];
    if (team.roles.length) {
      lines.push("Fixed roles:", "| Role | Agent/model | Folders |", "| --- | --- | --- |", ...team.roles.map((role) => `| ${role.name} | ${runtimeLabel(role)} | ${role.folders.length ? role.folders.join(", ") : "(any)"} |`));
    }
    if (team.candidates.length) {
      lines.push("", "Candidate members (give one work under a job name: role is the job, such as tester, candidate is the candidate; assign by description, and never give a candidate work its description rules out):");
      for (const candidate of team.candidates) {
        lines.push(`- ${candidate.name} (${runtimeLabel(candidate)})`, ...(candidate.notes.trim() ? candidate.notes.trim().split("\n").map((line) => `  ${line.trim()}`) : ["  (no description)"]));
      }
      lines.push("", ctx.sessionRoles.length ? "Roles you formed in this session:" : "Roles you formed in this session: none.");
      if (ctx.sessionRoles.length) lines.push("| Role | Candidate | Folders | Instructions |", "| --- | --- | --- | --- |", ...ctx.sessionRoles.map((role) => `| ${role.name} | ${role.candidate} (${runtimeLabel(role)}) | ${role.folders.length ? role.folders.join(", ") : "(any)"} | ${excerpt(role.instructions, 120) || "-"} |`));
    } else {
      lines.push(`| ${HELPER} | ${runtimeLabel(team.lead)} | (any; delegation only, when no role fits) |`);
    }
    return lines.join("\n");
  };

  /** The roles of a team run: the given ones, else those its tasks name, else every fixed role, else every formed role. */
  const teamSpecs = (ctx: LeadContext, names: readonly string[] | undefined, tasks: readonly NewTask[]): MemberSpec[] | string => {
    const fromTasks = tasks.map((task) => task.role).filter((role): role is string => !!role);
    const wanted = names?.length ? names : fromTasks.length ? fromTasks : ctx.team.roles.length ? ctx.team.roles.map((role) => role.name) : ctx.sessionRoles.map((role) => role.name);
    if (!wanted.length) return `No roles yet. ${hint(ctx)}`;
    const specs: MemberSpec[] = [];
    const aliases = tabAliases(ctx.team);
    for (const name of [...wanted, ...fromTasks]) {
      // Roles that share a tab are one member: the role that leads the tab, with the others' notes.
      const spec = tabSpec(ctx, aliases, name);
      if (!spec || spec.name === HELPER) return unknownRole(ctx, name);
      if (!specs.some((entry) => key(entry.name) === key(spec.name))) specs.push(spec);
    }
    return specs;
  };

  const planText = (tasks: readonly NewTask[]): string[] =>
    tasks.map((task, index) => `${index + 1}. ${task.title} (${task.role ?? "anyone"})${task.after?.length ? ` · after ${task.after.join(", ")}` : ""}${task.files?.length ? ` · files: ${task.files.join(", ")}` : ""}${task.detail ? `\n   ${task.detail}` : ""}`);

  /** What agent-team wait shows the lead, and the last board post it includes. */
  // How the lead and members read one task in full; boards that shorten a task say so with these.
  const leadReadsOne = `${L.board} '{"task":"T1"}'`;
  const memberReadsOne = `${MEMBER_TOOLS.read} '{"task":"T1"}'`;
  const oneTask = (run: Run, id: string) => {
    const task = taskOf(run, id);
    return task ? ok(taskDetail(run, task)) : fail(`There is no task ${id}. Tasks: ${run.tasks.map((entry) => entry.id).join(", ") || "none"}.`);
  };

  const resultsText = (run: Run): { text: string; readSeq: number } => {
    if (run.mode === "team") {
      const unread = run.posts.filter((post) => post.seq > run.leadReadSeq).length;
      const page = boardPage(run, run.leadReadSeq, BOARD_LIMIT);
      return { text: [runSummary(run, leadReadsOne), "", `Board since your last read (${unread} posts):`, page.text, page.more ? `Read the rest with ${L.board}.` : ""].filter(Boolean).join("\n"), readSeq: page.lastSeq };
    }
    const members = run.members.map((member) => [`## ${memberName(member)}: ${member.state}`, member.state === "working" || member.state === "attention" ? "(no result yet)" : member.result ?? "(finished without a final reply)"].join("\n"));
    return { text: [runSummary(run), "", ...members].join("\n\n"), readSeq: run.leadReadSeq };
  };

  const notInTeam = "You are not in a team run right now, so there is no board. Report in your final reply; the lead reads it.";

  // ----- Lead tools

  const statusTool = defineTool({
    name: L.status,
    title: "Team status",
    description: "The team's roles and candidate members, this session's collaboration mode (team, delegation, auto or none), the roles you formed and the run in progress. Call it before acting on each request.",
    input: z.object({}),
    async execute(_input, { agent }) {
      const ctx = await leadContext(agent);
      const run = store.leadRun(agent.id, false);
      const question = store.ownerQuestion(agent.id);
      const source = ctx.locked
        ? " (auto settled on it; locked for this session)"
        : ctx.override ? ` (switched by the user for this session; the team file says ${ctx.team.mode})` : " (from the team file)";
      return leadMail(agent.id, ok([
        `Team file: ${ctx.file}` + (ctx.team.goal.trim() ? ` · goal: ${ctx.team.goal.trim()}` : ""),
        `Mode: ${ctx.effective}${source}.`,
        MODE_HINT[ctx.effective],
        "",
        rosterText(ctx),
        "",
        run ? runSummary(run) : "No run yet.",
        ...(question ? ["", `Your open question to the owner: ${question.text}`] : []),
      ].join("\n"), { mode: ctx.effective, configured: ctx.team.mode, override: ctx.override, locked: ctx.locked, run: run ? { id: run.id, mode: run.mode, status: run.status, round: run.round, rounds: run.rounds } : null }));
    },
  });

  const roleTool = defineTool({
    name: L.role,
    title: "Form a role",
    description: "With candidate members: form a role for this session on one candidate with its own instructions and folders, change its candidate, or remove it. Giving work with a role name and a candidate forms the role by itself, so this is only needed for instructions, folders or a move. A role can only run on a candidate's agent and model.",
    input: z.object({
      name: z.string().min(1).describe("Short lowercase role name, such as api or tester"),
      candidate: z.string().optional().describe("The candidate member to run it on; required for a new role"),
      instructions: z.string().optional().describe("What the role does and how; repeated in each task it gets"),
      folders: z.array(z.string()).optional().describe("Folders the role owns; empty for no limit"),
      remove: z.boolean().optional().describe("Remove the role instead"),
    }),
    async execute({ name, candidate, instructions, folders, remove }, { agent }) {
      const ctx = await leadContext(agent);
      if (!ctx.team.candidates.length) return fail(`This team has no candidate members, so it uses its fixed roles: ${ctx.team.roles.map((role) => role.name).join(", ")}.`);
      const roleName = name.trim();
      if (RESERVED.has(key(roleName))) return fail(`"${roleName}" is reserved; pick another name.`);
      if (ctx.team.roles.some((role) => key(role.name) === key(roleName))) return fail(`"${roleName}" is a fixed role of the team; pick another name.`);
      if (ctx.team.candidates.some((entry) => key(entry.name) === key(roleName))) return fail(`"${roleName}" is a candidate's name, not a job; name the role after its job, such as api or tester.`);
      const existing = ctx.sessionRoles.find((role) => key(role.name) === key(roleName));
      const active = store.leadRun(agent.id, true);
      const busy = active?.members.some((member) => key(member.role) === key(roleName)
        && (memberLimitPending(member) || !member.retired && (member.state === "working" || member.state === "attention")));
      if (remove) {
        if (!existing) return fail(`There is no role "${roleName}" you formed.`);
        if (busy) return fail(`A member of ${roleName} is still working: end your turn, and change the role once the plugin tells you it reported.`);
        await store.setSessionRoles(agent.id, ctx.sessionRoles.filter((role) => role !== existing));
        if (active) await store.mutate(active.id, (current) => roleMovedAfterLimit(retireRole(current, roleName, now()), roleName, now()));
        return leadMail(agent.id, ok(`Removed ${roleName}.`));
      }
      const pick = candidate ? ctx.team.candidates.find((entry) => key(entry.name) === key(candidate)) : existing ? ctx.team.candidates.find((entry) => key(entry.name) === key(existing.candidate)) : undefined;
      const list = ctx.team.candidates.map((entry) => `${entry.name} (${runtimeLabel(entry)})`).join(", ");
      if (!pick) return fail(candidate ? `There is no candidate "${candidate}". Candidates: ${list}.` : `Pick a candidate for the new role. Candidates: ${list}.`);
      const runtime = active?.roleRuntime?.[key(homeRole(active, roleName) ?? roleName)];
      const moved = existing !== undefined && (!runtime || !!candidate) && (
        existing.agent !== pick.agent || existing.model !== pick.model || existing.effort !== pick.effort ||
        !!runtime && (runtime.agent !== pick.agent || runtime.model !== (pick.model ?? null) || runtime.effort !== (pick.effort ?? null))
      );
      if (moved && busy) return fail(`A member of ${roleName} is still working: end your turn, and change it once the plugin tells you it reported.`);
      const role: SessionRole = {
        name: existing?.name ?? roleName,
        candidate: pick.name,
        agent: pick.agent,
        model: pick.model,
        effort: pick.effort,
        folders: (folders ?? existing?.folders ?? []).map((folder) => folder.trim()).filter(Boolean),
        instructions: (instructions ?? existing?.instructions ?? "").trim(),
        createdAt: existing?.createdAt ?? now(),
      };
      await store.setSessionRoles(agent.id, [...ctx.sessionRoles.filter((entry) => entry !== existing), role]);
      // Moving a role to another model retires its member in a run in progress; open tasks of the role get a new member.
      if (active) {
        if (moved) await store.mutate(active.id, (current) => roleMovedAfterLimit(retireRole(current, role.name, now()), role.name, now()));
        if (moved || !existing) await advance(active.id);
      }
      const where = `${pick.name} (${runtimeLabel(pick)})`;
      return leadMail(agent.id, ok(`${existing ? "Updated" : "Formed"} ${role.name} on ${where}${role.folders.length ? `, folders ${role.folders.join(", ")}` : ""}.${moved ? " Its earlier member is retired." : ""}`));
    },
  });

  const delegateTool = defineTool({
    name: L.delegate,
    title: "Delegate tasks",
    description: `Delegation mode (${MODE_SPECS.delegation.pattern}): give self-contained tasks to roles. Each member sees only its own task and reports back only to you. Returns at once; then end your turn: the plugin messages you when the members have reported.`,
    input: z.object({
      tasks: z.array(z.object({
        role: z.string().min(1).describe(`A fixed role, a role you formed, a new job name such as api or tester (with candidate), or "${HELPER}" (teams without candidates) when nothing fits. The member is named after it.`),
        candidate: z.string().optional().describe("For a new job name: the candidate that does it (assign by its description); the role is formed on it for this session. Reuse the role name for later work on the same job."),
        task: z.string().min(1).describe("A self-contained task: context, files, acceptance criteria and what to report back"),
      })).min(1).max(8),
      title: z.string().optional().describe("A short title for the user's request"),
      reason: z.string().optional().describe("In auto mode: why delegation fits this request"),
      startNow: z.array(z.string().min(1)).optional().describe("Release these roles' start conditions before delegating"),
    }),
    async execute({ tasks, title, reason, startNow = [] }, { agent }) {
      const ctx = await leadContext(agent);
      if (ctx.lead.factory) return refuseKickoff("APPROVAL_SCOPE_MISMATCH");
      if (!allowsMode(ctx.effective, "delegation")) return fail(refusal(ctx));
      const resolved = jobRoles(ctx, tasks);
      if (typeof resolved === "string") return fail(resolved);
      // Several tasks for one role go to that role as one task, so its member works through them in order.
      const byRole = new Map<string, { spec: MemberSpec; tasks: string[] }>();
      tasks.forEach((entry, index) => {
        const spec = resolved.specs[index]!;
        const group = byRole.get(key(spec.name)) ?? { spec, tasks: [] };
        group.tasks.push(entry.task.trim());
        byRole.set(key(spec.name), group);
      });
      const releases = startNow.map((name) => roleSpec(resolved.ctx, name)?.name);
      const unknown = releases.indexOf(undefined);
      if (unknown !== -1) return fail(unknownRole(ctx, startNow[unknown]!));
      const released = releases as string[];
      let run = store.leadRun(agent.id, true);
      const fresh = { ...createRun({ id: store.newId(), leadAgentId: agent.id, workspaceId: ctx.workspaceId, mode: "delegation",
        title: title?.trim() || excerpt(tasks[0]!.task, 60), reason, now: now() }), leadCreatedAt: ctx.lead.createdAt };
      Object.assign(fresh, snapshotRoleStarts(ctx.team));
      const eligible = releaseRoles(run?.mode === "delegation" ? run : fresh, released, now());
      for (const { spec } of byRole.values()) {
        const gate = roleGate(eligible, spec.name);
        if (gate.state === "open") continue;
        const start = eligible.roleStart?.[key(spec.name)];
        const why = "reason" in gate ? gate.reason : start ? startSummary(start) : "its condition has not passed";
        return fail(`${spec.name} starts ${why}. Delegate it in a later batch, or pass startNow for it.`);
      }
      let replacedRunId: string | null = null;
      if (run && run.mode !== "delegation") {
        const closing = await closeActive(agent.id);
        if (closing.error) return fail(closing.error);
        replacedRunId = closing.closedId;
        run = undefined;
      }
      if (run) {
        const busy = [...byRole.values()].filter((group) => run!.members.some((member) => key(member.role) === key(group.spec.name) && (member.state === "working" || member.state === "attention")));
        if (busy.length) return fail(`${busy.map((group) => group.spec.name).join(", ")} still work on run ${run.id}: end your turn until they report (the plugin tells you), or use ${L.send} to change their task.`);
      }
      if (resolved.formed.length) await store.setSessionRoles(agent.id, resolved.ctx.sessionRoles);
      await lockIfAuto(ctx, agent.id, "delegation");
      if (run) {
        run = await store.mutate(run.id, (current) => releaseRoleStarts({
          ...startBatch(current, now()), title: title?.trim() || current.title, reason: reason?.trim() || current.reason,
        }, released, agent.id));
      } else {
        run = await store.create(releaseRoleStarts(fresh, released, agent.id));
        await markSuperseded(replacedRunId, run.id);
      }
      const overlaps = overlappingRoles([...byRole.values()].map((group) => group.spec));
      const warnings = overlaps.map(([a, b]) => `${a} and ${b} may edit the same files at the same time; make sure their tasks touch different files.`);
      // The split is recorded before the packets go out, so the dashboard shows it first.
      run = await store.mutate(run.id, (current) => addBatch(current, { title: title?.trim() || excerpt(tasks[0]!.task, 60), reason: reason?.trim() ?? "", warnings: overlaps.map(([a, b]) => `${a} ↔ ${b}`), followUp: false }, now()));
      const lines: string[] = [];
      for (const { spec, tasks: parts } of byRole.values()) {
        const task = parts.length === 1 ? parts[0]! : parts.map((part, index) => `### Part ${index + 1}\n${part}`).join("\n\n");
        const header = headerFor(spec);
        try {
          const started = await dispatch(ctx, run, spec, P.delegationTaskPrompt(run, header ? `${header}\n\n${task}` : task, spec.name));
          run = await store.mutate(run.id, (current) => mirrorTask(upsertMember(current, { role: spec.name, agentId: started.agentId, title: started.title,
            task, skills: started.skills, skillsMissing: started.skillsMissing }, now()), spec.name, started.agentId, started.title, task));
          run = await store.log(run.id, [contextEvent(started.agentId, spec, started.continued)]);
          lines.push(`- ${memberLine(started.title, spec)}: ${started.continued ? "continued" : "started"}`);
          if (started.note) lines.push(`  ${started.note}`);
          // Every delegated task is its own Orca dispatch, a reused member's too.
          const attached = await attachWorker(ctx, run, started, spec);
          if (attached) lines.push(`  ${attached}`);
        } catch (error) {
          lines.push(`- ${spec.name}: not started: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      return ok([
        `Delegation run ${run.id} "${run.title}", batch ${run.round}:`,
        ...lines,
        ...(warnings.length ? ["", "Warnings:", ...warnings.map((warning) => `- ${warning}`)] : []),
        "",
        "End your turn now: the plugin messages you when the members have reported, and when one writes to you or needs the user.",
      ].join("\n"), { runId: run.id, members: run.members.map(({ role, agentId, title: memberTitle, state }) => ({ role, agentId, title: memberTitle, state })) });
    },
  });

  const BriefInput = z.object({
    title: z.string().min(1),
    goal: z.string().min(1),
    requirements: z.array(z.string().min(1)).min(1),
    acceptance: z.array(z.string().min(1)).min(1).describe("Acceptance criteria the result is checked against"),
    constraints: z.array(z.string()).default([]),
    outOfScope: z.array(z.string()).default([]),
  });

  const PlanTaskInput = z.object({
    title: z.string().min(1),
    detail: z.string().optional().describe("What done means for this task"),
    role: z.string().optional().describe("The role that should do it: a fixed or formed role, or a new job name such as tester (with candidate); omit for anyone"),
    candidate: z.string().optional().describe("For a new job name in role: the candidate that does it; the role is formed on it for this session"),
    after: z.array(z.union([z.number().int().min(1), z.string().min(1)])).optional().describe("Earlier tasks in this list it waits for: by position (1 is the first task) or by id (the first task becomes T1)"),
    files: z.array(z.string()).optional().describe("Paths it will change; claimed for its owner while it works"),
  });

  const briefTool = defineTool({
    name: L.brief,
    title: "Record the brief",
    description: `Team mode (${MODE_SPECS.team.pattern}), end of intake: record the brief and the task plan you are about to show the user. Show them in full and end your turn; once the user confirms in their reply, run ${L.kickoff}. Call it again to replace them after a correction.`,
    input: z.object({
      brief: BriefInput,
      tasks: z.array(PlanTaskInput).max(30).optional().describe("The work broken into tasks for the shared task board; one task per role when omitted"),
      roles: z.array(z.string().min(1)).optional().describe("The roles taking part (fixed roles, formed roles, or job names the tasks form); the roles the tasks name when omitted"),
      rounds: z.number().int().min(1).max(MAX_ROUNDS).optional().describe("1 = work only; 2 (default) adds a review round in which members check each other's done tasks"),
      planApproval: z.boolean().optional().describe("Members submit a plan per task and wait for your approval before doing it"),
      reason: z.string().optional().describe("In auto mode: why team mode fits this request"),
    }),
    async execute({ brief, tasks, roles, rounds, planApproval, reason }, { agent }) {
      const ctx = await leadContext(agent);
      if (ctx.lead.factory) return refuseKickoff("APPROVAL_SCOPE_MISMATCH");
      if (!allowsMode(ctx.effective, "team")) return fail(refusal(ctx));
      const plan: NewTask[] = (tasks ?? []).map((task) => ({ title: task.title, detail: task.detail, role: task.role?.trim() || null, after: (task.after ?? []).map(String), files: task.files }));
      // Every role the brief names is checked first; new job names are formed on their candidates when it is recorded.
      const asks = [...(tasks ?? []).filter((task) => task.role?.trim()).map((task) => ({ role: task.role!, candidate: task.candidate })), ...(roles ?? []).map((role) => ({ role }))];
      const resolved = jobRoles(ctx, asks);
      if (typeof resolved === "string") return fail(resolved);
      const specs = teamSpecs(resolved.ctx, roles, plan);
      if (typeof specs === "string") return fail(specs);
      const check = addTasks(createRun({ id: "R0", leadAgentId: agent.id, workspaceId: ctx.workspaceId, mode: "team", title: "check", now: now() }), plan, "lead", now());
      if (check.errors.length) return fail(`The task plan has problems:\n${check.errors.map((error) => `- ${error}`).join("\n")}`);
      // Only what the user says after this point can confirm the brief.
      const tail = await orca().readTerminal(agent.id, 400);
      const chat = await chatSnapshot(agent.id);
      const recorded = { title: brief.title.trim(), goal: brief.goal.trim(), requirements: brief.requirements, acceptance: brief.acceptance, constraints: brief.constraints, outOfScope: brief.outOfScope };
      const pending: PendingBrief & { transcript?: string[]; chat?: string[] } = { brief: recorded, roles: specs.map((spec) => spec.name), rounds: rounds ?? DEFAULT_TEAM_ROUNDS, reason: reason?.trim() ?? "", tasks: plan, planApproval: planApproval === true, seq: 0, at: now(), transcript: tail, ...(chat ? { chat } : {}) };
      if (resolved.formed.length) await store.setSessionRoles(agent.id, resolved.ctx.sessionRoles);
      await store.setPendingBrief(agent.id, pending);
      return ok([
        "Brief recorded. Show it to the user as below, with the task plan and the roles taking part, ask them to confirm or correct it, and end your turn. Don't start members yet.",
        "",
        briefText({ ...recorded, userConfirmation: "" }),
        "",
        "Task plan:",
        ...(plan.length ? planText(plan) : pending.roles.map((role, index) => `${index + 1}. ${role}: its part of the brief (${role})`)),
        "",
        `Roles: ${pending.roles.join(", ")} · rounds: ${pending.rounds}${pending.planApproval ? " · plans need your approval" : ""}`,
        "",
        `When they confirm, run ${L.kickoff} with their confirming words. When they correct it, run ${L.brief} again.`,
      ].join("\n"));
    },
  });

  const planTool = defineTool({
    name: L.plan,
    title: "Import a plan or print the template",
    description: `Print the v1 template with action "template", or import a saved plan with its workspace-relative path (and phase and entry when applicable). Show the recorded brief and task plan and end your turn. The owner must confirm before ${L.kickoff}.`,
    input: z.object({
      action: z.enum(["template", "import"]).default("import"),
      path: z.string().trim().min(1).optional().describe("Workspace-relative path to a plan .md file"),
      phase: z.number().int().positive().optional().describe("Selected phase number for a multi-phase plan"),
      entry: z.string().trim().min(1).optional().describe("Git ref proving an earlier phase is complete"),
    }),
    async execute({ action, path, phase, entry }, { agent }) {
      if (action === "template") return ok(TEMPLATE_V1);
      if (!path) return fail(`Give ${L.plan} a workspace-relative plan path, or use action "template".`);
      const ctx = await leadContext(agent);
      if (ctx.lead.factory) return refuseKickoff("APPROVAL_SCOPE_MISMATCH");
      if (!allowsMode(ctx.effective, "team")) return fail(refusal(ctx));
      const result = await importPlan({
        root: ctx.lead.path, path, phase, entry, source: "lead-draft",
        resolveTeam: (name) => resolvePlanTeam(ctx.lead.path, name, () => readPresets(orca().orca)),
      });
      if (!result.ok) return fail(formatPlanErrors(result.errors));
      const selected = result.team.source;
      const active = ctx.lead.source;
      const matches = active.kind === "file" ? selected.kind === "file" && selected.file === active.file
        : active.kind === "preset" ? selected.kind === "preset" && selected.presetId === active.presetId
        : isDeepStrictEqual(result.team.team, ctx.team);
      if (!matches) return fail("The plan's selected team does not match this lead's active team. Start a session with the plan's team, or correct the plan.");
      const transcript = await orca().readTerminal(agent.id, 400);
      const chat = await chatSnapshot(agent.id);
      const pending = { ...result.pending, seq: 0, at: now(), transcript, ...(chat ? { chat } : {}) };
      await store.setPendingBrief(agent.id, pending);
      return ok([
        "Plan imported. Show this brief and task plan to the owner, ask them to confirm or correct it, and end your turn. Don't start members yet.",
        ...result.warnings,
        "",
        briefText({ ...pending.brief, userConfirmation: "" }),
        "",
        "Task plan:",
        ...planText(pending.tasks),
        "",
        `Roles: ${pending.roles.join(", ")} · rounds: ${pending.rounds}${pending.planApproval ? " · plans need your approval" : ""}`,
        "",
        `When the owner confirms, run ${L.kickoff} with their confirming words. If they request corrections, edit and reimport the plan.`,
      ].join("\n"));
    },
  });

  const kickoffTool = defineTool({
    name: L.kickoff,
    title: "Start a team run",
    description: `Team mode (${MODE_SPECS.team.pattern}): start the recorded brief and task plan with the owner's confirming words, a plan approval ID, or authority already held for a factory stage. Posts the brief, fills the task board and starts the roles that have a ready task; a role that waits for others starts when its first task is ready, and roles that share an agent and model share one member. Then end your turn: the plugin messages you when the run needs you.`,
    input: z.object({
      userConfirmation: z.string().min(1).optional().describe("For an ordinary launch without approvalId: quote the user's confirmation of the brief exactly"),
      approvalId: z.string().optional().describe("The owner's approval ID for this exact imported plan; factory authority is already held by the worker"),
    }),
    async execute({ userConfirmation, approvalId }, { agent }) {
      const ctx = await leadContext(agent);
      const candidate = ctx.lead.factory;
      const mark = (candidate ? await verifyStageBinding(store.dir, ctx.lead).catch(() => null) : null) ?? undefined;
      if (candidate && !mark) return refuseKickoff(ctx.lead.brief && digestBrief(ctx.lead.brief.brief) !== candidate.briefDigest
        ? "APPROVAL_DIGEST_MISMATCH" : "APPROVAL_SCOPE_MISMATCH");
      if (mark && (ctx.lead.endedAt || (await approvalKickoff?.item(mark.itemId))?.flow?.replacement?.predecessorLeadId === agent.id)) {
        return refuseKickoff(mark.successorRunId && store.get(mark.successorRunId) ? "APPROVAL_USED" : "APPROVAL_SCOPE_MISMATCH");
      }
      const selectedId = mark ? (mark.authority?.kind === "approved" ? mark.authority.approvalId : undefined) : approvalId;
      const authorized = !!mark || approvalId !== undefined;
      if (mark && approvalId !== undefined && approvalId !== selectedId) return refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark);
      if (!allowsMode(ctx.effective, "team")) return authorized ? refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark) : fail(refusal(ctx));
      if (authorized && starting.has(agent.id)) return refuseKickoff("APPROVAL_SCOPE_MISMATCH");
      if (authorized) starting.add(agent.id);
      try {
        const pending = store.pendingBrief(agent.id);
        const deps = approvalKickoff;
        if (!pending) {
          if (selectedId !== undefined && deps) {
            const records = await deps.approvals.readApprovalRecords().catch(() => refuseKickoff("APPROVAL_UNREADABLE", mark));
            const record = records.find((record) => record.id === selectedId);
            return refuseKickoff(!record ? "APPROVAL_NOT_FOUND" : record.status === "used" ? "APPROVAL_USED"
              : record.status === "revoked" ? "APPROVAL_REVOKED" : "APPROVAL_SCOPE_MISMATCH", mark);
          }
          if (authorized) return refuseKickoff(mark?.successorRunId && store.get(mark.successorRunId) ? "APPROVAL_USED" : "APPROVAL_SCOPE_MISMATCH");
          return fail(`No brief is recorded. Finish intake: run ${L.brief} with the brief and task plan, show them to the user and end your turn; start the team after they confirm.`);
        }
        let visit: ApprovalFactoryVisit | undefined;
        const reservation = mark ? ctx.lead.factoryKickoff : undefined;
        if (reservation && (reservation.effectId !== mark!.effectId || reservation.run.approvalId !== selectedId)) {
          return refuseKickoff("APPROVAL_SCOPE_MISMATCH");
        }
        if (reservation) {
          const persisted = await store.readReservedRun(reservation.run.id);
          if (persisted) return refuseKickoff(persisted.itemId === mark!.itemId && persisted.leadAgentId === agent.id
            && (persisted.approvalId ?? undefined) === selectedId && persisted.createdAt === reservation.run.createdAt
            && isDeepStrictEqual(persisted.plan, reservation.run.plan) ? "APPROVAL_USED" : "APPROVAL_SCOPE_MISMATCH");
        }
        if (mark) visit = await selectedFactoryVisit(ctx, pending, mark);
        if (!authorized && (!userConfirmation || !(await userConfirmed(agent.id, pending, userConfirmation)))) {
          return fail(`userConfirmation must quote the user's reply to the brief recorded with ${L.brief}: a message they sent after you showed it. It does not match one. Show the user the brief, end your turn, and call this tool once they confirm. A request, or anything said before the brief, cannot confirm it.`);
        }
        let repo = ctx.lead.projectId;
        let workspaceId = ctx.lead.workspaceId;
        if (selectedId !== undefined) {
          if (!deps || !pending.plan) return refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark);
          if (!repo || !workspaceId) {
            const workspace = (await orca().listWorkspaces().catch(() => [])).find((row) => row.path === ctx.lead.path && (!repo || repo === row.projectId));
            repo = repo ?? workspace?.projectId ?? null;
            workspaceId = workspaceId ?? workspace?.id ?? null;
          }
          if (!repo || !workspaceId) return refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark);
        }
        if (pending.plan) {
          if (selectedId === undefined && !mark) {
            const digest = await readPlanDigest(ctx.lead.path, pending.plan.path).catch(() => null);
            if (digest !== pending.plan.digest) {
              if (authorized) return refuseKickoff(digest === null ? "APPROVAL_PLAN_UNREADABLE" : "APPROVAL_DIGEST_MISMATCH", mark);
              return fail(`The plan changed or could not be read: ${pending.plan.path}. Import it again, show the new brief, and get fresh confirmation.`);
            }
          }
          const unknown = pending.roles.find((name) => !ctx.team.roles.some((role) => role.name === name));
          if (unknown) return authorized ? refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark)
            : fail(`The plan's role "${unknown}" is no longer fixed on this team. Correct the plan and import it again.`);
        }
        const tasks = pending.tasks ?? [];
        const specs = teamSpecs(pending.plan ? { ...ctx, sessionRoles: [] } : ctx, pending.roles, tasks);
        if (typeof specs === "string") return authorized ? refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark) : fail(`${specs} Record the brief again with ${L.brief}.`);
        const prior = selectedId !== undefined ? store.leadRun(agent.id, true) : undefined;
        if (prior && !canEndRun(prior)) return refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark);
        const closing = selectedId === undefined && !mark ? await closeActive(agent.id) : null;
        if (closing?.error) return authorized ? refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark) : fail(closing.error);
        if (closing) await lockIfAuto(ctx, agent.id, "team");
        const full: Brief = { ...pending.brief, userConfirmation: selectedId !== undefined ? `Conductor approval ${selectedId}`
          : mark ? "Worker-held factory brief" : userConfirmation!.trim() };
        const plan = tasks.length ? tasks : specs.map((spec) => ({
          title: `${spec.name}: its part of the brief`,
          detail: `Do the part of the brief that falls to the ${spec.name} role. Split it into further tasks (${MEMBER_TOOLS.task}, action "add") when it is large.`,
          role: spec.name,
        }));
        const stamp = reservation?.run.createdAt ?? now();
        let run = createRun({ id: reservation?.run.id ?? mark?.successorRunId ?? store.newId(), leadAgentId: agent.id, workspaceId: workspaceId ?? ctx.workspaceId, mode: "team", title: full.title,
          reason: pending.reason, rounds: pending.rounds, brief: full, planApproval: pending.planApproval, plan: pending.plan, approvalId: selectedId, tabs: tabAliases(ctx.team),
          factoryLink: visit ? { ...ctx.lead.runLink, itemId: visit.itemId } : undefined, now: stamp });
        Object.assign(run, reservation ? { roleStart: reservation.run.roleStart } : snapshotRoleStarts(ctx.team));
        run.leadCreatedAt = reservation?.run.leadCreatedAt ?? ctx.lead.createdAt;
        if (reservation && run.roleStart === undefined) delete run.roleStart;
        if (repo && !visit) run.projectId = repo;
        if (ctx.lead.followUpOf && !visit) run.followUpOf = ctx.lead.followUpOf;
        if (visit) {
          run.factoryVisit = { blockId: visit.blockId, visitAt: visit.visitAt };
          if (mark?.authority?.kind === "retry" || mark?.authority?.kind === "replacement") run.factoryRetryId = mark.authority.authorizationId;
          if (mark?.restart) run.restart = mark.restart;
        }
        const board = addTasks(addPost(run, { author: "lead", agentId: agent.id, kind: "brief", text: briefText(full), to: [], files: [] }, stamp).run, plan, "lead", stamp);
        if (board.errors.length) return authorized ? refuseKickoff("APPROVAL_SCOPE_MISMATCH", mark) : fail(board.errors.join("\n"));
        const initial = initialTeamRoles(board.run, specs.map(({ name }) => name), sessionsOf(ctx.team).lazyStart);
        if (mark && initial.length && (!reservation || reservation.run.initialStaffing)) board.run.initialStaffing = initial;
        if (reservation && !isDeepStrictEqual(reservation.run, board.run)) return refuseKickoff("APPROVAL_SCOPE_MISMATCH");
        run = reservation?.run ?? board.run;
        if (mark && !reservation) await store.reserveFactoryKickoff(agent.id, candidate!, mark.effectId, run);
        // Put the staffing lock in place before the first durable publication can wake the sweep.
        const locks = specs.map((spec) => `${run.id}:${key(spec.name)}`);
        for (const lock of locks) staffing.add(lock);
        const lines: string[] = [];
        try {
          if (selectedId !== undefined && deps && repo) {
            const factoryGrant = mark?.planGate ? { itemId: mark.itemId, ...mark.planGate } : visit;
            const intent = { approvalId: selectedId, repo, workspaceRoot: ctx.lead.path, factoryGrant, run };
            let materialized: Run | ApprovalError | undefined;
            const record = reservation ? (await deps.approvals.readApprovalRecords()).find(({ id }) => id === selectedId) : undefined;
            if (record?.status === "used") {
              if (record.usedBy?.kind !== "kickoff" || record.usedBy.runId !== run.id) {
                if (mark) await deps.refusePlanStart?.(mark.itemId, mark.effectId, mark.visit, "APPROVAL_USED");
                return refuseKickoff("APPROVAL_USED");
              }
              // The exact terminal grant already owns this ID. Recover its stored payload, never consume again.
              await deps.approvals.recover(async (saved) => {
                const recovered = await materializeApprovalKickoff(store, saved, deps);
                if (saved.approvalId === selectedId && saved.run.id === run.id) materialized = recovered;
                return kickoffDisposition(recovered);
              });
              deps.kickoffChanged?.();
              if (!materialized) {
                if (mark) await deps.refusePlanStart?.(mark.itemId, mark.effectId, mark.visit, "APPROVAL_USED");
                return refuseKickoff("APPROVAL_USED");
              }
            } else {
              try {
                if (mark && deps.consumeFactoryPlan) await deps.consumeFactoryPlan(intent);
                else await deps.approvals.consumePlanApproval(intent);
              } catch (error) {
                if (mark && error instanceof ApprovalError) {
                  await deps.refreshGate?.(mark.itemId, error.code);
                  if (error.code === "APPROVAL_USED" || error.code === "APPROVAL_SCOPE_MISMATCH" || error.code === "APPROVAL_NOT_FOUND") {
                    await deps.refusePlanStart?.(mark.itemId, mark.effectId, mark.visit, error.code);
                  } else {
                    await deps.rejectContinuation?.(mark.itemId, mark.effectId, error.code);
                  }
                }
                throw error;
              } finally {
                deps.kickoffChanged?.();
              }
            }
            await lockIfAuto(ctx, agent.id, "team");
            if (!materialized) {
              materialized = await materializeApprovalKickoff(store, intent, deps);
              const status = kickoffDisposition(materialized);
              if (status !== "pending") {
                await deps.approvals.finishKickoff(selectedId, run.id, status);
                deps.kickoffChanged?.();
              }
            }
            if (materialized instanceof ApprovalError) throw materialized;
            run = materialized;
          } else {
            if (mark && pending.plan) {
              const digest = await readPlanDigest(ctx.lead.path, pending.plan.path).catch(() => null);
              if (digest !== pending.plan.digest) return refuseKickoff(digest === null ? "APPROVAL_PLAN_UNREADABLE" : "APPROVAL_DIGEST_MISMATCH", mark);
            }
            if (mark) await lockIfAuto(ctx, agent.id, "team");
            const held = mark ? initial : specs.filter(spec => spec.ui?.on && initial.includes(spec.name)).map(spec => spec.name);
            run = await store.create(held.length && !run.initialStaffing ? { ...run, initialStaffing: held } : run);
            if (!mark) await store.setPendingBrief(agent.id, null);
          }
          if (closing) await markSuperseded(closing.closedId, run.id);
          const roster = rosterOf(ctx, run, specs);
          // With lazy start, a role whose tasks all wait for others opens when its first task is ready (staff() does it).
          for (const spec of specs) {
            if (!initial.includes(spec.name)) {
              lines.push(`- ${spec.name}: starts when its first task is ready`);
              continue;
            }
            try {
              const started = await dispatchForRun(ctx, run, spec, P.teamKickoffPrompt(run, full, roster, spec, headerFor(spec)));
              if (!started) {
                lines.push(spec.ui?.on ? `- ${spec.name}: UI testing waits for app readiness or project availability` : `- ${spec.name}: staffing held until the factory can start members`);
                continue;
              }
              run = await store.mutate(run.id, (current) => upsertMember(staffedInitialRole(current, spec.name), { role: spec.name, agentId: started.agentId, title: started.title,
                task: "", skills: started.skills, skillsMissing: started.skillsMissing }, now()));
              lines.push(`- ${memberLine(started.title, spec)}: ${started.continued ? "continued" : "started"}`);
              if (started.note) lines.push(`  ${started.note}`);
              const attached = started.continued ? null : await attachWorker(ctx, run, started, spec);
              if (attached) lines.push(`  ${attached}`);
            } catch (error) {
              lines.push(`- ${spec.name}: not started: ${error instanceof Error ? error.message : String(error)}`);
            }
          }
        } finally {
          for (const lock of locks) staffing.delete(lock);
          void wakeResumedStaffing(run.id);
        }
        return ok([
          `Team run ${run.id} "${run.title}" started, ${run.rounds} round${run.rounds === 1 ? "" : "s"}${run.planApproval ? ", plans need your approval" : ""}. The brief is post #1 on the board.`,
          ...lines, "", taskBoardText(run, leadReadsOne), "",
          "End your turn now. The plugin hands open tasks to idle members, starts members for roles with work, runs the review round by itself, and messages you when a plan waits for you, a member writes to you or needs the user, and when the run has finished.",
        ].join("\n"), { runId: run.id, members: run.members.map(({ role, agentId, title }) => ({ role, agentId, title })) });
      } finally {
        if (authorized) starting.delete(agent.id);
      }
    },
  });

  const tasksTool = defineTool({
    name: L.tasks,
    title: "Manage the task board",
    description: "Team mode: add tasks, edit or reassign them (role), reopen a task (state todo; with feedback a done task goes back to its role), drop tasks, and approve or send back plans that wait for your approval. Members take open tasks; idle ones get them handed by the plugin.",
    input: z.object({
      add: z.array(z.object({
        title: z.string().min(1),
        detail: z.string().optional(),
        role: z.string().optional().describe("The role that should do it: a fixed or formed role, or a new job name such as tester (with candidate); omit for anyone"),
        candidate: z.string().optional().describe("For a new job name in role: the candidate that does it; the role is formed on it for this session"),
        after: z.array(z.union([z.number().int().min(1), z.string().min(1)])).optional().describe("Tasks it waits for: ids such as T2 (a bare 2 is T2), or the position of an earlier task in this add list, counted from 1"),
        files: z.array(z.string()).optional(),
      })).optional(),
      update: z.array(z.object({
        id: z.string().min(1),
        title: z.string().optional(),
        detail: z.string().optional(),
        role: z.string().nullable().optional().describe("Reassign to a role, or null for anyone"),
        candidate: z.string().optional().describe("For a new job name in role: the candidate that does it; the role is formed on it for this session"),
        state: z.enum(["todo", "dropped"]).optional().describe("todo reopens (a done task needs feedback); dropped cancels"),
        after: z.array(z.union([z.number().int().min(1), z.string().min(1)])).optional().describe("Ids of earlier tasks it waits for, such as T2 (2 means T2)"),
        files: z.array(z.string()).optional().describe("Replace the full file list; [] clears it"),
        feedback: z.string().optional().describe("Why it is reopened or reassigned; the next owner reads it"),
      })).optional(),
      review: z.array(z.object({
        id: z.string().min(1),
        approve: z.boolean(),
        feedback: z.string().optional().describe("Required when sending a plan back"),
      })).optional(),
      startNow: z.array(z.string().min(1)).optional().describe("Release these roles' start conditions"),
      accept: z.array(z.string().min(1)).optional().describe("Accept completed task IDs"),
    }),
    async execute({ add, update, review, startNow = [], accept }, { agent }) {
      const ctx = await leadContext(agent);
      const run = leadTeamRun(agent.id);
      if (!run || run.status !== "active") return fail(`There is no team run in progress. Start one with ${L.kickoff} after intake.`);
      const anyone = (role: string) => key(role) === "anyone";
      // Every role these changes name is checked first; new job names are formed on their candidates.
      const named = [...(add ?? []), ...(update ?? [])].filter((entry): entry is typeof entry & { role: string } => typeof entry.role === "string" && entry.role.trim() !== "" && !anyone(entry.role));
      const resolved = jobRoles(ctx, named);
      if (typeof resolved === "string") return fail(resolved);
      const helperRole = named.find((entry) => roleSpec(resolved.ctx, entry.role)?.name === HELPER);
      if (helperRole) return fail(unknownRole(ctx, helperRole.role));
      const releases = startNow.map((name) => roleSpec(resolved.ctx, name)?.name);
      const unknown = releases.indexOf(undefined);
      if (unknown !== -1) return fail(unknownRole(ctx, startNow[unknown]!));
      if (resolved.formed.length) await store.setSessionRoles(agent.id, resolved.ctx.sessionRoles);
      // Tasks name the role as it is spelled where it was made.
      const roleName = (role: string) => roleSpec(resolved.ctx, role)?.name ?? role;
      const errors: string[] = [];
      let fileUpdateFailed = false;
      let changed = false;
      await store.mutate(run.id, (current) => {
        if (current.status !== "active") {
          errors.push("The run has closed.");
          return current;
        }
        let state = current;
        if (add?.length) {
          const result = addTasks(state, add.map(({ candidate: _candidate, ...task }) => ({ ...task, role: task.role && !anyone(task.role) ? roleName(task.role) : null })), "lead", now());
          errors.push(...result.errors);
          state = result.run;
        }
        for (const { candidate: _candidate, ...change } of update ?? []) {
          const before = taskOf(state, change.id);
          const reopeningDone = before?.state === "done" && change.state === "todo";
          const replacingFiles = change.files !== undefined;
          const stamp = now();
          // Without a file replacement, the reopen still takes effect if an optional edit fails.
          if (reopeningDone && !replacingFiles) {
            const reopened = rejectTask(state, change.id, change.feedback ?? "", stamp);
            if (reopened.error) {
              errors.push(reopened.error);
              continue;
            }
            state = reopened.run;
          }
          let result = updateTasks(state, [reopeningDone
            ? { ...change, state: undefined, feedback: undefined }
            : { ...change, role: change.role === undefined ? undefined : change.role && !anyone(change.role) ? roleName(change.role) : null }
          ], stamp);
          if (reopeningDone && replacingFiles && !result.errors.length) {
            const reopened = rejectTask(result.run, change.id, change.feedback ?? "", stamp);
            result = { run: reopened.run, errors: reopened.error ? [reopened.error] : [] };
          }
          if (result.errors.length) {
            errors.push(...result.errors);
            fileUpdateFailed ||= replacingFiles;
            continue;
          }
          state = result.run;
          // A member that loses a task it is working on is told, so it stops instead of doing it twice.
          const after = taskOf(state, change.id);
          if (before?.state === "doing" && before.owner && before.ownerTitle && after?.owner !== before.owner) {
            const reason = change.feedback ? ` (${change.feedback.trim()})` : "";
            const text = `${before.id} "${before.title}": the lead ${after?.state === "dropped" ? "dropped it" : "took it off you"}${reason}. Stop working on it.`;
            state = addPost(state, { author: "lead", agentId: agent.id, kind: "note", text, to: [before.ownerTitle], files: [] }, now()).run;
          } else if (replacingFiles && before?.state === "doing" && before.owner && before.ownerTitle && after) {
            // A member that keeps its task still has the old list in its prompt, and may lose claims others can now take.
            const added = after.files.filter((path) => !before.files.includes(path));
            const dropped = before.files.filter((path) => !after.files.includes(path));
            if (added.length || dropped.length) {
              const held = new Set(state.claims.filter((claim) => claim.agentId === before.owner).map((claim) => claim.path));
              const released = dropped.filter((path) => !held.has(path));
              const show = (paths: readonly string[]) => paths.map((path) => path || ".").join(", ");
              const text = `${before.id} "${before.title}": the lead changed its files. Files now (claimed for you): ${show(after.files) || "none"}.${released.length ? ` No longer claimed for you: ${show(released)}. Stop editing them unless they are inside a file or folder you still hold.` : ""}`;
              state = addPost(state, { author: "lead", agentId: agent.id, kind: "note", text, to: [before.ownerTitle], files: [] }, now()).run;
            }
          }
        }
        if (accept?.length) {
          const result = acceptTasks(state, accept, now());
          state = result.run;
          errors.push(...result.errors);
        }
        state = releaseRoleStarts(state, releases as string[], agent.id);
        // A verdict reaches its owner through the plugin: the next tool result of a working owner, or a wake-up when idle.
        for (const verdict of review ?? []) {
          const result = reviewPlan(state, verdict.id, verdict.approve, verdict.feedback ?? "", now());
          if (result.error) errors.push(result.error);
          else {
            state = result.run;
            if (verdict.approve && result.task) {
              const { id, title, updatedAt } = result.task;
              state = { ...state, planVoteOutbox: [...(state.planVoteOutbox ?? []), {
                operationId: `plan-vote:${run.id}:${id}:${randomUUID()}`, taskId: id, title,
                at: updatedAt, projectId: state.projectId ?? ctx.lead.projectId,
              }] };
            }
          }
        }
        changed = state !== current;
        return state;
      });
      let voteWarning: string | undefined;
      if (review?.length) {
        try {
          await store.flushPlanVotes(run.id);
        } catch (error) {
          voteWarning = `Plan votes were saved, but their activity events are pending: ${String(error)}`;
          orca().orca.log(`[conductor] ${run.id}: ${voteWarning}`);
        }
      }
      if (!fileUpdateFailed || changed) await advance(run.id);
      const latest = store.get(run.id)!;
      return leadMail(agent.id, (fileUpdateFailed ? fail : ok)([
        errors.length ? `Some changes were not made:\n${errors.map((error) => `- ${error}`).join("\n")}\n${changed ? "The other changes were saved; do not send them again.\n" : ""}` : "Done.",
        ...(voteWarning ? [voteWarning] : []),
        taskBoardText(latest, leadReadsOne),
        "",
        "End your turn; the plugin messages you when the members have reported.",
      ].join("\n")));
    },
  });

  const broadcastTool = defineTool({
    name: L.broadcast,
    title: "Post to the team",
    description: "Team mode: post a message from you on the board and send it to the members (all, or the given roles). Use it to settle a contradiction or answer a question; members that finished go back to work on it.",
    input: z.object({
      message: z.string().min(1),
      roles: z.array(z.string().min(1)).optional().describe("Only these roles; every member of the run when omitted"),
    }),
    async execute({ message, roles }, { agent }) {
      await leadContext(agent);
      const run = leadTeamRun(agent.id);
      if (!run) return fail(`There is no team run. Start one with ${L.kickoff} after intake.`);
      const wanted = roles?.length ? new Set(roles.map((role) => key(homeRole(run, role) ?? role))) : null;
      const targets = run.members.filter((member) => member.state !== "failed" && !member.retired && !memberLimitPending(member) && (!wanted || wanted.has(key(member.role))));
      if (!targets.length) return fail(`No member of run ${run.id} matches ${roles?.join(", ")}.`);
      let posted = 0;
      let next = await store.mutate(run.id, (current) => {
        const result = addPost({ ...current, status: "active" }, { author: "lead", agentId: agent.id, kind: "note", text: message, to: roles?.length ? roles : [TO_ALL], files: [] }, now());
        posted = result.post.seq;
        return result.run;
      });
      const idle: RunMember[] = [];
      for (const member of targets) {
        // Only an idle member is woken, and its state follows only a send that went through, so no turn is interrupted.
        const unread = inboxOf(store.get(run.id)!, member.agentId);
        const sent = await sendIfIdle(member.agentId, P.mentionPrompt(next, unread.length ? unread : next.posts.filter((post) => post.seq === posted))).catch(() => false);
        if (!sent) continue;
        idle.push(member);
        next = await store.mutate(run.id, (current) => markInbox(wakeMembers(current, [member.agentId], now()), member.agentId, Math.max(posted, unread.at(-1)?.seq ?? 0), now()));
      }
      const running = targets.filter((member) => !idle.includes(member));
      return leadMail(agent.id, ok([
        `Posted on the board of run ${run.id} (round ${next.round} of ${next.rounds}).`,
        idle.length ? `Sent to: ${idle.map((member) => member.title).join(", ")}.` : "",
        running.length ? `Still working, it reaches them with their next tool result: ${running.map((member) => member.title).join(", ")}.` : "",
        "End your turn; the plugin messages you when they answer or report.",
      ].filter(Boolean).join("\n")));
    },
  });

  const sendTool = defineTool({
    name: L.send,
    title: "Message a member",
    description: "Send a follow-up to one member of the current run, for example to fix an incomplete result. The member must have finished its turn.",
    input: z.object({
      role: z.string().optional().describe("The member's role"),
      agentId: z.string().optional().describe("The member's agent id, when several members share a role"),
      message: z.string().min(1),
    }),
    async execute({ role, agentId, message }, { agent }) {
      const ctx = await leadContext(agent);
      const run = store.leadRun(agent.id, false);
      if (!run) return fail(`There is no run yet. Use ${L.delegate} or ${L.kickoff}.`);
      const member = agentId ? memberOf(run, agentId) : [...run.members].reverse().find((entry) => role !== undefined && servesRole(run, entry.role, role) && !entry.retired);
      if (!member) return fail(`No member of run ${run.id} matches ${agentId ?? role ?? "(no role or agentId given)"}. Members: ${run.members.map((entry) => memberName(entry)).join(", ")}.`);
      if (!(await isIdleAgent(member.agentId, ctx.lead.workspaceId))) return fail(`${member.title} is still working: end your turn and send it once it has reported (the plugin tells you), so the message doesn't interrupt it. In team mode, a board post reaches it in its next command output.`);
      if (member.limit && (member.retired || memberLimitPending(member))) return fail(`${member.title} cannot receive messages while its usage limit is in effect.`);
      const spec = roleSpec(ctx, member.role, run);
      if (run.mode === "team") {
        let posted = 0;
        const withPost = await store.mutate(run.id, (current) => {
          const result = addPost({ ...current, status: "active" }, { author: "lead", agentId: agent.id, kind: "note", text: message, to: [member.title], files: [] }, now());
          posted = result.post.seq;
          return result.run;
        });
        const unread = inboxOf(withPost, member.agentId);
        const sent = await sendIfIdle(member.agentId, P.mentionPrompt(withPost, unread)).catch(() => false);
        if (!sent) return leadMail(agent.id, fail(`${member.title} just started working; it gets your message with its next tool result.`));
        await store.mutate(run.id, (current) => markInbox(wakeMembers(current, [member.agentId], now()), member.agentId, Math.max(posted, unread.at(-1)?.seq ?? 0), now()));
      } else {
        const header = spec?.ui?.on ? P.currentCapabilityAdvice(await withUiCapabilities(run, spec)) : spec ? headerFor(spec) : "";
        const sent = await sendIfIdle(member.agentId, P.delegationTaskPrompt(run, header ? `${header}\n\n${message}` : message)).catch(() => false);
        if (!sent) return leadMail(agent.id, fail(`${member.title} just started working: end your turn and send it once it has reported.`));
        await store.mutate(run.id, (current) => {
          const batch = startBatch({ ...current, status: "active" }, now());
          // A follow-up is a packet of its own for one member, in the member's existing context.
          const opened = addBatch(batch, { title: excerpt(message.split("\n").find((line) => line.trim()) ?? message, 60), reason: "", warnings: [], followUp: true }, now());
          return mirrorTask(updateMember(opened, member.agentId, { state: "working", collected: false, task: message, dispatchedAt: now() }, now()), member.role, member.agentId, member.title, message);
        });
        if (spec) await store.log(run.id, [contextEvent(member.agentId, spec, true, member.title)]);
      }
      return leadMail(agent.id, ok(`Sent to ${member.title}. End your turn; the plugin messages you when it reports.`));
    },
  });

  const askOwnerTool = defineTool({
    name: L.askOwner,
    title: "Ask the owner a question",
    description: "Ask the owner (the user you work for) something only they can decide, such as a file outside the plan or a change of scope. The question ends their `orca-conductor wait` at once, also while members work, and shows in `status` until they answer. Put all you need to know in one question: a new one replaces the open one. Members can't ask; they go through you.",
    input: z.object({
      question: z.string().trim().min(1).max(4000).optional().describe("The question, with the options and your recommendation when there are any"),
      answered: z.literal(true).optional().describe("Instead of a question: withdraw the open one, because it was answered another way or no longer matters"),
    }),
    async execute({ question, answered }, { agent }) {
      await leadContext(agent);
      if (!question === !answered) return fail("Give either question or answered: true.");
      const open = store.ownerQuestion(agent.id);
      if (!question) {
        if (!open) return leadMail(agent.id, ok("No question is open."));
        await store.clearOwnerQuestion(agent.id, open.id);
        return leadMail(agent.id, ok("The question is closed."));
      }
      const chat = await chatSnapshot(agent.id);
      await store.setOwnerQuestion(agent.id, { id: randomUUID(), text: question, at: now(), runId: store.leadRun(agent.id, true)?.id ?? null, ...(chat ? { chat } : {}) });
      return leadMail(agent.id, ok(`Asked the owner.${open ? ` This replaces your open question: "${excerpt(open.text, 200)}".` : ""} Repeat the question in your reply and end your turn; the answer comes as the owner's next message. When you have it, run ${L.askOwner} '{"answered":true}' if ${L.status} still shows the question. Members keep working meanwhile.`));
    },
  });

  // The lead never waits in this command: it ends its turn, and the plugin messages it when the run needs it (see
  // nextStep). The command only collects what has come in, so the lead's session isn't held up while members work.
  const waitTool = defineTool({
    name: L.wait,
    title: "Collect the team's results",
    description: "Returns at once with what has come in: members' results, messages to you, plans waiting for your approval, members that need the user. Never wait for members in a command: after you act, end your turn, and the plugin messages you when every member has finished, a plan waits, a member writes to you or needs the user.",
    // Older leads may still pass a timeout; it is ignored.
    input: z.object({ timeoutSeconds: z.number().optional().describe("Ignored: this command returns at once") }),
    async execute(_input, { agent }) {
      const ctx = await leadContext(agent);
      const first = store.leadRun(agent.id, false);
      if (!first) return fail(`There is no run yet. Use ${L.delegate} or ${L.kickoff}.`);
      // Catch up on members whose turn end was missed meanwhile (for example while the plugin reloaded), once.
      if (first.members.some((member) => member.state === "working" || member.state === "attention")) await reconcile(first.id).catch((error) => logFailure(`[conductor] reconcile ${first.id} failed`, error));
      // A run isn't finished while the plugin is starting members for roles that have work.
      const finished = (run: Run) => runFinished(run) && !isStaffing(run.id) && (run.mode !== "team" || !staffableRoles(ctx, run).length);
      const run = store.get(first.id)!;
      const final = finished(run);
      const { text, readSeq } = resultsText(run);
      await store.mutate(run.id, (current) => ({ ...markCollected(current, now(), readSeq), notifiedRound: final ? Math.max(current.notifiedRound, current.round) : current.notifiedRound }));
      const endTurn = "End your turn now; the plugin messages you when the run needs you.";
      const stalled = P.stalledLine(run);
      const head = final
        ? run.mode === "team"
          ? "The team run has finished. Check the done tasks against the brief's acceptance criteria, send back what misses them, and report to the user." + (stalled ? `\n${stalled}` : "")
          : "Every member has finished."
        : pendingPlans(run).length
          ? `Plans wait for your approval: review them with ${L.tasks}, then end your turn.`
          : run.members.some((member) => member.state === "attention")
            ? `A member needs the user (a permission prompt or an error): tell the user which one. ${endTurn}`
            : `Members are still working. ${endTurn}`;
      return leadMail(agent.id, ok(`${head}\n\n${text}`, { runId: run.id, final, members: run.members.map(({ role, title, state }) => ({ role, title, state })) }));
    },
  });

  const boardTool = defineTool({
    name: L.board,
    title: "Read the team board",
    description: "Team mode: read the shared board of the current team run: the task board, the brief and every member's posts. With task, one task in full: its detail, whole result, plan and feedback.",
    input: z.object({
      since: z.number().int().min(0).optional().describe("Only posts after this number"),
      task: z.string().min(1).optional().describe("A task id such as T1: show that task in full instead of the board"),
    }),
    async execute({ since, task }, { agent }) {
      await leadContext(agent);
      const run = leadTeamRun(agent.id);
      if (!run) return fail("There is no team run.");
      if (task) return leadMail(agent.id, oneTask(run, task));
      const page = boardPage(run, since ?? 0, BOARD_LIMIT);
      await store.mutate(run.id, (current) => ({ ...current, leadReadSeq: Math.max(current.leadReadSeq, page.lastSeq) }));
      return leadMail(agent.id, ok(`${runSummary(run, leadReadsOne)}\n\n${page.text}`));
    },
  });

  const closeTool = defineTool({
    name: L.close,
    title: "Close the run",
    description: "End the current run once the user accepted its result: it is closed, file claims are released, and with closeMembers the members' terminals are closed. A new run also closes the previous one.",
    input: z.object({
      closeMembers: z.boolean().optional().describe("Close the members' terminals; they are started again when needed"),
      archiveMembers: z.boolean().optional().describe("Same as closeMembers"),
      note: z.string().optional().describe("A closing note for the board; required to override the outcome"),
      outcome: z.enum(RUN_OUTCOMES).optional().describe("Override the outcome derived from the task board"),
      criteria: z.array(z.object({ index: z.number().int().min(1), met: z.boolean().nullable(), evidence: z.string().max(200) })).optional()
        .describe("Acceptance verdicts by one-based criterion number. Use met: null when it was not checked."),
    }),
    async execute({ closeMembers, archiveMembers: legacyArchive, note, outcome, criteria }, { agent }) {
      const archiveMembers = closeMembers ?? legacyArchive;
      const closingNote = cutText(note?.trim() ?? "", 4000);
      if (outcome && !closingNote) return fail("Give a note saying why the outcome differs.");
      const { lead } = await leadContext(agent);
      const active = store.leadRun(agent.id, true);
      if (!active) return ok("No run is in progress.");
      // The owner merges a factory item from its commits, so a stage is not done while its work is only on disk.
      if (lead.factory && !isReleaseStage(lead.factory) && canEndRun(active) && (outcome ?? deriveOutcome(active)) === "done") {
        const uncommitted = uncommittedText(await readWorktreeWork(lead.path));
        if (uncommitted) return fail(`${uncommitted} Commit the stage's work on this worktree's branch, then close again. Remove only files this stage created by mistake. Never commit secrets: if a file is not this stage's, leave it, tell the owner and close as partial with a note.`);
      }
      const run = await store.mutate(active.id, (current) => {
        if (current.status === "closed" || !canEndRun(current)) return current;
        const at = now();
        const noted = closingNote && current.mode === "team" ? addPost(current, { author: "lead", agentId: agent.id, kind: "note", text: closingNote, to: [], files: [] }, at).run : current;
        const seen = new Set<number>();
        const acceptanceCount = current.brief?.acceptance.length ?? 0;
        const verdicts = criteria?.filter(({ index }) => {
          if (index > acceptanceCount || seen.has(index)) return false;
          seen.add(index);
          return true;
        }) ?? [];
        return { ...endRun(noted, { endReason: "lead-closed", now: at, lead: outcome ? { outcome, note: closingNote } : undefined }), closingNote, criteria: verdicts };
      });
      if (run.stop) return fail("The run is stopping or has been stopped.");
      if (run.status === "active") {
        if (factoryStaffingInFlight(run)) return fail("Members are still starting. Wait for staffing to finish.");
        return fail(`${workingMembers(run).map((member) => member.title).join(", ")} still work: end your turn until they report (the plugin tells you).`);
      }
      let archived = 0;
      let stopped = 0;
      if (archiveMembers) {
        for (const member of run.members) {
          const result = await closeMemberTab(run.id, member.agentId, false);
          if (result.closed) archived += 1;
          if (result.stopped) stopped += 1;
        }
      }
      const open = run.tasks.filter((task) => task.state === "todo" || task.state === "doing");
      const ids = open.map((task) => task.id).join(", ");
      const stoppedNote = (` Stopped ${stopped} member worker${stopped === 1 ? "" : "s"} in Orca.`);
      const recorded = ` Outcome: ${run.outcome}${run.outcomeBy === "lead" ? ` (derived: ${run.derivedOutcome})` : ""}.`;
      return ok(`Closed run ${run.id} "${run.title}".${recorded}${archiveMembers ? ` Closed ${archived} member terminal${archived === 1 ? "" : "s"}.${stopped ? stoppedNote : ""}` : ""}${open.length ? ` ${open.length} task${open.length === 1 ? " was" : "s were"} still open: ${ids}.` : ""}`);
    },
  });

  // ----- Member tools

  const readTool = defineTool({
    name: MEMBER_TOOLS.read,
    title: "Read the team board",
    description: "Read your team run's shared board: the brief the user agreed, the task board, claimed files and every member's posts. With task, one task in full: its detail, whole result, plan and feedback.",
    input: z.object({
      since: z.number().int().min(0).optional().describe("Only posts after this number; all posts and the brief when omitted"),
      task: z.string().min(1).optional().describe("A task id such as T1: show that task in full instead of the board"),
    }),
    async execute({ since, task }, { agent }) {
      await store.load();
      const found = await memberTeamRun(agent.id);
      if (!found) return fail(notInTeam);
      const { run, member } = found;
      if (task) return withMail(run.id, agent.id, oneTask(run, task));
      const claims = run.claims.length ? `\n\nClaimed paths: ${run.claims.map((claim) => `${claim.path || "."} (${claim.role})`).join(", ")}` : "";
      const page = boardPage(run, since ?? 0, BOARD_LIMIT);
      const ready = run.tasks.filter((task) => taskReady(run, task) && mayTake(member, task, run)).map((task) => task.id);
      await store.mutate(run.id, (current) => markInbox(updateMember(current, agent.id, { readSeq: Math.max(memberOf(current, agent.id)?.readSeq ?? 0, page.lastSeq) }, now()), agent.id, page.lastSeq, now()));
      return withMail(run.id, agent.id, ok([
        `Team run ${run.id}, round ${run.round} of ${run.rounds}. You are ${key(member.title) === key(member.role) ? `the ${member.role} member` : memberName(member)}.` + (member.retired ? " You were replaced in this run: take no more tasks." : ""),
        "",
        taskBoardText(run, memberReadsOne),
        ready.length ? `Ready for you: ${ready.join(", ")}.` : "No task is ready for you.",
        "",
        page.text + claims,
      ].join("\n")));
    },
  });

  const postTool = defineTool({
    name: MEMBER_TOOLS.post,
    title: "Post to the team board",
    description: `Post on your team run's shared board. Kinds: update (a decision others depend on), finding (a problem in someone's work), question (set "to"), answer, done (your part is finished: what changed and how you checked it). Address roles, "lead" or "${TO_ALL}" with "to"; addressed members get it in their next tool result, and are woken when idle.`,
    input: z.object({
      kind: z.enum(MEMBER_POST_KINDS),
      text: z.string().min(1),
      to: z.array(z.string().min(1)).optional().describe(`Role names, a member's title, "lead", or "${TO_ALL}"`),
      files: z.array(z.string().min(1)).optional().describe("Files the post is about"),
    }),
    async execute({ kind, text, to, files }, { agent }) {
      await store.load();
      const found = await memberTeamRun(agent.id);
      if (!found) return fail(notInTeam);
      const { member } = found;
      const recipients = [...new Set((to ?? []).map((name) => name.trim()).filter(Boolean))];
      let posted = 0;
      const run = await store.mutate(found.run.id, (current) => {
        if (kind === "done" && memberLimitPending(memberOf(current, agent.id))) return current;
        const result = addPost(current, { author: member.role, agentId: agent.id, kind, text, to: recipients, files: files ?? [] }, now());
        posted = result.post.seq;
        return result.run;
      });
      if (!posted) return withMail(run.id, agent.id, fail(LIMIT_CLAIMS_HELD));
      const notes: string[] = [];
      const everyone = recipients.some((name) => key(name) === TO_ALL);
      if (recipients.some((name) => key(name) === "lead")) {
        // The plugin wakes an idle lead with it (and keeps trying while it's busy); a busy one also gets it in its output.
        await advance(run.id).catch((error) => logFailure(`[conductor] telling the lead of ${run.id}`, error));
        const told = (store.get(run.id)?.leadInboxSeq ?? 0) >= posted;
        notes.push(told ? "The lead was told." : "The lead gets it as soon as it is free.");
      }
      const targets = run.members.filter((entry) => entry.agentId !== agent.id && !entry.retired && !memberLimitPending(entry) && entry.state !== "failed" && (everyone || recipients.some((name) => servesRole(run, entry.role, name) || key(name) === key(entry.title))));
      for (const name of recipients) {
        if (key(name) !== "lead" && key(name) !== TO_ALL && !run.members.some((entry) => servesRole(run, entry.role, name) || key(entry.title) === key(name))) notes.push(`No member of this run has the role or title "${name}".`);
      }
      for (const target of targets) {
        if (target.state === "working" || target.state === "attention") {
          notes.push(`${target.title} gets it with its next tool result.`);
        } else if (target.state === "done" && target.nudges < MAX_NUDGES && run.status === "active") {
          const unread = inboxOf(store.get(run.id)!, target.agentId);
          const sent = await sendIfIdle(target.agentId, P.mentionPrompt(run, unread)).catch(() => false);
          if (sent) await store.mutate(run.id, (current) => markInbox(updateMember(current, target.agentId, { state: "working", nudges: target.nudges + 1, collected: false, dispatchedAt: now() }, now()), target.agentId, unread.at(-1)?.seq ?? posted, now()));
          notes.push(sent ? `${target.title} was woken to answer.` : `${target.title} will see it on the board.`);
        } else {
          notes.push(`${target.title} will see it on the board.`);
        }
      }
      return withMail(run.id, agent.id, ok([`Posted #${posted}.`, ...notes, kind === "done" ? "Your claims are released. End your turn now unless a task is ready for you." : ""].filter(Boolean).join(" ")));
    },
  });

  const claimTool = defineTool({
    name: MEMBER_TOOLS.claim,
    title: "Claim files",
    description: "Claim the files or folders you are about to edit, so no other member edits them at the same time; or release them. Nothing is claimed when another member holds an overlapping path. Claiming a task already claims its files.",
    input: z.object({
      paths: z.array(z.string()).min(1).describe('Repository-relative files or folders; "." is the whole repository'),
      release: z.boolean().optional().describe("Release these paths instead of claiming them"),
    }),
    async execute({ paths, release }, { agent }) {
      await store.load();
      const found = await memberTeamRun(agent.id);
      if (!found) return fail(notInTeam);
      if (release) {
        let fenced = false;
        await store.mutate(found.run.id, (current) => {
          fenced = memberLimitPending(memberOf(current, agent.id));
          return fenced ? current : releaseClaims(current, agent.id, paths);
        });
        return withMail(found.run.id, agent.id, fenced ? fail(LIMIT_CLAIMS_HELD) : ok(`Released ${paths.join(", ")}.`));
      }
      let conflicts: ReturnType<typeof claimPaths>["conflicts"] = [];
      await store.mutate(found.run.id, (current) => {
        const result = claimPaths(current, agent.id, paths, now());
        conflicts = result.conflicts;
        return result.run;
      });
      if (conflicts.length) {
        await store.log(found.run.id, [{ component: "claims", action: "conflict", direction: "in", from: agent.id, to: [...new Set(conflicts.map((conflict) => conflict.heldBy))], subject: conflicts.map((conflict) => conflict.path).join(", "), note: conflicts.map((conflict) => `${conflict.held} (${conflict.heldBy})`).join(", ") }]);
        return withMail(found.run.id, agent.id, fail(`Nothing claimed: ${conflicts.map((conflict) => `${conflict.path} overlaps ${conflict.held}, held by ${conflict.heldBy}`).join("; ")}. Ask them on the board (${MEMBER_TOOLS.post} kind "question" with "to") instead of editing it.`));
      }
      return withMail(found.run.id, agent.id, ok(`Claimed ${paths.join(", ")}. Your claims are released when you post "done" or your turn ends.`));
    },
  });

  const evidenceTool = defineTool({
    name: MEMBER_TOOLS.evidence,
    title: "Add UI evidence or check readiness",
    description: EVIDENCE_USAGE,
    input: evidenceInput,
    async execute(input, { agent }) {
      const run = store.memberRun(agent.id);
      if (!run || run.mode !== "team") return fail(notInTeam);
      if (!uiMember(run, agent.id)) return fail(noUi);
      if (input.action === "add" && !boundUiTask(run, agent.id, input.attempt)) return fail(staleUi);
      const settings = await uiSettings(run);
      const blocked = await uiReadiness(run, agent.id);
      if (input.action === "status") return ok(blocked ?? (settings.app.address ? "App ready." : "App not managed."));
      if (blocked) return fail(blocked);
      const lead = store.lead(run.leadAgentId);
      const projectId = run.projectId ?? lead?.projectId;
      if (!projectId || !lead) return fail("Could not resolve the project for UI testing.");
      const publish = await evidence.stage(input, lead.path);
      let added: string | undefined;
      let refusal = staleUi;
      await store.mutate(run.id, async current => {
        const task = boundUiTask(current, agent.id, input.attempt);
        const member = uiMember(current, agent.id);
        if (!task?.uiAssignment || !member || current.createdAt !== run.createdAt
          || store.lead(current.leadAgentId)?.path !== lead.path) return current;
        if (!uiApp?.ready(current.id)) { refusal = notReadyUi; return current; }
        const item = await publish({ projectId, runId: run.id, taskId: task.id, check: task.uiAssignment.check,
          role: member.role, worktree: lead.path, settings });
        added = item.id;
        const ledger = uiLedger(current);
        const operationId = `evidence-added:${run.id}:${item.id}`;
        if (ledger.outbox.some(entry => entry.operationId === operationId) || current.evidencePublished?.includes(item.id)) return current;
        const intent = { operationId, at: item.addedAt, event: { projectId, runId: current.id, itemId: current.itemId,
          kind: "team", action: "evidence-added", actor: member.role, text: `Evidence added: ${item.label}`,
          data: { taskId: task.id, check: item.check } } } as const;
        const tasks = task.uiCheck ? current.tasks.map(row => row === task && row.uiCheck
          ? { ...row, uiCheck: { ...row.uiCheck, evidenceCount: row.uiCheck.evidenceCount + 1 } } : row) : current.tasks;
        return { ...current, tasks, evidencePublished: [...current.evidencePublished ?? [], item.id],
          uiLedger: { ...ledger, outbox: [...ledger.outbox, intent] } };
      });
      return added ? ok(`Evidence added: ${added}`) : fail(refusal);
    },
  });

  const taskTool = defineTool({
    name: MEMBER_TOOLS.task,
    title: "Work with the task board",
    description: 'Your team run\'s task board. action "claim": take a ready task (the given id, or the next ready one for you); "done": finish your task with a result (what you changed and how you checked it); "release": put your task back; "add": add a task for work you found (title, detail, role, after, files); "plan": submit your plan for a task when the run needs plan approval; "reject": send another member\'s done task back to its role with a reason (review); "show": one task in full (id), with its whole result.',
    input: z.object({
      action: z.enum(["claim", "done", "release", "add", "plan", "reject", "show"]),
      attempt: z.string().optional().describe("For UI done: the original assignment binding"),
      id: z.string().optional().describe("The task, such as T3"),
      result: z.string().optional().describe('For "done": what you changed and how you checked it'),
      verdict: z.enum(["pass", "fail"]).optional().describe('For "done": the check result'),
      text: z.string().optional().describe('For "plan": what you will change and how you will check it'),
      reason: z.string().optional().describe('For "reject": what is wrong'),
      title: z.string().optional().describe('For "add"'),
      detail: z.string().optional().describe('For "add": what done means'),
      role: z.string().optional().describe('For "add": the role that should do it; omit for anyone'),
      after: z.array(z.union([z.number().int().min(1), z.string().min(1)])).optional().describe('For "add": ids of tasks it waits for, such as T2'),
      files: z.array(z.string()).optional().describe('For "add": paths it will change'),
    }),
    async execute(input, { agent }) {
      await store.load();
      const found = await memberTeamRun(agent.id, input.action !== "done" || (!input.attempt && !store.member(agent.id)?.uiLaunch));
      if (!found) return fail(notInTeam);
      const { member } = found;
      const runId = found.run.id;
      const need = (value: string | undefined, what: string) => (value?.trim() ? null : `Give ${what}.`);
      if ((input.action === "claim" || input.action === "done") && store.member(agent.id)?.uiLaunch) {
        if (!uiMember(found.run, agent.id)) return fail(noUi);
        if (input.action === "done") {
          const bound = boundUiTask(found.run, agent.id, input.attempt);
          if (!bound || bound.state !== "doing" || bound.id !== input.id?.toUpperCase()) return fail(staleUi);
        }
        const blocked = await uiReadiness(found.run, agent.id);
        if (blocked) return fail(blocked);
      }
      let error: string | undefined;
      let reply = "";
      if (input.action === "show") {
        const missing = need(input.id, "the task's id");
        return withMail(runId, agent.id, missing ? fail(missing) : oneTask(found.run, input.id!));
      }
      if (input.action === "claim") {
        if (member.retired) return withMail(runId, agent.id, fail("You were replaced in this run; take no more tasks. End your turn."));
        let task: BoardTask | undefined;
        await store.mutate(runId, (current) => {
          if (!mayDispatchUi(current, member)) { error = "App not ready."; return current; }
          const result = claimTask(current, agent.id, input.id, now());
          error = result.error;
          const next = bindUiAssignments(current, result.run);
          task = result.task && taskOf(next, result.task.id);
          return next;
        });
        if (task) {
          reply = [
            `${task.id} is yours: ${task.title}`,
            task.uiAssignment ? `UI attempt binding: ${task.uiAssignment.binding}` : "",
            task.detail,
            task.files.length ? `Files (claimed for you): ${task.files.join(", ")}` : "",
            task.feedback ? `Sent back before: ${task.feedback}` : "",
            found.run.planApproval ? `Submit your plan (action "plan") and end your turn; work once it is approved.` : `When it is finished, mark it done (action "done").`,
          ].filter(Boolean).join("\n");
        }
      } else if (input.action === "done") {
        error = need(input.id, "the task id") ?? need(input.result, "a result: what you changed and how you checked it") ?? undefined;
        let held = false;
        if (!error) await store.mutate(runId, async (current) => {
          if (memberLimitPending(memberOf(current, agent.id))) {
            error = LIMIT_CLAIMS_HELD;
            return current;
          }
          const owned = taskOf(current, input.id!);
          if (owned?.uiAssignment || store.member(agent.id)?.uiLaunch || input.attempt !== undefined) {
            if (!owned || owned.state !== "doing" || owned.uiAssignment?.addOnly || boundUiTask(current, agent.id, input.attempt) !== owned) {
              error = staleUi;
              return current;
            }
            if (!uiApp?.ready(current.id)) { error = notReadyUi; return current; }
          }
          const count = owned?.uiAssignment ? (await evidence.list(runId)).filter(item => item.taskId === owned.id && item.check === owned.uiAssignment!.check).length : 0;
          const result = completeTask(current, agent.id, input.id!, input.result!, now(), input.verdict, count);
          error = result.error;
          held = !!result.task?.uiCheck;
          return held ? result.run : noteRoleVerdict(result.run, result.task);
        });
        if (held) return ok(`${input.id!.toUpperCase()} is done and waits for a UI check. End your turn.`);
        if (!error) {
          const run = store.get(runId)!;
          const ready = run.tasks.filter((task) => taskReady(run, task) && mayTake(member, task, run)).map((task) => task.id);
          const id = input.id!.toUpperCase();
          reply = ready.length
            ? `${id} is done. Ready for you next: ${ready.join(", ")} (action "claim").`
            : `${id} is done. No task is ready for you: post "done" with a summary and end your turn; you are woken when one opens up.`;
        }
      } else if (input.action === "release") {
        error = need(input.id, "the task id") ?? undefined;
        if (!error) await store.mutate(runId, (current) => {
          if (memberLimitPending(memberOf(current, agent.id))) {
            error = LIMIT_CLAIMS_HELD;
            return current;
          }
          const result = releaseTask(current, agent.id, input.id!, now());
          error = result.error;
          return result.run;
        });
        if (!error) reply = `${input.id!.toUpperCase()} is back on the board. Say why on the board (${MEMBER_TOOLS.post}).`;
      } else if (input.action === "add") {
        error = need(input.title, "a title") ?? undefined;
        const role = input.role?.trim() && key(input.role) !== "anyone" ? input.role.trim() : null;
        if (!error && role) {
          const run = store.get(runId)!;
          const ctx = await leadContext({ id: run.leadAgentId, workspaceId: run.workspaceId }).catch(() => null);
          const spec = ctx ? roleSpec(ctx, role) : null;
          const roles = run.members.filter((entry) => !entry.retired).map((entry) => entry.role).join(", ");
          if (!spec || spec.name === HELPER) error = `Unknown role "${role}". Roles in this run: ${roles}; ask the lead for another.`;
        }
        if (!error) {
          let added: BoardTask[] = [];
          await store.mutate(runId, (current) => { const result = addTasks(current, [{ title: input.title!, detail: input.detail, role, after: input.after, files: input.files }], member.role, now()); error = result.errors[0]; added = result.added; return result.run; });
          if (!error) reply = `Added ${added.map((task) => task.id).join(", ")}. It goes to ${role ?? "anyone"} once it is ready.`;
        }
      } else if (input.action === "plan") {
        error = need(input.id, "the task id") ?? need(input.text, "the plan") ?? undefined;
        if (!error) await store.mutate(runId, (current) => { const result = submitPlan(current, agent.id, input.id!, input.text!, now()); error = result.error; return result.run; });
        if (!error) reply = `Plan for ${input.id!.toUpperCase()} submitted. End your turn now; you are woken when the lead approves it or sends it back.`;
      } else {
        error = need(input.id, "the task id") ?? need(input.reason, "the reason") ?? undefined;
        const task = input.id ? taskOf(store.get(runId)!, input.id) : undefined;
        if (!error && task?.owner === agent.id) error = "That is your own task; fix it yourself.";
        if (!error) {
          let rejected: BoardTask | undefined;
          await store.mutate(runId, (current) => {
            const result = rejectTask(current, input.id!, input.reason!, now());
            error = result.error;
            rejected = result.task;
            if (!result.task) return result.run;
            const text = `Sent ${result.task.id} "${result.task.title}" back: ${input.reason!.trim()}`;
            return addPost(result.run, { author: member.role, agentId: agent.id, kind: "finding", text, to: result.task.role ? [result.task.role] : [TO_ALL], files: result.task.files }, now()).run;
          });
          if (rejected) reply = `${rejected.id} goes back to ${rejected.role ?? "anyone"} with your reason.`;
        }
      }
      if (error === staleUi || error === notReadyUi) return fail(error);
      if (error) return withMail(runId, agent.id, fail(error));
      await advance(runId);
      return withMail(runId, agent.id, ok(reply));
    },
  });

  const reportTool = defineTool({
    name: MEMBER_TOOLS.report,
    title: "Report your result",
    description: "Hand your result to the lead: what you changed (files), how you checked it, and anything left or blocked. In a delegation run it finishes your task at once; in a team run it posts \"done\" with it. End your turn after it.",
    input: z.object({
      result: z.string().min(1).describe("Your report, at most 300 words"),
      verdict: z.enum(["pass", "fail"]).optional().describe("Delegation: the check result"),
    }),
    async execute({ result, verdict }, { agent }) {
      await store.load();
      const run = store.memberRun(agent.id);
      const member = run ? memberOf(run, agent.id) : undefined;
      if (!run || !member) return fail(notInTeam);
      if (run.mode === "team") {
        await store.mutate(run.id, (current) => addPost(touchMember(current, agent.id, now()), { author: member.role, agentId: agent.id, kind: "done", text: result, to: [], files: [] }, now()).run);
        await advance(run.id);
        return withMail(run.id, agent.id, ok("Posted as done. End your turn unless a task is ready for you."));
      }
      if (member.state === "working" || member.state === "attention") {
        await store.mutate(run.id, (current) => {
          const packet = current.tasks.findLast((task) => task.owner === agent.id && task.state === "doing");
          return recordDelegationVerdict(finishMember(current, agent.id, "completed", result, now()), packet?.id, verdict);
        });
        await advance(run.id);
      } else {
        // Already counted as finished (its turn looked over): the report replaces what was taken from its screen.
        await store.mutate(run.id, (current) => {
          const packet = current.tasks.findLast((task) => task.owner === agent.id && task.state === "done");
          return recordDelegationVerdict(amendReport(current, agent.id, result), packet?.id, verdict);
        }, { trace: false });
        await advance(run.id);
      }
      // Orca's side of the same report: worker_done from this member's own shell settles its dispatch, and Orca shows
      // the result in the lead's chat as an update from the worker.
      if (store.get(run.id)?.stop) return fail("The run is stopping or has been stopped.");
      const session = store.member(agent.id);
      if (orchestra?.holds(session) && session.orcaTaskId && (!session.dispatchedFor || session.dispatchedFor === run.id)) {
        const done = await orchestra.workerDone(agent.id, session.dispatchId, session.orcaTaskId, "succeeded", member.title, excerpt(result, 4000));
        if (done) await store.updateIndex((index) => {
          if (!store.get(run.id)?.stop && index.members[agent.id] === session) index.members[agent.id] = { ...session, dispatchId: undefined, orcaTaskId: undefined };
        });
      }
      return ok("The lead has your report. End your turn now.");
    },
  });

  // Changes a tool makes are the lead's or the calling member's in the data flow.
  const as = (tool: ToolDef, actorOf: (agentId: string) => FlowParty): ToolDef => ({
    ...tool,
    execute: (input, context) => asActor(actorOf(context.agent.id), () => Promise.resolve(tool.execute(input, context))),
  });
  return {
    lead: [statusTool, roleTool, delegateTool, briefTool, planTool, kickoffTool, tasksTool, broadcastTool, sendTool, askOwnerTool, waitTool, boardTool, closeTool].map((tool) => as(tool, () => "lead")),
    member: [readTool, taskTool, postTool, claimTool, reportTool, evidenceTool].map((tool) => as(tool, (agentId) => agentId)),
  };
}

const TOOLS = buildTools();

// ---------------------------------------------------------------------------------------------------------------------
// The `agent-team` command

/** The fields of a command, one per line, for `agent-team help <command>`. */
/** A field's type as help shows it: `string`, `number | string`, `object[]`, `"a" | "b"`. */
function typeOf(spec: any): string {
  if (!spec) return "any";
  if (Array.isArray(spec.anyOf)) return spec.anyOf.map(typeOf).join(" | ");
  if (spec.enum) return spec.enum.map((value: unknown) => JSON.stringify(value)).join(" | ");
  if (spec.type === "array") {
    const item = typeOf(spec.items);
    return item.includes(" | ") ? `(${item})[]` : `${item}[]`;
  }
  return spec.type ?? "any";
}

/**
 * A command's fields for `agent-team help`: each with its type and description; an object (or a list of objects) also
 * lists its own fields below it, so what a task's `after` takes is in the help too.
 */
function fieldsOf(schema: z.ZodTypeAny): string[] {
  const lines = (properties: Record<string, any>, required: readonly string[], indent: string): string[] =>
    Object.entries(properties).flatMap(([field, spec]) => {
      const object = spec.type === "array" && spec.items?.properties ? spec.items : spec.type === "object" && spec.properties ? spec : null;
      const head = `${indent}${field}${required.includes(field) ? "" : "?"}: ${typeOf(spec)}${spec.description ? `  ${spec.description}` : ""}`;
      return [head, ...(object ? lines(object.properties, object.required ?? [], `${indent}    `) : [])];
    });
  try {
    const json = z.toJSONSchema(schema, { unrepresentable: "any", io: "input" }) as { properties?: Record<string, any>; required?: string[] };
    return lines(json.properties ?? {}, json.required ?? [], "  ");
  } catch {
    return [];
  }
}

const shown = new Set<string>();

/** Runs one `agent-team` command for the terminal that sent it. */
export async function handleShim(request: ShimRequest, caller: ShellCaller | null = null): Promise<ShimResponse> {
  await store.load();
  const terminalId = request.terminalId;
  if (!terminalId) return { isError: true, text: "agent-team runs only inside Orca, in a terminal or a chat: neither ORCA_TERMINAL_HANDLE nor ORCA_AGENT_SESSION_ID is set." };
  orca().learnProfile(request.userDataPath);
  // Any Orca terminal (the planner, a person) may check a team file.
  if (request.command.trim().toLowerCase() === "check-team") {
    const given = String((request.input as { text?: unknown; file?: unknown })?.file ?? (request.input as { text?: unknown })?.text ?? "").trim();
    if (!given) return { isError: true, text: "Usage: agent-team check-team <path to a .team.json file>" };
    const path = isAbsolute(given) ? given : join(request.cwd, given);
    const parsed = parseTeam(await readFile(path, "utf8").catch(() => ""));
    return parsed.ok ? { isError: false, text: `OK: ${given} is a valid team (${parsed.team.roles.length} roles, ${parsed.team.candidates.length} candidates, mode ${parsed.team.mode}).` } : { isError: true, text: `${given} has problems:\n${parsed.errors.map((error) => `- ${error}`).join("\n")}` };
  }
  const lead = store.lead(terminalId);
  const member = store.member(terminalId);
  const tools = lead ? TOOLS.lead : member ? TOOLS.member : [];
  if (!tools.length || (lead && request.command.trim().toLowerCase() === "evidence")) {
    return { isError: true, text: "This terminal is not part of an agent team. Start a team session from the Conductor panel, or begin a new agent's first prompt with @team."};
  }
  const name = request.command.trim().toLowerCase();
  const active = member && store.memberRun(terminalId);
  const entry = active && memberOf(active, terminalId);
  if (entry?.limit && (entry.retired || memberLimitPending(entry))) {
    return { isError: true, text: "This member cannot use team tools while its usage limit is in effect. End your turn." };
  }
  noteAgentWorking(terminalId);
  if (!name || name === "help" || name === "--help" || name === "-h") {
    const topic = typeof (request.input as { command?: unknown })?.command === "string" ? String((request.input as { command: string }).command) : "";
    const tool = topic ? tools.find((entry) => entry.name === `${TEAM_BIN} ${topic}` || entry.name === topic) : undefined;
    if (tool) return { isError: false, text: [`${tool.name}: ${tool.title}`, tool.description, "", "Fields (JSON):", ...fieldsOf(tool.input)].join("\n") };
    return { isError: false, text: ["Commands (`agent-team <command> '<json>'`, or the JSON on stdin):", ...tools.map((entry) => `  ${entry.name.replace(`${TEAM_BIN} `, "")}  ${entry.title}`), "", "`agent-team help <command>` shows its fields."].join("\n") };
  }
  const tool = tools.find((entry) => entry.name === `${TEAM_BIN} ${name}`);
  if (!tool && member && LEAD_TOOLS.askOwner === `${TEAM_BIN} ${name}`) return { isError: true, text: `Only the lead can ask the owner. Ask your lead instead: ${MEMBER_TOOLS.post} with kind "question" in a team run, or ${MEMBER_TOOLS.report} in a delegation.` };
  if (!tool) return { isError: true, text: `Unknown command "${name}". Commands: ${tools.map((entry) => entry.name.replace(`${TEAM_BIN} `, "")).join(", ")}.` };
  const parsed = tool.input.safeParse(request.input ?? {});
  if (!parsed.success) {
    if (tool.name === MEMBER_TOOLS.evidence) return { isError: true, text: EVIDENCE_USAGE };
    const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "(input)"}: ${issue.message}`).join("; ");
    return { isError: true, text: `${tool.name}: ${issues}\nFields:\n${fieldsOf(tool.input).join("\n")}` };
  }
  const controller = new AbortController();
  const actor = lead ? "lead" : terminalId;
  try {
    // Run as the calling agent: what the tool launches or sends for it goes out from the agent's own shell.
    const result = await asCaller(caller, () => asActor(actor, () => tool.execute(parsed.data, { agent: { id: terminalId, workspaceId: request.workspaceId }, signal: controller.signal })));
    let text = result.text ?? "";
    // The lead's standing instructions, once per session (agents without a system prompt get them only this way).
    if (lead && tool.name === LEAD_TOOLS.status && (!shown.has(terminalId) || (request.input as { instructions?: unknown })?.instructions === true)) {
      shown.add(terminalId);
      const ctx = await leadContext({ id: terminalId });
      text = `${P.orchestratorPrompt(ctx.team, ctx.file)}\n\n---\n\n${text}`;
    }
    return { isError: result.isError === true, text };
  } catch (error) {
    if (error instanceof ApprovalError) return { isError: true, text: `${error.code}: ${error.message}`, data: { code: error.code } };
    return { isError: true, text: error instanceof Error ? error.message : String(error) };
  }
}

export { advance, closeAnsweredQuestion, lastMessage, leadContext, reconcile, sendIfIdle, userConfirmed };
export type { LeadContext };
