import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { addTasks, createRun, endRun, finishMember, upsertMember } from "../src/shared/collab";
import { effectiveFallback } from "../src/shared/decision-fallbacks";
import { defaultFactorySettings, resolveM6Settings } from "../src/shared/factory-settings";
import { resolvePoint, type JevQuestion, type JevResult } from "../src/shared/jev";
import { JEV_POINTS } from "../src/shared/jev-points";
import { TeamSchema } from "../src/shared/team";
import { FlowSchema } from "../src/shared/workstream-flow";
import { currentVisit } from "../src/shared/work-items";
import { OrcaAdapter, type OrcaWorker } from "../src/worker/adapter";
import { createApi, createApprovalReads } from "../src/worker/api";
import { createAskDecision } from "../src/worker/ask-decision";
import * as atomic from "../src/worker/atomic-write";
import { advance, handleShim, initCollaboration } from "../src/worker/collab";
import { CommandResults } from "../src/worker/command-results";
import { CommandRunner } from "../src/worker/commands";
import { createDecisionEffects } from "../src/worker/decision-effects";
import { createDecisionLog } from "../src/worker/decision-log";
import { Decider } from "../src/worker/decisions";
import { createEngine, createStageObserver, type EngineDeps } from "../src/worker/engine";
import { createEvidenceStore, createEvidenceSweeper, createUiCheck } from "../src/worker/evidence";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createRouting } from "../src/worker/routing";
import { Store } from "../src/worker/store";
import { createUiCheckDecision } from "../src/worker/ui-check-decision";
import { WorkItems } from "../src/worker/work-items";
import { listWorkstreamFlows } from "../src/worker/workstream-flows";

const projectId = "project", qaRun = "RDEADBEEF", nextRun = "RDEADBEEE";
const initial = "2026-03-08T06:00:00.000Z";
const firstDecision = `uicheck:${qaRun}:T1:1:1`;
const trustedHost = (root: string) => {
  const owner = { id: projectId, name: "Project", path: root, hostId: "local" };
  return { host: { has: () => false, call: async (method: string) => method === "project.list" ? { projects: [owner] }
    : method === "workspace.list" ? { workspaces: [{ ...owner, id: "ws", projectId, kind: "worktree" }] } : {} }, log: vi.fn() } as unknown as OrcaWorker;
};

