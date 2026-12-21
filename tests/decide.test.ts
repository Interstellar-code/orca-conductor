import { expect, test } from "vitest";
import { decide, isAskable, needsJev, NEVER_ASKED, type DecisionInput } from "../src/shared/decide";
import { JEV_POINTS } from "../src/shared/jev-points";
import type { JevReason } from "../src/shared/jev";

const answer = { kind: "answer", choice: "pass", score: 0.83, note: "ok" } as const;
const input: DecisionInput = {
  point: "exit", mode: "decide", threshold: 0.83, rule: "undecided", jev: answer,
  choices: ["pass", "fail"], fallback: "team-lead",
};

test.each(["off", "advise", "decide"] as const)("a failed check ends the decision in %s", mode => {
  const rule = { answer: "fail" };
  expect(needsJev("exit", mode, rule)).toBe(false);
  expect(decide({ ...input, rule, mode })).toEqual({
    outcome: "rule", by: "rule", answer: "fail", score: null, note: null, advice: null, fallback: "team-lead",
  });
});

test.each([...NEVER_ASKED, "ship", "inject", "order", "unknown", "constructor"])("%s never asks or applies an answer", point => {
  expect(isAskable(point)).toBe(false);
  expect(needsJev(point, "decide", null)).toBe(false);
  expect(decide({ ...input, point })).toMatchObject({ outcome: "fallback", answer: null, advice: null, fallback: "team-lead" });
});

test.each(JEV_POINTS)("%s respects off and advice even at the threshold", point => {
  expect(needsJev(point, "off", null)).toBe(false);
  expect(decide({ ...input, point, mode: "off", fallback: null })).toEqual({
    outcome: "fallback", by: "fallback", answer: null, score: null, note: null, advice: null, fallback: null,
  });
  expect(needsJev(point, "advise", null)).toBe(true);
  expect(decide({ ...input, point, mode: "advise", rule: null })).toMatchObject({
    outcome: "advised", by: "fallback", answer: null, advice: "pass", score: 0.83, note: "ok",
  });
  expect(needsJev(point, "decide", "undecided")).toBe(true);
  const result = decide({ ...input, point });
  if (point === "plan" || point === "review") {
    expect(result).toMatchObject({ outcome: "advised", by: "fallback", answer: null, advice: "pass" });
  } else {
    expect(result).toMatchObject({ outcome: "jev-decided", by: "jev", answer: "pass", advice: null, score: 0.83 });
  }
});

test("keeps a close miss as advice, never as the applied answer", () => {
  const score = 0.829999999;
  const result = decide({ ...input, jev: { ...answer, score, note: "x".repeat(301) } });
  expect(result).toEqual({
    outcome: "below-threshold", by: "fallback", fallback: "team-lead", advice: "pass", answer: null, score, note: "x".repeat(300),
  });
});

test.each([0, 1])("accepts inclusive score %s", score => {
  expect(decide({ ...input, threshold: 0, jev: { ...answer, score } })).toMatchObject({ outcome: "jev-decided", score });
});

const reasons: JevReason[] = ["not-askable", "off", "not-connected", "no-key", "no-input", "keychain", "timeout",
  "unreachable", "refused", "rate-limited", "invalid-answer"];
test.each(reasons)("preserves %s with caller fallback", reason => {
  expect(decide({ ...input, jev: { kind: "none", reason }, fallback: "hold" })).toMatchObject({
    outcome: "unavailable", reason, by: "fallback", answer: null, advice: null, fallback: "hold",
  });
});

test("missing input is local unavailability", () => {
  expect(decide({ ...input, jev: "not-asked" })).toMatchObject({ outcome: "unavailable", reason: "no-input" });
});

test.each([NaN, Infinity, 1.2, -0.1, "0.9"])("rejects invalid score %s", score => {
  expect(decide({ ...input, jev: { ...answer, score: score as number } })).toMatchObject({
    outcome: "unavailable", reason: "invalid-answer", answer: null, advice: null, score: null,
  });
});

test.each(["", " ", "Pass", "pass ", "merge"])("rejects invalid choice %j even with a valid choice in the note", choice => {
  expect(decide({ ...input, choices: ["pass", "", " "], jev: { ...answer, choice, note: "pass" } })).toMatchObject({
    outcome: "unavailable", reason: "invalid-answer", answer: null, advice: null, note: null,
  });
});
