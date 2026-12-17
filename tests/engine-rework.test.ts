import { expect, it } from "vitest";
import { step, workstreamBusy, type EngineInput, type FlowSet, type StepResult } from "../src/shared/engine";
import { FactorySettingsSchema } from "../src/shared/factory-settings";
import { itemFlowSchema } from "../src/shared/item-flow";
import type { WorkItem } from "../src/shared/work-items";
import { FlowSchema, type Flow, type FlowLink } from "../src/shared/workstream-flow";

const at = "2026-12-10T12:00:00.000Z";
const later = "2026-12-10T13:00:00.000Z";
const first = "W00000001";
const second = "W00000002";
const pos = { x: 0, y: 0 };
const plan = { ...pos, id: "plancheck", kind: "decision", title: "Plan valid?", question: "Does it import?", point: "plancheck", by: "rules-then-jev" };
const team = { ...pos, id: "work", kind: "team", title: "Work", team: "builder", skills: [], exit: { by: "checks" } };
const gate = { ...pos, id: "review", kind: "gate", title: "Review", who: "owner", purpose: "review" };
const command = { ...pos, id: "verify", kind: "command", title: "Verify", mode: "run", oneOff: "exit 1" };
const link = (from: string, to: string, on: FlowLink["on"] = "next", max?: number): FlowLink => ({ id: `${from}-${on}`, from, to, on, ...(max !== undefined && { max }) });

function flow(blocks: unknown[], links: FlowLink[]): Flow {
  return FlowSchema.parse({ version: 1, name: "Custom", color: "#123456", blocks: [
    { ...pos, id: "start", kind: "start", title: "Start", sub: "" }, ...blocks,
    { ...pos, id: "end", kind: "end", title: "End", sub: "" },
  ], links });
}
function context(flows: Record<string, Flow>, reworkLimit = 1): FlowSet {
  return { itemId: first, projectId: "repo", at, settings: FactorySettingsSchema.parse({ version: 1, gates: { reworkLimit } }),
    flows: Object.fromEntries(Object.entries(flows).map(([id, flow]) => [id, { flow }])) };
}
function enter(flows: FlowSet, workstream = "alpha"): StepResult {
  return step(flows, null, { type: "enter", workstream, block: "start", receiptId: `${flows.itemId}-route`, at: flows.at });
}
function close(flows: FlowSet, stage: StepResult, result: "pass" | "fail") {
  const effect = stage.effects.find((candidate) => candidate.type === "start-stage")!;
  const closed = step(flows, stage.state, { type: "stage-closed", effectId: effect.id, visit: effect.visit, runId: "R00000001",
    at, by: "lead", endReason: "lead-closed", outcome: result === "pass" ? "done" : "failed", tasks: [], note: "Closed" });
  const check = closed.effects.find((candidate) => candidate.type === "evaluate-exit")!;
  return step(flows, closed.state, { type: "exit-result", effectId: check.id, visit: check.visit, result, detail: `Check ${result}` });
}
function item(id: string, state: NonNullable<StepResult["state"]>): WorkItem {
  return { id, version: 1, createdAt: at, updatedAt: at, details: "", title: "Pipeline", projectId: "repo", workspaceId: null,
    flow: state, projectPath: null, projectName: null, goesTo: null, labels: [], source: "manual", sourceRef: null, kind: "bug", status: "working", visits: [] };
}
const reload = (result: StepResult) => itemFlowSchema.parse(JSON.parse(JSON.stringify(result.state)));
const retry = { type: "retry", authorizationId: "owner-retry-1" } as const;

