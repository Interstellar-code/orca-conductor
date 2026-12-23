// Which requests of the two demo screens may reach the sample data. Refusal is the default.
export const INSTALLED_ONLY = "This works in the installed plugin";

const always = () => true;
const empty = (input) => input === undefined || input === null || (typeof input === "object" && Object.keys(input).length === 0);
const action = (...names) => (input) => names.includes(input?.action);
const names = (...list) => Object.fromEntries(list.map((name) => [`api.${name}`, always]));

/**
 * The only requests answered by the sample data, per screen. A name is added after reading what it does,
 * never because its sample answer says `ok: true`. Where one name reads and writes, its input decides.
 * @type {Record<"sidebar" | "board", Record<string, (input: any) => boolean>>}
 */
export const ALLOWED = {
  sidebar: {
    // Reads
    ...names("state", "boardProjects", "boardRuns", "runs", "factorySummary", "factoryStatus", "workstreams", "events",
      "approvals", "pendingGrants", "boardTakenOver", "intakeStatus", "intakePending", "teamFiles", "stopReady",
      "boardInboxItems", "decisions", "evidenceCapabilities", "evidenceImage"),
    // Two reads that are not quite pure in the plugin; here the sample data alone answers them.
    // readJevSetupHint posts "jev-setup" and clears the hint; jevStatus creates empty Jev state files when missing.
    ...names("readJevSetupHint", "jevStatus"),
    // Without input these ask whether something waits for review; with input they would send it.
    "api.settingsReview": empty,
    "api.workstreamReview": empty,
    "api.inboxReview": empty,
    "api.bulkFactoryReview": empty,
    "api.pendingCommandRun": empty,
    // Decisions on sample cards
    ...names("approveCard", "sendBackCard", "undoLast"),
    // View choice
    ...names("panelScope"),
  },
  board: {
    // Reads
    ...names("state", "boardProjects", "boardRoute", "factorySummary", "factoryStatus", "factorySettings", "capacity", "limits",
      "bulkFactoryBusy", "boardOverview", "intakeStatus", "intakePending", "intakeIssues", "routeTargets", "boardGithubUrl",
      "approvals", "boardTakenOver", "flows", "workstreams", "teamFiles", "presets", "skills", "workstreamEditContext",
      "workstreamImpact", "boardTeams", "boardTeamRead", "capabilityCatalog", "installedAgents", "agentModels", "commands",
      "boardRuns", "boardRunDetail", "runCommandStatus", "canReviewStop", "boardActivity", "runs", "digest",
      "archiveRuns", "archiveDetail", "fallbackChains", "notifications", "digestRows", "intakeAutomations", "routing",
      "archiveRetention", "uitest", "boardInboxItems", "decisions", "runEvidence", "evidenceImage"),
    // As in the sidebar: in the plugin this may create empty Jev state files.
    ...names("jevStatus"),
    "api.boardInbox": action("checkAdd", "checkSend"),
    // View choices; the drawing is kept only in this page
    ...names("panelScope", "boardOverviewTip"),
    "api.workstreamDraft": action("read", "store", "discard"),
  },
};

/**
 * @param {"sidebar" | "board"} screen
 * @param {string} name
 * @param {unknown} [input]
 * @returns {"allow" | "open-board" | "show-sidebar" | "installed-only"}
 */
export function decide(screen, name, input) {
  if (screen === "sidebar" && name === "api.openBoard") return "open-board";
  if (screen === "board" && name === "api.openConductorPanel") return "show-sidebar";
  const rules = Object.hasOwn(ALLOWED, screen) ? ALLOWED[screen] : {};
  return Object.hasOwn(rules, name) && rules[name](input) ? "allow" : "installed-only";
}
