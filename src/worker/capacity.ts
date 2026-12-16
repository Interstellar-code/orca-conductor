import type { Run } from "../shared/collab";
import { defaultFactorySettings, type FactorySettings } from "../shared/factory-settings";
import type { Team } from "../shared/team";
import type { WorkItem } from "../shared/work-items";
import type { FactorySettingsReadResult } from "./factory-settings";
import type { LeadSession, MemberSession, Store } from "./store";
import type { WorkItems } from "./work-items";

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
type Usage = Slots & { agents?: ReadonlyMap<string, number> };
type AdmissionOptions = { agents?: readonly string[]; handoff?: boolean };
export type CapacityDenial = { ok: false; limit: "items" | "workstream" | "agent" | "settings"; used: number; max: number; agent?: string };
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
  const usedSlots = usage.perWorkstream.get(workstream) ?? 0;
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
