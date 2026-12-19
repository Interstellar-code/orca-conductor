// No private name, home-directory path, email address or real run data in the site's files or its build.
// Set SITE_PRIVATE_NAMES to the private names joined by "|" (see the plan); without it that rule is not checked.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const site = new URL("../", import.meta.url);
const base = fileURLToPath(site);
const SELF = "tests/privacy.check.mjs";
const NAMES = process.env.SITE_PRIVATE_NAMES;

async function walk(folder, prefix = "") {
  const found = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) found.push(...(await walk(folder + "/" + entry.name, prefix + entry.name + "/")));
    else found.push(prefix + entry.name);
  }
  return found;
}

/** Every text file the site holds: the build and what Git tracks or would track under site/. Paths are relative to site/. */
async function files() {
  const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z", "--", "."], { cwd: base, encoding: "utf8" })
    .split("\0").filter(Boolean);
  const built = (await walk(base + "dist")).map((name) => "dist/" + name);
  const out = [];
  for (const name of [...new Set([...tracked, ...built])]) {
    if (name === SELF) continue;
    let bytes;
    try {
      bytes = await readFile(base + name);
    } catch {
      continue; // listed by Git but deleted in the working tree
    }
    if (bytes.subarray(0, 8000).includes(0)) continue; // pictures, fonts and the search index
    out.push({ name, text: bytes.toString("utf8") });
  }
  return out;
}
const all = await files();

const noEmail = (name) => /(^|\/)(LICEN[CS]E[^/]*|OFL[^/]*|package-lock\.json)$/i.test(name) || name.startsWith("dist/pagefind/") || /(^|\/)fonts\/.*\.txt$/.test(name);
const noPath = (name) => name === "scripts/build-demo.mjs";

test("the check found the files it is meant to read", () => {
  assert.ok(all.some(({ name }) => name === "dist/index.html"), "the build is there; run npm run build first");
  assert.ok(all.some(({ name }) => name === "src/site.config.ts"));
  assert.ok(all.some(({ name }) => name === "dist/demo-app/fixtures.js"));
  assert.ok(all.length > 80, "files read: " + all.length);
});

test("no home-directory path", () => {
  const found = all.filter(({ name, text }) => !noPath(name) && /\/Users\/|\/home\//.test(text)).map(({ name }) => name);
  assert.deepEqual(found, []);
});

test("no email address", () => {
  const found = all.filter(({ name, text }) => !noEmail(name) && /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/.test(text))
    .map(({ name, text }) => name + ": " + text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/)[0]);
  assert.deepEqual(found, []);
});

test("no private name, in a file or in a file name", { skip: !NAMES && "SITE_PRIVATE_NAMES is not set: not checked" }, () => {
  const names = new RegExp(NAMES, "i");
  assert.deepEqual(all.filter(({ name, text }) => names.test(text) || names.test(name)).map(({ name }) => name), []);
});

// The sample data of the demo comes from tests/fixtures and dev/. These are the names it holds today, read through once:
// all are invented sample runs, scenes and ids. A new name is a decision made here.
const FIXTURE_KEYS = ("RTEAMDEMO1,RDELEGDEMO,f55-zero,f55-feedback,f55-legacy,f55-non-template,limit-replaced,limit-two-replaced,limit-waiting," +
  "limit-unknown-reset,limit-lead-reassign,limit-stopping,retired-no-record,run-skills,run-skills-missing,run-skills-none,run-skills-replacement," +
  "outcome-active,outcome-done,outcome-partial,outcome-failed,outcome-cancelled,outcome-stopped,outcome-legacy,outcome-override,outcome-long-note," +
  "outcome-archived,factory-round-1,factory-round-2-checks,factory-past-limit,factory-round-4,factory-taken-over,factory-long-names,factory-none," +
  "factory-archived,factory-partial,factory-historical,runcmd-menu,runcmd-loading,runcmd-empty,runcmd-read-error,runcmd-running,runcmd-passed," +
  "runcmd-failed,runcmd-timed-out,runcmd-unclear,runcmd-cancelled,runcmd-interrupted,runcmd-busy,runcmd-refused-gone,runcmd-no-worktree," +
  "runcmd-no-project,runcmd-host-error,runcmd-ended,runcmd-archived-lite,runcmd-readonly-frame,runcmd-board-no-principal,runcmd-manage-hidden," +
  "runcmd-long-text,runcmd-activity-row,runcmd-pending-approval,runcmd-disabled-untrusted,runcmd-held,runcmd-declined,runcmd-expired,runcmd-stale," +
  "runcmd-state-unavailable,question-pending,question-answered,question-archived,question-closed").split(",");
const RUN_IDS = ["R08D3B5E2", ...FIXTURE_KEYS.filter((key) => !key.startsWith("runcmd-")), ].sort();
const OTHER_GLOBALS = {
  __APPROVAL_FIXTURES: ["pendingBrief", "grant", "terminalRequest"],
  __SIDEBAR_FIXTURES: ["runs", "active", "brief", "factoryLineRows"],
  __APPROVALS_FIXTURES: ["worker", "design", "at", "projectId"],
  __INBOX_FIXTURES: ["waiting"],
  __OVERVIEW_FIXTURES: ["cards", "summary", "flows", "events", "quietHold"],
  __RUN_COMMAND_FIXTURES: ["scenes", "now"],
};

test("the sample data holds only the known sample runs", async () => {
  for (const place of ["public/demo-app/fixtures.js", "dist/demo-app/fixtures.js"]) {
    const window = {};
    vm.runInContext(await readFile(base + place, "utf8"), vm.createContext({ window }));
    assert.deepEqual(Object.keys(window.__FIXTURES), FIXTURE_KEYS, place);
    assert.deepEqual([...new Set(Object.values(window.__FIXTURES).map((run) => run.id))].sort(), [...new Set(RUN_IDS)].sort(), place);
    for (const [name, keys] of Object.entries(OTHER_GLOBALS)) assert.deepEqual(Object.keys(window[name]), keys, name);
    assert.deepEqual(Object.keys(window).sort(), ["__FIXTURES", ...Object.keys(OTHER_GLOBALS)].sort(), "no other global in " + place);
  }
});
