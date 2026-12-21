import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { promisify } from "node:util";
import { build } from "esbuild";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { addTasks, createRun, upsertMember } from "../src/shared/collab";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import type { ShimRequest } from "../src/shared/ipc";
import { assignmentPrompt, evidenceInstructions } from "../src/shared/prompt";
import { TeamSchema } from "../src/shared/team";
import { UITEST_DEFAULTS } from "../src/shared/uitest";
import type { OrcaAdapter } from "../src/worker/adapter";
import { handleShim, initCollaboration } from "../src/worker/collab";
import { Store } from "../src/worker/store";

const now = "2026-12-19T00:00:00.000Z";
const id = "RDEADBEEF";
let root: string, store: Store;
const request = (terminalId: string, command: string, input: unknown) => handleShim({ command, input, terminalId, workspaceId: "ws", cwd: root, userDataPath: null });

beforeEach(async () => {
  root = await realpath(await mkdtemp("/tmp/evidence-cli-"));
  store = new Store(join(root, "data"));
  await store.load();
  const adapter = { orca: { log: vi.fn(), host: { call: async () => ({}) } }, learnProfile: vi.fn(), noteWorking: vi.fn(),
    listWorkspaces: async () => [], stateOf: () => null, send: async () => true } as unknown as OrcaAdapter;
  initCollaboration(adapter, store, async session => ({ team: session.team, source: "fixture" }), "agent-team", undefined, undefined,
    { settings: async () => ({ ok: true, settings: defaultFactorySettings() }), isLimited: () => null, appendEvent: vi.fn() },
    undefined, { ensure: async () => ({ state: "not-managed" }), ready: () => true, release: vi.fn(), poll: vi.fn() });
  const team = TeamSchema.parse({ version: 2, name: "Testing", mode: "team", lead: { agent: "omp" }, roles: [
    { name: "qa", agent: "omp", ui: { on: true, testers: ["orca-browser"] } }, { name: "dev", agent: "omp" },
  ] });
  await store.setLead({ terminalId: "lead", projectId: "project", projectName: "Project", workspaceId: "ws", path: root,
    team, source: { kind: "inline" }, mode: null, locked: "team", roles: [], brief: null, agentSessionId: null, createdAt: now, endedAt: null });
  let run = createRun({ id, leadAgentId: "lead", workspaceId: "ws", mode: "team", title: "Test", now });
  for (const terminalId of ["qa", "dev", "other"]) {
    const role = terminalId === "dev" ? "dev" : "qa";
    await store.setMember({ terminalId, leadTerminalId: "lead", role, agent: "omp", title: terminalId, createdAt: now,
      launchedFor: { runId: id, runCreatedAt: now, leadCreatedAt: now, launchId: terminalId }, uiLaunch: role === "qa" ? true : undefined });
    run = upsertMember(run, { role, agentId: terminalId, title: terminalId, task: "Test" }, now);
  }
  await store.create(addTasks(run, [{ title: "Test page", role: "qa" }], "lead", now).run);
  await writeFile(join(root, "shot.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

test("isolates launch identity and refuses legacy sharing in both directions", async () => {
  expect((await request("qa", "evidence", { action: "status" })).text).toContain("not managed");
  for (const caller of ["lead", "stranger"]) expect((await request(caller, "evidence", { action: "status" })).text).toContain("not part of an agent team");
  expect((await request("qa", "evidence", { text: "add shot.png" })).text).toContain("Usage: agent-team evidence");
  for (const tabs of [{ qa: "dev" }, { dev: "qa" }] as Record<string, string>[]) {
    await store.mutate(id, run => ({ ...run, tabs }));
    for (const caller of ["qa", "dev"]) for (const input of [{ action: "status" }, { action: "add", file: "x", label: "a", attempt: "x" }]) {
      expect(await request(caller, "evidence", input)).toMatchObject({ isError: true, text: "This role has no UI testing; ask the lead." });
    }
  }
});

test("transports the issued binding verbatim, rejects bad flags before socket and refuses stale payloads", async () => {
  const cli = join(root, "cli.cjs");
  await build({ entryPoints: ["src/cli/agent-team.ts"], outfile: cli, platform: "node", bundle: true });
  const requests: ShimRequest[] = [];
  const socket = join(root, "worker.sock");
  const server = createServer(connection => {
    let buffer = "";
    connection.setEncoding("utf8");
    connection.on("data", chunk => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      const message: ShimRequest = JSON.parse(buffer);
      requests.push(message);
      void handleShim(message).then(reply => connection.end(JSON.stringify(reply) + "\n"));
    });
  });
  server.listen(socket);
  await once(server, "listening");
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [cli, ...args], { cwd: root,
    env: { HOME: root, AGENT_TEAM_SOCKET: socket, ORCA_TERMINAL_HANDLE: "qa" } });
  try {
    await expect(run("evidence", "add", "shot.png", "--attempt", "x", "--label")).rejects.toMatchObject({ stderr: expect.stringContaining("Usage:") });
    expect(requests).toEqual([]);
    const claim = await request("qa", "task", { action: "claim", id: "T1" });
    const attempt = /UI attempt binding: (\S+)/.exec(claim.text)?.[1];
    expect(attempt, claim.text).toBeTruthy();
    const current = store.get(id)!;
    expect(assignmentPrompt(current, current.tasks[0])).toContain(attempt);
    const add = { action: "add", file: join(root, "shot.png"), label: "login page", attempt };
    const done = { action: "done", id: "T1", result: "Verified", attempt };
    for (const bad of [undefined, "wrong"]) {
      expect((await request("qa", "evidence", { ...add, attempt: bad })).isError).toBe(true);
      expect((await request("qa", "task", { ...done, attempt: bad })).isError).toBe(true);
    }
    expect((await request("other", "evidence", add)).isError).toBe(true);
    expect((await request("other", "task", done)).isError).toBe(true);
    expect(store.get(id)?.tasks[0].state).toBe("doing");
    expect((await run("evidence", "add", "shot.png", "--attempt", attempt!, "--label", "login page")).stdout).toContain("E1");
    expect(requests[0]).toEqual({ command: "evidence", input: add, terminalId: "qa", workspaceId: null, userDataPath: null, cwd: root, protocol: 2 });
    expect((await run("evidence", JSON.stringify(add))).stdout).toContain("E1");
    expect((await run("task", "done", "T1", "--attempt", attempt!, "--result", "Verified")).stdout).toContain("T1 is done");
    expect(requests.at(-1)?.input).toEqual(done);
    await expect(run("task", JSON.stringify(done))).rejects.toThrow();
    expect(requests.at(-1)?.input).toEqual(done);
  } finally { server.close(); }
});

test("a same-tab reassignment persists a new binding and fences both old payloads", async () => {
  const claim = () => request("qa", "task", { action: "claim", id: "T1" });
  const first = await claim();
  const original = store.get(id)!.tasks[0].uiAssignment!;
  expect(first.text).toContain(original.binding);
  expect((await request("qa", "task", { action: "release", id: "T1" })).isError).toBe(false);
  const next = await claim();
  const current = store.get(id)!.tasks[0].uiAssignment!;
  expect(next.text).toContain(current.binding);
  expect(current.binding).not.toBe(original.binding);
  expect(current.generation).toBe(original.generation + 1);
  expect((await request("qa", "evidence", { action: "add", file: join(root, "shot.png"), label: "old", attempt: original.binding })).isError).toBe(true);
  expect((await request("qa", "task", { action: "done", id: "T1", result: "old", attempt: original.binding })).isError).toBe(true);
  const saved = new Store(store.dir);
  await saved.load();
  expect(saved.get(id)?.tasks[0]).toMatchObject({ state: "doing", uiAssignment: current });
});

test("capture advice explains temporary paths and measured recording duration only when enabled", () => {
  const text = evidenceInstructions(UITEST_DEFAULTS);
  for (const phrase of ["orca screenshot", "screenshot PATH", "expires", "--failed", "--attempt", "at each step"]) expect(text).toContain(phrase);
  expect(text).not.toMatch(/--seconds|Jev/);
  expect(evidenceInstructions({ ...UITEST_DEFAULTS, evidence: { ...UITEST_DEFAULTS.evidence, recording: true } })).toContain("--seconds");
});
