import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createRun } from "../src/shared/collab";
import { Store } from "../src/worker/store";

const now = "2026-12-10T12:00:00.000Z";
const input = { id: "R00000001", leadAgentId: "lead", workspaceId: "worktree", mode: "team", title: "QA", now } as const;
const link = { itemId: "WI-0142", workstream: "support", block: "qa", reworkRound: 2, projectId: "repo", workstreamName: "Support", blockTitle: "QA" };

async function withStore(test: (store: Store) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "conductor-factory-run-"));
  try {
    const store = new Store(dir);
    await store.load();
    await test(store);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe("factory run links", () => {
  it("keeps the launched workstream and stage snapshot after reloading the Store", async () => {
    await withStore(async (store) => {
      await store.create(createRun({ ...input, factoryLink: link }));
      const reloaded = new Store(store.dir);
      await reloaded.load();
      expect(reloaded.get(input.id)).toMatchObject({ ...link, round: 1 });
    });
  });

  it("uses null in memory for a one-off and omits the item link on disk", async () => {
    await withStore(async (store) => {
      const oneOff = createRun(input);
      expect(oneOff.itemId).toBeNull();
      await store.create(oneOff);
      expect(store.get(oneOff.id)?.itemId).toBeNull();
      const saved = JSON.parse(await readFile(join(store.dir, "runs", `${oneOff.id}.json`), "utf8"));
      expect(saved).not.toHaveProperty("itemId");
      const reloaded = new Store(store.dir);
      await reloaded.load();
      const run = reloaded.get(oneOff.id);
      expect(run?.itemId).toBeNull();
      for (const key of ["workstream", "block", "reworkRound", "projectId", "workstreamName", "blockTitle"]) {
        expect(run).not.toHaveProperty(key);
      }
    });
  });
});
