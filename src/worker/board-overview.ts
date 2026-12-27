import type { BoardOverviewView, OverviewGroup, OverviewTeam, OverviewTeamState } from "../shared/board-views";
import type { FactorySettings } from "../shared/factory-settings";
import { defaultFactorySettings } from "../shared/factory-settings";
import { classifyEdges } from "../shared/overview-edges";
import { isManualCommandEvent } from "../shared/run-command";
import type { ApprovalCounts, EventsQuery, FactoryEventPage, FactoryStartHoldView, RunListEntry, WorkstreamRunningItem, WorkstreamsSelector, WorkstreamsView } from "../shared/views";
import { compareTimestamps, itemLabel, type FactoryEvent, type WorkItem } from "../shared/work-items";
import { projectDirectRuns, type BoardRunRow } from "./board-runs-api";
import type { DecisionReads } from "./decision-log";

interface Scope { projectId: string | null; projectName: string | null; root: string | null; allProjects: boolean; reason: "no-focused-project" | null }
type Project = { projectId: string; projectName: string; root: string };
type Run = Pick<RunListEntry, "id" | "projectId" | "tasks" | "limitWait">;
type Automation = Omit<BoardOverviewView["automation"], "everyMinutes" | "quietUntil" | "stallWatchEnabled"> & { hold: FactoryStartHoldView | null };

/** Read-only ports: the caller resolves a root checkout and supplies the existing project readers. */
export interface OverviewDeps {
  jevLive?(projectId: string): Promise<boolean>;
  decisions?: DecisionReads["list"];
  now(): Date;
  resolveScope(selector: WorkstreamsSelector): Promise<Scope>;
  settings(project: Project): Promise<FactorySettings>;
  workstreams(project: Project): Promise<WorkstreamsView>;
  approvals(project: Project): Promise<Pick<ApprovalCounts, "waitingOnYou" | "approvedToday">>;
  runs(project: Project): Promise<readonly Run[]>;
  boardRuns(selector: { projectId: string }): Promise<readonly BoardRunRow[]>;
  events(query: EventsQuery): Promise<FactoryEventPage>;
  history(project: Project): Promise<readonly FactoryEvent[]>;
  items(project: Project): Promise<readonly WorkItem[]>;
  automation(project: Project): Promise<Automation>;
  ownerNeededCodes: ReadonlySet<string>;
  logUnattributed?(event: FactoryEvent): void;
}

const urgency: Record<OverviewTeamState, number> = { idle: 0, working: 1, waiting: 2, limited: 3, needs: 4, escalated: 5 };
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

async function dayEvents(deps: OverviewDeps, projectId: string, since: string) {
  const events: FactoryEvent[] = [];
  let before: string | undefined;
  do {
    const result = await deps.events({ scope: { projectId }, since, limit: 200, ...(before ? { before } : {}) });
    for (const event of result.events) {
      if (isManualCommandEvent(event)) continue;
      if (events.length === 4000) return { events, truncated: true };
      events.push(event);
    }
    before = result.nextBefore ?? undefined;
  } while (before);
  return { events, truncated: false };
}

