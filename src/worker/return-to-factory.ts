import { compareAdmissions, step, workstreamBusy } from "../shared/engine";
import { checkWaiter, prepareWaiters, readCapacity, waitingCandidates, type CapacityAdmission, type CapacityDenial, type ResolveStageTeam } from "./capacity";
import type { EngineProject } from "./engine";
import type { FactoryWriter } from "./factory-writer";
import { noteGateWait } from "./gate-wait";
import type { WorkItems } from "./work-items";

/** Invoke only after the caller has verified owner authority. */
export function createReturnToFactory({ items, writer, clock, project, capacity, resolveTeam, log }: {
  items: WorkItems;
  writer: Pick<FactoryWriter, "recordOnce">;
  clock: () => string;
  project: (projectId: string) => Promise<EngineProject | null>;
  capacity?: CapacityAdmission;
  resolveTeam?: ResolveStageTeam;
  log?: (message: string) => void;
}) {
  return async ({ itemId, seq, projectId }: { itemId: string; seq: number; projectId: string }): Promise<
    { ok: true; lands: "block" | "inbox" } | { ok: false; reason: "gone" | "stale" | "not-taken-over" | "workstream-busy" | "flow-unavailable" | "cleanup-pending" }
  > => {
    const before = capacity ? await items.routeSnapshot(itemId) : undefined;
    const selectedBefore = before?.item.projectId === projectId && before.item.flow?.takenOver ? await project(projectId) : undefined;
    const destination = before?.item.flow?.workstream;
    const prepared = selectedBefore && destination ? await prepareWaiters(selectedBefore,
      waitingCandidates(await items.all(), projectId, await items.engineRouteEntries(projectId), selectedBefore.flows)
        .filter((entry) => entry.workstreamId === destination), resolveTeam) : undefined;
    const result = await items.withFlowLock(async (save) => {
      const snapshot = await items.routeSnapshot(itemId);
      if (!snapshot || snapshot.item.projectId !== projectId) return { ok: false, reason: "gone" } as const;
      const { item, revision } = snapshot;
      const flow = item.flow;
      if (!flow?.takenOver) return { ok: false, reason: "not-taken-over" } as const;
      if (flow.seq !== seq) return { ok: false, reason: "stale" } as const;
      if (flow.takenOver.cleanup && !flow.takenOver.cleanup.finished) return { ok: false, reason: "cleanup-pending" } as const;
      if (!flow.workstream || !flow.block) return { ok: false, reason: "flow-unavailable" } as const;
      const selected = capacity
        ? selectedBefore?.reload ? await selectedBefore.reload() : selectedBefore
        : await project(projectId);
      if (!selected) return { ok: false, reason: "flow-unavailable" } as const;
      const at = clock();
      const loaded = selected.flows[flow.workstream];
      const block = loaded && "flow" in loaded && loaded.flow.blocks.find((entry) => entry.id === flow.block);
      const invalid = loaded && "flow" in loaded && loaded.problems?.some(({ blockId, code }) =>
        blockId === flow.block || (blockId === null && code === "NO_PATH_TO_END"));
      const event = { operationId: `owner-return:${itemId}:${seq}`, at, event: {
        kind: "you" as const, action: "returned-to-factory" as const, actor: "you", text: "Returned to factory",
        data: { workstream: flow.workstream, blockId: flow.block },
      } };
      if (!block || invalid) {
        await save(itemId, null, "open", at, { expectedRevision: revision, closeNote: "The selected flow or block is no longer available.", events: [event] });
        return { ok: true, lands: "inbox" } as const;
      }
      const related = await items.all();
      const caps = readCapacity(selected.settings, Object.keys(selected.flows), []).caps;
      if (workstreamBusy(flow.workstream, related, itemId, caps.get(flow.workstream), projectId)) return { ok: false, reason: "workstream-busy" } as const;
      const entries = await items.engineRouteEntries(projectId);
      const candidates = waitingCandidates(related, projectId, entries, selected.flows);
      const queued = candidates.filter(({ kind }) => kind === "start")
        .map(({ itemId, workstreamId, at }) => ({ itemId, workstream: workstreamId, at }));
      const denials = new Map<string, CapacityDenial>();
      if (capacity && prepared) for (const candidate of candidates) {
        if (compareAdmissions(candidate, { itemId, at }) >= 0) break;
        if (candidate.workstreamId !== flow.workstream) continue;
        const earlier = await checkWaiter(capacity, projectId, selected, related, candidate, prepared);
        if (!earlier || earlier.ok) return { ok: false, reason: "workstream-busy" } as const;
        if (earlier.limit === "settings") return { ok: false, reason: "flow-unavailable" } as const;
        denials.set(candidate.itemId, earlier);
      }
      const waiters = new Set(candidates.map(({ itemId }) => itemId));
      const outcome = step({ ...selected, itemId, projectId, at, items: related, queued, caps, denials, waiters }, flow, { type: "returned", at });
      if (outcome.state === flow) return { ok: false, reason: "workstream-busy" } as const;
      noteGateWait({ flows: selected.flows, settings: selected.settings, at }, item, outcome);
      await save(itemId, outcome.state, outcome.status, at, { expectedRevision: revision, ...outcome.visit,
        events: [...outcome.events.map(({ operationId, at, ...event }) => ({ operationId, at, event })), event] });
      return { ok: true, lands: "block" } as const;
    });
    if (result.ok) await items.replayFlowEvents((operationId, event, at) => writer.recordOnce(operationId, event, at))
      .catch((error) => log?.(`Return to factory audit pending: ${String(error)}`));
    return result;
  };
}
