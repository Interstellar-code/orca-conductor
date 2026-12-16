import type { CapacityView } from "../../../shared/board-views";
import { countFlowBlocks } from "../../../shared/flow-presets";
import { resolveCommand, type FactoryCommand, type ResolvedDecisionPoint } from "../../../shared/factory-settings";
import type { WorkstreamBlockView, WorkstreamLiveState, WorkstreamRunningItem, WorkstreamsView } from "../../../shared/views";
import { stageNumbers, type Flow, type FlowBlock } from "../../../shared/workstream-flow";
import type { FlowProblem } from "../../../shared/workstream-validate";
import { t } from "../../i18n";
import { deriveHandles, edgeStyleOf } from "./edge-layout";

// Widths follow the prototype; heights for content-sized rectangles and pills are
// layout estimates until the renderer measures them. Diamonds have fixed sizes.
export const NODE_SIZE = { team: [250, 120], decision: [176, 176], gate: [150, 150], command: [250, 120], start: [130, 52], end: [130, 52], external: [160, 40] } as const;

type LiveBlock = Pick<WorkstreamBlockView, "id" | "stage" | "live">;
type LiveView = Pick<WorkstreamsView["workstreams"][number], "summary" | "problems" | "running"> & { blocks: LiveBlock[] };
export interface FlowModelInput {
  flow: Flow;
  id?: string;
  live?: LiveView | null;
  problems?: FlowProblem[];
  stages?: Record<string, string>;
  settings?: { decisions: ResolvedDecisionPoint[]; settings: { commands: FactoryCommand[] } } | null;
  showRuns?: boolean;
  flows?: Record<string, Flow>;
  now?: number;
}
export interface FlowNode {
  id: string; kind: FlowBlock["kind"] | "external"; x: number; y: number; w: number; h: number;
  title: string; lines: string[]; tags: string[]; tone: string; stage?: string; live?: NonNullable<LiveBlock["live"]>;
  mode?: "check" | "run"; problem?: FlowProblem; target?: { workstream: string; block: string };
}
const text = (key: string, vars?: Record<string, string | number>) => t(`board.workstreams.${key}`, vars);
const stateWord = (state: WorkstreamLiveState) => text(state === "needs" ? "needsYou" : state);

export type WaitingRow = CapacityView["waiting"][number] & { workstream: string };

export function waitingRows(view: CapacityView | null, kind: WaitingRow["kind"] = "start"): WaitingRow[] {
  if (!view) return [];
  const names = new Map(view.workstreams.map(({ id, name }) => [id, name]));
  return view.waiting.filter((row) => row.kind === kind).map((row) => ({ ...row, workstream: names.get(row.workstreamId) ?? row.workstreamId }));
}

export function itemMeta(row: WorkstreamRunningItem, block: FlowBlock, now: number): string {
  let state = stateWord(row.state);
  if (row.state === "needs" && block.kind === "gate") state = text("atGate", { state, gate: block.title });
  const details: string[] = [];
  if (row.round != null && row.rounds != null) details.push(text("round", { round: row.round, rounds: row.rounds }));
  const minutes = Math.max(0, Math.floor((now - Date.parse(row.since)) / 60000));
  if (Number.isFinite(minutes)) details.push(minutes < 60 ? text("minutes", { count: minutes }) : minutes < 1440 ? text("ageHours", { count: Math.floor(minutes / 60) }) : text("ageDays", { count: Math.floor(minutes / 1440) }));
  return details.length ? text("itemMeta", { state, details: details.join(" · ") }) : state;
}

function blockLines(block: FlowBlock, input: FlowModelInput): string[] {
  if (block.kind === "start" || block.kind === "end") return [block.sub];
  if (block.kind === "team") {
    const exits = { checks: "checksPass", "checks-then-jev": "teamLeadDecides", lead: "teamLead", command: "command", "pr-checks": "prChecksPass" } as const;
    const command = resolveCommand(input.settings?.settings.commands ?? [], block.exit.command, input.id ?? "");
    return [block.team, block.exit.by === "command" && command ? command.name : text(exits[block.exit.by])];
  }
  if (block.kind === "gate") return [`${text("you")} · ${block.timeoutHours % 24 === 0 ? text("day", { count: block.timeoutHours / 24 }) : text("hours", { count: block.timeoutHours })}`];
  if (block.kind === "command") {
    const command = resolveCommand(input.settings?.settings.commands ?? [], block.command, input.id ?? "");
    return [command?.name ?? block.oneOff ?? block.command ?? ""];
  }
  const lines = [block.question];
  if (block.by === "lead") lines.push(text("teamLead"));
  else {
    const fallback = input.settings?.decisions.find((point) => point.id === block.point)?.fallback;
    if (fallback) {
      const key = { "send-to-owner": "sentToYou", "team-lead": "teamLeadDecides", escalate: "escalate", hold: "hold" }[fallback];
      const word = text(key);
      const ruleWord = fallback === "send-to-owner" ? text("you") : fallback === "team-lead" ? text("teamLead") : word;
      lines.push(block.rule ? text("rulesThen", { fallback: ruleWord.toLowerCase() }) : word);
    }
  }
  return lines;
}

