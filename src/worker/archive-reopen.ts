import { closingOf } from "../shared/archive-detail";
import { acquireProjectProtectionLock } from "./project-protection-lock";
import type { FactoryWriter } from "./factory-writer";
import type { Store } from "./store";
import type { ReopenResult, WorkItems } from "./work-items";
import { WorkLockBusyError, type WorkLock, type WorkLockOptions } from "./work-lock";

/**
 * Internal worker operation. The caller must verify owner authority and resolve the trusted project root.
 * Lock order: the project protection lock, then (inside WorkItems.reopen) the factory work.lock; never the reverse.
 */
export async function reopenArchivedItem(
  deps: {
    store: Store; items: WorkItems; stateRoot: string; writer: Pick<FactoryWriter, "recordOnce">; log?: (message: string) => void;
    /** Retry options for the project protection lock; tests inject a sleep to sequence contention. */
    lockOptions?: Omit<WorkLockOptions, "stateRoot">;
  },
  input: { runId: string; itemId: string; projectId: string; projectRoot: string; expectedRevision: number; operationId: string; now: string },
): Promise<ReopenResult> {
  let lock: WorkLock;
  try {
    lock = await acquireProjectProtectionLock(deps.stateRoot, input.projectRoot, deps.lockOptions);
  } catch (error) {
    if (error instanceof WorkLockBusyError) return { ok: false, reason: "busy" };
    throw error;
  }
  let result: ReopenResult;
  try {
    result = await deps.items.reopen(input.itemId, {
      ...input,
      archiveNote: async () => {
        // A closed run may still be in runs/ (the newest closed runs, or one whose item is open), not only in the archive.
        const run = deps.store.get(input.runId) ?? await deps.store.readArchived(input.runId);
        if (!run || run.status !== "closed" || run.itemId !== input.itemId || run.projectId !== input.projectId) return null;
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
