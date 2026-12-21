import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { addTasks, createRun, endRun } from "../src/shared/collab";
import { decisionLabels, UNDO_WINDOW_MS, type AppliedReceipt } from "../src/shared/decision-log";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { endRunByOwner } from "../src/worker/approval-actions";
import { createDecisionLog, jevDigestSection, type DecisionLogDeps } from "../src/worker/decision-log";
import { createEvidenceStore, createUiCheck } from "../src/worker/evidence";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { Store } from "../src/worker/store";
import { acquireWorkLock } from "../src/worker/work-lock";
import { WorkItems } from "../src/worker/work-items";

const when = new Date(2026, 11, 19, 23).toISOString();
const runId = "RDEADBEEF";
const taskId = "T1";
const projectId = "project";
const input = { decisionId: "jev-decision", expectedRevision: 1, operationId: "owner-undo" };
const query = { scope: { projectId } };

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "decision-undo-"));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const dir = join(root, "ns");
  const items = new WorkItems(dir, { stateRoot: root });
  const events = new EventLog(dir, { stateRoot: root });
  let time = Date.parse(when) + 10;
  const clock = () => time;
  const iso = () => new Date(time).toISOString();
  const writer = new FactoryWriter(items, events, iso);
  const audit = { recordOnce: vi.fn(writer.recordOnce.bind(writer)) };
  const pending = new Map<string, AppliedReceipt>();
  const settings = defaultFactorySettings();
  const flows = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }]));
  const item = await items.create({ title: "Decision fixture", kind: "bug", source: "manual", projectId, projectPath: root }, when);
  const workstream = "development", block = "qa";
  const entered = step({ settings, flows, itemId: item.id, projectId, at: when }, null,
    { type: "enter", receiptId: "seed", workstream, block, at: when });
  await items.setFlowState(item.id, { ...entered.state!, pendingEffect: null,
    awaiting: { kind: "stage-run", code: "stage-run", runId, at: when, reason: "QA" } },
    "working", when, { expectedRevision: 0, openVisit: { workstream, stage: block, runId } });
  const stopStartedRun = vi.fn<NonNullable<DecisionLogDeps["endRun"]>>(async () => ({
    confirmed: true, failures: [], workspaceId: "workspace", worktreePath: root,
  }));
  const reopenAtPoint = vi.fn<NonNullable<DecisionLogDeps["reopenAtPoint"]>>(async (_effect, ctx) => {
    const snapshot = ctx.record.itemId ? await items.routeSnapshot(ctx.record.itemId) : undefined;
    if (!snapshot?.item.flow || !ctx.save) throw new Error("Missing reopen fixture");
    const { item: current, revision } = snapshot;
    const prior = current.visits.find(visit => visit.via === ctx.operationId);
    if (prior) return { reopenedAt: prior.at };
    const reopenedAt = iso();
    await ctx.save(current.id, { ...current.flow!, awaiting: { kind: "decision", code: "decision-sent-to-you",
      point: ctx.record.point, reason: "Waiting for you", at: ctx.visitAt } }, "needs", reopenedAt,
    { expectedRevision: revision, openVisit: { workstream, stage: block, via: ctx.operationId } });
    return { reopenedAt };
  });
  const transition: NonNullable<DecisionLogDeps["transition"]> = work => items.withFlowLock(work);
  const evidence = createEvidenceStore({ root: dir, clock: () => new Date(time), log: vi.fn() });
  async function boot(configure?: (ui: ReturnType<typeof createUiCheck>) => void, overrides: Partial<DecisionLogDeps> = {}) {
    const store = new Store(dir);
    await store.load();
    const ui = createUiCheck({ store, evidence, workItems: items, eventLog: writer, clock, settings: async () => ({ root, settings }),
      app: { ready: () => true, ensure: async () => ({ state: "not-managed" }) }, log: vi.fn(), advance: vi.fn(),
    } as unknown as Parameters<typeof createUiCheck>[0]);
    configure?.(ui);
    onTestFinished(() => ui.stop());
    const log = createDecisionLog({ stateRoot: root, clock, writer, audit, runStore: store, ui, transition,
      endRun: stopStartedRun, reopenAtPoint, items, store, projects: async () => [projectId],
      readSettings: async () => ({ enabled: false, model: "rules" }),
      events: async (projectId, since) => (await events.list({ scope: { projectId }, since })).events,
      receipts: { pending: async () => [...pending.values()], async complete(_projectId, id) { pending.delete(id); } },
      onChange: () => {}, ...overrides,
    });
    const record = async (value: AppliedReceipt) => {
      pending.set(value.decisionId, value);
      expect(await log.record(value)).toMatchObject({ id: value.decisionId });
    };
    return { store, ui, log, record };
  }
  function receipt(patch: Partial<AppliedReceipt> = {}): AppliedReceipt {
    const point = patch.point ?? "exit";
    return { projectId, decisionId: input.decisionId, itemId: item.id, runId: null, taskId: null, check: null, resolutionGeneration: null,
      point, ...decisionLabels(point, "pass"), question: "Can this check pass?", answer: "pass", score: 0.9, note: null,
      outcome: "decided", effect: { kind: "exit", visitId: when, afterId: "next", revision: 1, startedRunId: null,
        before: { workstream, block, stageRunId: runId } }, revision: 1, commitSequence: 1, at: when, latencyMs: 42, ...patch };
  }
  async function appliedUi(worker: Awaited<ReturnType<typeof boot>>, { closed = false, check = 1, releaseCheck = check }:
    { closed?: boolean; check?: number; releaseCheck?: number } = {}) {
    const raw = addTasks(createRun({ id: runId, leadAgentId: "lead", workspaceId: "workspace", title: "QA", mode: "team", now: when }),
      [{ title: "Inspect the page", role: "qa" }], "lead", when).run;
    const original = { ...raw.tasks[0], state: "done" as const, owner: "qa", result: "Original result",
      uiAssignment: { binding: "old-binding", member: "qa", generation: 1, check, launchId: "qa" },
      uiCheck: { state: "waiting" as const, since: when, evidenceCount: 0, check, role: "qa", resolutionGeneration: 0,
        undoneResolution: null, effective: "send-to-owner" as const } };
    const active = { ...raw, projectId, factoryVisit: { blockId: block, visitAt: when },
      tasks: [{ ...original, uiHighWater: releaseCheck, uiCheck: { ...original.uiCheck, check: releaseCheck, state: "passed" as const, resolutionGeneration: 1 } }],
      uiLedger: { attempts: [], outbox: [], resolutions: [{ taskId, check, resolutionGeneration: 1, operationId: "jev-verdict", resolutionId: "resolved-by-jev",
        actor: "jev" as const, verdict: "pass" as const, decisionId: input.decisionId, original },
      ...releaseCheck === check ? [] : [{ taskId, check: releaseCheck, resolutionGeneration: 1, operationId: "owner-verdict", resolutionId: "resolved-by-owner",
        actor: "user" as const, verdict: "pass" as const, original }]] },
    };
    await worker.store.create(closed ? endRun(active, { endReason: "lead-closed", now: iso() }) : active);
    await worker.record(receipt({ itemId: null, point: "uicheck", runId, taskId, check, resolutionGeneration: 1,
      effect: { kind: "uicheck", visitId: when, afterId: "resolved-by-jev", revision: 1, startedRunId: null,
        before: { state: original.state, owner: original.owner, result: original.result, holdId: "hold" } } }));
  }
  const audits = async () => (await events.list({ scope: { projectId } })).events.filter(e => e.action === "jev-undone");
  return { root, dir, boot, receipt, item, items, writer, transition, stopStartedRun, reopenAtPoint, audit, clock, audits, appliedUi,
    setTime: (next: number) => { time = next; } };
}

