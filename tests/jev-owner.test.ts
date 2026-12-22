import { randomUUID } from "node:crypto";
import { mkdtempSync, lstatSync, readFileSync, renameSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { createOwnerRegistry } from "../src/worker/approval-grants";
import { readFactorySettings, updateFactorySettings } from "../src/worker/factory-settings";
import { createJev, JEV_OWNER_SCHEMAS, type JevDeps } from "../src/worker/jev";
import type { KeyStore } from "../src/worker/keychain";

const roots = new Set<string>();
const stops: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(stops.splice(0).map(stop => stop()));
  for (const root of roots) rmSync(root, { force: true, recursive: true });
  roots.clear();
});
const mac = it.runIf(process.platform === "darwin");
const scope = (projectId = "p") => ({ projectId, operationId: randomUUID() });
const fakeKey = "fixture-provider-key-01";
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "jev-owner-"));
  roots.add(root);
  const project = mkdtempSync(join(tmpdir(), "jev-project-"));
  roots.add(project);
  const config = { ...defaultFactorySettings(), jev: { enabled: false, model: "jev-latest" } };
  let saved = false;
  const ok = { ok: true, value: undefined } as const;
  const keychain = {
    get: vi.fn<KeyStore["get"]>(async () => ({ ok: true, value: fakeKey })),
    has: vi.fn<KeyStore["has"]>(async () => saved ? ok : { ok: false, reason: "not-found" }),
    set: vi.fn<KeyStore["set"]>(async () => { saved = true; return ok; }),
    remove: vi.fn<KeyStore["remove"]>(async () => { saved = false; return ok; }),
  };
  const fetch = vi.fn<typeof globalThis.fetch>(async url => String(url).endsWith("/models")
    ? Response.json({ models: [{ name: "jev-latest" }, { name: "jev-preview" }] })
    : Response.json({ model: "jev-1.14.0", answers: { choice: { type: "choice", choice: "blue", confidence: 0.1, probabilities: { blue: 0.9 } } } }));
  const event = vi.fn<NonNullable<JevDeps["event"]>>().mockResolvedValue(undefined);
  function make(extra: Partial<JevDeps> = {}) {
    const service = createJev({ root, fetch, keychain, event, settings: () => config, projects: () => ["p"], ...extra });
    stops.push(service.stop);
    return service;
  }
  return { root, project, config, keychain, fetch, event, make };
}
function overwrite(_root: string, file: string, value: unknown) {
  const tmp = `${file}.test`;
  writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  renameSync(tmp, file);
}

mac("receipts survive restart, replay non-key results and never assert key equality", async () => {
  const f = fixture();
  const a = f.make();
  const request = { ...scope(), key: fakeKey };
  expect(await a.setKey(request)).toEqual({ result: { kind: "saved" } });
  expect(await a.model.test("jev-latest")).toEqual({ kind: "none", reason: "refused" });
  expect(await a.models()).toMatchObject({ names: [], freshness: "missing" });
  expect(await a.status("p")).toMatchObject({ keySaved: true, connected: false, mode: "off" });
  expect(f.keychain.get).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
  const b = f.make();
  expect(await b.setKey(request)).toEqual({ result: { kind: "id-used" } });
  expect(await b.setKey({ ...request, key: "fixture-provider-key-02" })).toEqual({ result: { kind: "id-used" } });
  expect(f.keychain.set).toHaveBeenCalledTimes(1);
  const list = scope();
  const catalog = await b.refreshModels(list);
  expect(catalog).toEqual({ result: { kind: "models", names: ["jev-latest", "jev-preview"] } });
  expect(await a.refreshModels(list)).toEqual(catalog);
  expect(await a.refreshModels({ ...list, projectId: "q" })).toEqual({ result: { kind: "id-used" } });
  expect(await a.disconnect(list)).toEqual({ result: { kind: "id-used" } });
  const tested = { ...scope(), model: "jev-latest" };
  expect(await a.test(tested)).toEqual({ result: { kind: "answer", choice: "blue", score: 0.9 } });
  expect(await b.test(tested)).toEqual(await a.test(tested));
  expect(await b.test({ ...tested, model: "jev-preview" })).toEqual({ result: { kind: "id-used" } });
  expect(await b.test({ ...scope(), model: "jev-latest" })).toMatchObject({ result: { kind: "answer" } });
  expect(f.fetch).toHaveBeenCalledTimes(3);
  expect(f.event).toHaveBeenCalledTimes(1);
  expect(f.event).toHaveBeenCalledWith(expect.objectContaining({ kind: "you", actor: "user", action: "jev-connected", data: { model: "jev-latest" } }));
  f.keychain.remove.mockResolvedValueOnce({ ok: false, reason: "not-found" });
  const disconnect = scope();
  expect(await b.disconnect(disconnect)).toEqual({ result: { kind: "disconnected" } });
  expect(await a.disconnect(disconnect)).toEqual({ result: { kind: "disconnected" } });
  expect(f.keychain.remove).toHaveBeenCalledTimes(1);
  expect(f.event).toHaveBeenCalledTimes(2);
  expect(f.event).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "you", actor: "user", action: "jev-disconnected", data: { model: "jev-latest" } }));
  const path = join(f.root, "jev-operation-receipts.json");
  expect(lstatSync(path).mode & 0o777).toBe(0o600);
  expect(readFileSync(path, "utf8")).not.toContain(fakeKey);
});

