// The built-in preset teams in the plugin's own storage: seeding them once, never overwriting what the user changed,
// and keeping a deleted built-in deleted across a restart.
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DECISION_POINT_IDS, defaultFactorySettings, type FactoryCommand } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { PRESET_TEAMS, PRESET_TEAM_IDS } from "../src/shared/preset-teams";
import { checkTeam, parseTeam, PresetSchema, serializeTeam, type Preset, type Team } from "../src/shared/team";
import { validateFlow } from "../src/shared/workstream-validate";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { handleClient } from "../src/worker/client";
import { EventLog } from "../src/worker/event-log";
import activateWorker, { deactivate as deactivateWorker } from "../src/worker/main";
import { resolvePlanTeam } from "../src/worker/plan-import";
import { Store } from "../src/worker/store";
import { mutatePresets, readPresets, resolveNamedTeam, seedPresets } from "../src/worker/teams";
import { WorkItems } from "../src/worker/work-items";
const PRESETS_KEY = "presets";

/** The eight slugs, in the order the pack declares them. */
const SLUGS = [...PRESET_TEAM_IDS];

/** The display names the design gives them, in the same order. */
const TITLES = [
  "Plan review team", "Plan build team", "Live QA team", "Release team", "Bug triage team", "Bug fix team", "UI polish team", "Docs team",
];

/** A team as the editor holds it: a candidate with its model and effort unset. */
const draft = (name: string): Team => {
  const checked = checkTeam({
    version: 1,
    name,
    goal: "",
    mode: "auto",
    lead: { agent: "claude", model: "opus", effort: undefined },
    roles: [],
    candidates: [{ name: "", agent: "codex", model: undefined, effort: undefined, notes: "" }],
  });
  if (!checked.ok) throw new Error(checked.errors.join("\n"));
  return checked.team;
};

/** The plugin's storage, kept in a map, with every write recorded. */
function fakeStorage(seed?: unknown) {
  const stored = new Map<string, unknown>();
  if (seed !== undefined) stored.set(PRESETS_KEY, seed);
  const writes: unknown[] = [];
  const orca = {
    api: { major: 1, minor: 9 },
    host: { call: async () => ({}), has: () => true },
    commands: { register: () => ({ dispose() {} }) },
    events: { on: () => ({ dispose() {} }) },
    hooks: { on: () => ({ dispose() {} }) },
    panels: { handle: () => ({ dispose() {} }), post() {} },
    storage: {
      get: async (key: string) => (stored.has(key) ? stored.get(key) : null),
      set: async (key: string, value: unknown) => {
        writes.push(value);
        stored.set(key, value);
      },
    },
    settings: { get: async () => null },
    log() {},
  } as unknown as OrcaWorker;
  return { orca, stored, writes };
}