it("stops the live run a stage-exit decision started, reopens once, and replays its operation with Jev off", async () => {
  const f = await fixture();
  const worker = await f.boot();
  await worker.store.create({ ...createRun({ id: runId, leadAgentId: "lead", workspaceId: "workspace", title: "QA", mode: "team", now: when }), projectId });
  const r = f.receipt();
  if (r.effect.kind !== "exit") throw new Error("Wrong test fixture effect");
  await worker.record({ ...r, effect: { ...r.effect, startedRunId: runId } });
  closeStartedRun(f, worker);
  const result = await worker.log.undo(input);
  expect(result).toMatchObject({ kind: "ok" });
  expect(f.stopStartedRun).toHaveBeenCalledExactlyOnceWith(runId, { reason: "jev-undone", operationId: input.operationId });
  expect(worker.store.get(runId)).toMatchObject({ status: "closed", endReason: "stopped",
    decisionStop: { reason: "jev-undone", operationId: input.operationId, decisionId: r.decisionId, phase: "complete" } });
  expect(worker.store.get(runId)?.stop).toBeUndefined();
  expect(await f.items.get(f.item.id)).toMatchObject({ status: "needs", flow: { awaiting: { point: "exit", code: "decision-sent-to-you" } } });
  const { log } = await f.boot();
  expect(await log.undo(input)).toEqual(result);
  expect(await log.undo({ ...input, operationId: "different-operation" })).toMatchObject({ kind: "done" });
  expect(await log.list(query)).toMatchObject({ enabled: false, counts: { undone: 1, undoable: 0 }, rows: [{ undo: { state: "done" } }] });
  expect(await f.audits()).toEqual([expect.objectContaining({ kind: "decision", actor: "user", data: expect.objectContaining({ decisionId: r.decisionId }) })]);
  expect(f.reopenAtPoint).toHaveBeenCalledTimes(1);
});

function closeStartedRun(f: Awaited<ReturnType<typeof fixture>>, { store }: { store: Store }, failures: string[] = []) {
  f.stopStartedRun.mockImplementation(async (id, intent) => {
    await endRunByOwner(store, id, { ...intent, at: new Date(f.clock()).toISOString() });
    return { confirmed: true, failures, workspaceId: "workspace", worktreePath: f.item.projectPath };
  });
}

