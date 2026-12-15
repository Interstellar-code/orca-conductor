import { createElement, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { emptySignals } from "../src/shared/plan-signals";
import { t } from "../src/ui/i18n";
import { TAB_IDS } from "../src/ui/panel/tabs";
import { END_REASON_TEXT, endReasonText } from "../src/ui/run/end-reason";
import { PlanSignalsPanel } from "../src/ui/run/plan-signals";

describe("t", () => {
  it("does not resolve retired sidebar menu labels or expose retired tabs", () => {
    expect(TAB_IDS).not.toContain("teams");
    expect(TAB_IDS).not.toContain("history");
    for (const key of ["sidebar.more", "sidebar.back", "sidebar.tabs.teams", "sidebar.tabs.history"]) {
      expect(t(key)).toBe(key);
    }
  });

  it("resolves every mapped end reason rather than showing its key", () => {
    for (const key of Object.values(END_REASON_TEXT)) {
      expect(t(key)).not.toBe(key);
      expect(t(key).trim()).not.toBe("");
    }
    expect(endReasonText("taken-over")).toBe("Taken over by you");
    expect(endReasonText("stopped")).toBe("Stopped by you");
  });

  it("answers in English without a window.orca", () => {
    expect((globalThis as { window?: { orca?: unknown } }).window?.orca).toBeUndefined();
    expect(t("report.title")).toBe("Run report");
  });

  it("labels the plan provenance and all seven signal groups", () => {
    const labels = {
      title: "Plan and signals",
      provenance: "Plan provenance",
      path: "Plan path",
      digest: "Digest",
      phase: "Phase",
      source: "Source",
      review: "Review",
      startPlan: "Start with plan",
      leadDraft: "Lead draft",
      singlePhase: "Single phase",
      reviewPassed: "Required review passed",
      reviewNotRequired: "Not required",
      signals: "Planning signals",
      seeded: "Seeded",
      added: "Added",
      sentBack: "Sent back",
      planReturns: "Plan returns",
      boardChanges: "Board changes",
      stalled: "Stalled",
      rounds: "Rounds",
    };
    for (const [key, label] of Object.entries(labels)) expect(t(`report.planSignals.${key}`)).toBe(label);
    expect(t("report.planSignals.phaseOf", { phase: 2, total: 2 })).toBe("2 of 2");
  });

  it("distinguishes recorded zero, unavailable signals and non-template provenance", () => {
    expect(t("report.planSignals.addedCounts", { member: 0, lead: 0 })).toBe("0 member · 0 lead");
    expect(t("report.planSignals.sentBackCounts", { total: 0, count: 0 })).toBe("0 · 0 distinct tasks");
    expect(t("report.planSignals.roundCounts", { entered: 0, planned: 0 })).toBe("0 entered · 0 planned");
    expect(t("report.planSignals.notRecorded")).toBe("Not recorded");
    expect(t("report.planSignals.nonTemplate")).toBe("Not from a plan template");
  });

  it("formats plan feedback and board change counts", () => {
    expect(t("report.planSignals.drops", { count: 1 })).toBe("1 drop");
    expect(t("report.planSignals.reassignments", { count: 2 })).toBe("2 reassignments");
    expect(t("report.planSignals.roleChanges", { count: 0 })).toBe("0 role changes");
    expect(t("report.planSignals.boardCounts", { drops: "1 drop", reassignments: "2 reassignments", roleChanges: "0 role changes" })).toBe("1 drop · 2 reassignments · 0 role changes");
    expect(t("report.planSignals.feedback", { count: 2 })).toBe("Send-back feedback (2)");
    expect(t("report.planSignals.feedbackBy", { task: "T2", round: 1, actor: "tester" })).toBe("T2 · Round 1 · tester");
    expect(t("report.planSignals.feedbackBy", { task: "T3", round: 2, actor: t("flow.plugin") })).toBe("T3 · Round 2 · Plugin");
    expect(t("report.planSignals.feedbackDropped", { count: 1 })).toBe("1 older feedback entry omitted");
    expect(t("report.planSignals.feedbackDropped", { count: 2 })).toBe("2 older feedback entries omitted");
  });
});

describe("PlanSignalsPanel", () => {
  type PanelRun = ComponentProps<typeof PlanSignalsPanel>["run"];
  const plan: NonNullable<PanelRun["plan"]> = {
    template: "conductor-plan v1", path: "docs/plans/M2F5.5-PlanTemplate.md",
    digest: "4c0ffee91b62".padEnd(64, "0"), phase: 2, phases: 2, source: "lead-draft",
    labels: [14, 15, 16, 17], entry: null, review: "required-passed",
  };
  const render = (run: Partial<PanelRun>) => renderToStaticMarkup(createElement(PlanSignalsPanel, {
    run: { plan: null, signals: null, members: [], ...run },
  }));

  it("reports recorded zero rather than missing data", () => {
    const markup = render({ plan, signals: emptySignals() });
    expect(markup).toContain(plan.path);
    expect(markup).toContain(">4c0ffee91b62</dd>");
    expect(markup).toContain(">2 of 2</dd>");
    expect(markup).toContain("0 member · 0 lead");
    expect(markup).toContain("0 entered · 0 planned");
    expect(markup).not.toMatch(/Not recorded|Not from a plan template/);
  });

  it("reports only unavailable data for a legacy run", () => {
    const markup = render({ plan: null, signals: null });
    expect(markup).toContain("Not recorded");
    expect(markup).not.toMatch(/Not from a plan template|Plan provenance|Planning signals/);
  });

  it("reports lack of template provenance without hiding recorded signals", () => {
    const markup = render({ signals: { ...emptySignals(), added: { member: 2, lead: 1 } } });
    expect(markup).toContain("Not from a plan template");
    expect(markup).toContain("2 member · 1 lead");
    expect(markup).not.toMatch(/Not recorded|Plan provenance/);
  });

  it("attributes retained feedback and renders the omission notice as a sibling", () => {
    const markup = render({
      plan,
      members: [{
        role: "tester", agentId: "term_test", title: "tester", state: "working", task: "",
        result: null, collected: false, readSeq: 0, inboxSeq: 0, retired: false,
        dispatchedAt: "2026-11-16T09:00:00.000Z", agent: null, model: null, live: null,
      }],
      signals: {
        ...emptySignals(), sentBack: 3, sentBackTasks: ["T2", "T3"], feedbackDropped: 1,
        feedback: [
          { task: "T2", round: 1, by: "term_test", text: "Check the legacy report." },
          { task: "T3", round: 2, by: "plugin", text: "Recheck the focused test output." },
        ],
      },
    });
    expect(markup).toMatch(/<details class="r-plan-feedback"><summary>Send-back feedback \(2\)<\/summary>/);
    expect(markup).toMatch(/T2 · Round 1 · tester.*Check the legacy report/);
    expect(markup).toMatch(/T3 · Round 2 · Plugin.*Recheck the focused test output/);
    expect(markup).toContain('</details><p class="r-plan-feedback-omitted tiny muted">1 older feedback entry omitted</p>');
  });

  it("displays omissions even when no feedback was retained", () => {
    const markup = render({ plan, signals: { ...emptySignals(), sentBack: 2, feedbackDropped: 2 } });
    expect(markup).toContain("2 older feedback entries omitted");
    expect(markup).not.toContain("Send-back feedback (0)");
  });
});
