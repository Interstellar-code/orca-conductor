import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
// @ts-expect-error The standalone Node script has no TypeScript declaration.
import { compare } from "../scripts/check-dist.mjs";

let root: string;
let built: string;
let tracked: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "dist-compare-test-"));
  built = join(root, "built");
  tracked = join(root, "dist");
  for (const dir of [built, tracked]) mkdirSync(join(dir, "nested"), { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("same nested bytes match and root frame scratch files are ignored", () => {
  for (const dir of [built, tracked]) writeFileSync(join(dir, "nested", "bundle"), Buffer.from([255]));
  mkdirSync(join(built, ".frames"));
  writeFileSync(join(built, ".frames", "frame.js"), "not installed");
  expect(compare(built, tracked)).toEqual([]);
});

test("reports changed bytes, missing files and extra files separately", () => {
  writeFileSync(join(built, "bundle"), Buffer.from([255]));
  writeFileSync(join(tracked, "bundle"), Buffer.from([254]));
  writeFileSync(join(built, "nested", "needed"), "needed");
  writeFileSync(join(tracked, "extra"), "extra");
  expect(compare(built, tracked)).toEqual(["changed: bundle", "extra: extra", "missing: nested/needed"]);
});
