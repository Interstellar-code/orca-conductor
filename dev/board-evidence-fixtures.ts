import { UI_APPROVALS_FIXTURES } from "../tests/fixtures/approvals-view";
import type { ApprovalsView } from "../src/shared/views";
import type { ActivityPage, ActivityQuery, ActivityRow, RunEvidenceView, UiCheckView } from "../src/shared/board-views";

export function evidenceActivityPage(input: ActivityQuery): ActivityPage {
  const item = { id: "W000052", label: "#52", title: "Dark mode for the settings page" };
  const labels = ["Screenshots deleted for #52", "UI check passed by exit code", "UI check passed · 9 screenshots", "UI check sent back to ui", "UI check waits for you"];
  const rows = labels.map((text, index): ActivityRow => {
    const kind = index === 2 || index === 3 ? "you" : "conductor";
    return { id: `2026-12-00000${5 - index}`, at: `2026-12-08T16:5${8 - index}:00Z`, kind, filter: kind,
      text, meta: "#52 · UI check", actor: kind === "you" ? "user" : "conductor", itemId: item.id, itemLabel: item.label,
      runId: "first", target: { tab: "runs", run: "first" } };
  }).filter(row => (!input.filter || input.filter === "all" || input.filter === row.filter) && (!input.itemId || input.itemId === item.id));
  return { rows: input.before ? [] : rows.slice(0, input.limit), nextBefore: null, count: input.itemId ? rows.length : null, item: input.itemId === item.id ? item : null };
}

export function runEvidenceFixture(scene: string, runId: string): RunEvidenceView {
  const view: RunEvidenceView = { checks: [], deletedOn: null, deletedPeriod: null, problem: null, canOpen: true, canReveal: true };
  if (!scene.startsWith("evidence") || scene === "evidence-none") return view;
  if (scene.endsWith("-error")) return { ...view, problem: "Could not read this run's evidence" };
  if (scene === "evidence-reveal-unavailable") view.canReveal = false;
  if (scene === "evidence-open-unavailable") view.canOpen = false;
  const deleted = scene.endsWith("-deleted");
  const retired = scene.includes("-retired");
  const media = UI_APPROVALS_FIXTURES["ui-check"].cards[0].evidence!;
  const row: UiCheckView = {
    runId, taskId: "T3", check: 1, retired, verdict: "sent-back", by: "user", historicalCount: 9,
    items: deleted ? [] : media.items.map(item => ({ ...item, check: 1 })),
    total: deleted ? 0 : 9, recording: deleted ? null : media.recording,
  };
  if (deleted) Object.assign(view, { deletedOn: "14 Jan", deletedPeriod: "30" });
  if (retired && !scene.endsWith("-verdict")) {
    view.checks.push({ ...row, verdict: null, by: null, historicalCount: null });
    if (deleted) view.checks.push({ ...row, taskId: "T4" });
  } else {
    view.checks.push(row);
    if (scene.endsWith("-sent-back")) {
      for (const [taskId, check, id] of [["T3", 2, "E5"], ["T4", 1, "E6"]] as const) {
        view.checks.push({ ...row, taskId, check, verdict: "passed", by: check === 2 ? "user" : "exit-code",
          items: [{ id, label: "Appearance saved", step: 1, check, failed: false }],
          total: 1, historicalCount: 1, recording: null });
      }
    }
  }
  return view;
}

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
  const light = id === "E1" || id === "E6";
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
