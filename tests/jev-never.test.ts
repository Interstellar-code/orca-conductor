import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { step } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { resolvePoint } from "../src/shared/jev";
import { createAskDecision } from "../src/worker/ask-decision";

const at = "2026-03-08T06:00:00.000Z";
const projectId = "repo";
function fixture(choice: string) {
  const settings = defaultFactorySettings();
  settings.jev = { enabled: true, model: "jev-latest" };
  settings.gates.planApproval = true;
  const ask = vi.fn(async () => ({ kind: "answer", score: 1, choice } as const));
  const status = vi.fn(async () => ({ mode: "on" }));
  const byDecisionId = vi.fn(async () => null);
  const askDecision = createAskDecision({ settings: () => settings, resolvePoint, model: { ask }, now: () => Date.parse(at),
    status, byDecisionId, log: vi.fn() });
  return { askDecision, ask, status, byDecisionId, settings };
}

it.each(["merge", "release", "delete", "plan-approval", "release-gate", "inject", "order"])("keeps %s local even when connected", async point => {
  const f = fixture("approve");
  expect(await f.askDecision({ point, projectId, repoRoot: "/repo", key: "owner", rule: null,
    facts: { title: "Approve this", targets: ["approve"] } })).toMatchObject({ asked: false, mode: "off", by: "fallback", answer: null });
  expect(f.status).not.toHaveBeenCalled();
  expect(f.byDecisionId).not.toHaveBeenCalled();
  expect(f.ask).not.toHaveBeenCalled();
});

it.each([["plancheck", "pcheck", "pgate"], ["exit", "qa", "rgate"]] as const)("a sure %s pass reaches but cannot answer the owner gate", async (point, block, gate) => {
  const plans = ["docs/plans/a.md", "docs/plans/b.md"];
  const f = fixture(point === "exit" ? "pass" : plans[0]);
  const flow = FLOW_PRESETS.find(p => p.id === "development")!.flow;
  const context = { at, settings: f.settings, flows: { development: { flow } }, projectId, itemId: "item" };
  const entered = step(context, null, { type: "enter", receiptId: "seed", workstream: "development", block, at }).state!;
  const active = entered.pendingEffect!;
  if (point === "exit") entered.pendingEffect = { type: "evaluate-exit", how: "checks-then-jev", id: active.id, visit: active.visit, runId: "run" };
  const question = point === "exit" ? { point, runId: "run", outcome: "unclear", taskStatuses: "Tests unclear" } as const : { point, plans };
  const waiting = step(context, entered, { type: "ask-decision", effectId: active.id, visit: active.visit, question, binding: "policy" }).state!;
  const pending = waiting.pendingEffect!;
  expect(pending.type).toBe("ask-decision");
  const result = await f.askDecision({ point, projectId, repoRoot: "/repo", key: pending.id, rule: "undecided", facts: question });
  expect(result).toMatchObject({ outcome: "jev-decided", by: "jev", score: 1 });
  const answer = { type: "decision-answer", effectId: pending.id, visit: pending.visit, answer: "yes", off: false, detail: "Passed",
    importedPlan: point === "plancheck" ? { repo: projectId, canonicalPath: plans[0], digest: `sha256:${"a".repeat(64)}`, phase: null,
      review: "required-passed" as const, labels: [1], tasks: [{ title: "Implement" }] } : undefined } as const;
  const moved = step(context, waiting, answer);
  expect(moved.state).toMatchObject({ block: gate, awaiting: { kind: "gate", code: "gate-waiting" } });
  expect(moved.state?.gateOutcome).toBeUndefined();
  expect(moved.events.some(event => event.action === "gate-approved")).toBe(false);
  const repeated = step(context, moved.state, answer);
  expect(repeated.state).toEqual(moved.state);
  expect(repeated.events).toEqual([]);
});

it("excludes the model and seam from approval code and any unreviewed worker site", async () => {
  const allowed = ["ask-decision.ts", "decision-effects.ts", "main.ts", "routing.ts", "decisions.ts", "ui-check-decision.ts",
    "role-start-check.ts", "stuck-decision.ts", "advice.ts", "evidence.ts", "jev.ts"];
  const worker = "src/worker";
  const unauthorized: string[] = [];
  for (const file of await readdir(worker, { recursive: true })) {
    if (allowed.includes(file) || !/\.[cm]?[jt]sx?$/.test(file)) continue;
    if (/askDecision|DecisionModel/.test(await readFile(join(worker, file), "utf8"))) unauthorized.push(file);
  }
  expect(unauthorized).toEqual([]);
});