async function fixture({ nextStage = false, tester = false } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "jev-integration-")));
  onTestFinished(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await rm(root, { force: true, recursive: true }); });
  const dir = join(root, "ns"), flows = join(root, ".conductor", "workstreams"), shot = join(root, "shot.png");
  let time = Date.parse(initial);
  vi.setSystemTime(new Date(time));
  const now = () => time, clock = () => new Date(time).toISOString();
  const settings = defaultFactorySettings();
  settings.jev = { enabled: true, model: "jev-latest" };
  if (tester) {
    settings.commands = [{ id: "verify", name: "Verify", line: "test", timeoutMinutes: 1, scope: null }];
    settings.uitest = { ...resolveM6Settings(settings).uitest, testers: [{ kind: "command", id: "verify", on: true }] };
  }
  const graph = FlowSchema.parse({ version: 1, name: "Integration", color: "#60a5fa", blocks: [
    { id: "in", kind: "start", title: "Intake", sub: "Request", x: 0, y: 0 },
    { id: "qa", kind: "team", title: "QA", team: "integration", skills: [], exit: { by: "checks-then-jev" }, x: 1, y: 0 },
    ...(nextStage ? [{ id: "next", kind: "team", title: "Next", team: "integration", skills: [], exit: { by: "lead" }, x: 2, y: 0 }] : []),
    { id: "gate", kind: "gate", purpose: "release", who: "owner", title: "Release gate", x: 3, y: 0 },
    { id: "done", kind: "end", title: "Done", sub: "Closed", x: 4, y: 0 },
  ], links: [{ id: "begin", from: "in", to: "qa", on: "next" }, { id: "handoff", from: "qa", to: nextStage ? "next" : "gate", on: "next" },
    ...(nextStage ? [{ id: "review", from: "next", to: "gate", on: "next" }] : []), { id: "finish", from: "gate", to: "done", on: "approved" }] });
  const project = { root, settings, flows: { build: { flow: graph } } };
  const decisionSettings = async (_id: string, point?: typeof JEV_POINTS[number]) => ({
    enabled: settings.jev!.enabled ?? false, model: settings.jev!.model ?? "rules",
    threshold: resolvePoint(point ?? "route", settings).threshold,
  });
  const team = TeamSchema.parse({ version: 2, name: "Integration", lead: { agent: "omp" }, mode: "team",
    roles: [{ name: "qa", agent: "omp", ui: { on: true, testers: [tester ? "verify" : "orca-browser"] } }, { name: "dev", agent: "omp" }] });
  const adapter = new OrcaAdapter(trustedHost(root), "/fake/orca");
  const send = vi.spyOn(adapter, "send").mockResolvedValue(true);
  vi.spyOn(adapter, "stateOf").mockReturnValue("done");
  vi.spyOn(adapter, "isIdle").mockReturnValue(true);
  const workItems = new WorkItems(dir, { stateRoot: root });
  const events = new EventLog(dir, { stateRoot: root });
  const writer = new FactoryWriter(workItems, events, clock);
  const terminals = new Set<string>();
  const host = {
    runInTerminal: vi.fn(async (_cwd: string, line: string) => {
      const token = line.match(/'([\da-f-]{36})'$/)![1]!;
      terminals.add(token);
      return token;
    }),
    terminalStatus: async (handle: string) => terminals.has(handle) ? { handle, verdict: "live", worktreePath: root, incarnationId: handle } : null,
    terminalAlive: async (handle: string) => terminals.has(handle),
    readTerminal: vi.fn(async (handle: string) => [`[conductor:cmd:${handle}] exit 2`]),
    closeTerminal: vi.fn(async (handle: string) => { terminals.delete(handle); }),
  };
  const app = { ready: () => true, ensure: async () => ({ state: "not-managed" as const }), release: async () => {}, poll: async () => {} };
  const ask = vi.fn(async (question: JevQuestion): Promise<JevResult> => ({ kind: "answer", score: 0.94,
    choice: question.point === "route" ? "build/qa" : "pass" }));
  const status = vi.fn(async () => ({ mode: "on" as const }));
  const selection = { ok: true as const, root, projectId };
  const projects = [projectId];
  const evidence = createEvidenceStore({ root: dir, clock: () => new Date(time), log: vi.fn() });
  let store: Store, service: ReturnType<typeof createUiCheck>, engine: ReturnType<typeof createEngine>;
  let log: ReturnType<typeof createDecisionLog>, routing: ReturnType<typeof createRouting>, api: ReturnType<typeof createApi>;
  let seam: ReturnType<typeof createAskDecision>;
  let archiveSweep: ReturnType<typeof createEvidenceSweeper>;
  const qa = () => store.get(qaRun)!;
  async function seedRun(link?: { itemId: string; block: string; visitAt: string; round: number }) {
    const id = link?.block === "next" ? nextRun : qaRun;
    await store.setLead({ terminalId: "lead", workspaceId: "ws", path: root, projectId, projectName: "Project", team,
      source: { kind: "inline" }, mode: null, locked: "team", roles: [], brief: null, agentSessionId: null, createdAt: initial, endedAt: null });
    let run = { ...createRun({ id, leadAgentId: "lead", workspaceId: "ws", title: "Integration", mode: "team", now: clock() }), projectId,
      ...(link && { itemId: link.itemId, workstream: "build", block: link.block, reworkRound: link.round, factoryVisit: { blockId: link.block, visitAt: link.visitAt } }) };
    if (id === qaRun) {
      await store.setMember({ terminalId: "qa", leadTerminalId: "lead", role: "qa", agent: "omp", title: "QA", createdAt: initial,
        launchedFor: { runId: id, runCreatedAt: run.createdAt, leadCreatedAt: initial, launchId: "launch-qa" }, uiLaunch: true });
      run = { ...run, ...upsertMember(run, { role: "qa", agentId: "qa", title: "QA", task: "Test" }, clock()) };
      run = { ...run, ...addTasks(run, [{ title: "Test the page", role: "qa", files: ["page"] }], "lead", clock()).run };
    }
    await store.create(run);
    return id;
  }
  const start = vi.fn<NonNullable<EngineDeps["start"]>>(async ({ item, effect }) => {
    if (effect.type !== "start-stage") throw new Error("Unexpected command");
    const runId = await seedRun({ itemId: item.id, block: effect.block, visitAt: currentVisit(item)!.at, round: effect.round });
    return { kind: "stage", leadId: "lead", workspacePath: root, runId };
  });
  async function restart() {
    service?.stop();
    store = new Store(dir);
    await store.load();
    const effects = createDecisionEffects();
    log = createDecisionLog({ stateRoot: root, clock: now, projects: async () => projects, store, runStore: store,
      writer, audit: writer, transition: task => workItems.withFlowLock(task), items: workItems, reopenAtPoint: effects.reopenAtPoint,
      readSettings: decisionSettings, onChange: () => {},
      receipts: { pending: id => workItems.pendingDecisions(id), complete: (id, key) => workItems.completeDecision(id, key) } });
    seam = createAskDecision({ settings: () => settings, resolvePoint, status, model: { ask }, now, byDecisionId: log.byDecisionId, log: vi.fn() });
    const decisions = { effects, store, askDecision: seam, record: log.record };
    routing = createRouting({ items: workItems, writer, project: async () => selection, clock, log: vi.fn(), decisions,
      readFlows: selected => listWorkstreamFlows(selected, async () => true) });
    const decider = new Decider({ resolveTeam: async () => null });
    const live = async () => (await status()).mode === "on";
    const observe = createStageObserver({ runs: store, terminalAlive: async () => true, decide: (item, p) => decider.decide(item, p) });
    engine = createEngine({ items: workItems, uiRuns: store, state: new FactoryState(root, dir), writer, clock, routing, start, observe,
      project: async () => project, decisions: { ...decisions, decider, live, run: id => store.get(id) } });
    const journal = new CommandResults(dir, now, root);
    service = createUiCheck({ store, workItems, evidence, clock: now, app, decisions: createUiCheckDecision(decisions),
      commandRunner: new CommandRunner(host, now, journal), journal,
      settings: async () => ({ root, settings }), advance: async () => {}, handoff: engine.replayUiHandoff, eventLog: writer, log: vi.fn() });
    engine.attachUi(service);
    log.attachUi(service);
    initCollaboration(adapter, store, async session => ({ team: session.team, source: "fixture" }), "agent-team", undefined, undefined,
      { settings: async () => ({ ok: true, settings }), isLimited: () => null, appendEvent: vi.fn() }, undefined, app, evidence);
    const deps = { adapter, store, workItems, eventLog: events, routing };
    api = createApi({ ...deps, settings: async () => ({ directive: true, defaultTeam: "" }), problems: () => [], decisionLog: log,
      approvalReads: createApprovalReads(deps, { project: async () => project, clock, uiCheckCards: service.uiCheckCards, adviceFor: log.adviceFor }) });
    archiveSweep = createEvidenceSweeper({ store, evidence, stateRoot: root, clock, project: async () => selection,
      period: async () => "30", eventLog: writer, log: vi.fn() });
  }
  onTestFinished(() => service?.stop());
  await mkdir(flows, { recursive: true });
  await writeFile(join(flows, "build.flow.json"), JSON.stringify(graph));
  await writeFile(join(root, ".conductor", "factory.json"), JSON.stringify({ version: 1, commands: settings.commands }));
  await writeFile(shot, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
  await restart();
  const newItem = () => workItems.create({ title: "Unmatched request", projectPath: root, projectId, kind: "chore", source: "manual" }, clock());
  async function link() {
    const { id } = await newItem();
    await routing.routeIntake(id, projectId, "route");
    await engine.tick();
    expect(qa()?.itemId).toBe(id);
    return id;
  }
  const shim = (command: string, input: unknown, terminalId = "qa") => handleShim({ command, input, terminalId, workspaceId: "ws", cwd: root, userDataPath: null });
  async function claim() {
    const result = await shim("task", { action: "claim", id: "T1" });
    expect(result.isError, result.text).toBeFalsy();
    return qa().tasks[0]!.uiAssignment!.binding;
  }
  const add = (attempt: string, label: string) => shim("evidence", { action: "add", file: shot, label, step: 1, attempt });
  const done = (attempt: string) => shim("task", { action: "done", id: "T1", attempt, result: "Checked" });
  async function complete(attempt: string) {
    expect(await done(attempt)).toMatchObject({ isError: false });
    await service.recover(qaRun);
  }
  async function completeWithEvidence() {
    const attempt = await claim();
    expect((await add(attempt, "Test observation")).isError).toBeFalsy();
    await complete(attempt);
    return attempt;
  }
  const card = async () => (await service.uiCheckCards(projectId))[0];
  const owner = async (verdict: "pass" | "send-back", operationId: string, expectedRevision?: string) => service.resolveUiCheck({
    verdict, operationId, note: "Owner review", runId: qaRun, taskId: "T1", expectedRevision: expectedRevision ?? (await card())!.revision });
  async function undo(decisionId = firstDecision, scope = projectId) {
    const row = await log.byDecisionId(projectId, decisionId);
    if (!row) throw new Error("Decision missing");
    return log.undo({ decisionId, expectedRevision: row.revision, operationId: `undo:${decisionId}` }, scope);
  }
  async function close(unclear = false) {
    await store.mutate(qaRun, run => {
      const closed = endRun(run, { now: clock(), endReason: "lead-closed", lead: { outcome: "done", note: "Done" } });
      return unclear ? { ...closed, outcome: null } : closed;
    });
  }
  return { root, dir, settings, evidence, workItems, events, writer, ask, status, start, qa, seedRun, restart, newItem, link, claim, add, done, complete, completeWithEvidence, host, send,
    card, owner, undo, close, shim, projects, advanceTime: (ms: number) => { time += ms; vi.setSystemTime(new Date(time)); },
    get store() { return store; }, get api() { return api; }, get log() { return log; }, get seam() { return seam; },
    get service() { return service; }, get engine() { return engine; }, get routing() { return routing; }, get sweep() { return archiveSweep; } };
}

