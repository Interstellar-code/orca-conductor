import type { CapacityView } from "../../../shared/board-views";
import type { FactorySettings } from "../../../shared/factory-settings";
import { resolvePoint } from "../../../shared/jev";
import { thresholdText } from "../jev/model";
import { countFlowBlocks } from "../../../shared/flow-presets";
import { resolveCommand, type FactoryCommand, type ResolvedDecisionPoint } from "../../../shared/factory-settings";
import { resolveReworkLimit } from "../../../shared/item-flow";
import { skillStatus, type SkillProblem, type SkillsView } from "../../../shared/skills";
import { TEAM_SUFFIX } from "../../../shared/team";
import type { WorkstreamBlockView, WorkstreamLiveState, WorkstreamRunningItem, WorkstreamsView } from "../../../shared/views";
import { stageNumbers, type Flow, type FlowBlock } from "../../../shared/workstream-flow";
import type { FlowProblem } from "../../../shared/workstream-validate";
import { t } from "../../i18n";
import { runtimeMono } from "../../team/TeamBlocks";
import { deriveHandles, edgeStyleOf } from "./edge-layout";
import type { EditContext } from "./inspector-shell";

// Widths follow the prototype; heights for content-sized rectangles and pills are
// layout estimates until the renderer measures them. Diamonds have fixed sizes.
export const NODE_SIZE = { team: [250, 120], decision: [176, 176], gate: [150, 150], command: [250, 120], start: [130, 52], end: [130, 52], external: [160, 40] } as const;

