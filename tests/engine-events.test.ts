import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FlowSchema, type Flow } from "../src/shared/workstream-flow";
import { CommandResults } from "../src/worker/command-results";
import { CommandRunner, type CommandContext } from "../src/worker/commands";
import { createEngine, createStageObserver, type EngineDeps, type EngineProject, type LaunchReceipt } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { WorkItems } from "../src/worker/work-items";

const initial = "2026-11-30T23:59:00.000Z";
const later = "2026-12-01T00:01:00.000Z";
const projectId = "repo";
const point = { x: 0, y: 0 };

const intake = { ...point, id: "in", kind: "start", title: "Intake", sub: "" };
const work = { ...point, id: "work", kind: "team", title: "Work", team: "builder", skills: [], exit: { by: "checks" }, reworkMax: 1 };
const ask = { ...point, id: "ask", kind: "decision", title: "Route?", question: "Code?", point: "route", by: "rules-then-jev",
  rule: { when: [{ labels: ["ui"] }], answer: "no", otherwise: "yes" } };
const cmdRun = { ...point, id: "cmd", kind: "command", title: "Check", mode: "run", oneOff: "echo ok", onFail: "warn" };
const gate = { ...point, id: "rgate", kind: "gate", title: "Release gate", who: "owner", purpose: "release", timeoutHours: 24 };
const end = { ...point, id: "done", kind: "end", title: "Shipped", sub: "" };
const link = (from: string, to: string, on: "next" | "yes" | "no" | "approved" | "changes" = "next") => ({ id: `${from}-${to}-${on}`, from, to, on });

const alphaFlow: Flow = FlowSchema.parse({
  version: 1,
  name: "Alpha",
  color: "#60a5fa",
  blocks: [intake, work, ask, cmdRun, gate, end],
  links: [
    link("in", "work"),
    link("work", "ask"),
    link("ask", "cmd", "yes"),
    link("ask", "done", "no"),
    link("cmd", "rgate"),
    link("rgate", "done", "approved"),
    link("rgate", "work", "changes"),
  ],
});

const handoffFlow: Flow = FlowSchema.parse({
  version: 1,
  name: "Handoff",
  color: "#f472b6",
  blocks: [intake, work, end],
  links: [link("in", "work"), link("work", "beta/done")],
});

const betaFlow: Flow = FlowSchema.parse({
  version: 1,
  name: "Beta",
  color: "#34d399",
  blocks: [intake, end],
  links: [link("in", "done")],
});

let root: string;
let namespace: string;
let items: WorkItems;
let state: FactoryState;
let log: EventLog;
let writer: FactoryWriter;
let now: string;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-engine-events-"));
  namespace = join(root, "state");
  items = new WorkItems(namespace, { stateRoot: root });
  state = new FactoryState(root, namespace);
  log = new EventLog(namespace, { stateRoot: root });
  now = initial;
  writer = new FactoryWriter(items, log, () => now);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function makeProject(flows: EngineProject["flows"] = { alpha: { flow: alphaFlow }, handoff: { flow: handoffFlow }, beta: { flow: betaFlow } }): EngineProject {
  return { root, settings: defaultFactorySettings(), flows };
}

async function route(workstream: string, block: string | null = null) {
  const item = await items.create({ title: "Ledger item", kind: "bug", source: "manual", projectId }, now);
  const stage = block ?? "in";
  const receipt = await items.route(item.id, { origin: "intake", operationId: `route-${item.id}`, projectId }, now, () => ({
    outcome: { outcome: "routed", target: { workstream, block }, via: "rule", reason: "Routed" },
    stage,
  }));
  await writer.recordOnce(receipt.auditKey, receipt.event, receipt.at);
  await items.acknowledgeRoute(receipt);
  return item;
}

const stageLaunch = (): LaunchReceipt => ({ kind: "stage", leadId: "lead-1", workspacePath: root, runId: "R00000001" });
const cmdLaunch = (): LaunchReceipt => ({
  kind: "command",
  handle: { terminalId: "term-1", token: "tok-1", line: "echo ok", startedAt: Date.parse(initial), timeoutMinutes: 5 },
});

