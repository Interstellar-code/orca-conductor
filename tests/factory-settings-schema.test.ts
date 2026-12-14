import { describe, expect, it } from "vitest";
import { defaultFactorySettings, FactorySettingsSchema, resolveCommand, resolveDecisionPoints } from "../src/shared/factory-settings";

const expected = {
  version: 1,
  intake: { github: { enabled: true, label: "factory", repository: null }, sweepMinutes: 5, manual: { enabled: true } },
  routing: { rules: [
    { id: "bug-label", when: { labels: ["bug"] }, goesTo: { workstream: "support", block: null } },
    { id: "feature-label", when: { labels: ["feature", "enhancement"] }, goesTo: { workstream: "development", block: null } },
    { id: "docs-label", when: { labels: ["documentation"] }, goesTo: { workstream: "docs", block: null } },
    { id: "bug-kind", when: { kinds: ["bug"] }, goesTo: { workstream: "support", block: null } },
    { id: "feature-kind", when: { kinds: ["feature"] }, goesTo: { workstream: "development", block: null } },
  ] },
  gates: { planApproval: true, reworkLimit: 2, escalateAfterHours: 4, runReleaseStage: false },
  archive: { keepDays: null, keepAtLeast: 200 },
  decisions: {},
  commands: [],
};
const command = { id: "unit", name: "Unit tests", line: "npm test" };
const rule = { id: "a-rule", when: { labels: ["bug"] }, goesTo: { workstream: "support", block: null } };

