import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { afterEach, expect, it } from "vitest";
import { createRun, endRun } from "../src/shared/collab";
import { RECORDING_AVAILABLE } from "../src/shared/uitest";
import { createRetention } from "../src/worker/retention";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { EventLog } from "../src/worker/event-log";
import { readFactorySettings } from "../src/worker/factory-settings";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

it("preview agrees with removal and damaged item records stop deletion", async () => {
  const root = mkdtempSync(join(tmpdir(), "retention-")); roots.push(root);
  const project = join(root, "project"); const dir = join(root, "state");
  mkdirSync(project); mkdirSync(dir);
  mkdirSync(join(project, ".conductor"));
  writeFileSync(join(project, ".conductor", "factory.json"), JSON.stringify({ version: 1, archive: { keepDays: 90, keepAtLeast: 50 } }));
  const store = new Store(dir); await store.load();
  for (let i = 0; i < 51; i++) {
    const id = `R${i.toString(16).padStart(8, "0").toUpperCase()}`;
    await store.create(endRun(createRun({ id, leadAgentId: "lead", workspaceId: "w", mode: "team", title: id, now: "2025-01-01T00:00:00.000Z" }), { endReason: "lead-closed", now: new Date(Date.parse("2025-01-01T00:00:00Z") + i * 1000).toISOString() }));
    await store.archiveRun(id);
  }
  // Rows need a project path, normally supplied by the lead when archived.
  const index = JSON.parse(await readFile(join(dir, "archive", "index.json"), "utf8"));
  for (const row of index.rows) row.projectPath = project;
  writeFileSync(join(dir, "archive", "index.json"), JSON.stringify(index));
  const reopened = new Store(dir); await reopened.load();
  const service = createRetention({ store: reopened, workItems: new WorkItems(dir, { stateRoot: root }), eventLog: new EventLog(dir, { stateRoot: root }), stateDir: dir, stateRoot: root, clock: () => "2026-01-01T04:00:00.000Z", log: () => {}, projects: { factoryRoot: async () => ({ ok: true, root: project, projectId: "p" }), readFactorySettings } });
  const preview = await service.preview({ projectId: "p" });
  expect(preview).toMatchObject({ wouldRemove: 1, recordingAvailable: RECORDING_AVAILABLE, evidencePeriod: "keep" });
  const estimates: string[][] = [];
  service.registerSweeper({ name: "evidence", async estimate(_selector, removing) {
    estimates.push([...(removing ?? [])]);
    if (estimates.length > 1) throw new Error("Index unreadable");
    return { runs: 4, files: 9, bytes: 42 };
  }, async run() { return { runs: 0, files: 0, bytes: 0 }; } });
  expect(await service.preview({ projectId: "p" })).toMatchObject({ evidence: null, evidenceError: null });
  const policy = (evidence: string) => writeFileSync(join(project, ".conductor", "factory.json"), JSON.stringify({
    version: 1, archive: { keepDays: 30, keepAtLeast: 50, evidence },
  }));
  policy("keep");
  expect(await service.preview({ projectId: "p" })).toMatchObject({ evidencePeriod: "keep", evidence: null, evidenceError: null });
  expect(estimates).toEqual([]);
  policy("90");
  expect(await service.preview({ projectId: "p" })).toMatchObject({ wouldRemove: 1, runsRemovedFirst: 30, evidence: { runs: 4, bytes: 42 },
    recordingAvailable: RECORDING_AVAILABLE, evidencePeriod: "90" });
  expect(estimates).toEqual([["R00000000"]]);
  policy("30");
  expect(await service.preview({ projectId: "p" })).toMatchObject({ wouldRemove: 1, evidence: null, evidenceError: "Index unreadable",
    recordingAvailable: RECORDING_AVAILABLE, evidencePeriod: "30", runsRemovedFirst: null });
  mkdirSync(join(dir, "items")); writeFileSync(join(dir, "items", "bad.json"), "{");
  await service.runOnce("2026-01-01T04:00:00.000Z");
  expect(reopened.archivedRuns()).toHaveLength(51);
  rmSync(join(dir, "items", "bad.json"));
  writeFileSync(join(project, ".conductor", "factory.json"), JSON.stringify({ version: 1 }));
  await service.runOnce("2026-01-02T04:00:00.000Z");
  expect(reopened.archivedRuns()).toHaveLength(51);
  writeFileSync(join(project, ".conductor", "factory.json"), JSON.stringify({ version: 1, archive: { keepDays: 90, keepAtLeast: 50 } }));
  const damagedPath = join(dir, "archive", "R00000001.json");
  const original = await readFile(damagedPath, "utf8");
  writeFileSync(damagedPath, "{");
  await service.runOnce("2026-01-03T04:00:00.000Z");
  expect(reopened.archivedRuns()).toHaveLength(51);
  writeFileSync(damagedPath, original);
  await service.runOnce("2026-01-04T04:00:00.000Z");
  expect(reopened.archivedRuns()).toHaveLength(50);
  expect(reopened.archivedRuns().some((row) => row.id === "R00000000")).toBe(false);
  expect((await service.preview({ projectId: "p" })).wouldRemove).toBe(0);
});

it("writes no state after a stop, so nothing outlives the worker", async () => {
  const root = mkdtempSync(join(tmpdir(), "retention-")); roots.push(root);
  const dir = join(root, "state"); mkdirSync(dir);
  const store = new Store(dir); await store.load();
  const service = createRetention({ store, workItems: new WorkItems(dir, { stateRoot: root }), eventLog: new EventLog(dir, { stateRoot: root }), stateDir: dir, stateRoot: root, clock: () => "2026-01-01T04:00:00.000Z", log: () => {}, projects: { factoryRoot: async () => ({ ok: true, root, projectId: "p" }), readFactorySettings } });
  const running = service.runOnce("2026-01-01T04:00:00.000Z");
  service.stop();
  await running;
  expect(readdirSync(dir).filter((name) => name.startsWith("retention-state"))).toEqual([]);
  // The same run without a stop does write it, so the check above is not empty.
  const second = createRetention({ store, workItems: new WorkItems(dir, { stateRoot: root }), eventLog: new EventLog(dir, { stateRoot: root }), stateDir: dir, stateRoot: root, clock: () => "2026-01-01T04:00:00.000Z", log: () => {}, projects: { factoryRoot: async () => ({ ok: true, root, projectId: "p" }), readFactorySettings } });
  await second.runOnce("2026-01-01T04:00:00.000Z");
  expect(readdirSync(dir).filter((name) => name.startsWith("retention-state"))).toEqual(["retention-state.json"]);
});
