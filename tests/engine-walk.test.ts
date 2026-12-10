import { expect, it } from "vitest";
import { step, type Effect, type EngineInput, type FlowSet, type StepResult } from "../src/shared/engine";
import { FactorySettingsSchema } from "../src/shared/factory-settings";
import { itemFlowSchema } from "../src/shared/item-flow";
import { FlowSchema } from "../src/shared/workstream-flow";

const at = "2026-12-10T12:00:00.000Z";
const pos = { x: 0, y: 0 };
const flow = FlowSchema.parse({ version: 1, name: "Arbitrary workstream", color: "#123456", blocks: [
  { ...pos, id: "start", kind: "start", title: "Intake", sub: "" },
  { ...pos, id: "plan", kind: "gate", title: "Plan", purpose: "plan", who: "owner" },
  { ...pos, id: "build", kind: "team", title: "Build", team: "builder", skills: [], exit: { by: "pr-checks" } },
  { ...pos, id: "branch", kind: "decision", title: "Check scope", question: "Proceed?", by: "rules-then-jev", point: "route" },
  { ...pos, id: "verify", kind: "command", title: "Verify", mode: "check", oneOff: "printf 'ok\\n'" },
  { ...pos, id: "release", kind: "gate", title: "Release", purpose: "release", who: "owner" },
  { ...pos, id: "audit", kind: "team", title: "Audit release", team: "verifier", skills: [], exit: { by: "lead" } },
  { ...pos, id: "done", kind: "end", title: "Shipped", sub: "" },
], links: [
  { id: "first", from: "start", to: "plan", on: "next" },
  { id: "approved", from: "plan", to: "build", on: "approved" },
  { id: "changes", from: "plan", to: "branch", on: "changes" },
  { id: "next", from: "build", to: "branch", on: "next" },
  { id: "yes", from: "branch", to: "verify", on: "yes" },
  { id: "no", from: "branch", to: "done", on: "no" },
  { id: "pass", from: "verify", to: "release", on: "yes" },
  { id: "fail", from: "verify", to: "build", on: "no" },
  { id: "go", from: "release", to: "audit", on: "approved" },
  { id: "sent-back", from: "release", to: "build", on: "changes" },
  { id: "finish", from: "audit", to: "done", on: "next" },
] });

const context = (runReleaseStage = false): FlowSet => ({
  itemId: "W00000001", projectId: "project", at, flows: { delivery: { flow } },
  settings: FactorySettingsSchema.parse({ version: 1, gates: { runReleaseStage } }),
});
const enter = { type: "enter", workstream: "delivery", block: "start", receiptId: "routing-op", at } as const;
const durable = (result: StepResult) => itemFlowSchema.parse(JSON.parse(JSON.stringify(result.state)));
const visit = (result: StepResult) => result.state!.visit!;
const effect = <K extends Effect["type"]>(result: StepResult, type: K): Extract<Effect, { type: K }> => {
  const found = result.effects.find((candidate): candidate is Extract<Effect, { type: K }> => candidate.type === type);
  if (!found) throw new Error(`Missing ${type} effect`);
  return found;
};
const gate = (result: StepResult, decision: "approved" | "changes" | "skipped"): EngineInput => ({
  type: "gate-resolved", authority: "worker", visit: visit(result), operationId: `${visit(result)}:${decision}`, decision, note: decision,
});

