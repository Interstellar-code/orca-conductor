import { execFile, execFileSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandLaunchRejected, OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { CommandResults } from "../src/worker/command-results";
import { CommandRunner } from "../src/worker/commands";

vi.mock("node:child_process", { spy: true });

let projectRoot: string;
let path: string;
beforeEach(async () => {
  projectRoot = await mkdtemp(join(await realpath(tmpdir()), "conductor-command-"));
  path = join(projectRoot, "stage");
  await saveCommands(projectRoot, "printf root # inline comment\nexit 0");
  await saveCommands(path, "exit 73");
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(projectRoot, { recursive: true, force: true });
});

async function saveCommands(root: string, line: string) {
  await mkdir(join(root, ".conductor"), { recursive: true });
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [
    { id: "verify", name: "Verify", line, timeoutMinutes: 1 },
    { id: "scoped", name: "Scoped", line, scope: "support" },
  ] }));
}

function setup() {
  let now = 1_000;
  const adapter = {
    runInTerminal: vi.fn(async (_path: string, _line: string, _title: string) => "terminal-1"),
    readTerminal: vi.fn(async (_terminal: string): Promise<string[]> => []),
    terminalAlive: vi.fn(async (_terminal: string) => true),
    closeTerminal: vi.fn(async (_terminal: string) => {}),
  };
  return { adapter, advance: (ms: number) => { now += ms; }, runner: new CommandRunner(adapter, () => now) };
}

