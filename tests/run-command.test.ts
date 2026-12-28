import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Run } from "../src/shared/collab";
import { CommandLaunchRejected, type OrcaAdapter } from "../src/worker/adapter";
import { CommandResults } from "../src/worker/command-results";
import { CommandRunner } from "../src/worker/commands";
import { runCommandRefusalText, runCommandStatusText } from "../src/shared/run-command";
import { FactoryState } from "../src/worker/factory-state";
import { createRunCommands } from "../src/worker/run-command";
import type { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { acquireWorkLock } from "../src/worker/work-lock";

let root: string;
let run: Run;
let adapter: OrcaAdapter;
let store: Store;
let items: WorkItems;
let results: CommandResults;
let runner: CommandRunner;
let recordOnce: ReturnType<typeof vi.fn>;
let host: { runInTerminal: ReturnType<typeof vi.fn<() => Promise<string>>>; readTerminal: ReturnType<typeof vi.fn>; terminalAlive: ReturnType<typeof vi.fn>; closeTerminal: ReturnType<typeof vi.fn> };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "run-command-menu-"));
  await mkdir(join(root, ".conductor"));
  await mkdir(join(root, "run-worktree"));
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [
    { id: "global", name: "Global", line: "true", scope: null, timeoutMinutes: 1 },
    { id: "scope", name: "Scoped", line: "true", scope: "development", timeoutMinutes: 1 },
    { id: "other", name: "Other", line: "true", scope: "support", timeoutMinutes: 1 },
  ] }));
  run = { id: "R00000001", status: "active", workspaceId: "repo::root", projectId: "repo", itemId: "W00000001", workstream: "development" } as Run;
  adapter = { orca: { host: { call: vi.fn(async () => ({ projects: [{ id: "repo", path: root, hostId: "local" }] })) } },
    listWorkspaces: vi.fn(async () => [{ id: "repo::root", kind: "worktree", projectId: "repo", hostId: "local", path: join(root, "run-worktree") }]) } as unknown as OrcaAdapter;
  store = { readReservedRun: vi.fn(async () => run), withActiveRun: vi.fn(async (_id, work) => work(run)) } as unknown as Store;
  items = new WorkItems(join(root, "state"), { stateRoot: root });
  vi.spyOn(items, "get").mockImplementation(async () => ({ projectId: "repo", visits: [{ workstream: "development", leftAt: null }] }) as Awaited<ReturnType<WorkItems["get"]>>);
  results = new CommandResults(join(root, "state"), Date.now, root, undefined, { bootstrap: async () => true });
  await results.initialize();
  host = { runInTerminal: vi.fn(async () => "terminal"), readTerminal: vi.fn(async () => []),
    terminalAlive: vi.fn(async () => true), closeTerminal: vi.fn(async () => {}) };
  runner = new CommandRunner(host as unknown as OrcaAdapter, Date.now);
  recordOnce = vi.fn(async () => ({}));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });
const discovery = { available: () => true, find: async () => null, launch: async (_identity: unknown, _path: string, _line: string, _title: string) => host.runInTerminal(),
  terminate: async () => {}, terminated: async () => false };
const commands = () => createRunCommands({ adapter, store, items, results });
const menu = () => commands().menu;

async function expectRefused(service: ReturnType<typeof createRunCommands>, reason: Parameters<typeof runCommandRefusalText>[0]) {
  const view = await service.status({ runId: run.id });
  if (!view.ok || !view.status) throw new Error("Missing worker status");
  expect(view.status).toMatchObject({ state: "refused", reason, reasonDetail: null });
  expect(runCommandStatusText(view.status)).toBe(runCommandRefusalText(reason));
}

async function expectHeld(service: ReturnType<typeof createRunCommands>) {
  const view = await service.status({ runId: run.id });
  if (!view.ok || !view.status) throw new Error("Missing worker status");
  expect(view.status).toMatchObject({ state: "held", reason: null, reasonDetail: null, terminalOpen: false });
  expect(runCommandStatusText(view.status)).toBe(runCommandRefusalText("held"));
  expect(await results.verifiedExecutions()).toMatchObject([{ phase: "dispatching", runAdmission: true }]);
}

it("allows a manually approved run while the factory is paused", async () => {
  const state = new FactoryState(root, join(root, "state"));
  await state.setPaused("repo", true, new Date().toISOString());
  expect(await state.isPaused("repo")).toMatchObject({ ok: true, paused: true });
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; } } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  expect(await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" })).toMatchObject({ ok: true });
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: true });
  expect(host.runInTerminal).toHaveBeenCalledOnce();
  expect(await state.isPaused("repo")).toMatchObject({ ok: true, paused: true });
});

