// Run after `npm run build`. Use the distributed editor frame with a stand-in for Orca.
import { readFileSync, writeFileSync } from "node:fs";

const frame = readFileSync(new URL("../dist/team-editor.html", import.meta.url), "utf8");
const bootstrap = '<script src="fake-team-orca.js"></script>';
writeFileSync(new URL("team-harness.html", import.meta.url), frame.replace("</head>", `${bootstrap}</head>`));
console.log("harness ready: dev/team-harness.html");