mac("reports event failure separately and never repeats the event on replay", async () => {
  const f = fixture();
  const a = f.make();
  await a.setKey({ ...scope(), key: fakeKey });
  await a.refreshModels(scope());
  f.event.mockRejectedValueOnce(new Error(fakeKey));
  const input = { ...scope(), model: "jev-latest" };
  const result = await a.test(input);
  expect(result).toEqual({ result: { kind: "answer", choice: "blue", score: 0.9 }, eventFailed: true });
  expect(await f.make().test(input)).toEqual(result);
  expect(await a.status("p")).toMatchObject({ connected: true, keySaved: true });
  expect(f.event).toHaveBeenCalledTimes(1);
});

mac("reduces lost receipt writes to an uncertain reservation without redoing the effect", async () => {
  const f = fixture();
  const initial = f.make();
  await initial.status("p");
  const input = { ...scope(), key: fakeKey };
  let remaining = 2;
  const failing = f.make({ write(root, file, value) {
    if (file.endsWith("receipts.json") && --remaining === 0) throw new Error("receipt failure");
    overwrite(root, file, value);
  } });
  expect(await failing.setKey(input)).toEqual({ result: { kind: "uncertain" } });
  expect(await f.make().setKey(input)).toEqual({ result: { kind: "uncertain" } });
  expect(f.keychain.set).toHaveBeenCalledTimes(1);
  expect(await initial.status("p")).toMatchObject({ connected: false, keySaved: true });
  expect(readFileSync(join(f.root, "jev-operation-receipts.json"), "utf8")).not.toContain(fakeKey);
});

mac("refuses mutations after reservation or invalidation write failure and partial stores", async () => {
  const f = fixture();
  await f.make().status("p");
  const args = { ...scope(), key: fakeKey };
  const noReserve = f.make({ write: () => { throw new Error("reservation failure"); } });
  expect(await noReserve.setKey(args)).toEqual({ result: { kind: "uncertain" } });
  const noInvalidate = f.make({ write(root, file, value) {
    if (file.endsWith("jev-state.json")) throw new Error("invalidation failure");
    overwrite(root, file, value);
  } });
  expect(await noInvalidate.setKey(args)).toEqual({ result: { kind: "uncertain" } });
  expect(await f.make().setKey(args)).toEqual({ result: { kind: "uncertain" } });
  rmSync(join(f.root, "jev-operation-receipts.json"));
  expect(await f.make().setKey({ ...scope(), key: fakeKey })).toEqual({ result: { kind: "state-unreadable" } });
  expect(f.keychain.set).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
});

