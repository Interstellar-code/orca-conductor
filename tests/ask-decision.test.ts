import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { resolvePoint, type JevResult } from "../src/shared/jev";
import type { AppliedReceipt, DecisionRecord } from "../src/shared/decision-log";
import { createAskDecision, type DecisionRequest } from "../src/worker/ask-decision";
import { createDecisionEffects, decisionReceipt, stillCurrent } from "../src/worker/decision-effects";
import { createDecisionLog, type DecisionEvent } from "../src/worker/decision-log";
import { decisionModel } from "../src/worker/jev";

const now = () => Date.parse("2026-03-08T06:00:00Z");
const request: DecisionRequest = { point: "uicheck", projectId: "p", repoRoot: "/repo", runId: "run", key: "run:task:1:0",
  facts: { labels: "Results" }, rule: "undecided" };
const subject = { projectId: "p", runId: "run", point: "uicheck", taskId: "task", check: 1, resolutionGeneration: 0,
  at: new Date(now()).toISOString(), revision: 1, commitSequence: 1 } as const;
const answer = { kind: "answer", choice: "pass", score: 0.9, note: "Looks good" } as const;
function setup() {
  const settings = defaultFactorySettings();
  settings.jev = { enabled: true, model: "jev-latest" };
  const ask = vi.fn(async (): Promise<JevResult> => answer);
  const status = vi.fn(async () => ({ mode: "on" }));
  const byDecisionId = vi.fn(async (_project: string, _id: string): Promise<DecisionRecord | AppliedReceipt | null> => null);
  const log = vi.fn();
  const deps = { model: { ask }, resolvePoint, status, settings: () => settings, now, byDecisionId, log };
  return { settings, ask, status, byDecisionId, log, deps, decide: createAskDecision(deps) };
}

it("skips connection, key and receipt access for disabled, rules, point off and definite answers", async () => {
  const f = setup();
  for (const jev of [undefined, { enabled: false, model: "jev-latest" }, { enabled: true, model: "rules" }]) {
    f.settings.jev = jev;
    expect(await f.decide(request)).toMatchObject({ asked: false, outcome: "fallback" });
  }
  f.settings.jev = { enabled: true, model: "jev-latest" };
  expect(await f.decide({ ...request, rule: { answer: "pass" } })).toMatchObject({ outcome: "rule", answer: "pass" });
  f.settings.decisions.uicheck = { mode: "off" };
  expect(await f.decide(request)).toMatchObject({ asked: false, mode: "off" });
  expect(f.status).not.toHaveBeenCalled();
  f.settings.decisions.uicheck = { mode: "decide" };
  f.status.mockResolvedValue({ mode: "not-connected" });
  expect(await f.decide(request)).toMatchObject({ asked: false, mode: "off" });
  expect(f.ask).not.toHaveBeenCalled();
  expect(f.byDecisionId).not.toHaveBeenCalled();
});

it.each(["missing", "unreadable"])("uses the M5 rule and fallback without asking when settings are %s", async failure => {
  const f = setup();
  const decide = createAskDecision({ ...f.deps, settings: async () => {
    if (failure === "unreadable") throw new Error("Cannot read project settings");
    return undefined;
  } });
  expect(await decide(request)).toMatchObject({ asked: false, mode: "off", outcome: "fallback", fallback: "send-to-owner" });
  expect(await decide({ ...request, rule: { answer: "pass" } })).toMatchObject({ asked: false, mode: "off", outcome: "rule", answer: "pass" });
  expect(f.status).not.toHaveBeenCalled();
  expect(f.byDecisionId).not.toHaveBeenCalled();
  expect(f.ask).not.toHaveBeenCalled();
});

it("uses F22.1 dispatch and lets the rule core decide; bad input stays local", async () => {
  const f = setup();
  const dispatch = vi.fn(async () => answer);
  const model = decisionModel({ now, admit: async () => ({ model: "jev-latest", connected: true, generation: "one", cooldown: 0 }),
    dispatch, finish: async () => true, test: dispatch });
  const ask = createAskDecision({ ...f.deps, model });
  expect(await ask({ ...request, facts: {} })).toMatchObject({ asked: false, outcome: "unavailable", reason: "no-input" });
  expect(dispatch).not.toHaveBeenCalled();
  expect(await ask(request)).toMatchObject({ asked: true, outcome: "jev-decided", score: 0.9, answer: "pass" });
  f.settings.decisions.uicheck = { threshold: 0.95 };
  expect(await f.decide({ ...request, key: "run:task:2:0" })).toMatchObject({ outcome: "below-threshold", advice: "pass", note: answer.note });
  f.settings.decisions.uicheck = { mode: "advise" };
  expect(await f.decide({ ...request, key: "run:task:3:0" })).toMatchObject({ outcome: "advised", advice: "pass", answer: null });
  f.ask.mockRejectedValueOnce(new Error("untrusted"));
  expect(await f.decide({ ...request, key: "run:task:4:0" })).toMatchObject({ outcome: "unavailable", reason: "unreachable", fallback: "send-to-owner" });
  expect(f.log).toHaveBeenCalledWith("Jev model call failed.");
});