it("spends one pause-safe same-stage bypass, then applies the same limit again", () => {
  const flows = context({ alpha: flow([team], [link("start", "work"), link("work", "end")]) });
  const refused = close(flows, enter(flows), "fail");
  expect(refused.state?.awaiting).toMatchObject({ code: "rework-limit", limit: 1, continuation: { kind: "same-stage", target: { workstream: "alpha", block: "work" } } });
  expect(refused.events.filter(({ action }) => action === "escalated")).toHaveLength(1);
  const paused = { ...flows, paused: true };
  const held = step(paused, refused.state, retry);
  expect(held.state).toMatchObject({ held: { reason: "paused" }, retry: { startBypass: true }, extraRounds: { "alpha/work": 1 } });
  expect(held.effects).toEqual([]);
  const recovered = reload(held);
  expect(step(paused, recovered, retry).state).toBe(recovered);
  const started = step(flows, recovered, { type: "resume" });
  expect(started.effects).toEqual([expect.objectContaining({ type: "start-stage", block: "work", round: 2, note: "Check fail" })]);
  const failed = close(flows, started, "fail");
  expect(failed.state).toMatchObject({ awaiting: { code: "rework-limit", round: 2, limit: 1 }, extraRounds: { "alpha/work": 1 } });
  const persisted = reload(failed);
  expect(step(flows, persisted, retry).state).toBe(persisted);
  expect(step(flows, persisted, { ...retry, authorizationId: "owner-retry-2" }).effects).toEqual([
    expect.objectContaining({ type: "start-stage", round: 3 }),
  ]);
});

it("retries repeated missing skills without spending a try or bypassing the next rework limit", () => {
  const flows = context({ alpha: flow([team], [link("start", "work"), link("work", "end")]) });
  const started = enter(flows);
  const missing = (state: NonNullable<StepResult["state"]>) => ({
    ...state, pendingEffect: null, awaiting: {
      kind: "escalation" as const, code: "skill-missing" as const, reason: "Skill is not installed", at,
      continuation: { kind: "same-stage" as const, target: { workstream: "alpha", block: "work" } },
    },
  });
  const held = step({ ...flows, holdReason: "paused" }, missing(started.state!), retry);
  expect(held.state).toMatchObject({ retry: { startBypass: false }, held: { reason: "paused" } });
  expect(held.effects).toEqual([]);
  const firstRetry = step(flows, missing(started.state!), retry);
  expect(firstRetry.state).toMatchObject({ tries: { "alpha/work": 1 }, extraRounds: {}, retry: null });
  expect(firstRetry.effects).toEqual([expect.objectContaining({ type: "start-stage", block: "work", round: 1 })]);

  const missingAgain = missing(reload(firstRetry));
  const secondRetry = step(flows, missingAgain, { ...retry, authorizationId: "owner-retry-2" });
  expect(secondRetry.state).toMatchObject({ tries: { "alpha/work": 1 }, extraRounds: {}, retry: null });
  expect(secondRetry.effects).toEqual([expect.objectContaining({ type: "start-stage", block: "work", round: 1 })]);

  const failed = close(flows, secondRetry, "fail");
  expect(failed.state).toMatchObject({
    awaiting: { code: "rework-limit", round: 1, limit: 1 }, tries: { "alpha/work": 1 }, extraRounds: {},
  });
});