mac("rejects a valid but truncated receipt ledger before replay or new effects after restart", async () => {
  const f = fixture();
  const a = f.make();
  const set = { ...scope(), key: fakeKey };
  const discover = scope();
  expect(await a.setKey(set)).toEqual({ result: { kind: "saved" } });
  expect(await a.refreshModels(discover)).toMatchObject({ result: { kind: "models" } });
  const path = join(f.root, "jev-operation-receipts.json");
  const original = JSON.parse(readFileSync(path, "utf8"));
  for (const ledger of [{}, { [set.operationId]: original[set.operationId] }]) {
    overwrite(f.root, path, ledger);
    const b = f.make();
    expect(await b.models()).toMatchObject({ kind: "state-unreadable", names: [] });
    expect(await b.setKey(set)).toEqual({ result: { kind: "state-unreadable" } });
    expect(await b.refreshModels(discover)).toEqual({ result: { kind: "state-unreadable" } });
    expect(await b.disconnect(scope())).toEqual({ result: { kind: "state-unreadable" } });
  }
  expect(f.keychain.set).toHaveBeenCalledTimes(1);
  expect(f.keychain.remove).not.toHaveBeenCalled();
  expect(f.fetch).toHaveBeenCalledTimes(1);
});

it.runIf(process.platform === "darwin").each(["empty", "wrong project", "wrong inode"])(
  "fails closed with an in-flight owner receipt that is %s",
  async (damage) => {
    const f = fixture();
    const a = f.make();
    await a.setKey({ ...scope(), key: fakeKey });
    let unblock!: (response: Response) => void;
    let sent!: () => void;
    const sentBarrier = new Promise<void>(resolve => { sent = resolve; });
    f.fetch.mockImplementationOnce(() => new Promise(resolve => { unblock = resolve; sent(); }));
    const operation = scope();
    const pending = a.refreshModels(operation);
    await sentBarrier;
    const path = join(f.root, "jev-operation-receipts.json");
    const original = JSON.parse(readFileSync(path, "utf8"));
    const ledger = JSON.parse(JSON.stringify(original));
    if (damage === "empty") delete ledger[operation.operationId];
    else if (damage === "wrong project") ledger[operation.operationId].input.projectId = "q";
    else ledger[operation.operationId].lease.ino = "999999";
    try {
      overwrite(f.root, path, ledger);
      const b = f.make();
      expect(await b.refreshModels(operation)).toEqual({ result: { kind: "state-unreadable" } });
      expect(await b.disconnect(scope())).toEqual({ result: { kind: "state-unreadable" } });
      expect(f.keychain.remove).not.toHaveBeenCalled();
      expect(f.fetch).toHaveBeenCalledTimes(1);
    } finally {
      overwrite(f.root, path, original);
      unblock(Response.json({ models: [{ name: "jev-latest" }] }));
      await pending;
    }
  },
);

it("requires both dashboard provenance and positive bound host proof, with strict operation envelopes", async () => {
  const f = fixture();
  const s = f.make();
  const other = { panel: { id: "sidebar", surface: "panel", contributionId: "dashboard" } };
  const proven = { panel: { ...other.panel } };
  const actions = {
    jevSetKey: vi.fn(s.setKey), jevRefreshModels: vi.fn(s.refreshModels),
    jevTest: vi.fn(s.test), jevDisconnect: vi.fn(s.disconnect), jevRecover: vi.fn(s.recover),
  };
  const authority = vi.fn((context: unknown, project: string) => context === proven && project === "p");
  const registry = createOwnerRegistry({
    approvals: {} as never, store: {} as never, workspace: async () => ({ ok: true, projectId: "p", root: f.project }) as never,
    resolveTeam: async () => null, changed: () => {}, notify: async () => false,
    jev: { panelOnly: true, verify: authority, actions },
  });
  const handlers = new Map<string, (input: unknown, context: unknown) => unknown>();
  registry.registerPanels({ handle(name, handler) { handlers.set(name, handler); return { dispose() {} }; } });
  for (const name of Object.keys(JEV_OWNER_SCHEMAS) as (keyof typeof JEV_OWNER_SCHEMAS)[]) {
    const input = { ...scope(),
      ...(name === "jevSetKey" ? { key: fakeKey } : name === "jevTest" ? { model: "jev-latest" } : name === "jevRecover" ? { generation: randomUUID() } : {}),
    };
    const handler = handlers.get(`api.${name}`)!;
    expect(await handler(input, other)).toMatchObject({ ok: false, code: "GRANT_FORBIDDEN" });
    expect(await handler(input, { panel: { ...other.panel, surface: "editor" } })).toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
    for (const invalid of [{ ...input, operationId: "junk" }, { ...input, proof: true }, { ...input, projectId: "q" }]) {
      expect(await handler(invalid, proven)).toMatchObject({ ok: false, code: "GRANT_FORBIDDEN" });
    }
    expect(actions[name]).not.toHaveBeenCalled();
    expect(await handler(input, proven)).not.toHaveProperty("code");
    expect(actions[name]).toHaveBeenCalledExactlyOnceWith(input);
  }
  registry.dispose();
});

