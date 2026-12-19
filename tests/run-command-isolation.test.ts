import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addTasks, createRun } from "../src/shared/collab";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FlowSchema } from "../src/shared/workstream-flow";
import type { OrcaAdapter } from "../src/worker/adapter";
import { CommandResults, createRoleCommandAdmission, type AutomatedRecoveryCapability } from "../src/worker/command-results";
import { ManualCommands } from "../src/worker/command-manual";
import { CommandRefused, CommandRunner, type CommandContext } from "../src/worker/commands";
import { createEngine, createStageObserver, type EngineDeps } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { readFactorySettings } from "../src/worker/factory-settings";
import { createRoleStartCheck, isRoleAdmissionWaiting } from "../src/worker/role-start-check";
import { createRunCommands } from "../src/worker/run-command";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

let root: string;
const at = "2026-12-01T00:00:00.000Z";
const clock = () => at;
const projectId = "repo";
const runId = "R00000001";
const operationId = "123e4567-e89b-42d3-a456-426614174000";
const proof = { bootstrap: async () => true };

beforeEach(async () => { root = await mkdtemp(join(await realpath(tmpdir()), "conductor-isolation-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it.each([false, true])("preserves role and manual contention across restart (role first: %s)", async roleFirst => {
  const dir = join(root, "state");
  const cwd = join(root, "worktree");
  await mkdir(cwd);
  await mkdir(join(root, ".conductor"));
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [
    { id: "verify", name: "Verify", line: "true", timeoutMinutes: 5, scope: null },
  ] }));
  const host = { runInTerminal: vi.fn(async () => "role"), readTerminal: vi.fn<(id: string) => Promise<string[]>>(async () => []),
    terminalAlive: async () => true, closeTerminal: async () => {} };
  const launchManual = vi.fn(async () => "manual");
  let terminated = false;
  const discovery = { available: () => true, launch: launchManual, find: async () => null,
    terminate: async () => {}, terminated: async () => terminated };
  const adapter = { orca: { host: { call: async () => ({ projects: [{ id: projectId, path: root, hostId: "local" }] }) } },
    listWorkspaces: async () => [{ id: "workspace", kind: "worktree", projectId, hostId: "local", path: cwd }] } as unknown as OrcaAdapter;
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  async function open() {
    const items = new WorkItems(dir, { stateRoot: root });
    const journal = new CommandResults(dir, () => Date.parse(at), root, undefined, proof);
    const store = new Store(dir);
    await store.load();
    const writer = new FactoryWriter(items, new EventLog(dir, { stateRoot: root }), clock);
    const runner = new CommandRunner(host, () => Date.parse(at), journal);
    const manual = createRunCommands({ adapter, store, items, results: journal, runner, writer, discovery,
      review: { trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; } } });
    const check = createRoleStartCheck({ store, commands: Object.assign(runner, { startAdmittedRole: createRoleCommandAdmission(items, journal, runner, true) }),
      settings: readFactorySettings, advance: async () => {}, now: () => Date.parse(at) });
    return { journal, store, manual, check };
  }
  let worker = await open();
  await worker.journal.initialize();
  const run = addTasks(createRun({ id: runId, mode: "team", workspaceId: "workspace", leadAgentId: "lead", title: "Role", now: at,
    factoryLink: { itemId: "W00000001", projectId, workstream: "checks", block: "team", reworkRound: 1 } }),
  [{ title: "Work", role: "tester" }], "lead", at).run;
  await worker.store.create({ ...run, itemId: null, roleStart: { tester: { kind: "condition", text: "ready", check: "command", command: "verify" } } });
  const menu = await worker.manual.menu({ runId });
  if (!menu.ok || !menu.menu.revision) throw new Error("Missing menu revision");
  const request = { runId, commandId: "verify", expectedRevision: menu.menu.revision, operationId };
  const evaluate = () => worker.check.evaluate(worker.store.get(runId)!, "tester", { path: cwd, projectRoot: root });
  if (roleFirst) {
    await evaluate();
    const original = worker.store.get(runId)!.startChecks!.tester!;
    expect(original.state).toBe("running");
    expect(host.runInTerminal).toHaveBeenCalledOnce();
    worker = await open();
    expect(await worker.manual.propose(request)).toMatchObject({ ok: false, error: { code: "busy" } });
    expect(worker.store.get(runId)!.startChecks!.tester).toEqual(original);
    expect(launchManual).not.toHaveBeenCalled();
    return;
  }
  expect(await worker.manual.propose(request)).toMatchObject({ ok: true });
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: true });
  await evaluate();
  const waiting = worker.store.get(runId)!.startChecks!.tester!;
  expect(isRoleAdmissionWaiting(waiting)).toBe(true);
  expect(waiting.tries).toBe(1);
  expect(host.runInTerminal).not.toHaveBeenCalled();
  const [manual] = await worker.journal.verifiedExecutions();
  const journalPath = join(dir, "command-results.json");
  const current = await readFile(journalPath);
  await writeFile(journalPath, "{}");
  worker = await open();
  await evaluate();
  expect(worker.store.get(runId)!.startChecks!.tester).toEqual(waiting);
  expect(await readFile(journalPath, "utf8")).toBe("{}");
  expect(host.runInTerminal).not.toHaveBeenCalled();
  await writeFile(journalPath, current);
  host.readTerminal.mockImplementation(async id => id === "manual" ? [`[conductor:cmd:${manual!.handle!.token}] exit 1`] : []);
  worker = await open();
  await worker.manual.recover();
  await evaluate();
  expect(worker.store.get(runId)!.startChecks!.tester).toEqual(waiting);
  expect(host.runInTerminal).not.toHaveBeenCalled();
  terminated = true;
  await worker.manual.recover();
  await evaluate();
  const admitted = worker.store.get(runId)!.startChecks!.tester!;
  const token = JSON.parse(admitted.token!);
  expect(token.handle.context.invocationId).toBe(JSON.parse(waiting.token!).admission.invocationId);
  expect(admitted.tries).toBe(1);
  expect(host.runInTerminal).toHaveBeenCalledOnce();
  host.readTerminal.mockImplementation(async id => id === "role" ? [`[conductor:cmd:${token.handle.token}] exit 0`] : []);
  await worker.check.poll(worker.store.get(runId)!, { path: cwd, projectRoot: root });
  expect(worker.store.get(runId)!.startChecks!.tester).toMatchObject({ state: "pass", tries: 1 });
});

