import { describe, expect, it } from "vitest";
import { defaultFactorySettings, type RoutingRule } from "../src/shared/factory-settings";
import type { IntakeAutomationRow } from "../src/shared/intake";
import type { FactorySummary, RouteTargetsView, RoutingView } from "../src/shared/views";
import { buildAutomationRows, lastRunText } from "../src/ui/board/settings/automations-model";
import { buildRoutingRule, buildRoutingRows, type RuleDraft } from "../src/ui/board/settings/rules-model";

const now = Date.parse("2026-12-08T17:00:00Z");
const intake = defaultFactorySettings().intake;
intake.github.repository = "example/project";
const intakeRows: IntakeAutomationRow[] = [
  { name: "Intake sweep", trigger: "Every 5 min", precheck: "/plugin/bin/orca-conductor factory pending --project project",
    command: "/plugin/bin/orca-conductor intake sweep --project project", runs: "Conductor command", status: "exists" },
  { name: "GitHub label trigger", trigger: "github.labeled repository=example/project label=factory", precheck: null,
    command: "/plugin/bin/orca-conductor intake sweep --project project", runs: "Conductor command", status: "created" },
];
const summaryRows: FactorySummary["automations"] = [
  { name: "Stage hand-off", lastRunAt: null, nextAt: null, enabled: true, state: "never", reason: null, detail: null },
  { name: "GitHub label trigger", lastRunAt: "2026-12-08T16:30:00Z", nextAt: null, enabled: true, state: "error", reason: "offline", detail: "No connection" },
  { name: "Intake sweep", lastRunAt: "2026-12-08T16:59:00Z", nextAt: "2026-12-08T17:04:00Z", enabled: true, state: "ran", reason: null, detail: "3 routed" },
  { name: "Stall watch", lastRunAt: null, nextAt: null, enabled: true, state: "never", reason: null, detail: null },
];

describe("automation rows", () => {
  it("joins the design rows by name, never showing rows owned by future sections", () => {
    const result = buildAutomationRows(intake, { automations: intakeRows }, { automations: summaryRows }, now);
    expect(result.rows).toMatchObject([
      { name: "Intake sweep", chip: "installed", needs: null, trigger: "Every 5 min", runs: "Conductor command",
        lastRun: { state: "ran", age: "1 min ago", detail: "3 routed" }, precheck: intakeRows[0].precheck },
      { name: "GitHub label trigger", chip: "installed", needs: null, trigger: "github.labeled repository=example/project label=factory", runs: "Conductor command",
        lastRun: { state: "error", reason: "offline" } },
      { name: "Stage hand-off", chip: "installed", needs: null, trigger: "ci_passed, pr_merged", lastRun: { state: "never" } },
    ]);
  });

  it("shows needs and probe status independently, retaining result-level failure reason and commands", () => {
    const off = { ...intake, github: { ...intake.github, enabled: false, label: "factory requests" }, manual: { enabled: false }, sweepMinutes: 9 };
    const intakeResult = {
      automations: [{ ...intakeRows[0], status: "unknown" as const, trigger: "Every 9 min" },
        { ...intakeRows[1], status: "missing" as const, trigger: "github.labeled repository=example/project label=factory requests" }],
      reason: "Automation creation failed",
    };
    const result = buildAutomationRows(off, intakeResult, { automations: [] }, now);
    expect(result.reason).toBe("Automation creation failed");
    expect(result.rows).toMatchObject([
      { name: "Intake sweep", needs: "github-or-manual", trigger: "Every 9 min", chip: "unverified",
        lastRun: { state: "never" }, command: intakeRows[0].command },
      { name: "GitHub label trigger", needs: "github", trigger: "github.labeled repository=example/project label=factory requests", chip: "not-created",
        lastRun: { state: "never" }, command: intakeRows[1].command },
    ]);
    const manualOnly = buildAutomationRows({ ...off, manual: { enabled: true } }, intakeResult, undefined, now);
    expect(manualOnly.rows.map(({ needs }) => needs)).toEqual([null, "github"]);
  });

  it("does not advertise a live GitHub label trigger without a configured repository", () => {
    const row: IntakeAutomationRow = { ...intakeRows[1], status: "unconfigured", trigger: "No GitHub repository", command: null };
    expect(buildAutomationRows(defaultFactorySettings().intake, { automations: [row] }, null, now).rows).toMatchObject([
      { trigger: "No GitHub repository", chip: "unconfigured", command: null, needs: "github", lastRun: { state: "unavailable" } },
    ]);
  });
  it("preserves reported history without assuming an omitted row has never run when the summary has warnings", () => {
    const { rows } = buildAutomationRows(intake, { automations: intakeRows },
      { automations: [summaryRows[2]], problems: ["Project project: Cannot read factory settings at this path."] }, now);
    expect(rows).toMatchObject([
      { name: "Intake sweep", lastRun: { state: "ran", age: "1 min ago" } },
      { name: "GitHub label trigger", lastRun: { state: "unavailable" } },
    ]);
  });

  it("does not infer an installed hand-off or manufacture intake rows from summary alone", () => {
    const disabledHandoff = { ...summaryRows[0], enabled: false };
    expect(buildAutomationRows(intake, undefined, { automations: [summaryRows[2], disabledHandoff] }, now).rows).toEqual([]);
    expect(buildAutomationRows(intake, undefined, { automations: [summaryRows[0]] }, now).rows.map(({ name }) => name)).toEqual(["Stage hand-off"]);
  });
});

