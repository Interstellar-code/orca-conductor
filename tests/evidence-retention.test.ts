import { mkdir, mkdtemp, readFile, realpath, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { addTasks, createRun, endRun } from "../src/shared/collab";
import { planEvidenceSweep, type EvidencePeriod } from "../src/shared/evidence";
import { PATCHABLE_PATHS, validateSettingsPatches } from "../src/shared/board-settings";
import { FactorySettingsSchema } from "../src/shared/factory-settings";
import type { SettingsReview } from "../src/shared/settings-review";
import { UITEST_DEFAULTS } from "../src/shared/uitest";
import type { OrcaWorker } from "../src/worker/adapter";
import { createEvidenceStore, createEvidenceSweeper } from "../src/worker/evidence";
import { EventLog } from "../src/worker/event-log";
import { readFactorySettings, updateFactorySettings } from "../src/worker/factory-settings";
import { FactoryWriter } from "../src/worker/factory-writer";
import { acquireProjectProtectionLock } from "../src/worker/project-protection-lock";
import { createRetention, protectEvidenceSave } from "../src/worker/retention";
import { registerSettingsReview, settingsReviewChanges } from "../src/worker/settings-review";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const runId = "RDEADBEEF", projectId = "project", other = "R00000001";
const old = "2026-01-01T00:00:00.000Z", now = "2026-07-07T00:00:00.000Z", later = "2026-07-08T00:00:00.000Z";
const live = (id: string) => ({ ...createRun({ id, title: "Test", workspaceId: "ws", leadAgentId: "lead", mode: "team", now: old }), projectId });
const ended = (id: string) => endRun(live(id), { now: old, endReason: "lead-closed" });

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "evidence-retention-")));
  onTestFinished(async () => { vi.restoreAllMocks(); await rm(root, { force: true, recursive: true }); });
  const dir = join(root, "ns"), file = join(root, "clip.webm");
  const folder = (id = runId) => join(dir, "evidence", id);
  const intent = () => readFile(join(dir, "evidence-deletions", `${runId}.json`), "utf8").then(JSON.parse);
  const log = vi.fn();
  const store = new Store(dir);
  await store.load();
  const workItems = new WorkItems(dir, { stateRoot: root });
  const events = new EventLog(dir, { stateRoot: root });
  const clock = () => now;
  const writer = new FactoryWriter(workItems, events, clock);
  const evidence = createEvidenceStore({ root: dir, clock: () => new Date(old), log });
  store.removeEvidence = evidence.removeRun;
  await writeFile(file, Buffer.from("1a45dfa39f4282847765626d", "hex"));
  const settings = { ...structuredClone(UITEST_DEFAULTS), evidence: { ...UITEST_DEFAULTS.evidence, recording: true } };
  async function seed(id = runId, taskId = "T1", check = 1, image = false) {
    const path = image ? join(root, "shot.png") : file;
    if (image) await writeFile(path, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
    await evidence.add({ runId: id, projectId, taskId, check, worktree: root, settings, role: "qa" },
      { action: "add", file: path, attempt: "own", label: image ? "Shot" : "Clip", ...image ? {} : { seconds: 2, failed: true } });
    await utimes(folder(id), new Date(old), new Date(old));
  }
  const project = vi.fn(async () => ({ ok: true as const, root, projectId }));
  const period = vi.fn(async (): Promise<EvidencePeriod | undefined> => "30");
  const sweep = (at = now) => createEvidenceSweeper({ store, evidence, stateRoot: root, project, period, eventLog: writer, clock: () => at, log });
  const history = async () => (await new EventLog(dir, { stateRoot: root }).list({ runId })).events;
  return { dir, root, folder, store, workItems, events, writer, project, period, evidence, seed, sweep, history, clock, log, intent };
}

it("excludes live, pending, young, keep and absent cases and uses end time for closed runs", () => {
  const at = Date.parse(now), young = at - 86400000;
  const plan = (run: ReturnType<typeof live> | undefined, age = Date.parse(old)) => planEvidenceSweep(run, age, "30", at);
  expect(plan(live(runId))).toBe(false);
  const run = ended(runId);
  const task = addTasks(live(runId), [{ title: "UI" }], "lead", old).run.tasks[0];
  run.tasks = [{ ...task, state: "done", uiCheck: { state: "waiting", check: 1, since: old, evidenceCount: 0, role: "qa", resolutionGeneration: 0, undoneResolution: null } }];
  expect(planEvidenceSweep(run, 0, "30", at)).toBe(false);
  for (const period of ["keep", undefined] as const) expect(planEvidenceSweep(undefined, 0, period, at)).toBe(false);
  expect(plan(undefined, young)).toBe(false);
  expect(plan(undefined)).toBe(true);
  expect(planEvidenceSweep(ended(runId), young, "90", at)).toBe(true);
});