function groupsOf(view: WorkstreamsView, projectId: string, runs: readonly Run[], history: readonly FactoryEvent[], items: readonly WorkItem[]): OverviewGroup[] {
  const workstreams = view.workstreams.filter((w) => w.projectId === projectId);
  const groups: OverviewGroup[] = workstreams.map((w) => ({ id: w.id, name: w.name, color: w.color || null, shared: false, teams: [] }));
  const shared: OverviewGroup = { id: "shared", name: "Shared", color: null, shared: true, teams: [] };
  const runMap = new Map(runs.filter((r) => r.projectId === projectId).map((r) => [r.id, r]));
  const itemMap = new Map(items.filter((item) => item.projectId === projectId).map((item) => [item.id, item]));
  const finishes = new Map<string, FactoryEvent>();
  const lastByTeam = new Map<string, NonNullable<OverviewTeam["last"]>>();
  const completions = history.filter((event) => event.projectId === projectId && event.itemId
    && ((event.kind === "team" && event.action === "finished") || (event.kind === "conductor" && event.action === "shipped")));
  completions.sort((a, b) => compareTimestamps(a.at, b.at) || Number(a.kind !== "team") - Number(b.kind !== "team"));
  for (const event of completions) {
    const itemId = event.itemId!;
    if (event.kind === "team") {
      finishes.set(itemId, event);
      continue;
    }
    const finish = finishes.get(itemId);
    const team = finish?.data?.team;
    const shippedItem = itemMap.get(itemId);
    if (typeof team === "string" && shippedItem) {
      lastByTeam.set(team, { label: itemLabel(shippedItem), title: shippedItem.title, at: event.at, runId: finish?.runId ?? null });
    }
  }
  for (const usage of view.teams) {
    if (usage.projectId !== projectId) continue;
    const ids = new Set(usage.stages.filter((s) => s.projectId === projectId && workstreams.some((w) => w.id === s.workstreamId)).map((s) => s.workstreamId));
    if (!ids.size) continue;
    const group = ids.size > 1 ? shared : groups.find((g) => ids.has(g.id));
    if (!group) continue;
    const blocks = workstreams.flatMap((w) => w.blocks.filter((b) => b.team === usage.teamKey));
    const rows = workstreams.flatMap((w) => w.running.filter((row) => row.team === usage.teamKey && row.projectId === projectId)).sort((a, b) => compareTimestamps(a.since, b.since));
    let state: OverviewTeamState = "idle";
    for (const { live } of blocks) if (live && urgency[live.state] > urgency[state]) state = live.state;
    let limited: { row: WorkstreamRunningItem; resetsAt: string } | undefined;
    let creditEscalation: WorkstreamRunningItem | undefined;
    for (const row of rows) {
      let rowState: OverviewTeamState = row.state;
      if (rowState === "escalated" && !creditEscalation) {
        const awaiting = itemMap.get(row.itemId)?.flow?.awaiting;
        if (awaiting?.kind === "escalation" && awaiting.code === "out-of-credits") creditEscalation = row;
      } else if ((rowState === "working" || rowState === "waiting") && !limited && row.go?.to === "run") {
        const waits = runMap.get(row.go.id)?.limitWait;
        let resetsAt: string | undefined;
        for (const { until } of waits ?? []) {
          if (!resetsAt || compareTimestamps(until, resetsAt) < 0) resetsAt = until;
        }
        if (resetsAt) {
          limited = { row, resetsAt };
          rowState = "limited";
        }
      }
      if (urgency[rowState] > urgency[state]) state = rowState;
    }
    const waitingForReset = state === "limited" ? limited : undefined;
    const outOfCredits = state === "escalated" ? creditEscalation : undefined;
    const row = outOfCredits ?? waitingForReset?.row ?? rows[0];
    const run = row?.go?.to === "run" ? runMap.get(row.go.id) : undefined;
    const item: OverviewTeam["item"] = row ? {
      label: row.label, title: row.title, stage: row.stageTitle, since: row.since, round: row.round, tasks: run?.tasks ?? null,
      go: row.go ? { to: row.go.to, id: row.go.id } : null,
      ...(waitingForReset && { resetsAt: waitingForReset.resetsAt }),
      ...(outOfCredits && { reason: "out-of-credits" }),
    } : null;
    group.teams.push({ name: usage.teamKey, state, roles: blocks.find((b) => b.roles !== null)?.roles ?? 0, item, extra: Math.max(0, rows.length - 1), last: lastByTeam.get(usage.teamKey) ?? null });
  }
  return [...groups.filter((g) => g.teams.length), ...(shared.teams.length ? [shared] : [])];
}

