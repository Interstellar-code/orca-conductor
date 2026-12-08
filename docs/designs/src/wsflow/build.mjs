// Builds docs/designs/project/WorkstreamFlow.js from app.tsx and app.css.
// Run once: npm ci (in this folder). Then: node build.mjs
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
const here = new URL(".", import.meta.url).pathname;
execFileSync("npx", ["esbuild", "app.tsx", "--bundle", "--minify", "--format=iife", "--jsx=automatic", "--define:process.env.NODE_ENV=\"production\"", "--outfile=out/app.js", "--loader:.css=empty", "--log-level=warning"], { cwd: here, stdio: "inherit" });
const app = readFileSync(here + "app.css", "utf8").replace(/^\s*\*\{box-sizing:border-box\}html,body,#root\{[^\n]*/, ".wf-host,.wf-host *{box-sizing:border-box}.wf-host{margin:0;height:100%;width:100%;overflow:hidden;background:#0f1115;color:#e6e6e6;font:13px/1.4 -apple-system,BlinkMacSystemFont,\"Segoe UI\",Inter,sans-serif}");
const css = readFileSync(here + "xyflow-layer.css", "utf8") + app;
const js = readFileSync(here + "out/app.js", "utf8");
const out = "/* Workstreams flow canvas: React Flow (@xyflow/react) prototype for the Factory board. */\n(function(){var s=document.createElement(\"style\");s.setAttribute(\"data-wf-css\",\"\");s.textContent=" + JSON.stringify(css) + ";document.head.appendChild(s);})();\n" + js;
writeFileSync(here + "../../project/WorkstreamFlow.js", out);
writeFileSync(here + "test/WorkstreamFlow.js", out);
console.log("WorkstreamFlow.js", out.length, "bytes");