it.each(["off", "rules"] as const)("keeps every decision point on its M5 fallback or rule: %s", async mode => {
  const f = await fixture();
  if (mode === "off") f.settings.jev!.enabled = false;
  else f.settings.jev!.model = "rules";
  for (const point of JEV_POINTS) {
    const input = { point, projectId, repoRoot: f.root, key: point, facts: {} };
    const fallback = effectiveFallback(point, f.settings);
    expect(await f.seam({ ...input, rule: "undecided" })).toMatchObject({ asked: false, outcome: "fallback", fallback });
    expect(await f.seam({ ...input, rule: { answer: "pass" } })).toMatchObject({ asked: false, outcome: "rule", answer: "pass" });
  }
  const item = await f.newItem();
  await f.routing.routeIntake(item.id, projectId, "route");
  expect(await f.workItems.get(item.id)).toMatchObject({ status: "needs" });
  await f.seedRun();
  await f.complete(await f.claim());
  expect(await f.card()).toMatchObject({ check: 1 });
  expect(f.status).not.toHaveBeenCalled();
  expect(f.ask).not.toHaveBeenCalled();
  expect(await f.log.read(projectId)).toEqual([]);
  expect((await f.events.list({ scope: { projectId } })).events.filter(row => row.actor === "jev")).toEqual([]);
});

it("runs a route, UI verdict and stage exit through one item's durable log and consequences", async () => {
  const f = await fixture();
  const id = await f.link();
  const binding = await f.claim();
  expect((await f.add(binding, "Checkout loads")).isError).toBeFalsy();
  await f.complete(binding);
  await f.close(true);
  for (let i = 0; i < 5; i++) await f.engine.tick();
  await f.log.resume();
  expect(await f.workItems.get(id)).toMatchObject({ route: { source: "jev", score: 0.94 }, flow: { block: "gate", awaiting: { code: "gate-waiting" } } });
  expect(f.ask.mock.calls.map(([q]) => q.point)).toEqual(["route", "uicheck", "exit"]);
  const rows = await f.log.read(projectId);
  expect(rows.map(row => row.point).sort()).toEqual(["exit", "route", "uicheck"]);
  const events = (await f.events.list({ itemId: id })).events;
  for (const row of rows) {
    expect(row).toMatchObject({ itemId: id, outcome: "decided", effect: { kind: row.point } });
    expect(events.filter(event => event.kind === "decision" && event.data?.decisionId === row.id)).toMatchObject([
      { id: row.eventId, actor: "jev", action: "jev-decided" },
    ]);
    expect(events.some(event => event.kind !== "decision" && event.data?.decisionId === row.id)).toBe(true);
  }
});

it.each(["below", "outage"] as const)("keeps real route and UI owner fallbacks on %s", async mode => {
  const f = await fixture();
  f.ask.mockImplementation(async ({ point }) => mode === "below"
    ? { kind: "answer", choice: point === "route" ? "build/qa" : "pass", score: 0.71, note: "Check the details" }
    : { kind: "none", reason: "unreachable" });
  const { id } = await f.newItem();
  await f.routing.routeIntake(id, projectId, "route");
  expect(await f.workItems.get(id)).toMatchObject({ status: "needs", route: { source: "fallback",
    jev: mode === "below" ? { answer: "build/qa", score: 0.71 } : null } });
  await f.seedRun();
  await f.completeWithEvidence();
  expect(await f.card()).toMatchObject({ check: 1 });
  await f.restart();
  await f.service.recover(qaRun);
  const rows = await f.log.read(projectId);
  expect(rows).toMatchObject((mode === "below" ? ["route", "uicheck"].map(point => ({ point, outcome: "sent-to-you", score: 0.71, note: "Check the details" }))
    : ["route", "uicheck"].map(point => ({ point, outcome: "no-answer", reason: "unreachable" }))));
  expect((await f.events.list({ scope: { projectId } })).events.filter(row => row.actor === "jev").map(row => row.action))
    .toEqual(Array(2).fill(mode === "below" ? "jev-below-threshold" : "jev-unavailable"));
  expect(f.ask).toHaveBeenCalledTimes(2);
});

