import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createRun, endRun, upsertMember } from "../src/shared/collab";
import { step } from "../src/shared/engine";
import { defaultFactorySettings, type FactorySettings } from "../src/shared/factory-settings";
import { FlowSchema } from "../src/shared/workstream-flow";
import { ApprovalJournal } from "../src/worker/approvals-log";
import { createApprovalOwnerActions } from "../src/worker/approval-owner-actions";
import { ApprovalService } from "../src/worker/approvals";
import { createEngine, createStageObserver } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createGateService } from "../src/worker/gates";
import { quietNow } from "../src/worker/start-hold";
import { createStallWatch } from "../src/worker/stall-watch";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";
import { createRoleStartCheck, roleWaitTiming } from "../src/worker/role-start-check";
import { CommandResults, createRoleCommandAdmission } from "../src/worker/command-results";
import { CommandRunner } from "../src/worker/commands";
import { readFactorySettings } from "../src/worker/factory-settings";
import { addTasks } from "../src/shared/collab";

const projectId = "repo";
const workstream = "delivery";
const runId = "R00000001";
const leadId = "lead-1";
const base = Date.parse("2026-12-01T12:00:00.000Z");
const flow = FlowSchema.parse({ version: 1, name: "Delivery", color: "#123456", blocks: [
  { x: 0, y: 0, id: "start", kind: "start", title: "Start", sub: "" },
  { x: 0, y: 0, id: "team", kind: "team", title: "Build", team: "builder", skills: [], exit: { by: "checks" } },
  { x: 0, y: 0, id: "end", kind: "end", title: "End", sub: "" },
], links: [
  { id: "begin", from: "start", to: "team", on: "next" },
  { id: "done", from: "team", to: "end", on: "next" },
] });
let root: string;
let dir: string;
let now: string;
let items: WorkItems;
let runs: Store;
let events: EventLog;
let state: FactoryState;
let itemId: string;
let delivered: boolean;
let settings: FactorySettings;
const sendIfIdle = vi.fn(async (_id: string, _prompt: string) => delivered);
const readScreen = vi.fn(async (_id: string): Promise<string[]> => ["unchanged output"]);
const readChat = vi.fn(async (_id: string): Promise<string | null> => null);
const log = vi.fn<(message: string) => void>();

function watch() {
  return createStallWatch({ dir, items, runs, events, state, settings: async () => settings.stallWatch,
    adapter: { readScreen, sendIfIdle }, readChat, clock: () => now, log });
}

beforeEach(async () => {
  root = await mkdtemp(join(await realpath(tmpdir()), "conductor-stall-watch-"));
  dir = join(root, "worker");
  now = new Date(base).toISOString();
  settings = defaultFactorySettings();
  settings.stallWatch = { enabled: true, silentMinutes: 5, maxNudges: 2 };
  delivered = true;
  sendIfIdle.mockClear();
  readScreen.mockReset().mockResolvedValue(["unchanged output"]);
  readChat.mockReset().mockResolvedValue(null);
  log.mockClear();
  items = new WorkItems(dir, { stateRoot: root });
  runs = new Store(dir);
  await runs.load();
  events = new EventLog(dir, { stateRoot: root });
  const writer = new FactoryWriter(items, events, () => now);
  state = new FactoryState(root, dir, { items, writer });
  const item = await items.create({ title: "Fix the import timeout", projectId, kind: "bug", source: "manual" }, now);
  itemId = item.id;
  const project = { root, settings, flows: { [workstream]: { flow } } };
  const entered = step({ ...project, itemId, projectId, at: now }, null,
    { type: "enter", receiptId: "entry", workstream, block: "team", at: now });
  await items.setFlowState(itemId, entered.state, entered.status, now,
    { expectedRevision: 0, openVisit: { workstream, stage: "team" } });
  const engine = createEngine({ items, writer, state, project: async () => project, clock: () => now,
    start: async () => ({ kind: "stage", leadId, runId, workspacePath: root }) });
  await engine.tick();
  await runs.create(createRun({ id: runId, leadAgentId: leadId, workspaceId: "workspace", mode: "team", title: "Build",
    factoryLink: { itemId, projectId, workstream, block: "team", reworkRound: 1 }, now }));
});
afterEach(async () => { await rm(root, { force: true, recursive: true }); });

