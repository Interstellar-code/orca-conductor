// Bundles the worker, the agents' command, and the panel and editor frames into dist/.
import { build, context } from "esbuild";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Every stylesheet under src/ui, base first. */
function allCss() {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (name.endsWith(".css") && path !== join("src/ui", "styles.css")) files.push(path);
    }
  };
  walk("src/ui");
  return ["src/ui/styles.css", ...files].map((file) => readFileSync(file, "utf8")).join("\n");
}

const args = process.argv.slice(2);
const watch = args.includes("--watch");
const outOption = args.indexOf("--out");
const out = outOption === -1 ? "dist" : args[outOption + 1];
if (!out || (outOption !== -1 && out.startsWith("--"))) throw new Error("--out needs a directory");
const frameDir = outOption === -1 ? "build/frames" : join(out, ".frames");
mkdirSync(out, { recursive: true });
// The frame scripts are inlined; Orca loads only the HTML.
mkdirSync(frameDir, { recursive: true });

// UTF-8 output: esbuild otherwise writes every non-ASCII character (symbols in prompts and UI text, and CJK or other
// non-ASCII text that user content such as names can hold) as \uXXXX, long runs of which read like an encoded payload
// to a reviewer or a scanner. Node reads module source as UTF-8, and the frames are inlined into HTML that declares
// UTF-8, so the strings are the same at runtime.
const common = { bundle: true, logLevel: "info", sourcemap: false, legalComments: "none", charset: "utf8" };
const targets = [
  { ...common, entryPoints: ["src/worker/main.ts"], outfile: join(out, "worker.mjs"), platform: "node", format: "esm", target: "node20", banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } },
  { ...common, entryPoints: ["src/cli/agent-team.ts"], outfile: join(out, "agent-team.cjs"), platform: "node", format: "cjs", target: "node18" },
  { ...common, entryPoints: ["src/cli/orca-conductor.ts"], outfile: join(out, "orca-conductor.cjs"), platform: "node", format: "cjs", target: "node18" },
];
const frames = [
  { name: "panel", entry: "src/ui/panel.tsx", title: "Conductor" },
  { name: "team-editor", entry: "src/ui/team-editor.tsx", title: "Team" },
  { name: "run-report", entry: "src/ui/run-report.tsx", title: "Run report" },
  { name: "factory-board", entry: "src/ui/factory-board.tsx", title: "Conductor Board" },
];
for (const frame of frames) {
  targets.push({ ...common, entryPoints: [frame.entry], outfile: join(frameDir, `${frame.name}.js`), platform: "browser", format: "iife", target: "es2022", jsx: "automatic", minify: !watch, define: { "process.env.NODE_ENV": watch ? '"development"' : '"production"' } });
}

/** Each frame as one HTML file with its script inlined, so it also runs in a browser client's sandboxed frame. */
function writeFrames() {
  const css = allCss();
  for (const frame of frames) {
    const js = readFileSync(join(frameDir, `${frame.name}.js`), "utf8").replace(/<\/script/gi, "<\\/script");
    writeFileSync(join(out, `${frame.name}.html`), `<!doctype html>\n<html><head><meta charset="utf-8"><title>${frame.title}</title><style>${css}</style></head><body><div id="root"></div><script>${js}</script></body></html>\n`);
  }
}

if (watch) {
  const contexts = await Promise.all(targets.map((options) => context({ ...options, plugins: [{ name: "frames", setup(b) { b.onEnd(() => { try { writeFrames(); } catch {} }); } }] })));
  await Promise.all(contexts.map((ctx) => ctx.watch()));
} else {
  await Promise.all(targets.map((options) => build(options)));
  writeFrames();
}
