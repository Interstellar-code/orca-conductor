import { isAbsolute } from "node:path";
import { z } from "zod";
import type { CapacityView } from "../shared/board-views";
import type { Run } from "../shared/collab";
import { compareAdmissions } from "../shared/engine";
import { defaultFactorySettings, type FactorySettings } from "../shared/factory-settings";
import type { Team } from "../shared/team";
import { itemLabel, type WorkItem } from "../shared/work-items";
import type { Flow } from "../shared/workstream-flow";
import { factoryRoot } from "./factory-root";
import type { FactorySettingsReadResult } from "./factory-settings";
import type { FactoryState } from "./factory-state";
import type { LeadSession, MemberSession, Store } from "./store";
import type { EngineRouteEntry, WorkItems } from "./work-items";
import { readWorkstreamCatalog } from "./workstream-flows";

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
type AdmissionOptions = { agents?: readonly string[]; handoff?: boolean };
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

export function agentUsage(runs: readonly Run[], records: SessionRecords, log: (message: string) => void) {
  const usage = new Map<string, number>();
  const counted = new Set<string>();
  for (const run of runs) {
    if (run.status !== "active" || run.endedAt) continue;
    const lead = records.lead(run.leadAgentId);
    if (lead && !lead.endedAt && !counted.has(run.leadAgentId)) {
      increment(usage, lead.team.lead.agent);
      counted.add(run.leadAgentId);
    }
    for (const member of run.members) {
      if (member.retired || counted.has(member.agentId)) continue;
      const record = records.member(member.agentId);
      if (!record) {
        log(`Capacity: no session record for ${member.title} (${member.agentId}) in ${run.id}.`);
        continue;
      }
      increment(usage, record.agent);
      counted.add(member.agentId);
    }
  }
  return usage;
}

export function kickoffAgents(team: Pick<Team, "lead" | "roles">): string[] {
  const agents = [team.lead.agent];
  for (const role of team.roles) if (!role.start) agents.push(role.agent);
  return agents;
}

export function checkLimits(limits: CapacityLimits, usage: Usage, workstream: string, opts: AdmissionOptions = {}): Admission {
  let denial: CapacityDenial | undefined;
  if (!opts.handoff && limits.inFlight !== null && usage.items >= limits.inFlight) {
    denial = { ok: false, limit: "items", used: usage.items, max: limits.inFlight };
  }
  const cap = limits.caps.get(workstream);
  const usedSlots = (usage.perWorkstream.get(workstream) ?? 0) - Number(usage.selfWorkstream === workstream);
  if (cap !== undefined && usedSlots >= cap) denial ??= { ok: false, limit: "workstream", used: usedSlots, max: cap };
  if (opts.agents?.length && limits.atOnce.size) {
    const demand = new Map<string, number>();
    for (const agent of opts.agents) if (limits.atOnce.has(agent)) increment(demand, agent);
    for (const [agent, extra] of demand) {
      const max = limits.atOnce.get(agent)!;
      const used = usage.agents?.get(agent) ?? 0;
      if (used + extra > max) denial ??= { ok: false, limit: "agent", used, max, agent };
    }
  }
  return denial ?? { ok: true };
}

interface AdmissionDeps {
  project(projectId: string): Promise<{ root: string; workstreams: Iterable<string> }>;
  readSettings(root: string): Promise<FactorySettingsReadResult>;
  items: Pick<WorkItems, "all">;
  store: Pick<Store, "load" | "allRuns"> & SessionRecords;
  log(message: string): void;
}

export function createCapacityAdmission(deps: AdmissionDeps) {
  // F17.1b calls canAdmit under the start lock; F17.1 does not call it from src.
  return async function canAdmit(projectId: string, workstream: string, opts?: AdmissionOptions): Promise<Admission> {
    const project = await deps.project(projectId);
    const result = await deps.readSettings(project.root);
    if (!result.ok) return unreadable;
    const limits = readCapacity(result.settings, project.workstreams, opts?.agents ?? []);
    const slots = slotUsage(await deps.items.all(), projectId);
    if (!limits.atOnce.size) return checkLimits(limits, slots, workstream, opts);
    await deps.store.load();
    return checkLimits(limits, { ...slots, agents: agentUsage(deps.store.allRuns(), deps.store, deps.log) }, workstream, opts);
  };
}

export function slotReason({ limit, used, max, agent }: CapacityDenial): string {
  if (limit === "settings") return "Waiting: factory.json cannot be read";
  if (limit === "agent" && agent) {
    const name = agent[0].toUpperCase() + agent.slice(1);
    return `Waiting for a free ${name} session (${used} of ${max} at once)`;
  }
  return `Waiting for a free slot (${used} of ${max} slots)`;
}

