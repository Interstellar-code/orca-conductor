// Dev-only Orca frame bridge. Unsupported calls fail rather than pretending to mutate state.
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { PRESET_TEAMS } from "../src/shared/preset-teams";
import { splitOrder } from "../src/shared/board-runs";
import { archiveFixture } from "./board-archive-fixtures";
import { boardCapacityScenarios, capacityHandoffItem } from "./board-capacity-fixtures";
import { boardLimitsScenarios } from "./board-limits-fixtures";
import { fakeBoardLimits } from "./fake-board-limits";
import { fakeBoardJev } from "./fake-board-jev";
import { roleStartFixture } from "./board-jev-fixtures";
import { decisionsOf } from "../src/shared/archive-detail";
import { fakeEvidence } from "./fake-board-evidence";
import { notifyFixtureRoute } from "./board-notify-fixtures";
import { fakeBoardNotify } from "./fake-board-notify";
import { editItems } from "./board-workstream-edit-fixtures";
import { scenarios, fixtureFor, fixtureOverviewProject, OVERVIEW_FIXTURES, boardRunsFixture, directRunsFixture, boardRunDetail, boardTeamsFixture, brokenTeamFile, brokenTeamSource, emptyBoardTeams, activityPage, activityRunDetail, boardSkillsView, quietActivityPage } from "./board-fixtures";
import { capabilityCatalog } from "../src/worker/capability-catalog";
import { fixtureNow, fixtureTeamFiles, flowFixtures, longStageModel } from "./board-workstreams-fixtures";
import { fakeBoardCapacity, fakeCapacityWorkstreams } from "./fake-board-capacity";
import { fakeWorkstreamEdit } from "./fake-workstream-edit";
import { commandRoute, commandNow } from "./board-commands-fixtures";
import { commandMethods, fakeBoardCommands } from "./fake-board-commands";
import { fakeBoardUiTest } from "./fake-board-uitest";
import { uiFixture, uiTeamFixture } from "./board-uitest-fixtures";
import { manualCommandRow, runCommandFixtures, runCommandId, runCommandNow } from "./run-command-fixtures";

function projectWorkstreams({ projectId, name: projectName }, scenario) {
  const root = `/fixtures/${projectId}`;
  const filesByName = new Map(fixtureTeamFiles.map((file) => [file.title, file]));
  const teams = new Map(fixtureTeamFiles.map(({ file: teamKey }) => [teamKey, { projectId, teamKey, stages: [] }]));
  const flows = [];
  const workstreams = [];
  const handoffItem = capacityHandoffItem(scenario);
  for (const id of Object.keys(flowFixtures).sort()) {
    const { flow: baseFlow, stages, live } = flowFixtures[id];
    const flow = scenario.startsWith("ws-block-skill-") && id === "development" ? { ...baseFlow, blocks: baseFlow.blocks.map((block) => block.id === "build" && block.kind === "team" ? { ...block, skills: [scenario === "ws-block-skill-missing" ? "missing-stage-skill" : "impeccable"] } : block) } : baseFlow;
    const { inFlight, ...counts } = live.summary;
    const digest = `fixture-${id}`;
    flows.push({ id, flow, counts, digest, path: `${root}/.conductor/workstreams/${id}.flow.json`,
      stageNumbers: stages, problems: live.problems, modifiedAt: new Date(fixtureNow).toISOString() });
    const liveByBlock = new Map(live.blocks.map((block) => [block.id, block.live]));
    const handoffBlock = handoffItem === undefined ? undefined : live.running.find((row) => row.itemId === handoffItem)?.blockId;
    if (handoffBlock) liveByBlock.set(handoffBlock, { items: 1, state: "waiting" });
    const blocks = flow.blocks.map((block) => {
      const file = block.kind === "team" ? filesByName.get(block.team) : undefined;
      const team = file?.file ?? null;
      if (team) teams.get(team).stages.push({ projectId, workstreamId: id, workstream: flow.name, blockId: block.id, stageTitle: block.title });
      return { id: block.id, kind: block.kind, title: block.title, stage: stages[block.id] ?? null, team,
        lead: file ? { agent: file.team.lead.agent, model: file.team.lead.model ?? null } : null,
        roles: file?.team.roles.length ?? null, skills: block.kind === "team" ? block.skills : [],
        exit: block.kind === "team" ? block.exit : null, reworkMax: block.kind === "team" ? block.reworkMax ?? null : null,
        live: liveByBlock.get(block.id) ?? { items: 0, state: "idle" }, ...(block.kind === "command" && { last: null }) };
    });
    const running = live.running.map((row) => ({
      ...row, projectId, team: row.team ? filesByName.get(row.team)?.file ?? null : null,
      ...(row.itemId === handoffItem && { state: "waiting", awaiting: "held" }),
      go: row.go ? { ...row.go, projectId } : null,
    }));
    if (id === "development" && scenario === "edit-remove-block") {
      for (const { itemId, label, title, blockId, blockTitle, status } of editItems) {
        running.push({ projectId, itemId, label, title, blockId, stageTitle: blockTitle, team: null, state: status,
          awaiting: null, since: new Date(fixtureNow).toISOString(), round: null, rounds: null, go: null });
      }
      const qa = blocks.find(block => block.id === "qa");
      qa.live = { items: editItems.length, state: "needs" };
    }
    workstreams.push({ projectId, projectName, id, name: flow.name, color: flow.color, digest,
      summary: { ...counts, inFlight: running.length }, blocks, problems: live.problems, running });
  }
  return { flows, live: { workstreams, teams: [...teams.values()] } };
}

