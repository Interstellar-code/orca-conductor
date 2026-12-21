import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { createRun } from "../src/shared/collab";
import { createAppUnderTest } from "../src/worker/app-under-test";
import { CommandLaunchRejected } from "../src/worker/adapter";
import { CommandResults } from "../src/worker/command-results";
import { CommandRunner } from "../src/worker/commands";
import type { Store } from "../src/worker/store";

async function fixture() {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "ui-app-"));
  onTestFinished(() => rm(dir, { recursive: true, force: true }));
  await mkdir(join(dir, ".conductor"));
  await writeFile(join(dir, ".conductor/factory.json"), JSON.stringify({ version: 1,
    commands: [{ id: "serve", name: "App", line: "serve", timeoutMinutes: 1, resultFile: true }] }));
  let time = 0;
  const clock = () => time;
  const advance = (ms: number) => { time += ms; };
  const runs = ["A", "B", "C"].map(id => createRun({ id, leadAgentId: id, workspaceId: id, mode: "team", title: id, now: new Date(time).toISOString() }));
  for (const run of runs) {
    run.projectId = run.id === "C" ? "p2" : "p";
    await mkdir(join(dir, run.id));
  }
  const store = { dir, get: (id: string) => runs.find(run => run.id === id), lead: (id: string) => ({ path: join(dir, id) }) } as unknown as Store;
  const terminals = new Map<string, { path: string; token: string }>();
  const adapter = {
    runInTerminal: vi.fn(async (path: string, line: string) => {
      const token = line.match(/'([\da-f-]{36})'$/)?.[1];
      if (!token || !line.includes("started")) throw new Error("Missing invocation marker.");
      terminals.set(token, { path, token });
      return token;
    }),
    terminalStatus: vi.fn(async (handle: string) => {
      const term = terminals.get(handle);
      return term ? { handle, worktreePath: term.path, incarnationId: handle, verdict: "live" } : null;
    }),
    terminalAlive: vi.fn(async () => true),
    readTerminal: vi.fn(async (handle: string) => [`[conductor:cmd:${handle}] started`]),
    closeTerminal: vi.fn(async (handle: string) => { terminals.delete(handle); }),
  };
  const journal = new CommandResults(join(dir, "work"), clock, dir);
  const commandRunner = new CommandRunner(adapter, clock, journal);
  const app = { start: "serve", address: "http://localhost:3000", waitSeconds: 2 };
  const probe = vi.fn(async (_address: string) => terminals.size > 0);
  const log = vi.fn();
  const events = new Map<string, unknown>();
  const recordOnce = vi.fn(async (id, event) => { events.set(id, event); return event; });
  const resume = vi.fn();
  const restart = () => createAppUnderTest({ store, commandRunner, journal,
    settings: async project => ({ app: project === "p2" && app.address ? { ...app, address: "http://localhost:3001", start: "" } : app, root: dir }),
    probe, eventLog: { recordOnce }, clock, sleep: async ms => advance(ms), closed: async () => false, log, resume });
  return { dir, runs, adapter, journal, app, probe, events, advance, restart, service: restart(), resume, terminals, log };
}

it("retains the owned invocation past its command deadline, recovers and hands over only after confirmed stop", async () => {
  const f = await fixture();
  expect(await f.service.ensure("p", "A")).toEqual({ state: "ready", managed: true });
  expect(f.adapter.runInTerminal.mock.calls[0][0]).toBe(join(f.dir, "A"));
  expect(await f.service.ensure("p", "B")).toEqual({ state: "waiting", holder: "A" });
  f.advance(120000);
  const again = f.restart();
  expect(again.ready("A")).toBe(false);
  await again.poll();
  expect(again.ready("A")).toBe(true);
  expect(f.adapter.runInTerminal).toHaveBeenCalledTimes(1);
  expect((await f.journal.executions())[0]).toMatchObject({ phase: "accepted", context: { trigger: "uitest", actor: "conductor", resultPolicy: "exit-only" },
    claim: { worktree: join(f.dir, "A"), purpose: { type: "app" } } });
  f.runs[0].status = "closed";
  f.adapter.closeTerminal.mockImplementationOnce(async () => {});
  await again.poll();
  expect(f.log).toHaveBeenCalledWith(expect.stringContaining("unconfirmed"));
  expect(await again.ensure("p", "B")).toMatchObject({ state: "waiting" });
  const recovered = f.restart();
  await recovered.poll();
  expect(await f.journal.executions()).toEqual([]);
  expect(await recovered.ensure("p", "B")).toMatchObject({ state: "ready" });
  expect(f.adapter.runInTerminal.mock.calls[1][0]).toBe(join(f.dir, "B"));
  expect([...f.events.values()]).toMatchObject([{ action: "app-started" }, { action: "app-stopped" }, { action: "app-started" }]);
});

