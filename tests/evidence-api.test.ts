import { mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { addTasks, createRun } from "../src/shared/collab";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { step } from "../src/shared/engine";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { UITEST_DEFAULTS } from "../src/shared/uitest";
import { TeamSchema } from "../src/shared/team";
import type { OrcaWorker } from "../src/worker/adapter";
import * as worker from "../src/worker/api";
import { createApprovalQueue } from "../src/worker/approval-queue";
import { createEvidenceStore, createUiCheck } from "../src/worker/evidence";
import { createEvidenceApi } from "../src/worker/evidence-api";
import { EventLog } from "../src/worker/event-log";
import activate, { deactivate } from "../src/worker/main";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const runId = "RDEADBEEF", projectId = "project", at = "2026-01-01T12:00:00Z";
const run = { ...createRun({ id: runId, title: "QA", workspaceId: "ws", leadAgentId: "lead", mode: "team", now: at }), projectId };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const request = { runId, id: "E1" };
const image = { ...request, size: "thumb" } as const;

async function sandbox() {
  const root = await realpath(await mkdtemp(join(tmpdir(), "ev-api-")));
  onTestFinished(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); });
  const dir = join(root, "ns");
  const store = new Store(dir);
  await store.load();
  const evidence = createEvidenceStore({ root: dir, clock: () => new Date(at), log: vi.fn() });
  return { root, dir, store, evidence };
}

it("returns bounded raster data, distinguishes failures and refuses invalid or unknown identities before file reads", async () => {
  const { store, evidence, root } = await sandbox();
  await store.create(run);
  const file = join(root, "page.png");
  await writeFile(file, png);
  await evidence.add({ runId, projectId, taskId: "T1", role: "qa", check: 1, settings: UITEST_DEFAULTS, worktree: root },
    { action: "add", file, attempt: "own", label: "Page" });
  const read = vi.spyOn(evidence, "read").mockResolvedValue(png);
  const index = vi.spyOn(evidence, "index");
  const host = { open: vi.fn(), reveal: vi.fn() };
  const api = createEvidenceApi(store, async () => [], evidence, host).handlers;
  for (const runId of ["../file", "R00000000"]) {
    expect(await api.evidenceImage({ ...image, runId })).toEqual({ ok: false, reason: "missing" });
    expect((await api.evidenceOpen({ ...request, runId })).ok).toBe(false);
    expect((await api.evidenceReveal({ runId })).ok).toBe(false);
  }
  expect((await api.evidenceOpen({ runId, id: "../E1" })).ok).toBe(false);
  expect((await api.evidenceOpen({ ...request, path: "/tmp" } as typeof request)).ok).toBe(false);
  expect(index).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(host.open).not.toHaveBeenCalled();
  expect(host.reveal).not.toHaveBeenCalled();
  expect(await api.evidenceImage(image)).toEqual({ ok: true, bytes: png.length, mime: "image/png", dataUrl: `data:image/png;base64,${png.toString("base64")}` });
  read.mockResolvedValueOnce(Buffer.alloc(393216)).mockResolvedValueOnce(Buffer.from("<svg/>"))
    .mockRejectedValueOnce(Object.assign(new Error(), { code: "ENOENT" })).mockRejectedValueOnce(new Error("EACCES"));
  for (const reason of ["too-large", "read-failed", "missing", "read-failed"]) expect(await api.evidenceImage(image)).toEqual({ ok: false, reason });
});

