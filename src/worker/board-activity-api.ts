import { isAbsolute } from "node:path";
import { z } from "zod";
import { ACTIVITY_FILTERS, activityFilterOf, evidenceActivity, jevActivity, jevOutcome, targetOrderFor } from "../shared/board-activity";
import type { Run } from "../shared/collab";
import { BOARD_TABS, type ActivityPage, type ActivityQuery, type ActivityRow, type BoardRoute } from "../shared/board-views";
import { WORK_ITEM_ID } from "../shared/factory-ids";
import { claudeModelLabel } from "../shared/limit-model-label";
import type { LimitAgent } from "../shared/limits";
import type { ProjectSelector } from "../shared/views";
import { currentVisit, EVENT_ID, itemLabel, type FactoryEvent, type LimitEventData, type WorkItem } from "../shared/work-items";
import type { DecisionReads } from "./decision-log";
import type { EventLog } from "./event-log";
import { parseModelKey } from "./fallback";

const querySchema = z.strictObject({
  filter: z.enum(ACTIVITY_FILTERS).default("all"), itemId: z.string().regex(WORK_ITEM_ID).optional(), runId: z.string().min(1).optional(),
  before: z.string().regex(EVENT_ID).optional(), through: z.string().regex(EVENT_ID).optional(),
  limit: z.int().min(0).max(100).default(50),
  tabs: z.array(z.enum(BOARD_TABS.map((tab) => tab.id) as [typeof BOARD_TABS[number]["id"], ...typeof BOARD_TABS[number]["id"][]])).optional(),
  projectId: z.string().min(1).optional(), workspacePath: z.string().refine(isAbsolute).optional(), allProjects: z.boolean().optional(),
}).refine((query) => !query.allProjects || (!query.projectId && !query.workspacePath), "Select one project or all projects.");

export interface ActivityDeps {
  projectActivity?: DecisionReads["projectActivity"];
  eventLog: Pick<EventLog, "scan" | "countItem" | "countRun">;
  store: { get(id: string): { status: string; tasks?: Run["tasks"] } | undefined; archivedRuns(): { id: string }[];
    readArchived?(id: string): Promise<Run | undefined> };
  workItems: { get(id: string): Promise<WorkItem | undefined> };
  resolveProject(selector: ProjectSelector): Promise<string>;
  approvalCards(selector: ProjectSelector & { allProjects?: boolean }, items: readonly WorkItem[]): Promise<ReadonlyMap<string, string>>;
}

const limitClock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const limitAgentLabels: Record<LimitAgent, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini", opencode: "OpenCode", omp: "OMP" };
const swapReasons = {
  screen: "usage limit", conversation: "usage limit", "start-failure": "failed twice at start", "agent-off": "agent off", retry: "retry",
} satisfies Record<LimitEventData["member-swapped"]["source"], string>;

function activityModelLabel(key: string): string {
  if (!key.includes(":")) return key;
  const { agent, model } = parseModelKey(key);
  const label = Object.hasOwn(limitAgentLabels, agent) ? limitAgentLabels[agent as LimitAgent] : agent;
  return `${label} · ${agent === "claude" ? claudeModelLabel(model ?? "default") : model ?? "default"}`;
}

function activityReset(at: unknown): string {
  const ms = typeof at === "string" ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? `resets ${limitClock.format(ms)}` : "reset time unknown";
}

function limitActivity(event: FactoryEvent, label: string | null): Pick<ActivityRow, "text" | "meta"> {
  const { data } = event;
  if (event.kind !== "conductor" || !data) return event;
  const prefix = label ? `${label} · ` : "";
  if (event.action === "member-swapped") {
    const { role, from, to, source, chain, resetsAt } = data;
    if (typeof role !== "string" || typeof from !== "string" || (to !== null && typeof to !== "string")
      || typeof source !== "string" || !Object.hasOwn(swapReasons, source)) return event;
    const fromLabel = activityModelLabel(from);
    const reason = swapReasons[source as keyof typeof swapReasons];
    const reset = reason === "usage limit" ? `, ${activityReset(resetsAt)}` : "";
    const route = to && chain === "role" ? " · role fallback" : to && chain === "project" ? " · fallback chain" : "";
    return {
      text: to === null ? `${role} stopped on ${fromLabel}; its tasks went back to the lead`
        : `Moved ${role} from ${fromLabel} to ${activityModelLabel(to)}`,
      meta: `${prefix}${reason}${reset}${route}`,
    };
  }
  if (event.action === "limit-wait" && typeof data.role === "string" && typeof data.modelKey === "string") {
    return { text: `${data.role} is waiting for ${activityModelLabel(data.modelKey)} to reset`,
      meta: `${prefix}waiting, ${activityReset(data.until)}` };
  }
  if (event.action === "limit-cleared" && typeof data.key === "string") {
    return { text: `${activityModelLabel(data.key)} is available again`, meta: event.meta };
  }
  return event;
}

