import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { FactorySettings } from "../shared/factory-settings";
import { defaultNotifications, notifyAction, notifyText, summaryText, type OutboxEntry } from "../shared/notify";
import { validateFactoryPaths, validateStateFile } from "../shared/paths";
import { compareTimestamps, EVENT_ID, type FactoryEvent } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";
import type { EventLog } from "./event-log";
import type { WorkItems } from "./work-items";

const minute = 60_000;
const day = 24 * 60 * minute;
const outboxEntrySchema = z.object({
  id: z.string(), projectId: z.string().nullable(), projectIds: z.array(z.string()).optional(),
  itemId: z.string().optional(), awaitingAt: z.string().optional(),
  kind: z.enum(["gate", "escalation", "limit", "summary", "digest"]),
  title: z.string(), body: z.string(), createdAt: z.number(), due: z.number(),
  state: z.enum(["pending", "delivered"]), tries: z.int().nonnegative(),
  deliveredAt: z.number().optional(), error: z.string().optional(),
  quietDeferred: z.boolean().optional(), firstFailedAt: z.number().optional(),
});
type Entry = z.output<typeof outboxEntrySchema> & OutboxEntry;
type AlertEntry = Entry & { kind: "gate" | "escalation" | "limit" };
const stateSchema = z.object({
  lastEventId: z.string().regex(EVENT_ID).nullable(),
  outbox: z.array(outboxEntrySchema),
});
type State = z.output<typeof stateSchema>;

export interface NotifierDeps {
  adapter: { notify(title: string, body: string): Promise<{ ok: true } | { ok: false; error: string }> };
  eventLog: Pick<EventLog, "scan" | "appendOnce">;
  store: Pick<WorkItems, "get">;
  readSettings(projectId: string): Promise<FactorySettings | undefined>;
  quietNow(projectId: string, now: Date): Promise<{ active: boolean; until: string | null }>;
  now(): Date;
  stateDir: string;
  writeState?(file: string, text: string): Promise<void>;
}

// Id order is physical month/slot order, not timestamp order within a month.
function newerThan(id: string, cursor: string): boolean {
  const month = id.slice(0, 7), previousMonth = cursor.slice(0, 7);
  return month === previousMonth ? Number(id.slice(8)) > Number(cursor.slice(8)) : month > previousMonth;
}

