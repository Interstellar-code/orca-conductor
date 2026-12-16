import { isAbsolute } from "node:path";
import { z } from "zod";
import type { CapacityView } from "../shared/board-views";
import type { Run } from "../shared/collab";
import { compareAdmissions, type FlowSet } from "../shared/engine";
import { isHeldForOwner, type QualifiedBlock } from "../shared/item-flow";
import { defaultFactorySettings, type FactorySettings } from "../shared/factory-settings";
import type { Team } from "../shared/team";
import { itemLabel, type WorkItem } from "../shared/work-items";
import { qualifyFlowTarget } from "../shared/workstream-flow";
import { validateFlow } from "../shared/workstream-validate";
import { StageRefused, type ResolvedStageTeam, type StageRunner } from "./stage-runner";
import { factoryRoot } from "./factory-root";
import type { FactorySettingsReadResult } from "./factory-settings";
import type { FactoryState } from "./factory-state";
import { StartHoldError, startAllowed } from "./start-hold";
import type { LeadSession, MemberSession, Store } from "./store";
import type { EngineRouteEntry, WorkItems } from "./work-items";
import { flowContext, readWorkstreamCatalog } from "./workstream-flows";

interface CapacityLimits {
  inFlight: number | null;
  caps: ReadonlyMap<string, number>;
  atOnce: ReadonlyMap<string, number>;
}

type SavedCapacity = {
  capacity?: Partial<FactorySettings["capacity"]>;
  agents?: Record<string, Partial<FactorySettings["agents"][string]>>;
};

interface Slots {
  items: number;
  perWorkstream: ReadonlyMap<string, number>;
}
type Usage = Slots & { agents?: ReadonlyMap<string, number>; selfWorkstream?: string };
type AdmissionProject = { root: string; workstreams: Iterable<string> };
type AdmissionOptions = {
  agents?: readonly string[]; handoff?: boolean; stage?: boolean; itemId?: string;
  project?: AdmissionProject; items?: readonly WorkItem[];
};
export type CapacityDenial = { ok: false; limit: CapacityView["waiting"][number]["limit"]; used: number; max: number; agent?: string };
type Admission = { ok: true } | CapacityDenial;

const defaultInFlight = defaultFactorySettings().capacity.itemsInFlight;
const defaultWorkstreamCap = 1;
const unreadable: CapacityDenial = { ok: false, limit: "settings", used: 0, max: 0 };

export function readCapacity(settings: SavedCapacity, workstreams: Iterable<string>, agents: Iterable<string>) {
  const caps = new Map<string, number>();
  const savedCaps = settings.capacity?.perWorkstream;
  for (const id of workstreams) caps.set(id, savedCaps && Object.hasOwn(savedCaps, id) ? savedCaps[id] : defaultWorkstreamCap);
  const atOnce = new Map<string, number>();
  for (const agent of agents) {
    const config = settings.agents?.[agent];
    if (config?.on !== false && config?.atOnce != null) atOnce.set(agent, config.atOnce);
  }
  return { inFlight: settings.capacity?.itemsInFlight ?? defaultInFlight, caps, atOnce };
}

export function slotUsage(items: readonly WorkItem[], projectId: string): Slots {
  let used = 0;
  const perWorkstream = new Map<string, number>();
  for (const item of items) {
    const flow = item.flow;
    if (item.projectId !== projectId || !flow?.workstream || flow.takenOver || flow.terminal
      || item.status === "ended" || item.status === "shipped") continue;
    used++;
    increment(perWorkstream, flow.workstream);
  }
  return { items: used, perWorkstream };
}

function increment(counts: Map<string, number>, key: string): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

interface SessionRecords {
  lead(id: string): Pick<LeadSession, "team" | "endedAt"> | undefined;
  member(id: string): Pick<MemberSession, "agent"> | undefined;
}

