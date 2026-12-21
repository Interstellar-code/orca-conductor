// A stand-in for Orca's frame shell, for opening the team editor in a plain browser (dev/team-harness.html).
// Query: ?theme=light|dark  &file=rich|notes|broken|invalid|empty  &ro=1  &session=0 (fallback API)
//        &nofocus=1 (no focused workspace)  &fail=start (api.start rejects)
//        &scenario=role-skill-missing|role-mcp-missing|role-agent-changed-missing|role-unknown-scan
// Inspect from the page: window.__edits (texts the editor sent), window.__calls (worker requests),
// window.__outside(text) (an outside change), window.__lastTeam() (the last edit, parsed).
import { uiFixture, uiTeamFixture } from "./board-uitest-fixtures";
import { jevFixture, roleStartFixture } from "./board-jev-fixtures";
(function () {
  const params = new URLSearchParams(location.search);
  document.documentElement.className = params.get("theme") || "dark";

  // Orca's design tokens (neutral theme), as the shell injects them.
  const tokens = {
    light: { background: "#fff", foreground: "#0a0a0a", card: "#fff", "card-foreground": "#0a0a0a", popover: "#fff", "popover-foreground": "#0a0a0a", primary: "#171717", "primary-foreground": "#fafafa", secondary: "#f5f5f5", "secondary-foreground": "#171717", muted: "#f5f5f5", "muted-foreground": "#696969", accent: "#f5f5f5", "accent-foreground": "#171717", destructive: "#e40014", "destructive-foreground": "#fff", border: "#e5e5e5", input: "#e5e5e5", ring: "#a1a1a1", radius: "0.625rem" },
    dark: { background: "#0a0a0a", foreground: "#f0f0f0", card: "#171717", "card-foreground": "#f0f0f0", popover: "#171717", "popover-foreground": "#f0f0f0", primary: "#e5e5e5", "primary-foreground": "#171717", secondary: "#262626", "secondary-foreground": "#f0f0f0", muted: "#262626", "muted-foreground": "#acacac", accent: "#404040", "accent-foreground": "#f0f0f0", destructive: "#e40014", "destructive-foreground": "#fff", border: "#ffffff12", input: "#ffffff26", ring: "#737373", radius: "0.625rem" },
  };
  const css = Object.entries(tokens).map(([theme, vars]) => `html.${theme}{${Object.entries(vars).map(([key, value]) => `--orca-${key}:${value}`).join(";")}}`).join("\n");
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  const FILES = {
    notes: "{\n  \"version\": 1,\n  \"name\": \"notes\",\n  \"goal\": \"A tiny notes folder used to test the agent team plugin\",\n  \"mode\": \"delegation\",\n  \"lead\": { \"agent\": \"claude\", \"model\": \"haiku\" },\n  \"roles\": [\n    { \"name\": \"writer\", \"agent\": \"claude\", \"model\": \"haiku\", \"folders\": [\"notes\"], \"instructions\": \"Writes short text files in notes/. Keep every file under 5 lines.\" },\n    { \"name\": \"checker\", \"agent\": \"claude\", \"model\": \"haiku\", \"folders\": [\"checks\"], \"instructions\": \"Writes short check files in checks/. Keep every file under 5 lines.\" }\n  ],\n  \"candidates\": []\n}\n",
    rich: JSON.stringify({
      version: 1,
      name: "Web app",
      goal: "Ship features in the web app end to end: API, UI and tests, with a reviewer checking every change.",
      mode: "auto",
      lead: { agent: "claude", model: "opus", effort: "high" },
      roles: [
        { name: "frontend", agent: "claude", model: "sonnet", folders: ["web/src", "web/public"], instructions: "Builds the React UI. Uses the design system in web/src/ui; no new dependencies without asking the lead." },
        { name: "backend", agent: "codex", model: "gpt-5.5-codex", effort: "medium", folders: ["api"], instructions: "Owns the HTTP API and the database migrations. Every endpoint gets a test." },
        { name: "reviewer", agent: "claude", model: "opus", folders: [], instructions: "" },
      ],
      candidates: [
        { name: "", agent: "gemini", model: "gemini-2.5-flash", notes: "Good at / suited for: quick research and reading large files\nCost or speed: cheap and fast\nDo not give it: changes to the API" },
        { name: "scout", agent: "claude", model: "haiku", notes: "" },
      ],
      x_note: "unknown fields are kept",
    }, null, 2) + "\n",
    broken: "{\n  \"version\": 1,\n  \"name\": \"half written\",\n  \"roles\": [\n",
    invalid: JSON.stringify({ version: 1, name: "odd", mode: "swarm", lead: { agent: "claude" }, roles: "frontend", candidates: [] }, null, 2) + "\n",
    empty: JSON.stringify({ version: 1, name: "", lead: { agent: "claude" }, roles: [], candidates: [] }, null, 2) + "\n",
  };

  const scenario = params.get("scenario");
  const roleScenarios = ["role-skill-missing", "role-mcp-missing", "role-agent-changed-missing", "role-unknown-scan"];
  const picker = scenario?.startsWith("picker-");
  const uiScene = /^(role|page|wizard)-ui/.test(scenario) || scenario === "uitest-usage-incomplete";
  const start = roleStartFixture(scenario ?? "");
  const roleScenario = start || picker || uiScene || roleScenarios.includes(scenario);
  window.__commandRequests = [];
  const fallbackScenario = scenario?.startsWith("role-fallback");
  const roleTeam = JSON.parse(FILES.rich);
  if (fallbackScenario) {
    const role = roleTeam.roles[0];
    role.model = scenario === "role-fallback-invalid" ? "gpt-5.5-codex" : "claude-haiku-5-5";
    if (scenario !== "role-fallback-none") role.fallback = { agent: "codex", model: "gpt-5.5-codex" };
  }
  if (start) {
    roleTeam.roles[0].start = start;
  } else if (uiScene) {
    Object.assign(roleTeam, uiTeamFixture(scenario, roleTeam));
    if (scenario.startsWith("page-ui-project")) roleTeam.roles[0].start = { kind: "condition", check: "command", command: "unit", text: "Tests pass" };
  } else if (picker) {
    roleTeam.roles[0].start = { kind: "condition", check: "command", command: "unit", text: "Tests pass" };
  } else if (roleScenario) {
    const roleAgent = scenario === "role-agent-changed-missing" ? "codex" : "claude";
    roleTeam.roles[0].agent = roleAgent;
    if (scenario === "role-mcp-missing") roleTeam.roles[0].mcp = { mode: "add", names: ["codegraph"] };
    else roleTeam.roles[0].skills = { mode: "add", names: ["impeccable"] };
  }
  const readOnly = params.get("ro") === "1";
  let doc = { version: 1, readOnly, content: { kind: "text", text: roleScenario || fallbackScenario ? JSON.stringify(roleTeam, null, 2) + "\n" : FILES[params.get("file") || "rich"] ?? FILES.rich } };
  const docListeners = new Set();
  window.__edits = [];
  window.__calls = [];
  window.__lastTeam = () => (window.__edits.length ? JSON.parse(window.__edits[window.__edits.length - 1]) : null);

  function applyEdit(edit) {
    if (doc.readOnly) return Promise.reject(Object.assign(new Error("read only"), { code: "read_only" }));
    if (edit.baseVersion !== doc.version) return Promise.reject(Object.assign(new Error("conflict"), { code: "conflict" }));
    const finish = () => {
      window.__edits.push(edit.content.text);
      doc = { ...doc, content: edit.content };
      return { ok: true };
    };
    if (params.get("holdsave") === "1") return new Promise((resolve) => {
      window.__finishSave = () => resolve(finish());
    });
    return Promise.resolve(finish());
  }

  // Orca's document session, reduced: debounced edits, outside changes replace an idle draft.
  function session(options) {
    const decode = options.decode || ((content) => content.text);
    const encode = options.encode || ((value) => ({ kind: "text", text: String(value) }));
    const debounceMs = options.debounceMs ?? 250;
    let value = decode(doc.content);
    let dirty = false;
    let timer = null;
    const replaced = new Set();
    docListeners.add((next) => {
      if (dirty) return;
      value = decode(next.content);
      replaced.forEach((fn) => fn(value));
    });
    const send = () => {
      timer = null;
      if (!dirty) return Promise.resolve();
      dirty = false;
      return applyEdit({ baseVersion: doc.version, content: encode(value) });
    };
    return Promise.resolve({
      get value() { return value; },
      get readOnly() { return doc.readOnly; },
      change(next) {
        if (doc.readOnly) return;
        value = next;
        dirty = true;
        clearTimeout(timer);
        timer = setTimeout(send, debounceMs);
      },
      flush() { clearTimeout(timer); return send(); },
      onReplace(fn) { replaced.add(fn); return { dispose: () => replaced.delete(fn) }; },
      dispose() {},
    });
  }

  window.__outside = (text) => {
    doc = { ...doc, version: doc.version + 1, content: { kind: "text", text } };
    docListeners.forEach((fn) => fn(doc));
  };

  let focused = params.get("nofocus") === "1" ? null : { workspaceId: "ws-1", name: "proj", branch: "main", path: "/private/tmp/orca-new/proj", agents: [] };
  window.__focusWebApp = () => {
    focused = { workspaceId: "ws-2", name: "web-app", branch: "main", path: "/Users/me/code/web-app", agents: [] };
    window.dispatchEvent(new Event("focus"));
  };
  const unknownScan = scenario === "role-unknown-scan";
  const entries = [
    { name: "impeccable", kind: "skill", source: "personal", agents: ["codex"] },
    { name: "codegraph", kind: "mcp", source: "Orca MCP server", agents: ["codex"] },
  ];
  const scan = {
    scannedAt: "2026-12-08T17:00:00.000Z", scanning: false, cli: "ok",
    agents: {
      claude: { skills: unknownScan ? "unreadable" : "ok", mcp: unknownScan ? "unreadable" : "ok" },
      codex: { skills: "ok", mcp: "ok" },
    },
    entries, sharedSkillNames: [],
  };
  let firstList = true;
  const fixtures = {
    "api.jevStatus": ({ projectId }) => jevFixture(projectId === "p1" ? scenario ?? "" : "").status,
    "api.boardProjects": () => {
      if (scenario === "page-ui-project-none") return [];
      if (scenario === "page-ui-project-error" && firstList) {
        firstList = false;
        throw new Error("Projects unavailable.");
      }
      return [{ projectId: "p1", name: "proj" }, { projectId: "p2", name: "web-app" }];
    },
    "api.uitest": ({ projectId }) => {
      if (scenario === "page-ui-error") throw new Error("Cannot read testers.");
      const view = uiFixture(scenario ?? "uitest-defaults");
      if (projectId === "p2") {
        view.settings.app.address = "https://web-app.example";
        view.settings.testers = [];
        view.testers = view.testers.filter(row => row.kind === "orca");
        if (params.get("holdProject") === "1") return new Promise(resolve => {
          window.__releaseProject = () => resolve(view);
        });
      }
      return view;
    },
    "api.commands": (input) => {
      if (window.__commandsWorker) return window.__commandsWorker("api.commands", input);
      const projectId = input.projectId;
      if (!projectId || scenario === "picker-project-unavailable") return { ok: false, error: { code: "no_project", message: "Select a local project first." } };
      return { ok: true, projectId, root: projectId === "p2" ? "/Users/me/code/web-app" : "/private/tmp/orca-new/proj",
        revision: "fixture", live: false, capabilities: { runNow: false, runNowReason: "unauthorized", resultFile: false },
        commands: [{ id: projectId === "p2" ? "lint" : "unit", name: projectId === "p2" ? "Lint" : "Unit tests", line: "npm run unit", scope: null, timeoutMinutes: 10,
          options: { judge: "exit", resultFile: false }, running: null, usedBy: [], last: scenario === "picker-last-run-none" ? null :
            { ok: true, outcome: "passed", exitCode: 0, durationMs: 9000, at: "2026-12-08T15:00:00Z", trigger: "manual", actor: "user", from: "settings" } }] };
    },
    "api.openBoard": (input) => {
      if (window.__openBoardWorker) return window.__openBoardWorker(input);
      if (scenario === "picker-open-failure") return { ok: false, error: { code: "host_failed", message: "Board refused" } };
      const board = new URL("board-harness.html", location.href);
      board.searchParams.set("scenario", "commands");
      board.searchParams.set("route", JSON.stringify(input.route));
      window.open(board.href);
      return { ok: true };
    },
    // Orca's model list for an agent, as the worker answers it (a sample of what Orca 1.4.274 listed).
    "api.agentModels": (input) => (fallbackScenario ? { source: "orca", listing: false, models: (input.agent === "claude"
      ? [["claude-haiku-5-5", "Haiku 5.5"], ["claude-sonnet-5-5", "Sonnet 5.5"]]
      : input.agent === "codex" ? [["gpt-5.5-codex", "gpt-5.5-codex"]]
      : input.agent === "gemini" ? [["gemini-2.5-pro", "gemini-2.5-pro"]] : []).map(([id, label]) => ({ id, label, isDefault: false, efforts: null })) }
      : input && input.agent === "claude"
      ? { source: "orca", listing: false, models: [
          { id: "group/auto-claude-opus[1m]", label: "Claude Opus · routing group", isDefault: true, efforts: ["low", "medium", "high", "xhigh", "max"] },
          { id: "sidrune/claude-sonnet-5-5", label: "Sidrune Claude Sonnet 5.5", isDefault: false, efforts: ["low", "medium", "high", "xhigh", "max"] },
          { id: "sidrune/claude-haiku-4-5", label: "Claude Haiku 4.5 (latest) · Sidrune", isDefault: false, efforts: [] },
        ] }
      : input && input.agent === "codex"
        ? { source: "orca", listing: false, models: [{ id: "group/auto-gpt-sol", label: "GPT Sol · routing group", isDefault: true, efforts: ["low", "medium", "high", "xhigh", "max", "ultra"] }] }
        : { source: "builtin", listing: false, models: [] }),
    "api.installedAgents": () => [],
    "api.factorySettings": ({ projectId }) => scenario === "role-fallback-settings-error" || projectId === "p2"
      ? { ok: false, error: { code: "invalid_json", message: "The settings could not be read." } }
      : { ok: true, memberLimitStrategy: fallbackScenario && scenario !== "role-fallback-lead-reassign" ? "replace" : "lead-reassign",
        settings: { agents: fallbackScenario ? { codex: { on: false } } : {} } },
    "api.capabilityCatalog": () => roleScenario ? ({
      agents: [],
      skills: [{ name: "impeccable", source: "personal", ...(unknownScan && { unknownFor: ["claude"] }), agents: ["codex"] },
        ...(uiScene ? [{ name: "webapp-testing", source: "personal", agents: ["claude"] }] : [])],
      mcp: [{ name: "codegraph", summary: "Orca MCP server", ...(unknownScan && { unknownFor: ["claude"] }), agents: ["codex"] },
        ...(uiScene ? [{ name: "playwright", summary: "Orca MCP server", agents: ["claude", "codex"] }] : [])],
      unknownAgents: unknownScan ? { skills: ["claude"], mcp: ["claude"] } : {},
    }) : ({
      agents: [], skills: null,
      mcp: params.get("catalogue") === "mcp" ? [{ name: "codegraph", summary: "Orca MCP server", agents: ["claude", "codex", "pi", "omp", "gemini"] }] : null,
    }),
    "api.skills": () => ({ scan, entries, givenTo: {}, problems: [] }),
    "api.state": () => ({
      focused,
      leads: [],
      projects: [
        { id: "p1", name: "proj", path: "/private/tmp/orca-new/proj", kind: "git", hostId: "local", teams: [] },
        { id: "p2", name: "web-app", path: "/Users/me/code/web-app", kind: "git", hostId: "local", teams: [] },
      ],
      presets: [],
      settings: { directive: true, defaultTeam: "" },
      pluginReady: { cli: true, problems: [] },
    }),
    "api.savePreset": () => ({ ok: true, id: "p-0a1b2c3d" }),
    "api.start": (input) => {
      if (params.get("fail") === "start") throw new Error("Orca could not launch claude.");
      return { terminalId: "term-1", workspaceId: "ws-1", path: input.workspacePath ?? `/Users/me/orca/workspaces/proj/${input.newWorkspace?.name}` };
    },
  };

  const document_ = {
    get: () => Promise.resolve(doc),
    onDidChange(fn) {
      docListeners.add(fn);
      return { dispose: () => docListeners.delete(fn) };
    },
    applyEdit,
  };
  if (params.get("session") !== "0") document_.session = session;

  window.orca = Object.freeze({
    api: { major: 1, minor: 0 },
    locale: "en-US",
    host: { call: () => Promise.resolve({}), has: () => false },
    plugin: {
      request(name, input) {
        window.__calls.push({ name, input });
        if (name === "api.commands" || name === "api.openBoard") window.__commandRequests.push({ name, input });
        const fixture = fixtures[name];
        return new Promise((resolve, reject) => setTimeout(() => {
          try {
            fixture ? resolve(fixture(input)) : reject(new Error(`no fixture for ${name}`));
          } catch (error) {
            reject(error);
          }
        }, name === "api.start" ? 500 : 120));
      },
      on: () => ({ dispose() {} }),
    },
    on: () => ({ dispose() {} }),
    document: document_,
  });
})();