it("uses exit-only verdict for a command configured with a result file", async () => {
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [
    { id: "global", name: "Global", line: "true", scope: null, timeoutMinutes: 1, resultFile: true },
  ] }));
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; } } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  expect(await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" })).toMatchObject({ ok: true });
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: true });
  const [row] = await results.verifiedExecutions();
  expect(row?.context.resultPolicy).toBe("exit-only");
  expect(row?.handle?.resultLocator).toBeUndefined();
  await writeFile(join(root, "run-worktree", "result.json"), JSON.stringify({ ok: false, summary: "contradictory failure" }));
  host.readTerminal.mockResolvedValue([`[conductor:cmd:${row!.handle!.token}] exit 0`]);
  await service.recover();
  expect(await service.status({ runId: run.id })).toMatchObject({ status: { state: "passed", exitCode: 0 } });
});

it("runs the same command in two distinct worktrees", async () => {
  const other = { ...run, id: "R00000002", workspaceId: "repo::other" };
  await mkdir(join(root, "other-worktree"));
  vi.mocked(adapter.listWorkspaces).mockResolvedValue([
    { id: run.workspaceId!, kind: "worktree", projectId: "repo", hostId: "local", path: join(root, "run-worktree") },
    { id: other.workspaceId!, kind: "worktree", projectId: "repo", hostId: "local", path: join(root, "other-worktree") },
  ] as never);
  vi.mocked(store.readReservedRun).mockImplementation(async id => id === run.id ? run : other);
  vi.mocked(store.withActiveRun).mockImplementation(async (id, work) => work(id === run.id ? run : other));
  const pending: Array<Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0]> = [];
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue: snapshot => { pending.push(snapshot); return true; } } });
  for (const [index, target] of [run, other].entries()) {
    const view = await service.menu({ runId: target.id });
    if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
    expect(await service.propose({ runId: target.id, commandId: "global", expectedRevision: view.menu.revision,
      operationId: `123e4567-e89b-42d3-a456-42661417400${index}` })).toMatchObject({ ok: true });
    expect(await pending[index]!.decide(true, () => true)).toMatchObject({ ok: true });
  }
  expect(host.runInTerminal).toHaveBeenCalledTimes(2);
  expect((await results.verifiedExecutions()).map(row => row.cwd).sort()).toEqual(await Promise.all([
    realpath(join(root, "other-worktree")), realpath(join(root, "run-worktree")),
  ]).then(paths => paths.sort()));
});

// Each busy assertion waits out the full shared save window while the lock stays held.
it("reports transient busy while the namespace lock is held and recovers after release", { timeout: 20_000 }, async () => {
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue: () => true } });
  const lock = await acquireWorkLock(join(root, "state"), { stateRoot: root });
  try {
    const error = { ok: false, error: { code: "busy", message: "Command state is busy. Try again." } };
    expect(await service.menu({ runId: run.id })).toEqual(error);
    expect(await service.status({ runId: run.id })).toEqual(error);
    expect(host.runInTerminal).not.toHaveBeenCalled();
  } finally { await lock.release(); }
  expect(await service.menu({ runId: run.id })).toMatchObject({ ok: true, menu: { state: "ready" } });
  expect(await service.status({ runId: run.id })).toEqual({ ok: true, status: null });
});

it("reports busy when a proposal or consumed approval races the namespace lock", { timeout: 20_000 }, async () => {
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; } } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  const request = { runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" };
  const proposeRun = results.proposeRun.bind(results);
  vi.spyOn(results, "proposeRun").mockImplementationOnce(async (...args) => {
    const lock = await acquireWorkLock(join(root, "state"), { stateRoot: root });
    try { return await proposeRun(...args); } finally { await lock.release(); }
  });
  expect(await service.propose(request)).toEqual({ ok: false, error: { code: "busy", message: "Command state is busy. Try again." } });
  expect(await service.propose(request)).toMatchObject({ ok: true });
  const approval = pending!;
  const lock = await acquireWorkLock(join(root, "state"), { stateRoot: root });
  try { expect(await approval.decide(true, () => true)).toEqual({ ok: false, code: "busy", error: "Command state is busy. Try again." }); }
  finally { await lock.release(); }
  expect(await approval.decide(true, () => true)).toMatchObject({ ok: false, code: "expired" });
  expect(host.runInTerminal).not.toHaveBeenCalled();
  await service.recover();
  expect(await service.propose({ ...request, operationId: "123e4567-e89b-42d3-a456-426614174001" })).toMatchObject({ ok: true });
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: true });
  expect(host.runInTerminal).toHaveBeenCalledOnce();
});

