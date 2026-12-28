import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FactoryState } from "../src/worker/factory-state";
import { EventLog } from "../src/worker/event-log";
import * as locks from "../src/worker/work-lock";
import { acquireWorkLock, SHARED_SAVE_WAIT_MS, WorkLockBusyError } from "../src/worker/work-lock";

const at = "2026-03-01T10:00:00Z";
const later = "2026-03-01T11:00:00Z";

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}

describe("project pause state", () => {
  let dir: string;
  let namespace: string;
  let path: string;
  let state: FactoryState;

  beforeEach(async () => {
    dir = await mkdtemp(join(await realpath(tmpdir()), "factory-state-"));
    namespace = join(dir, "namespace");
    path = join(dir, "factory-state.json");
    state = new FactoryState(dir, namespace);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  });

  it("pauses per project, does not stamp a repeated pause, and keeps the file private", async () => {
    expect(await state.isPaused("project-a")).toMatchObject({ paused: false, since: null, resume: null });
    await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await state.setPaused("project-a", true, at)).toMatchObject({ ok: true, changed: true });
    const bytes = await readFile(path, "utf8");
    expect(await state.setPaused("project-a", true, later)).toMatchObject({ ok: true, changed: false });
    expect(await readFile(path, "utf8")).toBe(bytes);
    expect(await new FactoryState(dir, namespace).isPaused("project-a")).toMatchObject({ paused: true, since: at, resume: null });
    expect(await state.isPaused("project-b")).toMatchObject({ paused: false, since: null });
    if (process.platform !== "win32") expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it("defaults legacy resume to null and fails closed on damaged state without overwriting it", async () => {
    await writeFile(path, JSON.stringify({ version: 1, projects: { "project-a": { paused: true, since: at, updatedAt: at } } }), { mode: 0o600 });
    expect(await state.isPaused("project-a")).toMatchObject({ paused: true, resume: null });
    await writeFile(path, "{damaged");
    expect(await state.isPaused("project-a")).toMatchObject({ ok: false, paused: true, error: { code: "state_unreadable" } });
    expect(await state.setPaused("project-a", false, later)).toMatchObject({ ok: false, error: { code: "state_unreadable" } });
    expect(await readFile(path, "utf8")).toBe("{damaged");
  });

  it("keeps starts blocked across a partial resume and only finishes the matching operation", async () => {
    await state.setPaused("project-a", true, at);
    const id = (await state.prepareResumeId("project-a", "resume-1"))!;
    expect(await state.beginResume("project-a", id, later)).toMatchObject({ ok: true, changed: true });
    const restarted = new FactoryState(dir, namespace);
    expect(await restarted.isPaused("project-a")).toMatchObject({ paused: true, since: at, resume: { operationId: id, startedAt: later } });
    expect(await restarted.finishResume("project-a", "wrong", later)).toMatchObject({ ok: false, error: { code: "resume_mismatch" } });
    expect(await restarted.beginResume("project-a", id, later)).toMatchObject({ ok: true, changed: false });
    expect(await restarted.setPaused("project-a", false, later)).toMatchObject({ ok: false, error: { code: "resume_pending" } });
    expect(await restarted.finishResume("project-a", id, later)).toMatchObject({ ok: true, changed: true });
    expect(await new FactoryState(dir, namespace).finishResume("project-a", id, later)).toMatchObject({ ok: true, changed: false });
    expect(await restarted.isPaused("project-a")).toMatchObject({ paused: false, since: null, resume: null });
  });

  it("persists resume origin across restart until the audit is recovered", async () => {
    await state.setPaused("project-a", true, at, "panel");
    const id = (await state.prepareResumeId("project-a", "resume-panel"))!;
    await state.beginResume("project-a", id, at, "panel");
    const restarted = new FactoryState(dir, namespace);
    await restarted.finishResume("project-a", id, later);
    await restarted.recoverAudit();
    const events = await new EventLog(namespace, { stateRoot: dir }).list();
    expect(events.events).toContainEqual(expect.objectContaining({ action: "resumed", data: expect.objectContaining({ source: "panel" }) }));
  });

  it("retains only recent resume replays and refuses an evicted replay when unpaused", async () => {
    await writeFile(path, JSON.stringify({ version: 1, projects: { "project-a": {
      paused: true, since: at, updatedAt: at, pauseGeneration: "old-generation", resume: { operationId: "new", startedAt: at },
      completedResumeIds: Array.from({ length: 200 }, (_, i) => `factory-resume:old-generation:old-${i}`),
    } } }), { mode: 0o600 });
    expect(await state.finishResume("project-a", "new", later)).toMatchObject({ ok: true, changed: true });
    const saved = await state.readFactoryState();
    if (!saved.ok) throw new Error("state unreadable");
    expect(saved.state.projects["project-a"]!.completedResumeIds).toHaveLength(200);
    expect(await state.beginResume("project-a", "factory-resume:old-generation:old-199", later)).toMatchObject({ ok: true, changed: false });
    expect(await state.beginResume("project-a", "factory-resume:old-generation:old-0", later)).toMatchObject({ ok: false, error: { code: "resume_mismatch" } });
    await state.setPaused("project-a", true, later);
    expect(await state.beginResume("project-a", "factory-resume:old-generation:old-0", later)).toMatchObject({ ok: false, error: { code: "resume_mismatch" } });
    expect(await state.isPaused("project-a")).toMatchObject({ paused: true, resume: null });
    const current = (await state.prepareResumeId("project-a", "new-operation"))!;
    expect(await state.beginResume("project-a", current, later)).toMatchObject({ ok: true, changed: true });
  });

  it.each(["namespace", "root"])("waits past the old retry limit for the %s lock", async (target) => {
    const lock = await acquireWorkLock(target === "root" ? dir : namespace, target === "root" ? {} : { stateRoot: dir });
    const acquire = locks.acquireWorkLock;
    let waits = 0;
    vi.spyOn(locks, "acquireWorkLock").mockImplementation((path, options) => acquire(path, {
      ...options,
      sleep: async () => { if (++waits === 5) await lock.release(); },
    }));
    try {
      const shared = new FactoryState(dir, namespace, undefined, SHARED_SAVE_WAIT_MS);
      expect(await shared.setPaused("project-a", true, at)).toMatchObject({ ok: true, changed: true });
      expect(waits).toBe(5);
      expect(await shared.isPaused("project-a")).toMatchObject({ paused: true });
    } finally {
      if (waits < 5) await lock.release();
    }
  });

  it("shares the work admission lock rather than changing pause during a held reservation", async () => {
    const lock = await acquireWorkLock(namespace, { stateRoot: dir });
    try {
      await expect(state.setPaused("project-a", true, at)).rejects.toBeInstanceOf(WorkLockBusyError);
      await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await lock.release();
    }
    expect(await state.setPaused("project-a", true, at)).toMatchObject({ ok: true, changed: true });
  });

  it("preserves both pauses when checkout namespaces update the same state file", async () => {
    await state.setPaused("unrelated", true, at);
    const rival = new FactoryState(dir, join(dir, "rival"));
    const loadedFirst = barrier();
    const releaseFirst = barrier();
    const secondProgress = barrier();
    const readFirst = state.readFactoryState.bind(state);
    vi.spyOn(state, "readFactoryState").mockImplementationOnce(async () => {
      const snapshot = await readFirst();
      loadedFirst.release();
      await releaseFirst.wait;
      return snapshot;
    });
    const first = state.setPaused("project-a", true, at);
    await Promise.race([loadedFirst.wait, first]);

    // Let the first write finish once the rival has either taken a stale snapshot
    // (without root serialization) or requested the root lock.
    const readRival = rival.readFactoryState.bind(rival);
    vi.spyOn(rival, "readFactoryState").mockImplementationOnce(async () => {
      const snapshot = await readRival();
      secondProgress.release();
      await first;
      return snapshot;
    });
    const acquire = locks.acquireWorkLock;
    vi.spyOn(locks, "acquireWorkLock").mockImplementation((target, options) => {
      if (target === dir) secondProgress.release();
      return acquire(target, options);
    });
    const second = rival.setPaused("project-b", true, later);
    try {
      await Promise.race([secondProgress.wait, second]);
    } finally {
      releaseFirst.release();
    }
    expect(await Promise.all([first, second])).toEqual([
      expect.objectContaining({ ok: true, changed: true }),
      expect.objectContaining({ ok: true, changed: true }),
    ]);
    expect(await rival.readFactoryState()).toMatchObject({ ok: true, state: { projects: {
      "project-a": { paused: true, since: at },
      "project-b": { paused: true, since: later },
      unrelated: { paused: true, since: at },
    } } });
  });


  it("reports root-state lock contention and releases the namespace admission lock", async () => {
    const lock = await acquireWorkLock(dir);
    try {
      await expect(state.setPaused("project-a", true, at)).rejects.toMatchObject({
        name: WorkLockBusyError.name,
        path: join(dir, "work.lock"),
      });
      await expect(stat(path)).rejects.toMatchObject({ code: "ENOENT" });
      const namespaceLock = await acquireWorkLock(namespace, { stateRoot: dir });
      await namespaceLock.release();
    } finally {
      await lock.release();
    }
  });
});
