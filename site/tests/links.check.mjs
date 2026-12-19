// Checks the built site in dist/ for the address it was built with (BASE_PATH, default "/").
// Run after "npm run build": BASE_PATH=/sub/ npm run test:static for a build made with BASE_PATH=/sub/.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const site = new URL("../", import.meta.url);
const dist = fileURLToPath(new URL("dist/", site));
const BASE = process.env.BASE_PATH || "/";
const LOCAL = "http://local.test";

async function walk(folder, prefix = "") {
  const found = [];
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (entry.isDirectory()) found.push(...(await walk(folder + "/" + entry.name, prefix + entry.name + "/")));
    else found.push(prefix + entry.name);
  }
  return found;
}
const all = await walk(dist);
const html = all.filter((name) => name.endsWith(".html"));
const own = (name) => !name.startsWith("demo-app/") && !name.startsWith("pagefind/");
const urlOf = (name) => BASE + name;
const docNames = (await readdir(new URL("src/content/docs/", site))).filter((name) => name.endsWith(".md")).map((name) => name.slice(0, -3));
const PAGES = ["", "install/", "workstreams/", "teams/", "gates/", "repo/", "commands/", "questions/", "demo/", "docs/", ...docNames.map((name) => "docs/" + name + "/")];

/** Opening tags with their attributes; the code inside scripts and styles is left out. */
function tags(source) {
  const text = source.replace(/(<(?:script|style)\b[^>]*>)[\s\S]*?(<\/(?:script|style)>)/gi, "$1$2").replace(/<!--[\s\S]*?-->/g, "");
  return [...text.matchAll(/<([a-z][a-z0-9]*)\b([^>]*)>/gi)].map((match) => {
    const attrs = {};
    for (const part of match[2].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) attrs[part[1].toLowerCase()] = part[2] ?? part[3] ?? part[4];
    return { name: match[1].toLowerCase(), attrs };
  });
}
const ids = new Map();
async function idsOf(name) {
  if (!ids.has(name)) {
    const found = new Set();
    for (const { attrs } of tags(await readFile(dist + "/" + name, "utf8"))) {
      if (attrs.id) found.add(attrs.id);
      if (attrs.name) found.add(attrs.name);
    }
    ids.set(name, found);
  }
  return ids.get(name);
}

/** @returns {Promise<string[]>} what is wrong with one reference, empty when it is fine */
async function judge(from, ref, { external }) {
  ref = ref.trim().replace(/&amp;/g, "&");
  if (ref === "" || /^(mailto:|tel:|data:|javascript:)/i.test(ref)) return [];
  const url = new URL(ref, LOCAL + urlOf(from));
  if (url.origin !== LOCAL) return external ? [] : ["loads from another host: " + ref];
  if (!url.pathname.startsWith(BASE)) return ["outside the base path " + BASE + ": " + ref];
  const path = decodeURIComponent(url.pathname.slice(BASE.length));
  const name = path === "" || path.endsWith("/") ? path + "index.html" : path;
  if (!all.includes(name)) return ["not built: " + ref + " (" + name + ")"];
  if (url.hash.length > 1 && name.endsWith(".html")) {
    const wanted = decodeURIComponent(url.hash.slice(1));
    if (!(await idsOf(name)).has(wanted)) return ["no id " + wanted + " in " + name + ": " + ref];
  }
  return [];
}

test("the pages that must exist are built, with a 404 page", () => {
  for (const page of PAGES) assert.ok(html.includes(page + "index.html"), page + "index.html");
  assert.ok(html.includes("404.html"));
  assert.equal(PAGES.length, 20, "nine pages, the docs index and ten docs pages");
  assert.ok(html.includes("demo-app/panel.html") && html.includes("demo-app/board.html"));
});

test("every internal link, picture, script and stylesheet resolves under the base path, and every fragment has its id", async () => {
  const problems = [];
  let checked = 0;
  for (const name of html) {
    for (const { name: tag, attrs } of tags(await readFile(dist + "/" + name, "utf8"))) {
      const refs = [];
      for (const key of ["href", "src", "poster", "data-index", "data-src"]) if (attrs[key] !== undefined) refs.push(attrs[key]);
      if (attrs.srcset) for (const part of attrs.srcset.split(",")) refs.push(part.trim().split(/\s+/)[0]);
      // Plain links may leave the site; so may the canonical address.
      const external = tag === "a" || (tag === "link" && /\bcanonical\b/.test(attrs.rel ?? ""));
      for (const ref of refs) {
        checked += 1;
        for (const text of await judge(name, ref, { external })) problems.push(name + ": <" + tag + "> " + text);
      }
    }
  }
  assert.ok(checked > 500, "references were found: " + checked);
  assert.deepEqual(problems, []);
});