it("reports confirmed-stop residual cleanup separately from an unreadable stop without reopening", async () => {
  const f = await fixture();
  const worker = await f.boot();
  await worker.store.create({ ...createRun({ id: runId, leadAgentId: "lead", workspaceId: "workspace", title: "QA", mode: "team", now: when }), projectId });
  const r = f.receipt();
  if (r.effect.kind !== "exit") throw new Error("Wrong test fixture effect");
  await worker.record({ ...r, effect: { ...r.effect, startedRunId: runId } });
  f.stopStartedRun.mockResolvedValue({ confirmed: false, failures: ["terminal stop unconfirmed"], workspaceId: "workspace", worktreePath: null });
  const before = await f.items.get(f.item.id);
  const message = "Undo pending: waiting for the run to stop.";
  expect(await worker.log.undo(input)).toMatchObject({ kind: "pending-not-reopened", message });
  expect(await f.items.get(f.item.id)).toEqual(before);
  expect(await f.audits()).toEqual([]);
  expect(f.reopenAtPoint).not.toHaveBeenCalled();

  const restarted = await f.boot();
  const projection = { state: "pending-not-reopened", message, reason: null };
  expect(await restarted.log.list(query)).toMatchObject({
    rows: [{ id: r.decisionId, undo: { ...projection, preview: null } }], counts: { undoable: 0, undone: 0 },
  });
  expect(await restarted.log.undoFor(r.decisionId)).toMatchObject({ decisionId: r.decisionId, ...projection });
  for (let i = 0; i < 4; i++) {
    f.setTime(f.clock() + 60_000);
    await restarted.log.resume(projectId);
  }
  expect(restarted.store.get(runId)).toMatchObject({ status: "active", decisionStop: { phase: "claimed" } });
  expect(await f.items.get(f.item.id)).toEqual(before);
  expect(f.reopenAtPoint).not.toHaveBeenCalled();
  expect(await f.audits()).toEqual([]);
  closeStartedRun(f, restarted, ["workspace cleanup incomplete"]);
  expect(await restarted.log.undo(input)).toMatchObject({ kind: "ok-with-cleanup-pending", failures: ["workspace cleanup incomplete"],
    workspaceId: "workspace", worktreePath: f.item.projectPath });
  expect(await f.items.get(f.item.id)).toMatchObject({ status: "needs", flow: { awaiting: { point: "exit" } } });
  expect(await f.audits()).toHaveLength(1);
});

async function residualFixture() {
  const f = await fixture();
  const log = vi.fn();
  const boot = () => f.boot(undefined, { log });
  const worker = await boot();
  const worktreePath = f.item.projectPath!;
  await worker.store.setLead({ terminalId: "lead", projectId, projectName: "Project", workspaceId: "workspace", path: worktreePath,
    team: PRESET_TEAMS[0]!.team, source: { kind: "inline" }, mode: null, locked: "team", roles: [], brief: null,
    agentSessionId: "lead-session", launchId: "lead-launch", incarnationId: "lead-incarnation", createdAt: when, endedAt: null });
  await worker.store.create({ ...createRun({ id: runId, leadAgentId: "lead", workspaceId: "workspace", title: "QA",
    mode: "team", now: when }), projectId, leadCreatedAt: when });
  const receipt = f.receipt();
  if (receipt.effect.kind !== "exit") throw new Error("Missing exit fixture");
  await worker.record({ ...receipt, effect: { ...receipt.effect, startedRunId: runId } });
  const failures = ["Original terminal departure unconfirmed"];
  return { ...f, boot, worker, workerLog: log, failures, warning: {
    kind: "ok-with-cleanup-pending", workspaceId: "workspace", worktreePath, failures,
  } };
}

it("paces three confirmed cleanup attempts across restart, then archives and prunes without retrying", async () => {
  const f = await residualFixture();
  const startedAt = f.clock();
  closeStartedRun(f, f.worker, f.failures);
  expect(await f.worker.log.undo(input)).toMatchObject(f.warning);
  await expect(f.worker.store.archiveRun(runId)).rejects.toThrow();
  expect(await f.audits()).toHaveLength(1);

  const restarted = await f.boot();
  closeStartedRun(f, restarted, f.failures);
  f.setTime(startedAt + 59_999);
  await restarted.log.resume(projectId);
  expect(await restarted.log.undo(input)).toMatchObject(f.warning);
  expect(f.stopStartedRun).toHaveBeenCalledTimes(1);
  f.setTime(startedAt + 60_000);
  await restarted.log.resume(projectId);
  expect(f.stopStartedRun).toHaveBeenCalledTimes(2);
  await expect(restarted.store.archiveRun(runId)).rejects.toThrow();

  const later = await f.boot();
  closeStartedRun(f, later, f.failures);
  f.setTime(startedAt + 119_999);
  await later.log.resume(projectId);
  expect(f.stopStartedRun).toHaveBeenCalledTimes(2);
  f.setTime(startedAt + 120_000);
  await later.log.resume(projectId);
  expect(f.stopStartedRun).toHaveBeenCalledTimes(3);
  const marker = { phase: "residual", decisionId: input.decisionId, failures: f.failures };
  expect(later.store.get(runId)).toMatchObject({ decisionStop: marker });
  expect(await later.log.read(projectId)).toMatchObject([{ undo: { state: "done", cleanupPending: {
    workspaceId: "workspace", failures: f.failures,
  } } }]);
  await later.store.archiveRun(runId);

  const archived = await f.boot();
  const logged = f.workerLog.mock.calls.length;
  f.setTime(startedAt + 300_000);
  await archived.log.resume(projectId);
  await archived.log.resume(projectId);
  expect(await archived.log.undo(input)).toMatchObject(f.warning);
  expect(await archived.store.readArchived(runId)).toMatchObject({ decisionStop: marker });
  expect(f.workerLog).toHaveBeenCalledTimes(logged);
  expect(f.stopStartedRun).toHaveBeenCalledTimes(3);
  expect(f.reopenAtPoint).toHaveBeenCalledOnce();
  expect(await f.audits()).toHaveLength(1);

  f.setTime(startedAt + 91 * 86_400_000);
  await archived.record(f.receipt({ decisionId: "new-advice", outcome: "advice", effect: { kind: "none" },
    at: new Date(f.clock()).toISOString() }));
  expect((await archived.log.read(projectId)).map(row => row.id)).toEqual(["new-advice"]);
  expect(await archived.store.readArchived(runId)).toMatchObject({ decisionStop: marker });
});