it.each(["event", "log"] as const)("replays a durable UI decision after %s publication fails past terminal-event delivery", async boundary => {
  const f = await fixture();
  await f.seedRun();
  const attempt = await f.claim();
  expect((await f.add(attempt, "Original screenshot")).isError).toBeFalsy();
  const eventWrite = f.writer.recordOnce.bind(f.writer), logWrite = atomic.writeAtomic;
  const failure = boundary === "event" ? vi.spyOn(f.writer, "recordOnce").mockImplementation(async (id, event, ...rest) => {
    if (id === firstDecision) throw new Error("blocked event publication");
    return eventWrite(id, event, ...rest);
  }) : vi.spyOn(atomic, "writeAtomic").mockImplementation(async (path, ...rest) => {
    if (dirname(path) === join(f.root, "decisions")) throw new Error("blocked decision log publication");
    return logWrite(path, ...rest);
  });
  expect((await f.done(attempt)).isError).toBeFalsy();
  await expect(f.service.recover(qaRun)).rejects.toThrow();
  await f.close();
  await f.service.recover(qaRun);
  await expect(f.log.resume()).rejects.toThrow();
  const history = async () => (await f.events.list({ runId: qaRun })).events;
  expect((await history()).filter(row => row.action === "ui-check-passed")).toMatchObject([{ data: { screenshotCount: 1, decisionId: firstDecision } }]);
  expect((await history()).filter(row => row.action === "jev-decided")).toHaveLength(boundary === "log" ? 1 : 0);
  await expect(f.store.archiveRun(qaRun)).rejects.toThrow();
  expect(f.qa().decisionReceipts).toMatchObject([{ decisionId: firstDecision, effect: { kind: "uicheck" } }]);
  await f.restart();
  await expect(f.store.archiveRun(qaRun)).rejects.toThrow();
  failure.mockRestore();
  await f.log.resume();
  await f.log.resume();
  expect((await history()).filter(row => row.action === "jev-decided")).toHaveLength(1);
  expect(await f.log.read(projectId)).toMatchObject([{ id: firstDecision, outcome: "decided" }]);
  expect(f.qa().uiLedger?.resolutions).toHaveLength(1);
  expect(f.ask).toHaveBeenCalledOnce();
  f.advanceTime(1000);
  expect(await f.undo()).toMatchObject({ kind: "ok" });
  const restored = f.qa().tasks[0]!.uiAssignment!.binding;
  expect(restored).not.toBe(attempt);
  expect((await f.add(restored, "Replacement screenshot")).isError).toBeFalsy();
  await f.owner("pass", "owner-pass");
  await f.service.recover(qaRun);
  expect((await history()).filter(row => row.action === "ui-check-passed").map(row => row.data?.screenshotCount).sort()).toEqual([1, 2]);
  await f.close();
  await f.store.archiveRun(qaRun);
  expect(await f.api.runDetail({ runId: qaRun })).toMatchObject({ id: qaRun, status: "closed" });
  expect(await f.api.archiveDetail({ runId: qaRun, projectId })).toMatchObject({ row: { id: qaRun } });
  expect((await f.evidence.list(qaRun)).map(row => [row.check, row.label]).sort()).toEqual([[1, "Original screenshot"], [1, "Replacement screenshot"]]);
  f.advanceTime(31 * 86_400_000);
  expect(await f.sweep.run(new Date(Date.parse(initial) + 32 * 86_400_000).toISOString())).toMatchObject({ runs: 1 });
  await f.restart();
  expect(await f.evidence.list(qaRun)).toEqual([]);
  expect((await history()).filter(row => row.action === "ui-check-passed").map(row => row.data?.screenshotCount).sort()).toEqual([1, 2]);
  expect(await f.api.archiveDetail({ runId: qaRun, projectId })).toMatchObject({ row: { id: qaRun } });
});

it("keeps the owner's newer UI verdict when Undo audit publication is delayed across restart", async () => {
  const f = await fixture();
  await f.seedRun();
  const original = await f.completeWithEvidence();
  const record = f.writer.recordOnce.bind(f.writer);
  const failure = vi.spyOn(f.writer, "recordOnce").mockImplementation(async (id, event, ...rest) => {
    if (event.action === "jev-undone") throw new Error("blocked Undo audit");
    return record(id, event, ...rest);
  });
  f.advanceTime(1000);
  expect(await f.undo()).toMatchObject({ kind: "ok" });
  expect((await f.events.list({ runId: qaRun })).events.some(row => row.action === "jev-undone")).toBe(false);
  expect(await f.card()).toMatchObject({ check: 1 });
  await f.restart();
  await expect(f.log.resume()).resolves.toBeUndefined();
  const current = f.qa().tasks[0]!.uiAssignment!.binding;
  expect(current).not.toBe(original);
  expect((await f.add(current, "Newer evidence")).isError).toBeFalsy();
  await f.owner("pass", "owner-pass-before-audit");
  await f.service.recover(qaRun);
  await f.close();
  await expect(f.store.archiveRun(qaRun)).rejects.toThrow();
  failure.mockRestore();
  await f.restart();
  await f.log.resume();
  const rows = (await f.events.list({ runId: qaRun })).events;
  expect(rows.filter(row => row.action === "jev-undone")).toHaveLength(1);
  expect(rows.filter(row => row.action === "ui-check-passed").map(row => row.data?.screenshotCount).sort()).toEqual([1, 2]);
  expect(f.qa().uiLedger?.resolutions.at(-1)).toMatchObject({ actor: "user", check: 1, resolutionGeneration: 2, verdict: "pass" });
  await f.store.archiveRun(qaRun);
  expect(await f.api.archiveDetail({ runId: qaRun, projectId })).toMatchObject({ row: { id: qaRun } });
});

