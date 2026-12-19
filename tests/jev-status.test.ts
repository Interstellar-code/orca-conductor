import { fork, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { defaultFactorySettings, type FactorySettings } from "../src/shared/factory-settings";
import { createJev } from "../src/worker/jev";
import type { KeyStore } from "../src/worker/keychain";
import { question } from "./jev-contract";

const DAY = 86_400_000;
const ok = { ok: true, value: undefined } as const;
const cleanup = new Set<() => Promise<void>>();
const mac = it.runIf(process.platform === "darwin");
afterEach(async () => {
  for (const stop of cleanup) await stop();
  cleanup.clear();
  vi.useRealTimers();
});
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "jev-status-"));
  const stores = new Map<string, FactorySettings>([["p", defaultFactorySettings()], ["q", defaultFactorySettings()]]);
  let key = "";
  const keychain = {
    async get() { return key ? { ok: true, value: key } : { ok: false, reason: "not-found" }; },
    async has() { return key ? ok : { ok: false, reason: "not-found" }; },
    async set(value) { key = value; return ok; },
    async remove() { key = ""; return ok; },
  } satisfies KeyStore;
  const get = vi.spyOn(keychain, "get");
  const set = vi.spyOn(keychain, "set");
  const remove = vi.spyOn(keychain, "remove");
  let names = ["jev-1.14.0", "jev-1.16.0"];
  const fetch = vi.fn<typeof globalThis.fetch>(async (url, init) => {
    if (String(url).endsWith("/models")) return Response.json({ models: names.map(name => ({ name })) });
    const request = JSON.parse(String(init?.body));
    const choice = "blue" in request.questions.choice.criteria ? "blue" : "b";
    return Response.json({ model: request.model, answers: { choice: { type: "choice", choice, probabilities: { [choice]: 0.9 } } } });
  });
  const active: ReturnType<typeof createJev>[] = [];
  function make(extra: Partial<Parameters<typeof createJev>[0]> = {}) {
    const service = createJev({ root, fetch, keychain, settings: p => stores.get(p), projects: () => [...stores.keys()], ...extra });
    active.push(service);
    const scope = (projectId = "p") => ({ projectId, operationId: randomUUID() });
    return { ...service,
      setKey: async (key: string) => (await service.setKey({ ...scope(), key })).result,
      refreshModels: async (projectId: string) => (await service.refreshModels(scope(projectId))).result,
      test: async (projectId: string, model: string) => (await service.test({ ...scope(projectId), model })).result,
      disconnect: async () => (await service.disconnect(scope())).result,
    };
  }
  cleanup.add(async () => {
    await Promise.all(active.map(v => v.stop()));
    rmSync(root, { force: true, recursive: true });
  });
  const select = (project: string, model?: string, enabled = true) => { stores.get(project)!.jev = { model, enabled }; };
  return { root, make, select, get, set, remove, fetch, catalog: (next: string[]) => { names = next; } };
}
const fakeKey = "fixture-provider-key-01";

mac("requires catalog, selected model and a fixed test for each project generation", async () => {
  const f = fixture();
  const j = f.make();
  expect(await j.model.ask({ ...question, projectId: "p" })).toEqual({ kind: "none", reason: "off" });
  expect(await j.setKey(fakeKey)).toEqual({ kind: "saved" });
  f.select("p", "jev-1.14.0");
  f.select("q", "jev-1.16.0");
  expect(await j.test("p", "jev-1.14.0")).toEqual({ kind: "none", reason: "not-connected" });
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.get).not.toHaveBeenCalled();
  expect(await j.refreshModels("p")).toEqual({ kind: "models", names: ["jev-1.14.0", "jev-1.16.0"] });
  expect(await j.live("p")).toBe(false);
  expect(await j.test("p", "jev-1.16.0")).toEqual({ kind: "none", reason: "not-connected" });
  expect(await j.test("p", "jev-1.14.0")).toEqual({ kind: "answer", choice: "blue", score: 0.9 });
  expect(await j.live("p")).toBe(true);
  expect(await j.live("q")).toBe(false);
  expect(await j.test("q", "jev-1.16.0")).toMatchObject({ kind: "answer" });
  const restarted = f.make();
  expect(await restarted.status("q")).toMatchObject({ connected: true, keySaved: true, mode: "on", freshness: "fresh" });
  expect(await restarted.live("q")).toBe(true);
  expect(f.get).toHaveBeenCalledTimes(1);
  expect(await restarted.model.ask({ ...question, projectId: "p" })).toEqual({ kind: "answer", choice: "b", score: 0.9 });
  f.select("p", "rules");
  expect(await restarted.model.ask({ ...question, projectId: "p" })).toEqual({ kind: "none", reason: "off" });
  f.select("p", "jev-1.14.0", false);
  expect(await restarted.live("p")).toBe(false);
  expect(await restarted.model.ask({ ...question, projectId: "p" })).toMatchObject({ kind: "answer" });
  const path = join(f.root, "jev-state.json");
  expect(lstatSync(path).mode & 0o777).toBe(0o600);
  expect(readFileSync(path, "utf8")).not.toContain(fakeKey);
  const generation = (await restarted.status("q")).generation;
  expect(await restarted.setKey("fixture-provider-key-02")).toEqual({ kind: "saved" });
  expect(await j.status("q")).toMatchObject({ connected: false, freshness: "missing" });
  expect((await j.status("q")).generation).not.toBe(generation);
});