it("shows disabled-untrusted without claiming journal health when host proof is absent", async () => {
  await rm(join(root, "state", "command-results.json"));
  const service = createRunCommands({ adapter, store, items, results });
  expect(await service.menu({ runId: run.id })).toMatchObject({ ok: true, menu: { state: "disabled-untrusted" } });
  expect(await service.status({ runId: run.id })).toMatchObject({ ok: false, error: { code: "disabled-untrusted" } });
  expect(host.runInTerminal).not.toHaveBeenCalled();
});

it("does not offer approval without exact host discovery and termination proof", async () => {
  const enqueue = vi.fn(() => true);
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never,
    review: { trusted: () => true, generation: () => 1, enqueue } });
  const view = await service.menu({ runId: run.id });
  expect(view).toMatchObject({ ok: true, menu: { state: "disabled-untrusted" } });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  expect(await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" })).toMatchObject({ ok: false, error: { code: "disabled-untrusted" } });
  expect(enqueue).not.toHaveBeenCalled();
  expect(host.runInTerminal).not.toHaveBeenCalled();
});

it("refuses dispatch when recovery capability is revoked after approval preview", async () => {
  let available = true;
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const capability = { ...discovery, available: () => available };
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery: capability,
    review: { trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; } } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  const operationId = "123e4567-e89b-42d3-a456-426614174000";
  expect(await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision, operationId })).toMatchObject({ ok: true });
  available = false;
  expect(pending!.authorized()).toBe(false);
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: false });
  expect(host.runInTerminal).not.toHaveBeenCalled();
  expect(await results.verifiedRunStatus(run.id)).toMatchObject({ invocationId: operationId, state: "expired" });
});

it.each(["busy", "held"] as const)("refuses %s before enqueue from witnessed command state", async kind => {
  const enqueue = vi.fn(() => true);
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue } });
  const view = await service.menu({ runId: run.id });
  expect(view).toMatchObject({ ok: true, menu: { state: "ready" } });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  const context = { projectId: "repo", commandId: "global", invocationId: "automated", trigger: "block" as const,
    actor: "conductor" as const, resultPolicy: "exit-only" as const };
  await results.reserve(context);
  if (kind === "held") {
    await results.dispatch(context);
    await results.startFailed(context, false, true);
  }
  expect(await service.menu({ runId: run.id })).toMatchObject({ ok: true, menu: {
    state: kind === "held" ? "held" : "ready", busy: { commandId: "global", name: "Global" },
  } });
  expect(await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" })).toMatchObject({ ok: false, error: { code: kind } });
  expect(enqueue).not.toHaveBeenCalled();
  expect(host.runInTerminal).not.toHaveBeenCalled();
});

it("rechecks a competing command under the lease after approval is queued", async () => {
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; } } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  expect(await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" })).toMatchObject({ ok: true });
  await results.reserve({ projectId: "repo", commandId: "other", invocationId: "competing", trigger: "block",
    actor: "conductor", resultPolicy: "exit-only" });
  expect(await pending!.decide(true, () => true)).toEqual({ ok: false, code: "busy", error: "A command is already running in this worktree." });
  await expectRefused(service, "busy");
  expect(host.runInTerminal).not.toHaveBeenCalled();
});

it("refuses a same-command hold created after preview without a host call", async () => {
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; } } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" });
  const context = { projectId: "repo", commandId: "global", invocationId: "uncertain", trigger: "block" as const,
    actor: "conductor" as const, resultPolicy: "exit-only" as const };
  await results.reserve(context);
  await results.dispatch(context);
  await results.startFailed(context, false, true);
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: false, code: "held" });
  await expectRefused(service, "held");
  expect(host.runInTerminal).not.toHaveBeenCalled();
});

it("returns command-state-unavailable when journal reads fail with EACCES", async () => {
  vi.spyOn(results, "verifiedExecutions").mockRejectedValue(Object.assign(new Error("permission denied"), { code: "EACCES" }));
  const enqueue = vi.fn(() => true);
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue } });
  expect(await service.menu({ runId: run.id })).toMatchObject({ ok: true, menu: { state: "command-state-unavailable" } });
  expect(enqueue).not.toHaveBeenCalled();
  expect(host.runInTerminal).not.toHaveBeenCalled();
});