async function advance(tick: () => Promise<void>, minutes: number) {
  for (let i = 0; i < minutes; i++) {
    now = new Date(Date.parse(now) + 60_000).toISOString();
    await tick();
  }
}
async function stallEvents() {
  return (await events.list({ itemId })).events.filter((row) => row.action === "stall-nudged" ||
    (row.action === "escalated" && row.data?.code === "stalled"));
}

it.each([false, true])("preserves the silence budget across overlapping role waits and restart (member progress=%s)", async (progress) => {
  const minute = 60_000;
  const roles = await runs.mutate(runId, run => ({ ...addTasks(run, [
    { title: "Review", role: "review" }, { title: "Test", role: "qa" },
  ], "lead", now).run, roleStart: {
    review: { kind: "condition", check: "command", text: "ready", command: "verify" },
    qa: { kind: "condition", check: "command", text: "ready", command: "verify" },
  } }));
  await runs.mutate(runId, run => upsertMember(run, { role: "Builder", agentId: "member-terminal", title: "Builder", task: "Build" }, now));
  let output = "working";
  readScreen.mockImplementation(async id => id === "member-terminal" ? [output] : ["lead"]);
  await mkdir(join(root, ".conductor"));
  settings.commands.push({ id: "verify", name: "Verify", line: "true", timeoutMinutes: 10, scope: null });
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify(settings));
  const journal = new CommandResults(dir, () => Date.parse(now), root, undefined, { bootstrap: async () => true });
  await journal.initialize();
  const runInTerminal = vi.fn(async () => { throw new Error("Role WAIT must not launch"); });
  const runner = new CommandRunner({ runInTerminal, readTerminal: async () => [], terminalAlive: async () => false,
    closeTerminal: async () => {} }, () => Date.parse(now), journal);
  const admit = createRoleCommandAdmission(items, journal, runner, true);
  const commands = Object.assign(runner, { startAdmittedRole: async (...args: Parameters<typeof admit>) => {
    const claim = "claim" in args[0] ? args[0].claim : undefined;
    if (claim?.kind === "role" && !runs.get(runId)?.startReleased?.includes(claim.role)) {
      return items.withFlowLock(async () => admit(...args));
    }
    return admit(...args);
  } });
  const checks = () => createRoleStartCheck({ store: runs, now: () => Date.parse(now), advance: async () => {},
    settings: readFactorySettings, commands });
  const location = { path: root, projectRoot: root };
  let tick = watch();
  await tick();
  await advance(tick, 3);
  await items.withFlowLock(async () => { await checks().evaluate(roles, "review", location); });
  await advance(tick, 2);
  await items.withFlowLock(async () => { await checks().evaluate(roles, "qa", location); });
  await advance(tick, 12);
  runs = new Store(dir);
  await runs.load();
  tick = watch();
  await tick();
  await runs.mutate(runId, run => ({ ...run, startReleased: ["review"] }));
  await checks().poll(runs.get(runId)!, location);
  await advance(tick, 2);
  if (progress) output = "member produced a result";
  await advance(tick, 1);
  expect(await stallEvents()).toEqual([]);
  await runs.mutate(runId, run => ({ ...run, startReleased: ["review", "qa"] }));
  await checks().poll(runs.get(runId)!, location);
  expect(roleWaitTiming(runs.get(runId)!, base, base + 20 * minute)).toEqual({ waiting: false, excludedMs: 17 * minute });
  expect(runInTerminal).not.toHaveBeenCalled();
  const remaining = progress ? 5 : 2;
  await advance(tick, remaining - 1);
  expect(sendIfIdle).not.toHaveBeenCalled();
  await advance(tick, 1);
  expect(sendIfIdle).toHaveBeenCalledTimes(1);
  await advance(tick, 10);
  expect(await items.get(itemId)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "stalled" } } });
});

