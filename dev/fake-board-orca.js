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
  const { scenarios, fixtureFor, fixtureOverviewProject, OVERVIEW_FIXTURES } = BoardFixtures;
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
  let releaseRefresh;
  window.__releaseBoardRefresh = () => releaseRefresh?.();
  window.__boardRequests = requests;
  window.__overviewRequests = overviewRequests;
  window.__boardFixture = {
    scenario, projects: fixture.projects,
    navigate: (route) => listeners.get("board-navigate")?.forEach((handler) => handler(route)),
  };
  window.orca = {
    locale: "en",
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
        if (name === "api.panelScope" && input.allProjects === undefined) return fixture.allProjects;
        if (scenario === "loading" && ["api.factorySummary", "api.factoryStatus", "api.factorySettings"].includes(name)) {
          return new Promise(() => {});
        }
        switch (name) {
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
          case "api.factoryStatus": return fixture.status(input.projectId);
          case "api.factorySettings":
            if (scenario === "settings-rejected") throw new Error("Settings transport failed.");
            return fixture.settings(input.projectId);
        }
        throw new Error(`fake orca: no handler for ${name}`);
      },
    },
  };
})();
