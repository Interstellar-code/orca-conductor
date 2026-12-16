import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import {
  applyPatch, HIDDEN_SECTIONS, REMOVE, settingsMessage, settingsPathEntry, validateSettingsPatch, validateSettingsPatches,
  type SettingsIssue,
} from "../src/shared/board-settings";
import { SETTINGS_SECTIONS } from "../src/ui/board/settings/sections";

const reviewValues: [string[], [unknown, string][], string?][] = [
  [["intake", "github", "enabled"], [[true, "On"], [false, "Off"]]],
  [["intake", "github", "label"], [["factory", "factory"]]],
  [["intake", "github", "repository"], [[null, "(empty)"], ["owner/repo", "owner/repo"]]],
  [["intake", "manual", "enabled"], [[true, "On"], [false, "Off"]]],
  [["archive", "keepDays"], [[null, "Forever"], [30, "30 days"], [45, "45 days"]]],
  [["archive", "keepAtLeast"], [[200, "200 runs"]]],
  [["capacity", "itemsInFlight"], [[6, "6"], [12, "12"]], "Items in flight"],
  [["capacity", "perWorkstream", "support"], [[undefined, "1"], [0, "0"], [6, "6"]], "support at once"],
  [["skills", "stageCheck"], [[undefined, "Stop the item (recommended)"], ["escalate", "Stop the item (recommended)"], ["warn", "Start anyway and warn"]], "When a stage's skill is missing"],
  [["gates", "planApproval"], [[true, "On"], [false, "Off"]]],
  [["gates", "reworkLimit"], [[2, "2 rounds"]]],
  [["gates", "escalateAfterHours"], [[4, "4 h"], [24, "1 day"], [48, "2 days"], [5, "5 h"]]],
  [["decisions", "route", "fallback"], [[undefined, "Sent to you"], ["hold", "Hold the item for you"]]],
  [["decisions", "plancheck", "fallback"], [[undefined, "Sent to you"]]],
  [["decisions", "exit", "fallback"], [[undefined, "Team lead decides"]]],
  [["decisions", "cmdcheck", "fallback"], [[undefined, "Sent to you"]]],
  [["decisions", "uicheck", "fallback"], [[undefined, "Sent to you"]]],
  [["decisions", "docscheck", "fallback"], [[undefined, "Sent to you"]]],
  [["decisions", "rolestart", "fallback"], [[undefined, "Team lead decides"]]],
];

it.each(reviewValues)("formats review values for %j", (path, values, label) => {
  const entry = settingsPathEntry(path);
  expect(entry?.section).toBe(path[0]);
  if (label) expect(entry?.label(path)).toBe(label);
  for (const [value, expected] of values) expect(entry?.valueText(value, path)).toBe(expected);
});

