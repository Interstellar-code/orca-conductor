import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { RequestListener } from "node:http";
import { createServer, request, type RequestOptions } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { createJev, createTypeSafe } from "../src/worker/jev";
import { createJevHttps, TYPESAFE_ORIGIN } from "../src/worker/jev-https";
import type { KeyStore } from "../src/worker/keychain";

const local = it.runIf(process.platform === "darwin");
const fakeKey = "fixture-provider-key-01";
const model = "jev-latest";
const scope = () => ({ projectId: "p", operationId: randomUUID() });
let tls: { key: Buffer; cert: Buffer };
beforeAll(() => {
  if (process.platform !== "darwin") return;
  const dir = mkdtempSync(join(tmpdir(), "jev-tls-"));
  try {
    const key = join(dir, "loopback-key.pem"), cert = join(dir, "loopback-cert.pem");
    execFileSync("/usr/bin/openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-keyout", key, "-out", cert], { stdio: "ignore" });
    tls = { key: readFileSync(key), cert: readFileSync(cert) };
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
afterAll(() => { tls?.key.fill(0); });

function gate<T = void>() {
  let release!: (value: T) => void;
  const wait = new Promise<T>(resolve => { release = resolve; });
  return { wait, release };
}

async function loopback(handler: RequestListener, run: (port: number) => Promise<void>) {
  const server = createServer(tls, handler);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try { await run((server.address() as AddressInfo).port); }
  finally { server.closeAllConnections(); const closed = once(server, "close"); server.close(); await closed; }
}

function transport(port: number, overrides: RequestOptions = {}) {
  const open = vi.fn((url: URL, options: RequestOptions, callback: Parameters<typeof request>[2]) => request(
    new URL(url.pathname, `https://localhost:${port}`), { ...options, ca: tls.cert, family: 4, ...overrides }, callback,
  ));
  return { ...createJevHttps(open), open };
}

local.each([421, 302])("does not repeat either GET or POST after HTTP %i", status => {
  const paths: string[] = [];
  return loopback((req, res) => {
    paths.push(req.url!);
    expect(req.headers.authorization).toBe(`Bearer ${fakeKey}`);
    req.resume();
    res.writeHead(status, { Location: "/never-follow" });
    res.end("ignored body");
  }, async port => {
    const wire = transport(port);
    const provider = createTypeSafe(wire.fetch, Date.now);
    const invalid = { kind: "none", reason: "invalid-answer" };
    for (const call of [provider.list, (key: string, signal: AbortSignal) => provider.test(key, model, signal)]) {
      const { started, result } = wire.startTransport<unknown>(() => call(fakeKey, new AbortController().signal));
      await started;
      expect(await result).toEqual(invalid);
    }
    expect(paths).toEqual(["/v1/models", "/v1/systemone"]);
    expect(wire.open).toHaveBeenCalledTimes(2);
    expect(wire.open.mock.calls.every(([, options]) => options.agent === false && options.rejectUnauthorized === true)).toBe(true);
    const forbidden = createTypeSafe(wire.fetch, Date.now, "https://different.invalid");
    const refused = wire.startTransport(() => forbidden.list(fakeKey, new AbortController().signal));
    await refused.started;
    expect(await refused.result).toEqual({ kind: "none", reason: "unreachable" });
    expect(wire.open).toHaveBeenCalledTimes(2);
  });
});

local("does not publish start while waiting for DNS; abort cancels before queued bytes can escape", () => {
  const hit = vi.fn();
  return loopback((req, res) => { hit(); res.end(); }, async port => {
    const lookup = gate<() => void>();
    const wire = transport(port, { lookup: (_host, _opts, done) => lookup.release(() => done(null, "127.0.0.1", 4)) });
    const provider = createTypeSafe(wire.fetch, Date.now);
    const controller = new AbortController();
    const attempt = wire.startTransport(() => provider.list(fakeKey, controller.signal));
    let started = false;
    void attempt.started.then(() => { started = true; });
    const lateLookup = await lookup.wait;
    expect(started).toBe(false);
    controller.abort();
    await attempt.started;
    lateLookup();
    expect(await attempt.result).toEqual({ kind: "none", reason: "timeout" });
    expect(hit).not.toHaveBeenCalled();
    expect(wire.open).toHaveBeenCalledTimes(1);
  });
});

local("requires a trusted local certificate and bounds response bytes before decoding", () => loopback((req, res) => {
  res.writeHead(200);
  res.end("x".repeat(1_048_577));
}, async port => {
  for (const [ca, reason] of [[undefined, "unreachable"], [tls.cert, "invalid-answer"]] as const) {
    const wire = transport(port, { ca });
    const provider = createTypeSafe(wire.fetch, Date.now);
    const { started, result } = wire.startTransport(() => provider.list(fakeKey, new AbortController().signal));
    await started;
    expect(await result).toEqual({ kind: "none", reason });
  }
}));

local.each(["set", "disconnect"] as const)("keeps %s behind actual dispatch and discards the old response", action => {
  const arrived = gate(), reply = gate();
  return loopback(async (req, res) => {
    arrived.release();
    await reply.wait;
    res.end(JSON.stringify({ models: [{ name: model }] }));
  }, async port => {
    const dir = mkdtempSync(join(tmpdir(), "jev-https-generation-"));
    const dns = gate<() => void>();
    const wire = transport(port, { lookup: (_host, _opts, done) => dns.release(() => done(null, "127.0.0.1", 4)) });
    const ok = { ok: true, value: undefined } as const;
    const get = vi.fn<KeyStore["get"]>(async () => ({ ok: true, value: fakeKey }));
    const set = vi.fn<KeyStore["set"]>(async () => ok);
    const remove = vi.fn<KeyStore["remove"]>(async () => ok);
    const keychain = { get, set, remove, has: async () => ok };
    const options = { root: dir, ...wire, keychain, projects: () => ["p"], settings: () => defaultFactorySettings() };
    const a = createJev(options), b = createJev(options);
    try {
      expect(await a.setKey({ ...scope(), key: fakeKey })).toMatchObject({ result: { kind: "saved" } });
      const pending = a.refreshModels(scope());
      const connect = await dns.wait;
      const rotate = action === "set" ? b.setKey({ ...scope(), key: "fixture-provider-key-02" }) : b.disconnect(scope());
      await new Promise(resolve => setImmediate(resolve));
      expect(set).toHaveBeenCalledTimes(1);
      expect(remove).not.toHaveBeenCalled();
      connect();
      await arrived.wait;
      expect(await rotate).toMatchObject({ result: { kind: action === "set" ? "saved" : "disconnected" } });
      reply.release();
      expect(await pending).toEqual({ result: { kind: "none", reason: "not-connected" } });
      expect(await b.models()).toMatchObject({ freshness: "missing", names: [] });
      expect(wire.open).toHaveBeenCalledTimes(1);
      expect(get).toHaveBeenCalledTimes(1);
    } finally { reply.release(); await Promise.all([a.stop(), b.stop()]); rmSync(dir, { recursive: true, force: true }); }
  });
});

local("does not open a stale request if invalidation commits before dispatch", () => {
  const hit = vi.fn();
  return loopback((_req, res) => { hit(); res.end(); }, async port => {
    const dir = mkdtempSync(join(tmpdir(), "jev-https-no-stale-"));
    const wire = transport(port);
    const admitted = gate(), resume = gate();
    const ok = { ok: true, value: undefined } as const;
    const get = vi.fn<KeyStore["get"]>(async () => ({ ok: true, value: fakeKey }));
    const keychain = { get, set: async () => ok, remove: async () => ok, has: async () => ok };
    const options = { root: dir, ...wire, keychain, projects: () => ["p"], settings: () => defaultFactorySettings() };
    const a = createJev({ ...options, beforeDispatch: async () => { admitted.release(); await resume.wait; } });
    const b = createJev(options);
    try {
      await a.setKey({ ...scope(), key: fakeKey });
      const stale = a.refreshModels(scope());
      await admitted.wait;
      expect(await b.disconnect(scope())).toMatchObject({ result: { kind: "disconnected" } });
      resume.release();
      expect(await stale).toEqual({ result: { kind: "none", reason: "not-connected" } });
      expect(wire.open).not.toHaveBeenCalled();
      expect(hit).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
    } finally { resume.release(); await Promise.all([a.stop(), b.stop()]); rmSync(dir, { recursive: true, force: true }); }
  });
});

local("waits for response cancellation before shutdown clears the durable flight", () => {
  const streaming = gate(), disconnected = gate();
  return loopback((req, res) => {
    res.once("close", () => disconnected.release());
    res.writeHead(200);
    res.write('{"models":[');
    streaming.release();
  }, async port => {
    const dir = mkdtempSync(join(tmpdir(), "jev-https-stop-"));
    const wire = transport(port);
    const ok = { ok: true, value: undefined } as const;
    const keychain: KeyStore = { get: async () => ({ ok: true, value: fakeKey }), set: async () => ok, remove: async () => ok, has: async () => ok };
    const a = createJev({ root: dir, ...wire, keychain, projects: () => ["p"], settings: () => defaultFactorySettings() });
    try {
      await a.setKey({ ...scope(), key: fakeKey });
      const pending = a.refreshModels(scope());
      await streaming.wait;
      expect(await a.status("p")).toMatchObject({ blocked: "flight" });
      await a.stop();
      await disconnected.wait;
      expect(await pending).toEqual({ result: { kind: "none", reason: "timeout" } });
      expect(await a.status("p")).not.toMatchObject({ blocked: "flight" });
      expect(wire.open.mock.calls[0][0].origin).toBe(TYPESAFE_ORIGIN);
      expect(wire.open).toHaveBeenCalledTimes(1);
    } finally { await a.stop(); rmSync(dir, { recursive: true, force: true }); }
  });
});