it("requires separate proofs, an indexed regular file and a contained run directory", async () => {
  const { store, root, dir, evidence } = await sandbox();
  await store.create(run);
  const file = join(root, "image.png");
  await writeFile(file, png);
  await evidence.add({ runId, projectId, taskId: "T1", role: "qa", check: 1, settings: UITEST_DEFAULTS, worktree: root },
    { action: "add", file, attempt: "own", label: "Page" });
  const open = vi.fn(), reveal = vi.fn();
  const api = createEvidenceApi(store, async () => [], evidence, { open, reveal }).handlers;
  const openOnly = createEvidenceApi(store, async () => [], evidence, { open }).handlers;
  const revealOnly = createEvidenceApi(store, async () => [], evidence, { reveal }).handlers;
  expect(openOnly.evidenceCapabilities()).toEqual({ canOpen: true, canReveal: false });
  expect(revealOnly.evidenceCapabilities()).toEqual({ canOpen: false, canReveal: true });
  expect((await openOnly.evidenceReveal({ runId })).ok).toBe(false);
  expect((await revealOnly.evidenceOpen(request)).ok).toBe(false);
  expect((await api.evidenceOpen({ runId, id: "E2" })).ok).toBe(false);
  const base = join(dir, "evidence"), folder = join(base, runId), stored = join(folder, "E1.png");
  expect(await api.evidenceOpen(request)).toEqual({ ok: true });
  expect(await api.evidenceReveal({ runId })).toEqual({ ok: true });
  expect(open.mock.calls).toEqual([[stored]]);
  expect(reveal.mock.calls).toEqual([[folder]]);
  open.mockRejectedValueOnce(new Error(stored));
  reveal.mockRejectedValueOnce(new Error(folder));
  for (const result of [await api.evidenceOpen(request), await api.evidenceReveal({ runId })]) {
    expect(result).toMatchObject({ ok: false, error: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain(root);
  }
  open.mockClear(); reveal.mockClear();
  async function refused() {
    expect((await api.evidenceOpen(request)).ok).toBe(false);
    expect((await api.evidenceReveal({ runId })).ok).toBe(false);
    expect(open).not.toHaveBeenCalled(); expect(reveal).not.toHaveBeenCalled();
  }
  await rm(stored); await refused();
  await symlink(file, stored); await refused();
  await rm(stored); await writeFile(stored, png);
  const sibling = join(base, "R00000001");
  await rename(folder, sibling); await refused();
  await symlink(sibling, folder); await refused();
  await rm(folder); await rename(sibling, folder);
  await rename(base, join(root, "outside")); await symlink(join(root, "outside"), base); await refused();
});

it("dispatches every evidence method from the board and leaves unverified Mac operations disabled", async () => {
  const home = await mkdtemp(join(tmpdir(), "ev-"));
  vi.stubEnv("HOME", home); vi.stubEnv("USERPROFILE", home);
  onTestFinished(async () => { await deactivate(); vi.unstubAllEnvs(); vi.restoreAllMocks(); await rm(home, { recursive: true, force: true }); });
  const handlers = new Map<string, Parameters<OrcaWorker["panels"]["handle"]>[1]>();
  const register = () => ({ dispose() {} });
  const create = vi.spyOn(worker, "createApi");
  await activate({ api: { major: 1, minor: 9 }, host: { has: () => true, async call<T>(method: string) {
    return (method === "project.list" ? { projects: [] } : method === "workspace.list" ? { workspaces: [] } : method === "settings.get" ? { settings: {} } : null) as T;
  } }, commands: { register }, hooks: { on: register }, events: { on: register },
  panels: { handle(name, handler) { handlers.set(name, handler); return register(); }, post: vi.fn() },
  storage: { get: async () => null, set: async () => {} }, settings: { get: async () => null }, log: vi.fn() });
  const { store, evidence } = create.mock.calls[0][0];
  await store.create(run);
  const file = join(home, "page.png");
  await writeFile(file, png);
  const media = createEvidenceStore({ root: store.dir, clock: () => new Date(at), log: vi.fn() });
  await media.add({ runId, projectId, taskId: "T1", role: "qa", check: 1, settings: UITEST_DEFAULTS, worktree: home },
    { action: "add", file, attempt: "own", label: "Page" });
  const read = vi.spyOn(evidence!, "read");
  const board = { panel: { surface: "editor", contributionId: "factory-board" } } as never;
  const call = (name: string, input: object) => handlers.get(`api.${name}`)!(input, board);
  expect(await call("evidenceCapabilities", {})).toEqual({ canOpen: false, canReveal: false });
  const index = await media.index(runId);
  vi.spyOn(evidence!, "index").mockResolvedValueOnce({ ...index!, projectId: "another-project" });
  expect(await call("evidenceImage", image)).toEqual({ ok: false, reason: "read-failed" });
  const { projectId: _project, ...legacy } = run;
  const get = vi.spyOn(store, "get").mockReturnValue(legacy);
  expect(await call("evidenceImage", image)).toEqual({ ok: false, reason: "read-failed" });
  const lead = { terminalId: "lead", projectId, projectName: "Project", workspaceId: "ws", path: home,
    team: TeamSchema.parse({ version: 2, name: "Testing", mode: "team", lead: { agent: "omp" }, roles: [{ name: "qa", agent: "omp" }] }),
    source: { kind: "inline" as const }, mode: null, locked: "team" as const, roles: [], brief: null, agentSessionId: null, createdAt: at, endedAt: null };
  const host = { open: vi.fn(), reveal: vi.fn() };
  const enabled = createEvidenceApi(store, async () => [], evidence, host).handlers;
  async function denied() {
    expect((await enabled.evidenceOpen(request)).ok).toBe(false);
    expect((await enabled.evidenceReveal({ runId })).ok).toBe(false);
    expect(host.open).not.toHaveBeenCalled();
    expect(host.reveal).not.toHaveBeenCalled();
  }
  await denied();
  await store.setLead({ ...lead, projectId: "different" });
  expect(await call("evidenceImage", image)).toEqual({ ok: false, reason: "read-failed" });
  expect(await call("runEvidence", { runId })).toMatchObject({ checks: [], problem: expect.any(String) });
  await denied();
  await store.setLead(lead);
  get.mockReturnValue({ ...run, projectId: "different" });
  expect(await call("evidenceImage", image)).toEqual({ ok: false, reason: "read-failed" });
  await denied();
  expect(read).not.toHaveBeenCalled();
  get.mockReturnValue(legacy);
  expect(await call("evidenceImage", image)).toMatchObject({ ok: true });
  expect(await enabled.evidenceOpen(request)).toEqual({ ok: true });
  expect(await enabled.evidenceReveal({ runId })).toEqual({ ok: true });
  get.mockRestore();
  await store.setLead({ ...lead, projectId: "different" });
  expect(await call("evidenceImage", image)).toMatchObject({ ok: true, mime: expect.stringMatching("^image/(png|jpeg)$") });
  expect(await call("runEvidence", { runId })).toMatchObject({ checks: [{ taskId: "T1", total: 1 }], problem: null });
  expect(await call("evidenceOpen", request)).toMatchObject({ ok: false, error: expect.stringContaining("unavailable") });
  expect(await call("evidenceReveal", { runId })).toMatchObject({ ok: false, error: expect.stringContaining("unavailable") });
});

it.each([true, false])("keeps two check-1 cards distinct with their flow and role (linked: %s)", async linked => {
  const { root, dir, store, evidence } = await sandbox();
  const settings = defaultFactorySettings();
  const items = new WorkItems(dir, { stateRoot: root });
  const events = new EventLog(dir, { stateRoot: root });
  const flows = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }]));
  let itemId: string | undefined;
  if (linked) {
    const item = await items.create({ title: "Review", kind: "bug", source: "manual", projectId, projectPath: root }, at);
    itemId = item.id;
    const workstream = "development", block = "qa";
    const enter = step({ settings, flows, itemId, projectId, at }, null, { type: "enter", receiptId: "seed", workstream, block, at });
    await items.setFlowState(itemId, { ...enter.state!, pendingEffect: null, awaiting: { kind: "stage-run", code: "stage-run", runId, at, reason: "QA" } },
      "working", at, { expectedRevision: 0, openVisit: { workstream, stage: block, runId } });
  }
  const current = addTasks(run, [{ title: "First" }, { title: "Second" }], "lead", at).run;
  await store.create({ ...current, itemId, tasks: current.tasks.map(task => ({ ...task, state: "done", uiHighWater: 1,
    uiCheck: { state: "waiting", check: 1, since: at, evidenceCount: 0, role: "qa", effective: "send-to-owner", resolutionGeneration: 0, undoneResolution: null } })) });
  const ui = createUiCheck({ store, evidence, workItems: items, settings: async () => ({ settings, root }) } as unknown as Parameters<typeof createUiCheck>[0]);
  onTestFinished(() => ui.stop());
  const queue = createApprovalQueue({ store, items, events, project: async () => ({ root, settings, flows }), targets: async () => [], clock: () => at, uiCheckCards: ui.uiCheckCards });
  const { cards } = await queue.read({ scope: { projectId, allProjects: false, reason: null }, projects: [{ id: projectId, name: "Project", path: root }], projectsByPath: new Map(), leads: [] });
  expect(cards.map(card => card.id).sort()).toEqual([`ui-check:${runId}:T1:1`, `ui-check:${runId}:T2:1`]);
  for (const card of cards) expect(card.where).toEqual(linked ? { workstream: "development", stage: "qa", text: "development · qa" }
    : { workstream: null, stage: null, text: "One-off run · qa" });
});
