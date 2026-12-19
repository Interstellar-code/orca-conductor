import type { Run } from "../shared/collab";
import { qualifiedBlockKey } from "../shared/item-flow";
import { isManualCommandEvent } from "../shared/run-command";
import type { Preset } from "../shared/team";
import type { WorkstreamBlockView, WorkstreamLiveState, WorkstreamRunningItem, WorkstreamsView, WorkstreamTeamUsage } from "../shared/views";
import type { FlowBlock } from "../shared/workstream-flow";
import { compareTimestamps, currentVisit, itemLabel, type FactoryEvent, type WorkItem } from "../shared/work-items";
import type { EventLog } from "./event-log";
import type { FactoryProject } from "./factory-root";
import { InvalidPlanTeamFileError, resolvePlanTeamFromFiles, type ResolvedPlanTeam } from "./plan-import";
import { AmbiguousPresetError, teamFiles } from "./teams";
import { listWorkstreamFlows } from "./workstream-flows";

interface Project extends FactoryProject { projectName: string }
interface WorkstreamsDeps {
  items: readonly WorkItem[];
  runs: readonly Run[];
  presets: readonly Preset[];
  eventLog: Pick<EventLog, "list">;
}

const urgency: Record<WorkstreamLiveState, number> = { idle: 0, working: 1, waiting: 2, needs: 3, escalated: 4 };
const isActive = (state: WorkItem["status"]): state is WorkstreamRunningItem["state"] =>
  state === "working" || state === "waiting" || state === "needs" || state === "escalated";

function commandDestination(event: FactoryEvent, items: ReadonlyMap<string, WorkItem>, blocks: ReadonlyMap<string, Extract<FlowBlock, { kind: "command" }>>) {
  const { workstream, blockId, command } = event.data ?? {};
  if (typeof workstream === "string" && typeof blockId === "string") return qualifiedBlockKey({ workstream, block: blockId });
  if (event.runId) return null; // Legacy stage exit checks are not standalone command blocks.
  // Older activity did not carry a qualified block. Never infer one from timestamp alone if more than one visit matches.
  const item = event.itemId && items.get(event.itemId);
  if (!item || typeof command !== "string") return null;
  let key: string | null = null;
  for (const visit of item.visits) {
    if (!visit.stage || !visit.workstream || compareTimestamps(visit.at, event.at) > 0
      || (visit.leftAt && compareTimestamps(visit.leftAt, event.at) < 0)) continue;
    const qualified = qualifiedBlockKey({ workstream: visit.workstream, block: visit.stage });
    const block = blocks.get(qualified);
    if (!block || (block.command ?? block.oneOff) !== command) continue;
    if (key && key !== qualified) return null;
    key = qualified;
  }
  return key;
}

async function commandResults(projectId: string, deps: WorkstreamsDeps, items: ReadonlyMap<string, WorkItem>,
  blocks: ReadonlyMap<string, Extract<FlowBlock, { kind: "command" }>>) {
  const results = new Map<string, NonNullable<WorkstreamBlockView["last"]>>();
  if (!blocks.size) return results;
  let before: string | undefined;
  do {
    const page = await deps.eventLog.list({ scope: { projectId }, kind: ["command"], limit: 200, before });
    for (const event of page.events) {
      if (event.action !== "finished" || isManualCommandEvent(event)) continue;
      const key = commandDestination(event, items, blocks);
      if (!key || !blocks.has(key)) continue;
      const previous = results.get(key);
      if (previous && compareTimestamps(previous.at, event.at) >= 0) continue;
      const { fileVerdict, exitCode } = event.data ?? {};
      const ok = fileVerdict === undefined ? exitCode === 0 : fileVerdict === "pass";
      results.set(key, { ok, text: event.text, at: event.at });
    }
    before = page.nextBefore ?? undefined;
    if (before && results.size === blocks.size) {
      // Outbox recovery can append an older event late in the same month. Check the rest of that month.
      const nextMonth = before.slice(0, 7);
      let allNewer = true;
      for (const { at } of results.values()) if (new Date(at).toISOString().slice(0, 7) <= nextMonth) {
        allNewer = false;
        break;
      }
      if (allNewer) break;
    }
  } while (before);
  return results;
}

