import { evidenceApprovals, evidencePng, runEvidenceFixture } from "./board-evidence-fixtures";

export function fakeEvidence(scene) {
  const requests = window.__evidenceRequests = [];
  const approvals = evidenceApprovals(scene);
  let failed = false;
  if (approvals) Date.now = () => Date.parse(approvals.at);
  return {
    approvals,
    request(name, input) {
      if (/^api\.(evidence|runEvidence|openApprovalLink|approveCard|sendBackCard|openConductorPanel|settingsReview|cancelSettingsReview)/.test(name)) requests.push({ name, input });
      switch (name) {
        case "api.runEvidence": {
          if (scene === "evidence-run-loading") return new Promise(() => {});
          const result = runEvidenceFixture(failed ? "evidence-run" : scene, input.runId);
          if (result.problem) failed = true;
          return result;
        }
        case "api.evidenceCapabilities": return { canOpen: scene !== "ui-check-unavailable", canReveal: false };
        case "api.evidenceImage": {
          if (scene === "ui-check-loading") return new Promise(() => {});
          if (input.id === "shot2") {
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
