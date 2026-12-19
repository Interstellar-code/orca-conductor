// Lists the pictures and figures that are stand-ins and must be renewed with v1.0 (src/data/launch.json).
// Exits 1 while one remains, or when a picture used by a page is not on the list; exits 0 when all are final.
//   node scripts/launch-check.mjs [--file PATH]
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const site = new URL("../", import.meta.url);
const flag = process.argv.indexOf("--file");
const listPath = flag > 0 ? process.argv[flag + 1] : fileURLToPath(new URL("src/data/launch.json", site));

async function walk(folder) {
  const found = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = folder + "/" + entry.name;
    if (entry.isDirectory()) found.push(...(await walk(path)));
    else found.push(path);
  }
  return found;
}

let list;
try {
  list = JSON.parse(await readFile(listPath, "utf8"));
  if (!Array.isArray(list.items)) throw new Error("no items");
} catch (error) {
  console.error("launch-check: cannot read the list " + listPath + " (" + error.message + ")");
  process.exit(1);
}

const problems = [];
const standIns = list.items.filter((item) => item.status === "stand-in");
for (const item of list.items) {
  if (item.status !== "stand-in" && item.status !== "final") problems.push(item.id + ": status must be stand-in or final, not " + item.status);
  if (!existsSync(fileURLToPath(new URL(item.file, site)))) problems.push(item.id + ": the file " + item.file + " does not exist");
}

// Every picture of src/assets that a page, component or layout names must be on the list.
const source = fileURLToPath(new URL("src/", site));
const used = new Set();
for (const path of await walk(source)) {
  if (!/\.(astro|ts|md|mjs)$/.test(path)) continue;
  for (const match of (await readFile(path, "utf8")).matchAll(/assets\/[\w./-]+\.(?:png|jpe?g|webp|avif|gif|svg)/g)) used.add("src/" + match[0]);
}
const listed = new Set(list.items.map((item) => item.file));
for (const picture of [...used].sort()) if (!listed.has(picture)) problems.push(picture + " is used by a page and is not in the list");

if (standIns.length > 0) {
  console.log("Stand-ins to replace at v1.0 (" + standIns.length + "):");
  for (const item of standIns) console.log("  " + item.id + " [" + item.kind + "] " + item.file + "\n    replace with: " + item.replaceWith);
}
for (const problem of problems) console.log("Problem: " + problem);
if (standIns.length === 0 && problems.length === 0) console.log("launch-check: all " + list.items.length + " items are final.");
process.exit(standIns.length > 0 || problems.length > 0 ? 1 : 0);
