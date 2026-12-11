import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createRun, endRun } from "../src/shared/collab";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import type { RunDetail } from "../src/shared/views";
import type { OrcaAdapter } from "../src/worker/adapter";
import { createApi } from "../src/worker/api";
import { createEngine, createStageObserver } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { publishRunChanges } from "../src/worker/main";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

it("refreshes the open closed-run report when checks settle in a batch with an unrelated run", async () => {
  const root = await mkdtemp(join(tmpdir(), "conductor-run-publish-"));
  const at = "2026-12-10T12:00:00.000Z";
  const store = new Store(join(root, "worker"));
  const items = new WorkItems(store.dir);
  const events = new EventLog(store.dir);
  const orca = { host: { call: async () => ({ projects: [] }) } };
  const api = createApi({ adapter: { orca } as unknown as OrcaAdapter, store, workItems: items, eventLog: events,
    settings: async () => ({ directive: false, defaultTeam: "" }), problems: () => [] });
  const projectId = "project";
  const workstream = "support";
  const id = "R00000001";
  try {
    const item = await items.create({ title: "Investigate stale import", kind: "bug", source: "manual", projectId }, at);
    const flow = FLOW_PRESETS.find(({ id }) => id === workstream)!.flow;
    const qa = { ...flow, blocks: flow.blocks.map((block) => block.kind === "team" && block.id === "qa"
      ? { ...block, exit: { by: "pr-checks" as const } } : block) };
    const engine = createEngine({ items, writer: new FactoryWriter(items, events, () => at), state: new FactoryState(root, store.dir), clock: () => at,
      project: async () => ({ root, settings: defaultFactorySettings(), flows: { support: { flow: qa } } }),
      observe: createStageObserver({ runs: store, terminalAlive: async () => true }),
      start: async () => {
        const run = createRun({ id, leadAgentId: "qa-lead", workspaceId: "w", title: "QA", mode: "team", now: at,
          factoryLink: { itemId: item.id, projectId, workstream, block: "qa", reworkRound: 1 } });
        await store.create(run);
        return { kind: "stage", leadId: run.leadAgentId, runId: run.id, workspacePath: root };
      },
    });
    const receipt = await items.route(item.id, { origin: "intake", projectId, operationId: "receipt" }, at, () => ({
      outcome: { outcome: "routed", target: { workstream, block: "qa" }, via: "rule", reason: "QA" }, stage: "qa",
    }));
    await events.appendOnce(receipt.auditKey, receipt.event, receipt.at);
    await items.acknowledgeRoute(receipt);
    await engine.tick();
    await store.mutate(id, (run) => endRun(run, { endReason: "lead-closed", now: at }));
    await engine.observeItem(item.id);
    let report = await api.runDetail({ runId: id });
    expect(report).toMatchObject({ status: "closed", factory: { waitingOn: "checks" } });
    let refresh: Promise<RunDetail | null> | undefined;
    const delivered: string[][] = [];
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const publisher = publishRunChanges(store, items, (runs) => {
      delivered.push(runs);
      if (!runs.length || runs.includes(id)) refresh = api.runDetail({ runId: id });
    }, () => {});
    try {
      const effect = (await items.get(item.id))!.flow!.pendingEffect!;
      await engine.handle(item.id, { type: "checks-result", effectId: effect.id, visit: effect.visit, result: "pass", detail: "All checks passed" });
      await store.create(createRun({ id: "R00000002", leadAgentId: "other", workspaceId: "w", title: "Other", mode: "team", now: at }));
      await vi.advanceTimersByTimeAsync(400);
      expect(delivered).toEqual([[]]);
      report = await refresh!;
      expect(report).toMatchObject({ status: "closed", factory: { waitingOn: null } });
    } finally {
      publisher.stop();
      vi.useRealTimers();
    }
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