export function agentUsage(runs: readonly Run[], records: SessionRecords, log: (message: string) => void,
  reservations: ReadonlyMap<string, readonly string[]> = new Map(), exceptItemId?: string) {
  const usage = new Map<string, number>();
  const counted = new Set<string>();
  for (const run of runs) {
    if (run.status !== "active" || run.endedAt) continue;
    const lead = records.lead(run.leadAgentId);
    if (lead && !lead.endedAt && !counted.has(run.leadAgentId)) {
      increment(usage, lead.team.lead.agent);
      counted.add(run.leadAgentId);
    }
    for (const role of lead?.team.roles ?? []) {
      if (run.initialStaffing?.includes(role.name)) increment(usage, role.agent);
    }
    for (const member of run.members) {
      if (member.closedAt || (member.retired && member.limit?.outcome !== "stopping") || counted.has(member.agentId)) continue;
      const record = records.member(member.agentId);
      if (!record) {
        log(`Capacity: no session record for ${member.title} (${member.agentId}) in ${run.id}.`);
        continue;
      }
      increment(usage, record.agent);
      counted.add(member.agentId);
    }
  }
  for (const [itemId, agents] of reservations) {
    if (itemId !== exceptItemId) for (const agent of agents) increment(usage, agent);
  }
  return usage;
}

export function kickoffAgents(team: Pick<Team, "lead" | "roles">, leadAgent = team.lead.agent): string[] {
  const agents = [leadAgent];
  for (const role of team.roles) if (!role.start) agents.push(role.agent);
  return agents;
}

export function checkLimits(limits: CapacityLimits, usage: Usage, workstream: string, opts: AdmissionOptions = {}): Admission {
  let denial: CapacityDenial | undefined;
  if (!opts.stage && !opts.handoff && limits.inFlight !== null && usage.items >= limits.inFlight) {
    denial = { ok: false, limit: "items", used: usage.items, max: limits.inFlight };
  }
  const cap = limits.caps.get(workstream);
  const usedSlots = (usage.perWorkstream.get(workstream) ?? 0) - Number(usage.selfWorkstream === workstream);
  if (!opts.stage && cap !== undefined && usedSlots >= cap) denial ??= { ok: false, limit: "workstream", used: usedSlots, max: cap };
  if (opts.agents?.length && limits.atOnce.size) {
    const demand = new Map<string, number>();
    for (const agent of opts.agents) if (limits.atOnce.has(agent)) increment(demand, agent);
    for (const [agent, extra] of demand) {
      const max = limits.atOnce.get(agent)!;
      const used = usage.agents?.get(agent) ?? 0;
      if (max === 0 || (used > 0 && used + extra > max)) denial ??= { ok: false, limit: "agent", used, max, agent };
    }
  }
  return denial ?? { ok: true };
}

interface AdmissionDeps {
  project(projectId: string): Promise<AdmissionProject>;
  readSettings(root: string): Promise<FactorySettingsReadResult>;
  items: Pick<WorkItems, "all"> & Partial<Pick<WorkItems, "routeSnapshot">>;
  store: Pick<Store, "load" | "allRuns"> & SessionRecords;
  log(message: string): void;
}

async function reservationsFor(items: AdmissionDeps["items"], all: readonly WorkItem[], runs: readonly Run[], store: SessionRecords) {
  const reservations = new Map<string, readonly string[]>();
  if (!items.routeSnapshot) return reservations;
  const launched = new Set(runs.map(({ leadAgentId }) => leadAgentId));
  for (const item of all) {
    const flow = item.flow;
    const effect = flow?.pendingEffect;
    if (!flow || flow.takenOver || flow.terminal || item.status === "shipped" || item.status === "ended"
      || effect?.type !== "start-stage") continue;
    const launch = (await items.routeSnapshot(item.id))?.launch;
    if (launch?.effectId !== effect.id || launch.visit !== effect.visit) continue;
    const receipt = launch.receipt;
    if (receipt?.kind === "stage" && launched.has(receipt.leadId)) continue;
    const lead = receipt?.kind === "stage" ? store.lead(receipt.leadId) : undefined;
    if (lead?.endedAt) continue;
    const demand = launch.kickoffAgents ?? (lead && kickoffAgents(lead.team));
    if (demand?.length) reservations.set(item.id, demand);
  }
  return reservations;
}

export type CapacityAdmission = (projectId: string, workstream: string, opts?: AdmissionOptions) => Promise<Admission>;