it("does not reset the stage's silence clock when a manual command fails on the same run", async () => {
  const tick = watch();
  await tick();
  await advance(tick, 4);
  const before = await items.get(itemId);
  for (const action of ["started", "finished"] as const) {
    await events.append({ kind: "command", action, actor: "user", projectId, itemId, runId, text: "Manual command", data: {
      trigger: "manual", commandId: "verify", from: "runs", invocationId: "manual-a",
      ...(action === "finished" && { outcome: "failed", exitCode: 1, durationMs: 25 }),
    } }, now);
  }
  expect(sendIfIdle).not.toHaveBeenCalled();
  await advance(tick, 1);
  const rows = await stallEvents();
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ action: "stall-nudged", at: new Date(base + 5 * 60_000).toISOString(), runId });
  expect(sendIfIdle).toHaveBeenCalledTimes(1);
  expect(await items.get(itemId)).toEqual(before);
});

it("nudges at each silent window and escalates once at the third, without counting its own activity", async () => {
  const tick = watch();
  await tick();
  await advance(tick, 5);
  expect(sendIfIdle).toHaveBeenCalledTimes(1);
  expect(sendIfIdle.mock.calls[0]?.[0]).toBe(leadId);
  await advance(tick, 5);
  expect(sendIfIdle).toHaveBeenCalledTimes(2);
  await advance(tick, 5);
  expect(await items.get(itemId)).toMatchObject({ status: "escalated", flow: { awaiting: { kind: "escalation", code: "stalled" } } });
  await advance(tick, 2);
  const rows = await stallEvents();
  expect(rows.filter((row) => row.action === "stall-nudged")).toHaveLength(2);
  expect(rows.filter((row) => row.action === "escalated")).toHaveLength(1);
});

it("retries an undelivered nudge and preserves its episode across a restart", async () => {
  let tick = watch();
  await tick();
  delivered = false;
  await advance(tick, 5);
  expect(await stallEvents()).toHaveLength(0);
  delivered = true;
  await advance(tick, 1);
  expect((await stallEvents()).filter((row) => row.action === "stall-nudged")).toHaveLength(1);
  tick = watch();
  await tick();
  expect((await stallEvents()).filter((row) => row.action === "stall-nudged")).toHaveLength(1);
  await advance(tick, 4);
  expect((await stallEvents()).filter((row) => row.action === "stall-nudged")).toHaveLength(2);
});

it("escalates on the deadline even when a busy lead never accepts a nudge", async () => {
  delivered = false;
  const tick = watch();
  await tick();
  await advance(tick, 15);
  const item = await items.get(itemId);
  expect(item).toMatchObject({ status: "escalated", flow: { awaiting: { code: "stalled", reason: expect.stringMatching(/busy/i) } } });
  expect((await stallEvents()).filter((row) => row.action === "stall-nudged")).toHaveLength(0);
});

it("starts a distinct episode on progress and emits nudge one once in each", async () => {
  const tick = watch();
  await tick();
  await advance(tick, 5);
  await runs.mutate(runId, (run) => ({ ...run, claims: [...run.claims, { path: "src/fix.ts", agentId: leadId, role: "lead", at: now }] }));
  await advance(tick, 1);
  await advance(tick, 5);
  await tick();
  const rows = (await stallEvents()).filter((row) => row.action === "stall-nudged");
  expect(rows).toHaveLength(2);
  expect(rows.map((row) => row.data?.nudge)).toEqual([1, 1]);
});

