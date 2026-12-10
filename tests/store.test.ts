import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addTasks, createRun } from "../src/shared/collab";
import { Store } from "../src/worker/store";

let root = "";
afterEach(async () => { if (root) await rm(root, { recursive: true, force: true }); });

const at = "2026-12-10T12:00:00.000Z";
const id = "R00000001";
const plan = { template: "conductor-plan v1", path: "docs/plans/build.md", digest: `sha256:${"a".repeat(64)}`, phase: null,
  phases: null, source: "start-plan", labels: [1], entry: null, review: "not-required" } as const;

function approvedRun() {
  const run = createRun({ id, leadAgentId: "lead", workspaceId: "workspace", mode: "team", title: "Build", now: at, approvalId: "APR-deadbeef",
    plan: { ...plan, labels: [...plan.labels] } });
  return addTasks(run, [{ title: "Build from the imported plan", files: ["src/build.ts"] }], "lead", at).run;
}

describe("first durable run publication", () => {
  it("publishes a full run only after the reserved file has been saved", async () => {
    root = await mkdtemp(join(tmpdir(), "conductor-store-"));
    const store = new Store(root);
    const path = join(root, "runs", `${id}.json`);
    await mkdir(path);
    let persistedAtNotification: unknown;
    store.onChange = () => { persistedAtNotification = JSON.parse(readFileSync(path, "utf8")); };
    const draft = approvedRun();
    await expect(store.create(draft)).rejects.toThrow();
    expect(store.get(id)).toBeUndefined();
    expect(persistedAtNotification).toBeUndefined();
    await rm(path, { recursive: true });
    await store.create(draft);
    expect(persistedAtNotification).toMatchObject({ approvalId: "APR-deadbeef", plan, tasks: [{ title: "Build from the imported plan", files: ["src/build.ts"] }] });
    const persisted = JSON.parse(await readFile(path, "utf8"));
    expect(persisted).toEqual(persistedAtNotification);
    await expect(store.create(draft)).rejects.toThrow("already exists");
  });
});
