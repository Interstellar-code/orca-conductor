#!/usr/bin/env node
// Lists the design elements the v1.0 audit (bar A1 in docs/plans/M7-acceptance.md) walks through. Read-only.
//   node scripts/m7-audit-list.mjs          Markdown table rows on stdout, the row count on stderr
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(dirname(fileURLToPath(import.meta.url))), "docs/designs");
const read = (path) => readFileSync(join(root, path), "utf8");
const boards = JSON.parse(read("project/canvas.json")).boards;
const rows = [];
const seen = new Set();

function add(group, source, element, kind) {
  const text = element.replace(/\s+/g, " ").replaceAll("|", "/").trim();
  const key = [group, source, text, kind].join("\n");
  if (!text || seen.has(key)) return;
  seen.add(key);
  rows.push([group, source, text, kind]);
}

/** Labels, and the text of buttons that have no label of their own. */
function controls(line) {
  const labels = [...line.matchAll(/aria-label="([^"]+)"/g)].map((match) => match[1]);
  const buttons = [...line.matchAll(/<button\b(?![^>]*aria-label)[^>]*>(.*?)<\/button>/g)].map((match) => match[1].replace(/<[^>]+>/g, " "));
  return [...labels, ...buttons];
}

// The released panel's boards were replaced by the sidebar; the roadmap and design system boards are not product screens.
for (const [file, board] of Object.entries(boards)) {
  if (["factory", "sidebar-factory", "report"].includes(board.page)) add("Boards", file, board.title, "board");
}

let group = "Header";
for (const line of read("project/Factory.dc.html").split("\n")) {
  const view = /<sc-if value="\{\{ (?:is([A-Z][a-z]+)|ss_([a-z]+)On) \}\}"/.exec(line);
  if (view) {
    group = view[1] ?? `Settings: ${view[2]}`;
    add(group, "Factory.dc.html", group, view[1] ? "tab" : "section");
  }
  if (/^isOverview: tab ===/.test(line.trim())) break;
  for (const text of controls(line)) add(group, "Factory.dc.html", text, "control");
}

for (const line of read("src/wsflow/app.tsx").split("\n")) {
  for (const match of line.matchAll(/aria-label="([^"]+)"|>([^<>{}]+)<\/button>/g)) add("Workstreams, Teams, Archive, Commands", "app.tsx", match[1] ?? match[2], "control");
}

for (const [file, board] of Object.entries(boards)) {
  if (!["sidebar-factory", "report"].includes(board.page)) continue;
  for (const line of read(`project/${file}`).split("\n")) for (const text of controls(line)) add(board.page === "report" ? "Run report" : "Sidebar", file, text, "control");
}

rows.forEach((row, index) => console.log(`| ${index + 1} | ${row.join(" | ")} | unchecked | |`));
console.error(`${rows.length} rows`);
