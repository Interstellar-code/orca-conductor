import { describe, expect, it } from "vitest";
import { FactorySettingsSchema, resolveM6Settings } from "../src/shared/factory-settings";
import { serializeTeam, TeamSchema } from "../src/shared/team";
import { isUiDriver, offeredTesters, RECORDING_AVAILABLE, suggestUi, TESTER_AVAILABLE, testerKind, testerSource, testerUses, uiAdded, uiProblems, uiRoles, UITEST_DEFAULTS, type UiTestSettings } from "../src/shared/uitest";

const settings: UiTestSettings = { ...UITEST_DEFAULTS, testers: [
  { kind: "orca", id: "orca-computer", on: false },
  { kind: "command", id: "suite", on: true },
  { kind: "skill", id: "webapp-testing", on: true },
  { kind: "mcp", id: "chrome", on: true },
  { kind: "mcp", id: "hidden", on: false },
] };
const team = TeamSchema.parse({ version: 1, name: "Build", lead: { agent: "omp" }, roles: [
  { name: "qa-live", agent: "omp", folders: ["src/ui"], ui: { on: true, testers: ["suite", "chrome", "webapp-testing"] } },
  { name: "review", agent: "omp", ui: { on: false, testers: ["chrome"] } },
] });
const [qa, review] = team.roles;

describe("project UI testing", () => {
  it("projects defaults without adding a key to an old document", () => {
    const parsed = FactorySettingsSchema.parse({ version: 1 });
    expect(parsed).not.toHaveProperty("uitest");
    expect(resolveM6Settings(parsed).uitest).toEqual(UITEST_DEFAULTS);
    expect(UITEST_DEFAULTS).toEqual({ app: { address: "", start: "", waitSeconds: 60 }, testers: [],
      evidence: { screenshots: "steps", recording: false, onApproval: true, jevReads: false } });
  });

  it.each([{ app: { address: "localhost" } }, { app: { waitSeconds: 9 } }, { app: { waitSeconds: 301 } },
    { evidence: { screenshots: "always" } }, { oneAtATime: false }, { evidence: { unexpected: true } }])("rejects %j", uitest => {
    expect(FactorySettingsSchema.safeParse({ version: 1, uitest }).success).toBe(false);
  });

  it("offers both built-ins implicitly, with only browser capture measured", () => {
    expect(offeredTesters(UITEST_DEFAULTS).map(t => t.id)).toEqual(["orca-browser", "orca-computer"]);
    expect(offeredTesters(settings).map(t => t.id)).toEqual(["orca-browser", "suite", "webapp-testing", "chrome"]);
    expect(testerKind("orca-computer", settings)).toBe("orca");
    expect(testerKind("suite", settings)).toBe("command");
    expect(testerKind("missing", settings)).toBeUndefined();
    expect(TESTER_AVAILABLE["orca-browser"].screenshot).toBe(true);
    expect(RECORDING_AVAILABLE).toBe(true);
    for (const kind of ["orca-computer", "skill", "mcp", "command"] as const) {
      expect(TESTER_AVAILABLE[kind]).toEqual({ screenshot: "unknown", recording: "unknown", permissions: "unknown", offered: true });
    }
  });

  it("recognizes driver names and MCP summaries, never skill contents", () => {
    for (const name of ["webapp-testing", "playwright-skill", "agent-desktop", "Browser-tools"]) expect(isUiDriver(name, "skill")).toBe(true);
    expect(isUiDriver("other", "skill", "click")).toBe(false);
    expect(isUiDriver("other", "mcp", "Click here")).toBe(true);
    expect(isUiDriver("Chrome", "mcp")).toBe(true);
    expect(isUiDriver("desktop", "mcp")).toBe(false);
  });

  it("suggests only when both the name and work point to UI testing", () => {
    expect(suggestUi(qa)).toBe(true);
    expect(suggestUi({ ...qa, folders: [] })).toBe(false);
    expect(suggestUi({ ...qa, name: "builder" })).toBe(false);
    expect(suggestUi({ ...qa, folders: [], instructions: "Drive a browser" })).toBe(true);
    expect(uiRoles(team)).toEqual([qa]);
    expect(testerUses([team], "chrome")).toEqual(["Build › qa-live"]);
  });

  it.each(["auto", "team", "delegation"] as const)("restores dormant picks and validation when None changes to %s", mode => {
    const dormant = TeamSchema.parse({ ...team, mode: "none", roles: [qa, { ...review, ui: { on: true, testers: [] } }] });
    expect(uiRoles(dormant)).toEqual([]);
    expect(uiProblems(dormant, UITEST_DEFAULTS)).toEqual({ errors: [], warnings: [] });
    const reopened = TeamSchema.parse(JSON.parse(serializeTeam(dormant)));
    expect(reopened.mode).toBe("none");
    expect(reopened.roles.map(role => role.ui)).toEqual([qa.ui, { on: true, testers: [] }]);
    expect(testerUses([reopened], "chrome")).toEqual(["Build › qa-live"]);
    reopened.mode = mode;
    expect(uiRoles(reopened)).toEqual(reopened.roles);
    expect(uiProblems(reopened, settings)).toEqual({ errors: ["review has UI testing on but no UI tester."], warnings: [] });
    expect(uiProblems(reopened, UITEST_DEFAULTS).warnings).toContain("qa-live: UI tester chrome is not offered in Settings › UI testing.");
  });

  it("selects the first offered non-command source in role order; only offered tools add names", () => {
    expect(testerSource(qa, settings)).toBe("chrome");
    expect(uiAdded(qa, settings)).toEqual({ skills: ["webapp-testing"], mcp: ["chrome"] });
    const builtIn = { ui: { on: true, testers: ["hidden", "missing", "orca-browser"] } };
    expect(testerSource(builtIn, settings)).toBe("Orca browser");
    for (const role of [builtIn, review, { ui: { on: true, testers: ["suite"] } }]) {
      expect(uiAdded(role, settings)).toEqual({ skills: [], mcp: [] });
    }
  });

  it("blocks empty picks, warns on stale picks, and does not invent warnings on read failure", () => {
    expect(uiProblems(team, settings)).toEqual({ errors: [], warnings: [] });
    const draft = { roles: [{ name: "qa", ui: { on: true, testers: [] } }, { name: "ui", ui: { on: true, testers: ["hidden", "gone"] } }] };
    const errors = ["qa has UI testing on but no UI tester."];
    expect(uiProblems(draft, settings)).toEqual({ errors, warnings: ["hidden", "gone"].map(id => `ui: UI tester ${id} is not offered in Settings › UI testing.`) });
    expect(uiProblems(draft, null)).toEqual({ errors, warnings: [] });
  });
});