/** The stored value as the canonical object, or null when it is not one. */
function canonical(stored: Map<string, unknown>): { version: number; presets: unknown[]; seeded: string[] } | null {
  const value = stored.get(PRESETS_KEY);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as { version?: unknown; presets?: unknown; seeded?: unknown };
  if (!Array.isArray(record.presets) || !Array.isArray(record.seeded)) return null;
  return { version: record.version as number, presets: record.presets, seeded: record.seeded as string[] };
}

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "cdp-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe("seeding the built-in preset teams", () => {
  it("writes the eight built-ins into an empty plugin storage, once", async () => {
    const { orca, stored, writes } = fakeStorage();
    await seedPresets(orca);
    const value = canonical(stored);
    expect(value).not.toBeNull();
    expect(value!.version).toBe(1);
    expect(value!.presets).toHaveLength(8);
    expect(value!.seeded).toEqual(expect.arrayContaining(SLUGS));
    expect((await readPresets(orca)).map((preset) => preset.id)).toEqual(SLUGS);
    expect(writes).toHaveLength(1);
  });

  it("isolates nested built-in data before preparing entries for storage", async () => {
    const { orca } = fakeStorage();
    const builtin = PRESET_TEAMS.find(({ id }) => id === "bug-fix")!;
    const originalFolders = [...builtin.team.roles[0]!.folders];
    const parse = PresetSchema.parse;
    // Capture the entry before Zod and the storage JSON round trip make their own copies.
    let queuedTeam: Team | undefined;
    vi.spyOn(PresetSchema, "parse").mockImplementation((input, options) => {
      const preset = input as Preset;
      if (preset.id === "bug-fix") queuedTeam = preset.team;
      return parse(input, options);
    });
    try {
      await seedPresets(orca);
      expect(queuedTeam).toBeDefined();
      queuedTeam!.roles[0]!.folders.push("worktree-specific");
      const fresh = fakeStorage();
      await seedPresets(fresh.orca);
      const seeded = (await readPresets(fresh.orca)).find(({ id }) => id === "bug-fix");
      expect(seeded?.team.roles[0]?.folders).toEqual(originalFolders);
    } finally {
      builtin.team.roles[0]!.folders.splice(0, Infinity, ...originalFolders);
    }
  });

  it("adds nothing on a second or third start", async () => {
    const { orca, stored, writes } = fakeStorage();
    await seedPresets(orca);
    const afterFirst = stored.get(PRESETS_KEY);
    await seedPresets(orca);
    await seedPresets(orca);
    expect(writes).toHaveLength(1);
    expect(stored.get(PRESETS_KEY)).toEqual(afterFirst);
  });

  it("seeds the panel presets and reports native @team lookup failures", async () => {
    const { orca, stored } = fakeStorage();
    const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
    const hooks = new Map<string, Parameters<OrcaWorker["hooks"]["on"]>[1]>();
    const focused = vi.spyOn(OrcaAdapter.prototype, "focusedWorkspace");
    const notify = vi.spyOn(OrcaAdapter.prototype, "notify").mockResolvedValue({ ok: true });
    const worker = {
      ...orca,
      host: { ...orca.host, call: async () => ({ settings: {} }) },
      hooks: { on: (name: string, handler: Parameters<OrcaWorker["hooks"]["on"]>[1]) => {
        hooks.set(name, handler);
        return { dispose() {} };
      } },
      panels: {
        handle: (name: string, handler: (input: unknown) => Promise<unknown>) => {
          handlers.set(name, handler);
          return { dispose() {} };
        },
        post() {},
      },
    } as unknown as OrcaWorker;
    const previousHome = process.env.HOME;
    const previousProfile = process.env.USERPROFILE;
    const home = join(dir, "h");
    await mkdir(home, { recursive: true, mode: 0o700 });
    const runCli = vi.spyOn(OrcaAdapter.prototype, "runCli").mockRejectedValue(new Error("no orca cli in this test"));
    const rawCli = vi.spyOn(OrcaAdapter.prototype, "rawCli").mockRejectedValue(new Error("no orca cli in this test"));
    try {
      process.env.HOME = home;
      process.env.USERPROFILE = home;
      await activateWorker(worker);
      const presets = (await handlers.get("api.presets")?.({})) as Preset[];
      expect(presets.map((preset) => preset.id)).toEqual(SLUGS);
      expect(presets.map((preset) => preset.team.name)).toEqual(TITLES);
      await deactivateWorker();
      // A second start adds nothing: the storage still holds the same eight.
      const before = stored.get(PRESETS_KEY);
      await activateWorker(worker);
      expect(stored.get(PRESETS_KEY)).toEqual(before);
      expect((await handlers.get("api.presets")?.({})) as Preset[]).toHaveLength(8);
      const workspaceId = `project::${dir}`;
      focused.mockResolvedValue({ workspaceId, branch: "main", displayName: "Project", terminals: [] });
      const prompt = hooks.get("agent.prompt.before")!;
      const launch = hooks.get("agent.launch.before")!;
      const next = (event: unknown) => event;
      const event = { agent: "claude", terminalId: "native", prompt: "Hello", inputKind: "text" };
      stored.set(PRESETS_KEY, { version: 2, presets: [], seeded: [] });
      expect(await prompt(event, next)).toEqual(event);
      expect(notify).not.toHaveBeenCalled();
      const named = { ...event, prompt: "@team docs-write\nWrite docs" };
      expect(await prompt(named, next)).toEqual(named);
      expect.soft(notify).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(/preset store.*version 2/));

      const teamsPath = join(dir, ".conductor/teams");
      await mkdir(join(dir, ".conductor"), { recursive: true });
      await writeFile(teamsPath, "not a directory");
      const chat = { ...named, inputKind: "chat" };
      const terminal = { agent: "claude", terminalId: "unreadable", workspaceId, command: "claude '@team docs-write\nWrite docs'", env: { PATH: "/usr/bin" } };
      stored.set(PRESETS_KEY, before);
      notify.mockClear();
      expect(await prompt(chat, next)).toEqual(chat);
      expect(await launch(terminal, next)).toMatchObject({
        command: terminal.command, env: { PATH: expect.stringMatching(/bin.*\/usr\/bin/), AGENT_TEAM_SOCKET: expect.any(String) },
      });
      expect(notify.mock.calls).toEqual(Array.from({ length: 2 }, () => [
        "Conductor: team not started", "Could not read .conductor/teams/ (ENOTDIR).",
      ]));

      await rm(teamsPath);
      await mkdir(teamsPath);
      stored.set(PRESETS_KEY, { version: 2, presets: [], seeded: [] });
      await writeFile(join(dir, ".conductor/teams/local.team.json"), serializeTeam(draft("Local Choice")));
      expect.soft(await prompt({ ...event, prompt: "@team local\nWrite docs" }, next)).toMatchObject({
        prompt: expect.stringContaining("Local Choice"),
      });
      stored.set(PRESETS_KEY, [
        { id: "p-one", team: draft("Review") }, { id: "p-two", team: draft("review") },
      ]);
      const launching = { agent: "claude", terminalId: "launching", workspaceId, command: "claude '@team REVIEW\nCheck this'", env: { PATH: "/usr/bin" } };
      expect(await launch(launching, next)).toMatchObject({
        command: launching.command, env: { PATH: expect.stringMatching(/bin.*\/usr\/bin/), AGENT_TEAM_SOCKET: expect.any(String) },
      });
      expect(notify).toHaveBeenCalledWith(expect.any(String), expect.stringMatching(/p-one.*p-two/));
    } finally {
      await deactivateWorker();
      runCli.mockRestore();
      rawCli.mockRestore();
      focused.mockRestore();
      notify.mockRestore();
      if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
      if (previousProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = previousProfile;
    }
  });
});