async function pendingOf(itemId: string) {
  const item = await items.get(itemId);
  const effect = item?.flow?.pendingEffect;
  if (!effect) throw new Error("Expected pendingEffect");
  return { effectId: effect.id, visit: effect.visit };
}

async function eventsOf(itemId: string, kind: string, action: string) {
  return (await log.list({ itemId, limit: 100 })).events.filter((e) => e.kind === kind && e.action === action);
}

it("Settings command activity cannot consume a running stage command or move its visit", async () => {
  const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => cmdLaunch() });
  const item = await route("alpha", "cmd");
  await engine.tick();
  const before = await items.get(item.id);
  const scope = await pendingOf(item.id);
  now = later;
  for (const action of ["started", "finished"] as const) {
    await writer.recordOnce(`manual-run:${action}`, {
      kind: "command", action, actor: "user", projectId, text: "Manual command",
      data: { trigger: "manual", from: "settings", commandId: "verify", invocationId: "manual-a",
        ...(action === "finished" && { outcome: "passed", exitCode: 0, durationMs: 42 }) },
    }, now);
  }
  await engine.tick();
  expect(await items.get(item.id)).toEqual(before);
  expect(await eventsOf(item.id, "command", "finished")).toEqual([]);
  await engine.handle(item.id, { ...scope, type: "command-result", exitCode: 0, timedOut: false, durationMs: 42 });
  expect(await eventsOf(item.id, "command", "finished")).toHaveLength(1);
  expect(await items.get(item.id)).toMatchObject({ flow: { awaiting: { kind: "gate" } } });
});

