// Dev-only Orca frame bridge. Unsupported calls fail rather than pretending to mutate state.
(() => {
  const params = new URLSearchParams(location.search);
  document.documentElement.className = params.get("theme") === "light" ? "light" : "dark";
  if (document.documentElement.className === "light") {
    const theme = { background: "#ffffff", foreground: "#0a0a0a", card: "#ffffff", primary: "#171717",
      "primary-foreground": "#fafafa", secondary: "#f5f5f5", "secondary-foreground": "#171717",
      muted: "#f5f5f5", "muted-foreground": "#737373", border: "#e5e5e5" };
    for (const [name, value] of Object.entries(theme)) document.documentElement.style.setProperty(`--orca-${name}`, value);
  }
  const { scenarios, fixtureFor, fixtureOverviewProject, OVERVIEW_FIXTURES, boardRunsFixture, boardRunDetail, boardTeamsFixture } = BoardFixtures;
  const openedAt = Date.now();
  const requested = params.get("scenario");
  const overview = params.get("tab") === "overview" && params.get("feature") === "overview";
  const overviewScenario = overview && Object.hasOwn(OVERVIEW_FIXTURES, requested) ? requested : "board";
  const scenario = overview ? "running" : scenarios.includes(requested) ? requested : "running";
  const fixture = fixtureFor(scenario);
  const listeners = new Map();
  const requests = [];
  const overviewRequests = [];
  let overviewCalls = 0;
  let summaryCalls = 0;
  let inboxLocked = params.get("feature") === "inbox" && requested === "refresh-held";
  const inboxRepository = "example/software";
  const inboxIssue = (number, title, labels, state) => ({
    number, title, labels, state, author: "robin", createdAt: new Date(openedAt - 86_400_000).toISOString(),
    url: `https://github.com/${inboxRepository}/issues/${number}`, labeledAt: null, item: null,
  });
  const inboxRows = [
    inboxIssue(48, "Keep report filters after a refresh", ["bug"], "not-in-factory"),
    inboxIssue(45, "Pin an agent per role", ["enhancement"], "not-in-factory"),
    inboxIssue(44, "Handle spaces in the Windows launcher", ["factory", "bug"], "next-sweep"),
  ];
  let releaseRefresh;
  let allProjects = fixture.allProjects;
  let boardRoute = params.get("tab") ? { tab: params.get("tab") } : null;
  const emit = (event, data) => listeners.get(event)?.forEach((handler) => handler(data));
  const setScope = (all) => { allProjects = all; emit("board-scope", all); };
  window.__releaseBoardRefresh = () => releaseRefresh?.();
  window.__boardRequests = requests;
  window.__overviewRequests = overviewRequests;
  window.__boardFixture = {
    scenario, projects: fixture.projects,
    navigate: (route) => emit("board-navigate", route),
    routeTo: (route) => { boardRoute = route; emit("changed", { runs: [], boardProjectId: "web" }); },
    setScope,
  };
  window.orca = {
    locale: "en",
    on(event, handler) { return window.orca.plugin.on(event, handler); },
    document: scenario === "missing-file" ? undefined : {
      get: async () => ({ version: 1, readOnly: true, content: { kind: "text", text: fixture.link } }),
      onDidChange: () => ({ dispose() {} }),
    },
    plugin: {
      on(name, handler) {
        if (!listeners.has(name)) listeners.set(name, new Set());
        const handlers = listeners.get(name);
        handlers.add(handler);
        return { dispose: () => handlers.delete(handler) };
      },
      async request(name, input) {
        requests.push({ name, input });
        if (name === "api.panelScope") {
          if (input.allProjects !== undefined) setScope(input.allProjects);
          return allProjects;
        }
        if (scenario === "loading" && ["api.factorySummary", "api.factoryStatus", "api.factorySettings"].includes(name)) {
          return new Promise(() => {});
        }
        switch (name) {
          case "api.approvals":
            if (scenario === "approvals-loaded" || scenario === "approvals-empty") return fixture.approvals(input);
            break;
          case "api.openConductorPanel":
            if (params.get("open-panel") === "error") throw new Error("Sidebar unavailable.");
            return null;
          case "api.boardProjects": return fixture.projects;
          case "api.intakeStatus": {
            const status = {
              manual: { enabled: true },
              github: { enabled: true, repository: inboxRepository, label: "factory", readiness: "ready", error: null },
              paused: false, pausedReason: null, sweepMinutes: 5, sweepResult: "ran", sweepReason: null,
              lastSweepAt: new Date(openedAt - 60_000).toISOString(), nextSweepAt: new Date(openedAt + 240_000).toISOString(),
            };
            return input.allProjects ? [] : status;
          }
          case "api.intakePending": {
            if (inboxLocked) {
              inboxLocked = false;
              throw new Error("The Conductor state lock /private/example/work.lock is held by another worker (pid 42).");
            }
            return { work: true, count: 1, paused: false, pausedReason: null, githubError: null, blocked: [], github: [],
              manual: [{ source: "manual", requestId: "I00000004", title: "Export the run report as Markdown", kind: "feature",
                issue: null, goesTo: null, createdAt: new Date(openedAt - 60_000).toISOString(), projectId: "web", projectName: "web" }] };
          }
          case "api.intakeIssues": {
            const rows = inboxRows.filter((row) => (input.filter === "all" ||
              (input.filter === "in") === (row.state !== "not-in-factory")) &&
              row.title.toLowerCase().includes((input.search ?? "").toLowerCase()));
            return { repository: inboxRepository, label: "factory", counts: { notIn: 2, in: 1, all: 3 }, issues: rows };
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
            const view = fixtureOverviewProject(OVERVIEW_FIXTURES[overviewScenario], fixture.projects.find(({ projectId }) => projectId === input.projectId));
            const groups = params.get("shared-collision") === "yes"
              ? view.groups.map((group) => group.id === "development" ? { ...group, id: "shared" } : group)
              : view.groups;
            return { ...view, groups, at: new Date(Date.parse(view.at) + Date.now() - openedAt).toISOString() };
          }
          case "api.openReport":
            if (params.get("report") === "transport") throw new Error("Report transport failed.");
            return params.get("report") === "error" ? { ok: false, error: "Report unavailable." } : { ok: true };
          case "api.factorySummary": {
            if (scenario === "refresh-held" && ++summaryCalls > 1) {
              await new Promise((resolve) => { releaseRefresh = resolve; });
              throw new Error("The summary could not be read.");
            }
            if (scenario === "summary-error") throw new Error("The summary could not be read.");
            const allProjects = input.allProjects === true;
            return { ...fixture.summary,
              ...(overview && overviewScenario === "needs-you" ? { waitingOnYou: 5 } : {}),
              ...(allProjects ? { intake: 6, inFlight: 9, waitingOnYou: 5, shippedThisWeek: 2, escalations: 2 } : {}),
              scope: { allProjects, projectId: allProjects ? null : input.projectId, reason: null } };
          }
          case "api.boardRuns":
            if (scenario === "runs-error") throw new Error("Runs unavailable");
            if (scenario === "runs-starting") return [{ ...boardRunsFixture[0], id: "lead:starting", kind: "starting", title: "Starting run" }];
            return boardRunsFixture;
          case "api.boardRunDetail":
            if (!input.allProjects && !boardRunsFixture.some(({ id, projectId }) => id === input.runId && projectId === input.projectId)) return null;
            return boardRunDetail(input.runId);
          case "api.openRunWorktree":
            return (input.runId === "second" || input.runId === "lead:starting") && input.projectId === "web"
              ? { ok: true, opened: true, path: "/checkout/build" }
              : input.runId === "ended" && input.projectId === "web"
                ? { ok: true, opened: false, path: "/checkout/ended" }
                : { ok: false, error: "The worktree is gone: /checkout/qa" };
          case "api.runDetail": return boardRunDetail(input.runId);
          case "api.boardTeams": return input.projectId === "web" ? boardTeamsFixture : { files: [], presets: [], usage: null };
          case "api.runs": return { entries: [], total: 0, nextCursor: null };
          case "api.boardActivity": {
            if (input.limit === 0) return { rows: [], nextBefore: null, count: input.itemId === "W000001" && input.projectId === "web" ? 1 : 0, item: null };
            const rows = input.filter === "all" && !input.before ? [{
              id: "2026-12-000001", at: new Date(openedAt).toISOString(), kind: "conductor", filter: "conductor",
              text: "Routed a request", meta: "Build", actor: "conductor", itemId: "W000001", itemLabel: "#1", runId: null, target: null,
            }] : [];
            const nextBefore = scenario === "older" && input.before !== "2026-12-000002"
              ? input.before ? "2026-12-000002" : "2026-12-000003" : null;
            return { rows, nextBefore, count: null, item: null };
          }
          case "api.intakeAutomations":
            return { ok: true, reason: null, automations: scenario === "settings-unconfigured"
              ? [{ name: "GitHub label trigger", status: "unconfigured" }] : [] };
          case "api.routing": return { ok: true, rules: [], projectId: input.projectId };
          case "api.factoryStatus": return fixture.status(input.projectId);
          case "api.archiveRetention": {
            const limited = scenario !== "settings-defaults";
            return { ok: true, keepDays: limited ? 45 : null, keepAtLeast: limited ? 150 : 200,
              ended: 180, wouldRemove: limited ? 12 : 0, wouldRemoveBytes: limited ? 12000 : 0,
              keptByMinimum: limited ? 4 : 0, keptByOpenItem: limited ? 2 : 0, keptByChain: 0,
              last: null, storePath: "/archive" };
          }
          case "api.factorySettings":
            if (scenario === "settings-rejected") throw new Error("Settings transport failed.");
            return fixture.settings(input.projectId);
        }
        throw new Error(`fake orca: no handler for ${name}`);
      },
    },
  };
})();