it("estimates exactly the deleted bytes, including orphans without archived runs, but never follows a link or guesses a project", async () => {
  const f = await fixture();
  await f.seed(); await f.seed(other);
  await f.store.create(live(other));
  const outside = join(f.root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "keep"), "safe");
  await symlink(outside, f.folder("R00000002"));
  await mkdir(f.folder("R00000003"));
  await writeFile(join(f.folder("R00000003"), "index.json"), "{}");
  const estimate = await f.sweep().estimate({ projectId });
  expect(estimate).toMatchObject({ runs: 1, files: 2, bytes: expect.any(Number) });
  expect(await f.sweep().run(now)).toEqual(estimate);
  expect(await f.evidence.list(runId)).toEqual([]);
  expect(await f.evidence.list(other)).toHaveLength(1);
  expect(await readFile(join(outside, "keep"), "utf8")).toBe("safe");
  expect(await readFile(join(f.folder("R00000003"), "index.json"), "utf8")).toBe("{}");
  expect(f.project).toHaveBeenCalledWith({ projectId });
  expect(f.log).toHaveBeenCalled();
});

it.each(["keep", "90"] as const)("rechecks intact deletes after failed removal, leftover lock and policy change to %s", async policy => {
  const f = await fixture();
  await f.seed();
  await f.seed("RFFFFFFFF");
  const remove = f.evidence.removeRun;
  vi.spyOn(f.evidence, "removeRun").mockImplementation(async id => { if (id === runId) throw new Error("disk"); await remove(id); });
  expect(await f.sweep().run(now)).toMatchObject({ runs: 1 });
  expect(await f.history()).toEqual([]);
  const original = await f.intent();
  expect(original.event.data.period).toBe("30");
  f.period.mockResolvedValue(policy);
  const lock = await acquireProjectProtectionLock(f.root, f.root);
  try {
    await f.sweep(later).recover();
    expect(await f.intent()).toEqual(original);
    expect(f.log).toHaveBeenCalledWith(expect.stringContaining("blocked"));
    expect(await f.evidence.list(runId)).toHaveLength(1);
  } finally { await lock.release(); }
  vi.spyOn(f.evidence, "removeRun").mockImplementation(async id => {
    expect((await f.intent()).operationId).not.toBe(original.operationId);
    await remove(id);
  });
  await f.sweep(later).recover();
  expect(await f.evidence.list(runId)).toHaveLength(policy === "keep" ? 1 : 0);
  await expect(f.intent()).rejects.toMatchObject({ code: "ENOENT" });
  expect(await f.history()).toMatchObject(policy === "keep" ? [] : [{ at: later, data: { period: "90", count: 1 } }]);
});

it("publishes a confirmed deletion without the project lock, run, index or original policy, once after lost append acknowledgement", async () => {
  const f = await fixture();
  const item = await f.workItems.create({ kind: "bug", title: "Linked", projectId, source: "manual" }, old);
  await f.store.create({ ...ended(runId), itemId: item.id });
  await f.seed();
  await f.store.archiveRun(runId);
  const append = f.writer.recordOnce.bind(f.writer);
  vi.spyOn(f.writer, "recordOnce").mockRejectedValueOnce(new Error("interrupted"));
  await f.sweep().run(now);
  expect(await f.history()).toEqual([]);
  await f.store.removeArchived(runId);
  f.period.mockResolvedValue("keep");
  const lock = await acquireProjectProtectionLock(f.root, f.root);
  try {
    vi.spyOn(f.writer, "recordOnce").mockImplementationOnce(async (...args) => { await append(...args); throw new Error("lost ack"); });
    await f.sweep(later).recover();
    await f.sweep(later).recover();
    expect(await f.history()).toMatchObject([{ at: now, runId, projectId, itemId: item.id, actor: "conductor", action: "evidence-deleted",
      text: `Deleted 1 screenshots and recordings of ${runId}`, data: { count: 1, period: "30" } }]);
  } finally { await lock.release(); }
});

