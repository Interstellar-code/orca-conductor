// Installed Conductor versions share state but listen at different endpoints.
import { execFileSync, fork, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { connect, createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createRun } from "../src/shared/collab";
import type { ShimResponse } from "../src/shared/ipc";
import { currentFile, dataDir, otherVersions, rootKey, socketPath, versionsFolder } from "../src/shared/paths";
import { checkTeam } from "../src/shared/team";
import type { FactoryEventPage, RunDetail, WorkItemSummary, WorkItemView } from "../src/shared/views";
import { listenWhenFree } from "../src/worker/listen";
import { Store } from "../src/worker/store";

let base: string;
const children = new Set<ChildProcess>();
async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, "exit", { signal: AbortSignal.timeout(3_000) });
  if (child.connected) child.disconnect();
  else child.kill();
  try {
    await exit;
  } finally {
    children.delete(child);
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  }
}
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(process.platform === "win32" ? tmpdir() : "/tmp", "cu-")));
});
afterEach(async () => {
  await Promise.all([...children].map(stop));
  rmSync(base, { recursive: true, force: true });
});

const hash = (digit: string) => digit.repeat(64);

describe("the state folder", () => {
  it("is one for every version Orca installs, and a folder of its own for any other plugin folder", () => {
    const parent = "/Users/me/Library/Application Support/orca/plugins/duegin.conductor";
    expect(versionsFolder(`${parent}/${hash("a")}`, "darwin")).toBe(parent);
    expect(dataDir(`${parent}/${hash("a")}`, "darwin")).toBe(dataDir(`${parent}/${hash("b")}`, "darwin"));
    for (const checkout of ["/Users/me/project", "/Users/me/project/duegin.conductor", parent.replace("conductor", "ensemble")]) {
      expect(versionsFolder(`${checkout}/${hash("a")}`, "darwin")).toBeNull();
      expect(dataDir(`${checkout}/${hash("a")}`, "darwin")).not.toBe(dataDir(`${checkout}/${hash("b")}`, "darwin"));
    }
    expect(versionsFolder(`${parent}/${hash("A")}`, "darwin")).toBeNull();
    const win = "C:\\Users\\Me\\AppData\\Roaming\\orca\\plugins\\DueGin.Conductor";
    expect(versionsFolder(`${win}\\${hash("c")}`, "win32")).toBe(win);
    expect(dataDir(`${win}\\${hash("c")}`, "win32")).toBe(dataDir(`${win.toLowerCase()}\\${hash("d")}`, "win32"));
  });

  it("finds the other versions installed beside this one", () => {
    const parent = join(base, "plugins", "duegin.conductor");
    for (const name of [hash("a"), hash("b"), ".install-provenance", "current"]) mkdirSync(join(parent, name), { recursive: true });
    expect(otherVersions(join(parent, hash("b")))).toEqual([join(parent, hash("a"))]);
    for (const checkout of [join(base, "checkout"), join(base, "duegin.conductor"), join(base, "plugins", "duegin.ensemble")]) {
      for (const digit of ["a", "b"]) mkdirSync(join(checkout, hash(digit)), { recursive: true });
      expect(otherVersions(join(checkout, hash("a")))).toEqual([]);
    }
  });
});

const write = (file: string, value: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, value);
};
const text = (file: string) => readFileSync(file, "utf8");

describe("atomic persistence", () => {
  it.each(["index", "run"] as const)("does not overwrite or remove a linked temporary collision while saving the %s", async (kind) => {
    const store = new Store(join(base, "state"));
    await store.load();
    const target = join(base, "legacy.json");
    const previous = '{"id":"RLEGACY"}\n';
    writeFileSync(target, previous);
    const file = kind === "index" ? join(store.dir, "index.json") : join(store.dir, "runs", "RTEST.json");
    const timestamp = 123456789;
    const tmp = `${file}.${process.pid}.${timestamp}.tmp`;
    mkdirSync(dirname(tmp), { recursive: true });
    linkSync(target, tmp);
    const clock = vi.spyOn(Date, "now").mockReturnValue(timestamp);
    try {
      const writing = kind === "index" ? store.updateIndex(() => {}) : store.create(createRun({
        id: "RTEST", leadAgentId: "term_lead", workspaceId: "test", title: "Test", mode: "team", now: "2026-01-01T00:00:00Z",
      }));
      await expect(writing).rejects.toMatchObject({ code: "EEXIST" });
    } finally {
      clock.mockRestore();
    }
    expect(existsSync(file)).toBe(false);
    expect(text(tmp)).toBe(previous);
    expect(text(target)).toBe(previous);
    expect(lstatSync(target).nlink).toBe(2);
  });
});

