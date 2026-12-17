import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FlowSchema } from "../src/shared/workstream-flow";
import { createEngine, type EngineDeps, type LaunchReceipt } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { WorkItems } from "../src/worker/work-items";

const initial = "2026-11-30T23:59:00.000Z";
const later = "2026-12-01T00:01:00.000Z";
const projectId = "repo";
const workstream = "delivery";
const point = { x: 0, y: 0 };
const intake = { ...point, id: "in", kind: "start", title: "Intake", sub: "" };
const build = { ...point, id: "build", kind: "team", title: "Build", team: "builder", skills: [], exit: { by: "checks" }, reworkMax: 1 };
const command = { ...point, id: "verify", kind: "command", title: "Verify", mode: "run", oneOff: "printf done" };
const end = { ...point, id: "end", kind: "end", title: "Shipped", sub: "" };
const link = (from: string, to: string) => ({ id: `${from}-${to}`, from, to, on: "next" });
const flow = FlowSchema.parse({ version: 1, name: "Delivery", color: "#123456", blocks: [intake, build, command, end],
  links: [link("in", "build"), link("build", "verify"), link("verify", "end")] });
let root: string;
let namespace: string;
let items: WorkItems;
let state: FactoryState;
let log: EventLog;
let writer: FactoryWriter;
let now: string;

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-engine-driver-"));
  namespace = join(root, "conductor");
  items = new WorkItems(namespace, { stateRoot: root });
  state = new FactoryState(root, namespace);
  log = new EventLog(namespace, { stateRoot: root });
  now = initial;
  writer = new FactoryWriter(items, log, () => now);
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

function deps(overrides: Partial<EngineDeps> = {}): EngineDeps {
  return { items, state, writer, clock: () => now,
    project: async () => ({ root, settings: defaultFactorySettings(), flows: { delivery: { flow } } }), ...overrides };
}

async function route(title: string, block: string | null = null, stage = block ?? "in", acknowledge = true, at = initial) {
  const item = await items.create({ title, kind: "bug", source: "manual", projectId }, at);
  const operationId = `route-${item.id}`;
  const receipt = await items.route(item.id, { origin: "intake", operationId, projectId }, at, () => ({
    outcome: { outcome: "routed", target: { workstream, block }, via: "rule", reason: "Delivery matched" }, stage,
  }));
  if (acknowledge) {
    await writer.recordOnce(receipt.auditKey, receipt.event, receipt.at);
    await items.acknowledgeRoute(receipt);
  }
  return { item, receipt, operationId };
}

function launched(kind: "start-stage" | "run-command"): LaunchReceipt {
  return kind === "start-stage" ? { kind: "stage", leadId: "lead-1", workspacePath: root, runId: "R00000001" }
    : { kind: "command", handle: { terminalId: "terminal-1", token: "token-1", line: "printf done", startedAt: Date.parse(initial), timeoutMinutes: 10 } };
}

it.each([
  [undefined, "Stage Build started with team builder"],
  ["with skills not installed on this Mac: qa; could not check OMP", "Started Build with skills not installed on this Mac: qa; could not check OMP"],
  ["could not check OMP", "Started Build; could not check OMP"],
] as const)("records exactly one stage start with receipt warnings %s", async (skillWarnings, text) => {
  const { item } = await route("Stage warnings");
  const receipt: LaunchReceipt = { kind: "stage", leadId: "lead-1", workspacePath: root, ...(skillWarnings && { skillWarnings }) };
  const start = vi.fn<NonNullable<EngineDeps["start"]>>().mockRejectedValueOnce(new Error("worker interrupted after launch"));
  await expect(createEngine(deps({ start })).tick()).rejects.toThrow("worker interrupted");
  const restarted = createEngine(deps({ start, lookup: async () => ({ status: "accepted", receipt }) }));
  await restarted.tick();
  await restarted.tick();
  expect(start).toHaveBeenCalledTimes(1);
  expect(await actions(item.id, "stage-started")).toEqual([expect.objectContaining({
    text,
    data: { team: "builder", round: 1, ...(skillWarnings && { skillWarnings }) },
  })]);
  expect((await items.routeSnapshot(item.id))?.launch?.receipt).toEqual(receipt);
});

function effectOf(id: string) {
  return items.get(id).then((item) => {
    const effect = item?.flow?.pendingEffect;
    if (!effect) throw new Error("Expected a persisted pending effect");
    return { effectId: effect.id, visit: effect.visit };
  });
}

async function actions(id: string, action: string) {
  return (await log.list({ itemId: id })).events.filter((event) => event.action === action);
}

