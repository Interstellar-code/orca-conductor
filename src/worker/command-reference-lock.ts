import { realpath, stat } from "node:fs/promises";

const writes = new Map<string, Promise<unknown>>();
export type RecheckRoot = () => Promise<void>;

/** Outermost worker lock. Pass the recheck down to nested writers rather than queuing twice. */
export async function withCommandReferences<T>(root: string, work: (recheckRoot: RecheckRoot) => Promise<T>, expectedKey?: string): Promise<T> {
  const canonical = await realpath(root);
  const identity = await stat(canonical, { bigint: true });
  if (!identity.isDirectory()) throw new Error("Invalid project root.");
  const key = `${identity.dev}:${identity.ino}`;
  // Check before queueing: a replaced root must not re-acquire a lock already held by this batch.
  if (expectedKey !== undefined && key !== expectedKey) throw new Error("Project root changed during discovery.");
  const recheckRoot = async () => {
    const current = await stat(root, { bigint: true });
    if (current.dev !== identity.dev || current.ino !== identity.ino || await realpath(root) !== canonical) {
      throw new Error("Project root changed during the operation.");
    }
  };
  const run = async () => {
    await recheckRoot();
    return work(recheckRoot);
  };
  const previous = writes.get(key);
  const next = previous ? previous.then(run, run) : run();
  writes.set(key, next);
  try {
    return await next;
  } finally {
    if (writes.get(key) === next) writes.delete(key);
  }
}
