import { defaultFactorySettings } from "../src/shared/factory-settings";
import { digestFixture, digestId, previousDigest } from "./board-notify-fixtures";

export function fakeBoardNotify(scenario, settingsFor) {
  let cancelReview;
  return {
    async notifications({ projectId }) {
      const view = await (window.__settingsWorker ? window.__settingsWorker("api.factorySettings", { projectId }) : settingsFor(projectId));
      const { notifications, digest, quietHours } = view.ok ? view.settings : defaultFactorySettings();
      return { ok: true, notifications, digest, quietHours };
    },
    digest({ id }) {
      if (scenario === "digest-error") return { ok: false, error: "The digest file could not be read." };
      return id === digestId && scenario !== "digest-gone" ? { ok: true, digest: digestFixture(scenario) } : { ok: false, error: "gone" };
    },
    digestRows() {
      return scenario.startsWith("digest-row-") || scenario === "digest-time-invalid" ? [previousDigest] : [];
    },
    activityRow(input) {
      return scenario === "activity-digest-row" && !input.before && !input.itemId && input.limit !== 0 && ["all", "automation"].includes(input.filter)
        ? { id: "2026-12-000099", at: previousDigest.at, kind: "automation", filter: "automation", actor: "conductor", text: "Daily digest: 3 shipped, 1 waiting",
          meta: null, itemId: null, itemLabel: null, runId: null, target: { tab: "activity", digest: digestId } }
        : null;
    },
    review(fallback) {
      if (scenario === "notifications-saving") return new Promise((resolve) => { cancelReview = resolve; });
      if (scenario === "notifications-save-fails") return { ok: false, error: { message: "Could not save factory.json: permission denied." } };
      return fallback();
    },
    cancel() {
      cancelReview?.({ ok: false, error: { message: "Review cancelled. Nothing was saved." } });
      cancelReview = undefined;
      return true;
    },
  };
}