it("keeps independent terminal attempts through registered nightly deletion, archive and restart", async () => {
  const f = await fixture();
  await f.store.create(ended(runId));
  await f.store.archiveRun(runId);
  await f.seed(); await f.seed(runId, "T1", 1, true); await f.seed(runId, "T2", 1, true);
  for (const [taskId, check, screenshotCount, action] of [["T1", 1, 1, "ui-check-sent-back"], ["T2", 1, 1, "ui-check-passed"], ["T1", 2, 0, "ui-check-passed"]] as const) {
    const resolutionId = `${taskId}-${check}`;
    await f.writer.recordOnce(resolutionId, { actor: "user", kind: "you", action, text: "Review", projectId, runId,
      data: { taskId, check, screenshotCount, resolutionId, resolutionGeneration: 1 } }, old);
  }
  const before = await f.history();
  await updateFactorySettings(f.root, settings => ({ ...settings, archive: { ...settings.archive, evidence: "30" } }));
  const manager = createRetention({ store: f.store, workItems: f.workItems, eventLog: f.events, log: f.log, stateRoot: f.root, stateDir: f.dir,
    projects: { factoryRoot: f.project, readFactorySettings }, clock: f.clock });
  manager.registerSweeper(f.sweep());
  expect(await f.sweep().estimate({ projectId }, new Set([runId]))).toEqual({ runs: 0, files: 0, bytes: 0 });
  expect(await manager.preview({ projectId })).toMatchObject({ evidence: { runs: 1 } });
  await manager.runOnce(now);
  const restarted = new Store(f.dir);
  await restarted.load();
  expect((await restarted.readArchived(runId))?.id).toBe(runId);
  const history = await f.history();
  expect(history[0]).toMatchObject({ action: "evidence-deleted", data: { count: 3 } });
  expect(history.slice(1)).toEqual(before);
});

it("serializes the sidebar-confirmed keep save with physical removal", async () => {
  const f = await fixture();
  await f.seed();
  const before = await updateFactorySettings(f.root, settings => ({ ...settings, archive: { ...settings.archive, evidence: "30" } }));
  if (!before.ok) throw new Error(before.error.message);
  const read = async () => { const result = await readFactorySettings(f.root); if (!result.ok) throw new Error(result.error.message); return result; };
  f.period.mockImplementation(async () => (await read()).settings.archive.evidence);
  type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];
  const handlers = new Map<string, Handler>();
  const board = { id: "board", surface: "editor", contributionId: "factory-board" };
  const sidebar = { id: "sidebar", surface: "panel", contributionId: "dashboard" };
  const post = vi.fn<OrcaWorker["panels"]["post"]>();
  let saving = false;
  const review = registerSettingsReview({ handle(name, handler) { handlers.set(name, handler); return { dispose() {} }; }, post }, panel => panel === board,
    async command => ({ command, projectId, root: f.root, projectName: "Project", file: "factory.json",
      changes: settingsReviewChanges((await read()).settings, command, PATCHABLE_PATHS, FactorySettingsSchema) }), async () => true,
    async ({ command }, recheck) => {
      saving = true;
      return protectEvidenceSave(f.root, f.root, command.patches, () => updateFactorySettings(f.root, current => {
        const result = validateSettingsPatches(current, command.patches);
        return result.ok ? result.settings : "invalid_settings";
      }, { expectedRevision: command.revision, recheck }));
    });
  onTestFinished(review.stop);
  const call = (name: string, value: unknown, panel = sidebar) => handlers.get(`api.${name}`)!(value, { panel } as unknown as Parameters<Handler>[1]);
  const proposal = Promise.resolve(call("settingsReview", { projectId, revision: (await read()).revision,
    patches: [{ path: ["archive", "evidence"], value: "keep" }] }, board));
  await vi.waitFor(() => expect(post).toHaveBeenCalledWith("settings-review-changed", null));
  await call("settingsReview", {});
  const card = post.mock.calls.findLast(([name]) => name === "settings-review")![1] as SettingsReview;
  const remove = f.evidence.removeRun;
  let answer: unknown;
  vi.spyOn(f.evidence, "removeRun").mockImplementationOnce(async id => {
    answer = call("answerSettingsReview", { projectId, token: card.token, approve: true });
    await vi.waitFor(() => expect(saving).toBe(true), { interval: 1 });
    expect((await read()).settings.archive.evidence).toBe("30");
    await remove(id);
  });
  expect(await f.sweep().run(now)).toMatchObject({ runs: 1 });
  await answer;
  await expect(proposal).resolves.toMatchObject({ ok: true });
  expect((await read()).settings.archive.evidence).toBe("keep");
  await f.seed(other);
  expect(await f.sweep().run(later)).toMatchObject({ runs: 0 });
  expect(await f.evidence.list(other)).toHaveLength(1);
});