function appliedLimits(workstreams: Iterable<string>): CapacityLimits {
  // F17.1b replaces the current engine's fixed per-workstream rule with the saved limits.
  return { ...readCapacity({}, workstreams, []), inFlight: null };
}

interface Candidate {
  item: WorkItem;
  itemId: string;
  workstreamId: string;
  at: string;
  kind: "start" | "handoff";
}

function waitingCandidates(
  items: readonly WorkItem[], projectId: string, entries: readonly EngineRouteEntry[],
  workstreams: ReadonlyMap<string, Flow>, settingsReadable: boolean,
): Candidate[] {
  const candidates: Candidate[] = [];
  for (const { item, identity, target } of entries) {
    const visit = item.visits[identity.ordinal];
    if (!visit || visit.leftAt || visit.workstream !== target.workstream) continue;
    const flow = workstreams.get(target.workstream);
    const block = target.block ?? (flow ? flow.blocks.find(({ kind }) => kind === "start")?.id : visit.stage);
    if (visit.stage === block && block) {
      candidates.push({ item, itemId: item.id, workstreamId: target.workstream, at: visit.at, kind: "start" });
    }
  }
  for (const item of items) {
    const flow = item.flow;
    const handoff = flow?.pendingHandoff;
    if (item.projectId !== projectId || !handoff || !flow.visit || !flow.workstream || flow.held || flow.takenOver || flow.terminal
      || flow.awaiting?.kind === "escalation" || item.status === "escalated" || item.status === "shipped" || item.status === "ended") continue;
    // The engine cannot retry a hand-off if its source block is missing.
    if (settingsReadable && !workstreams.get(flow.workstream)?.blocks.some(({ id }) => id === flow.block)) continue;
    candidates.push({ item, itemId: item.id, workstreamId: handoff.target.workstream, at: handoff.at, kind: "handoff" });
  }
  return candidates.sort(compareAdmissions);
}

const capacitySelector = z.union([
  z.strictObject({ projectId: z.string().min(1) }),
  z.strictObject({ allProjects: z.literal(true) }),
]);
type CapacitySelector = z.output<typeof capacitySelector>;

interface CapacityApiDeps {
  adapter: Parameters<typeof factoryRoot>[0];
  store: AdmissionDeps["store"];
  items: Pick<WorkItems, "all" | "engineRouteEntries">;
  state: Pick<FactoryState, "isPaused">;
  readSettings: AdmissionDeps["readSettings"];
  log(message: string): void;
}

export function createCapacityApi({ adapter, store, items, state, readSettings, log }: CapacityApiDeps) {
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
    const usedAgents = agentUsage(store.allRuns(), store, log);
    const views = await Promise.all(projects.map(async ({ projectId, root }): Promise<CapacityView> => {
      const [config, control] = await Promise.all([readSettings(root), state.isPaused(projectId)]);
      const catalog = await readWorkstreamCatalog(root).catch((error: unknown) => {
        if (config.ok) throw error;
        return { files: [], bad: [] };
      });
      const workstreams = new Map(catalog.files.map(({ id, flow }) => [id, flow]));
      const slots = slotUsage(allItems, projectId);
      // A broken flow can still be occupied; its error is shown by the Workstreams reader.
      const limits = config.ok ? appliedLimits(new Set([...workstreams.keys(), ...slots.perWorkstream.keys()])) : null;
      const usage = { ...slots, agents: usedAgents };
      const waiting: CapacityView["waiting"] = [];
      if (!control.paused) {
        const entries = await items.engineRouteEntries(projectId);
        for (const { item, workstreamId, at, kind } of waitingCandidates(allItems, projectId, entries, workstreams, config.ok)) {
          const handoff = kind === "handoff";
          const otherUsage = handoff && item.flow?.workstream === workstreamId ? { ...usage, selfWorkstream: workstreamId } : usage;
          const denial = limits ? checkLimits(limits, otherUsage, workstreamId, { handoff }) : unreadable;
          if (!denial.ok) waiting.push({ itemId: item.id, label: itemLabel(item), title: item.title, workstreamId, since: at, kind,
            limit: denial.limit, text: slotReason(denial) });
        }
      }
      const configured = config.ok ? config.settings.agents : {};
      const agents = [...new Set([...Object.keys(configured), ...usedAgents.keys()])].sort();
      return {
        projectId, inFlight: { used: slots.items, max: limits?.inFlight ?? null },
        workstreams: catalog.files.map(({ id, flow }) => ({
          id, name: flow.name, used: slots.perWorkstream.get(id) ?? 0, cap: limits?.caps.get(id) ?? null,
        })),
        agents: agents.map((agent) => ({
          agent, used: usedAgents.get(agent) ?? 0, max: limits?.atOnce.get(agent) ?? null, on: configured[agent]?.on ?? true,
        })),
        waiting,
      };
    }));
    return allProjects ? views : views[0]!;
  }
  return { capacity };
}
