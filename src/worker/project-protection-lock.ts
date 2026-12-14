import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { acquireWorkLock, type WorkLock, type WorkLockOptions } from "./work-lock";

/** Resolve a trusted factoryRoot checkout before deriving a shared protection namespace. */
export async function projectKey(root: string): Promise<string> {
  if (!isAbsolute(root)) throw new Error("Project root must be an absolute path.");
  const canonical = await realpath(root);
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * The per-project protection lock. Lock order: take this first, then the factory work.lock (an item lock) or the
 * archive deletion serializer; never take it while holding one of those, or two workers can deadlock.
 */
export async function acquireProjectProtectionLock(
  stateRoot: string,
  root: string,
  options: Omit<WorkLockOptions, "stateRoot"> = {},
): Promise<WorkLock> {
  const key = await projectKey(root);
  return acquireWorkLock(join(stateRoot, `project-protection-${key}`), { ...options, stateRoot });
}
