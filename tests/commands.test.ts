import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { CommandRunner } from "../src/worker/commands";

let projectRoot: string;
let path: string;
beforeEach(async () => {
  projectRoot = await mkdtemp(join(tmpdir(), "conductor-command-"));
  path = join(projectRoot, "stage");
  await saveCommands(projectRoot, "printf root # inline comment\nexit 0");
  await saveCommands(path, "exit 73");
});
afterEach(async () => {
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

it("creates the command terminal in the requested worktree without focusing another workspace", async () => {
  const adapter = new OrcaAdapter({} as OrcaWorker);
  const cli = vi.spyOn(adapter, "runCli").mockResolvedValue({ terminal: { handle: "term_1" } });
  await expect(adapter.runInTerminal(path, "printf done", "Verify")).resolves.toBe("term_1");
  expect(cli).toHaveBeenCalledWith(["terminal", "create", "--worktree", `path:${path}`, "--title", "Verify", "--command", expect.stringContaining("printf done")], 60_000);
});
