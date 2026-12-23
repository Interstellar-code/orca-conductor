// Run after `npm run demo:build`: node --test tests/demo-data.check.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const read = (name) => readFile(new URL(`../dist/demo-app/${name}`, import.meta.url), "utf8");

test("fixtures.js defines every harness global that the sample Orca uses", async () => {
  const used = new Set([...(await read("fake-orca.js")).matchAll(/(\w+Harness)\./g)].map((match) => match[1]));
  assert.ok(used.size > 0, "no harness global found in fake-orca.js");
  const fixtures = await read("fixtures.js");
  for (const name of used) assert.match(fixtures, new RegExp(`^var ${name}\\b`, "m"), `fixtures.js does not define ${name}`);
});
