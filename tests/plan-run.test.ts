import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addTasks, claimTask, completeTask, createRun, endRun, normalizeRun, rejectTask, upsertMember, type PlanProvenance } from "../src/shared/collab";
import { asActor, Store } from "../src/worker/store";

const now = "2026-12-09T12:00:00Z";
const id = "R00000001";
const data = { id, leadAgentId: "lead1", workspaceId: "w", mode: "team" as const, title: "Build", now };
const plan: PlanProvenance = {
  template: "conductor-plan v1", path: "docs/plans/build.md", digest: `sha256:${"a".repeat(64)}`,
  phase: 2, phases: 3, source: "lead-draft", labels: [7, 8], entry: "HEAD~1", review: "required-passed",
};
let root: string;
let store: Store;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-plan-run-"));
  store = new Store(root);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("recorded run planning data", () => {
  it("persists provenance and recorded counters while attributed and implicit send-backs skip tracing", async () => {
    await store.load();
    const created = await store.create(createRun({ ...data, plan }));
    expect(created.plan).toEqual(plan);
    expect(created.signals).toMatchObject({ seeded: 0, roundsPlanned: 2, roundsEntered: 1 });
    await store.mutate(id, (run) => upsertMember(run, { role: "builder", agentId: "member-1", title: "Builder", task: "" }, now));
    await store.mutate(id, (run) => addTasks(run, [{ title: "Implement" }], "lead", now).run);
    for (const actor of ["reviewer-2", undefined]) {
      await store.mutate(id, (run) => claimTask(run, "member-1", "T1", now).run);
      const completed = await store.mutate(id, (run) => completeTask(run, "member-1", "T1", "Built it", now).run);
      const sendBack = () => store.mutate(id, (run) => rejectTask(run, "T1", "Need evidence", now).run, { trace: false });
      const reopened = actor ? await asActor(actor, sendBack) : await sendBack();
      expect(reopened.events).toEqual(completed.events);
      expect(reopened.eventSeq).toBe(completed.eventSeq);
      expect(reopened.signals?.feedback.at(-1)).toEqual({ task: "T1", round: 1, by: actor ?? "plugin", text: "Need evidence" });
    }
    const last = store.get(id)!;
    await expect(store.mutate(id, (run) => run)).resolves.toBe(last);
    await store.mutate(id, (run) => endRun(run, { endReason: "lead-closed", now }));
    await store.archiveRun(id);
    const reloaded = new Store(root);
    await reloaded.load();
    const archived = await reloaded.readArchived(id);
    expect(archived?.plan).toEqual(plan);
    expect(archived?.signals).toMatchObject({ seeded: 1, sentBack: 2, sentBackTasks: ["T1"] });
    expect(archived?.signals?.feedback.map(({ by }) => by)).toEqual(["reviewer-2", "plugin"]);
  });

  it("does not backfill missing plan or signals on a legacy run or archive", async () => {
    const legacy = createRun(data);
    expect(normalizeRun(legacy)).not.toHaveProperty("plan");
    expect(normalizeRun(legacy)).not.toHaveProperty("signals");
    await writeFile(join(root, "runs", `${id}.json`), JSON.stringify(legacy));
    await store.load();
    const changed = await store.mutate(id, (run) => addTasks(run, [{ title: "Legacy addition" }], "lead", now).run);
    expect(changed.tasks[0]?.title).toBe("Legacy addition");
    expect(changed).not.toHaveProperty("signals");
    await store.mutate(id, (run) => endRun(run, { endReason: "lead-closed", now }));
    await store.archiveRun(id);
    const archived = await store.readArchived(id);
    expect(archived?.id).toBe(id);
    expect(archived).not.toHaveProperty("plan");
    expect(archived).not.toHaveProperty("signals");
  });
});