// Separate processes exercise genuine activation and publication, not two copies of worker globals in one process.
describe.skipIf(process.platform === "win32")("Conductor activation and replacement", () => {
  let bundleDir: string;
  let fixturePath: string;
  let workspace: string;
  let home: string;
  let teamFile: string;
  let sequence: number;
  const version = (digit: string) => join(base, "plugins", "duegin.conductor", hash(digit));
  const endpoint = (root: string) => socketPath(root, process.platform, home);
  const args = { title: "Todo", goal: "A todo list", requirements: ["three items"], acceptance: ["three lines"] };
  const assignments = [{ role: "writer", agentId: "term_writer" }, { role: "checker", agentId: "term_checker" }];

  beforeAll(async () => {
    bundleDir = mkdtempSync(join(tmpdir(), "cu-bundle-"));
    fixturePath = join(bundleDir, "host.mjs");
    // A test-only entry: it re-exports the worker and the store classes, so the fixture holds the very
    // classes the worker uses. No production seam, and no way to reach a write handler.
    const entry = join(bundleDir, "entry.ts");
    writeFileSync(entry, [
      `export { default, deactivate } from ${JSON.stringify(join(__dirname, "../src/worker/main.ts"))};`,
      `export { WorkItems } from ${JSON.stringify(join(__dirname, "../src/worker/work-items.ts"))};`,
      `export { EventLog } from ${JSON.stringify(join(__dirname, "../src/worker/event-log.ts"))};`,
      `export { acquireWorkLock } from ${JSON.stringify(join(__dirname, "../src/worker/work-lock.ts"))};`,
      "",
    ].join("\n"));
    await build({
      entryPoints: [entry], outfile: join(bundleDir, "worker.mjs"),
      bundle: true, platform: "node", format: "esm", target: "node20", logLevel: "silent",
      banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    });
    writeFileSync(fixturePath, `
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { Server } from "node:net";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
const [workerFile, path, cliPath, events, fault] = process.argv.slice(2);
if (fault === "folder") {
  const mkdir = fs.mkdirSync;
  const stateRoot = join(process.env.HOME, ".orca-conductor");
  let visits = 0;
  fs.mkdirSync = (dir, ...args) => {
    if (dir === stateRoot && ++visits === 2) throw Object.assign(new Error("refused socket folder"), { code: "EACCES" });
    return mkdir(dir, ...args);
  };
  syncBuiltinESMExports();
}
if (fault === "bind") {
  Server.prototype.listen = function () {
    queueMicrotask(() => this.emit("error", Object.assign(new Error("terminal bind failure"), { code: "EACCES" })));
    return this;
  };
}
const { default: activate, deactivate, WorkItems, EventLog, acquireWorkLock } = await import(pathToFileURL(workerFile));
const api = new Map(), hooks = new Map(), commands = new Map(), eventsOn = new Map();
const register = (map) => (name, fn) => {
  map.set(name, fn);
  return { dispose() { map.delete(name); } };
};
const logs = [], launches = [], processing = new Set(), posted = [];
// The worker's own store instances: wrap the two read methods before activation, then capture "this" when the
// fixture's first api.items / api.events call runs them. No production seam, and no write handler either.
let stores = null;
const capture = (prototype, method, key) => {
  const read = prototype[method];
  prototype[method] = async function (...args) {
    stores = { ...stores, [key]: this };
    return read.apply(this, args);
  };
};
capture(WorkItems.prototype, "all", "workItems");
capture(EventLog.prototype, "list", "eventLog");
const held = new Map();
let barrier = null;
const armBarrier = () => {
  if (!barrier) return;
  const { gate, file: target } = barrier;
  barrier = null;
  // An append reads its month before it takes the lock, so it is stopped where it opens the file to write its row.
  const name = target.endsWith(".jsonl") ? "open" : "readFile";
  const original = fs.promises[name];
  fs.promises[name] = async (file, ...rest) => {
    if (String(file).endsWith(target)) {
      fs.promises[name] = original;
      syncBuiltinESMExports();
      fs.writeFileSync(gate + ".held", "");
      const deadline = Date.now() + 5000;
      while (!fs.existsSync(gate + ".go") && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return original(file, ...rest);
  };
  syncBuiltinESMExports();
};
const workspaceId = "project::" + path;
const host = {
  api: { major: 1, minor: 9 },
  host: { has: () => true, call: async (method) => {
    if (method === "project.list") return { projects: [{ id: "project", name: String(process.pid), kind: "folder", hostId: "local", path }] };
    if (method === "workspace.list") return { workspaces: [{ id: workspaceId, path, projectId: "project" }] };
    if (method === "workspace.readContext") return { workspaceId, branch: "test", displayName: "Fixture", terminals: launches.map(({ terminalId }) => ({ id: terminalId })) };
    if (method === "agents.list") return { agents: [] };
    if (method === "settings.get") return { settings: {} };
    return {};
  } },
  commands: { register: register(commands) },
  events: { on: register(eventsOn) },
  hooks: { on: register(hooks) },
  panels: { handle: register(api), post: (name, payload) => { posted.push({ name, payload }); } },
  storage: { get: async () => null, set: async () => {} },
  settings: { get: async () => null },
  log(message) { logs.push(message); },
};
const scan = setInterval(() => {
  for (const file of fs.readdirSync(events).filter((file) => file.endsWith(".json"))) {
    if (processing.has(file)) continue;
    processing.add(file);
    void (async () => {
      const input = JSON.parse(fs.readFileSync(join(events, file), "utf8"));
      const { agent, terminalId, prompt, args } = input;
      const command = agent + " '" + prompt.replaceAll("'", "'\\\\''") + "'";
      const launched = await hooks.get("agent.launch.before")({ agent, terminalId, workspaceId, command, env: {} }, (event) => event);
      await hooks.get("agent.prompt.before")({ agent, terminalId, prompt: prompt.slice(prompt.indexOf("\\n") + 1), inputKind: "user" }, (event) => event);
      if (launched.command.includes("[conductor:")) throw new Error("launch hook did not consume the marker");
      launches.push({ agent, terminalId, args });
      fs.writeFileSync(join(events, file + ".ack"), "");
    })().catch((error) => { logs.push(String(error.stack ?? error)); });
  }
}, 10);
let status = "starting";
void activate(host, { cliPath }).then(() => { status = "ready"; }, (error) => { status = String(error); });
process.on("message", async ({ method, input, id }) => {
  try {
    if (method === "cancel") await deactivate();
    if (method === "hold") {
      held.set("lock", await acquireWorkLock(input.dir));
      process.send({ id, value: { path: held.get("lock").path } });
      return;
    }
    // An in-lock barrier: armed by "barrier" and installed by the next stage or append after its priming read, so
    // the write's own use of input.file, made while it holds the lock, marks input.gate + ".held" and waits for
    // input.gate + ".go" before going on.
    if (method === "barrier") {
      barrier = input;
      process.send({ id, value: null });
      return;
    }
    // A contention probe: the first time this worker finds the lock folder already there, it writes input.gate + ".go".
    if (method === "contend") {
      const lstat = fs.promises.lstat;
      fs.promises.lstat = async (path, ...rest) => {
        const found = await lstat(path, ...rest);
        if (String(path).endsWith("work.lock")) {
          fs.promises.lstat = lstat;
          syncBuiltinESMExports();
          fs.writeFileSync(input.gate + ".go", "");
        }
        return found;
      };
      syncBuiltinESMExports();
      process.send({ id, value: null });
      return;
    }
    if (method === "release") {
      const lock = held.get("lock");
      held.delete("lock");
      await lock.release();
      process.send({ id, value: null });
      return;
    }
    // Writes go through the worker's own stores: a read primes the capture, then the write uses that instance.
    if (method === "create") {
      await api.get("api.items")({ limit: 1 });
      process.send({ id, value: await stores.workItems.create(input.fields, input.now) });
      return;
    }
    if (method === "stage") {
      await api.get("api.items")({ limit: 1 });
      armBarrier();
      process.send({ id, value: await stores.workItems.setStage(input.id, input.fields, input.now) });
      return;
    }
    if (method === "append") {
      await api.get("api.events")({ limit: 1 });
      armBarrier();
      process.send({ id, value: await stores.eventLog.append(input.fields, input.now) });
      return;
    }
    const value = method === "inspect" ? { status, logs, launches, posted, registrations: api.size + hooks.size + commands.size + eventsOn.size }
      : method === "cancel" ? null : await api.get("api." + method)(input);
    process.send({ id, value });
  } catch (error) {
    process.send({ id, error: String(error.stack ?? error) });
  }
});
process.on("disconnect", async () => {
  clearInterval(scan);
  await deactivate();
  process.exit(0);
});
`);
  });
  afterAll(() => rmSync(bundleDir, { recursive: true, force: true }));

  beforeEach(() => {
    sequence = 0;
    home = join(base, "home");
    workspace = join(base, "workspace");
    mkdirSync(home);
    teamFile = ".conductor/teams/todo.team.json";
    write(join(workspace, teamFile), JSON.stringify({
      version: 1, name: "Todo", mode: "team", lead: { agent: "claude", surface: "terminal" },
      // These tests follow the whole team through a handoff, so every role opens at kickoff.
      sessions: { lazyStart: false },
      roles: [
        { name: "writer", agent: "codex", surface: "terminal", folders: ["notes"], instructions: "Write the list." },
        { name: "checker", agent: "omp", surface: "terminal", folders: ["checks"], instructions: "Write the checks." },
      ],
    }));
  });

  function start(root: string, fault = "") {
    const worker = join(root, "dist", "worker.mjs");
    mkdirSync(dirname(worker), { recursive: true });
    if (!existsSync(worker)) copyFileSync(join(bundleDir, "worker.mjs"), worker);
    const events = join(base, `events-${++sequence}`);
    mkdirSync(events);
    const cli = join(events, "orca");
    symlinkSync(process.execPath, join(events, "node"));
    writeFileSync(cli, '#!/bin/bash\nexec node "$(dirname "$0")/cli.cjs" "$@"\n', { mode: 0o700 });
    writeFileSync(join(events, "cli.cjs"), `
const fs = require("node:fs");
const { join } = require("node:path");
const args = process.argv.slice(2);
const respond = (result) => console.log(JSON.stringify({ ok: true, result }));
const option = (name) => args[args.indexOf(name) + 1];
if (args[0] === "agent" && args[1] === "launch") {
  const agent = option("--agent");
  const terminalId = { claude: "term_lead", codex: "term_writer", omp: "term_checker" }[agent];
  if (!terminalId) throw new Error("Unexpected agent " + agent);
  const file = join(__dirname, terminalId + ".json");
  fs.writeFileSync(file + ".tmp", JSON.stringify({ agent, terminalId, prompt: option("--prompt"), args }), { flag: "wx" });
  fs.renameSync(file + ".tmp", file);
  const deadline = Date.now() + 3000;
  const wait = setInterval(() => {
    if (fs.existsSync(file + ".ack")) {
      clearInterval(wait);
      respond({ outcome: { kind: "terminal", handle: terminalId } });
    } else if (Date.now() > deadline) {
      throw new Error("Worker launch hook never acknowledged " + terminalId);
    }
  }, 10);
} else if (args[0] === "orchestration") {
  console.log(JSON.stringify({ ok: false, error: { message: "orchestration unavailable in the fixture" } }));
} else {
  respond({ terminal: { status: "running" }, send: { accepted: true } });
}
`);
    const child = fork(fixturePath, [worker, workspace, cli, events, fault], {
      execArgv: [], env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin` }, stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    children.add(child);
    child.on("message", (record: { id?: number; value?: unknown; error?: string }) => {
      if (record.id !== undefined) pendingRpc.get(record.id)?.(record);
    });
    return { child, cli };
  }

  type Inspection = { status: string; logs: string[]; launches: { terminalId: string; args: string[] }[]; posted: { name: string; payload: unknown }[]; registrations: number };
  let rpcSequence = 0;
  const pendingRpc = new Map<number, (record: { id?: number; value?: unknown; error?: string }) => void>();
  // Replies carry the request id, so concurrent calls to one child never take each other's answer.
  async function rpc<T>(child: ChildProcess, method: string, input = {}): Promise<T> {
    const id = ++rpcSequence;
    const response = new Promise<{ id?: number; value?: unknown; error?: string }>((resolve, reject) => {
      pendingRpc.set(id, resolve);
      setTimeout(() => { pendingRpc.delete(id); reject(new Error(`No reply to ${method}`)); }, 12_000).unref?.();
    });
    child.send({ id, method, input });
    const record = await response;
    if (record.error) throw new Error(record.error);
    return record.value as T;
  }
  const inspect = (child: ChildProcess) => rpc<Inspection>(child, "inspect");
  async function ready(child: ChildProcess, timeout = 5_000) {
    await expect.poll(async () => (await inspect(child)).status, { timeout, interval: 50 }).toBe("ready");
  }

  async function request(socketPath: string, command: string, input: unknown = {}, terminalId: string | null = null) {
    const socket = connect(socketPath);
    socket.setEncoding("utf8").setTimeout(8_000, () => socket.destroy(new Error(`Timed out requesting ${command}`)));
    socket.write(JSON.stringify({ protocol: 1, command, input, terminalId, client: terminalId === null, workspaceId: "project::" + workspace, userDataPath: null, cwd: workspace }) + "\n");
    try {
      let response = "";
      for await (const chunk of socket) {
        response += chunk;
        const end = response.indexOf("\n");
        if (end !== -1) return JSON.parse(response.slice(0, end)) as ShimResponse;
      }
      throw new Error(`No reply to ${command}`);
    } finally {
      socket.destroy();
    }
  }
  const pidAt = async (socket: string) => (await request(socket, "projects")).text.split(/\s+/)[0];
  const detail = (child: ChildProcess, runId: string) => rpc<RunDetail | null>(child, "runDetail", { runId });
  async function expectAssignments(child: ChildProcess, id: string) {
    const run = await detail(child, id);
    expect(run).toMatchObject({ id, leadAgentId: "term_lead", members: expect.arrayContaining(assignments.map((member) => expect.objectContaining(member))) });
    expect(run?.members).toHaveLength(2);
  }

  async function createTeamRun(worker: ReturnType<typeof start>, root: string) {
    await ready(worker.child);
    expect((await inspect(worker.child)).logs).toContainEqual(expect.stringContaining(`cli ${worker.cli}`));
    const pick = { workspacePath: workspace, team: { kind: "file", file: teamFile, root: workspace }, request: "Build a todo list" };
    const lead = await rpc<{ terminalId: string }>(worker.child, "start", pick);
    expect(lead.terminalId).toBe("term_lead");
    const assist = (command: string, input: unknown) => request(endpoint(root), command, input, lead.terminalId);
    const brief = await assist("brief", {
      brief: args,
      tasks: [{ title: "Write the list", role: "writer", files: ["notes/todo.txt"] }, { title: "Write the checks", role: "checker", after: [1] }],
    });
    expect(brief).toMatchObject({ isError: false });
    expect(await rpc(worker.child, "confirmBrief", lead)).toMatchObject({ ok: true, notified: true });
    const kickoff = await assist("kickoff", { userConfirmation: "confirmed in panel" });
    expect(kickoff).toMatchObject({ isError: false });
    expect((await inspect(worker.child)).launches.map(({ terminalId }) => terminalId).sort()).toEqual(["term_checker", "term_lead", "term_writer"]);
    const [run] = await rpc<RunDetail[]>(worker.child, "leadRuns", lead);
    const file = join(dataDir(root, process.platform, home), "runs", `${run.id}.json`);
    expect(JSON.parse(text(file))).toMatchObject({ id: run.id, leadAgentId: lead.terminalId, members: expect.arrayContaining(assignments.map((member) => expect.objectContaining(member))) });
    await expectAssignments(worker.child, run.id);
    return run.id;
  }

  it("starts empty beside Ensemble, then preserves lead and members across an installed version and bridge handoff", async () => {
    const first = version("a");
    const second = version("b");
    const ensemble = join(base, "plugins", "duegin.ensemble", hash("a"));
    mkdirSync(ensemble, { recursive: true });
    const legacy = join(home, ".orca-ensemble");
    // Ensemble's installed versions hashed the shared parent, not the version directory.
    const namespace = join(legacy, rootKey(dirname(ensemble)));
    const legacyIndex = join(namespace, "index.json");
    const legacyRun = join(namespace, "runs", "RLEGACY.json");
    const team = checkTeam(JSON.parse(text(join(workspace, teamFile))));
    if (!team.ok) throw new Error(team.errors.join("\n"));
    const createdAt = "2026-01-01T00:00:00Z";
    const indexBytes = JSON.stringify({
      leads: { term_legacy: {
        terminalId: "term_legacy", workspaceId: "legacy", path: workspace, projectId: null, projectName: "Legacy",
        source: { kind: "inline" }, team: team.team, mode: null, locked: "team", roles: [], brief: null,
        agentSessionId: null, createdAt, endedAt: null,
      } },
      members: {}, launches: {}, planners: {},
    });
    const runBytes = JSON.stringify(createRun({ id: "RLEGACY", leadAgentId: "term_legacy", workspaceId: "legacy", title: "Legacy", mode: "team", now: createdAt }));
    write(legacyRun, runBytes);
    write(legacyIndex, indexBytes);
    const oldSocket = endpoint(ensemble).replace("orca-conductor", "orca-ensemble");
    let legacyConnections = 0;
    const old = createServer((socket) => { legacyConnections++; socket.end('{"text":"legacy","isError":false}\n'); });
    old.listen(oldSocket);
    await once(old, "listening");
    const legacyCurrent = JSON.stringify({ socket: oldSocket, pluginRoot: ensemble });
    write(join(legacy, "current.json"), legacyCurrent);
    try {
      const one = start(first);
      await ready(one.child);
      expect(await detail(one.child, "RLEGACY")).toBeNull();
      expect(await rpc(one.child, "session", { terminalId: "term_legacy" })).toBeNull();
      const id = await createTeamRun(one, first);
      expect(existsSync(second)).toBe(false);
      const two = start(second);
      await ready(two.child);
      expect(await pidAt(endpoint(first))).toBe(String(one.child.pid));
      expect(await pidAt(endpoint(second))).toBe(String(two.child.pid));
      const published = text(currentFile(home));
      expect(JSON.parse(published)).toMatchObject({ pluginRoot: second, socket: endpoint(second), pid: two.child.pid });
      const bootstrapFile = join(dirname(currentFile(home)), "client-paths");
      const bootstrap = text(bootstrapFile);
      expect(bootstrap).toBe(`${two.child.pid}\n${join(second, "bin", "orca-conductor")}\n${process.execPath}\n`);
      await stop(one.child);
      await expect.poll(() => pidAt(endpoint(first)).catch(() => null), { timeout: 5_000, interval: 50 }).toBe(String(two.child.pid));
      expect(await pidAt(endpoint(second))).toBe(String(two.child.pid));
      expect([text(currentFile(home)), text(bootstrapFile)]).toEqual([published, bootstrap]);
      await expectAssignments(two.child, id);
      expect(legacyConnections).toBe(0);
      expect(existsSync(endpoint(ensemble))).toBe(false);
      expect([text(legacyIndex), text(legacyRun), text(join(legacy, "current.json"))]).toEqual([indexBytes, runBytes, legacyCurrent]);
    } finally {
      old.close();
    }
  }, 20_000);

  it("keeps serving on the same installed endpoint until replacement can load the incumbent's final write", async () => {
    const root = version("a");
    const one = start(root);
    const id = await createTeamRun(one, root);
    const published = text(currentFile(home));
    const two = start(root);
    await expect.poll(async () => (await inspect(two.child)).logs.filter((log) => log.includes("still trying")).length, { timeout: 12_000, interval: 100 }).toBe(1);
    expect(await inspect(two.child)).toMatchObject({ status: "starting", registrations: 0 });
    expect(text(currentFile(home))).toBe(published);
    expect(await pidAt(endpoint(root))).toBe(String(one.child.pid));
    const claimed = await request(endpoint(root), "task", { action: "claim" }, "term_writer");
    expect(claimed.text).toContain("T1 is yours");
    await stop(one.child);
    await ready(two.child, 6_000);
    expect(await pidAt(endpoint(root))).toBe(String(two.child.pid));
    expect(await detail(two.child, id)).toMatchObject({ tasks: expect.arrayContaining([expect.objectContaining({ id: "T1", owner: "term_writer", state: "doing" })]) });
    expect((await inspect(two.child)).logs.filter((log) => log.includes("still trying"))).toHaveLength(1);
  }, 24_000);

  it("does not bind, publish or register anything when a waiting replacement is cancelled", async () => {
    const root = version("a");
    const one = start(root);
    await ready(one.child);
    const two = start(root);
    expect(await inspect(two.child)).toMatchObject({ status: "starting", registrations: 0 });
    const published = text(currentFile(home));
    await rpc(two.child, "cancel");
    expect(await inspect(two.child)).toMatchObject({ status: expect.stringContaining("cancelled"), registrations: 0 });
    expect(text(currentFile(home))).toBe(published);
    expect(await pidAt(endpoint(root))).toBe(String(one.child.pid));
    await stop(one.child);
    const remaining = () => existsSync(currentFile(home)) ? text(currentFile(home)) : null;
    const retiredRecord = remaining();
    // Let a real retry interval elapse; cancelling must prevent that retry from binding the freed socket.
    await new Promise<void>((resolve) => setTimeout(resolve, 600));
    expect(await inspect(two.child)).toMatchObject({ status: expect.stringContaining("cancelled"), registrations: 0 });
    expect(remaining()).toBe(retiredRecord);
    await expect(pidAt(endpoint(root))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps its home root private even at umask 000 when serving the long-path socket", async () => {
    home = join(base, "long".repeat(26));
    mkdirSync(home);
    const old = process.umask(0);
    let worker: ReturnType<typeof start>;
    try {
      worker = start(version("a"));
    } finally {
      process.umask(old);
    }
    await ready(worker.child);
    expect(endpoint(version("a"))).toMatch(/^\/tmp\/orca-conductor-/);
    expect(await pidAt(endpoint(version("a")))).toBe(String(worker.child.pid));
    expect(lstatSync(join(home, ".orca-conductor")).mode & 0o777).toBe(0o700);
  });

  it.each(["folder", "bind"])("keeps prior discovery and registers nothing after a %s failure", async (fault) => {
    const state = dirname(currentFile(home));
    mkdirSync(state, { mode: 0o700 });
    const previous = version("b");
    const current = JSON.stringify({ pluginRoot: previous, socket: endpoint(previous), pid: 123, node: process.execPath });
    const paths = join(state, "client-paths");
    const bootstrap = `123\n${join(previous, "bin", "orca-conductor")}\n${process.execPath}\n`;
    writeFileSync(currentFile(home), current);
    writeFileSync(paths, bootstrap);
    const { child } = start(version("a"), fault);
    await expect.poll(async () => (await inspect(child)).status).toContain(fault === "folder" ? "refused socket folder" : "terminal bind failure");
    expect((await inspect(child)).registrations).toBe(0);
    expect([text(currentFile(home)), text(paths)]).toEqual([current, bootstrap]);
    expect(existsSync(endpoint(version("a")))).toBe(false);
  });

  const fileCases = ["index", "run", "current", "client-paths"] as const;
  it.each([
    ["root", "symlink"], ["namespace", "symlink"], ["runs", "symlink"],
    ...fileCases.flatMap((kind) => [["symlink", kind], ["hardlink", kind], ["fifo", kind]].map(([link, name]) => [name, link])),
  ])("rejects unsafe %s (%s) before registering or publishing", async (kind, link) => {
    const root = version("a");
    const state = dirname(currentFile(home));
    const namespace = dataDir(root, process.platform, home);
    const legacy = join(home, ".orca-ensemble");
    mkdirSync(legacy, { mode: 0o700 });
    const locations: Record<string, string> = {
      root: state, namespace, runs: join(namespace, "runs"), index: join(namespace, "index.json"),
      run: join(namespace, "runs", "RLEGACY.json"), current: currentFile(home), "client-paths": join(state, "client-paths"),
    };
    const path = locations[kind]!;
    const target = ["root", "namespace", "runs"].includes(kind) ? legacy : join(legacy, "legacy.json");
    const marker = join(legacy, "legacy.json");
    const bytes = JSON.stringify({ id: "RLEGACY" });
    writeFileSync(marker, bytes);
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    if (link === "symlink") symlinkSync(target, path);
    else if (link === "hardlink") linkSync(target, path);
    else execFileSync("mkfifo", [path]);
    const { child } = start(root);
    await expect.poll(async () => (await inspect(child)).status, { timeout: 2_000 }).toContain(`Unsafe Conductor state path: ${path}`);
    expect((await inspect(child)).registrations).toBe(0);
    expect(existsSync(endpoint(root))).toBe(false);
    expect(text(marker)).toBe(bytes);
    expect(existsSync(join(legacy, "runs"))).toBe(false);
    if (kind !== "current") expect(existsSync(currentFile(home))).toBe(false);
    if (kind !== "client-paths") expect(existsSync(join(state, "client-paths"))).toBe(false);
  });

  // F5: two installed versions share one state folder, so the factory records need a cross-process lock.
  const factoryNamespace = (root: string) => dataDir(root, process.platform, home);
  const itemFields = { title: "Shared item", kind: "feature", source: "manual" };
  const eventFields = { kind: "conductor", action: "routed", text: "Routed to Build", actor: "conductor" };
  const at = "2026-12-08T18:00:00.000Z";

  it("never reuses an event id and never loses an item update when two workers write at once", async () => {
    const one = start(version("a"));
    const two = start(version("b"));
    await ready(one.child);
    await ready(two.child);
    // Two installed versions share one state folder, and each keeps its own socket.
    const namespace = factoryNamespace(version("a"));
    expect(factoryNamespace(version("b"))).toBe(namespace);
    // Both workers write through their own stores, into the one namespace they share.
    const [first, second] = await Promise.all([
      rpc<{ id: string }>(one.child, "create", { fields: itemFields, now: at }),
      rpc<{ id: string }>(two.child, "create", { fields: itemFields, now: at }),
    ]);
    expect(first.id).not.toBe(second.id);
    // The first worker is held inside the lock; the second is started only then, contends (its mkdir finds the
    // lock), and that contention releases the first. So the second write provably waited on the first one's lock.
    const raced = async <T,>(name: string, method: string, inputs: [object, object], file: string) => {
      const gate = join(base, `gate-${name}`);
      await rpc(one.child, "barrier", { gate, file });
      await rpc(two.child, "contend", { gate });
      const held = rpc<T>(one.child, method, inputs[0]);
      await expect.poll(() => existsSync(`${gate}.held`), { timeout: 5_000, interval: 5 }).toBe(true);
      expect(existsSync(`${gate}.go`)).toBe(false);
      const waiting = rpc<T>(two.child, method, inputs[1]);
      const results = await Promise.all([held, waiting]);
      expect(existsSync(`${gate}.go`)).toBe(true);
      return results;
    };
    const [staged, other] = await raced<{ visits: { stage: string }[] }>("stage", "stage", [
      { id: first.id, fields: { workstream: "web", stage: "Build" }, now: at },
      { id: first.id, fields: { workstream: "web", stage: "QA" }, now: at },
    ], `${first.id}.json`);
    // Serialized: the held writer finished first, and the waiting one built on its visit.
    expect(staged.visits.map((visit) => visit.stage)).toEqual(["Build"]);
    expect(other.visits.map((visit) => visit.stage)).toEqual(["Build", "QA"]);
    // Neither update is lost: the item on disk carries both stage visits.
    const reread = await rpc<WorkItemView | null>(two.child, "item", { id: first.id });
    expect(reread?.visits.map((visit) => visit.stage).sort()).toEqual(["Build", "QA"]);
    expect(staged.visits.length + other.visits.length).toBe(3);
    // The first worker has chosen its event id when the barrier stops it, so a second append that did not wait would reuse it.
    const seed = await rpc<{ id: string }>(one.child, "append", { fields: eventFields, now: at });
    const [eventA, eventB] = await raced<{ id: string }>("append", "append", [
      { fields: eventFields, now: at },
      { fields: eventFields, now: at },
    ], "2026-12.jsonl");
    expect([seed.id, eventA.id, eventB.id]).toEqual(["2026-12-000001", "2026-12-000002", "2026-12-000003"]);
    const page = await rpc<FactoryEventPage>(one.child, "events", { limit: 50 });
    expect(page.events.map((event) => event.id)).toEqual(expect.arrayContaining([eventA.id, eventB.id]));
    const ids = page.events.map((event) => event.id);
    expect(new Set(ids).size).toBe(ids.length);
    const items = await rpc<WorkItemSummary[]>(one.child, "items", { limit: 50 });
    expect(items.map((item) => item.id)).toEqual(expect.arrayContaining([first.id, second.id]));
  }, 30_000);

  it("resolves reads with the pre-write data while another worker holds the lock", async () => {
    const one = start(version("a"));
    const two = start(version("b"));
    await ready(one.child);
    await ready(two.child);
    const namespace = factoryNamespace(version("a"));
    const item = await rpc<{ id: string }>(one.child, "create", { fields: itemFields, now: at });
    await rpc<{ id: string }>(one.child, "append", { fields: eventFields, now: at });
    // The second worker takes the lock and keeps it: F5's reads never wait for it.
    await rpc<{ path: string }>(two.child, "hold", { dir: namespace });
    const [items, viewed, events] = await Promise.all([
      rpc<WorkItemSummary[]>(one.child, "items", { limit: 50 }),
      rpc<WorkItemView | null>(one.child, "item", { id: item.id }),
      rpc<FactoryEventPage>(one.child, "events", { limit: 50 }),
    ]);
    expect(items.map((entry) => entry.id)).toEqual([item.id]);
    expect(viewed?.id).toBe(item.id);
    expect(viewed?.status).toBe("open");
    expect(events.events).toHaveLength(1);
    await rpc(two.child, "release");
  }, 30_000);

  it("posts a fresh changed for an item write and for an event append", async () => {
    const root = version("a");
    const one = start(root);
    await ready(one.child);
    const before = (await inspect(one.child)).posted.filter((post) => post.name === "changed").length;
    const item = await rpc<{ id: string }>(one.child, "create", { fields: itemFields, now: at });
    await expect.poll(async () => (await inspect(one.child)).posted.filter((post) => post.name === "changed").length, { timeout: 5_000, interval: 50 }).toBe(before + 1);
    await rpc(one.child, "append", { fields: eventFields, now: at });
    await expect.poll(async () => (await inspect(one.child)).posted.filter((post) => post.name === "changed").length, { timeout: 5_000, interval: 50 }).toBe(before + 2);
    const posts = (await inspect(one.child)).posted.filter((post) => post.name === "changed");
    // The batched payload is the one the frames already get.
    expect(posts.at(-1)?.payload).toEqual({ runs: [] });
    expect(item.id).toMatch(/^W[0-9A-F]{8}$/);
  }, 30_000);

  // Each case drives the operation that reads or writes that path: reads never take the lock, so the lock
  // cases need a write. The swap happens after activation, so only a point-of-use check can catch it.
  const factoryCases = [
    ["items", "file", "items"], ["items", "symlink", "items"],
    ["events", "file", "events"], ["events", "symlink", "events"],
    ["work.lock", "file", "create"], ["work.lock", "symlink", "create"],
    ["work.lock/owner.json", "directory", "create"], ["work.lock/owner.json", "symlink", "create"],
    ["namespace", "symlink", "items"], ["namespace", "symlink", "events"],
    // The leaf files themselves: an item record and a month log, each as a symlink and a hard link to the sentinel.
    ["items/W00000000.json", "symlink", "item"], ["items/W00000000.json", "hardlink", "item"],
    ["items/W00000000.json", "symlink", "items"], ["events/2026-12.jsonl", "symlink", "events"],
    ["events/2026-12.jsonl", "hardlink", "events"],
  ] as const;
  it.each(factoryCases)("refuses an unsafe %s (%s) after activation, with the external sentinel bytes unchanged", async (kind, shape, operation) => {
    const root = version("a");
    const one = start(root);
    await ready(one.child);
    const namespace = factoryNamespace(root);
    const external = join(home, ".orca-ensemble");
    mkdirSync(external, { recursive: true, mode: 0o700 });
    const sentinel = join(external, "legacy.json");
    const bytes = JSON.stringify({ external: true });
    writeFileSync(sentinel, bytes);
    const target = kind === "namespace" ? namespace : join(namespace, ...kind.split("/"));
    // The owner record only exists while a lock is held, so the fixture leaves the lock folder behind.
    if (kind.includes("/")) mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    rmSync(target, { recursive: true, force: true });
    if (shape === "hardlink") linkSync(sentinel, target);
    // A leaf file (item record or month log) links to the external regular file, so following the link would read it.
    else if (shape === "symlink") symlinkSync(/\.jsonl?$/.test(kind) ? sentinel : external, target);
    else if (shape === "file") writeFileSync(target, JSON.stringify({ id: "W00000000" }));
    else mkdirSync(target, { recursive: true });
    const inputs = { items: { limit: 50 }, events: { limit: 50 }, item: { id: "W00000000" }, create: { fields: itemFields, now: at } };
    const failed = await rpc<unknown>(one.child, operation, inputs[operation])
      .then(() => null, (error: Error) => error.message);
    // The unsafe path is an error in its own right, not a busy outcome.
    expect(failed).toContain("Unsafe Conductor state path");
    expect(failed).not.toContain("held by another worker");
    // Nothing outside the state folder was touched.
    expect(text(sentinel)).toBe(bytes);
  }, 30_000);
 });

describe.skipIf(process.platform === "win32")("serving an earlier version's socket", () => {
  const ask = (path: string) =>
    new Promise<string>((resolve, reject) => {
      const socket = connect(path);
      socket.setEncoding("utf8");
      let text = "";
      socket.on("data", (chunk: string) => (text += chunk));
      socket.on("end", () => resolve(text));
      socket.on("error", reject);
      socket.write("ping\n");
    });
  // The probe in listenWhenFree connects and hangs up at once, so the stand-in worker's side of that
  // connection can be reset; without a handler that reset is an unhandled error that fails the run.
  const answering = (text: string) => createServer((socket) => {
    socket.on("error", () => undefined);
    socket.end(text);
  });
  const listening = (server: Server) => new Promise<void>((resolve) => (server.listening ? resolve() : server.once("listening", () => resolve())));

  it("waits while the earlier worker still serves it, then takes it", async () => {
    const path = join(base, "old.sock");
    const old = answering("old");
    await new Promise<void>((resolve) => old.listen(path, () => resolve()));
    const ours = answering("new");
    const logs: string[] = [];
    listenWhenFree(ours, path, (message) => logs.push(message), 60, 50);
    try {
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(ours.listening).toBe(false);
      expect(await ask(path)).toBe("old");
      old.close();
      await listening(ours);
      expect(await ask(path)).toBe("new");
      expect(logs).toEqual([]);
    } finally {
      old.close();
      ours.close();
    }
  });

  it("takes a socket its worker left behind, and never a file that is no socket", async () => {
    const path = join(base, "stale.sock");
    // A worker that ended without closing its socket leaves the file.
    const child = spawn(process.execPath, ["-e", `require("net").createServer().listen(${JSON.stringify(path)}, () => console.log("up"))`], { stdio: ["ignore", "pipe", "ignore"] });
    await new Promise<void>((resolve) => child.stdout.once("data", () => resolve()));
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
    expect(existsSync(path)).toBe(true);
    const ours = answering("new");
    listenWhenFree(ours, path, () => undefined, 60, 50);
    try {
      await listening(ours);
      expect(await ask(path)).toBe("new");
    } finally {
      ours.close();
    }

    const file = join(base, "file.sock");
    writeFileSync(file, "");
    const logs: string[] = [];
    const other = answering("x");
    listenWhenFree(other, file, (message) => logs.push(message), 60, 50);
    await new Promise((resolve) => setTimeout(resolve, 100));
    other.close();
    expect(other.listening).toBe(false);
    expect(readFileSync(file, "utf8")).toBe("");
    expect(logs[0]).toContain("not a socket");
  });
});