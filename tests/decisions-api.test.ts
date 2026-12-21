import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { addTasks, createRun } from "../src/shared/collab";
import { decisionLabels, type AppliedReceipt } from "../src/shared/decision-log";
import { resultChipText } from "../src/shared/command-result";
import { CommandResults } from "../src/worker/command-results";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { resolvePoint } from "../src/shared/jev";
import { currentVisit } from "../src/shared/work-items";
import { createAskDecision } from "../src/worker/ask-decision";
import { createDecisionEffects } from "../src/worker/decision-effects";
import { Decider } from "../src/worker/decisions";
import { createEngine, createStageObserver, stageExitCommand } from "../src/worker/engine";
import { FactoryState } from "../src/worker/factory-state";
import type { DecisionsQuery } from "../src/shared/views";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi, createApprovalReads } from "../src/worker/api";
import { createDecisionLog } from "../src/worker/decision-log";
import { createEvidenceStore, createUiCheck } from "../src/worker/evidence";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { Store } from "../src/worker/store";
import { WorkItems } from "../src/worker/work-items";

const now = new Date(2026, 11, 19, 12).toISOString();
const at = new Date(2026, 11, 19, 10).toISOString();
const retryAt = new Date(2026, 11, 19, 11).toISOString();
const first = { scope: { projectId: "first" } } satisfies DecisionsQuery;
const all = { scope: { allProjects: true } } satisfies DecisionsQuery;
const runId = "RDEADBEEF";
const taskId = "T1";

function receipt(n: number, patch: Partial<AppliedReceipt> = {}): AppliedReceipt {
  const point = patch.point ?? "review";
  const answer = patch.outcome === "no-answer" ? null : patch.answer ?? "pass";
  return { projectId: "first", decisionId: `d${n}`, itemId: null, runId: null, taskId: null, check: null, resolutionGeneration: null,
    commitSequence: n, revision: 1, at, point, question: `Is check ${n} ready?`, answer, ...decisionLabels(point, answer), score: answer ? 0.9 : null,
    note: null, latencyMs: n, outcome: "advice", effect: { kind: "none" }, ...patch };
}

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "decisions-api-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, "ns");
  const items = new WorkItems(dir, { stateRoot: root });
  const events = new EventLog(dir, { stateRoot: root });
  const writer = new FactoryWriter(items, events, () => now);
  const readEvents = vi.fn(async (projectId: string, since: string) => (await events.list({ scope: { projectId }, since })).events);
  const pending = new Map<string, AppliedReceipt>();
  const projects = ["first", "second"].map(id => ({ id, name: id, path: join(root, id), hostId: "local" }));
  for (const project of projects) await mkdir(join(project.path, ".conductor"), { recursive: true });
  const settings = defaultFactorySettings();
  const flows = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }]));
  const model = { enabled: true, model: "jev-latest", threshold: 0.85 };
  const disposable = () => ({ dispose() {} });
  const adapter = new OrcaAdapter({ api: { major: 1, minor: 9 },
    host: { has: () => true, async call<T>(method: string): Promise<T> {
      if (method === "project.list") return { projects } as T;
      if (method === "workspace.list") return { workspaces: [] } as T;
      throw new Error(`Unexpected host method: ${method}`);
    } },
    commands: { register: disposable }, events: { on: disposable }, hooks: { on: disposable },
    panels: { handle: disposable, post() {} }, storage: { get: async () => null, set: async () => {} },
    settings: { get: async () => null }, log() {},
  } satisfies OrcaWorker);
  const project = async (id: string) => {
    const p = projects.find(p => p.id === id);
    return p ? { root: p.path, settings, flows } : null;
  };
  const clock = () => Date.parse(now);
  async function boot() {
    const store = new Store(dir);
    await store.load();
    const ui = createUiCheck({ store, workItems: items, evidence: createEvidenceStore({ root: dir, clock: () => new Date(now), log: vi.fn() }),
      settings: async () => ({ root, settings }), clock, log: vi.fn(), eventLog: writer,
    } as unknown as Parameters<typeof createUiCheck>[0]);
    onTestFinished(() => ui.stop());
    const log = createDecisionLog({ stateRoot: root, clock, writer, onChange: () => {}, items, store, readSettings: async () => model,
      projects: async () => projects.map(p => p.id), events: readEvents,
      receipts: {
        pending: async projectId => [...pending.values()].filter(r => r.projectId === projectId),
        async complete(_projectId, id) { pending.delete(id); },
      },
    });
    const deps = { adapter, store, workItems: items, eventLog: events };
    const approvalReads = createApprovalReads(deps, { project, clock: () => now, uiCheckCards: ui.uiCheckCards, adviceFor: log.adviceFor });
    const api = createApi({ ...deps, approvalReads, decisionLog: log, settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [] });
    const record = async (...receipts: AppliedReceipt[]) => {
      for (const r of receipts) {
        pending.set(r.decisionId, r);
        expect(await log.record(r)).toMatchObject({ id: r.decisionId });
      }
    };
    return { api, log, record, store, events };
  }
  async function linkedItem() {
    const item = await items.create({ title: "Linked UI check", kind: "bug", source: "manual", projectId: "first", projectPath: projects[0].path }, at);
    const workstream = "development", block = "qa";
    const entered = step({ settings, flows, itemId: item.id, projectId: "first", at }, null,
      { type: "enter", receiptId: "seed", workstream, block, at });
    await items.setFlowState(item.id, { ...entered.state!, pendingEffect: null,
      awaiting: { kind: "stage-run", code: "stage-run", runId, at, reason: "QA" } },
    "working", at, { expectedRevision: 0, openVisit: { workstream, stage: block, runId } });
    return item.id;
  }
  return { boot, linkedItem, model, items, root, readEvents, writer, dir, settings, flows };
}

