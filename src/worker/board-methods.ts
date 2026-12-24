import type { Api } from "./api";

/**
 * The plain requests the Factory Board frame may make. The worker refuses every other one from that frame, so a new
 * `call(...)` in the Board belongs here too; tests/board-methods.test.ts compares this list with the built Board.
 * Names requested as a literal "api.<name>" have their own handlers and are not covered by that test.
 * Owner actions are not listed: they have their own registry and checks.
 */
export const boardMethods: ReadonlySet<string> = new Set<string>([
  "agentModels", "approvals", "archiveDetail", "archiveExport", "archiveFollowUp", "archiveReopen", "archiveRetention", "archiveRuns", "boardActivity", "boardComingUp", "boardGithubUrl", "boardInboxItems",  "boardOverview", "boardProjects", "boardRoute", "boardRunDetail", "boardRuns", "boardTakenOver",
  "evidenceCapabilities", "evidenceImage", "evidenceOpen", "evidenceReveal", "runEvidence",
  "boardTeamDelete", "boardTeamRead", "boardTeamSave", "boardTeams", "commands", "uitest",
  "capabilityCatalog", "capacity", "decisions", "digest", "digestRows", "factorySettings", "factoryStatus", "factorySummary", "fallbackChains", "flows", "focus", "installedAgents", "intakeAutomations", "intakeIssues",
  "intakePending", "intakeStatus", "jevModels", "jevStatus", "limits", "notifications", "openApprovalLink", "openBoardTeam", "openReport", "openRunWorktree", "openTeamFile",
  "deletePreset", "panelScope", "presets", "proposeRunCommand", "routeTargets", "routing", "runCommandMenu", "runCommandStatus", "runDetail", "runs", "savePreset", "settingsOpenFile", "skills", "skillsRescan", "start", "state", "teamFiles", "workstreamEditContext", "workstreamImpact", "workstreams",
] satisfies (keyof Api)[]);
