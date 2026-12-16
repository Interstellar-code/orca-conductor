// The runs list: one row per run, of every lead, live and archived. Pure: it reads no file and calls no Orca.
import type { Run, RunOutcome } from "../shared/collab";
import { runCounts } from "../shared/run-counts";
import { teamTitle, type Team } from "../shared/team";
import type { ArchivedRunView, RunListEntry, RunListPage, RunListQuery, RunScope } from "../shared/views";

/** The lead session fields a list entry needs. */
export interface LeadLike {
  terminalId: string;
  /** The lead's checkout. */
  path: string;
  projectId: string | null;
  projectName: string;
  source: { kind: "file"; file: string } | { kind: "preset"; presetId: string } | { kind: "inline" };
  team: Team;
}

/** Project IDs for paths owned by exactly one project. */
export function projectsByPath(workspaces: { path: string; projectId?: string | null }[]): Map<string, string | null> {
  const projects = new Map<string, string | null>();
  for (const { path, projectId } of workspaces) {
    if (!projects.has(path)) projects.set(path, projectId ?? null);
    else if (projects.get(path) !== projectId) projects.set(path, null);
  }
  return projects;
}

const SCOPES = ["live", "archived", "all"] as const;
const STATUSES = ["active", "closed"] as const;
const OUTCOMES = ["done", "partial", "failed", "cancelled", "unknown"] as const;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

/** A live run as a list row: what the run knows, plus what its lead session knows. */
export function runEntry(run: Run, lead: LeadLike | undefined): RunListEntry {
  const counts = runCounts(run);
  return {
    id: run.id,
    archived: false,
    mode: run.mode,
    title: run.title,
    status: run.status,
    outcome: run.outcome,
    outcomeBy: run.outcomeBy,
    endReason: run.endReason,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
    endedAt: run.endedAt,
    leadAgentId: run.leadAgentId,
    team: lead ? teamTitle(lead.team, lead.source.kind === "file" ? lead.source.file : undefined) : null,
    projectId: lead?.projectId ?? null,
    projectPath: lead?.path ?? null,
    projectName: lead?.projectName ?? null,
    tasks: counts.tasks,
    members: counts.members,
    ...(run.limitWait && { limitWait: run.limitWait }),
  };
}

/** An archived row retains its checkout and gets its project from the lead or an unambiguous workspace. */
export function archivedEntry(row: ArchivedRunView, lead: LeadLike | undefined, projectId: string | null = null): RunListEntry {
  return {
    id: row.id,
    archived: true,
    mode: row.mode,
    title: row.title,
    status: "closed",
    outcome: row.outcome,
    outcomeBy: row.outcomeBy,
    endReason: row.endReason,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    endedAt: row.endedAt,
    leadAgentId: row.leadAgentId,
    team: row.team,
    projectId: lead ? lead.projectId : projectId,
    projectPath: row.projectPath,
    projectName: row.projectName,
    tasks: row.tasks,
    members: row.members,
  };
}

/** The cursor of a page: where the next one starts, as the last entry's key. */
export function encodeCursor(entry: RunListEntry, activity = false): string {
  return Buffer.from(JSON.stringify(activity
    ? { createdAt: entry.updatedAt, id: entry.id, status: entry.status }
    : { createdAt: entry.createdAt, id: entry.id })).toString("base64url");
}

