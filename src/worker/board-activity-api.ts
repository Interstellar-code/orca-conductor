import { isAbsolute } from "node:path";
import { z } from "zod";
import { ACTIVITY_FILTERS, activityFilterOf, activityKindsFor, targetOrderFor } from "../shared/board-activity";
import { BOARD_TABS, type ActivityPage, type ActivityQuery, type ActivityRow, type BoardRoute } from "../shared/board-views";
import { WORK_ITEM_ID } from "../shared/factory-ids";
import type { EventsQuery, FactoryEventPage, ProjectSelector } from "../shared/views";
import { currentVisit, EVENT_ID, itemLabel, type FactoryEvent, type WorkItem } from "../shared/work-items";

const querySchema = z.strictObject({
  filter: z.enum(ACTIVITY_FILTERS).default("all"), itemId: z.string().regex(WORK_ITEM_ID).optional(),
  before: z.string().regex(EVENT_ID).optional(), limit: z.int().min(0).max(100).default(50),
  tabs: z.array(z.enum(BOARD_TABS.map((tab) => tab.id) as [typeof BOARD_TABS[number]["id"], ...typeof BOARD_TABS[number]["id"][]])).optional(),
  projectId: z.string().min(1).optional(), workspacePath: z.string().refine(isAbsolute).optional(), allProjects: z.boolean().optional(),
}).refine((query) => !query.allProjects || (!query.projectId && !query.workspacePath), "Select one project or all projects.");

export interface ActivityDeps {
  eventLog: { list(query: EventsQuery): Promise<FactoryEventPage> };
  store: { get(id: string): { status: string } | undefined; archivedRuns(): { id: string }[] };
  workItems: { get(id: string): Promise<WorkItem | undefined> };
  resolveProject(selector: ProjectSelector): Promise<string>;
  approvalCard?(item: WorkItem, selector: ActivityQuery): Promise<string | null>;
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
    let count: number | null = null;
    if (input.itemId) {
      count = 0;
      let before: string | undefined;
      do {
        const page = await deps.eventLog.list({ limit: 200, before, itemId: input.itemId, scope });
        count += page.events.filter((event) => activityFilterOf(event) !== null).length;
        before = page.nextBefore ?? undefined;
      } while (before);
    }
    const item = selectedItem ? { id: selectedItem.id, label: itemLabel(selectedItem), title: selectedItem.title }
      : input.itemId ? { id: input.itemId, label: input.itemId, title: "" } : null;
    if (input.limit === 0) return { rows: [], nextBefore: null, count, item };

    const events: FactoryEvent[] = [];
    let before = input.before;
    let nextBefore: string | null = null;
    let scanned = 0;
    while (scanned < 2000) {
      const page = await deps.eventLog.list({ limit: 200, before, itemId: input.itemId, kind: activityKindsFor(input.filter), scope });
      for (let index = 0; index < page.events.length; index++) {
        const event = page.events[index];
        scanned++;
        if (activityFilterOf(event)) events.push(event);
        if (events.length === input.limit || scanned === 2000) {
          nextBefore = index < page.events.length - 1 || page.nextBefore ? event.id : null;
          break;
        }
      }
      if (events.length === input.limit || scanned === 2000 || !page.nextBefore) break;
      before = page.nextBefore;
    }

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
        const card = await deps.approvalCard?.(value, input);
        return card ? { tab: "approvals", card } : null;
      }
      const visit = value.status === "working" || value.status === "waiting" ? currentVisit(value) : value.visits.at(-1);
      const route = runTarget(visit?.runId ?? null);
      if (route) return route;
      const workstream = visit?.workstream ?? value.goesTo?.workstream;
      const block = visit?.stage ?? value.goesTo?.block;
      return projectId !== undefined && workstream && block ? { tab: "workstreams", workstream, block } : null;
    }
    const rows: ActivityRow[] = await Promise.all(events.map(async (event) => {
      const value = event.itemId ? await getItem(event.itemId) : null;
      let target: BoardRoute | null = null;
      try {
        if (event.action === "paused" || event.action === "resumed") target = null;
        else if ((event.kind === "automation" && event.action === "sweep-ran") || (event.kind === "you" && event.action === "settings-changed")) target = projectId === undefined ? null : { tab: "settings", section: "automations" };
        else if (targetOrderFor(event) === "item") target = await itemTarget(value) ?? runTarget(event.runId);
        else target = runTarget(event.runId) ?? await itemTarget(value);
      } catch { target = null; }
      if ((event.itemId && failedItems.has(event.itemId)) || (target && input.tabs && !input.tabs.includes(target.tab))) target = null;
      return { id: event.id, at: event.at, kind: event.kind, filter: activityFilterOf(event)!, text: event.text, meta: event.meta,
        actor: event.actor, itemId: event.itemId, itemLabel: value ? itemLabel(value) : event.itemId, runId: event.runId, target };
    }));
    return { rows, nextBefore, count, item };
  };
}
