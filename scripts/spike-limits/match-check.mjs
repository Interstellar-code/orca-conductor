#!/usr/bin/env node
import { constants, closeSync, lstatSync, mkdtempSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const agents = ["claude", "codex", "gemini", "opencode", "omp"];
const email = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const header = /^agent: (claude|codex|gemini|opencode|omp) \| cli: (\S+) \| date: (\d{4}-\d{2}-\d{2}) \| capture: (.+) \| kind: (limit|normal)$/;
const resets = {
  "clock-time": /\b(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*(?:am|pm))?(?:\s+(?:UTC|GMT|[A-Z]{2,5}))?\b/i,
  duration: /\b\d+\s*(?:seconds?|minutes?|hours?|days?)(?:\s+(?:and\s+)?\d+\s*(?:seconds?|minutes?|hours?|days?))*\b/i,
  date: /\b\d{4}-\d{2}-\d{2}\b|\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:,?\s+\d{4})?\b/i,
};

function directory(path) {
  if (!lstatSync(path).isDirectory()) throw new Error("Input directory is not a real directory");
}

function readInput(path) {
  // Refuse symlinks even when their targets happen to be inside the input tree.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return readFileSync(fd, "utf8"); } finally { closeSync(fd); }
}

function check(root) {
  const samples = join(root, "samples");
  directory(root);
  directory(samples);
  const phrases = JSON.parse(readInput(join(root, "phrases.json")));
  const results = [];
  for (const agent of agents) {
    if (!Array.isArray(phrases[agent])) throw new Error(`Missing matcher array for ${agent}`);
    const matchers = phrases[agent].map((entry) => ({ ...entry, regex: new RegExp(entry.pattern, "i") }));
    const dir = join(samples, agent);
    if (!readdirSync(samples).includes(agent)) continue;
    directory(dir);
    for (const name of readdirSync(dir).filter((name) => name.endsWith(".txt")).sort()) {
      const screen = readInput(join(dir, name));
      if (email.test(screen)) throw new Error("Sample refused: email pattern detected; scrub before saving");
      const [first, ...body] = screen.split(/\r?\n/);
      const meta = header.exec(first);
      if (!meta || meta[1] !== agent) throw new Error(`Invalid sample header in ${agent}/${name}`);
      const text = body.join("\n");
      const matched = matchers.filter((entry) => entry.regex.test(text));
      const found = matched.flatMap((entry) => {
        const match = resets[entry.reset]?.exec(text);
        return match ? [{ index: match.index, text: match[0] }] : [];
      }).sort((a, b) => a.index - b.index)[0];
      results.push({ sample: `${agent}/${name}`, kind: meta[5], matches: matched.map((entry) => entry.id), reset: found?.text ?? null });
    }
  }
  return results;
}

function report(results) {
  if (!results.length) console.log("No samples found.");
  for (const result of results) {
    console.log(`${result.sample} (${result.kind}): ${result.matches.length ? result.matches.join(", ") : "no match"}; reset: ${result.reset ?? "none"}${result.kind === "normal" && result.matches.length ? "; FALSE MATCH" : ""}`);
  }
}

function selfTest() {
  const root = mkdtempSync(join(tmpdir(), "limits-match-"));
  try {
    mkdirSync(join(root, "samples", "claude"), { recursive: true });
    const phrases = Object.fromEntries(agents.map((agent) => [agent, []]));
    phrases.claude.push({ id: "synthetic", pattern: "synthetic limit", reset: "clock-time" });
    writeFileSync(join(root, "phrases.json"), JSON.stringify(phrases));
    const sample = (kind, text) => `agent: claude | cli: test | date: 2026-01-01 | capture: synthetic | kind: ${kind}\n${text}\n`;
    const first = join(root, "samples", "claude", "a.txt");
    const second = join(root, "samples", "claude", "b.txt");
    writeFileSync(first, sample("normal", "Synthetic limit resets at 3:45 PM."));
    writeFileSync(second, sample("limit", "Nothing to match."));
    const results = check(root);
    assert.deepEqual(results[0].matches, ["synthetic"]);
    assert.equal(results[0].kind, "normal");
    assert.equal(results[0].reset, "3:45 PM");
    assert.deepEqual(results[1].matches, []);
    report(results);
    writeFileSync(second, sample("limit", "private@example.invalid"));
    assert.throws(() => check(root), /Sample refused: email pattern detected/);
    console.log("Self-test passed (email sample refused).");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--self-test") selfTest();
  else if (args.length === 0) report(check(dirname(fileURLToPath(import.meta.url))));
  else throw new Error("Usage: node match-check.mjs [--self-test]");
} catch (error) {
  console.error(`match-check: ${error.message}`);
  process.exitCode = 1;
}
