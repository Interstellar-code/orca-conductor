// Compares what the pages say with the plugin's own sources. Run after nothing: it reads sources, not the build.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const site = new URL("../", import.meta.url);
const root = new URL("../../", import.meta.url);
const at = (base, path) => fileURLToPath(new URL(path, base));

/** Bundles a TypeScript file in memory and imports the result. */
async function load(path) {
  const out = await build({ entryPoints: [path], bundle: true, write: false, format: "esm", platform: "node", logLevel: "silent" });
  return import("data:text/javascript;base64," + Buffer.from(out.outputFiles[0].text).toString("base64"));
}

const { TEAMS, COMMANDS, ROUTES, INSTALL_COMMANDS, SETTINGS_SAMPLE } = await load(at(site, "src/data/facts.ts"));
const { PRESET_TEAM_IDS } = await load(at(root, "src/shared/preset-teams.ts"));
const { CLIENT_HELP, CLIENT_BIN } = await load(at(root, "src/shared/client-help.ts"));
const { FLOW_PRESETS } = await load(at(root, "src/shared/flow-presets.ts"));
const { FactorySettingsSchema } = await load(at(root, "src/shared/factory-settings.ts"));
const { PRESET_TEAMS } = await load(at(root, "src/shared/preset-teams.ts"));
const { LEAD_TOOLS, MEMBER_TOOLS, TEAM_BIN } = await load(at(root, "src/shared/modes.ts"));
const { parseTeam } = await load(at(root, "src/shared/team.ts"));
const { parseFlow } = await load(at(root, "src/shared/workstream-flow.ts"));
const { parsePlan, validatePlan } = await load(at(root, "src/shared/plan-template.ts"));

const sorted = (list) => [...new Set(list)].sort();

/**
 * The command words of one command line, without the leading binary: the first word, and the second when it is a
 * sub-command. Alternatives such as "list|check" are separate commands. Options, values and brackets are dropped.
 * @returns {string[]} words like "start" or "intake add"
 */
function phrases(line) {
  const text = line
    .replace(/\[[^\]]*\]/g, " ").replace(/<[^>]*>/g, " ").replace(/"[^"]*"/g, " ").replace(/#.*$/, " ")
    .replace(/\s*\|\s*/g, "|").trim();
  const tokens = text.split(/\s+/);
  const word = /^[a-z][a-z-]*(\|[a-z][a-z-]*)*$/;
  if (!word.test(tokens[0] ?? "")) return [];
  const firsts = tokens[0].split("|");
  const seconds = word.test(tokens[1] ?? "") ? tokens[1].split("|") : [];
  return firsts.flatMap((first) => (seconds.length ? seconds.map((second) => first + " " + second) : [first]));
}

/** What the plugin's help knows: every first word, and the sub-commands of the words that have them. */
const helpLines = CLIENT_HELP.split("\n").filter((line) => line.startsWith("  " + CLIENT_BIN + " "))
  .map((line) => line.slice(("  " + CLIENT_BIN + " ").length));
const known = new Set(helpLines.flatMap(phrases));
const knownFirst = new Set([...known].map((phrase) => phrase.split(" ")[0]));
const withSubs = new Set([...known].filter((phrase) => phrase.includes(" ")).map((phrase) => phrase.split(" ")[0]));
/** Whether a command line of a page is a command of the plugin; says why not. */
function problem(line) {
  const words = phrases(line);
  if (words.length === 0) return "no command word";
  for (const phrase of words) {
    const [first, second] = phrase.split(" ");
    if (!knownFirst.has(first)) return "unknown command " + first;
    // A second word counts only for commands that have sub-commands; elsewhere it is a value.
    if (second && withSubs.has(first) && !known.has(phrase)) return "unknown sub-command " + phrase;
  }
  return "";
}
/** The options each command's help entry names: an entry is its command line and the indented lines under it. */
const helpOptions = new Map();
let entry = [];
for (const line of CLIENT_HELP.split("\n")) {
  if (line.startsWith("  " + CLIENT_BIN + " ")) entry = phrases(line.slice(("  " + CLIENT_BIN + " ").length));
  else if (!line.startsWith("      ")) entry = [];
  for (const phrase of entry) helpOptions.set(phrase, new Set([...(helpOptions.get(phrase) ?? []), ...(line.match(/--[a-z][a-z-]*/g) ?? [])]));
}
/** The options of a command line that its help entry does not name. */
function unknownOptions(line) {
  const used = line.replace(/"[^"]*"|'[^']*'/g, " ").replace(/\s#.*$/, "").match(/--[a-z][a-z-]*/g) ?? [];
  const words = phrases(line);
  const allowed = new Set(["--json", ...words.flatMap((phrase) => [...(helpOptions.get(phrase) ?? helpOptions.get(phrase.split(" ")[0]) ?? [])])]);
  return used.filter((option) => !allowed.has(option));
}
const commandLines = (text) => text.split("\n").map((line) => line.trim().replace(/^\$ /, ""))
  .filter((line) => line.startsWith(CLIENT_BIN + " ")).map((line) => line.slice(CLIENT_BIN.length + 1));
