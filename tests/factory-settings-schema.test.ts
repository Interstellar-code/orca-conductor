import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { defaultFactorySettings, FactorySettingsSchema, M5_SETTINGS_KEYS, resolveCommand, resolveDecisionPoints } from "../src/shared/factory-settings";
import { readFactorySettings, saveFactorySettings } from "../src/worker/factory-settings";

const expectedM2 = {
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
const preM5 = FactorySettingsSchema.pick({
  version: true, intake: true, routing: true, gates: true, archive: true, decisions: true, commands: true,
});
const expectedM5 = {
  agents: {},
  fallbacks: {},
  onLimit: { policy: "wait-or-switch", waitMaxMinutes: 30 },
  capacity: { itemsInFlight: 6, perWorkstream: {} },
  quietHours: { enabled: false, from: "22:00", to: "07:00" },
  stallWatch: { enabled: true, silentMinutes: 15, maxNudges: 2 },
  digest: { enabled: true, at: "18:00" },
  notifications: { gateWaits: true, escalations: true, limits: true, escalationIssueComment: false, duringQuietHours: "hold" },
  skills: { stageCheck: "escalate" },
};
const expected = { ...expectedM2, ...expectedM5 };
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

  it("keeps all and only the nine M5 keys, each rejected by the pre-M5 strict schema", () => {
    expect(M5_SETTINGS_KEYS).toEqual(["agents", "fallbacks", "onLimit", "capacity", "quietHours", "stallWatch", "digest", "notifications", "skills"]);
    expect(preM5.parse({ version: 1 })).toEqual(expectedM2);
    expect(Object.keys(FactorySettingsSchema.shape)).toEqual([...Object.keys(preM5.shape), ...M5_SETTINGS_KEYS]);
    for (const key of M5_SETTINGS_KEYS) {
      const result = preM5.safeParse({ version: 1, [key]: expectedM5[key] });
      expect(result.error?.issues).toEqual([expect.objectContaining({ code: "unrecognized_keys", keys: [key] })]);
    }
  });

  it("fills partial agent and section defaults and accepts a model id containing a colon", () => {
    const settings = FactorySettingsSchema.parse({
      version: 1, agents: { codex: { on: false, atOnce: 0 }, omp: { models: ["provider/model:beta"], defaultEffort: "high" } },
      quietHours: { enabled: true }, fallbacks: { "codex:default": ["omp:provider/model:beta"] },
    });
    expect(settings.agents).toEqual({
      codex: { on: false, models: [], defaultEffort: null, atOnce: 0, limitPhrases: [] },
      omp: { on: true, models: ["provider/model:beta"], defaultEffort: "high", atOnce: null, limitPhrases: [] },
    });
    expect(settings.quietHours).toEqual({ enabled: true, from: "22:00", to: "07:00" });
    expect(settings.fallbacks["codex:default"]).toEqual(["omp:provider/model:beta"]);
  });

  it.each([
    [{ agents: { Codex: {} } }, ["agents", "Codex"]],
    [{ agents: { codex: { models: [""] } } }, ["agents", "codex", "models", 0]],
    [{ agents: { codex: { models: Array(51).fill("a") } } }, ["agents", "codex", "models"]],
    [{ agents: { codex: { defaultEffort: "slow" } } }, ["agents", "codex", "defaultEffort"]],
    [{ agents: { codex: { atOnce: 7 } } }, ["agents", "codex", "atOnce"]],
    [{ agents: { codex: { limitPhrases: ["short", "x".repeat(121)] } } }, ["agents", "codex", "limitPhrases", 0]],
    [{ agents: { codex: { limitPhrases: Array.from({ length: 21 }, (_, i) => `phrase ${i}`) } } }, ["agents", "codex", "limitPhrases"]],
    [{ agents: { codex: { limitPhrases: ["Limit reached", "LIMIT REACHED"] } } }, ["agents", "codex", "limitPhrases", 1]],
    [{ fallbacks: { "codex:": [] } }, ["fallbacks", "codex:"]],
    [{ fallbacks: { "codex:a": ["omp:bad model"] } }, ["fallbacks", "codex:a", 0]],
    [{ fallbacks: { "codex:a": ["omp:a", "omp:b", "omp:c"] } }, ["fallbacks", "codex:a"]],
    [{ fallbacks: { "codex:a": ["codex:a"] } }, ["fallbacks", "codex:a", 0]],
    [{ fallbacks: { "codex:a": ["omp:a", "omp:a"] } }, ["fallbacks", "codex:a", 1]],
    [{ fallbacks: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`omp:model${i}`, []])) }, ["fallbacks"]],
    [{ onLimit: { policy: "retry", waitMaxMinutes: 241 } }, ["onLimit", "policy"]],
    [{ onLimit: { waitMaxMinutes: 0 } }, ["onLimit", "waitMaxMinutes"]],
    [{ capacity: { itemsInFlight: 13 } }, ["capacity", "itemsInFlight"]],
    [{ capacity: { perWorkstream: { "/docs": 1 } } }, ["capacity", "perWorkstream", "/docs"]],
    [{ capacity: { perWorkstream: { docs: -1 } } }, ["capacity", "perWorkstream", "docs"]],
    [{ quietHours: { from: "24:00" } }, ["quietHours", "from"]],
    [{ quietHours: { from: "07:00" } }, ["quietHours", "to"]],
    [{ stallWatch: { silentMinutes: 4 } }, ["stallWatch", "silentMinutes"]],
    [{ stallWatch: { maxNudges: 6 } }, ["stallWatch", "maxNudges"]],
    [{ digest: { at: "18:60" } }, ["digest", "at"]],
    [{ notifications: { duringQuietHours: "drop" } }, ["notifications", "duringQuietHours"]],
    [{ skills: { stageCheck: "off" } }, ["skills", "stageCheck"]],
    [{ skills: { extra: true } }, ["skills"]],
  ])("rejects invalid M5 settings %j on the field path", (input, path) => {
    expect(FactorySettingsSchema.safeParse({ version: 1, ...input }).error?.issues)
      .toContainEqual(expect.objectContaining({ path }));
  });

  it("loads a minimal file and drops default M5 sections from disk when saving", async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "conductor-m5-settings-")));
    const directory = join(root, ".conductor");
    const path = join(directory, "factory.json");
    try {
      await mkdir(directory);
      await writeFile(path, '{"version":1}');
      const initial = await readFactorySettings(root);
      expect(initial).toMatchObject({ ok: true, source: "file", settings: expected });
      if (!initial.ok) throw new Error(initial.error.message);

      const agents = { codex: { on: false, models: [], defaultEffort: null, atOnce: null, limitPhrases: [] } };
      const saved = await saveFactorySettings(root, { version: 1, agents: { codex: { on: false } } }, { expectedRevision: initial.revision });
      expect(saved).toMatchObject({ ok: true, settings: { ...expected, agents } });
      if (!saved.ok) throw new Error(saved.error.message);
      expect(JSON.parse(await readFile(path, "utf8"))).toEqual({ ...expectedM2, agents });

      const reset = await saveFactorySettings(root, { version: 1 }, { expectedRevision: saved.revision });
      expect(reset).toMatchObject({ ok: true, settings: expected });
      expect(preM5.safeParse(JSON.parse(await readFile(path, "utf8")))).toMatchObject({ success: true, data: expectedM2 });

      await writeFile(path, '{"version":1,"quietHours":{"to":"22:00"}}');
      const invalid = await readFactorySettings(root);
      expect(invalid).toMatchObject({ ok: false, error: { code: "invalid_settings", path } });
      expect(await readFile(path, "utf8")).toBe('{"version":1,"quietHours":{"to":"22:00"}}');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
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