describe("CommandRunner", () => {
  it.each([0, 7])("runs the project-root command in the stage checkout and observes exit %i", async (exitCode) => {
    const { runner, adapter, advance } = setup();
    await saveCommands(projectRoot, `printf root # inline comment\ncd . && exit ${exitCode}`);
    const command = await runner.start({ path, projectRoot, commandId: "verify" });
    const [cwd, line, title] = adapter.runInTerminal.mock.calls[0]!;
    expect(title).toBe("Verify");
    const output = execFileSync("sh", ["-c", line], { cwd, encoding: "utf8" });
    expect(output.split("\n")[0]).toBe("root");
    expect(cwd).toBe(path);
    adapter.readTerminal.mockResolvedValue(output.trimEnd().split("\n"));
    advance(450);
    expect(await runner.poll(command)).toEqual({ exitCode, timedOut: false, durationMs: 450 });
    expect(adapter.closeTerminal.mock.calls).toEqual([["terminal-1"]]);
  });

  it("keeps running until its configured time limit and then closes without an exit code", async () => {
    const { runner, adapter, advance } = setup();
    const command = await runner.start({ path, projectRoot, commandId: "verify" });
    advance(59_999);
    expect(await runner.poll(command)).toBeNull();
    expect(adapter.closeTerminal).not.toHaveBeenCalled();
    advance(1);
    expect(await runner.poll(command)).toEqual({ exitCode: null, timedOut: true, durationMs: 60_000 });
    expect(adapter.closeTerminal.mock.calls).toEqual([["terminal-1"]]);
  });

  it.each(["missing", "scoped"])("refuses an unavailable command id (%s) before launching", async (commandId) => {
    const { runner, adapter } = setup();
    await expect(runner.start({ path, projectRoot, commandId, workstream: "development" })).rejects.toMatchObject({ code: "unknown-command", commandId });
    expect(adapter.runInTerminal).not.toHaveBeenCalled();
  });

  it("holds the admitted handoff through dispatch, host launch and durable receipt without reserving twice", async () => {
    const sequence: string[] = [];
    const adapter = { runInTerminal: vi.fn(async () => { sequence.push("host"); return "terminal"; }),
      readTerminal: vi.fn(async () => []), terminalAlive: vi.fn(async () => true), closeTerminal: vi.fn(async () => {}) };
    const reserve = vi.fn(async () => { sequence.push("reserve-again"); });
    const runner = new CommandRunner(adapter, () => 1000, { reserve });
    const context = { invocationId: "inv", projectId: "repo", commandId: "verify", actor: "user" as const,
      trigger: "manual" as const, resultPolicy: "exit-only" as const, runId: "R00000001", from: "runs" as const };
    const handle = await runner.startAdmitted({ path, projectRoot, commandId: "verify", context,
      checked: { id: "verify", name: "Frozen", line: "echo frozen", scope: null, timeoutMinutes: 1 } }, {
      dispatch: async () => { sequence.push("dispatch"); },
      authorized: () => true,
      accepted: async receipt => { expect(receipt.context).toEqual(context); sequence.push("accepted"); },
    });
    expect(handle.terminalId).toBe("terminal");
    expect(sequence).toEqual(["dispatch", "host", "accepted"]);
    expect(reserve).not.toHaveBeenCalled();
  });

  it.each(["registry", "recovery"] as const)("refuses host dispatch when %s proof is revoked after the durable fence", async (revoked) => {
    const { runner, adapter } = setup();
    let registry = true;
    let recovery = true;
    const context = { invocationId: "inv", projectId: "repo", commandId: "verify", actor: "user" as const,
      trigger: "manual" as const, resultPolicy: "exit-only" as const, runId: "R00000001", from: "runs" as const };
    await expect(runner.startAdmitted({ path, projectRoot, commandId: "verify", context,
      checked: { id: "verify", name: "Frozen", line: "echo frozen", scope: null, timeoutMinutes: 1 } }, {
      dispatch: async () => { if (revoked === "registry") registry = false; else recovery = false; },
      authorized: () => registry && recovery,
      accepted: async () => { throw new Error("Unexpected receipt"); },
    })).rejects.toMatchObject({ code: "launch-cancelled" });
    expect(adapter.runInTerminal).not.toHaveBeenCalled();
  });

  it("does not report admitted success when receipt persistence fails", async () => {
    const { runner, adapter } = setup();
    const context = { invocationId: "inv", projectId: "repo", commandId: "verify", actor: "user" as const,
      trigger: "manual" as const, resultPolicy: "exit-only" as const, runId: "R00000001", from: "runs" as const };
    await expect(runner.startAdmitted({ path, projectRoot, commandId: "verify", context,
      checked: { id: "verify", name: "Frozen", line: "echo frozen", scope: null, timeoutMinutes: 1 } }, {
      dispatch: async () => {}, authorized: () => true, accepted: async () => { throw new Error("receipt unavailable"); },
    })).rejects.toThrow("receipt unavailable");
    expect(adapter.runInTerminal).toHaveBeenCalledTimes(1);
  });

  it("runs a one-off command without resolving it as an id", async () => {
    const { runner, adapter } = setup();
    await runner.start({ path, projectRoot, oneOff: "printf one-off" });
    const [cwd, line] = adapter.runInTerminal.mock.calls[0]!;
    expect(execFileSync("sh", ["-c", line], { cwd, encoding: "utf8" }).split("\n")[0]).toBe("one-off");
  });

  it("closes a terminal that died before printing a marker without treating it as success or timeout", async () => {
    const { runner, adapter, advance } = setup();
    const command = await runner.start({ path, projectRoot, commandId: "scoped", workstream: "support" });
    adapter.terminalAlive.mockResolvedValue(false);
    advance(300);
    expect(await runner.poll(command)).toEqual({ exitCode: null, timedOut: false, durationMs: 300 });
    expect(adapter.closeTerminal.mock.calls).toEqual([["terminal-1"]]);
  });

  it("propagates an output transport failure but leaves a live command running for the next poll", async () => {
    const { runner, adapter } = setup();
    const command = await runner.start({ path, projectRoot, commandId: "verify" });
    adapter.readTerminal.mockRejectedValueOnce(new Error("output unavailable"));
    await expect(runner.poll(command)).rejects.toThrow("output unavailable");
    expect(adapter.closeTerminal).not.toHaveBeenCalled();
    adapter.readTerminal.mockResolvedValue(["[conductor:cmd:" + command.token + "] exit 0"]);
    expect(await runner.poll(command)).toMatchObject({ exitCode: 0, timedOut: false });
    expect(adapter.closeTerminal.mock.calls).toEqual([["terminal-1"]]);
  });

  it("rechecks authorization after loading command settings before launch", async () => {
    const { runner, adapter } = setup();
    await expect(runner.start({ path, projectRoot, commandId: "verify", beforeLaunch: async () => false })).rejects.toMatchObject({ code: "launch-cancelled" });
    expect(adapter.runInTerminal).not.toHaveBeenCalled();
  });

  it("returns a known exit even if terminal cleanup fails", async () => {
    const { runner, adapter } = setup();
    const command = await runner.start({ path, projectRoot, commandId: "verify" });
    adapter.readTerminal.mockResolvedValue(["[conductor:cmd:" + command.token + "] exit 0"]);
    adapter.closeTerminal.mockRejectedValue(new Error("close unavailable"));
    expect(await runner.poll(command)).toMatchObject({ exitCode: 0, timedOut: false });
  });

  it("returns timeout when output stays unreadable past the time limit", async () => {
    const { runner, adapter, advance } = setup();
    const command = await runner.start({ path, projectRoot, commandId: "verify" });
    adapter.readTerminal.mockRejectedValue(new Error("output unavailable"));
    advance(60_000);
    expect(await runner.poll(command)).toMatchObject({ exitCode: null, timedOut: true });
    expect(adapter.closeTerminal.mock.calls).toEqual([["terminal-1"]]);
  });
});

