import { mkdir, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { createJev } from "../../src/worker/jev";
import { join } from "node:path";
import { commandNow, multiline } from "../../dev/board-commands-fixtures";
import { PATCHABLE_PATHS, validateSettingsPatches } from "../../src/shared/board-settings";
import type { CommandRunPreview } from "../../src/shared/board-views";
import { FactorySettingsSchema, resolveDecisionPoints } from "../../src/shared/factory-settings";
import { FLOW_PRESETS } from "../../src/shared/flow-presets";
import { blankTeam } from "../../src/shared/team";
import { CommandLaunchRejected, OrcaAdapter, type OrcaWorker } from "../../src/worker/adapter";
import { createOwnerRegistry } from "../../src/worker/approval-grants";
import { ApprovalService } from "../../src/worker/approvals";
import { ManualCommands } from "../../src/worker/command-manual";
import { createCommandResultFiles } from "../../src/worker/command-result-file";
import { CommandResults } from "../../src/worker/command-results";
import { commandReader, commandReviews, commandStorage, registerCommandRuns } from "../../src/worker/commands-api";
import { CommandRunner } from "../../src/worker/commands";
import { EventLog } from "../../src/worker/event-log";
import { SWAP_STRATEGY } from "../../src/worker/fallback";
import { factoryRoot } from "../../src/worker/factory-root";
import { readFactorySettings, updateFactorySettings } from "../../src/worker/factory-settings";
import { FactoryWriter } from "../../src/worker/factory-writer";
import { registerSettingsReview, settingsReviewChanges } from "../../src/worker/settings-review";
import { Store } from "../../src/worker/store";
import { WorkItems } from "../../src/worker/work-items";
import { createRunCommands } from "../../src/worker/run-command";
import { drainWorkLocks } from "../../src/worker/work-lock";
import type { Run } from "../../src/shared/collab";

type Surface = "board" | "sidebar" | "another-board";

/** An in-process fake Orca transport; review, journal, storage and terminal admission are real. */
export async function commandsWorkerFixture(home: string, emit: (name: string, value: unknown, panel?: string) => void,
  { used = false, fileRuntime = false, live = false }: { used?: boolean; fileRuntime?: boolean; live?: boolean } = {}) {
  const root = join(home, "workspace 'quoted'");
  const namespace = join(home, "data");
  await mkdir(join(root, ".conductor"), { recursive: true });
  await mkdir(namespace, { mode: 0o700 });
  const file = join(root, ".conductor", "factory.json");
  const worktree = join(home, "run-worktree");
  await mkdir(worktree);
  const model = "jev-latest";
  await writeFile(file, JSON.stringify({ version: 1, ...(live && { jev: { enabled: true, model } }), commands: [
    { id: "unit", name: "Unit tests", line: multiline, timeoutMinutes: 10, scope: null, judge: "exit-then-jev" },
    { id: "file-check", name: "File check", line: "exit 0", timeoutMinutes: 5, scope: null, resultFile: true },
  ] }, null, 2));
  if (used) {
    await mkdir(join(root, ".conductor", "workstreams"));
    const development = FLOW_PRESETS.find(preset => preset.id === "development")!;
    await writeFile(join(root, ".conductor", "workstreams", "development.flow.json"), JSON.stringify(development.flow));
    await mkdir(join(root, ".conductor", "teams"));
    const selected = new Set(development.flow.blocks.flatMap(block => block.kind === "team" ? [block.team] : []));
    for (const name of selected) {
      await writeFile(join(root, ".conductor", "teams", `${name}.team.json`), JSON.stringify({ ...blankTeam(), name }));
    }
  }
  const projectId = "web";
  const panels = {
    board: { id: "board", surface: "editor", contributionId: "factory-board" },
    sidebar: { id: "sidebar", surface: "panel", contributionId: "dashboard" },
    "another-board": { id: "unrelated-board", surface: "editor", contributionId: "factory-board" },
  };
  type Handler = Parameters<OrcaWorker["panels"]["handle"]>[1];
  const handlers = new Map<string, Handler>();
  const worker: OrcaWorker = {
    api: { major: 1, minor: 9 },
    host: { has: () => true, call: async <T,>(name: string) => {
      if (name !== "project.list") throw new Error(`Unexpected host request ${name}`);
      return { projects: [{ id: projectId, name: "web", path: root, hostId: "local" }] } as T;
    } },
    storage: { get: async () => null, set: async () => undefined }, settings: { get: async () => null },
    panels: {
      post(name, value, target) { emit(name, value, target?.panel); },
      handle(name, handler) {
        if (handlers.has(name)) throw new Error(`Duplicate handler ${name}.`);
        handlers.set(name, handler);
        return { dispose() { handlers.delete(name); } };
      },
    },
    hooks: { on: () => ({ dispose() {} }) }, events: { on: () => ({ dispose() {} }) },
    commands: { register: () => ({ dispose() {} }) }, log() {},
  };
  let trusted = true;
  let terminalAlive = false;
  let failLaunch: "rejected" | "uncertain" | undefined;
  let output: string[] = [];
  const terminal: { path: string; line: string; title: string }[] = [];
  const adapter = Object.assign(new OrcaAdapter(worker), {
    focusedWorkspace: async () => ({ workspaceId: "root-workspace" }),
    listWorkspaces: async () => [{ id: "root-workspace", path: root, projectId, hostId: "local" },
      { id: "run-workspace", path: worktree, projectId, hostId: "local", kind: "worktree" }],
    trustedCommandOwner: () => trusted,
    async runInTerminal(path: string, line: string, title: string) {
      terminal.push({ path, line, title });
      const failure = failLaunch;
      failLaunch = undefined;
      if (failure === "rejected") throw new CommandLaunchRejected("The Orca CLI could not start the command terminal.");
      if (failure === "uncertain") throw new Error("Host response lost after dispatch.");
      terminalAlive = true;
      output = [];
      return "test-terminal";
    },
    readTerminal: async () => output,
    terminalAlive: async () => terminalAlive,
    closeTerminal: async () => { if (closeFails) { closeFails = false; throw new Error("close failed"); } terminalAlive = false; },
  });
  const log = new EventLog(namespace, { stateRoot: home });
  const items = new WorkItems(namespace, { stateRoot: home });
  const writer = new FactoryWriter(items, log, () => commandNow);
  const files = fileRuntime ? await createCommandResultFiles({ dir: namespace, runtime: { nodeExecutable: process.execPath, supportsEval: true },
    checkouts: async () => [root], verifyRun: async () => false }) : undefined;
  if (fileRuntime && !files) throw new Error("Verified test child was not available.");
  let results = new CommandResults(namespace, Date.now, home, files, { bootstrap: async () => true });
  await results.initialize();
  const changed = () => emit("changed", { runs: [] });
  const createManual = (state: CommandResults) => new ManualCommands(state, new CommandRunner(adapter, Date.now, state), writer, changed);
  let manual = createManual(results);
  const storage = commandStorage(results, writer);
  const reserved = new Set<string>();
  const fromBoard = (panel: unknown) => panel === panels.board || panel === panels["another-board"];
  const allProjects = async () => false;
  let runs = registerCommandRuns(adapter, results, manual, storage, reserved, fromBoard, allProjects, changed);
  const ok = { ok: true, value: undefined } as const;
  const key = randomUUID();
  const jev = live ? createJev({
    root: home, projects: () => [projectId], settings: async () => {
      const current = await readFactorySettings(root);
      if (!current.ok) throw new Error(current.error.message);
      return current.settings;
    },
    keychain: { set: async () => ok, get: async () => ({ ok: true, value: key }), has: async () => ok, remove: async () => ok },
    fetch: async url => String(url).endsWith("/models") ? Response.json({ models: [{ name: model }] })
      : Response.json({ model, answers: { choice: { type: "choice", choice: "blue", probabilities: { blue: 0.9 } } } }),
  }) : undefined;
  if (jev) {
    const scope = () => ({ projectId, operationId: randomUUID() });
    await jev.setKey({ ...scope(), key });
    await jev.refreshModels(scope());
    const test = await jev.test({ ...scope(), model });
    if (test.result.kind !== "answer") throw new Error("Could not verify the fixture provider.");
  }
  let read = commandReader(adapter, results, runs.invalidate, undefined, jev?.status);
  const review = registerSettingsReview(worker.panels, fromBoard, async command => {
    const current = await readFactorySettings(root);
    if (!current.ok) throw new Error(current.error.message);
    if (command.revision !== current.revision) throw new Error("Factory settings changed. Read the latest revision and retry.");
    return { command, projectId, projectName: "web", root, file: ".conductor/factory.json",
      changes: settingsReviewChanges(current.settings, command, PATCHABLE_PATHS, FactorySettingsSchema) };
  }, async snapshot => snapshot.projectId === projectId && snapshot.root === root, async ({ command }, recheck) => {
    return updateFactorySettings(root, current => {
      const validation = validateSettingsPatches(current, command.patches);
      return validation.ok ? validation.settings : "invalid_settings";
    }, { expectedRevision: command.revision, recheck });
  }, commandReviews(adapter, results, storage, reserved, async () => "web", changed, jev));
  const run = { id: "R08D3B5E2", status: "active", workspaceId: "run-workspace", projectId } as Run;
  const runStore = { readReservedRun: async () => run, withActiveRun: async (_id: string, work: (value: Run) => unknown) => work(run) } as unknown as Store;
  const runResults = results;
  let available = true;
  let terminated = false;
  let closeFails = false;
  const discovery = {
    available: () => available,
    find: async () => null,
    launch: async (_identity: unknown, path: string, line: string, title: string) => adapter.runInTerminal(path, line, title),
    terminate: async () => {}, terminated: async () => terminated,
  };
  const runService = createRunCommands({ adapter, store: runStore, items, results: runResults,
    runner: new CommandRunner(adapter), writer, changed, discovery,
    review: { trusted: () => trusted, generation: () => 1, enqueue: snapshot => runs.enqueueRun(snapshot) } });
  const owners = createOwnerRegistry({
    approvals: new ApprovalService(namespace, { stateRoot: home, writer, clock: () => commandNow, openVisit: async () => null }),
    store: new Store(namespace),
    async workspace(selector) {
      const project = await factoryRoot(adapter, selector);
      if (!project.ok) throw new Error(project.error.message);
      return project;
    },
    resolveTeam: async () => null, notify: async () => true, changed,
    commandRunNow: { panelOnly: true, claim: (...args) => runs.owner.claim(...args) },
  });
  owners.registerPanels(worker.panels);
  const requests: { name: string; input: unknown; via: Surface }[] = [];
  let opened = 0;
  let currentPreview: CommandRunPreview | null = null;
  async function request(name: string, input: unknown, via: Surface) {
    requests.push({ name, input, via });
    if (name === "api.factorySettings") {
      const current = await readFactorySettings(root);
      return current.ok ? { ...current, projectId, root, decisions: resolveDecisionPoints(current.settings), memberLimitStrategy: SWAP_STRATEGY } : current;
    }
    if (name === "api.jevStatus" && jev) return jev.status(projectId);
    if (name === "api.commands") return read(input as Parameters<typeof read>[0]);
    if (name === "api.runCommandMenu") return runService.menu(input as Parameters<typeof runService.menu>[0]);
    if (name === "api.runCommandStatus") return runService.status(input as Parameters<typeof runService.status>[0]);
    if (name === "api.proposeRunCommand") return runService.propose(input as Parameters<typeof runService.propose>[0], via === "board" ? "runs" : "report");
    if (name === "api.openConductorPanel") { opened++; return null; }
    const handler = handlers.get(name);
    if (!handler) throw new Error(`Unexpected review handler ${name}.`);
    const reply = await handler(input, { panel: panels[via] } as unknown as Parameters<Handler>[1]);
    if (name === "api.pendingCommandRun" && via === "sidebar") currentPreview = reply as CommandRunPreview | null;
    return reply;
  }
  return {
    file, root, worktree, namespace, terminal, requests, get opened() { return opened; }, request,
    runService, runResults,
    setRunCapability(value: boolean) { available = value; },
    setRunTerminated(value: boolean) { terminated = value; },
    failNextClose() { closeFails = true; },
    async completeRun(exitCode: number) {
      const handle = (await runResults.verifiedExecutions()).find(({ context }) => context.trigger === "manual")?.handle;
      if (!handle) throw new Error("Missing accepted run terminal handle.");
      output = [`[conductor:cmd:${handle.token}] exit ${exitCode}`];
      await runService.recover();
    },
    get preview() { return currentPreview; },
    async runProposal(id: string) {
      const current = await read({ projectId });
      if (!current.ok) throw new Error(current.error.message);
      return { projectId, id, revision: current.revision };
    },
    async removalProposal(id: string) {
      const current = await read({ projectId });
      if (!current.ok) throw new Error(current.error.message);
      const row = current.commands.find(command => command.id === id);
      if (!row) throw new Error(`Unknown command ${id}.`);
      const { last, options, running, guarded, usedBy, ...expect } = row;
      return { projectId, revision: current.revision, command: { kind: "remove", id, expect } };
    },
    async updateLine(line: string) {
      const result = await updateFactorySettings(root, current => ({ ...current,
        commands: current.commands.map(command => command.id === "unit" ? { ...command, line } : command) }));
      if (!result.ok) throw new Error(result.error.message);
    },
    trust(value: boolean) { trusted = value; },
    refuseNextLaunch() { failLaunch = "rejected"; },
    loseNextLaunchResponse() { failLaunch = "uncertain"; },
    async restartCommandHandlers() {
      runs.stop();
      manual.stop();
      await manual.drain();
      if (!await drainWorkLocks(5_000)) throw new Error("Command fixture work lock did not drain before restart.");
      results = new CommandResults(namespace, Date.now, home, files, { bootstrap: async () => true });
      manual = createManual(results);
      await manual.recover();
      runs = registerCommandRuns(adapter, results, manual, commandStorage(results, writer), reserved, fromBoard, allProjects, changed);
      read = commandReader(adapter, results, runs.invalidate, undefined, jev?.status);
      changed();
    },
    async complete(exitCode: number) {
      const handle = (await results.executions()).find(({ context }) => context.trigger === "manual")?.handle;
      if (!handle) throw new Error("Missing accepted terminal handle.");
      output = [`[conductor:cmd:${handle.token}] exit ${exitCode}`];
      await manual.recover();
      return handle;
    },
    async events() { return (await log.list()).events; },
    async stop() {
      review.stop(); runs.stop(); manual.stop();
      try {
        await manual.drain();
        if (!await drainWorkLocks(5_000)) throw new Error("Command fixture work lock did not drain before teardown.");
      } finally {
        await jev?.stop();
        owners.dispose();
      }
    },
  };
}