it.each(["early success", "exhausted"] as const)("keeps archival fenced after %s until the failed Undo audit is delivered", async outcome => {
  const f = await residualFixture();
  const startedAt = f.clock();
  closeStartedRun(f, f.worker, f.failures);
  f.audit.recordOnce.mockRejectedValue(new Error("Audit unavailable"));
  expect(await f.worker.log.undo(input)).toMatchObject(f.warning);
  expect(await f.audits()).toEqual([]);
  if (outcome === "early success") closeStartedRun(f, f.worker);
  f.setTime(startedAt + 60_000);
  await f.worker.log.resume(projectId);
  if (outcome === "exhausted") {
    f.setTime(startedAt + 120_000);
    await f.worker.log.resume(projectId);
  }
  const attempts = outcome === "early success" ? 2 : 3;
  expect(f.stopStartedRun).toHaveBeenCalledTimes(attempts);
  await expect(f.worker.store.archiveRun(runId)).rejects.toThrow();

  const restarted = await f.boot();
  closeStartedRun(f, restarted, f.failures);
  f.setTime(startedAt + 180_000);
  await restarted.log.resume(projectId);
  expect(await f.audits()).toEqual([]);
  expect(f.stopStartedRun).toHaveBeenCalledTimes(attempts);
  await expect(restarted.store.archiveRun(runId)).rejects.toThrow();

  f.audit.recordOnce.mockImplementation(f.writer.recordOnce.bind(f.writer));
  await restarted.log.resume(projectId);
  expect(restarted.store.get(runId)).toMatchObject({ decisionStop: { phase: outcome === "early success" ? "complete" : "residual" } });
  expect(await restarted.log.undo(input)).toMatchObject(outcome === "early success" ? { kind: "ok" } : f.warning);
  expect(f.stopStartedRun).toHaveBeenCalledTimes(attempts);
  expect(f.reopenAtPoint).toHaveBeenCalledOnce();
  expect(await f.audits()).toHaveLength(1);
  await restarted.store.archiveRun(runId);
});

it("recovers a successful cleanup retry interrupted after its run marker is written", async () => {
  const f = await residualFixture();
  const startedAt = f.clock();
  closeStartedRun(f, f.worker, f.failures);
  expect(await f.worker.log.undo(input)).toMatchObject(f.warning);

  f.setTime(startedAt + 60_000);
  closeStartedRun(f, f.worker);
  const mutate = f.worker.store.mutate.bind(f.worker.store);
  const interrupt = vi.spyOn(f.worker.store, "mutate").mockImplementation(async (...args) => {
    const run = await mutate(...args);
    if (run.decisionStop?.phase === "complete") throw new Error("Interrupted after persisting the complete stop marker");
    return run;
  });
  try {
    await f.worker.log.resume(projectId);
  } finally {
    interrupt.mockRestore();
  }
  expect(f.worker.store.get(runId)).toMatchObject({ decisionStop: { phase: "complete", decisionId: input.decisionId } });
  expect(await f.worker.log.read(projectId)).toMatchObject([{ undo: { state: "doing", step: "audit" } }]);
  expect(f.stopStartedRun).toHaveBeenCalledTimes(2);
  expect(await f.audits()).toHaveLength(1);

  const restarted = await f.boot();
  closeStartedRun(f, restarted);
  f.setTime(startedAt + 120_000);
  await restarted.log.resume(projectId);
  expect(await restarted.log.read(projectId)).toMatchObject([{ undo: { state: "done" } }]);
  expect(await restarted.log.undo(input)).toMatchObject({ kind: "ok" });
  expect(f.stopStartedRun).toHaveBeenCalledTimes(2);
  expect(f.reopenAtPoint).toHaveBeenCalledOnce();
  expect(await f.audits()).toHaveLength(1);
  await restarted.store.archiveRun(runId);
});