export function boardActivity(deps: ActivityDeps) {
  return async (query: ActivityQuery = {}): Promise<ActivityPage> => {
    const input = querySchema.parse(query);
    const selector = { projectId: input.projectId, workspacePath: input.workspacePath };
    const projectId = input.allProjects ? undefined : await deps.resolveProject(selector);
    const scope = projectId === undefined ? { allProjects: true as const } : { projectId };
    const items = new Map<string, Promise<WorkItem | null>>();
    const failedItems = new Set<string>();
    const getItem = (id: string) => {
      let pending = items.get(id);
      if (!pending) {
        pending = deps.workItems.get(id).then((item) => item && (projectId === undefined || item.projectId === projectId) ? item : null).catch(() => {
          failedItems.add(id);
          return null;
        });
        items.set(id, pending);
      }
      return pending;
    };
    const selectedItem = input.itemId ? await getItem(input.itemId) : null;
    const presence: Pick<ActivityPage, "hasDecisions"> = {};
    function visible(event: FactoryEvent) {
      if (input.itemId && event.itemId !== input.itemId) return false;
      if (jevOutcome(event)) presence.hasDecisions = true;
      return activityFilterOf(event) !== null;
    }
    const count = input.runId ? await deps.eventLog.countRun(input.runId, scope, visible)
      : input.itemId ? await deps.eventLog.countItem(input.itemId, scope, visible) : null;
    const item = selectedItem ? { id: selectedItem.id, label: itemLabel(selectedItem), title: selectedItem.title }
      : input.itemId ? { id: input.itemId, label: input.itemId, title: "" } : null;
    if (input.limit === 0) return { rows: [], nextBefore: null, count, item, ...presence };

    const page = await deps.eventLog.scan({
      before: input.before,
      through: input.through,
      limit: input.limit,
      budget: 2000,
      include(event) {
        if ((input.itemId && event.itemId !== input.itemId) || (input.runId && event.runId !== input.runId)
          || (projectId !== undefined && event.projectId !== projectId)) return false;
        const filter = activityFilterOf(event);
        if (filter === "decision" && event.actor === "jev") presence.hasDecisions = true;
        return filter !== null && (input.filter === "all" || input.filter === filter);
      },
    });
    // Item/run counts already visit the full scope. Otherwise the pill must also
    // account for decisions outside the requested page, regardless of filter.
    if (!presence.hasDecisions && count === null && (input.before || input.through || page.nextBefore)) {
      const match = await deps.eventLog.scan({
        before: input.before ? undefined : page.nextBefore ?? undefined,
        limit: 1, budget: Number.MAX_SAFE_INTEGER,
        include: event => (!projectId || event.projectId === projectId) && !!jevOutcome(event),
      });
      if (match.events.length) presence.hasDecisions = true;
    }
    const { events, nextBefore, unreadableProjects } = deps.projectActivity && page.events.some(jevOutcome)
      ? await deps.projectActivity(page, projectId) : page;

    let approvalCards: Promise<ReadonlyMap<string, string>> | undefined;
    async function readApprovalCards() {
      const values = await Promise.all(items.values());
      const waiting = values.filter((value): value is WorkItem => value?.status === "needs" || value?.status === "escalated");
      return deps.approvalCards(scope, waiting);
    }
    const projected = events.map((event) => ({ event, item: event.itemId ? getItem(event.itemId) : null }));

    const runs = new Map<string, BoardRoute | null>();
    let archived: Set<string> | undefined;
    function runTarget(id: string | null): BoardRoute | null {
      if (!id) return null;
      if (runs.has(id)) return runs.get(id)!;
      const run = deps.store.get(id);
      let route: BoardRoute | null;
      if (run) route = run.status === "active" ? { tab: "runs", run: id } : { tab: "archive", run: id };
      else {
        archived ??= new Set(deps.store.archivedRuns().map((row) => row.id));
        route = archived.has(id) ? { tab: "archive", run: id } : null;
      }
      runs.set(id, route);
      return route;
    }
    async function itemTarget(value: WorkItem | null): Promise<BoardRoute | null> {
      if (!value) return null;
      if (value.status === "open") return { tab: "inbox" };
      if (value.status === "needs" || value.status === "escalated") {
        if (input.tabs && !input.tabs.includes("approvals")) return null;
        const card = (await (approvalCards ??= readApprovalCards())).get(value.id);
        return card ? { tab: "approvals", card, ...(projectId === undefined && value.projectId && { projectId: value.projectId }) } : null;
      }
      const visit = value.status === "working" || value.status === "waiting" ? currentVisit(value) : value.visits.at(-1);
      const route = runTarget(visit?.runId ?? null);
      if (route) return route;
      const workstream = visit?.workstream ?? value.goesTo?.workstream;
      const block = visit?.stage ?? value.goesTo?.block;
      return projectId !== undefined && workstream && block ? { tab: "workstreams", workstream, block } : null;
    }
    const archivedChecks = new Map<string, Promise<Run | undefined>>();
    async function sentBackRole({ runId, data }: FactoryEvent) {
      if (!runId || typeof data?.taskId !== "string") return;
      if (typeof data.role === "string") return data.role;
      let run = deps.store.get(runId);
      if (!run && deps.store.readArchived) {
        if (!archivedChecks.has(runId)) archivedChecks.set(runId, deps.store.readArchived(runId).catch(() => undefined));
        run = await archivedChecks.get(runId);
      }
      const task = run?.tasks?.find(row => row.id === data.taskId);
      return task?.uiCheck?.role ?? task?.role;
    }
    const rows: ActivityRow[] = await Promise.all(projected.map(async ({ event, item }) => {
      const value = await item;
      let target: BoardRoute | null = null;
      try {
        if (event.action === "paused" || event.action === "resumed"
          || (event.kind === "conductor" && (event.action === "quiet-started" || event.action === "quiet-ended"))) target = null;
        else if (event.kind === "automation" && event.action === "stall-nudged") target = runTarget(event.runId);
        else if (event.kind === "automation" && event.action === "sweep-ran") target = projectId === undefined ? null : { tab: "settings", section: "automations" };
        else if (event.kind === "you" && event.action === "settings-changed") {
          if (projectId !== undefined && event.data?.section === "intake") target = { tab: "settings", section: "intake" };
        }
        else {
          const order = targetOrderFor(event);
          if (order === "digest") {
            const digest = event.data?.digestId;
            if (typeof digest === "string" && digest.trim()) target = { tab: "activity", digest };
          } else if (order === "item") target = await itemTarget(value) ?? runTarget(event.runId);
          else target = runTarget(event.runId) ?? await itemTarget(value);
        }
      } catch { target = null; }
      if ((event.itemId && failedItems.has(event.itemId)) || (target && input.tabs && !input.tabs.includes(target.tab))) target = null;
      const label = value ? itemLabel(value) : null;
      const role = event.action === "ui-check-sent-back" ? await sentBackRole(event) : null;
      const { text, meta } = jevActivity(event, label) ?? evidenceActivity(event, label, role) ?? limitActivity(event, label);
      return { id: event.id, at: event.at, kind: event.kind, filter: activityFilterOf(event)!, text, meta,
        ...(event.undo && { undo: event.undo }),
        actor: event.actor, itemId: event.itemId, itemLabel: label ?? event.itemId, runId: event.runId, target };
    }));
    return { rows, nextBefore, count, item, ...presence, ...(unreadableProjects && { unreadableProjects }) };
  };
}
