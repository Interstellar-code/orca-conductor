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
export type JevScenario = typeof jevScenarios[number];
export const jevNow = Date.parse("2026-12-08T17:00:00Z");
export const published = ["jev-1.14.0", "jev-latest"];

export function jevFixture(name: string) {
  const active = jevScenarios.some(scene => scene === name);
  const section = name.startsWith("agents-") ? "agents" : name.startsWith("uitest-") ? "uitest" : "decisions";
  const rules = name === "settings-jev-rules";
  const rejected = name === "decisions-key-rejected";
  const needsKey = name === "decisions-needs-key";
  const blocked = name === "decisions-blocked-state" ? "state" : name === "decisions-blocked-flight" ? "flight"
    : name === "decisions-blocked-mutation" || name.startsWith("decisions-sheet-recover") ? "mutation" : undefined;
  const keySaved = active && !needsKey && !name.endsWith("-jev-off") && ![
    "settings-jev-never-connected", "decisions-sheet", "decisions-sheet-key-refused",
    "decisions-sheet-setup-unavailable", "decisions-sheet-no-principal",
  ].includes(name);
  const missing = !keySaved || name === "decisions-models-missing" || name.startsWith("decisions-sheet-refresh") || name.startsWith("decisions-sheet-recover");
  const freshness = missing ? "missing" : name === "decisions-models-expired" ? "expired" : "fresh";
  const models: JevModels = name === "decisions-models-unavailable" ? { kind: "unavailable", names: [], freshness: "missing" }
    : { kind: "models", names: missing ? [] : published, freshness };
  const model = rules ? "rules" : !missing || needsKey ? published[0] : undefined;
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
  return { active, section, status, models, decisions };
}
