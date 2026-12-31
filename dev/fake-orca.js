// A stand-in for Orca's frame API (window.orca) for the static harnesses: ?run=<id>&theme=dark|light.
// Theme colors are Orca's own (out/renderer client CSS); run fixtures come from dev/fixtures.js, shifted in time so the
// newest event happened a few seconds ago and the diagram shows live flows.
(function () {
  const params = new URLSearchParams(location.search);
  const workstreamReview = params.get("review") === "workstream";
  const settingsReview = params.get("review") === "settings";
  const commandReview = params.get("review") === "command";
  const sampleCommand = (commandReview || settingsReview && params.has("command")) && !window.__settingsWorker && !window.__commandsWorker;
  const boardProject = !sampleCommand && (commandReview || workstreamReview || (settingsReview && !params.has("demo")));
  window.__commandRequests = [];
  let answered = false;
  let runReviewRequestId = "preview";
  let runReviewCommand = null;
  const commandLine = "  printf '%s\\n' \"build 'one'\"\n  npm run unit  \n";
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
    if (id.startsWith("factory-") || id.startsWith("run-skills") || id.startsWith("limit-") || id.startsWith("runcmd-") || (id.startsWith("outcome-") && run.status === "closed")) continue;
    const newest = Math.max(Date.parse(run.updatedAt), ...run.events.map((event) => Date.parse(event.at)));
    fixtures[id] = shift(run, Date.now() - ago - newest);
  }
  const fixtureId = params.get("run") || document.currentScript?.dataset.run || Object.keys(fixtures)[0];
  if (fixtureId.startsWith("evidence-run")) {
    const source = fixtureId === "evidence-run" ? "outcome-active" : "outcome-done";
    fixtures[fixtureId] = { ...fixtures[source], id: fixtureId };
  }
  const runCommandData = window.__RUN_COMMAND_FIXTURES;
  const runCommandKey = params.get("scenario") ?? fixtureId;
  const runCommandScene = runCommandData && Object.hasOwn(runCommandData.scenes, runCommandKey)
    ? runCommandData.scenes[runCommandKey] : null;
  if (runCommandScene) Date.now = () => Date.parse(runCommandData.now);
  const runPreview = commandReview ? runCommandScene?.review : null;
  const runId = runCommandScene ? fixtures[fixtureId]?.id ?? fixtureId : fixtureId;
  if (fixtureId !== runId) fixtures[runId] = fixtures[fixtureId];
  let stateOf;
  window.__setPanelRun = (project) => { stateOf = project; };
  window.__focused = [];
  let focus = "main";
  let focusChanged = () => {};
  window.__setFocus = (value) => { focus = value; focusChanged(); };



  // Session tab scenarios: ?session=none (no leads) or ?session=all-ended (ended leads in other worktrees only).
  const session = params.get("session");
  const approval = params.get("approval");
  const sidebar = params.get("sidebar");
  const sideReadout = params.get("scenario") === "side-overview-jev";
  const overview = params.get("overview") ?? (params.get("scenario")?.startsWith("side-overview-") ? "board" : null);
  const overviewFixtures = window.__OVERVIEW_FIXTURES;
  const quietBanner = overview === "quiet-banner" || sidebar === "quiet-banner";
  const overviewQuiet = !overview || overview === "quiet" || overview === "starting-direct";
  const factoryLine = sidebar === "runs-factory-line";
  const factoryCase = params.get("factoryCase");
  const checksId = "factory-round-2-checks";
  const detailRequests = [];
  window.__runDetailRequests = detailRequests;
  window.__boardOpenRequests = [];
  let checksSettled = false;
  let checksFault = factoryCase === "initial-error";
  let checksHold;
  const sidebarFixtures = window.__SIDEBAR_FIXTURES;
  const baseSidebarRows = sidebar ? sidebarFixtures.runs : [];
  const primaryRow = baseSidebarRows.find((row) => row.id === "outcome-active");
  const siblingRow = baseSidebarRows.find((row) => row.id === "sidebar-sibling");
  const otherRow = baseSidebarRows.find((row) => row.id === "sidebar-other");
  const secondRow = primaryRow && { ...primaryRow, id: "sidebar-second-run", title: "Second team's run", leadAgentId: "sidebar-second" };
  const firstFactoryRow = baseSidebarRows.find((row) => row.id === "factory-dark");
  const sidebarRows = baseSidebarRows.filter((row) => {
    if (row.status === "closed") return true;
    if (["runs-none", "shell-stubs", "shell-badges"].includes(sidebar)) return false;
    if (sidebar === "runs-ended-pinned" && row === primaryRow) return false;
    if (sidebar === "runs-pin-only") return row === primaryRow;
    if (sidebar === "runs-other-only") return row === primaryRow || row === siblingRow;
    return row !== siblingRow || sidebar === "runs-all";
  });
  if (factoryLine) {
    const samples = sidebarFixtures.factoryLineRows;
    const checks = samples.find((row) => row.id === checksId);
    sidebarRows.splice(0, sidebarRows.length, primaryRow, ...samples.filter((row) => row.id !== "factory-long-names" || factoryCase === "long"));
    sidebarRows.push(
      { ...checks, id: "factory-wrong-visit", factory: { ...checks.factory, itemLabel: "#99", itemTitle: "Old checks visit" } },
      { ...checks, id: "factory-other-project", projectId: "other-project", projectName: "support", factory: { ...checks.factory, itemLabel: "#88", itemTitle: "Other project checks" } },
    );
    if (factoryCase === "transition") {
      const index = sidebarRows.indexOf(checks);
      sidebarRows[index] = { ...checks, status: "active", endedAt: null, outcome: null, outcomeBy: null, endReason: null,
        factory: { ...checks.factory, waitingOn: null }, members: { ...checks.members, working: 1 } };
    }
    if (factoryCase === "cutoff") {
      sidebarRows[0] = { ...primaryRow, factory: { ...checks.factory, waitingOn: null } };
      for (const [kind, example] of [["active", samples[0]], ["checks", checks]]) {
        for (let rank = 1; rank <= 101; rank++) {
          const label = `${kind} ${rank}`;
          sidebarRows.push({
            ...example, id: `factory-${kind}-${rank}`, title: label,
            createdAt: new Date(Date.parse("2026-12-08T16:00:00Z") - rank * 60_000).toISOString(),
            factory: { ...example.factory, itemId: label, itemLabel: "", itemTitle: "" },
          });
        }
      }
    }
  }
  if (sidebar === "runs-other-only") {
    window.__startFactoryFixtureRun = () => sidebarRows.push(firstFactoryRow);
  }
  if (overview?.startsWith("direct-")) {
    sidebarRows.push(primaryRow, firstFactoryRow);
    if (overview === "direct-many") {
      sidebarRows.push({ ...otherRow, createdAt: "2026-12-08T16:00:00Z" }, ...Array.from({ length: 5 }, (_, i) => ({
        ...siblingRow, id: `direct-example-${i}`, title: `Review draft ${i + 1}`,
        createdAt: new Date(Date.parse(primaryRow.createdAt) - (i + 1) * 60_000).toISOString(),
      })));
    }
  }
  let startingDirect = overview === "starting-direct";
  if (startingDirect) window.__recordDirectRun = () => {
    sidebarRows.push({ ...primaryRow, title: "Review infrastructure", leadAgentId: "starting-direct",
      members: { ...primaryRow.members, attention: 0 } });
    startingDirect = false;
  };
  if (sidebar === "runs-multi-lead") sidebarRows.push(secondRow);
  if (sidebar === "runs-factory") {
    sidebarRows.push(...Array.from({ length: 51 }, (_, index) => ({
      ...primaryRow, id: `sidebar-cursor-${index + 1}`, title: `Ad hoc run ${index + 1}`,
      leadAgentId: `sidebar-cursor-lead-${index + 1}`,
      createdAt: new Date(Date.parse(primaryRow.createdAt) - (index + 1) * 60_000).toISOString(),
    })));
    sidebarRows.push({
      ...firstFactoryRow, id: "factory-later", title: "#199 Later page factory match", leadAgentId: "factory-later-lead",
      createdAt: "2026-12-08T12:00:00Z",
      factory: { ...firstFactoryRow.factory, itemId: "item-199", itemLabel: "#199", itemTitle: "Later page factory match" },
    });
  }
  if (sidebar === "runs-row-states") {
    sidebarRows.push(
      { ...firstFactoryRow, id: "sidebar-needs", members: { total: 2, working: 1, attention: 1, failed: 0 }, factory: { ...firstFactoryRow.factory, itemId: "item-needs", itemLabel: "#201", itemTitle: "Review keyboard navigation" } },
      { ...firstFactoryRow, id: "sidebar-idle", members: { total: 1, working: 0, attention: 0, failed: 0 }, factory: { ...firstFactoryRow.factory, itemId: "item-idle", itemLabel: "#202", itemTitle: "Review sidebar keyboard shortcuts and navigation when the workspace has a very long name" } },
    );
  }
  let sidebarBadgeRows = [];
  window.__setSidebarBadgeCount = (count) => {
    sidebarBadgeRows = Array.from({ length: count }, (_, index) => ({
      ...primaryRow, id: `sidebar-badge-${index + 1}`, title: `Badge run ${index + 1}`, leadAgentId: `sidebar-badge-lead-${index + 1}`,
    }));
  };
  if (sidebar === "shell-badges") window.__setSidebarBadgeCount(120);
  const sidebarRequests = [];
  const sidebarActions = [];
  window.__runsRequests = sidebarRequests;
  window.__sidebarActions = sidebarActions;
  const sidebarFaults = new Set();
  const launched = [];
  const endedLeads = new Set();
  const stoppedRuns = new Map();
  let releaseStop;
  let releaseStopRead;
  window.__releaseStop = () => releaseStop?.();
  window.__releaseStopRead = () => releaseStopRead?.();
  let confirmed = false;
  const modes = new Map();
  let releaseLaunch;
  window.__releaseSidebarLaunch = () => releaseLaunch?.();
  let releaseState;
  let stateHold;
  window.__holdSidebarState = () => { stateHold = new Promise((resolve) => { releaseState = resolve; }); };
  window.__releaseSidebarState = () => { stateHold = undefined; releaseState?.(); };
  if (sidebar && params.get("state") === "held") window.__holdSidebarState();
  const approvalFixtures = window.__APPROVAL_FIXTURES;
  let phase = approval === "unphased" ? null : approvalFixtures?.pendingBrief.plan.phase;
  // Change the worker's pending scope without delivering the panel's refresh yet.
  window.__advanceApprovalPhase = () => { phase = 2; };
  const changeListeners = new Set();
  let holdApprovalChanges = false;
  const changed = () => {
    if (!holdApprovalChanges) for (const listener of changeListeners) listener({ runs: [] });
  };
  window.__settleFactoryChecks = () => {
    checksSettled = true;
    changed();
  };
  window.__failFactoryChecks = () => {
    checksFault = true;
    changed();
  };
  window.__holdFactoryChecks = () => {
    let release;
    const wait = new Promise((resolve) => { release = resolve; });
    checksHold = { wait, release };
  };
  window.__releaseFactoryChecks = () => {
    const hold = checksHold;
    checksHold = undefined;
    hold?.release();
  };
  const closedSidebarLeads = new Map();
  const closedRun = (run, endedAt) => ({ ...run, status: "closed", updatedAt: endedAt, endedAt, endReason: "lead-closed", outcome: "done", outcomeBy: "plugin" });
  window.__endSidebarLead = (terminalId) => { endedLeads.add(terminalId); changed(); };
  window.__closeSidebarLead = (terminalId) => {
    const endedAt = new Date().toISOString();
    closedSidebarLeads.set(terminalId, endedAt);
    const index = sidebarRows.findIndex((row) => row.leadAgentId === terminalId && row.status === "active");
    if (index !== -1) {
      const row = sidebarRows[index];
      sidebarRows[index] = { ...closedRun(row, endedAt), members: { ...row.members, working: 0, attention: 0 } };
    }
    changed();
  };
  const spentGrant = approval && { ...approvalFixtures.grant, status: "used", state: "used",
    usedBy: { kind: "kickoff", runId: "R8B9E410", at: "2026-12-08T14:01:00Z" } };
  let grant = approval ? ({
    granted: approvalFixtures.grant,
    expired: { ...approvalFixtures.grant, expiresAt: "2026-12-08T14:01:00Z", state: "expired" },
    stale: { ...approvalFixtures.grant, planDigest: `sha256:${"2".repeat(64)}`, state: "stale" },
    used: spentGrant,
    "kickoff-failed": { ...spentGrant, kickoffStatus: "failed" },
    "kickoff-pending": { ...spentGrant, kickoffStatus: "pending" },
    undone: { ...approvalFixtures.grant, status: "revoked", state: "revoked" },
    "other-workspace": { ...approvalFixtures.grant, scope: { ...approvalFixtures.grant.scope, workspaceId: "another-workspace" } },
  })[approval] ?? null : null;
  // Detached from panel mounts: this namespace models one synthetic worker lifetime.
  const pendingRequests = new Map();
  const workerId = crypto.randomUUID();
  let grantSequence = 0;
  let grantReadHold;
  const approvalRequests = [];
  window.__approvalRequests = approvalRequests;
  window.__approvalWorker = () => ({ workerId, requestIds: [...pendingRequests.keys()] });
  window.__holdApprovalChanges = (hold) => { holdApprovalChanges = hold; };
  window.__holdGrantReads = () => {
    let release;
    const wait = new Promise((resolve) => { release = resolve; });
    grantReadHold = { wait, release };
  };
  window.__releaseGrantReads = () => {
    const held = grantReadHold;
    grantReadHold = undefined;
    held?.release();
  };
  const closeGrant = (id) => {
    const pending = pendingRequests.get(id);
    if (!pending) return;
    clearTimeout(pending.timer);
    pendingRequests.delete(id);
    changed();
  };
  // An external terminal opens a synthetic request. Expose identifiers, never the challenge digits.
  window.__requestApproval = ({ action, target, detail, expiresIn = 120_000 } = {}) => {
    const now = Date.now();
    const sample = approvalFixtures.terminalRequest;
    const ordinal = ++grantSequence;
    const requestId = `${sample.requestId}-${workerId}-${ordinal}`;
    const long = approval === "long" || params.get("grant") === "long";
    const request = { ...sample, requestId,
      action: action ?? (long ? "sendBackCard" : sample.action),
      target: target ?? (long ? `docs/plans/${"long-path-".repeat(14)}X.md` : sample.target),
      detail: detail ?? (long ? `Project project\nNote: Recheck  the board.\n  Compare against ${"long-unbroken-note".repeat(14)} before submission.` : sample.detail),
      openedAt: new Date(now).toISOString(), expiresAt: new Date(now + expiresIn).toISOString(),
    };
    if (ordinal > 1) request.code = String(482913 + ordinal - 1).slice(-6);
    pendingRequests.set(requestId, { request, timer: setTimeout(() => closeGrant(requestId), Math.max(0, expiresIn)) });
    changed();
    return requestId;
  };
  const grantScenario = params.get("grant") ?? (overview === "combined-header" ? "open" : null);
  if (["open", "two", "long", "expired"].includes(grantScenario)) {
    window.__requestApproval({ action: "sendBackCard", target: grantScenario === "long" ? undefined : "Dark mode toggle",
      detail: grantScenario === "long" ? undefined : "Project project\nNote: Recheck the board.",
      expiresIn: grantScenario === "expired" ? -1 : grantScenario === "two" ? 30_000 : 120_000 });
    if (grantScenario === "two") window.__requestApproval({ action: "resume", target: "Support", detail: "Project other-project", expiresIn: 70_000 });
  }
  const refusal = (code, error) => ({ ok: false, code, error });
  const jev = jevHarness.fakeBoardJev(params.get("scenario") ?? "", boardProject ? "web" : "project", changed);
  const approvalsFixtures = window.__APPROVALS_FIXTURES;
  const approvalsScenario = params.get("approvals") ?? "worker:empty";
  const [approvalsFamily, fixtureKey] = approvalsScenario.startsWith("ui-check") ? ["worker", approvalsScenario] : approvalsScenario.split(":");
  const evidence = evidenceHarness.fakeEvidence(fixtureId.startsWith("evidence-run") ? fixtureId : fixtureKey ?? "");
  if (fixtureKey?.startsWith("ui-check")) approvalsFixtures.worker[fixtureKey] = evidence.approvals;
  const scenarioKey = ["filteredUI", "summary"].includes(fixtureKey) ? "factory" : fixtureKey === "skill-missing" ? "skillMissing" : fixtureKey;
  const overviewCards = overviewQuiet ? [] : overviewFixtures.cards;
  if (sideReadout) {
    overviewCards.find(card => card.kind === "plan-gate").advice = { point: "plan", answer: "approve", score: 0.82, text: "Approve", note: null, eventId: "plan" };
    overviewCards.find(card => card.kind === "ui-check").advice = { point: "uicheck", answer: "pass", score: 0.71,
      text: "Jev leans pass (0.71) but needs 0.85", note: null, eventId: "ui-check" };
  }
  const disabledCard = (card) => ({ ...card, actions: card.actions.map((action) => ({ ...action, enabled: false, why: "This action is no longer available." })) });
  const targets = overview === "targets" || overview === "actionable-cap";
  const approvalDataset = overview && !params.has("approvals") ? { ...approvalsFixtures.worker.empty, cards: [
    ...(targets ? Array.from({ length: 50 }, (_, index) => ({
      ...disabledCard(overviewCards[1]), id: `disabled-${index}`, title: `Older read-only card ${index + 1}`,
      since: "2026-12-07T18:00:00Z",
    })) : []),
    ...overviewCards.map((card, index) => overview === "long-text" && index === 1 ? { ...card, title: `${card.title} ${"longtitle".repeat(26)}` } : card),
  ] } : approvalsFixtures?.[approvalsFamily]?.[scenarioKey] ?? approvalsFixtures?.worker.empty;
  const fail = params.get("fail");
  const open = params.get("open");
  const droppedCards = new Map();
  const disabledCards = new Set();
  window.__disableOverviewCard = (id) => disabledCards.add(id);
  window.__removeOverviewCard = (id) => droppedCards.set(id, true);
  const approvalFaults = new Map();
  let lastApproval = approvalDataset?.last ?? null;
  let lastProject = approvalDataset?.scope.projectId;
  let takeover;
  let actionSequence = 0;
  let approvalReadHold;
  window.__setApprovalFault = (kind, fault) => {
    if (fault) approvalFaults.set(kind, fault);
    else approvalFaults.delete(kind);
    changed();
  };
  window.__holdApprovalReads = (kind = "list", id) => {
    let release;
    const wait = new Promise((resolve) => { release = resolve; });
    approvalReadHold = { kind, id, wait, release };
  };
  window.__releaseApprovalReads = () => {
    const held = approvalReadHold;
    approvalReadHold = undefined;
    held?.release();
  };
  window.__limitsRequests = [];
  const limitsApproval = ["retry-on", "retry-plain", "retry-refused", "out-of-credits", "agent-off", "held-for-you"].includes(fixtureKey);
  const filterOf = (card) => card.kind === "ui-check" ? "ui" : card.kind === "escalation" || card.kind === "held" ? "escalations" : "plans";
  const actionable = (card) => card.actions.some(({ enabled }) => enabled);
  const scopeOf = ({ projectId, allProjects, workspacePath }) => {
    if (workspacePath !== undefined || (allProjects ? projectId !== undefined : !["project", "other-project"].includes(projectId))) {
      throw new Error("fake orca: expected an explicit approvals project selector");
    }
    return { projectId: allProjects ? null : projectId, allProjects: allProjects === true, reason: null };
  };
  const hostProjectId = (id, fixtureProjectId) => id === fixtureProjectId ? "project" : id;
  const cardsFor = (dataset, fixtureProjectId) => {
    let cards = dataset.cards;
    if (open === "long" && cards.length) cards = [{ ...cards[0], title: `${cards[0].title} · ${"Long approval title ".repeat(9).trim()}` }, ...cards.slice(1)];
    if (open === "command" && cards.length) cards = cards.map((card) => card.continuation ? { ...card,
      continuation: { kind: "command", workstream: "development", block: "publish", label: "Development › Publish" },
    } : card);
    if (open === "off-page" || open === "51") {
      const plan = approvalsFixtures.worker.releaseTeam.cards[0];
      cards = Array.from({ length: 51 }, (_, index) => {
        const rank = index + 1;
        const waitingSeconds = 7200 - rank * 60;
        return { ...plan, id: `page-card-${rank}`, revision: `page-revision-${rank}`, title: `Release candidate ${rank}`,
          since: new Date(Date.parse(dataset.at) - waitingSeconds * 1000).toISOString(), waitingSeconds,
        };
      });
    }
    if (open === "alternate-project") {
      const sample = approvalsFixtures.worker.decisionRoute.cards[0];
      cards = [...cards, { ...sample, id: "alternate-project-card", project: { id: "other-project", name: "support", path: "/project/other" } }];
    }
    for (const [id, removed] of droppedCards) {
      cards = removed ? cards.filter((card) => card.id !== id) : cards.some((card) => card.id === id) ? cards : [...cards, approvalsFixtures.worker.factory.cards.find((card) => card.id === id)].filter(Boolean);
    }
    return cards.map((card) => {
      if (disabledCards.has(card.id)) card = disabledCard(card);
      return card.project.id === fixtureProjectId ? { ...card, project: { id: "project", name: "web", path: "/project/settings" } } : card;
    });
  };
  const orderCards = (a, b) => a.since.localeCompare(b.since) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const approvalCounts = (cards, counts, memberPlans) => {
    const byKind = Object.fromEntries(Object.keys(counts.byKind).map((kind) => [kind, 0]));
    const byFilter = { all: 0, plans: 0, ui: 0, escalations: 0 };
    const actionableByKind = { ...byKind };
    const actionableByFilter = { ...byFilter };
    let oldestSince = null;
    for (const card of cards) {
      const filter = filterOf(card);
      byKind[card.kind]++;
      byFilter[filter]++;
      byFilter.all++;
      if (!actionable(card)) continue;
      actionableByKind[card.kind]++;
      actionableByFilter[filter]++;
      actionableByFilter.all++;
      oldestSince ??= card.since;
    }
    return { ...counts, byKind, byFilter, actionableByKind, actionableByFilter, oldestSince,
      escalated: byKind.escalation, waitingOnYou: actionableByFilter.all,
      waitingOnLeads: memberPlans.reduce((total, run) => total + run.counts.waiting, 0),
    };
  };
  // Each response is resolved in its original selector before any simulated transport delay.
  const approvalsFor = (query, dataset, fixtureProjectId = approvalsFixtures.projectId) => {
    const scope = scopeOf(query);
    const { cardId, filter = "all", limit = 50, actionableOnly = false, comingUpLimit = 5 } = query;
    const cards = cardsFor(dataset, fixtureProjectId).filter((card) => scope.allProjects || card.project.id === scope.projectId).sort(orderCards);
    const primaryScope = scope.allProjects || scope.projectId === hostProjectId(dataset.scope.projectId, fixtureProjectId);
    const memberPlans = primaryScope ? dataset.memberPlans : [];
    const currentLast = dataset === approvalDataset ? lastApproval : dataset.last;
    const activeProject = dataset === approvalDataset ? lastProject : dataset.scope.projectId;
    return {
      ...dataset, scope, filter, memberPlans,
      cards: cards.filter((card) => (cardId === undefined || card.id === cardId) &&
        (filter === "all" || filterOf(card) === filter) && (!actionableOnly || actionable(card))).slice(0, Math.min(200, Math.max(1, limit))),
      counts: approvalCounts(cards, primaryScope ? dataset.counts : approvalsFixtures.worker.empty.counts, memberPlans),
      last: scope.allProjects || scope.projectId === hostProjectId(activeProject, fixtureProjectId) ? currentLast : null,
      comingUp: primaryScope ? { ...dataset.comingUp, entries: dataset.comingUp.entries.slice(0, comingUpLimit) } : { entries: [], total: 0 },
    };
  };
  const readApprovals = async (input) => {
    const kind = input.cardId ? "lookup" : input.limit === 1 ? "badge" : "list";
    const view = approvalsFor(input, approvalDataset);
    const fault = approvalFaults.get(kind) ?? fail;
    const held = approvalReadHold;
    if (held?.kind === kind && (held.id === undefined || held.id === input.cardId)) await held.wait;
    if (fault === "reject" || fault === `${kind}-error`) throw new Error(`The approval ${kind} did not answer.`);
    if (fault === "wrong-scope" || fault === `${kind}-wrong-scope`) return { ...view, scope: { ...view.scope, allProjects: !view.scope.allProjects } };
    if (fault === "incomplete" || fault === `${kind}-incomplete` || fault === "incomplete-empty") {
      return { ...view, cards: fault === "incomplete-empty" ? [] : view.cards, problems: ["#142: the approval snapshot could not be read."] };
    }
    return view;
  };
  let returnedWork = false;
  const queueRefusal = (error, message) => ({ ok: false, error, message });
  const queueAction = {
    confirmBriefCard: "confirm-brief", approveCard: "approve", sendBackCard: "send-back", retryCard: "retry", takeOverCard: "take-over",
    answerDecision: (input) => input.answer === "yes" ? "answer-yes" : input.answer === "no" ? "answer-no" : null, routeCard: "route", undoLast: null,
  };
  const exactCard = (input) => {
    const card = approvalsFor({ ...input, filter: "all", limit: 1 }, approvalDataset).cards[0];
    if (!card) return queueRefusal("gone", "This approval card is not waiting in the selected projects.");
    if (card.revision !== input.revision) return queueRefusal("stale", "This approval card changed. Review it again.");
    return { ok: true, card };
  };
  const commitApproval = async (name, input) => {
    const view = approvalsFor(input, approvalDataset);
    const fault = approvalFaults.get("action") ?? fail;
    const messages = {
      stale: "The card changed before this request. Review the refreshed state.",
      gone: "This card is no longer waiting.",
      "note-required": "Send back requires a note.",
      unsupported: "The worker does not support this action.",
      "not-owner": "This panel could not verify the owner.",
      final: "Build already started this block.",
      "grant-failed": "The grant could not be issued.",
      "host-failed": "Orca refused the owner operation.",
      failed: "The worker could not finish the owner operation.",
    };
    if (Object.hasOwn(messages, fault)) return queueRefusal(fault, messages[fault]);
    const held = approvalReadHold;
    if (held?.kind === "action") await held.wait;
    if (name === "undoLast") {
      if (!view.last?.undoable || view.last.actionId !== input.actionId) return queueRefusal("final", "This action is no longer available to undo.");
      droppedCards.set(view.last.cardId, false);
      lastApproval = null;
      changed();
      if (fault === "lost") throw new Error("The response was lost.");
      if (fault === "audit-pending") return { ok: true, message: "Gate action undone; some activity records are still pending",
        last: { ...view.last, actionId: "undo-1", message: "Gate action undone", undoable: false, undoUntil: null } };
      return { ok: true, message: "Approval undone.", last: null };
    }
    const resolved = exactCard(input);
    if (!resolved.ok) return resolved;
    const { card } = resolved;
    const action = typeof queueAction[name] === "function" ? queueAction[name](input) : queueAction[name];
    if (!card.actions.some(({ name, enabled }) => enabled && name === action)) return queueRefusal("unsupported", "The requested action is not available on this card.");
    if (limitsApproval && name === "retryCard") {
      if (input.model !== (card.retryModel ?? undefined)) return queueRefusal("unsupported", "The requested model does not match the card.");
      if (fixtureKey === "retry-refused") return queueRefusal("host-failed", "Orca refused to start Opus 5.5. The item is still waiting.");
    }
    if (name === "sendBackCard" && !input.note?.trim()) return queueRefusal("note-required", "Send back requires a note.");
    if (name === "routeCard" && !card.route?.choices.some(({ workstream, block }) =>
      input.destination?.workstream === workstream && input.destination?.block === block)) return queueRefusal("unsupported", "That route is unavailable.");
    droppedCards.set(card.id, true);
    lastProject = card.project.id;
    const undoable = card.kind !== "ui-check" && ["approveCard", "sendBackCard"].includes(name);
    const message = {
      confirmBriefCard: "Brief confirmed.", approveCard: "Approval saved.", sendBackCard: "Sent back with your note.",
      retryCard: "Retry requested.", takeOverCard: "You took over the worktree.", answerDecision: "Decision recorded.", routeCard: "Route saved.",
    }[name];
    const fields = name === "takeOverCard" ? {
      worktreePath: card.worktreePath ?? "/project/worktrees/take-over", workspaceId: "take-over-workspace",
    } : {};
    lastApproval = { actionId: `action-${++actionSequence}`, cardId: card.id, at: approvalDataset.at, message,
      undoable, undoUntil: undoable ? "next-block-start" : null, ...fields };
    if (name === "takeOverCard") takeover = fields;
    changed();
    if (fault === "audit-pending") return { ok: true, message: `${message} Some activity records are still pending.`, last: lastApproval };
    if (name === "confirmBriefCard") await window.__notifyBoardConfirmation?.();
    if (fault === "lost") throw new Error("The worker committed the action but the response was lost.");
    return { ok: true, message, last: lastApproval, ...fields,
      ...(name === "confirmBriefCard" && { briefConfirmation: { saved: true, notified: fault !== "brief-partial", started: fault !== "brief-partial" } }),
      ...(name === "takeOverCard" && fault === "cleanup-partial" && { cleanupFailures: ["A member terminal could not be closed."] }),
    };
  };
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
  const sidebarRun = (row) => {
    const run = row.id === "outcome-active" ? sidebarFixtures.active : fixtures[row.id] ?? fixtures["outcome-active"];
    return { ...run, ...row, itemId: row.factory?.itemId ?? null, tasks: run.tasks, members: run.members };
  };
  const sidebarState = async () => {
    const base = sessionState();
    const focused = sidebar === "runs-no-project" || overview === "no-project" || approvalsScenario === "worker:noFocusedProject" ? null : base.focused;
    const runName = params.get("run") || (sidebar === "runs-ended-pinned" ? "outcome-done" : "outcome-active");
    const row = sidebarRows.find((candidate) => candidate.id === runName);
    const detail = row ? sidebarRun(row) : fixtures[runName];
    const main = base.focused?.projectId === "project" && focus === "main";
    const leads = [];
    if (stateOf && detail) {
      const fixtureLead = stateOf(detail).leads[0];
      const lead = (terminalId, workspaceId, path, title, run, projectId = "project") => {
        const endedAt = closedSidebarLeads.get(terminalId);
        if (run && endedAt) run = { ...closedRun(run, endedAt), derivedOutcome: "done" };
        if (run && stoppedRuns.has(run.id)) run = stoppedRuns.get(run.id);
        return {
          ...fixtureLead, terminalId, workspaceId, workspaceName: workspaceId, path, teamTitle: title, projectId, run, runCount: run ? 1 : 0,
          state: run && endedAt ? "done" : fixtureLead.state, team: sidebarTeam, ended: endedLeads.has(terminalId),
          override: modes.get(terminalId) ?? null, effective: modes.get(terminalId) ?? fixtureLead.effective,
        };
      };
      const planFixture = approval && approval !== "long" ? base.leads[0] : null;
      const current = lead(planFixture?.terminalId ?? "sidebar-lead", "main", planFixture?.path ?? "/project/settings", "web",
        planFixture || sidebar === "runs-brief" ? null : fixtureLead.run, planFixture?.projectId ?? "project");
      if (planFixture) {
        current.locked = null;
        current.members = [];
        current.pendingBrief = planFixture.pendingBrief;
      } else if (sidebar === "runs-brief") {
        current.locked = null;
        current.members = [];
        current.pendingBrief = { ...sidebarFixtures.brief, confirmed };
      } else if (params.get("locked") !== "true") current.locked = null;
      if (overview === "pending-brief") {
        const mode = params.get("brief") ?? "selected";
        const pending = { ...sidebarFixtures.brief, confirmed: mode === "confirmed" };
        if (mode === "nonselected") leads.push(current);
        leads.push({ ...current, terminalId: mode === "nonselected" ? "second-brief" : current.terminalId,
          workspaceId: mode === "sibling" ? "feature" : current.workspaceId,
          ended: mode === "ended", locked: null, members: [], pendingBrief: pending });
      } else if (planFixture || !["runs-none", "runs-no-project", "shell-stubs", "shell-badges"].includes(sidebar)) leads.push(current);
      if (sidebar === "runs-multi-lead") leads.push(lead("sidebar-second", "main", "/project/settings", "Second team", stateOf(sidebarRun(secondRow)).leads[0].run));
      if (sidebar === "runs-all") {
        leads.push(lead("sidebar-sibling", "feature", "/project/feature", "web", stateOf(sidebarRun(siblingRow)).leads[0].run));
        leads.push(lead("sidebar-other", "other", "/project/other", "support", stateOf(sidebarRun(otherRow)).leads[0].run, "other-project"));
      }
      for (const launch of launched) leads.push(lead(launch.terminalId, launch.workspaceId, launch.path, "web", stateOf(launch.run).leads[0].run, launch.projectId));
    }
    const projects = [
      { id: boardProject ? "web" : "project", name: "web", path: "/project/settings", kind: "git", hostId: "fake", teams: [] },
      { id: "other-project", name: "support", path: "/project/other", kind: "git", hostId: "fake", teams: [] },
    ];
    const state = {
      ...base, leads, projects,
      planners: teamsScene === "planner-focus" ? [{
        terminalId: "team-planner", file: ".conductor/teams/review.team.json", goal: "", status: "planning", errors: [], startedAt: "2026-12-08T14:00:00Z",
      }] : [],
      presets: teamsScene === "none" ? [] : [sidebarPreset],
      pluginReady: { cli: params.get("setup") !== "problem", problems: params.get("setup") === "problem" ? ["The Conductor CLI could not be installed."] : [] },
      focused: focused && {
        ...focused,
        ...(params.get("review") === "inbox" && { projectId: "web" }),
        ...(boardProject && focus !== "other" && { projectId: "web" }),
        name: params.get("workspace") === "long" ? "feature-sidebars-with-an-intentionally-long-worktree-name-that-cannot-fit" : focused.name,
        projectName: projects.find((project) => project.id === (boardProject && focus !== "other" ? "web" : focused.projectId))?.name,
        agents: main && params.get("agents") !== "none" && !launched.some((launch) => launch.terminalId === "loose-agent")
          ? [{ terminalId: "loose-agent", title: "Explore keyboard shortcuts", agent: "claude", state: "working", role: null }] : [],
      },
    };
    if (params.get("state") === "error" && !sidebarFaults.has("state")) {
      sidebarFaults.add("state");
      throw new Error("The sidebar state did not answer.");
    }
    if (stateHold) await stateHold;
    return state;
  };
  const sidebarTeam = { version: 1, name: "web", goal: "", mode: "team", lead: { agent: "claude", model: "opus" }, roles: [], candidates: [] };
  const teamsScene = params.get("teams");
  let plannerFocusFails = teamsScene === "planner-focus";
  let teamReadError = params.get("teamRead") === "error";
  if (params.has("teamRead")) window.__setTeamReadError = (value) => { teamReadError = value; };
  let sidebarPreset = { id: "sidebar-preset", team: { ...sidebarTeam, name: "Workspace preset" }, updatedAt: "2026-12-08T14:00:00Z" };
  const mainTeamFiles = [{ file: ".conductor/teams/web.team.json", title: "web", team: sidebarTeam, errors: [] }];
  const projectTeams = new Map([
    ["/project/settings", mainTeamFiles],
    ["/project/feature", [{ file: ".conductor/teams/checks.team.json", title: "checks", team: null, errors: ["Invalid JSON in checks.team.json"] }]],
    ["/project/other", []],
  ]);
  const teamOpens = [];
  if (teamsScene === "board") window.__teamOpens = teamOpens;
  const sidebarPage = async (input) => {
    const kind = input.waitingOn === "checks" ? "checks" : input.endedAfter === undefined ? "active" : "ended";
    const badge = kind === "active" && input.limit === 1;
    sidebarRequests.push({ ...input });
    if (sidebar === "runs-loading" && !badge) return new Promise(() => {});
    if (kind === "checks") {
      if (input.scope !== "live" || input.status !== "closed") throw new Error("fake orca: invalid checks selector");
      if (factoryLine && checksHold && input.projectId === "project") await checksHold.wait;
      if (factoryLine && checksFault) {
        checksFault = false;
        throw new Error("Checks runs did not answer.");
      }
    }
    const fault = badge ? "active-badge" : kind;
    if (((sidebar === "runs-error" && kind !== "checks") ||
      (sidebar === "runs-other-only" && params.get("activeRead") === "error" && kind === "active" && !badge)) && !sidebarFaults.has(fault)) {
      sidebarFaults.add(fault);
      throw new Error(kind === "active" ? "Active runs did not answer." : "Ended runs did not answer.");
    }
    const offset = input.cursor === undefined ? 0 : Number(input.cursor);
    if (!Number.isInteger(offset) || offset < 0 || (!badge && input.limit !== 50)) throw new Error("fake orca: invalid sidebar page request");
    let source = sidebar === "shell-badges" ? sidebarRows.concat(sidebarBadgeRows) : sidebarRows;
    if (sidebar === "runs-ended-many" && kind === "ended") {
      const example = sidebarRows.find((entry) => entry.id === "outcome-done");
      source = Array.from({ length: 56 }, (_, index) => {
        const date = new Date(Date.parse(example.endedAt) - index * 60_000).toISOString();
        return { ...example, id: `sidebar-ended-${index}`, title: `Completed run ${index + 1}`, createdAt: date, updatedAt: date, endedAt: date };
      });
    }
    const boundary = input.endedAfter === undefined ? null : Date.parse(input.endedAfter);
    if (Number.isNaN(boundary)) throw new Error("fake orca: invalid endedAfter");
    const entries = source.filter((entry) =>
      (kind !== "checks" || (factoryLine && entry.factory?.waitingOn === "checks" && entry.id !== "factory-wrong-visit" && !(checksSettled && entry.id === checksId))) &&
      (!input.status || entry.status === input.status) &&
      (!input.projectId || entry.projectId === input.projectId) &&
      (input.scope !== "live" || !entry.archived) &&
      (input.scope !== "archived" || entry.archived) &&
      (boundary === null || (entry.endedAt !== null && Date.parse(entry.endedAt) >= boundary)));
    entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    const next = offset + input.limit;
    // Simulate a row repeated across two different active-list cursors.
    const start = sidebar === "runs-factory" && kind === "active" && !badge && offset === 50 ? offset - 1 : offset;
    const page = { entries: entries.slice(start, next), total: entries.length, nextCursor: next < entries.length ? String(next) : null };
    if (factoryLine && factoryCase === "transition" && kind === "active" && !badge && page.nextCursor === null) {
      const index = sidebarRows.findIndex((entry) => entry.id === checksId && entry.status === "active");
      if (index >= 0) sidebarRows[index] = sidebarFixtures.factoryLineRows.find((entry) => entry.id === checksId);
    }
    return page;
  };

  const inbox = overview ? "production" : params.get("inbox");
  const inboxFixtures = window.__INBOX_FIXTURES;
  const inboxRequests = [];
  window.__inboxRequests = inboxRequests;
  const reviewListeners = new Map();
  if (params.get("review") === "inbox") window.__wakeInboxReview = () => reviewListeners.get("inbox-review-changed")?.();
  let stopReviewPending = params.get("review") === "stop";
  window.__openStopReview = () => reviewListeners.get("stop-review")?.({ runId: otherRow.id, title: otherRow.title, project: "support", worktreePath: otherRow.projectPath });
  if (workstreamReview) window.__wakeWorkstreamReview = () => reviewListeners.get("workstream-review-changed")?.();
  window.__settingsEvent = (event, value) => reviewListeners.get(event)?.(value);
  if (params.get("review") === "factory") window.__wakeBulkFactory = () => reviewListeners.get("bulk-factory-review-changed")?.();
  let releaseInbox;
  window.__releaseInbox = () => releaseInbox?.();
  let inboxPendingReads = 0;
  let inboxFault = null;
  window.__setInboxFault = (fault) => { inboxFault = fault; };
  const inboxStatus = (projectId = "project") => ({
    manual: { enabled: inbox !== "intake-off" },
    github: {
      enabled: inbox !== "intake-off",
      readiness: inbox === "github-error" ? "failed" : "ready",
      error: inbox === "github-error" ? { code: "network", message: "GitHub discovery did not answer." } : null,
    },
    paused: inbox === "paused" || (overview !== null && pausedProjects.has(projectId)),
    pausedReason: inbox === "paused" || (overview !== null && pausedProjects.has(projectId)) ? "paused" : quietBanner && projectId === "project" ? "quiet-hours" : inbox === "intake-off" ? "intake-off" : null,
    hold: inbox === "paused" || (overview !== null && pausedProjects.has(projectId)) ? { reason: "paused", until: null }
      : quietBanner && projectId === "project" ? { reason: "quiet-hours", until: overviewFixtures.quietHold.until } : null,
    sweepMinutes: 5, lastSweepAt: inbox === "no-last" ? null : new Date(Date.now() - 60_000).toISOString(),
    nextSweepAt: new Date(Date.now() + 240_000).toISOString(), sweepResult: "ran", sweepReason: null,
  });
  const inboxRequest = async (name, input) => {
    inboxRequests.push({ name, input });
    if (!inbox) throw new Error("Intake is not available in this worker.");
    if (name === "api.intakeStatus") {
      if (inbox === "unknown") throw new Error("Intake status did not answer.");
      return input.allProjects
        ? [{ ...inboxStatus(), projectId: "project", projectName: "web" }, { ...inboxStatus("other-project"), projectId: "other-project", projectName: "support" }]
        : inboxStatus(input.projectId);
    }
    if (name === "api.intakePending") {
      if (inboxFault === "pending") { inboxFault = null; throw new Error("Pending requests did not answer."); }
      const expired = inbox === "slow" && ++inboxPendingReads === 1;
      if (expired) await new Promise((resolve) => { releaseInbox = resolve; });
      const current = inboxStatus(input.projectId);
      const row = { ...inboxFixtures.waiting.manual, createdAt: new Date(Date.now() - 90_000).toISOString() };
      const remote = { ...inboxFixtures.waiting.github };
      const blockedRow = { ...inboxFixtures.waiting.blocked, since: row.createdAt };
      const supportRow = { ...row, requestId: "I00000004", title: "Support request", projectId: "other-project", projectName: "support" };
      const supportBlocked = { ...blockedRow, title: "Support issue blocked", projectId: "other-project", projectName: "support" };
      let manual = expired ? [{ ...row, title: "Old lease request" }] : input.projectId === "other-project" ? [supportRow] : [row];
      let github = inbox === "github-error" ? [] : [remote];
      let blocked = ["blocked", "production"].includes(inbox) ? [blockedRow] : [];
      if (["blocked", "empty", "intake-off"].includes(inbox)) { manual = []; github = []; }
      if (inbox === "long") github = [{ ...remote, title: "A very long issue title that must wrap everywhere " + "unbroken".repeat(18) }];
      if (input.allProjects) {
        manual = [...manual.map((entry) => ({ ...entry, projectId: "project", projectName: "web" })), supportRow];
        github = github.map((entry) => ({ ...entry, projectId: "project", projectName: "web" }));
        blocked = [...blocked.map((entry) => ({ ...entry, projectId: "project", projectName: "web" })),
          supportBlocked, { ...blockedRow, title: "Missing project tag" }];
      }
      const count = manual.length + github.length + (inbox === "unlisted" ? 2 : 0);
      return { manual, github, blocked, count, work: count > 0, paused: current.paused, pausedReason: current.pausedReason,
        githubError: inbox === "github-error" ? current.github.error.message : null };
    }
    throw new Error(`fake orca: no Inbox handler for ${name}`);
  };
  const overviewRequests = [];
  window.__overviewRequests = overviewRequests;
  const overviewHolds = new Map();
  const overviewFaults = new Set();
  const initialPaused = ["paused", "resume-fails", "combined-header", "shortcuts", "project-switch"].includes(overview);
  const pausedProjects = new Map(initialPaused ? [["project", "2026-12-08T16:30:00Z"]] : []);
  window.__overviewChanged = changed;
  window.__holdOverview = (method, projectId) => {
    const id = overviewHolds.size ? Math.max(...overviewHolds.keys()) + 1 : 1;
    overviewHolds.set(id, { method, projectId, taken: false });
    return id;
  };
  window.__releaseOverview = (id, value) => {
    const entry = overviewHolds.get(id);
    if (!entry?.resolve) throw new Error(`Overview hold ${id} did not receive a request.`);
    overviewHolds.delete(id);
    entry.resolve(value);
  };
  const overviewRead = async (method, input, value) => {
    if (overview) overviewRequests.push({ name: `api.${method === "preview" ? "approvals" : method}`, input });
    const projectId = input.projectId ?? input.scope?.projectId;
    for (const hold of overviewHolds.values()) {
      if (hold.taken || hold.method !== method || (hold.projectId && hold.projectId !== projectId)) continue;
      hold.taken = true;
      const response = await new Promise((resolve) => { hold.resolve = resolve; });
      if (response !== undefined) return response;
      break;
    }
    if (overviewFaults.delete(method)) throw new Error(`The ${method} read did not answer.`);
    return value;
  };
  const onceHeld = new Set(overview === "loading" ? ["factorySummary", "preview", "workstreams", "events"]
    : overview === "hung-section" ? ["factorySummary"] : []);
  for (const method of onceHeld) window.__holdOverview(method);
  if (overview === "section-errors") for (const method of ["factorySummary", "preview", "workstreams", "events"]) overviewFaults.add(method);
  if (overview === "hung-section") overviewFaults.add("preview");
  if (["all-projects", "duplicate-project-teams"].includes(overview) && localStorage.getItem("fake.panelScope") === null) {
    localStorage.setItem("fake.panelScope", "true");
  }
  if (overview === "all-projects" && params.get("focus") === "none") focus = "none";
  if (overview === "activity-pages" && params.get("activityHold") === "1") window.__holdOverview("events");
  const statusOf = (projectId) => {
    const pausedSince = pausedProjects.get(projectId) ?? null;
    const hold = pausedSince ? { reason: "paused", until: null, heldCount: 2 }
      : quietBanner && projectId === "project" ? overviewFixtures.quietHold : null;
    return { ok: true, projectId, paused: pausedSince !== null, pausedSince, hold, heldCount: hold?.heldCount ?? 0,
      sweep: { state: hold ? "waiting" : "off", pausedReason: hold?.reason ?? null } };
  };
  const factoryFailure = (message) => ({ ok: false, error: { code: "state_unreadable", path: "", message } });
  const overviewEvents = overviewQuiet ? [] : overview === "long-text" ? overviewFixtures.events.map((event) => ({
    ...event, text: `${event.text} ${"longandunbroken".repeat(18)}`,
  })) : overviewFixtures.events;
  if (sideReadout) overviewEvents.unshift({ ...overviewEvents[0], id: "2026-12-000199", kind: "decision", actor: "jev",
    action: "jev-decided", text: "Plan check: docs/plan.md", data: { point: "plancheck", answerText: "docs/plan.md", score: 0.91 } });
  const activityRows = overview === "activity-pages" ? [
    ...Array.from({ length: 1000 }, (_, index) => ({ ...overviewEvents[0], id: `2026-12-${2000 - index}`,
      text: "Hidden factory event", actor: index % 2 ? "jev" : "conductor", action: index % 2 ? "shipped" : "held" })),
    ...overviewEvents,
  ] : overview === "activity-sweeps" ? [
    overviewEvents[0],
    ...Array.from({ length: 60 }, (_, index) => ({
      ...overviewEvents[0], id: `sweep-${index}`, at: new Date(Date.parse(overviewEvents[0].at) - (index + 1) * 6000).toISOString(),
      kind: "automation", action: "sweep-ran", actor: "automation", text: "Intake sweep ran", meta: "Nothing new to route",
      data: { result: "ran", claimed: 0 },
    })),
    ...overviewEvents.slice(1),
  ] : params.get("activity") === "sparse" ? [overviewEvents[0], overviewEvents[4]].filter(Boolean) : overviewEvents;
  const overviewRequest = async (method, input) => {
    const { projectId } = input;
    if (["factoryStatus", "pause", "resume"].includes(method)) {
      if (!["project", "other-project"].includes(projectId) || Object.keys(input).length !== 1) throw new Error("Expected an exact focused project.");
      if (method === "factoryStatus") {
        const value = overview === "status-unreadable" && !overviewRequests.some(({ name }) => name === "api.factoryStatus")
          ? factoryFailure("Stored state is unreadable.") : statusOf(projectId);
        return overviewRead(method, input, value);
      }
      if (!overview) throw new Error("Factory writes are not enabled in this fixture.");
      if (params.get("write") === "lost") {
        overviewRequests.push({ name: `api.${method}`, input });
        throw new Error("The control reply was lost.");
      }
      if (method === "pause" && overview === "pause-fails") return overviewRead(method, input, factoryFailure("Pause was refused."));
      if (method === "resume" && overview === "resume-fails") return overviewRead(method, input, refusal("RESUME_REFUSED", "Resume was refused."));
      if (method === "pause") pausedProjects.set(projectId, "2026-12-08T16:59:00Z");
      else pausedProjects.delete(projectId);
      return overviewRead(method, input, method === "pause" ? statusOf(projectId) : { ok: true });
    }
    if (method === "events") {
      const { scope, limit, before } = input;
      scopeOf(scope);
      const scoped = activityRows.filter((event) => scope.allProjects || event.projectId === scope.projectId);
      const start = before === undefined ? 0 : scoped.findIndex(({ id }) => id === before) + 1;
      if (before !== undefined && start === 0) throw new Error("Unknown activity cursor.");
      const events = scoped.slice(start, start + limit);
      return overviewRead(method, input, { events, nextBefore: start + limit < scoped.length ? events.at(-1).id : null });
    }
    const scope = scopeOf(input);
    if (method === "factorySummary") return overviewRead(method, input, { ...overviewFixtures.summary, scope,
      ...(overviewQuiet ? { intake: 0, inFlight: 0, shippedThisWeek: 0, escalations: 0, waitingOnYou: 0 } : {}) });
    const flows = overviewQuiet || overview === "direct-only" ? { workstreams: [], teams: [] } : structuredClone(overviewFixtures.flows);
    if (overview === "incomplete") flows.workstreams[0].blocks[0].live = null;
    if (overview === "long-text") {
      const long = "longandunbroken".repeat(18);
      flows.workstreams[0].running[0].title += ` ${long}`;
      flows.workstreams[0].running[0].stageTitle += ` ${long}`;
    }
    for (const field of ["workstreams", "teams"]) flows[field] = flows[field].filter((row) => scope.allProjects || row.projectId === scope.projectId);
    if (overview === "all-projects" && params.get("teamsPartial") && scope.allProjects) {
      flows.projectProblems = [{ projectId: "other-project", projectName: "support", message: "Could not read .conductor/teams/ (ENOTDIR)." }];
      for (const field of ["workstreams", "teams"]) flows[field] = flows[field].filter((row) => row.projectId !== "other-project");
    }
    return overviewRead(method, input, flows);
  };
  window.orca = Object.freeze({
    api: { major: 1, minor: 0 },
    locale: "en-US",
    host: { call: async () => ({}), has: () => false },
    plugin: {
      request: async (name, input) => {
        if (sidebar && name.startsWith("api.intake")) {
          return inboxRequest(name, input);
        }
        if (name === "api.inboxReview") {
          if (params.get("review") !== "inbox") return false;
          const review = await window.__readInboxReview();
          if (review) reviewListeners.get("inbox-review")?.(review);
          return !!review;
        }
        if (name === "api.answerInbox" && params.get("review") === "inbox") return window.__answerInboxReview(input);
        if (name === "api.stopReady") {
          const stop = params.get("stop");
          if (stop === "ready-error") throw new Error("Stop readiness unavailable.");
          if (stop === "ready-held") return new Promise((resolve) => { window.__releaseStopReady = () => resolve(true); });
          return stop !== null && stop !== "unavailable";
        }
        if (name === "api.stopEligibility") return params.get("stop") === "ineligible"
          ? "Team lead: No terminal identity was recorded at launch." : true;
        if (name === "api.readStopReview") {
          if (stopReviewPending) {
            stopReviewPending = false;
            reviewListeners.get("stop-review")?.({ runId: otherRow.id, title: otherRow.title, project: "support", worktreePath: otherRow.projectPath });
          }
          return null;
        }
        if (name === "api.readJevSetupHint") return null;
        if (name === "api.pendingCommandRun" || name === "api.commandRunNow") {
          window.__commandRequests.push({ name, input });
          if (window.__commandsWorker) return window.__commandsWorker(name, input);
          if (commandReview && window.__settingsWorker) return window.__settingsWorker(name, input);
          if (commandReview && runCommandScene) {
            if (name === "api.pendingCommandRun") return runPreview && !answered && runCommandKey !== "runcmd-expired" ? {
              ...runPreview, ...(runReviewCommand && { name: runReviewCommand.name, line: runReviewCommand.line, scope: runReviewCommand.scope, timeoutMinutes: runReviewCommand.timeoutMinutes }),
              projectId: "project", requestId: runReviewRequestId, token: "fixture", expiresAt: Date.now() + 60000,
            } : null;
            if (!runPreview || answered || runCommandKey === "runcmd-expired" || input.token !== "fixture" || input.projectId !== "project" || input.requestId !== runReviewRequestId) {
              return { ok: false, code: "expired", error: "Approval expired. Request it again." };
            }
            answered = true;
            if (input.approve && ["runcmd-held", "runcmd-stale", "runcmd-disabled-untrusted"].includes(runCommandKey)) {
              const code = runCommandKey.slice("runcmd-".length);
              return { ok: false, code, error: code };
            }
            return input.approve ? { ok: true, invocationId: runReviewRequestId } : { ok: true, declined: true };
          }
          if (name === "api.pendingCommandRun") return commandReview && !answered ? {
            projectId: "project", requestId: "preview", token: "fixture", expiresAt: Date.now() + 60000,
            cwd: "/fixtures/web", name: "Unit tests", line: commandLine, timeoutMinutes: 10, scope: null,
            resultPath: params.has("file") ? "/fixtures/private/preview/result.json" : null,
          } : null;
          if (!commandReview || answered || input.token !== "fixture" || input.requestId !== "preview") throw new Error("Review expired.");
          answered = true;
          if (params.has("refusal")) return { ok: false, code: params.get("refusal"), error: "Review expired or changed." };
          return input.approve ? { ok: true, invocationId: "preview" } : { ok: true, declined: true };
        }
        if (settingsReview && params.has("command") && !window.__settingsWorker) {
          if (name === "api.settingsReview") {
            if (answered) return false;
            reviewListeners.get("settings-review")?.({ projectId: "project", projectName: "web", root: "/fixtures/web",
              file: "/fixtures/web/.conductor/factory.json", token: "fixture", expiresAt: Date.now() + 60000,
              changes: [{ section: "Commands", label: "Command", oldValue: "npm test", newValue: commandLine }] });
            return true;
          }
          if (name === "api.answerSettingsReview") { answered = true; return null; }
        }
        if (name === "api.settingsReview" && !settingsReview) return false;
        if (settingsReview && name === "api.settingsReview") return window.__settingsWorker(name, input);
        if (settingsReview && name === "api.answerSettingsReview") return window.__settingsWorker(name, input);
        if (name === "api.workstreamReview") {
          if (!workstreamReview || focus === "other" || focus === "none" || localStorage.getItem("fake.panelScope") === "true") return false;
          const review = await window.__readWorkstreamReview();
          if (review) reviewListeners.get("workstream-review")?.(review);
          return !!review;
        }
        if (name === "api.answerWorkstream" && workstreamReview) return window.__answerWorkstreamReview(input);
        const jevReply = jev.request(name, input);
        if (jevReply !== undefined) return jevReply;
        if (boardProject && input?.projectId === "web") input = { ...input, projectId: "project" };
        if (window.__factoryReviewWorker && (name === "api.bulkFactoryReview" || name === "api.answerBulkFactory")) {
          return window.__factoryReviewWorker(name, input, focus === "other" || focus === "none" ? null : "web");
        }
        if (name === "api.bulkFactoryReview") {
          if (params.get("review") !== "factory") return false;
          const review = await window.__readBulkFactory();
          if (review) reviewListeners.get("bulk-factory-review")?.(review);
          return !!review;
        }
        if (name === "api.answerBulkFactory" && params.get("review") === "factory") return window.__answerBulkFactory(input);
        const method = name.startsWith("api.") ? name.slice(4) : "";
        const media = evidence.request(name, input);
        if (media !== undefined) return media;
        if (method === "boardTakenOver") {
          const scope = scopeOf(input);
          const mode = params.get("takenOver");
          if (mode === "read-error") throw new Error("Parked work is unavailable.");
          return { scope, rows: mode && !returnedWork && (scope.allProjects || scope.projectId === "project")
            ? [{ projectId: "project", itemId: "W42", label: "#42", title: "Fix checkout", workstream: "build", block: "review",
              parkedAt: "2026-12-08T16:00:00Z", parkedBy: "taken-over", worktreePath: "/checkout", workspaceId: null,
              seq: 7, canReturn: mode !== "disabled", why: mode === "disabled" ? "The worktree is still in use." : null,
              lands: mode === "inbox" ? "inbox" : "block" }] : [] };
        }
        if (method === "returnToFactory") {
          approvalRequests.push({ name, input });
          if (input.projectId !== "project" || input.itemId !== "W42" || input.seq !== 7 || returnedWork)
            return { ok: false, code: "STALE", error: "This item changed." };
          if (params.get("takenOver") === "refused") return { ok: false, code: "STALE", error: "This item changed." };
          returnedWork = true;
          changed();
          return { ok: true, lands: params.get("takenOver") === "inbox" ? "inbox" : "block" };
        }
        if (sidebar && (["workstreams", "events", "factoryStatus", "pause", "resume"].includes(method) ||
          (method === "factorySummary" && (overview || !params.has("approvals"))))) return overviewRequest(method, input);
        if (sidebar && method === "approvals" && input.actionableOnly && input.limit === 3) {
          if (!overview) return approvalsFor(input, approvalsFixtures.worker.empty);
          const view = await readApprovals(input);
          return overviewRead("preview", input, overview === "incomplete" ? { ...view, problems: ["Approval data is incomplete."] } : view);
        }
        if (sidebar && ["out-of-credits", "held-for-you", "escalation-stalled"].includes(fixtureKey) && window.__limitsWorker
          && ["approvals", "retryCard", "takeOverCard"].includes(method)) {
          approvalRequests.push({ name, input });
          if (method !== "approvals") window.__limitsRequests.push({ name, input });
          const result = await window.__limitsWorker(name, input, fixtureKey);
          if (method !== "approvals" && result.ok) changed();
          return result;
        }
        if (overview && (method === "approvals" || Object.hasOwn(queueAction, method))) overviewRequests.push({ name, input });
        if (method === "approvals" || method === "factorySummary" || method === "openApprovalLink" || method === "openWorktree"
          || method === "pendingGrants" || method === "denyGrantRequest" || Object.hasOwn(queueAction, method)) {
          approvalRequests.push({ name, input });
          if (method === "approvals") return readApprovals(input);
          if (method === "factorySummary") {
            const view = approvalsFor({ ...input, limit: 1 }, approvalDataset);
            return { ...approvalsFixtures.worker.summary, scope: view.scope, waitingOnYou: view.counts.waitingOnYou, escalations: view.counts.escalated };
          }
          if (method === "pendingGrants") {
            const snapshot = [...pendingRequests.values()].map(({ request }) => request)
              .filter(({ expiresAt }) => Date.parse(expiresAt) > Date.now());
            if (grantReadHold) await grantReadHold.wait;
            if ((approvalFaults.get("grant-read") ?? fail) === "grant-read-error") throw new Error("The terminal requests did not answer.");
            return snapshot;
          }
          if (method === "denyGrantRequest") {
            const fault = approvalFaults.get("deny") ?? fail;
            const pending = pendingRequests.get(input.requestId);
            if (!pending || Date.parse(pending.request.expiresAt) <= Date.now() || fault === "deny-refused") {
              return refusal("GRANT_REQUEST_EXPIRED", "This request expired.");
            }
            closeGrant(input.requestId);
            if (fault === "deny-lost") throw new Error("The Deny response was lost.");
            return { ok: true };
          }
          if (method === "openWorktree") {
            if (!takeover || input.workspaceId !== takeover.workspaceId || input.path !== takeover.worktreePath) {
              return { ok: false, error: "That checkout is not a workspace in Orca." };
            }
            return open === "editor-refused" ? { ok: false, error: "Orca could not open the checkout." } : { ok: true };
          }
          if (method === "openApprovalLink") {
            const result = exactCard(input);
            if (!result.ok) return result;
            const { card } = result;
            if (!card.links.some(({ kind }) => kind === input.kind)) return queueRefusal("unsupported", "This link is not available on the card.");
            if (open === "refused") return queueRefusal("host-failed", "Orca refused to open the approval link.");
            if (input.kind === "run" && card.run) return { ok: true, target: { kind: "run", runId: card.run.id } };
            if (input.kind === "item" && card.item) return { ok: true, target: { kind: "item", itemId: card.item.id } };
            return { ok: true };
          }
          if (limitsApproval && (method === "retryCard" || method === "takeOverCard")) {
            window.__limitsRequests.push({ name, input });
          }
          return commitApproval(method, input);
        }
        if (name === "api.panelScope") {
          if (typeof input.allProjects === "boolean") localStorage.setItem("fake.panelScope", String(input.allProjects));
          return localStorage.getItem("fake.panelScope") === "true";
        }
        if (name === "api.runs") return sidebarPage(input);
        if (name === "api.boardProjects") return [{ projectId: "project", name: "web" }, { projectId: "other-project", name: "support" }];
        if (name === "api.boardRuns") {
          if (overview === "direct-error" && !sidebarFaults.has("board-runs")) {
            sidebarFaults.add("board-runs");
            throw new Error("Active runs did not answer.");
          }
          const rows = sidebarRows.filter((run) => input.allProjects || run.projectId === input.projectId)
            .map((run) => ({ ...run, kind: "run", startedAt: run.createdAt,
              status: run.status === "closed" ? "ended" : run.members.attention > 0 ? "needs" : "working" }));
          if (startingDirect && (input.allProjects || input.projectId === "project")) {
            rows.push({ id: "lead:starting-direct", kind: "starting", projectId: "project", team: "Infra",
              title: "Review infrastructure", status: "needs", startedAt: "2026-12-08T16:50:00Z", endedAt: null, archived: false });
          }
          return rows;
        }
        if (sidebar) {
          if (name === "api.state") return sidebarState();
          if (name === "api.teamFiles") {
            if (teamReadError && input.root === "/project/settings") throw new Error("Could not read .conductor/teams/ (ENOTDIR).");
            if (teamsScene === "none") return [];
            return teamsScene === "board" ? projectTeams.get(input.root) ?? [] : mainTeamFiles;
          }
          if (teamsScene === "board") {
            if (name === "api.openTeamFile") {
              if (!projectTeams.get(input.root)?.some(({ file }) => file === input.file)) {
                return { ok: false, error: "No such team file in this checkout." };
              }
              teamOpens.push({ root: input.root, file: input.file });
              return { ok: true };
            }
            if (name === "api.updatePreset") {
              if (input.id !== sidebarPreset.id) return { ok: false, errors: ["No such preset."] };
              sidebarPreset = { ...sidebarPreset, team: input.team };
              changed();
              return { ok: true, preset: sidebarPreset };
            }
            if (name === "api.agentModels") return { source: "builtin", listing: false, models: [] };
          }
          if (["api.start", "api.adopt", "api.setMode", "api.confirmBrief", "api.endSession", "api.openReport", "api.focus"].includes(name)) {
            sidebarActions.push({ name, input });
          }
          if (name === "api.start" || name === "api.adopt") {
            if (params.get("launch") === "error") throw new Error("Could not launch the team.");
            if (params.get("launch") === "pending") return new Promise(() => {});
            const workspaceId = name === "api.adopt" ? input.workspaceId : input.newWorkspace?.name ?? focus;
            const terminalId = input.terminalId ?? `sidebar-launched-${launched.length + 1}`;
            const path = input.workspacePath ?? input.path ?? `/project/${workspaceId}`;
            if (params.get("launch") === "held") await new Promise((resolve) => { releaseLaunch = resolve; });
            const now = new Date().toISOString();
            const run = { ...fixtures["outcome-active"], id: `run-${terminalId}`, title: input.request || "Adopted agent", leadAgentId: terminalId, createdAt: now, updatedAt: now };
            const projectId = focus === "other" ? "other-project" : "project";
            launched.push({ terminalId, workspaceId, path, projectId, run });
            sidebarRows.push({
              ...primaryRow, id: run.id, title: run.title, leadAgentId: terminalId, createdAt: now, updatedAt: now, projectId, projectPath: path,
              projectName: projectId === "project" ? "web" : "support",
            });
            changed();
            window.__sidebarLaunchCompleted = true;
            return name === "api.adopt" ? { ok: true } : { terminalId, workspaceId, path };
          }
          if (name === "api.confirmBrief") { confirmed = true; changed(); return { ok: true, notified: true }; }
          if (name === "api.setMode") { modes.set(input.terminalId, input.mode); changed(); return { ok: true }; }
          if (name === "api.endSession" && params.get("end") === "error") throw new Error("Could not forget the session.");
          if (name === "api.endSession") { endedLeads.add(input.terminalId); changed(); return { ok: true }; }
          if (name === "api.stopRun") {
            sidebarActions.push({ name, input });
            const outcome = params.get("stop");
            if (outcome === "held") await new Promise((resolve) => { releaseStop = resolve; });
            if (outcome === "refused") return { ok: false, code: "refused", error: "The workspace binding changed." };
            if (outcome === "unknown") throw new Error("Stop reply was lost.");
            const index = sidebarRows.findIndex((row) => row.id === input.runId);
            const row = sidebarRows[index];
            if (!row || row.status !== "active") return { ok: false, code: "refused", error: "Not an active run." };
            const failed = outcome === "lost" ? [
              { kind: "terminal", name: "Team lead", reason: "Terminal exit was not confirmed." },
              { kind: "chat", name: "Reviewer", reason: "Scoped chat interruption is unavailable." },
            ] : [];
            const stopCleanup = { worktreePath: row.projectPath, closed: failed.length ? 0 : 1, failed,
              ...(failed.length && { canConfirmCleanup: true }) };
            const ended = { ...closedRun(row, new Date().toISOString()), endReason: "stopped", outcome: "cancelled",
              outcomeBy: "lead", outcomeNote: "Stopped by you", stopCleanup };
            sidebarRows[index] = ended;
            stoppedRuns.set(row.id, sidebarRun(ended));
            endedLeads.add(row.leadAgentId);
            changed();
            if (outcome === "lost") throw new Error("Stop reply was lost.");
            return { ok: true, ...stopCleanup };
          }
          if (name === "api.confirmStopCleanup") {
            sidebarActions.push({ name, input });
            const index = sidebarRows.findIndex((row) => row.id === input.runId);
            const row = sidebarRows[index];
            if (!row?.stopCleanup?.canConfirmCleanup) return { ok: false, code: "refused", error: "No incomplete cleanup." };
            const stopCleanup = { worktreePath: row.projectPath, closed: row.stopCleanup.closed, failed: [] };
            const updated = { ...row, stopCleanup };
            sidebarRows[index] = updated;
            stoppedRuns.set(row.id, sidebarRun(updated));
            changed();
            return { ok: true, ...stopCleanup };
          }
          if (name === "api.openReport" && !input.runId.startsWith("RARC")) {
            if (overview) {
              overviewRequests.push({ name, input });
              if (params.get("report") === "fail" || (input.runId !== checksId && !sidebarRows.some((row) => row.id === input.runId))) {
                return { ok: false, error: "Orca refused to open the run report." };
              }
              const report = new URL("run-harness.html", location.href);
              report.searchParams.set("run", input.runId);
              report.searchParams.set("theme", theme);
              location.assign(report.href);
              return { ok: true };
            }
            if (params.has("approvals")) approvalRequests.push({ name, input });
            return open === "report-refused" ? { ok: false, error: "Orca refused to open the run report." } : { ok: true };
          }
        }
        if (name === "api.state" && (session || approval)) return sessionState();
        if (approval) {
          const { plan } = approvalFixtures.pendingBrief;
          if (name === "api.approvalFor") {
            if (!grant || input.planPath !== grant.scope.planPath || input.phase !== grant.scope.phase || input.projectId !== grant.scope.repo) return null;
            if (grant.scope.workspaceId && input.workspaceId && grant.scope.workspaceId !== input.workspaceId) return null;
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
        if (window.__runCommandWorker && ["api.runCommandStatus", "api.runCommandMenu", "api.proposeRunCommand"].includes(name)) return window.__runCommandWorker(name, input);
        if (name === "api.runCommandStatus") {
          if (!runCommandScene && input && Object.keys(input).length === 1 && fixtures[input.runId]) return { ok: true, status: null };
          if (!runCommandScene || input?.runId !== runCommandScene.menu.runId || Object.keys(input).length !== 1) return { ok: false, error: { code: "not_found", message: "Run not found." } };
          if (runCommandKey === "runcmd-state-unavailable" || runCommandScene.read === "error") return { ok: false, error: { code: "command-state-unavailable", message: "Command state is unavailable. Restore it before running commands." } };
          if (runCommandScene.read === "loading") return new Promise(() => {});
          return { ok: true, status: runCommandScene.status };
        }
        if (name === "api.proposeRunCommand") {
          if (!input || Object.keys(input).sort().join(",") !== "commandId,expectedRevision,operationId,runId" || typeof input.commandId !== "string" || !input.commandId || typeof input.expectedRevision !== "string" || !input.expectedRevision || typeof input.operationId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.operationId)) return { ok: false, error: { code: "invalid", message: "Provide a run, command, revision and operation id only." } };
          if (!runCommandScene || input.runId !== runCommandScene.menu.runId) return { ok: false, error: { code: "not_found", message: "Run not found." } };
          if (runCommandScene.read === "loading") return new Promise(() => {});
          if (runCommandScene.read === "error") return { ok: false, error: { code: "read_failed", message: "Could not read the run." } };
          const { state, revision, commands } = runCommandScene.menu;
          const messages = { ended: "Commands run only in live runs. This run has ended.", "no-project": "This project is not available on this Mac.", "no-worktree": "This run's worktree is not there any more.", "command-state-unavailable": "Command state is unavailable. Restore it before running commands." };
          if (Object.hasOwn(messages, state)) return { ok: false, error: { code: state, message: messages[state] } };
          if (revision !== input.expectedRevision) return { ok: false, error: { code: "stale", message: "The command or run changed. Request it again." } };
          if (!commands.some(({ id }) => id === input.commandId)) return { ok: false, error: { code: "unknown-command", message: "That command is no longer in Settings › Commands." } };
          if (["runcmd-pending-approval", "runcmd-declined", "runcmd-expired"].includes(runCommandKey)) {
            runReviewRequestId = input.operationId;
            runReviewCommand = commands.find(({ id }) => id === input.commandId);
            return { ok: true, requestId: input.operationId };
          }
          return { ok: false, error: { code: "disabled-untrusted", message: "Run commands are unavailable until owner verification and recovery are supported." } };
        }
        if (name === "api.runCommandMenu") {
          if (!runCommandScene || input?.runId !== runCommandScene.menu.runId || Object.keys(input).length !== 1) return { ok: false, error: { code: "not_found", message: "Run not found." } };
          if (runCommandScene.read === "loading") return new Promise(() => {});
          if (runCommandScene.read === "error") return { ok: false, error: { code: "read_failed", message: "Could not read the run." } };
          return { ok: true, menu: runCommandScene.menu };
        }
        if (name === "api.runDetail") {
          detailRequests.push({ ...input });
          if (sidebar && params.get("stop") === "held") await new Promise((resolve) => { releaseStopRead = resolve; });
          if (sidebar && params.get("stop") === "unknown") throw new Error("Run detail did not answer.");
          const row = sidebar && sidebarRows.find(({ id }) => id === input.runId);
          const detail = stoppedRuns.get(input.runId) ?? (row ? sidebarRun(row) : fixtures[input.runId]);
          if (!detail) return null;
          if (params.has("reportLinks")) return { ...detail, boardLocator: {
            projectId: params.has("boardHarness") ? "web" : ["ready", "transport"].includes(params.get("reportLinks")) ? "project-b" : null,
            team: { title: "web", file: ".conductor/teams/web.team.json" },
            ...(detail.factory?.workstreamId && detail.factory?.blockId ? {
              where: { workstream: detail.factory.workstreamId, block: detail.factory.blockId },
            } : {}),
          } };
          if (checksSettled && input.runId === checksId) return { ...detail, factory: { ...detail.factory, waitingOn: null } };
          return JSON.parse(JSON.stringify(detail));
        }
        if (name === "api.openBoard") {
          window.__boardOpenRequests.push(input);
          // A test can answer with the worker's real handler (exposed from Node) instead of a canned result.
          if (window.__openBoardWorker) return window.__openBoardWorker(input);
          if (params.get("reportLinks") === "transport") throw new Error("Transport failed");
          const harness = params.get("boardHarness");
          if (harness && input.projectId === "web") {
            const board = new URL(harness);
            board.searchParams.set("route", JSON.stringify(input.route));
            window.open(board.href);
            return { ok: true };
          }
          if (params.get("boardOpen") === "ready") return { ok: true };
          return { ok: false, error: { code: "host_failed", path: "/project/b", message: "Board refused" } };
        }
        if (name === "api.openReport") {
          if (!fixtures[input.runId]) return { ok: false, error: "Run not found." };
          const report = new URL("run-harness.html", location.href);
          report.searchParams.set("run", input.runId);
          report.searchParams.set("theme", theme);
          location.assign(report.href);
          return { ok: true };
        }
        if (name === "api.focus") {
          if (input.terminalId === "team-planner" && plannerFocusFails) {
            plannerFocusFails = false;
            throw new Error("Terminal unavailable.");
          }
          if (window.__holdNextFocus) {
            window.__holdNextFocus = false;
            return new Promise((_, reject) => { window.__failHeldFocus = (reason) => reject(new Error(reason)); });
          }
          if (window.__focusError) throw new Error(window.__focusError);
          window.__focused.push(input.terminalId);
          return { ok: true };
        }
        throw new Error(`fake orca: no handler for ${name}`);
      },
      on: (event, listener) => {
        if (event.startsWith("inbox-review") || event.startsWith("stop-review") || event.startsWith("workstream-review") || event.startsWith("settings-review") || event.startsWith("bulk-factory-review")) {
          reviewListeners.set(event, listener);
          return { dispose() { reviewListeners.delete(event); } };
        }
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
      onDidChange: (listener) => {
        window.__openRunDocument = (id) => listener({ version: 2, readOnly: false, content: { kind: "text", text: JSON.stringify({ agentTeamRun: id }) } });
        return { dispose() {} };
      },
      applyEdit: async () => { throw new Error("the run report must not edit its document"); },
    },
  });
})();
