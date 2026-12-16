import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const root = join(__dirname, "..");
const load = (name: string) => import(pathToFileURL(join(root, "scripts", name)).href);
const { createPublisher, INSTALL_PATHS, MAX_BYTES, MAX_ENTRIES } = await load("publish-install.mjs");
const { checkInstall } = await load("check-install.mjs");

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

  it("start on their own", async () => {
    const folder = join(temp, "plugin");
    for (const path of INSTALL_PATHS) cpSync(join(root, path), join(folder, path), { recursive: true });
    expect(await checkInstall(folder)).toMatch(/^Conductor \d+\.\d+\.\d+ starts: \d+ panel handlers/);
  }, 60_000);

  it("fail the start check when a file is missing", async () => {
    const folder = join(temp, "plugin");
    for (const path of INSTALL_PATHS) cpSync(join(root, path), join(folder, path), { recursive: true });
    rmSync(join(folder, "dist", "agent-team.cjs"));
    await expect(checkInstall(folder)).rejects.toThrow(/agent-team/);
  }, 60_000);
});

describe("the start check", { timeout: 60_000 }, () => {
  /** A tiny plugin whose worker and launchers write down the environment they were given. */
  function plugin(start: string): string {
    const folder = join(temp, "plugin");
    for (const name of ["bin", "dist"]) mkdirSync(join(folder, name), { recursive: true });
    writeFileSync(join(folder, "orca-plugin.json"), JSON.stringify({ version: "1.0.0", main: "dist/worker.mjs", contributes: { commands: [], hooks: [] } }));
    for (const name of ["agent-team", "orca-conductor"]) writeFileSync(join(folder, "bin", name), `#!/bin/sh\nenv > "${join(temp, name)}.env"\necho "Usage: ${name}"\n`);
    writeFileSync(join(folder, "dist", "worker.mjs"), `import { mkdirSync, writeFileSync } from "node:fs";
export default async function activate(orca) {
  writeFileSync(${JSON.stringify(join(temp, "worker.env"))}, Object.entries(process.env).map((pair) => pair.join("=")).join("\\n"));
  mkdirSync(process.env.HOME + "/.orca-conductor");
  writeFileSync(process.env.HOME + "/.orca-conductor/current.json", "{}");
  orca.panels.handle("x", () => {});
  ${start}
}`);
    return folder;
  }

  it("gives the worker and both launchers no way to the running Conductor", async () => {
    const live = { ...process.env, AGENT_TEAM_SOCKET: "/live.sock", ORCA_CONDUCTOR_SOCKET: "/live.sock", ORCA_CLI_COMMAND: "orca" };
    await checkInstall(plugin(""), live);
    for (const name of ["worker", "agent-team", "orca-conductor"]) {
      const env = readFileSync(join(temp, `${name}.env`), "utf8");
      expect(env).not.toMatch(/^(AGENT_TEAM|ORCA)/m);
      const home = /^HOME=(.+)$/m.exec(env)?.[1];
      expect(home).toMatch(/oci-/);
      expect(env).toContain(`USERPROFILE=${home}`);
      expect(existsSync(home!)).toBe(false);
    }
  });

  it.each([["never settles", "await new Promise(() => {});"], ["exits early", "process.exit(0);"]])("fails when the worker %s", async (_, start) => {
    await expect(checkInstall(plugin(start))).rejects.toThrow(/did not finish starting/);
  });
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
    await expect(publisher().candidate("HEAD")).rejects.toThrow(/not on origin\/main itself/);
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
    put("build.mjs", 'import { mkdirSync, writeFileSync } from "node:fs"; mkdirSync("dist", { recursive: true }); writeFileSync("dist/worker.mjs", "// fresh");');
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "stale");
    git(repo, "push", "-q", "origin", "HEAD:main");
    await expect(createPublisher({ repo, log: () => {}, check: () => {} }).dryRun("HEAD")).rejects.toThrow(/dist\/ is not the build/);
    put("dist/worker.mjs", "// fresh");
    put("dist/orphan.html", "left over");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "orphan");
    git(repo, "push", "-q", "origin", "HEAD:main");
    await expect(createPublisher({ repo, log: () => {}, check: () => {} }).dryRun("HEAD")).rejects.toThrow(/orphan\.html/);
    writeFileSync(join(repo, ".git", "hooks", "post-checkout"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    await expect(createPublisher({ repo, log: () => {}, check: () => {} }).dryRun("HEAD")).rejects.toThrow();
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
  }, 60_000);

  it("refuses a candidate with other files, or one the install branch has moved past", async () => {
    const older = version("0.9.0");
    const source = version("1.0.0");
    const good = await publisher().candidate(source);
    const forged = git(repo, "commit-tree", `${source}^{tree}`, "-m", "Conductor 1.0.0", "-m", `Source: ${source}`);
    git(repo, "push", "-qf", "origin", `${forged}:refs/heads/install-next`);
    await expect(publisher().release(source, forged)).rejects.toThrow(/not the install files/);
    const moved = git(repo, "commit-tree", `${older}^{tree}`, "-m", "Conductor 0.9.0", "-m", `Source: ${older}`);
    git(repo, "push", "-qf", "origin", `${good}:refs/heads/install-next`, `${moved}:refs/heads/install`);
    await expect(publisher().release(source, good)).rejects.toThrow(/install branch moved/);
    expect(refs()).not.toContain("refs/tags/");
  });

  it("refuses the head of a merged branch", async () => {
    version("0.9.0");
    git(repo, "switch", "-qc", "side");
    put("orca-plugin.json", JSON.stringify({ version: "1.0.0" }));
    put("package.json", JSON.stringify({ version: "1.0.0" }));
    git(repo, "commit", "-qam", "release branch");
    const head = git(repo, "rev-parse", "HEAD");
    git(repo, "switch", "-q", "main");
    put("LICENSE", "fixed on main");
    git(repo, "commit", "-qam", "fix");
    git(repo, "merge", "-q", "--no-edit", "side");
    git(repo, "push", "-q", "origin", "main");
    await expect(publisher().candidate(head)).rejects.toThrow(/Use the merge commit/);
    await publisher().candidate("main");
  });

  it("never publishes an older commit or version over a newer release", async () => {
    const old = version("1.0.0");
    const current = version("1.10.0");
    await publisher().release(current, await publisher().candidate(current));
    await expect(publisher().candidate(old)).rejects.toThrow(/is not newer than/);
    await expect(publisher().candidate(version("1.9.0"))).rejects.toThrow(/not higher than the released 1\.10\.0/);
    expect(refs()).not.toContain("install-next");
  });

  it("pushes no local tags, whatever Git is set to", async () => {
    const source = version("1.0.0");
    git(repo, "config", "push.followTags", "true");
    git(repo, "tag", "-a", "private-note", "-m", "private", source);
    await publisher().release(source, await publisher().candidate(source));
    expect(refs()).not.toContain("private-note");
  });

  it("stops npm and removes the worktree when it is told to stop", async () => {
    version("1.0.0");
    put("package.json", JSON.stringify({ name: "x", version: "1.0.1", scripts: { build: "node build.mjs" } }));
    put("package-lock.json", JSON.stringify({ name: "x", version: "1.0.1", lockfileVersion: 3, packages: { "": { name: "x", version: "1.0.1" } } }));
    put("orca-plugin.json", JSON.stringify({ version: "1.0.1" }));
    const started = join(temp, "started");
    put("build.mjs", `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(started)}, ""); setTimeout(() => {}, 30_000);`);
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "slow build");
    git(repo, "push", "-q", "origin", "HEAD:main");
    const stop = new AbortController();
    const running = createPublisher({ repo, log: () => {}, check: () => {}, signal: stop.signal }).candidate("HEAD");
    const timer = setInterval(() => { if (existsSync(started)) stop.abort(); }, 50);
    await expect(running).rejects.toThrow();
    clearInterval(timer);
    expect(existsSync(started)).toBe(true);
    expect(git(repo, "worktree", "list").split("\n")).toHaveLength(1);
    expect(refs()).not.toContain("install-next");
  });

  it("publishes nothing when it is stopped while Git runs", async () => {
    const source = version("1.0.0");
    const commit = await publisher().candidate(source);
    for (const name of ["check-install.mjs", "publish-install.mjs"]) cpSync(join(root, "scripts", name), join(repo, "scripts", name));
    // A git that sends the script SIGTERM while it waits for ls-remote.
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    mkdirSync(join(temp, "bin"));
    writeFileSync(join(temp, "bin", "git"), `#!/bin/sh\ncase " $* " in *" ls-remote "*) kill -TERM $PPID;; esac\nexec "${real}" "$@"\n`, { mode: 0o755 });
    const before = refs();
    const result = spawnSync(process.execPath, [join(repo, "scripts", "publish-install.mjs"), source, "--release", commit], {
      encoding: "utf8", env: { ...process.env, PATH: `${join(temp, "bin")}:${process.env.PATH}` },
    });
    expect(result.stderr).toContain("Stopped by SIGTERM");
    expect(result.status).toBe(1);
    expect(refs()).toBe(before);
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