it("refuses unavailable journal at approval without a host call", async () => {
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; } } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" });
  const journal = join(root, "state", "command-results.json");
  await rename(journal, `${journal}.saved`);
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: false, code: "command-state-unavailable" });
  await rename(`${journal}.saved`, journal);
  await service.recover();
  await expectRefused(service, "command-state-unavailable");
  expect(host.runInTerminal).not.toHaveBeenCalled();
});

it("refuses a worktree that disappears during proposal without enqueueing", async () => {
  const enqueue = vi.fn(() => true);
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  const read = results.verifiedExecutions.bind(results);
  vi.spyOn(results, "verifiedExecutions").mockImplementationOnce(async lease => {
    const entries = await read(lease);
    await rename(join(root, "run-worktree"), join(root, "old-worktree"));
    return entries;
  });
  expect(await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" })).toMatchObject({ ok: false, error: { code: "stale" } });
  expect(enqueue).not.toHaveBeenCalled();
  expect(host.runInTerminal).not.toHaveBeenCalled();
});

it("refuses a worktree replaced after the durable dispatch fence and retains the hold", async () => {
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; } } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  expect(await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" })).toMatchObject({ ok: true });
  const dispatch = results.dispatch.bind(results);
  vi.spyOn(results, "dispatch").mockImplementationOnce(async (...args) => {
    await dispatch(...args);
    const cwd = join(root, "run-worktree");
    await rename(cwd, join(root, "old-worktree"));
    await mkdir(cwd);
  });
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: false, code: "stale" });
  expect(host.runInTerminal).not.toHaveBeenCalled();
  await expectHeld(service);
});

it("retains report source through the approved journal receipt", async () => {
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery, review: {
    trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; },
  } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" }, "report");
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: true });
  expect(await results.verifiedRunStatus(run.id)).toMatchObject({ from: "report", state: "running" });
  expect(await results.verifiedExecutions()).toMatchObject([{ context: { from: "report" } }]);
  expect(recordOnce).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ runId: run.id,
    data: expect.objectContaining({ from: "report", trigger: "manual" }) }), expect.any(String), expect.any(Object));
  const [execution] = await results.verifiedExecutions();
  await results.finish(execution!.context, { exitCode: null, timedOut: true, durationMs: 60_000 }, "timed-out");
  const reopened = new CommandResults(join(root, "state"), Date.now, root, undefined, { bootstrap: async () => false });
  const recovery = createRunCommands({ adapter, store, items, results: reopened, writer: { recordOnce } as never });
  recordOnce.mockRejectedValueOnce(new Error("end event unavailable"));
  await expect(recovery.recoverEvents()).rejects.toThrow("end event unavailable");
  await recovery.recoverEvents();
  await recovery.recoverEvents();
  const [start, failedEnd, retriedEnd] = recordOnce.mock.calls;
  expect(recordOnce).toHaveBeenCalledTimes(3);
  expect(retriedEnd!.slice(0, 3)).toEqual(failedEnd!.slice(0, 3));
  expect(retriedEnd![0]).not.toBe(start![0]);
  expect(retriedEnd![1]).toMatchObject({ action: "timed-out", runId: run.id, data: { from: "report", outcome: "timed-out" } });
  expect(await reopened.verifiedExecutions()).toMatchObject([{ ended: true, phase: "closing" }]);
  expect(await reopened.verifiedRunStatus(run.id)).toMatchObject({ state: "timed-out", resultEvent: true });
  expect(host.runInTerminal).toHaveBeenCalledOnce();
});

it("consumes an unchanged approval once and dispatches the frozen snapshot", async () => {
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery, review: {
    trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; },
  } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  expect(await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" })).toMatchObject({ ok: true });
  expect(await pending!.decide(true, () => true)).toEqual({ ok: true, invocationId: "123e4567-e89b-42d3-a456-426614174000" });
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: false });
  expect(host.runInTerminal).toHaveBeenCalledOnce();
});

it("refuses approval after recovery proof generation changes", async () => {
  let generation = 1;
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery, review: {
    trusted: () => true, generation: () => generation, enqueue: snapshot => { pending = snapshot; return true; },
  } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" });
  generation++;
  expect(pending!.authorized()).toBe(false);
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: false });
  expect(host.runInTerminal).not.toHaveBeenCalled();
});

