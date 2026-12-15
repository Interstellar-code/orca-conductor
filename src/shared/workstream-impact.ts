import { canonicalJson, digestBrief } from "./approvals";
import type { RoutingRule } from "./factory-settings";
import { currentVisit, itemLabel, type WorkItem, type WorkItemStatus } from "./work-items";
import type { Flow, FlowBlock } from "./workstream-flow";

export interface ImpactProject { projectId: string; projectPath: string }
export interface ImpactItem {
  itemId: string; label: string; title: string; status: WorkItemStatus;
  blockId: string | null; blockTitle: string | null;
  effect: "returns-to-inbox" | "goes-to-resets" | "taken-over" | "edited-block";
  takenOver?: true;
  liveRunId: string | null;
}
export interface WorkstreamImpact {
  items: ImpactItem[];
  rules: { ruleId: string; effect: "left-pointing-here" }[];
  crossLinks: { workstream: string; workstreamName: string; blockId: string; blockTitle: string; linkId: string; effect: "left-dangling" }[];
  token: string;
}
export interface ImpactSibling { id: string; flow: Flow }
type QueuedTargets = ReadonlyMap<string, RoutingRule["goesTo"]>;
type PlannedItem = { row: ImpactItem; identity: readonly unknown[] };

function inScope(item: WorkItem, project: ImpactProject): boolean {
  return item.status !== "shipped" && item.status !== "ended"
    && (item.projectId != null ? item.projectId === project.projectId : item.projectPath === project.projectPath);
}

function planned(item: WorkItem, blockId: string | null, blocks: Map<string, FlowBlock>, effect: ImpactItem["effect"]): PlannedItem {
  const visit = currentVisit(item);
  return {
    row: { itemId: item.id, label: itemLabel(item), title: item.title, status: item.status, blockId,
      blockTitle: blockId ? blocks.get(blockId)?.title ?? null : null, effect,
      ...(effect === "returns-to-inbox" && item.flow?.takenOver && { takenOver: true }),
      liveRunId: visit && visit.workstream === item.flow?.workstream && visit.stage === blockId ? visit.runId : null },
    identity: [item.visits.length, visit?.at, item.flow?.seq, item.updatedAt],
  };
}

function result(entries: PlannedItem[], rules: WorkstreamImpact["rules"] = [], crossLinks: WorkstreamImpact["crossLinks"] = []): WorkstreamImpact {
  entries.sort((a, b) => a.row.itemId < b.row.itemId ? -1 : a.row.itemId > b.row.itemId ? 1 : 0);
  return { items: entries.map(entry => entry.row), rules, crossLinks, token: digestBrief({ entries, rules, crossLinks }) };
}

function changedBlock(old: Flow, next: Flow, block: FlowBlock): boolean {
  const updated = next.blocks.find(candidate => candidate.id === block.id);
  if (!updated) return false;
  const behavior = ({ title: _title, x: _x, y: _y, ...value }: FlowBlock) => {
    if (value.kind === "start" || value.kind === "end") return { kind: value.kind };
    if (value.kind !== "team") return value;
    const { stage: _stage, ...team } = value;
    return team;
  };
  const links = (flow: Flow) => flow.links.filter(link => link.from === block.id).sort((a, b) => a.on < b.on ? -1 : a.on > b.on ? 1 : 0);
  return canonicalJson(behavior(block)) !== canonicalJson(behavior(updated)) || canonicalJson(links(old)) !== canonicalJson(links(next));
}

export function planSave(project: ImpactProject, id: string, old: Flow | undefined, next: Flow, items: readonly WorkItem[], queued: QueuedTargets): WorkstreamImpact {
  if (!old) return result([]);
  const blocks = new Map(old.blocks.map(block => [block.id, block]));
  const nextIds = new Set(next.blocks.map(block => block.id));
  const changed = new Set(old.blocks.filter(block => changedBlock(old, next, block)).map(block => block.id));
  const impact: PlannedItem[] = [];
  for (const item of items) {
    if (!inScope(item, project)) continue;
    const activeBlock = item.flow?.workstream === id ? item.flow.block : null;
    const route = queued.get(item.id);
    const block = activeBlock ?? (!item.flow && route?.workstream === id ? route.block : null);
    if (!block || !blocks.has(block)) continue;
    if (!nextIds.has(block)) impact.push(planned(item, block, blocks, "returns-to-inbox"));
    else if (activeBlock && changed.has(block)) impact.push(planned(item, block, blocks, item.flow?.takenOver ? "taken-over" : "edited-block"));
  }
  return result(impact);
}

export function planDelete(project: ImpactProject, id: string, old: Flow, items: readonly WorkItem[], queued: QueuedTargets, rules: readonly RoutingRule[], siblings: readonly ImpactSibling[]): WorkstreamImpact {
  const blocks = new Map(old.blocks.map(block => [block.id, block]));
  const impact: PlannedItem[] = [];
  for (const item of items) {
    if (!inScope(item, project)) continue;
    if (item.flow?.workstream === id) {
      impact.push(planned(item, item.flow.block, blocks, "returns-to-inbox"));
    } else if (!item.flow?.workstream) {
      const route = queued.get(item.id);
      if (route?.workstream === id) impact.push(planned(item, route.block, blocks, "returns-to-inbox"));
      else if (!route && item.goesTo?.workstream === id) impact.push(planned(item, item.goesTo.block, blocks, "goes-to-resets"));
    }
  }
  const pointing: WorkstreamImpact["rules"] = rules.filter(rule => rule.goesTo.workstream === id).map(rule => ({ ruleId: rule.id, effect: "left-pointing-here" }));
  const crossLinks: WorkstreamImpact["crossLinks"] = [];
  for (const sibling of siblings) {
    if (sibling.id === id) continue;
    for (const link of sibling.flow.links) {
      if (!link.to.startsWith(`${id}/`)) continue;
      const block = sibling.flow.blocks.find(candidate => candidate.id === link.from);
      if (block) crossLinks.push({ workstream: sibling.id, workstreamName: sibling.flow.name, blockId: block.id, blockTitle: block.title, linkId: link.id, effect: "left-dangling" });
    }
  }
  return result(impact, pointing, crossLinks);
}