it("recovers a delivered nudge if event persistence fails without sending it twice", async () => {
  const append = events.appendOnce.bind(events);
  let interrupted = false;
  vi.spyOn(events, "appendOnce").mockImplementation(async (...args) => {
    if (!interrupted && args[1].action === "stall-nudged") {
      interrupted = true;
      throw new Error("event write interrupted");
    }
    return append(...args);
  });
  let tick = watch();
  await tick();
  await advance(tick, 4);
  now = new Date(Date.parse(now) + 60_000).toISOString();
  await expect(tick()).rejects.toThrow("event write interrupted");
  expect(sendIfIdle).toHaveBeenCalledTimes(1);
  tick = watch();
  await tick();
  expect(sendIfIdle).toHaveBeenCalledTimes(1);
  expect((await stallEvents()).filter((row) => row.action === "stall-nudged")).toHaveLength(1);
});

it("resets silence when visible output changes but ignores changing spinner and timer rows", async () => {
  let output = "first output";
  readScreen.mockImplementation(async () => [output, `✽ Working ${now}`, `Running ${Math.floor(Date.parse(now) / 1000) % 60}s`]);
  const tick = watch();
  await tick();
  await advance(tick, 4);
  output = "second output";
  await advance(tick, 1);
  expect(sendIfIdle).not.toHaveBeenCalled();
  await advance(tick, 5);
  expect(sendIfIdle).toHaveBeenCalledTimes(1);
  await advance(tick, 10);
  expect(await items.get(itemId)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "stalled" } } });
});

it.each([false, true])("ignores wrapped nudge echoes with adjacent genuine progress=%s", async (progress) => {
  let adjacent = "Existing lead output";
  readScreen.mockImplementation(async () => [
    "First existing row",
    ...(sendIfIdle.mock.calls.at(-1)?.[1].match(/.{1,25}/g) ?? []),
    adjacent,
  ]);
  const tick = watch();
  await tick();
  await advance(tick, 5);
  if (progress) {
    adjacent = "Genuine progress adjacent to the echo";
    await advance(tick, 5);
    expect(sendIfIdle).toHaveBeenCalledTimes(1);
    await advance(tick, 1);
    expect(sendIfIdle.mock.calls.map(([, prompt]) => prompt.match(/nudge \d+/)?.[0])).toEqual(["nudge 1", "nudge 1"]);
  } else {
    await advance(tick, 10);
    expect(sendIfIdle.mock.calls.map(([, prompt]) => prompt.match(/nudge \d+/)?.[0])).toEqual(["nudge 1", "nudge 2"]);
    expect((await stallEvents()).map(({ action }) => action)).toEqual(["escalated", "stall-nudged", "stall-nudged"]);
  }
});

it("records an unreadable screen once and still escalates on board silence", async () => {
  readScreen.mockRejectedValue(new Error("screen unavailable"));
  const tick = watch();
  await tick();
  await advance(tick, 15);
  expect(log).toHaveBeenCalledTimes(1);
  expect(await items.get(itemId)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "stalled" } } });
});

it("does not watch disabled projects or items awaiting an owner", async () => {
  const tick = watch();
  settings.stallWatch.enabled = false;
  await tick();
  await advance(tick, 10);
  settings.stallWatch.enabled = true;
  const item = (await items.get(itemId))!;
  await items.setFlowState(itemId, { ...item.flow!, awaiting: { kind: "gate", code: "gate-waiting", reason: "Owner review", at: now } }, "needs", now);
  await advance(tick, 10);
  expect(sendIfIdle).not.toHaveBeenCalled();
  expect(await stallEvents()).toHaveLength(0);
});

