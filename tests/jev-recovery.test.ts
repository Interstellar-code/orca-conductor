import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { build } from "esbuild";
import { afterAll, beforeAll, expect, it } from "vitest";

const onMac = process.platform === "darwin";
const mac = it.runIf(onMac);
const scope = () => ({ projectId: "p", operationId: randomUUID() });
const answer = { kind: "answer", choice: "blue", score: 0.9 };
const root = mkdtempSync(join(tmpdir(), "jev-recovery-tests-"));
const script = join(root, "worker.cjs");
const workerSource = `
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
import { createJev } from "./src/worker/jev";
import { defaultFactorySettings } from "./src/shared/factory-settings";

const root = process.argv[2];
const keyFile = join(root, "fixture-key-presence");
const send = (event, data) => process.send({ event, data });
const block = point => {
  writeSync(1, point + "\\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
};
let now = 0;
let hold = "";
let crash = "";
let failed = 0;
let receiptFailure = false;
let postEventState = false;
let count = 0;
let writes = 0;
let keyPort;
let keyReads = 0;
let mutations = 0;
let response;
let eventReply;
let waiting;
const timers = new Map();
const delays = [];
const scope = () => ({ projectId: "p", operationId: randomUUID() });
const green = () => Response.json({ model: "jev-latest", answers: { choice: { type: "choice", choice: "blue", probabilities: { blue: 0.9 } } } });
const catalog = () => Response.json({ models: [{ name: "jev-latest" }] });
const settings = { ...defaultFactorySettings(), jev: { enabled: true, model: "jev-latest" } };
async function effect(fd, mode) {
  mutations++;
  if (keyPort) {
    const child = spawn(process.execPath, ["-e", 'const { closeSync } = require("node:fs"); const { connect } = require("node:net"); const socket = connect(Number(process.argv[1]), "127.0.0.1"); socket.once("data", () => { closeSync(3); socket.end("released"); });', String(keyPort)], { stdio: ["ignore", "ignore", "ignore", fd] });
    const code = await new Promise(resolve => child.once("exit", resolve));
    if (code !== 0) return { ok: false, reason: "unavailable" };
  }
  if (mode === "remove") rmSync(keyFile, { force: true });
  else writeFileSync(keyFile, "present");
  return { ok: true, value: undefined };
}
const j = createJev({
  root, settings: () => settings, projects: () => ["p"], now: () => now,
  timer(cb) { const token = {}; timers.set(token, cb); return token; },
  clearTimer(token) { timers.delete(token); },
  wait(ms) {
    if (ms === 20) return Promise.resolve();
    delays.push(ms);
    return new Promise(resolve => { waiting = resolve; send("retry", ms); });
  },
  keychain: {
    async get() { keyReads++; return existsSync(keyFile) ? { ok: true, value: "fixture-key-only-for-tests" } : { ok: false, reason: "not-found" }; },
    async has() { return existsSync(keyFile) ? { ok: true, value: undefined } : { ok: false, reason: "not-found" }; },
    set(_, fd) { return effect(fd, "set"); }, remove(fd) { return effect(fd, "remove"); },
  },
  async fetch(url, { signal }) {
    const kind = String(url).endsWith("/models") ? "refresh" : "test";
    count++;
    if (hold === kind) return new Promise(resolve => {
      response = resolve;
      signal.addEventListener("abort", () => send("aborted"), { once: true });
      send("sent", kind);
    });
    return kind === "refresh" ? catalog() : green();
  },
  async event(event) {
    writes++;
    if (hold === "event") await new Promise(resolve => { eventReply = resolve; send("event", event); });
  },
  write(_, file, value) {
    const state = file.endsWith("jev-state.json");
    const previous = state && existsSync(file) && JSON.parse(readFileSync(file, "utf8"));
    const clear = previous?.flight && !value.flight;
    const recovery = clear && value.generation !== previous.generation;
    if (clear && failed-- > 0) throw new Error("fixture write failed");
    if (!state && receiptFailure && postEventState) { receiptFailure = false; throw new Error("fixture receipt failed"); }
    if (state && writes > 0 && value.outcomes && Object.keys(value.outcomes).length) postEventState = true;
    const tmp = file + ".fixture-tmp";
    writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
    renameSync(tmp, file);
    if (state && value.flight && crash === "reservation") block(crash);
    if (recovery && crash === "recovery") block(crash);
    if (state && clear && crash === "completion") block(crash);
  },
});
process.on("message", async ({ id, method, input }) => {
  let value;
  try {
    switch (method) {
      case "setup": await j.setKey({ ...scope(), key: "fixture-key-only-for-tests" }); value = await j.refreshModels(scope()); break;
      case "set": value = await j.setKey({ ...input, key: "fixture-key-only-for-tests" }); break;
      case "disconnect": value = await j.disconnect(input); break;
      case "refresh": value = await j.refreshModels(input); break;
      case "test": value = await j.test({ ...input, model: "jev-latest" }); break;
      case "recover": value = await j.recover(input); break;
      case "status": value = await j.status("p"); break;
      case "hold": hold = input; break;
      case "key-port": keyPort = input; break;
      case "crash": crash = input; break;
      case "event-reply": eventReply(); break;
      case "reply": response(hold === "refresh" ? catalog() : green()); break;
      case "timeout": now = 950_000_000; for (const cb of timers.values()) cb(); break;
      case "continue": waiting(); break;
      case "fail-write": failed = input; break;
      case "fail-receipt": receiptFailure = true; break;
      case "counts": value = { count, writes, delays, keyReads, mutations }; break;
      case "stop": await j.stop(); break;
      default: throw new Error("unexpected method");
    }
    process.send({ id, value });
  } catch (e) { process.send({ id, error: String(e) }); }
});
send("ready");
`;

