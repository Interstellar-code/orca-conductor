import { validateSettingsPatches } from "../src/shared/board-settings";
import { uiFixture, uiSettings } from "./board-uitest-fixtures";

export function fakeBoardUiTest(scene, base, changed) {
  const requests = window.__uitestRequests = [];
  let view = { ...base, settings: uiSettings(scene, base.settings) };
  let pending;
  let failure = scene === "uitest-save-fails";
  let unreadable = scene === "uitest-error";
  let loading = scene === "uitest-loading";
  window.__answerUiTest = outcome => {
    if (!pending) throw new Error("No pending UI testing proposal");
    const { resolve, settings } = pending;
    pending = null;
    if (outcome !== "approved") return resolve({ ok: false, error: { message: `Review ${outcome}. Nothing was saved.` } });
    view = { ...view, settings, revision: crypto.randomUUID() };
    resolve({ ok: true, revision: view.revision });
    changed();
  };
  return (name, input) => {
    if (name === "api.uitest") {
      if (loading) { loading = false; return new Promise(resolve => { window.__loadUiTest = () => resolve(uiFixture(scene, view.settings)); }); }
      if (unreadable) { unreadable = false; throw new Error("Team files unavailable."); }
      return uiFixture(scene, view.settings);
    }
    if (name === "api.settingsReview") requests.push(input);
    if (window.__settingsWorker) return;
    if (name === "api.factorySettings") return view;
    if (name === "api.commands") {
      if (scene === "uitest-read-fails") throw new Error("Commands unavailable");
      return { ...view, commands: view.settings.commands };
    }
    if (name === "api.cancelSettingsReview") { window.__answerUiTest("cancelled"); return { ok: true }; }
    if (name !== "api.settingsReview" || !input.patches) return;
    if (failure) { failure = false; return { ok: false, error: { message: "Could not write factory.json." } }; }
    const result = validateSettingsPatches(view.settings, input.patches);
    if (!result.ok || view.revision !== input.revision || pending) throw new Error("Invalid or stale settings proposal.");
    return new Promise(resolve => { pending = { resolve, settings: result.settings }; });
  };
}
