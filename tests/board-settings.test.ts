import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { settingsReviewHost } from "../dev/settings-review-host";
import { defaultFactorySettings, FactorySettingsSchema } from "../src/shared/factory-settings";
import {
  applyPatch, HIDDEN_SECTIONS, PATCHABLE_PATHS, REMOVE, SETTINGS_TITLES, settingsMessage, settingsPathEntry, validateSettingsPatch, validateSettingsPatches,
  type SettingsIssue,
} from "../src/shared/board-settings";
import { JEV_POINTS, resolvePoint } from "../src/shared/jev";
import { fallbackChoices } from "../src/ui/board/settings/decision-points";
import { isRegistered, SETTINGS_SECTIONS } from "../src/ui/board/settings/sections";
import type { SettingsReview } from "../src/shared/settings-review";
import type { OrcaWorker } from "../src/worker/adapter";
import { readFactorySettings, updateFactorySettings } from "../src/worker/factory-settings";
import { registerSettingsReview, settingsReviewChanges } from "../src/worker/settings-review";

const capture = vi.hoisted(() => ({ available: true }));
vi.mock("../src/shared/uitest", async original => ({
  ...await original<object>(),
  get RECORDING_AVAILABLE() { return capture.available; },
}));

const reviewValues: [string[], [unknown, string][], string?][] = [
  [["uitest", "app", "address"], [[undefined, "None"], ["https://example.com", "https://example.com"]]],
  [["uitest", "app", "start"], [["", "None"], ["dev", "dev"]]],
  [["uitest", "app", "waitSeconds"], [[undefined, "60 s"], [10, "10 s"]]],
  [["uitest", "testers"], [[[{ id: "chrome", kind: "mcp", on: false }], "orca-browser (orca, offered), orca-computer (orca, offered), chrome (mcp, hidden)"]]],
  [["uitest", "evidence", "screenshots"], [[undefined, "Every step"], ["failures", "Failures only"], ["end", "End of each test"]]],
  [["uitest", "evidence", "recording"], [[undefined, "Off"], [true, "On"]]],
  [["uitest", "evidence", "onApproval"], [[undefined, "On"], [false, "Off"]]],
  [["intake", "github", "enabled"], [[true, "On"], [false, "Off"]]],
  [["intake", "github", "label"], [["factory", "factory"]]],
  [["intake", "github", "repository"], [[null, "(empty)"], ["owner/repo", "owner/repo"]]],
  [["intake", "manual", "enabled"], [[true, "On"], [false, "Off"]]],
  [["archive", "keepDays"], [[null, "Forever"], [30, "30 days"], [45, "45 days"]]],
  [["archive", "evidence"], [[undefined, "Keep with the run"], ["keep", "Keep with the run"], ["30", "30 days"], ["90", "90 days"]]],
  [["archive", "keepAtLeast"], [[200, "200 runs"]]],
  [["capacity", "itemsInFlight"], [[6, "6"], [12, "12"]], "Items in flight"],
  [["capacity", "perWorkstream", "support"], [[undefined, "1"], [0, "0"], [6, "6"]], "support at once"],
  [["skills", "stageCheck"], [[undefined, "Stop the item (recommended)"], ["escalate", "Stop the item (recommended)"], ["warn", "Start anyway and warn"]], "When a stage's skill is missing"],
  [["quietHours", "enabled"], [[true, "On"], [false, "Off"]], "Quiet hours"],
  [["quietHours", "from"], [["22:00", "22:00"]], "Quiet hours from"],
  [["quietHours", "to"], [["07:00", "07:00"]], "Quiet hours to"],
  [["stallWatch", "enabled"], [[true, "On"], [false, "Off"]], "Stall watch"],
  [["stallWatch", "silentMinutes"], [[25, "25 min"]], "Stall watch after"],
  [["gates", "planApproval"], [[true, "On"], [false, "Off"]]],
  [["gates", "reworkLimit"], [[2, "2 rounds"]]],
  [["gates", "escalateAfterHours"], [[4, "4 h"], [24, "1 day"], [48, "2 days"], [5, "5 h"]]],
  [["decisions", "route", "fallback"], [[undefined, "Sent to you"], ["hold", "Hold the item for you"]]],
  [["decisions", "dupe", "fallback"], [[undefined, "Sent to you"], ["hold", "Hold the item for you"]]],
  [["decisions", "plancheck", "fallback"], [[undefined, "Sent to you"]]],
  [["decisions", "exit", "fallback"], [[undefined, "Team lead decides"]]],
  [["decisions", "cmdcheck", "fallback"], [[undefined, "Sent to you"]]],
  [["decisions", "uicheck", "fallback"], [[undefined, "Sent to you"]]],
  [["decisions", "docscheck", "fallback"], [[undefined, "Sent to you"]]],
  [["decisions", "rolestart", "fallback"], [[undefined, "Team lead decides"]]],
];

