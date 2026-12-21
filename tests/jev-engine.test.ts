import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { evaluateStageExit } from "../src/shared/exit-checks";
import { step } from "../src/shared/engine";
import type { EngineQuestion } from "../src/shared/item-flow";
import { resolvePoint, type JevQuestion, type JevResult } from "../src/shared/jev";
import type { AppliedReceipt } from "../src/shared/decision-log";
import { CommandRunner, recoveryOperationId, type RecoveryBinding } from "../src/worker/commands";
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
async function setup(options: { docsFault?: boolean; docsHold?: boolean; docsMode?: "off" | "decide"; docsRule?: boolean;
  answerFault?: boolean; exitMode?: "off" | "decide"; leadClose?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "jev-engine-"));
  roots.push(root);
  const dir = join(root, "ns");
  const items = new WorkItems(dir, { stateRoot: root });
  const writer = new FactoryWriter(items, new EventLog(dir, { stateRoot: root }), () => at);
  const state = new FactoryState(root, dir);
  const settings = defaultFactorySettings();
  settings.jev = { enabled: true, model: "jev-latest" };
  for (const point of ["docscheck", "plancheck", "exit", "cmdcheck"] as const) settings.decisions[point] = { mode: "decide" };
  if (options.docsHold) settings.decisions.docscheck = { mode: "decide", fallback: "hold" };
  if (options.docsMode) settings.decisions.docscheck = { mode: options.docsMode };
  if (options.exitMode) settings.decisions.exit = { mode: options.exitMode };
  const flow = structuredClone(FLOW_PRESETS.find(p => p.id === "docs")!.flow);
  const check = flow.blocks.find(block => block.id === "dcheck");
  if (options.docsRule && check?.kind === "decision") check.rule = { when: [{ labels: ["documentation"] }], answer: "yes", otherwise: "no" };
  const project: EngineProject = { root, settings, flows: { docs: { flow } } };
  const item = await items.create({ title: "Docs", details: "", kind: "feature", labels: [], source: "manual", projectId: "repo" }, at);
  const receipt = await items.route(item.id, { origin: "intake", operationId: "route", projectId: "repo" }, at, () => ({
    outcome: { outcome: "routed", target: { workstream: "docs", block: null }, via: "rule", reason: "Docs" }, stage: "in" }));
  await items.acknowledgeRoute(receipt);
  const ask = vi.fn(async (_q: JevQuestion): Promise<JevResult> => yes);
  const record = vi.fn(async (_receipt: AppliedReceipt) => {});
  const git = vi.fn(async (args: string[]) => {
    if (options.docsFault) throw new Error("Documentation unavailable");
    return args[0] === "rev-parse" ? "head" : args.includes("--name-only") ? "docs/setup.md\0" : "+See /private/other/doc";
  });
  const decider = new Decider({ resolveTeam: async () => null, baselineFor: async () => "base", git });
  const answerFault = vi.fn(async () => { throw new Error("Decision unavailable"); });
  const decisions = () => ({ decider, effects: createDecisionEffects(), run: () => undefined, live: async () => true, record,
    askDecision: options.answerFault ? answerFault
      : createAskDecision({ model: { ask }, resolvePoint, settings: () => settings, status: async () => ({ mode: "on" }),
        now: () => Date.parse(at), byDecisionId: async () => null, log: vi.fn() }) });
  const start = (current = project) => createEngine({ items, writer, state, project: async () => current, clock: () => at, decisions: decisions(),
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
  const verdict = options.leadClose ? evaluateStageExit({ id: "run", status: "closed", endReason: "lead-closed", outcome: "done",
    outcomeBy: "lead", supersededBy: null, tasks: [] }, "checks-then-jev", settings) : { result: "pass" as const, detail: "Passed" };
  await engine.handle(item.id, { type: "exit-result", effectId: exit.id, visit: exit.visit, ...verdict });
  await engine.tick();
  return { items, project, decisions, get, pending, engine, start, ask, record, git, answerFault };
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

it.each(["off", "decide"] as const)("a definite docs rule wins with Jev %s", async docsMode => {
  const f = await setup({ docsMode, docsRule: true });
  expect((await f.get()).flow?.block).toBe("write");
  expect(f.ask).not.toHaveBeenCalled();
  expect(f.git).not.toHaveBeenCalled();
});

it("uses the owner fallback without preparing docs when Jev is off", async () => {
  const f = await setup({ docsMode: "off" });
  expect((await f.get()).flow).toMatchObject({ block: "dcheck", awaiting: { code: "decision-sent-to-you", point: "docscheck" } });
  expect(f.ask).not.toHaveBeenCalled();
  expect(f.git).not.toHaveBeenCalled();
});

it.each(["off", "decide"] as const)("definite lead close wins with exit mode %s", async exitMode => {
  const f = await setup({ exitMode, leadClose: true });
  expect(await f.pending()).toMatchObject({ type: "ask-decision", question: { point: "docscheck" } });
  expect((await f.get()).flow?.block).toBe("dcheck");
  expect(f.ask).not.toHaveBeenCalled();
});

it.each(["prepare", "answer", "revalidate"] as const)("settles a docs %s fault once at the configured fallback", async fault => {
  const f = await setup({ docsFault: fault === "prepare", docsHold: true, answerFault: fault === "answer" });
  if (fault === "revalidate") {
    f.git.mockRejectedValue(new Error("Documentation unavailable"));
    await f.engine.tick();
  }
  await f.engine.tick();
  await f.engine.tick();
  const settled = await f.get();
  expect(settled.flow).toMatchObject({ block: "dcheck", pendingEffect: { type: "park" },
    awaiting: { code: "decision-held", point: "docscheck" } });
  const calls = f.git.mock.calls.length;
  await f.engine.tick();
  expect(f.git).toHaveBeenCalledTimes(calls);
  expect(f.answerFault).toHaveBeenCalledTimes(fault === "answer" ? 1 : 0);
  expect(f.ask).toHaveBeenCalledTimes(fault === "revalidate" ? 1 : 0);
  expect((await f.get()).visits).toEqual(settled.visits);
  expect(await f.items.pendingDecisions("repo")).toEqual([]);
});

it.each([
  ["exit", 0, "decide", false, false], ["exit", 1, "decide", false, false],
  ["exit-then-jev", 0, "decide", false, false], ["exit-then-jev", 1, "decide", true, false], ["exit-then-jev", null, "decide", true, false],
  ["jev", 0, "decide", true, false], ["jev", 1, "decide", true, false], ["jev", 0, "decide", true, true],
  ["jev", 0, "off", false, false], ["jev", 1, "off", false, false],
  ["jev", 0, "advise", true, false], ["jev", 1, "advise", true, false],
] as const)("recovered %s command exit %s in %s mode asks: %s (missing output: %s)", async (judge, exitCode, mode, asks, missingOutput) => {
  const f = await setup();
  const item = await f.get();
  const flow = item.flow!;
  const development = FLOW_PRESETS.find(p => p.id === "development")!.flow;
  const project = { ...f.project, flows: { docs: { flow: development } } };
  const consumer = f.start(project);
  f.project.settings.commands = [{ id: "unit", name: "Unit", scope: null, line: "test", timeoutMinutes: 1, judge }];
  f.project.settings.decisions.cmdcheck = { mode };
  const effect = { type: "run-command", mode: "check", command: "unit", source: "named", line: "test", onFail: "stop",
    timeoutMin: 1, visit: flow.visit!, id: "command-recovery" } as const;
  const context = { projectId: "repo", commandId: "unit", invocationId: "inv-recovery", actor: "conductor", trigger: "block", resultPolicy: "exit-only" } as const;
  const outputTail = missingOutput ? undefined : "fixture output from the recovered invocation";
  const claim = { kind: "engine", itemId: item.id, effectId: effect.id, visit: effect.visit } as const;
  const binding: RecoveryBinding = { version: 1, context, claim, cwd: f.project.root, token: "token", generation: "generation",
    target: { command: "unit", line: "test", configRevision: "revision" } };
  const ack = { version: 1, binding, operationId: recoveryOperationId(binding), outcome: { kind: "result",
    result: { exitCode, timedOut: exitCode === null, durationMs: 42, completedAt: at, outputTail } } } as const;
  await f.items.setFlowState(item.id, { ...flow, block: "xcheck", pendingEffect: effect }, "working", at,
    { expectedRevision: (await f.items.routeSnapshot(item.id))!.revision,
      launch: { effectId: effect.id, visit: effect.visit, at, admissionFence: { invocationId: context.invocationId, since: at } } });
  const consumed = await f.items.withFlowLock(async save => consumer.consumeRecovery(save, (await f.items.routeSnapshot(item.id))!, ack, async () => true));
  expect(consumed).toBe(true);
  const result = await f.get();
  await f.items.withFlowLock(async save => expect(await consumer.consumeRecovery(save, (await f.items.routeSnapshot(item.id))!, ack, async () => true)).toBe(false));
  if (!asks) {
    expect(result.flow?.pendingEffect?.type).not.toBe("ask-decision");
    expect(result.flow?.block).toBe(exitCode === 0 ? "qa" : "build");
    expect(f.ask).not.toHaveBeenCalled();
    return;
  }
  expect(result.flow?.pendingEffect).toMatchObject({ type: "ask-decision", question: { point: "cmdcheck", executionId: context.invocationId,
    exitCode, original: exitCode === null ? "unclear" : exitCode === 0 ? "pass" : "fail",
    ...(outputTail === undefined ? {} : { outputTail }) } });
  if (missingOutput) expect(result.flow?.pendingEffect).not.toHaveProperty("question.outputTail");
  f.ask.mockResolvedValue({ ...yes, choice: exitCode === 0 ? "no" : "yes" });
  const restarted = f.start(project);
  await restarted.tick();
  await restarted.tick();
  const verdict = (await f.get()).flow;
  const applies = mode === "decide" && !missingOutput;
  if (applies) expect(verdict?.block).toBe(exitCode === 0 ? "build" : "qa");
  else expect(verdict).toMatchObject({ block: "xcheck", awaiting: { code: "decision-sent-to-you", point: "cmdcheck" } });
  expect(f.ask).toHaveBeenCalledTimes(missingOutput ? 0 : 1);
  expect(f.record).toHaveBeenCalledOnce();
  expect(f.record.mock.calls[0][0]).toMatchObject({ point: "cmdcheck",
    ...(applies ? { outcome: "decided", effect: { kind: "cmdcheck", before: { executionId: context.invocationId } } }
      : missingOutput ? { outcome: "no-answer", reason: "no-input", effect: { kind: "none" } }
      : { outcome: "advice", effect: { kind: "none" } }) });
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