describe("stall watch history", () => {
  it("uses the stall watch delivery timestamp, not the latest intake sweep", () => {
    const nudged = { ...summaryRows[3]!, lastRunAt: "2026-12-08T16:54:00Z", state: "ran" as const, detail: "1 nudge" };
    expect(buildAutomationRows(intake, undefined, { automations: [...summaryRows.slice(0, 3), nudged] }, now).stallHistory)
      .toBe("6 min ago · 1 nudge");
  });

  it("distinguishes never nudged, disabled and unavailable summaries", () => {
    const summary = { automations: summaryRows };
    expect(buildAutomationRows(intake, undefined, summary, now).stallHistory).toBe("Never");
    expect(buildAutomationRows(intake, undefined, summary, now, false).stallHistory).toBe("No nudges");
    expect(buildAutomationRows(intake, undefined, null, now).stallHistory).toBe("History unavailable");
  });
});

describe("last run text", () => {
  it("reads a successful run as age, reason and detail without the word ran", () => {
    expect(lastRunText({ state: "ran", age: "1 min ago", reason: null, detail: "3 routed" })).toBe("1 min ago · 3 routed");
    expect(lastRunText({ state: "ran", age: "1 min ago", reason: "github not configured", detail: null })).toBe("1 min ago · github not configured");
    expect(lastRunText({ state: "ran", age: "1 min ago", reason: null, detail: null })).toBe("1 min ago");
  });

  it("keeps the word for skipped and error runs", () => {
    expect(lastRunText({ state: "skipped", age: "2 min ago", reason: null, detail: null })).toBe("skipped · 2 min ago");
    expect(lastRunText({ state: "error", age: "3 min ago", reason: "offline", detail: "No connection" })).toBe("error · 3 min ago · offline · No connection");
  });

  it("names states that have no recorded run", () => {
    expect(lastRunText({ state: "never" })).toBe("Never");
    expect(lastRunText({ state: "unavailable" })).toBe("History unavailable");
    expect(lastRunText({ state: "loading" })).toBe("Loading history…");
  });
});

