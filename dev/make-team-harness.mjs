// Run after `npm run build`. Use the distributed editor frame with a stand-in for Orca.
import { readFileSync, writeFileSync } from "node:fs";
import { build } from "esbuild";

const frame = readFileSync(new URL("../dist/team-editor.html", import.meta.url), "utf8");
const { outputFiles } = await build({ entryPoints: ["dev/fake-team-orca.js"], bundle: true, write: false });
const bootstrap = `<script>${outputFiles[0].text}</script>`;
writeFileSync(new URL("team-harness.html", import.meta.url), frame.replace("</head>", () => `${bootstrap}</head>`));
console.log("harness ready: dev/team-harness.html");