beforeAll(async () => {
  if (!onMac) return;
  await build({ stdin: { contents: workerSource, resolveDir: process.cwd(), sourcefile: "jev-recovery-worker.ts", loader: "ts" }, bundle: true, target: "node22", platform: "node", outfile: script });
});
afterAll(() => rmSync(root, { force: true, recursive: true }));

type Packet = { id?: number; value?: unknown; error?: string; event?: string; data?: unknown };
class Worker {
  private seq = 0;
  private messages: Packet[] = [];
  private requests = new Map<number, (message: Packet) => void>();
  private waiting = new Map<string, (data: unknown) => void>();
  readonly child: ChildProcess;
  readonly exited: Promise<unknown>;

  constructor(dir: string) {
    this.child = fork(script, [dir], { stdio: ["ignore", "pipe", "inherit", "ipc"] });
    this.exited = once(this.child, "exit");
    this.child.on("message", (msg: Packet) => this.receive(msg));
    createInterface({ input: this.child.stdout! }).on("line", event => this.receive({ event }));
  }

  private receive(msg: Packet) {
    if (msg.id !== undefined) { this.requests.get(msg.id)?.(msg); this.requests.delete(msg.id); return; }
    const resolve = this.waiting.get(msg.event!);
    if (!resolve) this.messages.push(msg);
    else { this.waiting.delete(msg.event!); resolve(msg.data); }
  }

  event(name: string) {
    const i = this.messages.findIndex(msg => msg.event === name);
    if (i !== -1) return Promise.resolve(this.messages.splice(i, 1)[0].data);
    return new Promise(resolve => this.waiting.set(name, resolve));
  }

  call<T = any>(method: string, input?: unknown): Promise<T> {
    const id = ++this.seq;
    const pending = new Promise<T>((resolve, reject) => this.requests.set(id, msg => msg.error ? reject(new Error(msg.error)) : resolve(msg.value as T)));
    this.child.send({ id, method, input });
    return pending;
  }

  kill() { this.child.kill("SIGKILL"); return this.exited; }
}

async function pair(run: (a: Worker, b: Worker, dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(root, "state-"));
  const a = new Worker(dir), b = new Worker(dir);
  try { await Promise.all([a.event("ready"), b.event("ready")]); await run(a, b, dir); }
  finally { await Promise.all([a.kill(), b.kill()]); rmSync(dir, { force: true, recursive: true }); }
}
const read = (dir: string) => JSON.parse(readFileSync(join(dir, "jev-state.json"), "utf8"));
const receipts = (dir: string) => JSON.parse(readFileSync(join(dir, "jev-operation-receipts.json"), "utf8"));
const kind = (value: string) => ({ result: { kind: value } });
const recovery = (dir: string) => ({ ...scope(), generation: read(dir).generation });

