import { describe, expect, it } from "vitest";
import { DECISION_POINT_IDS, defaultFactorySettings, resolveCommand } from "../src/shared/factory-settings";
import { FLOW_PRESETS, formatFlowCounts, type FlowPreset } from "../src/shared/flow-presets";
import { parseFlow, stageNumbers } from "../src/shared/workstream-flow";
import { validateFlow } from "../src/shared/workstream-validate";

const teams = ["plan-review", "plan-build", "bug-triage", "bug-fix", "ui-polish", "qa-live", "release", "docs-write"];
const commands = ["unit", "e2e", "release", "links"].map((id) => ({ id, name: id, line: "exit 0", scope: null, timeoutMinutes: 10 }));
const available = {
  hasTeam: (name: string) => teams.includes(name),
  resolveCommand: (id: string, workstream: string) => resolveCommand(commands, id, workstream),
  decisionPoints: new Set<string>(DECISION_POINT_IDS), gates: defaultFactorySettings().gates, flows: {},
};

const fixtures = {
  development: {
    name: "Development", color: "#60a5fa", counts: { stages: 4, decisions: 1, commands: 1, gates: 2 },
    layout: [["in", 0, 92], ["plan", 170, 40], ["pcheck", 495, 16], ["pgate", 765, 30], ["build", 1030, 40], ["xcheck", 1345, 16], ["qa", 1100, 330], ["rgate", 800, 320], ["rel", 470, 330], ["done", 520, 540]],
    numbers: { plan: "1", build: "2", qa: "3", rel: "4" },
    needs: { teams: ["plan-review", "plan-build", "qa-live", "release"], commands: ["unit", "release"] },
  },
  support: {
    name: "Support", color: "#f472b6", counts: { stages: 4, decisions: 1, commands: 1, gates: 1 },
    layout: [["in", 0, 112], ["route", 215, 30], ["tri", 450, 40], ["fix", 760, 40], ["xcheck", 1085, 16], ["ui", 450, 330], ["qa", 760, 330], ["rgate", 1100, 310], ["done", 1330, 362]],
    numbers: { tri: "1a", ui: "1b", fix: "2", qa: "3" },
    needs: { teams: ["bug-triage", "bug-fix", "ui-polish", "qa-live"], commands: ["e2e"] },
  },
  docs: {
    name: "Docs", color: "#34d399", counts: { stages: 1, decisions: 1, commands: 1, gates: 1 },
    layout: [["in", 0, 92], ["write", 170, 40], ["dcheck", 495, 16], ["dgate", 765, 30], ["links", 1030, 60], ["done", 1330, 92]],
    numbers: { write: "1" }, needs: { teams: ["docs-write"], commands: ["links"] },
  },
};

function preset(id: FlowPreset["id"]): FlowPreset {
  const result = FLOW_PRESETS.find((entry) => entry.id === id);
  if (!result) throw new Error(`Missing preset ${id}`);
  return result;
}

describe("factory flow presets", () => {
  it.each(["development", "support", "docs"] as const)("keeps %s's design layout, dependencies, counts and stage numbers", (id) => {
    const expected = fixtures[id];
    const entry = preset(id);
    expect(entry).toMatchObject({ name: expected.name, color: expected.color, counts: expected.counts, needs: expected.needs });
    const parsed = parseFlow(JSON.stringify(entry.flow));
    if (!parsed.ok) throw new Error(parsed.message);
    expect(parsed.flow.blocks.map(({ id, x, y }) => [id, x, y])).toEqual(expected.layout);
    expect(stageNumbers(parsed.flow)).toEqual(expected.numbers);
    expect(validateFlow(parsed.flow, { ...available, workstreamId: id })).toEqual([]);
  });

  it("preserves source polarity, rework links, and gate and command purposes", () => {
    const support = preset("support").flow;
    expect(support.blocks.find(({ id }) => id === "route")).toMatchObject({ point: "route", rule: {
      when: [{ labels: ["ui"] }, { filesUnder: ["src/ui/"] }], answer: "no", otherwise: "yes",
    } });
    expect(support.links.filter(({ from }) => from === "route")).toEqual([
      { id: "e2", from: "route", to: "tri", on: "yes", label: "code" }, { id: "e3", from: "route", to: "ui", on: "no", label: "UI" },
    ]);
    expect(support.links.find(({ id }) => id === "e8")).toMatchObject({ from: "xcheck", to: "fix", on: "no", max: 2 });
    expect(preset("development").flow.blocks.find(({ id }) => id === "pgate")).toMatchObject({ purpose: "plan", timeoutHours: 24 });
    expect(preset("docs").flow.blocks.find(({ id }) => id === "links")).toMatchObject({ mode: "run", command: "links", onFail: "warn" });
  });

  it("identifies unconfigured command and team dependencies and formats the design summary", () => {
    const development = preset("development");
    expect(formatFlowCounts(development.counts)).toBe("4 stages · 1 decision · 1 command · 2 gates");
    expect(validateFlow(development.flow, { ...available, workstreamId: "development", resolveCommand: () => undefined }).map(({ text }) => text))
      .toEqual(["Tests pass?: pick a command", 'Release: exit command "release" is not defined']);
    expect(validateFlow(preset("docs").flow, { ...available, workstreamId: "docs", hasTeam: () => false }).map(({ text }) => text))
      .toEqual(["Write: pick a team"]);
  });
});