/** The key a cursor names; anything else is not a cursor. */
export function decodeCursor(text: string): { createdAt: string; id: string; status?: RunListEntry["status"] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(text, "base64url").toString("utf8"));
  } catch {
    throw new Error("This cursor is not valid: start from the first page.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("This cursor is not valid: start from the first page.");
  const { createdAt, id, status } = parsed as { createdAt?: unknown; id?: unknown; status?: unknown };
  if (typeof createdAt !== "string" || !createdAt || typeof id !== "string" || !id
    || (status !== undefined && status !== "active" && status !== "closed")) throw new Error("This cursor is not valid: start from the first page.");
  return { createdAt, id, status };
}

/**
 * The runs of every lead, newest first: the live runs and the archived ones, joined under one row shape.
 * A live run without a lead has no project; an orphaned archive can resolve its checkout from workspaces.
 */
export function listRuns(liveRuns: Run[], archivedRows: ArchivedRunView[], leads: LeadLike[], query: RunListQuery = {},
  workspaces: { path: string; projectId?: string | null }[] = [], waitsForChecks?: (run: Run) => boolean): RunListPage {
  const scope = readScope(query.scope);
  const status = readStatus(query.status);
  if (query.waitingOn !== undefined && query.waitingOn !== "checks") throw new Error('waitingOn must be "checks".');
  const outcomes = readOutcomes(query.outcome);
  const leadText = readText(query.lead, "lead");
  const projectPath = readText(query.projectPath, "projectPath");
  const projectId = readText(query.projectId, "projectId");
  const endedAfter = query.endedAfter === undefined ? undefined : Date.parse(readText(query.endedAfter, "endedAfter"));
  if (Number.isNaN(endedAfter)) throw new Error(`Invalid endedAfter "${query.endedAfter}": use an ISO date.`);
  const limit = readLimit(query.limit);
  if (query.order !== undefined && query.order !== "activity") throw new Error('order must be "activity".');
  const activity = query.order === "activity";
  const cursor = query.cursor === undefined ? null : decodeCursor(readText(query.cursor, "cursor"));
  if (cursor && activity !== (cursor.status !== undefined)) throw new Error("This cursor is not valid: start from the first page.");
  const leadId = resolveLead(leadText, liveRuns, archivedRows, leads);

  const leadMap = new Map(leads.map((lead) => [lead.terminalId, lead]));
  const entries: RunListEntry[] = [];
  if (scope === "live" || scope === "all") {
    for (const run of liveRuns) {
      if (query.waitingOn && (run.status !== "closed" || !waitsForChecks?.(run))) continue;
      const lead = leadMap.get(run.leadAgentId);
      if (!projectId || lead?.projectId === projectId) entries.push(runEntry(run, lead));
    }
  }
  if (!query.waitingOn && (scope === "archived" || scope === "all")) {
    // A run being archived is briefly in both places: the live one wins, whatever the scope.
    const liveIds = new Set(liveRuns.map((run) => run.id));
    const pathProjects = projectsByPath(workspaces);
    for (const row of archivedRows) {
      if (liveIds.has(row.id)) continue;
      const lead = leadMap.get(row.leadAgentId);
      const entry = archivedEntry(row, lead, row.projectPath ? pathProjects.get(row.projectPath) ?? null : null);
      if (!projectId || entry.projectId === projectId) entries.push(entry);
    }
  }

  const matching = entries.filter((entry) => {
    if (status && entry.status !== status) return false;
    if (endedAfter !== undefined && !(entry.endedAt !== null && Date.parse(entry.endedAt) >= endedAfter)) return false;
    if (outcomes && outcomes.length > 0) {
      // An outcome filter only matches closed runs: an active run has none yet.
      if (entry.status !== "closed") return false;
      if (!outcomes.includes(entry.outcome ?? "unknown")) return false;
    }
    if (leadId && entry.leadAgentId !== leadId) return false;
    if (projectPath && entry.projectPath !== projectPath) return false;
    return true;
  });
  const descending = (a: string, b: string) => a < b ? 1 : a > b ? -1 : 0;
  const date = (entry: RunListEntry) => activity ? entry.updatedAt : entry.createdAt;
  const rank = (status: RunListEntry["status"] | undefined) => Number(activity && status === "closed");
  matching.sort((a, b) => rank(a.status) - rank(b.status) || descending(date(a), date(b)) || descending(a.id, b.id));

  const total = matching.length;
  const after = cursor ? matching.filter((entry) =>
    (rank(entry.status) - rank(cursor.status) || descending(date(entry), cursor.createdAt) || descending(entry.id, cursor.id)) > 0) : matching;
  const page = after.slice(0, limit);
  const nextCursor = page.length > 0 && after.length > page.length ? encodeCursor(page[page.length - 1], activity) : null;
  return { entries: page, total, nextCursor };
}

function readScope(value: unknown): RunScope {
  if (value === undefined) return "live";
  if (typeof value !== "string") throw new Error("scope must be text.");
  if (!SCOPES.includes(value as (typeof SCOPES)[number])) throw new Error(`Unknown scope "${value}": use live, archived or all.`);
  return value as RunScope;
}

function readStatus(value: unknown): "active" | "closed" | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error("status must be text.");
  if (!STATUSES.includes(value as (typeof STATUSES)[number])) throw new Error(`Unknown status "${value}": use active or closed.`);
  return value as "active" | "closed";
}

function readOutcomes(value: unknown): (RunOutcome | "unknown")[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("outcome must be a list.");
  const outcomes: (RunOutcome | "unknown")[] = [];
  for (const item of value) {
    if (typeof item !== "string") throw new Error("outcome must be text.");
    if (!OUTCOMES.includes(item as (typeof OUTCOMES)[number])) throw new Error(`Unknown outcome "${item}": use done, partial, failed, cancelled or unknown.`);
    outcomes.push(item as RunOutcome | "unknown");
  }
  return outcomes;
}

function readText(value: unknown, field: string): string {
  if (value === undefined) return "";
  if (typeof value !== "string") throw new Error(`${field} must be text.`);
  return value;
}

function readLimit(value: unknown): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_LIMIT) throw new Error("limit must be a whole number from 1 to 200.");
  return value;
}

/** The one lead a query names: an exact id, else the only id that starts with it. */
function resolveLead(text: string, liveRuns: Run[], archivedRows: ArchivedRunView[], leads: LeadLike[]): string | null {
  if (!text) return null;
  const ids = new Set<string>();
  for (const lead of leads) ids.add(lead.terminalId);
  for (const run of liveRuns) ids.add(run.leadAgentId);
  for (const row of archivedRows) ids.add(row.leadAgentId);
  if (ids.has(text)) return text;
  const matches = [...ids].filter((id) => id.startsWith(text)).sort();
  if (matches.length === 0) throw new Error(`No lead matches "${text}".`);
  if (matches.length > 1) {
    const shown = matches.slice(0, 5).join(", ");
    const more = matches.length > 5 ? ` and ${matches.length - 5} more` : "";
    throw new Error(`"${text}" matches ${matches.length} leads: ${shown}${more}.`);
  }
  return matches[0];
}
