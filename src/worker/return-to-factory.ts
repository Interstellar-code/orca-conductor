import { step, workstreamBusy } from "../shared/engine";
import type { EngineProject } from "./engine";
import type { FactoryWriter } from "./factory-writer";
import type { WorkItems } from "./work-items";

/** Invoke only after the caller has verified owner authority. */
export function createReturnToFactory({ items, writer, clock, project, log }: {
  items: WorkItems;
  writer: Pick<FactoryWriter, "recordOnce">;
  clock: () => string;
  project: (projectId: string) => Promise<EngineProject | null>;
  log?: (message: string) => void;
}) {
  return async ({ itemId, seq, projectId }: { itemId: string; seq: number; projectId: string }): Promise<
    { ok: true; lands: "block" | "inbox" } | { ok: false; reason: "gone" | "stale" | "not-taken-over" | "workstream-busy" | "flow-unavailable" | "cleanup-pending" }
  > => {
    const result = await items.withFlowLock(async (save) => {
      const snapshot = await items.routeSnapshot(itemId);
      if (!snapshot || snapshot.item.projectId !== projectId) return { ok: false, reason: "gone" } as const;
      const { item, revision } = snapshot;
      const flow = item.flow;
      if (!flow?.takenOver) return { ok: false, reason: "not-taken-over" } as const;
      if (flow.seq !== seq) return { ok: false, reason: "stale" } as const;
      if (flow.takenOver.cleanup && !flow.takenOver.cleanup.finished) return { ok: false, reason: "cleanup-pending" } as const;
      if (!flow.workstream || !flow.block) return { ok: false, reason: "flow-unavailable" } as const;
      const selected = await project(projectId);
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
      const related = (await items.all()).filter((candidate) => candidate.projectId === projectId);
      if (workstreamBusy(flow.workstream, related, itemId)) return { ok: false, reason: "workstream-busy" } as const;
      const entries = await items.engineRouteEntries(projectId);
      const queued = entries.map((entry) => ({ itemId: entry.item.id, workstream: entry.target.workstream, at: entry.item.visits[entry.identity.ordinal]!.at }));
      const outcome = step({ ...selected, itemId, projectId, at, items: related, queued }, flow, { type: "returned", at });
      if (outcome.state === flow) return { ok: false, reason: "workstream-busy" } as const;
      await save(itemId, outcome.state, outcome.status, at, { expectedRevision: revision, ...outcome.visit,
        events: [...outcome.events.map(({ operationId, at, ...event }) => ({ operationId, at, event })), event] });
      return { ok: true, lands: "block" } as const;
    });
    if (result.ok) await items.replayFlowEvents((operationId, event, at) => writer.recordOnce(operationId, event, at))
      .catch((error) => log?.(`Return to factory audit pending: ${String(error)}`));
    return result;
  };
}