type LiveBlock = Pick<WorkstreamBlockView, "id" | "stage" | "live">;
type LiveView = Pick<WorkstreamsView["workstreams"][number], "summary" | "problems" | "running"> & { blocks: LiveBlock[] };
type DraftTeam = EditContext["teams"][number];
type FlowTeam = DraftTeam | { source: "file"; file: string; name: string; lead?: undefined; roles?: undefined };
export type StageSkillWarning = Pick<SkillProblem, "name" | "agents" | "allMissing">;
export interface FlowModelInput {
  jevSettings?: FactorySettings;
  flow: Flow;
  id?: string;
  live?: LiveView | null;
  problems?: FlowProblem[];
  stages?: Record<string, string>;
  settings?: { decisions: ResolvedDecisionPoint[]; settings: { commands: FactoryCommand[]; gates?: { reworkLimit: number } } } | null;
  showRuns?: boolean;
  flows?: Record<string, Flow>;
  skills?: SkillsView | null;
  teams?: readonly FlowTeam[];
  draftTeams?: readonly DraftTeam[];
  now?: number;
}
export interface FlowNode {
  id: string; kind: FlowBlock["kind"] | "external"; x: number; y: number; w: number; h: number;
  title: string; lines: string[]; tags: string[]; tone: string; stage?: string; live?: NonNullable<LiveBlock["live"]>;
  setup?: { runtime: string; details: string };
  reworkLimit?: number;
  skillWarnings?: readonly StageSkillWarning[];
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

export function jevThreshold(settings?: FactorySettings, point?: string) {
  if (!settings || !point) return;
  const rule = resolvePoint(point, settings);
  if (rule.mode === "decide") return thresholdText(rule.threshold);
}

function blockLines(block: FlowBlock, input: FlowModelInput): string[] {
  if (block.kind === "start" || block.kind === "end") return [block.sub];
  if (block.kind === "team") {
    if (block.exit.by === "checks-then-jev" && jevThreshold(input.jevSettings, "exit")) return [block.team, t("board.jev.checksThen")];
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
    const threshold = jevThreshold(input.jevSettings, block.point);
    if (threshold) return [...lines, `${t("board.jev.name")} · ${threshold}`];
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

function findDraftTeam(teams: readonly FlowTeam[], reference: string): FlowTeam | undefined {
  if (!reference) return;
  if (reference.startsWith("preset:")) return teams.find(team => team.source === "preset" && team.id === reference.slice(7));
  const key = reference.toLowerCase();
  const file = teams.find(team => team.source === "file" && (
    team.file === reference || team.name.toLowerCase() === key || team.file.toLowerCase().endsWith(`/${key}${TEAM_SUFFIX}`)
  ));
  if (file) return file;
  const presets = teams.filter(team => team.source === "preset");
  const byId = presets.find(team => team.id === reference);
  if (byId) return byId;
  const titles = presets.filter(team => team.name.toLowerCase() === key);
  const matches = titles.length ? titles : presets.filter(team => team.name.toLowerCase().startsWith(key));
  return matches.length === 1 ? matches[0] : undefined;
}

function draftSkillWarnings(scan: SkillsView["scan"], block: Extract<FlowBlock, { kind: "team" }>, team: FlowTeam | undefined): StageSkillWarning[] | undefined {
  if (!team?.lead) return;
  const agents = [...new Set([team.lead.agent, ...team.roles.map(role => role.agent)])];
  return block.skills.flatMap(name => {
    const missing = agents.filter(agent => skillStatus(scan, agent, name) === "missing");
    return missing.length ? [{ name, agents: missing, allMissing: missing.length === agents.length }] : [];
  });
}

export function buildFlowModel(input: FlowModelInput) {
  const { flow, live, id, skills, draftTeams } = input;
  const teams = draftTeams ?? input.teams;
  const defaultReworks = input.settings?.settings.gates?.reworkLimit;
  const linkLimits = new Set<string>();
  for (const link of flow.links) if (link.max !== undefined) linkLimits.add(link.to);
  if (id) for (const [workstream, other] of Object.entries(input.flows ?? {})) {
    if (workstream === id) continue;
    for (const link of other.links) if (link.max !== undefined && link.to.startsWith(`${id}/`)) linkLimits.add(link.to);
  }
  const published = new Map<string, StageSkillWarning[]>();
  for (const warning of skills?.problems ?? []) {
    const { route } = warning;
    if (warning.kind !== "skill" || route.tab !== "workstreams" || route.workstream !== id || !route.block) continue;
    const list = published.get(route.block);
    if (list) list.push(warning);
    else published.set(route.block, [warning]);
  }
  const saved = draftTeams && id ? input.flows?.[id]?.blocks : undefined;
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
    let skillWarnings: readonly StageSkillWarning[] | undefined;
    const team = block.kind === "team" && teams ? findDraftTeam(teams, block.team) : undefined;
    const setup = team?.lead && {
      runtime: runtimeMono(team.lead),
      details: [team.lead.effort, t("board.overview.roles", { count: team.roles.length })].filter(Boolean).join(" · "),
    };
    const reworkLimit = block.kind === "team" && !linkLimits.has(block.id) && (!id || !linkLimits.has(`${id}/${block.id}`))
      && (block.reworkMax !== undefined || defaultReworks !== undefined)
      ? resolveReworkLimit(undefined, block.reworkMax, defaultReworks) : undefined;
    if (block.kind === "team" && block.skills.length && skills) {
      const original = saved?.find(row => row.id === block.id);
      const sameTeam = original?.kind === "team" && original.team === block.team;
      const sameSkills = sameTeam && block.skills.every(name => original.skills.includes(name));
      skillWarnings = !draftTeams || sameSkills
        ? published.get(block.id)?.filter(warning => block.skills.includes(warning.name))
        : draftSkillWarnings(skills.scan, block, team);
    }
    return { id: block.id, kind: block.kind, x: block.x, y: block.y, w, h, title: block.title,
      lines: blockLines(block, input), tags: block.kind === "team" ? block.skills : [], tone: block.kind === "decision" || (block.kind === "command" && block.mode === "check") ? "primary" : block.kind,
      ...(block.kind === "command" && { mode: block.mode }), ...(block.kind === "team" && stageOf[block.id] && { stage: stageOf[block.id] }),
      ...(setup && { setup }), ...(reworkLimit !== undefined && { reworkLimit }), ...(skillWarnings?.length && { skillWarnings }),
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
    return [{ id: link.id, from: link.from, to: target, ...layout, ...style, label: link.max !== undefined ? `${label}${label ? " · " : ""}${text("upToRounds", { count: link.max })}` : label, animated: !!(show && liveById.get(target)?.live?.items) }];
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
