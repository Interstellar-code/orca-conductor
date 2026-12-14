import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import type { Team } from "../src/shared/team";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { EventLog } from "../src/worker/event-log";
import { Store } from "../src/worker/store";
import { saveTeamFile } from "../src/worker/teams";
import { WorkItems } from "../src/worker/work-items";

let dir: string;
let root: string;
let worktree: string;
let api: ReturnType<typeof createApi>;

const team = (command: string): Team => ({
  ...PRESET_TEAMS[0]!.team,
  roles: PRESET_TEAMS[0]!.team.roles.map((role, index) => index ? role : {
    ...role, start: { kind: "condition", text: "ready", check: "command", command },
  }),
});
const invalid = (): Team => ({
  ...team("unit"),
  roles: team("unit").roles.map((role, index) => index ? role : {
    ...role, start: { kind: "after", roles: [], result: "done" },
  }),
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "role-start-save-"));
  root = join(dir, "project");
  worktree = join(dir, "worktree");
  for (const [path, id] of [[root, "unit"], [worktree, "override"]]) {
    await mkdir(join(path!, ".conductor"), { recursive: true });
    await writeFile(join(path!, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [{ id, name: id, line: "true" }] }));
  }
  const storage = new Map<string, unknown>();
  const orca = {
    host: { call: async () => ({ projects: [{ id: "p", path: root, hostId: "local" }] }) },
    storage: { get: async (key: string) => storage.get(key) ?? null, set: async (key: string, value: unknown) => { storage.set(key, value); } },
  } as unknown as OrcaWorker;
  const adapter = new OrcaAdapter(orca);
  vi.spyOn(adapter, "listWorkspaces").mockResolvedValue([{ id: "p::w", projectId: "p", path: worktree }] as never);
  vi.spyOn(adapter, "openFile").mockResolvedValue(undefined);
  api = createApi({ adapter, store: new Store(join(dir, "state")), workItems: new WorkItems(join(dir, "state")), eventLog: new EventLog(join(dir, "state")), intake: {} as never, settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); vi.restoreAllMocks(); });

describe("role start validation on save", () => {
  it("rejects invalid starts without writing a project team", async () => {
    await expect(saveTeamFile(root, invalid())).rejects.toThrow("waits for another role, but none is picked");
  });

  it("uses the project command list, not the worktree command list", async () => {
    const saved = await api.saveTeam({ root: worktree, team: team("unit") });
    expect(await readFile(join(worktree, saved.file), "utf8")).toContain('"unit"');
    await expect(api.saveTeam({ root: worktree, team: team("override") })).rejects.toThrow("not a command in this project");
    expect(await api.validateTeam({ root: worktree, team: team("override") })).toMatchObject({ ok: false, errors: [expect.stringContaining("not a command in this project")] });
    expect(await api.validateTeam({ root: worktree, team: team("unit") })).toMatchObject({ ok: true });
  });

  it("uses root settings when copying a preset into a worktree", async () => {
    const saved = await api.savePreset({ preset: { team: team("unit") } });
    if (!saved.ok) throw new Error("preset save failed");
    const result = await api.createTeam({ root: worktree, name: "Copied", presetId: saved.id });
    expect(await readFile(join(worktree, result.file), "utf8")).toContain('"unit"');
    const bad = await api.savePreset({ preset: { team: { ...team("override"), name: "Other" } } });
    if (!bad.ok) throw new Error("preset save failed");
    await expect(api.createTeam({ root: worktree, name: "Rejected", presetId: bad.id })).rejects.toThrow("not a command in this project");
  });

  it("rejects semantic problems in validation and both preset writers but allows unregistered commands", async () => {
    expect(await api.validateTeam({ team: invalid() })).toMatchObject({ ok: false, errors: [expect.stringContaining("none is picked")] });
    expect(await api.savePreset({ preset: { team: invalid() } })).toMatchObject({ ok: false, errors: [expect.stringContaining("none is picked")] });
    const saved = await api.savePreset({ preset: { team: team("portable") } });
    expect(saved.ok).toBe(true);
    if (!saved.ok) throw new Error("preset save failed");
    expect(await api.updatePreset({ id: saved.id, team: invalid() })).toMatchObject({ ok: false, errors: [expect.stringContaining("none is picked")] });
    expect(await api.updatePreset({ id: saved.id, team: team("portable") })).toMatchObject({ ok: true });
  });
});