mac("does not dispatch when normalized command output would truncate a stored key", async () => {
  const f = fixture();
  const j = f.make();
  const model = "jev-1.14.0";
  const key = "fixture-normalized-active-key-01";
  f.select("p", model);
  await j.setKey(key);
  await j.refreshModels("p");
  await j.test("p", model);

  const ask = (output: string) => j.model.ask({ ...question, projectId: "p", point: "cmdcheck", fields: { output } });
  const padding = "x".repeat(3980);
  expect(await ask(padding + "\x1b[31m" + "unrelated-output".repeat(4))).toMatchObject({ kind: "answer" });
  const calls = f.fetch.mock.calls.length;
  expect(JSON.parse(String(f.fetch.mock.lastCall?.[1]?.body)).state.output).toBe((padding + "unrelated-output".repeat(4)).slice(0, 4000));

  expect(await ask(padding + key.slice(0, 10) + "\x1b[31m" + key.slice(10))).toEqual({ kind: "none", reason: "no-input" });
  expect(f.fetch).toHaveBeenCalledTimes(calls);
});

it.runIf(process.platform === "darwin").each(["local refusal", "provider failure"])(
  "does not shorten a long Retry-After with a concurrent %s",
  async (later) => {
    vi.useFakeTimers();
    const f = fixture();
    let enter!: () => void;
    let resume!: () => void;
    const entered = new Promise<void>(resolve => { enter = resolve; });
    const held = new Promise<void>(resolve => { resume = resolve; });
    let count = 0;
    const j = f.make({ beforeDispatch: async kind => {
      if (later === "local refusal" && kind === "ask" && ++count === 1) {
        enter();
        await held;
      }
    } });
    f.select("p", "jev-1.14.0");
    await j.setKey(fakeKey);
    await j.refreshModels("p");
    await j.test("p", "jev-1.14.0");
    if (later === "provider failure") {
      f.fetch.mockImplementationOnce(async () => {
        enter();
        await held;
        return new Response("", { status: 500 });
      });
    }
    const input = { ...question, projectId: "p" };
    const pending = j.model.ask(input);
    await entered;
    f.fetch.mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "3600" } }));
    try {
      expect(await j.model.ask(input)).toMatchObject({ kind: "none", reason: "rate-limited" });
    } finally { resume(); }
    expect(await pending).toMatchObject({ kind: "none", reason: later === "local refusal" ? "rate-limited" : "unreachable" });
    const countAfterCooldown = f.fetch.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3_599_999);
    expect(await j.model.ask(input)).toMatchObject({ kind: "none", reason: "rate-limited" });
    expect(f.fetch).toHaveBeenCalledTimes(countAfterCooldown);
    await vi.advanceTimersByTimeAsync(1);
    expect(await j.model.ask(input)).toMatchObject({ kind: "answer" });
  },
);

mac("does not poll unreadable state while off and backs off after enabling", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const timer = vi.spyOn(globalThis, "setTimeout");
  const j = f.make();
  writeFileSync(join(f.root, "jev-state.json"), "{corrupt", { mode: 0o600 });
  j.start();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(timer.mock.calls.map(([, delay]) => delay)).toEqual([0]);

  f.select("p", "jev-1.14.0");
  j.settingsChanged();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(timer.mock.calls.map(([, delay]) => delay)).toEqual([0, 0, 900_000]);
  expect(f.fetch).not.toHaveBeenCalled();
  expect(f.get).not.toHaveBeenCalled();
  await j.stop();
  await vi.advanceTimersByTimeAsync(900_000);
  expect(timer).toHaveBeenCalledTimes(3);
});