describe("a stored preset value", () => {
  it("upgrades a legacy array, keeping a built-in the user already had", async () => {
    const kept = { id: "plan-review", team: draft("My plan review"), updatedAt: "2026-01-01T00:00:00.000Z" };
    const { orca, stored, writes } = fakeStorage([kept]);
    await seedPresets(orca);
    const value = canonical(stored);
    expect(value).not.toBeNull();
    expect(value!.presets).toHaveLength(8);
    const keptEntry = value!.presets.find((entry) => (entry as Preset).id === "plan-review") as Preset;
    expect(keptEntry.team.name).toBe("My plan review");
    expect(keptEntry.updatedAt).toBe("2026-01-01T00:00:00.000Z");
    expect(value!.seeded).toEqual(expect.arrayContaining(SLUGS));
    expect(writes).toHaveLength(1);
    // The migration marked the built-in as seen: a second seed changes nothing.
    const after = stored.get(PRESETS_KEY);
    await seedPresets(orca);
    expect(writes).toHaveLength(1);
    expect(stored.get(PRESETS_KEY)).toEqual(after);
  });

  it("adds the slug this storage has never seen, when the pack grows", async () => {
    const { orca, stored } = fakeStorage();
    await seedPresets(orca);
    const value = canonical(stored)!;
    // A storage written before a ninth built-in existed: it has neither the entry nor the bookkeeping.
    stored.set(PRESETS_KEY, {
      version: 1,
      presets: value.presets.filter((entry) => (entry as Preset).id !== "docs-write"),
      seeded: value.seeded.filter((id) => id !== "docs-write"),
    });
    await seedPresets(orca);
    const ids = (await readPresets(orca)).map((preset) => preset.id);
    expect(ids).toHaveLength(8);
    expect(ids).toContain("docs-write");
  });

  it.each([
    { value: { version: 2, presets: [], seeded: [] }, error: /preset store.*version 2.*update Conductor/i },
    { value: { version: 1, presets: {}, seeded: [] }, error: /preset store.*malformed.*presets.*backup/i },
    { value: "not a preset value", error: /preset store.*malformed.*backup/i },
  ])("rejects unreadable preset storage without overwriting it ($value)", async ({ value, error }) => {
    const { orca, stored, writes } = fakeStorage(value);
    const { api } = apiFor(orca, "invalid-envelope");
    await expect(api.presets()).rejects.toThrow(error);
    await expect(api.savePreset({ preset: { team: draft("Valid team") } })).rejects.toThrow(error);
    await expect(seedPresets(orca)).rejects.toThrow(error);
    expect(writes).toHaveLength(0);
    expect(stored.get(PRESETS_KEY)).toEqual(value);
  });

  it("keeps aggregate state and project-file CLI starts usable when preset storage is unreadable", async () => {
    const { orca } = fakeStorage({ version: 2, presets: [], seeded: [] });
    const project = { id: "p", name: "App", path: dir, kind: "folder", hostId: "local" };
    vi.spyOn(orca.host, "call").mockImplementation(async <T,>() => ({ projects: [project] }) as T);
    const { api, store } = apiFor(orca, "aggregate-state");
    await store.load();
    await store.setLead({
      terminalId: "existing", workspaceId: null, projectId: "p", projectName: "App", path: dir,
      source: { kind: "preset", presetId: "p-1" }, team: draft("Original preset team"), mode: null, locked: null,
      roles: [], brief: null, agentSessionId: null, createdAt: "2026-03-01T10:00:00Z", endedAt: "2026-03-01T11:00:00Z",
    });
    await mkdir(join(dir, ".conductor/teams"), { recursive: true });
    const file = ".conductor/teams/local.team.json";
    await writeFile(join(dir, file), serializeTeam(draft("Local")));
    const start = vi.spyOn(api, "start").mockImplementation(async (input) => ({ terminalId: "started", workspaceId: "local", path: input.workspacePath! }));
    const run = (command: string, ...args: string[]) => handleClient(
      { command, input: { args }, terminalId: null, workspaceId: null, userDataPath: null, cwd: dir, client: true },
      { api, workspaces: async () => [], lastReply: async () => null, send: async () => false, state: () => null },
    );
    const message = /preset store.*version 2.*update Conductor/i;

    expect(await api.state()).toMatchObject({ projects: [{ id: "p" }], pluginReady: { problems: [expect.stringMatching(message)] } });
    await expect(api.presets()).rejects.toThrow(message);
    expect(await run("sessions", "--all")).toMatchObject({ isError: false, text: expect.stringContaining("Original preset team") });
    expect(await run("projects")).toMatchObject({ isError: false, text: expect.stringMatching(message) });
    expect(await run("start", project.name, "--team", file, "Do it")).toMatchObject({ isError: false });
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ team: { kind: "file", file, root: dir } }));
    expect(await run("start", project.name, "--preset", "p-1", "Do it")).toMatchObject({ isError: true, text: expect.stringMatching(message) });
    expect(await run("presets")).toMatchObject({ isError: true, text: expect.stringMatching(message) });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("writes nothing when the read itself fails", async () => {
    const { orca, stored, writes } = fakeStorage();
    vi.spyOn(orca.storage, "get").mockRejectedValue(new Error("storage is gone"));
    await expect(seedPresets(orca)).rejects.toThrow("storage is gone");
    expect(writes).toHaveLength(0);
    expect(stored.has(PRESETS_KEY)).toBe(false);
  });
});

