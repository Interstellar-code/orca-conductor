import type { UiTestView } from "../src/shared/board-views";
import type { Team } from "../src/shared/team";
import { defaultFactorySettings, resolveM6Settings, type FactorySettings } from "../src/shared/factory-settings";
import { allTesters, BUILTIN_TESTERS, COMPUTER_USE_NOTE, RECORDING_AVAILABLE } from "../src/shared/uitest";
import { commandDefinitions } from "./board-commands-fixtures";

const longSkill = "webapp-" + "integration-".repeat(6);

export function uiTeamFixture(scene: string, team: Team) {
  const on = !["role-ui-off", "role-ui-suggested", "wizard-ui-step-added"].includes(scene);
  const testers = ["role-ui-on-empty", "wizard-ui-no-tester", "page-ui-problem"].includes(scene) ? []
    : scene === "page-ui-warning" ? ["missing-browser"]
    : scene === "role-ui-long" ? [longSkill]
    : scene === "role-ui-added-caps" || scene === "role-ui-agent-change" ? ["webapp-testing", "playwright"]
    : ["orca-browser", "orca-computer"];
  const roles = [...team.roles];
  roles[0] = { ...roles[0]!, name: scene === "role-ui-off" ? "builder" : "tester", agent: "claude", model: "sonnet",
    folders: ["src/ui"], instructions: "Check the UI in the browser.", ...(on && { ui: { on, testers } }) };
  if (scene === "page-ui-none" || scene === "wizard-ui-none") {
    roles.push({ ...roles[0], name: "qa-missing", ui: { on: true, testers: [] } });
  }
  return { ...team, mode: scene === "page-ui-none" ? "none" : team.mode, roles };
}

export function uiSettings(scene: string, base = defaultFactorySettings()): FactorySettings {
  const commands = [...commandDefinitions(scene), { id: "dev", name: "Start web app", line: "npm run dev", scope: null, timeoutMinutes: 10 }];
  if (scene === "uitest-defaults") return { ...base, commands };
  return { ...base, commands, uitest: {
    app: { address: scene === "uitest-no-app" ? "" : "http://localhost:3000", start: scene === "uitest-start-missing" ? "gone" : scene === "uitest-no-app" ? "" : "dev" },
    testers: [{ id: scene === "uitest-long-text" || scene === "role-ui-long" ? longSkill : "webapp-testing", kind: "skill", on: true },
      { id: "playwright", kind: "mcp", on: scene !== "uitest-usage-incomplete" }, { id: "e2e", kind: "command", on: true }],
  } };
}

export function uiFixture(scene: string, base = uiSettings(scene)): UiTestView {
  const settings = resolveM6Settings(base).uitest;
  const commands = scene === "uitest-read-fails" ? null : base.commands.filter(c => !c.scope).map(({ id, name }) => ({ id, name, kind: "terminal" as const }));
  const testers = allTesters(settings).map(({ id, on, kind }) => {
    const browser = id === "orca-browser";
    const name = BUILTIN_TESTERS.find(t => t.id === id)?.name ?? commands?.find(c => c.id === id)?.name ?? id;
    const ref = kind === "orca" ? browser ? "Comes with Orca · orca-cli skill" : "Comes with Orca · computer-use skill"
      : kind === "command" ? "Settings › Commands" : kind === "skill" ? "Settings › Skills" : "orca mcp list";
    return { id, kind, name, offered: on, ref,
      agents: kind === "skill" ? scene === "uitest-mark-unlisted" ? [] : ["claude"] : ["claude", "codex", "gemini"],
      unavailableFor: kind === "skill" && scene !== "uitest-mark-unlisted" ? ["codex"] : [],
      best: id === "orca-computer" ? "Desktop apps, Chrome or Safari windows" : kind === "command" ? "Repeatable pass or fail" : "Web apps",
      what: browser ? "Opens the app in Orca’s browser to visit pages, click, fill forms and take screenshots." : id === "orca-computer" ? "Drives a real app window through its accessibility tree: clicks, typing, menus, dialogs and screenshots." : kind === "skill" ? "The agent follows this skill to test the app." : kind === "mcp" ? "The agent calls this server’s tools to test the app." : "Runs the project’s test command and checks its exit code.",
      ...(kind === "orca" && { note: browser ? "Nothing to install. The default for web apps." : COMPUTER_USE_NOTE }),
      usedBy: browser || scene === "uitest-in-use" && kind === "skill" ? ["qa-live › tester"] : [] };
  });
  return { settings, testers, commands, recordingAvailable: scene !== "uitest-no-recording" && RECORDING_AVAILABLE,
    ...(scene === "uitest-usage-incomplete" && { usageIncomplete: true }),
    skills: scene === "uitest-mark-unlisted" ? null : { names: ["webapp-testing", "playwright-skill", "agent-desktop"] },
    mcp: scene === "uitest-read-fails" ? null : { names: ["playwright", "browser-tools"] } };
}