mac("refreshes at expiry, backs off after throttling and stops on rejection", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const j = f.make();
  f.select("p", "jev-1.14.0");
  await j.setKey(fakeKey);
  await j.refreshModels("p");
  await j.test("p", "jev-1.14.0");
  f.fetch.mockResolvedValueOnce(new Response("", { status: 500 }));
  expect(await j.refreshModels("p")).toEqual({ kind: "none", reason: "unreachable" });
  expect(await j.live("p")).toBe(true);
  j.start();
  await vi.advanceTimersByTimeAsync(0);
  f.fetch.mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "1200" } }));
  await vi.advanceTimersByTimeAsync(DAY);
  expect(f.fetch).toHaveBeenCalledTimes(4);
  expect(await j.live("p")).toBe(false);
  await vi.advanceTimersByTimeAsync(1_200_000 - 1);
  expect(f.fetch).toHaveBeenCalledTimes(4);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.fetch).toHaveBeenCalledTimes(5);
  expect(await j.live("p")).toBe(true);
  f.fetch.mockResolvedValueOnce(new Response("", { status: 401 }));
  await vi.advanceTimersByTimeAsync(DAY);
  expect(await j.status("p")).toMatchObject({ mode: "key-rejected", connected: false });
  await vi.advanceTimersByTimeAsync(DAY);
  expect(f.fetch).toHaveBeenCalledTimes(6);
  await j.stop();
  j.settingsChanged();
  await vi.advanceTimersByTimeAsync(DAY);
  expect(f.fetch).toHaveBeenCalledTimes(6);
});

it.runIf(process.platform === "darwin").each(["successful test", "shorter refresh failure"])(
  "honors an early catalog Retry-After despite a %s",
  async (later) => {
    vi.useFakeTimers();
    const f = fixture();
    const j = f.make();
    f.select("p", "jev-1.14.0");
    await j.setKey(fakeKey);
    await j.refreshModels("p");
    await j.test("p", "jev-1.14.0");
    j.start();
    await vi.advanceTimersByTimeAsync(DAY - 1000);

    f.fetch.mockResolvedValueOnce(new Response("", { status: 429, headers: { "Retry-After": "1200" } }));
    expect(await j.refreshModels("p")).toEqual({ kind: "none", reason: "rate-limited" });
    if (later === "successful test") {
      expect(await j.test("p", "jev-1.14.0")).toMatchObject({ kind: "answer" });
    } else {
      f.fetch.mockResolvedValueOnce(new Response("", { status: 500 }));
      expect(await j.refreshModels("p")).toEqual({ kind: "none", reason: "unreachable" });
    }
    expect(await j.live("p")).toBe(true);
    await vi.advanceTimersByTimeAsync(1_200_000 - 1);
    expect(await j.live("p")).toBe(false);
    expect(f.fetch).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.fetch).toHaveBeenCalledTimes(5);
    expect(await j.live("p")).toBe(true);
  },
);

mac("does not refresh an expired list for disabled projects; eligibility wakes the scheduler", async () => {
  vi.useFakeTimers();
  const f = fixture();
  const j = f.make();
  f.select("p", "jev-1.14.0", false);
  await j.setKey(fakeKey);
  await j.refreshModels("p");
  await j.test("p", "jev-1.14.0");
  await vi.advanceTimersByTimeAsync(DAY);
  const next = f.make();
  next.start();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.fetch).toHaveBeenCalledTimes(2);
  expect(f.get).toHaveBeenCalledTimes(1);
  f.catalog(["jev-1.16.0"]);
  f.select("p", "jev-1.14.0");
  next.settingsChanged();
  await vi.advanceTimersByTimeAsync(0);
  expect(await next.models()).toMatchObject({ names: ["jev-1.16.0"], freshness: "fresh" });
  expect(await next.live("p")).toBe(false);
});

