// A stand-in for Orca's frame API (window.orca) for the static harnesses: ?run=<id>&theme=dark|light.
// Theme colors are Orca's own (out/renderer client CSS); run fixtures come from dev/fixtures.js, shifted in time so the
// newest event happened a few seconds ago and the diagram shows live flows.
(function () {
  const params = new URLSearchParams(location.search);
  const theme = params.get("theme") || "dark";
  const THEMES = {
    dark: { background: "#0a0a0a", foreground: "#fafafa", card: "#171717", "card-foreground": "#fafafa", popover: "#171717", primary: "#e5e5e5", "primary-foreground": "#171717", secondary: "#262626", "secondary-foreground": "#fafafa", muted: "#262626", "muted-foreground": "#a1a1a1", accent: "#404040", border: "#ffffff12", input: "#ffffff26", ring: "#737373", destructive: "#ff6467", radius: "10px" },
    light: { background: "#ffffff", foreground: "#0a0a0a", card: "#ffffff", "card-foreground": "#0a0a0a", popover: "#ffffff", primary: "#171717", "primary-foreground": "#fafafa", secondary: "#f5f5f5", "secondary-foreground": "#171717", muted: "#f5f5f5", "muted-foreground": "#737373", accent: "#f5f5f5", border: "#e5e5e5", input: "#e5e5e5", ring: "#a1a1a1", destructive: "#e7000b", radius: "10px" },
  };
  window.__setTheme = (name) => {
    document.documentElement.className = name;
    for (const [key, value] of Object.entries(THEMES[name])) document.documentElement.style.setProperty(`--orca-${key}`, value);
  };
  window.__setTheme(theme);

  const fixtures = JSON.parse(JSON.stringify(window.__FIXTURES || {}));
  const iso = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
  const shift = (value, offset) => {
    if (typeof value === "string") return iso.test(value) ? new Date(Date.parse(value) + offset).toISOString() : value;
    if (Array.isArray(value)) return value.map((entry) => shift(entry, offset));
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, shift(entry, offset)]));
    return value;
  };
  const ago = Number(params.get("ago") || 6) * 1000;
  for (const [id, run] of Object.entries(fixtures)) {
    if (id.startsWith("outcome-") && run.status === "closed") continue;
    const newest = Math.max(Date.parse(run.updatedAt), ...run.events.map((event) => Date.parse(event.at)));
    fixtures[id] = shift(run, Date.now() - ago - newest);
  }
  const runId = params.get("run") || document.currentScript?.dataset.run || Object.keys(fixtures)[0];
  let stateOf;
  window.__setPanelRun = (project) => { stateOf = project; };
  window.__focused = [];
  let focus = "main";
  let focusChanged = () => {};
  window.__setFocus = (value) => { focus = value; focusChanged(); };

  // Open the panel harness and choose History. Fail-once scenarios recover through its real Retry button.
  const archive = params.get("archive") || "paged";
  const archiveRequests = [];
  window.__archiveRequests = archiveRequests;
  const archiveFixtures = () => {
    const titles = ["Rebrand Ensemble to Conductor", "Dark mode for the settings page", "Retry flaky e2e specs once", "Export the run report as PDF", "Collect evidence from the nightly runs"];
    const outcomes = ["done", "partial", "done", "cancelled", "failed", null];
    const reasons = ["lead-closed", "lead-closed", "lead-closed", "replaced", "lead-gone", null];
    const total = archive === "empty" ? 0 : archive === "workspace-missing" ? 3 : archive === "scope" ? 3 : 128;
    return Array.from({ length: total }, (_, index) => {
      const variant = index % outcomes.length;
      const ended = Date.parse("2026-12-08T16:35:00Z") - index * 37 * 60_000;
      const projectName = archive === "scope" && index === 2 ? "Other" : index === 3 ? "support" : "Conductor";
      const taskTotal = index % 4 + 1;
      const title = titles[index % titles.length];
      return {
        id: `RARC${String(index + 1).padStart(3, "0")}`,
        archived: index >= 2, mode: "team", status: "closed",
        title: index < titles.length ? title : `${title} · run ${index + 1}`,
        outcome: outcomes[variant], outcomeBy: reasons[variant] ? "plugin" : null, endReason: reasons[variant],
        createdAt: new Date(ended - 25 * 60_000).toISOString(),
        updatedAt: new Date(ended).toISOString(), endedAt: reasons[variant] ? new Date(ended).toISOString() : null,
        projectId: archive === "scope" && index === 2 ? "other-project" : "project",
        leadAgentId: "archive-lead", projectName, projectPath: `/project/${projectName.toLowerCase()}`, team: "Settings team",
        tasks: { done: variant === 0 || variant === 2 ? taskTotal : variant === 1 ? 1 : 0, total: taskTotal },
        members: { total: 4, working: 0, attention: 0, failed: 0 },
      };
    });
  };
  let rows;

  // Session tab scenarios: ?session=none (no leads) or ?session=all-ended (ended leads in other worktrees only).
  const session = params.get("session");
  const approval = params.get("approval");
  const approvalFixtures = window.__APPROVAL_FIXTURES;
  let phase = approval === "unphased" ? null : approvalFixtures?.pendingBrief.plan.phase;
  // Change the worker's pending scope without delivering the panel's refresh yet.
  window.__advanceApprovalPhase = () => { phase = 2; };
  const changeListeners = new Set();
  const changed = () => { for (const listener of changeListeners) listener({ runs: [] }); };
  let grant = approval ? ({
    granted: approvalFixtures.grant,
    expired: { ...approvalFixtures.grant, expiresAt: "2026-12-08T14:01:00Z", state: "expired" },
    stale: { ...approvalFixtures.grant, planDigest: `sha256:${"2".repeat(64)}`, state: "stale" },
    used: { ...approvalFixtures.grant, status: "used", state: "used", usedBy: { kind: "kickoff", runId: "R8B9E410", at: "2026-12-08T14:01:00Z" } },
    undone: { ...approvalFixtures.grant, status: "revoked", state: "revoked" },
  })[approval] ?? null : null;
  let pendingGrant;
  let expiry;
  const closeGrant = () => {
    clearTimeout(expiry);
    pendingGrant = undefined;
    changed();
  };
  // An external terminal opens a request; it lives in this fake worker, never in the panel tab or on disk.
  window.__requestApproval = () => {
    const now = Date.now();
    pendingGrant = { ...approvalFixtures.terminalRequest, openedAt: new Date(now).toISOString(), expiresAt: new Date(now + 120_000).toISOString() };
    if (approval === "long") {
      pendingGrant.action = "sendBackCard";
      pendingGrant.target = `docs/plans/${"long-path-".repeat(14)}X.md`;
      pendingGrant.detail = `Project project\nNote: Recheck  the board.\n  Compare against ${"long-unbroken-note".repeat(14)} before submission.`;
    }
    clearTimeout(expiry);
    expiry = setTimeout(closeGrant, 120_000);
    changed();
  };
  const refusal = (code, error) => ({ ok: false, code, error });
  const sessionState = () => {
    const focusedPath = "/project/settings";
    const team = { version: 1, name: "Settings team", goal: "", mode: "team", lead: { agent: "claude" }, roles: [], candidates: [] };
    const ended = (index) => ({
      terminalId: `ended-lead-${index}`, workspaceId: `other-${index}`, workspaceName: index === 1 ? "feature-login" : "feature-export", path: `/project/other-${index}`,
      projectId: "project",
      teamTitle: index === 1 ? "Login team" : "Export team", source: "inline", team, configured: "team", override: null, locked: "team", effective: "team",
      state: "done", ended: true, createdAt: new Date(Date.parse("2026-12-08T10:00:00Z") + index * 3_600_000).toISOString(), roles: [], members: [],
      pendingBrief: null, run: null, runCount: 0,
    });
    const focused = focus === "none" ? null : {
      workspaceId: focus, name: focus, branch: "main", path: focus === "main" ? focusedPath : `/project/${focus}`,
      projectId: focus === "other" ? "other-project" : "project", projectPath: focus === "other" ? "/project/other" : focusedPath,
      projectName: focus === "other" ? "Other" : "Settings", projectKind: "git", agents: [],
    };
    const scopedLeads = [1, 2, 3].map((index) => ({
      ...ended(index), terminalId: `lead-${index}`, ended: false, state: "working",
      teamTitle: ["Main team", "Worktree team", "Other team"][index - 1],
      path: [focusedPath, "/project/feature", "/project/other"][index - 1],
      workspaceName: ["main", "feature", "other"][index - 1],
      projectId: index === 3 ? "other-project" : "project",
    }));
    if (approval) {
      const { pendingBrief } = approvalFixtures;
      return {
        focused, leads: approval === "long" ? [] : [{ ...scopedLeads[0], pendingBrief: { ...pendingBrief, plan: { ...pendingBrief.plan, phase } } }],
        planners: [], projects: [{ id: "project", name: "Settings", path: focusedPath, kind: "git" }], presets: [],
        settings: { directive: false, defaultTeam: "" }, pluginReady: { cli: true, problems: [] },
      };
    }
    return {
      focused,
      leads: session === "all-ended" ? [ended(1), ended(2)] : session === "scope" || session === "scope-paged" ? scopedLeads : session === "sibling" ? [scopedLeads[1]] : [],
      planners: [], projects: session === "scope" || session === "scope-paged" || session === "sibling" ? [{ id: "project", name: "Settings", path: focusedPath, kind: "git" }, { id: "other-project", name: "Other", path: "/project/other", kind: "git" }] : [], presets: [], settings: { directive: false, defaultTeam: "" },
      pluginReady: { cli: true, problems: [] },
    };
  };
  const archiveRows = () => rows ??= archiveFixtures();
  const archivePage = async (input) => {
    archiveRequests.push({ ...input });
    const { scope, status, limit, cursor } = input;
    const offset = [undefined, "fixture-middle", "fixture-tail"].indexOf(cursor) * 50;
    if (scope !== "all" || status !== "closed" || limit !== 50 || offset < 0) throw new Error("fake orca: invalid History page request");
    if (archive === "loading") return new Promise(() => {});
    if ((archive === "hold-next" || archive === "hold-error") && offset === 50) {
      // Real keyboard input releases the pending page after the verifier captures Load more disabled.
      await new Promise((resolve) => {
        const release = (event) => {
          if (event.key.toLowerCase() !== "g") return;
          window.removeEventListener("keydown", release);
          resolve();
        };
        window.addEventListener("keydown", release);
      });
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (archive === "hold-error" && offset === 50) throw new Error("the old page failed");
    if (archive === "initial-error" && archiveRequests.length === 1) throw new Error("the worker did not answer.");
    if (archive === "next-error" && offset === 50 && archiveRequests.filter((request) => request.cursor === cursor).length === 1) {
      throw new Error("the next page did not answer.");
    }
    const entries = archiveRows().filter((entry) => !input.projectId || entry.projectId === input.projectId);
    return { entries: entries.slice(offset, offset + limit), total: entries.length, nextCursor: offset + limit < entries.length ? offset === 0 ? "fixture-middle" : "fixture-tail" : null };
  };

  const archiveDetail = (id) => {
    const row = archiveRows().find((entry) => entry.id === id);
    if (!row) return null;
    const { tasks, members, ...fields } = row;
    return { ...fixtures["outcome-archived"], ...fields, tasks: [], members: [], posts: [], events: [], claims: [], batches: [], derivedOutcome: row.outcome };
  };
  window.orca = Object.freeze({
    api: { major: 1, minor: 0 },
    locale: "en-US",
    host: { call: async () => ({}), has: () => false },
    plugin: {
      request: async (name, input) => {
        if (name === "api.panelScope") {
          if (typeof input.allProjects === "boolean") localStorage.setItem("fake.panelScope", String(input.allProjects));
          return localStorage.getItem("fake.panelScope") === "true";
        }
        if (name === "api.runs") return archivePage(input);
        if (name === "api.state" && (session || approval)) return sessionState();
        if (name === "api.pendingGrants") return pendingGrant ? [pendingGrant] : [];
        if (name === "api.denyGrantRequest") {
          if (input.requestId !== pendingGrant?.requestId) return refusal("GRANT_REQUEST_EXPIRED", "This request expired.");
          closeGrant();
          return { ok: true };
        }
        if (approval) {
          const { plan } = approvalFixtures.pendingBrief;
          if (name === "api.approvalFor") {
            if (!grant || input.planPath !== grant.scope.planPath || input.phase !== grant.scope.phase || input.projectId !== grant.scope.repo) return null;
            return grant?.state === "granted" && Date.parse(grant.expiresAt) <= Date.now() ? { ...grant, state: "expired" } : grant;
          }
          if (name === "api.grantApproval") {
            if ((input.projectId !== undefined && input.projectId !== "project") || (input.planPath !== undefined && input.planPath !== plan.path)
              || (input.phase !== undefined && input.phase !== phase)) {
              return refusal("APPROVAL_SCOPE_MISMATCH", "The approval is for a different target. Review the current target and approve again.");
            }
            if (input.terminalId !== "lead-1" || input.expectedDigest !== plan.digest || approval === "error") {
              return refusal("GRANT_DIGEST_STALE", "The plan changed. Review the current plan and approve again.");
            }
            grant = { ...approvalFixtures.grant, scope: { repo: "project", planPath: plan.path, phase }, grantedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() };
            changed();
            return { ok: true, record: grant };
          }
          if (name === "api.undoApproval" || name === "api.revokeApproval") {
            if (grant?.id !== input.approvalId || grant.state !== "granted") return refusal("APPROVAL_NOT_FOUND", "This approval cannot be withdrawn.");
            grant = { ...grant, state: "revoked", status: "revoked" };
            changed();
            return { ok: true, record: grant };
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 60));
        if (name === "api.state" && stateOf) {
          const state = stateOf(fixtures[runId]);
          return { ...state, leads: state.leads.map((lead) => ({ projectId: state.focused?.projectId ?? null, ...lead })) };
        }
        if (name === "api.runDetail") {
          if (input.runId.startsWith("RARC")) return archiveDetail(input.runId);
          return fixtures[input.runId] ? JSON.parse(JSON.stringify(fixtures[input.runId])) : null;
        }
        if (name === "api.openReport") {
          if (archive === "workspace-missing" && input.runId === "RARC003") return { ok: false, error: "This run's workspace no longer exists." };
          if (!fixtures[input.runId] && !archiveRows().some((entry) => entry.id === input.runId)) return { ok: false, error: "Run not found." };
          const report = new URL("run-harness.html", location.href);
          report.searchParams.set("run", input.runId);
          report.searchParams.set("theme", theme);
          location.assign(report.href);
          return { ok: true };
        }
        if (name === "api.focus") { window.__focused.push(input.terminalId); return { ok: true }; }
        throw new Error(`fake orca: no handler for ${name}`);
      },
      on: (event, listener) => {
        if (event === "changed") changeListeners.add(listener);
        return { dispose() { changeListeners.delete(listener); } };
      },
    },
    on: (event, callback) => {
      if (event === "workspace.changed") focusChanged = callback;
      return { dispose() {} };
    },
    document: {
      get: async () => ({ version: 1, readOnly: false, content: { kind: "text", text: params.get("doc") ?? JSON.stringify({ agentTeamRun: runId, note: "Opens the Conductor run report." }) } }),
      onDidChange: () => ({ dispose() {} }),
      applyEdit: async () => { throw new Error("the run report must not edit its document"); },
    },
  });
})();
