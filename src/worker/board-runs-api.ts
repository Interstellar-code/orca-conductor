import { z } from "zod";
import { askedBy, boardRunStatus, filterRows, splitOrder, type BoardRunFilter, type BoardRunStatus } from "../shared/board-runs";
import { teamTitle } from "../shared/team";
import type { EndReason } from "../shared/collab";
import type { ProjectSelector, RunDetail, RunFactory, RunListPage, RunListQuery } from "../shared/views";
import type { LeadSession } from "./store";

export interface BoardRunRow {
  id: string;
  kind: "run" | "starting";
  team: string | null;
  title: string;
  status: BoardRunStatus;
  factory: RunFactory | null;
  meta: { where: string | null; detail: string | null };
  round: { round: number; limit: number; extra: number } | null;
  tasks: { done: number; total: number };
  endReason: EndReason | null;
  startedAt: string;
  endedAt: string | null;
  archived: boolean;
  projectId: string | null;
}

export interface BoardRunInfo {
  runId: string;
  projectId: string | null;
  team: { title: string; file: string | null } | null;
  worktreePath: string | null;
  worktreeExists: boolean;
  ask: { agentId: string; title: string; role: string; question: string | null; since: string } | null;
  others: { agentId: string; title: string }[];
  canStop: boolean;
}

export interface BoardRunsDeps {
  runs(query: RunListQuery): Promise<RunListPage>;
  runDetail(input: { runId: string }): Promise<RunDetail | null>;
  /** Leads must have project IDs resolved from their own workspace, never from the focused project. */
  leads(): Promise<LeadSession[]>;
  resolveProject(selector: ProjectSelector): Promise<string>;
  worktreeExists(path: string): Promise<boolean>;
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
  async function entries(input: Scope) {
    const projectId = input.allProjects ? undefined : await deps.resolveProject({ projectId: input.projectId });
    const rows = [] as RunListPage["entries"];
    let cursor: string | undefined;
    do {
      const page = await deps.runs({ scope: "all", projectId, limit: 200, cursor });
      rows.push(...page.entries);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return { rows, projectId };
  }

  return {
    async boardRuns(query: Scope & { filter?: BoardRunFilter } = {}): Promise<BoardRunRow[]> {
      const input = runsSchema.parse(query);
      const [{ rows, projectId }, leads] = await Promise.all([entries(input), deps.leads()]);
      const cutoff = (deps.now?.() ?? Date.now()) - 24 * 60 * 60 * 1000;
      const leadIds = new Set(rows.map(row => row.leadAgentId));
      const result: BoardRunRow[] = rows.filter(row => row.status === "active" || (row.endedAt !== null && Date.parse(row.endedAt) >= cutoff)).map(row => {
        const factory = row.factory ?? null;
        return {
          id: row.id, kind: "run", team: row.team, title: factory ? `${factory.itemLabel} ${row.title}` : row.title,
          status: boardRunStatus({ itemStatus: factory?.itemStatus ?? null, attention: row.members.attention > 0, briefWaiting: false, closed: row.status === "closed" }),
          factory, meta: { where: null, detail: null },
          round: factory?.round != null && factory.limit != null ? { round: factory.round, limit: factory.limit, extra: factory.extra } : null,
          tasks: row.tasks, endReason: row.endReason, startedAt: row.createdAt, endedAt: row.endedAt,
          archived: row.archived, projectId: row.projectId,
        };
      });
      for (const lead of leads) {
        if (lead.endedAt || leadIds.has(lead.terminalId) || (projectId !== undefined && lead.projectId !== projectId)) continue;
        const waiting = !!lead.brief && !lead.brief.confirmedBy;
        const team = teamTitle(lead.team, lead.source.kind === "file" ? lead.source.file : undefined);
        result.push({ id: `lead:${lead.terminalId}`, kind: "starting", team, title: lead.brief?.brief.title || team,
          status: boardRunStatus({ itemStatus: null, attention: false, briefWaiting: waiting, closed: false }),
          factory: null, meta: { where: null, detail: waiting ? "Waiting for the brief" : null }, round: null,
          tasks: { done: 0, total: 0 }, endReason: null, startedAt: lead.createdAt, endedAt: null, archived: false, projectId: lead.projectId });
      }
      return filterRows(splitOrder(result), input.filter);
    },

    async boardRunInfo(query: Scope & { runId: string }): Promise<BoardRunInfo | null> {
      const input = infoSchema.parse(query);
      const [{ rows }, detail, leads] = await Promise.all([entries(input), deps.runDetail({ runId: input.runId }), deps.leads()]);
      const row = rows.find(entry => entry.id === input.runId);
      if (!row || !detail) return null;
      const lead = leads.find(value => value.terminalId === row.leadAgentId);
      const ask = askedBy(detail);
      const worktreePath = row.projectPath;
      return {
        runId: row.id, projectId: row.projectId,
        team: row.team ? { title: row.team, file: lead?.source.kind === "file" ? lead.source.file : null } : null,
        worktreePath, worktreeExists: worktreePath ? await deps.worktreeExists(worktreePath) : false,
        ask, others: detail.status === "active" ? detail.members.filter(member => !member.retired && member.state === "attention" && member.agentId !== ask?.agentId)
          .sort((a, b) => a.dispatchedAt.localeCompare(b.dispatchedAt)).map(({ agentId, title }) => ({ agentId, title })) : [],
        canStop: detail.status === "active" && !detail.archived,
      };
    },
  };
}