it.each([false, true])("walks all kinds and honors Release stage setting %s", (runReleaseStage) => {
  const flows = context(runReleaseStage);
  const plan = step(flows, null, enter);
  expect(step(flows, null, enter)).toEqual(plan);
  expect(step(flows, plan.state, enter).state).toBe(plan.state);
  expect(plan.events.map(({ action }) => action)).toEqual(["stage-moved"]);
  expect(effect(plan, "park").awaiting.kind).toBe("gate");
  const build = step(flows, plan.state, gate(plan, "approved"));
  const stage = effect(build, "start-stage");
  expect(stage).toMatchObject({ block: "build", round: 1 });
  const started = step(flows, build.state, { type: "stage-started", effectId: stage.id, visit: stage.visit, runId: "R00000001" });
  expect(started.events.map(({ action }) => action)).toEqual(["stage-started"]);
  const close = { type: "stage-closed", effectId: stage.id, visit: stage.visit, runId: "R00000001", outcome: "done", by: "lead",
    endReason: "lead-closed", tasks: [{ state: "done" }], note: "Ready", at } as const;
  const checks = step(flows, durable(started), close);
  expect(checks.status).toBe("waiting");
  expect(checks.events.map(({ action }) => action)).toEqual(["finished"]);
  expect(step(flows, checks.state, close).state).toBe(checks.state);
  const exit = effect(checks, "evaluate-exit");
  const pending = step(flows, checks.state, { type: "checks-result", effectId: exit.id, visit: exit.visit, result: "pending", detail: "Running" });
  expect(pending.state).toBe(checks.state);
  const branch = step(flows, pending.state, { type: "checks-result", effectId: exit.id, visit: exit.visit, result: "pass", detail: "Green" });
  const decide = effect(branch, "decide");
  const parked = step(flows, branch.state, { type: "decision", visit: decide.visit, answer: null, by: "rule", detail: "No rule" });
  expect(parked.status).toBe("needs");
  const verify = step(flows, parked.state, { type: "decision", visit: decide.visit, answer: "yes", by: "owner", detail: "Proceed" });
  const command = effect(verify, "run-command");
  const old = { type: "command-result", effectId: `${command.id}:old`, visit: command.visit, exitCode: 0, timedOut: false, durationMs: 42 } as const;
  const persisted = durable(verify);
  expect(step(flows, persisted, old).state).toBe(persisted);
  expect(step(flows, persisted, { ...old, effectId: command.id, visit: exit.visit }).state).toBe(persisted);
  const release = step(flows, persisted, { ...old, effectId: command.id });
  expect(release.state?.block).toBe("release");
  expect(release.events.find(({ kind }) => kind === "command")?.data).toMatchObject({ exitCode: 0, durationMs: 42 });
  const end = step(flows, release.state, gate(release, "approved"));
  if (!runReleaseStage) {
    expect(end.status).toBe("shipped");
    expect(end.events.map(({ action }) => action)).toEqual(["shipped"]);
    expect(end.effects).toEqual([]);
    expect(step(flows, end.state, gate(release, "approved")).state).toBe(end.state);
  } else {
    expect(effect(end, "start-stage").block).toBe("audit");
  }
  const natural = step(flows, parked.state, { type: "decision", visit: decide.visit, answer: "no", by: "owner", detail: "End" });
  expect(natural).toMatchObject({ state: { block: "done" }, status: "shipped" });
});

it.each(["approved", "changes", "skipped"] as const)("persists the worker's %s resolution through a held start and restart", (decision) => {
  const flows = context();
  const plan = step(flows, null, enter);
  const input = gate(plan, decision);
  expect(step(flows, plan.state, { ...input, authority: "agent" } as unknown as EngineInput).state).toBe(plan.state);
  const paused = { ...flows, paused: true };
  const held = step(paused, plan.state, input);
  expect(held.state).toMatchObject({ block: "plan", gateOutcome: { decision, visit: visit(plan) }, held: { reason: "paused" } });
  expect(held.effects).toEqual([]);
  const restarted = durable(held);
  expect(step(paused, restarted, input).state).toBe(restarted);
  expect(step(paused, restarted, { type: "resume" }).state).toBe(restarted);
  const resumed = step(flows, restarted, { type: "resume" });
  expect(resumed.state).toMatchObject({ block: decision === "changes" ? "branch" : "build", held: null, gateOutcome: { decision } });
  expect(step(flows, resumed.state, input).state).toBe(resumed.state);
});

it("reports a validator problem only when its block would be entered", () => {
  const flows = context();
  flows.flows = { delivery: { flow, problems: [{ blockId: "build", code: "PICK_TEAM", text: "Build: pick a team" }] } };
  const plan = step(flows, null, enter);
  expect(plan.status).toBe("needs");
  const refused = step(flows, plan.state, gate(plan, "approved"));
  expect(refused).toMatchObject({ status: "escalated", state: { awaiting: { reason: "Build: pick a team" } }, effects: [] });
});
