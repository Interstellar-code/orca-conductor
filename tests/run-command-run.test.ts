import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { expect, it, vi } from "vitest";
import type { Run } from "../src/shared/collab";
import { runCommandStatusText } from "../src/shared/run-command";
import type { OrcaAdapter } from "../src/worker/adapter";
import { CommandResults, runAdmissionConflict } from "../src/worker/command-results";
import { CommandRunner, type CommandHandle } from "../src/worker/commands";
import type { FactoryWriter } from "../src/worker/factory-writer";
import { createRunCommands } from "../src/worker/run-command";
import type { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

it("records pending operations without reserving execution and retires only the matching proposal", async () => {
  const root = await mkdtemp(join(tmpdir(), "run-proposal-"));
  try {
    const journal = new CommandResults(join(root, "state"), Date.now, root, undefined, { bootstrap: async () => true });
    await journal.initialize();
    const status = { runId: "R00000001", invocationId: "operation-1", commandId: "verify", name: "Verify", from: "runs" as const,
      state: "pending-approval" as const, exitCode: null, durationMs: null, startedAt: null, terminalOpen: false, reason: null,
      reasonDetail: null, timeoutMinutes: 1, resultEvent: false };
    await journal.proposeRun("p", status);
    expect(await journal.verifiedExecutions()).toEqual([]);
    await expect(journal.proposeRun("p", { ...status, invocationId: "operation-2" })).rejects.toThrow();
    await journal.settleRunProposal(status.runId, "other", "declined");
    expect(await journal.verifiedRunStatus(status.runId)).toMatchObject({ invocationId: "operation-1", state: "pending-approval" });
    await journal.settleRunProposal(status.runId, status.invocationId, "expired");
    await journal.proposeRun("p", { ...status, invocationId: "operation-2" });
    await journal.settleRunProposal(status.runId, status.invocationId, "declined");
    expect(await journal.verifiedRunStatus(status.runId)).toMatchObject({ invocationId: "operation-2", state: "pending-approval" });
    await expect(journal.proposeRun("p", status)).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.skipIf(process.platform === "win32").each(["prepared", "dispatching", "launched", "started", "late-result"] as const)("retains a stranded lock after a %s crash until owner-assisted recovery", async stage => {
  const root = await mkdtemp(join(tmpdir(), "run-prepared-crash-"));
  const dir = join(root, "state");
  const source = fileURLToPath(new URL("../src/worker/command-results.ts", import.meta.url));
  const workItems = fileURLToPath(new URL("../src/worker/work-items.ts", import.meta.url));
  const writerSource = fileURLToPath(new URL("../src/worker/factory-writer.ts", import.meta.url));
  const eventSource = fileURLToPath(new URL("../src/worker/event-log.ts", import.meta.url));
  const exe = join(root, "child.cjs");
  const context = { projectId: "p", commandId: "verify", invocationId: "operation-1", trigger: "manual" as const,
    actor: "user" as const, runId: "R00000001", from: "runs" as const, resultPolicy: "exit-only" as const };
  const status = { runId: context.runId, invocationId: context.invocationId, commandId: context.commandId, name: "Verify", from: "runs" as const,
    state: "pending-approval" as const, exitCode: null, durationMs: null, startedAt: null, terminalOpen: false, reason: null,
    reasonDetail: null, timeoutMinutes: 1, resultEvent: false };
  await build({ stdin: { contents: `
    const { writeSync } = require("node:fs");
    const { spawnSync } = require("node:child_process");
    const { CommandResults } = require(${JSON.stringify(source)});
    const { WorkItems } = require(${JSON.stringify(workItems)});
    const { FactoryWriter } = require(${JSON.stringify(writerSource)});
    const { EventLog } = require(${JSON.stringify(eventSource)});
    const [dir, root, contextJson, statusJson, stage] = process.argv.slice(2);
    const context = JSON.parse(contextJson), status = JSON.parse(statusJson);
    const journal = new CommandResults(dir, Date.now, root, undefined, { bootstrap: async () => true });
    const items = new WorkItems(dir, { stateRoot: root });
    journal.initialize().then(() => items.withFlowLock(async (_save, lease) => {
      await journal.reserveRun(context, root, status, lease, { invocationId: context.invocationId, token: "token", line: "true", timeoutMinutes: 1 });
      if (stage !== "prepared") await journal.dispatch(context, lease);
      if (stage !== "prepared" && stage !== "dispatching") {
        const launched = spawnSync(process.execPath, ["-e", "process.exit(0)"]);
        if (launched.status !== 0) throw new Error("Fake host command failed to launch");
        await journal.acceptRun(context, { terminalId: "terminal", token: "token", line: "true", startedAt: Date.now(), timeoutMinutes: 1, context, keepTerminal: "on-fail" }, lease);
        if (stage === "started") {
          const writer = new FactoryWriter(items, new EventLog(dir, { stateRoot: root }), () => new Date().toISOString());
          await writer.recordOnce("crash-start", { kind: "command", action: "started", actor: "user", projectId: context.projectId,
            runId: context.runId, text: "Manual command started", data: { trigger: "manual", invocationId: context.invocationId } }, new Date().toISOString(), lease);
          await journal.revise(context.invocationId, row => { row.started = true; }, lease);
        }
      }
      writeSync(1, stage);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
    })).catch(error => { console.error(error); process.exitCode = 1; });
  `, resolveDir: dirname(source) }, bundle: true, platform: "node", format: "cjs", outfile: exe });
  const child = spawn(process.execPath, [exe, dir, root, JSON.stringify(context), JSON.stringify(status), stage], { stdio: ["ignore", "pipe", "inherit"] });
  const exited = once(child, "exit");
  try {
    await Promise.race([once(child.stdout, "data"), exited.then(() => { throw new Error("Child exited before reservation"); })]);
    child.kill("SIGKILL");
    await expect(exited).resolves.toEqual([null, "SIGKILL"]);
    const journal = new CommandResults(dir, Date.now, root, undefined, { bootstrap: async () => false });
    const items = new WorkItems(dir, { stateRoot: root });
    const changed = vi.fn();
    const recordOnce = vi.fn(async (..._args: Parameters<FactoryWriter["recordOnce"]>) => ({}));
    const launch = vi.fn();
    const discovery = { available: () => true, launch, find: vi.fn(), terminate: vi.fn(), terminated: vi.fn(async () => true),
      finalEvidence: vi.fn(async () => {
        if (stage === "late-result") {
          const independent = new CommandResults(dir, Date.now, root, undefined, { bootstrap: async () => false });
          await independent.finish(context, { exitCode: 7, timedOut: false, durationMs: 42 }, "failed");
        }
        return { kind: "absent" as const };
      }) };
    const runner = new CommandRunner({ closeTerminal: vi.fn(async () => {}), readTerminal: vi.fn(), terminalAlive: vi.fn(), runInTerminal: vi.fn() } as unknown as OrcaAdapter);
    const store = { readReservedRun: async () => ({ id: context.runId, status: "active" }) } as unknown as Store;
    const recovery = createRunCommands({ adapter: {} as OrcaAdapter, store, items, results: journal, changed,
      ...(stage !== "prepared" && { discovery, runner, writer: { recordOnce } as never }) });
    await expect(recovery.recover()).rejects.toThrow();
    await rm(join(dir, "work.lock"), { recursive: true });
    await recovery.recover();
    if (stage === "dispatching") {
      const view = await recovery.status({ runId: context.runId });
      if (!view.ok || !view.status) throw new Error("Missing worker status");
      expect(view.status.state).toBe("held");
      expect(runCommandStatusText(view.status)).toBe("This command is on hold until its previous process is confirmed stopped.");
      expect(await journal.verifiedExecutions()).toMatchObject([{ context, phase: "dispatching" }]);
      expect(launch).not.toHaveBeenCalled();
      return;
    }
    expect(await journal.verifiedExecutions()).toEqual([]);
    if (stage === "prepared") {
      expect(await journal.verifiedRunStatus(context.runId)).toMatchObject({ invocationId: context.invocationId, state: "expired" });
      expect(changed).toHaveBeenCalledOnce();
    } else {
      await recovery.recover();
      const outcome = stage === "late-result" ? "failed" : "interrupted";
      expect(await journal.verifiedRunStatus(context.runId)).toMatchObject({ invocationId: context.invocationId, state: outcome, resultEvent: true });
      const ends = recordOnce.mock.calls.filter(([, event]) => event.action === "finished");
      expect(ends).toHaveLength(1);
      expect(ends[0]![1]).toMatchObject({ data: { outcome } });
      expect(launch).not.toHaveBeenCalled();
    }
    await expect(journal.proposeRun("p", status)).rejects.toThrow();
    await journal.proposeRun("p", { ...status, invocationId: "operation-2" });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited.catch(() => {});
    await rm(root, { recursive: true, force: true });
  }
});

it("retires only a dead owner's provably unsent reservation after restart", async () => {
  const root = await mkdtemp(join(tmpdir(), "run-prepared-"));
  try {
    const items = new WorkItems(join(root, "state"), { stateRoot: root });
    const journal = new CommandResults(join(root, "state"), Date.now, root, undefined, { bootstrap: async () => true });
    await journal.initialize();
    const context = { projectId: "p", commandId: "verify", invocationId: "operation-1", trigger: "manual" as const,
      actor: "user" as const, runId: "R00000001", from: "runs" as const, resultPolicy: "exit-only" as const };
    const status = { runId: context.runId, invocationId: context.invocationId, commandId: context.commandId, name: "Verify", from: "runs" as const,
      state: "pending-approval" as const, exitCode: null, durationMs: null, startedAt: null, terminalOpen: false, reason: null,
      reasonDetail: null, timeoutMinutes: 1, resultEvent: false };
    await items.withFlowLock(async (_save, lease) => {
      if (!lease) throw new Error("Missing lease");
      await journal.reserveRun(context, root, status, lease, { invocationId: context.invocationId, token: "token", line: "true", timeoutMinutes: 1 });
    });
    await journal.revise(context.invocationId, row => { row.owner = 31_999_999; });
    const changed = vi.fn();
    const recovery = createRunCommands({ adapter: {} as OrcaAdapter, store: {} as Store, items,
      results: new CommandResults(join(root, "state"), Date.now, root, undefined, { bootstrap: async () => false }), changed });
    await recovery.recover();
    expect(await journal.verifiedExecutions()).toEqual([]);
    expect(await journal.verifiedRunStatus(context.runId)).toMatchObject({ invocationId: context.invocationId, state: "expired" });
    expect(changed).toHaveBeenCalledOnce();
    await expect(journal.proposeRun("p", status)).rejects.toThrow();
    await journal.proposeRun("p", { ...status, invocationId: "operation-2" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

it("settles a later run before reporting an earlier run's termination failure", async () => {
  const root = await mkdtemp(join(tmpdir(), "run-recovery-isolation-"));
  try {
    const dir = join(root, "state");
    const items = new WorkItems(dir, { stateRoot: root });
    const results = new CommandResults(dir, Date.now, root, undefined, { bootstrap: async () => true });
    await results.initialize();
    const [first, second] = ["R00000001", "R00000002"] as const;
    for (const runId of [first, second]) {
      const cwd = join(root, runId);
      await mkdir(cwd);
      const context = { invocationId: runId, projectId: "p", commandId: "verify", runId,
        trigger: "manual", actor: "user", from: "runs", resultPolicy: "exit-only" } as const;
      const status = { runId, invocationId: runId, commandId: "verify", name: "Verify", from: "runs", state: "pending-approval",
        exitCode: null, durationMs: null, startedAt: null, terminalOpen: false, reason: null, reasonDetail: null,
        timeoutMinutes: 1, resultEvent: false } as const;
      await results.proposeRun("p", status);
      await items.withFlowLock(async (_save, lease) => {
        if (!lease) throw new Error("Missing flow lease");
        const identity = { invocationId: runId, token: runId, line: "true", timeoutMinutes: 1 };
        await results.reserveRun(context, cwd, status, lease, identity);
        await results.dispatch(context, lease);
        await results.acceptRun(context, { terminalId: runId, token: identity.token, line: identity.line,
          startedAt: Date.now(), timeoutMinutes: 1, context, keepTerminal: "on-fail" }, lease);
      });
    }
    const store = { readReservedRun: async (id: string) => ({ id, status: "closed" }) } as unknown as Store;
    const runner = new CommandRunner({ closeTerminal: async () => {} } as unknown as OrcaAdapter);
    const discovery = { available: () => true, find: vi.fn(), launch: vi.fn(), terminated: async () => true,
      terminate: async ({ invocationId }: { invocationId: string }) => {
        if (invocationId === first) throw new Error("host unavailable");
      } };
    const recovery = createRunCommands({ adapter: {} as OrcaAdapter, store, items, results, runner, discovery,
      writer: { recordOnce: vi.fn(async () => ({})) } as never });
    await expect(recovery.recover()).rejects.toThrow("host unavailable");
    expect(await results.verifiedRunStatus(first)).toMatchObject({ state: "running", resultEvent: false });
    expect(await results.verifiedRunStatus(second)).toMatchObject({ state: "cancelled", resultEvent: true, terminalOpen: false });
    expect(await results.verifiedExecutions()).toMatchObject([{ context: { runId: first }, phase: "closing" }]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each(["passed", "timed-out", "stop", "interrupted", "late-result", "final-result"] as const)("discovers an exact host-created execution and recovers %s without replay", async outcome => {
  const root = await mkdtemp(join(tmpdir(), "run-discovery-"));
  try {
    await mkdir(join(root, ".conductor"));
    const cwd = join(root, "worktree");
    await mkdir(cwd);
    await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [{ id: "verify", name: "Verify", line: "true", timeoutMinutes: 1 }] }));
    let run = { id: "R00000001", status: "active", projectId: "p", workspaceId: "w" } as Run;
    const adapter = { orca: { host: { call: async () => ({ projects: [{ id: "p", path: root, hostId: "local" }] }) } },
      listWorkspaces: async () => [{ id: "w", projectId: "p", hostId: "local", kind: "worktree", path: cwd }] } as unknown as OrcaAdapter;
    const store = { readReservedRun: async () => run, withActiveRun: async (_id: string, work: (value: Run) => unknown) => work(run) } as unknown as Store;
    const items = new WorkItems(join(root, "state"), { stateRoot: root });
    const results = new CommandResults(join(root, "state"), Date.now, root, undefined, { bootstrap: async () => true });
    await results.initialize();
    const host = { runInTerminal: vi.fn(), readTerminal: vi.fn(), terminalAlive: vi.fn(), closeTerminal: vi.fn() };
    const runner = new CommandRunner(host as unknown as OrcaAdapter);
    const recordOnce = vi.fn(async (..._args: Parameters<FactoryWriter["recordOnce"]>) => ({}));
    const writer = { recordOnce } as never;
    let pending: Parameters<NonNullable<Parameters<typeof createRunCommands>[0]["review"]>["enqueue"]>[0] | undefined;
    let created: CommandHandle | undefined;
    const context = { invocationId: "123e4567-e89b-42d3-a456-426614174000", projectId: "p", commandId: "verify",
      trigger: "manual", actor: "user", runId: run.id, from: "report", resultPolicy: "exit-only" } as const;
    const finalEvidence = vi.fn<NonNullable<NonNullable<Parameters<typeof createRunCommands>[0]["discovery"]>["finalEvidence"]>>();
    finalEvidence.mockResolvedValue({ kind: "unknown" });
    const discovery = { available: () => true, finalEvidence, launch: vi.fn(async (identity: { invocationId: string; token: string }) => {
      created = { terminalId: "terminal", token: identity.token, line: "true", startedAt: Date.now(), timeoutMinutes: 1, context, keepTerminal: "on-fail" };
      throw new Error("host created terminal before transport failure");
    }), find: vi.fn(async () => created), terminate: vi.fn(async () => {}), terminated: vi.fn(async () => false) };
    const service = createRunCommands({ adapter, store, items, results, runner, writer, discovery,
      review: { trusted: () => true, generation: () => 1, enqueue: snapshot => { pending = snapshot; return true; } } });
    const menu = await service.menu({ runId: run.id });
    if (!menu.ok || !menu.menu.revision) throw new Error("Missing revision");
    await service.propose({ runId: run.id, commandId: "verify", expectedRevision: menu.menu.revision, operationId: context.invocationId }, "report");
    expect(await pending!.decide(true, () => true)).toMatchObject({ ok: false, code: "command-state-unavailable" });
    const [fenced] = await results.verifiedExecutions();
    expect(fenced).toMatchObject({ phase: "dispatching", runIdentity: { invocationId: context.invocationId, token: created!.token } });
    const statusText = async (worker: typeof service) => {
      const view = await worker.status({ runId: run.id });
      if (!view.ok || !view.status) throw new Error("Missing worker status");
      return runCommandStatusText(view.status);
    };
    const heldText = "This command is on hold until its previous process is confirmed stopped.";
    expect(await statusText(service)).toBe(heldText);
    const reopened = new CommandResults(join(root, "state"), Date.now, root, undefined, { bootstrap: async () => false });
    const changed = vi.fn();
    const recovery = createRunCommands({ adapter, store, items, results: reopened, runner, writer, discovery, changed });
    discovery.find.mockResolvedValueOnce(undefined);
    await recovery.recover();
    expect(await statusText(recovery)).toBe(heldText);
    for (const forged of [{ token: "forged" }, { line: "false" }, { timeoutMinutes: 2 }, { keepTerminal: undefined },
      { context: { ...context, from: "runs" as const } },
      { resultLocator: { base: root, segments: ["x"], dev: "1", ino: "1", baseDev: "1", baseIno: "1" } }]) {
      discovery.find.mockResolvedValueOnce({ ...created!, ...forged });
      await recovery.recoverEvents();
      expect((await reopened.verifiedExecutions())[0]?.handle).toBeUndefined();
      expect(host.readTerminal).not.toHaveBeenCalled();
      expect(await statusText(recovery)).toBe(heldText);
    }
    await recovery.recoverEvents();
    await recovery.recoverEvents();
    expect(await reopened.verifiedExecutions()).toMatchObject([{ phase: "accepted", started: true, handle: created }]);
    expect(await statusText(recovery)).toBe(`Running Verify in ${run.id}'s worktree…`);
    expect(changed).toHaveBeenCalledOnce();
    expect(discovery.launch).toHaveBeenCalledOnce();
    expect(host.runInTerminal).not.toHaveBeenCalled();
    host.readTerminal.mockResolvedValue([]);
    host.terminalAlive.mockResolvedValue(true);
    if (outcome === "interrupted" || outcome === "late-result" || outcome === "final-result") {
      await reopened.revise(context.invocationId, row => { row.owner = 31_999_999; });
      await recovery.recover();
      const [held] = await reopened.verifiedExecutions();
      expect(held?.phase).toBe("closing");
      expect(held?.result).toBeUndefined();
      finalEvidence.mockResolvedValue({ kind: "absent" });
      await recovery.recover();
      expect(await reopened.verifiedRunStatus(run.id)).toMatchObject({ state: "running" });
      discovery.terminated.mockResolvedValue(true);
      if (outcome === "final-result") finalEvidence.mockResolvedValue({ kind: "result", result: { exitCode: 7, timedOut: false, durationMs: 42 } });
      if (outcome === "late-result") finalEvidence.mockImplementationOnce(async () => {
        await reopened.finish(context, { exitCode: 7, timedOut: false, durationMs: 42 }, "failed");
        return { kind: "absent" };
      });
      await recovery.recover();
      await recovery.recover();
      const settled = outcome === "interrupted" ? outcome : "failed";
      expect(await reopened.verifiedRunStatus(run.id)).toMatchObject({ state: settled, resultEvent: true });
      expect(await reopened.verifiedExecutions()).toEqual([]);
      const end = recordOnce.mock.calls.filter(([, event]) => event.action === "finished");
      expect(end).toHaveLength(1);
      expect(end[0]![1]).toMatchObject({ data: { outcome: settled } });
      expect(host.readTerminal).not.toHaveBeenCalled();
      expect(discovery.launch).toHaveBeenCalledOnce();
      return;
    }
    if (outcome === "stop") {
      run = { ...run, status: "closed" };
      discovery.terminate.mockRejectedValueOnce(new Error("host unavailable"));
      await expect(recovery.recover()).rejects.toThrow("host unavailable");
      const again = new CommandResults(join(root, "state"), Date.now, root, undefined, { bootstrap: async () => false });
      const [held] = await again.verifiedExecutions();
      expect(held?.phase).toBe("closing");
      expect(runAdmissionConflict(held!, "p", "verify", "R00000002", join(root, "another"))).toBe("held");
    } else await reopened.finish(context, { exitCode: outcome === "passed" ? 0 : null, timedOut: outcome === "timed-out", durationMs: 42 }, outcome);
    discovery.terminated.mockResolvedValue(true);
    host.closeTerminal.mockRejectedValueOnce(new Error("close unavailable"));
    await recovery.recover();
    expect(await reopened.verifiedExecutions()).toMatchObject([{ phase: "closing", result: { outcome: outcome === "stop" ? "cancelled" : outcome } }]);
    expect(host.closeTerminal).toHaveBeenCalledOnce();
    await recovery.recover();
    expect(host.closeTerminal).toHaveBeenCalledTimes(2);
    expect(await reopened.verifiedExecutions()).toEqual([]);
    expect(changed.mock.calls.length).toBeGreaterThan(1);
    const published = changed.mock.calls.length;
    await recovery.recover();
    expect(changed).toHaveBeenCalledTimes(published);
    expect(discovery.launch).toHaveBeenCalledOnce();
  } finally { await rm(root, { recursive: true, force: true }); }
});
