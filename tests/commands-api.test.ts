import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCHABLE_PATHS, validateSettingsPatches } from "../src/shared/board-settings";
import { wrapLine } from "../src/shared/command-block";
import { FactorySettingsSchema, type FactoryCommand } from "../src/shared/factory-settings";
import { CLIENT_HELP } from "../src/shared/client-help";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import type { CommandRunPreview } from "../src/shared/board-views";
import type { CommandProposal, SettingsReview } from "../src/shared/settings-review";
import { serializeTeam, type Team } from "../src/shared/team";
import { CommandLaunchRejected, OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { createOwnerRegistry } from "../src/worker/approval-grants";
import { ApprovalService } from "../src/worker/approvals";
import { handleClient, handleOwnerAction, type ClientDeps } from "../src/worker/client";
import { ManualCommands } from "../src/worker/command-manual";
import { createCommandResultFiles } from "../src/worker/command-result-file";
import { CommandResults } from "../src/worker/command-results";
import { commandReader, commandReviews, commandStorage, registerCommandRuns } from "../src/worker/commands-api";
import { CommandRunner } from "../src/worker/commands";
import { createRunCommands } from "../src/worker/run-command";
import type { Run } from "../src/shared/collab";
import { EventLog } from "../src/worker/event-log";
import { factoryRoot } from "../src/worker/factory-root";
import * as config from "../src/worker/factory-settings";
import { FactoryWriter } from "../src/worker/factory-writer";
import { registerSettingsReview, settingsReviewChanges } from "../src/worker/settings-review";
import { StageRunner } from "../src/worker/stage-runner";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { acquireWorkLock } from "../src/worker/work-lock";

const at = "2026-03-01T10:00:00.000Z";
const line = "  printf '%s\\n' \"it's ready\"\n\n  printf 'done\\n'  ";
const unit = { id: "unit", name: "Unit", line, scope: null, timeoutMinutes: 10 };
const build = { id: "build", kind: "team", title: "Build", team: "preset:shared", x: 1, y: 0, skills: [], exit: { by: "lead" } };
const shared = { ...PRESET_TEAMS[0]!.team, name: "Shared" };
const conditional: Team = { ...shared, roles: shared.roles.map((role, i) => i ? role : {
  ...role, start: { kind: "condition", text: "ready", check: "command", command: "unit" },
}) };
const panel = (id: string, surface: string, contributionId: string) => ({ panel: { id, surface, contributionId } });
const board = panel("board-a", "editor", "factory-board");
const anotherBoard = panel("board-b", "editor", "factory-board");
const sidebar = panel("owner-a", "panel", "dashboard");
const anotherSidebar = panel("owner-b", "panel", "dashboard");
const fakeSidebar = panel("owner-a", "editor", "dashboard");
const unauthorized = { ok: false, code: "unauthorized" };
const refused = (code: string) => ({ ok: false, error: { code } });
const configPath = (root: string) => join(root, ".conductor", "factory.json");
const bytes = (root: string) => readFile(configPath(root), "utf8");
const requestInput = (projectId: string, revision: string) => ({ projectId, id: unit.id, revision });
const putConfig = (root: string, commands: FactoryCommand[] = [unit], extra = {}) =>
  writeFile(configPath(root), JSON.stringify({ version: 1, commands, ...extra }));
function barrier() {
  let release!: () => void;
  const reached = new Promise<void>(resolve => { release = resolve; });
  return { reached, release };
}

async function fixture(dir: string, fileMode = false, restarting = false) {
  const root = join(dir, "project-a");
  const second = join(dir, "project-b");
  const ns = join(dir, "namespace");
  const roots = { a: root, b: second };
  if (!restarting) {
    for (const checkout of Object.values(roots)) {
      await mkdir(join(checkout, ".conductor", "workstreams"), { recursive: true });
      await putConfig(checkout);
    }
    await mkdir(ns, { mode: 0o700 });
  }
  type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];
  const handlers = new Map<string, Handler>();
  let published: SettingsReview | undefined;
  let ready = barrier();
  // Work nobody may be awaiting when the test ends; close() waits for it so nothing writes into a removed folder.
  const work: Promise<unknown>[] = [];
  const track = <T>(task: Promise<T>) => { work.push(task); return task; };
  const panels = {
    post(name: string, value: unknown) {
      if (name === "settings-review") published = value as SettingsReview;
      if (name === "settings-review-changed") ready.release();
    },
    handle(name: string, handler: Handler) {
      handlers.set(name, handler);
      return { dispose() { handlers.delete(name); } };
    },
  } as OrcaWorker["panels"];
  const machine = new Map<string, unknown>();
  const get = vi.fn(async (key: string) => structuredClone(machine.get(key) ?? null));
  const set = vi.fn(async (key: string, value: unknown) => { machine.set(key, structuredClone(value)); });
  const list = vi.fn(async () => ({ projects: Object.entries(roots).map(([id, path]) => ({ id, path, hostId: "local" })) }));
  const host = { panels, storage: { get, set }, host: { call: list } } as unknown as OrcaWorker;
  const adapter = new OrcaAdapter(host);
  let focus: keyof typeof roots = "a";
  let all = false;
  const scope = vi.fn(async () => all);
  vi.spyOn(adapter, "focusedWorkspace").mockImplementation(async () => ({ workspaceId: `${focus}::root` }) as never);
  vi.spyOn(adapter, "listWorkspaces").mockResolvedValue(Object.entries(roots).map(([id, path]) => ({ id: `${id}::root`, projectId: id, path })) as never);
  let trusted = true;
  const trust = vi.spyOn(adapter, "trustedCommandOwner").mockImplementation(() => trusted);
  const terminal = vi.spyOn(adapter, "runInTerminal").mockResolvedValue("T-unit");
  const output = vi.spyOn(adapter, "readTerminal").mockResolvedValue([]);
  let alive = true;
  const terminalAlive = vi.spyOn(adapter, "terminalAlive").mockImplementation(async () => alive);
  vi.spyOn(adapter, "closeTerminal").mockImplementation(async () => { alive = false; });
  const store = new Store(ns);
  const items = new WorkItems(ns);
  const events = new EventLog(ns, { stateRoot: dir });
  const writer = new FactoryWriter(items, events, () => at);
  const files = fileMode ? await createCommandResultFiles({
    dir: ns, runtime: { nodeExecutable: process.execPath, supportsEval: true },
    checkouts: async () => Object.values(roots), verifyRun: async () => false,
  }) : undefined;
  if (fileMode && !files) throw new Error("Verified test child unavailable.");
  const results = new CommandResults(ns, () => Date.now(), dir, files, { bootstrap: async () => true });
  if (!restarting) await results.initialize();
  const runner = new CommandRunner(adapter, () => Date.now(), results);
  const change = vi.fn();
  const manual = new ManualCommands(results, runner, writer, change);
  const storage = commandStorage(results, writer);
  const reserved = new Set<string>();
  const judge = { connected: true, keySaved: true, generation: randomUUID(), model: "jev-latest", validAtCommit: true };
  const jev = {
    status: async () => ({ ...judge, enabled: true, mode: judge.connected ? "on" as const : "not-connected" as const,
      freshness: "fresh" as const, lastTest: undefined, blocked: undefined }),
    models: async () => ({ kind: "models" as const, names: [judge.model], freshness: "fresh" as const }),
    async withModelSelection<T>(model: string, test: boolean, commit: (current: () => boolean) => Promise<T>, generation?: string) {
      if (model === judge.model && test && generation === judge.generation) return commit(() => judge.validAtCommit);
    },
  };
  const isBoard = (p: unknown) => !!p && typeof p === "object" && "surface" in p && p.surface === "editor"
    && "contributionId" in p && p.contributionId === "factory-board";
  const runs = registerCommandRuns(adapter, results, manual, storage, reserved, isBoard, scope, change);
  const reviews = commandReviews(adapter, results, storage, reserved, async id => id, change, jev);
  const review = registerSettingsReview(panels, isBoard, async command => {
    const project = await factoryRoot(adapter, { projectId: command.projectId });
    if (!project.ok) throw new Error(project.error.message);
    const current = await config.readFactorySettings(project.root);
    if (!current.ok || command.revision !== current.revision) throw new Error("stale");
    return { ...project, command, file: ".conductor/factory.json", projectName: project.projectId,
      changes: settingsReviewChanges(current.settings, command, PATCHABLE_PATHS, FactorySettingsSchema) };
  }, async snapshot => {
    const current = await factoryRoot(adapter);
    return current.ok && current.projectId === snapshot.projectId && current.root === snapshot.root && !await scope();
  },
  ({ root, command }, recheck) => config.updateFactorySettings(root, current => {
    const updated = validateSettingsPatches(current, command.patches);
    return updated.ok ? updated.settings : "invalid_settings";
  }, { recheck, expectedRevision: command.revision }), { ...reviews, inspect: command => track(reviews.inspect(command)) });
  const registry = createOwnerRegistry({ approvals: new ApprovalService(ns, {
    stateRoot: dir, writer, clock: () => at, openVisit: async () => null,
  }), store,
    async workspace(selector) {
      const current = await factoryRoot(adapter, selector);
      if (!current.ok) throw new Error(current.error.message);
      return current;
    },
    resolveTeam: async () => null, notify: async () => true,
    changed: change, commandRunNow: runs.owner });
  registry.registerPanels(panels);
  const api = createApi({ adapter, store, workItems: items, eventLog: events, intake: {} as never,
    commandResults: results, onCommandTrustLost: runs.invalidate, jev,
    settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [] });
  const reads = api.commands;
  const call = (name: string, input: unknown, context: ReturnType<typeof panel> & { signal?: AbortSignal } = board) =>
    track(Promise.resolve().then(() => handlers.get(`api.${name}`)!(input, context as unknown as Parameters<Handler>[1])));
  const view = async (projectId = "a") => {
    const result = await reads({ projectId });
    if (!result.ok) throw new Error(result.error.message);
    return result;
  };
  const request = async (projectId = "a", caller = board) => call("requestCommandRun", requestInput(projectId, (await view(projectId)).revision), caller);
  const preview = (caller = sidebar) => call("pendingCommandRun", {}, caller) as Promise<CommandRunPreview | null>;
  async function expectPreview() {
    const value = await preview();
    if (!value) throw new Error("Missing command preview.");
    return value;
  }
  const respond = ({ projectId, requestId, token }: CommandRunPreview, approve = true, caller = sidebar) =>
    call("commandRunNow", { projectId, requestId, token, approve }, caller);
  const status = ({ projectId, requestId }: CommandRunPreview, caller = board) => call("commandRunStatus", { projectId, requestId }, caller);
  const propose = (input: unknown, context: Parameters<typeof call>[2] = board) => {
    ready = barrier();
    const done = call("settingsReview", input, context);
    void done.catch(() => {});
    return { done, async preview() {
      await Promise.race([ready.reached, done.then(result => { throw new Error(`Review not pending: ${JSON.stringify(result)}`); })]);
      published = undefined;
      expect(await call("settingsReview", {}, sidebar)).toBe(true);
      if (!published) throw new Error("Review did not publish.");
      return published as SettingsReview;
    } };
  };
  const reviewAnswer = ({ projectId, token }: SettingsReview, approve = true, caller = sidebar) =>
    call("answerSettingsReview", { projectId, token, approve }, caller);
  const commandProposal = async (projectId: string, command: CommandProposal["command"]): Promise<CommandProposal> =>
    ({ projectId, revision: (await view(projectId)).revision, command });
  const cli: ClientDeps = { api, readCommands: commandReader(adapter, results, "cli"), lastReply: async () => null,
    send: async () => false, state: () => null, workspaces: async () => [] };
  const clientRequest = (args: string[]) => ({ command: "commands", input: { args }, client: true as const,
    terminalId: null, workspaceId: null, userDataPath: null, cwd: root });
  return { root, second, ns, roots, call, view, reads, request, preview, expectPreview, respond, status, propose, reviewAnswer,
    commandProposal, adapter, terminal, terminalAlive, output, trust, results, runner, manual, storage, events, get, set, list, api,
    cli, registry, clientRequest, change, scope, runs, judge,
    focus: (projectId: keyof typeof roots) => { focus = projectId; }, all: (value: boolean) => { all = value; },
    trustAs: (value: boolean) => { trusted = value; },
    async close() {
      review.stop(); runs.stop(); manual.stop(); registry.dispose();
      await Promise.allSettled(work);
      // Includes a recovery that the manual commands' own timer started.
      await manual.drain();
    },
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
let dir: string;
let h: Fixture;
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(at));
  dir = await mkdtemp(join(await realpath(tmpdir()), "conductor-commands-api-"));
  h = await fixture(dir);
});
afterEach(async () => {
  await h?.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

async function pendingRun() {
  const requested = await h.request();
  const preview = await h.expectPreview();
  expect(requested).toEqual({ requestId: preview.requestId });
  return preview;
}

async function remember(commandId: string, projectId = "a") {
  const context = { invocationId: randomUUID(), projectId, commandId, trigger: "block", actor: "conductor", resultPolicy: "exit-only" } as const;
  await h.results.reserve(context);
  await h.results.onFinished(context, { exitCode: 0, timedOut: false, durationMs: 9000 });
  return h.results.lastResult(projectId, commandId);
}

it.each(["no-proof", "lost"] as const)("refuses removal review with %s journal and a held command", async kind => {
  const proposal = await h.commandProposal("a", { kind: "remove", id: unit.id, expect: unit });
  const before = await bytes(h.root);
  const context = { invocationId: randomUUID(), projectId: "a", commandId: unit.id, trigger: "block" as const,
    actor: "conductor" as const, resultPolicy: "exit-only" as const };
  await h.results.reserve(context);
  await h.results.dispatch(context);
  await h.results.startFailed(context, false, true);
  if (kind === "lost") await rm(join(h.ns, "command-results.json"));
  else vi.spyOn(h.results, "verifiedExecutions").mockRejectedValue(new Error("No independent proof"));
  expect(await h.propose(proposal).done).toMatchObject(refused("command-state-unavailable"));
  expect(await bytes(h.root)).toBe(before);
  if (kind === "lost") await expect(readFile(join(h.ns, "command-results.json"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(h.terminal).not.toHaveBeenCalled();
});

it("refuses removal if command currency is lost after sidebar review", async () => {
  const proposal = await h.commandProposal("a", { kind: "remove", id: unit.id, expect: unit });
  const before = await bytes(h.root);
  const pending = h.propose(proposal);
  const review = await pending.preview();
  await rm(join(h.ns, "command-results.json"));
  expect(await h.reviewAnswer(review)).toMatchObject(refused("command-state-unavailable"));
  expect(await pending.done).toMatchObject(refused("command-state-unavailable"));
  expect(await bytes(h.root)).toBe(before);
  await expect(readFile(join(h.ns, "command-results.json"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(h.terminal).not.toHaveBeenCalled();
});

it("blocks Settings reads, previews and approval when witnessed command state disappears", async () => {
  const view = await h.view();
  const requested = await h.request();
  const preview = await h.expectPreview();
  await rm(join(h.ns, "command-results.json"));
  expect(await h.reads({ projectId: "a" })).toMatchObject(refused("command-state-unavailable"));
  expect(await h.call("commandRunStatus", { projectId: "a", requestId: preview.requestId })).toMatchObject(refused("command-state-unavailable"));
  expect(await h.respond(preview)).toMatchObject({ ok: false, code: "command-state-unavailable" });
  expect(h.terminal).not.toHaveBeenCalled();
  expect(await h.call("requestCommandRun", requestInput("a", view.revision))).toMatchObject(refused("command-state-unavailable"));
  expect(await h.preview()).toBeNull();
  expect(requested).toEqual({ requestId: preview.requestId });
});

// Each busy assertion waits out the full shared save window while the lock stays held.
it("reports Settings lock contention without cancelling a pending preview", { timeout: 30_000 }, async () => {
  const { revision } = await h.view();
  const proposal = await h.commandProposal("a", { kind: "remove", id: unit.id, expect: unit });
  const withLock = async (check: () => Promise<void>) => {
    const lock = await acquireWorkLock(h.ns, { stateRoot: dirname(h.ns) });
    try { await check(); } finally { await lock.release(); }
  };
  const busy = { ok: false, error: { code: "busy", message: "Command state is busy. Try again." } };
  await withLock(async () => {
    expect(await h.reads({ projectId: "a" })).toEqual(busy);
    expect(await h.call("requestCommandRun", requestInput("a", revision))).toEqual(busy);
    expect(await h.propose(proposal).done).toEqual(busy);
  });
  expect(await h.reads({ projectId: "a" })).toMatchObject({ ok: true, revision });
  await h.request();
  const preview = await h.expectPreview();
  await withLock(async () => {
    expect(await h.status(preview)).toEqual(busy);
    expect(await h.preview()).toEqual(busy);
  });
  expect(await h.status(preview)).toEqual({ state: "pending" });
  await withLock(async () => {
    expect(await h.respond(preview)).toEqual({ ok: false, code: "busy", error: busy.error.message });
  });
  expect(await h.status(preview)).toEqual({ state: "refused", reason: "busy" });
  expect(h.terminal).not.toHaveBeenCalled();
  const before = await bytes(h.root);
  const pending = h.propose(proposal);
  const review = await pending.preview();
  await withLock(async () => {
    expect(await h.reviewAnswer(review)).toEqual(busy);
    expect(await pending.done).toEqual(busy);
  });
  expect(await bytes(h.root)).toBe(before);
  const fresh = h.propose(proposal);
  expect(await h.reviewAnswer(await fresh.preview())).toMatchObject({ ok: true });
  expect(await fresh.done).toMatchObject({ ok: true });
});

it("reports busy if the Settings launch reservation contends after approval checks", async () => {
  await h.request();
  const preview = await h.expectPreview();
  const reserve = h.results.reserveSettings.bind(h.results);
  const contention = vi.spyOn(h.results, "reserveSettings").mockImplementationOnce(async (...args) => {
    const lock = await acquireWorkLock(h.ns, { stateRoot: dirname(h.ns) });
    try { return await reserve(...args); } finally { await lock.release(); }
  });
  expect(await h.respond(preview)).toMatchObject({ ok: false, code: "busy" });
  expect(contention).toHaveBeenCalledOnce();
  expect(await h.status(preview)).toEqual({ state: "refused", reason: "busy" });
  expect(await h.respond(preview)).toMatchObject({ ok: false, code: "unauthorized" });
  expect(h.terminal).not.toHaveBeenCalled();
  expect(await h.results.verifiedExecutions()).toEqual([]);
  await h.request();
  expect(await h.respond(await h.expectPreview())).toMatchObject({ ok: true });
  expect(h.terminal).toHaveBeenCalledOnce();
});

it("does not turn command save recheck contention into a stale revision", async () => {
  const before = await bytes(h.root);
  const pending = h.propose(await h.commandProposal("a", { kind: "edit", id: unit.id, expect: unit, value: { ...unit, name: "Unit checks" } }));
  const review = await pending.preview();
  h.scope.mockResolvedValueOnce(false).mockImplementationOnce(async () => {
    // The audited save holds work.lock when it rechecks scope.
    const lock = await acquireWorkLock(h.ns, { stateRoot: dirname(h.ns) });
    await lock.release();
    return false;
  });
  expect(await h.reviewAnswer(review)).toMatchObject(refused("busy"));
  expect(await pending.done).toMatchObject(refused("busy"));
  expect(await bytes(h.root)).toBe(before);
});

async function namespaceSnapshot(ns: string) {
  return Promise.all((await readdir(ns)).sort().map(async name => {
    const path = join(ns, name);
    const info = await stat(path, { bigint: true });
    return { name, ino: info.ino, mtime: info.mtimeNs, bytes: info.isFile() ? await readFile(path) : undefined };
  }));
}

describe("run command sidebar review", () => {
  const discovery = { available: () => true, find: async () => null, launch: (_identity: unknown, path: string, line: string, title: string) => h.adapter.runInTerminal(path, line, title),
    terminate: async () => {}, terminated: async () => false };
  it("persists sidebar decline and expires an orphaned proposal on restart", async () => {
    const cwd = join(h.root, "worktree");
    await mkdir(cwd);
    vi.spyOn(h.adapter, "listWorkspaces").mockResolvedValue([{ id: "a::run", projectId: "a", kind: "worktree", hostId: "local", path: cwd }] as never);
    const run = { id: "R00000001", status: "active", workspaceId: "a::run", projectId: "a" } as Run;
    const store = { readReservedRun: async () => run, withActiveRun: async (_id: string, work: (r: Run) => unknown) => work(run) } as unknown as Store;
    const items = new WorkItems(h.ns, { stateRoot: dir });
    const results = new CommandResults(h.ns, Date.now, dir, undefined, { bootstrap: async () => true });
    await results.initialize();
    const changed = vi.fn();
    const service = createRunCommands({ adapter: h.adapter, store, items, results, runner: new CommandRunner(h.adapter),
      writer: new FactoryWriter(items, h.events, () => at), changed,
      discovery, review: { trusted: () => true, generation: () => 1, enqueue: h.runs.enqueueRun } });
    const menu = await service.menu({ runId: run.id });
    if (!menu.ok || !menu.menu.revision) throw new Error("Missing menu revision");
    const operationId = randomUUID();
    expect(await service.propose({ runId: run.id, commandId: unit.id, expectedRevision: menu.menu.revision, operationId })).toMatchObject({ ok: true });
    expect(await service.status({ runId: run.id })).toMatchObject({ status: { invocationId: operationId, state: "pending-approval" } });
    expect(await service.propose({ runId: run.id, commandId: unit.id, expectedRevision: menu.menu.revision, operationId })).toMatchObject(refused("busy"));
    await service.recover();
    expect(await service.status({ runId: run.id })).toMatchObject({ status: { invocationId: operationId, state: "pending-approval" } });
    const preview = await h.expectPreview();
    expect(await h.respond(preview, false)).toMatchObject({ ok: true, declined: true });
    expect(await service.status({ runId: run.id })).toMatchObject({ status: { invocationId: operationId, state: "declined" } });
    expect(changed).toHaveBeenCalledTimes(2);
    const failed = randomUUID();
    expect(await service.propose({ runId: run.id, commandId: unit.id, expectedRevision: menu.menu.revision, operationId: failed })).toMatchObject({ ok: true });
    const failingPreview = await h.expectPreview();
    vi.spyOn(results, "settleRunProposal").mockRejectedValueOnce(new Error("journal unavailable"));
    expect(await h.respond(failingPreview, false)).toMatchObject({ ok: false, code: "command-state-unavailable" });
    expect(await service.status({ runId: run.id })).toMatchObject({ status: { invocationId: failed, state: "pending-approval" } });
    await service.recover();
    expect(await service.status({ runId: run.id })).toMatchObject({ status: { invocationId: failed, state: "declined" } });
    const next = randomUUID();
    expect(await service.propose({ runId: run.id, commandId: unit.id, expectedRevision: menu.menu.revision, operationId: next })).toMatchObject({ ok: true });
    const restarted = createRunCommands({ adapter: h.adapter, store, items, results, changed });
    await restarted.recover();
    expect(await restarted.status({ runId: run.id })).toMatchObject({ status: { invocationId: next, state: "expired" } });
    expect(h.terminal).not.toHaveBeenCalled();
  });

  it.each(["enqueue", "preview", "claim", "dispatch"] as const)("rejects revoked capability at %s", async boundary => {
    const cwd = join(h.root, "worktree");
    await mkdir(cwd);
    vi.spyOn(h.adapter, "listWorkspaces").mockResolvedValue([{ id: "a::run", projectId: "a", kind: "worktree", hostId: "local", path: cwd }] as never);
    const run = { id: "R00000001", status: "active", workspaceId: "a::run", projectId: "a" } as Run;
    const store = { readReservedRun: async () => run, withActiveRun: async (_id: string, work: (r: Run) => unknown) => work(run) } as unknown as Store;
    const items = new WorkItems(h.ns, { stateRoot: dir });
    const results = new CommandResults(h.ns, Date.now, dir, undefined, { bootstrap: async () => true });
    await results.initialize();
    let available = true;
    const capability = { ...discovery, available: () => available };
    const service = createRunCommands({ adapter: h.adapter, store, items, results, runner: new CommandRunner(h.adapter), discovery: capability,
      writer: new FactoryWriter(items, h.events, () => at), review: { trusted: () => true, generation: () => 1,
        enqueue: snapshot => { if (boundary === "enqueue") available = false; return h.runs.enqueueRun(snapshot); } } });
    const menu = await service.menu({ runId: run.id });
    if (!menu.ok || !menu.menu.revision) throw new Error("Missing menu revision");
    const query = { runId: run.id, commandId: unit.id, expectedRevision: menu.menu.revision, operationId: randomUUID() };
    const proposed = await service.propose(query);
    if (boundary === "enqueue") {
      expect(proposed).toMatchObject(refused("busy"));
      expect(await h.preview()).toBeNull();
    } else {
      expect(proposed).toMatchObject({ ok: true });
      if (boundary === "preview") {
        available = false;
        expect(await h.preview()).toBeNull();
      } else {
        const preview = await h.expectPreview();
        if (boundary === "claim") available = false;
        else vi.spyOn(results, "dispatch").mockImplementationOnce(async (...args) => {
          await CommandResults.prototype.dispatch.apply(results, args);
          available = false;
        });
        expect(await h.respond(preview)).toMatchObject({ ok: false });
      }
    }
    expect(h.terminal).not.toHaveBeenCalled();
  });

  it("preserves the accepted operation when distinct proposals race on one run", async () => {
    const cwd = join(h.root, "worktree");
    await mkdir(cwd);
    vi.spyOn(h.adapter, "listWorkspaces").mockResolvedValue([{ id: "a::run", projectId: "a", kind: "worktree", hostId: "local", path: cwd }] as never);
    const run = { id: "R00000001", status: "active", workspaceId: "a::run", projectId: "a" } as Run;
    const store = { readReservedRun: async () => run, withActiveRun: async (_id: string, work: (r: Run) => unknown) => work(run) } as unknown as Store;
    const items = new WorkItems(h.ns, { stateRoot: dir });
    const results = new CommandResults(h.ns, Date.now, dir, undefined, { bootstrap: async () => true });
    await results.initialize();
    const service = createRunCommands({ adapter: h.adapter, store, items, results, runner: new CommandRunner(h.adapter),
      writer: new FactoryWriter(items, h.events, () => at), discovery, review: { trusted: () => true, generation: () => 1, enqueue: h.runs.enqueueRun } });
    const menu = await service.menu({ runId: run.id });
    if (!menu.ok || !menu.menu.revision) throw new Error("Missing menu revision");
    const operations = [randomUUID(), randomUUID()];
    const proposals = await Promise.all(operations.map(operationId => service.propose({ runId: run.id, commandId: unit.id,
      expectedRevision: menu.menu.revision!, operationId })));
    expect(proposals.filter(result => result.ok)).toHaveLength(1);
    const accepted = operations[proposals.findIndex(result => result.ok)]!;
    expect(await h.respond(await h.expectPreview())).toMatchObject({ ok: true, invocationId: accepted });
    expect(await service.status({ runId: run.id })).toMatchObject({ status: { invocationId: accepted, state: "running" } });
    expect(h.terminal).toHaveBeenCalledOnce();
    const [row] = await results.verifiedExecutions();
    await results.finish(row!.context, { exitCode: 0, timedOut: false, durationMs: 1 }, "passed");
    expect(await service.status({ runId: run.id })).toMatchObject({ status: { invocationId: accepted, state: "passed" } });
  });

  it("rejects a delayed proposal without replacing a running command", async () => {
    const cwd = join(h.root, "worktree");
    await mkdir(cwd);
    vi.spyOn(h.adapter, "listWorkspaces").mockResolvedValue([{ id: "a::run", projectId: "a", kind: "worktree", hostId: "local", path: cwd }] as never);
    const run = { id: "R00000001", status: "active", workspaceId: "a::run", projectId: "a" } as Run;
    const store = { readReservedRun: async () => run, withActiveRun: async (_id: string, work: (r: Run) => unknown) => work(run) } as unknown as Store;
    const items = new WorkItems(h.ns, { stateRoot: dir });
    const results = new CommandResults(h.ns, Date.now, dir, undefined, { bootstrap: async () => true });
    await results.initialize();
    const entered = barrier();
    const resume = barrier();
    const proposeRun = results.proposeRun.bind(results);
    const first = randomUUID(), second = randomUUID();
    vi.spyOn(results, "proposeRun").mockImplementation(async (projectId, status) => {
      if (status.invocationId === second) { entered.release(); await resume.reached; }
      return proposeRun(projectId, status);
    });
    const service = createRunCommands({ adapter: h.adapter, store, items, results, runner: new CommandRunner(h.adapter),
      writer: new FactoryWriter(items, h.events, () => at), discovery, review: { trusted: () => true, generation: () => 1, enqueue: h.runs.enqueueRun } });
    const menu = await service.menu({ runId: run.id });
    if (!menu.ok || !menu.menu.revision) throw new Error("Missing menu revision");
    const query = { runId: run.id, commandId: unit.id, expectedRevision: menu.menu.revision };
    const delayed = service.propose({ ...query, operationId: second });
    await entered.reached;
    expect(await service.propose({ ...query, operationId: first })).toMatchObject({ ok: true });
    expect(await h.respond(await h.expectPreview())).toMatchObject({ ok: true, invocationId: first });
    resume.release();
    expect(await delayed).toMatchObject(refused("busy"));
    expect(await service.status({ runId: run.id })).toMatchObject({ status: { invocationId: first, state: "running" } });
    const [row] = await results.verifiedExecutions();
    await results.finish(row!.context, { exitCode: 0, timedOut: false, durationMs: 1 }, "passed");
    if (!row!.handle) throw new Error("Missing run receipt");
    await results.markRunTerminalClosed(row!.context, row!.handle);
    await service.recoverEvents();
    await items.withFlowLock(async (_save, lease) => {
      if (!lease || !row!.handle) throw new Error("Missing run receipt");
      expect(await results.releaseRun(row!.context, row!.handle, async () => true, lease)).toBe(true);
    });
    expect(await service.status({ runId: run.id })).toMatchObject({ status: { invocationId: first, state: "passed" } });
    expect(h.terminal).toHaveBeenCalledOnce();
  });

  it("keeps the original approval live after a duplicate operation retry", async () => {
    const cwd = join(h.root, "worktree");
    await mkdir(cwd);
    vi.spyOn(h.adapter, "listWorkspaces").mockResolvedValue([{ id: "a::run", projectId: "a", kind: "worktree", hostId: "local", path: cwd }] as never);
    const run = { id: "R00000001", status: "active", workspaceId: "a::run", projectId: "a" } as Run;
    const store = { readReservedRun: async () => run, withActiveRun: async (_id: string, work: (r: Run) => unknown) => work(run) } as unknown as Store;
    const items = new WorkItems(h.ns, { stateRoot: dir });
    const results = new CommandResults(h.ns, Date.now, dir, undefined, { bootstrap: async () => true });
    await results.initialize();
    const service = createRunCommands({ adapter: h.adapter, store, items, results, runner: new CommandRunner(h.adapter),
      writer: new FactoryWriter(items, h.events, () => at), discovery, review: { trusted: () => true, generation: () => 1, enqueue: h.runs.enqueueRun } });
    const menu = await service.menu({ runId: run.id });
    if (!menu.ok || !menu.menu.revision) throw new Error("Missing menu revision");
    const query = { runId: run.id, commandId: unit.id, expectedRevision: menu.menu.revision, operationId: randomUUID() };
    expect(await service.propose(query)).toMatchObject({ ok: true });
    expect(await service.propose(query)).toMatchObject(refused("busy"));
    await service.recover();
    const preview = await h.expectPreview();
    expect(await h.respond(preview)).toMatchObject({ ok: true, invocationId: query.operationId });
    expect(h.terminal).toHaveBeenCalledOnce();
    expect(await service.status({ runId: run.id })).toMatchObject({ status: { invocationId: query.operationId, state: "running" } });
  });

  it.each(["stopped", "inactive", "missing"] as const)("refuses %s after sidebar preview", async state => {
    const cwd = join(h.root, "worktree");
    await mkdir(cwd);
    vi.spyOn(h.adapter, "listWorkspaces").mockResolvedValue([{ id: "a::run", projectId: "a", kind: "worktree", hostId: "local", path: cwd }] as never);
    const run = { id: "R00000001", status: "active", workspaceId: "a::run", projectId: "a" } as Run;
    let current: Run | undefined = run;
    const store = { readReservedRun: async () => current, withActiveRun: async (_id: string, work: (r: Run) => unknown) => {
      if (!current || current.status !== "active" || current.stop) throw new Error("Run is no longer active.");
      return work(current);
    } } as unknown as Store;
    const items = new WorkItems(h.ns, { stateRoot: dir });
    const results = new CommandResults(h.ns, Date.now, dir, undefined, { bootstrap: async () => true });
    await results.initialize();
    const writer = new FactoryWriter(items, h.events, () => at);
    const service = createRunCommands({ adapter: h.adapter, store, items, results, runner: new CommandRunner(h.adapter, Date.now), writer,
      discovery, review: { trusted: () => true, generation: () => 1, enqueue: h.runs.enqueueRun } });
    const menu = await service.menu({ runId: run.id });
    if (!menu.ok || !menu.menu.revision) throw new Error("Missing menu revision");
    expect(await service.propose({ runId: run.id, commandId: unit.id, expectedRevision: menu.menu.revision, operationId: randomUUID() })).toMatchObject({ ok: true });
    const preview = await h.expectPreview();
    current = state === "missing" ? undefined : state === "inactive" ? { ...run, status: "closed" } : { ...run, stop: {} as Run["stop"] };
    expect(await h.respond(preview)).toMatchObject({ ok: false, code: "ended" });
    expect(h.terminal).not.toHaveBeenCalled();
  });

  it.each(["busy", "held", "command-state-unavailable", "removal", "consumed"] as const)("refuses %s through sidebar preview and claim", async reason => {
    const cwd = join(h.root, "worktree");
    await mkdir(cwd);
    vi.spyOn(h.adapter, "listWorkspaces").mockResolvedValue([{ id: "a::run", projectId: "a", kind: "worktree", hostId: "local", path: cwd }] as never);
    const run = { id: "R00000001", status: "active", workspaceId: "a::run", projectId: "a" } as Run;
    const store = { readReservedRun: async () => run, withActiveRun: async (_id: string, work: (r: Run) => unknown) => work(run) } as unknown as Store;
    const items = new WorkItems(h.ns, { stateRoot: dir });
    const results = new CommandResults(h.ns, Date.now, dir, undefined, { bootstrap: async () => true });
    await results.initialize();
    const writer = new FactoryWriter(items, h.events, () => at);
    const service = createRunCommands({ adapter: h.adapter, store, items, results, runner: new CommandRunner(h.adapter, Date.now), writer,
      discovery, review: { trusted: () => true, generation: () => 1, enqueue: h.runs.enqueueRun } });
    const menu = await service.menu({ runId: run.id });
    if (!menu.ok || !menu.menu.revision) throw new Error("Missing menu revision");
    const operationId = randomUUID();
    expect(await service.propose({ runId: run.id, commandId: unit.id, expectedRevision: menu.menu.revision, operationId })).toMatchObject({ ok: true });
    const preview = await h.expectPreview();
    const context = { projectId: "a", commandId: unit.id, invocationId: randomUUID(), trigger: "block" as const,
      actor: "conductor" as const, resultPolicy: "exit-only" as const };
    if (reason === "command-state-unavailable") await rm(join(h.ns, "command-results.json"));
    else if (reason === "removal") await results.prepareRemoval("a", unit.id, menu.menu.revision);
    else if (reason === "consumed") {
      const manual = { ...context, invocationId: operationId, trigger: "manual" as const, actor: "user" as const, runId: run.id, from: "runs" as const };
      await items.withFlowLock(async (_save, lease) => {
        if (!lease) throw new Error("Missing flow lease");
        await results.reserveRun(manual, cwd, { runId: run.id, invocationId: operationId, commandId: unit.id, name: unit.name,
          from: "runs", state: "pending-approval", exitCode: null, durationMs: null, startedAt: null, terminalOpen: false,
          reason: null, reasonDetail: null, timeoutMinutes: unit.timeoutMinutes, resultEvent: false }, lease);
        await results.cancelPreparedRun(manual, lease);
      });
    } else {
      await results.reserve(context);
      if (reason === "held") { await results.dispatch(context); await results.startFailed(context, false, true); }
    }
    expect(await h.respond(preview)).toMatchObject({ ok: false, code: reason === "removal" || reason === "consumed" ? "busy" : reason });
    expect(h.terminal).not.toHaveBeenCalled();
  });

  it.each(["before-preview", "after-preview"] as const)("expires a run review %s without dispatch", async boundary => {
    const decide = vi.fn(async () => ({ ok: true as const, invocationId: "operation" }));
    const refuse = vi.fn();
    const now = Date.now();
    expect(h.runs.enqueueRun({ projectId: "a", root: h.root, requestId: randomUUID(), revision: "revision",
      command: unit, cwd: `${h.root}/worktree`, expiresAt: now + 60_000, authorized: () => true, decide, refuse })).toBe(true);
    const preview = boundary === "after-preview" ? await h.expectPreview() : undefined;
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now + 60_001);
      if (preview) expect(await h.respond(preview)).toMatchObject({ ok: false, code: "expired" });
      else expect(await h.preview()).toBeNull();
      expect(decide).not.toHaveBeenCalled();
      expect(h.terminal).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  it("previews the frozen run snapshot and consumes only the matching sidebar token", async () => {
    const decide = vi.fn(async () => ({ ok: true as const, invocationId: "operation" }));
    const refuse = vi.fn();
    const manual = vi.spyOn(h.manual, "runCommandManual");
    const command = { ...unit };
    expect(h.runs.enqueueRun({ projectId: "a", root: h.root, requestId: randomUUID(), revision: "revision",
      command, cwd: `${h.root}/worktree`, expiresAt: Date.now() + 60_000, authorized: () => true, decide, refuse })).toBe(true);
    command.line = "changed after enqueue";
    expect(await h.preview(fakeSidebar)).toBeNull();
    const preview = await h.expectPreview();
    expect(preview).toMatchObject({ line, cwd: `${h.root}/worktree`, resultPath: null });
    expect(await h.respond(preview, true, anotherSidebar)).toMatchObject(unauthorized);
    const [first, second] = await Promise.all([h.respond(preview), h.respond(preview)]);
    expect(first).toEqual({ ok: true, invocationId: "operation" });
    expect(second).toMatchObject(unauthorized);
    expect(decide).toHaveBeenCalledExactlyOnceWith(true, expect.any(Function));
    expect(manual).not.toHaveBeenCalled();
    expect(h.terminal).not.toHaveBeenCalled();
    expect(refuse).not.toHaveBeenCalled();
  });

  it("withholds previews and invalidates issued tokens when recovery proof is revoked", async () => {
    let proof = true;
    const decide = vi.fn(async () => ({ ok: true as const, invocationId: "operation" }));
    const refuse = vi.fn();
    const review = () => ({ projectId: "a", root: h.root, requestId: randomUUID(), revision: "revision",
      command: unit, cwd: `${h.root}/worktree`, expiresAt: Date.now() + 60_000, authorized: () => proof, decide, refuse });
    proof = false;
    expect(h.runs.enqueueRun(review())).toBe(false);
    proof = true;
    expect(h.runs.enqueueRun(review())).toBe(true);
    proof = false;
    expect(await h.preview()).toBeNull();
    expect(refuse).toHaveBeenLastCalledWith("unauthorized");
    proof = true;
    expect(h.runs.enqueueRun(review())).toBe(true);
    const preview = await h.expectPreview();
    proof = false;
    expect(await h.respond(preview)).toMatchObject(unauthorized);
    expect(decide).not.toHaveBeenCalled();
    expect(h.terminal).not.toHaveBeenCalled();
    expect(refuse).toHaveBeenCalledTimes(2);
  });

  it("revokes the dispatch guard when the registry is invalidated during an async decision", async () => {
    const entered = barrier();
    const resume = barrier();
    expect(h.runs.enqueueRun({ projectId: "a", root: h.root, requestId: randomUUID(), revision: "revision",
      command: unit, cwd: `${h.root}/worktree`, expiresAt: Date.now() + 60_000, authorized: () => true,
      async decide(_approve, stillAuthorized) {
        entered.release();
        await resume.reached;
        if (!stillAuthorized()) return { ok: false, code: "unauthorized", error: "Review invalidated." };
        await h.adapter.runInTerminal(h.root, line, unit.name);
        return { ok: true, invocationId: "operation" };
      }, refuse: vi.fn() })).toBe(true);
    const response = h.respond(await h.expectPreview());
    await Promise.race([entered.reached, response]);
    h.runs.invalidate();
    resume.release();
    expect(await response).toMatchObject(unauthorized);
    expect(h.terminal).not.toHaveBeenCalled();
  });

  it("routes decline to the run callback and refuses pending runs when trust is lost", async () => {
    const decide = vi.fn(async () => ({ ok: true as const, declined: true as const }));
    const refuse = vi.fn();
    const review = () => ({ projectId: "a", root: h.root, requestId: randomUUID(), revision: "revision",
      command: unit, cwd: `${h.root}/worktree`, expiresAt: Date.now() + 60_000, authorized: () => true, decide, refuse });
    expect(h.runs.enqueueRun(review())).toBe(true);
    expect(h.runs.enqueueRun(review())).toBe(false);
    const preview = await h.expectPreview();
    expect(await h.respond(preview, false)).toEqual({ ok: true, declined: true });
    expect(decide).toHaveBeenCalledExactlyOnceWith(false, expect.any(Function));
    expect(h.runs.enqueueRun(review())).toBe(true);
    h.trustAs(false);
    expect(await h.preview()).toBeNull();
    expect(refuse).toHaveBeenCalledExactlyOnceWith("unauthorized");
    expect(h.runs.enqueueRun(review())).toBe(false);
    expect(h.terminal).not.toHaveBeenCalled();
  });
});
describe("Settings Run now", () => {
  it("shows exact shell text and canonical cwd, then atomically consumes one confirmation for a correlated result", async () => {
    const earlier = await remember("unit");
    const preview = await pendingRun();
    expect(preview).toMatchObject({ projectId: "a", name: "Unit", line, cwd: await realpath(h.root), scope: null,
      timeoutMinutes: 10, resultPath: null });
    expect(await h.status(preview)).toEqual({ state: "pending" });
    expect(await h.status(preview, anotherBoard)).toMatchObject(refused("not_found"));
    expect(h.terminal).not.toHaveBeenCalled();
    const [first, second] = await Promise.all([h.respond(preview), h.respond(preview)]);
    expect(first).toEqual({ ok: true, invocationId: preview.requestId });
    expect(second).toMatchObject(unauthorized);
    expect(await h.respond(preview)).toMatchObject(unauthorized);
    const [{ handle }] = await h.results.executions();
    if (!handle) throw new Error("Missing persisted terminal handle.");
    expect(h.terminal).toHaveBeenCalledExactlyOnceWith(await realpath(h.root), wrapLine(line, handle.token), "Unit");
    expect(await h.status(preview)).toEqual({ state: "running" });
    const running = (await h.view()).commands[0];
    expect(running).toMatchObject({ running: { since: at } });
    expect(running).not.toHaveProperty("guarded");
    expect(await h.request()).toMatchObject(refused("already-running"));
    expect(await h.results.lastResult("a", "unit")).toEqual(earlier);
    expect(await h.call("cancelCommandRun", { projectId: "a", requestId: preview.requestId })).toMatchObject(refused("not_found"));
    vi.setSystemTime(Date.now() + 4000);
    h.output.mockResolvedValue([`[conductor:cmd:${handle.token}] exit 1`]);
    await h.manual.recover();
    const last = await h.results.lastResult("a", "unit");
    expect(last).toMatchObject({ ok: false, outcome: "failed", exitCode: 1, durationMs: 4000, actor: "user", trigger: "manual", from: "settings" });
    expect(await h.status(preview)).toEqual({ state: "finished", result: last });
    expect((await h.view()).commands[0]).toMatchObject({ last, running: null });
    expect((await h.events.list()).events.reverse().map(row => [row.kind, row.actor, row.action, row.data?.invocationId])).toEqual([
      ["command", "user", "started", preview.requestId], ["command", "user", "finished", preview.requestId],
    ]);
  });

  it("projects guarded interruption and refuses rerun or removal after a worker restart", async () => {
    const preview = await pendingRun();
    const before = await bytes(h.root);
    h.terminal.mockRejectedValueOnce(new Error("Host response lost after dispatch."));
    expect(await h.respond(preview)).toEqual({ ok: true, invocationId: preview.requestId });
    const guarded = { last: { ok: false, outcome: "interrupted", at }, running: null, guarded: true, usedBy: [] };
    expect((await h.view()).commands[0]).toMatchObject(guarded);
    expect(h.terminal).toHaveBeenCalledTimes(1);

    for (const days of [1, 365]) {
      vi.setSystemTime(Date.parse(at) + days * 86_400_000);
      await h.close();
      h = await fixture(dir, false, true);
      await h.manual.recover();
      expect((await h.view()).commands[0]).toMatchObject(guarded);
      expect(await h.request()).toMatchObject(refused("already-running"));
      const remove = await h.commandProposal("a", { kind: "remove", id: unit.id, expect: unit });
      expect(await h.propose(remove).done).toMatchObject(refused("in_use"));
      expect(await h.respond(preview)).toMatchObject(unauthorized);
      expect(await bytes(h.root)).toBe(before);
      expect(h.terminal).not.toHaveBeenCalled();
      expect(h.output).not.toHaveBeenCalled();
    }
  });

  it("projects a known terminal's interruption as history only after restart verifies it is gone", async () => {
    const preview = await pendingRun();
    expect(await h.respond(preview)).toEqual({ ok: true, invocationId: preview.requestId });
    await h.close();
    h = await fixture(dir, false, true);
    h.terminalAlive.mockResolvedValue(false);
    await h.manual.recover();

    const row = (await h.view()).commands[0];
    expect(row).toMatchObject({ last: { ok: false, outcome: "interrupted" }, running: null });
    expect(row).not.toHaveProperty("guarded");
    expect(h.terminal).not.toHaveBeenCalled();

    const removal = h.propose(await h.commandProposal("a", { kind: "remove", id: unit.id, expect: unit }));
    expect(await h.reviewAnswer(await removal.preview())).toMatchObject({ ok: true });
    expect(await removal.done).toMatchObject({ ok: true });
    expect((await h.view()).commands).toEqual([]);
    expect(await h.results.lastResult("a", unit.id)).toBeNull();
  });

  it.each(["uncertain first", "running first"])("keeps the genuine start time with mixed reservations (%s)", async order => {
    const launch = (trigger: "block" | "exit" | "rolestart") => {
      const invocationId = randomUUID();
      const runId = "R00000001";
      return h.runner.start({ path: h.root, projectRoot: h.root, workstream: "ship", commandId: unit.id,
        claim: trigger === "rolestart"
          ? { kind: "role", runId, role: "tester", tries: 1, at }
          : { kind: "engine", itemId: invocationId, effectId: trigger, visit: "visit-1" },
        context: { projectId: "a", commandId: unit.id, invocationId, trigger, actor: "conductor", resultPolicy: "configured",
          ...(trigger !== "block" && { runId }) } });
    };
    const entered = barrier();
    const response = barrier();
    const hold = () => {
      h.terminal.mockImplementationOnce(async () => {
        entered.release();
        await response.reached;
        throw new Error("Host response lost after dispatch.");
      });
      return launch("exit");
    };
    const later = new Date(Date.parse(at) + 1_000).toISOString();
    let running;
    if (order === "uncertain first") {
      const unknown = hold();
      const interrupted = expect(unknown).rejects.toThrow("Command launch outcome unknown");
      try {
        await Promise.race([entered.reached, unknown]);
        vi.setSystemTime(new Date(later));
        running = await launch("block");
      } finally { response.release(); }
      await interrupted;
    } else {
      running = await launch("block");
      vi.setSystemTime(new Date(later));
      const unknown = hold();
      response.release();
      await expect(unknown).rejects.toThrow("Command launch outcome unknown");
    }

    expect((await h.view()).commands[0]).toMatchObject({ guarded: true,
      last: { ok: false, outcome: "interrupted", trigger: "exit" },
      running: { since: new Date(running.startedAt).toISOString() } });
    expect(h.terminal).toHaveBeenCalledTimes(2);
    h.output.mockResolvedValue([`[conductor:cmd:${running.token}] exit 0`]);
    await h.runner.poll(running);
    expect((await h.view()).commands[0]).toMatchObject({ guarded: true, running: null });

    await h.close();
    vi.setSystemTime(Date.now() + 365 * 86_400_000);
    h = await fixture(dir, false, true);
    expect((await h.view()).commands[0]).toMatchObject({ guarded: true, running: null, usedBy: [] });
    expect(await h.request()).toMatchObject(refused("already-running"));
    for (const trigger of ["block", "exit", "rolestart"] as const) {
      await expect(launch(trigger)).rejects.toMatchObject({ code: "already-running" });
    }
    const remove = await h.commandProposal("a", { kind: "remove", id: unit.id, expect: unit });
    expect(await h.propose(remove).done).toMatchObject(refused("in_use"));
    expect(h.terminal).not.toHaveBeenCalled();
  });

  it("shows a definite host refusal and sanitized reason only on the Board that requested the run", async () => {
    const preview = await pendingRun();
    const reason = "The Orca CLI could not start the command terminal.";
    h.terminal.mockRejectedValueOnce(new CommandLaunchRejected(reason));
    expect(await h.respond(preview)).toEqual({ ok: true, invocationId: preview.requestId });
    const status = await h.status(preview);
    expect(status).toEqual({ state: "finished", result: expect.objectContaining({ ok: false, outcome: "error", exitCode: null }), reason });
    expect(await h.status(preview, anotherBoard)).toMatchObject(refused("not_found"));
    await h.manual.recover();
    expect(await h.results.running("a", "unit")).toBeNull();
    expect((await h.events.list()).events.filter(event => event.kind === "command").map(event => event.action)).toEqual(["finished"]);
    expect(await h.status(preview)).toEqual(status);
    expect((await h.view()).commands[0]?.last).not.toHaveProperty("reason");
    expect(await h.respond(preview)).toMatchObject(unauthorized);
    expect(h.terminal).toHaveBeenCalledTimes(1);
  });

  it("denies unknown, unprotected dashboard identities and unverified callers without previewing", async () => {
    h.trust.mockRestore();
    expect((await h.view()).capabilities).toMatchObject({ runNow: false, runNowReason: "unauthorized" });
    expect(await h.request()).toMatchObject(refused("unauthorized"));
    expect(await h.preview()).toBeNull();
    expect(await h.call("pendingCommandRun", {}, panel("dashboard", "panel", "dashboard"))).toBeNull();
    expect(h.terminal).not.toHaveBeenCalled();
  });

  it("rejects extra fields, stale requests, wrong surfaces and a token from another sidebar", async () => {
    const input = requestInput("a", (await h.view()).revision);
    for (const field of ["line", "path", "worktree", "cwd", "actor", "runId"]) {
      expect(await h.call("requestCommandRun", { ...input, [field]: "not authorized" })).toMatchObject(refused("invalid"));
    }
    expect(await h.call("requestCommandRun", { ...input, revision: "stale" })).toMatchObject(refused("stale"));
    expect(await h.call("requestCommandRun", input, sidebar)).toMatchObject(refused("unauthorized"));
    const preview = await pendingRun();
    expect(await h.preview(fakeSidebar)).toBeNull();
    expect(await h.respond(preview, true, board)).toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
    expect(await h.respond(preview, true, fakeSidebar)).toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
    expect(await h.respond(preview, true, anotherSidebar)).toMatchObject(unauthorized);
    expect(await h.respond({ ...preview, projectId: "b" })).toMatchObject(unauthorized);
    expect(await h.respond(preview, false)).toEqual({ ok: true, declined: true });
    expect(await h.status(preview)).toEqual({ state: "refused", reason: "declined" });
    expect(await h.respond(preview)).toMatchObject(unauthorized);
    expect(h.terminal).not.toHaveBeenCalled();
    expect((await h.events.list({ kind: ["command"] })).events).toEqual([]);
  });

  it.each([
    ["edit the saved line", "stale"], ["remove the command", "unknown-command"],
    ["edit unrelated settings", "stale"], ["switch the project root", "bad-path"], ["replace the cwd at the same path", "bad-path"],
    ["change the sidebar project", "no-project"], ["select all projects", "unauthorized"],
    ["let the request expire", "expired"],
  ])("rejects a confirmed snapshot when owners %s", async (change, code) => {
    const preview = await pendingRun();
    if (change === "edit the saved line") await putConfig(h.root, [{ ...unit, line: "exit 7" }]);
    if (change === "remove the command") await putConfig(h.root, []);
    if (change === "edit unrelated settings") await putConfig(h.root, [unit], { gates: { planApproval: false } });
    if (change === "switch the project root") h.roots.a = h.second;
    if (change === "replace the cwd at the same path") await replaceRoot(h.root);
    if (change === "change the sidebar project") h.focus("b");
    if (change === "select all projects") h.all(true);
    if (change === "let the request expire") vi.setSystemTime(Date.now() + 60_000);
    expect(await h.respond(preview)).toMatchObject({ ok: false, code });
    expect(await h.status(preview)).toEqual({ state: "refused", reason: code });
    expect(await h.respond(preview)).toMatchObject(unauthorized);
    expect(h.terminal).not.toHaveBeenCalled();
    expect(await h.results.executions()).toEqual([]);
  });

  it("invalidates an issued sidebar token when trust is lost before confirmation", async () => {
    const preview = await pendingRun();
    h.trustAs(false);
    expect(await h.preview()).toBeNull();
    expect(await h.respond(preview)).toMatchObject(unauthorized);
    h.trustAs(true);
    expect(await h.respond(preview)).toMatchObject(unauthorized);
    expect(await h.status(preview)).toEqual({ state: "refused", reason: "unauthorized" });
    expect(h.terminal).not.toHaveBeenCalled();
  });

  it.each([["cwd", "bad-path"], ["focus", "no-project"], ["scope", "unauthorized"], ["trust", "unauthorized"]])(
    "revalidates %s after the final asynchronous settings read, not only before it",
    async (change, code) => {
      const preview = await pendingRun();
      const entered = barrier();
      const release = barrier();
      const read = config.readFactorySettings;
      const revise = h.results.revise.bind(h.results);
      let dispatching = false;
      vi.spyOn(h.results, "revise").mockImplementation((id, edit) => revise(id, entry => {
        edit(entry);
        dispatching ||= entry.dispatching;
      }));
      vi.spyOn(config, "readFactorySettings").mockImplementation(async root => {
        const readResult = await read(root);
        if (dispatching) {
          dispatching = false;
          entered.release();
          await release.reached;
        }
        return readResult;
      });
      const approved = h.respond(preview);
      try {
        await Promise.race([entered.reached, approved.then(() => { throw new Error("Dispatch did not re-read settings."); })]);
        if (change === "cwd") await replaceRoot(h.root);
        if (change === "focus") h.focus("b");
        if (change === "scope") h.all(true);
        if (change === "trust") h.trustAs(false);
      } finally { release.release(); }
      expect(await approved).toMatchObject({ ok: false, code });
      expect(await h.respond(preview)).toMatchObject(unauthorized);
      expect(h.terminal).not.toHaveBeenCalled();
      expect(await h.results.executions()).toEqual([]);
    },
  );

  it("serializes both pending-operation orderings without blocking an independent project", async () => {
    const remove = await h.commandProposal("a", { kind: "remove", id: "unit", expect: unit });
    const preview = await pendingRun();
    expect(await h.request("a", anotherBoard)).toMatchObject(refused("already-pending"));
    expect(await h.propose(remove).done).toMatchObject(refused("already-pending"));
    expect(await h.request("b", anotherBoard)).toHaveProperty("requestId");
    h.focus("b");
    const independent = await h.expectPreview();
    expect(independent).toMatchObject({ projectId: "b", cwd: h.second });
    expect(await h.respond(independent, false)).toEqual({ ok: true, declined: true });
    h.focus("a");
    expect(await h.call("cancelCommandRun", { projectId: "a", requestId: preview.requestId })).toEqual({ ok: true });
    expect(await h.respond(preview)).toMatchObject(unauthorized);
    const proposal = h.propose(remove);
    const card = await proposal.preview();
    expect(await h.request()).toMatchObject(refused("already-pending"));
    expect(await h.reviewAnswer(card, false)).toBeNull();
    await expect(proposal.done).rejects.toThrow("declined");
    expect(await h.request()).toHaveProperty("requestId");
    expect(h.terminal).not.toHaveBeenCalled();
  });
});

describe("result file status", () => {
  it("fails closed when a saved command needs a result file without proven runtime", async () => {
    await putConfig(h.root, [{ ...unit, resultFile: true }]);
    expect((await h.view()).capabilities.resultFile).toBe(false);
    expect(await h.request()).toMatchObject(refused("file-unavailable"));
    expect(await h.preview()).toBeNull();
    expect(h.terminal).not.toHaveBeenCalled();
  });

  it.each([[true, 7, "passed"], [false, 0, "failed"]] as const)(
    "reports file ok=%s with raw exit %s and bounded text only to its requesting Board",
    async (ok, exitCode, outcome) => {
      await h.close();
      const childDir = join(dir, "verified-child");
      await mkdir(childDir, { mode: 0o700 });
      h = await fixture(childDir, true);
      await putConfig(h.root, [{ ...unit, resultFile: true }]);
      const preview = await pendingRun();
      if (!preview.resultPath) throw new Error("Missing file preview.");
      expect(relative(h.root, preview.resultPath)).toMatch(/^\.\.\//);
      await expect(stat(dirname(preview.resultPath))).rejects.toMatchObject({ code: "ENOENT" });
      expect(await h.respond(preview)).toMatchObject({ ok: true, invocationId: preview.requestId });
      const [{ handle }] = await h.results.executions();
      if (!handle) throw new Error("Missing persisted terminal handle.");
      expect(h.terminal).toHaveBeenCalledExactlyOnceWith(h.root, wrapLine(line, handle.token, preview.resultPath), "Unit");
      expect((await stat(dirname(preview.resultPath))).mode & 0o777).toBe(0o700);
      const summary = "<b>command checked</b>" + "x".repeat(2200);
      await writeFile(preview.resultPath, JSON.stringify({ ok, summary }));
      vi.setSystemTime(Date.now() + 4000);
      h.output.mockResolvedValue([`[conductor:cmd:${handle.token}] exit ${exitCode}`]);
      await h.manual.recover();
      const last = await h.results.lastResult("a", "unit");
      expect(last).toMatchObject({ ok, outcome, exitCode });
      expect(last).not.toHaveProperty("summary");
      expect(await h.status(preview)).toEqual({ state: "finished", result: last, summary: summary.slice(0, 2000) });
      expect(await h.status(preview, anotherBoard)).toMatchObject(refused("not_found"));
      expect(await h.status({ ...preview, projectId: "b" })).toMatchObject(refused("not_found"));
      expect(JSON.stringify(await h.view())).not.toContain("<b>");
      expect(JSON.stringify(await handleClient(h.clientRequest(["list"]), h.cli))).not.toContain("<b>");
      expect(JSON.stringify(await h.events.list())).not.toContain("<b>");
    },
  );
});

async function replaceRoot(root: string) {
  const original = `${root}-original`;
  await rename(root, original);
  await mkdir(root);
  // Preserve the actual factory file inode and bytes, so revision checking alone cannot catch this.
  await rename(join(original, ".conductor"), join(root, ".conductor"));
}

describe("command settings proposals", () => {
  const live = { jev: { enabled: true, model: "jev-latest" } };
  it.each([false, true])("reviews both judges and clears back to exit independently of resultFile=%s", async resultFile => {
    const original = resultFile ? { ...unit, resultFile } : unit;
    await putConfig(h.root, [original], live);
    expect((await h.view()).live).toBe(true);
    const fallback = resultFile ? "The result file decides" : "Exit code decides";
    let previous = fallback;
    for (const [judge, label] of [["exit-then-jev", "Exit code, then Jev"], ["jev", "Jev reads the output"], ["exit", fallback]] as const) {
      const before = await bytes(h.root);
      const saved = JSON.parse(before).commands[0];
      const request = h.propose(await h.commandProposal("a", { kind: "edit", id: unit.id, expect: saved, value: { ...saved, judge } }));
      const preview = await request.preview();
      expect(preview.changes).toContainEqual({ section: "Commands", label: "Result", oldValue: previous, newValue: label });
      if (resultFile) expect(preview.changes).toContainEqual({ section: "Commands", label: "Script writes a result file", oldValue: "Yes", newValue: "Yes" });
      await expect(h.reviewAnswer(preview, true, board)).rejects.toThrow("sidebar");
      expect(await bytes(h.root)).toBe(before);
      expect(await h.reviewAnswer(preview)).toMatchObject({ ok: true });
      expect(await request.done).toMatchObject({ ok: true });
      const expected = judge === "exit" ? original : { ...original, judge };
      expect(JSON.parse(await bytes(h.root)).commands).toEqual([expected]);
      expect(await h.api.workstreamEditContext({ projectId: "a" })).toMatchObject({ ok: true, commands: [expected] });
      expect((await h.view()).commands[0].options).toEqual({ judge, resultFile });
      previous = label;
    }
    expect(h.terminal).not.toHaveBeenCalled();
  });

  it.each(["disconnect", "reconnect", "replace", "settings"] as const)("refuses stale judge review on %s", async reason => {
    await putConfig(h.root, [unit], live);
    const request = h.propose(await h.commandProposal("a", { kind: "edit", id: unit.id, expect: unit, value: { ...unit, judge: "jev" } }));
    const preview = await request.preview();
    if (reason === "disconnect") h.judge.connected = false;
    if (reason === "reconnect") h.judge.generation = randomUUID();
    if (reason === "replace") h.judge.validAtCommit = false;
    if (reason === "settings") await putConfig(h.root, [{ ...unit, name: "Changed" }], live);
    const before = await bytes(h.root);
    expect(await h.reviewAnswer(preview)).toMatchObject(refused("stale"));
    expect(await request.done).toMatchObject(refused("stale"));
    expect(await bytes(h.root)).toBe(before);
    expect((await h.events.list()).events).toEqual([]);
  });

  it("disallows setting or clearing judges without a verified live connection", async () => {
    h.judge.keySaved = false;
    for (const judge of ["exit", "exit-then-jev", "jev"] as const) {
      const saved = { ...unit, judge: judge === "exit" ? "jev" as const : "exit" as const };
      await putConfig(h.root, [saved], live);
      expect((await h.view()).live).toBe(false);
      const before = await bytes(h.root);
      const request = h.propose(await h.commandProposal("a", { kind: "edit", id: unit.id, expect: saved, value: { ...saved, judge } }));
      expect(await request.done).toMatchObject(refused("invalid"));
      expect(await bytes(h.root)).toBe(before);
    }
  });

  it("shows full before and after, does not write until sidebar confirmation, and preserves stored hidden options", async () => {
    const hidden = { ...unit, judge: "jev" as const, resultFile: false };
    await putConfig(h.root, [hidden]);
    const before = await bytes(h.root);
    const value = { ...unit, name: "Unit checks", line: `${line}\n\n  exit 0  ` };
    const proposal = h.propose(await h.commandProposal("a", { kind: "edit", id: unit.id, expect: hidden, value }));
    const review = await proposal.preview();
    expect(review.changes).toContainEqual({ section: "Commands", label: "Command", oldValue: line, newValue: value.line });
    expect(JSON.stringify(review.changes)).not.toMatch(/jev/i);
    expect(review.changes).toContainEqual({ section: "Commands", label: "Result", oldValue: "Exit code decides", newValue: "Exit code decides" });
    expect(await bytes(h.root)).toBe(before);
    await expect(h.reviewAnswer(review, true, board)).rejects.toThrow("sidebar");
    await expect(h.reviewAnswer(review, true, anotherSidebar)).rejects.toThrow("expired or changed");
    expect(await bytes(h.root)).toBe(before);
    expect(await h.reviewAnswer(review)).toMatchObject({ ok: true });
    expect(await proposal.done).toMatchObject({ ok: true });
    expect(JSON.parse(await bytes(h.root)).commands).toEqual([{ ...value, judge: "jev", resultFile: false }]);
    expect((await h.events.list()).events.map(row => [row.kind, row.action, row.projectId])).toEqual([["you", "settings-changed", "a"]]);
    expect(h.terminal).not.toHaveBeenCalled();
  });

  it("refuses stale expectations, mixed patches, and generic command writes; aborting a review leaves bytes unchanged", async () => {
    const before = await bytes(h.root);
    const revision = (await h.view()).revision;
    const remove = { kind: "remove" as const, id: unit.id, expect: unit };
    for (const input of [
      { revision, command: remove, patches: [] },
      { revision, patches: [{ path: ["commands"], value: [] }] },
      { revision, patches: [{ path: ["commands", "0", "line"], value: "exit 0" }] },
    ]) expect(await h.propose({ projectId: "a", ...input }).done).toMatchObject(refused("invalid"));
    expect(await h.propose({ projectId: "a", revision, command: { ...remove, expect: { ...unit, judge: "exit" } } }).done)
      .toMatchObject(refused("stale"));
    const abort = new AbortController();
    const active = h.propose({ projectId: "a", revision, command: remove }, { ...board, signal: abort.signal });
    const review = await active.preview();
    abort.abort();
    await expect(active.done).rejects.toThrow("cancelled");
    await expect(h.reviewAnswer(review)).rejects.toThrow("expired or changed");
    expect(await bytes(h.root)).toBe(before);
    expect((await h.events.list()).events).toEqual([]);
  });

  it("does not remove an in-use or unreadable command, or narrow global UI references", async () => {
    await putConfig(h.root, [unit], { uitest: { testers: [{ id: unit.id, kind: "command", on: false }] } });
    const flow = { version: 1, name: "Docs", color: "#60a5fa", blocks: [
      { id: "in", kind: "start", title: "In", x: 0, y: 0, sub: "Intake" },
      { id: "done", kind: "end", title: "Done", x: 1, y: 0, sub: "Complete" },
    ], links: [{ id: "one", from: "in", to: "done", on: "next" }] };
    await writeFile(join(h.root, ".conductor", "workstreams", "docs.flow.json"), JSON.stringify(flow));
    const before = await bytes(h.root);
    const remove = await h.commandProposal("a", { kind: "remove", id: "unit", expect: unit });
    expect(await h.propose(remove).done).toMatchObject(refused("in_use"));
    expect(await h.propose({ ...remove, command: { kind: "edit", id: "unit", expect: unit, value: { ...unit, scope: "docs" } } }).done)
      .toMatchObject(refused("in_use"));
    await writeFile(join(h.root, ".conductor", "workstreams", "damaged.flow.json"), "not JSON");
    expect(await h.propose(remove).done).toMatchObject(refused("unreadable"));
    expect(await bytes(h.root)).toBe(before);
    expect((await h.events.list()).events).toEqual([]);
  });

  it("refuses damaged settings and outstanding commands without erasing rows from history", async () => {
    const previous = await remember("unit");
    const proposal = await h.commandProposal("a", { kind: "remove", id: "unit", expect: unit });
    const invocation = { invocationId: randomUUID(), projectId: "a", commandId: "unit",
      trigger: "exit", actor: "conductor", resultPolicy: "exit-only" } as const;
    await h.results.reserve(invocation);
    expect(await h.propose(proposal).done).toMatchObject(refused("in_use"));
    expect((await h.view()).commands[0]).toMatchObject({ last: previous, running: { since: at } });
    await h.results.release(invocation.invocationId);
    await writeFile(configPath(h.root), "{broken");
    expect(await h.reads({ projectId: "a" })).toMatchObject(refused("file"));
    expect(await h.propose(proposal).done).toMatchObject(refused("file"));
    expect(await bytes(h.root)).toBe("{broken");
    expect(await h.results.lastResult("a", "unit")).toEqual(previous);
    expect((await h.events.list()).events).toEqual([]);
  });

  it("rejects duplicate additions, immutable-id changes and enabling unavailable file mode", async () => {
    const initial = await bytes(h.root);
    for (const [command, code] of [
      [{ kind: "add", value: { ...unit, line: "exit 5" } }, "stale"],
      [{ kind: "edit", id: "unit", expect: unit, value: { ...unit, id: "replacement" } }, "invalid"],
      [{ kind: "edit", id: "unit", expect: unit, value: { ...unit, resultFile: true } }, "invalid"],
      [{ kind: "edit", id: "unit", expect: unit, value: { ...unit, judge: "jev" } }, "invalid"],
    ] as const) {
      expect(await h.propose(await h.commandProposal("a", command)).done).toMatchObject(refused(code));
    }
    expect(await bytes(h.root)).toBe(initial);
    expect(h.terminal).not.toHaveBeenCalled();
  });

  it("removes a command only on confirmation and does not restore its last result on id reuse", async () => {
    const last = await remember(unit.id);
    const pending = h.propose(await h.commandProposal("a", { kind: "remove", id: unit.id, expect: unit }));
    expect(await h.results.lastResult("a", unit.id)).toEqual(last);
    expect(await h.reviewAnswer(await pending.preview())).toMatchObject({ ok: true });
    expect(await pending.done).toMatchObject({ ok: true });
    expect((await h.view()).commands).toEqual([]);
    const restarted = new CommandResults(h.ns, () => Date.now(), dir);
    expect(await restarted.lastResult("a", unit.id)).toBeNull();
    const add = h.propose(await h.commandProposal("a", { kind: "add", value: { ...unit, judge: "exit", resultFile: false } }));
    expect(await h.reviewAnswer(await add.preview())).toMatchObject({ ok: true });
    expect(await add.done).toMatchObject({ ok: true });
    expect(JSON.parse(await bytes(h.root)).commands).toEqual([unit]);
    expect(await restarted.lastResult("a", unit.id)).toBeNull();
  });
});

async function seedShipFlow(root: string) {
  const blocks = [{ id: "in", kind: "start", title: "In", x: 0, y: 0, sub: "Intake" }, build,
    { id: "done", kind: "end", title: "Done", x: 2, y: 0, sub: "Complete" }];
  const links = [{ id: "first", from: "in", to: "build", on: "next" }, { id: "second", from: "build", to: "done", on: "next" }];
  await writeFile(join(root, ".conductor", "workstreams", "ship.flow.json"), JSON.stringify({ version: 1, name: "Ship", color: "#60a5fa", blocks, links }));
}

describe("removal audit recovery", () => {
  it.each(["settings", "dependency"])("refuses final replacement if %s drifts after the durable removal intent", async change => {
    await seedShipFlow(h.root);
    expect(await h.api.savePreset({ preset: { id: "shared", team: shared } })).toMatchObject({ ok: true });
    const last = await remember("unit");
    const before = await bytes(h.root);
    const pending = h.propose(await h.commandProposal("a", { kind: "remove", id: "unit", expect: unit }));
    const preview = await pending.preview();
    const scope = h.scope.getMockImplementation()!;
    let injected = false;
    h.scope.mockImplementation(async () => {
      if (!injected && (await readdir(h.ns)).some(name => name.startsWith("settings-save-"))) {
        injected = true;
        if (change === "settings") await putConfig(h.root, [{ ...unit, line: "exit 7" }]);
        else await writeFile(join(h.root, ".conductor", "workstreams", "damaged.flow.json"), "not JSON");
      }
      return scope();
    });
    const code = change === "settings" ? "stale" : "unreadable";
    expect(await h.reviewAnswer(preview)).toMatchObject(refused(code));
    expect(await pending.done).toMatchObject(refused(code));
    expect(injected).toBe(true);
    if (change === "settings") expect(JSON.parse(await bytes(h.root)).commands).toEqual([{ ...unit, line: "exit 7" }]);
    else expect(await bytes(h.root)).toBe(before);
    const restarted = new CommandResults(h.ns, () => Date.now(), dir);
    const writer = new FactoryWriter(new WorkItems(h.ns), h.events, () => at);
    const log = vi.fn();
    await commandStorage(restarted, writer).activate(h.adapter, log);
    expect(log).not.toHaveBeenCalled();
    expect((await h.events.list()).events).toEqual([]);
    expect(await restarted.lastResult("a", "unit")).toEqual(last);
    expect(await restarted.pendingRemovals()).toEqual([]);
  });

  it("reconciles a committed rename only with its matching operation UUID and cannot erase history after reuse", async () => {
    const last = await remember("unit");
    const settle = h.results.settleRemoval.bind(h.results);
    const acknowledge = vi.spyOn(h.results, "settleRemoval").mockRejectedValueOnce(new Error("worker interrupted before settling"));
    const pending = h.propose(await h.commandProposal("a", { kind: "remove", id: "unit", expect: unit }));
    expect(await h.reviewAnswer(await pending.preview())).toMatchObject(refused("error"));
    expect(await pending.done).toMatchObject(refused("error"));
    expect(JSON.parse(await bytes(h.root)).commands ?? []).toEqual([]);
    expect(await h.reads({ projectId: "a" })).toMatchObject(refused("command-state-unavailable"));
    const [projectId, id, committed, operationId] = acknowledge.mock.calls[0]!;
    expect([projectId, id, committed]).toEqual(["a", "unit", true]);
    await expect(settle(projectId, id, true, randomUUID())).rejects.toThrow();
    expect(await h.results.lastResult("a", "unit")).toEqual(last);
    const journalName = (await readdir(h.ns)).find(name => name.startsWith("settings-save-"));
    if (!journalName) throw new Error("Missing durable removal audit.");
    const journalPath = join(h.ns, journalName);
    const original = JSON.parse(await readFile(journalPath, "utf8"));
    const writer = new FactoryWriter(new WorkItems(h.ns), h.events, () => at);
    const restarted = new CommandResults(h.ns, () => Date.now(), dir, undefined, { bootstrap: async () => true });
    const recovery = commandStorage(restarted, writer);
    const log = vi.fn();
    await writeFile(journalPath, JSON.stringify({ ...original, operationId: randomUUID() }));
    await recovery.activate(h.adapter, log);
    expect(log).toHaveBeenCalledOnce();
    expect(await restarted.lastResult("a", "unit")).toEqual(last);
    expect(await restarted.pendingRemovals()).toEqual(["a"]);
    expect((await h.events.list()).events).toEqual([]);
    await writeFile(journalPath, JSON.stringify(original));
    await recovery.activate(h.adapter, log);
    expect(await restarted.lastResult("a", "unit")).toBeNull();
    expect(await restarted.pendingRemovals()).toEqual([]);
    expect((await h.events.list()).events.map(row => row.action)).toEqual(["settings-changed"]);
    await putConfig(h.root);
    vi.setSystemTime(Date.now() + 1);
    const reused = await remember("unit");
    await writeFile(journalPath, JSON.stringify(original), { mode: 0o600 });
    await recovery.activate(h.adapter, log);
    expect(await restarted.lastResult("a", "unit")).toEqual(reused);
    expect((await h.events.list()).events.map(row => row.action)).toEqual(["settings-changed"]);
    expect(operationId).toBe(original.operationId);
  });
});

describe("two projects selecting the same machine preset", () => {
  async function selected() {
    await Promise.all([h.root, h.second].map(seedShipFlow));
    expect(await h.api.savePreset({ preset: { id: "shared", team: shared } })).toMatchObject({ ok: true, id: "shared" });
    h.focus("b");
    const removal = h.propose(await h.commandProposal("b", { kind: "remove", id: "unit", expect: unit }));
    return { removal, preview: await removal.preview() };
  }

  async function actualResolution(root: string, command: boolean, stillDefined: boolean) {
    const runner = new StageRunner({ adapter: h.adapter, store: new Store(h.ns), clock: () => at });
    const resolved = await runner.team(root, build.team);
    expect(resolved.source).toEqual({ kind: "preset", presetId: "shared" });
    const start = resolved.team.roles[0]?.start;
    if (command) expect(start).toMatchObject({ kind: "condition", check: "command", command: "unit" });
    else expect(start).not.toMatchObject({ kind: "condition", check: "command", command: "unit" });
    const current = await config.readFactorySettings(root);
    if (!current.ok) throw new Error(current.error.message);
    expect(current.settings.commands.some(({ id }) => id === "unit")).toBe(stillDefined);
  }

  it("does not mistake a shadowed preset for a dependency; it fails closed once the selected preset cannot be read", async () => {
    await seedShipFlow(h.root);
    const file = ".conductor/teams/shared.team.json";
    await mkdir(join(h.root, ".conductor", "teams"));
    await writeFile(join(h.root, file), serializeTeam(shared));
    expect(await h.api.savePreset({ preset: { id: "shared", team: conditional } })).toMatchObject({ ok: true });
    const runner = new StageRunner({ adapter: h.adapter, store: new Store(h.ns), clock: () => at });
    expect((await runner.team(h.root, build.team)).source).toEqual({ kind: "file", file });
    expect((await h.view()).commands[0]?.usedBy).toEqual([]);
    await rm(join(h.root, file));
    expect((await runner.team(h.root, build.team)).source).toEqual({ kind: "preset", presetId: "shared" });
    expect((await h.view()).commands[0]?.usedBy).toEqual([expect.objectContaining({ kind: "rolestart",
      route: { tab: "workstreams", workstream: "ship", block: "build" } })]);

    const before = await bytes(h.root);
    h.get.mockRejectedValue(new Error("Preset storage unavailable"));
    expect((await h.view()).commands[0]?.usedBy).toEqual([{ kind: "unreadable", label: "Ship › Build" }]);
    const removal = await h.commandProposal("a", { kind: "remove", id: "unit", expect: unit });
    expect(await h.propose(removal).done).toMatchObject(refused("unreadable"));
    expect(await bytes(h.root)).toBe(before);
  });

  it("refuses deleting a preset when its name fallback would introduce a non-Factory role command", async () => {
    await putConfig(h.root, [{ ...unit, scope: "ship" }]);
    expect(await h.api.savePreset({ preset: { id: "shared", team: { ...shared, name: "Primary" } } })).toMatchObject({ ok: true });
    expect(await h.api.savePreset({ preset: { id: "fallback", team: conditional } })).toMatchObject({ ok: true });
    await seedShipFlow(h.root);
    const runner = new StageRunner({ adapter: h.adapter, store: new Store(h.ns), clock: () => at });
    expect((await runner.team(h.root, build.team)).source).toEqual({ kind: "preset", presetId: "shared" });
    await expect(h.api.deletePreset({ id: "shared" })).rejects.toThrow('requires Factory command "unit"');
    expect((await runner.team(h.root, build.team)).source).toEqual({ kind: "preset", presetId: "shared" });
    await putConfig(h.root);
    expect(await h.api.deletePreset({ id: "shared" })).toMatchObject({ ok: true });
    const resolved = await runner.team(h.root, build.team);
    expect(resolved.source).toEqual({ kind: "preset", presetId: "fallback" });
    expect(resolved.team.roles[0]?.start).toMatchObject({ check: "command", command: "unit" });
  });

  it("preset edit first protects the second project from command removal", async () => {
    const { removal, preview } = await selected();
    const storageEntered = barrier();
    const release = barrier();
    const persist = h.set.getMockImplementation()!;
    h.set.mockImplementationOnce(async (key, value) => {
      storageEntered.release();
      await release.reached;
      return persist(key, value);
    });
    const edit = h.api.updatePreset({ id: "shared", team: conditional });
    let answer: Promise<unknown> | undefined;
    try {
      await Promise.race([storageEntered.reached, edit.then(() => { throw new Error("Preset write did not reach storage."); })]);
      const removalEntered = barrier();
      const list = h.list.getMockImplementation()!;
      h.list.mockImplementationOnce(async () => { removalEntered.release(); return list(); });
      answer = h.reviewAnswer(preview);
      await Promise.race([removalEntered.reached, answer.then(() => { throw new Error("Removal did not recheck its project."); })]);
    } finally { release.release(); }
    expect(await edit).toMatchObject({ ok: true });
    expect(await answer).toMatchObject(refused("in_use"));
    expect(await removal.done).toMatchObject(refused("in_use"));
    await actualResolution(h.root, true, true);
    await actualResolution(h.second, true, true);
    expect(await h.api.savePreset({ preset: { team: { ...conditional, name: "Portable", roles: conditional.roles.map((role, i) => i ? role : {
      ...role, start: { kind: "condition", text: "ready", check: "command", command: "not-registered" },
    }) } } })).toMatchObject({ ok: true });
  });

  it("second-project removal first rejects a preset edit that would strand it", async () => {
    const { removal, preview } = await selected();
    const removalEntered = barrier();
    const release = barrier();
    const get = h.get.getMockImplementation()!;
    h.get.mockImplementationOnce(async key => {
      removalEntered.release();
      await release.reached;
      return get(key);
    });
    const answer = h.reviewAnswer(preview);
    let edit: Promise<unknown> | undefined;
    try {
      await Promise.race([removalEntered.reached, answer.then(() => { throw new Error("Removal did not read preset dependencies."); })]);
      const discovering = barrier();
      const list = h.list.getMockImplementation()!;
      h.list.mockImplementationOnce(async () => { discovering.release(); return list(); });
      edit = h.api.updatePreset({ id: "shared", team: conditional });
      void edit.catch(() => {});
      await Promise.race([discovering.reached, edit.then(() => { throw new Error("Preset write did not discover consumers."); })]);
    } finally { release.release(); }
    expect(await answer).toMatchObject({ ok: true });
    expect(await removal.done).toMatchObject({ ok: true });
    await expect(edit).rejects.toThrow(/requires Factory command "unit"/);
    await actualResolution(h.root, false, true);
    await actualResolution(h.second, false, false);
  });
});

describe("CLI commands list", () => {
  it("lists identical public metadata in text and JSON without writing history or invalidating an issued token", async () => {
    await remember("unit");
    await remember("expired");
    await h.results.snapshot("a", ["unit"]);
    await remember("missing");
    await remember("reappeared");
    await h.results.snapshot("a", ["unit", "missing"]);
    await putConfig(h.root, [unit, { ...unit, id: "reappeared", name: "Reappeared" }]);
    vi.setSystemTime(Date.now() + 31 * 86_400_000);
    const settings = await config.readFactorySettings(h.root);
    if (!settings.ok) throw new Error(settings.error.message);
    const current = await h.call("requestCommandRun", requestInput("a", settings.revision));
    const preview = await h.expectPreview();
    expect(current).toEqual({ requestId: preview.requestId });
    const before = await namespaceSnapshot(h.ns);
    h.trust.mockClear();
    const apiRead = vi.spyOn(h.api, "commands");
    const text = await handleClient(h.clientRequest(["list", "--project", "a"]), h.cli);
    const json = await handleClient(h.clientRequest(["list", "--project", h.root, "--json"]), h.cli);
    expect(text).toMatchObject({ isError: false, text: [
      "unit · Unit · Factory · passed · exit 0 · 9s · Used by 0",
      "reappeared · Reappeared · Factory · passed · exit 0 · 9s · Used by 0",
    ].join("\n") });
    expect(json.data).toEqual(text.data);
    expect(json.data).toMatchObject({ ok: true, projectId: "a", commands: [
      { id: "unit", name: "Unit", scope: null, usedBy: 0, last: { outcome: "passed", exitCode: 0 } },
      { id: "reappeared", name: "Reappeared", scope: null, usedBy: 0, last: { outcome: "passed", exitCode: 0 } },
    ] });
    for (const response of [text, json]) {
      expect(response.data).not.toMatchObject({ commands: [{ line }] });
      expect(JSON.stringify(response)).not.toContain(preview.token);
    }
    expect(h.trust).not.toHaveBeenCalled();
    expect(apiRead).not.toHaveBeenCalled();
    expect(await namespaceSnapshot(h.ns)).toEqual(before);
    expect(await h.results.lastResult("a", "expired")).not.toBeNull();
    expect(await h.respond(preview)).toMatchObject({ ok: true, invocationId: preview.requestId });
    expect(h.terminal).toHaveBeenCalledTimes(1);
    await h.view();
    expect(await h.results.lastResult("a", "expired")).toBeNull();
    expect(await h.results.lastResult("a", "missing")).not.toBeNull();
    expect(await h.results.lastResult("a", "reappeared")).not.toBeNull();
    expect(await namespaceSnapshot(h.ns)).not.toEqual(before);
  });

  it("documents list only and rejects non-list verbs, extraneous parameters and command launch challenges", async () => {
    expect(CLIENT_HELP.split("\n").filter(line => /\bcommands (list|run|add|edit|remove)\b/.test(line)))
      .toEqual([expect.stringContaining("commands list [--project <id|path>] [--json]")]);
    for (const args of [[], ["run", "unit"], ["add"], ["edit"], ["remove"], ["list", "unit"], ["list", "--project"],
      ["list", "--json=false"], ["list", "--token", "test"], ["list", "--project=a", "--project=b"]]) {
      expect(await handleClient(h.clientRequest(args), h.cli)).toMatchObject({ isError: true });
    }
    const request = h.clientRequest(["list"]);
    expect(await handleClient({ ...request, input: { ...request.input, cwd: h.second } }, h.cli)).toMatchObject({ isError: true });
    expect(await handleClient(request, { ...h.cli, readCommands: undefined })).toMatchObject({ isError: true });
    expect(await handleOwnerAction({ ...request, command: "commandRunNow", input: {} }, h.registry))
      .toMatchObject({ isError: true, data: { code: "GRANT_FORBIDDEN" } });
    expect(await h.registry.request({ action: "commandRunNow", input: {} })).toMatchObject({ ok: false, code: "GRANT_FORBIDDEN" });
    expect(await h.call("pendingGrants", {}, sidebar)).toEqual([]);
    expect(h.terminal).not.toHaveBeenCalled();
  });
});