/** The text inside fenced code blocks of Markdown. */
const codeBlocks = (markdown) => [...markdown.matchAll(/^\x60\x60\x60[^\n]*\n([\s\S]*?)^\x60\x60\x60/gm)].map((match) => match[1]).join("\n");

test("the teams on the Teams page are the preset teams, both ways", () => {
  assert.deepEqual(sorted(TEAMS.map((team) => team.id)), sorted(PRESET_TEAM_IDS));
});

test("every command shown on the pages is in the plugin's help", () => {
  assert.ok(known.size > 20, "the help was read");
  for (const { usage } of COMMANDS) assert.equal(problem(usage), "", "COMMANDS " + usage);
  const shown = INSTALL_COMMANDS.flatMap((block) => commandLines(block));
  assert.ok(shown.length >= 4, "the install commands were read");
  for (const line of shown) assert.equal(problem(line), "", "INSTALL_COMMANDS " + line);
});

test("the install command is the one README \"Install\" shows", async () => {
  const readme = await readFile(new URL("README.md", root), "utf8");
  const section = /^### Install\n([\s\S]*?)(?=^#{2,3} )/m.exec(readme)?.[1] ?? "";
  const released = section.split("\n").find((line) => line.startsWith("orca plugin install "));
  assert.ok(released, "README Install shows a command");
  assert.equal(INSTALL_COMMANDS[0], released.trim());
  assert.ok((await readFile(new URL("src/content/docs/getting-started.md", site), "utf8")).includes("\n" + released.trim() + "\n"), "getting-started");
});

test("each route is the matching included workstream", () => {
  for (const route of ROUTES) {
    const preset = FLOW_PRESETS.find((entry) => entry.id === route.id);
    assert.ok(preset, route.id + " has a preset");
    const blocks = preset.flow.blocks;
    const teams = [...route.steps.flatMap((step) => (step.team ? [step.team] : [])), ...(route.otherTeams ?? [])];
    assert.deepEqual(sorted(teams), sorted(blocks.filter((block) => block.kind === "team").map((block) => block.team)), route.id + " teams");
    assert.deepEqual(sorted(route.steps.filter((step) => step.gate).map((step) => step.name)),
      sorted(blocks.filter((block) => block.kind === "gate").map((block) => block.title)), route.id + " gates");
    assert.deepEqual(sorted(route.steps.filter((step) => step.note === "your command").map((step) => step.name)),
      sorted(blocks.filter((block) => block.kind === "command").map((block) => block.title)), route.id + " commands");
  }
});

test("the settings sample is the factory.json of this repository", async () => {
  const real = JSON.parse(await readFile(at(root, ".conductor/factory.json"), "utf8"));
  assert.deepEqual(JSON.parse(SETTINGS_SAMPLE), real);
});

test("the minimum Orca version on the pages is the one in orca-plugin.json", async () => {
  const wanted = JSON.parse(await readFile(at(root, "orca-plugin.json"), "utf8")).engines.orca;
  const version = wanted.replace(/^>=/, "");
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const found = [];
  for (const folder of ["src/pages", "src/content/pages", "src/content/docs", "src/components", "src/data"]) {
    for (const name of await readdir(at(site, folder))) {
      if (!/\.(astro|md|ts)$/.test(name)) continue;
      const text = await readFile(at(site, folder + "/" + name), "utf8");
      for (const match of text.matchAll(/Orca (\d+\.\d+\.\d+)/g)) found.push({ name: folder + "/" + name, version: match[1] });
    }
  }
  assert.ok(found.length >= 2, "the version is shown");
  for (const entry of found) assert.equal(entry.version, version, entry.name);
});

const docs = async (name) => readFile(at(site, "src/content/docs/" + name + ".md"), "utf8");

test("every command in a code block of a docs page is in the plugin's help", async () => {
  const names = (await readdir(at(site, "src/content/docs"))).filter((name) => name.endsWith(".md"));
  assert.ok(names.length >= 10, "the docs pages were read");
  let count = 0;
  for (const name of names) {
    for (const line of commandLines(codeBlocks(await docs(name.replace(/\.md$/, ""))))) {
      count += 1;
      assert.equal(problem(line), "", name + ": " + line);
    }
  }
  assert.ok(count > 20, "commands were found in the docs");
});

test("the docs page commands shows every command of the plugin's help", async () => {
  const shown = new Set(commandLines(codeBlocks(await docs("commands"))).flatMap(phrases));
  const missing = [...known].filter((phrase) => !shown.has(phrase));
  assert.deepEqual(missing, []);
});