export function createCapacityAdmission(deps: AdmissionDeps): CapacityAdmission {
  return async function canAdmit(projectId: string, workstream: string, opts: AdmissionOptions = {}): Promise<Admission> {
    const project = opts.project ?? await deps.project(projectId);
    const result = await deps.readSettings(project.root);
    if (!result.ok) return unreadable;
    const limits = readCapacity(result.settings, new Set([...project.workstreams, workstream]), opts.agents ?? []);
    const items = opts.items ?? await deps.items.all();
    const slots: Usage = slotUsage(items, projectId);
    if (opts.handoff && opts.itemId) {
      const flow = items.find(({ id }) => id === opts.itemId)?.flow;
      if (flow && !flow.takenOver && !flow.terminal) slots.selfWorkstream = flow.workstream ?? undefined;
    }
    const slotsOnly = checkLimits(limits, slots, workstream, { ...opts, agents: undefined });
    if (!slotsOnly.ok || !limits.atOnce.size) return slotsOnly;
    await deps.store.load();
    const runs = deps.store.allRuns();
    const reserved = await reservationsFor(deps.items, items, runs, deps.store);
    return checkLimits(limits, { ...slots, agents: agentUsage(runs, deps.store, deps.log, reserved, opts.itemId) }, workstream, opts);
  };
}

export type ResolveStageTeam = StageRunner["team"];
type DemandProject = { root: string; flows: FlowSet["flows"] };

export function stageTeamRef(project: DemandProject, target: QualifiedBlock, followStart = false) {
  const loaded = project.flows[target.workstream];
  if (!loaded || "error" in loaded || loaded.problems?.some(({ blockId, code }) =>
    blockId === target.block || (blockId === null && code === "NO_PATH_TO_END"))) return;
  const block = loaded.flow.blocks.find(({ id }) => id === target.block);
  if (block?.kind === "team") return block.team;
  if (block?.kind !== "start" || !followStart) return;
  const next = loaded.flow.links.find(({ from, on }) => from === block.id && on === "next");
  if (next) return stageTeamRef(project, qualifyFlowTarget(target.workstream, next.to), false);
}

type StageDemand = { resolvedTeam: ResolvedStageTeam; agents: string[]; error?: never }
  | { error: StageRefused; agents?: never; resolvedTeam?: never };

export async function resolveDemand(root: string, ref: string | undefined, resolveTeam: ResolveStageTeam | undefined,
  leadAgent?: string): Promise<StageDemand | undefined> {
  if (!ref || !resolveTeam) return;
  try {
    const resolvedTeam = await resolveTeam(root, ref);
    return { resolvedTeam, agents: kickoffAgents(resolvedTeam.team, leadAgent) };
  } catch (error) {
    if (!(error instanceof StageRefused)) throw error;
    return { error };
  }
}

export function slotReason({ limit, used, max, agent }: CapacityDenial): string {
  if (limit === "settings") return "Waiting: factory.json cannot be read";
  if (limit === "agent" && agent) {
    const name = agent[0].toUpperCase() + agent.slice(1);
    return `Waiting for a free ${name} session (${used} of ${max} at once)`;
  }
  return `Waiting for a free slot (${used} of ${max} slots)`;
}

export interface CapacityCandidate {
  item: WorkItem;
  itemId: string;
  workstreamId: string;
  at: string;
  kind: "start" | "handoff";
  block: string;
}

export function waitingCandidates(
  items: readonly WorkItem[], projectId: string, entries: readonly EngineRouteEntry[],
  flows: FlowSet["flows"], settingsReadable = true,
): CapacityCandidate[] {
  const candidates: CapacityCandidate[] = [];
  for (const { item, identity, target } of entries) {
    const visit = item.visits[identity.ordinal];
    if (!visit || visit.leftAt || visit.workstream !== target.workstream) continue;
    const flow = flows[target.workstream];
    const block = target.block ?? (flow && "flow" in flow ? flow.flow.blocks.find(({ kind }) => kind === "start")?.id : visit.stage);
    if (visit.stage === block && block) {
      candidates.push({ item, itemId: item.id, workstreamId: target.workstream, at: visit.at, kind: "start", block });
    }
  }
  for (const item of items) {
    const flow = item.flow;
    const handoff = flow?.pendingHandoff;
    if (item.projectId !== projectId || !handoff || !flow.visit || !flow.workstream || flow.held || flow.takenOver || flow.terminal
      || flow.awaiting?.kind === "escalation" || item.status === "escalated" || item.status === "shipped" || item.status === "ended") continue;
    // The engine cannot retry a hand-off if its source block is missing.
    const source = flows[flow.workstream];
    if (settingsReadable && (!source || "error" in source || !source.flow.blocks.some(({ id }) => id === flow.block))) continue;
    candidates.push({ item, itemId: item.id, workstreamId: handoff.target.workstream, at: handoff.at, kind: "handoff", block: handoff.target.block });
  }
  return candidates.sort(compareAdmissions);
}