describe("what the user changed", () => {
  it("edits and saves valid presets without rewriting unrelated raw entries", async () => {
    const invalid = { id: "broken", team: { version: 99 }, extra: { raw: true } };
    const kept = { id: "p-kept", team: draft("Kept"), updatedAt: "then", extra: "keep me" };
    const { orca, stored } = fakeStorage([invalid, kept, null, { id: "p-target", team: draft("Target"), updatedAt: "then" }]);
    const { api } = apiFor(orca, "mixed-presets");

    expect(await api.updatePreset({ id: "p-target", team: draft("Edited") })).toMatchObject({ ok: true });
    expect(await api.renamePreset({ id: "p-target", name: "Renamed" })).toEqual({ ok: true });
    expect(await api.savePreset({ preset: { team: draft("Added") } })).toMatchObject({ ok: true });
    expect(await api.deletePreset({ id: "p-target" })).toEqual({ ok: true });

    expect((await api.presets()).map(({ team }) => team.name)).toEqual(["Kept", "Added"]);
    expect(canonical(stored)!.presets).toEqual([
      invalid, JSON.parse(JSON.stringify(kept)), null, expect.objectContaining({ team: expect.objectContaining({ name: "Added" }) }),
    ]);
  });

  it("deletes a damaged legacy built-in by ID and remembers the deletion", async () => {
    const other = { id: "untouched", team: false };
    const { orca, stored } = fakeStorage([{ id: " docs-write ", team: false }, other]);
    const { api } = apiFor(orca, "delete-damaged");
    expect(await api.deletePreset({ id: "docs-write" })).toEqual({ ok: true });
    expect(canonical(stored)).toEqual({ version: 1, presets: [other], seeded: ["docs-write"] });

    await seedPresets(orca);
    expect((await api.presets()).map(({ id }) => id)).toEqual(SLUGS.filter((id) => id !== "docs-write"));
    expect(canonical(stored)!.presets).toContainEqual(other);
  });

  it("keeps an edited built-in across a restart", async () => {
    const { orca, stored } = fakeStorage();
    await seedPresets(orca);
    await mutatePresets(orca, (presets) => ({
      result: undefined,
      presets: presets.map((preset) => (preset.id === "bug-fix" ? { ...preset, team: { ...preset.team, name: "My bug fix" } } : preset)),
    }));
    await seedPresets(orca);
    expect((await readPresets(orca)).find((preset) => preset.id === "bug-fix")?.team.name).toBe("My bug fix");
    expect(canonical(stored)!.presets).toHaveLength(8);
  });

  it("keeps a renamed built-in across a restart", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    await mutatePresets(orca, (presets) => ({
      result: undefined,
      presets: presets.map((preset) => (preset.id === "release" ? { ...preset, team: { ...preset.team, name: "Our release" } } : preset)),
    }));
    await seedPresets(orca);
    expect((await readPresets(orca)).find((preset) => preset.id === "release")?.team.name).toBe("Our release");
  });

  it("does not re-add a deleted built-in", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    await mutatePresets(orca, (presets) => ({ result: undefined, presets: presets.filter((preset) => preset.id !== "ui-polish") }));
    await seedPresets(orca);
    const ids = (await readPresets(orca)).map((preset) => preset.id);
    expect(ids).not.toContain("ui-polish");
    expect(ids).toHaveLength(7);
  });

  it("does not resurrect a deleted built-in after a failed seed", async () => {
    // A legacy storage that already holds the built-in the user wants gone.
    const legacy = [{ id: "docs-write", team: draft("My docs"), updatedAt: "2026-01-01T00:00:00.000Z" }];
    const { orca, stored } = fakeStorage(legacy);
    // The first seed's write fails, so the legacy value stays exactly as it was.
    vi.spyOn(orca.storage, "set").mockRejectedValueOnce(new Error("storage is gone"));
    await expect(seedPresets(orca)).rejects.toThrow("storage is gone");
    expect(stored.get(PRESETS_KEY)).toEqual(legacy);
    // The public delete handler must tombstone the built-in even though no seed ever succeeded.
    const { api } = apiFor(orca, "legacy-delete");
    expect(await api.deletePreset({ id: "docs-write" })).toEqual({ ok: true });
    // A restart seeds the seven others and leaves the deleted one out.
    await seedPresets(orca);
    const ids = (await readPresets(orca)).map((preset) => preset.id);
    expect(ids).not.toContain("docs-write");
    expect(ids).toHaveLength(7);
    expect(canonical(stored)!.seeded).toContain("docs-write");
  });
});

