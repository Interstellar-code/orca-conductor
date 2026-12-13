import type { WorkstreamRunningItem, WorkstreamsView } from "../../shared/views";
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

const excludedActions = {
  "approval-requested": true, "approval-granted": true, "approval-undone": true, "approval-revoked": true,
  "approval-used": true, "approval-refused": true, "approval-expired": true, held: true,
};

export function pickActivity(events: readonly FactoryEvent[], limit: number): FactoryEvent[] {
  const rows: FactoryEvent[] = [];
  for (const event of events) {
    if (rows.length >= limit) break;
    if (event.actor !== "jev" && !Object.hasOwn(excludedActions, event.action)) rows.push(event);
  }
  return rows;
}
