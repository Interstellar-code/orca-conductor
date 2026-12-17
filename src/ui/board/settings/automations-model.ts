import type { FactorySettings } from "../../../shared/factory-settings";
import type { IntakeAutomationRow, IntakeAutomationsResult } from "../../../shared/intake";
import type { DigestView, FactorySummary } from "../../../shared/views";
import { t } from "../../i18n";
import { agoText } from "../../run/common";
import { stallLastRun } from "./worker-rows";

// M2F6 supplies the probe and commands; its failure reason belongs to the result.
type IntakeAutomations = Pick<IntakeAutomationsResult, "reason"> & { automations: readonly IntakeAutomationRow[] };
type IntakeSettings = Pick<FactorySettings["intake"], "sweepMinutes" | "manual" | "github">;
// M2F10 supplies run history; the F8 hand-off entry is only projected for an installed trigger.
type AutomationRun = Pick<FactorySummary["automations"][number], "name" | "enabled" | "lastRunAt" | "state" | "reason" | "detail">;
type AutomationSummary = Pick<FactorySummary, "problems"> & { automations: readonly AutomationRun[] };

type AutomationChip = "installed" | "not-created" | "unconfigured" | "unverified";
type AutomationNeeds = "github-or-manual" | "github";
export type LastRun = { state: "never" } | { state: "unavailable" } | { state: "loading" } | {
  state: "ran" | "skipped" | "error";
  age: string | null;
  reason: string | null;
  detail: string | null;
};

/** A successful run reads "1 min ago · 3 routed"; skipped and error keep their word. */
export function lastRunText(lastRun: LastRun): string {
  switch (lastRun.state) {
    case "never": return "Never";
    case "unavailable": return "History unavailable";
    case "loading": return "Loading history…";
    case "ran": {
      const parts = [lastRun.age, lastRun.reason, lastRun.detail].filter(Boolean);
      return parts.length ? parts.join(" · ") : "Ran";
    }
    default: {
      const parts = [lastRun.state, lastRun.age, lastRun.reason, lastRun.detail].filter(Boolean);
      return parts.join(" · ");
    }
  }
}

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
  exists: "installed",
  created: "installed",
  missing: "not-created",
  unconfigured: "unconfigured",
  unknown: "unverified",
};

function lastRun(run: AutomationRun, now: number): LastRun {
  if (run.state === "never") return { state: "never" };
  return { state: run.state, age: run.lastRunAt ? agoText(run.lastRunAt, now) : null, reason: run.reason, detail: run.detail };
}

type DigestRun = Pick<DigestView, "id" | "slot" | "counts">;

function digestLastRun(rows: readonly DigestRun[] | null | undefined, enabled: boolean, now: number): string {
  if (!enabled) return t("board.settings.notifications.off");
  if (rows == null) return lastRunText({ state: rows === null ? "unavailable" : "loading" });
  const latest = rows[0];
  if (!latest) return lastRunText({ state: "never" });
  const today = new Date(now);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  // The slot id uses the local calendar date, including for a digest sent after midnight.
  const day = new Date(`${latest.id.slice(0, 10)}T12:00:00`);
  const date = day.toDateString();
  const label = date === today.toDateString() ? t("board.settings.automations.digestToday")
    : date === yesterday.toDateString() ? t("board.settings.automations.digestYesterday")
    : day.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return t("board.settings.automations.digestLastRun", { day: label, slot: latest.slot, count: latest.counts.shipped });
}

export function buildAutomationRows(
  intake: IntakeSettings,
  probe: IntakeAutomations | undefined,
  summary: AutomationSummary | null | undefined,
  now: number,
  stallEnabled = true,
  digest?: { enabled: boolean; rows: readonly DigestRun[] | null | undefined },
): { rows: AutomationRow[]; reason: string | null; stallHistory: string; digestHistory: string | null } {
  const runs = new Map(summary?.automations.map((run) => [run.name, run]));
  const rows: AutomationRow[] = [];
  const missingHistory: LastRun = { state: summary === null || summary?.problems?.length ? "unavailable" : summary ? "never" : "loading" };
  const githubEnabled = intake.github.enabled && intake.github.repository !== null;
  for (const { name, runs: runner, command, precheck, status, trigger } of probe?.automations ?? []) {
    const sweep = name === "Intake sweep";
    const run = runs.get(name);
    rows.push({
      name, runs: runner, command, precheck, chip: chips[status], trigger,
      needs: sweep ? (githubEnabled || intake.manual.enabled ? null : "github-or-manual") : (githubEnabled ? null : "github"),
      lastRun: run ? lastRun(run, now) : missingHistory,
    });
  }
  const handoff = runs.get("Stage hand-off");
  if (handoff?.enabled) {
    rows.push({ name: "Stage hand-off", trigger: "ci_passed, pr_merged", runs: null, command: null, precheck: null,
      chip: "installed", needs: null, lastRun: lastRun(handoff, now) });
  }
  return { rows, reason: probe?.reason ?? null,
    stallHistory: stallLastRun(runs.get("Stall watch"), stallEnabled, lastRunText(missingHistory), now),
    digestHistory: digest ? digestLastRun(digest.rows, digest.enabled, now) : null };
}