it.each([false, true])("projects only the current attempt's advice after owner send-back and restart, linked=%s", async linked => {
  const f = await fixture();
  if (linked) await f.link(); else await f.seedRun();
  f.ask.mockResolvedValueOnce({ kind: "answer", choice: "pass", score: 0.71, note: "Check one" });
  await f.completeWithEvidence();
  const approvals = async () => (await f.api.approvals({ projectId })).cards.find(row => row.kind === "ui-check");
  expect(await approvals()).toMatchObject({ advice: { note: "Check one" } });
  await f.owner("send-back", "owner-retry");
  await f.restart();
  const attempt = await f.claim();
  expect((await f.add(attempt, "Second observation")).isError).toBeFalsy();
  expect((await f.done(attempt)).isError).toBeFalsy();
  expect(await approvals()).toBeUndefined();
  f.ask.mockResolvedValueOnce({ kind: "answer", choice: "pass", score: 0.72, note: "Check two" });
  const beforeAudit = vi.spyOn(f.writer, "recordOnce").mockRejectedValueOnce(new Error("Pause before advice is published"));
  await expect(f.service.recover(qaRun)).rejects.toThrow("Pause before advice is published");
  expect((await approvals())?.advice ?? null).toBeNull();
  beforeAudit.mockRestore();
  await f.log.resume();
  await f.service.recover(qaRun);
  expect(await approvals()).toMatchObject({ advice: { note: "Check two", score: 0.72 } });
  expect((await f.log.read(projectId)).filter(row => row.point === "uicheck").sort((a, b) => a.check! - b.check!).map(row => [row.check, row.note]))
    .toEqual([[1, "Check one"], [2, "Check two"]]);
});

it.each([false, true])("retires an evidenced successor and rejects same-member replay when linked=%s", async linked => {
  const f = await fixture();
  if (linked) await f.link(); else await f.seedRun();
  f.ask.mockResolvedValueOnce({ kind: "answer", choice: "send-back", score: 0.95 });
  await f.completeWithEvidence();
  const old = await f.claim();
  for (const label of ["Check 2 first", "Check 2 second"]) expect((await f.add(old, label)).isError).toBeFalsy();
  if (linked) {
    f.ask.mockResolvedValueOnce({ kind: "none", reason: "unreachable" });
    await f.complete(old);
  }
  const oldRevision = (await f.card())?.revision;
  if (oldRevision) await f.owner("pass", "owner-pass-2", oldRevision);
  f.advanceTime(1000);
  expect(await f.undo()).toMatchObject({ kind: "ok" });
  const count = f.ask.mock.calls.length;
  await f.restart();
  await f.log.resume();
  await f.service.recover(qaRun);
  expect(f.ask).toHaveBeenCalledTimes(count);
  expect(f.qa().tasks[0]).toMatchObject({ state: "done", uiCheck: { check: 1, state: "waiting" } });
  expect(f.qa().uiLedger?.attempts).toContainEqual(expect.objectContaining({ check: 2, retired: true }));
  expect((await f.done(old)).isError).toBe(true);
  expect((await f.add(old, "Stale")).isError).toBe(true);
  if (oldRevision) await expect(f.owner("pass", "reuse-old-revision", oldRevision)).rejects.toThrow();
  await f.owner("send-back", "owner-retry-1");
  const fresh = await f.claim();
  expect(f.qa().tasks[0]?.uiAssignment).toMatchObject({ check: 3 });
  expect((await f.done(old)).isError).toBe(true);
  expect((await f.add(fresh, "Only check 3")).isError).toBeFalsy();
  await f.complete(fresh);
  expect(f.qa().uiLedger?.resolutions.at(-1)).toMatchObject({ check: 3, verdict: "pass" });
  const rows = (await f.events.list({ runId: qaRun })).events.filter(row => row.action === "ui-check-passed");
  expect(rows.find(row => row.data?.check === 3)?.data).toMatchObject({ screenshotCount: 1 });
  expect((await f.evidence.list(qaRun)).map(row => row.check).sort()).toEqual([1, 2, 2, 3]);
  await f.close();
  expect(await f.api.runDetail({ runId: qaRun })).toMatchObject({ id: qaRun, status: "closed" });
  expect(await f.api.archiveDetail({ runId: qaRun, projectId })).toMatchObject({ row: { id: qaRun } });
});