test("no page, stylesheet or script outside demo-app and pagefind loads a file from another host", async () => {
  const problems = [];
  for (const name of html.filter(own)) {
    for (const { name: tag, attrs } of tags(await readFile(dist + "/" + name, "utf8"))) {
      if (tag === "a" || (tag === "link" && /\bcanonical\b/.test(attrs.rel ?? ""))) continue;
      for (const key of ["href", "src", "poster", "srcset", "data-index", "data-src", "action"]) {
        if (attrs[key] && /(^|[\s,])(https?:)?\/\//i.test(attrs[key])) problems.push(name + ": <" + tag + " " + key + "> " + attrs[key]);
      }
    }
    // A script may not name another host for a file it imports or fetches.
    for (const script of (await readFile(dist + "/" + name, "utf8")).matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
      for (const hit of script[1].matchAll(/(?:import\s*\(|fetch\s*\(|importScripts\s*\()\s*["'\x60](?:https?:)?\/\/[^"'\x60]+/g)) problems.push(name + ": inline script " + hit[0]);
    }
  }
  for (const name of all.filter((file) => own(file) && /\.(css|js|mjs)$/.test(file))) {
    const text = await readFile(dist + "/" + name, "utf8");
    if (name.endsWith(".css")) for (const hit of text.matchAll(/(?:url\(\s*["']?|@import\s+["'])((?:https?:)?\/\/[^"')\s]+)/g)) problems.push(name + ": " + hit[1]);
    else for (const hit of text.matchAll(/(?:import\s*\(|fetch\s*\(|importScripts\s*\()\s*["'\x60]((?:https?:)?\/\/[^"'\x60]+)/g)) problems.push(name + ": " + hit[1]);
  }
  assert.deepEqual(problems, []);
});

test("every url() of a stylesheet resolves to a built file", async () => {
  const problems = [];
  let checked = 0;
  for (const name of all.filter((file) => own(file) && file.endsWith(".css"))) {
    const text = await readFile(dist + "/" + name, "utf8");
    for (const hit of text.matchAll(/url\(\s*["']?([^"')\s]+)/g)) {
      checked += 1;
      for (const problem of await judge(name, hit[1], { external: false })) problems.push(name + ": " + problem);
    }
  }
  assert.ok(checked >= 3, "fonts were found: " + checked);
  assert.deepEqual(problems, []);
});

test("the sitemap lists every page of the site, and nothing else", async () => {
  const text = await readFile(dist + "/sitemap.xml", "utf8");
  const listed = [...text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]).sort();
  // The address the build was made with is the one its home page names as canonical; SITE_URL must agree when it is set.
  const home = await readFile(dist + "/index.html", "utf8");
  const canonical = /<link rel="canonical" href="([^"]+)"/.exec(home)?.[1];
  assert.ok(canonical, "the home page names its canonical address");
  const origin = new URL(canonical).origin;
  if (process.env.SITE_URL) assert.equal(origin, new URL(process.env.SITE_URL).origin, "SITE_URL is the address of this build");
  assert.equal(new URL(canonical).pathname, BASE, "the canonical address is under the base path");
  const built = html.filter((name) => own(name) && name !== "404.html").map((name) => origin + urlOf(name.replace(/index\.html$/, ""))).sort();
  assert.deepEqual(listed, built);
  assert.equal(listed.length, PAGES.length);
});

test("robots.txt points at the sitemap and the search index is built", async () => {
  assert.match(await readFile(dist + "/robots.txt", "utf8"), /Sitemap: /);
  assert.ok(existsSync(dist + "/pagefind/pagefind.js"));
  assert.ok(!all.some((name) => /^pagefind\/pagefind-(ui|modular-ui|component-ui)/.test(name)), "unused interface files were removed");
});
