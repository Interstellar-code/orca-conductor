import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A real repository on branch `factory-item` with one commit, independent of the machine's Git settings. */
export function gitWorktree(path: string) {
  mkdirSync(path, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false",
    "-c", "core.hooksPath=/dev/null", ...args], { cwd: path, encoding: "utf8" }).trim();
  const commit = (message: string) => { git("add", "-A"); git("commit", "-q", "--allow-empty", "-m", message); return git("rev-parse", "HEAD"); };
  git("init", "-q", "-b", "factory-item");
  const baseline = commit("Baseline");
  return { path, baseline, commit, git, write: (name: string, text: string) => writeFileSync(join(path, name), text) };
}
