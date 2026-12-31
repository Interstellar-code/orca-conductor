// `orca-conductor`: how an agent or a person outside Orca's team terminals drives the plugin. It reaches the worker over
// the same socket as `agent-team`, without a terminal of its own: it lists projects and teams, starts a team session
// with a request, waits for the lead, confirms a brief, talks to the lead and reads the run. The panel's own actions
// do the work, so a session started here is the same as one started in the panel.
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { ApprovalError } from "../shared/approvals";
import { CLIENT_BIN, CLIENT_HELP } from "../shared/client-help";
import { resultChipText } from "../shared/command-result";
import { formatFlowCounts } from "../shared/flow-presets";
import type { IntakeRequestResult } from "../shared/intake";
import { INTAKE_EXIT, intakeAddFieldsSchema, intakeIssueFiltersSchema, intakeRequestIdSchema, intakeSendNumbersSchema, type IntakeAddResult, type IntakeExitCode } from "../shared/intake";
import type { ShimRequest, ShimResponse } from "../shared/ipc";
import { isTeamMode, TEAM_MODES, type TeamMode } from "../shared/modes";
import { resolveTarget } from "../shared/routing";
import { skillNameKey } from "../shared/skills";
import { matchPreset, teamTitle, type Preset } from "../shared/team";
import type { LeadView, ProjectView, RunDetail, RunListEntry, RunListQuery, StartInput } from "../shared/views";
import type { ApprovalLookup, DecisionsQuery, EventsQuery, ItemsQuery, OwnerResult, ProjectSelector } from "../shared/views";
import type { ApprovalFilter, ApprovalResult, ApprovalSelector, ApprovalsQuery, ApprovalsView, FactorySummary } from "../shared/views";
import type { RoutingView } from "../shared/views";
import type { WorkstreamsView } from "../shared/views";
import { shellQuote } from "./hooks";
import type { Api } from "./api";
import { OWNER_PANEL_NAMES, type OwnerRegistry } from "./approval-grants";
import { intakeError } from "./intake";
import { formatPlanErrors, importPlan, resolvePlanTeam } from "./plan-import";
import type { DigestService } from "./digest";

/** What the client handler needs: the panel API, the lead's last words, and a way to type into its terminal. */
export interface ClientDeps {
  api: Api;
  /** Unlike frame refresh, listing must never maintain history or invalidate approvals. */
  readCommands?: Api["commands"];
  digest?: Pick<DigestService, "command">;
  lastReply(terminalId: string): Promise<string | null>;
  send(terminalId: string, text: string): Promise<boolean>;
  /** The owner's message reached the lead: its open question is answered. */
  answered?(terminalId: string, questionId: string): Promise<void>;
  state(terminalId: string): string | null;
  /** Orca's workspaces (worktrees and folders), to find the project of a worktree outside the project's folder. */
  workspaces(): Promise<{ path: string; projectId?: string | null }[]>;
  /** Closes the lead's open question when the owner answered it in the lead's own terminal or chat; true when it did. */
  typedAnswer?(terminalId: string): Promise<boolean>;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

type Args = { words: string[]; flags: Record<string, string | true> };

/** Flags that take a value: `--team web`. The rest (`--open`, `--all`, `--wait`) are switches. */
const VALUED: ReadonlySet<string> = new Set(["team", "preset", "mode", "language", "worktree", "plan", "phase", "entry", "timeout", "scope", "status", "outcome", "lead", "project", "limit", "cursor"]);
const FACTORY_FLAGS: ReadonlySet<string> = new Set(["status", "kind", "project", "limit", "item", "run", "before"]);
const WORKSTREAM_FLAGS: ReadonlySet<string> = new Set(["as"]);
const INTAKE_VALUED: ReadonlySet<string> = new Set(["kind", "details", "goes-to", "filter", "search", "outcome"]);
const ROUTING_VALUED: ReadonlySet<string> = new Set(["kind", "label", "files"]);
const APPROVALS_VALUED: ReadonlySet<string> = new Set(["filter", "revision", "note", "model"]);
const APPROVAL_MUTATIONS: ReadonlySet<string> = new Set(["approve", "send-back", "retry", "take-over", "undo", "answer", "route"]);

/** The command line after the command: `--name value`, `--name=value`, `--flag`, and the rest as words. */
export function parseArgs(input: unknown, extra?: ReadonlySet<string>): Args {
  const raw = input as { args?: unknown; text?: unknown } | null;
  const list: string[] = Array.isArray(raw?.args) ? raw.args.filter((item): item is string => typeof item === "string") : typeof raw?.text === "string" ? [raw.text] : [];
  const words: string[] = [];
  const flags: Record<string, string | true> = {};
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index]!;
    if (item === "--") {
      words.push(...list.slice(index + 1));
      break;
    }
    if (extra === INTAKE_VALUED && item.startsWith("--details=")) {
      flags.details = item.slice("--details=".length);
      continue;
    }
    const match = item.match(/^--([a-z][a-z-]*)(?:=(.*))?$/);
    if (!match) {
      words.push(item);
      continue;
    }
    const [, name, value] = match;
    const next = list[index + 1];
    if (value !== undefined) flags[name!] = value;
    // Only these flags take the next word; `--wait` takes it when it is a number of seconds.
    else if (next !== undefined && !next.startsWith("--") && (VALUED.has(name!) || extra?.has(name!) || (name === "wait" && /^\d+$/.test(next)))) flags[name!] = list[++index]!;
    else flags[name!] = true;
  }
  return { words, flags };
}

const text = (value: string | true | undefined): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
/** A valued flag given with no value, or with only whitespace: `--kind` and `--kind=` both fail. */
const isBlankFlag = (value: string | true | undefined): boolean => value === true || (typeof value === "string" && value.trim() === "");
const ok = (lines: (string | null | false | undefined)[], data: unknown): ShimResponse => ({ isError: false, text: lines.filter((line): line is string => typeof line === "string").join("\n"), data });
const fail = (message: string): ShimResponse => ({ isError: true, text: message, data: { error: message } });

const presetLine = (preset: Preset) => {
  const team = preset.team;
  const runtime = (entry: { agent: string; model?: string }) => `${entry.agent}${entry.model ? `/${entry.model}` : ""}`;
  return `${teamTitle(team)} (${preset.id}) · ${team.mode} · lead ${runtime(team.lead)} · ${team.roles.length} roles · ${team.candidates.length ? `candidates ${team.candidates.map(runtime).join(", ")}` : "no candidates"}`;
};

/** The session a lead id (or a unique prefix of one) names, among the plugin's sessions. */
function pickLead(leads: LeadView[], given: string | undefined): LeadView | string {
  if (!given) return leads.filter((lead) => !lead.ended).length === 1 ? leads.find((lead) => !lead.ended)! : `Name the session: its lead id, from \`${CLIENT_BIN} sessions\`.`;
  const exact = leads.find((lead) => lead.terminalId === given);
  if (exact) return exact;
  const matches = leads.filter((lead) => lead.terminalId.startsWith(given) || lead.terminalId.includes(given));
  if (matches.length === 1) return matches[0]!;
  return matches.length ? `"${given}" matches ${matches.length} sessions: ${matches.map((lead) => lead.terminalId).join(", ")}.` : `No session "${given}". \`${CLIENT_BIN} sessions\` lists them.`;
}

const normalized = (path: string) => path.replace(/\/+$/, "");
const realOr = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
};
const home = () => process.env.HOME ?? "";
const expand = (path: string) => (path.startsWith("~/") ? `${home()}${path.slice(1)}` : path);

function factorySelector(cwd: string, given: string | undefined): ProjectSelector {
  if (!given) return { workspacePath: realOr(resolve(cwd)) };
  if (given === "." || given === ".." || /[/\\]|^[a-z]:/i.test(given)) {
    return { workspacePath: realOr(resolve(cwd, expand(given))) };
  }
  return { projectId: given };
}

const ownerFlags = new Set(["project", "phase", "entry", "ttl"]);
const ownerNames = new Set(OWNER_PANEL_NAMES.map((name) => name.toLowerCase()));
const directOwnerVerb = /^(approve|approval|grant|revoke|undo|sendback|retry|takeover|owneraction)/;

function queueSelector(cwd: string, flags: Args["flags"]): ApprovalSelector | string {
  const project = text(flags.project);
  const allProjects = flags["all-projects"];
  if (isBlankFlag(flags.project) || (allProjects !== undefined && (allProjects !== true || project))) {
    return "Use --project <id|path> or --all-projects, not both.";
  }
  return allProjects ? { allProjects: true } : factorySelector(cwd, project);
}

async function readQueue(
  approvals: Api["approvals"],
  selector: ApprovalSelector,
  flags: Args["flags"],
  query: ApprovalsQuery = {},
): Promise<ApprovalsView> {
  const view = await approvals({ ...query, ...selector });
  if (!flags.project && !selector.allProjects && view.scope.projectId === null) return approvals({ ...query, allProjects: true });
  return view;
}

function approvalCommandFailure(error: Exclude<ApprovalResult, { ok: true }>["error"], message: string): ShimResponse {
  return { isError: true, text: `${error}: ${message}`, data: { ok: false, error, message } };
}

