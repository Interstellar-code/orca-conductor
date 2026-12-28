import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { FactorySettings } from "../shared/factory-settings";
import { defaultNotifications, notifyAction, notifyText, publicWhyText, summaryText, type OutboxEntry } from "../shared/notify";
import { validateFactoryPaths, validateStateFile } from "../shared/paths";
import { compareTimestamps, EVENT_ID, type FactoryEvent, type WorkItem } from "../shared/work-items";
import { isManualCommandEvent } from "../shared/run-command";
import { writeAtomicSync } from "./atomic-write";
import type { EventLog } from "./event-log";
import type { GithubClient, GithubClientOptions } from "./github";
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
const commentSchema = z.object({
  state: z.enum(["pending", "done", "failed"]), repository: z.string().nullable(), number: z.number().nullable(),
  body: z.string(), projectId: z.string().nullable(), itemId: z.string(), due: z.number(),
  tries: z.int().nonnegative(), finishedAt: z.number().optional(),
});
type Comment = z.output<typeof commentSchema>;
const digestCheckpointSchema = z.object({
  cutoffs: z.record(z.string(), z.string()),
  finishedSlots: z.record(z.string(), z.string()),
});
export interface DigestCheckpoint {
  cutoffs: Record<string, string>;
  finishedSlots: Record<string, string>;
}

const stateSchema = z.object({
  lastEventId: z.string().regex(EVENT_ID).nullable(),
  /** Cursor in the month before `lastEventId`'s: an event written late keeps its own month, so it lands behind the newer cursor. */
  priorEventId: z.string().regex(EVENT_ID).optional(),
  outbox: z.array(outboxEntrySchema),
  comments: z.record(z.string().regex(EVENT_ID), commentSchema).default({}),
  digests: digestCheckpointSchema.default(() => ({ cutoffs: {}, finishedSlots: {} })),
});
type State = z.output<typeof stateSchema>;

type CommentClient = Pick<GithubClient, "listComments" | "addComment">;

export interface NotifierDeps {
  adapter: { notify(title: string, body: string): Promise<{ ok: true } | { ok: false; error: string }> };
  eventLog: Pick<EventLog, "scan" | "appendOnce">;
  store: Pick<WorkItems, "get">;
  readSettings(projectId: string): Promise<FactorySettings | undefined>;
  quietNow(projectId: string, now: Date): Promise<{ active: boolean; until: string | null }>;
  github?: (options: Pick<GithubClientOptions, "repository" | "cwd">) => CommentClient;
  projectPath?(projectId: string): Promise<string | undefined>;
  log?(message: string): void;
  now(): Date;
  stateDir: string;
  writeState?(file: string, text: string): Promise<void>;
}

const commentMarker = (eventId: string) => `<!-- conductor:escalated:${eventId} -->`;

function escalationComment(event: FactoryEvent, item: WorkItem | undefined, settings: FactorySettings, at: number): Comment | null {
  const ref = item?.sourceRef;
  if (!item || ref?.kind !== "github") return null;
  const repository = (ref.url && /^https:\/\/github\.com\/([^/]+\/[^/]+)\/issues\/\d+\/?$/i.exec(ref.url)?.[1])
    || settings.intake.github?.repository || null;
  const why = publicWhyText(event).replace(/\.$/, "");
  const number = Number(ref.id);
  return { state: "pending", repository, number: Number.isSafeInteger(number) && number > 0 ? number : null,
    projectId: event.projectId, itemId: item.id,
    body: `Conductor escalated this item to its owner: ${why}. It waits for a decision in the Conductor board.\n\n${commentMarker(event.id)}`,
    due: at, tries: 0 };
}

const monthOf = (id: string) => id.slice(0, 7);

// Id order is physical month/slot order, not timestamp order within a month.
function newerThan(id: string, cursor: string): boolean {
  const month = id.slice(0, 7), previousMonth = cursor.slice(0, 7);
  return month === previousMonth ? Number(id.slice(8)) > Number(cursor.slice(8)) : month > previousMonth;
}

