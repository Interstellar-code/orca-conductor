import { z } from "zod";
import { archiveMarkdown, changesOf, closingOf, criteriaOf, decisionsOf, itemNowOf, journeyOf, timelineOf } from "../shared/archive-detail";
import type { ArchiveAction, ArchiveDetail, ArchivePage, ArchiveQuery, ArchiveRow } from "../shared/board-views";
import type { Run } from "../shared/collab";
import type { FactoryEvent, WorkItem } from "../shared/work-items";
import type { RunDetail } from "../shared/views";
import type { ReopenResult } from "./work-items";

type ReopenTarget = { runId: string; projectId: string; itemId: string };
type ReopenFailure = "run-gone" | Extract<ArchiveAction | ReopenResult, { ok: false }>["reason"];
const reopenMessages = {
  "run-gone": "The ended run is no longer available.",
  "item-gone": "The work item is no longer available.",
  "item-damaged": "The work item could not be read.",
  "item-live": "The work item already has a live run.",
  "item-moved": "The work item changed since this run ended.",
  "item-shipped": "Shipped work cannot be reopened.",
  "item-unavailable": "The work item's current state could not be checked.",
  "no-item": "This run has no work item to reopen.",
  "team-gone": "The original team is no longer available.",
  "workspace-gone": "The original workspace is no longer available.",
  "busy": "The work item is busy. Try again.",
  "gate-pending": "The work item has a pending gate change.",
} satisfies Record<ReopenFailure, string>;

function cannotReopen(reason: ReopenFailure) {
  return { ok: false as const, reason, message: reopenMessages[reason] };
}

export interface BoardArchiveDeps {
  rows(projectId?: string): Promise<ArchiveRow[]>;
  row(runId: string, projectId?: string): Promise<ArchiveRow | null>;
  journey(itemId: string, projectId?: string): Promise<ArchiveRow[]>;
  runDetail(input: { runId: string }): Promise<Pick<RunDetail, "members" | "tasks"> | null>;
  rawRun(runId: string): Promise<Run | null>;
  lead(leadId: string): (NonNullable<ArchiveDetail["lead"]> & { path: string; projectId: string | null }) | null;
  workspaceExists(path: string): boolean;
  item(id: string): Promise<WorkItem | null>;
  events(runId: string): Promise<FactoryEvent[]>;
  liveRuns(): Promise<Run[]>;
  resolveProject(projectId?: string): Promise<string>;
  reopen?(target: ReopenTarget): Promise<{ ok: true } | Extract<ReopenResult, { ok: false }>>;
  followUp?(run: Run, projectId: string): Promise<{ ok: true; terminalId: string } | Extract<ArchiveAction, { ok: false }>>;
}

const querySchema = z.strictObject({
  projectId: z.string().optional(), allProjects: z.boolean().optional(), q: z.string().optional(),
  workstream: z.string().optional(), team: z.string().optional(), outcome: z.array(z.enum(["done", "partial", "failed", "cancelled", "unknown"])).optional(),
  endedAfter: z.string().optional(), sort: z.enum(["newest", "oldest"]).optional(), limit: z.number().int().min(1).max(200).default(50), cursor: z.string().optional(),
}).refine(value => !value.allProjects || !value.projectId, "Select one project or all projects.");
type Query = ArchiveQuery & { allProjects?: boolean };
type Scope = { projectId?: string; allProjects?: boolean };
const scopeSchema = z.object({ projectId: z.string().optional(), allProjects: z.boolean().optional() })
  .refine(value => !value.allProjects || !value.projectId, "Select one project or all projects.");