mac("binds a command judge write to the reviewed connection generation under the model lock", async () => {
  const f = fixture();
  const service = f.make();
  const model = "jev-latest";
  const connect = async () => {
    await service.setKey({ ...scope(), key: fakeKey });
    await service.refreshModels(scope());
    expect(await service.test({ ...scope(), model })).toMatchObject({ result: { kind: "answer" } });
    return (await service.status("p")).generation!;
  };
  const reviewed = await connect();
  const withJevModelSelection = service.withModelSelection;
  expect(await updateFactorySettings(f.project, settings => ({ ...settings, jev: { enabled: true, model } }), { withJevModelSelection }))
    .toMatchObject({ ok: true });
  const save = (commandJudgeGeneration: string) => updateFactorySettings(f.project, settings => ({
    ...settings, commands: [{ id: "test", line: "test", name: "Test", judge: "jev", scope: null, timeoutMinutes: 1 }],
  }), { withJevModelSelection, commandJudgeGeneration });
  await service.disconnect(scope());
  const current = await connect();
  expect(await save(reviewed)).toMatchObject({ ok: false, error: { code: "jev_model_unavailable" } });
  expect(await readFactorySettings(f.project)).toMatchObject({ ok: true, settings: { commands: [] } });
  expect(await save(current)).toMatchObject({ ok: true, settings: { commands: [{ judge: "jev" }] } });
});

mac("validates only changed non-rules selection inside the serialized settings write", async () => {
  const f = fixture();
  let now = 0;
  const s = f.make({ now: () => now });
  const path = join(f.project, ".conductor", "factory.json");
  const edit = (model: string | undefined, recheck?: () => Promise<void>, expectedRevision?: string) => updateFactorySettings(f.project, settings => (
    { ...settings, jev: { ...settings.jev, model } }
  ), { withJevModelSelection: s.withModelSelection, recheck, expectedRevision });
  expect(await edit("jev-latest")).toMatchObject({ ok: false, error: { code: "jev_model_unavailable" } });
  await s.setKey({ ...scope(), key: fakeKey });
  await s.refreshModels(scope());
  expect(await edit("unknown")).toMatchObject({ ok: false, error: { code: "jev_model_unavailable" } });
  expect(await edit("jev-latest")).toMatchObject({ ok: true });
  expect(await edit("jev-preview", undefined, "defaults")).toMatchObject({ ok: false, error: { code: "stale_revision" } });
  const old = readFileSync(path, "utf8");
  let checks = 0;
  expect(await edit("jev-preview", async () => { if (++checks === 3) now = 86_400_000; }))
    .toMatchObject({ ok: false, error: { code: "jev_model_unavailable" } });
  expect(readFileSync(path, "utf8")).toBe(old);
  const unrelated = await updateFactorySettings(f.project, settings => ({ ...settings, capacity: { ...settings.capacity, itemsInFlight: 7 } }));
  expect(unrelated.ok).toBe(true);
  expect(await edit("rules")).toMatchObject({ ok: true });
  expect(await edit(undefined)).toMatchObject({ ok: true });
  await updateFactorySettings(f.project, settings => ({ ...settings, jev: { enabled: true, model: "rules" } }));
  expect(await edit(undefined)).toMatchObject({ ok: false, error: { code: "invalid_settings" } });
  expect(await readFactorySettings(f.project)).toMatchObject({ ok: true, settings: { jev: { enabled: true, model: "rules" } } });
  await s.setKey({ ...scope(), key: "fixture-provider-key-02" });
  expect(await edit("jev-latest")).toMatchObject({ ok: false, error: { code: "jev_model_unavailable" } });
});