it("filters before paging and keeps history, scoped counts and all-outcome round trips with Jev off", async () => {
  const f = await fixture();
  const worker = await f.boot();
  const yesterday = new Date(2026, 11, 18, 18).toISOString();
  const decided = { kind: "exit", visitId: at, afterId: "next", revision: 1, startedRunId: null,
    before: { workstream: "development", block: "qa", stageRunId: runId } } as const;
  await worker.record(
    receipt(1, { at: yesterday }), receipt(2, { itemId: "gone-one", point: "exit", outcome: "decided", effect: decided }),
    receipt(3, { outcome: "sent-to-you", score: 0.71 }), receipt(4, { outcome: "no-answer" }),
    receipt(5, { itemId: "gone-two", point: "exit", outcome: "decided", effect: decided }), receipt(6, { at: retryAt }),
    receipt(7, { at: retryAt, projectId: "second" }), receipt(8, { at: retryAt, projectId: "second", outcome: "no-answer" }),
  );
  const page = await worker.api.decisions({ ...first, outcome: "decided", limit: 1 });
  expect(page).toMatchObject({ enabled: true, total: 2, rows: [{ id: "d5", revision: 1, pointLabel: "Stage exit", answerText: "Pass" }],
    counts: { day: "2026-12-19", decided: 2, adviceOnly: 1, sentToYou: 1, noAnswer: 1, undone: 0, undoable: 0 },
    roundTrips: [{ id: "d6", outcome: "advice" }, { id: "d5", outcome: "decided" }, { id: "d4", outcome: "no-answer" },
      { id: "d3", outcome: "sent-to-you", latencyMs: 3 }, { id: "d2", outcome: "decided" }],
  });
  expect(page.nextBefore).toEqual(expect.any(String));
  const next = await worker.api.decisions({ ...first, outcome: "decided", limit: 1, before: page.nextBefore! });
  expect(next).toMatchObject({ total: 2, nextBefore: null, rows: [{ id: "d2" }], counts: page.counts, roundTrips: page.roundTrips });
  expect((await worker.api.decisions({ ...first, since: retryAt })).rows.map(row => row.id)).toEqual(["d6"]);
  expect((await worker.api.decisions({ scope: { projectId: "second" } })).rows.map(row => row.id)).toEqual(["d8", "d7"]);
  expect(await worker.api.decisions(all)).toMatchObject({ total: 8, counts: { ...page.counts, adviceOnly: 2, noAnswer: 2 } });
  await expect(worker.api.decisions({} as DecisionsQuery)).rejects.toThrow();
  await expect(worker.api.decisions({ scope: { projectId: "first", allProjects: true } })).rejects.toThrow();

  const query = { ...first, outcome: "decided", limit: 1 } as const;
  f.model.enabled = false;
  const restarted = await f.boot();
  expect(await restarted.api.decisions(query)).toEqual({ ...page, enabled: false });
  f.model.enabled = true;
  f.model.model = "rules";
  expect(await restarted.api.decisions(query)).toEqual({ ...page, enabled: false });
});

