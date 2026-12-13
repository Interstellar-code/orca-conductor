import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FactoryState } from "../src/worker/factory-state";
import { readGateSettings, startAllowed, startHold } from "../src/worker/gates-settings";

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
    expect(await startAllowed(state, projectId, now)).toBe(true);
    expect(await state.setPaused(projectId, true, now)).toMatchObject({ ok: true, changed: true });
    expect(await startHold(state, projectId, now)).toBe("paused");
    expect(await startAllowed(state, projectId, now)).toBe(false);
    expect(await startAllowed(state, "project-b", now)).toBe(true);
    const resumeId = (await state.prepareResumeId(projectId, "resume-1"))!;
    expect(await state.beginResume(projectId, resumeId, later)).toMatchObject({ ok: true, changed: true });
    const restarted = new FactoryState(root, namespace);
    expect(await startAllowed(restarted, projectId, later)).toBe(false);
    expect(await restarted.finishResume(projectId, resumeId, later)).toMatchObject({ ok: true, changed: true });
    expect(await startAllowed(restarted, projectId, later)).toBe(true);
  });

  it("fails closed with a typed error for corrupt state, instead of reporting an owner Pause", async () => {
    const path = join(root, "factory-state.json");
    await writeFile(path, "{broken");
    await expect(startAllowed(state, projectId, now)).rejects.toMatchObject({ code: "state_unreadable", path });
  });
});