it.each(["block", "exit"] as const)("resumes the actual %s branch after a newer completion and does not reread a reused terminal", async trigger => {
  const block = trigger === "block" ? { ...cmdRun, oneOff: undefined, command: "verify", onFail: "stop" }
    : { ...work, exit: { by: "command", command: "verify" } };
  const flow = FlowSchema.parse({ version: 1, name: "Restart", color: "#123456",
    blocks: [intake, block, gate, end],
    links: [link("in", block.id), link(block.id, "rgate"), link("rgate", "done", "approved"), link("rgate", block.id, "changes")] });
  const project = makeProject({ restart: { flow } });
  project.settings.commands = [{ id: "verify", name: "Verify", line: "exit 0", timeoutMinutes: 5, scope: null }];
  await mkdir(join(root, ".conductor"));
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: project.settings.commands }));
  const adapter = {
    runInTerminal: vi.fn(async () => "reused-id"),
    readTerminal: vi.fn(async (): Promise<string[]> => []),
    terminalAlive: vi.fn(async () => false),
    closeTerminal: vi.fn(async () => {}),
  };
  const reopenResults = () => new CommandResults(namespace, () => Date.parse(now), root);
  const aResults = reopenResults();
  const aRunner = new CommandRunner(adapter, () => Date.parse(now), aResults);
  const command: CommandContext = { projectId, commandId: "verify", invocationId: "original", trigger,
    actor: "conductor", resultPolicy: "exit-only", ...(trigger === "exit" && { runId: "R00000001" }) };
  const start = vi.fn<NonNullable<EngineDeps["start"]>>(async ({ item, effect }) => {
    if (effect.type === "start-stage") return stageLaunch();
    return { kind: "command", handle: await aRunner.start({ path: root, projectRoot: root, commandId: "verify", context: command,
      claim: { kind: "engine", itemId: item.id, effectId: effect.id, visit: effect.visit } }) };
  });
  const driver = createEngine({ items, state, writer, project: async () => project, clock: () => now, start });
  const item = await route("restart", block.id);
  await driver.tick();
  if (trigger === "exit") {
    await driver.handle(item.id, { ...await pendingOf(item.id), type: "stage-closed", runId: "R00000001",
      outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Done", at: now });
    await driver.tick();
  }
  const receipt = (await items.routeSnapshot(item.id))?.launch?.receipt;
  if (receipt?.kind !== "command") throw new Error("Missing original command receipt.");
  expect(receipt.handle.context).toEqual(command);
  adapter.readTerminal.mockResolvedValueOnce([`[conductor:cmd:${receipt.handle.token}] exit 0`]);
  now = later;
  expect(await aRunner.poll(receipt.handle)).toMatchObject({ exitCode: 0 });
  expect(adapter.closeTerminal).toHaveBeenCalledTimes(1);
  // Crash after the terminal closed, before the stage transition committed.
  const subsequent = { ...command, invocationId: "subsequent" };
  const bResults = reopenResults();
  const bRunner = new CommandRunner(adapter, () => Date.parse(now), bResults);
  const next = await bRunner.start({ path: root, projectRoot: root, commandId: "verify", context: subsequent });
  adapter.readTerminal.mockResolvedValueOnce([`[conductor:cmd:${next.token}] exit 7`]);
  now = "2026-12-01T00:02:00.000Z";
  expect(await bRunner.poll(next)).toMatchObject({ exitCode: 7 });
  const newest = { at: now, exitCode: 7, outcome: "failed" };
  expect(await bResults.lastResult(projectId, "verify")).toMatchObject(newest);
  adapter.readTerminal.mockRejectedValue(new Error("The ID belongs to an unrelated terminal now."));
  const recoveredResults = reopenResults();
  const recoveredItems = new WorkItems(namespace, { stateRoot: root });
  const recovered = createEngine({ items: recoveredItems, state: new FactoryState(root, namespace),
    writer: new FactoryWriter(recoveredItems, log, () => now), project: async () => project, clock: () => now, start,
    observe: createStageObserver({ runs: { allRuns: () => [], get: () => undefined, lead: () => undefined },
      terminalAlive: adapter.terminalAlive, commands: new CommandRunner(adapter, () => Date.parse(now), recoveredResults) }) });
  await recovered.tick();
  await recovered.tick();
  expect(await recoveredItems.get(item.id)).toMatchObject({ flow: { block: "rgate", awaiting: { kind: "gate" } } });
  expect(await eventsOf(item.id, "command", "finished")).toEqual([expect.objectContaining({ data: expect.objectContaining({ exitCode: 0 }) })]);
  expect(adapter.runInTerminal).toHaveBeenCalledTimes(2);
  expect(adapter.readTerminal).toHaveBeenCalledTimes(2);
  expect(adapter.closeTerminal).toHaveBeenCalledTimes(2);

  const settle = vi.fn(async (ack: Parameters<CommandResults["acknowledge"]>[0]) => {
    expect(ack).toMatchObject({ itemId: item.id, projectId, invocationId: "original", commandId: "verify" });
    await reopenResults().acknowledge(ack);
  });
  await expect(recoveredItems.replayCommandAcks(async ack => {
    await settle(ack);
    throw new Error("Crash after persisting the journal settlement");
  })).rejects.toThrow("Crash after persisting the journal settlement");
  const finalItems = new WorkItems(namespace, { stateRoot: root });
  await finalItems.replayCommandAcks(settle);
  await finalItems.replayCommandAcks(settle);
  expect(settle).toHaveBeenCalledTimes(2);
  expect(await reopenResults().observation(command, receipt.handle)).toBeUndefined();
  expect(await reopenResults().lastResult(projectId, "verify")).toMatchObject(newest);
});