mac("discards a late failed catalog response after invalidation and permits only one current flight", async () => {
  const f = fixture();
  const j = f.make();
  const other = f.make();
  await j.setKey(fakeKey);
  let sent!: () => void;
  const dispatched = new Promise<void>(resolve => { sent = resolve; });
  let complete!: (response: Response) => void;
  f.fetch.mockImplementationOnce(async () => { sent(); return new Promise(resolve => { complete = resolve; }); });
  const refresh = j.refreshModels("p");
  await dispatched;
  expect(await other.refreshModels("q")).toEqual({ kind: "busy" });
  expect(await other.disconnect()).toEqual({ kind: "disconnected" });
  complete(new Response("", { status: 401 }));
  expect(await refresh).toEqual({ kind: "none", reason: "not-connected" });
  expect(await other.status("p")).toMatchObject({ keySaved: false, connected: false });
  expect(f.fetch).toHaveBeenCalledTimes(1);
});

mac("prevents Keychain mutation if durable invalidation fails and blocks after deletion failure", async () => {
  const f = fixture();
  const j = f.make();
  await j.setKey(fakeKey);
  const fail = f.make({ write: () => { throw new Error("disk"); } });
  expect(await fail.disconnect()).toEqual({ kind: "uncertain" });
  expect(f.remove).not.toHaveBeenCalled();
  f.remove.mockRejectedValueOnce(new Error("unavailable"));
  expect(await j.disconnect()).toEqual({ kind: "unavailable" });
  const restart = f.make();
  expect(await restart.status("p")).toMatchObject({ blocked: "mutation", connected: false, keySaved: true });
  expect(await restart.refreshModels("p")).toEqual({ kind: "none", reason: "not-connected" });
  expect(f.get).not.toHaveBeenCalled();
});

type WorkerKind = "ask" | "test" | "refresh" | "auto";
let bundle: Promise<string> | undefined;
const workerCode = `
import { existsSync, writeFileSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createJev } from "./src/worker/jev";
import { defaultFactorySettings } from "./src/shared/factory-settings";
const root = process.argv[2];
const marker = join(root, "fake-key-saved");
const fakeKey = "fixture-provider-key-01";
const settings = defaultFactorySettings();
settings.jev = { enabled: true, model: "jev-1.14.0" };
let now = 0, admission, beforeWire, response, hold, waits = 0, reads = 0, sends = 0;
const ok = { ok: true, value: undefined };
const service = createJev({
  root, settings: () => settings, projects: () => ["p"], now: () => now,
  wait: async () => { waits++; },
  keychain: {
    get: async () => { reads++; return existsSync(marker) ? { ok: true, value: fakeKey } : { ok: false, reason: "not-found" }; },
    has: async () => existsSync(marker) ? ok : { ok: false, reason: "not-found" },
    set: async () => { writeFileSync(marker, "", { mode: 0o600 }); return ok; },
    remove: async () => { rmSync(marker, { force: true }); return ok; },
  },
  async beforeDispatch(kind) {
    if (hold !== "admission") return;
    await new Promise(resolve => { admission = resolve; process.send({ event: "admitted", kind }); });
    hold = undefined;
  },
  startTransport(send) {
    if (hold !== "wire") return { started: Promise.resolve(), result: send() };
    let started;
    const signal = new Promise(resolve => { started = resolve; });
    const result = new Promise(resolve => {
      beforeWire = () => { resolve(send()); started(); };
      process.send({ event: "before-wire" });
    });
    return { started: signal, result };
  },
  async fetch(url, init) {
    sends++;
    let status = 200;
    if (hold === "wire") {
      hold = undefined;
      status = await new Promise(resolve => { response = resolve; process.send({ event: "sent" }); });
    }
    if (status !== 200) return new Response("synthetic", { status });
    if (String(url).endsWith("/models")) return Response.json({ models: [{ name: "jev-1.14.0" }] });
    const data = JSON.parse(init.body);
    const choice = "blue" in data.questions.choice.criteria ? "blue" : "b";
    return Response.json({ model: "jev-1.14.0", answers: { choice: { type: "choice", choice, probabilities: { [choice]: 0.9 } } } });
  },
});
process.on("message", async ({ id, command, argument }) => {
  let result;
  const scope = () => ({ projectId: "p", operationId: randomUUID() });
  switch (command) {
    case "setup":
      await service.setKey({ ...scope(), key: fakeKey });
      await service.refreshModels(scope());
      result = (await service.test({ ...scope(), model: "jev-1.14.0" })).result;
      break;
    case "admit": admission(); break;
    case "wire": beforeWire(); break;
    case "reply": response(argument); break;
    case "ask": result = await service.model.ask({ projectId: "p", point: "route", repoRoot: "/repo", text: "Which?", choices: ["a", "b"], fields: { title: "title" } }); break;
    case "test": result = (await service.test({ ...scope(), model: "jev-1.14.0" })).result; break;
    case "refresh": result = (await service.refreshModels(scope())).result; break;
    case "auto": now += ${DAY}; service.start(); break;
    case "hold": hold = argument; break;
    case "disconnect": result = (await service.disconnect(scope())).result; break;
    case "rotate": result = (await service.setKey({ ...scope(), key: "fixture-provider-key-02" })).result; break;
    case "status": result = await service.status("p"); break;
    case "counts": result = { reads, sends, waits }; break;
  }
  process.send({ id, result });
});
process.send({ event: "ready" });
`;

