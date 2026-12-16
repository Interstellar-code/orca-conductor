import { execFileSync } from "node:child_process";
import { lstatSync } from "node:fs";
import { expect, it } from "vitest";

/** Orca refuses to install or update a plugin whose repository files add up to more than this. */
const ORCA_LIMIT = 52_428_800;
/** Fails this much earlier, so there is room left to fix it before a release. */
const HEADROOM = 1_000_000;

it("stays small enough for Orca to install", () => {
  const files = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).split("\0").filter(Boolean);
  const size = files.reduce((total, file) => total + (lstatSync(file, { throwIfNoEntry: false })?.size ?? 0), 0);
  expect(files.length).toBeGreaterThan(0);
  expect(size, "Compress the tracked PNGs losslessly (oxipng -o 3) or remove unused references.").toBeLessThan(ORCA_LIMIT - HEADROOM);
});
