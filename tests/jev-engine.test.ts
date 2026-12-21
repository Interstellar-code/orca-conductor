import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { step } from "../src/shared/engine";
import type { EngineQuestion } from "../src/shared/item-flow";
import { CommandRunner } from "../src/worker/commands";
import { resolvePoint, type JevQuestion, type JevResult } from "../src/shared/jev";
import type { AppliedReceipt } from "../src/shared/decision-log";
import { createAskDecision } from "../src/worker/ask-decision";
import { createDecisionEffects } from "../src/worker/decision-effects";
import { Decider, engineDecisions } from "../src/worker/decisions";
import { createEngine, type EngineProject } from "../src/worker/engine";
import { EventLog } from "../src/worker/event-log";
import { FactoryWriter } from "../src/worker/factory-writer";
import { FactoryState } from "../src/worker/factory-state";
import { WorkItems } from "../src/worker/work-items";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const at = "2026-03-08T06:00:00.000Z";
const yes = { kind: "answer", choice: "yes", score: 0.96 } as const;
async function setup() {
  const root = await mkdtemp(join(tmpdir(), "jev-engine-"));
  roots.push(root);
  const dir = join(root, "ns");
  const items = new WorkItems(dir, { stateRoot: root });
  const writer = new FactoryWriter(items, new EventLog(dir, { stateRoot: root }), () => at);
  const state = new FactoryState(root, dir);
  const settings = defaultFactorySettings();
  settings.jev = { enabled: true, model: "jev-latest" };
  for (const point of ["docscheck", "plancheck", "exit", "cmdcheck"] as const) settings.decisions[point] = { mode: "decide" };
  const flow = FLOW_PRESETS.find(p => p.id === "docs")!.flow;
  const project: EngineProject = { root, settings, flows: { docs: { flow } } };
  const item = await items.create({ title: "Docs", details: "", kind: "feature", labels: [], source: "manual", projectId: "repo" }, at);
  const receipt = await items.route(item.id, { origin: "intake", operationId: "route", projectId: "repo" }, at, () => ({
    outcome: { outcome: "routed", target: { workstream: "docs", block: null }, via: "rule", reason: "Docs" }, stage: "in" }));
  await items.acknowledgeRoute(receipt);
  const ask = vi.fn(async (_q: JevQuestion): Promise<JevResult> => yes);
  const record = vi.fn(async (_receipt: AppliedReceipt) => {});
  const decider = new Decider({ resolveTeam: async () => null, baselineFor: async () => "base",
    git: async args => args[0] === "rev-parse" ? "head" : args.includes("--name-only") ? "docs/setup.md\0" : "+See /private/other/doc" });
  const decisions = () => ({ decider, effects: createDecisionEffects(), run: () => undefined, live: async () => true, record,
    askDecision: createAskDecision({ model: { ask }, resolvePoint, settings: () => settings, status: async () => ({ mode: "on" }),
      now: () => Date.parse(at), byDecisionId: async () => null, log: vi.fn() }) });
  const start = () => createEngine({ items, writer, state, project: async () => project, clock: () => at, decisions: decisions(),
    start: async () => ({ kind: "stage", leadId: "lead", workspacePath: root, runId: "run" }),
    observe: (subject, current) => decider.decide(subject, current) });
  const engine = start();
  const get = async () => (await items.get(item.id))!;
  const pending = async () => (await get()).flow!.pendingEffect!;
  await engine.tick();
  const stage = await pending();
  await engine.handle(item.id, { type: "stage-closed", effectId: stage.id, visit: stage.visit, runId: "run", outcome: "done",
    by: "lead", endReason: "lead-closed", tasks: [{ state: "done" }], note: "Docs ready", at });
  const exit = await pending();
  await engine.handle(item.id, { type: "exit-result", effectId: exit.id, visit: exit.visit, result: "pass", detail: "Passed" });
  await engine.tick();
  return { items, project, decisions, get, pending, engine, start, ask, record };
}

