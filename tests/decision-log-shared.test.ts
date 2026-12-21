import { describe, expect, it, vi } from "vitest";
import {
  countsFor, dayRange, decisionLabels, decisionText, undoVerdict,
  type AppliedReceipt, type DecisionRecord, type UndoFacts,
} from "../src/shared/decision-log";
import type { DecisionView } from "../src/shared/views";

const at = "2026-03-08T06:00:00.000Z";
const now = Date.parse(at) + 1000;
const deadline = Date.parse(at) + 86_400_000;
const record: DecisionRecord = {
  id: "decision-1", eventId: "event-1", projectId: "project", itemId: "item", runId: "run", taskId: "task",
  check: 2, resolutionGeneration: 1, point: "uicheck", pointLabel: "UI check", question: "Ready?",
  answer: "pass", answerText: "Pass", score: 0.95, note: null, outcome: "decided", at, latencyMs: 42,
  revision: 1, commitSequence: 1, effect: {
    kind: "uicheck", visitId: "visit", afterId: "after", revision: 1, startedRunId: null,
    before: { state: "waiting", owner: "tester", result: null, holdId: "hold" },
  },
};
const facts: UndoFacts = {
  gone: false, passedGate: false, shipped: false, retired: false, pending: false, reopenedAt: null,
  releases: [], decisions: [],
};
function verdict(changes: Partial<UndoFacts> = {}, row = record, time = now): DecisionView["undo"] {
  return undoVerdict(row, { ...facts, ...changes }, time);
}
const later: DecisionRecord = {
  ...record, id: "decision-2", eventId: "event-2", check: 3, commitSequence: 2,
  at: "2026-03-08T05:59:59.000Z",
};
const done = { state: "done", operationId: "op", undoneAt: at } as const;
const grant = (check: number, runId = "run", taskId = "task") => ({ source: { check, runId, taskId } });

describe("decision history", () => {
  it("labels all eleven points and distinguishes missing answers from send-back", () => {
    for (const [point, pointLabel] of [
      ["route", "Routing"], ["dupe", "Duplicate check"], ["plancheck", "Plan check"], ["exit", "Stage exit"],
      ["cmdcheck", "Command check"], ["uicheck", "UI check"], ["docscheck", "Docs check"], ["rolestart", "Role start"],
      ["stuck", "Stuck"], ["plan", "Plan approval"], ["review", "Review"],
    ] as const) {
      expect(decisionLabels(point, null)).toEqual({ pointLabel, answerText: "No answer" });
    }
    expect(decisionLabels("uicheck", "send-back")).toEqual({ pointLabel: "UI check", answerText: "Send back" });
  });

  it("bounds only the sent question, answer and note, preserving nulls", () => {
    const question = "q".repeat(500), answer = "a".repeat(300), note = "n".repeat(300);
    expect(decisionText({ question: question + "x", answer: answer + "x", note: note + "x" }))
      .toEqual({ question, answer, note });
    expect(decisionText({ question, answer: null, note: null })).toEqual({ question, answer: null, note: null });
  });
});