it("counts a non-UI Undo on the durable reopen day after stop delay and a restart before the log journal", async () => {
  const f = await fixture();
  const worker = await f.boot();
  await worker.store.create({ ...createRun({ id: runId, leadAgentId: "lead", workspaceId: "workspace", title: "QA",
    mode: "team", now: when }), projectId, itemId: f.item.id });
  const receipt = f.receipt();
  if (receipt.effect.kind !== "exit") throw new Error("Missing exit fixture");
  await worker.record({ ...receipt, effect: { ...receipt.effect, startedRunId: runId } });
  const admissionAt = new Date(f.clock()).toISOString();
  f.stopStartedRun.mockResolvedValueOnce({ confirmed: false, failures: [], workspaceId: "workspace", worktreePath: null });
  expect(await worker.log.undo(input)).toMatchObject({ kind: "pending-not-reopened" });

  const midnight = new Date(2026, 11, 20).toISOString();
  const reopenedAt = new Date(2026, 11, 20, 0, 1).toISOString();
  const resumedAt = new Date(2026, 11, 20, 1).toISOString();
  f.setTime(Date.parse(reopenedAt));
  closeStartedRun(f, worker);
  const saveReopen = f.reopenAtPoint.getMockImplementation()!;
  f.reopenAtPoint.mockImplementationOnce(async (...args) => {
    await saveReopen(...args);
    throw new Error("Interrupted after durable reopen, before its log mirror");
  });
  expect(await worker.log.undo(input)).toMatchObject({ kind: "worker-error" });
  expect(await f.audits()).toEqual([]);
  const reopened = await f.items.get(f.item.id);
  expect(reopened).toMatchObject({ status: "needs", updatedAt: reopenedAt, flow: { awaiting: { point: "exit", at: admissionAt } } });

  f.setTime(Date.parse(resumedAt));
  const restarted = await f.boot();
  closeStartedRun(f, restarted);
  await restarted.log.resume(projectId);
  expect(await restarted.log.undo(input)).toMatchObject({ kind: "ok" });
  expect(await f.items.get(f.item.id)).toEqual(reopened);
  expect(await f.audits()).toMatchObject([{ at: reopenedAt, data: { decisionId: receipt.decisionId } }]);
  expect(await restarted.log.list(query)).toMatchObject({ counts: { decided: 0, undone: 1, undoable: 0 } });
  const digest = jevDigestSection(restarted.log);
  expect(await digest.build({ since: new Date(Date.parse(when) - 1).toISOString(), until: midnight }, projectId))
    .toMatchObject({ counts: { decided: 1, undone: 0 } });
  expect(await digest.build({ since: midnight, until: resumedAt }, projectId))
    .toMatchObject({ counts: { decided: 0, undone: 1 } });
});

it.each([
  { kind: "plancheck", before: { workstream: "development", block: "plan", importedPlan: { path: "docs/plan.md", digest: "digest", taskIds: ["T0"] }, candidates: ["team"] } },
  { kind: "cmdcheck", before: { workstream: "development", block: "command", commandId: "verify", executionId: "execution", exitCode: 0 } },
  { kind: "docscheck", before: { workstream: "development", block: "docs", baseRevision: "base", headRevision: "head", files: ["README.md"] } },
] as const)("replays the exact injected $kind visit after an interrupted reopen", async ({ kind, before }) => {
  const f = await fixture();
  const worker = await f.boot();
  const effect = { kind, before, visitId: when, afterId: "next", revision: 1, startedRunId: null } as AppliedReceipt["effect"];
  await worker.record(f.receipt({ point: kind, effect }));
  f.reopenAtPoint.mockRejectedValueOnce(new Error("interrupted before reopen"));
  expect(await worker.log.undo(input)).toMatchObject({ kind: "worker-error" });
  expect(await f.audits()).toEqual([]);
  const { log } = await f.boot();
  await log.resume(projectId);
  expect(await log.undo(input)).toMatchObject({ kind: "ok" });
  expect(f.reopenAtPoint).toHaveBeenLastCalledWith(effect, expect.objectContaining({ operationId: input.operationId,
    visitAt: f.reopenAtPoint.mock.calls[0][1].visitAt }));
  expect(await f.items.get(f.item.id)).toMatchObject({ status: "needs", flow: { awaiting: { point: kind } } });
  expect(await f.audits()).toHaveLength(1);
});

it("refuses new applied Undo without a reopen adapter, before stopping the run or admitting intent", async () => {
  const f = await fixture();
  const worker = await f.boot(undefined, { reopenAtPoint: undefined });
  await worker.store.create({ ...createRun({ id: runId, leadAgentId: "lead", workspaceId: "workspace",
    mode: "team", title: "Started by Jev", now: when }), projectId, itemId: f.item.id });
  const receipt = f.receipt();
  if (receipt.effect.kind !== "exit") throw new Error("Missing exit fixture");
  await worker.record({ ...receipt, runId, effect: { ...receipt.effect, startedRunId: runId } });
  const before = await worker.log.read(projectId);
  expect(await worker.log.undo(input)).toMatchObject({ kind: "worker-error" });
  expect(await worker.log.read(projectId)).toEqual(before);
  expect(worker.store.get(runId)).toMatchObject({ status: "active" });
  expect(f.stopStartedRun).not.toHaveBeenCalled();
  expect(await f.audits()).toEqual([]);
});

it.each(["stale", "expired", "passed-gate", "shipped", "later-decision", "not-undoable"])("refuses %s without changing the item, log or audit", async reason => {
  const f = await fixture();
  const worker = await f.boot();
  await worker.record(reason === "not-undoable" ? f.receipt({ outcome: "advice", effect: { kind: "none" } }) : f.receipt());
  if (reason === "expired") f.setTime(Date.parse(when) + UNDO_WINDOW_MS);
  if (reason === "passed-gate") await f.writer.recordOnce("gate", { kind: "you", action: "gate-approved", actor: "user",
    text: "Passed the owner gate", projectId, itemId: f.item.id }, new Date(f.clock()).toISOString());
  if (reason === "shipped") await f.items.setFlowState(f.item.id, null, "shipped", new Date(f.clock()).toISOString());
  if (reason === "later-decision") await worker.record(f.receipt({ decisionId: "standing", commitSequence: 2 }));
  const before = await f.items.get(f.item.id);
  const history = await worker.log.read(projectId);
  const final = ["passed-gate", "shipped", "later-decision"].includes(reason);
  expect(await worker.log.undo({ ...input, expectedRevision: reason === "stale" ? 0 : 1 })).toMatchObject({
    kind: final ? "final" : reason, message: expect.any(String), ...(final && { reason }),
  });
  expect(await f.items.get(f.item.id)).toEqual(before);
  expect(await worker.log.read(projectId)).toEqual(history);
  expect(await f.audits()).toEqual([]);
  expect(f.stopStartedRun).not.toHaveBeenCalled();
  expect(f.reopenAtPoint).not.toHaveBeenCalled();
});

