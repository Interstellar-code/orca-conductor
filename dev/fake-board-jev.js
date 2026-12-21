import { validateSettingsPatches } from "../src/shared/board-settings";
import { resolveDecisionPoints } from "../src/shared/factory-settings";
import { decisionRows, inboxRows, jevFixture, jevNow } from "./board-jev-fixtures";
import { APPROVALS_FIXTURES, LIMIT_APPROVALS_FIXTURES } from "../tests/fixtures/approvals-view";
import { evidenceApprovals } from "./board-evidence-fixtures";

function waiting(scenario, projectId, input) {
  const ui = scenario === "advice-ui-below";
  const escalation = scenario === "advice-escalation" || scenario === "advice-out-of-credits";
  const view = structuredClone(ui ? evidenceApprovals("ui-check") : escalation
    ? LIMIT_APPROVALS_FIXTURES[scenario === "advice-escalation" ? "retry-on" : "out-of-credits"]
    : APPROVALS_FIXTURES.approvalMissing);
  const card = view.cards[0];
  if (!ui && !escalation) Object.assign(card, APPROVALS_FIXTURES.factory.cards.find(c => c.kind === "plan-gate"));
  card.project = { ...card.project, id: projectId };
  card.advice = ui ? window.__waitingAdvice : escalation
    ? { point: "stuck", answer: "retry:Claude · Opus 5.5", score: 0.64, eventId: "retry",
      text: "Jev leans retry:Claude · Opus 5.5 (0.64) but needs 0.85", note: "Try the same task once more" }
    : { point: "plan", answer: "approve", score: 0.82, text: "Approve", note: "approve, plan matches the brief", eventId: "approve" };
  view.scope = { allProjects: !!input.allProjects, projectId: input.projectId ?? null, reason: null };
  return view;
}

