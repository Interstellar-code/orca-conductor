import { createHash } from "node:crypto";
import { canonicalJson } from "./approvals";
import type { RoutingRule } from "./factory-settings";
import { currentVisit, itemLabel, type WorkItem, type WorkItemStatus } from "./work-items";
import type { Flow, FlowBlock } from "./workstream-flow";

export interface ImpactProject { projectId: string; projectPath: string }
export interface ImpactItem {
  itemId: string; label: string; title: string; status: WorkItemStatus;
  blockId: string | null; blockTitle: string | null;
  effect: "returns-to-inbox" | "goes-to-resets" | "taken-over" | "edited-block";
  liveRunId: string | null;
}
export interface WorkstreamImpact {
  items: ImpactItem[];
  rules: { ruleId: string; effect: "left-pointing-here" }[];
  crossLinks: { workstream: string; workstreamName: string; blockId: string; blockTitle: string; linkId: string; effect: "left-dangling" }[];
  token: string;
}
export interface ImpactSibling { id: string; flow: Flow }

function belongs(item: WorkItem, project: ImpactProject): boolean {
  return item.projectId != null ? item.projectId === project.projectId : item.projectPath === project.projectPath;
}

function row(item: WorkItem, blockId: string | null, blocks: Map<string, FlowBlock>, effect: ImpactItem["effect"]): ImpactItem {
  const visit = currentVisit(item);
  return { itemId: item.id, label: itemLabel(item), title: item.title, status: item.status, blockId,
    blockTitle: blockId ? blocks.get(blockId)?.title ?? null : null, effect,
    liveRunId: visit && visit.workstream === item.flow?.workstream && visit.stage === blockId ? visit.runId : null };
}

function result(items: ImpactItem[], rules: WorkstreamImpact["rules"] = [], crossLinks: WorkstreamImpact["crossLinks"] = []): WorkstreamImpact {
  items.sort((a, b) => a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0);
  const token = `sha256:${createHash("sha256").update(canonicalJson(items.map(({ itemId, effect }) => [itemId, effect]))).digest("hex")}`;
  return { items, rules, crossLinks, token };
}

function changedBlock(old: Flow, next: Flow, block: FlowBlock): boolean {
  const updated = next.blocks.find(candidate => candidate.id === block.id);
  if (!updated) return false;
  const teamFields = (value: FlowBlock) => value.kind === "team"
    ? { kind: value.kind, team: value.team, exit: value.exit, skills: value.skills, reworkMax: value.reworkMax }
    : { kind: value.kind };
  const links = (flow: Flow) => flow.links.filter(link => link.from === block.id).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return canonicalJson(teamFields(block)) !== canonicalJson(teamFields(updated)) || canonicalJson(links(old)) !== canonicalJson(links(next));
}

export function planSave(project: ImpactProject, id: string, old: Flow, next: Flow, items: readonly WorkItem[]): WorkstreamImpact {
  const blocks = new Map(old.blocks.map(block => [block.id, block]));
  const nextIds = new Set(next.blocks.map(block => block.id));
  const changed = new Set(old.blocks.filter(block => changedBlock(old, next, block)).map(block => block.id));
  const impact: ImpactItem[] = [];
  for (const item of items) {
    if (!belongs(item, project)) continue;
    const activeBlock = item.flow?.workstream === id ? item.flow.block : null;
    const queuedBlock = !item.flow?.workstream && item.goesTo?.workstream === id ? item.goesTo.block : null;
    const block = activeBlock ?? queuedBlock;
    if (!block) continue;
    if (!nextIds.has(block)) impact.push(row(item, block, blocks, item.flow?.takenOver ? "taken-over" : "returns-to-inbox"));
    else if (activeBlock && changed.has(block)) impact.push(row(item, block, blocks, item.flow?.takenOver ? "taken-over" : "edited-block"));
  }
  return result(impact);
}

export function planDelete(project: ImpactProject, id: string, old: Flow, items: readonly WorkItem[], rules: readonly RoutingRule[], siblings: readonly ImpactSibling[]): WorkstreamImpact {
  const blocks = new Map(old.blocks.map(block => [block.id, block]));
  const impact: ImpactItem[] = [];
  for (const item of items) {
    if (!belongs(item, project)) continue;
    if (item.flow?.workstream === id) impact.push(row(item, item.flow.block, blocks, item.flow.takenOver ? "taken-over" : "returns-to-inbox"));
    else if (!item.flow?.workstream && item.goesTo?.workstream === id) {
      impact.push(row(item, item.goesTo.block, blocks, item.status === "open" ? "goes-to-resets" : "returns-to-inbox"));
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
