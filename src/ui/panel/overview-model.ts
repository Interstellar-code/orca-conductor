import { activityFilterOf } from "../../shared/board-activity";
import { indexedBoardRunStatus, selectDirectRuns } from "../../shared/board-runs";
import { QUIET_SWEEP_META } from "../../shared/intake";
import type { RunListEntry, WorkstreamRunningItem, WorkstreamsView } from "../../shared/views";
import { compareTimestamps, type FactoryEvent } from "../../shared/work-items";

interface LiveTeamRow {
  teamKey: string;
  teamLabel: string;
  stageTitle: string;
  item: WorkstreamRunningItem | null;
  others: number;
}

export interface LiveTeamGroup {
  projectId: string;
  projectName: string;
  workstreamId: string | null;
  workstreamName: string | null;
  rows: LiveTeamRow[];
}

const urgency = { working: 0, waiting: 1, needs: 2, escalated: 3 };

export function groupLiveByTeam(view: WorkstreamsView): LiveTeamGroup[] {
  const projects = new Map<string, { flows: Map<string, {
    group: LiveTeamGroup;
    liveBlocks: Set<string>;
    running: Map<string, WorkstreamRunningItem[]>;
  }>; shared: LiveTeamGroup }>();
  for (const flow of view.workstreams) {
    if (flow.problems.length) throw new Error(flow.problems[0].text);
    const { projectId } = flow;
    const projectName = flow.projectName || projectId;
    let project = projects.get(projectId);
    if (!project) {
      project = { flows: new Map(), shared: { projectId, projectName, workstreamId: null, workstreamName: null, rows: [] } };
      projects.set(projectId, project);
    }
    const running = new Map<string, WorkstreamRunningItem[]>();
    for (const item of flow.running) {
      if (item.projectId !== projectId || !item.team) continue;
      const rows = running.get(item.blockId);
      if (rows) rows.push(item);
      else running.set(item.blockId, [item]);
    }
    project.flows.set(flow.id, {
      group: { projectId, projectName, workstreamId: flow.id, workstreamName: flow.name, rows: [] },
      liveBlocks: new Set(flow.blocks.filter((block) => block.live).map((block) => block.id)), running,
    });
  }
  for (const { projectId, teamKey, stages } of view.teams) {
    if (!stages.length) continue;
    const project = projects.get(projectId);
    const seen = new Map<string, Set<string>>();
    let selected: WorkstreamRunningItem | null = null;
    let matches = 0;
    for (const stage of stages) {
      const flow = stage.projectId === projectId ? project?.flows.get(stage.workstreamId) : undefined;
      if (!flow?.liveBlocks.has(stage.blockId)) throw new Error(`Unknown live state: ${stage.workstream} / ${stage.stageTitle}`);
      let blocks = seen.get(stage.workstreamId);
      if (!blocks) seen.set(stage.workstreamId, blocks = new Set());
      if (blocks.has(stage.blockId)) continue;
      blocks.add(stage.blockId);
      for (const item of flow.running.get(stage.blockId) ?? []) {
        if (item.team !== teamKey) continue;
        matches++;
        if (!selected || (urgency[selected.state] - urgency[item.state] ||
          compareTimestamps(item.since, selected.since) || item.itemId.localeCompare(selected.itemId)) < 0) selected = item;
      }
    }
    const first = stages[0];
    const group = seen.size === 1 ? project!.flows.get(first.workstreamId)!.group : project!.shared;
    const teamLabel = teamKey.startsWith("preset:") ? teamKey.slice(7) : teamKey.split(/[/\\]/).pop()!.replace(/\.team\.json$/, "");
    group.rows.push({
      teamKey, teamLabel, stageTitle: selected?.stageTitle ?? first.stageTitle,
      item: selected?.go && (selected.go.projectId !== projectId || !selected.go.id) ? { ...selected, go: null } : selected,
      others: matches ? matches - 1 : 0,
    });
  }
  const groups: LiveTeamGroup[] = [];
  const append = (group: LiveTeamGroup) => {
    if (!group.rows.length) return;
    group.rows.sort((a, b) => a.teamLabel.localeCompare(b.teamLabel) || a.teamKey.localeCompare(b.teamKey));
    groups.push(group);
  };
  for (const project of projects.values()) {
    for (const { group } of project.flows.values()) append(group);
    append(project.shared);
  }
  return groups;
}

export function groupDirectRuns(entries: Iterable<RunListEntry>) {
  const candidates = Array.from(entries, (entry) => ({
    id: entry.id, title: entry.title, team: entry.team, projectId: entry.projectId, projectName: entry.projectName,
    factory: entry.factory, archived: entry.archived, endedAt: entry.endedAt,
    startedAt: entry.createdAt, status: indexedBoardRunStatus(entry),
  }));
  const rows = selectDirectRuns(candidates);
  const groups = new Map<string | null, { projectName: string | null; rows: typeof rows }>();
  for (let i = 0; i < Math.min(rows.length, 5); i++) {
    const row = rows[i];
    const group = groups.get(row.projectId);
    if (group) group.rows.push(row);
    else groups.set(row.projectId, { projectName: row.projectName ?? row.projectId, rows: [row] });
  }
  return { groups, remaining: Math.max(0, rows.length - 5) };
}

export function isQuietSweep(event: FactoryEvent): boolean {
  // A sweep can route existing work without claiming anything new.
  return event.action === "sweep-ran" && event.data?.result === "ran" && !event.data.reason
    && event.data.claimed === 0 && event.meta === QUIET_SWEEP_META;
}

export async function collectRecentActivity(
  read: (before: string | undefined, limit: number) => Promise<{ events: FactoryEvent[]; nextBefore: string | null }>,
  signal: AbortSignal,
): Promise<FactoryEvent[]> {
  const rows: FactoryEvent[] = [];
  const quietProjects = new Set<string>();
  let before: string | undefined;
  // Bound sparse reads while still looking past bookkeeping and routine sweeps.
  for (let pageIndex = 0; pageIndex < 6; pageIndex++) {
    signal.throwIfAborted();
    const page = await read(before, pageIndex === 0 ? 20 : 200);
    for (const event of page.events) {
      if (activityFilterOf(event) === null) continue;
      if (event.projectId !== null && isQuietSweep(event)) {
        if (quietProjects.has(event.projectId)) continue;
        quietProjects.add(event.projectId);
      }
      rows.push(event);
      if (rows.length === 4) return rows;
    }
    if (!page.nextBefore) break;
    before = page.nextBefore;
  }
  return rows;
}
