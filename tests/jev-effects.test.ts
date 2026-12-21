import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { createRun, type Run } from "../src/shared/collab";
import { appliedReceiptSchema, type DecisionEffect } from "../src/shared/decision-log";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import type { EngineQuestion } from "../src/shared/item-flow";
import { createDecisionEffects, decisionReceipt } from "../src/worker/decision-effects";
import { Decider } from "../src/worker/decisions";
import { createEngine } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryState } from "../src/worker/factory-state";
import { FactoryWriter } from "../src/worker/factory-writer";
import { createRoleDecisions } from "../src/worker/role-start-check";
import { createRouting } from "../src/worker/routing";
import { Store } from "../src/worker/store";
import { createStuckDecision } from "../src/worker/stuck-decision";
import { WorkItems } from "../src/worker/work-items";

const at = "2026-03-08T06:00:00.000Z";
const visitAt = "2026-03-08T07:00:00.000Z";
const runId = "RDEADBEEF";
const projectId = "repo";
const block = "qa", workstream = "development";
const cases: { effect: Exclude<DecisionEffect, { kind: "none" }>; answer: string; question?: EngineQuestion; live?: boolean }[] = [];
const base = { visitId: "visit", afterId: "answer", revision: 2, startedRunId: null };
const stage = { workstream, block };
const plans = ["docs/plans/a.md", "docs/plans/b.md"];
const docs = { files: ["docs/setup.md"], baseRevision: "base", headRevision: "head" };
cases.push(
  { answer: "development/qa", effect: { ...base, kind: "route", before: { target: null } } },
  { answer: "#2", effect: { ...base, kind: "dupe", before: { candidateIds: ["#2", "#7"] } } },
  { answer: "development/qa", live: true, effect: { ...base, kind: "route", before: { target: null } } },
  { answer: "#2", live: true, effect: { ...base, kind: "dupe", before: { candidateIds: ["#2", "#7"] } } },
  { answer: plans[0], effect: { ...base, kind: "plancheck", before: { ...stage, candidates: plans, importedPlan: null } },
    question: { point: "plancheck", plans } },
  { answer: "pass", effect: { ...base, kind: "exit", before: { ...stage, stageRunId: runId } },
    question: { point: "exit", runId, outcome: "unclear", taskStatuses: "T1: dropped" } },
  { answer: "yes", effect: { ...base, kind: "cmdcheck", before: { ...stage, executionId: "inv", commandId: "unit", exitCode: 1 } },
    question: { point: "cmdcheck", executionId: "inv", command: "unit", exitCode: 1, duration: 40, exit: false, outputTail: "retry", original: "fail" } },
  { answer: "yes", effect: { ...base, kind: "docscheck", before: { ...stage, ...docs } }, question: { point: "docscheck", ...docs, diff: "+setup" } },
  { answer: "pass", effect: { ...base, kind: "uicheck", before: { state: "done", owner: "qa", result: "tested", holdId: `${runId}:T1:1:1` } } },
  { answer: "holds", effect: { ...base, kind: "rolestart", before: { role: "qa", conditionId: "check" } } },
  { answer: "wait", effect: { ...base, kind: "stuck", before: { role: "lead", agentId: "lead", model: "fast", escalationId: "limit" } } },
);

