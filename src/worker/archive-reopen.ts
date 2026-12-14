import { closingOf } from "../shared/archive-detail";
import { acquireProjectProtectionLock } from "./project-protection-lock";
import type { FactoryWriter } from "./factory-writer";
import type { Store } from "./store";
import type { ReopenResult, WorkItems } from "./work-items";

/** Internal worker operation. The caller must verify owner authority and resolve the trusted project root. */
export async function reopenArchivedItem(
  deps: { store: Store; items: WorkItems; stateRoot: string; writer: Pick<FactoryWriter, "recordOnce">; log?: (message: string) => void },
  input: { runId: string; itemId: string; projectId: string; projectRoot: string; expectedRevision: number; operationId: string; now: string },
) {
  const lock = await acquireProjectProtectionLock(deps.stateRoot, input.projectRoot);
  let result: ReopenResult;
  try {
    result = await deps.items.reopen(input.itemId, {
      ...input,
      archiveNote: async () => {
        const run = await deps.store.readArchived(input.runId);
        if (!run || run.itemId !== input.itemId || run.projectId !== input.projectId) return null;
        return closingOf(run).text;
      },
    });
  } finally {
    await lock.release();
  }
  if (result.ok) await deps.items.replayFlowEvents((id, event, at) => deps.writer.recordOnce(id, event, at))
    .catch((error) => (deps.log ?? console.warn)(`Reopen audit pending: ${String(error)}`));
  return result;
}
