import { boardAgentModels, boardChainRows, boardLimitActivity, boardLimitTeams, boardLimitsView } from "./board-limits-fixtures";

export function fakeBoardLimits(scenario, changed) {
  let limits = boardLimitsView(scenario);
  window.__limitsRequests = [];
  window.__setBoardLimits = (view, notify = true) => {
    limits = view;
    if (notify) changed();
  };
  return {
    read: () => limits,
    models: (agent) => boardAgentModels(scenario, agent),
    overview: (view) => boardLimitTeams(scenario, view),
    activity: (input) => boardLimitActivity(scenario, input),
    chains: (view) => view.ok ? { ok: true, projectId: view.projectId, rows: boardChainRows(view.settings) } : view,
    teams: (view) => scenario === "agents-agent-off" ? {
      ...view, files: view.files.map((file, index) => index !== 0 || !file.team ? file : {
        ...file, team: { ...file.team, roles: file.team.roles.map((role) => ({ ...role, agent: "codex", model: "gpt-5.5" })) },
      }),
    } : view,
    record: (name, input) => {
      if ((scenario.startsWith("agents") || scenario === "decisions-stuck") && name === "api.settingsReview") window.__limitsRequests.push({ name, input });
    },
    refusal: () => {
      if (scenario !== "agents-save-fails") throw new Error("Open a sidebar review host to confirm Settings changes.");
      return { ok: false, error: { message: "You declined in the sidebar. Nothing was saved." } };
    },
  };
}