it("retries a failed start event without dispatching the command again", async () => {
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  recordOnce.mockRejectedValueOnce(new Error("event unavailable"));
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery, review: {
    trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; },
  } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" }, "report");
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: false, code: "command-state-unavailable" });
  expect(await service.status({ runId: run.id })).toMatchObject({ ok: true, status: { state: "running" } });
  await service.recoverEvents();
  await service.recoverEvents();
  expect(host.runInTerminal).toHaveBeenCalledOnce();
  expect(recordOnce).toHaveBeenCalledTimes(2);
  expect(recordOnce).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ data: expect.objectContaining({ from: "report" }) }),
    expect.any(String), expect.any(Object));
  expect(await results.verifiedExecutions()).toMatchObject([{ started: true }]);
});

it("does not misreport an uncertain dispatch failure as a stale approval", async () => {
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery, review: {
    trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; },
  } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" });
  vi.spyOn(results, "acceptRun").mockRejectedValueOnce(new Error("receipt write failed"));
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: false, code: "command-state-unavailable" });
  await expectHeld(service);
  expect(host.runInTerminal).toHaveBeenCalledOnce();
});

it.each(["ended", "host"] as const)("persists a sanitized %s refusal at approval", async reason => {
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery, review: {
    trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; },
  } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  expect(await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" })).toMatchObject({ ok: true });
  if (reason === "ended") {
    run.status = "closed";
    expect(await pending!.decide(true, () => true)).toMatchObject({ ok: false, code: "ended" });
    await expectRefused(service, "ended");
    expect(host.runInTerminal).not.toHaveBeenCalled();
  } else {
    host.runInTerminal.mockRejectedValueOnce(new CommandLaunchRejected("raw host error with workspace and command"));
    const detail = "the host did not start the command terminal";
    expect(await pending!.decide(true, () => true)).toMatchObject({ ok: false, code: "host", error: runCommandRefusalText("host", detail) });
    const status = await service.status({ runId: run.id });
    if (!status.ok || !status.status) throw new Error("Missing worker status");
    expect(status.status).toMatchObject({ state: "refused", reason: "host", reasonDetail: detail });
    expect(runCommandStatusText(status.status)).toBe(runCommandRefusalText("host", detail));
    expect(await results.verifiedExecutions()).toMatchObject([{ phase: "dispatching", runAdmission: true }]);
  }
});

it("refuses when registry authority is revoked during asynchronous run revalidation", async () => {
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  let valid = true;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery, review: {
    trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; },
  } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" });
  vi.mocked(store.withActiveRun).mockImplementationOnce(async (_id, work) => { valid = false; return work(run); });
  expect(await pending!.decide(true, () => valid)).toMatchObject({ ok: false });
  expect(host.runInTerminal).not.toHaveBeenCalled();
});

it("refuses a changed command at approval before the injected dispatcher runs", async () => {
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery, review: {
    trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; },
  } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  const result = await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" });
  expect(result).toMatchObject({ ok: true });
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [] }));
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: false, code: "stale" });
  await expectRefused(service, "stale");
  expect(host.runInTerminal).not.toHaveBeenCalled();
});

it("reads the newest durable run status after reopening the journal", async () => {
  const saved = { runId: run.id, invocationId: "invocation", commandId: "global", name: "Global", from: "runs" as const,
    state: "running" as const, exitCode: null, durationMs: null, startedAt: "2026-01-01T00:00:00.000Z",
    terminalOpen: true, reason: null, reasonDetail: null, timeoutMinutes: 1, resultEvent: false };
  await results.saveRunStatus(saved);
  await results.saveRunStatus({ ...saved, state: "passed", exitCode: 0, durationMs: 42, resultEvent: true });
  results = new CommandResults(join(root, "state"), Date.now, root, undefined, { bootstrap: async () => true });
  expect(await commands().status({ runId: run.id })).toEqual({ ok: true, status: { ...saved, state: "passed", exitCode: 0, durationMs: 42, resultEvent: true } });
});

it("persists the refusal when the review queue declines the proposal", async () => {
  const enqueue = vi.fn(() => false);
  const service = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue } });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision");
  expect(await service.propose({ runId: run.id, commandId: "global", expectedRevision: view.menu.revision,
    operationId: "123e4567-e89b-42d3-a456-426614174000" })).toMatchObject({ ok: false, error: { code: "busy" } });
  await expectRefused(service, "busy");
});

