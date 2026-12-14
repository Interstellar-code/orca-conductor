import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acquireProjectProtectionLock, projectKey } from "../src/worker/project-protection-lock";
import { WorkLockBusyError } from "../src/worker/work-lock";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("project protection lock", () => {
  it("serializes aliases of the same project while allowing a different project", async () => {
    const base = await mkdtemp(join(tmpdir(), "conductor-protection-"));
    roots.push(base);
    const state = join(base, "state");
    const project = join(base, "project");
    const other = join(base, "other");
    const alias = join(base, "alias");
    await Promise.all([mkdir(state, { mode: 0o700 }), mkdir(project), mkdir(other)]);
    await symlink(project, alias, "dir");
    expect(await projectKey(project)).toBe(await projectKey(alias));
    const first = await acquireProjectProtectionLock(state, project);
    try {
      await expect(acquireProjectProtectionLock(state, alias, { sleep: async () => {} })).rejects.toBeInstanceOf(WorkLockBusyError);
      const independent = await acquireProjectProtectionLock(state, other);
      await independent.release();
    } finally {
      await first.release();
    }
    const next = await acquireProjectProtectionLock(state, alias);
    await next.release();
  });

  it("rejects relative and missing project roots", async () => {
    await expect(projectKey("relative/path")).rejects.toThrow("absolute path");
    const base = await mkdtemp(join(tmpdir(), "conductor-protection-"));
    roots.push(base);
    await expect(projectKey(join(base, "missing"))).rejects.toThrow();
  });
});