it("honors the entering link's cap and retries the persisted cross-flow edge only after admission", () => {
  const alpha = flow([team, plan], [link("start", "work"), link("work", "plancheck"), link("plancheck", "end", "yes"), link("plancheck", "beta/work", "no", 1)]);
  const beta = flow([{ ...team, reworkMax: 3 }], [link("start", "work"), link("work", "end")]);
  const flows = context({ alpha, beta }, 4);
  const decision = close(flows, enter(flows), "pass");
  const state = { ...reload(decision), tries: { ...decision.state!.tries, "beta/work": 1 } };
  const refused = step(flows, state, { type: "decision", by: "plan-check", visit: state.visit!, answer: "no", detail: "Required review not passed" });
  expect(refused.state?.awaiting).toMatchObject({ code: "rework-limit", limit: 1, continuation: { kind: "edge", linkId: "plancheck-no",
    source: { workstream: "alpha", block: "plancheck" }, target: { workstream: "beta", block: "work" } } });
  const retrying = step(flows, refused.state, retry);
  expect(retrying).toMatchObject({ status: "waiting", state: { workstream: "alpha", block: "plancheck", pendingHandoff: { at } }, visit: null, effects: [] });
  expect(retrying.events).toEqual([]);
  const admit = { type: "handoff-admitted", visit: retrying.state!.visit!, linkId: "plancheck-no" } as const;
  const heldBy = item(second, { ...state, workstream: "beta", block: "work" });
  const recovered = reload(retrying);
  expect(step({ ...flows, items: [heldBy] }, recovered, admit).state).toBe(recovered);
  const started = step({ ...flows, items: [] }, recovered, admit);
  expect(started).toMatchObject({ status: "working", state: { workstream: "beta", tries: { "alpha/work": 1, "alpha/plancheck": 1, "beta/work": 2 },
    lastResult: { failure: "Required review not passed" }, extraRounds: { "beta/work": 1 } },
    visit: { openVisit: { workstream: "beta", stage: "work" } }, effects: [{ type: "start-stage", workstream: "beta", block: "work", round: 2 }] });
  expect(started.events.map(({ action }) => action)).toEqual(["stage-moved", "handed-off"]);
  expect(step({ ...flows, items: [] }, started.state, admit).state).toBe(started.state);
});

it("counts the owner's requested changes even at the rework limit", () => {
  const flows = context({ alpha: flow([team, gate], [link("start", "work"), link("work", "review"), link("review", "end", "approved"), link("review", "work", "changes", 1)]) });
  const reviewing = close(flows, enter(flows), "pass");
  const changed = step(flows, reviewing.state, { type: "gate-resolved", authority: "worker", visit: reviewing.state!.visit!, operationId: "changes",
    decision: "changes", note: "Add the boundary case" });
  expect(changed.effects).toEqual([expect.objectContaining({ type: "start-stage", round: 2 })]);
  expect(changed.state?.extraRounds).toEqual({});
});

it("retries a stopped command without changing team tries", () => {
  const flows = context({ alpha: flow([team, command], [link("start", "work"), link("work", "verify"), link("verify", "end")]) });
  const verify = close(flows, enter(flows), "pass");
  const effect = verify.effects.find((candidate) => candidate.type === "run-command")!;
  const exit = { type: "command-result", visit: effect.visit, effectId: effect.id, exitCode: 1, timedOut: false, durationMs: 100 } as const;
  const stopped = step(flows, verify.state, exit);
  expect(stopped.state?.awaiting).toMatchObject({ code: "command-stopped", continuation: { kind: "command-retry", target: { workstream: "alpha", block: "verify" } } });
  const held = step({ ...flows, paused: true }, stopped.state, retry);
  const restarted = step(flows, reload(held), { type: "resume" });
  expect(restarted.state?.tries).toEqual(verify.state?.tries);
  expect(restarted.state?.extraRounds).toEqual({});
  expect(restarted.effects).toEqual([expect.objectContaining({ type: "run-command", line: "exit 1" })]);
  expect(step(flows, reload(restarted), exit).effects).toEqual([]);
});

it.each([false, true])("uses the oldest waiter, breaking equal-time cycles by item ID (tie: %s)", (tie) => {
  const flows = context({
    alpha: flow([team], [link("start", "work"), link("work", "beta/work")]),
    beta: flow([team], [link("start", "work"), link("work", "alpha/work")]),
  });
  const other = { ...flows, itemId: second, at: tie ? at : later };
  const a = close(flows, enter(flows), "pass");
  const b = close(other, enter(other, "beta"), "pass");
  const items = [item(second, reload(b)), item(first, reload(a))];
  const admit = (state: StepResult): EngineInput => ({ type: "handoff-admitted", visit: state.state!.visit!, linkId: "work-next" });
  expect(a.visit).toBeNull();
  expect(b.visit).toBeNull();
  expect(step({ ...other, items }, b.state, admit(b)).state).toBe(b.state);
  const victim = step({ ...flows, items }, a.state, admit(a));
  expect(victim).toMatchObject({ status: "escalated", state: { workstream: "alpha", pendingHandoff: { target: { workstream: "beta" } },
    awaiting: { code: "handoff-capacity-cycle", reason: expect.stringContaining("Take over") } }, visit: null, effects: [] });
  expect(victim.events.map(({ action }) => action)).toEqual(["escalated"]);
  const takenOver = item(first, { ...reload(victim), takenOver: { at: later, worktreePath: null } });
  expect(workstreamBusy("alpha", [takenOver])).toBe(false);
  const moving = step({ ...other, items: [takenOver] }, b.state, admit(b));
  expect(moving.events.map(({ action }) => action)).toEqual(["stage-moved", "handed-off"]);
});

