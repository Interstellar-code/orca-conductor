import { build } from "esbuild";
import { expect, it } from "vitest";
import { boardMethods } from "../src/worker/board-methods";

// In the Board's bundle through shared sidebar components, but the Board never shows the control that sends them.
const sidebarOnly = ["openBoard", "openWorktree"];

it("lets the Factory Board make every request its built page sends through the call helpers", async () => {
  const { outputFiles } = await build({ entryPoints: ["src/ui/factory-board.tsx"], bundle: true, write: false,
    platform: "browser", format: "iife", target: "es2022", jsx: "automatic", loader: { ".css": "empty" }, logLevel: "silent" });
  const requests = new Set([...outputFiles[0]!.text.matchAll(/(?<![.\w$])(?:call|request)\d*\("(\w+)"/g)].map((match) => match[1]!));
  // Guards the scan itself: a renamed helper must not turn this into an empty comparison.
  expect(requests.size).toBeGreaterThan(50);
  // `call` is the shared helper; the Archive has its own `request` for exports.
  expect([...requests]).toEqual(expect.arrayContaining(["boardInboxItems", "archiveExport"]));
  expect([...requests].filter((name) => !boardMethods.has(name)).sort()).toEqual(sidebarOnly);
});