export function createBoardArchiveApi(deps: BoardArchiveDeps) {
  async function projectFor(scope: Scope): Promise<string | undefined> {
    const input = scopeSchema.parse(scope);
    return input.allProjects ? undefined : deps.resolveProject(input.projectId);
  }
  async function list(query: Query = {}): Promise<ArchivePage> {
    const input = querySchema.parse(query);
    const all = await deps.rows(await projectFor(input));
    const counts = new Map<string, number>();
    for (const row of all) if (row.itemId) counts.set(row.itemId, (counts.get(row.itemId) ?? 0) + 1);
    const workstreams = new Map<string, { id: string; name: string; color: string; count: number }>();
    const teams = new Map<string, number>();
    let none = 0, unknown = 0;
    for (const row of all) {
      if (row.workstream) { const prior = workstreams.get(row.workstream.id); workstreams.set(row.workstream.id, { ...row.workstream, count: (prior?.count ?? 0) + 1 }); } else none++;
      if (row.team) teams.set(row.team, (teams.get(row.team) ?? 0) + 1);
      if (!row.outcome) unknown++;
    }
    const q = input.q?.trim().toLocaleLowerCase();
    const filtered = all.filter(row => (!input.workstream || (input.workstream === "none" ? !row.workstream : row.workstream?.id === input.workstream))
      && (!input.team || row.team === input.team) && (!input.outcome?.length || input.outcome.includes(row.outcome ?? "unknown"))
      && (!input.endedAfter || (row.endedAt ?? row.createdAt) >= input.endedAfter)
      && (!q || [row.id, row.title, row.itemLabel, row.itemTitle, row.team, row.workstream?.name, row.stage, row.notes].some(value => value?.toLocaleLowerCase().includes(q))));
    filtered.sort((a, b) => ((a.endedAt ?? a.createdAt).localeCompare(b.endedAt ?? b.createdAt) || a.id.localeCompare(b.id)) * (input.sort === "oldest" ? 1 : -1));
    let offset = 0;
    if (input.cursor) { offset = filtered.findIndex(row => row.id === input.cursor) + 1; if (!offset) throw new Error("Invalid archive cursor"); }
    const page = filtered.slice(offset, offset + input.limit).map(row => ({ ...row, itemRuns: row.itemId ? counts.get(row.itemId) ?? 0 : 0 }));
    return { rows: page, total: filtered.length, nextCursor: offset + page.length < filtered.length ? page[page.length - 1].id : null,
      facets: { workstreams: [...workstreams.values()], none, teams: [...teams].map(([title, count]) => ({ title, count })), unknown } };
  }
  async function detail(input: { runId: string } & Scope): Promise<ArchiveDetail | null> {
    const projectId = await projectFor(input);
    const row = await deps.row(input.runId, projectId);
    if (!row) return null;
    const raw = await deps.rawRun(input.runId);
    if (!raw || raw.status !== "closed") return null;
    const projected = await deps.runDetail({ runId: input.runId });
    if (!projected) return null;
    const projectRows = raw.itemId ? await deps.journey(raw.itemId, projectId) : [];
    const problems: ArchiveDetail["problems"] = [];
    const [itemResult, eventsResult, liveResult] = await Promise.allSettled([raw.itemId ? deps.item(raw.itemId) : Promise.resolve(null), deps.events(input.runId), raw.itemId ? deps.liveRuns() : Promise.resolve([])]);
    if (itemResult.status === "rejected") problems.push({ part: "item", message: String(itemResult.reason) });
    if (eventsResult.status === "rejected") problems.push({ part: "events", message: String(eventsResult.reason) });
    if (liveResult.status === "rejected") problems.push({ part: "item", message: String(liveResult.reason) });
    const item = itemResult.status === "fulfilled" ? itemResult.value : null;
    const sameProject = !item || item.projectId === row.projectId;
    const now = raw.itemId && sameProject && itemResult.status === "fulfilled" && liveResult.status === "fulfilled"
      ? itemNowOf(item, liveResult.value.filter((run) => run.projectId === row.projectId)) : null;
    const leadRecord = deps.lead(raw.leadAgentId);
    const lead = leadRecord && (!leadRecord.projectId || leadRecord.projectId === row.projectId) ? leadRecord : null;
    const itemBlock: Extract<ArchiveAction, { ok: false }>["reason"] | null = !raw.itemId ? null
      : !sameProject ? "item-moved"
      : !now ? "item-unavailable"
      : now.kind === "live" ? "item-live"
      : now.kind === "shipped" ? "item-shipped"
      : now.kind === "gone" || (now.kind === "ended" && item?.visits.at(-1)?.runId === raw.id) ? null
      : "item-moved";
    const followUp: ArchiveAction = itemBlock ? { ok: false, reason: itemBlock }
      : !lead ? { ok: false, reason: "team-gone" }
      : !lead.path || !deps.workspaceExists(lead.path) ? { ok: false, reason: "workspace-gone" }
      : { ok: true };
    const reopen: ArchiveAction = itemBlock ? { ok: false, reason: itemBlock }
      : !raw.itemId ? { ok: false, reason: "no-item" }
      : !item ? { ok: false, reason: "item-gone" }
      : { ok: true };
    const events = eventsResult.status === "fulfilled" ? eventsResult.value : [];
    return { row, lead: lead && { agent: lead.agent, model: lead.model }, closing: closingOf(raw), hasBrief: !!raw.brief, criteria: criteriaOf(raw),
      journey: raw.itemId ? journeyOf(projectRows, raw.itemId) : [], now, followUp, reopen,
      members: projected.members.map(member => ({ role: member.role, agent: member.agent, model: member.model, state: member.retired ? "retired" : member.state, result: member.result })),
      tasks: projected.tasks.map(task => ({ id: task.id, title: task.title, state: task.state === "done" ? "done" : task.state === "dropped" ? "dropped" : "open", owner: task.ownerTitle, result: task.result, sentBack: !!task.feedback })),
      decisions: decisionsOf(events), changes: changesOf(raw.tasks), timeline: timelineOf(raw, events, raw.id), problems };
  }
  return {
    archiveRuns: list,
    archiveDetail: detail,
    async archiveFollowUp(input: { runId: string } & Scope) {
      const parsed = z.strictObject({ runId: z.string().min(1), projectId: z.string().optional(), allProjects: z.boolean().optional() }).parse(input);
      const view = await detail(parsed);
      if (!view) return cannotReopen("run-gone");
      if (!view.followUp.ok) return cannotReopen(view.followUp.reason);
      const run = await deps.rawRun(view.row.id);
      if (!run || run.status !== "closed") return cannotReopen("run-gone");
      if (!view.row.projectId || !deps.followUp) return cannotReopen("workspace-gone");
      const result = await deps.followUp(run, view.row.projectId);
      return result.ok ? result : cannotReopen(result.reason);
    },
    async archiveReopen(input: { runId: string } & Scope) {
      const parsed = z.strictObject({ runId: z.string().min(1), projectId: z.string().optional(), allProjects: z.boolean().optional() }).parse(input);
      const view = await detail(parsed);
      if (!view) return cannotReopen("run-gone");
      if (!view.reopen.ok) return cannotReopen(view.reopen.reason);
      const { itemId, projectId } = view.row;
      if (!itemId || !projectId || !deps.reopen) return cannotReopen("item-unavailable");
      const result = await deps.reopen({ runId: view.row.id, itemId, projectId });
      return result.ok ? { ok: true as const } : cannotReopen(result.reason);
    },
    async archiveExport(input: { runId: string; format: "markdown" | "json" } & Scope) {
      const parsed = z.strictObject({ runId: z.string().min(1), format: z.enum(["markdown", "json"]), projectId: z.string().optional(), allProjects: z.boolean().optional() }).parse(input);
      const projectId = await projectFor(parsed);
      if (!await deps.row(parsed.runId, projectId)) throw new Error("Run not found");
      const run = await deps.rawRun(parsed.runId);
      if (!run || run.status !== "closed") throw new Error("Run not found");
      if (parsed.format === "json") return { filename: `${run.id}.json`, mime: "application/json", text: JSON.stringify(run, null, 2) };
      const view = await detail({ runId: run.id, projectId: parsed.projectId, allProjects: parsed.allProjects });
      if (!view) throw new Error("Run not found");
      const slug = run.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "run";
      return { filename: `${run.id}-${slug}.md`, mime: "text/markdown", text: archiveMarkdown(view) };
    },
  };
}