export function createOverviewApi(deps: OverviewDeps) {
  let loggedSince = "";
  const loggedUnattributed = new Set<string>();
  return { boardOverview: async (selector: WorkstreamsSelector = {}): Promise<BoardOverviewView> => {
    const now = deps.now();
    const midnight = new Date(now); midnight.setHours(0, 0, 0, 0);
    const at = now.toISOString(), since = midnight.toISOString();
    const scope = await deps.resolveScope(selector);
    const base: BoardOverviewView = { at, since, truncated: false, scope: { projectId: scope.projectId, projectName: scope.projectName, allProjects: scope.allProjects, reason: scope.reason },
      intake: { github: { enabled: false, label: null, today: 0 }, manual: { enabled: false, today: 0 } }, conductor: { routedToday: 0, handoffsToday: 0, reworkLimit: defaultFactorySettings().gates.reworkLimit },
      you: { waiting: 0, approvedToday: 0 }, automation: { name: "Intake sweep", everyMinutes: 5, state: "never", reason: null, lastRunAt: null, nextAt: null, paused: false }, groups: [], directRuns: [], edges: [], errors: { events: null, teams: null, directRuns: null } };
    if (!scope.projectId || !scope.root || !scope.projectName) return base;
    const project = { projectId: scope.projectId, projectName: scope.projectName, root: scope.root };
    const [settings, approvals, runs, automation, events, teams, direct] = await Promise.all([
      deps.settings(project), deps.approvals(project),
      deps.runs(project).then((value) => ({ ok: true as const, value }), (error: unknown) => ({ ok: false as const, error })),
      deps.automation(project),
      dayEvents(deps, project.projectId, since).then((value) => ({ value, error: null }), (error: unknown) => ({ value: null, error: message(error) })),
      Promise.all([deps.workstreams(project), deps.history(project), deps.items(project)]).then((value) => ({ value, error: null }), (error: unknown) => ({ value: null, error: message(error) })),
      deps.boardRuns({ projectId: project.projectId }).then(
        (rows) => ({ value: projectDirectRuns(rows), error: null }),
        (error: unknown) => ({ value: [], error: message(error) }),
      ),
    ]);
    // The two reads share the Runs source. Keep factory teams visible if it is unavailable.
    if (!runs.ok && direct.error === null) throw runs.error;
    if (settings.jev?.enabled && settings.jev.model !== "rules" && await deps.jevLive?.(project.projectId)) {
      try {
        if (!deps.decisions) throw new Error("Decision log unavailable.");
        const { counts, roundTrips, enabled } = await deps.decisions({ scope: { projectId: project.projectId }, limit: 1 });
        if (enabled) base.jev = { live: true, counts, roundTrips };
      } catch (error) {
        base.jev = { live: true, error: message(error) };
      }
    }
    base.intake.github = { enabled: settings.intake.github.enabled, label: settings.intake.github.label, today: 0 };
    base.intake.manual.enabled = settings.intake.manual.enabled;
    base.conductor.reworkLimit = settings.gates.reworkLimit;
    base.you = { waiting: approvals.waitingOnYou, approvedToday: approvals.approvedToday.byYou };
    const { hold, ...sweep } = automation;
    const quietUntil = !sweep.paused && hold?.reason === "quiet-hours" ? hold.until : null;
    base.automation = { ...sweep, everyMinutes: settings.intake.sweepMinutes,
      stallWatchEnabled: settings.stallWatch?.enabled ?? true, quietUntil,
      nextAt: sweep.paused || quietUntil ? null : sweep.nextAt };
    base.directRuns = direct.value;
    base.errors = { events: events.error, teams: teams.error, directRuns: direct.error };
    if (teams.value) {
      base.groups = groupsOf(teams.value[0], project.projectId, runs.ok ? runs.value : [], teams.value[1], teams.value[2]);
      if (!base.groups.length) {
        const problems = teams.value[0].workstreams.filter((w) => w.projectId === project.projectId).flatMap((w) => w.problems.map((p) => p.text));
        if (problems.length) base.errors.teams = problems.join("; ");
      }
    }
    if (events.value) {
      const rows = events.value.events.filter((e) => e.projectId === project.projectId && compareTimestamps(e.at, since) >= 0);
      const historicalFinishes: FactoryEvent[] = [];
      const teamByRun = new Map<string, string>();
      const recordTeam = (event: FactoryEvent) => {
        if (event.runId && typeof event.data?.team === "string" && event.data.team) teamByRun.set(event.runId, event.data.team);
      };
      for (const event of teams.value?.[1] ?? []) {
        if (event.projectId !== project.projectId || !event.runId) continue;
        if (event.kind === "team" && event.action === "finished") {
          recordTeam(event);
          if (compareTimestamps(event.at, since) < 0) historicalFinishes.push(event);
        } else if (event.kind === "conductor" && event.action === "stage-started") recordTeam(event);
      }
      for (const event of rows) {
        if ((event.kind === "team" && event.action === "finished") || (event.kind === "conductor" && event.action === "stage-started")) recordTeam(event);
      }
      const classified = classifyEdges([...historicalFinishes, ...rows], { since, owners: { waiting: base.you.waiting, approvedToday: base.you.approvedToday, teamByRun, ownerNeededCodes: deps.ownerNeededCodes } });
      if (deps.logUnattributed) {
        if (loggedSince !== since) {
          loggedSince = since;
          loggedUnattributed.clear();
        }
        for (const event of classified.unattributed) {
          const key = JSON.stringify([project.projectId, event.id]);
          if (loggedUnattributed.has(key)) continue;
          deps.logUnattributed(event as FactoryEvent);
          // Keep diagnostics bounded even when many projects are viewed in one day.
          if (loggedUnattributed.size === 4000) loggedUnattributed.delete(loggedUnattributed.values().next().value!);
          loggedUnattributed.add(key);
        }
      }
      // A sweep that found nothing has a saved time but no event; the arrow still shows that it ran.
      const tick = classified.edges.find((e) => e.id === "tick")!;
      const ran = automation.state === "ran" ? automation.lastRunAt : null;
      if (ran && compareTimestamps(ran, since) >= 0 && (!tick.lastAt || compareTimestamps(ran, tick.lastAt) > 0)) tick.lastAt = ran;
      base.edges = classified.edges;
      base.truncated = events.value.truncated;
      base.intake.github.today = classified.edges.find((e) => e.id === "intake-github")!.count;
      base.intake.manual.today = classified.edges.find((e) => e.id === "intake-manual")!.count;
      base.conductor.handoffsToday = classified.handoffsToday;
      base.conductor.routedToday = new Set(rows.filter((e) => e.kind === "conductor" && e.action === "routed" && e.itemId).map((e) => e.itemId)).size;
      for (const group of base.groups) for (const team of group.teams) if (!base.edges.some((e) => e.id === `start:${team.name}`)) base.edges.push({ id: `start:${team.name}`, from: "conductor", to: `team:${team.name}`, kind: "start", count: 0, lastAt: null });
    }
    return base;
  } };
}
