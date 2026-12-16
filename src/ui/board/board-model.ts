import type { BoardProjectView, CapacityView } from "../../shared/board-views";
import type { FactoryStartHoldView, FactorySummary } from "../../shared/views";
import { t } from "../i18n";
import { age } from "../panel/runs-model";
import { holdTime } from "../run/common";

export interface BoardData {
  summary: FactorySummary | null;
  capacity: CapacityView | CapacityView[] | null;
  statuses: readonly (boolean | null)[];
  holds?: readonly (FactoryStartHoldView | null)[];
  intake: { github: boolean; manual: boolean } | null;
  summaryError: string | null;
  statusError: string | null;
  settingsError: string | null;
}

export function projectForAll(projects: readonly BoardProjectView[], defaultProjectId?: string, picked?: string): string | null {
  if (picked && projects.some((project) => project.projectId === picked)) return picked;
  if (defaultProjectId && projects.some((project) => project.projectId === defaultProjectId)) return defaultProjectId;
  return projects[0]?.projectId ?? null;
}

export function pauseSummary(statuses: BoardData["statuses"]): string | null {
  if (!statuses.length || statuses.includes(null)) return null;
  const paused = statuses.filter(Boolean).length;
  if (!paused) return t("board.header.running");
  if (paused === statuses.length) return t("board.header.paused");
  return t("board.pause.mixed", { paused, total: statuses.length });
}

export function slotsText(view: BoardData["capacity"], surface: "header" | "strip"): string | null {
  const views = Array.isArray(view) ? view : view ? [view] : [];
  if (!views.length) return null;
  let used = 0;
  let max = 0;
  for (const { inFlight } of views) {
    if (inFlight.max === null) return null;
    used += inFlight.used;
    max += inFlight.max;
  }
  return t(surface === "header" ? "board.header.slots" : "board.strip.slots", { used, max });
}

export function headerOf(data: BoardData, now: number) {
  const summary = data.summaryError === null ? data.summary : null;
  const paused = data.statuses.length > 0 && data.statuses.every((value) => value === true);
  return {
    status: pauseSummary(data.statuses),
    paused,
    note: paused ? t("board.header.paused") : summary ? t("board.header.updated", { age: age(summary.at, now) }) : null,
    inFlight: slotsText(data.capacity, "header") ?? (summary ? t("board.header.inFlight", { count: summary.inFlight }) : null),
    waiting: summary?.waitingOnYou ?? null,
    failedAutomation: summary?.automations.find(({ state }) => state === "error")?.name ?? null,
  };
}

export function stripOf(data: BoardData, allProjects: boolean, now: number) {
  const summary = data.summaryError === null ? data.summary : null;
  const paused = data.statuses.length > 0 && data.statuses.every((value) => value === true);
  const intake = !allProjects && data.intake ? [
    data.intake.github && t("board.strip.githubLabel"), data.intake.manual && t("board.strip.manual"),
  ].filter(Boolean).join(" · ") || t("board.strip.intakeOff") : null;
  const quiet = !allProjects && !paused ? data.holds?.[0] : null;
  let automations = paused ? t("board.strip.paused") : quiet?.reason === "quiet-hours" ? t("board.strip.quiet", { time: holdTime(quiet.until) }) : null;
  if (!paused && !automations && summary) {
    let count = 0;
    let last: string | null = null;
    for (const { name, enabled, lastRunAt } of summary.automations) {
      if (!enabled) continue;
      count++;
      if (name !== "Stall watch" && lastRunAt && (last === null || lastRunAt > last)) last = lastRunAt;
    }
    const total = summary.automations.length;
    automations = count === 0 ? t("board.strip.automationsOff") : [
      count === total ? t("board.strip.automationsCount", { count }) : t("board.strip.automationsOn", { count, total }),
      last ? t("board.strip.lastCheck", { age: age(last, now) }) : t("board.strip.neverRun"),
    ].join(" · ");
  }
  return {
    intake, automations,
    inFlight: slotsText(data.capacity, "strip") ?? (summary ? t("board.strip.items", { count: summary.inFlight }) : null),
    shipped: summary ? t("board.strip.items", { count: summary.shippedThisWeek }) : null,
    escalations: summary ? t("board.strip.escalationsOpen", { count: summary.escalations }) : null,
    hasEscalations: (summary?.escalations ?? 0) > 0,
  };
}