it.each([1, 2])("refuses an older or original Jev pass after check %i releases, even with a stale revision and after restart", async releaseCheck => {
  const f = await fixture();
  const first = await f.boot();
  await f.appliedUi(first, { releaseCheck });
  const grant = { operationId: "grant", consumer: "next-stage", visit: when };
  await first.ui.commitUiRelease(runId, [{ taskId, check: releaseCheck, resolutionGeneration: 1 }], grant);
  const worker = await f.boot();
  const before = worker.store.get(runId);
  expect(await worker.log.undo({ ...input, expectedRevision: 0 })).toMatchObject({ kind: "final", reason: "downstream-released" });
  expect(worker.store.get(runId)).toEqual(before);
  expect(await f.audits()).toEqual([]);
  expect(f.reopenAtPoint).not.toHaveBeenCalled();
  expect(f.stopStartedRun).not.toHaveBeenCalled();
});

it.each(["source-intent", "reopened", "audit"] as const)("recovers a closed UI check after %s interruption, fencing old release authority", async crash => {
  const f = await fixture();
  const first = await f.boot(ui => {
    if (crash === "source-intent") {
      const begin = ui.beginUiUndo;
      vi.spyOn(ui, "beginUiUndo").mockImplementationOnce(async (...args) => { await begin(...args); throw new Error("interrupted after intent"); });
    } else if (crash === "reopened") {
      const finish = ui.finishUiUndo;
      vi.spyOn(ui, "finishUiUndo").mockImplementationOnce(async (...args) => { await finish(...args); throw new Error("interrupted after restore"); });
    }
  });
  if (crash === "audit") f.audit.recordOnce.mockRejectedValueOnce(new Error("interrupted before audit"));
  await f.appliedUi(first, { closed: true });
  await expect(first.store.archiveRun(runId)).rejects.toThrow();
  expect(await first.log.list(query)).toMatchObject({ rows: [{ undo: { state: "available" } }] });
  await first.log.undo(input);
  await expect(first.ui.commitUiRelease(runId, [{ taskId, check: 1, resolutionGeneration: 1 }],
    { operationId: "stale-grant", consumer: "next-stage", visit: when })).rejects.toThrow();
  expect(await f.audits()).toEqual([]);
  if (crash === "source-intent") {
    expect(first.store.get(runId)).toMatchObject({ status: "closed", uiLedger: { undo: { decisionId: input.decisionId, operationId: input.operationId } } });
    await expect(first.store.archiveRun(runId)).rejects.toThrow();
  } else {
    expect(first.store.get(runId)).toMatchObject({ status: "active", endedAt: null, tasks: [{ uiCheck: { state: "waiting" } }] });
  }
  const savedReopenAt = new Date(f.clock()).toISOString();
  f.setTime(Date.parse(when) + UNDO_WINDOW_MS + 1);
  if (crash !== "source-intent") {
    await first.store.mutate(runId, current => ({ ...current, title: "Edited after midnight", updatedAt: new Date(f.clock()).toISOString() }));
  }
  const worker = await f.boot();
  await worker.log.resume(projectId);
  await worker.log.resume(projectId);
  expect(await worker.log.undo(input)).toMatchObject({ kind: "ok" });
  expect(worker.store.get(runId)).toMatchObject({ status: "active", endedAt: null, tasks: [{ owner: "qa", result: "Original result",
    uiCheck: { check: 1, resolutionGeneration: 1, state: "waiting", undoneResolution: { decisionId: input.decisionId, resolutionGeneration: 1 } } }] });
  expect(await f.audits()).toEqual([expect.objectContaining({ data: expect.objectContaining({ decisionId: input.decisionId }),
    ...(crash !== "source-intent" && { at: savedReopenAt }) })]);
  if (crash !== "source-intent") {
    expect(await worker.log.read(projectId)).toMatchObject([{ undo: { undoneAt: savedReopenAt } }]);
    expect(await worker.log.list(query)).toMatchObject({ counts: { undone: 0, undoable: 0 } });
  }
});

it.each([true, false])("fences an injected next block start on the engine transition boundary, start first=%s", async startFirst => {
  const f = await fixture();
  const nextRun = "RNEXT1234";
  const worker = await f.boot(undefined, {
    current: async row => (await f.items.get(row.itemId!))?.flow?.awaiting?.runId === runId,
  });
  const start = () => f.items.withFlowLock(async save => {
    const item = (await f.items.get(f.item.id))!;
    if (item.flow?.awaiting?.runId !== runId) return false;
    await save(item.id, { ...item.flow, awaiting: { ...item.flow.awaiting, runId: nextRun } }, "working",
      new Date(f.clock()).toISOString());
    return true;
  });
  await worker.record(f.receipt());
  if (startFirst) {
    expect(await start()).toBe(true);
    expect(await worker.log.undo(input)).toMatchObject({ kind: "stale" });
    expect(await f.items.get(f.item.id)).toMatchObject({ flow: { awaiting: { runId: nextRun } } });
    expect(await f.audits()).toHaveLength(0);
  } else {
    expect(await worker.log.undo(input)).toMatchObject({ kind: "ok" });
    expect(await start()).toBe(false);
    expect(await f.items.get(f.item.id)).toMatchObject({ flow: { awaiting: { code: "decision-sent-to-you" } } });
    expect(await f.audits()).toHaveLength(1);
  }
});