it.each(reviewValues)("formats review values for %j", (path, values, label) => {
  const entry = settingsPathEntry(path);
  expect(entry?.section).toBe(path[0] === "quietHours" || path[0] === "stallWatch" ? "automations" : path[0]);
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
    [["commands"], [], "unknown_path"],
    [["commands", "0", "line"], "exit 0", "unknown_path"],
    [["uitest", "evidence", "jevReads"], true, "unknown_path"],
    [["uitest", "oneAtATime"], false, "unknown_path"],
    [["uitest", "app", "address"], "ftp://example.com", "not_allowed"],
    [["uitest", "app", "waitSeconds"], 9, "out_of_range"],
    [["uitest", "app", "waitSeconds"], 301, "out_of_range"],
    [["uitest", "app", "start"], "missing", "not_allowed"],
    [["uitest", "testers"], [{ id: "x", kind: "skill", on: true }, { id: "X", kind: "mcp", on: false }], "duplicate"],
    [["uitest", "testers"], [{ id: "orca-browser", kind: "skill", on: true }], "duplicate"],
    [["uitest", "testers"], [{ id: "unknown", kind: "orca", on: true }], "not_allowed"],
    [["uitest", "evidence", "screenshots"], "always", "not_allowed"],
    [["jev", "enabled"], "on", "bad_format"],
    [["jev", "model"], "typesafe", "not_allowed"],
    [["decisions", "route", "mode"], "auto", "not_allowed"],
    [["decisions", "route", "threshold"], -0.01, "out_of_range"],
    [["decisions", "dupe", "threshold"], 1.01, "out_of_range"],
    [["decisions", "plan", "mode"], "decide", "not_allowed"],
    [["decisions", "review", "mode"], "decide", "not_allowed"],
    [["decisions", "plan", "fallback"], "hold", "unknown_path"],
    [["decisions", "review", "fallback"], "hold", "unknown_path"],
    [["decisions", "order", "mode"], "off", "unknown_path"],
    [["decisions", "inject", "threshold"], 0.8, "unknown_path"],
    [["decisions", "other", "mode"], "advise", "unknown_path"],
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

  it("rejects unknown tester kinds at the entry without exposing schema text", () => {
    expect(validateSettingsPatch(defaultFactorySettings(), ["uitest", "testers"], [{ id: "x", kind: "other", on: true }]))
      .toEqual({ ok: false, issues: [{ path: ["uitest", "testers", "0", "kind"], code: "not_allowed" }] });
  });

  it("accepts a measured recording change but refuses even removal when capture is unavailable", () => {
    const path = ["uitest", "evidence", "recording"];
    expect(validateSettingsPatch(defaultFactorySettings(), path, true)).toMatchObject({ ok: true, settings: { uitest: { evidence: { recording: true } } } });
    capture.available = false;
    try {
      for (const value of [true, false, REMOVE]) {
        expect(validateSettingsPatch(defaultFactorySettings(), path, value)).toEqual({ ok: false, issues: [{ path, code: "not_allowed" }] });
      }
    } finally {
      capture.available = true;
    }
  });

  it("allows proposing a model or rules, but clears only while disabled", () => {
    const current = defaultFactorySettings();
    const path = ["jev", "model"];
    const row = settingsPathEntry(path);
    expect(row?.section).toBe("decisions");
    expect(row?.valueText("rules", path)).toBe("Code rules only");
    expect(validateSettingsPatch(current, path, "jev-latest")).toMatchObject({ ok: true, settings: { jev: { model: "jev-latest" } } });
    expect(validateSettingsPatch({ ...current, jev: { enabled: false, model: "rules" } }, path, REMOVE))
      .toMatchObject({ ok: true, settings: { jev: { enabled: false } } });
    expect(validateSettingsPatch({ ...current, jev: { enabled: true, model: "rules" } }, path, REMOVE)).toMatchObject({ ok: false });
  });

  it("disables without losing the model and accepts an explicit clear in either order", () => {
    const current = { ...defaultFactorySettings(), jev: { enabled: true, model: "jev-latest" } };
    const disable = { path: ["jev", "enabled"], value: false };
    const clear = { path: ["jev", "model"], remove: true } as const;
    expect(validateSettingsPatches(current, [disable])).toEqual({ ok: true, settings: { ...current, jev: { enabled: false, model: "jev-latest" } } });
    for (const patches of [[disable, clear], [clear, disable]]) {
      expect(validateSettingsPatches(current, patches)).toEqual({ ok: true, settings: { ...current, jev: { enabled: false } } });
    }
    const rules = validateSettingsPatch(current, clear.path, "rules");
    if (!rules.ok) throw new Error("Rules should be selectable");
    expect(rules.settings.jev).toEqual({ enabled: true, model: "rules" });
    expect(resolvePoint("route", rules.settings).mode).toBe("off");
    expect(validateSettingsPatch(defaultFactorySettings(), disable.path, true).ok).toBe(false);
    expect(validateSettingsPatch({ ...current, jev: { model: "rules" } }, disable.path, true).ok).toBe(false);
  });

  it.each(JEV_POINTS)("edits %s without filling in missing point overrides", id => {
    const current = defaultFactorySettings();
    for (const [field, value] of [["mode", "advise"], ["threshold", 0], ["threshold", 1]] as const) {
      expect(validateSettingsPatch(current, ["decisions", id, field], value))
        .toEqual({ ok: true, settings: { ...current, decisions: { [id]: { [field]: value } } } });
    }
    const choices = fallbackChoices(id);
    if (id === "plan" || id === "review") expect(choices).toBeNull();
    if (id === "dupe") expect(choices).toEqual(["send-to-owner", "hold"]);
    if (id === "stuck") expect(choices).toEqual(["escalate", "hold"]);
    for (const fallback of choices ?? []) {
      expect(validateSettingsPatch(current, ["decisions", id, "fallback"], fallback))
        .toEqual({ ok: true, settings: { ...current, decisions: { [id]: { fallback } } } });
    }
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
    [["archive", "evidence"], "30", 30], [["archive", "evidence"], "90", "60"], [["archive", "evidence"], "keep", "forever"],
    [["gates", "planApproval"], false, "false"], [["gates", "reworkLimit"], 5, 6],
    [["gates", "escalateAfterHours"], 24, 169],
    [["quietHours", "enabled"], true, "true"],
    [["quietHours", "from"], "23:00", "24:00"],
    [["quietHours", "to"], "06:00", "6:00"],
    [["stallWatch", "enabled"], false, "false"],
    [["stallWatch", "silentMinutes"], 25, 4], [["stallWatch", "silentMinutes"], 240, 241],
    [["skills", "stageCheck"], "warn", "ignore"],
    ...["route", "plancheck", "exit", "cmdcheck", "uicheck", "docscheck", "rolestart"].map(id => [["decisions", id, "fallback"], "hold", "invalid"] as [string[], unknown, unknown]),
  ])("validates editable path %s", (path, good, bad) => {
    expect(validateSettingsPatch(defaultFactorySettings(), path, good).ok).toBe(true);
    expect(validateSettingsPatch(defaultFactorySettings(), path, bad).ok).toBe(false);
  });

  it("rejects an empty quiet window beside the end field, and validates both new times together", () => {
    const current = defaultFactorySettings();
    const path = ["quietHours", "to"];
    const result = validateSettingsPatch(current, path, current.quietHours.from);
    expect(result).toEqual({ ok: false, issues: [{ path, code: "not_allowed" }] });
    if (!result.ok) expect(settingsMessage(result.issues[0]!)).toEqual({ key: "board.settings.automations.quietDifferentTimes" });
    expect(validateSettingsPatches(current, [
      { path: ["quietHours", "enabled"], value: true },
      { path: ["quietHours", "from"], value: current.quietHours.to },
      { path, value: current.quietHours.from },
    ])).toMatchObject({ ok: true, settings: { quietHours: { enabled: true, from: "07:00", to: "22:00" } } });
    expect(validateSettingsPatch(current, ["stallWatch", "maxNudges"], 3)).toEqual({
      ok: false, issues: [{ path: ["stallWatch", "maxNudges"], code: "unknown_path" }],
    });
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

describe("Agents settings contract", () => {
  const agent = "claude";
  const model = "claude:haiku-5.5";
  const slashModel = "openrouter:Provider/Model.v1";

  it("labels paths, defaults and values without changing model keys", () => {
    expect(SETTINGS_TITLES.agents).toBe("Agents");
    const cases: [string[], string, [unknown, string][]][] = [
      [["agents", agent, "on"], "Claude On", [[undefined, "On"], [true, "On"], [false, "Off"]]],
      [["agents", agent, "models"], "Claude models", [[undefined, "Any model"], [[], "Any model"], [["haiku-5.5", "provider/model.v1"], "haiku-5.5, provider/model.v1"]]],
      [["agents", agent, "defaultEffort"], "Claude default effort", [[undefined, "default"], [null, "default"], ["high", "high"]]],
      [["agents", agent, "atOnce"], "claude at once", [[undefined, "No cap"], [null, "No cap"], [0, "0"], [6, "6"]]],
      [["agents", agent, "limitPhrases"], "Claude limit phrases", [[undefined, "None"], [[], "None"], [["usage limit", "out of credits"], "usage limit, out of credits"]]],
      [["fallbacks", model], "Haiku 5.5 fallbacks", [[undefined, "None"], [[], "None"], [[slashModel, "claude:sonnet-5.5"], "openrouter · Provider/Model.v1, Sonnet 5.5"]]],
      [["fallbacks", slashModel], "openrouter · Provider/Model.v1 fallbacks", [[[model], "Haiku 5.5"]]],
      [["fallbacks", "codex:gpt-5.5-codex"], "Codex · gpt-5.5-codex fallbacks", [[["Unknown:Model/Case.v1"], "Unknown · Model/Case.v1"]]],
      [["decisions", "stuck", "fallback"], "Stuck or out of credits", [[undefined, "Escalate to you"], ["escalate", "Escalate to you"], ["hold", "Hold the item for you"], ["send-to-owner", "Sent to you"]]],
    ];
    for (const [path, label, values] of cases) {
      const entry = settingsPathEntry(path);
      expect(entry?.section).toBe(path[0] === "decisions" ? "decisions" : "agents");
      expect(entry?.label(path)).toBe(label);
      for (const [value, expected] of values) expect(entry?.valueText(value, path)).toBe(expected);
    }
    const path = ["onLimit", "policy"];
    const policy = settingsPathEntry(path);
    expect(policy?.section).toBe("agents");
    for (const [value, label] of [["switch", "Switch now"], ["wait-or-switch", "Wait if reset is soon, else switch"], ["ask", "Ask me"]]) {
      expect(policy?.valueText(value, path)).toBe(label);
    }
    expect(settingsPathEntry(["onLimit", "waitMaxMinutes"])).toBeUndefined();
  });

  it.each([
    [["agents", agent, "limitPhrases"], ["short"], ["agents", agent, "limitPhrases", "0"], "too_short"],
    [["agents", agent, "limitPhrases"], ["x".repeat(121)], ["agents", agent, "limitPhrases", "0"], "too_long"],
    [["agents", agent, "limitPhrases"], Array.from({ length: 21 }, (_, i) => `phrase ${i}`), ["agents", agent, "limitPhrases"], "too_long"],
    [["agents", agent, "limitPhrases"], ["Usage limit", "usage limit"], ["agents", agent, "limitPhrases", "1"], "not_allowed"],
    [["fallbacks", model], ["claude:one", "claude:two", "claude:three"], ["fallbacks", model], "too_long"],
    [["fallbacks", model], [model], ["fallbacks", model, "0"], "not_allowed"],
    [["fallbacks", model], ["claude:one", "claude:one"], ["fallbacks", model, "1"], "not_allowed"],
    [["onLimit", "policy"], "unknown", ["onLimit", "policy"], "not_allowed"],
    [["decisions", "stuck", "fallback"], "unknown", ["decisions", "stuck", "fallback"], "not_allowed"],
    [["decisions", "stuck", "fallback"], "send-to-owner", ["decisions", "stuck", "fallback"], "not_allowed"],
  ])("returns stable issues for %j", (path, value, issuePath, code) => {
    expect(validateSettingsPatch(defaultFactorySettings(), path as string[], value)).toEqual({
      ok: false, issues: [{ path: issuePath, code }],
    });
  });

  it("accepts both stuck choices and leaves a legacy saved choice renderable", () => {
    const current = defaultFactorySettings();
    current.decisions.stuck = { fallback: "send-to-owner" };
    for (const value of ["escalate", "hold"]) {
      expect(validateSettingsPatch(current, ["decisions", "stuck", "fallback"], value).ok).toBe(true);
    }
    expect(validateSettingsPatch(current, ["agents", agent, "models"], []).ok).toBe(true);
  });

  it.each([0, 6, null])("accepts %s as an agent's At once cap", (atOnce) => {
    expect(validateSettingsPatch(defaultFactorySettings(), ["agents", agent, "atOnce"], atOnce)).toMatchObject({
      ok: true, settings: { agents: { [agent]: { atOnce } } },
    });
  });
  it("refuses an agent's At once cap above six", () => {
    const path = ["agents", agent, "atOnce"];
    expect(validateSettingsPatch(defaultFactorySettings(), path, 7)).toEqual({ ok: false, issues: [{ path, code: "out_of_range" }] });
  });

  it("reviews and saves every path and a removal through the real registry", async () => {
    const root = await mkdtemp(join(tmpdir(), "board-settings-"));
    const handlers = new Map<string, Parameters<OrcaWorker["panels"]["handle"]>[1]>();
    const post = vi.fn<OrcaWorker["panels"]["post"]>();
    const board = { panel: { id: "board", surface: "editor", contributionId: "factory-board" } };
    const sidebar = { panel: { id: "sidebar", surface: "panel", contributionId: "dashboard" } };
    type Context = Parameters<Parameters<OrcaWorker["panels"]["handle"]>[1]>[1];
    let stop: (() => void) | undefined;
    try {
      const initial = await readFactorySettings(root);
      if (!initial.ok) throw new Error(initial.error.message);
      const seeded = await updateFactorySettings(root, current => ({
        ...current, fallbacks: { [slashModel]: [model], "claude:sonnet-5.5": [slashModel] },
      }), { expectedRevision: initial.revision });
      if (!seeded.ok) throw new Error(seeded.error.message);
      const before = await readFactorySettings(root);
      if (!before.ok) throw new Error(before.error.message);
      const patches = [
        { path: ["agents", agent, "on"], value: false },
        { path: ["agents", agent, "models"], value: ["haiku-5.5", "provider/model.v1"] },
        { path: ["agents", agent, "defaultEffort"], value: "high" },
        { path: ["agents", agent, "limitPhrases"], value: ["usage limit", "out of credits"] },
        { path: ["fallbacks", model], value: [slashModel, "claude:sonnet-5.5"] },
        { path: ["fallbacks", slashModel], remove: true as const },
        { path: ["fallbacks", "claude:sonnet-5.5"], remove: true as const },
        { path: ["onLimit", "policy"], value: "ask" },
        { path: ["decisions", "stuck", "fallback"], value: "hold" },
        { path: ["agents", agent, "atOnce"], value: 6 },
      ];
      let draft: unknown = before.settings;
      for (const patch of patches) draft = applyPatch(draft, patch.path, "remove" in patch ? REMOVE : patch.value);
      expect(draft).toMatchObject({
        agents: { claude: { on: false, models: ["haiku-5.5", "provider/model.v1"], defaultEffort: "high", limitPhrases: ["usage limit", "out of credits"], atOnce: 6 } },
        fallbacks: { [model]: [slashModel, "claude:sonnet-5.5"] }, onLimit: { policy: "ask" }, decisions: { stuck: { fallback: "hold" } },
      });
      if (!draft || typeof draft !== "object" || !("fallbacks" in draft) || !draft.fallbacks || typeof draft.fallbacks !== "object") throw new Error("Missing draft fallbacks");
      expect(Object.hasOwn(draft.fallbacks, slashModel)).toBe(false);
      expect(Object.hasOwn(draft.fallbacks, "claude:sonnet-5.5")).toBe(false);
      const command = { projectId: "p", revision: before.revision, patches };
      const review = registerSettingsReview(
        { handle(name, handler) { handlers.set(name, handler); return { dispose() { handlers.delete(name); } }; }, post },
        panel => panel === board.panel,
        async proposal => ({ command: proposal, projectId: "p", projectName: "project", root, file: "factory.json",
          changes: settingsReviewChanges(before.settings, proposal, PATCHABLE_PATHS, FactorySettingsSchema) }),
        async () => true,
        async (snapshot, recheck) => updateFactorySettings(root, current => {
          const result = validateSettingsPatches(current, snapshot.command.patches);
          if (!result.ok) throw new Error("invalid settings");
          return result.settings;
        }, { expectedRevision: snapshot.command.revision, recheck }),
      );
      stop = review.stop;
      const call = (name: string, input: unknown, context: typeof board) => handlers.get(name)!(input, context as unknown as Context);
      const file = join(root, ".conductor", "factory.json");
      const original = await readFile(file, "utf8");
      await expect(call("api.settingsReview", { ...command, patches: [{ path: ["agents", agent, "atOnce"], value: 7 }] }, board))
        .rejects.toThrow("The settings changes are invalid.");
      expect(await readFile(file, "utf8")).toBe(original);
      const proposed = Promise.resolve(call("api.settingsReview", command, board));
      void proposed.catch(() => {});
      await vi.waitFor(() => expect(post).toHaveBeenCalledWith("settings-review-changed", null));
      expect(await readFactorySettings(root)).toMatchObject({ ok: true, settings: before.settings, revision: before.revision });
      expect(await call("api.settingsReview", {}, sidebar)).toBe(true);
      const card = post.mock.calls.findLast(([name]) => name === "settings-review")![1] as SettingsReview;
      expect(card.changes).toHaveLength(patches.length);
      expect(card.changes.slice(0, 6)).toEqual([
        { section: "Agents", label: "Claude On", oldValue: "On", newValue: "Off" },
        { section: "Agents", label: "Claude models", oldValue: "Any model", newValue: "haiku-5.5, provider/model.v1" },
        { section: "Agents", label: "Claude default effort", oldValue: "default", newValue: "high" },
        { section: "Agents", label: "Claude limit phrases", oldValue: "None", newValue: "usage limit, out of credits" },
        { section: "Agents", label: "Haiku 5.5 fallbacks", oldValue: "None", newValue: "openrouter · Provider/Model.v1, Sonnet 5.5" },
        { section: "Agents", label: "openrouter · Provider/Model.v1 fallbacks", oldValue: "Haiku 5.5", newValue: "None" },
      ]);
      expect(card.changes[6]).toEqual({ section: "Agents", label: "Sonnet 5.5 fallbacks", oldValue: "openrouter · Provider/Model.v1", newValue: "None" });
      expect(card.changes[7]).toMatchObject({ section: "Agents", newValue: "Ask me" });
      expect(card.changes[8]).toEqual({ section: "Decisions", label: "Stuck or out of credits", oldValue: "Escalate to you", newValue: "Hold the item for you" });
      expect(card.changes[9]).toEqual({ section: "Agents", label: "claude at once", oldValue: "No cap", newValue: "6" });
      await call("api.answerSettingsReview", { projectId: "p", token: card.token, approve: true }, sidebar);
      await expect(proposed).resolves.toMatchObject({ ok: true });
      const saved = await readFactorySettings(root);
      expect(saved).toMatchObject({ ok: true, settings: draft });
      if (!saved.ok) throw new Error(saved.error.message);
      expect(saved.settings.fallbacks[model]).toEqual([slashModel, "claude:sonnet-5.5"]);
      expect(Object.hasOwn(saved.settings.fallbacks, slashModel)).toBe(false);
      expect(Object.hasOwn(saved.settings.fallbacks, "claude:sonnet-5.5")).toBe(false);
    } finally {
      stop?.();
      await rm(root, { recursive: true, force: true });
    }
  });
});

it.each(["approve", "decline", "cancel", "stale"])("saves an evidence policy only after a current sidebar approval: %s", async outcome => {
  const root = await mkdtemp(join(tmpdir(), "archive-review-"));
  const events = vi.fn<(event: string, value: unknown) => void>();
  const host = settingsReviewHost(root, events);
  try {
    const current = await host.settings();
    if (!current.ok) throw new Error(current.error.message);
    const proposal = { projectId: "web", revision: current.revision, patches: [{ path: ["archive", "evidence"], value: "30" }] };
    const pending = Promise.resolve(host.request("api.settingsReview", proposal, "board")).then(value => value, (error: Error) => error.message);
    await vi.waitFor(() => expect(events).toHaveBeenCalledWith("settings-review-changed", null, undefined));
    const file = join(root, ".conductor", "factory.json");
    await expect(readFile(file)).rejects.toMatchObject({ code: "ENOENT" });
    await host.request("api.settingsReview", {}, "sidebar");
    const card = events.mock.calls.findLast(([name]) => name === "settings-review")?.[1] as SettingsReview;
    expect(card.changes).toEqual([{ section: "Archive", label: "Delete screenshots and recordings after", oldValue: "Keep with the run", newValue: "30 days" }]);
    if (outcome === "cancel") await host.request("api.cancelSettingsReview", { projectId: "web" }, "board");
    else {
      if (outcome === "stale") await host.changeLabel("newer");
      await host.request("api.answerSettingsReview", { projectId: "web", token: card.token, approve: outcome !== "decline" }, "sidebar");
    }
    const result = await pending;
    if (outcome === "approve") expect(result).toMatchObject({ ok: true });
    else expect(result).not.toMatchObject({ ok: true });
    const after = await host.settings();
    if (!after.ok) throw new Error(after.error.message);
    expect(after.settings.archive.evidence).toBe(outcome === "approve" ? "30" : undefined);
    if (outcome === "stale") expect(after.settings.intake.github.label).toBe("newer");
  } finally {
    host.stop();
    await rm(root, { recursive: true, force: true });
  }
});

it("proposes notification and digest changes as one card and saves only after confirmation", async () => {
  const root = await mkdtemp(join(tmpdir(), "board-notify-settings-"));
  const events = vi.fn<(event: string, value: unknown) => void>();
  const host = settingsReviewHost(root, events);
  try {
    const current = await host.settings();
    if (!current.ok) throw new Error(current.error.message);
    const patches = [
      { path: ["notifications", "gateWaits"], value: false },
      { path: ["notifications", "escalations"], value: false },
      { path: ["notifications", "escalationIssueComment"], value: true },
      { path: ["notifications", "limits"], value: false },
      { path: ["notifications", "duringQuietHours"], value: "send" },
      { path: ["digest", "enabled"], value: false },
      { path: ["digest", "at"], value: "20:30" },
    ];
    const proposal = { projectId: "web", revision: current.revision, patches };
    for (const badTime of ["8:00", "24:00", "20:60"]) {
      const invalid = validateSettingsPatches(current.settings, [{ path: ["digest", "at"], value: badTime }]);
      expect(invalid).toEqual({ ok: false, issues: [{ path: ["digest", "at"], code: "bad_format" }] });
      if (!invalid.ok) expect(settingsMessage(invalid.issues[0]!)).toEqual({ key: "board.settings.automations.quietTimeFormat" });
      await expect(host.request("api.settingsReview", { ...proposal, patches: [{ path: ["digest", "at"], value: badTime }] }, "board"))
        .rejects.toThrow("The settings changes are invalid.");
    }

    const proposed = Promise.resolve(host.request("api.settingsReview", proposal, "board"));
    void proposed.catch(() => {});
    await vi.waitFor(() => expect(events).toHaveBeenCalledWith("settings-review-changed", null, undefined));
    const file = join(root, ".conductor", "factory.json");
    await expect(readFile(file, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await expect(host.request("api.settingsReview", {}, "sidebar")).resolves.toBe(true);
    const card = events.mock.calls.findLast(([name]) => name === "settings-review")?.[1] as SettingsReview;
    expect(card.changes).toEqual([
      { section: "Notifications", label: "A gate waits for me", oldValue: "On", newValue: "Off" },
      { section: "Notifications", label: "An item escalates", oldValue: "On", newValue: "Off" },
      { section: "Notifications", label: "Also comment on the GitHub issue", oldValue: "Off", newValue: "On" },
      { section: "Notifications", label: "An agent runs out of credits", oldValue: "On", newValue: "Off" },
      { section: "Notifications", label: "During quiet hours", oldValue: "Hold until the hours end", newValue: "Send at once" },
      { section: "Notifications", label: "Something ships", oldValue: "On", newValue: "Off" },
      { section: "Automations", label: "Daily digest at", oldValue: "18:00", newValue: "20:30" },
    ]);
    await host.request("api.answerSettingsReview", { projectId: "web", token: card.token, approve: true }, "sidebar");
    await expect(proposed).resolves.toMatchObject({ ok: true });
    expect(JSON.parse(await readFile(file, "utf8"))).toMatchObject({
      notifications: { gateWaits: false, escalations: false, escalationIssueComment: true, limits: false, duringQuietHours: "send" },
      digest: { enabled: false, at: "20:30" },
    });
  } finally {
    host.stop();
    await rm(root, { recursive: true, force: true });
  }
});

describe("Settings registration and messages", () => {
  it("accounts for each design section exactly once", () => {
    const registered = new Set(SETTINGS_SECTIONS.map(({ id }) => id));
    expect(registered.size).toBe(SETTINGS_SECTIONS.length);
    expect(SETTINGS_SECTIONS.find(({ id }) => id === "notifications")).toMatchObject({ title: "Notifications", group: "factory" });
    expect(isRegistered("notifications")).toBe(true);
    expect(isRegistered("commands")).toBe(true);
    expect(SETTINGS_SECTIONS.find(({ id }) => id === "commands")).toMatchObject({ title: "Commands", group: "agents-tools" });
    expect(isRegistered("uitest")).toBe(true);
    expect(SETTINGS_SECTIONS.find(({ id }) => id === "uitest")).toMatchObject({ title: "UI testing", group: "agents-tools" });
    expect(SETTINGS_SECTIONS.find(({ id }) => id === "skills")).toMatchObject({ title: "Skills", group: "agents-tools" });
    expect(SETTINGS_SECTIONS.find(({ id }) => id === "agents")).toMatchObject({ title: "Agents", group: "agents-tools" });
    expect([...registered, ...Object.keys(HIDDEN_SECTIONS)].sort()).toEqual([
      "agents", "archive", "automations", "capacity", "commands", "decisions", "gates", "intake",
      "notifications", "skills", "uitest",
    ]);
  });

  it.each([
    "required", "too_short", "too_long", "bad_format", "out_of_range", "not_allowed", "unknown_path", "duplicate",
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