async function requestApprovalCommand(
  request: ShimRequest, args: unknown, owner: Pick<OwnerRegistry, "request" | "refuseDirect">, api: Pick<Api, "approvals">,
): Promise<ShimResponse> {
  const { words, flags } = parseArgs(args, APPROVALS_VALUED);
  const [verb, cardId, parameter] = words;
  const count = verb === "undo" ? 1 : verb === "answer" || verb === "route" ? 3 : 2;
  if (!APPROVAL_MUTATIONS.has(verb) || words.length !== count
    || Object.keys(flags).some((flag) => flag !== "project" && flag !== "all-projects" && (flag !== "revision" || verb === "undo")
      && (flag !== "note" || verb !== "send-back") && (flag !== "model" || verb !== "retry"))
    || isBlankFlag(flags.revision) || isBlankFlag(flags.model)) return fail(`See ${CLIENT_BIN} help for the approvals actions.`);
  const selector = queueSelector(request.cwd, flags);
  if (typeof selector === "string") return fail(selector);
  const note = text(flags.note)?.trim();
  if (verb === "send-back" && !note) return approvalCommandFailure("note-required", "Add a note with --note before sending the item back.");
  if (verb === "answer" && parameter !== "yes" && parameter !== "no") return fail("Answer yes or no.");
  const view = await readQueue(api.approvals, selector, flags, { cardId, limit: 1, comingUpLimit: 0 });
  const scoped = view.scope.allProjects ? { allProjects: true } : { projectId: view.scope.projectId ?? undefined };
  let action: string;
  let input: Record<string, unknown> = scoped;
  if (verb === "undo") {
    if (!view.last?.undoable) return approvalCommandFailure("final", "There is no undoable action in this scope.");
    action = "undoLast";
    input = { ...input, actionId: view.last.actionId };
  } else {
    const card = view.cards.find((card) => card.id === cardId);
    if (!card) return approvalCommandFailure("gone", "The card is not waiting in this scope.");
    const revision = text(flags.revision) ?? card.revision;
    if (revision !== card.revision) return approvalCommandFailure("stale", "The card changed. Review it again.");
    input = { ...input, cardId, revision };
    switch (verb) {
      case "approve": action = card.kind === "brief" ? "confirmBriefCard" : "approveCard"; break;
      case "send-back": action = "sendBackCard"; input.note = note; break;
      case "retry": action = "retryCard"; if (flags.model !== undefined) input.model = text(flags.model); break;
      case "take-over": action = "takeOverCard"; break;
      case "answer": action = "answerDecision"; input.answer = parameter; break;
      case "route": {
        action = "routeCard";
        const destination = resolveTarget(parameter, card.route?.choices.map(({ label, ...choice }) => ({ ...choice, title: label })) ?? []);
        if (!destination) return approvalCommandFailure("unsupported", "The destination is not an available route choice.");
        input.destination = destination;
        break;
      }
      default: return ownerResponse(await owner.refuseDirect(), "");
    }
  }
  return ownerResponse(await owner.request({ action, input }), "Enter the one-time code shown in the Conductor panel.");
}

async function listApprovals(api: Api, cwd: string, { words, flags }: Args): Promise<ShimResponse> {
  const [verb, cardId] = words;
  if (APPROVAL_MUTATIONS.has(verb)) return fail(`Use an interactive owner terminal to run ${CLIENT_BIN} approvals ${verb}.`);
  if (words.length && (verb !== "show" || words.length !== 2)) return fail(`Usage: ${CLIENT_BIN} approvals [show <card-id>]`);
  if (Object.keys(flags).some((flag) => !["project", "all-projects", "filter", "limit", "json"].includes(flag))) return fail("Unsupported approvals option.");
  const selector = queueSelector(cwd, flags);
  if (typeof selector === "string") return fail(selector);
  const filter = text(flags.filter);
  if (flags.filter !== undefined && !["all", "plans", "ui", "escalations"].includes(filter ?? "")) return fail("Use --filter all, plans, ui or escalations.");
  const limit = flags.limit === undefined ? undefined : Number(text(flags.limit));
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200)) return fail("--limit must be an integer from 1 to 200.");
  const view = await readQueue(api.approvals, selector, flags, { filter: filter as ApprovalFilter | undefined, limit, cardId });
  if (cardId && !view.cards.length) return approvalCommandFailure("gone", "The card is not waiting in this scope.");
  const { counts } = view;
  const oldest = counts.oldestSince ? ` · oldest ${age(counts.oldestSince, Date.parse(view.at))}` : "";
  return ok([
    `Approvals: ${view.scope.allProjects ? "All projects" : view.scope.projectId ?? "No focused project"} · ${view.filter}`,
    `${counts.waitingOnYou} waiting on you${oldest} · ${counts.waitingOnLeads} waiting on leads · ${counts.escalated} escalations`,
    `Approved today: ${counts.approvedToday.byYou} by you, ${counts.approvedToday.byLeads} by leads`,
    ...view.cards.flatMap((card) => {
      const heading = `${card.id}  ${card.kind} · ${card.title} · ${card.project.name ?? card.project.id ?? "No project"} · ${card.where.text}`;
      if (!cardId) return [heading, card.summary];
      return [heading, card.summary, `Revision: ${card.revision}`, `Waiting since: ${card.since}`,
        card.brief && `Brief: ${card.brief.goal} · ${card.brief.acceptance} checks · ${card.brief.tasks} tasks · ${card.brief.roles.join(", ")}`,
        card.plan && `Plan: ${card.plan.path} · ${card.plan.digest}${card.plan.phase === null ? "" : ` · phase ${card.plan.phase}`}${card.plan.review ? ` · ${card.plan.review}` : ""}`,
        card.continuation && `On approval: ${card.continuation.kind === "ship" ? "Ship" : card.continuation.label}`,
        card.escalation && `Escalation: ${card.escalation.reason} · round ${card.escalation.round}${card.escalation.lastFinding ? ` · ${card.escalation.lastFinding}` : ""}`,
        card.decision && `Decision: ${card.decision.question}`,
        ...(card.route?.choices.map(({ label, workstream, block }) => `Route: ${label} (${workstream}${block === null ? "" : `/${block}`})`) ?? []),
        card.run && `Run: ${card.run.id} · ${card.run.progress.done}/${card.run.progress.total} tasks`,
        card.worktreePath && `Worktree: ${card.worktreePath}`,
        ...card.actions.map((action) => `Action: ${action.label}${action.enabled ? action.needsNote ? " (note required)" : "" : ` (disabled${action.why ? `: ${action.why}` : ""})`}`),
        card.links.length > 0 && `Links: ${card.links.map(({ label }) => label).join(", ")}`,
      ];
    }),
    view.last && `Last action: ${view.last.message} · ${view.last.at}${view.last.undoable ? " · Undo available" : ""}`,
    `Coming up: ${view.comingUp.total}`,
    ...view.comingUp.entries.map(({ item, gate, after, hops, uncertain }) =>
      `${item.label} ${item.title} · ${gate}${after ? ` after ${after}` : ""} · ${hops} hops${uncertain ? " · uncertain" : ""}`),
    ...view.memberPlans.map(({ runId, title, counts }) => `Member plans: ${runId} ${title} · ${counts.waiting} waiting, ${counts.sentBack} sent back, ${counts.approved} approved`),
    ...view.problems.map((problem) => `Problem: ${problem}`),
  ], view);
}

async function showFactorySummary(api: Api, cwd: string, flags: Args["flags"]): Promise<ShimResponse> {
  if (Object.keys(flags).some((flag) => flag !== "project" && flag !== "all-projects" && flag !== "json")) return fail("Unsupported factory summary option.");
  const selector = queueSelector(cwd, flags);
  if (typeof selector === "string") return fail(selector);
  let summary: FactorySummary = await api.factorySummary(selector);
  if (!flags.project && !selector.allProjects && summary.scope.projectId === null) summary = await api.factorySummary({ allProjects: true });
  return ok([`Factory: ${summary.scope.allProjects ? "All projects" : summary.scope.projectId ?? "No focused project"}`,
    `Intake: ${summary.intake}`, `Automations: ${summary.automations.length}`,
    ...summary.automations.map((row) => `${row.name}: ${row.enabled ? row.state : "disabled"}${row.lastRunAt ? ` · last ${row.lastRunAt}` : ""}${row.nextAt ? ` · next ${row.nextAt}` : ""}${row.reason ? ` · ${row.reason}` : ""}`),
    `In flight: ${summary.inFlight}`, `Shipped this week: ${summary.shippedThisWeek}`, `Escalations: ${summary.escalations}`, `Waiting on you: ${summary.waitingOnYou}`,
    ...(summary.problems ?? []).map((problem) => `Problem: ${problem}`),
  ], summary);
}

function ownerResponse(result: OwnerResult<Record<string, unknown>> & { approvalResult?: ApprovalResult }, message: string): ShimResponse {
  if ("kind" in result && typeof result.message === "string") {
    const details = Array.isArray(result.failures) ? result.failures.join("\n") : "";
    return { isError: !result.ok, text: [result.message, details].filter(Boolean).join("\n"), data: result };
  }
  const approval = result.approvalResult;
  if (approval) return approval.ok
    ? ok([approval.message, approval.worktreePath, ...(approval.cleanupFailures ?? []),
      approval.briefConfirmation && `Saved: ${approval.briefConfirmation.saved} · Notified: ${approval.briefConfirmation.notified} · Started: ${approval.briefConfirmation.started}`,
    ], approval)
    : approvalCommandFailure(approval.error, approval.message);
  return result.ok ? ok([message], result) : { isError: true, text: `${result.code}: ${result.error}`, data: result };
}

