import { describe, expect, it } from "vitest";
import { approvalKindFor, canFollow, escalationWhy, gatePurpose, gateRequiresApproval, gateTimedOut,
  resolveGateSettings, reworkState, roundLabel, stageTimedOut } from "../src/shared/gates";
import type { ItemFlow, ReworkContinuation } from "../src/shared/item-flow";
import type { FlowBlock } from "../src/shared/workstream-flow";

const settings = resolveGateSettings();
const gate = { kind: "gate", id: "approval", title: "Approval", x: 0, y: 0, who: "owner", timeoutHours: 24 } as const;
const target = { workstream: "dev", block: "build" };
const edge = { kind: "edge", source: { workstream: "dev", block: "qa" }, target, linkId: "back" } as const;
const counts: Pick<ItemFlow, "tries" | "extraRounds" | "retry"> = {
  tries: { "dev/build": 2, "support/build": 1, "dev/qa": 3 }, extraRounds: { "dev/build": 1 }, retry: null,
};

describe("gate settings and purpose", () => {
  it("uses F5.6 defaults and rejects values outside its integer ranges", () => {
    expect(settings).toEqual({ planApproval: true, reworkLimit: 2, escalateAfterHours: 4, runReleaseStage: false });
    expect(resolveGateSettings({ reworkLimit: 5, escalateAfterHours: 168, runReleaseStage: true }))
      .toMatchObject({ reworkLimit: 5, escalateAfterHours: 168, runReleaseStage: true });
    for (const invalid of [{ reworkLimit: 0 }, { reworkLimit: 6 }, { escalateAfterHours: 1.5 }, { escalateAfterHours: 169 }]) {
      expect(() => resolveGateSettings(invalid)).toThrow();
    }
  });

  it.each([undefined, "plan", "release", "review"] as const)("resolves purpose %s without guessing from the title", (purpose) => {
    const block: FlowBlock = { ...gate, title: "Plan approval", purpose };
    expect(gatePurpose(block)).toBe(purpose);
    expect(approvalKindFor(gatePurpose(block))).toBe(purpose === "plan" ? "plan" : "gate");
    expect(gateRequiresApproval(block, settings)).toBe(true);
    expect(gateRequiresApproval(block, resolveGateSettings({ planApproval: false }))).toBe(purpose !== "plan");
  });
});

describe("rework rules", () => {
  it("uses link, block, then project limit and never raises it for accepted Retries", () => {
    expect(reworkState(null, target, settings)).toEqual({ limit: 2, extra: 0, used: 0, nextRound: 1, pastLimit: false });
    expect(reworkState(counts, target, settings)).toEqual({ limit: 2, extra: 1, used: 2, nextRound: 3, pastLimit: true });
    expect(reworkState(counts, target, settings, 3)).toMatchObject({ limit: 3, pastLimit: false });
    expect(reworkState(counts, target, settings, 3, 1)).toMatchObject({ limit: 1, pastLimit: true });
  });

  it("keeps counts independent for identical blocks in other workstreams and for other blocks in the same workstream", () => {
    expect(reworkState(counts, { ...target, workstream: "support" }, settings)).toMatchObject({ used: 1, extra: 0, pastLimit: false });
    expect(reworkState(counts, edge.source, settings)).toMatchObject({ used: 3, extra: 0, pastLimit: true });
  });

  it("bypasses the limit only for the exact authorized start; a spent Retry is checked again", () => {
    const retry = { authorizationId: "owner-op", continuation: edge, authorized: true, startBypass: true };
    expect(canFollow(counts, edge, settings)).toBe(false);
    expect(canFollow(counts, edge, settings, undefined, undefined, "owner")).toBe(true);
    expect(canFollow({ ...counts, retry }, edge, settings)).toBe(true);
    expect(canFollow({ ...counts, retry }, { ...edge, linkId: "other" }, settings)).toBe(false);
    const sameStage: ReworkContinuation = { kind: "same-stage", target };
    expect(canFollow({ ...counts, retry }, sameStage, settings)).toBe(false);
    expect(canFollow({ ...counts, retry: { ...retry, startBypass: false } }, edge, settings)).toBe(false);
  });

  it("labels failures and the first two rounds past the limit", () => {
    expect(escalationWhy({ kind: "escalation", code: "rework-limit", reason: "QA failed", at: "2026-01-01T00:00:00Z", round: 2 }, "qa-live"))
      .toBe("qa-live failed 2 rounds, the retry limit");
    expect(roundLabel(2, 2)).toBe("Round 2 of 2");
    expect(roundLabel(3, 2)).toBe("Round 3, one past the limit");
    expect(roundLabel(4, 2)).toBe("Round 4, two past the limit");
  });
});

describe("timeout clocks", () => {
  const at = "2026-01-01T00:00:00Z";
  const floor = "2026-01-02T00:00:00Z";
  const hour = 3_600_000;

  it("times out a gate at its threshold on the later of the visit and the resumed clock", () => {
    const deadline = Date.parse(floor) + gate.timeoutHours * hour;
    expect(gateTimedOut(gate, at, floor, deadline - 1)).toBe(false);
    expect(gateTimedOut(gate, at, floor, deadline)).toBe(true);
    expect(gateTimedOut(gate, floor, at, deadline)).toBe(true);
    expect(gateTimedOut(gate, at, null, Date.parse(at) + 10 * 24 * hour)).toBe(true);
  });

  it("times out a stage only after exceeding its project limit", () => {
    const deadline = Date.parse(floor) + settings.escalateAfterHours * hour;
    expect(stageTimedOut(settings, at, floor, deadline)).toBe(false);
    expect(stageTimedOut(settings, at, floor, deadline + 1)).toBe(true);
  });
});
