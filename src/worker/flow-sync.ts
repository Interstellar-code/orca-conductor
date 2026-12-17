import { step, type EngineInput, type FlowSet } from "../shared/engine";
import type { WorkItem } from "../shared/work-items";
import type { Flow } from "../shared/workstream-flow";
import type { FlowProblem } from "../shared/workstream-validate";
import type { EngineProject } from "./engine";
import type { FactoryState } from "./factory-state";
import { noteGateWait } from "./gate-wait";
import { startHold } from "./start-hold";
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
  /** Optional per-project cache of last valid flows, kept in memory when a flow file becomes invalid. */
  cache?: Map<string, Map<string, ValidFlowEntry>>;
  /** Queued routed entries, so a repaired handoff cannot overtake an older admission. */
  queued?: (projectId: string) => Promise<readonly { itemId: string; workstream: string; at: string }[]>;
}

export interface ConfirmedFlowReconcile {
  workstream: string;
  returns: ReadonlyMap<string, { block: string; label: string }>;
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

function inProject(item: WorkItem, projectId: string, legacyRoot?: string): boolean {
  return item.projectId === projectId || (legacyRoot !== undefined && item.projectId == null && item.projectPath === legacyRoot);
}

function blockExists(flows: FlowSet["flows"], workstream: string, block: string): boolean {
  const loaded = flows[workstream];
  return !!loaded && "flow" in loaded && loaded.flow.blocks.some(({ id }) => id === block);
}


async function applyLockedTransition(
  items: WorkItems,
  save: FlowSave,
  itemId: string,
  projectId: string,
  project: EngineProject,
  input: EngineInput,
  at: string,
  holdReason: FlowSet["holdReason"],
  allItems: readonly WorkItem[],
  queued: readonly { itemId: string; workstream: string; at: string }[],
  legacyRoot?: string,
): Promise<WorkItem | null> {
  const snapshot = await items.routeSnapshot(itemId);
  const latest = snapshot?.item;
  const flow = latest?.flow;
  if (!snapshot || !latest || !flow || !inProject(latest, projectId, legacyRoot)) return null;
  if (latest.status === "shipped" || latest.status === "ended") return null;
  const { revision } = snapshot;
  const context: FlowSet = {
    flows: project.flows,
    settings: project.settings,
    itemId: latest.id,
    projectId,
    at,
    holdReason,
    previousSeq: revision,
    workspacePath: flow.workspacePath ?? latest.workspacePath,
    items: allItems,
    queued,
  };
  const outcome = step(context, flow, input);
  if (outcome.state === flow && !outcome.events.length && !outcome.visit) return null;
  noteGateWait(context, latest, outcome);
  const events = outcome.events.map(({ operationId, at: eventAt, ...event }) => ({ operationId, at: eventAt, event }));
  try {
    return await save(latest.id, outcome.state, outcome.status, at, { expectedRevision: revision, ...outcome.visit, events });
  } catch (error) {
    if (error instanceof FlowRevisionMismatchError) return null;
    throw error;
  }
}

/**
 * Single writer for successful flow-save and tick reconciliation.
 * The caller holds the project `work.lock` (e.g. via `items.withFlowLock`) and passes its `save` callback;
 * this function never acquires `work.lock` or calls lock-owning setters.
 */
export async function reconcileFlows(projectId: string, save: FlowSave, deps: ReconcileDeps, confirmed?: ConfirmedFlowReconcile): Promise<ReconcileResult> {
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
      if (entry.problems?.length) {
        for (const problem of entry.problems) result.problems.push({ flowId, error: problem.text });
        const previous = projectCache?.get(flowId);
        effectiveFlows[flowId] = previous ?? entry;
      } else {
        projectCache?.set(flowId, entry);
        effectiveFlows[flowId] = entry;
      }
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

  const at = deps.clock();
  const hold = await startHold({ state: deps.state, quietHours: loaded.settings.quietHours }, projectId, new Date(at));
  const holdReason = hold.held ? hold.reason : undefined;
  const allItems = await deps.items.all();
  const queued = deps.queued
    ? await deps.queued(projectId)
    : (await deps.items.engineRouteEntries(projectId)).map((entry) => ({
        itemId: entry.item.id,
        workstream: entry.target.workstream,
        at: entry.item.visits[entry.identity.ordinal]!.at,
      }));
  const replaceItem = (updated: WorkItem) => {
    const idx = allItems.findIndex(({ id }) => id === updated.id);
    if (idx >= 0) allItems[idx] = updated;
  };

  for (const item of [...allItems]) {
    const row = confirmed?.returns.get(item.id);
    // The edit preflight also scopes older items without a project id by their project root.
    const legacyRoot = row ? loaded.root : undefined;
    if (!inProject(item, projectId, legacyRoot) || item.status === "shipped" || item.status === "ended") continue;
    if (confirmed) {
      if (row && !item.flow) {
        const queuedEntry = await deps.items.routeSnapshot(item.id);
        if (!queuedEntry || !inProject(queuedEntry.item, projectId, legacyRoot) || queuedEntry.item.flow) continue;
        await save(item.id, null, "open", at, {
          expectedRevision: queuedEntry.revision,
          closeNote: `Block ${row.label} removed from ${confirmed.workstream}`,
          events: [{
            operationId: `workstream-save:${item.id}:${queuedEntry.revision}`, at,
            event: { kind: "conductor", action: "returned-to-inbox", itemId: item.id, projectId,
              actor: "conductor", text: "Item returned to Inbox", data: { workstream: confirmed.workstream, block: row.block } },
          }],
        });
        result.returned.push(item.id);
        continue;
      }
      if (item.flow?.workstream !== confirmed.workstream) continue;
    }
    if (!item.flow) continue;
    const snapshot = await deps.items.routeSnapshot(item.id);
    if (!snapshot || !inProject(snapshot.item, projectId, legacyRoot) || !snapshot.item.flow) continue;
    const latest = snapshot.item;
    if (latest.status === "shipped" || latest.status === "ended") continue;
    const flow = latest.flow!;

    // An editor save applies F8's same transition only to the item/block pairs confirmed under the lock.
    // An invalid flow file keeps its last valid flow in memory and does not falsely remove blocks.
    if ((!confirmed || (row?.block === flow.block && flow.workstream === confirmed.workstream)) && flow.workstream && flow.block && !invalid.has(flow.workstream)
      && flow.workstream in loaded.flows && "flow" in loaded.flows[flow.workstream]!
      && !blockExists(loaded.flows, flow.workstream, flow.block)) {
      const updated = await applyLockedTransition(
        deps.items, save, latest.id, projectId, loaded,
        { type: "block-removed", block: flow.block }, at, holdReason, allItems, queued, legacyRoot,
      );
      if (updated) {
        replaceItem(updated);
        result.returned.push(latest.id);
      }
      continue;
    }

    if (flow.takenOver || latest.status !== "escalated" || flow.awaiting?.kind !== "escalation" || flow.awaiting.code !== "flow-problems") continue;

    if (flow.workstream && invalid.has(flow.workstream)) {
      result.parked.push(latest.id);
      continue;
    }

    // The exact recovery is persisted with the escalation. Legacy rows without one stay parked.
    const recovery = flow.awaiting.recovery ?? null;
    if (!recovery) {
      result.parked.push(latest.id);
      continue;
    }

    const updated = await applyLockedTransition(
      deps.items, save, latest.id, projectId, loaded,
      { type: "flow-resolved", recovery }, at, holdReason, allItems, queued,
    );
    if (updated) {
      replaceItem(updated);
      result.resumed.push(latest.id);
    } else result.parked.push(latest.id);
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
