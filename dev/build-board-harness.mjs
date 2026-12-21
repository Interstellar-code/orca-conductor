// Bundle a board frame and its dev-only Orca bridge without building the plugin.
import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = (path) => new URL(path, import.meta.url);
const options = { bundle: true, write: false, outdir: "board-harness-build", platform: "browser", format: "iife", target: "es2022", jsx: "automatic", minify: true };
const notifyRegistryFixture = {
  name: "fixture-notify-registry",
  setup(builder) {
    builder.onLoad({ filter: /board\/jev\/model\.ts$/ }, async ({ path }) => ({
      loader: "ts", resolveDir: dirname(path),
      contents: (await readFile(path, "utf8")).replace("BOARD_SETUP_AUTHORIZED = false",
        `BOARD_SETUP_AUTHORIZED = /^(jev-|approvals-jev-history-off|inbox-dupe|activity-jev-(?!no-principal))/.test(new URLSearchParams(location.search).get("scenario") ?? "")`),
    }));
    builder.onLoad({ filter: /board\/settings\/sections\/index\.ts$/ }, async ({ path }) => ({
      loader: "ts",
      resolveDir: dirname(path),
      contents: `${await readFile(path, "utf8")}
        const fixture = new URLSearchParams(location.search).get("scenario");
        const omitted = fixture === "block-gate-notify-hidden" ? "notifications"
          : ["picker-links-hidden", "runcmd-manage-hidden"].includes(fixture) ? "commands"
          : fixture === "notifications-no-quiet-section" ? "automations" : null;
        const index = SETTINGS_SECTIONS.findIndex(section => section.id === omitted);
        if (index >= 0) SETTINGS_SECTIONS.splice(index, 1);
      `,
    }));
  },
};
const projection = await build({ entryPoints: [fileURLToPath(here("jev-advice-fixture.ts"))], bundle: true, platform: "node", write: false });
const advice = JSON.parse(execFileSync(process.execPath, ["-"], { input: projection.outputFiles[0].text, encoding: "utf8" }));
const [entry, fake, styles, boardStyles, overviewStyles, runsStyles, workstreamsStyles, xyflowStyles, reportStyles, teamStyles] = await Promise.all([
  build({ ...options, plugins: [notifyRegistryFixture], entryPoints: [fileURLToPath(here(process.argv[3] === "production" ? "../src/ui/factory-board.tsx" : "board-harness.tsx"))] }),
  build({ ...options, define: { "window.__waitingAdvice": JSON.stringify(advice) }, entryPoints: [fileURLToPath(here("fake-board-orca.js"))] }),
  readFile(here("../src/ui/styles.css"), "utf8"),
  readFile(here("../src/ui/board/board.css"), "utf8"),
  readFile(here("../src/ui/board/overview/overview.css"), "utf8"),
  readFile(here("../src/ui/board/runs/runs.css"), "utf8"),
  readFile(here("../src/ui/board/workstreams/workstreams.css"), "utf8"),
  readFile(here("../src/ui/board/workstreams/xyflow-layer.css"), "utf8"),
  readFile(here("../src/ui/run/run.css"), "utf8"),
  readFile(here("../src/ui/team/team.css"), "utf8"),
]);
const script = (text) => `<script>${text.replace(/<\/script/gi, "<\\/script")}</script>`;
const output = process.argv[2] ?? fileURLToPath(here("board-harness.html"));
await writeFile(output, `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Factory board fixtures</title><style>${styles}\n${boardStyles}\n${overviewStyles}\n${runsStyles}\n${xyflowStyles}\n${workstreamsStyles}\n${reportStyles}\n${teamStyles}\n${entry.outputFiles.find((file) => file.path.endsWith(".css"))?.text ?? ""}</style></head>
<body><div id="root"></div>${script(fake.outputFiles[0].text)}${script(entry.outputFiles.find((file) => file.path.endsWith(".js")).text)}</body></html>\n`);
console.log(`harness ready: ${output}`);
