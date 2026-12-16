import type { FactorySettings } from "../shared/factory-settings";
import { resolveStallWatch } from "../shared/stall";
import type { ApprovalCounts, ApprovalsView, FactorySummary } from "../shared/views";
import { compareTimestamps, currentVisit, type FactoryEvent, type WorkItem } from "../shared/work-items";
import { approvalItemProject, type ApprovalQueueScope } from "./approval-queue";
import type { EventLog } from "./event-log";
import { nextSweepAt } from "./intake";

type Automation = FactorySummary["automations"][number];

export interface FactorySummaryDeps {
  events: Pick<EventLog, "list" | "latestAutomations">;
  settings(projectId: string): Promise<FactorySettings | null>;
  /** F8's positively verified and installed projects. An absent provider does not imply support. */
  installedHandoffs?: () => Promise<ReadonlySet<string>>;
  /** Projects the engine could not load, with the cause; added when the summary has no line for the project yet. */
  engineProblems?: (projectIds: ReadonlySet<string>) => readonly { projectId: string; cause: string; message: string }[];
}

function row(name: Automation["name"], enabled: boolean, event: FactoryEvent | undefined, nextAt: string | null = null): Automation {
  const result = event?.data?.result;
  const state = !event ? "never" : result === "skipped" || result === "error" ? result : "ran";
  return { name, enabled, state, lastRunAt: event?.at ?? null, nextAt,
    reason: typeof event?.data?.reason === "string" ? event.data.reason : null, detail: event?.meta || null };
}

/** The queue supplies its unfiltered actionable and escalation counts; there is no second owner predicate. */
export async function buildFactorySummary(
  context: ApprovalQueueScope,
  items: readonly WorkItem[],
  queue: { counts: ApprovalCounts; at: ApprovalsView["at"] },
  deps: FactorySummaryDeps,
): Promise<FactorySummary> {
  const { scope } = context;
  const { at, counts } = queue;
  const result: FactorySummary = { scope, at, intake: 0, automations: [], inFlight: 0, shippedThisWeek: 0,
    escalations: counts.escalated, waitingOnYou: counts.waitingOnYou };
  if (!scope.allProjects && !scope.projectId) return result;

  const ids = new Set(scope.allProjects ? context.projects.map(({ id }) => id) : [scope.projectId!]);
  for (const item of items) {
    const projectId = approvalItemProject(item, context);
    if (!scope.allProjects && projectId !== scope.projectId) continue;
    if (item.status === "shipped" || item.status === "ended" || item.flow?.takenOver || item.flow?.terminal) continue;
    if (item.flow?.workstream) result.inFlight++;
    else if (!currentVisit(item) && (item.status === "open" || item.status === "needs")) result.intake++;
  }

  const config = new Map<string, FactorySettings>();
  const problems: string[] = [];
  // One unreadable factory.json must not blank the header for every other project (#139).
  await Promise.all([...ids].map(async (projectId) => {
    try {
      const settings = await deps.settings(projectId);
      if (settings) config.set(projectId, settings);
    } catch (error) {
      problems.push(`Project ${projectId}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }));
  for (const { projectId, cause, message } of deps.engineProblems?.(ids) ?? []) {
    if (!problems.some((line) => line.startsWith(`Project ${projectId}:`))) problems.push(`Project ${projectId}: the engine skips it (${cause}): ${message}`);
  }
  if (problems.length) result.problems = problems.sort();
  const installed = await deps.installedHandoffs?.();
  const handoffVisible = installed && [...ids].some((id) => installed.has(id));
  const now = new Date(at);
  const week = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() + 6) % 7).toISOString();
  const scopeFilter = scope.allProjects ? { allProjects: true as const } : { projectId: scope.projectId! };
  let sweep: FactoryEvent | undefined;
  let github: FactoryEvent | undefined;
  let handoff: FactoryEvent | undefined;
  let stall: FactoryEvent | undefined;
  const shipped = new Set<string>();
  for (const event of await deps.events.latestAutomations(at)) {
    if (!event.projectId || !ids.has(event.projectId)) continue;
    if (event.action === "sweep-ran") {
      if (event.data?.automation === "GitHub label trigger") {
        if (!github || compareTimestamps(event.at, github.at) > 0) github = event;
      } else if (!event.data?.automation || event.data.automation === "Intake sweep") {
        if (!sweep || compareTimestamps(event.at, sweep.at) > 0) sweep = event;
      }
    } else if (event.action === "handoff-fired" && installed?.has(event.projectId) && (!handoff || compareTimestamps(event.at, handoff.at) > 0)) {
      handoff = event;
    }
  }
  let before: string | undefined;
  do {
    const page = await deps.events.list({ scope: scopeFilter, kind: ["conductor"], since: week, before, limit: 200 });
    for (const event of page.events) {
      if (compareTimestamps(event.at, at) > 0) continue;
      if (event.kind === "conductor") {
        if (event.action === "shipped" && event.itemId && compareTimestamps(event.at, week) >= 0) shipped.add(event.itemId);
      }
    }
    before = page.nextBefore ?? undefined;
  } while (before);
  result.shippedThisWeek = shipped.size;
  if (config.size) {
    before = undefined;
    do {
      const page = await deps.events.list({ scope: scopeFilter, kind: ["automation"], before, limit: 200 });
      for (const event of page.events) {
        if (event.action === "stall-nudged" && event.projectId && ids.has(event.projectId)
          && compareTimestamps(event.at, at) <= 0 && (!stall || compareTimestamps(event.at, stall.at) > 0)) stall = event;
      }
      before = page.nextBefore ?? undefined;
      // Event IDs are partitioned by UTC month; older months cannot contain a newer timestamp.
      if (stall && before && before.slice(0, 7) < stall.id.slice(0, 7)) break;
    } while (before);
  }
  const enabled = [...config.values()];
  const sweepConfig = sweep?.projectId ? config.get(sweep.projectId) : undefined;
  if (config.size) {
    result.automations.push(row("Intake sweep", enabled.some(({ intake }) => intake.manual.enabled || intake.github.enabled), sweep,
      sweep && sweepConfig ? nextSweepAt(sweep.at, sweepConfig) : null));
    result.automations.push(row("GitHub label trigger", enabled.some(({ intake }) => intake.github.enabled && Boolean(intake.github.repository)), github));
    result.automations.push({
      ...row("Stall watch", enabled.some(({ stallWatch }) => resolveStallWatch(stallWatch).enabled), stall),
      detail: stall ? "1 nudge" : "No nudges",
    });
  }
  if (handoffVisible) result.automations.push(row("Stage hand-off", true, handoff));
  return result;
}
