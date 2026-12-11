import type { Run } from "./collab";
import { qualifiedBlockKey } from "./item-flow";
import { runCounts } from "./run-counts";
import type { ComingUpEntry } from "./views";
import { compareTimestamps, currentVisit, itemLabel, type WorkItem } from "./work-items";
import { qualifyFlowTarget, type Flow, type FlowBlock } from "./workstream-flow";

type Flows = Readonly<Record<string, Flow>>;
type GateAhead = Pick<ComingUpEntry, "gate" | "gateKind" | "after" | "hops" | "uncertain">;
type Node = { block: FlowBlock; next: Node[] };

function forwardGraph(flows: Flows): Map<string, Node> {
  const nodes = new Map<string, Node>();
  for (const [workstream, flow] of Object.entries(flows)) {
    for (const block of flow.blocks) nodes.set(qualifiedBlockKey({ workstream, block: block.id }), { block, next: [] });
  }
  for (const [workstream, flow] of Object.entries(flows)) {
    for (const link of flow.links) {
      const target = nodes.get(qualifiedBlockKey(qualifyFlowTarget(workstream, link.to)));
      if (target) nodes.get(qualifiedBlockKey({ workstream, block: link.from }))?.next.push(target);
    }
  }
  const visited = new Set<Node>();
  const ancestors = new Set<Node>();
  function visit(node: Node): void {
    if (visited.has(node)) return;
    visited.add(node);
    ancestors.add(node);
    let kept = 0;
    for (const target of node.next) {
      if (ancestors.has(target)) continue;
      node.next[kept++] = target;
      visit(target);
    }
    node.next.length = kept;
    ancestors.delete(node);
  }
  for (const node of nodes.values()) if (node.block.kind === "start") visit(node);
  // Routing can enter a non-Start block directly.
  for (const node of nodes.values()) visit(node);
  return nodes;
}

function nextGate(current: Node): GateAhead | null {
  if (current.block.kind === "gate" || current.block.kind === "end") return null;
  const queue = [{ node: current, hops: 0, after: null as string | null, uncertain: false }];
  const seen = new Set([current]);
  for (let i = 0; i < queue.length; i++) {
    const { node, hops, after, uncertain } = queue[i];
    const { block } = node;
    if (block.kind === "gate") return {
      gate: block.title, gateKind: block.purpose === "plan" ? "plan-gate" : block.purpose === "release" ? "release-gate" : "generic-gate",
      after, hops, uncertain,
    };
    if (block.kind === "end") continue;
    for (const target of node.next) {
      if (seen.has(target)) continue;
      seen.add(target);
      queue.push({ node: target, hops: hops + 1, after: block.title, uncertain: uncertain || block.kind === "decision" });
    }
  }
  return null;
}

/** Each item supplies its project graph; equal workstream ids in different projects are unrelated. */
export function comingUp(
  items: readonly WorkItem[],
  flowsFor: (item: WorkItem) => Flows | undefined,
  runs: readonly { run: Run; team: string | null }[],
  limit = 5,
): { entries: ComingUpEntry[]; total: number } {
  const graphs = new Map<Flows, Map<string, Node>>();
  const gates = new Map<Node, GateAhead | null>();
  const upcoming: { item: WorkItem; gate: GateAhead }[] = [];
  for (const item of items) {
    if (item.status !== "open" && item.status !== "working" && item.status !== "waiting") continue;
    const { flow } = item;
    if (!flow?.workstream || !flow.block || flow.takenOver) continue;
    const waiting = flow.awaiting?.kind;
    if (waiting === "gate" || waiting === "route" || waiting === "escalation" || flow.awaiting?.code === "decision-sent-to-you") continue;
    const flows = flowsFor(item);
    if (!flows) continue;
    let graph = graphs.get(flows);
    if (!graph) {
      graph = forwardGraph(flows);
      graphs.set(flows, graph);
    }
    const node = graph.get(qualifiedBlockKey({ workstream: flow.workstream, block: flow.block }));
    if (!node) continue;
    let gate = gates.get(node);
    if (gate === undefined) {
      gate = nextGate(node);
      gates.set(node, gate);
    }
    if (gate) upcoming.push({ item, gate });
  }
  upcoming.sort((a, b) => a.gate.hops - b.gate.hops || compareTimestamps(a.item.updatedAt, b.item.updatedAt) || a.item.id.localeCompare(b.item.id));
  return {
    total: upcoming.length,
    entries: upcoming.slice(0, limit).map(({ item, gate }) => {
      const visitRunId = currentVisit(item)?.runId;
      let live: (typeof runs)[number] | undefined;
      for (const entry of runs) {
        if (entry.run.status !== "active" || entry.run.itemId !== item.id) continue;
        if (entry.run.id === visitRunId) {
          live = entry;
          break;
        }
        if (!live || compareTimestamps(entry.run.createdAt, live.run.createdAt) > 0) live = entry;
      }
      return {
        item: { id: item.id, label: itemLabel(item), title: item.title }, ...gate,
        run: live ? { id: live.run.id, team: live.team, progress: runCounts(live.run).tasks } : null,
      };
    }),
  };
}