describe("overlapping preset mutations", () => {
  it("keeps the deletion when a rename and a delete deterministically overlap, across a restart", async () => {
    const { orca, stored } = fakeStorage();
    await seedPresets(orca);
    const { api } = apiFor(orca, "overlap");
    let releaseRead!: () => void;
    let enteredRead!: () => void;
    const paused = new Promise<void>((resolve) => { releaseRead = resolve; });
    const inRead = new Promise<void>((resolve) => { enteredRead = resolve; });
    const originalGet = orca.storage.get;
    let pauseNext = true;
    orca.storage.get = async (key: string) => {
      const value = await originalGet(key);
      if (pauseNext && key === PRESETS_KEY) {
        pauseNext = false;
        enteredRead();
        await paused;
      }
      return value;
    };
    const renamed = api.renamePreset({ id: "qa-live", name: "Our QA" });
    await inRead;
    // Start delete while rename is paused mid-read; the lock serializes them end-to-end.
    const deleted = api.deletePreset({ id: "qa-live" });
    releaseRead();
    expect(await renamed).toEqual({ ok: true });
    expect(await deleted).toEqual({ ok: true });
    expect((await readPresets(orca)).map((preset) => preset.id)).not.toContain("qa-live");
    expect(canonical(stored)!.seeded).toContain("qa-live");
    await seedPresets(orca);
    const after = (await readPresets(orca)).map((preset) => preset.id);
    expect(after).not.toContain("qa-live");
    expect(after).toHaveLength(7);
  });

  it("keeps both a rename and a delete of different built-ins, whatever the order", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    await Promise.all([
      mutatePresets(orca, (presets) => ({
        result: undefined,
        presets: presets.map((preset) => (preset.id === "plan-build" ? { ...preset, team: { ...preset.team, name: "Our build" } } : preset)),
      })),
      mutatePresets(orca, (presets) => ({ result: undefined, presets: presets.filter((preset) => preset.id !== "bug-triage") })),
    ]);
    await seedPresets(orca);
    const presets = await readPresets(orca);
    expect(presets.find((preset) => preset.id === "plan-build")?.team.name).toBe("Our build");
    expect(presets.map((preset) => preset.id)).not.toContain("bug-triage");
  });
});

describe("the seeded storage value", () => {
  it("is plain JSON, as Orca requires", async () => {
    const { orca, stored } = fakeStorage();
    await seedPresets(orca);
    const text = JSON.stringify(stored.get(PRESETS_KEY));
    expect(text).not.toContain("undefined");
    expect(JSON.parse(text)).toEqual(canonical(stored));
  });

  it("holds every built-in the pack declares, and no other id", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const ids = (await readPresets(orca)).map((preset) => preset.id);
    expect(ids).toEqual(SLUGS);
    expect(SLUGS).toEqual(PRESET_TEAMS.map(({ id }) => id));
  });

  it("keeps the eight across a restart that reads the same storage", async () => {
    const { orca, stored } = fakeStorage();
    await seedPresets(orca);
    const written = JSON.stringify(stored.get(PRESETS_KEY));
    const { orca: restarted } = fakeStorage(JSON.parse(written));
    await seedPresets(restarted);
    expect((await readPresets(restarted)).map((preset) => preset.id)).toEqual(SLUGS);
  });
});

describe("the panel API", () => {
  const apiFor = (orca: OrcaWorker, name: string) => createApi({
    adapter: new OrcaAdapter(orca),
    store: new Store(join(dir, name)),
    workItems: new WorkItems(join(dir, name)),
    eventLog: new EventLog(join(dir, name)),
    intake: {} as never,
    settings: async () => ({ directive: true, defaultTeam: "" }),
    problems: () => [],
  });

  it("lists the eight built-ins, and a rename keeps the list intact", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const api = apiFor(orca, "worker");
    expect((await api.presets()).map((preset) => preset.id)).toEqual(SLUGS);
    expect(await api.renamePreset({ id: "bug-fix", name: "Our bug fix" })).toEqual({ ok: true });
    expect((await api.presets()).map((preset) => preset.id)).toEqual(SLUGS);
    expect((await api.presets()).find((preset) => preset.id === "bug-fix")?.team.name).toBe("Our bug fix");
    await seedPresets(orca);
    expect((await api.presets()).find((preset) => preset.id === "bug-fix")?.team.name).toBe("Our bug fix");
  });

  it("atomically creates only one preset for concurrent case-insensitive names", async () => {
    const { orca, writes } = fakeStorage();
    const api = apiFor(orca, "create-only");
    const results = await Promise.all([
      api.savePreset({ preset: { team: draft("My team") }, createOnly: true }),
      api.savePreset({ preset: { team: draft("  MY TEAM  ") }, createOnly: true }),
    ]);
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toHaveLength(1);
    expect(writes).toHaveLength(1);
    expect(await api.presets()).toHaveLength(1);
  });

  it("rejects existing IDs in create-only mode but preserves default replacement", async () => {
    const { orca } = fakeStorage([{ id: "p-existing", team: draft("Original"), updatedAt: "" }]);
    const api = apiFor(orca, "create-only-id");
    expect(await api.savePreset({ preset: { id: "p-existing", team: draft("Different") }, createOnly: true })).toMatchObject({ ok: false });
    expect((await api.presets())[0]?.team.name).toBe("Original");
    expect(await api.savePreset({ preset: { team: draft("ORIGINAL") } })).toEqual({ ok: true, id: "p-existing" });
    expect((await api.presets())[0]?.team.name).toBe("ORIGINAL");
  });

  it("lists a preset the user saved, next to the built-ins", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const api = apiFor(orca, "worker2");
    const saved = await api.savePreset({ preset: { team: draft("Mine") as never } });
    expect(saved.ok).toBe(true);
    const presets = await api.presets();
    expect(presets).toHaveLength(9);
    expect(presets.map((preset) => preset.team.name)).toContain("Mine");
  });
});