it.each([
  ["escalated", "escalation", "stage-time"],
  ["taken over", "stage-run", "stage-run"],
  ["running command", "command", "command"],
  ["PR checks", "checks", "checks"],
  ["held for owner", "decision", "decision-held"],
  ["replacement pending", "stage-run", "stage-run"],
] as const)("leaves %s outside stall watch even when the previous run stays active", async (skip, kind, code) => {
  const tick = watch();
  await tick();
  await advance(tick, 3);
  const item = (await items.get(itemId))!;
  const flow = item.flow!;
  await items.setFlowState(itemId, { ...flow, awaiting: {
    kind, code, reason: skip, at: now, runId,
    ...(code === "decision-held" && { point: "stuck", continuation: { kind: "same-stage" as const, target: { workstream, block: "team" } } }),
  }, ...(skip === "taken over" && { takenOver: { at: now, worktreePath: root } }),
  ...(skip === "replacement pending" && { replacement: { id: "replacement", visit: flow.visit!, predecessorLeadId: leadId,
    predecessorRunId: runId, successorRunId: "R00000002", cause: "limit", origin: "auto",
    to: { agent: "claude", model: "sonnet", effort: null }, state: "pending", at: now } }),
  }, skip === "escalated" ? "escalated" : "waiting", now);
  await advance(tick, 20);
  expect(sendIfIdle).not.toHaveBeenCalled();
  expect(await stallEvents()).toHaveLength(0);
});

it("fences an interrupted delivery with unknown acceptance instead of sending it again", async () => {
  sendIfIdle.mockRejectedValueOnce(new Error("delivery acceptance lost"));
  let tick = watch();
  await tick();
  await advance(tick, 4);
  await expect(advance(tick, 1)).rejects.toThrow("delivery acceptance lost");
  tick = watch();
  await tick();
  await advance(tick, 10);
  expect(sendIfIdle.mock.calls.map(([, prompt]) => prompt.match(/nudge \d+/)?.[0])).toEqual(["nudge 1", "nudge 2"]);
  expect((await stallEvents()).map(({ action, data }) => [action, data?.nudge])).toEqual([["escalated", undefined], ["stall-nudged", 2]]);
  expect(await items.get(itemId)).toMatchObject({ flow: { awaiting: { reason: "No progress for 15 min; lead remained busy, 1 nudge delivered." } } });
});

it("does not accumulate silence while a lead is restarting or waiting for a model reset", async () => {
  const tick = watch();
  await tick();
  await advance(tick, 3);
  await runs.mutate(runId, (run) => ({ ...run, restarting: true }));
  await advance(tick, 7);
  await runs.mutate(runId, (run) => ({ ...run, restarting: false,
    limitWait: [{ agentId: leadId, modelKey: "provider/model", until: new Date(base + 60 * 60_000).toISOString() }] }));
  now = new Date(Date.parse(now) + 30 * 60_000).toISOString();
  await tick();
  await runs.mutate(runId, (run) => ({ ...run, limitWait: [] }));
  await advance(tick, 1);
  expect(sendIfIdle).not.toHaveBeenCalled();
  expect(await stallEvents()).toHaveLength(0);
});

it("excludes a two-hour pause and ten-hour worker stop from the silence window", async () => {
  const tick = watch();
  await tick();
  await advance(tick, 3);
  await state.setPaused(projectId, true, now);
  now = new Date(Date.parse(now) + 2 * 60 * 60_000).toISOString();
  await tick();
  await state.setPaused(projectId, false, now);
  await advance(tick, 1);
  expect(sendIfIdle).not.toHaveBeenCalled();
  now = new Date(Date.parse(now) + 10 * 60 * 60_000).toISOString();
  await tick();
  expect(sendIfIdle).not.toHaveBeenCalled();
  await advance(tick, 2);
  expect(sendIfIdle).toHaveBeenCalledTimes(1);
});

it.each([["omp-terminal", false], ["structured-agent-session-chat", true]] as const)(
  "counts genuine %s output as progress, not the nudge echo or a timestamp update", async (memberId, chat) => {
    await runs.mutate(runId, (run) => upsertMember(run, { role: "Builder", agentId: memberId, title: "Builder", task: "Build" }, now));
    let output = "Working on result";
    readScreen.mockImplementation(async (id) => id === memberId ? [output] : ["Lead output", ...(sendIfIdle.mock.calls.at(-1)?.slice(1) ?? [])]);
    readChat.mockImplementation(async (id) => id === memberId ? output : null);
    const tick = watch();
    await tick();
    await advance(tick, 5);
    expect(sendIfIdle).toHaveBeenCalledTimes(1);
    output = "New result found";
    await advance(tick, 1);
    await runs.mutate(runId, (run) => ({ ...run, updatedAt: new Date(Date.parse(now) + 1000).toISOString() }));
    await advance(tick, 10);
    expect((await stallEvents()).map((row) => row.data?.nudge)).toEqual([2, 1, 1]);
    expect((chat ? readChat : readScreen).mock.calls.some(([id]) => id === memberId)).toBe(true);
    expect((chat ? readScreen : readChat).mock.calls.some(([id]) => id === memberId)).toBe(false);
  },
);

