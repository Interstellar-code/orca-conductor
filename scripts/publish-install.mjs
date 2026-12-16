#!/usr/bin/env node
// Publishes the files Orca needs to the small `install` branch; `main` keeps the full source.
//   node scripts/publish-install.mjs <main commit>                              check and build only, push nothing
//   node scripts/publish-install.mjs <main commit> --candidate                  push the result to install-next
//   node scripts/publish-install.mjs <main commit> --release <candidate commit> promote the tested candidate
// Plan: docs/plans/PluginInstallBranch.md
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkInstall } from "./check-install.mjs";

/** Everything on the install branch: files, or whole folders. */
export const INSTALL_PATHS = [".gitattributes", "CHANGELOG.md", "LICENSE", "README.md", "assets", "bin", "dist", "orca-plugin.json", "package.json"];
/** Far below Orca's own limits (52,428,800 bytes, 2,000 files plus folders). */
export const MAX_BYTES = 25_000_000;
export const MAX_ENTRIES = 300;

const INSTALL = "refs/heads/install";
const NEXT = "refs/heads/install-next";

/** Git for one checkout, without the variables a hook or another Git command may have set. */
function gitIn(repo) {
  return (args, { input, env } = {}) => {
    const clean = { ...process.env };
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR", "GIT_PREFIX"]) delete clean[name];
    return execFileSync("git", ["-C", repo, ...args], { input, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...clean, ...env }, stdio: ["pipe", "pipe", "pipe"] }).trim();
  };
}

function isHigher(version, other) {
  const [a, b] = [version, other].map((text) => text.split(".").map(Number));
  const at = a.findIndex((part, index) => part !== b[index]);
  return at >= 0 && a[at] > b[at];
}

function withTemp(use) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "conductor-publish-")));
  const done = () => rmSync(folder, { recursive: true, force: true });
  return Promise.resolve().then(() => use(folder)).finally(done);
}

/** Waits for the process to end also when `signal` stops it, so its folder can be removed safely afterwards. */
function runNpm(args, cwd, signal) {
  return new Promise((resolve, reject) => {
    let failure;
    const child = spawn("npm", args, { cwd, stdio: "inherit", shell: process.platform === "win32", signal });
    child.on("error", (error) => {
      failure = error;
      if (child.pid === undefined) reject(error);
    });
    child.on("close", (code) => {
      if (failure || code !== 0) reject(failure ?? new Error(`npm ${args.join(" ")} failed with exit code ${code}.`));
      else resolve();
    });
  });
}

/** Runs npm ci and the build at `commit` in its own worktree; throws when the tracked dist/ is not what comes out. */
async function checkBuild(git, commit, signal) {
  await withTemp(async (temp) => {
    const source = join(temp, "source");
    try {
      git(["worktree", "add", "--quiet", "--detach", source, commit]);
      await runNpm(["ci"], source, signal);
      // The build does not empty dist/, so without this a leftover file it no longer writes would pass.
      rmSync(join(source, "dist"), { recursive: true, force: true });
      await runNpm(["run", "build"], source, signal);
      const changed = gitIn(source)(["status", "--porcelain", "--", "dist"]);
      if (changed) throw new Error(`dist/ is not the build of ${commit}:\n${changed}`);
    } finally {
      try {
        git(["worktree", "remove", "--force", source]);
      } catch (error) {
        console.error(`Could not remove the temporary worktree ${source}: ${error.stderr || error.message}`);
      }
    }
  });
}

/** Orca's own check: size, file count, and every file the manifest names. */
async function checkFolder(folder) {
  execFileSync("orca", ["plugin", "inspect", folder], { stdio: "inherit" });
  console.log(await checkInstall(folder));
}