it("returns durable empty status and refuses identifier-only proposals without authority", async () => {
  const service = commands();
  expect(await service.status({ runId: run.id })).toEqual({ ok: true, status: null });
  const view = await service.menu({ runId: run.id });
  if (!view.ok || !view.menu.revision) throw new Error("Missing menu revision.");
  const request = { runId: run.id, commandId: "global", expectedRevision: view.menu.revision, operationId: "123e4567-e89b-42d3-a456-426614174000" };
  expect(await service.propose(request)).toMatchObject({ ok: false, error: { code: "disabled-untrusted" } });
  expect(await service.propose({ ...request, commandId: "missing" })).toMatchObject({ ok: false, error: { code: "unknown-command" } });
  expect(await service.propose({ ...request, expectedRevision: "old" })).toMatchObject({ ok: false, error: { code: "stale" } });
  expect(await service.propose({ ...request, line: "echo unsafe" } as typeof request)).toMatchObject({ ok: false, error: { code: "invalid" } });
  await rm(join(root, "state", "command-results.json"));
  expect(await service.status({ runId: run.id })).toMatchObject({ ok: false, error: { code: "disabled-untrusted" } });
  expect(await service.propose(request)).toMatchObject({ ok: false, error: { code: "disabled-untrusted" } });
});

it("reads eligible commands freshly and remains disabled without host proof", async () => {
  const first = await menu()({ runId: run.id });
  expect(first).toMatchObject({ ok: true, menu: { state: "disabled-untrusted", commands: [{ id: "global" }, { id: "scope" }] } });
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [] }));
  expect(await menu()({ runId: run.id })).toMatchObject({ ok: true, menu: { commands: [] } });
});

it("uses the item's current visit rather than the run's stale scope", async () => {
  run.workstream = "support";
  expect(await menu()({ runId: run.id })).toMatchObject({ ok: true, menu: { commands: [{ id: "global" }, { id: "scope" }] } });
  run.itemId = null;
  expect(await menu()({ runId: run.id })).toMatchObject({ ok: true, menu: { commands: [{ id: "global" }] } });
});

it("distinguishes ended, missing worktree and unavailable journal", async () => {
  run.status = "closed";
  expect(await menu()({ runId: run.id })).toMatchObject({ ok: true, menu: { state: "ended" } });
  run.status = "active";
  vi.mocked(adapter.listWorkspaces).mockResolvedValueOnce([]);
  expect(await menu()({ runId: run.id })).toMatchObject({ ok: true, menu: { state: "no-worktree" } });
  await rm(join(root, "state", "command-results.json"));
  const trusted = createRunCommands({ adapter, store, items, results, runner, writer: { recordOnce } as never, discovery,
    review: { trusted: () => true, generation: () => 1, enqueue: () => true } });
  expect(await trusted.menu({ runId: run.id })).toMatchObject({ ok: true, menu: { state: "command-state-unavailable" } });
  expect(await trusted.status({ runId: run.id })).toMatchObject({ ok: false, error: { code: "command-state-unavailable" } });
  expect(await menu()({ runId: "../bad" })).toMatchObject({ ok: false, error: { code: "not_found" } });
});

it("requires exactly one matching local workspace in the run's project", async () => {
  const row = { id: run.workspaceId, kind: "worktree", projectId: "repo", hostId: "local", path: join(root, "run-worktree") };
  for (const rows of [[row, row], [{ ...row, kind: "folder" }], [{ ...row, path: root }], [{ ...row, hostId: "remote" }], [{ ...row, projectId: "other" }],
    [{ ...row, path: join(root, "missing") }], [{ ...row, path: "." }], []]) {
    vi.mocked(adapter.listWorkspaces).mockResolvedValueOnce(rows as never);
    expect(await menu()({ runId: run.id })).toMatchObject({ ok: true, menu: { state: "no-worktree" } });
  }
  expect(await menu()({ runId: run.id })).toMatchObject({ ok: true, menu: { state: "disabled-untrusted" } });
});

it("refuses a stopping run and does not silently drop a missing item's scope", async () => {
  run.stop = {} as NonNullable<Run["stop"]>;
  expect(await menu()({ runId: run.id })).toMatchObject({ ok: true, menu: { state: "ended" } });
  delete run.stop;
  vi.mocked(items.get).mockResolvedValueOnce(undefined);
  expect(await menu()({ runId: run.id })).toMatchObject({ ok: false, error: { code: "read_failed" } });
});