it.each(["undo", "before-grant", "after-grant", "after-item", "later-undo", "later-release"] as const)(
  "releases only the winning linked visit, even after restart: %s", async order => {
    const f = await fixture({ nextStage: true });
    const itemId = await f.link();
    const later = order.startsWith("later");
    if (later) f.ask.mockResolvedValueOnce({ kind: "answer", choice: "send-back", score: 0.94 });
    await f.completeWithEvidence();
    if (later) {
      f.ask.mockResolvedValueOnce({ kind: "none", reason: "unreachable" });
      await f.completeWithEvidence();
      await f.owner("pass", "owner-pass-2");
    }
    await f.close();
    const snapshot = () => f.workItems.routeSnapshot(itemId);
    const old = (await snapshot())!;
    const stage = old.item.flow!.pendingEffect!;
    const close = { type: "stage-closed" as const, effectId: stage.id, visit: stage.visit, runId: qaRun,
      outcome: "done" as const, by: "lead" as const, endReason: "lead-closed" as const, tasks: f.qa().tasks, note: "Done", at: initial };
    await f.engine.handle(itemId, close);
    const exit = (await snapshot())!.item.flow!.pendingEffect!;
    expect(exit.type).toBe("evaluate-exit");
    const pass = { type: "exit-result" as const, effectId: exit.id, visit: exit.visit, result: "pass" as const, detail: "Passed" };
    await f.restart();
    if (order === "before-grant") {
      vi.spyOn(f.service, "commitUiRelease").mockRejectedValueOnce(new Error("before grant"));
      await expect(f.engine.handle(itemId, pass)).rejects.toThrow("before grant");
      expect(await f.workItems.pendingUiTransition(itemId)).toBeDefined();
      await f.restart();
    } else if (order === "after-grant") {
      const commit = f.service.commitUiRelease;
      vi.spyOn(f.service, "commitUiRelease").mockImplementationOnce(async (...args) => { await commit(...args); throw new Error("after grant"); });
      await expect(f.engine.handle(itemId, pass)).rejects.toThrow("after grant");
      expect((await snapshot())!.item.flow!.pendingEffect!.id).toBe(exit.id);
      await f.restart();
    }
    f.advanceTime(1000);
    if (order === "undo" || order === "before-grant" || order === "later-undo") {
      if (order === "before-grant") {
        vi.spyOn(f.service, "finishUiUndo").mockRejectedValueOnce(new Error("after item reopen before run restore"));
        expect(await f.undo()).not.toMatchObject({ kind: "ok" });
        expect(await f.card()).toBeUndefined();
        await f.restart();
        await f.log.resume();
      } else expect(await f.undo()).toMatchObject({ kind: "ok" });
      const restored = (await snapshot())!;
      expect(restored.item.flow?.pendingEffect).toMatchObject({ type: "start-stage", started: true });
      expect(restored.item.flow?.visit).not.toBe(stage.visit);
      expect(restored.launch).toMatchObject({ effectId: restored.item.flow!.pendingEffect!.id, visit: restored.item.flow!.visit, receipt: old.launch!.receipt });
      expect(f.qa().factoryVisit?.visitAt).toBe(currentVisit(restored.item)!.at);
      expect(await f.workItems.pendingUiTransition(itemId)).toBeUndefined();
      await f.engine.handle(itemId, close);
      await f.engine.handle(itemId, pass);
      await f.engine.tick();
      expect((await snapshot())!.launch).toEqual(restored.launch);
      expect(f.start).toHaveBeenCalledOnce();
      await f.owner("pass", "owner-pass-after-undo");
      await f.close();
    } else {
      if (order !== "after-grant") await f.engine.handle(itemId, pass);
      await f.restart();
      expect(await f.undo()).toMatchObject({ kind: "final", reason: "downstream-released" });
      expect(f.qa().status).toBe("closed");
      expect(f.qa().uiLedger?.resolutions.some(row => !!row.undone)).toBe(false);
      await f.service.recover(qaRun);
    }
    for (let i = 0; i < 4; i++) await f.engine.tick();
    expect(await f.workItems.get(itemId)).toMatchObject({ flow: { block: "next" } });
    expect((await f.workItems.get(itemId))!.visits.filter(row => row.stage === "next")).toHaveLength(1);
    expect(f.start.mock.calls.map(([{ effect }]) => effect.type === "start-stage" && effect.block)).toEqual(["qa", "next"]);
    if (order === "after-item" || order === "after-grant" || order === "later-release") {
      expect(await f.undo()).toMatchObject({ kind: "final", reason: "downstream-released" });
      expect(f.host.closeTerminal).not.toHaveBeenCalled();
    }
  });

it.each([false, true].flatMap(later => [false, true].map(releaseFirst => ({ later, releaseFirst }))))(
  "fences real dependent claims across restart: later=$later, releaseFirst=$releaseFirst", async ({ later, releaseFirst }) => {
    const f = await fixture();
    await f.seedRun();
    if (later) f.ask.mockResolvedValueOnce({ kind: "answer", choice: "send-back", score: 0.94 });
    await f.completeWithEvidence();
    if (later) {
      f.ask.mockResolvedValueOnce({ kind: "none", reason: "unreachable" });
      await f.completeWithEvidence();
      await f.owner("pass", "owner-pass-without-grant");
    }
    expect(f.qa().uiLedger?.resolutions.at(-1)?.release).toBeUndefined();
    const publishReady = () => f.store.mutate(qaRun, run => addTasks(run,
      [{ title: "Use the checked page", role: "qa", after: ["T1"] }], "lead", initial).run);
    const claimDependent = () => f.shim("task", { action: "claim", id: "T2" });
    if (releaseFirst) {
      await publishReady();
      const grant = f.qa().uiLedger!.resolutions.at(-1)!.release;
      expect(grant).toMatchObject({ consumer: "ready:T2" });
      expect((await claimDependent()).isError).toBeFalsy();
      await f.restart();
      expect(await f.undo()).toMatchObject({ kind: "final", reason: "downstream-released" });
      expect(f.qa().tasks[1]).toMatchObject({ state: "doing", owner: "qa" });
      expect(f.qa().uiLedger?.resolutions.at(-1)?.release).toEqual(grant);
      expect(f.host.closeTerminal).not.toHaveBeenCalled();
    } else {
      await f.restart();
      expect(await f.undo()).toMatchObject({ kind: "ok" });
      await publishReady();
      expect((await claimDependent()).isError).toBe(true);
      await f.restart();
      await f.log.resume();
      expect((await claimDependent()).isError).toBe(true);
      expect(f.qa().uiLedger?.resolutions.every(row => !row.release)).toBe(true);
      await f.owner("pass", "owner-repass");
      expect((await claimDependent()).isError).toBeFalsy();
      expect(f.qa().tasks[1]).toMatchObject({ state: "doing", owner: "qa" });
    }
  });