it("serializes archival after an admitted source intent even when the clock crosses expiry inside the run lock", async () => {
  const f = await fixture();
  const { promise: entered, release: enteredIntent } = barrier();
  const { promise: resume, release: releaseIntent } = barrier();
  const worker = await f.boot(ui => {
    const begin = ui.beginUiUndo;
    vi.spyOn(ui, "beginUiUndo").mockImplementationOnce(async (...args) => {
      const result = await begin(...args);
      enteredIntent();
      await resume;
      return result;
    });
  });
  await f.appliedUi(worker, { closed: true });
  const operation = worker.log.undo(input);
  let archiving: Promise<unknown> | undefined;
  try {
    await Promise.race([entered, operation.then(() => { throw new Error("Source intent did not commit"); })]);
    f.setTime(Date.parse(when) + UNDO_WINDOW_MS + 1);
    archiving = expect(worker.store.archiveRun(runId)).rejects.toThrow();
  } finally {
    releaseIntent();
  }
  await archiving;
  expect(await operation).toMatchObject({ kind: "ok" });
  expect(worker.store.get(runId)).toMatchObject({ status: "active", tasks: [{ uiCheck: { check: 1, state: "waiting" } }] });
  expect(await worker.store.readArchived(runId)).toBeUndefined();
  expect(await f.audits()).toHaveLength(1);
});

function barrier() {
  let release!: () => void;
  const promise = new Promise<void>(resolve => { release = resolve; });
  return { promise, release };
}

it("preserves a busy namespace without changes, then recovers after the lock owner releases it", async () => {
  const f = await fixture();
  const worker = await f.boot();
  await worker.record(f.receipt());
  const before = await worker.log.read(projectId);
  const lock = await acquireWorkLock(f.dir, { stateRoot: f.root });
  try {
    expect(await worker.log.undo(input)).toMatchObject({ kind: "busy" });
    expect(await worker.log.read(projectId)).toEqual(before);
    expect(await f.audits()).toEqual([]);
  } finally {
    await lock.release();
  }
  expect(await worker.log.undo(input)).toMatchObject({ kind: "ok" });
  expect(await f.audits()).toHaveLength(1);
});

it("keeps an unreadable project's bytes and continues interrupted Undo in the next project on global recovery", async () => {
  const f = await fixture();
  const error = vi.fn();
  const options = { projects: async () => ["unreadable-first", projectId], log: error };
  const worker = await f.boot(undefined, options);
  await worker.record(f.receipt());
  f.reopenAtPoint.mockRejectedValueOnce(new Error("interrupted before reopen"));
  expect(await worker.log.undo(input)).toMatchObject({ kind: "worker-error" });
  const damaged = join(f.root, "decisions", `${createHash("sha256").update("unreadable-first").digest("hex")}.json`);
  await mkdir(join(f.root, "decisions"), { recursive: true });
  await writeFile(damaged, "[truncated", { mode: 0o600 });
  const restarted = await f.boot(undefined, options);
  expect(await restarted.log.undo({ ...input, decisionId: "not-indexed" })).toMatchObject({ kind: "unreadable" });
  expect(await f.audits()).toEqual([]);
  await expect(restarted.log.resume()).rejects.toThrow("unreadable");
  await expect(restarted.log.resume()).rejects.toThrow("unreadable");
  expect(await readFile(damaged, "utf8")).toBe("[truncated");
  expect(error).toHaveBeenCalled();
  expect(await restarted.log.read(projectId)).toMatchObject([{ undo: { state: "done" } }]);
  expect(await f.audits()).toHaveLength(1);
});

it("resolves and admits the readable project's eligible Undo without overwriting a corrupt unrelated history", async () => {
  const f = await fixture();
  const other = "unreadable-first";
  const worker = await f.boot(undefined, { projects: async () => [other, projectId] });
  await worker.record(f.receipt());
  const damaged = join(f.root, "decisions", `${createHash("sha256").update(other).digest("hex")}.json`);
  await writeFile(damaged, "[truncated", { mode: 0o600 });

  const target = await worker.log.target(input.decisionId);
  expect(target).toMatchObject({ projectId, revision: input.expectedRevision });
  expect(await worker.log.undoFor(input.decisionId)).toMatchObject({ decisionId: input.decisionId, state: "available" });
  expect(await worker.log.undo(input, target!.projectId)).toMatchObject({ kind: "ok" });
  expect(await f.audits()).toHaveLength(1);
  expect(await readFile(damaged, "utf8")).toBe("[truncated");
});

