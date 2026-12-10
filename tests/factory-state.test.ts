import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FactoryState } from "../src/worker/factory-state";
import { acquireWorkLock, WorkLockBusyError } from "../src/worker/work-lock";

const at = "2026-03-01T10:00:00Z";
const later = "2026-03-01T11:00:00Z";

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
    expect(await state.beginResume("project-a", "resume-1", later)).toMatchObject({ ok: true, changed: true });
    const restarted = new FactoryState(dir, namespace);
    expect(await restarted.isPaused("project-a")).toMatchObject({ paused: true, since: at, resume: { operationId: "resume-1", startedAt: later } });
    expect(await restarted.finishResume("project-a", "wrong", later)).toMatchObject({ ok: false, error: { code: "resume_mismatch" } });
    expect(await restarted.beginResume("project-a", "resume-1", later)).toMatchObject({ ok: true, changed: false });
    expect(await restarted.setPaused("project-a", false, later)).toMatchObject({ ok: false, error: { code: "resume_pending" } });
    expect(await restarted.finishResume("project-a", "resume-1", later)).toMatchObject({ ok: true, changed: true });
    expect(await new FactoryState(dir, namespace).finishResume("project-a", "resume-1", later)).toMatchObject({ ok: true, changed: false });
    expect(await restarted.isPaused("project-a")).toMatchObject({ paused: false, since: null, resume: null });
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
});
