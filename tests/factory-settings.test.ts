import { once } from "node:events";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkFactoryRefs, defaultFactorySettings, resolveM6Settings } from "../src/shared/factory-settings";
import { describeRule, routeItem, type FlowIndex } from "../src/shared/routing";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { editRoutingRules, readFactorySettings, saveFactorySettings as writeFactorySettings, updateFactorySettings } from "../src/worker/factory-settings";
import { holdWorkLock } from "./held-lock";

const unexpectedIntakeCall = async (): Promise<never> => { throw new Error("Unexpected intake API call in test"); };
const intake = {
  intakeStatus: unexpectedIntakeCall, intakeAdd: unexpectedIntakeCall, intakeResume: unexpectedIntakeCall, intakeAbandon: unexpectedIntakeCall,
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
const canonical = `${JSON.stringify({
  version: edited.version, intake: edited.intake, routing: edited.routing, gates: edited.gates,
  archive: edited.archive, decisions: edited.decisions, commands: edited.commands,
}, null, 2)}\n`;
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

async function revision(root: string) {
  const snapshot = await readFactorySettings(root);
  if (!snapshot.ok) throw new Error(snapshot.error.message);
  return snapshot.revision;
}

async function saveFactorySettings(root: string, input: unknown, expectedRevision?: string) {
  return writeFactorySettings(root, input, { expectedRevision: expectedRevision ?? await revision(root) });
}

describe("factory settings", () => {
  it("returns defaults without creating directories or files", async () => {
    const expected = { ok: true, path: file, settings, source: "defaults", revision: "defaults" };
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
    expect(await readFactorySettings(root)).toEqual({ ok: true, path: file, settings, source: "defaults", revision: "defaults" });
    expect(await saveFactorySettings(root, edited)).toEqual({ ok: true, path: file, settings: edited, source: "file", revision: expect.any(String) });
    expect(await fs.readFile(file, "utf8")).toBe(canonical);
    expect(await fs.readFile(legacy, "utf8")).toBe(malformed);
  });

  it.each([
    {
      label: "legacy",
      stored: { commands: [{ id: "unit", name: "Unit tests", line: "npm test" }] },
      raw: { commands: [{ id: "unit", name: "Unit tests", line: "npm test", scope: null, timeoutMinutes: 10 }] },
    },
    {
      label: "M6 with mixed explicit and absent defaults",
      stored: {
        commands: [
          { id: "unit", name: "Unit tests", line: "npm test", scope: null, timeoutMinutes: 10, judge: "exit", resultFile: false },
          { id: "lint", name: "Lint", line: "npm run lint", scope: null, timeoutMinutes: 10 },
        ],
        archive: { keepDays: null, keepAtLeast: 200, evidence: "keep" },
        uitest: { app: { start: "", waitSeconds: 60 }, testers: [], evidence: { screenshots: "steps", onApproval: true, jevReads: false } },
        jev: { enabled: false },
        decisions: { route: { mode: "off", threshold: 0 }, exit: {} },
      },
    },
    {
      label: "partial M6",
      stored: {
        archive: { keepDays: null, keepAtLeast: 200 },
        uitest: { app: {}, evidence: { recording: false } },
        jev: { model: "rules", enabled: true },
      },
    },
  ])("preserves $label bytes on a no-op and presence on unrelated edits", async ({ stored, raw }) => {
    const bytes = Buffer.from(` {\r\n  "version": 1,\r\n  ${JSON.stringify(stored).slice(1, -1)}\r\n}\r\n`);
    await writeExisting(bytes);
    const before = await readFactorySettings(root);
    if (!before.ok) throw new Error(before.error.message);
    const expected = { ...settings, ...stored, ...raw };
    expect(before.settings).toStrictEqual(expected);
    expect(await saveFactorySettings(root, before.settings, before.revision)).toStrictEqual(before);
    expect(await fs.readFile(file)).toEqual(bytes);

    const after = await updateFactorySettings(root, current => ({ ...current, gates: edited.gates }), { expectedRevision: before.revision });
    if (!after.ok) throw new Error(after.error.message);
    const reloaded = await readFactorySettings(root);
    expect(reloaded).toStrictEqual({ ...after, settings: { ...expected, gates: edited.gates } });
    const document = JSON.parse(await fs.readFile(file, "utf8"));
    for (const key of ["commands", "archive", "uitest", "jev", "decisions"] as const) {
      if (key in expected) expect(document[key]).toStrictEqual(expected[key]);
      else expect(document).not.toHaveProperty(key);
    }
    expect(resolveM6Settings(after.settings)).toStrictEqual(resolveM6Settings(before.settings));

    if (after.settings.commands.length) {
      const line = "  printf 'done\\n'  ";
      const revised = await updateFactorySettings(root, current => ({
        ...current, commands: current.commands.map((command, index) => index === 0 ? { ...command, line } : command),
      }), { expectedRevision: after.revision });
      expect(revised).toMatchObject({ ok: true });
      const { commands } = JSON.parse(await fs.readFile(file, "utf8"));
      expect(commands).toStrictEqual([{ ...expected.commands[0], line }, ...expected.commands.slice(1)]);
    }
  });

  it("keeps damaged app and disabled tester references editable across tester reorder and repair", async () => {
    const missing = { kind: "command", id: "missing", on: false } as const;
    const scoped = { kind: "command", id: "scoped", on: true } as const;
    const skill = { kind: "skill", id: "missing", on: true } as const;
    const commands = [{ id: "scoped", scope: "docs", name: "Docs", line: "npm run docs" }];
    await writeExisting(JSON.stringify({ version: 1, commands, uitest: { app: { start: "missing" }, testers: [missing, scoped, skill] } }));

    const reordered = await updateFactorySettings(root, current => ({
      ...current, gates: edited.gates, uitest: { ...current.uitest, testers: [skill, scoped, missing] },
    }));
    expect(reordered).toMatchObject({ ok: true, settings: { gates: edited.gates, uitest: { testers: [skill, scoped, missing] } } });
    const snapshot = await readFactorySettings(root);
    if (!snapshot.ok) throw new Error(snapshot.error.message);
    expect(checkFactoryRefs(snapshot.settings)).toEqual([
      { code: "unknown_command", id: "missing", path: ["uitest", "app", "start"] },
      { code: "out_of_scope", id: "scoped", path: ["uitest", "testers", "1", "id"] },
      { code: "unknown_command", id: "missing", path: ["uitest", "testers", "2", "id"] },
    ]);
    const repaired = await updateFactorySettings(root, current => ({
      ...current, commands: current.commands.map(command => ({ ...command, scope: null })),
      uitest: { app: { start: "scoped" }, testers: [skill, scoped] },
    }));
    if (!repaired.ok) throw new Error(repaired.error.message);
    expect(await readFactorySettings(root)).toStrictEqual(repaired);
    expect(checkFactoryRefs(repaired.settings)).toEqual([]);
  });

  it.each([
    { label: "moving app damage to a tester", next: { testers: [{ kind: "command" as const, id: "missing", on: false }] } },
    { label: "moving tester damage to the app", next: { app: { start: "scoped" } } },
    { label: "replacing a damaged reference with a different id", next: { app: { start: "different" } } },
    {
      label: "adding a duplicate disabled tester reference",
      next: { testers: [{ kind: "command" as const, id: "scoped", on: false }, { kind: "command" as const, id: "scoped", on: false }] },
    },
    { label: "changing scoped damage into missing damage" },
  ])("rejects new damage by $label and preserves bytes", async ({ next }) => {
    const bytes = JSON.stringify({
      version: 1,
      commands: [{ id: "scoped", scope: "docs", name: "Docs", line: "npm run docs" }],
      uitest: { app: { start: "missing" }, testers: [{ kind: "command", id: "scoped", on: true }] },
    });
    await writeExisting(bytes);
    const result = await updateFactorySettings(root, current => next
      ? { ...current, uitest: next }
      : { ...current, commands: [] });
    expect(result).toEqual(failure("invalid_settings", file));
    expect(await fs.readFile(file, "utf8")).toBe(bytes);
  });

  it.each(["remove", "narrow"] as const)("refuses to %s a Factory command referenced by UI testing", async operation => {
    const bytes = JSON.stringify({
      version: 1, commands: [{ id: "unit", name: "Unit", line: "npm test" }],
      uitest: { app: { start: "unit" }, testers: [{ kind: "command", id: "unit", on: false }] },
    });
    await writeExisting(bytes);
    const result = await updateFactorySettings(root, current => ({
      ...current, commands: operation === "remove" ? [] : current.commands.map(command => ({ ...command, scope: "docs" })),
    }));
    expect(result).toEqual(failure("invalid_settings", file));
    expect(await fs.readFile(file, "utf8")).toBe(bytes);
  });

  it("reads the current file, not a cached value", async () => {
    await writeExisting();
    expect(await readFactorySettings(root)).toEqual({ ok: true, path: file, settings, source: "file", revision: expect.any(String) });
    await fs.writeFile(file, malformed);
    expect(await readFactorySettings(root)).toEqual(failure("invalid_json", file));
  });

  it("reports the resolved path for successful reads and saves through a root alias", async () => {
    const alias = await rootAlias();
    await writeExisting();
    expect(await readFactorySettings(alias)).toEqual({ ok: true, path: file, settings, source: "file", revision: expect.any(String) });
    expect(await saveFactorySettings(alias, edited)).toEqual({ ok: true, path: file, settings: edited, source: "file", revision: expect.any(String) });
    expect(await fs.readFile(file, "utf8")).toBe(canonical);
  });

  it("writes canonical JSON on explicit saves without affecting another root", async () => {
    const other = await fs.mkdtemp(join(root, "other-"));
    const saved = { ok: true, path: file, settings: edited, source: "file", revision: expect.any(String) };
    expect(await saveFactorySettings(root, edited)).toEqual(saved);
    expect(await fs.readFile(file, "utf8")).toBe(canonical);
    expect(await readFactorySettings(other)).toEqual({ ok: true, path: settingsPath(other), settings, source: "defaults", revision: "defaults" });
    expect(await fs.readdir(other)).toEqual([]);
    await fs.writeFile(file, original);
    expect(await saveFactorySettings(root, edited)).toEqual(saved);
    expect(await fs.readFile(file, "utf8")).toBe(canonical);
  });

  it("rejects an unsupported incoming version before inspecting the root alias", async () => {
    const alias = await rootAlias();
    await writeExisting();
    expect(await saveFactorySettings(alias, { version: 2 }, "unused")).toEqual(failure("unsupported_version", settingsPath(alias)));
    expect(fs.realpath).not.toHaveBeenCalled();
    expect(await fs.readFile(file, "utf8")).toBe(original);
  });

  it.each([
    ["fractional version", { version: 1.5 }],
    ["null", null],
    ["array", []],
  ])("rejects %s both as save input and on disk", async (_label, input) => {
    await writeExisting();
    expect(await saveFactorySettings(root, input, "unused")).toEqual(failure("invalid_settings", file));
    expect(await fs.readFile(file, "utf8")).toBe(original);
    const bytes = Buffer.from(JSON.stringify(input));
    await fs.writeFile(file, bytes);
    expect(await readFactorySettings(root)).toEqual(failure("invalid_settings", file));
    expect(await saveFactorySettings(root, settings, "unused")).toEqual(failure("invalid_settings", file));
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
    expect(await saveFactorySettings(root, settings, "unused")).toEqual(failure(code, file));
    expect(await fs.readFile(file)).toEqual(bytes);
  });

  it("reports a missing root at its lexical path", async () => {
    const missing = join(root, "missing");
    expect(await readFactorySettings(missing)).toEqual(failure("read_failed", settingsPath(missing)));
    expect(await saveFactorySettings(missing, settings, "unused")).toEqual(failure("read_failed", settingsPath(missing)));
    expect(await fs.readdir(root)).toEqual([]);
  });

  it.each([".conductor is a regular file", "factory.json is a directory"])("refuses %s at the resolved path", async (label) => {
    const alias = await rootAlias();
    if (label === ".conductor is a regular file") await fs.writeFile(projectDir(root), "sentinel");
    else await fs.mkdir(file, { recursive: true });
    expect(await readFactorySettings(alias)).toEqual(failure("read_failed", file));
    expect(await saveFactorySettings(alias, settings, "unused")).toEqual(failure("read_failed", file));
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
    expect(await saveFactorySettings(alias, settings, "unused")).toEqual(expected);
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
    expect(await saveFactorySettings(workspace, settings, "unused")).toEqual(expected);
    expect(await fs.readFile(file, "utf8")).toBe(original);
  });

  it.each(["read", "save"])("does not treat a file disappearing during %s as missing settings", async (operation) => {
    await writeExisting();
    const alias = await rootAlias();
    vi.mocked(fs.readFile).mockImplementationOnce(async (path, options) => {
      if (path === file) await fs.unlink(file);
      return actual.readFile(path, options);
    });
    const result = operation === "read" ? await readFactorySettings(alias) : await saveFactorySettings(alias, settings, "unused");
    expect(result).toEqual(failure("read_failed", file));
    expect(await fs.readdir(projectDir(root))).toEqual([]);
  });

  it("leaves previous bytes intact on failed replacement and can save again", async () => {
    await writeExisting();
    vi.mocked(fs.rename).mockRejectedValueOnce(new Error("injected replacement error"));
    expect(await saveFactorySettings(root, edited)).toEqual(failure("write_failed", file));
    expect(await fs.readFile(file, "utf8")).toBe(original);
    expect(await fs.readdir(projectDir(root))).toEqual(["factory.json"]);
    expect(await saveFactorySettings(root, edited)).toEqual({ ok: true, path: file, settings: edited, source: "file", revision: expect.any(String) });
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
      expect(await within(independent, "separate root save")).toEqual({ ok: true, path: settingsPath(other), settings: edited, source: "file", revision: expect.any(String) });
      expect(await fs.readFile(settingsPath(other), "utf8")).toBe(canonical);
      release.release();
      const saved = { ok: true, path: file, settings: edited, source: "file", revision: expect.any(String) };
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
      authorizeFactoryWrite: async ({ action, projectId: target }, context) =>
        (action === "saveFactorySettings" || action === "routingRemove") && target === projectId && context === owner,
      validateFactoryRoutingTarget: async (_root, target) => validate.includes(target.workstream),
      settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [],
    });
    return { api, eventLog, factoryState };
  }

  async function settingsRevision(api: ReturnType<typeof settingsApi>["api"]) {
    const snapshot = await api.factorySettings({ projectId });
    if (!snapshot.ok) throw new Error(snapshot.error.message);
    return snapshot.revision;
  }

  it("reports all effective settings and keeps pause state separate", async () => {
    const { api, eventLog, factoryState } = settingsApi();
    await factoryState.setPaused(projectId, true, at);
    const pauseFile = join(root, "factory-state.json");
    const before = await fs.readFile(pauseFile, "utf8");
    expect(await api.factorySettings({ projectId })).toMatchObject({
      ok: true, projectId, root, source: "defaults", path: file, settings, revision: "defaults", paused: true, pausedSince: at,
      decisions: expect.arrayContaining([{ id: "route", name: "Inbox routing", fallback: "send-to-owner" }]),
    });
    const saved = await api.saveFactorySettings({ projectId, settings: edited, expectedRevision: await settingsRevision(api) }, owner);
    expect(saved).toMatchObject({ ok: true, source: "file", settings: edited, paused: true, revision: expect.any(String) });
    if (!saved.ok) throw new Error(saved.error.message);
    expect(await api.factorySettings({ projectId })).toMatchObject({ ok: true, settings: edited, paused: true, revision: saved.revision });
    expect(await fs.readFile(pauseFile, "utf8")).toBe(before);
    expect(await api.saveFactorySettings({ projectId, settings: edited, expectedRevision: saved.revision }, owner)).toMatchObject({ ok: true, revision: saved.revision });
    expect((await eventLog.list()).events).toEqual([
      expect.objectContaining({ kind: "you", action: "settings-changed", actor: "user", projectId }),
    ]);
  });

  it("waits for another save before it writes settings (#326)", async () => {
    const { api } = settingsApi();
    const expectedRevision = await settingsRevision(api);
    const held = await holdWorkLock(join(root, "namespace"), root);
    expect(await api.saveFactorySettings({ projectId, settings: edited, expectedRevision }, owner)).toMatchObject({ ok: true, settings: edited });
    await held.released;
  });

  it("does not write on an unverified request, a default no-op, or an invalid input", async () => {
    const { api, eventLog } = settingsApi();
    const expectedRevision = await settingsRevision(api);
    expect(await api.saveFactorySettings({ projectId, settings: edited, expectedRevision })).toMatchObject({ ok: false, error: { code: "owner_unverified" } });
    expect(await api.saveFactorySettings({ projectId, settings, expectedRevision }, owner)).toMatchObject({ ok: true, source: "defaults" });
    expect(await api.saveFactorySettings({ projectId, settings: { ...edited, paused: false }, expectedRevision }, owner)).toMatchObject({ ok: false, error: { code: "invalid_settings" } });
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
    const input = { projectId, settings: edited, expectedRevision: await settingsRevision(api) };
    expect(await api.saveFactorySettings(input, owner)).toMatchObject({ ok: false, error: { code: "event_failed" } });
    expect(await fs.readFile(file, "utf8")).toBe(canonical);
    const original = (await eventLog.list()).events;
    expect(original).toHaveLength(failurePoint === "before append" ? 0 : 1);

    vi.setSystemTime(new Date("2026-04-01T10:00:00Z"));
    const restarted = settingsApi();
    const replay = vi.spyOn(restarted.eventLog, "appendOnce");
    expect(await restarted.api.saveFactorySettings(input)).toMatchObject({ ok: false, error: { code: "owner_unverified" } });
    expect((await restarted.eventLog.list()).events).toEqual(original);
    const retry = { ...input, expectedRevision: await settingsRevision(restarted.api) };
    expect(await restarted.api.saveFactorySettings(retry, owner)).toMatchObject({ ok: true, settings: edited });
    const rows = (await restarted.eventLog.list()).events;
    expect(rows).toEqual([expect.objectContaining({
      id: "2026-03-000001", at: new Date(at).toISOString(), kind: "you", action: "settings-changed", actor: "user", projectId,
    })]);
    if (failurePoint === "after append") expect(rows).toEqual(original);
    expect(before).not.toHaveBeenCalled();
    expect(replay).toHaveBeenCalledExactlyOnceWith(...once.mock.calls[0]);
    expect(await restarted.api.saveFactorySettings(retry, owner)).toMatchObject({ ok: true });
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
    const input = { projectId, settings: edited, expectedRevision: await settingsRevision(api) };
    expect(await api.saveFactorySettings(input, owner)).toEqual(failure("write_failed", file));
    expect(await fs.readFile(file, "utf8")).toBe(original);
    expect((await eventLog.list()).events).toEqual([]);
    vi.mocked(fs.rename).mockImplementation(actual.rename);
    await fs.writeFile(file, canonical);
    const restarted = settingsApi();
    expect(await restarted.api.saveFactorySettings({ ...input, expectedRevision: await settingsRevision(restarted.api) }, owner)).toMatchObject({ ok: true });
    expect((await restarted.eventLog.list()).events).toEqual([]);
  });

  it("recovers a replacement that reached disk before the worker could mark it committed", async () => {
    vi.setSystemTime(new Date(at));
    const { api, eventLog } = settingsApi();
    vi.mocked(fs.rename).mockImplementation(async (from, to) => {
      await actual.rename(from, to);
      if (to === file) throw new Error("lost replacement acknowledgement");
    });
    const input = { projectId, settings: edited, expectedRevision: await settingsRevision(api) };
    expect(await api.saveFactorySettings(input, owner)).toEqual(failure("write_failed", file));
    expect(await fs.readFile(file, "utf8")).toBe(canonical);
    expect((await eventLog.list()).events).toEqual([]);
    vi.mocked(fs.rename).mockImplementation(actual.rename);
    const restarted = settingsApi();
    expect(await restarted.api.saveFactorySettings({ ...input, expectedRevision: await settingsRevision(restarted.api) }, owner)).toMatchObject({ ok: true });
    expect((await restarted.eventLog.list()).events).toEqual([expect.objectContaining({
      at: new Date(at).toISOString(), kind: "you", action: "settings-changed", projectId,
    })]);
  });

  it("keeps unchanged stale routing rules reorderable and refuses newly invalid targets", async () => {
    const { api } = settingsApi(["development"]);
    const rules = settings.routing.rules;
    const kept = { ...settings, routing: { rules: [rules[2], rules[0]] } };
    expect(await api.saveFactorySettings({ projectId, settings: kept, expectedRevision: await settingsRevision(api) }, owner)).toMatchObject({ ok: true });
    const before = await fs.readFile(file, "utf8");
    const newRule = { ...rules[1], goesTo: { workstream: "does-not-exist", block: null } };
    expect(await api.saveFactorySettings({ projectId, settings: { ...settings, routing: { rules: [newRule] } }, expectedRevision: await settingsRevision(api) }, owner))
      .toMatchObject({ ok: false, error: { code: "invalid_routing_target" } });
    expect(await fs.readFile(file, "utf8")).toBe(before);
  });

  it("refuses a stale full snapshot after an owner routing edit and points Activity to Intake", async () => {
    const { api, eventLog } = settingsApi();
    const snapshot = await api.factorySettings({ projectId });
    if (!snapshot.ok) throw new Error(snapshot.error.message);
    expect(await api.routingRemove({ projectId, id: "docs-label" })).toMatchObject({ ok: false, error: { code: "owner_unverified" } });
    expect((await eventLog.list()).events).toEqual([]);
    const result = await api.routingRemove({ projectId, id: "docs-label" }, owner);
    expect(result).toMatchObject({ ok: true, revision: expect.not.stringMatching(snapshot.revision) });
    expect((await api.boardActivity({ projectId })).rows.map((row) => row.target)).toEqual([{ tab: "settings", section: "intake" }]);
    const before = await fs.readFile(file, "utf8");
    expect(await api.saveFactorySettings({
      projectId, expectedRevision: snapshot.revision,
      settings: { ...snapshot.settings, gates: { ...snapshot.settings.gates, planApproval: false } },
    }, owner)).toMatchObject({ ok: false, error: { code: "stale_revision" } });
    expect(await fs.readFile(file, "utf8")).toBe(before);
    const current = await api.factorySettings({ projectId });
    expect(current).toMatchObject({ ok: true, settings: { routing: { rules: snapshot.settings.routing.rules.filter(({ id }) => id !== "docs-label") } } });
  });

  it("retains the Intake destination when a different settings write recovers a pending routing audit", async () => {
    const { api, eventLog } = settingsApi();
    const append = vi.spyOn(eventLog, "append").mockRejectedValueOnce(new Error("audit unavailable"));
    const once = vi.spyOn(eventLog, "appendOnce").mockRejectedValueOnce(new Error("audit unavailable"));
    expect(await api.routingRemove({ projectId, id: "docs-label" }, owner)).toMatchObject({ ok: false, error: { code: "event_failed" } });
    append.mockRestore();
    once.mockRestore();
    const restarted = settingsApi().api;
    const snapshot = await restarted.factorySettings({ projectId });
    if (!snapshot.ok) throw new Error(snapshot.error.message);
    expect(await restarted.saveFactorySettings({ projectId, settings: snapshot.settings, expectedRevision: snapshot.revision }, owner)).toMatchObject({ ok: true });
    expect((await restarted.boardActivity({ projectId })).rows.map((row) => row.target)).toEqual([{ tab: "settings", section: "intake" }]);
  });

  it("lists persisted stale rules, skips a missing flow, and does not skip a broken explicit block", async () => {
    const missing = { id: "missing", when: { labels: ["custom"] }, goesTo: { workstream: "ghost", block: null } };
    const active = { id: "active", when: { kinds: ["bug"] }, goesTo: { workstream: "support", block: null } };
    const broken = { ...missing, id: "broken", goesTo: { workstream: "support", block: "removed" } };
    await writeExisting(JSON.stringify({ version: 1, routing: { rules: [missing, active, broken] } }));
    const index: FlowIndex = new Map([
      ["support", { state: "valid", title: "Support", blocks: new Set(["in", "tri"]), start: "in", firstTeamStage: () => "Triage" }],
    ]);
    const snapshot = await readFactorySettings(root);
    if (!snapshot.ok) throw new Error(snapshot.error.message);
    expect(snapshot.settings.routing.rules.map((rule) => describeRule(rule, index))).toMatchObject([
      { id: "missing", active: false }, { id: "active", active: true, firstStage: "Triage" }, { id: "broken", active: false },
    ]);
    const facts = { projectKnown: true, labels: ["custom"], files: [], request: { mode: "force-rules" }, fallback: "send-to-owner" } as const;
    expect(routeItem({ ...facts, kind: "bug" }, snapshot.settings.routing.rules, index)).toMatchObject({ outcome: "routed", ruleIndex: 1 });
    expect(routeItem({ ...facts, kind: "chore" }, snapshot.settings.routing.rules, index)).toMatchObject({ outcome: "escalated", code: "unknown-block" });
    expect(await editRoutingRules(root, { action: "move", id: "missing", toIndex: 1 }, {})).toMatchObject({
      ok: true, settings: { routing: { rules: [active, missing, broken] } },
    });
    const before = await fs.readFile(file, "utf8");
    expect(await editRoutingRules(root, { action: "add", rule: { ...missing, id: "bad-add", when: { labels: ["unique"] } } },
      { validateTarget: async () => false })).toMatchObject({ ok: false, error: { code: "invalid_routing_target" } });
    expect(await editRoutingRules(root, { action: "add", rule: { ...active, id: "duplicate" } },
      { validateTarget: async () => true })).toMatchObject({ ok: false, error: { code: "duplicate_routing_condition" } });
    expect(await fs.readFile(file, "utf8")).toBe(before);
  });

  it("does not resurrect a stale row when a move overlaps its removal", async () => {
    const atReplacement = barrier();
    const release = barrier();
    vi.mocked(fs.rename).mockImplementationOnce(async (from, to) => {
      atReplacement.release();
      await release.wait;
      await actual.rename(from, to);
    });
    const removal = editRoutingRules(root, { action: "remove", id: "docs-label" }, {});
    let move: ReturnType<typeof editRoutingRules> | undefined;
    try {
      await within(atReplacement.wait, "removal replacement");
      move = editRoutingRules(await rootAlias(), { action: "move", id: "docs-label", toIndex: 0 }, {});
      release.release();
      expect(await within(removal, "removal commit")).toMatchObject({ ok: true });
      expect(await within(move, "queued move")).toMatchObject({ ok: false, error: { code: "routing_rule_not_found" } });
      expect(await readFactorySettings(root)).toMatchObject({
        ok: true, settings: { routing: { rules: settings.routing.rules.filter(({ id }) => id !== "docs-label") } },
      });
    } finally {
      release.release();
      await within(Promise.allSettled([removal, move]), "routing edits to settle");
    }
  });
});
