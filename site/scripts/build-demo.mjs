// Builds the two demo screens into public/demo-app/ from the plugin's own pages and sample data.
// Reads src/, dev/, dist/panel.html and tests/fixtures/; writes only inside site/.
import { execFileSync } from "node:child_process";
import { appendFile, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const site = fileURLToPath(new URL("..", import.meta.url));
const repo = fileURLToPath(new URL("../..", import.meta.url));
const out = `${site}public/demo-app/`;
const work = `${site}.demo-build/`;

const missing = ["esbuild", "react", "react-dom", "zod", "@xyflow/react"].filter((name) => !existsSync(`${repo}node_modules/${name}`));
if (missing.length) throw new Error(`The demo needs the plugin's packages (missing: ${missing.join(", ")}). Run npm ci in the repository root first.`);

const node = (...args) => execFileSync(process.execPath, args, { cwd: repo, stdio: "inherit" });

/** Puts `text` in place of the only `mark` in a page. */
function place(page, mark, text, what) {
  if (page.split(mark).length !== 2) throw new Error(`Cannot build the demo: ${what} was not found exactly once.`);
  return page.replace(mark, () => text);
}
const inline = (code) => `<script>${code.replace(/<\/script/gi, "<\\/script")}</script>`;

async function guard(screen) {
  const edit = screen === "board";
  const { outputFiles } = await build({
    stdin: {
      contents: `import { install } from "./site/src/demo/guard.mjs";
        ${edit ? `import { fakeWorkstreamEdit } from "./dev/fake-workstream-edit.js";
        import { editDigest } from "./dev/board-workstream-edit-fixtures";` : ""}
        install("${screen}"${edit ? ", { fakeWorkstreamEdit, editDigest }" : ""});`,
      resolveDir: repo,
    },
    bundle: true, write: false, minify: true, platform: "browser", format: "iife", target: "es2022", logLevel: "warning",
  });
  return `<script data-demo="guard">${outputFiles[0].text.replace(/<\/script/gi, "<\\/script")}</script>`;
}

await Promise.all([out, work].map(async (folder) => {
  await rm(folder, { recursive: true, force: true });
  await mkdir(folder, { recursive: true });
}));

const fixtures = `${work}make-fixtures.mjs`;
await build({ entryPoints: [`${repo}dev/make-fixtures.ts`], outfile: fixtures, bundle: true, platform: "node", format: "esm", logLevel: "warning" });
node(fixtures);
await copyFile(`${work}fixtures.js`, `${out}fixtures.js`);
await copyFile(`${repo}dev/fake-orca.js`, `${out}fake-orca.js`);
// fake-orca.js also reads these sample-data globals. Same bundles as dev/build-harness.mjs.
for (const [entry, globalName] of [["fake-board-evidence.js", "evidenceHarness"], ["fake-board-jev.js", "jevHarness"]]) {
  const { outputFiles } = await build({ entryPoints: [`${repo}dev/${entry}`], bundle: true, write: false, format: "iife", globalName, target: "es2022", logLevel: "warning" });
  await appendFile(`${out}fixtures.js`, `\n${outputFiles[0].text}`);
}

// The sample data is dated; the pages' clock starts there so "ago" texts stay sensible. Same as dev/demo.mjs.
const clock = inline(`{const R=Date,d=R.parse("2026-12-08T17:00:00Z")-R.now();window.Date=class extends R{constructor(...a){a.length?super(...a):super(R.now()+d)}static now(){return R.now()+d}}}`);
const head = `<head><meta charset="utf-8"><meta name="robots" content="noindex">${clock}`;

const panel = place(await readFile(`${repo}dist/panel.html`, "utf8"), "<head>",
  `${head}<script src="fixtures.js"></script><script src="fake-orca.js" data-run="outcome-active"></script>${await guard("sidebar")}`,
  "the head tag of dist/panel.html");
await writeFile(`${out}panel.html`, panel);

node("dev/build-board-harness.mjs", `${out}board.html`, "production");
// The fake Orca and the board's own code are two scripts side by side; every other closing tag in them is escaped.
const between = "</script><script>";
const board = place(
  place(await readFile(`${out}board.html`, "utf8"), between, `</script>${await guard("board")}<script>`, "the place for the guard in the board page"),
  "<head>", head, "the head tag of the board page");
await writeFile(`${out}board.html`, board);

for (const name of ["panel.html", "board.html", "fixtures.js", "fake-orca.js"]) {
  const path = /\/(?:Users|home)\//.exec(await readFile(out + name, "utf8"));
  if (path) throw new Error(`${name} contains a home-directory path (${path[0]}) and must not be published.`);
}
console.log("demo ready: public/demo-app/");
