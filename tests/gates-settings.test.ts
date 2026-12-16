import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FactoryState } from "../src/worker/factory-state";
import { readGateSettings } from "../src/worker/gates-settings";
import { readFactorySettings } from "../src/worker/factory-settings";
import { createQuietHoursReader, quietNow, startAllowed, startHold } from "../src/worker/start-hold";

const now = "2026-12-10T00:00:00.000Z";
const later = "2026-12-10T01:00:00.000Z";
const projectId = "project-a";
let root: string;
let namespace: string;
let checkout: string;
let state: FactoryState;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-gates-"));
  namespace = join(root, "worker");
  checkout = join(root, "project");
  await Promise.all([mkdir(namespace), mkdir(checkout)]);
  state = new FactoryState(root, namespace);
});

afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function settingsFile(path: string, gates: object) {
  await mkdir(join(path, ".conductor"), { recursive: true });
  await writeFile(join(path, ".conductor", "factory.json"), JSON.stringify({ version: 1, gates }));
}

describe("effective gate settings", () => {
  it("loads defaults and uses the root checkout, not the current stage worktree", async () => {
    const stage = join(root, "stage");
    const project = { projectPath: checkout, workspacePath: stage };
    await settingsFile(stage, { planApproval: true, reworkLimit: 5 });
    expect(await readGateSettings(project)).toEqual({ ok: true, settings: {
      planApproval: true, reworkLimit: 2, escalateAfterHours: 4, runReleaseStage: false,
    } });
    await settingsFile(checkout, { planApproval: false, reworkLimit: 3, escalateAfterHours: 1, runReleaseStage: true });
    expect(await readGateSettings(project)).toEqual({ ok: true, settings: {
      planApproval: false, reworkLimit: 3, escalateAfterHours: 1, runReleaseStage: true,
    } });
  });

  it.each([{ reworkLimit: 6 }, { escalateAfterHours: 169 }, { escalateAfterHours: 1.5 }])(
    "preserves the typed settings failure for %j instead of using defaults", async (invalid) => {
      await settingsFile(checkout, invalid);
      expect(await readGateSettings({ projectPath: checkout })).toMatchObject({ ok: false, error: {
        code: "invalid_settings", path: join(checkout, ".conductor", "factory.json"),
      } });
    },
  );
});

describe("factory start fence", () => {
  it("blocks real Pause and a pending Resume across restart, then releases this project only after clearance", async () => {
    expect(await startAllowed({ state }, projectId, new Date(now))).toBe(true);
    expect(await state.setPaused(projectId, true, now)).toMatchObject({ ok: true, changed: true });
    expect(await startHold({ state }, projectId, new Date(now))).toEqual({ held: true, reason: "paused", until: null });
    expect(await startAllowed({ state }, projectId, new Date(now))).toBe(false);
    expect(await startAllowed({ state }, "project-b", new Date(now))).toBe(true);
    const resumeId = (await state.prepareResumeId(projectId, "resume-1"))!;
    expect(await state.beginResume(projectId, resumeId, later)).toMatchObject({ ok: true, changed: true });
    const restarted = new FactoryState(root, namespace);
    expect(await startAllowed({ state: restarted }, projectId, new Date(later))).toBe(false);
    expect(await restarted.finishResume(projectId, resumeId, later)).toMatchObject({ ok: true, changed: true });
    expect(await startAllowed({ state: restarted }, projectId, new Date(later))).toBe(true);
  });

  it("fails closed with a typed error for corrupt state, instead of reporting an owner Pause", async () => {
    const path = join(root, "factory-state.json");
    await writeFile(path, "{broken");
    await expect(startAllowed({ state }, projectId, new Date(now))).rejects.toMatchObject({ code: "state_unreadable", path });
  });

  it("prioritizes pause but reports quiet independently and exempts only limit restarts", async () => {
    const at = new Date(2026, 11, 10, 23, 0);
    const until = new Date(2026, 11, 11, 7, 0).toISOString();
    const deps = { state, quietHours: { enabled: true, from: "22:00", to: "07:00" } };
    expect(await startHold(deps, projectId, at)).toEqual({ held: true, reason: "quiet-hours", until });
    expect(await startAllowed(deps, projectId, at, { cause: "limit" })).toBe(true);
    await state.setPaused(projectId, true, at.toISOString());
    expect(await startHold(deps, projectId, at, { cause: "limit" })).toEqual({ held: true, reason: "paused", until: null });
    expect(await quietNow(deps, projectId, at)).toEqual({ active: true, until });
    expect(await quietNow(deps, projectId, new Date(2026, 11, 11, 12))).toEqual({ active: false, until: null });
  });

  it("defaults damaged settings to quiet off and notes once per project until a successful read", async () => {
    const notes: string[] = [];
    const read = createQuietHoursReader({ readSettings: readFactorySettings, note: (id) => notes.push(id) });
    await mkdir(join(checkout, ".conductor"), { recursive: true });
    const path = join(checkout, ".conductor", "factory.json");
    await writeFile(path, "{broken");
    expect((await read(projectId, checkout)).enabled).toBe(false);
    await read(projectId, checkout);
    await read("project-b", checkout);
    expect(notes).toEqual([projectId, "project-b"]);
    await writeFile(path, JSON.stringify({ version: 1 }));
    await read(projectId, checkout);
    await writeFile(path, "{broken");
    await read(projectId, checkout);
    expect(notes).toEqual([projectId, "project-b", projectId]);
  });
});