/** Separate from ClientDeps and generic dispatch. A self-asserted client flag never bypasses the challenge. */
export function handleOwnerAction(request: ShimRequest,
  owner: Pick<OwnerRegistry, "request" | "redeem" | "refuseDirect"> & Partial<Pick<OwnerRegistry, "requestDecisionUndo">>,
  queueApi?: Pick<Api, "approvals">): Promise<ShimResponse> | undefined {
  if (typeof request.command !== "string") return undefined;
  const command = request.command.trim().toLowerCase();
  if (command === "approval-records" || command === "approval-for") return undefined;
  if (command === "approvals" && !APPROVAL_MUTATIONS.has(parseArgs(request.input, APPROVALS_VALUED).words[0])) return undefined;
  const normalized = command.replace(/^api\./, "").replace(/[-_\s]+/g, "");
  const challenge = command === "owner-action-request" || command === "owner-action-redeem";
  if (!challenge && !ownerNames.has(normalized) && !directOwnerVerb.test(normalized)) return undefined;
  if (!challenge || request.client !== true || request.terminalId != null || request.workspaceId != null) {
    return owner.refuseDirect().then((result) => ownerResponse(result, ""));
  }
  if (command === "owner-action-redeem") return owner.redeem(request.input).then((result) => {
    if (!("ok" in result)) return ok([result.message], result);
    const record = result.ok ? result.record as { id?: string; status?: string; expiresAt?: string | null } | undefined : undefined;
    const message = record?.status === "revoked" ? `Approval ${record.id} withdrawn.`
      : record ? `Approved ${record.id}${record.expiresAt ? `; expires ${record.expiresAt}` : ""}.` : "Owner action completed.";
    return ownerResponse(result, message);
  });
  let action = request.input;
  if (action && typeof action === "object" && "verb" in action) {
    const raw = action as { verb: unknown; args?: unknown };
    if (Object.keys(raw).some((key) => key !== "verb" && key !== "args") || !Array.isArray(raw.args) || raw.args.some((arg) => typeof arg !== "string")) {
      return owner.refuseDirect().then((result) => ownerResponse(result, ""));
    }
    if (raw.verb === "decisions") {
      const [verb, id] = raw.args;
      if (!owner.requestDecisionUndo || raw.args.length !== 2 || verb !== "undo" || !id.trim() || id.startsWith("-")) {
        return Promise.resolve(fail(`Use ${CLIENT_BIN} decisions undo <id>.`));
      }
      return owner.requestDecisionUndo(id).then(result => ownerResponse(result, "Enter the one-time code shown in the Conductor panel."));
    }
    if (raw.verb === "approvals") {
      return queueApi
        ? requestApprovalCommand(request, raw, owner, queueApi).catch((error) => approvalCommandFailure("failed", error instanceof Error ? error.message : String(error)))
        : owner.refuseDirect().then((result) => ownerResponse(result, ""));
    }
    const { words, flags } = parseArgs(raw, ownerFlags);
    const isPlan = raw.verb === "approve";
    if (raw.verb === "intake-route") {
      const auto = flags.auto === true;
      const project = text(flags.project);
      if (words[0] !== "route" || words.length !== (auto ? 2 : 3) || (flags.auto !== undefined && !auto)
        || Object.keys(flags).some((flag) => flag !== "auto" && flag !== "project") || (flags.project !== undefined && !project)) {
        return Promise.resolve(fail(`Use ${CLIENT_BIN} intake route <id> <workstream>[/<block>] | --auto.`));
      }
      const scoped = { ...factorySelector(request.cwd, project), itemId: words[1] };
      action = { action: "routeCard", input: auto ? { ...scoped, mode: "force-rules" } : { ...scoped, mode: "pick-target", targetText: words[2] } };
      return owner.request(action).then((result) => ownerResponse(result, "Enter the one-time code shown in the Conductor panel."));
    }
    if (raw.verb === "factory-resume" || raw.verb === "factory-pause") {
      const pause = raw.verb === "factory-pause";
      const operation = pause ? "pause" : "resume";
      const project = text(flags.project);
      if (words.length !== 1 || words[0] !== operation || Object.keys(flags).some((flag) => flag !== "project" && !(pause && flag === "owner"))
        || (pause && flags.owner !== true) || (flags.project !== undefined && !project)) {
        return Promise.resolve(fail(`Use ${CLIENT_BIN} factory ${operation}${pause ? " --owner" : ""} [--project <id|path>].`));
      }
      action = { action: pause ? "pauseAsOwner" : "resume", input: factorySelector(request.cwd, project) };
      return owner.request(action).then((result) => ownerResponse(result, "Enter the one-time code shown in the Conductor panel."));
    }
    const allowed = isPlan ? ownerFlags : new Set(["project"]);
    const requestedProject = text(flags.project);
    const phaseText = text(flags.phase);
    const phase = phaseText === undefined ? undefined : Number(phaseText);
    const entry = text(flags.entry);
    const ttl = text(flags.ttl)?.match(/^([1-9]\d*)([mhd])$/i);
    const ttlMs = ttl ? Number(ttl[1]) * ({ m: 60_000, h: 3_600_000, d: 86_400_000 }[ttl[2]!.toLowerCase() as "m" | "h" | "d"]) : undefined;
    if ((!isPlan && raw.verb !== "undo" && raw.verb !== "revoke") || words.length !== 1 || Object.keys(flags).some((flag) => !allowed.has(flag))
      || (flags.project !== undefined && !requestedProject) || (flags.entry !== undefined && !entry)
      || (flags.phase !== undefined && (!phaseText || !/^[1-9]\d*$/.test(phaseText) || !Number.isSafeInteger(phase)))
      || (flags.ttl !== undefined && (!ttl || !Number.isSafeInteger(ttlMs)))) {
      return owner.refuseDirect().then((result) => ownerResponse(result, ""));
    }
    const selector = factorySelector(request.cwd, requestedProject);
    action = isPlan
      ? { action: "grantApproval", input: { ...selector, planPath: words[0], phase, entry, ttlMs } }
      : { action: raw.verb === "undo" ? "undoApproval" : "revokeApproval", input: { ...selector, approvalId: words[0] } };
  }
  return owner.request(action).then((result) => ownerResponse(result, "Enter the one-time code shown in the Conductor panel."));
}

function factoryFailure(result: { error: { message: string } }): ShimResponse {
  return { isError: true, text: result.error.message, data: result };
}

function age(at: string, now: number): string {
  const s = Math.max(0, Math.round((now - Date.parse(at)) / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}min`;
  if (s < 48 * 3600) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/**
 * Where to start: the project a path is in (or names), and the checkout to run in: the workspace the path is in (a
 * worktree may sit outside its project's folder), else the project's own folder.
 */
function placeOf(projects: ProjectView[], workspaces: { path: string; projectId?: string | null }[], given: string, workspaceOnly = false): { project: ProjectView; path: string } | null {
  // Orca keeps real paths (/private/tmp, not /tmp): follow links in what was given.
  const path = normalized(realOr(expand(given)));
  const inside = (root: string) => path === normalized(root) || path.startsWith(`${normalized(root)}/`);
  const workspace = workspaces.filter((row) => inside(row.path)).sort((a, b) => b.path.length - a.path.length)[0];
  if (workspaceOnly && !workspace) return null;
  const project =
    (workspace?.projectId ? projects.find((entry) => entry.id === workspace.projectId) : undefined) ??
    projects.filter((entry) => inside(entry.path)).sort((a, b) => b.path.length - a.path.length)[0] ??
    projects.find((entry) => entry.name === given);
  if (!project) return null;
  return { project, path: workspace ? normalized(workspace.path) : project.path };
}

function sessionLines(lead: LeadView): string[] {
  const run = lead.run;
  return [
    `${lead.terminalId}  ${lead.teamTitle} · ${lead.effective}${lead.locked ? " (locked)" : ""} · ${lead.ended ? "ended" : lead.state} · ${lead.path}`,
    run ? `  run ${run.id}: ${run.title} · ${run.mode} · ${run.status} · round ${run.round}/${run.rounds}` : "  no run yet",
    lead.pendingBrief?.factory ? `  a factory brief is recorded; the factory starts the team itself: ${lead.pendingBrief.brief.title}`
      : lead.pendingBrief && !lead.pendingBrief.confirmed ? `  a brief waits for confirmation: ${lead.pendingBrief.brief.title}` : null,
    lead.ownerQuestion ? `  the lead asks you: ${lead.ownerQuestion.text.replace(/\n/g, "\n    ")}` : null,
  ].filter((line): line is string => !!line);
}

function briefLines(lead: LeadView): string[] {
  const pending = lead.pendingBrief;
  if (!pending) return [];
  const { brief } = pending;
  const list = (title: string, items: string[]) => (items.length ? [title, ...items.map((item) => `  - ${item}`)] : []);
  return [
    `Brief${pending.factory ? " (started by the factory)" : pending.confirmed ? " (confirmed)" : ` (waiting for confirmation: \`${CLIENT_BIN} confirm\`, or \`say\` what to change)`}: ${brief.title}`,
    `Goal: ${brief.goal}`,
    ...list("Requirements:", brief.requirements),
    ...list("Acceptance:", brief.acceptance),
    ...list("Constraints:", brief.constraints),
    ...list("Out of scope:", brief.outOfScope),
    ...list("Task plan:", pending.tasks.map((task) => `${task.title}${task.role ? ` (${task.role})` : ""}${task.after.length ? ` after ${task.after.join(", ")}` : ""}`)),
    `Roles: ${pending.roles.join(", ") || "-"} · rounds: ${pending.rounds}${pending.planApproval ? " · plans need approval" : ""}`,
  ];
}

function statusLines(lead: LeadView, reply: string | null): string[] {
  return [
    ...sessionLines(lead),
    lead.members.length ? `Members: ${lead.members.map((member) => `${member.title} (${member.agent}${member.model ? `/${member.model}` : ""}, ${member.state})`).join("; ")}` : "Members: none started yet",
    ...briefLines(lead),
    reply ? `\nThe lead's last reply:\n${reply}` : null,
  ].filter((line): line is string => typeof line === "string");
}

function reportLines(run: RunDetail): string[] {
  const lines = [`Run ${run.id}: ${run.title} · ${run.mode} · ${run.status} · round ${run.round}/${run.rounds}`];
  if (run.reason) lines.push(`Why this mode: ${run.reason}`);
  if (run.brief) lines.push(`Brief: ${run.brief.goal}`, ...run.brief.acceptance.map((item) => `  ✓ ${item}`));
  for (const batch of run.batches) if (batch.summary) lines.push(`Summary (batch ${batch.round}): ${batch.summary}`);
  if (run.tasks.length) {
    lines.push("Tasks:");
    for (const task of run.tasks) lines.push(`  ${task.id} [${task.state}] ${task.title}${task.ownerTitle ? ` — ${task.ownerTitle}` : task.role ? ` (${task.role})` : ""}${task.result ? `: ${task.result}` : ""}`);
  }
  lines.push("Members:");
  for (const member of run.members) lines.push(`  ${member.title} (${member.role}, ${member.agent ?? "?"}${member.model ? `/${member.model}` : ""}) ${member.state}${member.result ? `\n    ${member.result.replace(/\n/g, "\n    ")}` : ""}`);
  return lines;
}

const intakeReply = (lines: (string | null | false | undefined)[], data: unknown, exitCode: IntakeExitCode = INTAKE_EXIT.ok): ShimResponse =>
  ({ ...ok(lines, data), isError: exitCode === INTAKE_EXIT.error, exitCode });