export function buildFlowModel(input: FlowModelInput) {
  const { flow, live } = input;
  const problems = [...(input.problems ?? [])];
  for (const problem of live?.problems ?? []) {
    if (!problems.some((existing) => existing.blockId === problem.blockId && existing.code === problem.code && existing.text === problem.text)) problems.push(problem);
  }
  const liveAvailable = problems.length === 0 && !!live;
  const show = liveAvailable && input.showRuns !== false;
  const byId = new Map(flow.blocks.map((block) => [block.id, block]));
  const liveById = new Map((live?.blocks ?? []).filter((block) => byId.has(block.id)).map((block) => [block.id, block]));
  const stageOf = { ...(input.stages ?? stageNumbers(flow)) };
  for (const [id, block] of liveById) if (block.stage && byId.get(id)?.kind === "team") stageOf[id] = block.stage;
  const nodes: FlowNode[] = flow.blocks.map((block) => {
    const [w, h] = block.kind === "command" && block.mode === "check" ? NODE_SIZE.decision : NODE_SIZE[block.kind];
    const current = show ? liveById.get(block.id)?.live : null;
    return { id: block.id, kind: block.kind, x: block.x, y: block.y, w, h, title: block.title,
      lines: blockLines(block, input), tags: block.kind === "team" ? block.skills : [], tone: block.kind === "decision" || (block.kind === "command" && block.mode === "check") ? "primary" : block.kind,
      ...(block.kind === "command" && { mode: block.mode }), ...(block.kind === "team" && stageOf[block.id] && { stage: stageOf[block.id] }),
      ...(current && current.items > 0 && { live: current }), ...(problems.find((p) => p.blockId === block.id) && { problem: problems.find((p) => p.blockId === block.id) }) };
  });
  const edges = flow.links.flatMap((link) => {
    const from = byId.get(link.from);
    if (!from) return [];
    const cross = link.to.includes("/");
    let target = link.to;
    if (cross) {
      const [workstream, block] = link.to.split("/");
      const source = nodes.find((node) => node.id === link.from)!;
      const dest = input.flows?.[workstream];
      target = `external:${link.id}`;
      nodes.push({ id: target, kind: "external", x: source.x + source.w + 40, y: source.y, w: NODE_SIZE.external[0], h: NODE_SIZE.external[1], title: `${dest?.name ?? workstream} › ${dest?.blocks.find((b) => b.id === block)?.title ?? block}`, lines: [], tags: [], tone: "cross", target: { workstream, block } });
    } else if (!byId.has(target)) return [];
    const layout = deriveHandles(link, from, cross ? undefined : byId.get(target));
    const style = edgeStyleOf(link.on, layout.dashed, cross);
    const label = link.label ?? (link.on === "yes" || link.on === "no" ? link.on : link.on === "approved" || link.on === "changes" ? link.on : "");
    return [{ id: link.id, from: link.from, to: target, ...layout, ...style, label: link.max != null && link.on === "no" ? `${label}${label ? " · " : ""}${text("upToRounds", { count: link.max })}` : label, animated: !!(show && liveById.get(target)?.live?.items) }];
  });
  const counts = live?.summary ?? { ...countFlowBlocks(flow.blocks), inFlight: null };
  const parts = [text("dotStage", { count: counts.stages }), text("dotDecision", { count: counts.decisions }), ...(counts.commands ? [text("dotCommand", { count: counts.commands })] : []), text("dotGate", { count: counts.gates })];
  if (liveAvailable && counts.inFlight != null) parts.push(text("itemsInFlight", { count: counts.inFlight }));
  const running = show ? nodes.filter((node) => node.kind !== "external" && node.live).map((node) => ({ id: node.id, title: node.title, stage: node.stage, live: node.live!, text: `${text("items", { count: node.live!.items })} · ${stateWord(node.live!.state)}` })) : [];
  const items = show ? (live?.running ?? []).flatMap((row) => {
    const block = byId.get(row.blockId);
    return block ? [{ ...row, title: [row.label, row.title].filter(Boolean).join(" "), meta: itemMeta(row, block, input.now ?? Date.parse(row.since)) }] : [];
  }) : [];
  const bounds = nodes.length ? { x: Math.min(...nodes.map((n) => n.x)), y: Math.min(...nodes.map((n) => n.y)), width: Math.max(...nodes.map((n) => n.x + n.w)) - Math.min(...nodes.map((n) => n.x)), height: Math.max(...nodes.map((n) => n.y + n.h)) - Math.min(...nodes.map((n) => n.y)) } : { x: 0, y: 0, width: 0, height: 0 };
  return { nodes, edges, stageOf, bounds, summaryLine: parts.join(" · "), running, items, problems, liveAvailable };
}