export function candidateTeamRef(project: DemandProject, candidate: CapacityCandidate) {
  return stageTeamRef(project, { workstream: candidate.workstreamId, block: candidate.block }, true);
}

export function candidateLead(candidate: CapacityCandidate) {
  return candidate.kind === "handoff" ? candidate.item.flow?.retry?.model?.agent : undefined;
}

export type PreparedWaiters = ReadonlyMap<string, { root: string; ref?: string; agent?: string; demand?: StageDemand }>;

export async function prepareWaiters(project: DemandProject, candidates: readonly CapacityCandidate[],
  resolveTeam: ResolveStageTeam | undefined): Promise<PreparedWaiters> {
  const teams = new Map<string, Promise<ResolvedStageTeam>>();
  const resolve: ResolveStageTeam | undefined = resolveTeam && ((root, ref) => {
    let team = teams.get(ref);
    if (!team) teams.set(ref, team = resolveTeam(root, ref));
    return team;
  });
  return new Map(await Promise.all(candidates.map(async (candidate) => {
    const ref = candidateTeamRef(project, candidate);
    const agent = candidateLead(candidate);
    return [candidate.itemId, { root: project.root, ref, agent,
      demand: await resolveDemand(project.root, ref, resolve, agent) }] as const;
  })));
}

export async function checkWaiter(canAdmit: CapacityAdmission, projectId: string, project: DemandProject,
  all: readonly WorkItem[], candidate: CapacityCandidate, prepared: PreparedWaiters) {
  const team = prepared.get(candidate.itemId);
  if (!team || team.root !== project.root || team.ref !== candidateTeamRef(project, candidate) || team.agent !== candidateLead(candidate)) return;
  return canAdmit(projectId, candidate.workstreamId, { handoff: candidate.kind === "handoff", itemId: candidate.itemId,
    agents: team.demand?.agents, project: { root: project.root, workstreams: Object.keys(project.flows) }, items: all });
}

const capacitySelector = z.union([
  z.strictObject({ projectId: z.string().min(1) }),
  z.strictObject({ allProjects: z.literal(true) }),
]);
type CapacitySelector = z.output<typeof capacitySelector>;

interface CapacityApiDeps {
  adapter: Parameters<typeof factoryRoot>[0];
  store: AdmissionDeps["store"];
  items: Pick<WorkItems, "all" | "engineRouteEntries"> & Partial<Pick<WorkItems, "routeSnapshot">>;
  resolveTeam?: ResolveStageTeam;
  state: Pick<FactoryState, "isPaused">;
  readSettings: AdmissionDeps["readSettings"];
  log(message: string): void;
}

