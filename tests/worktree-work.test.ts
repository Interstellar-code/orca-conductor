import { mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { mergeText, readWorktreeWork, uncommittedText } from "../src/worker/worktree-work";
import { gitWorktree } from "./fixtures/git-worktree";

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "conductor-worktree-work-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it("lists changed, staged, deleted and untracked files, and names at most three", async () => {
  const tree = gitWorktree(root);
  tree.git("config", "status.showUntrackedFiles", "no");
  for (const name of ["a.ts", "b.ts", "c.ts"]) tree.write(name, "one");
  tree.commit("Files");
  tree.write("a.ts", "two");
  tree.write("b.ts", "two");
  tree.git("add", "b.ts");
  tree.git("rm", "-q", "c.ts");
  tree.write("größe.ts", "new");
  const work = await readWorktreeWork(root);
  expect(work?.uncommitted.sort()).toEqual(["a.ts", "b.ts", "c.ts", "größe.ts"]);
  expect(uncommittedText(work)).toBe("The item's worktree has uncommitted changes: a.ts, b.ts, c.ts and 1 more.");
});

it("ignores Conductor's local links and ignored files", async () => {
  const tree = gitWorktree(root);
  tree.write(".gitignore", "out/\n");
  tree.commit("Ignore");
  mkdirSync(join(root, "out"));
  mkdirSync(join(root, ".conductor/runs"), { recursive: true });
  tree.write("out/log.txt", "x");
  tree.write(".conductor/.gitignore", "runs/\n");
  tree.write(".conductor/runs/R1.team-run.json", "{}");
  expect(await readWorktreeWork(root, tree.baseline)).toEqual({ branch: "factory-item", uncommitted: [], commits: 1 });
});

it("tells the owner what there is to merge", async () => {
  const tree = gitWorktree(root);
  expect(mergeText(await readWorktreeWork(root, tree.baseline))).toBe("Branch factory-item has no new commits: there is nothing to merge.");
  tree.write("fix.ts", "fixed");
  expect(mergeText(await readWorktreeWork(root, tree.baseline))).toContain("uncommitted changes: fix.ts. Send it back");
  tree.commit("Fix");
  expect(mergeText(await readWorktreeWork(root, tree.baseline))).toBe("Branch to merge: factory-item (1 commit).");
  expect(mergeText(await readWorktreeWork(root, "a".repeat(40)))).toBe("Branch to merge: factory-item.");
  tree.git("checkout", "-q", "--detach");
  expect(mergeText(await readWorktreeWork(root))).toContain("not on a branch");
});

it("reports a folder Git cannot read as unknown, not as clean", async () => {
  expect(await readWorktreeWork(root)).toBeNull();
  expect(await readWorktreeWork(join(root, "gone"))).toBeNull();
  expect(mergeText(null)).toContain("could not be read");
});