const pendingReason = {
  paused: "The factory is paused, so the sweep waits.",
  "intake-off": "Intake is off for this project.",
  busy: "An intake sweep is already running.",
  "receipt-unwired": "The intake sweep is not enabled yet: routing is not wired, so waiting work stays queued.",
  "quiet-hours": "The factory is in quiet hours.",
};

async function intakeTarget(api: Api, scope: ProjectSelector, value: string | undefined) {
  if (value === undefined || value.toLowerCase() === "conductor") return null;
  const [workstream, block, extra] = value.split("/");
  if (!workstream?.trim() || !block?.trim() || extra !== undefined) throw new Error("--goes-to needs conductor or <workstream>/<block>.");
  const catalog = await api.flows(scope);
  if (!catalog.ok) throw new Error(catalog.error.message);
  const flow = catalog.flows.find(({ id }) => id === workstream);
  const names = flow ? [flow] : catalog.flows.filter(({ flow: { name } }) => name.toLowerCase() === workstream.toLowerCase());
  if (names.length !== 1) throw new Error(`Unknown or ambiguous workstream: ${workstream}.`);
  const chosen = names[0]!;
  const exact = chosen.flow.blocks.find(({ id }) => id === block);
  const titles = exact ? [exact] : chosen.flow.blocks.filter(({ title }) => title.toLowerCase() === block.toLowerCase());
  if (titles.length !== 1) throw new Error(`Unknown or ambiguous block: ${block}.`);
  return { workstream: chosen.id, block: titles[0]!.id };
}

const intakeRequestLine = (request: IntakeRequestResult) =>
  `${request.id}  ${request.title}${request.issue ? ` · #${request.issue.number} ${request.issue.url}` : ""}`;

function intakeAddReply(result: IntakeAddResult, selector: ProjectSelector): ShimResponse {
  if (!result.ok) {
    const project = selector.projectId ?? selector.workspacePath;
    const resume = `${CLIENT_BIN} intake resume ${result.requestId}${project ? ` --project ${shellQuote(project)}` : ""}`;
    return intakeReply([result.message, result.code === "request-abandoned" ? null : `Request ${result.requestId}. Resume: ${resume}`],
      { code: result.code, error: result.message, requestId: result.requestId }, INTAKE_EXIT.error);
  }
  const { request } = result;
  return intakeReply([intakeRequestLine(request)], { request });
}

