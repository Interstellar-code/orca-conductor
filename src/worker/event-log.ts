import { closeSync, fsyncSync, mkdirSync, openSync, writeFileSync } from "node:fs";
import { mkdir, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { jevOutcome } from "../shared/board-activity";
import { isEventMonth } from "../shared/factory-ids";
import { eventMonthFile, validateFactoryPaths, workLockDir } from "../shared/paths";
import type { EventsQuery, FactoryEventPage } from "../shared/views";
import { compareTimestamps, EVENT_ID, eventFileName, isTimestamp, normalizeEventInput, parseEventLine, type AppendFactoryEventInput, type FactoryEvent } from "../shared/work-items";
import { syncDirectory } from "./atomic-write";
import { EventIndex, type MonthIndex } from "./event-index";
import { acquireWorkLock, type WorkLockOptions } from "./work-lock";
import { holdsFlowLease, type FlowLease } from "./work-items";

const slotId = (month: string, slot: number) => `${month}-${String(slot).padStart(6, "0")}`;
const eventScopeSchema = z.union([
  z.strictObject({ projectId: z.string().min(1) }),
  z.strictObject({ allProjects: z.literal(true) }),
]);
type EventRow = FactoryEvent & { dedupKey?: string };

function parseSlot(month: string, index: number, line: string): EventRow | null {
  const event = parseEventLine(line);
  return event?.id === slotId(month, index + 1) && eventFileName(event.at) === month ? event : null;
}

/** Rows are shared between readers, so callers get their own, without the storage key. */
function copyRow(row: EventRow): FactoryEvent {
  const { dedupKey: _, ...event } = structuredClone(row);
  return event as FactoryEvent;
}

export class EventLog {
  private readonly lockOptions: WorkLockOptions;
  private readonly diagnosed = new Set<string>();
  private readonly index = new EventIndex<EventRow>(parseSlot);
  private jevIndex?: { projects: Set<FactoryEvent["projectId"]>; ready: Promise<void> };
  private automationCache?: { at: string; latest: Map<string, FactoryEvent>; future: FactoryEvent[]; loading?: Promise<void> };
  onChange?: (event: FactoryEvent) => void;

  constructor(private readonly dir: string, options: Pick<WorkLockOptions, "stateRoot" | "log" | "waitMs"> = {}) {
    this.lockOptions = { ...options, loggedBusy: new Set() };
  }

  /** Every line of the month: `at` gives the row in a slot, or null for a line that is not an event. */
  private async rows(month: string): Promise<{ length: number; at(index: number): EventRow | null }> {
    const found = await this.monthIndex(month);
    if (!found) return { length: 0, at: () => null };
    const { rows, tail, lines } = found;
    const last = tail ? parseSlot(month, lines, tail) : null;
    return {
      length: lines + (tail ? 1 : 0),
      at: (index) => (index < lines ? rows[index] : last) ?? this.invalid(month, index),
    };
  }

  private async monthIndex(month: string): Promise<MonthIndex<EventRow> | null> {
    if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "events", `${month}.jsonl`)) return null;
    return this.index.read(month, eventMonthFile(this.dir, month));
  }

  /** The first read of a month is the slow one, so it happens before the lock is taken. */
  private async warmIndex(month: string): Promise<void> {
    if (!this.index.has(month)) await this.monthIndex(month);
  }

  private invalid(month: string, index: number): null {
    const id = slotId(month, index + 1);
    if (!this.diagnosed.has(id)) {
      this.diagnosed.add(id);
      this.lockOptions.log?.(`Invalid factory event record: ${eventMonthFile(this.dir, month)} (slot ${index + 1})`);
    }
    return null;
  }

  /** The log is append-only. Concurrent appends add to the same set as the cold read, even for backdated events. */
  async hasJevDecisions(projectId?: string): Promise<boolean> {
    if (!this.jevIndex) {
      const projects = new Set<FactoryEvent["projectId"]>();
      const ready = this.indexJevDecisions(projects).catch(error => {
        this.jevIndex = undefined;
        throw error;
      });
      this.jevIndex = { projects, ready };
    }
    const { projects, ready } = this.jevIndex;
    await ready;
    return projectId === undefined ? projects.size > 0 : projects.has(projectId);
  }

  private async indexJevDecisions(projects: Set<FactoryEvent["projectId"]>) {
    for (const month of await this.months()) {
      const rows = await this.rows(month);
      for (let index = 0; index < rows.length; index++) {
        const event = rows.at(index);
        if (event && jevOutcome(event)) projects.add(event.projectId);
      }
    }
  }

  private cacheAutomation(event: FactoryEvent): void {
    const cache = this.automationCache;
    if (!cache || event.kind !== "automation" || !event.projectId) return;
    const type = event.action === "handoff-fired" ? "handoff"
      : event.action === "stall-nudged" ? "stall"
      : event.action === "sweep-ran" && event.data?.automation === "GitHub label trigger" ? "github"
      : event.action === "sweep-ran" && (!event.data?.automation || event.data.automation === "Intake sweep") ? "sweep" : null;
    if (!type) return;
    if (compareTimestamps(event.at, cache.at) > 0) {
      cache.future.push(event);
      return;
    }
    const key = JSON.stringify([event.projectId, type]);
    const previous = cache.latest.get(key);
    if (!previous || compareTimestamps(event.at, previous.at) > 0
      || (compareTimestamps(event.at, previous.at) === 0 && event.id > previous.id)) cache.latest.set(key, event);
  }

  async latestAutomations(at: string): Promise<FactoryEvent[]> {
    if (!isTimestamp(at)) throw new Error("Invalid timestamp.");
    let cache = this.automationCache;
    while (cache?.loading) {
      await cache.loading;
      cache = this.automationCache;
    }
    if (!cache || compareTimestamps(at, cache.at) < 0) {
      cache = { at, latest: new Map(), future: [] };
      this.automationCache = cache;
      const active = cache;
      active.loading = (async () => {
        for (const month of await this.months()) {
          const rows = await this.rows(month);
          for (let index = rows.length - 1; index >= 0; index--) {
            const event = rows.at(index);
            if (event) this.cacheAutomation(event);
          }
        }
      })();
      try { await active.loading; } catch (error) {
        if (this.automationCache === active) this.automationCache = undefined;
        throw error;
      } finally { active.loading = undefined; }
    } else if (compareTimestamps(at, cache.at) > 0) {
      cache.at = at;
      const future = cache.future;
      cache.future = [];
      for (const event of future) this.cacheAutomation(event);
    }
    return [...cache.latest.values()].map(copyRow);
  }

  append(input: AppendFactoryEventInput, now: string): Promise<FactoryEvent> {
    return this.appendRow(input, now);
  }

  async appendOnce(operationId: string, input: AppendFactoryEventInput, at: string, lease?: FlowLease): Promise<FactoryEvent> {
    if (typeof operationId !== "string" || !operationId.trim()) throw new Error("operationId must not be blank.");
    if (lease && !holdsFlowLease(lease, workLockDir(this.dir))) throw new Error("Event append needs the live namespace lock.");
    return this.appendRow(input, at, operationId, lease);
  }

  appendUnlessStopped(input: AppendFactoryEventInput, at: string, stopped: () => boolean): Promise<FactoryEvent | null> {
    return this.appendRow(input, at, undefined, undefined, stopped);
  }

  private async months(): Promise<string[]> {
    if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "events")) return [];
    return (await readdir(join(this.dir, "events")))
      .filter((name) => name.endsWith(".jsonl") && isEventMonth(name.slice(0, -6)))
      .map((name) => name.slice(0, -6)).sort().reverse();
  }

  // The key and event share one physical write. The index only rules months out; the row itself decides.
  private async findOperation(operationId: string): Promise<FactoryEvent | null> {
    for (const month of await this.months()) {
      if (!(await this.monthIndex(month))?.has(operationId)) continue;
      const rows = await this.rows(month);
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const row = rows.at(index);
        if (row?.dedupKey === operationId) return copyRow(row);
      }
    }
    return null;
  }

  private appendRow(input: AppendFactoryEventInput, now: string, operationId?: string, lease?: FlowLease): Promise<FactoryEvent>;
  private appendRow(input: AppendFactoryEventInput, now: string, operationId: undefined, lease: undefined, stopped: () => boolean): Promise<FactoryEvent | null>;
  private async appendRow(input: AppendFactoryEventInput, now: string, operationId?: string, lease?: FlowLease, stopped?: () => boolean): Promise<FactoryEvent | null> {
    if (!isTimestamp(now)) throw new Error("Invalid now timestamp.");
    const fields = normalizeEventInput(input);
    if (!fields.ok) throw new Error(fields.error);
    const month = eventFileName(now);
    if (stopped?.()) return null;
    // Rows never change, so the slow lookup of a repeated operation runs before the lock. The lock is still taken: its last
    // holder has then flushed the row to disk. A failure here is not lost: the same read runs again under the lock.
    let known: FactoryEvent | null = null;
    if (!lease) {
      await this.warmIndex(month).catch(() => undefined);
      if (operationId !== undefined) known = await this.findOperation(operationId).catch(() => null);
    }
    const lock = lease ? undefined : await acquireWorkLock(this.dir, this.lockOptions);
    let event: FactoryEvent;
    try {
      if (operationId !== undefined) {
        const original = known ?? await this.findOperation(operationId);
        if (original) return original;
      }
      const { stateRoot } = this.lockOptions;
      const index = await this.monthIndex(month);
      const tail = index?.tail ?? "";
      const separator = tail ? "\n" : "";
      const used = (index?.lines ?? 0) + (tail ? 1 : 0);
      if (stopped?.()) return null;
      if (!validateFactoryPaths(stateRoot, this.dir, "events")) {
        if (stopped) mkdirSync(join(this.dir, "events"), { recursive: true, mode: 0o700 });
        else {
          await mkdir(join(this.dir, "events"), { recursive: true, mode: 0o700 });
          if (lease) await syncDirectory(this.dir);
        }
      }
      if (tail && !parseSlot(month, used - 1, tail)) this.invalid(month, used - 1);
      event = { id: slotId(month, used + 1), at: now, ...fields.value };
      validateFactoryPaths(stateRoot, this.dir, "events", `${month}.jsonl`);
      const row = operationId === undefined ? event : { ...event, dedupKey: operationId };
      const text = `${separator}${JSON.stringify(row)}\n`;
      const path = eventMonthFile(this.dir, month);
      if (stopped) {
        // No shutdown callback can run between the guard and the append.
        const fd = openSync(path, "a", 0o600);
        try {
          writeFileSync(fd, text, "utf8");
          fsyncSync(fd);
        } finally { closeSync(fd); }
      } else {
        const file = await open(path, "a", 0o600);
        try {
          await file.writeFile(text, "utf8");
          if (operationId !== undefined) await file.sync();
        } finally { await file.close(); }
      }
      if (lease) await syncDirectory(join(this.dir, "events"));
    } finally {
      await lock?.release();
    }
    this.cacheAutomation(event);
    if (this.jevIndex && jevOutcome(event)) this.jevIndex.projects.add(event.projectId);
    this.onChange?.(event);
    return event;
  }

  async countItem(itemId: string, scope: NonNullable<EventsQuery["scope"]>, include: (event: FactoryEvent) => boolean): Promise<number> {
    return this.count(scope, (event) => event.itemId === itemId && include(event));
  }

  async countRun(runId: string, scope: NonNullable<EventsQuery["scope"]>, include: (event: FactoryEvent) => boolean): Promise<number> {
    return this.count(scope, (event) => event.runId === runId && include(event));
  }

  private async count(scope: NonNullable<EventsQuery["scope"]>, include: (event: FactoryEvent) => boolean): Promise<number> {
    if (!eventScopeSchema.safeParse(scope).success) throw new Error("Invalid event scope.");
    const projectId = scope.projectId;
    let count = 0;
    for (const month of await this.months()) {
      const rows = await this.rows(month);
      for (let index = 0; index < rows.length; index++) {
        const event = rows.at(index);
        if (event && (projectId === undefined || event.projectId === projectId) && include(event)) count++;
      }
    }
    return count;
  }

  async scan({ before, through, month: only, limit, budget, include }: {
    before?: string;
    through?: string;
    /** Reads this month's file alone. */
    month?: string;
    limit: number;
    budget: number;
    include: (event: FactoryEvent) => boolean;
  }): Promise<FactoryEventPage> {
    if (before !== undefined && !EVENT_ID.test(before)) throw new Error("Invalid before cursor.");
    if (through !== undefined && !EVENT_ID.test(through)) throw new Error("Invalid through cursor.");
    const throughMonth = through?.slice(0, 7);
    const months = (await this.months()).filter((month) => only === undefined || month === only);
    const events: FactoryEvent[] = [];
    let remaining = budget;
    let pastCursor = before === undefined;
    for (let m = 0; m < months.length; m++) {
      const month = months[m];
      if (!pastCursor && month > before!.slice(0, 7)) continue;
      if (!pastCursor && month < before!.slice(0, 7)) break;
      if (throughMonth && month < throughMonth) break;
      const rows = await this.rows(month);
      let index = rows.length - 1;
      if (!pastCursor) {
        const slot = Number(before!.slice(8));
        if (slot < 1 || slot > rows.length) break;
        index = slot - 2;
        pastCursor = true;
      }
      const floor = month === throughMonth ? Number(through!.slice(8)) - 1 : -1;
      for (; index >= 0 && index >= floor; index--) {
        const event = rows.at(index);
        if (event && include(event)) {
          events.push(copyRow(event));
        }
        if (--remaining === 0 || events.length === limit || index === floor) {
          return { events, nextBefore: index > 0 || m < months.length - 1 ? slotId(month, index + 1) : null };
        }
      }
    }
    if (!pastCursor) throw new Error(`The before cursor ${before} was not found.`);
    return { events, nextBefore: null };
  }

  async list({ limit = 50, before, itemId, runId, kind, scope, since }: EventsQuery = {}): Promise<FactoryEventPage> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("limit must be an integer from 1 to 200.");
    if (before !== undefined && (typeof before !== "string" || !EVENT_ID.test(before))) throw new Error("Invalid before cursor.");
    if (scope !== undefined && !eventScopeSchema.safeParse(scope).success) throw new Error("Invalid event scope.");
    if (since !== undefined && !isTimestamp(since)) throw new Error("Invalid since timestamp.");
    const projectId = scope?.projectId;
    const events: FactoryEvent[] = [];
    const months = await this.months();
    let pastCursor = before === undefined;
    for (const month of months) {
      if (pastCursor && since !== undefined && month < eventFileName(since)) break;
      if (!pastCursor && month > before!.slice(0, 7)) continue;
      if (!pastCursor && month < before!.slice(0, 7)) break;
      const rows = await this.rows(month);
      for (let index = rows.length - 1; index >= 0; index -= 1) {
        const event = rows.at(index);
        if (!event) continue;
        if (!pastCursor) {
          pastCursor = event.id === before;
          if (pastCursor && since !== undefined && month < eventFileName(since)) return { events, nextBefore: null };
          continue;
        }
        if (itemId !== undefined && itemId !== event.itemId) continue;
        if (runId !== undefined && runId !== event.runId) continue;
        if (kind !== undefined && !kind.includes(event.kind)) continue;
        if (projectId !== undefined && projectId !== event.projectId) continue;
        if (since !== undefined && compareTimestamps(event.at, since) < 0) continue;
        if (events.length === limit) return { events, nextBefore: events[events.length - 1].id };
        events.push(copyRow(event));
      }
    }
    if (!pastCursor) throw new Error(`The before cursor ${before} was not found.`);
    return { events, nextBefore: null };
  }
}
