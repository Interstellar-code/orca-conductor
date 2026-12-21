import { describe, expect, it } from "vitest";
import { approvalControls, selectApprovalCards, summarize } from "../src/shared/approvals";
import type { ApprovalCard } from "../src/shared/views";
import { APPROVALS_DESIGN_FIXTURES, APPROVALS_FIXTURES as fixtures } from "./fixtures/approvals-view";

const approvedToday = { byYou: 1, byLeads: 2 };
const [openOnly] = fixtures.openOnly.cards;
const [release] = fixtures.releaseShip.cards;

function cards(cards: ApprovalCard[], filter: Parameters<typeof selectApprovalCards>[1] = {}) {
  return selectApprovalCards(cards, filter).map((card) => card.id);
}

describe("approval queue selection", () => {
  it("orders by instant, breaking ties by card ID", () => {
    const later = { ...release, id: "later", since: "2026-12-08T16:01:00Z" };
    const b = { ...release, id: "b", since: "2026-12-08T17:00:00+01:00" };
    const a = { ...release, id: "a", since: "2026-12-08T16:00:00Z" };
    expect(cards([later, b, a])).toEqual(["a", "b", "later"]);
  });

  it("treats all gates, route, decision and brief as plans, not escalation or UI", () => {
    const plans = [fixtures.sidebar.cards[2], release, ...fixtures.genericGate.cards, ...fixtures.decisionRoute.cards, fixtures.factory.cards[2]];
    const ui = APPROVALS_DESIGN_FIXTURES.factory.cards.find((card) => card.kind === "ui-check")!;
    const all = [ui, ...plans, openOnly];
    expect(cards(all, { filter: "plans" })).toEqual(cards(plans));
    expect(cards(all, { filter: "escalations" })).toEqual([openOnly.id]);
    expect(cards(all, { filter: "ui" })).toEqual([ui.id]);
    expect(summarize(all, fixtures.factory.memberPlans, approvedToday)).toMatchObject({
      waitingOnYou: 7, waitingOnLeads: 1, oldestSince: fixtures.factory.cards[2].since,
      byKind: { brief: 1, "plan-gate": 1, "release-gate": 1, "generic-gate": 1, "ui-check": 1, escalation: 1, held: 0, decision: 1, route: 1 },
      actionableByKind: { brief: 1, "plan-gate": 1, "release-gate": 1, "generic-gate": 1, "ui-check": 1, escalation: 0, decision: 1, route: 1 },
      byFilter: { all: 8, plans: 6, ui: 1, escalations: 1 }, actionableByFilter: { all: 7, plans: 6, ui: 1, escalations: 0 }, approvedToday,
    });
  });

  it("shows an Open-only escalation without adding an actionable count or oldest timestamp", () => {
    const disabled = { ...release, actions: release.actions.map((action) => ({ ...action, enabled: false })) };
    const counts = summarize([openOnly, disabled], [], approvedToday);
    expect(counts).toMatchObject({
      waitingOnYou: 0, oldestSince: null, escalated: 1,
      byKind: { escalation: 1 }, byFilter: { all: 2, escalations: 1 },
      actionableByKind: { escalation: 0, "release-gate": 0 }, actionableByFilter: { all: 0, plans: 0, ui: 0, escalations: 0 },
    });
    expect(cards([openOnly, disabled], { actionableOnly: true })).toEqual([]);
  });

  it("selects actionable and deep-linked cards before truncating a scoped page", () => {
    const older = ["old1", "old2", "old3"].map((id) => ({ ...openOnly, id }));
    const outside = { ...release, id: "outside", project: { ...release.project, id: "other" } };
    const scoped = [...older, release, outside].filter((card) => card.project.id === release.project.id);
    expect(cards(scoped, { limit: 3 })).toEqual(["old1", "old2", "old3"]);
    expect(cards(scoped, { actionableOnly: true, limit: 3 })).toEqual([release.id]);
    expect(cards(scoped, { cardId: release.id, limit: 1 })).toEqual([release.id]);
    expect(cards(scoped, { cardId: outside.id })).toEqual([]);
    expect(summarize(scoped, [], approvedToday)).toMatchObject({ waitingOnYou: 1, byFilter: { all: 4, plans: 1, escalations: 3 } });
  });
});

describe("approval card controls", () => {
  it("omits Send back for gates without a changes edge, including timeouts", () => {
    const links = ["item", "run"] as const;
    for (const [kind, escalation] of [["plan-gate", null], ["escalation", "gate-timeout"]] as const) {
      const available = approvalControls(kind, escalation, { links, changes: false });
      expect(available.actions.map(({ name }) => name)).toEqual(["approve"]);
      expect(available.links.map(({ kind }) => kind)).toEqual(["run", "item"]);
      expect(approvalControls(kind, escalation, { links, changes: true }).actions).toContainEqual({
        name: "send-back", label: "Send back", enabled: true, why: null, needsNote: true,
      });
    }
  });

  it("does not offer Retry for a stage-time escalation or mutations for flow problems", () => {
    expect(approvalControls("escalation", "stage-time", { links: ["item"] }).actions.map(({ name }) => name)).toEqual(["take-over"]);
    expect(approvalControls("escalation", "command-stopped", { links: ["item"] }).actions.map(({ name }) => name)).toEqual(["retry", "take-over"]);
    for (const reason of ["out-of-credits", "agent-off", "skill-missing"] as const) {
      expect(approvalControls("escalation", reason, { links: ["item"] }).actions.map(({ name }) => name)).toEqual(["retry", "take-over"]);
    }
    expect(approvalControls("escalation", "stalled", { links: ["item"] }).actions).toMatchObject([
      { name: "take-over", enabled: true },
    ]);
    expect(approvalControls("escalation", "flow-problems", { links: ["run", "item"] })).toEqual({ actions: [], links: [{ kind: "item", label: "Open item" }] });
    expect(approvalControls("ui-check", null, { links: ["run-report"] })).toMatchObject({
      actions: [{ name: "approve", label: "Pass it" }, { name: "send-back", label: "Send back to the team", needsNote: true }],
      links: [{ kind: "run-report" }],
    });
  });
});
