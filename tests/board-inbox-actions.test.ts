import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import type { InboxWriteApi } from "../src/shared/inbox-actions";
import { createBoardInboxActions } from "../src/worker/board-inbox-actions";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const project = { projectId: "alpha" };
const target = { repository: "acme/app", label: "factory" };
const draft = { title: "Request", details: "", kind: "chore" as const, goesTo: null, openIssue: true };
const request = { id: "I00000001", title: "Request", kind: "chore" as const, goesTo: null, issue: null, createdAt: "2026-12-10T09:00:00Z" };
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "inbox-journal-")); dirs.push(dir);
  const settings = defaultFactorySettings();
  Object.assign(settings.intake.github, target, { enabled: true });
  const api = {
    factorySettings: vi.fn(async () => ({ ok: true as const, projectId: project.projectId, root: dir, path: dir,
      source: "file" as const, revision: "1", settings, paused: false, pausedSince: null, decisions: [] })),
    intakeStatus: vi.fn(async () => ({ manual: { enabled: true }, github: { enabled: true, readiness: "ready" as const, error: null }, paused: false,
      pausedReason: null, sweepMinutes: 5, lastSweepAt: null, nextSweepAt: null, sweepResult: null, sweepReason: null })),
    intakeAdd: vi.fn<InboxWriteApi["intakeAdd"]>().mockResolvedValue({ ok: true, request }),
    intakeAddOutcome: vi.fn<InboxWriteApi["intakeAddOutcome"]>().mockResolvedValue({ state: "committed", request }),
    intakeResume: vi.fn<InboxWriteApi["intakeResume"]>(),
    intakeSend: vi.fn<InboxWriteApi["intakeSend"]>(),
    intakeSendOutcome: vi.fn<InboxWriteApi["intakeSendOutcome"]>(),
    intakeSweep: vi.fn<InboxWriteApi["intakeSweep"]>(),
  } satisfies InboxWriteApi;
  return { dir, api };
}

it("retains a committed Add for recovery and forwards the pinned target", async () => {
  const { dir, api } = setup();
  const first = createBoardInboxActions(dir, api);
  expect(await first.add(project, draft, target)).toMatchObject({ state: "committed" });
  // Reload the module to model a worker restart and discard its singleton.
  vi.resetModules();
  const { createBoardInboxActions: recreate } = await import("../src/worker/board-inbox-actions");
  api.intakeAddOutcome.mockRejectedValue(new Error("worker unavailable"));
  const reopened = recreate(dir, api);
  expect(await reopened.checkAdd(project)).toMatchObject({ state: "committed", request });
  expect(api.intakeAdd.mock.calls[0][1]).toEqual(target);
});

it("serializes callers for a project and does not repeat an unresolved Add", async () => {
  const { dir, api } = setup();
  let release!: () => void;
  let announce!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { announce = resolve; });
  api.intakeAdd.mockImplementation(async () => { announce(); await gate; throw new Error("lost"); });
  api.intakeAddOutcome.mockResolvedValue({ state: "not-seen" });
  const first = createBoardInboxActions(dir, api);
  const second = createBoardInboxActions(dir, api);
  const pending = first.add(project, draft, target);
  await started;
  await expect(second.add(project, draft, target)).rejects.toThrow("already running");
  release();
  await pending;
  await expect(second.add(project, draft, target)).rejects.toThrow("existing Add");
  expect(api.intakeAdd).toHaveBeenCalledTimes(1);
});

it("rejects a stale acknowledgment after another batch is confirmed", async () => {
  const { dir, api } = setup();
  api.intakeSend.mockImplementation(async ({ numbers }) => ({
    labelled: numbers.length, results: numbers.map((number) => ({ number, result: "labelled" as const })),
  }));
  const actions = createBoardInboxActions(dir, api);
  const first = await actions.send(project, target, [1]);
  await actions.acknowledgeSend(project, first.batchId);
  const second = await actions.send(project, target, [2]);
  await expect(actions.acknowledgeSend(project, first.batchId)).rejects.toThrow();
  await expect(actions.acknowledgeSend(project)).rejects.toThrow();
  expect(await actions.acknowledgeSend(project, second.batchId)).toMatchObject({ confirmed: [{ number: 2 }] });
  expect(api.intakeSend.mock.calls[0][1]).toEqual(target);
});

it("hydrates Add and Send when recovery requests arrive concurrently", async () => {
  const { dir, api } = setup();
  api.intakeSend.mockResolvedValue({ labelled: 1, results: [{ number: 7, result: "labelled" }] });
  api.intakeSendOutcome.mockResolvedValue({ state: "committed", results: [{ number: 7, result: "labelled" }] });
  const actions = createBoardInboxActions(dir, api);
  await actions.add(project, draft, target);
  await actions.send(project, target, [7]);
  const [add, send] = await Promise.all([actions.checkAdd(project), actions.checkSend(project)]);
  expect(add).toMatchObject({ state: "committed" });
  expect(send).toMatchObject({ confirmed: [{ number: 7 }], unresolved: [] });
});

it("compares competing worker intents under work.lock before either can start a second Add", async () => {
  const { dir, api } = setup();
  const first = createBoardInboxActions(dir, api);
  vi.resetModules();
  const { createBoardInboxActions: recreate } = await import("../src/worker/board-inbox-actions");
  const second = recreate(dir, api);
  let arrived = 0;
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => { release = resolve; });
  const status = await api.intakeStatus();
  api.intakeStatus.mockImplementation(async () => {
    if (++arrived === 2) release();
    await barrier;
    return status;
  });
  const results = await Promise.allSettled([first.add(project, draft, target), second.add(project, draft, target)]);
  expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(api.intakeAdd).toHaveBeenCalledOnce();
});

it("refuses a redirected recovery journal before dispatch", async () => {
  const { dir, api } = setup();
  const other = setup();
  symlinkSync(other.dir, join(dir, "board-inbox-journal"), "dir");
  await expect(createBoardInboxActions(dir, api).add(project, draft, target)).rejects.toThrow("recovery storage");
  expect(api.intakeAdd).not.toHaveBeenCalled();
});
