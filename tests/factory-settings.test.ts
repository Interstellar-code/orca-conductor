import { once } from "node:events";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { readFactorySettings, saveFactorySettings } from "../src/worker/factory-settings";

const unexpectedIntakeCall = async (): Promise<never> => { throw new Error("Unexpected intake API call in test"); };
const intake = {
  intakeStatus: unexpectedIntakeCall, intakeAdd: unexpectedIntakeCall, intakeResume: unexpectedIntakeCall,
  intakeAddOutcome: unexpectedIntakeCall, intakeIssues: unexpectedIntakeCall, intakeSend: unexpectedIntakeCall,
  intakeSendOutcome: unexpectedIntakeCall, intakePending: unexpectedIntakeCall, intakeSweep: unexpectedIntakeCall,
  intakeAutomations: unexpectedIntakeCall, factoryPending: unexpectedIntakeCall,
};

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    readFile: vi.fn(actual.readFile),
    realpath: vi.fn(actual.realpath),
    rename: vi.fn(actual.rename),
  };
});

const actual = await vi.importActual<typeof fs>("node:fs/promises");
const settings = defaultFactorySettings();
const edited = { ...settings, gates: { ...settings.gates, planApproval: false } };
const canonical = `${JSON.stringify(edited, null, 2)}\n`;
const original = '{"version":1}';
const malformed = '{"private-json-marker":';
const messages = {
  invalid_json: "Factory settings are not valid JSON.",
  invalid_settings: "Factory settings do not match the v1 schema.",
  unsupported_version: "Factory settings version is not supported by this worker.",
  read_failed: "Cannot read factory settings at this path.",
  write_failed: "Cannot save factory settings at this path.",
};

const projectDir = (root: string) => join(root, ".conductor");
const settingsPath = (root: string) => join(projectDir(root), "factory.json");
const failure = (code: keyof typeof messages, path: string) => ({
  ok: false,
  error: { code, path, message: messages[code] },
});

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { wait, release };
}

