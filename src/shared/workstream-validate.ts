import { DECISION_POINT_IDS, type FactoryCommand, type FactorySettings } from "./factory-settings";
import { qualifiedBlockKey } from "./item-flow";
import { qualifyFlowTarget, type Flow, type FlowBlock, type FlowLink } from "./workstream-flow";

export interface FlowContext {
  hasTeam(name: string): boolean;
  teamProblem?(name: string): string | undefined;
  resolveCommand(id: string, workstreamId: string): FactoryCommand | undefined;
  decisionPoints: ReadonlySet<string>;
  flows: Readonly<Record<string, Flow>>;
  gates: FactorySettings["gates"];
  workstreamId: string;
}

export interface FlowProblem {
  blockId: string | null;
  code: string;
  text: string;
}

type CommandSource = { kind: "named"; command: FactoryCommand } | { kind: "inline"; line: string };

/** A named source never falls back to inline shell text, even when it is out of scope. */
export function resolveBlockCommand(
  block: Pick<Extract<FlowBlock, { kind: "command" }>, "command" | "oneOff">,
  workstream: string,
  resolveNamed: FlowContext["resolveCommand"],
): CommandSource | undefined {
  if (block.command !== undefined) {
    if (!block.command.trim() || block.oneOff !== undefined) return undefined;
    const command = resolveNamed(block.command, workstream);
    return command && { kind: "named", command };
  }
  return block.oneOff?.trim() ? { kind: "inline", line: block.oneOff } : undefined;
}

interface Node {
  workstream: string;
  block: FlowBlock;
  edges: { link: FlowLink; target: Node | undefined }[];
  incoming: boolean;
}

const defaultDecisionPoints = new Set<string>(DECISION_POINT_IDS);

export function validateFlow(flow: Flow, context?: FlowContext): FlowProblem[] {
  const workstreamId = context?.workstreamId ?? "";
  const flows = { ...context?.flows, [workstreamId]: flow };
  const nodes = new Map<string, Node>();
  const local: Node[] = [];
  for (const [workstream, sibling] of Object.entries(flows)) {
    for (const block of sibling.blocks) {
      const node = { workstream, block, edges: [], incoming: false };
      nodes.set(qualifiedBlockKey({ workstream, block: block.id }), node);
      if (workstream === workstreamId) local.push(node);
    }
  }
  for (const [workstream, sibling] of Object.entries(flows)) {
    for (const link of sibling.links) {
      const source = nodes.get(qualifiedBlockKey({ workstream, block: link.from }));
      if (!source) continue;
      const candidate = nodes.get(qualifiedBlockKey(qualifyFlowTarget(workstream, link.to)));
      const target = candidate?.block.kind === "start" ? undefined : candidate;
      source.edges.push({ link, target });
      if (target) target.incoming = true;
    }
  }
  const problems: FlowProblem[] = [];
  const points = context?.decisionPoints ?? defaultDecisionPoints;
  function issue(node: Node, code: string, problem: string): void {
    problems.push({ blockId: node.block.id, code, text: `${node.block.title}: ${problem}` });
  }
  for (const node of local) {
    const { block, edges } = node;
    if (block.kind !== "start" && !node.incoming) issue(node, "NOTHING_LEADS_HERE", "nothing leads here");
    if (block.kind !== "end" && !edges.length) issue(node, "LEADS_NOWHERE", "it leads nowhere");
    switch (block.kind) {
      case "team": {
        const teamProblem = context?.teamProblem?.(block.team);
        if (teamProblem) issue(node, "AMBIGUOUS_TEAM", teamProblem);
        else if (!block.team.trim() || (context && !context.hasTeam(block.team))) issue(node, "PICK_TEAM", "pick a team");
        if (block.exit.by !== "command") break;
        const id = block.exit.command;
        if (!id?.trim()) issue(node, "PICK_EXIT_COMMAND", "pick an exit command");
        else if (context && !context.resolveCommand(id, workstreamId)) issue(node, "PICK_EXIT_COMMAND", `exit command "${id}" is not defined`);
        break;
      }
      case "decision":
        if (block.by !== "lead" && (!block.point || !points.has(block.point))) issue(node, "PICK_DECISION_POINT", "pick a decision point");
        break;
      case "command":
        if (context ? !resolveBlockCommand(block, workstreamId, context.resolveCommand) : !(block.command ?? block.oneOff)?.trim()) {
          issue(node, "PICK_COMMAND", "pick a command");
        }
        break;
      case "gate":
        if (!edges.some(({ link }) => link.on === "approved")) issue(node, "GATE_NEEDS_APPROVED", "needs an approved link");
        break;
    }
    if ((block.kind === "decision" || (block.kind === "command" && block.mode === "check"))
      && (!edges.some(({ link }) => link.on === "yes") || !edges.some(({ link }) => link.on === "no"))) {
      issue(node, "NEEDS_YES_NO", "needs a yes and a no branch");
    }
  }
  for (const link of flow.links) {
    const node = nodes.get(qualifiedBlockKey({ workstream: workstreamId, block: link.from }));
    if (node?.edges.some((edge) => edge.link === link && !edge.target)) {
      issue(node, "LINK_TARGET_MISSING", "a link goes to a block that does not exist");
    }
  }

  function disabledPlanGate(node: Node): boolean {
    return node.block.kind === "gate" && node.block.purpose === "plan" && context?.gates.planApproval === false;
  }
  function canTraverse(node: Node, link: FlowLink): boolean {
    return !disabledPlanGate(node) || link.on === "approved";
  }
  function isAutomatic(node: Node): boolean {
    return node.block.kind !== "team" && (node.block.kind !== "gate" || disabledPlanGate(node));
  }

  // Search from Start first for End reachability, then all legal local entries for cycles.
  const reachable = new Map<Node, Node>();
  function reach(entry: Node): boolean {
    let foundEnd = false;
    const stack = [entry];
    while (stack.length) {
      const node = stack.pop()!;
      if (reachable.has(node)) continue;
      reachable.set(node, entry);
      if (node.block.kind === "end") foundEnd = true;
      for (const { link, target } of node.edges) if (target && canTraverse(node, link)) stack.push(target);
    }
    return foundEnd;
  }
  const start = local.find(({ block }) => block.kind === "start");
  const hasEnd = start !== undefined && reach(start);
  for (const entry of local) if (!reachable.has(entry)) reach(entry);

  const visited = new Set<Node>();
  const active = new Set<Node>();
  const cycles = new Set<Node>();
  for (const seed of reachable.keys()) {
    if (visited.has(seed) || !isAutomatic(seed)) continue;
    const stack = [{ node: seed, index: 0 }];
    visited.add(seed);
    active.add(seed);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const edge = top.node.edges[top.index++];
      if (!edge) {
        active.delete(top.node);
        stack.pop();
        continue;
      }
      const { target, link } = edge;
      if (!target || !isAutomatic(target) || !canTraverse(top.node, link)) continue;
      if (active.has(target)) {
        const cycleStart = stack.findIndex((entry) => entry.node === target);
        const anchor = stack.find(({ node }, index) => index >= cycleStart && node.workstream === workstreamId)?.node ?? reachable.get(target)!;
        cycles.add(anchor);
      } else if (!visited.has(target)) {
        visited.add(target);
        active.add(target);
        stack.push({ node: target, index: 0 });
      }
    }
  }
  for (const node of local) if (cycles.has(node)) issue(node, "AUTOMATIC_CYCLE", "automatic cycle has no team entry or owner wait");
  if (!hasEnd) problems.push({ blockId: null, code: "NO_PATH_TO_END", text: "No path from Intake to an End block" });
  return problems;
}