it.each([false, true])("serializes Undo and a dependent worker dispatch, dispatch first=%s", async dispatchFirst => {
  const f = await fixture();
  await f.seedRun();
  f.ask.mockResolvedValueOnce({ kind: "answer", choice: "send-back", score: 0.94 });
  await f.completeWithEvidence();
  f.ask.mockResolvedValueOnce({ kind: "none", reason: "unreachable" });
  await f.completeWithEvidence();
  await f.owner("pass", "owner-pass-for-dispatch");
  expect(f.qa().uiLedger?.resolutions.at(-1)?.release).toBeUndefined();
  await f.store.setMember({ terminalId: "dev", leadTerminalId: "lead", role: "dev", agent: "omp", title: "Developer", createdAt: initial });
  await f.store.mutate(qaRun, run => finishMember(upsertMember(run, { role: "dev", agentId: "dev", title: "Developer", task: "Next" }, initial),
    "dev", "completed", "Idle", initial));
  const publishReady = () => f.store.mutate(qaRun, run => addTasks(run,
    [{ title: "Use the checked page", role: "dev", after: ["T1"] }], "lead", initial).run);
  if (!dispatchFirst) {
    await f.restart();
    expect(await f.undo()).toMatchObject({ kind: "ok" });
    await publishReady();
    await advance(qaRun);
    await f.restart();
    await advance(qaRun);
    expect(f.send.mock.calls.filter(([id]) => id === "dev")).toEqual([]);
    expect(f.qa().tasks[1]).toMatchObject({ state: "todo", owner: null });
    await f.owner("pass", "owner-repass-for-dispatch");
    await advance(qaRun);
    expect(f.send.mock.calls.filter(([id]) => id === "dev")).toHaveLength(1);
    return;
  }
  let entered!: () => void, release!: () => void;
  const sending = new Promise<void>(resolve => { entered = resolve; });
  const resume = new Promise<void>(resolve => { release = resolve; });
  f.send.mockImplementation(async id => { if (id === "dev") { entered(); await resume; } return true; });
  await publishReady();
  const live = advance(qaRun);
  try {
    await Promise.race([sending, live.then(() => { throw new Error("Missing dependent dispatch"); })]);
    expect(f.qa().tasks[1]).toMatchObject({ state: "doing", owner: "dev" });
    await f.restart();
    expect(await f.undo()).toMatchObject({ kind: "final", reason: "downstream-released" });
  } finally { release(); await live; }
  await advance(qaRun);
  expect(f.send.mock.calls.filter(([id]) => id === "dev")).toHaveLength(1);
  expect(f.qa().tasks[1]).toMatchObject({ state: "doing", owner: "dev" });
});

it.each(["same-run", "linked"] as const)("retains a %s grant while its Jev Pass is still unpublished", async target => {
  const f = await fixture({ nextStage: target === "linked" });
  const itemId = target === "linked" ? await f.link() : null;
  if (!itemId) {
    await f.seedRun();
    await f.store.mutate(qaRun, run => addTasks(run,
      [{ title: "Use the checked page", role: "qa", after: ["T1"] }], "lead", initial).run);
  }
  const attempt = await f.claim();
  expect((await f.add(attempt, "Ready to use")).isError).toBeFalsy();
  const record = f.writer.recordOnce.bind(f.writer);
  const failure = vi.spyOn(f.writer, "recordOnce").mockImplementation(async (id, event, ...rest) => {
    if (id === firstDecision) throw new Error("blocked pass publication");
    return record(id, event, ...rest);
  });
  expect((await f.done(attempt)).isError).toBeFalsy();
  await expect(f.service.recover(qaRun)).rejects.toThrow("blocked pass publication");
  expect(f.qa().decisionReceipts).toMatchObject([{ decisionId: firstDecision, effect: { startedRunId: null } }]);
  await f.service.recover(qaRun);
  if (itemId) {
    await f.close();
    for (let i = 0; i < 4; i++) await f.engine.tick();
    expect((await f.workItems.get(itemId))?.flow).toMatchObject({ block: "next" });
  }
  const release = f.qa().uiLedger?.resolutions[0]?.release;
  if (itemId) expect(f.qa().uiLedger?.handoffs).toMatchObject([{ sources: [{ check: 1, taskId: "T1" }] }]);
  else expect(release).toMatchObject({ consumer: "ready:T2" });
  await f.restart();
  expect(await f.undo()).toMatchObject({ kind: "final", reason: "downstream-released" });
  if (!itemId) expect((await f.shim("task", { action: "claim", id: "T2" })).isError).toBeFalsy();
  failure.mockRestore();
  await f.log.resume();
  expect(await f.undo()).toMatchObject({ kind: "final", reason: "downstream-released" });
  if (!itemId) expect(f.qa().tasks[1]).toMatchObject({ state: "doing", owner: "qa" });
  else {
    await f.service.recover(qaRun);
    await f.engine.tick();
    expect(f.qa().uiLedger?.handoffs).toMatchObject([{ delivered: true }]);
    expect(f.start.mock.calls.map(([{ effect }]) => effect.type === "start-stage" && effect.block)).toEqual(["qa", "next"]);
    expect(f.qa().status).toBe("closed");
  }
  expect(f.qa().uiLedger?.resolutions[0]).toMatchObject({ release, verdict: "pass" });
  expect(f.qa().uiLedger?.resolutions[0]?.undone).toBeFalsy();
  expect(f.host.closeTerminal).not.toHaveBeenCalled();
  expect(f.ask).toHaveBeenCalledTimes(itemId ? 2 : 1);
});