export function createCapacityApi({ adapter, store, items, state, readSettings, resolveTeam, log }: CapacityApiDeps) {
  async function capacity(selector: { projectId: string }): Promise<CapacityView>;
  async function capacity(selector: { allProjects: true }): Promise<CapacityView[]>;
  async function capacity(selector: CapacitySelector): Promise<CapacityView | CapacityView[]>;
  async function capacity(selector: CapacitySelector): Promise<CapacityView | CapacityView[]> {
    const selection = capacitySelector.parse(selector);
    const allProjects = "allProjects" in selection;
    let projects: { projectId: string; root: string }[];
    if (allProjects) {
      const result = await adapter.orca.host.call<{ projects: { id: string; path: string | null; hostId: string; hidden?: boolean }[] }>("project.list", {});
      projects = result.projects.flatMap(({ id, path, hostId, hidden }) => hostId === "local" && !hidden && path && isAbsolute(path)
        ? [{ projectId: id, root: path }] : []);
    } else {
      const project = await factoryRoot(adapter, selection);
      if (!project.ok) throw new Error(project.error.message);
      projects = [project];
    }
    if (!projects.length) return [];

    const [allItems] = await Promise.all([items.all(), store.load()]);
    const runs = store.allRuns();
    const reserved = await reservationsFor(items, allItems, runs, store);
    const usedAgents = agentUsage(runs, store, log, reserved);
    const views = await Promise.all(projects.map(async ({ projectId, root }): Promise<CapacityView> => {
      const config = await readSettings(root);
      const allowed = await startAllowed({ state, quietHours: config.ok ? config.settings.quietHours : undefined }, projectId, new Date())
        .catch((error: unknown) => { if (error instanceof StartHoldError) return false; throw error; });
      const catalog = await readWorkstreamCatalog(root).catch((error: unknown) => {
        if (config.ok) throw error;
        return { files: [], bad: [] };
      });
      const teams = new Map<string, Promise<ResolvedStageTeam>>();
      const resolve: ResolveStageTeam | undefined = resolveTeam && ((path, ref) => {
        let team = teams.get(ref);
        if (!team) teams.set(ref, team = resolveTeam(path, ref));
        return team;
      });
      const context = config.ok && resolve ? await flowContext(Object.fromEntries(catalog.files.map(({ id, flow }) => [id, flow])),
        config.settings, async (ref) => !!(await resolveDemand(root, ref, resolve))?.resolvedTeam) : undefined;
      const flows: FlowSet["flows"] = Object.fromEntries(catalog.files.map(({ id, flow }) => [id,
        { flow, problems: context && validateFlow(flow, { ...context, workstreamId: id }) }]));
      const project = { root, flows };
      const slots = slotUsage(allItems, projectId);
      const configured = config.ok ? config.settings.agents : {};
      const agents = [...new Set([...Object.keys(configured), ...usedAgents.keys()])].sort();
      const limits = config.ok ? readCapacity(config.settings, new Set([...Object.keys(flows), ...slots.perWorkstream.keys()]), agents) : null;
      const waiting: CapacityView["waiting"] = [];
      if (allowed) {
        const entries = await items.engineRouteEntries(projectId);
        const candidates = waitingCandidates(allItems, projectId, entries, flows, config.ok);
        for (const item of allItems) {
          const flow = item.flow;
          const effect = flow?.pendingEffect;
          if (item.projectId !== projectId || !flow || flow.takenOver || flow.held || flow.pendingHandoff || flow.terminal
            || flow.replacement || isHeldForOwner(flow.awaiting) || ["ended", "shipped", "escalated"].includes(item.status)
            || effect?.type !== "start-stage" || effect.started || flow.visit !== effect.visit) continue;
          const launch = (await items.routeSnapshot?.(item.id))?.launch;
          if (launch?.effectId === effect.id && launch.visit === effect.visit) continue;
          if (config.ok && !stageTeamRef(project, effect)) continue;
          candidates.push({ item, itemId: item.id, at: flow.awaiting?.at ?? item.createdAt,
            workstreamId: effect.workstream, block: effect.block, kind: "handoff" });
        }
        for (const { item, workstreamId, at, kind, block } of candidates.sort(compareAdmissions)) {
          const effect = item.flow?.pendingEffect;
          const stage = kind === "handoff" && !item.flow?.pendingHandoff && effect?.type === "start-stage";
          const handoff = kind === "handoff";
          const ref = limits && stageTeamRef(project, { workstream: workstreamId, block }, !stage);
          const demand = await resolveDemand(root, ref ?? undefined, resolve,
            stage ? effect.model?.agent : handoff ? item.flow?.retry?.model?.agent : undefined);
          const selfWorkstream = handoff ? item.flow?.workstream ?? undefined : undefined;
          const usage = { ...slots, selfWorkstream,
            agents: reserved.has(item.id) ? agentUsage(runs, store, log, reserved, item.id) : usedAgents };
          const denial = limits ? checkLimits(limits, usage, workstreamId, { handoff, stage, agents: demand?.agents }) : unreadable;
          if (!denial.ok) waiting.push({ itemId: item.id, label: itemLabel(item), title: item.title, workstreamId, since: at, kind,
            limit: denial.limit, text: slotReason(denial) });
        }
      }
      return {
        projectId, inFlight: { used: slots.items, max: limits?.inFlight ?? null },
        workstreams: catalog.files.map(({ id, flow }) => ({
          id, name: flow.name, used: slots.perWorkstream.get(id) ?? 0, cap: limits?.caps.get(id) ?? null,
        })),
        agents: agents.map((agent) => ({
          agent, used: usedAgents.get(agent) ?? 0,
          max: limits?.atOnce.get(agent) ?? configured[agent]?.atOnce ?? null, on: configured[agent]?.on ?? true,
        })),
        waiting,
      };
    }));
    return allProjects ? views : views[0]!;
  }
  return { capacity };
}
