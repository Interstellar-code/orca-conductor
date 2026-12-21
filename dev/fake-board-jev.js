import { validateSettingsPatches } from "../src/shared/board-settings";
import { resolveDecisionPoints } from "../src/shared/factory-settings";
import { jevFixture, jevNow } from "./board-jev-fixtures";

export function fakeBoardJev(scenario, projectId, changed) {
  const fixture = jevFixture(scenario);
  const requests = window.__jevRequests = [];
  if (fixture.active) Date.now = () => jevNow;
  let status = fixture.status;
  let saved;
  let review;
  let statusReads = 0;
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

  function request(name, input) {
    if (name.startsWith("api.jev")) {
      if (name === "api.jevSetKey" && input.key !== "test-key-not-real") throw new Error("Use only the fixture key.");
      requests.push({ name, input });
      // Only a test binding to the real owner registry can exercise successful setup.
      if (window.__jevWorker) return window.__jevWorker(name, input);
      if (name === "api.jevStatus") {
        if (input.projectId !== projectId) return { kind: "unavailable" };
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
  return { configure, request, route: fixture.active ? { tab: "settings", section: fixture.section } : null };
}