it.each([
  ["named", false, false, false], ["inline", false, false, false], ["named", true, false, false],
  ["inline", true, false, false], ["inline", true, true, false], ["named", true, false, true], ["inline", true, false, true],
] as const)("isolates %s flow and manual execution (automated first: %s, distinct worktree: %s, receiptless: %s)", async (source, automatedFirst, distinct, receiptless) => {
  const dir = join(root, "state");
  const cwd = join(root, "worktree");
  const manualCwd = distinct ? join(root, "manual-worktree") : cwd;
  await mkdir(cwd);
  if (distinct) await mkdir(manualCwd);
  await mkdir(join(root, ".conductor"));
  const settings = defaultFactorySettings();
  settings.commands = [{ id: "verify", name: "Verify", line: "printf verified", timeoutMinutes: 5, scope: null }];
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: settings.commands }));
  const point = { x: 0, y: 0 };
  const flow = FlowSchema.parse({ version: 1, name: "Checks", color: "#123456", blocks: [
    { ...point, id: "start", kind: "start", title: "Start", sub: "" },
    { ...point, id: "check", kind: "command", title: "Check", mode: "run", onFail: "stop",
      ...(source === "named" ? { command: "verify" } : { oneOff: "printf verified" }) },
    { ...point, id: "end", kind: "end", title: "End", sub: "" },
  ], links: [{ id: "start-check", from: "start", to: "check", on: "next" }, { id: "ship", from: "check", to: "end", on: "next" }] });
  const project = { root, settings, flows: { checks: { flow } } };
  const recoverable = { authority: "fake-host", reserve: async () => ({ generation: "generation" }),
    launch: vi.fn<AutomatedRecoveryCapability["launch"]>(async () => {}),
    attest: vi.fn<AutomatedRecoveryCapability["attest"]>(async () => null) };
  const host = {
    runInTerminal: vi.fn(async () => "automated"),
    readTerminal: vi.fn<(id: string) => Promise<string[]>>(async () => []),
    terminalAlive: async () => true,
    closeTerminal: async () => {},
  };
  const launchManual = vi.fn(async () => "manual");
  let terminated = false;
  const discovery = { available: () => true, launch: launchManual, find: async () => null,
    terminate: async () => {}, terminated: async () => terminated };
  const adapter = {
    orca: { host: { call: async () => ({ projects: [{ id: projectId, path: root, hostId: "local" }] }) } },
    listWorkspaces: async () => [{ id: "workspace", kind: "worktree", projectId, hostId: "local", path: manualCwd }],
  } as unknown as OrcaAdapter;
  let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
  async function open() {
    const items = new WorkItems(dir, { stateRoot: root });
    const log = new EventLog(dir, { stateRoot: root });
    const writer = new FactoryWriter(items, log, clock);
    const state = new FactoryState(root, dir, { items, writer });
    const store = new Store(dir);
    await store.load();
    const results = new CommandResults(dir, () => Date.parse(at), root, undefined, proof, receiptless ? recoverable : undefined);
    const runner = new CommandRunner(host, () => Date.parse(at), results);
    const manual = createRunCommands({ adapter, store, items, results, runner, writer, discovery,
      review: { trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; } } });
    const commandAdmission: NonNullable<EngineDeps["commandAdmission"]> = async ({ item, effect }, lease, admission) => {
      if (effect.type !== "run-command") throw new Error("Expected command block");
      const claim = { kind: "engine" as const, itemId: item.id, effectId: effect.id, visit: effect.visit };
      if (admission.state !== "waiting") {
        const handle = await results.reconcileFlowReceipt(projectId, admission.invocationId, claim, lease);
        return handle ? { kind: "command", handle } : null;
      }
      try { await results.verifiedExecutions(lease); } catch { return null; }
      const inline = effect.source === "inline";
      const commandId = inline ? `inline:${effect.id}` : effect.command;
      const context: CommandContext = { projectId, invocationId: admission.invocationId, commandId,
        trigger: "block", actor: "conductor", resultPolicy: inline ? "exit-only" : "configured" };
      try { await results.prepareFlowDispatch(context, claim, cwd, lease, admission.state, inline); }
      catch (error) {
        if (error instanceof CommandRefused && error.code === "already-running") return null;
        throw error;
      }
      const scope = { path: cwd, projectRoot: root, context };
      const input = inline ? { ...scope, oneOff: effect.line } : { ...scope, commandId };
      if (receiptless) {
        await runner.dispatchRecoverableFlow(input, results.recoveryHandoff(context, claim, lease, admission.persistFence, () => true)!);
        return null;
      }
      const handle = await runner.startAdmittedFlow(input, {
        reserveTarget: target => results.reserveTarget(context, target, lease),
        dispatch: () => results.fenceFlowDispatch(context, claim, lease, { state: "waiting", persistFence: admission.persistFence }),
        authorized: () => true, accepted: handle => results.acceptFlowReceipt(context, handle, lease),
      });
      return { kind: "command", handle };
    };
    const engine = createEngine({ items, writer, state, project: async () => project, clock, commandAdmission,
      start: async () => { throw new Error("Unexpected launch outside admission"); },
      observe: createStageObserver({ runs: store, terminalAlive: host.terminalAlive, commands: runner }) });
    return { items, log, store, results, manual, engine };
  }
  let worker = await open();
  await worker.results.initialize();
  const item = await worker.items.create({ title: "Check", projectId, kind: "bug", source: "manual" }, at);
  const entered = step({ ...project, itemId: item.id, projectId, at }, null,
    { type: "enter", receiptId: "enter", workstream: "checks", block: "check", at });
  if (!entered.state) throw new Error("Missing entered command state");
  await worker.items.setFlowState(item.id, { ...entered.state, workspacePath: cwd }, entered.status, at,
    { expectedRevision: 0, openVisit: { workstream: "checks", stage: "check" } });
  await worker.store.create(createRun({ id: runId, mode: "team", workspaceId: "workspace", leadAgentId: "lead", title: "Checks", now: at,
    factoryLink: { itemId: item.id, projectId, workstream: "checks", block: "check", reworkRound: 1 } }));
  const journalPath = join(dir, "command-results.json");
  const backup = await readFile(journalPath);
  const menu = await worker.manual.menu({ runId });
  if (!menu.ok || !menu.menu.revision) throw new Error("Missing menu revision");
  const request = { runId, commandId: "verify", expectedRevision: menu.menu.revision, operationId };
  const settingsHost = vi.fn(async () => "settings");
  const settingsRunner = new CommandRunner({ ...host, runInTerminal: settingsHost }, () => Date.parse(at));
  const settingsManual = new ManualCommands(worker.results, settingsRunner, { recordOnce: async () => ({}) } as never, () => {}, () => Date.parse(at));
  const settingsRequest = { projectId, requestId: "settings-operation", command: settings.commands[0]!, cwd, resultPath: null,
    beforeLaunch: async () => true };
  if (receiptless) {
    await worker.engine.tick();
    expect(await worker.items.routeSnapshot(item.id)).toMatchObject({ launch: { admissionFence: expect.anything() } });
    expect((await worker.items.routeSnapshot(item.id))?.launch?.receipt).toBeUndefined();
    expect((await worker.items.get(item.id))?.flow?.pendingEffect?.started).toBeFalsy();
    expect(recoverable.launch).toHaveBeenCalledOnce();
    expect(host.runInTerminal).not.toHaveBeenCalled();
    worker = await open();
    const [active] = await worker.results.verifiedExecutions();
    const reconcile = () => worker.results.settleReceiptless(worker.items, active.context.invocationId, async () => {
      const config = await readFactorySettings(root);
      return config.ok ? config.revision : null;
    }, worker.engine.consumeRecovery);
    expect(await worker.manual.propose(request)).toMatchObject({ ok: false });
    expect(await reconcile()).toBe("unknown");
    await worker.engine.tick();
    expect(recoverable.launch).toHaveBeenCalledOnce();
    recoverable.attest.mockImplementation(async identity => ({ version: 1, identity, authority: recoverable.authority,
      startedAt: at, validUntil: "2026-12-01T00:01:00.000Z", proofId: "terminated", irrevocable: true,
      descendantsTerminated: true, processEvidence: { pid: 321, descendantPids: [322] },
      outcome: { kind: "result", result: { completedAt: at, exitCode: 0, durationMs: 42, timedOut: false } } }));
    expect(await reconcile()).toBe("settled");
    expect(await reconcile()).toBe("ineligible");
    await worker.engine.tick();
    expect(await worker.items.get(item.id)).toMatchObject({ status: "shipped" });
    expect(await worker.results.verifiedExecutions()).toEqual([]);
    expect((await worker.log.list({ itemId: item.id })).events.filter(event => event.kind === "command")).toEqual([
      expect.objectContaining({ action: "finished", data: expect.objectContaining({ recovered: true, durationMs: 42 }) }),
    ]);
    expect(recoverable.launch).toHaveBeenCalledOnce();
    expect(host.runInTerminal).not.toHaveBeenCalled();
    settingsManual.stop();
    return;
  }
  if (automatedFirst) {
    await worker.engine.tick();
    const active = (await worker.items.routeSnapshot(item.id))!;
    expect(active.launch?.receipt?.kind).toBe("command");
    worker = await open();
    if (distinct) {
      expect(await worker.manual.propose(request)).toMatchObject({ ok: true });
      expect(await pending!.decide(true, () => true)).toMatchObject({ ok: true });
      expect(host.runInTerminal).toHaveBeenCalledOnce();
      expect(launchManual).toHaveBeenCalledOnce();
      expect((await worker.results.verifiedExecutions()).map(entry => entry.cwd).sort()).toEqual([cwd, manualCwd].sort());
      settingsManual.stop();
      return;
    }
    expect(await worker.manual.propose(request)).toMatchObject({ ok: false, error: { code: "busy" } });
    await expect(settingsManual.runCommandManual(settingsRequest)).rejects.toMatchObject({ code: "already-running" });
    settingsManual.stop();
    expect(settingsHost).not.toHaveBeenCalled();
    expect(launchManual).not.toHaveBeenCalled();
    expect(host.runInTerminal).toHaveBeenCalledOnce();
    expect(await worker.items.routeSnapshot(item.id)).toEqual(active);
    return;
  }
  expect(await worker.manual.propose(request)).toMatchObject({ ok: true });
  expect(await pending!.decide(true, () => true)).toMatchObject({ ok: true });
  expect(launchManual).toHaveBeenCalledOnce();
  await expect(settingsManual.runCommandManual(settingsRequest)).rejects.toMatchObject({ code: "already-running" });
  settingsManual.stop();
  expect(settingsHost).not.toHaveBeenCalled();
  await worker.engine.tick();
  const waiting = (await worker.items.routeSnapshot(item.id))!;
  expect(waiting.launch?.admissionWait?.invocationId).toBeTruthy();
  expect(host.runInTerminal).not.toHaveBeenCalled();

  const [manual] = await worker.results.verifiedExecutions();
  const current = await readFile(journalPath);
  await writeFile(journalPath, backup);
  worker = await open();
  expect(await worker.manual.status({ runId })).toMatchObject({ ok: false, error: { code: "command-state-unavailable" } });
  await worker.engine.tick();
  expect(await worker.items.routeSnapshot(item.id)).toEqual(waiting);
  expect(await readFile(journalPath)).toEqual(backup);
  expect(host.runInTerminal).not.toHaveBeenCalled();

  await writeFile(journalPath, current);
  host.readTerminal.mockImplementation(async id => id === "manual" ? [`[conductor:cmd:${manual!.handle!.token}] exit 1`] : []);
  worker = await open();
  await worker.manual.recover();
  expect(await worker.manual.status({ runId })).toMatchObject({ ok: true, status: { state: "failed", exitCode: 1 } });
  expect((await worker.log.list({ itemId: item.id })).events).toContainEqual(expect.objectContaining({ kind: "command", action: "finished", runId,
    data: expect.objectContaining({ trigger: "manual", outcome: "failed" }) }));
  await worker.engine.tick();
  expect(await worker.items.routeSnapshot(item.id)).toEqual(waiting);
  expect(host.runInTerminal).not.toHaveBeenCalled();

  terminated = true;
  await worker.manual.recover();
  await worker.engine.tick();
  const admitted = (await worker.items.routeSnapshot(item.id))!;
  const receipt = admitted.launch?.receipt;
  if (receipt?.kind !== "command") throw new Error("Missing automatic command receipt");
  expect(receipt.handle.context?.invocationId).toBe(waiting.launch!.admissionWait!.invocationId);
  expect(host.runInTerminal).toHaveBeenCalledOnce();
  expect(admitted.item.flow?.clockFrom).toBe(waiting.item.flow?.clockFrom);
  host.readTerminal.mockImplementation(async id => id === "automated" ? [`[conductor:cmd:${receipt.handle.token}] exit 0`] : []);
  await worker.engine.tick();
  await worker.engine.tick();
  expect(await worker.items.get(item.id)).toMatchObject({ status: "shipped" });
  expect(host.runInTerminal).toHaveBeenCalledOnce();
  if (source === "inline") expect(await worker.results.lastResult(projectId, receipt.handle.context!.commandId)).toBeNull();
});
