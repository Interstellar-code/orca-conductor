import { z } from "zod";
import { askedBy, boardRunStatus, filterRows, splitOrder, type BoardRunFilter, type BoardRunStatus } from "../shared/board-runs";
import type { OverviewDirectRun } from "../shared/board-views";
import { teamTitle } from "../shared/team";
import type { EndReason } from "../shared/collab";
import type { ProjectSelector, RunDetail, RunFactory, RunListEntry, RunListPage, RunListQuery } from "../shared/views";
import type { LeadSession } from "./store";

export interface BoardRunRow {
  id: string;
  leadId: string;
  kind: "run" | "starting";
  briefCardId?: string;
  team: string | null;
  title: string;
  status: BoardRunStatus;
  factory: RunFactory | null;
  /** A factory launch that has not recorded a run (and thus has no RunFactory). */
  factoryStarted?: true;
  meta: { where: string | null; detail: string | null };
  round: { round: number; limit: number; extra: number } | null;
  tasks: { done: number; total: number };
  endReason: EndReason | null;
  startedAt: string;
  endedAt: string | null;
  archived: boolean;
  projectId: string | null;
}

export function projectDirectRuns(rows: readonly BoardRunRow[]): OverviewDirectRun[] {
  const live = rows.filter((row): row is BoardRunRow & { status: OverviewDirectRun["status"] } =>
    row.factory === null && !row.factoryStarted && !row.endedAt && !row.archived
      && (row.status === "needs" || row.status === "working" || row.status === "waiting"));
  return live.sort((a, b) => Number(b.status === "needs") - Number(a.status === "needs")
    || Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .map(({ id, team, title, status, startedAt, tasks }) => ({ id, team, title, status, startedAt, tasks }));
}

export interface BoardRunInfo {
  runId: string;
  projectId: string | null;
  team: { title: string; file: string | null } | null;
  worktreePath: string | null;
  worktreeExists: boolean;
  ask: { agentId: string; title: string; role: string; question: string | null; since: string } | null;
  others: { agentId: string; title: string }[];
}

export interface BoardRunsDeps {
  runs(query: RunListQuery): Promise<RunListPage>;
  /** Look up the scoped index row without reading archived run contents. */
  runEntry(runId: string, projectId: string | undefined): Promise<RunListEntry | null>;
  runDetail(input: { runId: string }): Promise<RunDetail | null>;
  /** Leads with no live or archived run; project IDs come from their own workspace. */
  leadsWithoutRuns(): Promise<LeadSession[]>;
  lead(leadId: string): Promise<LeadSession | undefined>;
  resolveProject(selector: ProjectSelector): Promise<string>;
  worktreeExists(path: string): Promise<boolean>;
  openWorktree(path: string, leadId: string | null): Promise<boolean>;
  now?(): number;
}

const selector = {
  projectId: z.string().min(1).optional(),
  allProjects: z.boolean().optional(),
};
const runsSchema = z.strictObject({ ...selector, filter: z.enum(["all", "needs", "working"]).default("all") })
  .refine(input => !input.allProjects || !input.projectId, "Select one project or all projects.");
const infoSchema = z.strictObject({ ...selector, runId: z.string().min(1) })
  .refine(input => !input.allProjects || !input.projectId, "Select one project or all projects.");
type Scope = { projectId?: string; allProjects?: boolean };

export function createBoardRunsApi(deps: BoardRunsDeps) {
  async function entries(query: RunListQuery, rows: Map<string, RunListEntry>) {
    let cursor: string | undefined;
    do {
      const page = await deps.runs({ ...query, limit: 200, cursor });
      for (const row of page.entries) {
        if (row.status === "closed" || !rows.has(row.id)) rows.set(row.id, row);
      }
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }
  const projectOf = (input: Scope) => input.allProjects ? undefined : deps.resolveProject({ projectId: input.projectId });

  return {
    async boardRuns(query: Scope & { filter?: BoardRunFilter } = {}): Promise<BoardRunRow[]> {
      const input = runsSchema.parse(query);
      const projectId = await projectOf(input);
      const endedAfter = new Date((deps.now?.() ?? Date.now()) - 24 * 60 * 60 * 1000).toISOString();
      const rows = new Map<string, RunListEntry>();
      const [leads] = await Promise.all([
        deps.leadsWithoutRuns(),
        entries({ scope: "live", status: "active", projectId }, rows),
        entries({ scope: "all", status: "closed", projectId, endedAfter }, rows),
      ]);
      const result: BoardRunRow[] = Array.from(rows.values(), row => {
        const factory = row.factory ?? null;
        return {
          id: row.id, leadId: row.leadAgentId, kind: "run", team: row.team, title: factory ? `${factory.itemLabel} ${row.title}` : row.title,
          status: boardRunStatus({ itemStatus: factory?.itemStatus ?? null, waitingOnChecks: factory?.waitingOn === "checks",
            attention: row.members.attention > 0, briefWaiting: false, closed: row.status === "closed" }),
          factory, meta: { where: null, detail: null },
          round: factory?.round != null && factory.limit != null ? { round: factory.round, limit: factory.limit, extra: factory.extra } : null,
          tasks: row.tasks, endReason: row.endReason, startedAt: row.createdAt, endedAt: row.endedAt,
          archived: row.archived, projectId: row.projectId,
        };
      });
      for (const lead of leads) {
        if (lead.endedAt || (projectId !== undefined && lead.projectId !== projectId)) continue;
        const waiting = !!lead.brief && !lead.brief.confirmedBy;
        const team = teamTitle(lead.team, lead.source.kind === "file" ? lead.source.file : undefined);
        result.push({ id: `lead:${lead.terminalId}`, leadId: lead.terminalId, kind: "starting", team, title: lead.brief?.brief.title || team,
          ...(waiting && !lead.factory ? { briefCardId: `brief:${lead.terminalId}` } : {}),
          ...(lead.factory ? { factoryStarted: true } : {}),
          status: boardRunStatus({ itemStatus: null, attention: false, briefWaiting: waiting, waitingOnChecks: false, closed: false }),
          factory: null, meta: { where: null, detail: waiting ? "Waiting for the brief" : null }, round: null,
          tasks: { done: 0, total: 0 }, endReason: null, startedAt: lead.createdAt, endedAt: null, archived: false, projectId: lead.projectId });
      }
      return filterRows(splitOrder(result), input.filter);
    },

    async openRunWorktree(query: Scope & { runId: string }) {
      const input = infoSchema.parse(query);
      const projectId = await projectOf(input);
      const isStarting = input.runId.startsWith("lead:");
      const starting = isStarting
        ? (await deps.leadsWithoutRuns()).find((lead) => lead.terminalId === input.runId.slice(5) && !lead.endedAt
          && (projectId === undefined || lead.projectId === projectId))
        : undefined;
      const row = isStarting ? null : await deps.runEntry(input.runId, projectId);
      if (!row && !starting) return { ok: false as const, error: "This run is no longer available in this project." };
      const path = starting?.path ?? row?.projectPath;
      if (!path) return { ok: false as const, error: "No worktree was recorded for this run." };
      if (!await deps.worktreeExists(path)) return { ok: false as const, error: `The worktree is gone: ${path}` };
      const leadId = starting?.terminalId ?? (row?.status === "active" ? row.leadAgentId : null);
      return { ok: true as const, path, opened: await deps.openWorktree(path, leadId) };
    },

    async boardRunDetail(query: Scope & { runId: string }): Promise<RunDetail | null> {
      const input = infoSchema.parse(query);
      const row = await deps.runEntry(input.runId, await projectOf(input));
      return row ? deps.runDetail({ runId: row.id }) : null;
    },

    async boardRunInfo(query: Scope & { runId: string }): Promise<BoardRunInfo | null> {
      const input = infoSchema.parse(query);
      const row = await deps.runEntry(input.runId, await projectOf(input));
      if (!row) return null;
      const [detail, lead] = await Promise.all([deps.runDetail({ runId: row.id }), deps.lead(row.leadAgentId)]);
      if (!detail) return null;
      const ask = askedBy(detail);
      const worktreePath = row.projectPath;
      return {
        runId: row.id, projectId: row.projectId,
        team: row.team ? { title: row.team, file: lead?.source.kind === "file" ? lead.source.file : null } : null,
        worktreePath, worktreeExists: worktreePath ? await deps.worktreeExists(worktreePath) : false,
        ask, others: detail.status === "active" ? detail.members.filter(member => !member.retired && member.state === "attention" && member.agentId !== ask?.agentId)
          .sort((a, b) => a.dispatchedAt.localeCompare(b.dispatchedAt)).map(({ agentId, title }) => ({ agentId, title })) : [],
      };
    },
  };
}
