import { describe, expect, it } from "vitest";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import {
  applyPatch, HIDDEN_SECTIONS, REMOVE, settingsMessage, validateSettingsPatch,
  type SettingsIssue,
} from "../src/shared/board-settings";
import { SETTINGS_SECTIONS } from "../src/ui/board/settings/sections";

describe("Settings patches", () => {
  it("trims a label before checking its length and preserves unrelated settings", () => {
    const current = defaultFactorySettings();
    const label = "x".repeat(50);
    expect(validateSettingsPatch(current, "intake.github.label", ` ${label} `)).toEqual({
      ok: true,
      settings: { ...current, intake: { ...current.intake, github: { ...current.intake.github, label } } },
    });
    expect(current.intake.github.label).toBe("factory");
  });

  it.each([
    ["intake.github.label", "   ", "too_short"],
    ["intake.github.label", "x".repeat(51), "too_long"],
    ["intake.github.label", "bug,feature", "not_allowed"],
    ["intake.github.repository", "not a repo", "bad_format"],
    ["intake.github.enabled", "false", "bad_format"],
    ["intake.manual.enabled", 0, "bad_format"],
    ["intake.sweepMinutes", 10, "unknown_path"],
    ["routing.rules", [], "unknown_path"],
    ["gates.reworkLimit", 1, "unknown_path"],
    ["__proto__", {}, "unknown_path"],
    ["constructor", false, "unknown_path"],
  ])("rejects %s = %j with a stable issue", (path, value, code) => {
    expect(validateSettingsPatch(defaultFactorySettings(), path, value)).toEqual({
      ok: false, issues: [{ path, code }],
    });
  });

  it("stores an empty repository as null to use the project's origin", () => {
    const current = defaultFactorySettings();
    current.intake.github.repository = "example-org/project.name";
    expect(validateSettingsPatch(current, "intake.github.repository", "")).toMatchObject({
      ok: true, settings: { intake: { github: { repository: null } } },
    });
  });

  it("deletes only the chosen key and reapplies its default when validated", () => {
    const current = { version: 1 as const, intake: { github: { label: "triage", enabled: false } } };
    expect(applyPatch(current, "intake.github.label", REMOVE)).toEqual({
      version: 1, intake: { github: { enabled: false } },
    });
    expect(current.intake.github).toEqual({ label: "triage", enabled: false });
    expect(validateSettingsPatch(current, "intake.github.label", REMOVE)).toMatchObject({
      ok: true, settings: { intake: { github: { enabled: false, label: "factory" } } },
    });
  });

  it("patches a missing parent without filling in unrelated defaults", () => {
    const current = { version: 1 as const };
    expect(applyPatch(current, "intake.manual.enabled", false)).toEqual({
      version: 1, intake: { manual: { enabled: false } },
    });
    expect(applyPatch(current, "intake.manual.enabled", REMOVE)).toEqual({ version: 1 });
    expect(current).toEqual({ version: 1 });
  });
});

describe("Settings registration and messages", () => {
  it("accounts for each design section exactly once", () => {
    const registered = new Set(SETTINGS_SECTIONS.map(({ id }) => id));
    expect(registered.size).toBe(SETTINGS_SECTIONS.length);
    expect([...registered, ...Object.keys(HIDDEN_SECTIONS)].sort()).toEqual([
      "agents", "archive", "automations", "capacity", "commands", "decisions", "gates", "intake",
      "notifications", "skills", "uitest",
    ]);
  });

  it.each([
    "required", "too_short", "too_long", "bad_format", "out_of_range", "not_allowed", "unknown_path",
  ] as const)("provides a localization key for %s", (code: SettingsIssue["code"]) => {
    expect(settingsMessage({ path: "intake.github.label", code }).key).toBe(`board.settings.err.${code}`);
  });

  it("supplies field limits and a repository example without Zod text", () => {
    expect(settingsMessage({ path: "intake.github.label", code: "too_long" })).toEqual({
      key: "board.settings.err.too_long", params: { min: 1, max: 50 },
    });
    expect(settingsMessage({ path: "intake.github.repository", code: "bad_format" })).toEqual({
      key: "board.settings.err.bad_format", params: { example: "Interstellar-code/orca-conductor" },
    });
  });
});