describe("the seeded teams", () => {
  it("keep their design text, so a project file never has to carry them", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const presets = await readPresets(orca);
    expect(presets.find((preset) => preset.id === "bug-triage")?.team.goal.endsWith("Do not fix it.")).toBe(true);
    expect(presets.find((preset) => preset.id === "release")?.team.goal).not.toMatch(/fork-inventory|Interstellar-code|docs\/releases/);
    for (const preset of presets) {
      expect(preset.team.goal).not.toMatch(/show the brief|wait for confirmation/i);
      for (const role of preset.team.roles) expect(role.instructions).not.toMatch(/show the brief|wait for confirmation/i);
    }
  });
});

// ----- Copy to project, and the team a flow name resolves to.

/** The plugin's storage plus the API that copies a preset into a checkout. */
function apiFor(orca: OrcaWorker, name: string) {
  const adapter = new OrcaAdapter(orca);
  const openFile = vi.spyOn(adapter, "openFile").mockResolvedValue(undefined);
  vi.spyOn(adapter, "listWorkspaces").mockResolvedValue([]);
  const store = new Store(join(dir, name));
  return {
    adapter,
    openFile,
    store,
    api: createApi({
      adapter,
      store,
      workItems: new WorkItems(join(dir, name)),
      eventLog: new EventLog(join(dir, name)),
      intake: {} as never,
      settings: async () => ({ directive: true, defaultTeam: "" }),
      problems: () => [],
    }),
  };
}

describe("copying a built-in preset to a project", () => {
  it.each(["removed-preset", ""])("rejects explicit missing preset ID %j without creating a team file", async (presetId) => {
    const { orca } = fakeStorage();
    const { api } = apiFor(orca, "missing-copy");
    const root = join(dir, "project");
    await mkdir(root);
    const result = await api.createTeam({ root, name: "New team", presetId }).catch((error: unknown) => error);
    expect(await readdir(root)).toEqual([]);
    expect(result).toBeInstanceOf(Error);
    expect((result as Error).message).toMatch(/preset.*not found/i);
  });

  it("writes the slug file, which parses and resolves by slug", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const { api } = apiFor(orca, "copy1");
    const root = join(dir, "project");
    await mkdir(root, { recursive: true });
    const copied = await api.createTeam({ root, name: "", presetId: "bug-fix" });
    expect(copied.file).toBe(".conductor/teams/bug-fix.team.json");
    const text = await readFile(join(root, copied.file), "utf8");
    const parsed = parseTeam(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.team.roles.map((role) => role.name)).toEqual(["fixer", "reviewer", "tester"]);
    // The project file wins over the preset afterwards.
    const resolved = await resolveNamedTeam(orca, root, "bug-fix", "");
    expect(resolved).toMatchObject({ source: { kind: "file", file: ".conductor/teams/bug-fix.team.json" } });
  });

  it("takes the first free numbered slug when the file is taken, and keeps both copies", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const { api } = apiFor(orca, "copy2");
    const root = join(dir, "project2");
    await mkdir(root, { recursive: true });
    expect((await api.createTeam({ root, name: "", presetId: "bug-fix" })).file).toBe(".conductor/teams/bug-fix.team.json");
    expect((await api.createTeam({ root, name: "", presetId: "bug-fix" })).file).toBe(".conductor/teams/bug-fix-2.team.json");
    const names = (await readdir(join(root, ".conductor/teams"))).sort();
    expect(names).toEqual(["bug-fix-2.team.json", "bug-fix.team.json"]);
  });

  it("retains both contents in distinct slug-suffix files when concurrent differently named copies race", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const { api } = apiFor(orca, "copy3");
    const root = join(dir, "project3");
    await mkdir(root, { recursive: true });
    const copied = await Promise.all([
      api.createTeam({ root, name: "Bug fix alpha", presetId: "bug-fix" }),
      api.createTeam({ root, name: "Bug fix beta", presetId: "bug-fix" }),
    ]);
    expect(copied.map(({ file }) => file).sort()).toEqual([
      ".conductor/teams/bug-fix-2.team.json",
      ".conductor/teams/bug-fix.team.json",
    ]);
    const parsed = await Promise.all(copied.map(async ({ file }) => parseTeam(await readFile(join(root, file), "utf8"))));
    for (const entry of parsed) expect(entry.ok).toBe(true);
    const titles = parsed.map((entry) => (entry.ok ? entry.team.name : "")).sort();
    expect(titles).toEqual(["Bug fix alpha", "Bug fix beta"]);
  });
  it("keeps an explicit team file edit as it is", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const { api } = apiFor(orca, "copy4");
    const root = join(dir, "project4");
    await mkdir(root, { recursive: true });
    const file = ".conductor/teams/mine.team.json";
    expect(await api.saveTeam({ root, team: draft("Mine"), file })).toEqual({ file });
    expect((await api.saveTeam({ root, team: draft("Mine again"), file }))).toEqual({ file });
    const parsed = parseTeam(await readFile(join(root, file), "utf8"));
    expect(parsed.ok && parsed.team.name).toBe("Mine again");
  });
});