async function handleIntake(request: ShimRequest, api: Api, { words, flags }: Args, factory: boolean): Promise<ShimResponse> {
  const [action, ...args] = words;
  if (action === "route") return fail(`Route overrides require a verified owner. Run ${CLIENT_BIN} intake route in an interactive owner terminal.`);
  const allowed: Record<string, readonly string[]> = {
    add: ["kind", "details", "goes-to", "open-issue", "outcome"], resume: [], abandon: [], issues: ["filter", "search", "limit"],
    send: ["outcome"], pending: factory ? [] : ["all-projects"], sweep: [], automations: ["create"],
  };
  try {
    if (!action || !Object.hasOwn(allowed, action)) throw new Error("Usage: orca-conductor intake add|resume|abandon|issues|send|pending|sweep|automations.");
    for (const [name, value] of Object.entries(flags)) {
      if (name !== "project" && !allowed[action]!.includes(name)) throw new Error(`Unknown flag --${name} for intake ${action}.`);
      if (name === "open-issue" || name === "create" || name === "all-projects") {
        if (value !== true) throw new Error(`--${name} does not take a value.`);
      } else if (value === true || (name !== "details" && name !== "search" && isBlankFlag(value))) {
        throw new Error(`--${name} needs a value.`);
      }
    }
    const project = factorySelector(request.cwd, text(flags.project));
    const outcomeId = text(flags.outcome);
    if (outcomeId !== undefined) {
      if (args.length || Object.keys(flags).some((flag) => flag !== "outcome" && flag !== "project")) {
        throw new Error("--outcome only accepts an operation ID and an optional --project.");
      }
      if (action === "add") {
        const outcome = await api.intakeAddOutcome({ ...project, attemptId: outcomeId });
        if (outcome.state === "committed") return intakeReply(["Add committed.", intakeRequestLine(outcome.request)], outcome);
        if (outcome.state === "abandoned") return intakeReply([`Add abandoned: request ${outcome.requestId}.`, outcome.message], outcome);
        if (outcome.state === "incomplete") {
          return intakeReply([`Add incomplete: request ${outcome.requestId}.`, outcome.message,
            "Use intake resume with this request ID in the same project and socket. Do not submit a new Add."], outcome);
        }
        return intakeReply(["No durable Add attempt was found in the selected project."], outcome);
      }
      const outcome = await api.intakeSendOutcome({ ...project, sendId: outcomeId });
      if (outcome.state === "not-seen") return intakeReply(["No durable Send was found in the selected project."], outcome);
      return intakeReply([
        `Send ${outcome.state}.`,
        ...outcome.results.map((row) => `#${row.number}  ${row.result}${row.result === "error" ? ` · ${row.error}` : ""}`),
      ], outcome);
    }
    const input = request.input as { operationId?: unknown; stdin?: unknown } | null;
    const operationId = () => typeof input?.operationId === "string" ? input.operationId : randomUUID();
    switch (action) {
      case "add": {
        if (args.length !== 1) throw new Error('Usage: orca-conductor intake add "<title>".');
        const details = flags.details === "-" ? input?.stdin : flags.details;
        if (flags.details === "-" && typeof details !== "string") throw new Error("--details - requires stdin from the public CLI.");
        const fields = intakeAddFieldsSchema.parse({ title: args[0], details, kind: text(flags.kind) ?? "feature", openIssue: flags["open-issue"] === true });
        fields.goesTo = await intakeTarget(api, project, text(flags["goes-to"]));
        return intakeAddReply(await api.intakeAdd({ ...project, ...fields, attemptId: operationId() }), project);
      }
      case "resume":
        if (args.length !== 1) throw new Error("Usage: orca-conductor intake resume <request-id>.");
        return intakeAddReply(await api.intakeResume({ ...project, requestId: intakeRequestIdSchema.parse(args[0]) }), project);
      case "abandon": {
        if (args.length !== 1 || !text(flags.project)) throw new Error("Usage: orca-conductor intake abandon <request-id> --project <id|path>.");
        const outcome = await api.intakeAbandon({ ...project, requestId: intakeRequestIdSchema.parse(args[0]) });
        return intakeReply([`Request ${outcome.requestId} abandoned. Its GitHub issue may still exist.`], outcome);
      }
      case "issues": {
        if (args.length) throw new Error("intake issues does not take positional arguments.");
        const limit = text(flags.limit);
        const query = intakeIssueFiltersSchema.parse({ filter: text(flags.filter), search: text(flags.search), limit: limit === undefined ? undefined : /^\d+$/.test(limit) ? Number(limit) : NaN });
        const result = await api.intakeIssues({ ...project, ...query });
        if (Array.isArray(result)) throw new Error("Expected one project's GitHub issues.");
        return intakeReply([
          ...result.issues.map(({ number, title, state, item }) => `#${number}  ${title} · ${state}${item?.stage ? ` · ${item.stage}` : ""}`),
          `${result.repository} · ${result.counts.notIn} not in factory · ${result.counts.in} in factory · ${result.counts.all} open`,
        ], result);
      }
      case "send": {
        const numbers = intakeSendNumbersSchema.parse(args.map((word) => /^\d+$/.test(word) ? Number(word) : NaN));
        const result = await api.intakeSend({ ...project, sendId: operationId(), numbers });
        return intakeReply([
          ...result.results.map((row) => `#${row.number}  ${row.result}${row.result === "error" ? ` · ${row.error}` : ""}`),
          `${result.labelled} labelled.`,
        ], result, result.results.some(({ result }) => result === "error") ? INTAKE_EXIT.error : INTAKE_EXIT.ok);
      }
      case "pending": {
        if (args.length) throw new Error("pending does not take positional arguments.");
        if (flags["all-projects"] && flags.project !== undefined) throw new Error("Use --project or --all-projects, not both.");
        const rows = factory ? null : await api.intakePending(flags["all-projects"] ? { allProjects: true } : project);
        const result = rows ?? await api.factoryPending(project);
        const error = !result.work && !result.paused ? result.githubError : null;
        return intakeReply([
          ...rows?.manual.map(({ requestId, title, kind }) => `${requestId}  ${title} · Manual · ${kind}`) ?? [],
          ...rows?.github.map(({ number, title }) => `#${number}  ${title} · GitHub`) ?? [],
          ...result.blocked.map(({ title, reason, resumeRequestId }) => `Blocked: ${title} · ${reason}${resumeRequestId ? ` · resume ${resumeRequestId}` : ""}`),
          result.githubError,
          error ? null : result.pausedReason ? pendingReason[result.pausedReason] : result.work ? `${result.count} waiting.` : "Nothing waiting.",
        ], result, error ? INTAKE_EXIT.error : result.work ? INTAKE_EXIT.ok : INTAKE_EXIT.noWork);
      }
      case "sweep": {
        if (args.length) throw new Error("intake sweep does not take positional arguments.");
        const result = await api.intakeSweep(project);
        return intakeReply([
          ...result.claimed.map(({ itemId, title, issue }) => `${itemId}  ${title}${issue ? ` · #${issue.number}` : ""}`),
          ...result.errors.map(({ source, message }) => `${source}: ${message}`),
          result.skipped ? pendingReason[result.skipped] : `${result.claimed.length} claimed · ${result.routed} routed`,
        ], result, result.errors.length ? INTAKE_EXIT.error : result.skipped ? INTAKE_EXIT.noWork : INTAKE_EXIT.ok);
      }
      case "automations": {
        if (args.length) throw new Error("intake automations does not take positional arguments.");
        const create = flags.create === true;
        const result = await api.intakeAutomations({ ...project, create });
        return intakeReply([
          ...result.automations.map((rule) => `${rule.name} · ${rule.trigger} · ${rule.status}`),
          result.reason,
        ], result, create && result.automations.some(({ status }) => status !== "exists" && status !== "created" && status !== "unconfigured") ? INTAKE_EXIT.error : INTAKE_EXIT.ok);
      }
      default:
        throw new Error(`Unknown intake action: ${action}.`);
    }
  } catch (error) {
    const { code, message } = intakeError(error);
    return intakeReply([message], { code, error: message }, INTAKE_EXIT.error);
  }
}

function routingLines(view: RoutingView): string[] {
  if (!view.ok) return [view.error.message];
  return [
    `${view.projectId} · fallback: ${view.fallback}`,
    ...view.rules.map((rule) => `${rule.when} → ${rule.workstream}${rule.firstStage ? ` › ${rule.firstStage}` : ""}${rule.active ? "" : ` · inactive: ${rule.problem}`}`),
    `${view.manual.when}: ${view.manual.workstream}.`,
  ];
}

async function handleRouting(api: Api, cwd: string, { words, flags }: Args): Promise<ShimResponse> {
  const [action] = words;
  const project = text(flags.project);
  const allowed = action === "list" ? ["project", "all-projects"] : action === "test" ? ["project", "label", "kind", "files"] : [];
  if (words.length !== 1 || allowed.length === 0 || Object.keys(flags).some((flag) => !allowed.includes(flag))
    || (flags.project !== undefined && !project)) return fail(`Use ${CLIENT_BIN} routing list or routing test. Routing rules are edited in the Conductor panel.`);
  const scope = factorySelector(cwd, project);
  if (action === "list") {
    if (flags["all-projects"] !== undefined && (flags["all-projects"] !== true || project)) return fail("Use --project or --all-projects, not both.");
    const result = await api.routing(flags["all-projects"] === true ? { allProjects: true } : scope);
    if (!result.ok) return { isError: true, text: result.error.message, data: result };
    if ("projects" in result) return ok(result.projects.flatMap(routingLines), result);
    return ok(routingLines(result), result);
  }
  if ([flags.label, flags.kind, flags.files].some(isBlankFlag)) return fail("Provide a value for --label, --kind and --files when used.");
  const result = await api.routingTest({
    ...scope, kind: text(flags.kind),
    labels: text(flags.label)?.split(",").map((label) => label.trim()),
    files: text(flags.files)?.split(",").map((file) => file.trim()),
  });
  if (!result.ok) return { isError: true, text: result.error.message, data: result };
  const { outcome } = result;
  const summary = outcome.outcome === "routed"
    ? `Routed to ${outcome.target.workstream}${outcome.target.block === null ? "" : `/${outcome.target.block}`}`
    : outcome.outcome === "needs" ? "Needs routing" : "Escalated";
  return ok([`${summary}: ${outcome.reason}`], result);
}

async function handleDigest(digest: ClientDeps["digest"], { words, flags }: Args): Promise<ShimResponse> {
  if (words.length || Object.entries(flags).some(([name, value]) => !["send", "json"].includes(name) || value !== true)) {
    return fail(`Usage: ${CLIENT_BIN} digest [--send] [--json]`);
  }
  if (!digest) return fail("Digest is not available in this worker.");
  try {
    const view = await digest.command(flags.send === true);
    if (!view) return ok([flags.send ? "Nothing to report." : "No digest yet."], { digest: null });
    const lines = [
      `Daily digest · ${view.at}${view.late ? " · late" : ""}`,
      `${view.counts.shipped} shipped, ${view.counts.waiting} waiting, ${view.counts.escalated} escalated`,
      ...view.projects.flatMap((project) => [
        "", project.name,
        ...project.shipped.map((row) => `  Shipped: ${row.label} ${row.title}`),
        ...project.waiting.map((row) => `  Waiting: ${row.label} ${row.title} · ${row.why}`),
        ...project.escalated.map((row) => `  Escalated: ${row.label} ${row.title} · ${row.why}`),
        ...(project.fallbackMoves ? [`  Fallback moves: ${project.fallbackMoves}`] : []),
        ...(project.stallNudges ? [`  Stall nudges: ${project.stallNudges}`] : []),
        ...(project.sections ?? []).flatMap((section) => [ `  ${section.title}`, ...section.lines.map((line) => `    ${line}`) ]),
      ]),
    ];
    return ok(lines, { digest: view });
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}

/** Runs one `orca-conductor` command. */
export async function handleClient(request: ShimRequest, deps: ClientDeps): Promise<ShimResponse> {
  const { api } = deps;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const command = request.command.trim().toLowerCase();
  const parsed = parseArgs(request.input, command === "items" || command === "events" ? FACTORY_FLAGS
    : command === "approvals" ? APPROVALS_VALUED : command === "workstreams" ? WORKSTREAM_FLAGS : command === "intake" ? INTAKE_VALUED : command === "routing" ? ROUTING_VALUED : undefined);
  const { words, flags } = parsed;
  if (command === "routing") return handleRouting(api, request.cwd, parsed);
  if (command === "approvals") return listApprovals(api, request.cwd, parsed);
  if (command === "intake" || (command === "factory" && words[0] === "pending")) {
    return handleIntake(request, api, parsed, command === "factory");
  }

  const leads = async () => (await api.state()).leads;
  const lead = async (given: string | undefined) => pickLead(await leads(), given);

  /** The session without a question the owner answered in the lead's own terminal or chat. */
  const settled = async (view: LeadView): Promise<LeadView> =>
    view.ownerQuestion && await deps.typedAnswer?.(view.terminalId).catch(() => false) ? { ...view, ownerQuestion: undefined } : view;

  /** Waits until the lead stops working: it replied, a brief waits, or it is blocked; or the time runs out. */
  const waitFor = async (terminalId: string, seconds: number) => {
    const deadline = now() + seconds * 1000;
    const started = now();
    let sawWork = false;
    let idleSince: number | null = null;
    for (;;) {
      const session = await api.session({ terminalId });
      if (!session) return fail(`The session ${terminalId} is gone.`);
      const view = await settled(session);
      const state = deps.state(terminalId) ?? view.state;
      const leadWorking = state === "working";
      // The lead doesn't wait for its members: it ends its turn while they work and is woken when they report. So the
      // session is still busy while a member works, and while results wait for the lead's next turn.
      const detail = !leadWorking && view.run?.status === "active" ? await api.runDetail({ runId: view.run.id }).catch(() => null) : null;
      const members = (detail?.members ?? []).filter((member) => !member.retired);
      const membersWorking = members.filter((member) => member.state === "working").length;
      const membersBlocked = members.filter((member) => member.state === "attention");
      const uncollected = members.filter((member) => !member.collected && member.state !== "working" && member.state !== "attention").length;
      const working = leadWorking || membersWorking > 0;
      if (working) {
        sawWork = true;
        idleSince = null;
      } else if (idleSince === null) idleSince = now();
      const briefWaits = !!view.pendingBrief && !view.pendingBrief.factory && !view.pendingBrief.confirmed;
      const idleFor = idleSince === null ? 0 : now() - idleSince;
      // Results the lead hasn't collected: give it time to start its integration turn.
      const settle = uncollected > 0 ? 90_000 : 4000;
      const outcome =
        view.ended ? "ended"
        : state === "blocked" ? "blocked"
        // A question stops the wait at once, also while the lead or its members still work.
        : view.ownerQuestion ? "question"
        : membersBlocked.length ? "member"
        : briefWaits && !working ? "brief"
        // An agent reports idle while it starts: idle counts once it worked, or after a while without working.
        : !working && ((sawWork && idleFor >= settle) || (!sawWork && now() - started >= 30_000 && idleFor >= settle)) ? "replied"
        : now() >= deadline ? "timeout"
        : null;
      if (outcome) {
        const reply = await deps.lastReply(terminalId).catch(() => null);
        const head = {
          ended: "The session has ended.",
          blocked: "The lead is waiting for a permission in Orca: allow or deny it there, then wait again.",
          question: `The lead asks you a question: answer it with \`${CLIENT_BIN} say ${terminalId} <answer>\`, then wait again.`,
          member: `A member waits for a person in Orca (a permission prompt in its terminal or chat): ${membersBlocked.map((member) => member.title).join(", ")}. Answer it there, then wait again.`,
          brief: "The lead recorded a brief and waits for confirmation: `confirm` it, or `say` what to change.",
          replied: "The lead finished its turn.",
          timeout: `Still working after ${seconds} s (the lead or its members): wait again.`,
        }[outcome];
        return ok([head, "", ...statusLines(view, reply)], { outcome, session: view, lastReply: reply });
      }
      await sleep(2000);
    }
  };

  switch (command) {
    case "digest": return handleDigest(deps.digest, parsed);
    case "commands": {
      const input = request.input;
      if (!input || typeof input !== "object" || !("args" in input) || Object.keys(input).length !== 1 ||
        !Array.isArray(input.args) || input.args.some(arg => typeof arg !== "string") ||
        words.length !== 1 || words[0] !== "list" || isBlankFlag(flags.project) ||
        (flags.json !== undefined && flags.json !== true) || Object.keys(flags).some(flag => flag !== "project" && flag !== "json") ||
        input.args.filter(arg => /^--project(?:=|$)/.test(arg)).length > 1) {
        return fail(`Use ${CLIENT_BIN} commands list [--project <id|path>] [--json].`);
      }
      if (!deps.readCommands) return fail("The command list is unavailable.");
      const view = await deps.readCommands(factorySelector(request.cwd, text(flags.project)));
      if (!view.ok) {
        const { code, message } = view.error;
        const reason = code === "error" ? "Could not read command history." : message;
        return { isError: true, text: reason, data: { ok: false, error: { code, message: reason } } };
      }
      const commands = view.commands.map(({ id, name, scope, last, usedBy }) => ({
        id, name, scope, last, usedBy: usedBy.some(use => use.kind === "unreadable") ? null : usedBy.length,
      }));
      return ok(commands.length ? commands.map(({ id, name, scope, last, usedBy }) =>
        `${id} · ${name} · ${scope ?? "Factory"} · ${resultChipText(last)} · ${usedBy === null ? "Used by could not be checked" : `Used by ${usedBy}`}`)
        : ["No commands."], { ok: true, projectId: view.projectId, commands });
    }
    case "approval-records": {
      const project = text(flags.project);
      if (words.length || Object.keys(flags).some((flag) => flag !== "project") || (flags.project !== undefined && !project)) {
        return fail(`Use ${CLIENT_BIN} approve --list [--project <id|path>].`);
      }
      try {
        const records = await api.approvalRecords(factorySelector(request.cwd, project));
        return ok(records.length ? records.map((record) => `${record.id} · ${record.kind} · ${record.state}${record.expiresAt ? ` · expires ${record.expiresAt}` : ""}`) : ["No approval records."], { records });
      } catch (error) {
        if (!(error instanceof ApprovalError)) throw error;
        return ownerResponse({ ok: false, code: error.code, error: error.message }, "");
      }
    }
    case "approval-for": {
      if (!request.input || typeof request.input !== "object") return fail("Select an exact plan or gate visit.");
      const lookup = request.input as ApprovalLookup;
      try {
        const record = await api.approvalFor(lookup);
        return ok([record ? `${record.id} · ${record.kind} · ${record.state}` : "No approval for that target."], { record });
      } catch (error) {
        if (!(error instanceof ApprovalError)) throw error;
        return ownerResponse({ ok: false, code: error.code, error: error.message }, "");
      }
    }
    case "":
    case "help":
    case "--help":
    case "-h":
      return ok([CLIENT_HELP], { help: CLIENT_HELP });

    case "skills": {
      const project = text(flags.project);
      const rescan = words[0] === "rescan";
      if (words.length !== (rescan ? 1 : 0) || isBlankFlag(flags.project) ||
        (flags.json !== undefined && flags.json !== true) || Object.keys(flags).some((flag) => flag !== "project" && flag !== "json")) {
        return fail(`Use ${CLIENT_BIN} skills [rescan] [--project <id|path>] [--json].`);
      }
      const selector = project ? factorySelector(request.cwd, project) : {};
      try {
        const view = await (rescan ? api.skillsRescan(selector) : api.skills(selector));
        const { scan, entries, givenTo, problems } = view;
        const diagnostic = Object.values(scan.agents).find((agent) => agent?.skillsError)?.skillsError?.text;
        const status = scan.cli === "missing" ? "Could not read skills from Orca: the CLI was not found."
          : diagnostic ? `Could not read skills from Orca: ${diagnostic}`
            : scan.scanning ? "Scanning skills on this Mac…"
              : !scan.scannedAt ? "Not scanned yet." : `Mac · scanned ${age(scan.scannedAt, now())} ago`;
        return ok([status, ...entries.map(({ name, kind, agents }) => {
          const key = skillNameKey(name);
          const uses = Object.hasOwn(givenTo, key) ? givenTo[key] : [];
          return `${name} · ${kind} · ${agents.join(", ") || "—"}${uses.map(({ label }) => ` · ${label}`).join("")}`;
        }),
        ...problems.map(({ label, name, kind, agents }) => `${label}: ${name} ${kind === "mcp" ? "is turned off for" : "is not installed for"} ${agents.join(", ")}`)], view);
      } catch (error) {
        return fail(error instanceof Error ? error.message : "Could not read the skills view.");
      }
    }

    case "projects": {
      const state = await api.state();
      const lines: string[] = [];
      for (const project of state.projects) {
        lines.push(`${project.name}  ${project.path}`);
        for (const team of project.teams) lines.push(`  team ${team.title} (${team.file})${team.mode ? ` · ${team.mode}` : ""}${team.errors.length ? ` · problems: ${team.errors.join("; ")}` : ""}`);
        if (project.teamProblem) lines.push(`  ${project.teamProblem}`);
        else if (!project.teams.length) lines.push("  no team file yet");
      }
      if (state.presetProblem !== undefined) lines.push("", state.presetProblem);
      else if (state.presets.length) lines.push("", "Presets:", ...state.presets.map((preset) => `  ${teamTitle(preset.team)} (${preset.id}) · ${preset.team.mode}`));
      return ok(lines.length ? lines : ["Orca has no projects yet."], {
        projects: state.projects, presets: state.presets.map((preset) => ({ id: preset.id, name: teamTitle(preset.team), mode: preset.team.mode })),
        ...(state.presetProblem !== undefined && { presetProblem: state.presetProblem }),
      });
    }

    case "presets": {
      const { presets, presetProblem } = await api.state();
      if (presetProblem !== undefined) return fail(presetProblem);
      return ok(presets.length ? presets.map(presetLine) : ["No presets yet. Save a team as a preset from the team editor."], {
        presets: presets.map((preset) => ({ id: preset.id, name: teamTitle(preset.team), mode: preset.team.mode, lead: preset.team.lead, roles: preset.team.roles.map((role) => ({ name: role.name, agent: role.agent, model: role.model })), candidates: preset.team.candidates.map((entry) => ({ name: entry.name, agent: entry.agent, model: entry.model })) })),
      });
    }

    case "sessions": {
      const list = await leads();
      const shown = flags.all ? list : list.filter((entry) => !entry.ended);
      return ok(shown.length ? shown.flatMap(sessionLines) : [`No team sessions. Start one with \`${CLIENT_BIN} start <path> <request>\`.`], { sessions: shown });
    }

    case "runs": {
      const flagValue = (name: string): string | undefined => {
        const raw = flags[name];
        if (raw === undefined) return undefined;
        return text(raw) ?? "";
      };
      const query: RunListQuery = {};
      const scope = flagValue("scope");
      if (scope === "") return fail("--scope needs a value.");
      if (scope !== undefined) query.scope = scope as RunListQuery["scope"];

      const status = flagValue("status");
      if (status === "") return fail("--status needs a value.");
      if (status !== undefined) query.status = status as RunListQuery["status"];

      const outcomeRaw = flagValue("outcome");
      if (outcomeRaw === "") return fail("--outcome needs a value.");
      let outcomes: string[] | undefined;
      if (outcomeRaw !== undefined) {
        outcomes = outcomeRaw.split(",").map((part) => part.trim()).filter(Boolean);
        query.outcome = outcomes as RunListQuery["outcome"];
      }

      const leadFlag = flagValue("lead");
      if (leadFlag === "") return fail("--lead needs a value.");
      if (leadFlag !== undefined) query.lead = leadFlag;

      const projectRaw = flagValue("project");
      if (projectRaw === "") return fail("--project needs a value.");
      let projectPath: string | undefined;
      if (projectRaw !== undefined) {
        projectPath = normalized(realOr(resolve(request.cwd, expand(projectRaw))));
        query.projectPath = projectPath;
      }

      const limitRaw = flagValue("limit");
      if (limitRaw === "") return fail("--limit needs a value.");
      if (limitRaw !== undefined) query.limit = Number(limitRaw);

      const cursorFlag = flagValue("cursor");
      if (cursorFlag === "") return fail("--cursor needs a value.");
      if (cursorFlag !== undefined) query.cursor = cursorFlag;

      try {
        const page = await api.runs(query);
        if (!page.entries.length) return ok(["No runs match."], page);
        const now = (deps.now ?? Date.now)();
        const quote = (value: string) => (value.includes(" ") ? JSON.stringify(value) : value);
        const lines = page.entries.map((entry: RunListEntry) => {
          const label = entry.status === "active" ? "active" : (entry.outcome ?? "unknown");
          return `${entry.id}  ${label}  ${entry.title} · ${entry.team ?? "-"} · ${entry.projectName ?? "-"} · ${age(entry.endedAt ?? entry.createdAt, now)}`;
        });
        if (page.nextCursor) {
          const parts = [`${CLIENT_BIN} runs`];
          if (scope !== undefined) parts.push("--scope", quote(scope));
          if (status !== undefined) parts.push("--status", quote(status));
          if (outcomes !== undefined) parts.push("--outcome", quote(outcomes.join(",")));
          if (leadFlag !== undefined) parts.push("--lead", quote(leadFlag));
          if (projectPath !== undefined) parts.push("--project", quote(projectPath));
          if (limitRaw !== undefined) parts.push("--limit", quote(limitRaw));
          parts.push("--cursor", page.nextCursor);
          lines.push(`More: ${parts.join(" ")}`);
        }
        return ok(lines, page);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    }

    case "start": {
      if (flags.language !== undefined) return fail("--language was removed: agents always work in English.");
      const [where, ...rest] = words;
      const requestText = rest.join(" ").trim();
      const usingPlan = flags.plan !== undefined;
      const planPath = text(flags.plan);
      if (usingPlan) {
        if (!where || !planPath) return fail(`Usage: ${CLIENT_BIN} start <workspace> --plan <file> [--phase <k>] [--entry <ref>] [<request>]`);
        if (flags.worktree !== undefined || flags.team !== undefined || flags.preset !== undefined) return fail("--plan cannot be used with --worktree, --team or --preset.");
      } else {
        if (flags.phase !== undefined || flags.entry !== undefined) return fail("--phase and --entry require --plan.");
        if (!where || !requestText) return fail(`Usage: ${CLIENT_BIN} start <project or workspace path> [--team <name>] [--mode <mode>] <request>`);
      }
      const state = await api.state();
      const place = placeOf(state.projects, await deps.workspaces().catch(() => []), where, usingPlan);
      if (!place) return usingPlan
        ? fail(`--plan requires an existing Orca workspace at ${where}.`)
        : fail(`Orca has no project at ${where}. Add the folder to Orca first; \`${CLIENT_BIN} projects\` lists them.`);
      const { project, path } = place;
      const mode = text(flags.mode);
      if (mode && !isTeamMode(mode)) return fail(`--mode takes ${TEAM_MODES.join(", ")}.`);
      let input: StartInput;
      let label: string;
      let warnings: string[] = [];
      if (planPath) {
        if (mode && mode !== "team") return fail("--plan runs in team mode.");
        const phaseText = text(flags.phase);
        const phase = phaseText === undefined ? undefined : Number(phaseText);
        if (flags.phase !== undefined && (!phaseText || !/^[1-9]\d*$/.test(phaseText) || !Number.isSafeInteger(phase))) return fail("--phase takes a positive phase number.");
        const entry = text(flags.entry);
        if (flags.entry !== undefined && !entry) return fail("--entry takes a git ref.");
        const imported = await importPlan({
          root: path, path: planPath, phase, entry, source: "start-plan",
          resolveTeam: (name) => resolvePlanTeam(path, name, async () => {
            if (state.presetProblem !== undefined) throw new Error(state.presetProblem);
            return state.presets;
          }),
        });
        if (!imported.ok) return fail(formatPlanErrors(imported.errors));
        const source = imported.team.source;
        input = {
          workspacePath: path,
          team: source.kind === "file" ? { ...source, root: path } : source,
          request: requestText || "Run the imported plan.",
          mode: "team",
          brief: { ...imported.pending, seq: 0, at: new Date(now()).toISOString() },
        };
        label = `${source.kind === "file" ? "the team" : "the preset"} ${teamTitle(imported.team.team)}`;
        warnings = imported.warnings;
      } else {
        // On ordinary starts, resolve the team from the project, even when starting in one of its worktrees.
        const presetWanted = text(flags.preset);
        if (flags.preset !== undefined && !presetWanted) return fail(`--preset takes a preset's name or id (\`${CLIENT_BIN} presets\` lists them).`);
        if (presetWanted && flags.team !== undefined) return fail("Give --team or --preset, not both.");
        if (!presetWanted && project.teamProblem) return fail(`${project.name}: ${project.teamProblem}`);
        const wanted = presetWanted ?? text(flags.team) ?? (project.teams.length === 1 ? project.teams[0]!.file : state.settings.defaultTeam || undefined);
        if (!wanted) {
          const hint = `${project.name} has ${project.teams.length ? `${project.teams.length} teams` : "no team file"}: name one with --team (${project.teams.map((team) => team.title).join(", ") || "none"})`;
          return fail(state.presetProblem !== undefined ? `${hint}. ${state.presetProblem}`
            : `${hint} or a preset with --preset (${state.presets.map((entry) => teamTitle(entry.team)).join(", ") || "none"}).`);
        }
        const key = wanted.toLowerCase();
        const file = presetWanted ? undefined
          : project.teams.find((team) => team.file === wanted || team.title.toLowerCase() === key || team.file.toLowerCase().endsWith(`/${key}.team.json`));
        if (!file && state.presetProblem !== undefined) return fail(state.presetProblem);
        const preset = file ? undefined : matchPreset(state.presets, wanted, "prefix");
        if (typeof preset === "string") return fail(preset);
        if (!file && !preset) {
          if (presetWanted) {
            const names = state.presets.map(({ team }) => JSON.stringify(teamTitle(team))).join(", ") || "none yet (save one from the team editor)";
            return fail(`No preset ${JSON.stringify(wanted)}. Presets: ${names}.`);
          }
          return fail(`No team or preset "${wanted}" for ${project.name}. Teams: ${project.teams.map((team) => team.title).join(", ") || "none"}; presets: ${state.presets.map((entry) => teamTitle(entry.team)).join(", ") || "none"}.`);
        }
        if (file?.errors.length) return fail(`The team file ${file.file} has problems: ${file.errors.join("; ")}`);
        const worktree = text(flags.worktree);
        input = {
          ...(worktree ? { projectPath: project.path, newWorkspace: { name: worktree } } : { workspacePath: path }),
          team: file ? { kind: "file", file: file.file, root: project.path } : { kind: "preset", presetId: preset!.id },
          request: requestText,
          ...(mode ? { mode: mode as TeamMode } : {}),
        };
        label = file ? `the team ${file.title}` : `the preset ${teamTitle(preset!.team)}`;
      }
      const started = await api.start(input);
      const head = [`Started ${label} in ${started.path}.`, `Lead: ${started.terminalId}`, ...warnings];
      if (flags.wait) {
        const waited = await waitFor(started.terminalId, Number(text(flags.wait) ?? 540) || 540);
        return { ...waited, text: [...head, "", waited.text].join("\n"), data: { started, ...(waited.data as object) } };
      }
      return ok([...head, `Next: \`${CLIENT_BIN} wait ${started.terminalId}\``], { started });
    }

    case "status": {
      const found = await lead(words[0]);
      if (typeof found === "string") return fail(found);
      const reply = await deps.lastReply(found.terminalId).catch(() => null);
      const session = await settled(found);
      return ok(statusLines(session, reply), { session, lastReply: reply });
    }

    case "wait": {
      const found = await lead(words[0]);
      if (typeof found === "string") return fail(found);
      const seconds = Math.min(Math.max(Number(text(flags.timeout) ?? 540) || 540, 5), 3600);
      return waitFor(found.terminalId, seconds);
    }

    case "say": {
      const [given, ...rest] = words;
      const message = rest.join(" ").trim();
      const found = await lead(given);
      if (typeof found === "string") return fail(found);
      if (!message) return fail(`Usage: ${CLIENT_BIN} say <lead> <message>`);
      if (found.ended) return fail("That session has ended.");
      const sent = await deps.send(found.terminalId, message);
      // The answer arrived; a failed save only leaves the question open, and must not look like a failed send.
      if (sent && found.ownerQuestion) await deps.answered?.(found.terminalId, found.ownerQuestion.id).catch(() => undefined);
      return sent ? ok([`Sent to ${found.terminalId}. \`${CLIENT_BIN} wait ${found.terminalId}\` waits for its answer.`], { sent: true }) : fail("Orca did not take the message: the lead's terminal may be gone.");
    }

    case "confirm": {
      const found = await lead(words[0]);
      if (typeof found === "string") return fail(found);
      if (!found.pendingBrief || found.pendingBrief.confirmed) return fail("No brief waits for confirmation in that session.");
      const result = await api.confirmBrief({ terminalId: found.terminalId });
      return result.ok ? ok([`Confirmed "${found.pendingBrief.brief.title}". The lead starts the team now.`], result) : fail("The brief could not be confirmed.");
    }

    case "mode": {
      const [given, mode] = words;
      const found = await lead(given);
      if (typeof found === "string") return fail(found);
      if (!mode || !isTeamMode(mode)) return fail(`Usage: ${CLIENT_BIN} mode <lead> <${TEAM_MODES.join("|")}>`);
      const result = await api.setMode({ terminalId: found.terminalId, mode });
      return result.ok ? ok([`The session runs in ${mode} mode now.`], result) : fail(result.error ?? "The mode could not be changed.");
    }

    case "report": {
      const given = words[0];
      const list = await leads();
      const found = given ? pickLead(list, given) : pickLead(list, undefined);
      const runId = typeof found === "string" ? given : found.run?.id;
      if (!runId) return fail(typeof found === "string" ? found : "That session has no run yet.");
      const run = await api.runDetail({ runId });
      if (!run) return fail(typeof found === "string" ? found : `No run ${runId}.`);
      if (flags.open) await api.openReport({ runId: run.id });
      return ok(reportLines(run), { run });
    }
    case "factory": {
      const [action] = words;
      if (action === "summary" && words.length === 1) return showFactorySummary(api, request.cwd, flags);
      if (action === "resume") return fail(`Use an interactive owner terminal to run ${CLIENT_BIN} factory resume.`);
      if (action === "pause" && flags.owner === true) return fail(`Use an interactive owner terminal to run ${CLIENT_BIN} factory pause --owner.`);
      if (words.length !== 1 || (action !== "settings" && action !== "status" && action !== "pause")) {
        return fail(`Usage: ${CLIENT_BIN} factory settings|status|pause [--project <id|path>]`);
      }
      if (isBlankFlag(flags.project)) return fail("--project needs a value.");
      const unknown = Object.keys(flags).find((key) => key !== "project" && key !== "json");
      if (unknown) return fail(`--${unknown} is not valid for factory ${action}.`);
      const selector = factorySelector(request.cwd, text(flags.project));
      if (action !== "settings") {
        const status = await (action === "pause" ? api.pause(selector) : api.factoryStatus(selector));
        if (!status.ok) return factoryFailure(status);
        return ok([
          status.paused ? `Factory paused${status.pausedSince ? ` since ${status.pausedSince}` : ""}.` : "Factory running.",
          status.hold?.reason === "quiet-hours" ? `Quiet hours until ${new Date(status.hold.until).toTimeString().slice(0, 5)}` : null,
          `${status.heldCount} held · intake sweep ${status.sweep.state}`,
        ], status);
      }
      const result = await api.factorySettings(selector);
      if (!result.ok) return factoryFailure(result);
      const { intake, routing, gates, commands } = result.settings;
      return ok([
        `Factory settings · ${result.source} · ${result.paused ? "Paused" : "Running"}`,
        result.path, result.stateError?.message,
        `Intake: GitHub ${intake.github.enabled ? `label ${intake.github.label}, every ${intake.sweepMinutes} min` : "off"} · Manual ${intake.manual.enabled ? "on" : "off"}`,
        `Routing: ${routing.rules.length} rules`,
        `Gates: Plan approval ${gates.planApproval ? "on" : "off"} · rework limit ${gates.reworkLimit} · escalate after ${gates.escalateAfterHours} h · Release stage ${gates.runReleaseStage ? "on" : "off"}`,
        `Decisions: ${result.decisions.map(({ name, fallback }) => `${name}: ${fallback ?? "advisory"}`).join(" · ")}`,
        `Commands: ${commands.length ? commands.map(({ name }) => name).join(", ") : "none"}`,
      ], result);
    }

    case "workstreams": {
      const [action, target] = words;
      if (!["list", "check", "presets", "install", "show"].includes(action) || words.length > 2
        || ((action === "list" || action === "presets") && target !== undefined)
        || (action === "install" && !target)) {
        return fail(`Usage: ${CLIENT_BIN} workstreams list|check [<id>]|presets|install <preset>|show [<id>] [--project <id|path>]`);
      }
      if (isBlankFlag(flags.project)) return fail("--project needs a value.");
      if (action === "install" && isBlankFlag(flags.as)) return fail("--as needs a value.");
      const unknown = Object.keys(flags).find((key) => key !== "project" && key !== "json"
        && !(key === "as" && action === "install") && !(key === "all-projects" && action === "show"));
      if (unknown) return fail(`--${unknown} is not valid for workstreams ${action}.`);
      const selector = factorySelector(request.cwd, text(flags.project));
      if (action === "show") {
        const allProjects = flags["all-projects"];
        if (allProjects !== undefined && (allProjects !== true || flags.project !== undefined)) return fail("Use --project or --all-projects, not both.");
        const result = await api.workstreams(allProjects ? { allProjects: true } : selector);
        const workstreams = target === undefined ? result.workstreams : result.workstreams.filter(({ id }) => id === target);
        const problems = result.projectProblems?.map(({ projectName, message }) => `${projectName}: ${message}`) ?? [];
        if (target !== undefined && !workstreams.length) return fail(problems.length
          ? [`No readable workstream "${target}".`, ...problems].join("\n") : `No workstream "${target}".`);
        const lines = workstreams.length || !problems.length ? workstreamTables(workstreams) : [];
        return ok(flags.json === true ? [] : [...lines, ...problems], { ...result, workstreams });
      }
      if (action === "install") {
        const id = text(flags.as);
        const result = await api.installFlowPreset({ ...selector, preset: target, ...(id !== undefined && { id }) });
        return result.ok ? ok([`Installed ${result.id} · ${result.path}`], result) : factoryFailure(result);
      }
      const result = await api.flows(selector);
      if (!result.ok) return factoryFailure(result);
      if (action === "presets") {
        return ok(result.presets.map((preset) => `${preset.id} · ${preset.name} · ${preset.installed ? "installed" : "not installed"} · teams: ${preset.needs.teams.join(", ") || "none"} · commands: ${preset.needs.commands.join(", ") || "none"}`), result);
      }
      const flows = target === undefined ? result.flows : result.flows.filter(({ id }) => id === target);
      const bad = target === undefined ? result.bad : result.bad.filter(({ id }) => id === target);
      if (target !== undefined && !flows.length && !bad.length) return fail(`No workstream "${target}".`);
      const badLines = bad.map(({ id, code, message }) => `${id}: ${message} (${code})`);
      if (action === "check") {
        const lines = [...flows.flatMap(({ id, problems }) => problems.length ? problems.map(({ text }) => `${id} · ${text}`) : [`${id} · no problems`]), ...badLines];
        const answer = ok(lines.length ? lines : ["No workstreams found."], { ...result, flows, bad });
        return { ...answer, isError: bad.length > 0 || flows.some(({ problems }) => problems.length > 0) };
      }
      const lines = [...flows.map(({ flow, counts, problems }) => `${flow.name} · ${formatFlowCounts(counts)} · ${problems.length} problem${problems.length === 1 ? "" : "s"}`), ...badLines];
      return ok(lines.length ? lines : ["No workstreams found."], result);
    }

    case "items": {
      for (const flag of ["status", "kind", "project", "limit"] as const) if (isBlankFlag(flags[flag])) return fail(`--${flag} needs a value.`);
      const query: ItemsQuery = {};
      if (flags.limit !== undefined) query.limit = Number(text(flags.limit));
      if (typeof flags.status === "string") query.status = flags.status as ItemsQuery["status"];
      if (typeof flags.kind === "string") query.kind = flags.kind as ItemsQuery["kind"];
      if (typeof flags.project === "string") query.projectPath = normalized(realOr(resolve(request.cwd, expand(flags.project))));
      let items;
      try {
        items = await api.items(query);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
      return ok(items.length ? items.map((item) => `${item.label}  ${item.status}  ${item.title} · ${item.currentStage ?? "-"} · ${item.projectName ?? "-"} · ${item.runCount} runs`) : ["No items match."], { items });
    }

    case "limits": {
      if (words.length && (words[0] !== "clear" || words.length !== 2)) {
        return fail(`Usage: ${CLIENT_BIN} limits [clear <model|key>]`);
      }
      const view = await api.limits();
      if (!view.ok) return { ...fail(view.problem ?? "Limit detection is not running."), data: view };
      if (words[0] === "clear") {
        const name = words[1]!;
        let key = view.limits.find((limit) => limit.key === name)?.key;
        if (!key) {
          const keys = view.limits.filter((limit) => (limit.model ?? "default") === name).map((limit) => limit.key);
          if (keys.length > 1) return fail(`Model "${name}" matches multiple limits: ${keys.join(", ")}. Use a key.`);
          key = keys[0];
        }
        if (!key) return fail("No such limit.");
        const result = await api.clearLimit({ key });
        return result.ok ? ok([`Cleared the limit for ${key}.`], result) : fail(result.error);
      }

      const clock = (at: string) => new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
      const lines = view.limits.filter((limit) => limit.active).map(({ model, since, resetsAt, expiresAt }) =>
        `${model ?? "default"} limited since ${since}; ${resetsAt ? `resets at ${clock(resetsAt)}` : `reset time unknown, assumed free by ${clock(expiresAt)}`}`,
      );
      if (!lines.length) lines.push("No model is limited.");
      return ok([...lines, view.problem], view);
    }

    case "decisions": {
      if (words.length !== 1 || words[0] !== "list" || Object.keys(flags).some(key => !["outcome", "limit", "all", "json"].includes(key))
        || (flags.all !== undefined && flags.all !== true) || (flags.json !== undefined && flags.json !== true)) {
        return fail(`Use ${CLIENT_BIN} decisions list [--outcome <outcome>] [--limit n] [--all] [--json].`);
      }
      const outcome = text(flags.outcome);
      if (flags.outcome !== undefined && outcome !== "decided" && outcome !== "advice" && outcome !== "sent-to-you" && outcome !== "no-answer") {
        return fail("Use --outcome decided|advice|sent-to-you|no-answer.");
      }
      const limit = text(flags.limit);
      if (flags.limit !== undefined && (!limit || !/^[1-9]\d*$/.test(limit) || Number(limit) > 100)) return fail("Use --limit 1–100.");
      try {
        let scope: DecisionsQuery["scope"] = { allProjects: true };
        if (!flags.all) {
          const place = placeOf((await api.state()).projects, await deps.workspaces(), request.cwd);
          if (!place) return fail("Open a project directory or use --all.");
          scope = { projectId: place.project.id };
        }
        const page = await api.decisions({ scope, ...(limit && { limit: Number(limit) }),
          ...(outcome && { outcome: outcome as DecisionsQuery["outcome"] }) });
        const lines = page.rows.map(row => {
          const undo = row.undo.state === "available" ? `undo until ${row.undo.until}` : row.undo.message;
          return [row.id, row.point, row.itemLabel, `${row.answerText} ${row.score ?? "-"}`, row.outcome, undo]
            .filter(Boolean).join("  ").replace(/[\r\n]+/g, " ");
        });
        if (page.unreadableProjects?.length) lines.push(`Decision history incomplete. Unreadable projects: ${page.unreadableProjects.join(", ")}.`);
        if (!lines.length) lines.push(page.roundTrips.length ? "No decisions match." : "Jev has made no decisions.");
        return ok(lines, page);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
    }
    case "events": {
      for (const flag of ["limit", "item", "run", "kind", "before"] as const) if (isBlankFlag(flags[flag])) return fail(`--${flag} needs a value.`);
      const query: EventsQuery = {};
      if (flags.limit !== undefined) query.limit = Number(text(flags.limit));
      // Exact ids keep the caller's spelling, so the continuation line replays the same query.
      if (typeof flags.item === "string") query.itemId = flags.item;
      if (typeof flags.run === "string") query.runId = flags.run;
      if (typeof flags.kind === "string") query.kind = [flags.kind as NonNullable<EventsQuery["kind"]>[number]];
      if (typeof flags.before === "string") query.before = flags.before;
      let page;
      try {
        page = await api.events(query);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
      const lines = page.events.length ? page.events.map((event) => `${event.kind}  ${event.text} · ${event.meta || "-"} · ${event.itemId ?? "-"} · ${event.runId ?? "-"}`) : ["No events match."];
      if (page.nextBefore !== null) {
        const given = [["limit", flags.limit], ["item", flags.item], ["run", flags.run], ["kind", flags.kind]]
          .filter(([, value]) => typeof value === "string")
          .map(([name, value]) => shellQuote(`--${name}=${value}`));
        lines.push("", `More: ${[CLIENT_BIN, "events", ...given, "--before", shellQuote(page.nextBefore)].join(" ")}`);
      }
      if (page.unreadableProjects?.length) lines.push(`Undo status unavailable. Unreadable projects: ${page.unreadableProjects.join(", ")}.`);
      return ok(lines, page);
    }
    case "end": {
      const found = await lead(words[0]);
      if (typeof found === "string") return fail(found);
      await api.endSession({ terminalId: found.terminalId });
      return ok([`Ended the session ${found.terminalId}. Its agents stay open in Orca.`], { ended: true });
    }

    default:
      return fail(`Unknown command "${request.command}".\n\n${CLIENT_HELP}`);
  }
}

function workstreamTables(workstreams: WorkstreamsView["workstreams"]): string[] {
  const lines: string[] = [];
  for (const flow of workstreams) {
    if (lines.length) lines.push("");
    lines.push(`${flow.projectName} · ${flow.name} (${flow.id})`);
    if (flow.blocks.length) {
      const headers = ["Stage", "Title", "Kind", "Team", "Exit", "Items", "State"];
      const rows = flow.blocks.map(({ stage, title, kind, team, exit, live }) => [
        stage ?? "-", title, kind, team ?? "-", exit ? exit.command ? `${exit.by}: ${exit.command}` : exit.by : "-",
        live ? String(live.items) : "-", live?.state ?? "-",
      ]);
      const widths = headers.map((header, i) => rows.reduce((width, row) => Math.max(width, row[i].length), header.length));
      for (const row of [headers, ...rows]) lines.push(row.map((cell, i) => i === widths.length - 1 ? cell : cell.padEnd(widths[i])).join("  "));
    }
    if (flow.problems.length) {
      lines.push("Problems:");
      for (const problem of flow.problems) lines.push(`- ${problem.text}`);
    }
  }
  return lines.length ? lines : ["No workstreams found."];
}
