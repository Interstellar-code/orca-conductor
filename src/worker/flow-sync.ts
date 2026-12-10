import { decodeRecovery, step, type EngineInput, type FlowRecovery, type FlowSet } from "../shared/engine";
import type { WorkItem } from "../shared/work-items";
import type { Flow } from "../shared/workstream-flow";
import type { FlowProblem } from "../shared/workstream-validate";
import type { EngineProject } from "./engine";
import type { EventLog } from "./event-log";
import type { FactoryState } from "./factory-state";
import { FlowRevisionMismatchError, type FlowSave, type WorkItems } from "./work-items";

export type LoadedFlowEntry = { flow: Flow; problems?: readonly FlowProblem[] } | { error: string };
export type ValidFlowEntry = { flow: Flow; problems?: readonly FlowProblem[] };

export interface FlowSyncProblem {
  flowId: string;
  error: string;
}

export interface ReconcileDeps {
  items: WorkItems;
  /** Reloads the project's current flow files and settings from the project root checkout. */
  load: (projectId: string) => Promise<EngineProject | null>;
  clock: () => string;
  /** Optional read-only pause check (never acquires work.lock). */
  state?: Pick<FactoryState, "isPaused">;
  /** Optional read-only event log for decoding durable FlowRecovery payloads from escalated events. */
  events?: Pick<EventLog, "list">;
  /** Optional explicit recovery resolver; takes precedence over `events` when supplied. */
  recoveryOf?: (item: WorkItem) => FlowRecovery | null | Promise<FlowRecovery | null>;
  /** Optional per-project cache of last valid flows kept in memory when a flow file becomes invalid. */
  cache?: Map<string, Map<string, ValidFlowEntry>>;
}

export interface ReconcileResult {
  /** Items returned to the Inbox because their block was removed from a valid flow. */
  returned: string[];
  /** Items whose recoverable flow-problems escalation was replayed on a clean flow. */
  resumed: string[];
  /** Items left parked because their flow is still invalid or their escalation has no exact recovery. */
  parked: string[];
  /** Flow files that failed to parse or load; their last valid flow is kept in memory when available. */
  problems: FlowSyncProblem[];
  /** Effective in-memory flows for the project (retaining last valid flows for invalid files). */
  flows: Record<string, LoadedFlowEntry>;
}

function blockExists(flows: FlowSet["flows"], workstream: string, block: string): boolean {
  const loaded = flows[workstream];
  return !!loaded && "flow" in loaded && loaded.flow.blocks.some(({ id }) => id === block);
}

/** Reads the durable FlowRecovery from the item's matching conductor/escalated event (read-only, lock-free). */
export async function recoveryFromEvents(events: Pick<EventLog, "list">, item: WorkItem): Promise<FlowRecovery | null> {
  const awaiting = item.flow?.awaiting;
  if (!awaiting || awaiting.kind !== "escalation" || awaiting.code !== "flow-problems") return null;
  const page = await events.list({ itemId: item.id, kind: ["conductor"], limit: 20 });
  const match = page.events.find((event) =>
    event.action === "escalated"
    && event.at === awaiting.at
    && event.data?.code === "flow-problems",
  );
  return decodeRecovery(match?.data);
}

async function applyLockedTransition(
  items: WorkItems,
  save: FlowSave,
  itemId: string,
  projectId: string,
  project: EngineProject,
  input: EngineInput,
  at: string,
  paused: boolean,
  allItems: readonly WorkItem[],
): Promise<boolean> {
  const snapshot = await items.routeSnapshot(itemId);
  const latest = snapshot?.item;
  const flow = latest?.flow;
  if (!snapshot || !latest || !flow || latest.projectId !== projectId) return false;
  if (latest.status === "shipped" || latest.status === "ended") return false;
  const { revision } = snapshot;
  const context: FlowSet = {
    flows: project.flows,
    settings: project.settings,
    itemId: latest.id,
    projectId: latest.projectId,
    at,
    paused,
    previousSeq: revision,
    workspacePath: flow.workspacePath ?? latest.workspacePath,
    items: allItems,
  };
  const outcome = step(context, flow, input);
  if (outcome.state === flow && !outcome.events.length && !outcome.visit) return false;
  const events = outcome.events.map(({ operationId, at: eventAt, ...event }) => ({ operationId, at: eventAt, event }));
  try {
    await save(latest.id, outcome.state, outcome.status, at, { expectedRevision: revision, ...outcome.visit, events });
    return true;
  } catch (error) {
    if (error instanceof FlowRevisionMismatchError) return false;
    throw error;
  }
}