describe("ambiguous preset titles", () => {
  const colliding = () => [
    { id: "p-alpha", team: draft("Fast review"), updatedAt: "" },
    { id: "p-beta", team: draft("fast REVIEW"), updatedAt: "" },
    { id: "p-build", team: draft("Fast build"), updatedAt: "" },
  ];
  const candidates = /"Fast review" \(p-alpha\).*"fast REVIEW" \(p-beta\).*use.*ID/i;

  it("reports both exact title matches for native starts but does not enable title prefixes", async () => {
    const { orca } = fakeStorage(colliding());
    await expect(resolveNamedTeam(orca, dir, "FAST REVIEW", "")).rejects.toThrow(candidates);
    expect(await resolveNamedTeam(orca, dir, "fast b", "")).toBeNull();
    expect(await resolveNamedTeam(orca, dir, "p-beta", "")).toMatchObject({ source: { presetId: "p-beta" } });
  });

  it.each([
    { given: "FAST REVIEW", error: candidates },
    { given: "fast", error: /"Fast review" \(p-alpha\).*"fast REVIEW" \(p-beta\).*"Fast build" \(p-build\).*use.*ID/i },
  ])("reports all matches for ambiguous plan name $given", async ({ given, error }) => {
    await expect(resolvePlanTeam(dir, given, colliding())).rejects.toThrow(error);
  });

  it("resolves a plan by ID before titles, an exact title before prefixes, and a project file before presets", async () => {
    const presets = [
      { id: "p-shadow", team: draft("p-alpha"), updatedAt: "" },
      { id: "p-long", team: draft("Fast build extended"), updatedAt: "" },
      ...colliding(),
    ];
    expect(await resolvePlanTeam(dir, "p-alpha", presets)).toMatchObject({ source: { presetId: "p-alpha" } });
    expect(await resolvePlanTeam(dir, "FaST BUIlD", presets)).toMatchObject({ source: { presetId: "p-build" } });
    expect(await resolvePlanTeam(dir, "fast build e", presets)).toMatchObject({ source: { presetId: "p-long" } });
    await mkdir(join(dir, ".conductor/teams"), { recursive: true });
    const file = ".conductor/teams/p-alpha.team.json";
    await writeFile(join(dir, file), serializeTeam(draft("Project team")));
    expect(await resolvePlanTeam(dir, "p-alpha", presets)).toMatchObject({ source: { kind: "file", file } });
  });

  it("does not overwrite either preset when saving by an ambiguous title", async () => {
    const { orca, writes } = fakeStorage(colliding());
    const { api } = apiFor(orca, "ambiguous-save");
    expect(await api.savePreset({ preset: { team: draft("Fast Review") } })).toEqual({
      ok: false, errors: [expect.stringMatching(candidates)],
    });
    expect(writes).toEqual([]);
  });

  it("edits either preset by ID without making the owner choose a new title", async () => {
    const { orca } = fakeStorage(colliding());
    const { api } = apiFor(orca, "ambiguous-edit");
    expect(await api.updatePreset({ id: "p-alpha", team: { ...draft("Fast review"), goal: "Review docs" } })).toMatchObject({ ok: true });
    expect(await api.updatePreset({ id: "p-beta", team: { ...draft("fast REVIEW"), goal: "Review code" } })).toMatchObject({ ok: true });
    expect(await api.renamePreset({ id: "p-beta", name: "Fast Review" })).toEqual({ ok: true });
    expect((await api.presets()).map(({ id, team }) => [id, team.name, team.goal])).toEqual([
      ["p-alpha", "Fast review", "Review docs"], ["p-beta", "Fast Review", "Review code"], ["p-build", "Fast build", ""],
    ]);
  });
});