mac("holds a timed-out flight and settles stop only after transport settlement", () => pair(async (a, b, dir) => {
  await a.call("setup");
  await a.call("hold", "test");
  const test = scope(), own = a.call("test", test);
  await a.event("sent");
  const args = recovery(dir);
  await a.call("timeout");
  await a.event("aborted");
  let stopped = false;
  const stop = a.call("stop").then(() => { stopped = true; });
  expect(await a.call("refresh", scope())).toEqual(kind("stopping"));
  expect(await b.call("recover", args)).toEqual(kind("active"));
  expect(await b.call("test", test)).toEqual(kind("uncertain"));
  expect(await b.call("refresh", scope())).toEqual(kind("busy"));
  expect(await b.call("counts")).toMatchObject({ count: 0, keyReads: 0, mutations: 0 });
  expect(stopped).toBe(false);
  await a.call("reply");
  expect(await own).toEqual({ result: { kind: "none", reason: "not-connected" } }); // List aged while the transport was held.
  await stop;
  expect(await b.call("recover", args)).toEqual(kind("nothing-to-recover"));
  expect(await a.call("counts")).toMatchObject({ count: 2, writes: 0 });
}));

async function withKeyChild(b: Worker, run: (child: Promise<Socket>, release: (socket: Socket) => Promise<void>) => Promise<void>) {
  let current: Socket | undefined;
  const server = createServer();
  const child = once(server, "connection").then(([socket]) => current = socket as Socket);
  const release = async (socket: Socket) => {
    const ended = once(socket, "end");
    socket.resume();
    socket.end("release");
    await ended;
  };
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    await b.call("key-port", (server.address() as AddressInfo).port);
    await run(child, release);
  } finally { current?.destroy(); server.close(); }
}

mac("retries only completion with capped backoff through lock contention and failed writes", () => pair(async (a, b, dir) => {
  await a.call("setup");
  await a.call("hold", "test");
  const operation = scope(), own = a.call("test", operation);
  await a.event("sent");
  await a.call("fail-write", 1);
  await withKeyChild(b, async (child, release) => {
    const rotate = b.call("set", scope());
    const socket = await child;
    const stopped = a.call("stop");
    await a.event("aborted");
    await a.call("reply");
    const delays = [100, 200, 400, 800, 1600, 3200, 5000, 5000];
    for (const delay of delays) {
      expect(await a.event("retry")).toBe(delay);
      expect(read(dir).flight.operationId).toBe(operation.operationId);
      await a.call("continue");
    }
    expect(await a.event("retry")).toBe(5000);
    await release(socket);
    expect(await rotate).toEqual(kind("saved"));
    expect(await b.call("test", operation)).toEqual(kind("uncertain"));
    await a.call("continue");
    expect(await a.event("retry")).toBe(5000); // Injected write failure after lock became available.
    expect(read(dir).flight.operationId).toBe(operation.operationId);
    await a.call("continue");
    expect(await own).toEqual({ result: { kind: "none", reason: "not-connected" } });
    await stopped;
    expect(read(dir).flight).toBeUndefined();
    expect(await a.call("counts")).toMatchObject({ count: 2 });
    expect(await b.call("counts")).toMatchObject({ count: 0, mutations: 1 });
  });
}));

it.runIf(onMac).each(["reservation", "dispatch", "completion"])("reconciles an owner crash at %s without resending", (point) => pair(async (a, b, dir) => {
  await a.call("setup");
  await a.call("hold", "test");
  await a.call("crash", point);
  const operation = scope();
  void a.call("test", operation);
  if (point === "dispatch") await a.event("sent");
  else if (point === "completion") { await a.event("sent"); await a.call("reply"); await a.event("completion"); }
  else await a.event("reservation");
  const args = recovery(dir);
  await a.kill();
  expect(await b.call("test", operation)).toEqual(kind("uncertain"));
  const result = await b.call("recover", args);
  expect(result).toMatchObject({ result: { kind: "recovered", generation: expect.not.stringMatching(args.generation) } });
  expect(result.result.generation).toBe(read(dir).generation);
  expect(await b.call("recover", args)).toEqual(result);
  expect(await b.call("recover", { ...args, generation: result.result.generation })).toEqual(kind("id-used"));
  expect(await b.call("recover", { ...args, operationId: randomUUID() })).toEqual(kind("stale"));
  expect(await b.call("recover", recovery(dir))).toEqual(kind("nothing-to-recover"));
  expect(await b.call("test", operation)).toEqual(point === "completion" ? { result: answer, eventFailed: true } : kind("abandoned"));
  expect(await b.call("counts")).toMatchObject({ count: 0, writes: 0, keyReads: 0 });
  expect(read(dir)).toMatchObject({ tests: {} });
  expect(read(dir).catalog).toBeUndefined();
}));

