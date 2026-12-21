import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { UITEST_DEFAULTS } from "../src/shared/uitest";
import { createEvidenceStore, type EvidenceAttempt, type EvidenceStore } from "../src/worker/evidence";
import * as atomic from "../src/worker/atomic-write";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const webm = Buffer.from("1a45dfa39f4282847765626d", "hex");
const role = { ui: { on: true, testers: ["orca-browser"] } };
const runId = "R1234ABCD";
let root: string, dir: string, tree: string, file: string;
let store: EvidenceStore;
let attempt: EvidenceAttempt;
const input = (label = "Start", path = file) => ({ action: "add" as const, file: path, attempt: "binding", label });

beforeEach(async () => {
  root = await fs.mkdtemp(join(tmpdir(), "conductor-evidence-"));
  tree = join(root, "tree");
  dir = join(root, "evidence", runId);
  vi.stubEnv("TMPDIR", join(root, "tmp"));
  await fs.mkdir(tmpdir());
  await fs.mkdir(tree);
  file = join(tree, "shot.png");
  await fs.writeFile(file, png);
  attempt = { projectId: "project", runId, taskId: "T4", check: 1, role: "qa", worktree: tree, settings: structuredClone(UITEST_DEFAULTS) };
  store = createEvidenceStore({ root, clock: () => new Date(0), log: vi.fn() });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

test("deduplicates concurrent retries by attempt and preserves private bytes and a JPEG thumbnail", async () => {
  const [first, retry] = await Promise.all([store.add(attempt, input()), store.add(attempt, input())]);
  expect(first).toMatchObject({ id: "E1", name: "E1.png", bytes: png.length, sha256: createHash("sha256").update(png).digest("hex") });
  expect(retry).toEqual(first);
  expect(await store.read(runId, "E1")).toEqual(png);
  expect((await store.read(runId, "E1", true)).subarray(0, 3).toString("hex")).toBe("ffd8ff");
  for (const name of ["E1.png", "E1.thumb.jpg", "index.json"]) expect((await fs.stat(join(dir, name))).mode & 0o777).toBe(0o600);
  expect(await fs.readdir(tree)).toEqual(["shot.png"]);
  expect(await fs.readFile(file)).toEqual(png);
  expect(await store.add(attempt, input("Other"))).toMatchObject({ id: "E2" });
  expect(await store.add({ ...attempt, taskId: "T5" }, input())).toMatchObject({ id: "E3" });
  expect(await store.add({ ...attempt, check: 2 }, input())).toMatchObject({ id: "E4" });
  expect(await store.index(runId)).toMatchObject({ runId, projectId: "project", version: 1 });
  expect((await store.list(runId)).map(row => [row.taskId, row.check, row.role])).toEqual([["T4", 1, "qa"], ["T4", 1, "qa"], ["T5", 1, "qa"], ["T4", 2, "qa"]]);
});

test("falls back to bounded originals when sips cannot decode the image without leaking staging paths", async () => {
  const log = vi.fn();
  store = createEvidenceStore({ root, clock: () => new Date(0), log });
  const header = png.subarray(0, 8);
  await fs.writeFile(file, header);
  const small = await store.add(attempt, input());
  expect(await store.read(runId, small.id, true)).toEqual(header);
  const large = Buffer.concat([header, Buffer.alloc(512 * 1024)]);
  await fs.writeFile(file, large);
  const big = await store.add(attempt, input("large"));
  await expect(store.read(runId, big.id, true)).rejects.toThrow("too-large");
  expect((await store.read(runId, big.id)).equals(large)).toBe(true);
  expect(log).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(log.mock.calls)).not.toContain(root);
  expect((await fs.readdir(root)).some(name => name.startsWith("evidence-stage-"))).toBe(false);
});

test("stages the exact bytes hashed, not a later pathname replacement", async () => {
  const publish = await store.stage(input(), tree);
  await fs.rename(file, `${file}.old`);
  await fs.writeFile(file, "secret");
  expect(await fs.readdir(root)).not.toContain("evidence");
  expect(await publish(attempt)).toMatchObject({ sha256: createHash("sha256").update(png).digest("hex") });
  expect(await store.read(runId, "E1")).toEqual(png);
});

test("refuses outside, sibling-prefix, directory, final and escaping parent symlinks, text and oversize sources", async () => {
  const outside = join(root, "outside.png");
  const sibling = `${tree}-other`;
  await fs.mkdir(sibling);
  await fs.writeFile(outside, png);
  await fs.writeFile(join(sibling, "shot.png"), png);
  await fs.symlink(root, join(tree, "parent"));
  await fs.symlink(file, join(tree, "alias.png"));
  for (const path of [outside, join(sibling, "shot.png"), join(tree, "parent", "outside.png")]) {
    await expect(store.add(attempt, input("x", path))).rejects.toThrow(/outside/);
  }
  await expect(store.add(attempt, input("x", tree))).rejects.toThrow(/regular/);
  await expect(store.add(attempt, input("x", join(tree, "alias.png")))).rejects.toThrow(/symbolic/);
  await fs.writeFile(file, "text");
  await expect(store.add(attempt, input())).rejects.toThrow(/Text/);
  await fs.writeFile(file, png);
  await fs.truncate(file, 10 * 1024 * 1024 + 1);
  await expect(store.add(attempt, input())).rejects.toThrow(/10 MB/);
  expect(await store.list(runId)).toEqual([]);
});

test("projects only this attempt, hides paths and honors capture and approval switches", async () => {
  const video = join(tmpdir(), "clip.webm");
  await fs.writeFile(video, webm);
  const clip = { ...input("Bug", video), failed: true, seconds: 10.766 };
  await expect(store.add(attempt, clip)).rejects.toThrow(/disabled/);
  attempt.settings = { ...attempt.settings, evidence: { ...attempt.settings.evidence, recording: true } };
  await expect(store.add(attempt, input("Bug", video))).rejects.toThrow(/require --seconds/);
  await expect(store.add(attempt, { ...input(), seconds: 1 })).rejects.toThrow(/only for recordings/);
  await store.add(attempt, { ...input(), step: 2, failed: true });
  await store.add(attempt, clip);
  await store.add({ ...attempt, check: 2 }, input());
  expect(await store.view(attempt, role)).toEqual({ source: "Orca browser", items: [{ id: "E1", label: "Start", step: 2, failed: true, check: 1 }],
    total: 1, recording: { id: "E2", seconds: 10.766 }, failedStep: 2 });
  expect(await store.view(attempt, { ui: { on: true, testers: [] } })).toBeNull();
  attempt.settings = { ...attempt.settings, evidence: { ...attempt.settings.evidence, recording: false } };
  expect((await store.view(attempt, role))?.recording).toBeNull();
  attempt.settings = { ...attempt.settings, evidence: { ...attempt.settings.evidence, onApproval: false } };
  expect(await store.view(attempt, role)).toEqual({ source: "Orca browser", items: [], total: 1, recording: null, failedStep: null });
});

test("enforces member-measured recording duration and never reads the switch without platform support", async () => {
  const file = join(tree, "clip.mp4");
  await fs.writeFile(file, Buffer.from("000000186674797069736f6d0000020069736f6d6d703432", "hex"));
  const clip = { ...input("Failed", file), failed: true, seconds: 60 };
  attempt.settings = { ...attempt.settings, evidence: { ...attempt.settings.evidence, recording: true } };
  for (const seconds of [0, -1, 60.01, NaN, Infinity]) {
    await expect(store.add(attempt, { ...clip, seconds })).rejects.toThrow();
  }
  await store.add(attempt, clip);
  await store.add(attempt, { ...input("First"), step: 1 });
  await store.add(attempt, { ...input("Second"), step: 2 });
  expect(await store.view(attempt, role)).toMatchObject({ recording: { id: "E1", seconds: 60 }, total: 2,
    items: [{ id: "E2", step: 1 }, { id: "E3", step: 2 }] });

  vi.resetModules();
  vi.doMock("../src/shared/uitest", async original => ({ ...await original<object>(), RECORDING_AVAILABLE: false }));
  try {
    Object.defineProperty(attempt.settings.evidence, "recording", { get() { throw new Error("Unreadable setting"); } });
    const unsupported = (await import("../src/worker/evidence")).createEvidenceStore({ root, clock: () => new Date(0), log: vi.fn() });
    await expect(unsupported.add(attempt, clip)).rejects.toThrow(/unavailable/);
    expect(await unsupported.view(attempt, role)).toMatchObject({ total: 2, recording: null });
    expect(await unsupported.list(runId)).toHaveLength(3);
  } finally {
    vi.doUnmock("../src/shared/uitest");
    vi.resetModules();
  }
});

test("a failed atomic replace leaves no indexed item; next add clears original and thumbnail orphans", async () => {
  vi.spyOn(atomic, "writeAtomic").mockRejectedValueOnce(new Error("Disk full"));
  await expect(store.add(attempt, input())).rejects.toThrow("Disk full");
  expect(await store.list(runId)).toEqual([]);
  expect(await fs.readdir(dir)).toContain("E1.png");
  const clip = join(tree, "clip.webm");
  await fs.writeFile(clip, webm);
  attempt.settings = { ...attempt.settings, evidence: { ...attempt.settings.evidence, recording: true } };
  expect(await store.add(attempt, { ...input("retry", clip), seconds: 1 })).toMatchObject({ id: "E1" });
  expect((await fs.readdir(dir)).sort()).toEqual(["E1.webm", "index.json"]);
});

test("refuses the 61st item and the 201st MiB, but not a retry at capacity", async () => {
  const first = await store.add(attempt, input());
  const record = await store.index(runId);
  for (const [count, bytes, reason] of [[60, png.length, /60 pieces/], [20, 10 * 1024 * 1024, /200 MB/]] as const) {
    const items = Array.from({ length: count }, (_, i) => ({ ...first, bytes, id: `E${i + 1}`, name: `E${i + 1}.png`, label: i ? `shot ${i}` : first.label }));
    await fs.writeFile(join(dir, "index.json"), JSON.stringify({ ...record, items }));
    await expect(store.add(attempt, input("extra"))).rejects.toThrow(reason);
    expect((await store.add(attempt, input())).id).toBe("E1");
  }
});

test("confines stored reads and removal to real evidence directories", async () => {
  await store.add(attempt, input());
  await fs.unlink(join(dir, "E1.png"));
  await fs.symlink(file, join(dir, "E1.png"));
  await expect(store.read(runId, "E1")).rejects.toThrow(/symbolic/);
  await expect(store.read(runId, "../shot")).rejects.toThrow(/Unknown/);
  await expect(store.removeRun("../tree")).rejects.toThrow(/Invalid/);
  await store.removeRun(runId);
  await store.removeRun(runId);
  await fs.symlink(tree, dir);
  await expect(store.removeRun(runId)).rejects.toThrow(/Unsafe/);
  await expect(store.add(attempt, input())).rejects.toThrow(/Unsafe/);
  expect(await fs.readFile(file)).toEqual(png);
});
