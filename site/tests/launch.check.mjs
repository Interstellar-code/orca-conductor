// Checks scripts/launch-check.mjs against temporary lists, passed as --file PATH.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const site = new URL("../", import.meta.url);
const script = fileURLToPath(new URL("scripts/launch-check.mjs", site));
const real = JSON.parse(await readFile(new URL("src/data/launch.json", site), "utf8"));
const folder = await mkdtemp(join(tmpdir(), "launch-check-"));
after(() => rm(folder, { recursive: true, force: true }));

async function run(list) {
  const args = [script];
  if (list) {
    const path = join(folder, Math.random().toString(36).slice(2) + ".json");
    await writeFile(path, JSON.stringify(list));
    args.push("--file", path);
  }
  const result = spawnSync(process.execPath, args, { encoding: "utf8" });
  return { code: result.status, out: result.stdout + result.stderr };
}
const withStatus = (status) => ({ items: real.items.map((item) => ({ ...item, status })) });

test("the real list exits 1 and names every stand-in with its replacement", async () => {
  const { code, out } = await run();
  assert.equal(code, 1);
  const standIns = real.items.filter((item) => item.status === "stand-in");
  assert.ok(standIns.length >= 7, "the list holds the stand-ins");
  for (const item of standIns) {
    assert.ok(out.includes(item.id), item.id);
    assert.ok(out.includes(item.replaceWith), item.replaceWith);
  }
  assert.doesNotMatch(out, /not in the list/, "every picture of the site is on the list");
});

test("the real list holds the demo page's picture, replaced by v1-sidebar-approvals.png", () => {
  const item = real.items.find((entry) => entry.file === "src/assets/demo/sidebar-approvals.png");
  assert.ok(item);
  assert.equal(item.replaceWith, "v1-sidebar-approvals.png");
});

test("a list with one stand-in exits 1 and names it", async () => {
  const list = withStatus("final");
  list.items[1].status = "stand-in";
  const { code, out } = await run(list);
  assert.equal(code, 1);
  assert.ok(out.includes(list.items[1].id) && out.includes(list.items[1].replaceWith));
  assert.ok(!out.includes(list.items[0].id));
});

test("a picture of a page that is missing from the list exits 1 and names the picture", async () => {
  const list = withStatus("final");
  const left = list.items.find((item) => item.kind === "picture");
  list.items = list.items.filter((item) => item !== left);
  const { code, out } = await run(list);
  assert.equal(code, 1);
  assert.ok(out.includes(left.file), out);
});

test("a list where everything is final exits 0", async () => {
  const { code, out } = await run(withStatus("final"));
  assert.equal(code, 0, out);
});

test("a list that cannot be read exits 1", async () => {
  const result = spawnSync(process.execPath, [script, "--file", join(folder, "missing.json")], { encoding: "utf8" });
  assert.equal(result.status, 1);
});