it("admits a known project's Undo despite a corrupt durable receipt in another project", async () => {
  const f = await fixture();
  const other = "other-project";
  const worker = await f.boot(undefined, { projects: async () => [other, projectId] });
  await worker.record(f.receipt());
  const otherRun = "RCAFEBABE";
  const corrupt = f.receipt({ projectId: other, decisionId: "other-decision", runId: "wrong-run" });
  await worker.store.create({ ...createRun({ id: otherRun, leadAgentId: "other-lead", workspaceId: "other-workspace",
    title: "Other project", mode: "team", now: when }), projectId: other, decisionReceipts: [corrupt] });

  expect(await worker.log.target(input.decisionId)).toMatchObject({ projectId, revision: input.expectedRevision });
  expect(await worker.log.undoFor(input.decisionId)).toMatchObject({ decisionId: input.decisionId, state: "available" });
  expect(await worker.log.undo(input, projectId)).toMatchObject({ kind: "ok" });
  expect(await worker.log.read(projectId)).toMatchObject([{ undo: { state: "done" } }]);
  expect(await f.audits()).toHaveLength(1);
  expect(worker.store.get(otherRun)?.decisionReceipts).toEqual([corrupt]);
});

it("fails closed when a durable receipt violates the known project's run invariant", async () => {
  const f = await fixture();
  const worker = await f.boot();
  await worker.record(f.receipt());
  const corrupt = f.receipt({ decisionId: "other-decision", runId: "wrong-run" });
  await worker.store.create({ ...createRun({ id: "RCAFEBABE", leadAgentId: "other-lead", workspaceId: "other-workspace",
    title: "Same project", mode: "team", now: when }), projectId, decisionReceipts: [corrupt] });
  const before = await worker.log.read(projectId);

  expect(await worker.log.undo(input, projectId)).toMatchObject({ kind: "unreadable" });
  expect(await worker.log.read(projectId)).toEqual(before);
  expect(f.reopenAtPoint).not.toHaveBeenCalled();
  expect(await f.audits()).toEqual([]);
});

it("refuses an ambiguous decision id without admitting either project's Undo", async () => {
  const f = await fixture();
  const other = "other-project";
  const worker = await f.boot(undefined, { projects: async () => [other, projectId] });
  await worker.record(f.receipt());
  await worker.record(f.receipt({ projectId: other, itemId: null }));
  const before = await Promise.all([worker.log.read(projectId), worker.log.read(other)]);
  await expect(worker.log.target(input.decisionId)).rejects.toThrow();
  expect(await worker.log.undo(input)).toMatchObject({ kind: "unreadable" });
  expect(await Promise.all([worker.log.read(projectId), worker.log.read(other)])).toEqual(before);
  expect(f.reopenAtPoint).not.toHaveBeenCalled();
  expect(await f.audits()).toEqual([]);
});

it("recovers after the run was stopped but before reopening, without touching unrelated runs", async () => {
  const f = await fixture();
  const first = await f.boot();
  const create = (id: string) => first.store.create({ ...createRun({ id, leadAgentId: "lead", workspaceId: "workspace",
    title: "QA", mode: "team", now: when }), projectId, itemId: f.item.id });
  await create(runId);
  const unrelated = "RCAFEBABE";
  await create(unrelated);
  const unrelatedPath = join(f.dir, "runs", `${unrelated}.json`);
  const unrelatedBytes = await readFile(unrelatedPath);
  const receipt = f.receipt();
  if (receipt.effect.kind !== "exit") throw new Error("Missing exit fixture");
  await first.record({ ...receipt, runId, effect: { ...receipt.effect, startedRunId: runId } });
  closeStartedRun(f, first);
  f.reopenAtPoint.mockRejectedValueOnce(new Error("interrupted after stop"));
  expect(await first.log.undo(input)).toMatchObject({ kind: "worker-error" });
  expect(first.store.get(runId)).toMatchObject({ status: "closed", endReason: "stopped", decisionStop: { phase: "closed" } });
  expect(await f.audits()).toEqual([]);

  const noAdapter = await f.boot(undefined, { reopenAtPoint: undefined });
  expect(await noAdapter.log.undo(input)).toMatchObject({ kind: "worker-error" });
  expect(noAdapter.store.get(runId)).toMatchObject({ status: "closed", decisionStop: { operationId: input.operationId } });
  const restarted = await f.boot();
  closeStartedRun(f, restarted);
  await restarted.log.resume(projectId);
  expect(await restarted.log.undo(input)).toMatchObject({ kind: "ok" });
  expect(restarted.store.get(runId)).toMatchObject({ status: "closed", decisionStop: { phase: "complete", decisionId: receipt.decisionId } });
  expect(await readFile(unrelatedPath)).toEqual(unrelatedBytes);
  expect(f.stopStartedRun.mock.calls.map(([id]) => id)).toEqual([runId, runId]);
  expect(await f.items.get(f.item.id)).toMatchObject({ status: "needs", flow: { awaiting: { point: "exit" } } });
  expect(await f.audits()).toHaveLength(1);
});

it("refuses expired Undo without recreating a run when archive wins the boundary", async () => {
  const f = await fixture();
  const worker = await f.boot();
  await f.appliedUi(worker, { closed: true });
  f.setTime(Date.parse(when) + UNDO_WINDOW_MS + 1);
  await worker.store.archiveRun(runId);
  const archived = await worker.store.readArchived(runId);
  expect(archived).toMatchObject({ id: runId, status: "closed" });
  expect(await worker.log.undo(input)).toMatchObject({ kind: "expired" });
  expect(worker.store.get(runId)).toBeUndefined();
  expect(await worker.store.readArchived(runId)).toEqual(archived);
  expect(await f.audits()).toEqual([]);
});