it("recovers a pending ask, does not block the tick and commits its outbox with the move to the owner gate", async () => {
  const f = await setup();
  const effect = await f.pending();
  expect(effect).toMatchObject({ type: "ask-decision", question: { point: "docscheck", files: ["docs/setup.md"], diff: "+See [removed]" } });
  const restarted = f.start();
  let finish!: (value: JevResult) => void;
  f.ask.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await restarted.tick();
  await restarted.tick();
  expect(f.ask).toHaveBeenCalledTimes(1);
  expect(f.record).not.toHaveBeenCalled();
  finish(yes);
  await restarted.tick();
  expect((await f.get()).flow).toMatchObject({ block: "dgate", awaiting: { code: "gate-waiting" } });
  const [receipt] = await f.items.pendingDecisions("repo");
  expect(receipt).toMatchObject({ decisionId: `docscheck:${effect.id}`, effect: { kind: "docscheck", before: { baseRevision: "base", headRevision: "head" } } });
  expect(f.record).toHaveBeenCalledWith(receipt);
  expect(await f.items.decisionSnapshot((await f.get()).id, receipt!.decisionId)).toMatchObject({ block: "dcheck", visit: effect.visit });
});

it("discards a late answer after the live policy changes", async () => {
  const f = await setup();
  await f.engine.tick();
  f.project.settings.decisions.docscheck = { mode: "off" };
  await f.engine.tick();
  expect((await f.get()).flow?.block).toBe("dcheck");
  expect(await f.items.pendingDecisions("repo")).toEqual([]);
  expect(f.record).not.toHaveBeenCalled();
});

it.each([ ["exit", 1, false], ["exit-then-jev", 0, false], ["exit-then-jev", 1, true], ["exit-then-jev", null, true], ["jev", 0, true] ] as const)(
  "judge %s exit %s schedules a question: %s", async (judge, exitCode, expected) => {
    const f = await setup();
    const item = await f.get();
    const flow = item.flow!;
    f.project.settings.commands = [{ id: "links", name: "Links", scope: null, line: "test", timeoutMinutes: 1, judge }];
    const command = { type: "run-command", mode: "check", command: "links", source: "named", line: "test", onFail: "stop",
      timeoutMin: 1, visit: flow.visit!, id: "command-1", started: true } as const;
    flow.pendingEffect = command;
    const signal = { type: "command-result", effectId: command.id, visit: command.visit, exitCode, timedOut: exitCode === null, durationMs: 42 } as const;
    const driver = engineDecisions(f.decisions(), f.items);
    const prepared = await driver.prepare(item, f.project, signal, "invocation");
    expect(prepared.type).toBe(expected ? "ask-decision" : "command-result");
    if (prepared.type === "ask-decision") {
      const result = await driver.answer(item, 1, f.project, { type: "ask-decision", question: prepared.question,
        id: "ask", visit: command.visit, binding: prepared.binding });
      expect(result.result).toMatchObject({ outcome: "unavailable", reason: "no-input" });
      expect(f.ask).not.toHaveBeenCalled();
    }
    expect((await driver.prepare(item, f.project, signal)).type).toBe("command-result");
    flow.pendingEffect = { ...command, mode: "run" };
    expect((await driver.prepare(item, f.project, signal, "invocation")).type).toBe("command-result");
  });

it("captures only bounded command output between this invocation's markers", async () => {
  const runner = new CommandRunner({
    terminalAlive: async () => true, closeTerminal: async () => {}, runInTerminal: async () => "term",
    readTerminal: async () => ["secret echoed wrapper", "[conductor:cmd:token] started", "x".repeat(5000), "/outside/file",
      "[conductor:cmd:token] exit 7", "unrelated terminal output"],
  }, () => 123);
  const result = await runner.poll({ line: "test", terminalId: "term", token: "token", timeoutMinutes: 1, startedAt: 0,
    context: { projectId: "repo", commandId: "check", invocationId: "inv", trigger: "block", actor: "conductor", resultPolicy: "configured" } }, false, true);
  expect(result).toMatchObject({ exitCode: 7, outputTail: "x".repeat(3990) + "\n[removed]" });
});

