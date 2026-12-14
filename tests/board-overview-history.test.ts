import { EventEmitter, once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createOverviewHistory, overviewSweep } from "../src/worker/board-overview-history";
import { EventLog } from "../src/worker/event-log";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import type { FactoryEvent } from "../src/shared/work-items";

const event = (id: string, action: string, at: string): FactoryEvent => ({ id, at, kind: action === "finished" ? "team" : action === "sweep-ran" ? "automation" : "conductor", action, data: action === "finished" ? { team: "alpha" } : null, text: "", meta: "", itemId: "i", runId: "run", projectId: "p", actor: "conductor" });

describe("overview history", () => {
  it("observes real EventLog appends after loading history", async () => {
    const dir = await mkdtemp(join(await realpath(tmpdir()), "overview-history-"));
    try {
      const log = new EventLog(dir);
      const history = createOverviewHistory(log);
      log.onChange = history.observe;
      const shipped = await log.append({ kind: "conductor", action: "shipped", text: "Shipped", actor: "conductor", projectId: "p", itemId: "i" }, "2026-12-02T00:00:00.000Z");
      expect(await history.read("p")).toEqual([shipped]);
      const finished = await log.append({ kind: "team", action: "finished", text: "Finished", actor: "conductor", projectId: "p", itemId: "i", data: { team: "alpha" } }, "2026-11-01T00:00:00.000Z");
      expect(await history.read("p")).toEqual([shipped, finished]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("updates warm history for backdated events without rescanning or mixing projects", async () => {
    const shipped = event("2026-12-000001", "shipped", "2026-12-02T00:00:00.000Z");
    const finished = event("2026-11-000001", "finished", "2026-11-01T00:00:00.000Z");
    let reads = 0;
    const history = createOverviewHistory({ scan: async () => { reads++; return { events: [shipped], nextBefore: null }; } });
    expect(await history.read("p")).toEqual([shipped]);
    history.observe(finished);
    history.observe({ ...finished, id: "2026-11-000002", projectId: "other" });
    history.observe({ ...shipped, id: "2026-12-000002", action: "routed" });
    expect(await history.read("p")).toEqual([shipped, finished]);
    expect(reads).toBe(1);
  });

  it("deduplicates an append also seen by an in-flight cold scan", async () => {
    const gate = new EventEmitter();
    const blocked = once(gate, "release");
    const shipped = event("2026-12-000001", "shipped", "2026-12-02T00:00:00.000Z");
    const finished = event("2026-11-000001", "finished", "2026-11-01T00:00:00.000Z");
    const history = createOverviewHistory({ scan: async () => { await blocked; return { events: [shipped, finished], nextBefore: null }; } });
    const pending = history.read("p");
    history.observe(finished); gate.emit("release");
    expect(await pending).toEqual([shipped, finished]);
    expect(await history.read("p")).toEqual([shipped, finished]);
  });

  it("retries a failed history read instead of caching the failure", async () => {
    let reads = 0;
    const shipped = event("2026-12-000001", "shipped", "2026-12-02T00:00:00.000Z");
    const history = createOverviewHistory({ scan: async () => {
      if (++reads === 1) throw new Error("unreadable");
      return { events: [shipped], nextBefore: null };
    } });
    await expect(history.read("p")).rejects.toThrow("unreadable");
    expect(await history.read("p")).toEqual([shipped]);
  });

  it("uses the project's latest intake sweep and suppresses next time when paused", () => {
    const sweep = { ...event("2026-12-000002", "sweep-ran", "2026-12-08T16:00:00.000Z"), data: { result: "error", reason: "offline" } };
    const github = { ...sweep, id: "2026-12-000003", data: { automation: "GitHub label trigger" } };
    expect(overviewSweep([github, sweep], "p", defaultFactorySettings(), true)).toEqual({ name: "Intake sweep", state: "error", reason: "offline", lastRunAt: sweep.at, nextAt: null, paused: true });
  });
});
