import type { Run } from "../shared/collab";
import { qualifiedBlockKey, resolveReworkLimit } from "../shared/item-flow";
import type { RunFactory } from "../shared/views";
import { currentVisit, itemLabel, type WorkItem } from "../shared/work-items";
import { qualifyFlowTarget, type Flow } from "../shared/workstream-flow";

interface RunFactoryDeps {
  item: (id: string) => Promise<WorkItem | null>;
  project: (id: string) => Promise<{ flows: ReadonlyMap<string, Flow>; reworkLimit: number } | null>;
}

export function waitsForChecks(run: Run, item: WorkItem | undefined): boolean {
  const flow = item?.flow;
  if (!item || run.status !== "closed" || run.itemId !== item.id || (run.projectId && run.projectId !== item.projectId)
    || flow?.awaiting?.kind !== "checks") return false;
  const visit = currentVisit(item);
  return visit?.runId === run.id && visit.workstream === flow.workstream && visit.stage === flow.block;
}

export async function describeRun(run: Run, deps: RunFactoryDeps): Promise<RunFactory | null> {
  if (!run.itemId) return null;
  const item = await deps.item(run.itemId);
  if (!item || (run.projectId && run.projectId !== item.projectId)) return null;
  const projectId = run.projectId ?? item.projectId;
  const workstreamId = run.workstream ?? null;
  const blockId = run.block ?? null;
  const project = projectId && workstreamId ? await deps.project(projectId) : null;
  const flow = workstreamId ? project?.flows.get(workstreamId) : undefined;
  const block = flow?.blocks.find(({ id }) => id === blockId);
  let linkMax: number | undefined;
  if (block?.kind === "team" && workstreamId) {
    const index = item.visits.findLastIndex((visit) => visit.runId === run.id && visit.workstream === workstreamId && visit.stage === block.id);
    const via = item.visits[index]?.via;
    const from = item.visits[index - 1];
    if (via && from) {
      const link = project?.flows.get(from.workstream)?.links.find(({ id, from: source }) => id === via && source === from.stage);
      if (link) {
        const target = qualifyFlowTarget(from.workstream, link.to);
        if (target.workstream === workstreamId && target.block === block.id) linkMax = link.max;
      }
    }
  }
  return {
    itemId: item.id,
    itemLabel: itemLabel(item),
    itemTitle: item.title,
    itemStatus: item.status,
    workstreamId,
    workstreamName: run.workstreamName ?? flow?.name ?? null,
    workstreamColor: flow?.color ?? null,
    blockId,
    blockTitle: run.blockTitle ?? block?.title ?? null,
    stageNumber: block?.kind === "team" ? block.stage ?? null : null,
    round: run.reworkRound ?? null,
    limit: block?.kind === "team" ? resolveReworkLimit(linkMax, block.reworkMax, project?.reworkLimit) : null,
    extra: workstreamId && blockId ? item.flow?.extraRounds[qualifiedBlockKey({ workstream: workstreamId, block: blockId })] ?? 0 : 0,
    waitingOn: waitsForChecks(run, item) ? "checks" : null,
  };
}