export function createNotifier(deps: NotifierDeps) {
  const file = join(deps.stateDir, "notify-state.json");
  const defaults = defaultNotifications();
  let tail = Promise.resolve();
  let stopped = false;
  let eventPass: Promise<void> | undefined;
  let eventDirty = false;

  function queue(work: () => Promise<void>): Promise<void> {
    const result = tail.then(() => stopped ? undefined : work());
    tail = result.catch(() => undefined);
    return result;
  }

  async function load(): Promise<State | undefined> {
    if (!validateFactoryPaths(undefined, deps.stateDir)) throw new Error("Notification state directory is missing.");
    if (validateStateFile(file)) return stateSchema.parse(JSON.parse(await readFile(file, "utf8")));
  }

  async function save(state: State): Promise<void> {
    validateStateFile(file);
    const text = JSON.stringify(state);
    if (deps.writeState) await deps.writeState(file, text);
    else await writeAtomic(file, text, async (staged) => { validateStateFile(staged); }, true);
  }

  async function latest(): Promise<string | null> {
    let before: string | undefined;
    for (;;) {
      const page = await deps.eventLog.scan({ before, limit: 1, budget: 512, include: () => true });
      if (page.events.length || !page.nextBefore) return page.events[0]?.id ?? null;
      before = page.nextBefore;
    }
  }

  async function eventsAfter(last: string | null): Promise<FactoryEvent[]> {
    const events: FactoryEvent[] = [];
    let before: string | undefined;
    for (;;) {
      const page = await deps.eventLog.scan({ before, through: last ?? undefined, limit: 256, budget: 512,
        include: (event) => last === null || newerThan(event.id, last) });
      for (const event of page.events) events.push(event);
      if (!page.nextBefore || (last && !newerThan(page.nextBefore, last))) return events.reverse();
      before = page.nextBefore;
    }
  }

  async function ingest(state: State, now: Date): Promise<void> {
    const events = await eventsAfter(state.lastEventId);
    if (!events.length) return;
    const queued = new Set(state.outbox.map(({ id }) => id));
    for (const event of events) {
      const action = notifyAction(event);
      if (!action || queued.has(event.id)) continue;
      const settings = event.projectId ? await deps.readSettings(event.projectId) : undefined;
      if (!(settings?.notifications ?? defaults)[action.switch]) continue;
      const item = event.itemId ? await deps.store.get(event.itemId) ?? undefined : undefined;
      const content = notifyText(action.kind, event, item, now);
      if (!content) continue;
      if (action.kind === "escalation" && event.data?.code === "out-of-credits" && event.itemId) {
        state.outbox = state.outbox.filter((entry) => entry.kind !== "limit" || entry.state !== "pending"
          || entry.itemId !== event.itemId || entry.projectId !== event.projectId);
      }
      state.outbox.push({ id: event.id, projectId: event.projectId, kind: action.kind, ...content,
        ...(event.itemId && { itemId: event.itemId, ...(action.kind !== "limit" && { awaitingAt: event.at }) }),
        createdAt: Date.parse(event.at), due: now.getTime(), state: "pending", tries: 0 });
      queued.add(event.id);
    }
    state.lastEventId = events.at(-1)!.id;
    await save(state);
  }

  async function expire(entry: Entry, now: Date): Promise<void> {
    await deps.eventLog.appendOnce(`notify-failed:${entry.id}`, {
      kind: "conductor", action: "notify-failed", actor: "conductor", text: "Orca notification could not be shown.",
      meta: entry.error, projectId: entry.projectId, itemId: entry.itemId, data: { notificationId: entry.id },
    }, now.toISOString());
  }

  async function deliver(state: State, now: Date): Promise<void> {
    const at = now.getTime();
    const discard = new Set<string>();
    const due: Entry[] = [];
    const projectDue = new Map<string, AlertEntry[]>();
    const quietEnds = new Map<string, number>();
    let dirty = false;

    async function quietEnd(projectId: string): Promise<number> {
      const cached = quietEnds.get(projectId);
      if (cached !== undefined) return cached;
      const settings = await deps.readSettings(projectId);
      const quiet = (settings?.notifications ?? defaults).duringQuietHours === "hold" ? await deps.quietNow(projectId, now) : null;
      const end = quiet?.active && quiet.until ? Date.parse(quiet.until) : 0;
      quietEnds.set(projectId, end);
      return end;
    }

    // Outbox order is ingest order. Mark all members of a summary in the same write.
    for (const entry of state.outbox) {
      if (entry.state === "delivered") {
        if (entry.deliveredAt !== undefined && at - entry.deliveredAt >= 7 * day) discard.add(entry.id);
        continue;
      }
      if (entry.awaitingAt !== undefined && entry.itemId) {
        const item = await deps.store.get(entry.itemId);
        if (!item?.flow?.awaiting || compareTimestamps(item.flow.awaiting.at, entry.awaitingAt) !== 0
          || item.status !== (entry.kind === "gate" ? "needs" : "escalated")) {
          discard.add(entry.id);
          continue;
        }
      }
      if (entry.firstFailedAt !== undefined && at - entry.firstFailedAt >= day) {
        await expire(entry, now);
        discard.add(entry.id);
        continue;
      }
      if (!entry.quietDeferred && entry.due > at) continue;
      let heldUntil = 0;
      for (const project of entry.projectIds ?? (entry.projectId ? [entry.projectId] : [])) {
        heldUntil = Math.max(heldUntil, await quietEnd(project));
      }
      if (heldUntil > at) {
        if (!entry.quietDeferred || entry.due !== heldUntil) {
          entry.due = heldUntil;
          entry.quietDeferred = true;
          dirty = true;
        }
        continue;
      }
      due.push(entry);
      if (entry.projectId && (entry.kind === "gate" || entry.kind === "escalation" || entry.kind === "limit")) {
        const group = projectDue.get(entry.projectId);
        if (group) group.push(entry as AlertEntry);
        else projectDue.set(entry.projectId, [entry as AlertEntry]);
      }
    }
    if (discard.size) state.outbox = state.outbox.filter(({ id }) => !discard.has(id));
    if (dirty || discard.size) await save(state);
    for (const entry of due) {
      if (stopped) return;
      if (entry.state !== "pending" || (entry.due > at && !entry.quietDeferred)) continue;
      const group = entry.projectId ? projectDue.get(entry.projectId) : undefined;
      const summary = group && group.length > 3 && group[0] === entry ? group : undefined;
      const batch = summary ?? [entry];
      const content = summary ? summaryText(summary) : entry;
      const result = await deps.adapter.notify(content.title, content.body);
      for (const row of batch) {
        row.tries++;
        delete row.quietDeferred;
        if (result.ok) {
          row.state = "delivered";
          row.deliveredAt = at;
          delete row.error;
          delete row.firstFailedAt;
        } else {
          row.error = result.error;
          row.firstFailedAt ??= at;
          row.due = at + 5 * minute;
        }
      }
      await save(state);
    }
  }

  async function pass(now: Date): Promise<void> {
    const state = await load();
    if (!state) {
      await save({ lastEventId: await latest(), outbox: [] });
      return;
    }
    await ingest(state, now);
    await deliver(state, now);
  }

  function onEvents(): Promise<void> {
    eventDirty = true;
    return eventPass ??= queue(async () => {
      do {
        eventDirty = false;
        await pass(deps.now());
      } while (eventDirty && !stopped);
    }).finally(() => { eventPass = undefined; });
  }

  return {
    onEvents,
    drain: (now?: Date) => queue(() => pass(now ?? deps.now())),
    stop: () => { stopped = true; },
  };
}
