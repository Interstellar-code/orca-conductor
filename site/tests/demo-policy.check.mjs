// Run after `npm run demo:build`: node --test tests/demo-policy.check.mjs
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { guarded, reworded } from "../src/demo/guard.mjs";
import { ALLOWED, decide, INSTALLED_ONLY } from "../src/demo/policy.mjs";

const site = new URL("../", import.meta.url);
const read = (path) => readFile(new URL(path, site), "utf8");
const screens = ["sidebar", "board"];

// The whole list, so that a new name is a decision made here as well.
const READS = {
  sidebar: ["state", "boardProjects", "boardRuns", "runs", "factorySummary", "factoryStatus", "workstreams", "events",
    "approvals", "pendingGrants", "boardTakenOver", "intakeStatus", "intakePending", "teamFiles", "stopReady",
    "boardInboxItems", "decisions", "evidenceCapabilities", "evidenceImage", "readJevSetupHint", "jevStatus",
    "approveCard", "sendBackCard", "undoLast", "panelScope"],
  board: ["state", "boardProjects", "boardRoute", "factorySummary", "factoryStatus", "factorySettings", "capacity", "limits",
    "bulkFactoryBusy", "boardOverview", "intakeStatus", "intakePending", "intakeIssues", "routeTargets", "boardGithubUrl",
    "approvals", "boardTakenOver", "flows", "workstreams", "teamFiles", "presets", "skills", "workstreamEditContext",
    "workstreamImpact", "boardTeams", "boardTeamRead", "capabilityCatalog", "installedAgents", "agentModels", "commands",
    "boardRuns", "boardRunDetail", "runCommandStatus", "canReviewStop", "boardActivity", "runs", "digest",
    "archiveRuns", "archiveDetail", "fallbackChains", "notifications", "digestRows", "intakeAutomations", "routing",
    "archiveRetention", "uitest", "boardInboxItems", "decisions", "runEvidence", "evidenceImage", "jevStatus", "panelScope", "boardOverviewTip"],
};
const BY_INPUT = {
  sidebar: ["settingsReview", "workstreamReview", "inboxReview", "bulkFactoryReview", "pendingCommandRun"],
  board: ["boardInbox", "workstreamDraft"],
};

test("the allowlist holds exactly the known names", () => {
  for (const screen of screens) {
    assert.deepEqual(Object.keys(ALLOWED[screen]).sort(), [...READS[screen], ...BY_INPUT[screen]].map((name) => `api.${name}`).sort());
    for (const name of READS[screen]) assert.equal(decide(screen, `api.${name}`, { projectId: "web" }), "allow", `${screen} ${name}`);
  }
});

test("a request that opens, launches, saves, deletes, runs or rescans is refused on both screens", () => {
  for (const name of ["openReport", "runDetail", "openBoardTeam", "settingsOpenFile", "openRunWorktree", "openWorktree", "openTeamFile", "openApprovalLink",
    "skillsRescan", "start", "adopt", "focus", "setMode", "endSession", "savePreset", "updatePreset", "deletePreset", "boardTeamSave",
    "boardTeamDelete", "saveWorkstream", "deleteWorkstream", "answerWorkstream", "answerSettingsReview", "cancelSettingsReview",
    "answerInbox", "answerBulkFactory", "proposeBulkFactory", "pause", "resume", "stopRun", "confirmStopCleanup", "confirmBrief",
    "confirmBriefCard", "retryCard", "takeOverCard", "answerDecision", "routeCard", "returnToFactory", "grantApproval", "undoApproval",
    "revokeApproval", "denyGrantRequest", "requestCommandRun", "cancelCommandRun", "commandRunNow", "proposeRunCommand",
    "reviewStopInConductor", "archiveReopen", "archiveFollowUp", "archiveExport"]) {
    for (const screen of screens) {
      for (const input of [undefined, {}, { projectId: "web" }]) assert.equal(decide(screen, `api.${name}`, input), "installed-only", `${screen} ${name}`);
    }
  }
});

test("a decision on a card is allowed only in the sidebar", () => {
  for (const name of ["approveCard", "sendBackCard", "undoLast"]) assert.equal(decide("board", `api.${name}`, { cardId: "x" }), "installed-only");
});

test("names that read and write are decided by their input", () => {
  for (const action of ["checkAdd", "checkSend"]) {
    assert.equal(decide("board", "api.boardInbox", { action, projectId: "web" }), "allow");
    assert.equal(decide("sidebar", "api.boardInbox", { action, projectId: "web" }), "installed-only");
  }
  for (const action of ["add", "send", "resume", "sweep", "discardAdd", "setAsideSend", "acknowledgeSend", "reviewDuplicate", "toString", undefined]) {
    for (const screen of screens) assert.equal(decide(screen, "api.boardInbox", { action, projectId: "web" }), "installed-only", `${screen} ${action}`);
  }
  for (const action of ["read", "store", "discard"]) assert.equal(decide("board", "api.workstreamDraft", { action }), "allow");
  for (const input of [undefined, {}, { action: "save" }]) assert.equal(decide("board", "api.workstreamDraft", input), "installed-only");
  for (const name of ["settingsReview", "workstreamReview", "inboxReview", "bulkFactoryReview", "pendingCommandRun"]) {
    assert.equal(decide("sidebar", `api.${name}`, {}), "allow", name);
    assert.equal(decide("sidebar", `api.${name}`, { projectId: "web" }), "installed-only", name);
    assert.equal(decide("board", `api.${name}`, {}), "installed-only", name);
    assert.equal(decide("board", `api.${name}`, { projectId: "web", patches: [] }), "installed-only", name);
  }
  for (const screen of screens) for (const input of [{}, { allProjects: true }]) assert.equal(decide(screen, "api.panelScope", input), "allow");
  for (const input of [{}, { dismissed: true }]) assert.equal(decide("board", "api.boardOverviewTip", input), "allow");
});