it.each(["block", "exit"] as const)("projects a real %s cmdcheck receipt through the restarted command reader", async trigger => {
  const f = await fixture();
  const worker = await f.boot();
  const projectId = "first", workstream = "development";
  const root = join(f.root, projectId);
  const block = trigger === "exit" ? "rel" : "build";
  const command = trigger === "exit" ? "release" : "unit";
  const settings = f.settings;
  settings.commands = [{ id: command, name: "Check", line: "test", scope: null, timeoutMinutes: 1, judge: "jev" }];
  settings.jev = { enabled: true, model: "jev-latest" };
  settings.decisions.cmdcheck = { mode: "decide" };
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify(settings));
  const item = await f.items.create({ title: "Command check", kind: "bug", source: "manual", projectId }, at);
  const routed = await f.items.route(item.id, { origin: "intake", operationId: "route", projectId }, at, () => ({
    outcome: { outcome: "routed", target: { workstream, block }, via: "rule", reason: "Development" }, stage: block,
  }));
  await f.items.acknowledgeRoute(routed);
  const journal = new CommandResults(f.dir, () => Date.parse(now), f.root);
  const engine = createEngine({
    items: f.items, writer: f.writer, clock: () => at, state: new FactoryState(f.root, f.dir),
    project: async () => ({ root, settings, flows: f.flows }),
    decisions: {
      decider: new Decider({ resolveTeam: async () => null, baselineFor: async () => null }),
      effects: createDecisionEffects(), run: () => undefined, live: async () => true, record: worker.record,
      askDecision: createAskDecision({ resolvePoint, settings: () => settings, status: async () => ({ mode: "on" }),
        model: { ask: async () => ({ kind: "answer", choice: trigger === "block" ? "yes" : "no", score: 0.96 }) },
        now: () => Date.parse(at), byDecisionId: async () => null, log: vi.fn() }),
    },
    start: async ({ item, effect, project }) => {
      if (effect.type === "start-stage") return { kind: "stage", leadId: "lead", workspacePath: root, runId };
      const commandId = effect.type === "run-command" ? effect.command : stageExitCommand(item.flow, project)!;
      const run = effect.type === "evaluate-exit" ? effect.runId : currentVisit(item)?.runId;
      const context = { invocationId: `invocation-${effect.id}`, projectId, commandId, ...(run && { runId: run }),
        trigger: effect.type === "run-command" ? "block" as const : "exit" as const, actor: "conductor" as const, resultPolicy: "configured" as const };
      await journal.reserve(context);
      return { kind: "command", handle: { terminalId: "terminal", token: "token", line: "test", startedAt: Date.parse(at), timeoutMinutes: 1, context } };
    },
    observe: createStageObserver({ runs: worker.store, terminalAlive: async () => true, commands: {
      async poll(handle, _close, capture) {
        const result = { exitCode: 1, timedOut: false, durationMs: 2000, outputTail: capture ? "Check failed" : undefined };
        await journal.onFinished(handle.context!, result);
        return result;
      },
    } }),
  });
  await engine.tick();
  const stage = (await f.items.get(item.id))!.flow!.pendingEffect!;
  await engine.handle(item.id, { type: "stage-closed", effectId: stage.id, visit: stage.visit, runId, outcome: "done",
    by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Done", at });
  if (trigger === "block") {
    const exit = (await f.items.get(item.id))!.flow!.pendingEffect!;
    await engine.handle(item.id, { type: "exit-result", effectId: exit.id, visit: exit.visit, result: "pass", detail: "Passed" });
  }
  await engine.tick(); // launch
  await engine.tick(); // observe command and prepare question
  await engine.tick(); // ask
  await engine.tick(); // commit and publish
  f.model.enabled = false;
  const restarted = await f.boot();
  const [record] = await restarted.log.read(projectId);
  const last = await journal.lastResult(projectId, command);
  expect(last?.trigger).toBe(trigger);
  expect(last?.runId).toBe(trigger === "exit" ? runId : undefined);
  expect(record).toMatchObject({ outcome: "decided", runId: last?.runId ?? null, effect: { kind: "cmdcheck", before: { commandId: command } } });
  const view = await restarted.api.commands(first.scope);
  if (!view.ok) throw new Error(view.error.message);
  expect(resultChipText(view.commands[0].last)).toBe(`failed · Jev: ${trigger === "block" ? "pass" : "fail"} · 0.96`);
});

it("joins only the current named execution to a persisted command decision after disconnect", async () => {
  const f = await fixture();
  await writeFile(join(f.root, "first", ".conductor", "factory.json"), JSON.stringify({ version: 1,
    commands: [{ id: "unit", name: "Unit", line: "test", scope: null, timeoutMinutes: 1 }] }));
  const journal = new CommandResults(join(f.root, "ns"), () => Date.parse(now), f.root);
  const context = { projectId: "first", commandId: "unit", invocationId: "current", trigger: "block", actor: "conductor", resultPolicy: "exit-only" } as const;
  const result = { exitCode: null, timedOut: true, durationMs: 2000 };
  await journal.reserve(context);
  await journal.onFinished(context, result);
  const worker = await f.boot();
  const decision = (n: number, executionId: string, patch: Partial<AppliedReceipt> = {}) => receipt(n, {
    point: "cmdcheck", answer: "yes", score: 0.88, outcome: "decided",
    effect: { kind: "cmdcheck", visitId: at, afterId: "next", revision: 1, startedRunId: null,
      before: { workstream: "development", block: "test", commandId: "unit", executionId, exitCode: null } }, ...patch,
  });
  await worker.record(decision(1, "other"), decision(2, "current", { runId }), decision(3, "current", { projectId: "second" }),
    decision(5, "current", { outcome: "advice", effect: { kind: "none" } }),
    decision(6, "current", { effect: { kind: "cmdcheck", visitId: at, afterId: "next", revision: 1, startedRunId: null,
      before: { workstream: "development", block: "test", commandId: "different", executionId: "current", exitCode: null } } }));
  async function chip() {
    const { api } = await f.boot();
    const view = await api.commands(first.scope);
    if (!view.ok) throw new Error(view.error.message);
    return resultChipText(view.commands[0].last);
  }
  expect(await chip()).toBe("timed out · 2s");
  await worker.record(decision(4, "current"));
  f.model.enabled = false;
  expect(await chip()).toBe("timed out · Jev: pass · 0.88");
  expect(await worker.api.workstreamEditContext(first.scope)).toMatchObject({
    ok: true, commands: [{ id: "unit", last: { jev: { verdict: "pass", score: 0.88 } } }],
  });
  const file = join(f.root, "decisions", `${createHash("sha256").update("first").digest("hex")}.json`);
  const records = JSON.parse(await readFile(file, "utf8"));
  records.find((row: { id: string }) => row.id === "d4").undo = { state: "done", operationId: "undo", undoneAt: now };
  await writeFile(file, JSON.stringify(records));
  expect(await chip()).toBe("timed out · Jev: pass · 0.88");
  const views = () => Promise.all([worker.api.commands(first.scope), worker.api.workstreamEditContext(first.scope)]);
  const before = await views();
  await writeFile(file, "truncated");
  const unavailable = await views();
  for (const view of unavailable) {
    if (!view.ok) throw new Error(view.error.message);
    expect(view.verdictsUnavailable).toBe(true);
    expect(resultChipText(view.commands[0].last)).toBe("timed out · 2s");
    expect(view.commands[0]).toMatchObject({ id: "unit", name: "Unit", line: "test", usedBy: [] });
  }
  expect(unavailable[0]).toMatchObject({ ok: true, capabilities: before[0].ok && before[0].capabilities });
  await writeFile(file, JSON.stringify(records));
  expect(await views()).toEqual(before);
  const next = { ...context, invocationId: "next" };
  await journal.reserve(next);
  await journal.onFinished(next, result);
  expect(await chip()).toBe("timed out · 2s");
  await writeFile(join(f.dir, "command-results.json"), "truncated");
  for (const view of await views()) expect(view.ok).toBe(false);
});

it("projects multiple Activity decisions in one scoped snapshot despite a corrupt unrelated project", async () => {
  const f = await fixture();
  const worker = await f.boot();
  const itemId = await f.linkedItem();
  const effect = { kind: "exit", visitId: at, afterId: "next", revision: 1, startedRunId: null,
    before: { workstream: "development", block: "qa", stageRunId: runId } } as const;
  await worker.record(receipt(1, { itemId, point: "exit", effect, outcome: "decided" }),
    receipt(2, { itemId, point: "exit", effect, outcome: "decided", at: retryAt, revision: 2 }),
    receipt(3, { projectId: "second" }));
  const corruptFile = join(f.root, "decisions", `${createHash("sha256").update("second").digest("hex")}.json`);
  await writeFile(corruptFile, "truncated");
  const activity = await worker.api.events({ scope: first.scope });
  expect(activity.events).toEqual(expect.arrayContaining([
    expect.objectContaining({ undo: expect.objectContaining({ decisionId: "d1", revision: 1, state: "final", reason: "later-decision" }) }),
    expect.objectContaining({ undo: expect.objectContaining({ decisionId: "d2", revision: 2, state: "available" }) }),
  ]));
  expect(f.readEvents.mock.calls).toEqual([["first", at]]);
  f.model.enabled = false;
  const board = await worker.api.boardActivity({ projectId: "first", filter: "decision" });
  expect(board.hasDecisions).toBe(true);
  expect(board.rows.map(row => row.undo)).toEqual(activity.events.map(event => event.undo));
  const partial = await worker.api.boardActivity({ allProjects: true });
  expect(partial.unreadableProjects).toEqual(["second"]);
  expect(partial.rows.find(row => row.undo?.decisionId === "d2")?.undo?.state).toBe("available");
  expect(partial.rows.find(row => row.id === board.rows[0].id)?.text).toBe("Jev: Stage exit: Pass · 0.90");
  await expect(worker.api.boardActivity({ projectId: "second" })).rejects.toThrow("unreadable");

  const mixed = await worker.api.decisions(all);
  expect(mixed).toMatchObject({ total: 2, rows: [{ id: "d2" }, { id: "d1" }], unreadableProjects: ["second"] });
  const mixedActivity = await worker.api.events({ scope: all.scope });
  expect(mixedActivity.unreadableProjects).toEqual(["second"]);
  expect(mixedActivity.events.find(row => row.data?.decisionId === "d2")?.undo).toMatchObject({ state: "available" });
  const unreadableRow = mixedActivity.events.find(row => row.data?.decisionId === "d3");
  expect(unreadableRow).toMatchObject({ projectId: "second", action: "jev-advised" });
  expect(unreadableRow).not.toHaveProperty("undo");
  const second = { scope: { projectId: "second" } };
  await expect(worker.api.decisions(second)).rejects.toThrow("unreadable");
  await expect(worker.api.events(second)).rejects.toThrow("unreadable");
});

it("keeps an advice-only history readable without owner-gate evidence", async () => {
  const f = await fixture();
  const worker = await f.boot();
  const itemId = await f.linkedItem();
  await worker.record(receipt(1, { itemId }));
  f.readEvents.mockRejectedValue(new Error("Gate evidence unavailable"));
  expect(await worker.api.decisions(first)).toMatchObject({
    total: 1, rows: [{ id: "d1", outcome: "advice", undo: { state: "none" } }],
  });
});

it.each(["linked", "one-off"])("keeps %s approval-card advice scoped to the current UI-check attempt after restart", async kind => {
  const f = await fixture();
  const itemId = kind === "linked" ? await f.linkedItem() : null;
  const worker = await f.boot();
  const run = addTasks(createRun({ id: runId, leadAgentId: "lead", workspaceId: "ws", title: "QA", mode: "team", now: at }),
    [{ title: "Inspect the page", role: "qa" }], "lead", at).run;
  function waiting(task: typeof run.tasks[number], check: number, since: string): typeof task {
    return { ...task, state: "done", uiHighWater: check, uiCheck: { state: "waiting", check, since, evidenceCount: 0,
      role: "qa", resolutionGeneration: 0, undoneResolution: null, effective: "send-to-owner" } };
  }
  await worker.store.create({ ...run, projectId: "first", itemId: itemId ?? undefined, tasks: [waiting(run.tasks[0], 1, at)] });
  const attempt = { point: "uicheck", runId, taskId, itemId, resolutionGeneration: 1 } as const;
  await worker.record(receipt(1, { ...attempt, check: 1, note: "First attempt note" }));
  const reopened = await f.boot();
  const card = async () => {
    const { cards } = await reopened.api.approvals({ projectId: "first" });
    expect(cards).toHaveLength(1);
    return cards[0];
  };
  const [original] = await reopened.log.read("first");
  expect((await card()).advice).toMatchObject({ point: "uicheck", answer: "pass", score: 0.9, note: "First attempt note", eventId: original.eventId });
  await reopened.store.mutate(runId, current => ({ ...current, tasks: [waiting(current.tasks[0], 2, retryAt)] }));
  expect((await card()).advice).toBeNull();
  expect(await reopened.log.adviceFor("first", { runId, taskId, check: 1 }, "uicheck")).toBeNull();
  await reopened.record(receipt(2, { ...attempt, check: 2, at: retryAt, outcome: "sent-to-you", score: 0.71, note: "Retry note" }));
  const current = (await card()).advice;
  const [latest] = await reopened.log.read("first");
  expect(current).toMatchObject({ point: "uicheck", answer: "pass", score: 0.71, note: "Retry note", eventId: latest.eventId });
  expect(current?.text).toContain("0.85");
  expect(latest.eventId).not.toBe(original.eventId);
  expect((await reopened.api.decisions(first)).rows[0]).toMatchObject({ id: "d2", outcome: "sent-to-you", undo: { state: "none" } });
  await reopened.store.mutate(runId, current => ({ ...current, tasks: current.tasks.map(task => ({
    ...task, uiCheck: { ...task.uiCheck!, resolutionGeneration: 1 },
  })) }));
  expect(await reopened.log.adviceFor("first", { runId, taskId, check: 2 }, "uicheck")).toBeNull();
});

it("selects the latest answered advice for the item's current waiting visit", async () => {
  const f = await fixture();
  const itemId = await f.linkedItem();
  const worker = await f.boot();
  const setAwaiting = async (point: string, since: string) => {
    const { item, revision } = (await f.items.routeSnapshot(itemId))!;
    await f.items.setFlowState(itemId, { ...item.flow!, awaiting: { kind: "decision", code: "decision-sent-to-you",
      point, at: since, reason: "Waiting for a choice" } }, "waiting", since, { expectedRevision: revision });
  };
  await setAwaiting("plancheck", at);
  await worker.record(receipt(1, { itemId, point: "plancheck", note: "Old answer" }),
    receipt(2, { itemId, point: "plancheck", outcome: "sent-to-you", score: 0.71, note: "New answer" }),
    receipt(3, { itemId, point: "plancheck", outcome: "no-answer" }));
  const target = { itemId };
  expect(await worker.log.adviceFor("first", target, "plancheck")).toMatchObject({ score: 0.71, note: "New answer" });
  await setAwaiting("docscheck", retryAt);
  expect(await worker.log.adviceFor("first", target, "plancheck")).toBeNull();
  await setAwaiting("plancheck", retryAt);
  expect(await worker.log.adviceFor("first", target, "plancheck")).toBeNull();
});

it.each(["released", "pending"])("projects %s UI Undo without preview or undoable count after refresh and restart", async state => {
  const f = await fixture();
  const worker = await f.boot();
  const run = addTasks(createRun({ id: runId, leadAgentId: "lead", workspaceId: "ws", title: "QA", mode: "team", now: at }),
    [{ title: "Inspect the page", role: "qa" }], "lead", at).run;
  const task = run.tasks[0];
  const decision = receipt(1, { point: "uicheck", runId, taskId, check: 1, resolutionGeneration: 1, outcome: "decided", revision: 5,
    effect: { kind: "uicheck", visitId: at, afterId: "after", revision: 5, startedRunId: null,
      before: { state: "done", owner: "qa", result: null, holdId: "hold" } } });
  const resolution = { operationId: "resolve", resolutionId: "resolution", taskId, check: 1, resolutionGeneration: 1,
    actor: "jev", decisionId: decision.decisionId, verdict: "pass", original: task } as const;
  const ledger = { attempts: [], resolutions: [resolution], outbox: [] };
  await worker.store.create({ ...run, projectId: "first", uiLedger: ledger, tasks: [{ ...task, state: "done", uiHighWater: 1,
    uiCheck: { state: "passed", since: at, evidenceCount: 0, check: 1, role: "qa", resolutionGeneration: 1, undoneResolution: null } }] });
  await worker.record(decision);
  expect(await worker.api.decisions(first)).toMatchObject({ counts: { undoable: 1 }, rows: [{ undo: { state: "available" } }] });
  const release = { operationId: "grant", consumer: "next-stage", visit: at };
  await worker.store.mutate(runId, current => ({ ...current, uiLedger: state === "released"
    ? { ...ledger, resolutions: [{ ...resolution, release }], handoffs: [{ ...release, sources: [{ taskId, check: 1, resolutionGeneration: 1 }] }] }
    : { ...ledger, undo: { operationId: "undo", decisionId: decision.decisionId, taskId } } }));
  await worker.events.append({ kind: "conductor", action: "stage-started", text: "QA started",
    actor: "conductor", projectId: "first", runId }, at);
  const undo = state === "released"
    ? { state: "final", reason: "downstream-released",
      message: "Undo unavailable: this UI check or a later one already released dependent work or handed off the stage." }
    : { state: "pending-not-reopened", reason: null, message: "Undo pending: waiting for the tester to stop. The check has not reopened." };
  f.model.enabled = false;
  for (const { api, log, events } of [worker, await f.boot()]) {
    expect(await api.decisions(first)).toMatchObject({ enabled: false, counts: { undoable: 0, undone: 0 },
      rows: [{ id: decision.decisionId, revision: 5, undo: { ...undo, preview: null, until: null } }] });
    const [row] = await log.read("first");
    const { events: activity } = await events.list({ scope: first.scope, runId });
    const saved = activity.find(event => event.id === row.eventId)!;
    expect(saved).toMatchObject({ action: "jev-decided", actor: "jev", data: { decisionId: decision.decisionId, revision: 5 } });
    expect(saved).not.toHaveProperty("undo");
    const projected = await api.events({ scope: first.scope, runId });
    expect(projected.events.find(event => event.id === row.eventId)).toEqual({
      ...saved, undo: { decisionId: decision.decisionId, revision: 5, ...undo },
    });
    expect(projected.events.find(event => event.action === "stage-started")).toEqual(activity.find(event => event.action === "stage-started"));
  }
});
