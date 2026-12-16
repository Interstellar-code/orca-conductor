import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const root = join(__dirname, "..");
const load = (name: string) => import(pathToFileURL(join(root, "scripts", name)).href);
const { createPublisher, INSTALL_PATHS, MAX_BYTES, MAX_ENTRIES } = await load("publish-install.mjs");
const { checkInstall, childEnv } = await load("check-install.mjs");

let temp: string;
beforeEach(() => { temp = realpathSync(mkdtempSync(join(tmpdir(), "publish-install-"))); });
afterEach(() => { rmSync(temp, { recursive: true, force: true }); });

describe("the install files of this checkout", () => {
  it("stay small and hold no development files", () => {
    const files = execFileSync("git", ["ls-files", "-z", "--", ...INSTALL_PATHS], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
    const folders = new Set(files.map((file) => dirname(file)).filter((folder) => folder !== "."));
    expect(files.filter((file) => /^(tests|docs|dev|src|\.conductor)\//.test(file))).toEqual([]);
    expect(files.reduce((sum, file) => sum + readFileSync(join(root, file)).length, 0)).toBeLessThan(MAX_BYTES);
    expect(files.length + folders.size).toBeLessThan(MAX_ENTRIES);
  });

  it("start on their own, without reaching a running Conductor", async () => {
    const folder = join(temp, "plugin");
    for (const path of INSTALL_PATHS) cpSync(join(root, path), join(folder, path), { recursive: true });
    const connected = vi.fn();
    const path = join(temp, "live.sock");
    const server = createServer((socket) => { connected(); socket.destroy(); });
    await new Promise<void>((resolve) => server.listen(path, resolve));
    try {
      const live = { ...process.env, AGENT_TEAM_SOCKET: path, ORCA_CONDUCTOR_SOCKET: path, ORCA_CLI_COMMAND: "orca" };
      expect(await checkInstall(folder, live)).toMatch(/^Conductor \d+\.\d+\.\d+ starts: \d+ panel handlers/);
      expect(Object.keys(childEnv(live, temp)).filter((name) => /^(AGENT_TEAM|ORCA)/.test(name))).toEqual([]);
      expect(childEnv(live, temp)).toMatchObject({ HOME: temp, USERPROFILE: temp });
      await new Promise((resolve) => setImmediate(resolve));
      expect(connected).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  }, 60_000);

  it("fail the start check when a file is missing", async () => {
    const folder = join(temp, "plugin");
    for (const path of INSTALL_PATHS) cpSync(join(root, path), join(folder, path), { recursive: true });
    rmSync(join(folder, "dist", "agent-team.cjs"));
    await expect(checkInstall(folder)).rejects.toThrow(/agent-team/);
  }, 60_000);
});

describe("publishing", { timeout: 60_000 }, () => {
  let repo: string;
  let remote: string;
  let checked: string[][];
  const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  };
  const publisher = (build: (commit: string) => unknown = () => {}) => createPublisher({
    repo, build, log: () => {},
    check: (folder: string) => { checked.push(execFileSync("find", [".", "-type", "f"], { cwd: folder, encoding: "utf8" }).trim().split("\n").sort()); },
  });
  const refs = () => git(remote, "for-each-ref", "--format=%(refname) %(objectname)");
  const at = (name: string) => git(remote, "rev-parse", `${name}^{commit}`);

  function version(value: string): string {
    put("orca-plugin.json", JSON.stringify({ version: value }));
    put("package.json", JSON.stringify({ version: value }));
    put("dist/worker.mjs", `// ${value}`);
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", value);
    git(repo, "push", "-q", "origin", "HEAD:main");
    return git(repo, "rev-parse", "HEAD");
  }

  beforeEach(() => {
    checked = [];
    remote = join(temp, "remote.git");
    repo = join(temp, "repo");
    execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote]);
    execFileSync("git", ["init", "-q", "-b", "main", repo]);
    git(repo, "config", "user.name", "Test");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "commit.gpgsign", "false");
    git(repo, "remote", "add", "origin", remote);
    for (const path of [".gitattributes", "CHANGELOG.md", "LICENSE", "README.md", "assets/icon.png", "bin/agent-team", "src/main.ts", "tests/big.png"]) put(path, path);
    chmodSync(join(repo, "bin/agent-team"), 0o755);
  });

  it("checks without pushing when no flag is given", async () => {
    const source = version("1.0.0");
    const before = refs();
    await publisher().dryRun(source);
    expect(refs()).toBe(before);
    expect(checked).toEqual([["./.gitattributes", "./CHANGELOG.md", "./LICENSE", "./README.md", "./assets/icon.png", "./bin/agent-team", "./dist/worker.mjs", "./orca-plugin.json", "./package.json"]]);
  });

  it("publishes a first and a second release", async () => {
    const first = version("1.0.0");
    const one = await publisher().candidate(first);
    expect(at("install-next")).toBe(one);
    await publisher().release(first, one);
    expect([at("install"), at("v1.0.0"), at("source/v1.0.0")]).toEqual([one, one, first]);
    expect(git(remote, "cat-file", "-t", "refs/tags/v1.0.0")).toBe("tag");
    expect(refs()).not.toContain("install-next");
    expect(git(remote, "log", "-1", "--format=%P", one)).toBe("");
    expect(git(remote, "ls-tree", one, "bin/agent-team")).toContain("100755");

    const second = version("1.0.1");
    const two = await publisher().candidate(second);
    await publisher().release(second, two);
    expect(at("install")).toBe(two);
    expect(git(remote, "log", "-1", "--format=%P", two)).toBe(one);
    expect(at("v1.0.0")).toBe(one);
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  it("replaces an earlier candidate and releases only the tested one", async () => {
    const source = version("1.0.0");
    const old = await publisher().candidate(source);
    const newer = version("1.0.1");
    const next = await publisher().candidate(newer);
    expect(at("install-next")).toBe(next);
    await expect(publisher().release(source, old)).rejects.toThrow(/not at the tested/);
    await expect(publisher().release(source, next)).rejects.toThrow(/was built from/);
    await expect(publisher().release(newer, "install-next")).rejects.toThrow(/full commit id/);
  });

  it("refuses an existing tag, versions that differ, and a commit that is not on main", async () => {
    const source = version("1.0.0");
    git(repo, "push", "-q", "origin", `${source}:refs/tags/v1.0.0`);
    await expect(publisher().candidate(source)).rejects.toThrow(/v1\.0\.0 already exists/);
    put("package.json", JSON.stringify({ version: "2.0.0" }));
    git(repo, "commit", "-qam", "differs");
    await expect(publisher().candidate("HEAD")).rejects.toThrow(/package\.json is 2\.0\.0/);
    put("orca-plugin.json", JSON.stringify({ version: "2.0.0" }));
    git(repo, "commit", "-qam", "local only");
    await expect(publisher().candidate("HEAD")).rejects.toThrow(/not on origin\/main/);
    expect(refs()).not.toContain("install");
  });

  it("refuses a missing install file and a failed build or check", async () => {
    const source = version("1.0.0");
    await expect(publisher(() => { throw new Error("stale dist"); }).candidate(source)).rejects.toThrow("stale dist");
    rmSync(join(repo, "LICENSE"));
    const without = version("1.0.1");
    await expect(publisher().candidate(without)).rejects.toThrow(/Missing from .*LICENSE/);
    expect(refs()).not.toContain("install");
  });

  it("stops on a stale dist with the real build step, and removes its worktree", async () => {
    version("1.0.0");
    put("package.json", JSON.stringify({ name: "x", version: "1.0.1", scripts: { build: "node build.mjs" } }));
    put("package-lock.json", JSON.stringify({ name: "x", version: "1.0.1", lockfileVersion: 3, packages: { "": { name: "x", version: "1.0.1" } } }));
    put("orca-plugin.json", JSON.stringify({ version: "1.0.1" }));
    put("build.mjs", 'import { writeFileSync } from "node:fs"; writeFileSync("dist/worker.mjs", "// fresh");');
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "stale");
    git(repo, "push", "-q", "origin", "HEAD:main");
    await expect(createPublisher({ repo, log: () => {}, check: () => {} }).dryRun("HEAD")).rejects.toThrow(/dist\/ is not the build/);
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
  }, 60_000);

  it("refuses a candidate with other files, or one the install branch has moved past", async () => {
    const source = version("1.0.0");
    const good = await publisher().candidate(source);
    const forged = git(repo, "commit-tree", `${source}^{tree}`, "-m", "Conductor 1.0.0", "-m", `Source: ${source}`);
    git(repo, "push", "-qf", "origin", `${forged}:refs/heads/install-next`);
    await expect(publisher().release(source, forged)).rejects.toThrow(/not the install files/);
    git(repo, "push", "-qf", "origin", `${good}:refs/heads/install-next`, `${forged}:refs/heads/install`);
    await expect(publisher().release(source, good)).rejects.toThrow(/install branch moved/);
    expect(refs()).not.toContain("refs/tags/");
  });

  it("leaves the remote unchanged when one ref is refused", async () => {
    const source = version("1.0.0");
    const commit = await publisher().candidate(source);
    const hook = join(remote, "hooks", "update");
    mkdirSync(dirname(hook), { recursive: true });
    writeFileSync(hook, '#!/bin/sh\ncase "$1" in refs/tags/source/*) exit 1;; esac\n', { mode: 0o755 });
    const before = refs();
    await expect(publisher().release(source, commit)).rejects.toThrow();
    expect(refs()).toBe(before);
    expect(git(repo, "tag")).toBe("");
    rmSync(hook);
    await publisher().release(source, commit);
    expect(at("install")).toBe(commit);
  });

  it("finishes a published release on a rerun, with install-next there or gone", async () => {
    const source = version("1.0.0");
    const commit = await publisher().candidate(source);
    git(remote, "config", "receive.denyDeletes", "true");
    await expect(publisher().release(source, commit)).rejects.toThrow(/is published, but install-next/);
    expect(at("v1.0.0")).toBe(commit);
    git(remote, "config", "receive.denyDeletes", "false");
    await publisher().release(source, commit);
    expect(refs()).not.toContain("install-next");
    const after = refs();
    await publisher().release(source, commit);
    expect(refs()).toBe(after);
    expect(existsSync(join(repo, "LICENSE"))).toBe(true);
  });
});
