import type { BoardInboxItem } from "../src/shared/board-views";
import type { DecisionView } from "../src/shared/views";
import type { FactorySettings } from "../src/shared/factory-settings";
import type { JevModels, JevStatus } from "../src/ui/board/jev/data";

export const jevScenarios = [
  "decisions-jev-off", "decisions-needs-key", "decisions-connected", "decisions-connected-off",
  "decisions-status-loading", "decisions-status-error", "decisions-status-unavailable", "decisions-key-rejected",
  "decisions-models-expired", "decisions-models-missing", "decisions-models-error", "decisions-models-unavailable",
  "decisions-blocked-mutation", "decisions-blocked-flight", "decisions-blocked-state",
  "decisions-table-modes", "decisions-threshold-saving", "decisions-save-fails",
  "decisions-sheet-setup-unavailable", "decisions-sheet-no-principal", "decisions-sheet", "decisions-sheet-tested",
  "decisions-sheet-test-fails", "decisions-sheet-key-refused", "decisions-sheet-disconnect",
  "decisions-sheet-refresh", "decisions-sheet-refresh-refused", "decisions-sheet-recover",
  "decisions-sheet-recover-refused", "decisions-sheet-recover-stale",
  "agents-jev-line", "agents-stuck-off", "agents-stuck-advise", "agents-jev-off",
  "uitest-jev-off", "uitest-jev-live-text-only", "settings-jev-never-connected", "settings-jev-rules",
] as const;
export type JevScenario = typeof jevScenarios[number] | typeof approvalScenes[number] | typeof inboxScenes[number] | typeof readoutScenes[number];
export const jevNow = Date.parse("2026-12-08T17:00:00Z");
export const published = ["jev-1.14.0", "jev-latest"];

export const approvalScenes = [
  "advice-plan", "advice-ui-below", "advice-escalation", "advice-out-of-credits", "jev-list",
  "jev-list-empty", "jev-undo", "jev-undo-refused", "jev-list-error", "approvals-jev-off",
  "approvals-jev-history-off", "approvals-no-principal", "approvals-jev-never-connected",
  "jev-list-partial", "jev-undo-pending", "jev-undo-released", "advice-loading", "advice-error",
] as const;
export const inboxScenes = [
  "inbox-goes-to-jev", "inbox-routed-jev", "inbox-you-routed", "inbox-dupe", "inbox-dupe-close-fails",
  "inbox-no-principal", "inbox-jev-off", "inbox-jev-history-off", "inbox-dupe-jev-history-off", "inbox-read-error",
] as const;
export const sideScenes = [
  "side-approvals-jev", "side-approvals-jev-history-off", "side-approvals-no-principal",
  "side-jev-setup-unavailable", "side-jev-sheet", "side-jev-off", "side-multiple-undo",
  "side-multiple-duplicates", "side-disconnected-owner-actions", "side-page-error",
] as const;

export const readoutScenes = [
  "overview-jev", "overview-jev-popover", "overview-jev-error", "overview-jev-off",
  "overview-jev-loading", "overview-jev-empty", "overview-jev-status-error", "overview-status-error-jev-off", "ws-jev-settings-error",
  "activity-jev-pill", "activity-jev-undo", "activity-jev-undo-refused", "activity-jev-no-principal",
  "activity-jev-off", "activity-jev-history-off", "activity-jev-partial", "activity-jev-error",
  "activity-jev-pending", "activity-jev-released", "activity-jev-cleanup", "activity-jev-busy",
  "activity-jev-stale", "activity-jev-transport", "activity-jev-registry",
  "digest-jev", "digest-jev-only", "digest-jev-off", "ws-jev-node", "ws-checks-then-jev", "ws-jev-off",
  "archive-jev-rows", "archive-jev-off", "archive-jev-history-off",
  "command-judge-jev", "command-judge-jev-file", "command-chip-jev", "command-judge-jev-off", "command-chip-jev-history-off",
  "command-chip-jev-verdict-error",
  "role-start-jev", "role-start-jev-off", "side-overview-jev", "side-overview-jev-off", "jev-never-connected",
] as const;

export function roleStartFixture(scene: string) {
  return scene.startsWith("role-start-jev") ? {
    kind: "condition", check: scene.endsWith("-off") ? "jev" : "command", command: "unit", text: "Tests pass",
  } : null;
}