describe("the team a flow name resolves to", () => {
  it("prefers a project file over a preset of the same name", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const root = join(dir, "project5");
    await mkdir(join(root, ".conductor/teams"), { recursive: true });
    const project = checkTeam({
      version: 1,
      name: "Plan build team",
      mode: "team",
      lead: { agent: "claude", model: "claude-opus-5-5", effort: "medium" },
      roles: [{ name: "builder-core", agent: "claude", folders: ["src/"], instructions: "Build core." }],
    });
    if (!project.ok) throw new Error(project.errors.join("; "));
    await writeFile(join(root, ".conductor/teams/plan-build.team.json"), serializeTeam(project.team));
    const resolved = await resolveNamedTeam(orca, root, "plan-build", "");
    expect(resolved).toMatchObject({ source: { kind: "file", file: ".conductor/teams/plan-build.team.json" } });
    expect(resolved?.team.roles.map((role) => role.name)).toEqual(["builder-core"]);
  });

  it("resolves an exact preset id before another preset's colliding title", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const bugFix = PRESET_TEAMS.find(({ id }) => id === "bug-fix")!.team;
    // Place the colliding preset before the built-in so a first-match search would pick it wrongly.
    const colliding: Preset = { id: "p-collide", team: { ...bugFix, name: "plan-build" }, updatedAt: "" };
    await mutatePresets(orca, (presets) => ({ result: undefined, presets: [colliding, ...presets] }));
    const resolved = await resolveNamedTeam(orca, join(dir, "empty"), "plan-build", "");
    expect(resolved).toMatchObject({ source: { kind: "preset", presetId: "plan-build" } });
    expect(resolved?.team.name).toBe("Plan build team");
  });

  it("finds a preset by its title when no id matches", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const resolved = await resolveNamedTeam(orca, join(dir, "empty"), "Bug fix team", "");
    expect(resolved).toMatchObject({ source: { kind: "preset", presetId: "bug-fix" } });
  });

  it("finds a built-in that was deleted nowhere else", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    await mutatePresets(orca, (presets) => ({ result: undefined, presets: presets.filter((preset) => preset.id !== "docs-write") }));
    expect(await resolveNamedTeam(orca, join(dir, "empty"), "docs-write", "")).toBeNull();
    // Another valid resolution still works.
    expect(await resolveNamedTeam(orca, join(dir, "empty"), "bug-fix", "")).toMatchObject({ source: { kind: "preset", presetId: "bug-fix" } });
  });
});

// The flow blocks name these teams; every one of them must resolve in a project with no team files.
describe("the team names the preset flows use", () => {
  it("resolves every flow's team name against the seeded presets and no project files", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const root = join(dir, "no-team-files");
    await mkdir(root, { recursive: true });
    for (const preset of FLOW_PRESETS) {
      for (const name of preset.needs.teams) {
        const resolved = await resolveNamedTeam(orca, root, name, "");
        expect(resolved, `${preset.id} names ${name}`).not.toBeNull();
        expect(resolved?.source, `${preset.id} names ${name}`).toMatchObject({ kind: "preset" });
      }
    }
  });

  it("validates Docs clean with seeded presets and reports pick a team when a team is missing or deleted", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const root = join(dir, "no-team-files2");
    await mkdir(root, { recursive: true });
    const flow = FLOW_PRESETS.find((preset) => preset.id === "docs")!.flow;
    // The Docs flow's link check is a factory command; the fixture defines it.
    const links: FactoryCommand = { id: "links", name: "Link check", line: "npm run docs:links", timeoutMinutes: 10, scope: null };
    const validate = async (candidate: typeof flow) => {
      const names = new Set(candidate.blocks.flatMap((block) => (block.kind === "team" && block.team.trim() ? [block.team] : [])));
      const known = new Set<string>();
      await Promise.all([...names].map(async (name) => {
        if (await resolveNamedTeam(orca, root, name, "")) known.add(name);
      }));
      return validateFlow(candidate, {
        flows: { docs: candidate },
        decisionPoints: new Set(DECISION_POINT_IDS),
        gates: defaultFactorySettings().gates,
        workstreamId: "docs",
        hasTeam: (name) => known.has(name),
        resolveCommand: (id) => (id === links.id ? links : undefined),
      });
    };
    // The seeded presets satisfy every team the flow names, so the flow has no problems at all.
    expect(await validate(flow)).toEqual([]);
    const renamed = { ...flow, blocks: flow.blocks.map((block) => (block.kind === "team" && block.team === "docs-write" ? { ...block, team: "no-such-team" } : block)) };
    expect(await validate(renamed)).toEqual(expect.arrayContaining([expect.objectContaining({ code: "PICK_TEAM", text: expect.stringMatching(/pick a team/i) })]));
    // Deleting the built-in also causes the validator to report "pick a team".
    await mutatePresets(orca, (presets) => ({ result: undefined, presets: presets.filter((preset) => preset.id !== "docs-write") }));
    expect(await validate(flow)).toEqual(expect.arrayContaining([expect.objectContaining({ code: "PICK_TEAM", text: expect.stringMatching(/pick a team/i) })]));
  });
});
