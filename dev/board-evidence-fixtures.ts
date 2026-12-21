import { UI_APPROVALS_FIXTURES } from "../tests/fixtures/approvals-view";
import type { ApprovalsView } from "../src/shared/views";

export function evidenceApprovals(scene: string): ApprovalsView | undefined {
  if (!scene.startsWith("ui-check") || scene === "ui-check-rows") return;
  const view = structuredClone(UI_APPROVALS_FIXTURES[scene === "ui-check-sidebar" ? scene : "ui-check"]);
  const card = view.cards[0];
  const media = card.evidence!;
  if (scene === "ui-check-none") card.evidence = null;
  if (scene === "ui-check-count-only") media.items = [];
  if (scene === "ui-check-few") {
    media.items = media.items.slice(0, 2);
    media.total = 2;
    media.failedStep = null;
    card.summary = "The tester checked both themes in Settings › Appearance.";
  }
  if (["ui-check-count-only", "ui-check-no-recording", "ui-check-few"].includes(scene)) media.recording = null;
  if (scene === "ui-check-failed-step") media.total = 3;
  return view;
}

/** Small raster fixtures generated in memory in both browser harnesses. */
export function evidencePng(id: string) {
  const canvas = document.createElement("canvas");
  canvas.width = 224;
  canvas.height = 140;
  const ctx = canvas.getContext("2d")!;
  const light = id.endsWith("1");
  ctx.fillStyle = light ? "#f6f7fa" : "#1c2028";
  ctx.fillRect(0, 0, 224, 140);
  ctx.fillStyle = light ? "#dce0ea" : "#303844";
  ctx.fillRect(0, 0, 50, 140);
  ctx.fillRect(62, 48, 150, 34);
  ctx.fillRect(62, 94, 150, 24);
  ctx.fillStyle = light ? "#162133" : "#f4f6fa";
  ctx.font = "bold 18px system-ui";
  ctx.fillText("Appearance", 62, 30);
  ctx.font = "14px system-ui";
  ctx.fillText("Dark theme", 70, 70);
  ctx.fillStyle = light ? "#8591a4" : "#5c8ce1";
  ctx.fillRect(168, 58, 34, 15);
  ctx.fillStyle = "white";
  ctx.fillRect(light ? 170 : 187, 60, 12, 11);
  if (id.endsWith("3")) {
    ctx.strokeStyle = "#e5484d";
    ctx.lineWidth = 3;
    ctx.strokeRect(156, 50, 53, 30);
  }
  return canvas.toDataURL();
}