describe("Settings patches", () => {
  it("trims a label before checking its length and preserves unrelated settings", () => {
    const current = defaultFactorySettings();
    const label = "x".repeat(50);
    expect(validateSettingsPatch(current, ["intake", "github", "label"], ` ${label} `)).toEqual({
      ok: true,
      settings: { ...current, intake: { ...current.intake, github: { ...current.intake.github, label } } },
    });
    expect(current.intake.github.label).toBe("factory");
  });

  it.each([
    [["intake", "github", "label"], "   ", "too_short"],
    [["intake", "github", "label"], "x".repeat(51), "too_long"],
    [["intake", "github", "label"], "bug,feature", "not_allowed"],
    [["intake", "github", "repository"], "not a repo", "bad_format"],
    [["intake", "github", "enabled"], "false", "bad_format"],
    [["intake", "manual", "enabled"], 0, "bad_format"],
    [["intake", "sweepMinutes"], 10, "unknown_path"],
    [["routing", "rules"], [], "unknown_path"],
    [["gates", "reworkLimit"], 0, "out_of_range"],
    [["capacity", "itemsInFlight"], 0, "out_of_range"],
    [["capacity", "itemsInFlight"], 13, "out_of_range"],
    [["capacity", "perWorkstream", "support"], -1, "out_of_range"],
    [["capacity", "perWorkstream", "support"], 7, "out_of_range"],
    [["capacity", "perWorkstream", "not.a.workstream"], 1, "unknown_path"],
    [["__proto__"], {}, "unknown_path"],
    [["constructor"], false, "unknown_path"],
  ])("rejects %s = %j with a stable issue", (path, value, code) => {
    expect(validateSettingsPatch(defaultFactorySettings(), path, value)).toEqual({
      ok: false, issues: [{ path, code }],
    });
  });

  it("stores an empty repository as null to use the project's origin", () => {
    const current = defaultFactorySettings();
    current.intake.github.repository = "example-org/project.name";
    expect(validateSettingsPatch(current, ["intake", "github", "repository"], "")).toMatchObject({
      ok: true, settings: { intake: { github: { repository: null } } },
    });
  });

  it("deletes only the chosen key and reapplies its default when validated", () => {
    const current = { version: 1 as const, intake: { github: { label: "triage", enabled: false } } };
    expect(applyPatch(current, ["intake", "github", "label"], REMOVE)).toEqual({
      version: 1, intake: { github: { enabled: false } },
    });
    expect(current.intake.github).toEqual({ label: "triage", enabled: false });
    expect(validateSettingsPatch(current, ["intake", "github", "label"], REMOVE)).toMatchObject({
      ok: true, settings: { intake: { github: { enabled: false, label: "factory" } } },
    });
  });

  it.each<[string[], unknown, unknown]>([
    [["intake", "github", "enabled"], false, "yes"], [["intake", "manual", "enabled"], false, 0],
    [["intake", "github", "repository"], "example/repo", "bad repo"], [["intake", "github", "label"], "bugs", ""],
    [["archive", "keepDays"], 90, 6], [["archive", "keepAtLeast"], 200, 49],
    [["gates", "planApproval"], false, "false"], [["gates", "reworkLimit"], 5, 6],
    [["gates", "escalateAfterHours"], 24, 169],
    [["skills", "stageCheck"], "warn", "ignore"],
    ...["route", "plancheck", "exit", "cmdcheck", "uicheck", "docscheck", "rolestart"].map(id => [["decisions", id, "fallback"], "hold", "invalid"] as [string[], unknown, unknown]),
  ])("validates editable path %s", (path, good, bad) => {
    expect(validateSettingsPatch(defaultFactorySettings(), path, good).ok).toBe(true);
    expect(validateSettingsPatch(defaultFactorySettings(), path, bad).ok).toBe(false);
  });

  it("changes the items limit and adds a workstream cap without losing the saved caps", () => {
    const current = { ...defaultFactorySettings(), capacity: { itemsInFlight: 6, perWorkstream: { development: 3 } } };
    expect(validateSettingsPatch(current, ["capacity", "itemsInFlight"], 12)).toMatchObject({
      ok: true, settings: { capacity: { itemsInFlight: 12, perWorkstream: { development: 3 } } },
    });
    expect(validateSettingsPatch(current, ["capacity", "perWorkstream", "support"], 0)).toMatchObject({
      ok: true, settings: { capacity: { itemsInFlight: 6, perWorkstream: { development: 3, support: 0 } } },
    });
    expect(current.capacity).toEqual({ itemsInFlight: 6, perWorkstream: { development: 3 } });
  });

  it("validates a batch together and removes empty decision overrides", () => {
    const current = defaultFactorySettings();
    current.decisions.exit = { fallback: "hold" };
    const result = validateSettingsPatches(current, [
      { path: ["decisions", "exit", "fallback"], value: REMOVE },
      { path: ["archive", "keepDays"], value: 90 },
      { path: ["intake", "github", "label"], value: " bugs " },
    ]);
    expect(result).toMatchObject({ ok: true, settings: { decisions: {}, archive: { keepDays: 90 }, intake: { github: { label: "bugs" } } } });
    expect(current.decisions.exit).toEqual({ fallback: "hold" });
    expect(validateSettingsPatches(current, [{ path: ["gates", "reworkLimit"], value: 9 }, { path: ["archive", "keepDays"], value: 90 }]).ok).toBe(false);
    expect(validateSettingsPatches(current, [{ path: ["gates", "reworkLimit"], value: 1 }, { path: ["gates", "reworkLimit"], value: 2 }]).ok).toBe(false);
  });

  it("validates variable path segments, lists and JSON removal with an alternate schema", () => {
    const registry = [{ path: ["agents", (segment: string) => segment.length > 0, "models"], section: "agents",
      label: (path: readonly string[]) => path[1]!, valueText: (value: unknown) => (value as string[]).join(", ") }];
    const schema = z.object({ agents: z.record(z.string(), z.object({ models: z.array(z.string()).optional() })).default({}) });
    const current = { agents: { "provider/model.v1": { models: ["old"] } } };
    const path = ["agents", "provider/model.v1", "models"];
    expect(validateSettingsPatches(current, [{ path, value: ["one", "two"] }], registry, schema))
      .toEqual({ ok: true, settings: { agents: { "provider/model.v1": { models: ["one", "two"] } } } });
    expect(validateSettingsPatches(current, [{ path, remove: true }], registry, schema))
      .toEqual({ ok: true, settings: { agents: {} } });
    expect(validateSettingsPatches(current, [{ path: ["agents", "__proto__", "models"], value: [] }], registry, schema).ok).toBe(false);
  });

  it("patches a missing parent without filling in unrelated defaults", () => {
    const current = { version: 1 as const };
    expect(applyPatch(current, ["intake", "manual", "enabled"], false)).toEqual({
      version: 1, intake: { manual: { enabled: false } },
    });
    expect(applyPatch(current, ["intake", "manual", "enabled"], REMOVE)).toEqual({ version: 1 });
    expect(current).toEqual({ version: 1 });
  });
});

describe("Settings registration and messages", () => {
  it("accounts for each design section exactly once", () => {
    const registered = new Set(SETTINGS_SECTIONS.map(({ id }) => id));
    expect(registered.size).toBe(SETTINGS_SECTIONS.length);
    expect(SETTINGS_SECTIONS.find(({ id }) => id === "skills")).toMatchObject({ title: "Skills", group: "agents-tools" });
    expect([...registered, ...Object.keys(HIDDEN_SECTIONS)].sort()).toEqual([
      "agents", "archive", "automations", "capacity", "commands", "decisions", "gates", "intake",
      "notifications", "skills", "uitest",
    ]);
  });

  it.each([
    "required", "too_short", "too_long", "bad_format", "out_of_range", "not_allowed", "unknown_path",
  ] as const)("provides a localization key for %s", (code: SettingsIssue["code"]) => {
    expect(settingsMessage({ path: ["intake", "github", "label"], code }).key).toBe(`board.settings.err.${code}`);
  });

  it("supplies field limits and a repository example without Zod text", () => {
    expect(settingsMessage({ path: ["intake", "github", "label"], code: "too_long" })).toEqual({
      key: "board.settings.err.too_long", params: { min: 1, max: 50 },
    });
    expect(settingsMessage({ path: ["intake", "github", "repository"], code: "bad_format" })).toEqual({
      key: "board.settings.err.bad_format", params: { example: "Interstellar-code/orca-conductor" },
    });
  });
});
