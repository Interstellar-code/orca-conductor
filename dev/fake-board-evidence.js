import { evidenceActivityPage, evidenceApprovals, evidencePng, runEvidenceFixture } from "./board-evidence-fixtures";

export function fakeEvidence(scene) {
  const requests = window.__evidenceRequests = [];
  const approvals = evidenceApprovals(scene);
  const archive = scene.startsWith("archive-evidence");
  let cancel;
  let failed = false;
  if (approvals) Date.now = () => Date.parse(approvals.at);
  return {
    approvals,
    archive,
    configure(view) {
      if (!archive || !view.ok) return view;
      const policy = view.settings.archive;
      policy.keepDays = scene.endsWith("-warning") ? 30 : 90;
      if (!scene.endsWith("-keep")) policy.evidence = scene.endsWith("-warning") ? "90" : "30";
      return view;
    },
    preview(policy) {
      const evidencePeriod = policy.evidence ?? "keep";
      const fail = scene === "archive-evidence-estimate-fails" && !failed;
      if (fail) failed = true;
      return { evidencePeriod, recordingAvailable: scene !== "archive-evidence-no-recording",
        evidence: !archive || evidencePeriod === "keep" || fail ? null : { runs: 4, bytes: 210000000 },
        evidenceError: fail ? "The evidence index could not be read." : null,
        runsRemovedFirst: scene === "archive-evidence-warning" ? 30 : null };
    },
    request(name, input) {
      if (/^api\.(evidence|runEvidence|archiveDetail|archiveRetention|boardActivity|openApprovalLink|approveCard|sendBackCard|openConductorPanel|settingsReview|cancelSettingsReview)/.test(name)) requests.push({ name, input });
      if (window.__uiCheckWorker && ["api.openConductorPanel", "api.approvals", "api.openApprovalLink", "api.approveCard", "api.sendBackCard"].includes(name)) {
        return window.__uiCheckWorker(name, input);
      }
      if (window.__evidenceWorker && ["api.evidenceCapabilities", "api.evidenceOpen", "api.evidenceReveal"].includes(name)) {
        return window.__evidenceWorker(name, input);
      }
      switch (name) {
        case "api.boardActivity":
          if (scene === "ui-check-rows") return evidenceActivityPage(input);
          break;
        case "api.settingsReview":
          if (!archive || window.__settingsWorker) break;
          if (scene === "archive-evidence-save-fails") throw new Error("The settings could not be saved.");
          return new Promise((_, reject) => { cancel = () => reject(new Error("Review cancelled. Nothing was saved.")); });
        case "api.cancelSettingsReview":
          if (cancel) { cancel(); cancel = undefined; return null; }
          break;
        case "api.runEvidence": {
          if (scene === "evidence-run-loading") return new Promise(() => {});
          const result = runEvidenceFixture(failed ? "evidence-run" : scene, input.runId);
          if (result.problem) failed = true;
          return result;
        }
        case "api.evidenceCapabilities": return { canOpen: scene !== "ui-check-unavailable", canReveal: false };
        case "api.evidenceImage": {
          if (scene === "ui-check-loading") return new Promise(() => {});
          if (input.id === "E2") {
            if (scene === "ui-check-missing") return { ok: false, reason: "missing" };
            if (scene === "ui-check-too-large") return { ok: false, reason: "too-large" };
            if (scene === "ui-check-load-fails" && !failed) {
              failed = true;
              return { ok: false, reason: "read-failed" };
            }
          }
          const dataUrl = evidencePng(input.id);
          return { ok: true, mime: "image/png", dataUrl, bytes: atob(dataUrl.split(",")[1]).length };
        }
        case "api.evidenceOpen": return scene === "ui-check-open-fails" ? { ok: false, error: "No application available." } : { ok: true };
        case "api.evidenceReveal": return scene === "evidence-export-fails" ? { ok: false, error: "Finder could not reveal this folder." } : { ok: true };
        case "api.openApprovalLink":
          if (approvals && input.kind === "run-report") return { ok: true };
          break;
        case "api.approveCard":
        case "api.sendBackCard":
          if (scene === "ui-check-refused") return { ok: false, error: "stale", message: "This card has changed. Check it again." };
          break;
      }
    },
  };
}