/**
 * Single writer for successful flow-save and tick reconciliation.
 * The caller holds the project `work.lock` (e.g. via `items.withFlowLock`) and passes its `save` callback;
 * this function never acquires `work.lock` or calls lock-owning setters.
 */
export async function reconcileFlows(projectId: string, save: FlowSave, deps: ReconcileDeps): Promise<ReconcileResult> {
  const loaded = await deps.load(projectId);
  const result: ReconcileResult = { returned: [], resumed: [], parked: [], problems: [], flows: {} };
  if (!loaded) return result;

  const projectCache = deps.cache ? (deps.cache.get(projectId) ?? (() => {
    const map = new Map<string, ValidFlowEntry>();
    deps.cache!.set(projectId, map);
    return map;
  })()) : undefined;

  const invalid = new Set<string>();
  const effectiveFlows: Record<string, LoadedFlowEntry> = {};

  for (const [flowId, entry] of Object.entries(loaded.flows)) {
    if ("flow" in entry) {
      projectCache?.set(flowId, entry);
      effectiveFlows[flowId] = entry;
    } else {
      invalid.add(flowId);
      result.problems.push({ flowId, error: entry.error });
      const previous = projectCache?.get(flowId);
      effectiveFlows[flowId] = previous ?? entry;
    }
  }
  if (projectCache) {
    for (const cachedId of [...projectCache.keys()]) {
      if (!(cachedId in loaded.flows)) projectCache.delete(cachedId);
    }
  }
  result.flows = effectiveFlows;

  const pause = deps.state ? await deps.state.isPaused(projectId) : { paused: false };
  const allItems = await deps.items.all();
  const at = deps.clock();

  for (const item of allItems) {
    if (item.projectId !== projectId || !item.flow || item.status === "shipped" || item.status === "ended") continue;
    const snapshot = await deps.items.routeSnapshot(item.id);
    if (!snapshot || snapshot.item.projectId !== projectId || !snapshot.item.flow) continue;
    const latest = snapshot.item;
    if (latest.status === "shipped" || latest.status === "ended") continue;
    const flow = latest.flow!;

    // A removed block in a valid flow returns the item to the Inbox (even if taken over), keeping runs and worktree.
    // An invalid flow file keeps its last valid flow in memory and does not falsely remove blocks.
    if (flow.workstream && flow.block && !invalid.has(flow.workstream)
      && flow.workstream in loaded.flows && "flow" in loaded.flows[flow.workstream]!
      && !blockExists(loaded.flows, flow.workstream, flow.block)) {
      const changed = await applyLockedTransition(
        deps.items, save, latest.id, projectId, loaded,
        { type: "block-removed", block: flow.block }, at, pause.paused, allItems,
      );
      if (changed) result.returned.push(latest.id);
      continue;
    }

    if (flow.takenOver) continue;
    if (latest.status !== "escalated" || flow.awaiting?.kind !== "escalation" || flow.awaiting.code !== "flow-problems") continue;

    if (flow.workstream && invalid.has(flow.workstream)) {
      result.parked.push(latest.id);
      continue;
    }

    const recovery = deps.recoveryOf
      ? await deps.recoveryOf(latest)
      : deps.events
        ? await recoveryFromEvents(deps.events, latest)
        : null;
    if (!recovery) {
      result.parked.push(latest.id);
      continue;
    }

    const resumed = await applyLockedTransition(
      deps.items, save, latest.id, projectId, loaded,
      { type: "flow-resolved", recovery }, at, pause.paused, allItems,
    );
    if (resumed) result.resumed.push(latest.id);
    else result.parked.push(latest.id);
  }

  return result;
}

/** Stateful wrapper that retains each project's last valid flows in memory across reconciliations. */
export function createFlowSync(deps: Omit<ReconcileDeps, "cache">) {
  const cache = new Map<string, Map<string, ValidFlowEntry>>();
  return {
    reconcileFlows: (projectId: string, save: FlowSave) => reconcileFlows(projectId, save, { ...deps, cache }),
    lastValidFlow: (projectId: string, flowId: string): ValidFlowEntry | undefined => cache.get(projectId)?.get(flowId),
  };
}

export type { EngineProject };