export async function readWorkstreams(project: Project, deps: WorkstreamsDeps): Promise<WorkstreamsView> {
  const { projectId, projectName, root } = project;
  const files = await teamFiles(root);
  const teams = new Map<string, WorkstreamTeamUsage>();
  const entries = new Map<string, Promise<ResolvedPlanTeam | null>>();
  function resolveTeam(name: string) {
    if (!name) return Promise.resolve(null);
    let entry = entries.get(name);
    if (!entry) {
      if (name.startsWith("preset:")) {
        const presetId = name.slice("preset:".length);
        const preset = deps.presets.find(({ id }) => id === presetId);
        entry = Promise.resolve(preset ? { team: preset.team, source: { kind: "preset", presetId: preset.id } } : null);
      } else {
        entry = resolvePlanTeamFromFiles(files, name, deps.presets).catch((error: unknown) => {
          if (error instanceof InvalidPlanTeamFileError) return null;
          throw error;
        });
      }
      entries.set(name, entry);
    }
    return entry;
  }
  const result = await listWorkstreamFlows(project, async (name) => !!await resolveTeam(name));
  if (!result.ok) throw new Error(result.error.message);
  for (const { file } of files) teams.set(file, { projectId, teamKey: file, stages: [] });
  for (const { id } of deps.presets) {
    const teamKey = `preset:${id}`;
    teams.set(teamKey, { projectId, teamKey, stages: [] });
  }
  const commands = new Map<string, Extract<FlowBlock, { kind: "command" }>>();
  for (const row of result.flows) if (!row.problems.length) for (const block of row.flow.blocks) {
    if (block.kind === "command") commands.set(qualifiedBlockKey({ workstream: row.id, block: block.id }), block);
  }
  const items = new Map<string, WorkItem>();
  const live = new Map<string, WorkItem[]>();
  for (const item of deps.items) if (item.projectId === projectId) {
    items.set(item.id, item);
    const state = item.flow;
    if (!state?.workstream || !state.block || state.takenOver || !isActive(item.status)) continue;
    const key = qualifiedBlockKey({ workstream: state.workstream, block: state.block });
    const group = live.get(key);
    if (group) group.push(item);
    else live.set(key, [item]);
  }
  const runs = new Map(deps.runs.filter((run) => run.projectId === projectId).map((run) => [run.id, run]));
  const last = await commandResults(projectId, deps, items, commands);
  const workstreams: WorkstreamsView["workstreams"] = [];
  for (const row of result.flows) {
    const { id, flow, counts, problems } = row;
    const blocks: WorkstreamBlockView[] = [];
    const running: WorkstreamRunningItem[] = [];
    for (const block of flow.blocks) {
      const key = qualifiedBlockKey({ workstream: id, block: block.id });
      const resolved = block.kind === "team" ? await resolveTeam(block.team).catch((error: unknown) => {
        if (error instanceof AmbiguousPresetError) return null; // Already reported on this block by flow validation.
        throw error;
      }) : null;
      const team = resolved ? resolved.source.kind === "file" ? resolved.source.file : `preset:${resolved.source.presetId}` : null;
      if (team) teams.get(team)?.stages.push({ projectId, workstreamId: id, workstream: flow.name, blockId: block.id, stageTitle: block.title });
      const group = !problems.length ? live.get(key) : undefined;
      let state: WorkstreamLiveState = "idle";
      for (const item of group ?? []) {
        if (!isActive(item.status)) continue;
        if (urgency[item.status] > urgency[state]) state = item.status;
        const visit = currentVisit(item);
        const runId = visit?.runId;
        const linked = runId && runs.get(runId);
        const run = linked && linked.itemId === item.id && linked.workstream === id && linked.block === block.id ? linked : null;
        const awaiting = item.flow?.awaiting;
        let approvalId: string | undefined;
        if (awaiting?.kind === "gate" && block.kind === "gate" && visit?.workstream === id && visit.stage === block.id) {
          approvalId = `gate:${item.id}:${block.id}:${visit.at}`;
        } else if (awaiting?.kind === "escalation" || (awaiting?.kind === "decision" && awaiting.code === "decision-sent-to-you")) {
          approvalId = `${awaiting.kind}:${item.id}:${awaiting.at}`;
        }
        running.push({ projectId, itemId: item.id, label: itemLabel(item), title: item.title, blockId: block.id, stageTitle: block.title,
          team, state: item.status, awaiting: awaiting?.kind ?? null, since: awaiting?.at ?? item.flow?.clockFrom ?? visit?.at ?? item.updatedAt,
          round: run?.round ?? item.flow?.tries[key] ?? null, rounds: run?.rounds ?? null,
          go: approvalId ? { to: "approvals", id: approvalId, projectId } : run ? { to: "run", id: run.id, projectId } : null });
      }
      blocks.push({ id: block.id, kind: block.kind, stage: row.stageNumbers[block.id] ?? null, title: block.title, team,
        lead: resolved ? { agent: resolved.team.lead.agent, model: resolved.team.lead.model ?? null } : null,
        roles: resolved?.team.roles.length ?? null, skills: block.kind === "team" ? block.skills : [],
        exit: block.kind === "team" ? block.exit : null, reworkMax: block.kind === "team" ? block.reworkMax ?? null : null,
        live: problems.length ? null : { state, items: group?.length ?? 0 }, ...(block.kind === "command" && { last: last.get(key) ?? null }) });
    }
    workstreams.push({ projectId, projectName, id, name: flow.name, color: flow.color, digest: row.digest,
      summary: { stages: counts.stages, decisions: counts.decisions, commands: counts.commands, gates: counts.gates,
        inFlight: problems.length ? null : running.length }, blocks, problems, running });
  }
  for (const bad of result.bad) workstreams.push({ projectId, projectName, id: bad.id, name: bad.id, color: "", digest: "",
    summary: { stages: 0, decisions: 0, commands: 0, gates: 0, inFlight: null }, blocks: [], running: [],
    problems: [{ blockId: null, code: bad.code, text: bad.message }] });
  return { workstreams, teams: [...teams.values()] };
}