async function workers() {
  const root = mkdtempSync(join(tmpdir(), "jev-workers-"));
  const file = join(root, "worker.cjs");
  const source = await (bundle ??= build({ stdin: { contents: workerCode, resolveDir: process.cwd(), loader: "ts" },
    platform: "node", format: "cjs", bundle: true, write: false }).then(result => result.outputFiles[0].text));
  writeFileSync(file, source);
  const children: ChildProcess[] = [];
  cleanup.add(async () => {
    await Promise.all(children.map(async child => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const done = once(child, "exit");
      child.kill("SIGKILL");
      await done;
    }));
    rmSync(root, { force: true, recursive: true });
  });
  async function spawnWorker() {
    const child = fork(file, [root]);
    children.push(child);
    let id = 0;
    type Message = { id?: number; result?: unknown; event?: string };
    function receive(matches: (msg: Message) => boolean): Promise<Message> {
      return new Promise((resolve, reject) => {
        function exit() { child.off("message", receiveMessage); reject(new Error("worker exited before IPC response")); }
        function receiveMessage(msg: Message) {
          if (!matches(msg)) return;
          child.off("message", receiveMessage);
          child.off("exit", exit);
          resolve(msg);
        }
        child.on("message", receiveMessage);
        child.once("exit", exit);
      });
    }
    const event = (name: string) => receive(msg => msg.event === name);
    await event("ready");
    return { event, call(command: string, argument?: unknown) {
      const current = ++id;
      const reply = receive(msg => msg.id === current);
      child.send({ id: current, command, argument });
      return reply.then(msg => msg.result);
    } };
  }
  return Promise.all([spawnWorker(), spawnWorker()]);
}

it.runIf(process.platform === "darwin").each(["ask", "test", "refresh", "auto"] as WorkerKind[])(
  "invalidates an admitted %s before credential access in another process",
  async kind => {
    const [a, b] = await workers();
    expect(await b.call("setup")).toMatchObject({ kind: "answer" });
    await a.call("hold", "admission");
    const admitted = a.event("admitted");
    const response = a.call(kind);
    await admitted;
    expect(await b.call("rotate")).toEqual({ kind: "saved" });
    await a.call("admit");
    if (kind !== "auto") expect(await response).toEqual({ kind: "none", reason: "not-connected" });
    else await response;
    expect(await a.call("status")).toMatchObject({ connected: false, freshness: "missing" });
    expect(await a.call("counts")).toMatchObject({ reads: 0, sends: 0 });
  },
);

it.runIf(process.platform === "darwin").each(["ask", "test", "refresh", "auto"] as WorkerKind[])(
  "fences %s while deferred dispatch is paused and rejects its late response",
  async kind => {
    const [a, b] = await workers();
    await b.call("setup");
    await a.call("hold", "wire");
    const beforeWire = a.event("before-wire");
    const result = a.call(kind);
    await beforeWire;
    expect(await b.call("disconnect")).toEqual({ kind: "busy" });
    expect(await b.call("counts")).toMatchObject({ waits: 4 });
    const sent = a.event("sent");
    await a.call("wire");
    await sent;
    expect(await b.call("disconnect")).toEqual({ kind: "disconnected" });
    await a.call("reply", kind === "ask" || kind === "test" ? 200 : 401);
    if (kind !== "auto") expect(await result).toEqual({ kind: "none", reason: "not-connected" });
    else await result;
    expect(await a.call("status")).toMatchObject({ connected: false, freshness: "missing" });
    expect(await a.call("counts")).toMatchObject({ reads: 1, sends: 1 });
  },
);
