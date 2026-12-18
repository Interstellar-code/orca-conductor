import { chmod, mkdtemp, mkdir, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { blankTeam } from "../src/shared/team";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { readBoardTeamFile, saveBoardTeamFile, deleteBoardTeamFile } from "../src/worker/team-board-files";

let root: string;
let state: string;
const file = ".conductor/teams/example.team.json";
const text = JSON.stringify({ ...blankTeam(), extra: { preserved: true } }, null, 2);
const project = () => ({ ok: true as const, projectId: "project", root });
const options = () => ({ project: project(), lockDir: state });
async function created(): Promise<string> {
  const result = await saveBoardTeamFile(options(), { file, text, create: true });
  if (!result.ok) throw new Error("create failed");
  return result.digest;
}
const modeOf = async (path: string) => (await stat(path)).mode & 0o777;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "teams-project-"));
  state = await mkdtemp(join(tmpdir(), "teams-lock-"));
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); await rm(state, { recursive: true, force: true }); });

describe("board team files", () => {
  it("creates losslessly and refuses an existing file or stale revision", async () => {
    const created = await saveBoardTeamFile(options(), { file, text, create: true });
    expect(created.ok).toBe(true);
    expect(await readFile(join(root, file), "utf8")).toBe(text);
    expect(await saveBoardTeamFile(options(), { file, text: text + " ", create: true })).toMatchObject({ ok: false, error: "exists" });
    expect(await readFile(join(root, file), "utf8")).toBe(text);
    const loaded = await readBoardTeamFile(project(), file);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) throw new Error("read failed");
    await writeFile(join(root, file), text + " ");
    expect(await saveBoardTeamFile(options(), { file, text, baseDigest: loaded.digest })).toMatchObject({ ok: false, error: "changed-outside" });
    expect(await readFile(join(root, file), "utf8")).toBe(text + " ");
    const latest = await readBoardTeamFile(project(), file);
    if (!latest.ok) throw new Error("read failed");
    const updated = text.replace('"preserved": true', '"preserved": false');
    expect(await saveBoardTeamFile(options(), { file, text: updated, baseDigest: latest.digest })).toMatchObject({ ok: true });
    expect(await readFile(join(root, file), "utf8")).toBe(updated);
  });

  it("rejects invalid text, unguarded paths and symlinked team directories", async () => {
    expect(await saveBoardTeamFile(options(), { file, text: "{}", create: true })).toMatchObject({ ok: false, error: "invalid" });
    expect(await saveBoardTeamFile(options(), { file: ".conductor/teams/../escape.team.json", text, create: true })).toMatchObject({ ok: false, error: "outside-teams-dir" });
    expect(await saveBoardTeamFile(options(), { file: ".conductor/teams/example.json", text, create: true })).toMatchObject({ ok: false, error: "outside-teams-dir" });
    await mkdir(join(root, ".conductor"));
    await symlink(state, join(root, ".conductor", "teams"));
    await expect(saveBoardTeamFile(options(), { file, text, create: true })).rejects.toThrow();
  });

  it("rejects team starts that reference an unregistered project command", async () => {
    const team = PRESET_TEAMS[0]!.team;
    const invalid = { ...team, roles: team.roles.map((role, index) => index ? role : {
      ...role, start: { kind: "condition", text: "ready", check: "command", command: "missing" },
    }) };
    const result = await saveBoardTeamFile(options(), { file, text: JSON.stringify(invalid), create: true });
    expect(result).toMatchObject({ ok: false, error: "invalid", errors: [expect.stringContaining("not a command in this project")] });
    await expect(readFile(join(root, file))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("allows unrelated edits to existing role references, but refuses newly scoped role commands", async () => {
    const base = PRESET_TEAMS[0]!.team;
    const starts = (command: string) => ({ ...base, roles: base.roles.map((role, index) => index ? role : {
      ...role, start: { kind: "condition", text: "ready", check: "command", command },
    }) });
    await mkdir(join(root, ".conductor", "teams"), { recursive: true });
    const path = join(root, file);
    await writeFile(path, JSON.stringify(starts("existing")));
    await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: [
      { id: "scoped", name: "Scoped check", line: "npm test", scope: "support" },
    ] }));
    const current = await readBoardTeamFile(project(), file);
    if (!current.ok) throw new Error("read failed");
    const unrelated = current.text + "\n";
    const saved = await saveBoardTeamFile(options(), { file, text: unrelated, baseDigest: current.digest });
    if (!saved.ok) throw new Error(JSON.stringify(saved));
    const replacement = JSON.stringify(starts("scoped"));
    expect(await saveBoardTeamFile(options(), { file, text: replacement, baseDigest: saved.digest }))
      .toMatchObject({ ok: false, error: "invalid", errors: [expect.stringContaining("Factory scope")] });
    expect(await readFile(path, "utf8")).toBe(unrelated);
  });

  it("rejects noncanonical and unsafe create names", async () => {
    for (const name of ["example:stream", "Example", "has space", "con", "aux", "bad.", "-bad"]) {
      expect(await saveBoardTeamFile(options(), { file: `.conductor/teams/${name}.team.json`, text, create: true }))
        .toMatchObject({ ok: false, error: "outside-teams-dir" });
    }
  });

  it("does not delete a file replaced during the usage scan", async () => {
    const baseDigest = await created();
    const replacement = text + " ";
    const result = await deleteBoardTeamFile(options(), { file, baseDigest }, async () => {
      await rename(join(root, file), join(root, "old.team.json"));
      await writeFile(join(root, file), replacement);
      return [];
    });
    expect(result).toMatchObject({ ok: false, error: "changed-outside" });
    expect(await readFile(join(root, file), "utf8")).toBe(replacement);
  });

  it("does not delete through a directory swapped during the usage scan", async () => {
    const baseDigest = await created();
    const result = deleteBoardTeamFile(options(), { file, baseDigest }, async () => {
      await rename(join(root, ".conductor", "teams"), join(root, ".conductor", "old-teams"));
      await mkdir(join(root, ".conductor", "teams"));
      await writeFile(join(root, file), text);
      return [];
    });
    await expect(result).rejects.toThrow("Unsafe team directory.");
    expect(await readFile(join(root, file), "utf8")).toBe(text);
  });

  it("refuses deletion when usage is present or unavailable", async () => {
    const baseDigest = await created();
    expect(await deleteBoardTeamFile(options(), { file, baseDigest }, async () => ["stage"])).toMatchObject({ ok: false, error: "team-in-use" });
    expect(await deleteBoardTeamFile(options(), { file, baseDigest }, async () => null)).toMatchObject({ ok: false, error: "usage-unavailable" });
    await expect(deleteBoardTeamFile(options(), { file, baseDigest }, async () => { throw new Error("usage read failed"); })).rejects.toThrow("usage read failed");
    expect(await readFile(join(root, file), "utf8")).toBe(text);
    expect(await deleteBoardTeamFile(options(), { file, baseDigest }, async () => [])).toEqual({ ok: true });
  });

  it("refuses to delete a revision other than the one the caller read", async () => {
    const baseDigest = await created();
    let scanned = false;
    const usage = async () => { scanned = true; return []; };
    expect(await deleteBoardTeamFile(options(), { file }, usage)).toEqual({ ok: false, error: "changed-outside", digest: baseDigest });
    await writeFile(join(root, file), text + " ");
    const current = await readBoardTeamFile(project(), file);
    if (!current.ok) throw new Error("read failed");
    expect(await deleteBoardTeamFile(options(), { file, baseDigest }, usage)).toEqual({ ok: false, error: "changed-outside", digest: current.digest });
    expect(scanned).toBe(false);
    expect(await readFile(join(root, file), "utf8")).toBe(text + " ");
    expect(await deleteBoardTeamFile(options(), { file, baseDigest: current.digest }, usage)).toEqual({ ok: true });
  });

  it.skipIf(process.platform === "win32")("creates team files at 0644 and keeps an existing file's mode on save", async () => {
    const baseDigest = await created();
    expect(await modeOf(join(root, file))).toBe(0o644);
    const updated = text.replace('"preserved": true', '"preserved": false');
    const saved = await saveBoardTeamFile(options(), { file, text: updated, baseDigest });
    expect(saved).toMatchObject({ ok: true });
    expect(await modeOf(join(root, file))).toBe(0o644);
    await chmod(join(root, file), 0o664);
    if (!saved.ok) throw new Error("save failed");
    expect(await saveBoardTeamFile(options(), { file, text, baseDigest: saved.digest })).toMatchObject({ ok: true });
    expect(await modeOf(join(root, file))).toBe(0o664);
    expect(await readFile(join(root, file), "utf8")).toBe(text);
  });
});