describe("FactorySettingsSchema", () => {
  it("fills all defaults for a minimal v1 file, including the five routing rules in order", () => {
    expect(FactorySettingsSchema.parse({ version: 1 })).toEqual(expected);
    expect(defaultFactorySettings()).toEqual(expected);
  });

  it.each([
    ["missing version", {}],
    ["string version", { version: "1" }],
    ["unsupported version", { version: 2 }],
    ["extra key", { version: 1, extra: true }],
    ["array", [{ version: 1 }]],
    ["null", null],
    ["runtime state", { version: 1, paused: true }],
    ["manual routing key", { version: 1, routing: { manual: "owner" } }],
    ["unknown GitHub field", { version: 1, intake: { github: { secret: true } } }],
    ["blank label", { version: 1, intake: { github: { label: "" } } }],
    ["long label", { version: 1, intake: { github: { label: "x".repeat(51) } } }],
    ["repository URL", { version: 1, intake: { github: { repository: "https://github.com/x/y" } } }],
    ["too-frequent sweep", { version: 1, intake: { sweepMinutes: 0 } }],
    ["too-infrequent sweep", { version: 1, intake: { sweepMinutes: 61 } }],
    ["zero rework", { version: 1, gates: { reworkLimit: 0 } }],
    ["excess rework", { version: 1, gates: { reworkLimit: 6 } }],
    ["excess escalation window", { version: 1, gates: { escalateAfterHours: 169 } }],
    ["fractional escalation window", { version: 1, gates: { escalateAfterHours: 1.5 } }],
    ["retention below one week", { version: 1, archive: { keepDays: 6 } }],
    ["retention above 3650 days", { version: 1, archive: { keepDays: 3651 } }],
    ["fractional retention", { version: 1, archive: { keepDays: 7.5 } }],
    ["minimum below 50", { version: 1, archive: { keepAtLeast: 49 } }],
    ["minimum above 2000", { version: 1, archive: { keepAtLeast: 2001 } }],
    ["unknown retention field", { version: 1, archive: { cleanup: true } }],
    ["empty condition", { version: 1, routing: { rules: [{ ...rule, when: {} }] } }],
    ["empty condition list", { version: 1, routing: { rules: [{ ...rule, when: { labels: [] } }] } }],
    ["unknown item kind", { version: 1, routing: { rules: [{ ...rule, when: { kinds: ["epic"] } }] } }],
    ["outside checkout prefix", { version: 1, routing: { rules: [{ ...rule, when: { filesUnder: ["src/../../private"] } }] } }],
    ["duplicate rule id", { version: 1, routing: { rules: [rule, rule] } }],
    ["invalid flow id", { version: 1, routing: { rules: [{ ...rule, goesTo: { workstream: "/support", block: null } }] } }],
    ["unknown decision", { version: 1, decisions: { unknown: {} } }],
    ["advisory fallback", { version: 1, decisions: { plan: { fallback: "hold" } } }],
    ["Jev mode", { version: 1, decisions: { route: { mode: "jev" } } }],
    ["Jev threshold", { version: 1, decisions: { route: { threshold: 0.9 } } }],
    ["team-lead routing", { version: 1, decisions: { route: { fallback: "team-lead" } } }],
    ["owner role-start fallback", { version: 1, decisions: { rolestart: { fallback: "send-to-owner" } } }],
    ["duplicate command id", { version: 1, commands: [command, { ...command, scope: "docs" }] }],
    ["blank command", { version: 1, commands: [{ ...command, line: "   " }] }],
    ["oversize command", { version: 1, commands: [{ ...command, line: "x".repeat(2001) }] }],
    ["zero command timeout", { version: 1, commands: [{ ...command, timeoutMinutes: 0 }] }],
    ["excess command timeout", { version: 1, commands: [{ ...command, timeoutMinutes: 121 }] }],
  ])("rejects %s", (_label, input) => {
    expect(FactorySettingsSchema.safeParse(input).success).toBe(false);
  });

  it("merges nested defaults without retaining edits to an earlier result", () => {
    const first = FactorySettingsSchema.parse({ version: 1, intake: { github: { repository: "org/project" } } });
    expect(first.intake).toEqual({ ...expected.intake, github: { ...expected.intake.github, repository: "org/project" } });
    first.routing.rules[0].when.labels?.push("extra");
    expect(defaultFactorySettings()).toEqual(expected);
  });

  it("keeps explicit retention, including bounds, and fills omitted archive settings", () => {
    expect(FactorySettingsSchema.parse({ version: 1, archive: { keepDays: 7 } }).archive).toEqual({ keepDays: 7, keepAtLeast: 200 });
    expect(FactorySettingsSchema.parse({ version: 1, archive: { keepDays: 3650, keepAtLeast: 50 } }).archive).toEqual({ keepDays: 3650, keepAtLeast: 50 });
    expect(FactorySettingsSchema.parse({ version: 1, archive: { keepDays: null, keepAtLeast: 2000 } }).archive).toEqual({ keepDays: null, keepAtLeast: 2000 });
  });

  it("keeps structurally valid legacy rules readable even when their conditions overlap and targets are stale", () => {
    const rules = [rule, { ...rule, id: "legacy", goesTo: { workstream: "removed", block: "old" } }];
    expect(FactorySettingsSchema.parse({ version: 1, routing: { rules } }).routing.rules).toEqual(rules);
  });

  it("serves effective fallbacks for all 13 design points", () => {
    const settings = FactorySettingsSchema.parse({ version: 1, decisions: { route: { fallback: "hold" }, rolestart: { fallback: "hold" }, review: {} } });
    const fallbacks = Object.fromEntries(resolveDecisionPoints(settings).map(({ id, fallback }) => [id, fallback]));
    expect(fallbacks).toEqual({
      inject: "hold", route: "hold", dupe: "send-to-owner", plancheck: "send-to-owner", exit: "team-lead",
      cmdcheck: "send-to-owner", uicheck: "send-to-owner", docscheck: "send-to-owner", rolestart: "hold",
      stuck: "escalate", plan: null, review: null, order: null,
    });
  });

  it("resolves only factory-wide commands or ones scoped to the current workstream", () => {
    const { commands } = FactorySettingsSchema.parse({ version: 1, commands: [command, { ...command, id: "links", scope: "docs", timeoutMinutes: 120 }] });
    expect(resolveCommand(commands, "unit", "support")).toMatchObject({ scope: null, timeoutMinutes: 10 });
    expect(resolveCommand(commands, "links", "docs")).toMatchObject({ scope: "docs", timeoutMinutes: 120 });
    expect(resolveCommand(commands, "links", "support")).toBeUndefined();
    expect(resolveCommand(commands, "npm test", "support")).toBeUndefined();
  });
});
