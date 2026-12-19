// Publishes the site by hand: checks everything, builds it with the default address, and copies dist/ to the server.
//
//   SITE_PRIVATE_NAMES='name|name' SITE_PUBLISH_TARGETS='host:/path/to/conductor.zi0n.space/public_html/' npm run publish:site -- [--dry-run] [--check-only]
//
// SITE_PUBLISH_TARGETS holds one or more rsync targets, separated by commas. Each path must end in
// /conductor.zi0n.space/public_html/. The server's own .well-known/ (certificate renewal) and cgi-bin/ are kept.
// The targets are never written into this repository. --dry-run passes --dry-run to rsync; --check-only stops
// before any rsync, so it never contacts a server.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const site = fileURLToPath(new URL("..", import.meta.url));
// The site's own address. A target's path must contain it, so --delete can never empty another site's folder.
const HOST = "conductor.zi0n.space";
const USAGE = "Usage: SITE_PRIVATE_NAMES='a|b' SITE_PUBLISH_TARGETS='host:/path/to/conductor.zi0n.space/public_html/' npm run publish:site -- [--dry-run] [--check-only]";

function fail(message) {
  console.error("\npublish: " + message);
  process.exit(1);
}
function step(title) {
  console.log("\n== " + title);
}

const flags = process.argv.slice(2);
for (const flag of flags) if (flag !== "--dry-run" && flag !== "--check-only") fail("unknown option " + flag + ".\n" + USAGE);
const dryRun = flags.includes("--dry-run");
const checkOnly = flags.includes("--check-only");

// The targets and the names come from the environment, so nothing about the server is kept here.
const targets = [...new Set((process.env.SITE_PUBLISH_TARGETS ?? "").split(",").map((target) => target.trim()).filter(Boolean))];
if (targets.length === 0) {
  fail("SITE_PUBLISH_TARGETS is not set. Give one or more rsync targets, separated by commas, for example 'host:/path/to/conductor.zi0n.space/public_html/'.\n" + USAGE);
}
for (const target of targets) {
  if (target.startsWith("-")) fail("the target " + target + " looks like an option.");
  // host:/path/ or a local folder; the folder that is replaced must be a public_html folder.
  const path = target.includes(":") ? target.slice(target.indexOf(":") + 1) : target;
  if (!path.endsWith("/" + HOST + "/public_html/") || path.split("/").includes("..")) fail("the target " + target + " must end in /" + HOST + "/public_html/ (with a trailing slash). The site replaces everything in that folder.");
}
if (!process.env.SITE_PRIVATE_NAMES) {
  fail("SITE_PRIVATE_NAMES is not set. Set it to the private names joined by | (see .claude/website-private.md), so that the privacy check can run.");
}

function run(command, args, { env = process.env, quiet = false } = {}) {
  return spawnSync(command, args, { cwd: site, env, stdio: quiet ? ["ignore", "pipe", "pipe"] : "inherit", encoding: "utf8" });
}

step("The Git tree must be clean");
function dirty() {
  const result = run("git", ["status", "--porcelain"], { quiet: true });
  if (result.status !== 0) fail("git status failed: " + (result.stderr || "").trim());
  return result.stdout.trimEnd();
}
const before = dirty();
if (before) fail("the Git tree is not clean. Commit or discard these changes first:\n" + before.split("\n").slice(0, 15).join("\n"));
console.log("clean");

// A fresh build with the default address: nothing of the shell's SITE_URL or BASE_PATH is passed on.
const env = { ...process.env };
delete env.SITE_URL;
delete env.BASE_PATH;

for (const [title, script] of [["Type check", "check"], ["Build with the default address", "build"], ["Static checks", "test:static"], ["Browser tests", "test:ui"]]) {
  step(title + " (npm run " + script + ")");
  const result = run("npm", ["run", script], { env });
  if (result.status !== 0) fail("npm run " + script + " failed. Nothing was copied.");
}

step("The built site has the default address");
const robots = existsSync(site + "dist/robots.txt") ? readFileSync(site + "dist/robots.txt", "utf8") : "";
const map = /^Sitemap: (\S+)$/m.exec(robots)?.[1];
if (!map || map !== "https://" + HOST + "/sitemap.xml") fail("dist/ was not built with the default address (robots.txt names " + (map ?? "no sitemap") + ").");
if (!existsSync(site + "dist/index.html") || !existsSync(site + "dist/.htaccess")) fail("dist/ is missing index.html or .htaccess.");
console.log("sitemap: " + map);

// Information only: the stand-ins on the list may go live, since the pages say what they are.
step("Launch check (information only, does not stop the publish)");
const launch = run("npm", ["run", "launch-check"], { env });
console.log("launch-check exited " + launch.status + (launch.status === 0 ? " (nothing to renew)" : " (the items above are renewed with v1.0, see LAUNCH.md)"));

const after = dirty();
if (after !== before) fail("the checks changed tracked or new files in the Git tree:\n" + after.split("\n").slice(0, 15).join("\n"));

if (checkOnly) {
  console.log("\npublish: all checks passed for " + targets.length + " target(s). Stopping before rsync (--check-only).");
  process.exit(0);
}

for (const target of targets) {
  step((dryRun ? "rsync --dry-run to " : "rsync to ") + target);
  const result = run("rsync", ["-rltz", "--delete", "--exclude=/.well-known/", "--exclude=/cgi-bin/", "--human-readable", "--itemize-changes", ...(dryRun ? ["--dry-run"] : []), "-e", "ssh", "dist/", target]);
  if (result.error) fail("rsync could not be started: " + result.error.message);
  if (result.status !== 0) fail("rsync to " + target + " failed (exit " + result.status + "). Targets before it were done; the ones after it were not.");
}
console.log("\npublish: " + (dryRun ? "dry run" : "published") + " to " + targets.length + " target(s).");