export function fakeBoardJev(scenario, projectId, changed) {
  const fixture = jevFixture(scenario);
  const requests = window.__jevRequests = [];
  if (fixture.active) Date.now = () => jevNow;
  let status = fixture.status;
  let saved;
  let review;
  let statusReads = 0;
  let waitingStatus;
  let modelReads = 0;
  const refused = message => ({ ok: false, error: { message } });

  function configure(view) {
    if (!fixture.active || !view.ok || view.projectId !== projectId) return view;
    if (!saved) {
      const settings = { ...view.settings, decisions: fixture.decisions };
      if (status.model) settings.jev = { model: status.model, enabled: status.enabled };
      saved = { ...view, settings, decisions: resolveDecisionPoints(settings) };
    }
    return saved;
  }

  function validate({ projectId: target, revision, patches }) {
    if (target !== projectId || revision !== saved?.revision) return refused("Settings changed. Review them again.");
    const result = validateSettingsPatches(saved.settings, patches);
    if (!result.ok) return refused("These settings are invalid.");
    const { enabled, model } = result.settings.jev ?? {};
    if (patches.some(({ path }) => path[0] === "jev") && model !== "rules" && model) {
      const published = fixture.models.freshness === "fresh" && fixture.models.names.includes(model);
      if ((model !== status.model || enabled) && (!published || !status.keySaved || status.blocked)) return refused("The model is unavailable.");
      if (enabled && (!status.connected || model !== status.model)) return refused("Test the saved model first.");
    }
    return result;
  }

  function finish(confirm) {
    if (!review) return;
    const { input, resolve } = review;
    review = undefined;
    if (!confirm) return resolve(refused("Review cancelled. Nothing was saved."));
    const result = validate(input);
    if (!result.ok) return resolve(result);
    const { settings } = result;
    const { model, enabled = false } = settings.jev ?? {};
    const connected = model === status.model && status.connected;
    status = { ...status, model, enabled, connected, lastTest: model === status.model ? status.lastTest : undefined,
      mode: !enabled || model === "rules" ? "off" : connected ? "on" : "not-connected" };
    saved = { ...saved, revision: crypto.randomUUID(), settings, decisions: resolveDecisionPoints(settings) };
    resolve({ ok: true });
    changed();
  }
  if (fixture.active) window.__jevSidebar = { confirm: () => finish(true), decline: () => finish(false) };

  const rows = decisionRows(scenario, projectId);
  let items = inboxRows(scenario, projectId);
  const closeKey = `failed-close:${location.href}`;
  const failed = scenario === "inbox-dupe-close-fails" && sessionStorage.getItem(closeKey);
  if (failed) {
    items[0].duplicate.review = JSON.parse(failed);
    items[0].revision += 2;
  }
  const pending = { state: "pending-not-reopened", reason: null, preview: null, until: null,
    message: "Undo pending: waiting for the tester to stop. The check has not reopened." };
  if (scenario === "jev-undo-pending") rows[0].undo = pending;
  if (scenario === "jev-undo-released") rows[0].undo = { ...pending, state: "final", reason: "downstream-released",
    message: "Undo unavailable: this UI check or a later one already released dependent work or handed off the stage." };
  let failRead = ["jev-list-error", "side-page-error", "inbox-read-error"].includes(scenario);
  function owner(name, input) {
    if (window.__jevOwner) return window.__jevOwner(name, input);
    if (name === "api.undoJevDecision") {
      const row = rows.find(row => row.id === input.decisionId);
      if (!row || row.revision !== input.expectedRevision || row.undo.state !== "available") {
        return { ok: false, kind: "stale", message: "This decision changed." };
      }
      const refuse = scenario === "jev-undo-refused";
      const message = refuse ? "Undo unavailable: this item has shipped or ended." : "Decision undone.";
      row.undo = { ...pending, state: refuse ? "final" : "done", message, reason: refuse ? "shipped" : null };
      row.revision++;
      return { ok: !refuse, kind: refuse ? "final" : "ok", message };
    }
    const item = items.find(row => row.itemId === input.itemId);
    if (!item || item.revision !== input.expectedRevision) return { ok: false, code: "STALE", error: "Review changed." };
    if (scenario === "inbox-dupe-close-fails" && input.answer === "duplicate") {
      item.duplicate.review = { ...input, phase: "failed" };
      item.revision += 2;
      sessionStorage.setItem(closeKey, JSON.stringify(item.duplicate.review));
      return { ok: false, code: "REFUSED", error: "Issue close not confirmed." };
    }
    items = items.filter(row => row !== item);
    return { ok: true };
  }

  function request(name, input) {
    if (name === "api.approvals" && (scenario.startsWith("advice-") || scenario.startsWith("side-approvals-")
      || scenario === "approvals-jev-off" || scenario === "approvals-jev-history-off")) return waiting(scenario, projectId, input);
    if (["api.decisions", "api.boardInboxItems", "api.undoJevDecision", "api.duplicateAnswer"].includes(name)) {
      requests.push({ name, input });
      if (window.__jevReads && ["api.decisions", "api.boardInboxItems"].includes(name)) return window.__jevReads(name, input);
      if (name === "api.decisions") {
        if (failRead && (scenario === "jev-list-error" || scenario === "side-page-error" && input.before)) {
          failRead = false;
          throw new Error("Decision log unavailable.");
        }
        const start = Number(input.before ?? 0);
        const end = start + (input.limit ?? 100);
        return structuredClone({ enabled: status.enabled, rows: rows.slice(start, end), total: rows.length,
          nextBefore: end < rows.length ? String(end) : null, roundTrips: [],
          unreadableProjects: scenario === "jev-list-partial" ? ["other"] : [],
          counts: { day: "2026-12-08", decided: rows.length ? 5 : 0, adviceOnly: 0, sentToYou: 0, noAnswer: 0,
            undone: 0, undoable: rows.filter(row => row.undo.state === "available").length } });
      }
      if (name === "api.boardInboxItems") {
        if (failRead && scenario === "inbox-read-error") { failRead = false; throw new Error("Inbox unavailable."); }
        return structuredClone({ scope: { projectId: input.projectId ?? null, allProjects: !!input.allProjects, reason: null }, rows: items });
      }
      return owner(name, input);
    }
    if (name.startsWith("api.jev")) {
      if (name === "api.jevSetKey" && input.key !== "test-key-not-real") throw new Error("Use only the fixture key.");
      requests.push({ name, input: name === "api.jevSetKey" ? { projectId: input.projectId, operationId: input.operationId } : input });
      // Only a test binding to the real owner registry can exercise successful setup.
      if (window.__jevWorker) return window.__jevWorker(name, input);
      if (name === "api.jevStatus") {
        if (input.projectId !== projectId) return { kind: "unavailable" };
        if (scenario === "advice-loading") return waitingStatus ??= new Promise(resolve => { window.__releaseJevStatus = () => resolve(status); });
        if (scenario === "advice-error" && statusReads < 2) { statusReads++; throw new Error("Connection read failed."); }
        if (statusReads++ === 0) {
          if (scenario === "decisions-status-loading") return new Promise(resolve => { window.__releaseJevStatus = () => resolve(status); });
          if (scenario === "decisions-status-error") throw new Error("Connection read failed.");
          if (scenario === "decisions-status-unavailable") return { kind: "unavailable" };
        }
        return status;
      }
      if (name === "api.jevModels") {
        if (scenario === "decisions-models-error" && modelReads++ === 0) throw new Error("Model read failed.");
        return fixture.models;
      }
      return { ok: false, code: "GRANT_WRONG_SURFACE", error: "Not a verified panel." };
    }
    if (!fixture.active) return;
    if (name === "api.settingsReview") {
      requests.push({ name, input });
      if (window.__settingsWorker) return window.__settingsWorker(name, input);
      if (review || scenario === "decisions-save-fails") return refused("You declined in the sidebar. Nothing was saved.");
      const result = validate(input);
      if (!result.ok) return result;
      return new Promise(resolve => { review = { input, resolve }; });
    }
    if (!window.__settingsWorker && name === "api.cancelSettingsReview") { finish(false); return { ok: true }; }
    if (!window.__settingsWorker && name === "api.openConductorPanel") {
      requests.push({ name, input });
      return { ok: true };
    }
  }
  return { configure, request, route: fixture.tab ? { tab: fixture.tab } : fixture.active ? { tab: "settings", section: fixture.section } : null };
}