const defaultRules = defaultFactorySettings().routing.rules;
const routing: Extract<RoutingView, { ok: true }> = {
  ok: true, projectId: "project", fallback: "send-to-owner",
  // Read order can differ from the config being displayed. Join by id, not index.
  rules: [
    { id: "docs-label", when: "label: documentation", workstreamId: "docs", workstream: "docs", firstStage: null, active: false, problem: "Unknown workstream: docs" },
    { id: "feature-kind", when: "kind: feature", workstreamId: "development", workstream: "Development", firstStage: "Planning", active: true, problem: null },
    { id: "bug-label", when: "label: bug", workstreamId: "support", workstream: "Support", firstStage: "Triage", active: true, problem: null },
    { id: "feature-label", when: "label: feature or enhancement", workstreamId: "development", workstream: "Development", firstStage: "Planning", active: true, problem: null },
    { id: "bug-kind", when: "kind: bug", workstreamId: "support", workstream: "Support", firstStage: "Triage", active: true, problem: null },
  ],
  manual: { when: "Manual request", workstream: "Use the selected target, otherwise the first matching rule", firstStage: "Stage of the target" },
};
const colors = [{ id: "development", color: "blue" }, { id: "support", color: "amber" }];

describe("routing rows", () => {
  it("keeps all five defaults in priority order, joins the worker and keeps the manual row separate", () => {
    const result = buildRoutingRows(defaultRules, routing, colors);
    expect(result.rows).toMatchObject([
      { id: "bug-label", workstreamName: "Support", color: "amber", firstStage: "Triage", active: true, canUp: false, canDown: true },
      { id: "feature-label", workstreamName: "Development", color: "blue", firstStage: "Planning", active: true, canUp: true, canDown: true },
      { id: "docs-label", workstreamName: "docs", color: null, firstStage: null, active: false, problem: "Unknown workstream: docs", canUp: true, canDown: true },
      { id: "bug-kind", workstreamName: "Support", firstStage: "Triage", active: true, canUp: true, canDown: true },
      { id: "feature-kind", workstreamName: "Development", firstStage: "Planning", active: true, canUp: true, canDown: false },
    ]);
    expect(result.manual?.workstream).toBe("Use the selected target, otherwise the first matching rule");
  });

  it("uses OR within two labels and AND before the kind and file-prefix chips", () => {
    const rule: RoutingRule = { ...defaultRules[0], when: { labels: ["bug", "regression"], kinds: ["bug"], filesUnder: ["src/ui/"] } };
    const { rows } = buildRoutingRows([rule], routing, []);
    expect(rows).toMatchObject([{ color: null, canUp: false, canDown: false, whenChips: [
      { field: "label", value: "bug", join: null },
      { field: "label", value: "regression", join: "or" },
      { field: "kind", value: "bug", join: "and" },
      { field: "files-under", value: "src/ui/", join: "and" },
    ] }]);
    expect(buildRoutingRows([], routing, colors)).toEqual({ rows: [], manual: routing.manual });
  });
});

const targets: Extract<RouteTargetsView, { ok: true }>["options"] = [{ workstream: "support", block: "triage", title: "Support › Triage" }];
const target = targets[0];

describe("Add rule form", () => {
  it("trims comma-separated labels, derives a collision-free slug and sends only the route target", () => {
    expect(buildRoutingRule({ field: "label", values: " Customer Bug , urgent ", target }, [
      "label-customer-bug", "label-customer-bug-2",
    ])).toEqual({ ok: true, rule: { id: "label-customer-bug-3", when: { labels: ["Customer Bug", "urgent"] },
      goesTo: { workstream: "support", block: "triage" } } });
  });

  it.each<{ draft: RuleDraft; path: string; code: string }>([
    { draft: { field: "label", values: "  ", target }, path: "when.labels", code: "required" },
    { draft: { field: "label", values: Array.from({ length: 11 }, (_, i) => `label-${i}`).join(","), target }, path: "when.labels", code: "too_long" },
    { draft: { field: "files-under", values: "src/../private", target }, path: "when.filesUnder.0", code: "bad_format" },
    { draft: { field: "kind", values: ["feature", "bug", "chore", "bug"], target }, path: "when.kinds", code: "too_long" },
    { draft: { field: "kind", values: ["feature"], target: null }, path: "goesTo", code: "required" },
  ])("rejects invalid $path with $code", ({ draft, path, code }) => {
    expect(buildRoutingRule(draft, [])).toEqual({ ok: false, issues: [{ path: path.split("."), code }] });
  });
});
