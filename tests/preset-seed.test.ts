// The built-in preset teams in the plugin's own storage: seeding them once, never overwriting what the user changed,
// and keeping a deleted built-in deleted across a restart.
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRESET_TEAMS, PRESET_TEAM_IDS } from "../src/shared/preset-teams";
import { checkTeam, type Preset, type Team } from "../src/shared/team";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { EventLog } from "../src/worker/event-log";
import activateWorker, { deactivate as deactivateWorker } from "../src/worker/main";
import { Store } from "../src/worker/store";
import { mutatePresets, readPresets, seedPresets } from "../src/worker/teams";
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

  it("adds nothing on a second or third start", async () => {
    const { orca, stored, writes } = fakeStorage();
    await seedPresets(orca);
    const afterFirst = stored.get(PRESETS_KEY);
    await seedPresets(orca);
    await seedPresets(orca);
    expect(writes).toHaveLength(1);
    expect(stored.get(PRESETS_KEY)).toEqual(afterFirst);
  });

  it("exposes the eight through the panel API after a fake activate", async () => {
    const { orca, stored } = fakeStorage();
    const handlers = new Map<string, (input: unknown) => Promise<unknown>>();
    const worker = {
      ...orca,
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
      deactivateWorker();
      // A second start adds nothing: the storage still holds the same eight.
      const before = stored.get(PRESETS_KEY);
      await activateWorker(worker);
      expect(stored.get(PRESETS_KEY)).toEqual(before);
      expect((await handlers.get("api.presets")?.({})) as Preset[]).toHaveLength(8);
    } finally {
      deactivateWorker();
      runCli.mockRestore();
      rawCli.mockRestore();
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

  it("writes nothing when the stored value is rejected, and leaves the presets unreadable", async () => {
    const { orca, stored, writes } = fakeStorage({ version: 2, presets: [], seeded: [] });
    await expect(seedPresets(orca)).rejects.toThrow();
    expect(writes).toHaveLength(0);
    expect(stored.get(PRESETS_KEY)).toEqual({ version: 2, presets: [], seeded: [] });
    expect(await readPresets(orca)).toEqual([]);
  });

  it("writes nothing when the stored value is invalid", async () => {
    const { orca, stored, writes } = fakeStorage("not a preset value");
    await expect(seedPresets(orca)).rejects.toThrow();
    expect(writes).toHaveLength(0);
    expect(stored.get(PRESETS_KEY)).toBe("not a preset value");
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
    // The first seed fails: the storage holds a value the strict read rejects.
    const { orca, stored } = fakeStorage({ version: 9, presets: [], seeded: [] });
    await expect(seedPresets(orca)).rejects.toThrow();
    // The user then deletes the built-in that a legacy array still holds.
    stored.set(PRESETS_KEY, [{ id: "docs-write", team: draft("My docs"), updatedAt: "2026-01-01T00:00:00.000Z" }]);
    await mutatePresets(orca, (presets) => ({ result: undefined, presets: presets.filter((preset) => preset.id !== "docs-write") }));
    // A restart seeds the seven others and leaves the deleted one out.
    await seedPresets(orca);
    const ids = (await readPresets(orca)).map((preset) => preset.id);
    expect(ids).not.toContain("docs-write");
    expect(ids).toHaveLength(7);
    expect(canonical(stored)!.seeded).toContain("docs-write");
  });
});

describe("overlapping preset mutations", () => {
  it("keeps the deletion when a rename and a delete overlap, across a restart", async () => {
    const { orca } = fakeStorage();
    await seedPresets(orca);
    const renamed = mutatePresets(orca, (presets) => ({
      result: "renamed",
      presets: presets.map((preset) => (preset.id === "qa-live" ? { ...preset, team: { ...preset.team, name: "Our QA" } } : preset)),
    }));
    const deleted = mutatePresets(orca, (presets) => ({
      result: "deleted",
      presets: presets.filter((preset) => preset.id !== "qa-live"),
    }));
    expect(await renamed).toBe("renamed");
    await deleted;
    expect((await readPresets(orca)).map((preset) => preset.id)).not.toContain("qa-live");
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