it("continues stall watch inside quiet hours and prunes a run after it closes", async () => {
  now = new Date(2026, 11, 1, 23).toISOString();
  settings.quietHours = { enabled: true, from: "22:00", to: "07:00" };
  expect((await quietNow({ quietHours: settings.quietHours }, projectId, new Date(now))).active).toBe(true);
  const tick = watch();
  await tick();
  await advance(tick, 15);
  expect(await items.get(itemId)).toMatchObject({ status: "escalated", flow: { awaiting: { code: "stalled", reason: "No progress for 15 min; 2 nudges got no answer." } } });
  await runs.mutate(runId, (run) => endRun(run, { endReason: "lead-closed", now, lead: { outcome: "done", note: "Check passed" } }));
  const writer = new FactoryWriter(items, events, () => now);
  const engine = createEngine({ items, writer, state, project: async () => ({ root, settings, flows: { [workstream]: { flow } } }),
    clock: () => now, observe: createStageObserver({ runs, terminalAlive: async () => true }) });
  await engine.tick();
  expect(await items.get(itemId)).not.toMatchObject({ status: "escalated" });
  expect((await events.list({ itemId })).events).toContainEqual(expect.objectContaining({
    kind: "team", action: "finished", meta: "Arrived after stall watch escalated; the escalation was cleared.",
  }));
  await tick();
  await advance(tick, 5);
  expect(await stallEvents()).toHaveLength(3);
});

it("refuses Retry on a stall but allows owner Take over through the real action", async () => {
  const tick = watch();
  await tick();
  await advance(tick, 15);
  const item = (await items.get(itemId))!;
  const at = item.flow!.awaiting!.at;
  const writer = new FactoryWriter(items, events, () => now);
  const project = async () => ({ root, settings, flows: { [workstream]: { flow } } });
  const approvals = new ApprovalService(dir, { stateRoot: root, writer, clock: () => now,
    openVisit: async () => item.visits.at(-1)!.at });
  const gates = createGateService({ items, state, writer, approvals, project, clock: () => now });
  const owner = { operationId: "owner-takes-stalled", projectId, principal: { type: "owner", via: "panel", osUser: "owner" } } as const;
  await expect(gates.retry({ itemId, workstream, block: "team", visit: item.flow!.visit!, visitAt: item.visits.at(-1)!.at,
    escalatedAt: at }, owner)).rejects.toMatchObject({ code: "APPROVAL_SCOPE_MISMATCH" });
  const engine = createEngine({ items, writer, state, project, clock: () => now });
  const close = vi.fn(async () => {});
  const actions = createApprovalOwnerActions({ journal: new ApprovalJournal(dir, root), items, store: runs, gates, engine, events,
    clock: () => now, routing: { routeOwner: async () => { throw new Error("Take over should not route the item"); } },
    terminals: { alive: async () => true, close } });
  const request = { name: "take-over", cardId: "stall-card", revision: at, projectId, itemId, awaitingAt: at, runId } as const;
  expect(await actions.perform(request, owner)).toMatchObject({ ok: true, worktreePath: root });
  expect(await items.get(itemId)).toMatchObject({ status: "needs", flow: { takenOver: { worktreePath: root } } });
  expect(runs.get(runId)).toMatchObject({ status: "closed", endReason: "taken-over" });
  expect(close.mock.calls).toEqual([[leadId]]);
});