it.each(cases)("honors $effect.kind Undo on restart (live: $live)", async ({ effect, answer, question, live }) => {
  const root = await mkdtemp(join(tmpdir(), "jev-effects-"));
  onTestFinished(() => rm(root, { force: true, recursive: true }));
  const dir = join(root, "ns");
  const settings = defaultFactorySettings();
  const flows = Object.fromEntries(FLOW_PRESETS.map(({ id, flow }) => [id, { flow }]));
  const project = { root, settings, flows };
  const items = new WorkItems(dir, { stateRoot: root });
  const item = await items.create({ projectId, title: "Check", kind: "bug", source: "manual" }, at);
  const store = new Store(dir);
  await store.load();
  function boot(runs: Store) {
    const effects = createDecisionEffects();
    const writer = new FactoryWriter(items, new EventLog(dir, { stateRoot: root }), () => at);
    const decisions = { effects, store: runs, askDecision: vi.fn(), record: vi.fn(), now: Date.now,
      settings: async () => project, live: async () => true };
    createRouting({ items, writer, project: vi.fn(), readFlows: vi.fn(), decisions, clock: () => at });
    createEngine({ items, writer, state: new FactoryState(root, dir), project: async () => project, clock: () => at,
      decisions: { ...decisions, run: id => runs.get(id), decider: new Decider({ resolveTeam: async () => null }) } });
    createStuckDecision({ ...decisions, items });
    const roles = createRoleDecisions({ ...decisions, advance: vi.fn(), log: vi.fn() });
    onTestFinished(roles.dispose);
    return effects;
  }
  const point = effect.kind;
  const flow = step({ ...project, at, projectId, itemId: item.id }, null, { type: "enter", receiptId: "seed", ...stage, at }).state!;
  const active = flow.pendingEffect;
  if (!active || active.type !== "start-stage") throw new Error("Missing stage");
  const subject = { projectId, point, at, revision: 2, commitSequence: 2, itemId: item.id, runId,
    ...(point === "uicheck" && { taskId: "T1", check: 1, resolutionGeneration: 1 }) };
  const decisionId = `${point}:${active.id}`;
  const receipt = decisionReceipt(subject, { decisionId, answer, asked: true, reused: false, by: "jev", mode: "decide", score: 0.9,
    advice: null, outcome: "jev-decided", note: null, fallback: "send-to-owner", threshold: 0.85, latencyMs: 10, question: "Proceed?" },
  boot(store).describeEffect({ ...effect, visitId: active.visit }));
  expect(appliedReceiptSchema.safeParse({ ...receipt, effect: { kind: "none" } }).success).toBe(false);
  expect(appliedReceiptSchema.safeParse({ ...receipt, effect: { ...receipt.effect, before: {} } }).success).toBe(false);
  let run: Run = { ...createRun({ id: runId, title: "QA", workspaceId: "ws", leadAgentId: "lead", mode: "team", now: at }),
    itemId: item.id, projectId, factoryVisit: { blockId: block, visitAt: at } };
  if (point === "rolestart") run.startChecks = { qa: { state: "pass", detail: "Holds", tries: 1, boardSeq: 1, at,
    jev: { board: "board", state: "settled", decisionId, tries: 1 } } };
  if (point === "stuck") {
    run.limitWait = [{ agentId: "lead", modelKey: "omp:fast", until: "2026-03-08T08:00:00Z" }];
    run.swaps = [{ decisionId, id: "limit", scope: "lead", role: null, cause: "limit", source: "screen", at, outcome: "waiting",
      from: { agent: "omp", model: "fast", effort: null }, to: null, fromAgentId: "lead", toAgentId: null, resetsAt: run.limitWait[0].until,
      taskIds: [], strategy: "replace" }];
  }
  if (point === "uicheck") run.uiLedger = { attempts: [], resolutions: [], outbox: [], undo: { operationId: "undo", taskId: "T1", decisionId } };
  if (["stuck", "rolestart", "uicheck"].includes(point)) run.decisionReceipts = [receipt];
  await store.create(run);
  if (question) await items.setFlowState(item.id, { ...flow, pendingEffect: { type: "ask-decision", id: active.id, visit: active.visit,
    question, binding: "policy" } }, "working", at);
  const attached = live || (point !== "route" && point !== "dupe");
  await items.setFlowState(item.id, attached ? { ...flow, pendingEffect: { ...active, started: true },
    awaiting: { kind: "stage-run", code: "stage-run", runId, at, reason: "QA" } } : flow, "working", at, {
    expectedRevision: question ? 1 : 0, openVisit: { workstream, stage: block, runId: attached ? runId : null },
    ...(point === "route" && { route: { source: "jev" as const, score: 0.9, decisionId, jev: { answer, score: 0.9, threshold: 0.85 } } }),
    ...(point === "dupe" && { duplicate: { candidates: ["#2", "#7"], decisionId } }),
    decision: run.decisionReceipts ? undefined : receipt,
    ...(attached && { launch: { effectId: active.id, visit: active.visit, at, receipt: { kind: "stage", leadId: "lead", workspacePath: root, runId } } }),
  });
  const restarted = new Store(dir);
  await restarted.load();
  const registry = boot(restarted);
  const [persisted] = restarted.get(runId)?.decisionReceipts ?? await items.pendingDecisions(projectId);
  expect(persisted).toEqual(receipt);
  const { decisionId: id, ...payload } = persisted;
  const record = { ...payload, id, eventId: "event" };
  const applied = record.effect;
  if (applied.kind === "none") throw new Error("Lost effect");
  const reopen = () => items.withFlowLock(save => registry.reopenAtPoint(applied, { record, operationId: "undo", visitAt, save, run: restarted.get(runId) }));
  if (live) {
    const before = await items.get(item.id);
    const activeRun = restarted.get(runId);
    expect(activeRun?.status).toBe("active");
    await expect(reopen()).rejects.toThrow("Routing subject changed");
    expect(await items.get(item.id)).toEqual(before);
    expect(restarted.get(runId)).toEqual(activeRun);
    return;
  }
  await reopen();
  const reopened = await items.get(item.id);
  const current = restarted.get(runId)!;
  if (point === "stuck") {
    expect(current.limitWait).toEqual([]);
    expect(current.swaps).toMatchObject([{ outcome: "asked", decisionId }]);
  } else if (point === "rolestart") expect(current.startChecks?.qa).toMatchObject({ state: "unclear", jev: { state: "undone", decisionId } });
  else if (point === "uicheck") expect(reopened?.flow).toMatchObject({ block, awaiting: { runId, code: "ui-check-waiting", token: "undo" } });
  else {
    expect(reopened?.status).toBe("needs");
    expect(reopened?.flow?.awaiting).toMatchObject({ point, token: "undo", at: visitAt });
    if (point === "dupe") expect(reopened?.duplicate?.candidates).toEqual(["#2", "#7"]);
    if (point === "route") expect(reopened?.route?.source).toBe("fallback");
    if (question) expect(reopened?.flow).toMatchObject({ ...stage, pendingEffect: null, visit: visitAt });
  }
  await reopen();
  expect(await items.get(item.id)).toEqual(reopened);
  expect(restarted.get(runId)).toEqual(current);
});
