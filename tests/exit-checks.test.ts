import { expect, it } from "vitest";
import { addTasks, createRun, endRun, type EndReason, type Run, type RunOutcome } from "../src/shared/collab";
import { step, type FlowSet, type StepResult } from "../src/shared/engine";
import { chainRuns, checksPass, evaluateStageExit, leadDecides } from "../src/shared/exit-checks";
import { defaultFactorySettings, FactorySettingsSchema } from "../src/shared/factory-settings";
import { FlowSchema } from "../src/shared/workstream-flow";

const at = "2026-12-10T12:15:00.000Z";
const imported = { title: "Implement approved task", detail: "The imported Build board", role: "builder" };

function closed(states: Run["tasks"][number]["state"][], outcome: RunOutcome = "done", endReason: EndReason = "lead-closed", id = "R00000001"): Run {
  const run = createRun({ id, title: "Build", leadAgentId: "lead", workspaceId: "worktree", mode: "team", now: at });
  const { run: withTasks } = addTasks(run, states.map((_, index) => ({ ...imported, title: `${imported.title} ${index + 1}` })), "lead", at);
  return endRun({ ...withTasks, tasks: withTasks.tasks.map((task, index) => ({ ...task, state: states[index]! })) }, {
    endReason, now: at, lead: { outcome, note: "Closed by the lead" },
  });
}

it("passes only a completed non-empty board with a proper close", () => {
  expect(checksPass(closed(["done", "dropped"])).result).toBe("pass");
  expect(checksPass(closed(["done", "doing"])).result).toBe("fail");
  expect(checksPass(closed(["done"], "failed")).result).toBe("fail");
  expect(checksPass(closed([])).result).toBe("unclear");
  expect(checksPass(closed(["dropped"])).result).toBe("unclear");
  expect(checksPass(closed(["done"], "done", "lead-gone")).result).toBe("unclear");
});

it.each(["done", "partial", "failed", "cancelled"] as const)("interprets a lead's %s close", (outcome) => {
  const run = closed(["done"], outcome);
  expect(leadDecides(run).result).toBe(outcome === "done" ? "pass" : "fail");
  expect(leadDecides({ ...run, outcomeBy: "plugin" }).result).toBe("unclear");
});

it("checks the final replacement and refuses to guess when the chain is broken", () => {
  const last = closed(["done"], "done", "lead-closed", "R00000003");
  const second = { ...closed(["todo"], "failed", "replaced", "R00000002"), supersededBy: last.id };
  const first = { ...closed(["todo"], "failed", "replaced"), supersededBy: second.id };
  const chain = new Map([[second.id, second], [last.id, last]]);
  expect(chainRuns(first, (id) => chain.get(id)).result).toBe("pass");
  expect(chainRuns({ ...first, supersededBy: null }, (id) => chain.get(id)).result).toBe("unclear");
  chain.delete(last.id);
  expect(chainRuns(first, (id) => chain.get(id)).result).toBe("unclear");
  chain.set(second.id, { ...second, supersededBy: first.id });
  chain.set(first.id, first);
  expect(chainRuns(first, (id) => chain.get(id)).result).toBe("unclear");
});

it("uses Stage exit fallback for unclear checks only", () => {
  const settings = FactorySettingsSchema.parse({ version: 1, decisions: { exit: { fallback: "hold" } } });
  expect(evaluateStageExit(closed(["done"]), "checks-then-jev", settings)).toMatchObject({ result: "pass" });
  expect(evaluateStageExit(closed(["todo"]), "checks-then-jev", settings)).toMatchObject({ result: "fail" });
  expect(evaluateStageExit(closed([]), "checks-then-jev", settings)).toMatchObject({ result: "unclear", fallback: "hold" });
  expect(evaluateStageExit(closed([]), "checks-then-jev", defaultFactorySettings())).toMatchObject({ result: "pass" });
});

it("reworks a lead-approved Build with unfinished imported work and does not start unit", () => {
  const pos = { x: 0, y: 0 };
  const flow = FlowSchema.parse({ version: 1, name: "Build pipeline", color: "#123456", blocks: [
    { ...pos, id: "start", kind: "start", title: "Intake", sub: "" },
    { ...pos, id: "build", kind: "team", title: "Build", team: "builder", skills: [], exit: { by: "checks-then-jev" } },
    { ...pos, id: "unit", kind: "command", title: "Unit", mode: "run", oneOff: "npm test" },
    { ...pos, id: "end", kind: "end", title: "End", sub: "" },
  ], links: [
    { id: "build", from: "start", to: "build", on: "next" }, { id: "unit", from: "build", to: "unit", on: "next" },
    { id: "end", from: "unit", to: "end", on: "next" },
  ] });
  const context: FlowSet = { itemId: "W00000001", projectId: "repo", at, settings: defaultFactorySettings(), flows: { delivery: { flow } } };
  const run = closed(["todo"]);
  const attempt = (start: StepResult, runId: string) => {
    const stage = start.effects.find((effect) => effect.type === "start-stage")!;
    const closed = step(context, start.state, { type: "stage-closed", effectId: stage.id, visit: stage.visit, runId,
      endReason: run.endReason, by: "lead", outcome: "done", tasks: run.tasks, note: run.outcomeNote, at });
    const exit = closed.effects.find((effect) => effect.type === "evaluate-exit")!;
    return step(context, closed.state, { type: "exit-result", effectId: exit.id, visit: exit.visit,
      ...evaluateStageExit(run, "checks-then-jev", context.settings) });
  };
  const start = step(context, null, { type: "enter", workstream: "delivery", block: "start", at, receiptId: "routing-op" });
  const rework = attempt(start, run.id);
  expect(rework.effects).toEqual([expect.objectContaining({ type: "start-stage", block: "build", round: 2 })]);
  const escalated = attempt(rework, "R00000002");
  expect(escalated).toMatchObject({ status: "escalated", state: { awaiting: { code: "rework-limit" } }, effects: [] });
});
