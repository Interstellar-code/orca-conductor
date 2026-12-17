import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { stageNumbers } from "../src/shared/workstream-flow";
import { defaultFactorySettings, resolveDecisionPoints } from "../src/shared/factory-settings";
import type { WorkstreamRunningItem } from "../src/shared/views";
import type { FlowModelInput } from "../src/ui/board/workstreams/model";

const live = (id: string, state: "working" | "waiting" | "needs" | "escalated") => ({ id, stage: null, live: { items: 1, state } });

export const fixtureNow = Date.parse("2026-12-08T17:00:00Z");
export const fixtureSettings = defaultFactorySettings();
export const fixtureDecisions = resolveDecisionPoints(fixtureSettings);
export const longStageModel = "claude-opus-5.5-with-a-long-local-model-selector-for-this-project";
export const fixtureTeamFiles = ["plan-review", "plan-build", "qa-live", "release", "bug-triage", "bug-fix", "ui-polish", "docs-write"].map((name) => ({
  file: `.conductor/teams/${name}.team.json`,
  title: name,
  team: { version: 1 as const, name, goal: "", mode: "auto" as const, lead: { agent: "claude", model: "sonnet", effort: "high" }, roles: [{ name: "builder", agent: "codex", model: "gpt-5.5", effort: "high", folders: [], instructions: "" }], candidates: [] },
  errors: [] as string[],
  digest: "fixture",
}));
export const fixtureItems: Record<string, WorkstreamRunningItem[]> = {
  development: [
    { projectId: "project", itemId: "plan", label: "#51", title: "Intake through Orca automations", blockId: "plan", stageTitle: "Planning", team: "plan-review", state: "working", awaiting: null, since: "2026-12-08T16:20:00Z", round: 2, rounds: 2, go: { to: "run", id: "run-plan", projectId: "project" } },
    { projectId: "project", itemId: "gate", label: "#52", title: "Review plan", blockId: "pgate", stageTitle: "Plan approval", team: null, state: "needs", awaiting: "gate", since: "2026-12-08T16:40:00Z", round: null, rounds: null, go: { to: "approvals", id: "approval-plan", projectId: "project" } },
    { projectId: "project", itemId: "build", label: "#53", title: "Build feature", blockId: "build", stageTitle: "Build", team: "plan-build", state: "working", awaiting: null, since: "2026-12-08T16:50:00Z", round: null, rounds: null, go: { to: "run", id: "run-build", projectId: "project" } },
  ],
  support: [
    { projectId: "project", itemId: "triage", label: "#61", title: "Investigate bug", blockId: "tri", stageTitle: "Triage", team: "bug-triage", state: "working", awaiting: null, since: "2026-12-08T16:30:00Z", round: null, rounds: null, go: { to: "run", id: "run-triage", projectId: "project" } },
    { projectId: "project", itemId: "fix", label: "#62", title: "Fix regression", blockId: "fix", stageTitle: "Fix", team: "bug-fix", state: "waiting", awaiting: null, since: "2026-12-08T15:00:00Z", round: null, rounds: null, go: { to: "run", id: "run-fix", projectId: "project" } },
    { projectId: "project", itemId: "qa", label: "#63", title: "Check patch", blockId: "qa", stageTitle: "QA", team: "qa-live", state: "escalated", awaiting: null, since: "2026-12-08T14:00:00Z", round: null, rounds: null, go: { to: "run", id: "run-qa", projectId: "project" } },
  ],
  docs: [],
};

export const flowFixtures: Record<string, FlowModelInput> = Object.fromEntries(FLOW_PRESETS.map((preset) => {
  const states = preset.id === "development" ? [live("plan", "working"), live("pgate", "needs"), live("build", "working")]
    : preset.id === "support" ? [live("tri", "working"), live("fix", "waiting"), live("qa", "escalated")] : [];
  return [preset.id, { id: preset.id, flow: preset.flow, live: { blocks: states, summary: { ...preset.counts, inFlight: states.length }, problems: [], running: fixtureItems[preset.id] }, stages: stageNumbers(preset.flow), settings: { decisions: fixtureDecisions, settings: fixtureSettings }, now: fixtureNow }];
}));