describe.skipIf(process.platform === "win32")("actual CLI launch failure classification", () => {
  const script = "printf fixture-shell-text\nexit 0";
  const safeRejection = "The Orca CLI could not start the command terminal.";
  const safeUncertainty = "Command launch outcome unknown; the terminal may still be running.";

  async function launch(cli: string, refused: boolean) {
    await saveCommands(projectRoot, script);
    const dir = join(projectRoot, "worker-state");
    await mkdir(dir, { mode: 0o700 });
    const results = new CommandResults(dir, () => 1000, projectRoot);
    const adapter = new OrcaAdapter({} as OrcaWorker, cli);
    const runner = new CommandRunner(adapter, () => 1000, results);
    const context = { invocationId: randomUUID(), projectId: "p", commandId: "verify",
      trigger: "block", actor: "conductor", resultPolicy: "exit-only" } as const;
    const start = runner.start({ path, projectRoot, commandId: "verify", context });
    await expect(start).rejects.toThrow(refused ? safeRejection : safeUncertainty);
    const thrown: unknown = await start.catch(error => error);
    expect(thrown instanceof CommandLaunchRejected).toBe(refused);
    const restarted = new CommandResults(dir, () => 2000, projectRoot);
    expect(await restarted.lastResult("p", "verify")).toMatchObject({
      outcome: refused ? "error" : "interrupted", exitCode: null, ok: false,
    });
    const next = { ...context, invocationId: randomUUID() };
    if (refused) {
      expect(await restarted.running("p", "verify")).toBeNull();
      await restarted.reserve(next);
      expect(await restarted.executions()).toMatchObject([{ context: next }]);
    } else {
      expect(await restarted.running("p", "verify")).not.toBeNull();
      await expect(restarted.reserve(next)).rejects.toMatchObject({ code: "already-running" });
    }
    const reason = thrown instanceof Error ? thrown.message : String(thrown);
    expect(reason).not.toContain("fixture-shell-text");
    expect(reason).not.toContain(projectRoot);
  }

  it.each(["no CLI configured", "absolute shim missing"])("%s cannot leave a durable duplicate guard", async scenario => {
    await launch(scenario === "no CLI configured" ? "" : join(projectRoot, "private-orca-path"), true);
  });

  it.skipIf(process.getuid?.() === 0)("an unreadable absolute shim cannot leave a durable duplicate guard", async () => {
    const cli = join(projectRoot, "private-orca-path");
    await writeFile(cli, "# fixture\n", { mode: 0o000 });
    await launch(cli, true);
  });

  it.each(["ENOENT", "EACCES"])("recognizes exact local spawn %s without using host JSON error codes", async code => {
    const cli = join(projectRoot, "orca-shim");
    await writeFile(cli, "# readable shim\n");
    vi.mocked(execFile).mockImplementationOnce((file, _args, _options, callback) => {
      if (!callback) throw new Error("Missing execFile callback.");
      callback(Object.assign(new Error(`${projectRoot} ${script}`), { code, syscall: `spawn ${file}`, path: file }), "", "");
      return {} as ChildProcess;
    });
    await launch(cli, true);
  });

  it.each([
    ["structured ENOENT", '{"ok":false,"error":{"code":"ENOENT","message":"fixture-shell-text"}}'],
    ["structured EACCES", '{"ok":false,"error":{"code":"EACCES","message":"fixture-shell-text"}}'],
    ["missing handle", '{"ok":true,"result":{"terminal":{}}}'],
    ["invalid reply", "fixture-shell-text"],
  ])("keeps a durable guard when a started Bash shim returns %s", async (_reason, reply) => {
    const cli = join(projectRoot, "readable-not-executable");
    const invoked = join(projectRoot, "shim-invoked");
    // Run the fixture via the real Bash adapter. Its reply is data and the saved test command is never executed here.
    await writeFile(cli, `touch '${invoked}'\nprintf '%s' '${reply}'`, { mode: 0o600 });
    await launch(cli, false);
    await expect(realpath(invoked)).resolves.toBe(invoked);
  });

  it.each([126, 127])("keeps a durable guard when the started Bash shim exits %i", async exitCode => {
    const cli = join(projectRoot, "readable-not-executable");
    const invoked = join(projectRoot, "shim-invoked");
    await writeFile(cli, `touch '${invoked}'\nexit ${exitCode}`, { mode: 0o600 });
    await launch(cli, false);
    await expect(realpath(invoked)).resolves.toBe(invoked);
  });

  it("does not turn a post-spawn timeout into a definitive refusal", async () => {
    const cli = join(projectRoot, "orca-shim");
    await writeFile(cli, "# readable shim\n");
    vi.mocked(execFile).mockImplementationOnce((_file, _args, options, callback) => {
      expect(options).toMatchObject({ timeout: 60_000 });
      if (!callback) throw new Error("Missing execFile callback.");
      callback(Object.assign(new Error(`${projectRoot} ${script}`), { killed: true, signal: "SIGTERM" as const, code: null }), "", "");
      return {} as ChildProcess;
    });
    await launch(cli, false);
  });
});

it("creates the command terminal in the requested worktree without focusing another workspace", async () => {
  const adapter = new OrcaAdapter({} as OrcaWorker);
  const cli = vi.spyOn(adapter, "runCli").mockResolvedValue({ terminal: { handle: "term_1" } });
  await expect(adapter.runInTerminal(path, "printf done", "Verify")).resolves.toBe("term_1");
  expect(cli).toHaveBeenCalledWith(["terminal", "create", "--worktree", `path:${path}`, "--title", "Verify", "--command", expect.stringContaining("printf done")], 60_000);
});