export function jevFixture(name: string) {
  const tab = approvalScenes.some(s => s === name) ? "approvals" : inboxScenes.some(s => s === name) ? "inbox"
    : sideScenes.some(s => s === name) ? "sidebar" : null;
  const readout = readoutScenes.some(scene => scene === name);
  const active = readout || !!tab || jevScenarios.some(scene => scene === name);
  const section = name.startsWith("agents-") ? "agents" : name.startsWith("uitest-") ? "uitest" : "decisions";
  const rules = name === "settings-jev-rules";
  const rejected = name === "decisions-key-rejected";
  const needsKey = name === "decisions-needs-key";
  const blocked = name === "decisions-blocked-state" ? "state" : name === "decisions-blocked-flight" ? "flight"
    : name === "decisions-blocked-mutation" || name.startsWith("decisions-sheet-recover") ? "mutation" : undefined;
  const keySaved = active && !needsKey && !name.endsWith("-jev-off") && !name.endsWith("-history-off") && ![
    "jev-never-connected", "approvals-jev-never-connected", "side-disconnected-owner-actions", "side-jev-sheet", "side-jev-setup-unavailable",
    "settings-jev-never-connected", "decisions-sheet", "decisions-sheet-key-refused",
    "decisions-sheet-setup-unavailable", "decisions-sheet-no-principal",
  ].includes(name);
  const missing = !keySaved || name === "decisions-models-missing" || name.startsWith("decisions-sheet-refresh") || name.startsWith("decisions-sheet-recover");
  const freshness = missing ? "missing" : name === "decisions-models-expired" ? "expired" : "fresh";
  const models: JevModels = name === "decisions-models-unavailable" ? { kind: "unavailable", names: [], freshness: "missing" }
    : { kind: "models", names: missing ? [] : published, freshness };
  const model = rules ? "rules" : !missing || needsKey || name === "side-jev-setup-unavailable" ? published[0] : undefined;
  const enabled = needsKey || (keySaved && !missing && name !== "decisions-connected-off" && !name.startsWith("decisions-sheet-"));
  const connected = keySaved && !rejected && !blocked && freshness === "fresh" && name !== "decisions-sheet-test-fails";
  const status: JevStatus = blocked === "state" ? {
    model, keySaved: false, connected: false, enabled, freshness: "missing", blocked,
    generation: undefined, lastTest: undefined, mode: enabled ? "not-connected" : "off",
  } : {
    model, keySaved, enabled, connected, freshness, blocked,
    mode: !enabled || rules ? "off" : rejected ? "key-rejected" : connected ? "on" : "not-connected",
    generation: "5ad12ff9-f379-465a-97ce-04838950a912",
    lastTest: connected ? { at: jevNow - 60000, result: { kind: "answer", choice: "blue", score: 0.91 } } : undefined,
  };
  const decisions: FactorySettings["decisions"] = {};
  if (name.startsWith("agents-") || rules) decisions.stuck = {
    threshold: 0.8, mode: name === "agents-stuck-off" ? "off" : name === "agents-stuck-advise" ? "advise" : "decide",
  };
  if (name === "decisions-table-modes" || rules) {
    decisions.dupe = { mode: "advise", threshold: 0.75, fallback: "hold" };
    decisions.exit = { mode: "off" };
    decisions.route = { mode: "decide", threshold: 0.9 };
  }
  if (name.startsWith("ws-") && readout) {
    decisions.plancheck = { mode: "decide", threshold: 0.85 };
    decisions.exit = { mode: "decide", threshold: 0.88 };
  }
  return { active, tab, section, status, models, decisions, readout };
}

export function decisionRows(scene: string, projectId: string): DecisionView[] {
  const multiple = ["side-multiple-undo", "side-disconnected-owner-actions", "side-page-error"].includes(scene);
  const length = multiple ? 101 : scene === "side-overview-jev" ? 5 : scene.startsWith("activity-jev-") && !scene.endsWith("-jev-off") ? 1
    : /^(jev-(list|undo)|approvals-(no-principal|jev-history)|side-approvals)/.test(scene)
    && scene !== "jev-list-empty" ? 29 : 0;
  return Array.from({ length }, (_, i) => {
    const swap = i === 1;
    const available = !scene.startsWith("side-approvals-jev") && (i === 0 || multiple && (i === 2 || i === 100));
    const at = jevNow - (i + 1) * 60000;
    return {
      id: `decision-${i}`, revision: 7 + i, projectId, itemId: `item-${i}`, itemLabel: `#${142 + i} Update checkout`,
      runId: null, taskId: null, point: swap ? "stuck" : "exit", pointLabel: swap ? "Stuck" : "Stage exit",
      question: swap ? "Switch models?" : "Ready to continue?", answer: swap ? "retry:sonnet" : "pass",
      answerText: swap ? "Switched ui to Sonnet 5.5 instead of waiting" : "Pass", score: swap ? 0.94 : 0.92,
      note: null, outcome: "decided", at: new Date(at).toISOString(),
      undo: available ? { state: "available", until: new Date(at + 86400000).toISOString(), reason: null,
        message: null, preview: { stopsRun: null, laterBlocks: 0 } }
        : { state: "final", reason: "passed-gate", message: "Undo unavailable: this item has passed an owner gate.", until: null, preview: null },
    };
  });
}

export function inboxRows(scene: string, projectId: string): BoardInboxItem[] {
  if (scene === "inbox-jev-off") return (["rule", "fallback"] as const).map(source => ({
    itemId: `ordinary-${source}`, projectId, label: "Manual", title: `Ordinary ${source} route`,
    route: { source, score: null, jev: null }, revision: null, flow: null, issueNumber: null,
  }));
  const multiple = ["side-multiple-duplicates", "side-disconnected-owner-actions"].includes(scene);
  const held = multiple || scene.startsWith("inbox-dupe") || scene === "inbox-no-principal";
  const owner = scene === "inbox-you-routed";
  const routed = ["inbox-routed-jev", "inbox-jev-history-off"].includes(scene);
  return Array.from({ length: multiple ? 3 : routed ? 2 : held || owner ? 1 : 0 }, (_, i) => {
    const score = owner ? 0.71 : i ? 0.92 : 0.91;
    return {
      itemId: `item-${i}`, projectId, label: i === 2 ? "Manual" : `#${42 + i}`,
      title: ["Fix checkout", "Restore search", "Check receipts"][i], issueNumber: i === 2 ? null : 42 + i,
      revision: held ? 4 + i : null, flow: held ? { awaiting: { kind: "held", code: "duplicate-suspected" } } : null,
      ...(held ? {
        duplicate: { candidates: i ? [`#${33 + i}`] : ["#33", "#31"], decisionId: `hold-${i}` },
        route: { source: "jev" as const, score: 0.91, jev: { answer: `#${33 + i}`, score: 0.91, threshold: 0.85 } },
      }
        : { route: { source: owner ? "owner" as const : "jev" as const, score: owner ? null : score,
          jev: owner || i ? { answer: owner ? "Fix" : "Triage", score, threshold: 0.85 } : null } }),
    };
  });
}