export function createPublisher({ repo, build, check = checkFolder, log = console.log, signal }) {
  const git = gitIn(repo);
  const verifyBuild = build ?? ((commit) => checkBuild(git, commit, signal));

  /** The remote's refs as they are now; an annotated tag maps to the commit it names. */
  function remoteRefs() {
    const refs = new Map();
    for (const line of git(["ls-remote", "origin"]).split("\n").filter(Boolean)) {
      const [id, name] = line.split("\t");
      refs.set(name.replace(/\^\{\}$/, ""), id);
    }
    return refs;
  }

  function fetch() {
    git(["fetch", "--quiet", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
    const refs = remoteRefs();
    const branches = [INSTALL, NEXT].filter((name) => refs.has(name));
    if (branches.length) git(["fetch", "--quiet", "--no-tags", "origin", ...branches]);
    return refs;
  }

  const commitId = (name) => git(["rev-parse", "--verify", "--end-of-options", `${name}^{commit}`]);
  const jsonAt = (commit, path) => JSON.parse(git(["show", `${commit}:${path}`]));

  /** A commit `main` itself was at, not one from a branch merged into it: a PR's head can lack other merged work. */
  const isOnMain = (commit) => git(["rev-list", "--first-parent", "refs/remotes/origin/main"]).split("\n").includes(commit);
  const sourceOf = (commit) => /^Source: ([0-9a-f]{40})$/m.exec(git(["log", "-1", "--format=%B", commit]))?.[1];

  function isAncestor(older, newer) {
    try {
      git(["merge-base", "--is-ancestor", older, newer]);
      return true;
    } catch (error) {
      if (error.status === 1) return false;
      throw error;
    }
  }

  function versionOf(source) {
    const version = jsonAt(source, "orca-plugin.json").version;
    const other = jsonAt(source, "package.json").version;
    if (version !== other) throw new Error(`orca-plugin.json is ${version} but package.json is ${other}.`);
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Not a release version: ${version}`);
    return version;
  }

  function checkSource(source, version, refs) {
    if (!isOnMain(source)) throw new Error(`${source} is not on origin/main itself. Use the merge commit, not the head of the merged branch.`);
    for (const tag of [`v${version}`, `source/v${version}`]) {
      if (refs.has(`refs/tags/${tag}`)) throw new Error(`The tag ${tag} already exists. Raise the version instead.`);
    }
    const installed = refs.get(INSTALL);
    if (!installed) return;
    const last = sourceOf(installed);
    if (!last) throw new Error("The install branch does not name its source commit.");
    if (last === source || !isAncestor(last, source)) throw new Error(`${source} is not newer than ${last}, the source of the last release.`);
    const before = jsonAt(installed, "orca-plugin.json").version;
    if (!isHigher(version, before)) throw new Error(`Version ${version} is not higher than the released ${before}.`);
  }

  /** The tree with only the install files of `source`: same blobs, same modes. */
  async function installTree(source) {
    const entries = git(["ls-tree", "-r", "-z", "--full-tree", source, "--", ...INSTALL_PATHS]);
    const paths = entries.split("\0").filter(Boolean).map((entry) => entry.slice(entry.indexOf("\t") + 1));
    const missing = INSTALL_PATHS.filter((path) => !paths.some((file) => file === path || file.startsWith(`${path}/`)));
    if (missing.length) throw new Error(`Missing from ${source}: ${missing.join(", ")}`);
    return withTemp((temp) => {
      const env = { GIT_INDEX_FILE: join(temp, "index") };
      git(["update-index", "-z", "--index-info"], { input: entries, env });
      return git(["write-tree"], { env });
    });
  }

  function checkLimits(tree) {
    const files = git(["ls-tree", "-r", "-l", "-z", "--full-tree", tree]).split("\0").filter(Boolean).map((entry) => {
      const [info, path] = entry.split("\t");
      return { path, size: Number(info.trim().split(/\s+/)[3]) };
    });
    const folders = new Set();
    for (const { path } of files) for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) folders.add(path.slice(0, at));
    const bytes = files.reduce((sum, file) => sum + file.size, 0);
    const entries = files.length + folders.size;
    log(`${files.length} files, ${folders.size} folders, ${bytes} bytes`);
    if (bytes > MAX_BYTES) throw new Error(`The install files are ${bytes} bytes; the limit here is ${MAX_BYTES}.`);
    if (entries > MAX_ENTRIES) throw new Error(`The install files are ${entries} files and folders; the limit here is ${MAX_ENTRIES}.`);
  }

  /** Git can be told to add local tags to every push; these pushes carry only what they name. */
  const push = async (...args) => {
    // Git calls block Node, so a stop signal that came in meanwhile is only seen after a turn of the event loop.
    await new Promise((resolve) => setImmediate(resolve));
    signal?.throwIfAborted();
    git(["push", "--quiet", "--no-follow-tags", ...args]);
  };
  const lease = (ref, id) => `--force-with-lease=${ref}:${id ?? ""}`;

  async function prepare(name, refs) {
    const source = commitId(name);
    const version = versionOf(source);
    checkSource(source, version, refs);
    await verifyBuild(source);
    const tree = await installTree(source);
    checkLimits(tree);
    await withTemp(async (temp) => {
      const folder = join(temp, "plugin");
      const env = { GIT_INDEX_FILE: join(temp, "index") };
      git(["read-tree", tree], { env });
      git(["checkout-index", "--all", `--prefix=${folder}/`], { env });
      await check(folder);
    });
    const parent = refs.get(INSTALL);
    return git(["commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", `Conductor ${version}`, "-m", `Source: ${source}`]);
  }

  async function dryRun(name) {
    const commit = await prepare(name, fetch());
    log(`Checked. Built locally as ${commit}; nothing was pushed.`);
    return commit;
  }

  async function candidate(name) {
    const refs = fetch();
    const commit = await prepare(name, refs);
    // The one forced push allowed here: an earlier candidate may be replaced.
    await push(lease(NEXT, refs.get(NEXT)), "origin", `${commit}:${NEXT}`);
    log(`Candidate ${commit} is on install-next. Install and test it, then release exactly this commit.`);
    return commit;
  }

  async function dropCandidate(commit) {
    try {
      await push(lease(NEXT, commit), "origin", `:${NEXT}`);
    } catch (error) {
      throw new Error(`The release is published, but install-next could not be deleted. Run the same command again. ${error.stderr ?? error}`);
    }
  }

  async function release(name, candidateName) {
    if (!/^[0-9a-f]{40}$/.test(candidateName ?? "")) throw new Error("--release needs the full commit id of the tested candidate.");
    const refs = fetch();
    const source = commitId(name);
    const version = versionOf(source);
    const tags = { install: `refs/tags/v${version}`, source: `refs/tags/source/v${version}` };
    const published = refs.get(INSTALL) === candidateName;
    if (!published && refs.get(NEXT) !== candidateName) throw new Error(`install-next is at ${refs.get(NEXT) ?? "no commit"}, not at the tested ${candidateName}.`);
    const named = sourceOf(candidateName);
    if (named !== source) throw new Error(`The candidate was built from ${named ?? "an unnamed commit"}, not from ${source}.`);

    if (published && refs.get(tags.install) === candidateName && refs.get(tags.source) === source) {
      if (refs.get(NEXT) === candidateName) await dropCandidate(candidateName);
      log(`Conductor ${version} was already published as ${candidateName}.`);
      return candidateName;
    }

    checkSource(source, version, refs);
    const parents = git(["log", "-1", "--format=%P", candidateName]);
    if (parents !== (refs.get(INSTALL) ?? "")) throw new Error("The install branch moved since this candidate was built. Make a new candidate.");
    if (commitId(candidateName) !== candidateName || git(["rev-parse", `${candidateName}^{tree}`]) !== await installTree(source)) {
      throw new Error("The candidate's files are not the install files of its source commit.");
    }
    // Tag objects only, without local tags, so a refused push leaves nothing behind.
    const tagger = git(["var", "GIT_COMMITTER_IDENT"]);
    const tag = (commit, label) => git(["mktag"], { input: `object ${commit}\ntype commit\ntag ${label}\ntagger ${tagger}\n\nConductor ${version}\n` });
    await push("--atomic", "origin", `${candidateName}:${INSTALL}`,
      `${tag(candidateName, `v${version}`)}:${tags.install}`, `${tag(source, `source/v${version}`)}:${tags.source}`);
    await dropCandidate(candidateName);
    log(`Published Conductor ${version} as ${candidateName}.`);
    return candidateName;
  }

  return { dryRun, candidate, release };
}

async function main([commit, mode, tested, ...rest]) {
  const usage = "Usage: node scripts/publish-install.mjs <main commit> [--candidate | --release <candidate commit>]";
  if (!commit || commit.startsWith("-") || rest.length) throw new Error(usage);
  // Stopping the script stops npm and still removes the temporary worktree.
  const stop = new AbortController();
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(name, () => stop.abort(new Error(`Stopped by ${name}.`)));
  const publisher = createPublisher({ repo: dirname(dirname(fileURLToPath(import.meta.url))), signal: stop.signal });
  if (mode === undefined) return publisher.dryRun(commit);
  if (mode === "--candidate" && tested === undefined) return publisher.candidate(commit);
  if (mode === "--release" && tested) return publisher.release(commit, tested);
  throw new Error(usage);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.stderr?.toString().trim() || error.message);
    process.exitCode = 1;
  });
}