it("shares a promise and admits only three distinct ids before a slot is freed", async () => {
  const f = setup();
  const unblock: (() => void)[] = [];
  f.ask.mockImplementation(() => new Promise(resolve => unblock.push(() => resolve(answer))));
  const first = f.decide(request);
  expect(f.decide(request)).toBe(first);
  const others = [2, 3, 4].map(check => f.decide({ ...request, key: `run:task:${check}:0` }));
  await vi.waitFor(() => expect(unblock).toHaveLength(3));
  unblock.shift()!();
  await first;
  await vi.waitFor(() => expect(unblock).toHaveLength(3));
  unblock.forEach(release => release());
  expect((await Promise.all(others)).map(d => d.decisionId)).toEqual(["uicheck:run:task:2:0", "uicheck:run:task:3:0", "uicheck:run:task:4:0"]);
});

it("does not reask a settled flight before caller publication, and isolates equal IDs by project", async () => {
  const f = setup();
  const first = await f.decide(request);
  expect(first).toMatchObject({ outcome: "jev-decided", answer: "pass" });
  expect(f.byDecisionId).toHaveBeenCalledWith(request.projectId, first.decisionId);
  f.ask.mockResolvedValue({ ...answer, choice: "send-back" });
  expect(await f.decide(request)).toMatchObject({ decisionId: first.decisionId, outcome: "jev-decided", answer: "pass" });
  expect(f.ask).toHaveBeenCalledOnce();
  expect(await f.decide({ ...request, projectId: "another" })).toMatchObject({
    decisionId: first.decisionId, outcome: "jev-decided", answer: "send-back",
  });
  expect(f.ask).toHaveBeenCalledTimes(2);
  f.status.mockClear();
  f.byDecisionId.mockClear();
  f.settings.jev!.model = "rules";
  expect(await f.decide(request)).toMatchObject({ outcome: "fallback", asked: false, mode: "off" });
  expect(f.status).not.toHaveBeenCalled();
  expect(f.byDecisionId).not.toHaveBeenCalled();
  expect(f.ask).toHaveBeenCalledTimes(2);
});

it("rejects a late answer after either the attempt or resolution generation changed", async () => {
  const f = setup();
  const result = await f.decide(request);
  expect(stillCurrent(result, "run:task:1:0", "uicheck")).toBe(true);
  for (const key of ["run:task:2:0", "run:task:1:1"]) {
    expect(stillCurrent(result, key, "uicheck")).toBe(false);
  }
});

it("rejects effects without registered Undo, and never fabricates receipts for fallback", async () => {
  const effects = createDecisionEffects();
  expect(() => effects.describeEffect({ kind: "route", visitId: "1", afterId: "2", revision: 1, startedRunId: null,
    before: { target: null } })).toThrow("No Undo handler");
  const f = setup();
  f.settings.jev = undefined;
  const result = await f.decide(request);
  expect(() => decisionReceipt(subject, result, { kind: "none" })).toThrow("Not a new Jev result");
});

it("reuses only the committed attempt and publishes the original policy after a failed event acknowledgement", async () => {
  const root = await mkdtemp(join(tmpdir(), "ask-decision-"));
  try {
    const f = setup();
    const events = new Map<string, DecisionEvent>();
    let pending: AppliedReceipt[] = [];
    let fail = true;
    const open = () => createDecisionLog({ stateRoot: root, clock: now, onChange: vi.fn(), receipts: {
      pending: async () => pending, complete: async () => { pending = []; },
    }, writer: { async recordOnce(id, event) {
      if (events.has(id)) expect(event).toEqual(events.get(id));
      events.set(id, event);
      if (fail) throw new Error("lost acknowledgement");
      return { id: "event" };
    } } });
    f.ask.mockResolvedValueOnce({ kind: "none", reason: "timeout" });
    const result = await f.decide(request);
    expect(events.size).toBe(0);
    const committed = decisionReceipt(subject, result, { kind: "none" });
    pending = [committed];
    await expect(open().record(committed)).rejects.toThrow("lost acknowledgement");
    f.settings.decisions.uicheck = { threshold: 1, mode: "advise", fallback: "escalate" };
    const restart = () => createAskDecision({ ...f.deps, byDecisionId: open().byDecisionId });
    const original = { mode: "decide", threshold: 0.85, fallback: "send-to-owner", reason: "timeout" };
    expect(await restart()(request)).toMatchObject({ ...original, reused: true });
    fail = false;
    await open().resume("p");
    await open().resume("p");
    expect(events.size).toBe(1);
    expect(events.get(result.decisionId)).toMatchObject({ action: "jev-unavailable", data: original });
    expect(await open().read("p")).toHaveLength(1);
    expect(await restart()(request)).toMatchObject({ ...original, reused: true });
    expect(f.ask).toHaveBeenCalledTimes(1);
    for (const key of ["run:task:2:0", "run:task:1:1"]) {
      expect(await restart()({ ...request, key })).toMatchObject({ reused: false, outcome: "advised" });
    }
    expect(f.ask).toHaveBeenCalledTimes(3);
  } finally { await rm(root, { recursive: true, force: true }); }
});
