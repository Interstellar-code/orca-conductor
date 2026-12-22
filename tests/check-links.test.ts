import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";

const script = resolve("scripts/check-links.mjs");
let root: string;
const put = (path: string, body: string) => writeFileSync(join(root, path), body);
const run = () => spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "check-links-test-"));
  mkdirSync(join(root, "docs/releases"), { recursive: true });
  put("README.md", "# Repo guide");
  put("AGENTS.md", "");
  put("CHANGELOG.md", "");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("resolves repo paths, local and duplicate heading anchors, and images while skipping code and web links", () => {
  put("README.md", [
    "# Repo guide", "[On this page](#repo-guide)", "[Duplicate](AGENTS.md#café-notes-1)",
    "[Setext](AGENTS.md#setext)", "![Image](<a b.png>)", "[Offline](https://example.invalid/a)",
    "~~~~md", "[Ignore](missing.md)", "~~~", "[Still fenced](absent.md)", "~~~~", "`[Ignore](inline.md)`",
  ].join("\n"));
  put("AGENTS.md", "# **Café notes!**\n# Café notes! ###\n\nSetext\n------\n");
  put("a b.png", "image fixture");
  put("docs/releases/1.md", "[Guide](../../README.md#repo-guide)");
  const result = run();
  expect(result.status, result.stdout + result.stderr).toBe(0);
});

test("reports each missing path, image and heading with its source line", () => {
  put("docs/releases/1.md", "# Release notes\n[No heading](../../README.md#unknown)\n![No image](absent.png) [No file](removed.md)");
  const result = run();
  expect(result.status).toBe(1);
  expect(result.stdout.trim().split("\n")).toEqual([
    "docs/releases/1.md:2 ../../README.md#unknown",
    "docs/releases/1.md:3 absent.png",
    "docs/releases/1.md:3 removed.md",
  ]);
});