(() => {
  const params = new URLSearchParams(location.search);
  document.documentElement.className = params.get("theme") === "light" ? "light" : "dark";
  if (document.documentElement.className === "light") {
    const theme = { background: "#ffffff", foreground: "#0a0a0a", card: "#ffffff", primary: "#171717",
      "primary-foreground": "#fafafa", secondary: "#f5f5f5", "secondary-foreground": "#171717",
      muted: "#f5f5f5", "muted-foreground": "#737373", border: "#e5e5e5" };
    for (const [name, value] of Object.entries(theme)) document.documentElement.style.setProperty(`--orca-${name}`, value);
  }
  const requested = params.get("scenario");
  const evidence = fakeEvidence(params.get("archive") ?? requested ?? "");
  const runCommandScene = Object.hasOwn(runCommandFixtures, requested) ? runCommandFixtures[requested] : null;
  const start = roleStartFixture(requested ?? "");
  const commandScene = requested?.startsWith("command-") && requested.includes("-jev")
    ? requested.endsWith("-off") ? "commands-jev-off" : requested === "command-judge-jev-file" ? "commands-result-file" : "commands-jev-on"
    : start ? "picker-links-role-start" : requested ?? "";
  const commandsRoute = commandRoute(commandScene);
  const uiScene = requested?.startsWith("uitest");
  if (commandsRoute || runCommandScene || uiScene) Date.now = () => Date.parse(runCommandScene ? runCommandNow : commandNow);
  const openedAt = Date.now();
  const commandRequests = window.__commandRequests = [];
  const directOverview = requested?.startsWith("direct-") && Object.hasOwn(OVERVIEW_FIXTURES, requested);
  const overview = directOverview || (params.get("tab") === "overview" && params.get("feature") === "overview");
  const overviewScenario = overview && Object.hasOwn(OVERVIEW_FIXTURES, requested) ? requested : "board";
  const scenario = (!overview || ["quiet-hours", "stall-off", "paused-wins"].includes(requested) || boardCapacityScenarios.includes(requested) || boardLimitsScenarios.includes(requested)) && scenarios.includes(requested) ? requested : "running";
  const directRows = directOverview
    ? splitOrder([...directRunsFixture.filter(({ id }) => OVERVIEW_FIXTURES[overviewScenario].directRuns.some((run) => run.id === id)), ...boardRunsFixture])
    : null;
  const fixture = fixtureFor(scenario);
  const capacity = fakeBoardCapacity(scenario, fixture, params);
  if (params.get("manyProjects") === "yes") {
    for (let i = 0; i < 12; i++) fixture.projects.push({ projectId: `extra-${i}`, name: `extra-${i}` });
  }
  const boardSample = requested === "board" || requested === "direct-demo";
  const activityScene = requested === "ui-check-rows" || boardSample || notifyFixtureRoute(scenario, false)?.tab === "activity"
    || (params.get("tab") === "activity" && (scenario.startsWith("activity-") || scenario.startsWith("stage-skill-") || scenario.startsWith("moved-row")));
  let failActivity = scenario === "activity-error" || scenario === "activity-older-error";
  const workstreamProject = fixture.projects[0];
  const capacityWorkstreams = fakeCapacityWorkstreams(scenario, params, workstreamProject);
  const badWorkstreamSettings = scenario === "waiting-settings" || requested === "ws-jev-settings-error"
    ? fixtureFor("settings-error").settings(workstreamProject.projectId) : null;
  const jev = fakeBoardJev(requested ?? "", workstreamProject.projectId, () => emit("changed", { runs: [] }));
  const settingsFor = (id) => badWorkstreamSettings && id === workstreamProject.projectId ? badWorkstreamSettings : jev.configure(evidence.configure(fixture.settings(id)));
  const notify = fakeBoardNotify(scenario, settingsFor);
  let workstreamData;
  let failTeamPresets = params.has("failTeamPresets");
  const workstreams = () => workstreamData ??= projectWorkstreams(workstreamProject, requested);
  const editCase = requested?.startsWith("edit-") ? requested
    : commandsRoute || jev.route?.tab === "workstreams" || requested?.startsWith("ws-block-skill-") || scenario.startsWith("block-gate-notify") ? "edit-clean" : null;
  const teamFiles = params.has("longStageModel") ? fixtureTeamFiles.map(entry => entry.title === "plan-build"
    ? { ...entry, team: { ...entry.team, lead: { ...entry.team.lead, model: longStageModel } } } : entry) : fixtureTeamFiles;
  const withTeamExit = flow => requested === "picker-links-team-stage"
    ? { ...flow, blocks: flow.blocks.map(block => block.id === "build" ? { ...block, exit: { by: "command", command: "unit" } } : block) }
    : flow;
  const edit = editCase ? fakeWorkstreamEdit(editCase, workstreamProject, workstreams().flows, teamFiles) : null;
  const withSkillBlock = (flow) => scenario.startsWith("ws-block-skill-") ? { ...flow, blocks: flow.blocks.map((block) => block.id === "build" && block.kind === "team" ? { ...block, skills: [scenario === "ws-block-skill-missing" ? "missing-stage-skill" : "impeccable"] } : block) } : flow;
  const listeners = new Map();
  const requests = [];
  const draftFrame = crypto.randomUUID();
  const overviewRequests = [];
  let overviewCalls = 0;
  let directRefreshCount = 1;
  let summaryCalls = 0;
  let starting = scenario === "runs-starting" || scenario === "runs-chat";
  let detailFailure = false;
  let probeCalls = 0;
  let retentionCalls = 0;
  let inboxLocked = params.get("feature") === "inbox" && requested === "refresh-held";
  const inboxRepository = "example/software";
  const inboxIssue = (number, title, labels, state) => ({
    number, title, labels, state, author: "robin", createdAt: new Date(openedAt - 86_400_000).toISOString(),
    url: `https://github.com/${inboxRepository}/issues/${number}`, labeledAt: null, item: null,
  });
  const inboxStateKey = `board-inbox:${location.href}`;
  const saved = params.get("feature") === "inbox" ? JSON.parse(sessionStorage.getItem(inboxStateKey)) : null;
  const inboxRows = saved?.rows ?? [
    inboxIssue(48, "Keep report filters after a refresh", ["bug"], "not-in-factory"),
    inboxIssue(45, "Pin an agent per role", ["enhancement"], "not-in-factory"),
    inboxIssue(44, "Handle spaces in the Windows launcher", ["factory", "bug"], "next-sweep"),
  ];
  if (!saved && requested === "inbox-duplicate") {
    inboxRows[2].title = "Keep report filters after refresh";
    inboxRows[0].duplicate = { number: 44, title: inboxRows[2].title, score: 88 };
  }
  const manual = saved?.manual ?? [{ source: "manual", requestId: "I00000004", title: "Export the run report as Markdown", kind: "feature",
    issue: null, goesTo: null, createdAt: new Date(openedAt - 60_000).toISOString(), projectId: "web", projectName: "web" }];
  let batch = saved?.batch ?? null;
  let added = saved?.added ?? (requested === "inbox-resume" ? {
    state: "incomplete", requestId: "I00000008", code: "network", message: "GitHub was unavailable.",
    fields: { title: "Improve filtering", details: "Keep my filters", kind: "feature", openIssue: true, goesTo: null },
    target: { repository: inboxRepository, label: "factory" },
  } : null);
  if (!saved && requested === "inbox-recovery") {
    added = { state: "not-seen", attemptId: crypto.randomUUID(), target: null,
      fields: { title: "Recover my draft", details: "Keep my filters", kind: "feature", openIssue: false, goesTo: null } };
    batch = { batchId: crypto.randomUUID(), target: { repository: inboxRepository, label: "factory" },
      confirmed: [], unresolved: [48], unsent: [], failed: [], error: "GitHub did not confirm the label." };
  }
  function saveInbox() {
    sessionStorage.setItem(inboxStateKey, JSON.stringify({ rows: inboxRows, manual, batch, added }));
  }
  function boardInbox(input) {
    if (input.projectId !== "web") throw new Error("Select the fixture project.");
    const at = new Date().toISOString();
    switch (input.action) {
      case "reviewDuplicate": {
        const index = inboxRows.findIndex((issue) => issue.number === input.number);
        if (inboxRows[index]?.duplicate?.number !== input.original) throw new Error("The pair changed.");
        if (input.decision === "close") inboxRows.splice(index, 1);
        else delete inboxRows[index].duplicate;
        saveInbox();
        return { ok: true };
      }
      case "discardAdd":
        if (added?.state !== "not-seen" || added.attemptId !== input.attemptId) throw new Error("Request changed.");
        added = null;
        saveInbox();
        return null;
      case "setAsideSend":
        if (!batch?.unresolved.length || input.batchId !== batch.batchId) throw new Error("Send changed.");
        batch = null;
        saveInbox();
        return null;
      case "checkSend": return batch;
      case "checkAdd": return added;
      case "resume":
      case "add": {
        const resume = input.action === "resume";
        if (resume && (added?.state !== "incomplete" || input.requestId !== added.requestId)) throw new Error("Request changed.");
        const { fields, target } = resume ? added : input;
        const id = resume ? added.requestId : `I${String(manual.length + 5).padStart(8, "0")}`;
        const issue = fields.openIssue ? { number: 62, url: `https://github.com/${target.repository}/issues/62` } : null;
        const request = { id, title: fields.title, goesTo: fields.goesTo, kind: fields.kind, createdAt: at, issue };
        manual.push({ ...request, source: "manual", requestId: id, projectId: input.projectId, projectName: "web" });
        added = { state: "committed", request, fields, target };
        saveInbox();
        return added;
      }
      case "send": {
        const confirmed = input.numbers.map((number) => {
          const row = inboxRows.find((issue) => issue.number === number);
          row.state = "next-sweep";
          row.labels.push(input.target.label);
          row.labeledAt = at;
          return { number, result: "labelled" };
        });
        batch = { batchId: crypto.randomUUID(), target: input.target, confirmed, unsent: [], unresolved: [], failed: [], error: null };
        saveInbox();
        return batch;
      }
      case "acknowledgeSend": {
        if (!batch || input.batchId !== batch.batchId) throw new Error("Review the current batch.");
        const result = batch;
        batch = null;
        saveInbox();
        return result;
      }
      case "sweep": {
        const claimed = manual.splice(0);
        for (const row of inboxRows) if (row.state === "next-sweep") {
          row.state = "in-factory";
          claimed.push({ ...row, source: "github" });
        }
        saveInbox();
        return { ran: true, skipped: null, claimed, routed: claimed.length, errors: [], at, nextAt: null };
      }
      default: throw new Error(`Unknown Inbox action: ${input.action}`);
    }
  }
  let releaseRefresh;
  let archive;
  let releaseArchiveSearch;
  let skillsView = boardSkillsView(scenario);
  const skillsGood = scenario === "skills-rescan-timeout" ? boardSkillsView("skills-board") : skillsView;
  let releaseSkillsRescan;
  const roleAgent = scenario === "role-agent-changed-missing" ? "codex" : "claude";
  const pickerRole = requested === "picker-links-role-start";
  const uiTeam = /^(role|page|wizard)-ui/.test(requested) || requested === "uitest-mark-unlisted" || requested === "uitest-usage-incomplete";
  if (uiTeam) skillsView.scan.entries.push(
    { kind: "skill", name: "webapp-testing", agents: ["claude"], source: "personal" },
    { kind: "mcp", name: "playwright", agents: ["claude", "codex", "gemini"], source: "project" },
  );
  const roleAssignment = start ? { start } : pickerRole ? { start: { kind: "condition", check: "command", command: "unit", text: "Tests pass" } } : scenario.startsWith("role-fallback") ? {
    agent: "claude", model: scenario === "role-fallback-invalid" ? "gpt-5.5-codex" : "claude-haiku-5-5",
    ...(scenario === "role-fallback-none" ? {} : { fallback: { agent: "codex", model: "gpt-5.5-codex" } }),
  } : scenario === "role-mcp-missing"
    ? { agent: roleAgent, mcp: { mode: "only", names: ["codegraph"] } }
    : { agent: roleAgent, skills: { mode: "only", names: ["impeccable"] } };
  const skillsTeams = uiTeam || pickerRole || start || scenario.startsWith("role-") ? { ...boardTeamsFixture, files: boardTeamsFixture.files.map((entry, index) =>
    index !== 0 || !entry.team ? entry : { ...entry, team: uiTeam ? uiTeamFixture(requested, entry.team) :
      { ...entry.team, roles: entry.team.roles.map((role, roleIndex) => roleIndex ? role : { ...role, ...roleAssignment }) } }) } : boardTeamsFixture;
  let failTeamOperation;
  let teamsLoading = scenario === "teams-loading";
  let teamUsageUnavailable = scenario === "teams-usage-unavailable";
  const deletedTeams = new Set();
  const savedTeams = new Map();
  const revisions = new Map();
  const deletedPresets = new Set();
  let allProjects = fixture.allProjects;
  const initialRoute = params.get("route");
  const runCommandRow = runCommandScene && {
    ...boardRunsFixture[0], id: runCommandId,
    factory: runCommandScene.itemless ? null : { ...boardRunsFixture[0].factory, workstreamId: "development", workstreamName: "Development" },
    title: runCommandScene.itemless ? "Verify the release candidate" : boardRunsFixture[0].title,
    archived: runCommandScene.archived, startedAt: "2026-12-08T14:00:00Z",
    ...(runCommandScene.menu.state === "ended" ? { status: "ended", endedAt: runCommandNow } : {}),
  };
  const runCommandRoute = runCommandScene && (requested === "runcmd-activity-row"
    ? { tab: "activity", run: runCommandId, kind: "command" }
    : { tab: "runs", run: runCommandId });
  if (requested === "runcmd-menu" && params.get("openMenu") === "1") {
    const observer = new MutationObserver(() => {
      const trigger = document.querySelector('.run-command > button[aria-haspopup="menu"]');
      if (!trigger) return;
      observer.disconnect();
      trigger.click();
    });
    observer.observe(document.getElementById("root"), { childList: true, subtree: true });
  }
  const notifyRoute = jev.route ?? (evidence.archive ? { tab: "settings", section: "archive" }
    : uiScene ? { tab: "settings", section: "uitest" } : runCommandRoute ?? commandsRoute ?? notifyFixtureRoute(scenario, params.get("edit") === "yes"));
  let boardRoute = initialRoute ? JSON.parse(initialRoute) : notifyRoute ?? (scenario === "runs-not-in-list" ? { tab: "runs", run: "missing" } : params.get("tab") ? { tab: params.get("tab") } : null);
  const emit = (event, data) => listeners.get(event)?.forEach((handler) => handler(data));
  const uiHost = uiScene && fakeBoardUiTest(requested, settingsFor(workstreamProject.projectId), () => emit("changed", { runs: [] }));
  const commandHost = commandsRoute ? fakeBoardCommands(commandScene, settingsFor(workstreamProject.projectId), {
    flows: requested === "commands-unreadable-flow" ? [{ id: "broken", flow: null }] : workstreams().flows,
    jevVerdict: requested.startsWith("command-chip-jev"),
    teams: teamFiles,
  }, () => emit("changed", { runs: [] })) : null;
  const unavailable = new Set(requested === "command-chip-jev-verdict-error" ? ["api.commands", "api.workstreamEditContext"] : []);
  function projectVerdicts(name, result) {
    if (!unavailable.delete(name)) return result;
    result.verdictsUnavailable = true;
    for (const command of result.commands) {
      if (command.last?.jev) {
        const { jev, ...base } = command.last;
        command.last = base;
      }
    }
    return result;
  }
  const limits = fakeBoardLimits(scenario, () => emit("changed", { runs: [] }));
  let waitingOverride;
  let bulkBusy = false;
  const bulkStatuses = new Map();
  const setScope = (all) => { allProjects = all; emit("board-scope", all); };
  window.__releaseBoardRefresh = () => releaseRefresh?.();
  window.__boardRequests = requests;
  window.__overviewRequests = overviewRequests;
  window.__boardFixture = {
    scenario, projects: fixture.projects, notifyRoute: commandsRoute ? boardRoute : notifyRoute,
    navigate: (route) => emit("board-navigate", route),
    routeTo: (route) => { boardRoute = route; emit("changed", { runs: [], boardProjectId: "web" }); },
    setScope,
    switchProject(projectId) {
      fixture.link = JSON.stringify({ conductorBoard: "factory", projectId });
      emit("document-change", { content: { kind: "text", text: fixture.link } });
    },
    setWaiting: (value) => { waitingOverride = value; },
    changed: () => emit("changed", { runs: [] }),
    setFactoryPaused: (projectId, paused) => { bulkStatuses.set(projectId, paused); },
    setDirectRefreshCount: (count, notify) => {
      if (requested !== "direct-refresh") throw new Error("Not the direct refresh fixture.");
      directRefreshCount = count;
      if (notify) emit("changed", { runs: [] });
    },
    completeStarting: () => { starting = false; emit("changed", { runs: ["second"] }); },
    failRunDetail: () => { detailFailure = true; emit("changed", { runs: [] }); },
    restoreRunDetail: () => { detailFailure = false; },
    releaseArchiveSearch: () => releaseArchiveSearch?.(),
    releaseSkillsRescan: () => releaseSkillsRescan?.(),
    failTeamOperation: () => failTeamOperation?.(),
    restoreTeamUsage: () => { teamUsageUnavailable = false; },
    changeTeam: (file) => { revisions.set(file, "changed-digest"); const entry = savedTeams.get(file) ?? boardTeamsFixture.files.find((item) => item.file === file); if (entry?.team) savedTeams.set(file, { ...entry, team: { ...entry.team, goal: "Changed outside." } }); emit("changed", { runs: [] }); },
  };
  window.orca = {
    locale: "en",
    shell: { async openExternal(url) { window.__openedGithub = url; return { opened: false, reason: "cancelled" }; } },
    on(event, handler) { return window.orca.plugin.on(event, handler); },
    document: scenario === "missing-file" ? undefined : {
      get: async () => ({ version: 1, readOnly: true, content: { kind: "text", text: fixture.link } }),
      onDidChange: handler => window.orca.plugin.on("document-change", handler),
    },
    plugin: {
      on(name, handler) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        const handlers = listeners.get(name);
        handlers.add(handler);
        return { dispose: () => handlers.delete(handler) };
      },
      async request(name, input) {
        const answer = jev.request(name, input);
        if (answer !== undefined) return answer;
        requests.push({ name, input });
        limits.record(name, input);
        const media = evidence.request(name, input);
        if (media !== undefined) return media;
        if (window.__runCommandWorker && ["api.runCommandStatus", "api.runCommandMenu", "api.proposeRunCommand"].includes(name)) return window.__runCommandWorker(name, input);
        if (name === "api.runCommandStatus") {
          if (!runCommandScene && input && Object.keys(input).length === 1 && (boardRunDetail(input.runId, directRows ?? boardRunsFixture) || activityRunDetail(input.runId))) return { ok: true, status: null };
          if (!runCommandScene || input?.runId !== runCommandId || Object.keys(input).length !== 1) return { ok: false, error: { code: "not_found", message: "Run not found." } };
          if (requested === "runcmd-state-unavailable" || runCommandScene.read === "error") return { ok: false, error: { code: "command-state-unavailable", message: "Command state is unavailable. Restore it before running commands." } };
          if (runCommandScene.read === "loading") return new Promise(() => {});
          return { ok: true, status: runCommandScene.status };
        }
        if (name === "api.proposeRunCommand") {
          if (!input || Object.keys(input).sort().join(",") !== "commandId,expectedRevision,operationId,runId" || typeof input.commandId !== "string" || !input.commandId || typeof input.expectedRevision !== "string" || !input.expectedRevision || typeof input.operationId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.operationId)) return { ok: false, error: { code: "invalid", message: "Provide a run, command, revision and operation id only." } };
          if (!runCommandScene || input.runId !== runCommandId) return { ok: false, error: { code: "not_found", message: "Run not found." } };
          if (runCommandScene.read === "loading") return new Promise(() => {});
          if (runCommandScene.read === "error") return { ok: false, error: { code: "read_failed", message: "Could not read the run." } };
          const { state, revision, commands } = runCommandScene.menu;
          const messages = { ended: "Commands run only in live runs. This run has ended.", "no-project": "This project is not available on this Mac.", "no-worktree": "This run's worktree is not there any more.", "command-state-unavailable": "Command state is unavailable. Restore it before running commands." };
          if (Object.hasOwn(messages, state)) return { ok: false, error: { code: state, message: messages[state] } };
          if (revision !== input.expectedRevision) return { ok: false, error: { code: "stale", message: "The command or run changed. Request it again." } };
          if (!commands.some(({ id }) => id === input.commandId)) return { ok: false, error: { code: "unknown-command", message: "That command is no longer in Settings › Commands." } };
          if (["runcmd-pending-approval", "runcmd-declined", "runcmd-expired"].includes(requested)) {
            if (window.__runCommandEnqueue) await window.__runCommandEnqueue(input, commands.find(({ id }) => id === input.commandId));
            return { ok: true, requestId: input.operationId };
          }
          return { ok: false, error: { code: "disabled-untrusted", message: "Run commands are unavailable until owner verification and recovery are supported." } };
        }
        if (name === "api.runCommandMenu") {
          if (!runCommandScene || input?.runId !== runCommandId || Object.keys(input).length !== 1) return { ok: false, error: { code: "not_found", message: "Run not found." } };
          if (runCommandScene.read === "loading") return new Promise(() => {});
          if (runCommandScene.read === "error") return { ok: false, error: { code: "read_failed", message: "Could not read the run." } };
          return { ok: true, menu: runCommandScene.menu };
        }
        if (uiHost) {
          const answer = uiHost(name, input);
          if (answer !== undefined) return answer;
        }
        if (name === "api.uitest" && requested === "page-ui-error") throw new Error("Cannot read testers.");
        if (name === "api.uitest") return uiFixture(requested ?? "uitest-defaults");
        const commandCall = commandMethods.has(name);
        if (commandCall || input?.command) commandRequests.push({ name, input });
        if (commandCall && window.__commandsWorker) return window.__commandsWorker(name, input);
        if (commandCall && commandsRoute && window.__settingsWorker) return window.__settingsWorker(name, input);
        if (window.__settingsWorker && ["api.factorySettings", "api.settingsReview", "api.cancelSettingsReview", "api.openConductorPanel"].includes(name)
            && !(name === "api.settingsReview" && scenario === "notifications-save-fails")) return window.__settingsWorker(name, input);
        if (commandHost) {
          if (name === "api.factorySettings" && input.projectId === workstreamProject.projectId) return commandHost.settings();
          if (name === "api.commands" && requested === "command-judge-jev-file") return { ...await commandHost.request(name, input), live: true };
          if (name === "api.commands") return projectVerdicts(name, await commandHost.request(name, input));
          if (commandCall || name === "api.settingsReview" && input.command || name === "api.cancelSettingsReview" || name === "api.openConductorPanel") return commandHost.request(name, input);
        }
        if (name === "api.commands") return { ok: true, projectId: workstreamProject.projectId, root: `/fixtures/${workstreamProject.projectId}`,
          revision: "fixture", live: false, capabilities: { runNow: false, runNowReason: "unauthorized", resultFile: false }, commands: [] };
        if (edit?.has(name)) {
          const result = await edit.request(name, input);
          if (name === "api.workstreamEditContext" && result.ok && commandHost) {
            result.commands = commandHost.rows().map(row => ({ ...row, kind: "terminal" }));
            projectVerdicts(name, result);
            const development = result.flows.development;
            if (development) development.flow = withTeamExit(development.flow);
          }
          if (name === "api.workstreamEditContext" && result.ok && scenario.startsWith("ws-block-skill-")) {
            const development = result.flows.development;
            if (development) development.flow = withSkillBlock(development.flow);
          }
          return result;
        }
        if (name === "api.panelScope") {
          if (scenario === "bulk-scope-unresolved") return new Promise(() => {});
          if (input.allProjects !== undefined) setScope(input.allProjects);
          return allProjects;
        }
        if (scenario === "loading" && ["api.factorySummary", "api.factoryStatus", "api.factorySettings"].includes(name)) {
          return new Promise(() => {});
        }
        switch (name) {
          case "api.limits": return limits.read();
          case "api.agentModels": return limits.models(input.agent);
          case "api.installedAgents": return [];
          case "api.fallbackChains": return limits.chains(settingsFor(input.projectId));
          case "api.notifications": return notify.notifications(input);
          case "api.digest": return notify.digest(input);
          case "api.digestRows": return notify.digestRows();
          case "api.settingsReview": return notify.review(limits.refusal);
          case "api.cancelSettingsReview":
            if (scenario === "notifications-saving") return notify.cancel();
            break;
          case "api.skills":
            if (scenario === "skills-worker-unavailable") throw new Error("Worker unavailable.");
            return input?.projectId ? skillsView : { ...skillsView, givenTo: {}, problems: [], entries: skillsView.scan.entries };
          case "api.skillsRescan": {
            if (scenario === "skills-rescan-failed-after-good") return skillsView;
            skillsView = { ...skillsView, scan: { ...skillsView.scan, scanning: true } };
            emit("changed", { runs: [] });
            await new Promise((resolve) => { releaseSkillsRescan = resolve; });
            if (scenario === "skills-rescan-timeout") {
              const text = "The Orca CLI call timed out.";
              const agents = Object.fromEntries(Object.entries(skillsGood.scan.agents).map(([agent, report]) => [agent,
                report.skills === "ok" ? { ...report, skills: "unreadable", skillsError: { kind: "timeout", text } } : report]));
              skillsView = { ...skillsGood, entries: skillsGood.scan.entries, scan: { ...skillsGood.scan, scannedAt: skillsGood.scan.scannedAt, scanning: false, agents }, problems: [] };
            } else {
              skillsView = boardSkillsView("skills-board");
              skillsView.scan.scannedAt = new Date(openedAt).toISOString();
            }
            emit("changed", { runs: [] });
            return input?.projectId ? skillsView : { ...skillsView, givenTo: {}, problems: [], entries: skillsView.scan.entries };
          }
          case "api.capabilityCatalog": return requested === "uitest-mark-unlisted" ? { agents: [], skills: null, mcp: null }
            : capabilityCatalog({ installedAgents: async () => ["claude", "codex", "gemini", "opencode", "omp"] }, skillsView.scan);
          case "api.workstreamDraft": {
            if (window.__requestWorkstreamDraft) return window.__requestWorkstreamDraft(input);
            const key = `fake.workstreamDraft/${input.projectId}`;
            const saved = JSON.parse(sessionStorage.getItem(key) ?? "null");
            const draft = saved?.draft ?? null;
            const persist = value => sessionStorage.setItem(key, JSON.stringify(value));
            if (input.action === "read") {
              if (saved && saved.frame !== draftFrame) persist({ ...saved, frame: draftFrame });
              return draft;
            }
            if (saved && saved.frame !== draftFrame) {
              if (input.action === "discard") return null;
              throw new Error("This draft is open in another Board tab.");
            }
            switch (input.action) {
              case "store": {
                const next = input.draft;
                if (saved?.discardedSession === next.sessionId) throw new Error("This draft was discarded.");
                if (draft && (draft.sessionId !== next.sessionId || draft.id !== next.id ||
                    draft.baseDigest !== next.baseDigest || draft.originalName !== next.originalName)) {
                  throw new Error("Another draft is backed up for this project. Reopen Workstreams to recover it.");
                }
                persist({ frame: draftFrame, draft: next });
                return null;
              }
              case "discard":
                if (draft?.sessionId === input.sessionId) persist({ frame: draftFrame, draft: null, discardedSession: input.sessionId });
                return null;
            }
            throw new Error(`Unknown workstream draft action: ${input.action}`);
          }
          case "api.approvals": {
            if (evidence.approvals) return { ...evidence.approvals, scope: { allProjects: !!input.allProjects, projectId: input.projectId ?? null, reason: null } };
            const view = fixture.approvals(input);
            return waitingOverride === undefined ? view : { ...view, counts: { ...view.counts, waitingOnYou: waitingOverride }, cards: waitingOverride ? view.cards : [] };
          }
          case "api.canReviewStop": return input.runId === params.get("stop-review");
          case "api.reviewStopInConductor":
            if (params.get("open-panel") === "error") throw new Error("Sidebar unavailable.");
            if (input.runId !== params.get("stop-review")) throw new Error("Run is no longer eligible.");
            return null;
          case "api.openConductorPanel":
            if (params.get("open-panel") === "error" || scenario === "bulk-open-error" || scenario === "notifications-saving") throw new Error("Sidebar unavailable.");
            return window.__openFactoryReviewPanel?.() ?? null;
          case "api.boardOverviewTip":
            if (params.get("tip") === "read-error" || (params.get("tip") === "save-error" && input.dismissed)) throw new Error("Could not access tip preference.");
            if (input.dismissed === true) localStorage.setItem("fake.board.overviewTipDismissed", "true");
            return localStorage.getItem("fake.board.overviewTipDismissed") === "true";
          case "api.bulkFactoryBusy": return bulkBusy;
          case "api.proposeBulkFactory": {
            const validScope = input.projectId === undefined ? allProjects && Object.keys(input).length === 1
              : fixture.projects.some(({ projectId }) => projectId === input.projectId) && Object.keys(input).length === 2;
            if (bulkBusy || !validScope || !["pause", "resume"].includes(input.action)) throw new Error("Invalid bulk factory proposal.");
            bulkBusy = true;
            emit("bulk-factory-review-changed", null);
            try {
              const result = await window.__requestBulkFactory(input, allProjects);
              for (const { projectId, paused } of result?.projects ?? []) {
                if (paused !== null) bulkStatuses.set(projectId, paused);
              }
              return result;
            } finally {
              bulkBusy = false;
              emit("bulk-factory-review-changed", null);
            }
          }
          case "api.boardProjects": return params.get("apiFirst") === "yes" ? [fixture.projects[1], fixture.projects[0], ...fixture.projects.slice(2)] : fixture.projects;
          case "api.boardInbox": {
            if (requested === "inbox-review" && !["checkAdd", "checkSend"].includes(input.action)) {
              if (!await window.__requestInboxReview(input)) throw new Error("Inbox action declined in the sidebar.");
            }
            return boardInbox(input);
          }
          case "api.routeTargets": return { ok: true, projectId: input.projectId,
            options: [{ workstream: "development", block: "planning", title: "Development · Planning" }] };
          case "api.intakeStatus": {
            const factory = fixture.status(input.projectId);
            const hold = factory.ok ? factory.hold : null;
            const status = {
              manual: { enabled: true },
              github: { enabled: true, repository: inboxRepository, label: "factory", readiness: "ready", error: null },
              paused: false, pausedReason: null, sweepMinutes: 5, sweepResult: "ran", sweepReason: null,
              lastSweepAt: new Date(openedAt - 60_000).toISOString(), nextSweepAt: new Date(openedAt + 240_000).toISOString(),
              ...(hold?.reason === "quiet-hours" && { hold: { reason: hold.reason, until: hold.until }, pausedReason: hold.reason, sweepResult: "skipped", sweepReason: hold.reason, nextSweepAt: null }),
            };
            return input.allProjects ? [] : status;
          }
          case "api.intakePending": {
            if (inboxLocked) {
              inboxLocked = false;
              throw new Error("The Conductor state lock /private/example/work.lock is held by another worker (pid 42).");
            }
            const github = inboxRows.filter((row) => row.state === "next-sweep").map((row) => ({
              ...row, source: "github", projectId: "web", projectName: "web", labeledAt: row.labeledAt ?? row.createdAt,
            }));
            const count = manual.length + github.length;
            const factory = fixture.status(input.projectId);
            const quiet = factory.ok && factory.hold?.reason === "quiet-hours";
            return { work: !quiet && count > 0, count, paused: false, pausedReason: quiet ? "quiet-hours" : null, githubError: null, blocked: [], github, manual: [...manual] };
          }
          case "api.intakeIssues": {
            const rows = inboxRows.filter((row) => (input.filter === "all" ||
              (input.filter === "in") === (row.state !== "not-in-factory")) &&
              row.title.toLowerCase().includes((input.search ?? "").toLowerCase()));
            const notIn = inboxRows.filter((row) => row.state === "not-in-factory").length;
            return { repository: inboxRepository, label: "factory", counts: { notIn, in: inboxRows.length - notIn, all: inboxRows.length }, issues: rows };
          }
          case "api.boardGithubUrl":
            return { url: `https://github.com/${inboxRepository}/issues${input.issue ? `/${input.issue}` : "?q=is%3Aissue"}` };
          case "api.boardTakenOver": return { scope: { allProjects: !!input.allProjects, projectId: input.allProjects ? null : input.projectId, reason: null }, rows: [] };
          case "api.boardRoute": {
            const route = boardRoute;
            boardRoute = null;
            return route;
          }
          case "api.boardOverview": {
            overviewRequests.push(input);
            if (overviewScenario === "loading") return new Promise(() => {});
            if (overviewScenario === "call-error" && (params.get("then") !== "error" || overviewCalls++ > 0)) {
              throw new Error("The factory flow could not be read.");
            }
            const source = OVERVIEW_FIXTURES[overviewScenario];
            const fixtureView = requested === "direct-refresh"
              ? { ...source, directRuns: OVERVIEW_FIXTURES["direct-seven"].directRuns.slice(0, directRefreshCount) }
              : source;
            const view = fixtureOverviewProject(fixtureView, fixture.projects.find(({ projectId }) => projectId === input.projectId));
            const groups = params.get("shared-collision") === "yes"
              ? view.groups.map((group) => group.id === "development" ? { ...group, id: "shared" } : group)
              : limits.overview(view);
            return { ...view, groups, jev: jev.overview(), at: new Date(Date.parse(view.at) + Date.now() - openedAt).toISOString() };
          }
          case "api.openReport":
            if (params.get("report") === "transport") throw new Error("Report transport failed.");
            return params.get("report") === "error" ? { ok: false, error: "Report unavailable." } : { ok: true };
          case "api.capacity": return capacity(input);
          case "api.factorySummary": {
            if (scenario === "refresh-held" && ++summaryCalls > 1) {
              await new Promise((resolve) => { releaseRefresh = resolve; });
              throw new Error("The summary could not be read.");
            }
            if (scenario === "summary-error" || scenario === "settings-history-error") throw new Error("The summary could not be read.");
            const allProjects = input.allProjects === true;
            return { ...fixture.summary, ...(waitingOverride === undefined ? {} : { waitingOnYou: waitingOverride }),
              ...(overview && overviewScenario === "needs-you" ? { waitingOnYou: 5 } : {}),
              ...(allProjects ? { intake: 6, inFlight: 9, waitingOnYou: 5, shippedThisWeek: 2, escalations: 2 } : {}),
              scope: { allProjects, projectId: allProjects ? null : input.projectId, reason: null } };
          }
          case "api.flows": {
            const config = settingsFor(input.projectId);
            if (!config.ok) return config;
            const installed = input.projectId === workstreamProject.projectId;
            if (installed && edit?.unavailable) return edit.unavailable();
            return { ok: true, projectId: config.projectId, root: config.root, flows: installed ? (edit?.rows().map((row) => row.id === "development" ? { ...row, flow: withTeamExit(withSkillBlock(row.flow)) } : row) ?? workstreams().flows) : [],
              bad: installed ? edit?.bad ?? [] : [], presets: FLOW_PRESETS.map(({ flow: _flow, ...preset }) => ({ ...preset, installed })) };
          }
          case "api.workstreams":
            if (badWorkstreamSettings && input.projectId === workstreamProject.projectId) throw new Error(badWorkstreamSettings.error.message);
            return input.allProjects || input.projectId === workstreamProject.projectId
              ? capacityWorkstreams(workstreams().live) : { workstreams: [], teams: [] };
          case "api.teamFiles":
            return input.root === `/fixtures/${workstreamProject.projectId}` ? teamFiles : [];
          case "api.presets":
            if (failTeamPresets) {
              failTeamPresets = false;
              throw new Error("Preset storage unavailable.");
            }
            return PRESET_TEAMS;
          case "api.boardRuns": {
            if (runCommandRow) return input.allProjects || input.projectId === "web" ? [runCommandRow, boardRunsFixture[1]] : [];
            if (scenario === "runs-error") throw new Error("Runs unavailable");
            if (scenario === "runs-loading") return new Promise(() => {});
            if (!input.allProjects && input.projectId !== "web") return [];
            if (scenario === "runs-empty") return [];
            if (directRows) return directRows;
            if (scenario === "runs-filtered-empty") return boardRunsFixture.filter(({ status }) => status === "ended" || status === "shipped");
            if (starting) {
              const leadId = scenario === "runs-chat" ? "structured-agent-session-fixture" : "starting";
              const row = { ...boardRunsFixture[1], id: `lead:${leadId}`, leadId, kind: "starting", title: "Starting run",
                factory: null, status: params.get("start-status") === "working" ? "working" : "needs", briefCardId: `brief:${leadId}`, meta: { where: null, detail: "Waiting for the brief" } };
              return [row, boardRunsFixture[0]];
            }
            if (scenario === "runs-archived" || scenario === "runs-delegation") return [{ ...boardRunsFixture.find(({ id }) => id === "ended"), archived: true }];
            if (scenario === "teams-start") return [{ ...boardRunsFixture[1], id: "lead:lead-session-1", leadId: "lead-session-1", kind: "starting", title: "Build", status: "needs", factory: null }, ...boardRunsFixture];
            if (scenario === "runs-long-text") return boardRunsFixture.map((row) => row.id === "first" ? { ...row, team: "team-with-an-extremely-long-name-that-must-wrap-without-sideways-scroll", title: `#52 Very long Factory Board run title that should be clipped in the list ${"unbrokenword".repeat(12)}`, meta: { where: "Development › A stage with a very long name", detail: `unbroken-${"word".repeat(100)}` } } : row.id === "ended" ? { ...row, archived: true } : row);
            const ended = boardRunsFixture.find(({ id }) => id === "ended");
            return params.get("archive") === "paged"
              ? [...boardRunsFixture, { ...ended, id: "R38", title: "Fix sidebar", archived: true }]
              : boardRunsFixture;
          }
          case "api.boardRunDetail": {
            if (detailFailure) throw new Error("Run detail unavailable");
            if (params.get("archive") === "paged" && input.runId === "R38" && (input.allProjects || input.projectId === "web")) {
              return { ...boardRunDetail("ended"), id: "R38", title: "Fix sidebar", archived: true };
            }
            if (!input.allProjects && input.projectId !== "web") return null;
            if (runCommandRow && input.runId === runCommandId) return {
              ...boardRunDetail(runCommandId, [runCommandRow]), archived: runCommandRow.archived,
            };
            const detail = activityScene && (!boardSample || document.querySelector(".activity-handoffs"))
              ? activityRunDetail(input.runId) : boardRunDetail(input.runId, directRows ?? boardRunsFixture);
            if (detail?.factory && scenario === "runs-stage-link") return {
              ...detail, factory: { ...detail.factory, workstreamId: "support", workstreamName: "Support", blockId: "qa", blockTitle: "QA" },
              boardLocator: { ...detail.boardLocator, where: { workstream: "support", block: "qa" } },
            };
            if (scenario === "runs-long-text" && detail?.id === "first") return { ...detail,
              members: detail.members.map((member, index) => index === 0 ? { ...member, title: "unbrokenmembername".repeat(10) } : member) };
            if ((scenario === "runs-archived" || scenario === "runs-delegation" || scenario === "runs-long-text") && detail?.id === "ended") return { ...detail, ...(scenario === "runs-delegation" ? { mode: "delegation", round: 2 } : {}), archived: true, brief: { title: "Finish the requested update.", goal: "Finish the requested update.", requirements: [], acceptance: [], constraints: [], outOfScope: [], userConfirmation: "" },
              ...(params.get("archived-empty") === "brief" ? { brief: null } : {}),
              members: params.get("archived-empty") === "members" ? [] : detail.members.map((member, index) => scenario === "runs-long-text" && index === 0 ? { ...member, title: "unbrokenmembername".repeat(10) } : member) };
            return detail;
          }
          case "api.focus": throw new Error("Terminal is gone.");
          case "api.openRunWorktree":
            return (input.runId === "second" || input.runId === "lead:starting") && input.projectId === "web"
              ? { ok: true, opened: true, path: "/checkout/build" }
              : input.runId === "ended" && input.projectId === "web"
                ? { ok: true, opened: false, path: "/checkout/ended" }
                : { ok: false, error: "The worktree is gone: /checkout/qa" };
          case "api.runDetail":
            if (params.get("archive") === "paged" && input.runId === "R38") return { ...boardRunDetail("ended"), id: "R38", title: "Fix sidebar", archived: true };
            return boardRunDetail(input.runId, directRows ?? boardRunsFixture);
          case "api.state": {
            const focusOn = params.get("focus") ?? workstreamProject.projectId;
            const project = focusOn === workstreamProject.projectId ? workstreamProject : fixture.projects.find(({ projectId }) => projectId === focusOn) ?? workstreamProject;
            return {
              focused: { workspaceId: `ws-${project.projectId}`, name: `${project.name}-workspace`, branch: "main", path: `/checkouts/${project.projectId}`,
                projectId: project.projectId, projectPath: `/checkouts/${project.projectId}`, projectName: project.name, projectKind: "git", agents: [] },
              leads: [], planners: [], presets: [], settings: { directive: false, defaultTeam: "" }, pluginReady: { cli: true, problems: [] },
              projects: fixture.projects.map(({ projectId, name }) => ({ id: projectId, name, path: `/checkouts/${projectId}`, kind: "git", hostId: "local", teams: [] })),
            };
          }
          case "api.start": return { terminalId: "lead-session-1", workspaceId: "ws-1", path: input.workspacePath ?? `/checkouts/web/${input.newWorkspace?.name}` };
          case "api.savePreset": return { ok: true };
          case "api.deletePreset": deletedPresets.add(input.id); return { ok: true };
          case "api.boardTeamDelete": {
            const digest = revisions.get(input.file) ?? "fixture";
            if (input.baseDigest !== digest) return { ok: false, error: "changed-outside", digest };
            deletedTeams.add(input.file); return { ok: true };
          }
          case "api.boardTeamSave": {
            if (scenario === "teams-changed-outside" && input.baseDigest !== "a".repeat(64)) return { ok: false, error: "changed-outside", digest: "a".repeat(64) };
            const team = JSON.parse(input.text);
            const entry = { file: input.file, title: team.name, team, errors: [], digest: "fixture" };
            savedTeams.set(input.file, entry);
            return { ok: true, file: input.file, digest: "fixture", entry };
          }
          case "api.boardTeams": {
            if (input.projectId !== "web") return emptyBoardTeams;
            if (scenario === "teams-loading") {
              if (!teamsLoading) return emptyBoardTeams;
              const { promise, reject } = Promise.withResolvers();
              failTeamOperation = () => { teamsLoading = false; reject(new Error("Connection lost")); };
              return promise;
            }
            if (params.get("tab") === "archive") return { ...boardTeamsFixture, files: fixtureTeamFiles };
            return limits.teams({ ...skillsTeams, presets: params.get("preset") === "saved" && !deletedPresets.has("saved-preset") ? [...skillsTeams.presets, { ...skillsTeams.presets[0], id: "saved-preset", team: { ...skillsTeams.presets[0].team, name: "Saved preset" } }] : skillsTeams.presets,
              files: skillsTeams.files.filter(({ file }) => !deletedTeams.has(file)).map((entry) => ({ ...(savedTeams.get(entry.file) ?? entry), digest: revisions.get(entry.file) ?? "fixture" })), usage: teamUsageUnavailable ? null : skillsTeams.usage });
          }
          case "api.openBoardTeam": {
            if (scenario !== "teams-open-error") return { ok: true };
            const { promise, reject } = Promise.withResolvers();
            failTeamOperation = () => reject(new Error("Editor unavailable"));
            return promise;
          }
          case "api.boardTeamRead": {
            if (input.projectId !== "web") return { ok: false, error: "missing" };
            if (input.file === brokenTeamFile) return { ok: true, text: brokenTeamSource, digest: "fixture" };
            const file = savedTeams.get(input.file) ?? skillsTeams.files.find(({ file }) => file === input.file);
            if (!file?.team) return { ok: false, error: "missing" };
            const { version, ...other } = file.team;
            return { ok: true, text: JSON.stringify({ unknownField: "kept", ...other }), digest: revisions.get(input.file) ?? "fixture" };
          }
          case "api.runs": {
            if (!activityScene || scenario === "activity-empty" || (input.projectId && input.projectId !== "web")) return { entries: [], total: 0, nextCursor: null };
            const onPage = input.cursor ? ["ended"] : ["second", "first"];
            return { entries: onPage.map((id) => {
              const { factory, boardLocator, ...run } = activityRunDetail(id);
              return { ...run, team: boardLocator.team.title, factory };
            }), total: 3, nextCursor: input.cursor ? null : "more-runs" };
          }
          case "api.archiveRuns":
            archive ??= archiveFixture(workstreamProject.projectId, params.get("archive") ?? requested);
            if (params.get("archive") === "paged" && input.q === "sidebar" && !releaseArchiveSearch) {
              await new Promise(resolve => { releaseArchiveSearch = resolve; });
            }
            return archive.list(input);
          case "api.archiveDetail":
            archive ??= archiveFixture(workstreamProject.projectId, params.get("archive") ?? requested);
            if (requested === "archive-jev-rows" || requested === "archive-jev-history-off") {
              const detail = archive.detail(input.runId);
              if (detail) detail.decisions.push(...decisionsOf([{ runId: "R41", at: "2026-12-08T10:00:00Z", actor: "jev",
                kind: "decision", action: "jev-below-threshold", text: "Plan check: docs/plan.md", data: { score: 0.62 } }], input.runId));
              return detail;
            }
            return archive.detail(input.runId);
          case "api.boardActivity": {
            if (runCommandScene) {
              const result = runCommandScene.status;
              const matching = result?.resultEvent && (!input.runId || input.runId === result.runId)
                && (!input.itemId || !runCommandScene.itemless && input.itemId === "W000052")
                && (input.filter === "all" || input.filter === "command");
              const rows = matching && !input.before && input.limit !== 0 ? [manualCommandRow(result, runCommandScene.itemless)] : [];
              return { rows, nextBefore: null, count: matching ? 1 : 0, item: null };
            }
            const digestRow = notify.activityRow(input);
            if (digestRow) {
              const page = activityPage(input, false);
              return { ...page, rows: [digestRow, ...page.rows] };
            }
            if (scenario === "stall-rows") return quietActivityPage(input);
            const limitActivity = limits.activity(input);
            if (limitActivity) return limitActivity;
            if (activityScene && (!boardSample || input.limit !== 0)) {
              if (scenario === "activity-loading") return new Promise(() => {});
              if (scenario === "activity-empty") return { rows: [], nextBefore: null, count: null, item: null };
              if (failActivity && (scenario === "activity-error" || input.before)) {
                failActivity = false;
                throw new Error("The event log is locked.");
              }
              const page = activityPage(input, scenario === "activity-long-text");
              if (scenario.startsWith("stage-skill-") && !input.before && input.limit !== 0) page.rows.unshift({ id: "2026-12-000099", at: new Date(openedAt).toISOString(), kind: "conductor", filter: "conductor", text: scenario === "stage-skill-warned" ? "Started Build with skills not installed on this Mac: codegraph" : "Started Build; could not check OMP", meta: "Development · Build", actor: "conductor", itemId: "W000001", itemLabel: "#1", runId: null, target: null });
              if (scenario === "activity-older-error" && !input.before) return { ...page, nextBefore: page.rows.at(-1)?.id };
              return page;
            }
            if (input.limit === 0) return { rows: [], nextBefore: null, count: (input.itemId === "W000036" || (scenario === "runs-board" && input.itemId === "W000052")) && (input.projectId === "web" || input.allProjects) ? 1 : 0, item: null };
            const rows = input.filter === "all" && !input.before ? [{
              id: "2026-12-000001", at: new Date(openedAt).toISOString(), kind: "conductor", filter: "conductor",
              text: "Routed a request", meta: "Build", actor: "conductor", itemId: "W000001", itemLabel: "#1", runId: null, target: null,
            }] : [];
            const nextBefore = scenario === "older" && input.before !== "2026-12-000002"
              ? input.before ? "2026-12-000002" : "2026-12-000003" : null;
            return { rows, nextBefore, count: null, item: null };
          }
          case "api.intakeAutomations": {
            if (scenario === "settings-refresh-held" && ++probeCalls > 1) {
              await new Promise((resolve) => { releaseRefresh = resolve; });
            }
            const config = fixture.settings(input.projectId);
            if (!config.ok) return config;
            const { sweepMinutes, github } = config.settings.intake;
            return { ok: true, reason: null, automations: [
              { name: "Intake sweep", status: "exists", trigger: `Every ${sweepMinutes} min`, runs: "Conductor command" },
              { name: "GitHub label trigger", status: github.repository ? "unknown" : "unconfigured",
                trigger: github.repository ? `github.labeled repository=${github.repository} label=${github.label}` : "No GitHub repository", runs: "Conductor command" },
            ] };
          }
          case "api.routing": {
            const config = fixture.settings(input.projectId);
            if (!config.ok) return config;
            const installed = workstreams().live.workstreams;
            const rules = config.settings.routing.rules.map(({ id, goesTo: { workstream } }) => {
              const view = installed.find((flow) => flow.id === workstream);
              const active = workstream !== "docs" && view !== undefined;
              return { id, workstreamId: workstream, workstream: active ? view.name : workstream, active,
                firstStage: active ? view.blocks.find((block) => block.kind === "team")?.title ?? null : null,
                problem: active ? null : `Unknown workstream: ${workstream}` };
            });
            return { ok: true, rules, projectId: input.projectId, fallback: config.decisions.find(({ id }) => id === "route").fallback,
              manual: { when: "Manual request", workstream: "Use the selected target, otherwise the first matching rule", firstStage: "Stage of the target" } };
          }
          case "api.settingsOpenFile":
            return input.projectId === workstreamProject.projectId ? { ok: true } : { ok: false, error: "No file in this project." };
          case "api.factoryStatus": {
            const status = fixture.status(input.projectId);
            const paused = bulkStatuses.get(input.projectId);
            return paused === undefined || !status.ok ? status : { ...status, paused };
          }
          case "api.archiveRetention": {
            if (scenario === "settings-preview-error" && ++retentionCalls === 1) throw new Error("Retention history unavailable.");
            const config = window.__settingsWorker ? await window.__settingsWorker("api.factorySettings", input) : settingsFor(input.projectId);
            if (!config.ok) return config;
            const { keepDays, keepAtLeast } = config.settings.archive;
            const limited = keepDays !== null;
            const preview = { ok: true, keepDays, keepAtLeast, ...evidence.preview(config.settings.archive),
              ended: 180, wouldRemove: limited ? 12 : 0, wouldRemoveBytes: limited ? (evidence.archive ? 38000000 : 12000) : 0,
              keptByMinimum: limited ? 4 : 0, keptByOpenItem: limited ? 2 : 0, keptByChain: 0,
              last: null, storePath: "/archive" };
            if (window.__archiveEstimate) {
              preview.evidence = await window.__archiveEstimate(input.projectId, preview.evidencePeriod);
              window.__lastArchiveReply = { projectId: input.projectId, period: preview.evidencePeriod };
            }
            return preview;
          }
          case "api.factorySettings": {
            if (scenario === "settings-rejected" || scenario === "role-fallback-settings-error") throw new Error("Settings transport failed.");
            const view = settingsFor(input.projectId ?? (scenario.startsWith("role-fallback") ? params.get("focus") ?? workstreamProject.projectId : undefined));
            if (view.ok && params.get("feature") === "inbox") view.settings.intake.github.repository = inboxRepository;
            return view;
          }
        }
        throw new Error(`fake orca: no handler for ${name}`);
      },
    },
  };
})();