it("lets an older routed visit win capacity ahead of a waiting handoff", () => {
  const flows = context({ alpha: flow([team], [link("start", "work"), link("work", "beta/work")]),
    beta: flow([team], [link("start", "work"), link("work", "end")]) });
  const a = close({ ...flows, at: later }, enter(flows), "pass");
  const input = { type: "handoff-admitted", visit: a.state!.visit!, linkId: "work-next" } as const;
  expect(step({ ...flows, items: [], queued: [{ itemId: second, workstream: "beta", at }] }, a.state, input).state).toBe(a.state);
  expect(step({ ...flows, items: [], queued: [] }, a.state, input).state?.workstream).toBe("beta");
});

it("returns a removed current block to the Inbox, not an unrelated or existing block", () => {
  const flows = context({ alpha: flow([team], [link("start", "work"), link("work", "end")]) });
  const a = enter(flows);
  const input = { type: "block-removed", block: "work" } as const;
  expect(step(flows, a.state, input).state).toBe(a.state);
  const edited = { ...flows, flows: { alpha: { flow: flow([], [link("start", "end")]) } } };
  expect(step(edited, a.state, { ...input, block: "other" }).state).toBe(a.state);
  const removed = step(edited, { ...reload(a), takenOver: { at, worktreePath: "/worktrees/old" } }, input);
  expect(removed).toMatchObject({ state: null, status: "open", effects: [], visit: { closeNote: expect.stringContaining("work") } });
  expect(removed.events.map(({ action }) => action)).toEqual(["returned-to-inbox"]);
  expect(step(edited, removed.state, input).events).toEqual([]);
});

it("retains the exact reviewed Tasks-form import across a held Plan skip", () => {
  const planGate = { ...gate, id: "approve-plan", purpose: "plan" };
  const flows = context({ alpha: flow([plan, planGate, team], [link("start", "plancheck"), link("plancheck", "approve-plan", "yes"),
    link("plancheck", "work", "no"), link("approve-plan", "work", "approved"), link("work", "end")]) });
  flows.settings.gates.planApproval = false;
  const stage = enter(flows);
  const answer = { type: "decision", visit: stage.state!.visit!, by: "plan-check", answer: "yes", detail: "Review passed" } as const;
  expect(step(flows, stage.state, answer).state).toMatchObject({ block: "work", lastResult: { failure: expect.stringContaining("missing or invalid") } });
  const importedPlan = { repo: "repo", canonicalPath: "docs/plans/feature.md", phase: null, digest: `sha256:${"a".repeat(64)}`,
    review: "required-passed" as const, labels: [1], tasks: [{ title: "Build it", role: "builder" }] };
  const waiting = step(flows, stage.state, { ...answer, importedPlan });
  expect(waiting.state?.block).toBe("approve-plan");
  const held = step({ ...flows, paused: true }, reload(waiting), { type: "gate-resolved", authority: "worker", visit: waiting.state!.visit!,
    operationId: "skip-plan", decision: "skipped", note: "Plan approval disabled" });
  const build = step(flows, reload(held), { type: "resume" });
  expect(build.state?.planImport).toEqual(importedPlan);
  expect(build.state?.gateOutcome).toEqual({ decision: "skipped", operationId: "skip-plan", visit: waiting.state!.visit!, note: "Plan approval disabled" });
  expect(build.effects).toEqual([expect.objectContaining({ type: "start-stage", block: "work" })]);
});