describe("Undo projection", () => {
  it("allows a pass without a grant until the original deadline", () => {
    expect(verdict({}, record, deadline - 1)).toMatchObject({ state: "available", reason: null, until: new Date(deadline).toISOString() });
    for (const time of [deadline, deadline + 1]) {
      expect(verdict({}, record, time)).toMatchObject({ state: "expired", reason: null, preview: null });
    }
  });

  it.each(["advice", "sent-to-you", "no-answer", "decided"] as const)("has no Undo for %s without an effect", outcome => {
    expect(verdict({}, { ...record, outcome, effect: { kind: "none" } })).toMatchObject({ state: "none", reason: null, preview: null });
  });

  it.each([
    ["passed-gate", { passedGate: true }], ["shipped", { shipped: true }], ["gone", { gone: true }],
    ["gone", { retired: true }], ["later-decision", { decisions: [later] }],
  ] as const)("projects final/%s", (reason, changes) => {
    expect(verdict(changes)).toMatchObject({ state: "final", reason, preview: null });
  });

  it.each(["item", null])("orders linked and one-off effects by commit, not publication time (%s)", itemId => {
    const target = { ...record, itemId };
    const { id, eventId, undo, ...payload } = later;
    const receipt: AppliedReceipt = { ...payload, decisionId: id, itemId };
    expect(verdict({ decisions: [receipt] }, target)).toMatchObject({ state: "final", reason: "later-decision" });
    expect(verdict({ decisions: [{ ...receipt, check: 2, resolutionGeneration: 2 }] }, target).reason).toBe("later-decision");
    expect(verdict({ decisions: [{ ...later, itemId, undo: done }] }, target).state).toBe("available");
    expect(verdict({ decisions: [{ ...later, itemId, outcome: "advice", effect: { kind: "none" } }] }, target).state).toBe("available");
    expect(verdict({ decisions: [{ ...later, itemId, taskId: "other" }] }, target).state).toBe(itemId ? "final" : "available");
    expect(verdict({ decisions: [{ ...later, itemId: null, runId: "other" }] }, target).state).toBe("available");
    expect(verdict({ retired: true, decisions: [{ ...later, itemId, undo: done }] }, target).reason).toBe("gone");
  });

  it("blocks the releasing pass itself and earlier checks despite a later decision or stale preview", () => {
    for (const check of [2, 3]) {
      expect(verdict({ releases: [grant(check)], decisions: [later] }, { ...record, revision: 2 })).toMatchObject({
        state: "final", reason: "downstream-released", preview: null,
        message: "Undo unavailable: this UI check or a later one already released dependent work or handed off the stage.",
      });
    }
    expect(verdict({ releases: [grant(1), grant(3, "other"), grant(3, "run", "other")] }).state).toBe("available");
  });

  it("keeps admitted Undo pending past expiry and completed Undo terminal", () => {
    expect(verdict({ pending: true }, record, deadline + 1)).toMatchObject({
      state: "pending-not-reopened", reason: null, preview: null,
      message: "Undo pending: waiting for the tester to stop. The check has not reopened.",
    });
    const changed = { retired: true, releases: [grant(3)], decisions: [later], shipped: true };
    expect(verdict(changed, { ...record, undo: done }, deadline + 1)).toMatchObject({ state: "done", reason: null, preview: null });
    expect(verdict({ ...changed, reopenedAt: at }, record, deadline + 1).state).toBe("done");
  });
});

it("uses local midnight on short and long DST days and excludes pending and blocked Undo", () => {
  vi.stubEnv("TZ", "America/New_York");
  try {
    const { start, end } = dayRange(now);
    expect(start).toBe(Date.parse("2026-03-08T05:00:00Z"));
    expect(end).toBe(Date.parse("2026-03-09T04:00:00Z"));
    const fall = dayRange(Date.parse("2026-11-01T12:00:00Z"));
    expect(fall.end - fall.start).toBe(25 * 3_600_000);
    const rows: DecisionRecord[] = [
      record, { ...record, id: "pending" }, { ...record, id: "blocked" },
      { ...record, id: "yesterday", at: new Date(start - 1).toISOString(), undo: done },
      { ...record, id: "advice", at: new Date(start).toISOString(), outcome: "advice", effect: { kind: "none" } },
      { ...record, id: "owner", outcome: "sent-to-you", effect: { kind: "none" } },
      { ...record, id: "unanswered", outcome: "no-answer", effect: { kind: "none" } },
      { ...record, id: "tomorrow", at: new Date(end).toISOString(), outcome: "advice", effect: { kind: "none" } },
    ];
    expect(countsFor(rows, now, row => ({ ...facts, pending: row.id === "pending", shipped: row.id === "blocked" })))
      .toMatchObject({ decided: 3, adviceOnly: 1, sentToYou: 1, noAnswer: 1, undone: 1, undoable: 1 });
  } finally {
    vi.unstubAllEnvs();
  }
});