it.each(["not-released", "ambiguous", "same-project collision", "unacknowledged"] as const)(
  "does not misclassify pending Undo identity: %s", async situation => {
    const f = await fixture();
    await f.seedRun();
    const other = "other-project";
    f.projects.push(other);
    if (situation !== "not-released") {
      await f.store.mutate(qaRun, run => addTasks(run, [{ title: "Dependent", role: "qa", after: ["T1"] }], "lead", initial).run);
    }
    const attempt = await f.claim();
    expect((await f.add(attempt, "Observation")).isError).toBeFalsy();
    const record = f.writer.recordOnce.bind(f.writer), mutate = f.store.mutate.bind(f.store);
    const fault = situation === "unacknowledged" ? vi.spyOn(f.store, "mutate").mockImplementation(async (id, patch, options) => {
      if (id === qaRun && options?.trace === false && f.qa().decisionReceipts?.some(row => row.decisionId === firstDecision)) {
        throw new Error("blocked receipt acknowledgement");
      }
      return mutate(id, patch, options);
    }) : vi.spyOn(f.writer, "recordOnce").mockImplementation(async (id, event, ...rest) => {
      if (id === firstDecision) throw new Error("blocked decision publication");
      return record(id, event, ...rest);
    });
    expect((await f.done(attempt)).isError).toBeFalsy();
    await expect(f.service.recover(qaRun)).rejects.toThrow();
    fault.mockRestore();
    const source = f.qa();
    expect(source.decisionReceipts).toMatchObject([{ decisionId: firstDecision }]);
    expect((await f.log.read(projectId)).some(row => row.id === firstDecision)).toBe(situation === "unacknowledged");
    expect(await f.undo(firstDecision, other)).toMatchObject({ kind: "final", reason: "gone" });
    const conflictingProject = situation === "ambiguous" ? other : situation === "same-project collision" ? projectId : null;
    const competing = conflictingProject && {
      ...source, id: nextRun, projectId: conflictingProject, decisionReceipts: source.decisionReceipts!.map(row => ({
        ...row, projectId: conflictingProject, runId: nextRun,
      })),
    };
    if (competing) await f.store.create(competing);
    await f.restart();
    const competingOnDisk = competing ? f.store.get(nextRun) : null;
    if (competing) expect(competingOnDisk?.decisionReceipts).toHaveLength(1);
    const result = await f.log.undo({ decisionId: firstDecision, expectedRevision: source.decisionReceipts![0]!.revision,
      operationId: "undo-pending-identity" });
    if (situation === "unacknowledged") expect(result).toMatchObject({ kind: "final", reason: "downstream-released" });
    else if (competing) expect(result).toMatchObject({ kind: "unreadable" });
    else expect(result).toMatchObject({ kind: "final", reason: "gone" });
    expect(f.qa().uiLedger).toEqual(source.uiLedger);
    expect(f.qa().decisionReceipts).toEqual(source.decisionReceipts);
    if (competing) expect(f.store.get(nextRun)).toEqual(competingOnDisk);
    expect(f.host.closeTerminal).not.toHaveBeenCalled();
  });

it.each([false, true])("blocks Undo beneath a newer committed but unpublished decision, linked=%s", async linked => {
  const f = await fixture();
  if (linked) await f.link(); else await f.seedRun();
  f.ask.mockResolvedValueOnce({ kind: "answer", choice: "send-back", score: 0.95 });
  await f.completeWithEvidence();
  const second = `uicheck:${qaRun}:T1:2:1`;
  const attempt = await f.claim();
  expect((await f.add(attempt, "Check two")).isError).toBeFalsy();
  const record = f.writer.recordOnce.bind(f.writer);
  const failure = vi.spyOn(f.writer, "recordOnce").mockImplementation(async (id, event, ...rest) => {
    if (id === second) throw new Error("blocked newest decision publication");
    return record(id, event, ...rest);
  });
  expect((await f.done(attempt)).isError).toBeFalsy();
  await expect(f.service.recover(qaRun)).rejects.toThrow();
  expect(f.qa().decisionReceipts).toMatchObject([{ decisionId: second }]);
  expect((await f.log.read(projectId)).some(row => row.id === second)).toBe(false);
  await f.restart();
  const refusal = await f.undo();
  expect(refusal.kind).not.toBe("ok");
  expect(f.qa().uiLedger?.resolutions.map(row => [row.check, row.undone ?? null])).toEqual([[1, null], [2, null]]);
  failure.mockRestore();
  await f.log.resume();
  expect(await f.undo(second)).toMatchObject({ kind: "ok" });
  expect(await f.undo()).toMatchObject({ kind: "ok" });
  await f.restart();
  await f.log.resume();
  expect(await f.card()).toMatchObject({ check: 1 });
  expect((await f.done(attempt)).isError).toBe(true);
  expect((await f.add(attempt, "Stale image")).isError).toBe(true);
  expect(f.qa().uiLedger?.attempts.find(row => row.check === 2)).toMatchObject({ retired: true });
});

it.each(["dispatch", "stop"] as const)("reconciles an unconfirmed tester %s before reopening", async phase => {
  const f = await fixture({ tester: true });
  await f.seedRun();
  f.ask.mockResolvedValueOnce({ kind: "answer", choice: "send-back", score: 0.94 });
  await f.completeWithEvidence();
  await f.service.recover(qaRun);
  const second = await f.claim();
  expect(await f.done(second)).toMatchObject({ isError: false });
  if (phase === "dispatch") {
    const launch = f.host.runInTerminal.getMockImplementation()!;
    let entered!: () => void, release!: () => void;
    const dispatching = new Promise<void>(resolve => { entered = resolve; });
    const resume = new Promise<void>(resolve => { release = resolve; });
    f.host.runInTerminal.mockImplementationOnce(async (...args) => { entered(); await resume; return launch(...args); });
    const recovery = Promise.allSettled([f.service.recover(qaRun)]);
    try {
      await Promise.race([dispatching, recovery.then(() => { throw new Error("Tester dispatch was not reserved"); })]);
      expect(f.qa().uiLedger?.attempts.find(row => row.check === 2)).toMatchObject({ receipt: { phase: "dispatching" } });
      expect(await f.undo()).toMatchObject({ kind: "pending-not-reopened" });
      await f.restart();
      expect(await f.undo()).toMatchObject({ kind: "pending-not-reopened" });
      expect(await f.card()).toBeUndefined();
    } finally { release(); await recovery; }
  } else {
    f.host.readTerminal.mockImplementation(async token => [`[conductor:cmd:${token}] started`]);
    await f.service.recover(qaRun);
    f.host.closeTerminal.mockImplementationOnce(async () => {});
    expect(await f.undo()).toMatchObject({ kind: "pending-not-reopened" });
    expect(await f.card()).toBeUndefined();
  }
  expect((await f.done(second)).isError).toBe(true);
  await f.restart();
  await f.log.resume();
  expect(await f.undo()).toMatchObject({ kind: "ok" });
  expect((await f.service.uiCheckCards(projectId)).map(row => row.check)).toEqual([1]);
  expect(f.host.runInTerminal).toHaveBeenCalledTimes(2);
  expect(f.ask).toHaveBeenCalledOnce();
  expect((await f.events.list({ runId: qaRun })).events.filter(row => row.action === "jev-undone")).toHaveLength(1);
});