it.each(["no-start", "exited", "timeout", "busy"])("reports %s distinctly and leaves no terminal", async reason => {
  const f = await fixture();
  if (reason === "no-start") f.adapter.runInTerminal.mockRejectedValueOnce(new CommandLaunchRejected("rejected"));
  if (reason === "exited") f.adapter.readTerminal.mockImplementation(async id => [`[conductor:cmd:${id}] exit 2`]);
  if (reason === "timeout") f.probe.mockResolvedValue(false);
  if (reason === "busy") f.probe.mockResolvedValue(true);
  expect(await f.service.ensure("p", "A")).toEqual({ state: "failed", reason });
  expect(f.terminals.size).toBe(0);
  expect([...f.events.values()]).toMatchObject([{ action: "app-failed", data: { reason } }]);
  if (reason === "busy") expect(f.adapter.runInTerminal).not.toHaveBeenCalled();
  else expect(f.adapter.runInTerminal).toHaveBeenCalledOnce();
  if (reason === "timeout") expect(f.probe).toHaveBeenCalledTimes(4);
  const again = f.restart();
  await again.poll();
  // Automated advancement supplies the tester id, not permission to start a second invocation.
  expect(await again.ensure("p", "A", "tester")).toEqual({ state: "failed", reason });
  expect(f.resume).not.toHaveBeenCalled();
  expect(f.adapter.runInTerminal).toHaveBeenCalledTimes(reason === "busy" ? 0 : 1);
});

it.each([true, false])("recovers a missed health check on the same lock, managed=%s", async managed => {
  const f = await fixture();
  if (!managed) f.app.start = "";
  f.probe.mockImplementation(async () => !managed || f.terminals.size > 0);
  expect(await f.service.ensure("p", "A")).toEqual({ state: "ready", managed });
  const original = [...f.terminals.keys()];
  f.probe.mockResolvedValue(false);
  expect(await f.service.ensure("p", "A")).toEqual({ state: "failed", reason: "timeout" });
  expect(f.service.ready("A")).toBe(false);
  expect(await f.service.ensure("p", "B")).toEqual({ state: "waiting", holder: "A" });
  f.advance(60000);
  f.probe.mockResolvedValueOnce(false).mockResolvedValue(true);
  const again = f.restart();
  await again.poll();
  expect(f.resume).toHaveBeenCalledWith("A");
  expect(again.ready("A")).toBe(true);
  expect(JSON.parse(await readFile(join(f.dir, "uitest-lock/p.json"), "utf8")).failure).toBeUndefined();
  expect(f.adapter.closeTerminal).not.toHaveBeenCalled();
  expect([...f.terminals.keys()]).toEqual(original);
  expect(f.adapter.runInTerminal).toHaveBeenCalledTimes(managed ? 1 : 0);
  expect(await again.ensure("p", "B")).toEqual({ state: "waiting", holder: "A" });
});

it("locks external and unmanaged runs without stopping a responder or blocking another project", async () => {
  const f = await fixture();
  f.app.start = "";
  f.probe.mockResolvedValue(true);
  expect(await f.service.ensure("p", "A")).toEqual({ state: "ready", managed: false });
  expect(await f.service.ensure("p", "B")).toEqual({ state: "waiting", holder: "A" });
  f.app.address = "";
  expect(await f.service.ensure("p2", "C")).toEqual({ state: "not-managed" });
  expect(f.probe).toHaveBeenCalledTimes(1);
  f.runs[0].status = "closed";
  await f.service.poll();
  expect(f.service.ready("B")).toBe(true);
  expect(f.adapter.runInTerminal).not.toHaveBeenCalled();
  expect(f.adapter.closeTerminal).not.toHaveBeenCalled();
});