describe.each(["start-stage", "run-command"] as const)("replay of %s", (kind) => {
  it.each(["before acceptance", "after acceptance", "indeterminate"] as const)("recovers a crash %s without duplicate host work", async (boundary) => {
    const { item } = await route("Crash", kind === "run-command" ? "verify" : null);
    const hostReceipts = new Map<string, LaunchReceipt>();
    const start = vi.fn<NonNullable<EngineDeps["start"]>>().mockImplementationOnce(async ({ effect }) => {
      if (boundary !== "before acceptance") hostReceipts.set(effect.id, launched(kind));
      throw new Error("interrupted before host acknowledgment");
    }).mockImplementation(async ({ effect }) => {
      if (hostReceipts.has(effect.id)) throw new Error("duplicate host launch");
      const receipt = launched(kind);
      hostReceipts.set(effect.id, receipt);
      return receipt;
    });
    await expect(createEngine(deps({ start })).tick()).rejects.toThrow("interrupted");
    const original = await effectOf(item.id);
    const lookup: EngineDeps["lookup"] = async ({ effect }) => {
      if (boundary === "indeterminate") return { status: "indeterminate" };
      const receipt = hostReceipts.get(effect.id);
      return receipt ? { status: "accepted", receipt } : { status: "not-accepted" };
    };
    const restarted = createEngine(deps({ items: new WorkItems(namespace, { stateRoot: root }), start, lookup }));
    await restarted.tick();
    await restarted.tick();
    expect(await effectOf(item.id).catch(() => null)).toEqual(boundary === "indeterminate" ? null : original);
    expect(hostReceipts.size).toBe(1);
    expect(start).toHaveBeenCalledTimes(boundary === "before acceptance" ? 2 : 1);
    if (boundary === "indeterminate") {
      expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: { awaiting: { reason: expect.stringMatching(/acceptance/i) } } });
      expect(await actions(item.id, "escalated")).toHaveLength(1);
    } else if (kind === "start-stage") {
      expect(await items.get(item.id)).toMatchObject({ flow: { workspacePath: root, awaiting: { runId: "R00000001" } },
        visits: [expect.objectContaining({ stage: "in" }), expect.objectContaining({ stage: "build", runId: "R00000001" })] });
      expect(await actions(item.id, "stage-started")).toHaveLength(1);
    } else {
      expect(await actions(item.id, "started")).toHaveLength(1);
    }
  });
});

describe.each(["finished", "escalated"] as const)("%s event outbox replay", (action) => {
  it.each([false, true])("preserves cause/time after a crash (already appended: %s)", async (appendFirst) => {
    const { item } = await route("Start Build");
    let interrupted = false;
    const recordOnce: FactoryWriter["recordOnce"] = async (id, event, at) => {
      if (event.action !== action || interrupted) return writer.recordOnce(id, event, at);
      interrupted = true;
      if (appendFirst) await writer.recordOnce(id, event, at);
      throw new Error("audit interrupted");
    };
    const engine = createEngine(deps({ start: async () => launched("start-stage"), writer: { recordOnce } }));
    await engine.tick();
    const close = { ...await effectOf(item.id), type: "stage-closed", runId: "R00000001", outcome: "done", by: "lead", endReason: "lead-closed",
      tasks: [{ state: "todo" }], note: "Closed", at: initial } as const;
    if (action === "finished") await expect(engine.handle(item.id, close)).rejects.toThrow("audit interrupted");
    else {
      await engine.handle(item.id, close);
      await expect(engine.handle(item.id, { ...await effectOf(item.id), type: "exit-result", result: "fail", detail: "Unfinished tasks" }))
        .rejects.toThrow("audit interrupted");
    }
    expect(await items.get(item.id)).toMatchObject({ status: action === "finished" ? "working" : "escalated" });
    now = later;
    const recovered = createEngine(deps({ items: new WorkItems(namespace, { stateRoot: root }) }));
    await recovered.tick();
    await recovered.handle(item.id, close);
    expect(await actions(item.id, action)).toEqual([expect.objectContaining({ at: initial })]);
    expect((await items.pendingFlowEvents().next()).done).toBe(true);
  });
});

it("admits only an audited exact receipt and queues by visit time then ID", async () => {
  const wrong = await route("Invalid resolution of canonical Start", null, "verify");
  const pending = await route("Audit pending", null, "in", false);
  const newest = await route("New", null, "in", true, later);
  const same = [await route("First", "verify"), await route("Second", "verify")].sort((a, b) => a.item.id.localeCompare(b.item.id));
  const start = vi.fn<NonNullable<EngineDeps["start"]>>(async () => launched("run-command"));
  const engine = createEngine(deps({ start }));
  now = later;
  await engine.tick();
  expect(start.mock.calls.map(([arg]) => arg.item.id)).toEqual([same[0]!.item.id]);
  expect(await items.get(wrong.item.id)).toMatchObject({ flow: null });
  expect(await items.get(pending.item.id)).toMatchObject({ flow: null });
  expect(await items.get(newest.item.id)).toMatchObject({ flow: null });
  const winner = (await items.get(same[0]!.item.id))!;
  expect(winner.flow?.entryReceiptId).toBe(same[0]!.operationId);
  const takeover = { ...winner.flow!, takenOver: { at: later, worktreePath: root } };
  await items.setFlowState(winner.id, takeover, "open", later);
  await engine.tick();
  expect(start.mock.calls.map(([arg]) => arg.item.id)).toEqual(same.map(({ item }) => item.id));
});

