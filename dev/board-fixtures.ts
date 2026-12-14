import { defaultFactorySettings } from "../src/shared/factory-settings";
import type { BoardProjectView } from "../src/shared/board-views";
import type { FactorySettingsView, FactoryStatusResult, FactorySummary } from "../src/shared/views";

export const scenarios = [
  "running", "quiet", "paused", "all-projects", "all-paused", "summary-error", "automation-error",
  "status-unreadable", "settings-error", "settings-rejected", "refresh-held", "no-project", "bad-file", "missing-file", "loading", "long-text",
  "tabs-all", "approvals-only", "no-tabs", "leave-guard",
] as const;
export type BoardScenario = (typeof scenarios)[number];

const now = Date.parse("2026-12-08T17:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
const projectId = "web";

export function fixtureFor(scenario: BoardScenario) {
  const allProjects = scenario === "all-projects" || scenario === "all-paused";
  const quiet = scenario === "quiet";
  const long = scenario === "long-text";
  const projects: BoardProjectView[] = [
    { projectId, name: long ? "Factory migration and integration infrastructure engineering" : "web" },
    { projectId: "api", name: "api" },
    { projectId: "docs", name: "docs" },
  ];
  const linkProject = scenario === "no-project" ? "removed" : projectId;
  const link = scenario === "bad-file" ? "{broken" : JSON.stringify({ conductorBoard: "factory", projectId: linkProject });
  const summary: FactorySummary = {
    scope: { projectId: allProjects ? null : projectId, allProjects, reason: null },
    intake: quiet ? 0 : 4,
    automations: quiet ? [] : [
      { name: "Intake sweep", enabled: true, lastRunAt: ago(1), nextAt: null,
        state: long || scenario === "automation-error" ? "error" : "ran", reason: null,
        detail: long ? "The automation could not read the upstream source after refreshing its local configuration." : null },
      { name: "Stage hand-off", enabled: true, lastRunAt: ago(4), nextAt: null, state: "ran", reason: null, detail: null },
    ],
    inFlight: quiet ? 0 : 6, shippedThisWeek: quiet ? 0 : 1,
    escalations: quiet ? 0 : 1, waitingOnYou: quiet ? 0 : 3, at: ago(2),
  };
  const missing = { ok: false, error: { code: "no_project", path: "", message: "Project not found." } } as const;
  function status(id: string): FactoryStatusResult {
    if (!projects.some((project) => project.projectId === id)) return missing;
    if (scenario === "status-unreadable") return { ok: false, error: { code: "state_unreadable", path: "", message: "The factory state could not be read." } };
    const paused = scenario === "all-paused" || (id === projectId && (scenario === "paused" || scenario === "all-projects"));
    return { ok: true, projectId: id, paused, pausedSince: paused ? ago(120) : null, heldCount: 0,
      sweep: { state: paused ? "off" : "waiting", pausedReason: paused ? "paused" : null } };
  }
  function settings(id: string): FactorySettingsView {
    if (scenario === "settings-error") return { ok: false, error: { code: "no_project", path: "", message: "The settings could not be read." } };
    if (!projects.some((project) => project.projectId === id)) return missing;
    const settings = defaultFactorySettings();
    settings.intake.github.enabled = !quiet;
    settings.intake.manual.enabled = !quiet;
    const state = status(id);
    return { ok: true, projectId: id, root: `/fixtures/${id}`, path: `/fixtures/${id}/.conductor/factory.json`,
      source: "file", revision: "fixture", settings, paused: state.ok && state.paused,
      pausedSince: state.ok ? state.pausedSince : null, decisions: [] };
  }
  return { allProjects, projects, link, summary, status, settings };
}