test("the docs page settings names every top-level key of the factory settings", async () => {
  const text = await docs("settings");
  const keys = Object.keys(FactorySettingsSchema.shape);
  assert.ok(keys.includes("gates") && keys.includes("quietHours"), "the schema was read");
  // A key is on the page when it is a code word (alone or before a dot), a JSON key or a word of a heading.
  const headings = text.split("\n").filter((line) => /^#{2,4} /.test(line)).join("\n");
  const named = (key) => text.includes("\x60" + key + "\x60") || text.includes("\x60" + key + ".") || text.includes('"' + key + '"')
    || new RegExp("(^|[^A-Za-z0-9_])" + key + "([^A-Za-z0-9_]|$)").test(headings);
  const missing = keys.filter((key) => !named(key));
  assert.deepEqual(missing, []);
});

/** Every docs page, and the commands of the Install page, as [name, Markdown]. */
async function written() {
  const names = (await readdir(at(site, "src/content/docs"))).filter((name) => name.endsWith(".md"));
  const pages = await Promise.all(names.map(async (name) => [name, await docs(name.replace(/\.md$/, ""))]));
  return [...pages, ["INSTALL_COMMANDS", "```sh\n" + INSTALL_COMMANDS.join("\n") + "\n```\n"]];
}

test("every option of a command line is in that command's help", async () => {
  assert.ok(helpOptions.get("start").has("--preset"), "the options were read");
  let count = 0;
  for (const [name, text] of await written()) {
    for (const line of commandLines(codeBlocks(text))) {
      count += line.includes(" --") ? 1 : 0;
      assert.deepEqual(unknownOptions(line), [], name + ": " + line);
    }
  }
  assert.ok(count > 10, "options were found in the docs");
});

test("every agent-team command named on a page exists", async () => {
  const tools = new Set([...Object.values(LEAD_TOOLS), ...Object.values(MEMBER_TOOLS), TEAM_BIN + " help"]);
  let count = 0;
  for (const [name, text] of await written()) {
    // In code blocks and in inline code.
    const code = [codeBlocks(text), ...[...text.matchAll(/`([^`\n]+)`/g)].map((match) => match[1])].join("\n");
    for (const [, word] of code.matchAll(new RegExp("^[ \\t]*(?:\\$ )?" + TEAM_BIN + " +([a-z][a-z-]*)", "gm"))) {
      count += 1;
      assert.ok(tools.has(TEAM_BIN + " " + word), name + ": " + TEAM_BIN + " " + word);
    }
  }
  assert.ok(count > 0, "agent-team commands were found");
});

test("every --preset names an included preset by title or id", async () => {
  const known = new Set(PRESET_TEAMS.flatMap(({ id, team }) => [id, team.name]));
  let count = 0;
  for (const [name, text] of await written()) {
    // A placeholder such as <name|id> is not a name.
    for (const match of text.matchAll(/--preset[ =]+(?:(["'])((?:(?!\1)[^<>\n])+)\1|([A-Za-z0-9][\w-]*))/g)) {
      const value = match[2] ?? match[3];
      // Prose such as "--preset and --team" names no preset.
      if (!match[2] && !codeBlocks(text).includes(match[0])) continue;
      count += 1;
      assert.ok(known.has(value), name + ": --preset " + value);
    }
  }
  assert.ok(count > 0, "presets were found");
});

/** What a file sample must pass, by the tag in the comment above it; each returns what is wrong. */
const SAMPLES = {
  team: (body) => { const result = parseTeam(body); return result.ok ? [] : result.errors; },
  flow: (body) => { const result = parseFlow(body); return result.ok ? [] : [result.message]; },
  factory: (body) => {
    try {
      const result = FactorySettingsSchema.safeParse(JSON.parse(body));
      return result.success ? [] : result.error.issues;
    } catch (error) { return [error.message]; }
  },
  plan: (body) => {
    const plan = parsePlan(body);
    return validatePlan(plan, plan.sections.has("Phases") ? { phase: 1 } : {}).errors;
  },
};

test("every tagged file sample of a docs page is accepted by the product", async () => {
  for (const [name, text] of await written()) {
    for (const match of text.matchAll(/<!-- check: (.*?) -->/g)) {
      const tag = match[1];
      assert.ok(Object.hasOwn(SAMPLES, tag), name + ": unknown sample tag " + tag);
      const block = /^\s*\n(`{3,})[^\n]*\n([\s\S]*?)\n\1[ \t]*$/m.exec(text.slice(match.index + match[0].length));
      assert.ok(block && block.index === 0, name + ": no code block right after the " + tag + " tag");
      assert.deepEqual(SAMPLES[tag](block[2]), [], name + ": the " + tag + " sample");
    }
  }
});
