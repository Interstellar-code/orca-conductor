import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

let root: string;
let state: string;
const run = (...args: string[]) => spawnSync(process.execPath, ["scripts/upgrade-check.mjs", ...args], { encoding: "utf8" });
function snap(name: string) {
  const path = join(root, name);
  const result = run("snapshot", state, path);
  expect(result.status, result.stderr).toBe(0);
  return path;
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "upgrade-check-test-"));
  state = join(root, "state");
  mkdirSync(join(state, "work.lock"), { recursive: true });
  writeFileSync(join(state, "run.json"), "private run");
  writeFileSync(join(state, "index.json"), '{"keep":"private index"}');
  for (const file of ["work.lock/owner", "write.tmp", "file.lock"]) writeFileSync(join(state, file), "ignored");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("same state passes; additions and index values are allowed", () => {
  const before = snap("before.json");
  expect(Object.keys(JSON.parse(readFileSync(before, "utf8")).files)).toEqual(["index.json", "run.json"]);
  expect(readFileSync(before, "utf8")).not.toContain("private");
  expect(run("compare", before, snap("after.json")).status).toBe(0);
  writeFileSync(join(state, "index.json"), '{"keep":false,"more":1}');
  writeFileSync(join(state, "added.json"), "new");
  const result = run("compare", before, snap("after.json"));
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout.trim()).toBe("added: added.json");
});

test("equal-size changes, missing files and lost index keys fail", () => {
  writeFileSync(join(state, "old.json"), "old");
  const before = snap("before.json");
  writeFileSync(join(state, "run.json"), "PRIVATE RUN");
  writeFileSync(join(state, "index.json"), '{"new":true}');
  rmSync(join(state, "old.json"));
  const result = run("compare", before, snap("after.json"));
  expect(result.status).toBe(1);
  expect(result.stdout.trim().split("\n")).toEqual(["changed: index.json", "missing: old.json", "changed: run.json"]);
});

test("unreadable state does not create an output file", () => {
  const out = join(root, "out.json");
  expect(run("snapshot", join(state, "missing"), out).status).toBe(2);
  expect(existsSync(out)).toBe(false);
  expect(run("snapshot", join(state, "run.json"), out).status).toBe(2);
  expect(existsSync(out)).toBe(false);
});

test("refuses output inside the state, including through a directory alias", () => {
  const target = join(state, "run.json");
  expect(run("snapshot", state, target).status).toBe(2);
  if (process.platform !== "win32") {
    const alias = join(root, "alias");
    symlinkSync(state, alias, "dir");
    expect(run("snapshot", state, join(alias, "run.json")).status).toBe(2);
  }
  expect(readFileSync(target, "utf8")).toBe("private run");
});

test("refuses output in dist or live state even through a parent alias", () => {
  const repo = join(root, "repo");
  const home = join(root, "home");
  const script = join(repo, "scripts", "upgrade-check.mjs");
  mkdirSync(join(repo, "scripts"), { recursive: true });
  copyFileSync("scripts/upgrade-check.mjs", script);
  const snapshot = (out: string) => spawnSync(process.execPath, [script, "snapshot", state, out], {
    env: { ...process.env, HOME: home, USERPROFILE: home }, encoding: "utf8",
  });
  for (const [i, dir] of [join(repo, "dist"), join(home, ".orca-conductor")].entries()) {
    const sentinel = join(dir, "existing.json");
    mkdirSync(dir, { recursive: true });
    writeFileSync(sentinel, "keep me");
    expect(snapshot(dir).status).toBe(2);
    expect(snapshot(sentinel).status).toBe(2);
    expect(snapshot(join(dir, "new.json")).status).toBe(2);
    if (process.platform !== "win32") {
      const alias = join(root, `alias-${i}`);
      symlinkSync(dir, alias, "dir");
      expect(snapshot(join(alias, "existing.json")).status).toBe(2);
    }
    expect(readdirSync(dir)).toEqual(["existing.json"]);
    expect(readFileSync(sentinel, "utf8")).toBe("keep me");
  }
  expect(snapshot(join(root, "safe.json")).status).toBe(0);
  expect(existsSync(join(root, "safe.json"))).toBe(true);
});