export interface DigestOutbox {
  updateDigest<T>(work: (checkpoint: DigestCheckpoint, record: (entry?: OutboxEntry) => Promise<void>) => Promise<T>): Promise<T | undefined>;
  drain(now?: Date): Promise<void>;
}

export function createNotifier(deps: NotifierDeps) {
  const file = join(deps.stateDir, "notify-state.json");
  const defaults = defaultNotifications();
  let tail = Promise.resolve();
  let stopped = false;
  let eventPass: Promise<void> | undefined;
  let eventDirty = false;
  let commentPass: Promise<void> | undefined;
  let commentDirty = false;
  const clients = new Map<string, CommentClient>();

  function queue<T>(work: () => Promise<T>): Promise<T | undefined> {
    const result = tail.then(() => stopped ? undefined : work());
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  async function load(): Promise<State | undefined> {
    if (!validateFactoryPaths(undefined, deps.stateDir)) throw new Error("Notification state directory is missing.");
    if (validateStateFile(file)) return stateSchema.parse(JSON.parse(await readFile(file, "utf8")));
  }

  async function save(state: State): Promise<void> {
    if (stopped) return;
    validateStateFile(file);
    const text = JSON.stringify(state);
    if (deps.writeState) await deps.writeState(file, text);
    else writeAtomicSync(file, text, true);
  }

  async function latest(): Promise<string | null> {
    let before: string | undefined;
    for (;;) {
      const page = await deps.eventLog.scan({ before, limit: 1, budget: 512, include: () => true });
      if (page.events.length || !page.nextBefore) return page.events[0]?.id ?? null;
      before = page.nextBefore;
    }
  }

  async function eventsAfter(last: string | null, month?: string): Promise<FactoryEvent[]> {
    const events: FactoryEvent[] = [];
    let before: string | undefined;
    for (;;) {
      const page = await deps.eventLog.scan({ before, through: last ?? undefined, month, limit: 256, budget: 512,
        include: (event) => last === null || newerThan(event.id, last) });
      for (const event of page.events) events.push(event);
      if (!page.nextBefore || (last && !newerThan(page.nextBefore, last))) return events.reverse();
      before = page.nextBefore;
    }
  }

  async function ingest(state: State, now: Date): Promise<void> {
    const late = state.priorEventId ? await eventsAfter(state.priorEventId, monthOf(state.priorEventId)) : [];
    const events = [...late, ...await eventsAfter(state.lastEventId)];
    if (!events.length) return;
    const queued = new Set(state.outbox.map(({ id }) => id));
    for (const event of events) {
      if (isManualCommandEvent(event)) continue;
      const action = notifyAction(event);
      if (!action || queued.has(event.id)) continue;
      const settings = event.projectId ? await deps.readSettings(event.projectId) : undefined;
      const enabled = (settings?.notifications ?? defaults)[action.switch];
      const commentEnabled = !!(deps.github && action.kind === "escalation" && settings?.notifications.escalationIssueComment);
      if (!enabled && !commentEnabled) continue;
      const item = event.itemId ? await deps.store.get(event.itemId) : undefined;
      if (commentEnabled && settings && !Object.hasOwn(state.comments, event.id)) {
        const comment = escalationComment(event, item, settings, now.getTime());
        if (comment) state.comments[event.id] = comment;
      }
      if (!enabled) continue;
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
    for (const { id } of events) {
      const last = state.lastEventId;
      if (last && monthOf(id) < monthOf(last)) {
        state.priorEventId = id;
        continue;
      }
      if (last && monthOf(id) > monthOf(last)) state.priorEventId = last;
      state.lastEventId = id;
    }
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

  async function postComment(id: string, entry: Comment): Promise<{ ok: true } | { ok: false; error: string; permanent?: boolean }> {
    if (!entry.repository) return { ok: false, error: "No GitHub repository is configured for this issue.", permanent: true };
    if (entry.number === null) return { ok: false, error: "Invalid GitHub issue number.", permanent: true };
    try {
      // The owner can opt out while a comment waits for a retry. Unreadable settings never permit a public post.
      const settings = entry.projectId ? await deps.readSettings(entry.projectId) : undefined;
      if (!settings) return { ok: false, error: "The project's notification settings could not be read." };
      if (!settings.notifications.escalationIssueComment) return { ok: true };
      let client = clients.get(entry.repository);
      if (!client) {
        const cwd = entry.projectId && await deps.projectPath?.(entry.projectId);
        if (!cwd) return { ok: false, error: "The issue's project checkout is unavailable." };
        client = deps.github!({ repository: entry.repository, cwd });
        clients.set(entry.repository, client);
      }
      // A retry or restart may follow a POST that reached GitHub but never returned a confirmation.
      const existing = await client.listComments(entry.number);
      const marker = commentMarker(id);
      if (stopped || existing.some(({ body }) => body.includes(marker))) return { ok: true };
      await client.addComment(entry.number, entry.body);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  function drainComments(): Promise<void> {
    if (!deps.github || stopped) return Promise.resolve();
    commentDirty = true;
    return commentPass ??= (async () => {
      do {
        commentDirty = false;
        let due: [string, Comment][] = [];
        await queue(async () => {
          const state = await load();
          if (!state) return;
          const at = deps.now().getTime();
          due = Object.entries(state.comments).filter(([, entry]) => entry.state === "pending" && entry.due <= at);
          let pruned = false;
          for (const [id, entry] of Object.entries(state.comments)) {
            if (entry.finishedAt !== undefined && at - entry.finishedAt >= 7 * day) {
              delete state.comments[id];
              pruned = true;
            }
          }
          if (pruned) await save(state);
        });
        for (const [id, entry] of due) {
          if (stopped) return;
          const result = await postComment(id, entry);
          // Keep the GitHub request outside the alert queue; only serialize the state update.
          await queue(async () => {
            const state = await load();
            const current = state?.comments[id];
            if (!state || !current) return;
            const now = deps.now();
            current.tries++;
            if (result.ok) {
              current.state = "done";
              current.finishedAt = now.getTime();
            } else if (result.permanent || current.tries >= 3) {
              await deps.eventLog.appendOnce(`comment-failed:${id}`, {
                kind: "github", action: "comment-failed", actor: "conductor", text: "GitHub escalation comment could not be posted.",
                meta: result.error, projectId: current.projectId, itemId: current.itemId, data: { escalationEventId: id },
              }, now.toISOString());
              current.state = "failed";
              current.finishedAt = now.getTime();
            } else current.due = now.getTime() + 5 * minute;
            await save(state);
          });
        }
      } while (commentDirty && !stopped);
    })().finally(() => { commentPass = undefined; });
  }

  function scheduleComments(): void {
    void drainComments().catch((error: unknown) => deps.log?.(`Factory escalation comments: ${error instanceof Error ? error.message : String(error)}`));
  }

  async function freshState(): Promise<State> {
    return { lastEventId: await latest(), outbox: [], comments: {}, digests: { cutoffs: {}, finishedSlots: {} } };
  }

  async function pass(now: Date): Promise<void> {
    const state = await load();
    if (!state) {
      await save(await freshState());
      return;
    }
    await ingest(state, now);
    if (Object.keys(state.comments).length) scheduleComments();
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

  function updateDigest<T>(work: (checkpoint: DigestCheckpoint, record: (entry?: OutboxEntry) => Promise<void>) => Promise<T>) {
    return queue(async () => {
      const current = await load();
      const state = current ?? await freshState();
      if (!current) await save(state);
      return work(state.digests, async (entry) => {
        if (entry && !state.outbox.some(({ id }) => id === entry.id)) state.outbox.push(entry);
        await save(state);
      });
    });
  }

  return {
    onEvents,
    updateDigest,
    drain: (now?: Date) => queue(() => pass(now ?? deps.now())),
    drainComments,
    stop: () => { stopped = true; },
    settle: async () => { await Promise.allSettled([...(eventPass ? [eventPass] : []), ...(commentPass ? [commentPass] : []), tail]); },
  };
}