it("uses current flow errors without escalating items over unreachable problems", async () => {
  const { item } = await route("First invalid");
  await createEngine(deps({ project: async () => ({ root, settings: defaultFactorySettings(), flows: { delivery: { error: "Invalid workstream file" } } }) })).tick();
  expect(await items.get(item.id)).toMatchObject({ status: "escalated", flow: { awaiting: { reason: "Invalid workstream file" } } });
  const next = await route("Can start", "build");
  const invalid = (await items.get(item.id))!;
  await items.setFlowState(item.id, { ...invalid.flow!, takenOver: { at: initial, worktreePath: null } }, "open", initial);
  const load: EngineDeps["project"] = async () => ({ root, settings: defaultFactorySettings(), flows: { delivery: { flow,
    problems: [{ blockId: "verify", code: "COMMAND_MISSING", text: "Unreachable command" }] } } });
  await createEngine(deps({ project: load, start: async () => launched("start-stage") })).tick();
  expect(await items.get(next.item.id)).toMatchObject({ status: "working", flow: { block: "build" } });
});

it("does not start while paused or during Resume and allows only an already admitted launch to finish", async () => {
  const { item } = await route("Pause boundary", "verify");
  const start = vi.fn<NonNullable<EngineDeps["start"]>>(async () => launched("run-command"));
  const engine = createEngine(deps({ start }));
  await state.setPaused(projectId, true, initial);
  await engine.tick();
  expect(start).not.toHaveBeenCalled();
  const resumeId = (await state.prepareResumeId(projectId, "resume-1"))!;
  await state.beginResume(projectId, resumeId, later);
  await engine.tick();
  expect(start).not.toHaveBeenCalled();
  await engine.resume(projectId, resumeId);
  start.mockImplementationOnce(async () => {
    await state.setPaused(projectId, true, later);
    return launched("run-command");
  });
  await engine.tick();
  expect(start).toHaveBeenCalledTimes(1);
  expect(await state.isPaused(projectId)).toMatchObject({ paused: true });
  expect(await items.get(item.id)).toMatchObject({ flow: { pendingEffect: { started: true }, awaiting: { kind: "command" } } });
});

it("reconciles a held Retry and its time floor durably before reserving the next command", async () => {
  const { item } = await route("Held retry", "verify");
  const start = vi.fn<NonNullable<EngineDeps["start"]>>(async () => launched("run-command"));
  const engine = createEngine(deps({ start }));
  await engine.tick();
  await state.setPaused(projectId, true, initial);
  await engine.handle(item.id, { ...await effectOf(item.id), type: "command-result", exitCode: 1, durationMs: 42, timedOut: false });
  await engine.handle(item.id, { type: "retry", authorizationId: "owner-held-retry" });
  expect(await items.get(item.id)).toMatchObject({ status: "open", flow: { held: { reason: "paused" } } });
  now = later;
  await state.beginResume(projectId, (await state.prepareResumeId(projectId, "held-resume"))!, later);
  const restarted = createEngine(deps({ items: new WorkItems(namespace, { stateRoot: root }), start }));
  await restarted.tick();
  expect(start).toHaveBeenCalledTimes(1);
  expect(await state.isPaused(projectId)).toMatchObject({ paused: false, resume: null });
  expect(await items.get(item.id)).toMatchObject({ flow: { clockFrom: later, held: { reason: "paused" }, tries: { "delivery/verify": 1 } } });
  await restarted.tick();
  expect(start).toHaveBeenCalledTimes(2);
  expect(await items.get(item.id)).toMatchObject({ flow: { clockFrom: later, held: null, tries: { "delivery/verify": 1 } } });
});

it("ignores a command result from a replaced visit after restart and consumes Retry once", async () => {
  const { item } = await route("Replacement", "verify");
  const start = async () => launched("run-command");
  const engine = createEngine(deps({ start }));
  await engine.tick();
  const old = await effectOf(item.id);
  await engine.handle(item.id, { ...old, type: "command-result", exitCode: 1, timedOut: false, durationMs: 42 });
  const retry = { type: "retry", authorizationId: "owner-retry-1" } as const;
  await engine.handle(item.id, retry);
  await engine.tick();
  const current = await effectOf(item.id);
  expect(current).not.toEqual(old);
  const before = await items.get(item.id);
  const recovered = createEngine(deps({ items: new WorkItems(namespace, { stateRoot: root }), start }));
  await recovered.handle(item.id, { ...old, type: "command-result", exitCode: 0, timedOut: false, durationMs: 43 });
  await recovered.handle(item.id, retry);
  expect(await items.get(item.id)).toEqual(before);
  expect(await actions(item.id, "finished")).toHaveLength(1);
  expect(before?.flow?.tries).toEqual({ "delivery/verify": 1 });
});
