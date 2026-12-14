import type { FactorySettings } from "../../../shared/factory-settings";
import type { IntakeAutomationRow, IntakeAutomationsResult } from "../../../shared/intake";
import type { FactorySummary } from "../../../shared/views";
import { agoText } from "../../run/common";

// M2F6 supplies the probe and commands; its failure reason belongs to the result.
type IntakeAutomations = Pick<IntakeAutomationsResult, "reason"> & { automations: readonly IntakeAutomationRow[] };
type IntakeSettings = Pick<FactorySettings["intake"], "sweepMinutes" | "manual" | "github">;
// M2F10 supplies run history; the F8 hand-off entry is only projected for an installed trigger.
type AutomationRun = Pick<FactorySummary["automations"][number], "name" | "enabled" | "lastRunAt" | "state" | "reason" | "detail">;
type AutomationSummary = { automations: readonly AutomationRun[] };

type AutomationChip = "on" | "not-created" | "set-up-by-hand";
type AutomationNeeds = "github-or-manual" | "github";
type LastRun = { state: "never" } | {
  state: "ran" | "skipped" | "error";
  age: string | null;
  reason: string | null;
  detail: string | null;
};

export interface AutomationRow {
  name: IntakeAutomationRow["name"] | "Stage hand-off";
  trigger: string;
  runs: string | null;
  command: string | null;
  precheck: string | null;
  chip: AutomationChip;
  needs: AutomationNeeds | null;
  lastRun: LastRun;
}

const chips: Record<IntakeAutomationRow["status"], AutomationChip> = {
  exists: "on",
  created: "on",
  missing: "not-created",
  unconfigured: "not-created",
  unknown: "set-up-by-hand",
};

function lastRun(run: AutomationRun | undefined, now: number): LastRun {
  if (!run || run.state === "never") return { state: "never" };
  return { state: run.state, age: run.lastRunAt ? agoText(run.lastRunAt, now) : null, reason: run.reason, detail: run.detail };
}

export function buildAutomationRows(
  intake: IntakeSettings,
  probe: IntakeAutomations | undefined,
  summary: AutomationSummary | undefined,
  now: number,
): { rows: AutomationRow[]; reason: string | null } {
  const runs = new Map(summary?.automations.map((run) => [run.name, run]));
  const rows: AutomationRow[] = [];
  for (const { name, runs: runner, command, precheck, status, trigger } of probe?.automations ?? []) {
    const sweep = name === "Intake sweep";
    rows.push({
      name, runs: runner, command, precheck, chip: chips[status],
      trigger: status === "unconfigured" ? trigger : sweep ? `Every ${intake.sweepMinutes} min` : `github.labeled label=${intake.github.label}`,
      needs: sweep ? (intake.github.enabled || intake.manual.enabled ? null : "github-or-manual") : (intake.github.enabled ? null : "github"),
      lastRun: lastRun(runs.get(name), now),
    });
  }
  const handoff = runs.get("Stage hand-off");
  if (handoff?.enabled) {
    rows.push({ name: "Stage hand-off", trigger: "ci_passed, pr_merged", runs: null, command: null, precheck: null,
      chip: "on", needs: null, lastRun: lastRun(handoff, now) });
  }
  return { rows, reason: probe?.reason ?? null };
}