it("requires a startup marker on initial adoption", async () => {
  const f = await fixture();
  f.adapter.readTerminal.mockResolvedValue(["[conductor:cmd:another] started"]);
  await expect(f.service.ensure("p", "A")).rejects.toThrow("marker unavailable");
  expect(f.service.ready("A")).toBe(false);
  await expect(f.service.release("p", "A")).rejects.toThrow("marker unavailable");
  expect(f.adapter.closeTerminal).not.toHaveBeenCalled();
});

it("recovers a noisy verified incarnation after marker eviction and hands off after confirmed stop", async () => {
  const f = await fixture();
  await f.service.ensure("p", "A");
  f.adapter.readTerminal.mockResolvedValueOnce(Array(400).fill("request log"));
  const again = f.restart();
  await again.poll();
  expect(again.ready("A")).toBe(true);
  f.adapter.readTerminal.mockResolvedValueOnce(Array(400).fill("request log"));
  f.runs[0].status = "closed";
  await again.poll();
  expect(f.terminals.size).toBe(0);
  expect(await again.ensure("p", "B")).toMatchObject({ state: "ready" });
});

it.each(["failed stop", "slow probe"])("recovers a second project independently of a %s", async reason => {
  const f = await fixture();
  await f.service.ensure("p", "A");
  await f.service.ensure("p2", "C");
  let unblock!: () => void;
  const barrier = new Promise<void>(resolve => { unblock = resolve; });
  if (reason === "failed stop") {
    f.runs[0].status = "closed";
    f.adapter.closeTerminal.mockImplementationOnce(async () => {});
  } else f.probe.mockImplementation(async address => {
    if (address.endsWith("3000")) await barrier;
    return true;
  });
  const again = f.restart();
  const work = again.poll();
  try { await vi.waitFor(() => expect(f.resume).toHaveBeenCalledWith("C")); }
  finally { unblock(); await work; }
  expect(again.ready("C")).toBe(true);
  expect(await again.ensure("p", "B")).toMatchObject({ state: "waiting", holder: "A" });
});

it.each(["transport", "malformed", "partial", "identity", "worktree", "verdict"])("does not adopt or kill an app on %s uncertainty", async reason => {
  const f = await fixture();
  await f.service.ensure("p", "A");
  if (reason === "transport") f.adapter.terminalStatus.mockRejectedValue(new Error("unavailable"));
  if (reason === "malformed") f.adapter.readTerminal.mockResolvedValue([null] as unknown as string[]);
  if (reason === "partial") f.adapter.readTerminal.mockImplementation(async id => [`[conductor:cmd:${id}] started`, `[conductor:cmd:${id}] exit `]);
  if (["identity", "worktree", "verdict"].includes(reason)) f.adapter.terminalStatus.mockImplementation(async handle => ({ handle,
    worktreePath: join(f.dir, reason === "worktree" ? "B" : "A"), incarnationId: reason === "identity" ? "other" : handle,
    verdict: reason === "verdict" ? "unknown" : "live" }));
  const again = f.restart();
  await expect(again.ensure("p", "A")).rejects.toThrow();
  expect(again.ready("A")).toBe(false);
  await expect(again.release("p", "A")).rejects.toThrow();
  expect(f.adapter.closeTerminal).not.toHaveBeenCalled();
  expect(f.adapter.runInTerminal).toHaveBeenCalledTimes(1);
});

it("does not replay a dispatched invocation with no handle after restart", async () => {
  const f = await fixture();
  f.adapter.runInTerminal.mockRejectedValueOnce(new Error("lost reply"));
  await expect(f.service.ensure("p", "A")).rejects.toThrow();
  const again = f.restart();
  await expect(again.ensure("p", "A")).rejects.toThrow();
  expect(await again.ensure("p", "B")).toMatchObject({ state: "waiting" });
  expect(f.adapter.runInTerminal).toHaveBeenCalledTimes(1);
  expect(JSON.parse(await readFile(join(f.dir, "uitest-lock/p.json"), "utf8")).appReceipt.phase).toBe("dispatching");
});
