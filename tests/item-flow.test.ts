import { describe, expect, it } from "vitest";
import { itemFlowSchema, normalizeItemFlow, qualifiedBlockKey, resolveReworkLimit, type ItemFlow, type ReworkContinuation } from "../src/shared/item-flow";

const source = { workstream: "support", block: "fix" };
const target = { workstream: "development", block: "fix" };
const edge = { kind: "edge", source, linkId: "failed", target } as const;
const flow: ItemFlow = {
  ...source, seq: 4, tries: { "support/fix": 2, "development/fix": 4 }, extraRounds: { "development/fix": 1 },
  retry: null, appliedRetryAuthorizationIds: [], sendBackBypass: null, awaiting: null, held: null,
  pendingHandoff: null, takenOver: null, clockFrom: null, lastResult: null, workspacePath: null,
};

const at = "2026-01-01T12:00:00.000Z";
const throughDisk = (state: ItemFlow) => normalizeItemFlow(JSON.parse(JSON.stringify(state)));

describe("item flow persistence", () => {
  it("loads old and empty flow state as null without accepting unknown state", () => {
    expect(normalizeItemFlow(undefined)).toBeNull();
    expect(normalizeItemFlow({})).toBeNull();
    expect(itemFlowSchema.safeParse({ ...flow, stage: "1" }).success).toBe(false);
    expect(itemFlowSchema.safeParse({ ...flow, tries: { fix: 2 } }).success).toBe(false);
  });

  it.each<ReworkContinuation>([edge, { kind: "same-stage", target }, { kind: "command-retry", target }])(
    "preserves the $kind continuation and one-start Retry authority while paused",
    (continuation) => {
      const state: ItemFlow = {
        ...flow,
        retry: { authorizationId: "retry-operation", continuation, authorized: true },
        appliedRetryAuthorizationIds: ["retry-operation"],
        held: { reason: "paused", since: at, next: target },
      };
      expect(throughDisk(state)).toEqual(state);
      expect(throughDisk({ ...state, retry: { ...state.retry!, authorized: false } })?.appliedRetryAuthorizationIds)
        .toEqual(["retry-operation"]);
    },
  );

  it.each(["out-of-credits", "agent-off", "stalled", "skill-missing"] as const)("preserves an awaiting %s escalation on disk", (code) => {
    const awaiting = { kind: "escalation", code, reason: "Owner action needed", at } as const;
    expect(throughDisk({ ...flow, awaiting })?.awaiting).toEqual(awaiting);
  });

  it("preserves a gate send-back and pending handoff even above the target limit", () => {
    const state: ItemFlow = {
      ...flow,
      pendingHandoff: { source, linkId: edge.linkId, target, at },
      sendBackBypass: { operationId: "send-back", gateVisitId: "gate-visit" },
      awaiting: { kind: "escalation", code: "rework-limit", reason: "Too many starts", at, continuation: edge, round: 4, limit: 2 },
    };
    const reloaded = throughDisk(state)!;
    expect(reloaded.tries[qualifiedBlockKey(source)]).toBe(2);
    expect(reloaded.tries[qualifiedBlockKey(target)]).toBe(4);
    expect(reloaded.extraRounds[qualifiedBlockKey(source)]).toBeUndefined();
    expect(reloaded.extraRounds[qualifiedBlockKey(target)]).toBe(1);
    expect(reloaded.pendingHandoff).toEqual(state.pendingHandoff);
    expect(reloaded.sendBackBypass).toEqual(state.sendBackBypass);
    expect(reloaded.awaiting).toEqual(state.awaiting);
  });

  it.each<NonNullable<ItemFlow["lastResult"]>>([
    { outcome: null, note: "Ready for review", planPath: null, files: ["src/example.ts"], failure: null },
    { outcome: null, note: "Drafted plan", planPath: "docs/plans/draft.md", files: [], failure: "Task 2 depends on missing task 9" },
  ])("retains the previous stage note and diagnostic: $note", (lastResult) => {
    expect(throughDisk({ ...flow, lastResult })?.lastResult).toEqual(lastResult);
  });
});

describe("base rework limit", () => {
  it("prefers link, then target, then settings; defaults to two", () => {
    expect(resolveReworkLimit(1, 5, 2)).toBe(1);
    expect(resolveReworkLimit(undefined, 5, 1)).toBe(5);
    expect(resolveReworkLimit(undefined, undefined, 1)).toBe(1);
    expect(resolveReworkLimit()).toBe(2);
  });
});
