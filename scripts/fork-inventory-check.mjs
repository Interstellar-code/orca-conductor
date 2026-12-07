#!/usr/bin/env node
// Checks fork-inventory.json against git: every file that differs from the upstream merge base must be listed
// with the right status, and every listed file must really differ. Exit 1 on any mismatch.
// Usage: node scripts/fork-inventory-check.mjs [upstream-ref]   (default: the inventory's upstream remote/branch)
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const inv = JSON.parse(readFileSync(new URL("../fork-inventory.json", import.meta.url), "utf8"));
const ref = process.argv[2] ?? `${inv.upstream.remote}/${inv.upstream.branch}`;
const git = (...args) => execFileSync("git", args, { encoding: "utf8" });

const base = git("merge-base", ref, "HEAD").trim();
const codes = { A: "added", M: "modified", D: "deleted" };
const actual = new Map();
// Committed changes plus the working tree and untracked files, so the check works before a commit too.
for (const line of git("diff", "--name-status", "--no-renames", base).split("\n").filter(Boolean)) {
  const [code, path] = line.split("\t");
  actual.set(path, codes[code[0]] ?? code);
}
for (const path of git("ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean)) actual.set(path, "added");

const listed = new Map();
for (const change of inv.changes) for (const f of change.files) listed.set(f.path, { status: f.status, id: change.id });

const problems = [];
for (const [path, status] of actual) {
  const entry = listed.get(path);
  if (!entry) problems.push(`not in inventory: ${status} ${path}`);
  else if (entry.status !== status) problems.push(`${entry.id} ${path}: inventory says ${entry.status}, git says ${status}`);
}
for (const [path, entry] of listed) if (!actual.has(path)) problems.push(`${entry.id} ${path}: listed but does not differ from upstream`);

if (base !== inv.upstream.syncedTo.commit) console.log(`note: merge base ${base.slice(0, 7)} differs from upstream.syncedTo ${inv.upstream.syncedTo.commit.slice(0, 7)}; update syncedTo after a rebase`);
if (problems.length) {
  console.log(problems.join("\n"));
  process.exit(1);
}
console.log(`ok: ${actual.size} fork files match fork-inventory.json (base ${base.slice(0, 7)})`);