mac("does not recover a dead worker while its Keychain child still holds exclusion", () => pair(async (a, b, dir) => {
  await a.call("setup");
  await withKeyChild(a, async (child, release) => {
    const set = scope();
    void a.call("set", set);
    const socket = await child;
    const args = recovery(dir);
    await a.kill();
    expect(await b.call("recover", args)).toEqual(kind("busy"));
    expect(await b.call("refresh", scope())).toEqual(kind("busy"));
    await release(socket);
    expect(await b.call("recover", args)).toMatchObject(kind("recovered"));
    expect(await b.call("set", set)).toEqual(kind("id-used"));
    expect(read(dir).key).toBe("uncertain");
    expect(await b.call("counts")).toMatchObject({ count: 0, keyReads: 0, mutations: 0 });
  });
}));

mac("reconciles a recovery crash and serializes simultaneous recovery attempts", () => pair(async (a, b, dir) => {
  const c = new Worker(dir);
  try {
    await c.event("ready");
    await c.call("setup");
    await c.call("hold", "refresh");
    const refresh = scope();
    void c.call("refresh", refresh);
    await c.event("sent");
    await c.kill();
    const original = recovery(dir);
    await a.call("crash", "recovery");
    void a.call("recover", original);
    await a.event("recovery");
    await a.kill();
    expect(await b.call("recover", original)).toEqual(kind("uncertain"));
    const successor = new Worker(dir);
    try {
      await successor.event("ready");
      const args = recovery(dir);
      const [x, y] = await Promise.all([b.call("recover", args), successor.call("recover", args)]);
      expect([x.result.kind, y.result.kind]).toEqual(expect.arrayContaining(["recovered"]));
      // Contention may return busy; a repeat after commit is either the result or a replay.
      const result = x.result.kind === "recovered" ? x : y;
      expect(await b.call("recover", args)).toEqual(result);
      expect(await successor.call("refresh", refresh)).toEqual(kind("abandoned"));
      expect(await successor.call("recover", original)).toMatchObject(kind("recovered"));
      expect(await successor.call("counts")).toMatchObject({ count: 0, keyReads: 0 });
      expect(readdirSync(join(dir, "jev-leases"))).toEqual([]);
    } finally { await successor.kill(); }
  } finally { await c.kill(); }
}));

it.runIf(onMac).each(["missing", "replaced"])("refuses recovery when the lease is %s", (mode) => pair(async (a, b, dir) => {
  await a.call("setup");
  await a.call("hold", "refresh");
  const refresh = scope();
  void a.call("refresh", refresh);
  await a.event("sent");
  const path = join(dir, "jev-leases", `${read(dir).flight.lease.token}.lock`);
  await a.kill();
  renameSync(path, `${path}.old`); // Keep the original inode allocated.
  if (mode === "replaced") writeFileSync(path, "", { mode: 0o600 });
  const before = read(dir);
  expect(await b.call("recover", recovery(dir))).toEqual(kind("active"));
  expect(read(dir)).toEqual(before);
  expect(await b.call("refresh", refresh)).toEqual(kind("uncertain"));
  writeFileSync(join(dir, "jev-operation-receipts.json"), "bad receipt data");
  expect(await b.call("recover", recovery(dir))).toEqual(kind("state-unreadable"));
  expect(await b.call("counts")).toMatchObject({ count: 0, keyReads: 0 });
}));

it.runIf(onMac).each(["completion failure", "process crash"])("does not append a second event after %s", (failure) => pair(async (a, b, dir) => {
  await a.call("setup");
  await a.call("hold", "event");
  const old = scope();
  const own = a.call("test", old);
  expect(await a.event("event")).toMatchObject({ operationId: old.operationId });
  expect(await b.call("test", old)).toEqual(kind("uncertain"));
  expect(await b.call("recover", recovery(dir))).toEqual(kind("active"));
  if (failure === "process crash") {
    await a.kill();
    expect(await b.call("test", old)).toEqual(kind("uncertain"));
    expect(await b.call("recover", recovery(dir))).toMatchObject(kind("recovered"));
    expect(await b.call("test", old)).toEqual({ result: answer, eventFailed: true });
  } else {
    await a.call("fail-receipt");
    await a.call("event-reply");
    expect(await a.event("retry")).toBe(100);
    expect(await b.call("test", old)).toEqual(kind("uncertain"));
    await a.call("continue");
    expect(await own).toEqual({ result: answer });
    expect(await b.call("test", old)).toEqual({ result: answer });
    expect(await a.call("counts")).toMatchObject({ count: 2, writes: 1 });
  }
  expect(receipts(dir)[old.operationId].outcome.result).toEqual(answer);
  expect(await b.call("counts")).toMatchObject({ count: 0, keyReads: 0, writes: 0 });
}));