it.each(["pass", "fail"] as const)("unclear exit %s uses the normal stage transition and never a gate approval", async choice => {
  const f = await setup();
  const item = await f.get();
  const state = item.flow!;
  const effect = { type: "evaluate-exit", how: "checks-then-jev", id: "exit", visit: state.visit!, runId: "run" } as const;
  const context = { ...f.project, itemId: item.id, projectId: "repo", at };
  const flow = { ...state, block: "write", pendingEffect: effect };
  const q = { point: "exit", runId: "run", outcome: "unclear", taskStatuses: "T1: dropped" } as const;
  const ask = step(context, flow, { type: "ask-decision", effectId: effect.id, visit: effect.visit, question: q, binding: "test" }).state!;
  const pending = ask.pendingEffect!;
  if (pending.type !== "ask-decision") throw new Error("Missing exit question");
  f.ask.mockResolvedValueOnce({ ...yes, choice });
  const result = await engineDecisions(f.decisions(), f.items).answer({ ...item, flow: ask }, 1, f.project, pending);
  const moved = step(context, ask, result);
  expect(moved.state?.block).toBe(choice === "pass" ? "dcheck" : "write");
  expect(moved.state?.pendingEffect?.type).toBe(choice === "pass" ? "decide" : "start-stage");
  expect(moved.state?.gateOutcome).toBeUndefined();
});

const questions: EngineQuestion[] = [
  { point: "plancheck", plans: ["docs/plans/a.md", "docs/plans/b.md"] },
  { point: "exit", runId: "run", outcome: "unclear", taskStatuses: "T1: dropped" },
  { point: "docscheck", files: ["docs/setup.md"], baseRevision: "base", headRevision: "head", diff: "+See [removed]" },
  { point: "cmdcheck", executionId: "inv", command: "links", exitCode: 1, duration: 10, exit: false, outputTail: "failed", original: "fail" },
];
it.each(questions)("Undo restores the original $point visit to its owner once", async question => {
  const f = await setup();
  const item = await f.get();
  const flow = item.flow!;
  const pending = flow.pendingEffect!;
  if (pending.type !== "ask-decision") throw new Error("Missing pending effect");
  const effect = { ...pending, question };
  flow.pendingEffect = effect;
  if (question.point === "plancheck") flow.planImport = { phase: null, repo: "repo", canonicalPath: "docs/plans/previous.md",
    digest: "sha256:" + "a".repeat(64), review: "required-passed", labels: [1], tasks: [{ title: "Previous task" }] };
  const deps = f.decisions();
  const driver = engineDecisions(deps, f.items);
  const choice = question.point === "plancheck" ? question.plans[0]! : question.point === "exit" ? "pass" : "yes";
  f.ask.mockResolvedValueOnce({ ...yes, choice });
  const answer = await deps.askDecision({ point: question.point, projectId: "repo", repoRoot: f.project.root, rule: null,
    key: effect.id, facts: { plans: ["docs/plans/a.md", "docs/plans/b.md"], outcome: "unclear", fileNames: "docs/setup.md", diff: "new", outputTail: "failed" } });
  await f.items.setFlowState(item.id, flow, "working", at);
  const revision = (await f.items.routeSnapshot(item.id))!.revision;
  const receipt = driver.receipt(item, revision + 1, at, effect, answer);
  await f.items.withFlowLock(save => save(item.id, { ...flow, planImport: undefined, block: "dgate", pendingEffect: null, seq: flow.seq + 1 }, "needs", at,
    { expectedRevision: revision, decision: receipt }));
  const { decisionId, ...rest } = receipt;
  const record = { ...rest, id: decisionId, eventId: "event" };
  const applied = record.effect;
  if (applied.kind === "none") throw new Error("Missing applied effect");
  const reopen = () => f.items.withFlowLock(save => deps.effects.reopenAtPoint(applied, { save, record, operationId: "undo", visitAt: at }));
  await reopen();
  const current = await f.get();
  expect(current.flow).toMatchObject({ block: "dcheck", pendingEffect: null, awaiting: { point: question.point, code: "decision-sent-to-you" } });
  expect(current.flow?.planImport).toEqual(flow.planImport);
  await reopen();
  expect((await f.get()).visits).toEqual(current.visits);
});