describe("F8 event ledger (table-driven per Design events table)", () => {
  type Row = {
    name: string;
    kind: string;
    action: string;
    actor: string;
    hasRunId?: boolean;
    trigger: () => Promise<{ itemId: string; replay: () => Promise<void> }>;
  };

  const rows: Row[] = [
    {
      name: "conductor/stage-started",
      kind: "conductor",
      action: "stage-started",
      actor: "conductor",
      hasRunId: true,
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
        const item = await route("alpha", "work");
        await engine.tick();
        return { itemId: item.id, replay: () => engine.tick() };
      },
    },
    {
      name: "conductor/stage-moved",
      kind: "conductor",
      action: "stage-moved",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
        const item = await route("alpha", null); // in -> work
        await engine.tick();
        return { itemId: item.id, replay: () => engine.tick() };
      },
    },
    {
      name: "conductor/handed-off",
      kind: "conductor",
      action: "handed-off",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
        const item = await route("handoff", "work");
        await engine.tick();
        const close = { ...await pendingOf(item.id), type: "stage-closed", runId: "R00000001", outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Done", at: initial } as const;
        await engine.handle(item.id, close);
        await engine.handle(item.id, { ...await pendingOf(item.id), type: "exit-result", result: "pass", detail: "Passed" });
        await engine.tick(); // admits pending handoff to beta/done
        return { itemId: item.id, replay: () => engine.tick() };
      },
    },
    {
      name: "conductor/shipped",
      kind: "conductor",
      action: "shipped",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject() });
        const item = await route("alpha", "rgate");
        await engine.tick();
        const visit = (await items.get(item.id))!.flow!.visit!;
        const resolve = { type: "gate-resolved", authority: "worker", visit, operationId: "op-ship", decision: "approved", note: "Shipped" } as const;
        await engine.handle(item.id, resolve);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, resolve); } };
      },
    },
    {
      name: "conductor/escalated",
      kind: "conductor",
      action: "escalated",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
        const item = await route("alpha", "work");
        await engine.tick();
        await engine.handle(item.id, { ...await pendingOf(item.id), type: "stage-closed", runId: "R00000001", outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "todo" }], note: "Open task", at: initial });
        const fail = { ...await pendingOf(item.id), type: "exit-result", result: "fail", detail: "Checks failed" } as const;
        await engine.handle(item.id, fail);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, fail); } };
      },
    },
    {
      name: "conductor/returned-to-inbox",
      kind: "conductor",
      action: "returned-to-inbox",
      actor: "conductor",
      trigger: async () => {
        let project = makeProject();
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => project, start: async () => stageLaunch() });
        const item = await route("alpha", "work");
        await engine.tick();
        const edited = FlowSchema.parse({ version: 1, name: "Alpha", color: "#60a5fa", blocks: [intake, end], links: [link("in", "done")] });
        project = makeProject({ alpha: { flow: edited } });
        const remove = { type: "block-removed", block: "work" } as const;
        await engine.handle(item.id, remove);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, remove); } };
      },
    },
    {
      name: "team/finished",
      kind: "team",
      action: "finished",
      actor: "lead",
      hasRunId: true,
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
        const item = await route("alpha", "work");
        await engine.tick();
        const close = { ...await pendingOf(item.id), type: "stage-closed", runId: "R00000001", outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Closed", at: initial } as const;
        await engine.handle(item.id, close);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, close); } };
      },
    },
    {
      name: "decision/decided",
      kind: "decision",
      action: "decided",
      actor: "rule",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject() });
        const item = await route("alpha", "ask");
        await engine.tick();
        const visit = (await items.get(item.id))!.flow!.visit!;
        const decide = { type: "decision", visit, answer: "no", by: "rule", detail: "Matched UI" } as const;
        await engine.handle(item.id, decide);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, decide); } };
      },
    },
    {
      name: "decision/sent-to-you",
      kind: "decision",
      action: "sent-to-you",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject() });
        const item = await route("alpha", "ask");
        await engine.tick();
        const visit = (await items.get(item.id))!.flow!.visit!;
        const undecided = { type: "decision", visit, answer: null, by: "rule", detail: "Undecided" } as const;
        await engine.handle(item.id, undecided);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, undecided); } };
      },
    },
    {
      name: "command/started",
      kind: "command",
      action: "started",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => cmdLaunch() });
        const item = await route("alpha", "cmd");
        await engine.tick();
        return { itemId: item.id, replay: () => engine.tick() };
      },
    },
    {
      name: "command/finished",
      kind: "command",
      action: "finished",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => cmdLaunch() });
        const item = await route("alpha", "cmd");
        await engine.tick();
        const done = { ...await pendingOf(item.id), type: "command-result", exitCode: 0, timedOut: false, durationMs: 42 } as const;
        await engine.handle(item.id, done);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, done); } };
      },
    },
    {
      name: "command/timed-out",
      kind: "command",
      action: "timed-out",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => cmdLaunch() });
        const item = await route("alpha", "cmd");
        await engine.tick();
        const timedOut = { ...await pendingOf(item.id), type: "command-result", exitCode: null, timedOut: true, durationMs: 300_000 } as const;
        await engine.handle(item.id, timedOut);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, timedOut); } };
      },
    },
    {
      name: "command/warned",
      kind: "command",
      action: "warned",
      actor: "conductor",
      trigger: async () => {
        const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject(), start: async () => cmdLaunch() });
        const item = await route("alpha", "cmd");
        await engine.tick();
        const warned = { ...await pendingOf(item.id), type: "command-result", exitCode: 1, timedOut: false, durationMs: 55 } as const;
        await engine.handle(item.id, warned);
        return { itemId: item.id, replay: async () => { await engine.handle(item.id, warned); } };
      },
    },
  ];

  it.each(rows)("$name writes exactly one event with stated kind/action/actor/ids and ignores replays", async (row) => {
    const { itemId, replay } = await row.trigger();
    await replay();
    const matched = await eventsOf(itemId, row.kind, row.action);
    expect(matched).toHaveLength(1);
    expect(matched[0]).toMatchObject({
      kind: row.kind,
      action: row.action,
      actor: row.actor,
      itemId,
      projectId,
      ...(row.hasRunId ? { runId: "R00000001" } : {}),
    });
  });

  it("records one project- and item-scoped gate-waiting event when parking at a gate, and no approval", async () => {
    const engine = createEngine({ items, state, writer, clock: () => now, project: async () => makeProject() });
    const item = await route("alpha", "rgate");
    await engine.tick();
    const parked = (await items.get(item.id))!;
    expect(parked).toMatchObject({ status: "needs", flow: { block: "rgate", awaiting: { kind: "gate", code: "gate-waiting" } } });
    const all = (await log.list({ itemId: item.id, limit: 100 })).events;
    const waits = all.filter((e) => e.action === "gate-waiting");
    expect(waits).toHaveLength(1);
    // Exactly one wait, scoped to this project and item, at the current visit's clock.
    expect(waits[0]).toMatchObject({ kind: "conductor", actor: "conductor", projectId, itemId: item.id,
      at: parked.visits.at(-1)!.at, meta: "Alpha › Release gate", text: expect.stringContaining("waits at Release gate") });
    // Parking waits for the owner: nothing was approved or shipped by time.
    expect(all.some((e) => e.action === "gate-approved")).toBe(false);
    expect(all.some((e) => e.action === "shipped")).toBe(false);
  });

  describe.each(["finished", "escalated"] as const)("crash recovery for %s outbox replay", (action) => {
    it.each([false, true])("retains original timestamp and writes exactly one event (appended before crash: %s)", async (appendFirst) => {
      const item = await route("alpha", "work");
      let crashed = false;
      const faultyWriter: Pick<FactoryWriter, "recordOnce"> = {
        recordOnce: async (id, event, at) => {
          if (event.action === action && !crashed) {
            crashed = true;
            if (appendFirst) await writer.recordOnce(id, event, at);
            throw new Error("simulated crash during mirror");
          }
          return writer.recordOnce(id, event, at);
        },
      };
      const engine = createEngine({ items, state, writer: faultyWriter, clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
      await engine.tick();
      const close = { ...await pendingOf(item.id), type: "stage-closed", runId: "R00000001", outcome: "done", by: "lead", endReason: "lead-closed", tasks: [{ state: "todo" }], note: "Open task", at: initial } as const;

      if (action === "finished") {
        await expect(engine.handle(item.id, close)).rejects.toThrow("simulated crash");
      } else {
        await engine.handle(item.id, close);
        const fail = { ...await pendingOf(item.id), type: "exit-result", result: "fail", detail: "Rework limit reached" } as const;
        await expect(engine.handle(item.id, fail)).rejects.toThrow("simulated crash");
      }

      // Advance clock and restart worker with fresh WorkItems.
      now = later;
      const restartedItems = new WorkItems(namespace, { stateRoot: root });
      const restarted = createEngine({ items: restartedItems, state, writer: new FactoryWriter(restartedItems, log, () => now), clock: () => now, project: async () => makeProject(), start: async () => stageLaunch() });
      await restarted.recover();
      await restarted.tick();
      await restarted.handle(item.id, close);

      const kind = action === "finished" ? "team" : "conductor";
      const matched = await eventsOf(item.id, kind, action);
      expect(matched).toHaveLength(1);
      expect(matched[0]!.at).toBe(initial);
      expect((await restartedItems.pendingFlowEvents().next()).done).toBe(true);
    });
  });
});