test("the two requests that move between the screens belong to one screen each", () => {
  assert.equal(decide("sidebar", "api.openBoard", { projectId: "project" }), "open-board");
  assert.equal(decide("board", "api.openBoard", { projectId: "web" }), "installed-only");
  assert.equal(decide("board", "api.openConductorPanel", {}), "show-sidebar");
  assert.equal(decide("sidebar", "api.openConductorPanel", {}), "installed-only");
});

test("an unknown name or screen is refused", () => {
  for (const name of ["api.somethingNew", "state", "toString", "constructor", "__proto__", "", undefined]) {
    for (const screen of screens) assert.equal(decide(screen, name, {}), "installed-only", String(name));
  }
  assert.equal(decide("constructor", "api.state", {}), "installed-only");
});

test("the guard refuses at once, tells the page, and never reaches the sample data", async () => {
  const reached = [];
  const told = [];
  const orca = {
    on() {}, shell: { openExternal: async (url) => { reached.push(url); return { opened: true }; } },
    plugin: { on() {}, request: async (name) => { reached.push(name); return { ok: true }; } },
  };
  const page = { refused: (name) => told.push(name), openBoard: () => ({ ok: true }), showSidebar: () => null };
  const board = guarded(orca, "board", { page: () => page });
  const saving = board.plugin.request("api.boardTeamSave", {});
  assert.deepEqual(told, ["api.boardTeamSave"], "reported before the promise settles");
  await assert.rejects(saving, { message: INSTALLED_ONLY });
  await assert.rejects(board.shell.openExternal("https://example.com"), { message: INSTALLED_ONLY });
  await assert.rejects(board.host.call("workspace.open"), { message: INSTALLED_ONLY });
  assert.equal(await board.plugin.request("api.openConductorPanel", {}), null);
  assert.deepEqual(reached, []);
  assert.deepEqual(await board.plugin.request("api.limits", {}), { ok: true });

  const alone = guarded(orca, "sidebar", { page: () => null });
  await assert.rejects(alone.plugin.request("api.openBoard", {}), { message: INSTALLED_ONLY });
  await assert.rejects(guarded(orca, "board", { page: () => null }).plugin.request("api.openConductorPanel", {}), { message: INSTALLED_ONLY });
  assert.deepEqual(reached, ["api.limits"]);
});

test("a sample decision does not claim to be saved", () => {
  const approved = "Sample approved. Nothing was saved.";
  assert.deepEqual(reworded({ ok: true, message: "Approval saved.", last: { actionId: "a", message: "Approval saved." } }),
    { ok: true, message: approved, last: { actionId: "a", message: approved } });
  assert.equal(reworded({ cards: [], last: { message: "Sent back with your note." } }).last.message, "Sample sent back. Nothing was saved.");
  assert.deepEqual(reworded([1]), [1]);
  assert.equal(reworded(null), null);
});

test("the sample data script runs without arguments", async () => {
  const source = await read("scripts/build-demo.mjs");
  assert.equal(source.match(/^node\(fixtures\);$/gm)?.length, 1);
  assert.equal(source.match(/\bnode\(fixtures\b/g).length, 1);
  assert.doesNotMatch(source, /real-runs/);
});

test("in both pages the clock comes first and the guard stands between the fake Orca and the screen", async () => {
  for (const [name, fake] of [["panel.html", '<script src="fake-orca.js" data-run="outcome-active"></script>'], ["board.html", "window.__boardFixture="]]) {
    const page = await read(`public/demo-app/${name}`);
    const at = (text) => {
      assert.equal(page.split(text).length, 2, `${name}: "${text}" once`);
      return page.indexOf(text);
    };
    const clock = page.indexOf("<script>");
    assert.ok(page.slice(clock, clock + 120).includes('R.parse("2026-12-08T17:00:00Z")'), `${name}: clock first`);
    assert.equal(page.search(/<script\b/), clock);
    at('<meta name="robots" content="noindex">');
    const guard = at('<script data-demo="guard">');
    assert.ok(clock < at(fake) && page.indexOf(fake) < guard, `${name}: fake before guard`);
    // The screen's own code is the only script after the guard. Closing tags inside scripts are escaped, so they count scripts.
    const end = page.indexOf("</script>", guard) + "</script>".length;
    const rest = page.slice(end);
    assert.equal(rest.split("</script>").length - 1, 1, `${name}: one script after the guard`);
    assert.ok(rest.includes("getElementById(\"root\")"), `${name}: the screen's code after the guard`);
    assert.ok(!page.slice(0, guard).includes("getElementById(\"root\")).render"), `${name}: no screen code before the guard`);
  }
});
