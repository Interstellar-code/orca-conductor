import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi, type Api } from "../src/worker/api";
import { EventLog } from "../src/worker/event-log";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const presets = PRESET_TEAMS.map((preset) => ({ ...preset, updatedAt: "2026-12-10T12:00:00.000Z" }));
const file = ".conductor/teams/notes.team.json";
/** A real team with keys out of schema order and an unknown field, with `mode` and `candidates` left out so the schema fills their defaults. */
const notes = `{ "version": 1,
  "roles": [{ "name": "Reviewer", "agent": "codex" }],
  "goal": "Keep the notes tidy",
  "lead": { "agent": "claude", "model": "sonnet", "effort": "medium" },
  "name": "Notes",
  "x_note": "unknown fields survive the digest"
}`;
let dir: string;
let root: string;
let api: Api;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "conductor-board-teams-"));
  root = join(dir, "checkout");
  await mkdir(root, { recursive: true });
  const adapter = {
    orca: {
      host: { call: async () => ({ projects: [{ id: "a", path: root, name: "Project A", hostId: "local" }] }) },
      storage: { get: async () => presets },
    },
    listWorkspaces: async () => [{ path: root, projectId: "a" }],
  } as unknown as OrcaAdapter;
  const state = join(dir, "state");
  const stateRoot = join(dir, "locks");
  api = createApi({
    adapter, store: new Store(state), workItems: new WorkItems(state), eventLog: new EventLog(state), stateRoot,
    settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [],
  });
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

async function writeTeam(text: string) {
  await mkdir(join(root, ".conductor/teams"), { recursive: true });
  await writeFile(join(root, file), text);
}

it("lists a real file's digest from the same bytes it parses, saves with that digest, then deletes by it", async () => {
  await writeTeam(notes);
  // Hash the raw file bytes, not a re-serialized team, so this is the contract the entry promises.
  const onDisk = createHash("sha256").update(await readFile(join(root, file))).digest("hex");
  const entry = (await api.boardTeams({ projectId: "a" })).files.find((row) => row.file === file)!;
  expect(entry).toMatchObject({ title: "Notes", errors: [], digest: onDisk });
  // The parsed team fills the missing defaults and drops x_note, so it is not the file: the digest covers the raw bytes.
  expect(entry.team).toMatchObject({ mode: "auto", candidates: [], roles: [{ name: "Reviewer" }] });
  expect(JSON.stringify(entry.team)).not.toContain("x_note");
  const read = await api.boardTeamRead({ projectId: "a", file });
  expect(read.ok && read.digest).toBe(onDisk);

  const saved = await api.boardTeamSave({ projectId: "a", file, baseDigest: entry.digest!, text: notes.replace("Keep the notes tidy", "Keep the notes short") });
  const savedBytes = await readFile(join(root, file));
  expect(savedBytes.toString("utf8")).toContain("x_note");
  const onDiskAfterSave = createHash("sha256").update(savedBytes).digest("hex");
  expect(saved).toMatchObject({ ok: true, file, digest: onDiskAfterSave });
  if (!saved.ok) throw new Error("save failed");
  expect(saved.entry).toMatchObject({ digest: onDiskAfterSave });
  const after = await api.boardTeamRead({ projectId: "a", file });
  expect(after.ok && after.digest).toBe(saved.digest);
  expect((await api.boardTeams({ projectId: "a" })).files.find((row) => row.file === file)?.digest).toBe(saved.digest);

  // A digest off by one byte is not these bytes: the delete refuses and the file stays.
  const trailingByte = createHash("sha256").update(`${savedBytes}\n`).digest("hex");
  expect(await api.boardTeamDelete({ projectId: "a", file, baseDigest: trailingByte })).toMatchObject({
    ok: false, error: "changed-outside", digest: onDiskAfterSave,
  });
  expect(await readFile(join(root, file))).toEqual(savedBytes);
  expect(await api.boardTeamDelete({ projectId: "a", file, baseDigest: saved.digest })).toEqual({ ok: true });
  await expect(readFile(join(root, file))).rejects.toMatchObject({ code: "ENOENT" });
});