async function within<T>(work: Promise<T>, description: string): Promise<T> {
  const cleanup = new AbortController();
  const deadline = once(AbortSignal.timeout(2_000), "abort", { signal: cleanup.signal }).then(() => {
    throw new Error(`Timed out waiting for ${description}`);
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    cleanup.abort();
  }
}

let root: string;
let file: string;

beforeEach(async () => {
  vi.resetAllMocks();
  root = await fs.mkdtemp(join(await actual.realpath(tmpdir()), "factory-settings-"));
  file = settingsPath(root);
});

afterEach(async () => {
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});

async function rootAlias() {
  const alias = join(root, "alias");
  await fs.symlink(root, alias, process.platform === "win32" ? "junction" : "dir");
  return alias;
}

async function writeExisting(contents: string | Buffer = original) {
  await fs.mkdir(projectDir(root));
  await fs.writeFile(file, contents);
}

describe("factory settings", () => {
  it("returns defaults without creating directories or files", async () => {
    const expected = { ok: true, path: file, settings, source: "defaults" };
    expect(await readFactorySettings(root)).toEqual(expected);
    expect(await fs.readdir(root)).toEqual([]);
    await fs.mkdir(projectDir(root));
    expect(await readFactorySettings(root)).toEqual(expected);
    expect(await fs.readdir(projectDir(root))).toEqual([]);
  });

  it("ignores legacy settings and leaves their bytes in place on save", async () => {
    const legacy = join(root, ".agents", "factory.json");
    await fs.mkdir(join(root, ".agents"));
    await fs.writeFile(legacy, malformed);
    expect(await readFactorySettings(root)).toEqual({ ok: true, path: file, settings, source: "defaults" });
    expect(await saveFactorySettings(root, edited)).toEqual({ ok: true, path: file, settings: edited, source: "file" });
    expect(await fs.readFile(file, "utf8")).toBe(canonical);
    expect(await fs.readFile(legacy, "utf8")).toBe(malformed);
  });

  it("reads the current file, not a cached value", async () => {
    await writeExisting();
    expect(await readFactorySettings(root)).toEqual({ ok: true, path: file, settings, source: "file" });
    await fs.writeFile(file, malformed);
    expect(await readFactorySettings(root)).toEqual(failure("invalid_json", file));
  });

  it("reports the resolved path for successful reads and saves through a root alias", async () => {
    const alias = await rootAlias();
    await writeExisting();
    expect(await readFactorySettings(alias)).toEqual({ ok: true, path: file, settings, source: "file" });
    expect(await saveFactorySettings(alias, edited)).toEqual({ ok: true, path: file, settings: edited, source: "file" });
    expect(await fs.readFile(file, "utf8")).toBe(canonical);
  });

  it("writes canonical JSON on explicit saves without affecting another root", async () => {
    const other = await fs.mkdtemp(join(root, "other-"));
    const saved = { ok: true, path: file, settings: edited, source: "file" };
    expect(await saveFactorySettings(root, edited)).toEqual(saved);
    expect(await fs.readFile(file, "utf8")).toBe(canonical);
    expect(await readFactorySettings(other)).toEqual({ ok: true, path: settingsPath(other), settings, source: "defaults" });
    expect(await fs.readdir(other)).toEqual([]);
    await fs.writeFile(file, original);
    expect(await saveFactorySettings(root, edited)).toEqual(saved);
    expect(await fs.readFile(file, "utf8")).toBe(canonical);
  });

  it("rejects an unsupported incoming version before inspecting the root alias", async () => {
    const alias = await rootAlias();
    await writeExisting();
    expect(await saveFactorySettings(alias, { version: 2 })).toEqual(failure("unsupported_version", settingsPath(alias)));
    expect(fs.realpath).not.toHaveBeenCalled();
    expect(await fs.readFile(file, "utf8")).toBe(original);
  });

  it.each([
    ["fractional version", { version: 1.5 }],
    ["null", null],
    ["array", []],
  ])("rejects %s both as save input and on disk", async (_label, input) => {
    await writeExisting();
    expect(await saveFactorySettings(root, input)).toEqual(failure("invalid_settings", file));
    expect(await fs.readFile(file, "utf8")).toBe(original);
    const bytes = Buffer.from(JSON.stringify(input));
    await fs.writeFile(file, bytes);
    expect(await readFactorySettings(root)).toEqual(failure("invalid_settings", file));
    expect(await saveFactorySettings(root, settings)).toEqual(failure("invalid_settings", file));
    expect(await fs.readFile(file)).toEqual(bytes);
  });

  it.each([
    { label: "malformed JSON", contents: malformed, code: "invalid_json" },
    { label: "unknown key", contents: '{"version":1,"private-key-marker":true}', code: "invalid_settings" },
    { label: "unsupported version", contents: '{"version":2}', code: "unsupported_version" },
    { label: "missing version", contents: "{}", code: "invalid_settings" },
    { label: "BOM", contents: Buffer.from(`\ufeff${original}`), code: "invalid_json" },
    {
      label: "invalid UTF-8",
      // Replacement decoding would leave valid JSON with an integer version.
      contents: Buffer.concat([Buffer.from('{"version":"'), Buffer.from([0xff]), Buffer.from('","version":1}')]),
      code: "invalid_json",
    },
  ] as const)("reports a fixed diagnostic and preserves $label", async ({ contents, code }) => {
    const bytes = Buffer.from(contents);
    await writeExisting(bytes);
    expect(await readFactorySettings(root)).toEqual(failure(code, file));
    expect(await saveFactorySettings(root, settings)).toEqual(failure(code, file));
    expect(await fs.readFile(file)).toEqual(bytes);
  });

  it("reports a missing root at its lexical path", async () => {
    const missing = join(root, "missing");
    expect(await readFactorySettings(missing)).toEqual(failure("read_failed", settingsPath(missing)));
    expect(await saveFactorySettings(missing, settings)).toEqual(failure("read_failed", settingsPath(missing)));
    expect(await fs.readdir(root)).toEqual([]);
  });

  it.each([".conductor is a regular file", "factory.json is a directory"])("refuses %s at the resolved path", async (label) => {
    const alias = await rootAlias();
    if (label === ".conductor is a regular file") await fs.writeFile(projectDir(root), "sentinel");
    else await fs.mkdir(file, { recursive: true });
    expect(await readFactorySettings(alias)).toEqual(failure("read_failed", file));
    expect(await saveFactorySettings(alias, settings)).toEqual(failure("read_failed", file));
  });

  it("refuses a root alias resolving to a regular file at the resolved path", async () => {
    const target = join(root, "file");
    const alias = join(root, "alias");
    await fs.writeFile(target, "sentinel");
    if (process.platform === "win32") {
      // Windows file symlinks can require privileges; keep the directory check real.
      vi.mocked(fs.realpath).mockResolvedValueOnce(target).mockResolvedValueOnce(target);
    } else {
      await fs.symlink(target, alias, "file");
    }
    const expected = failure("read_failed", settingsPath(target));
    expect(await readFactorySettings(alias)).toEqual(expected);
    expect(await saveFactorySettings(alias, settings)).toEqual(expected);
  });

  it.each(process.platform === "win32" ? ["directory"] : ["directory", "file"])("refuses a linked settings %s without modifying its target", async (kind) => {
    const workspace = await fs.mkdtemp(join(root, "workspace-"));
    await writeExisting();
    if (kind === "directory") {
      await fs.symlink(projectDir(root), projectDir(workspace), process.platform === "win32" ? "junction" : "dir");
    } else {
      await fs.mkdir(projectDir(workspace));
      await fs.symlink(file, settingsPath(workspace), "file");
    }
    const expected = failure("read_failed", settingsPath(workspace));
    expect(await readFactorySettings(workspace)).toEqual(expected);
    expect(await saveFactorySettings(workspace, settings)).toEqual(expected);
    expect(await fs.readFile(file, "utf8")).toBe(original);
  });

  it.each(["read", "save"])("does not treat a file disappearing during %s as missing settings", async (operation) => {
    await writeExisting();
    const alias = await rootAlias();
    vi.mocked(fs.readFile).mockImplementationOnce(async (path, options) => {
      if (path === file) await fs.unlink(file);
      return actual.readFile(path, options);
    });
    const result = operation === "read" ? await readFactorySettings(alias) : await saveFactorySettings(alias, settings);
    expect(result).toEqual(failure("read_failed", file));
    expect(await fs.readdir(projectDir(root))).toEqual([]);
  });

  it("leaves previous bytes intact on failed replacement and can save again", async () => {
    await writeExisting();
    vi.mocked(fs.rename).mockRejectedValueOnce(new Error("injected replacement error"));
    expect(await saveFactorySettings(root, edited)).toEqual(failure("write_failed", file));
    expect(await fs.readFile(file, "utf8")).toBe(original);
    expect(await fs.readdir(projectDir(root))).toEqual(["factory.json"]);
    expect(await saveFactorySettings(root, edited)).toEqual({ ok: true, path: file, settings: edited, source: "file" });
    expect(await fs.readFile(file, "utf8")).toBe(canonical);
  });

  it("leaves a newly created .conductor directory empty on failed replacement", async () => {
    vi.mocked(fs.rename).mockRejectedValueOnce(new Error("injected replacement error"));
    expect(await saveFactorySettings(root, edited)).toEqual(failure("write_failed", file));
    expect(await fs.readdir(projectDir(root))).toEqual([]);
  });

  it.each(["success", "failure"])("serializes overlapping alias saves after first replacement %s", async (outcome) => {
    await writeExisting();
    const alias = await rootAlias();
    const other = await fs.mkdtemp(join(root, "other-"));
    const atReplacement = barrier();
    const release = barrier();
    vi.mocked(fs.rename).mockImplementationOnce(async (from, to) => {
      atReplacement.release();
      await release.wait;
      if (outcome === "failure") throw new Error("injected replacement error");
      await actual.rename(from, to);
      // The next save must check the destination after this save settles.
      await fs.writeFile(file, malformed);
    });
    const first = saveFactorySettings(root, edited);
    const started: Promise<unknown>[] = [first];
    try {
      await within(atReplacement.wait, "first replacement");
      const second = saveFactorySettings(alias, edited);
      const independent = saveFactorySettings(other, edited);
      started.push(second, independent);
      expect(await within(independent, "separate root save")).toEqual({ ok: true, path: settingsPath(other), settings: edited, source: "file" });
      expect(await fs.readFile(settingsPath(other), "utf8")).toBe(canonical);
      release.release();
      const saved = { ok: true, path: file, settings: edited, source: "file" };
      expect(await within(first, "first save")).toEqual(outcome === "failure" ? failure("write_failed", file) : saved);
      expect(await within(second, "alias save")).toEqual(outcome === "failure" ? saved : failure("invalid_json", file));
      expect(await fs.readFile(file, "utf8")).toBe(outcome === "failure" ? canonical : malformed);
    } finally {
      release.release();
      await within(Promise.allSettled(started), "started saves to settle");
    }
  });
});

describe("factory settings API", () => {
  const projectId = "project-a";
  const at = "2026-03-01T10:00:00Z";
  const owner = Symbol("verified request");

  function settingsApi(validate: readonly string[] = []) {
    const dir = join(root, "namespace");
    const eventLog = new EventLog(dir);
    const workItems = new WorkItems(dir);
    const factoryState = new FactoryState(root, dir);
    const adapter = {
      orca: { host: { call: async () => ({ projects: [{ id: projectId, path: root, hostId: "local" }] }) } },
    } as unknown as OrcaAdapter;
    const api = createApi({
      adapter, store: new Store(dir), workItems, eventLog, intake,
      factoryState, factoryWriter: new FactoryWriter(workItems, eventLog, () => at),
      authorizeFactoryWrite: async ({ action, projectId: target }, context) => action === "saveFactorySettings" && target === projectId && context === owner,
      validateFactoryRoutingTarget: async (_root, target) => validate.includes(target.workstream),
      settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [],
    });
    return { api, eventLog, factoryState };
  }

  it("reports all effective settings and keeps pause state separate", async () => {
    const { api, eventLog, factoryState } = settingsApi();
    await factoryState.setPaused(projectId, true, at);
    const pauseFile = join(root, "factory-state.json");
    const before = await fs.readFile(pauseFile, "utf8");
    expect(await api.factorySettings({ projectId })).toMatchObject({
      ok: true, projectId, root, source: "defaults", path: file, settings, paused: true, pausedSince: at,
      decisions: expect.arrayContaining([{ id: "route", name: "Inbox routing", fallback: "send-to-owner" }]),
    });
    expect(await api.saveFactorySettings({ projectId, settings: edited }, owner)).toMatchObject({ ok: true, source: "file", settings: edited, paused: true });
    expect(await api.factorySettings({ projectId })).toMatchObject({ ok: true, settings: edited, paused: true });
    expect(await fs.readFile(pauseFile, "utf8")).toBe(before);
    expect(await api.saveFactorySettings({ projectId, settings: edited }, owner)).toMatchObject({ ok: true });
    expect((await eventLog.list()).events).toEqual([
      expect.objectContaining({ kind: "you", action: "settings-changed", actor: "user", projectId }),
    ]);
  });

  it("does not write on an unverified request, a default no-op, or an invalid input", async () => {
    const { api, eventLog } = settingsApi();
    expect(await api.saveFactorySettings({ projectId, settings: edited })).toMatchObject({ ok: false, error: { code: "owner_unverified" } });
    expect(await api.saveFactorySettings({ projectId, settings }, owner)).toMatchObject({ ok: true, source: "defaults" });
    expect(await api.saveFactorySettings({ projectId, settings: { ...edited, paused: false } }, owner)).toMatchObject({ ok: false, error: { code: "invalid_settings" } });
    await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
    expect((await eventLog.list()).events).toEqual([]);
  });

  it.each(["before append", "after append"])("recovers a settings audit across restart after failure %s", async (failurePoint) => {
    vi.setSystemTime(new Date(at));
    const { api, eventLog } = settingsApi();
    const append = eventLog.append.bind(eventLog);
    const appendOnce = eventLog.appendOnce.bind(eventLog);
    const before = vi.spyOn(eventLog, "append").mockImplementationOnce(async (...args) => {
      if (failurePoint === "after append") await append(...args);
      throw new Error("audit outcome uncertain");
    });
    const once = vi.spyOn(eventLog, "appendOnce").mockImplementationOnce(async (...args) => {
      if (failurePoint === "after append") await appendOnce(...args);
      throw new Error("audit outcome uncertain");
    });
    const input = { projectId, settings: edited };
    expect(await api.saveFactorySettings(input, owner)).toMatchObject({ ok: false, error: { code: "event_failed" } });
    expect(await fs.readFile(file, "utf8")).toBe(canonical);
    const original = (await eventLog.list()).events;
    expect(original).toHaveLength(failurePoint === "before append" ? 0 : 1);

    vi.setSystemTime(new Date("2026-04-01T10:00:00Z"));
    const restarted = settingsApi();
    const replay = vi.spyOn(restarted.eventLog, "appendOnce");
    expect(await restarted.api.saveFactorySettings(input)).toMatchObject({ ok: false, error: { code: "owner_unverified" } });
    expect((await restarted.eventLog.list()).events).toEqual(original);
    expect(await restarted.api.saveFactorySettings(input, owner)).toMatchObject({ ok: true, settings: edited });
    const rows = (await restarted.eventLog.list()).events;
    expect(rows).toEqual([expect.objectContaining({
      id: "2026-03-000001", at: new Date(at).toISOString(), kind: "you", action: "settings-changed", actor: "user", projectId,
    })]);
    if (failurePoint === "after append") expect(rows).toEqual(original);
    expect(before).not.toHaveBeenCalled();
    expect(replay).toHaveBeenCalledExactlyOnceWith(...once.mock.calls[0]);
    expect(await restarted.api.saveFactorySettings(input, owner)).toMatchObject({ ok: true });
    expect(replay).toHaveBeenCalledTimes(1);
    expect((await restarted.eventLog.list()).events).toEqual(rows);
  });

  it("does not audit a refused replacement even if an external edit later writes the intended bytes", async () => {
    await writeExisting();
    const { api, eventLog } = settingsApi();
    vi.mocked(fs.rename).mockImplementation(async (from, to) => {
      if (to === file) throw new Error("replacement refused");
      await actual.rename(from, to);
    });
    const input = { projectId, settings: edited };
    expect(await api.saveFactorySettings(input, owner)).toEqual(failure("write_failed", file));
    expect(await fs.readFile(file, "utf8")).toBe(original);
    expect((await eventLog.list()).events).toEqual([]);
    vi.mocked(fs.rename).mockImplementation(actual.rename);
    await fs.writeFile(file, canonical);
    const restarted = settingsApi();
    expect(await restarted.api.saveFactorySettings(input, owner)).toMatchObject({ ok: true });
    expect((await restarted.eventLog.list()).events).toEqual([]);
  });

  it("recovers a replacement that reached disk before the worker could mark it committed", async () => {
    vi.setSystemTime(new Date(at));
    const { api, eventLog } = settingsApi();
    vi.mocked(fs.rename).mockImplementation(async (from, to) => {
      await actual.rename(from, to);
      if (to === file) throw new Error("lost replacement acknowledgement");
    });
    const input = { projectId, settings: edited };
    expect(await api.saveFactorySettings(input, owner)).toEqual(failure("write_failed", file));
    expect(await fs.readFile(file, "utf8")).toBe(canonical);
    expect((await eventLog.list()).events).toEqual([]);
    vi.mocked(fs.rename).mockImplementation(actual.rename);
    const restarted = settingsApi();
    expect(await restarted.api.saveFactorySettings(input, owner)).toMatchObject({ ok: true });
    expect((await restarted.eventLog.list()).events).toEqual([expect.objectContaining({
      at: new Date(at).toISOString(), kind: "you", action: "settings-changed", projectId,
    })]);
  });

  it("keeps unchanged stale routing rules reorderable and refuses newly invalid targets", async () => {
    const { api } = settingsApi(["development"]);
    const rules = settings.routing.rules;
    const kept = { ...settings, routing: { rules: [rules[2], rules[0]] } };
    expect(await api.saveFactorySettings({ projectId, settings: kept }, owner)).toMatchObject({ ok: true });
    const before = await fs.readFile(file, "utf8");
    const newRule = { ...rules[1], goesTo: { workstream: "does-not-exist", block: null } };
    expect(await api.saveFactorySettings({ projectId, settings: { ...settings, routing: { rules: [newRule] } } }, owner))
      .toMatchObject({ ok: false, error: { code: "invalid_routing_target" } });
    expect(await fs.readFile(file, "utf8")).toBe(before);
  });
});
