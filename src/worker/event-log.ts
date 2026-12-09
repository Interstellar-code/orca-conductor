import { mkdir, open, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { eventMonthFile, validateFactoryPaths } from "../shared/paths";
import type { EventsQuery, FactoryEventPage } from "../shared/views";
import { EVENT_ID, eventFileName, isEventMonth, isTimestamp, normalizeEventInput, parseEventLine, type AppendFactoryEventInput, type FactoryEvent } from "../shared/work-items";
import { acquireWorkLock, type WorkLockOptions } from "./work-lock";

const slotId = (month: string, slot: number) => `${month}-${String(slot).padStart(6, "0")}`;

export class EventLog {
  private readonly lockOptions: WorkLockOptions;
  private readonly diagnosed = new Set<string>();
  onChange?: () => void;

  constructor(private readonly dir: string, options: Pick<WorkLockOptions, "stateRoot" | "log"> = {}) {
    this.lockOptions = { ...options, loggedBusy: new Set() };
  }

  private async lines(month: string): Promise<{ lines: string[]; separator: string }> {
    const found = validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "events", `${month}.jsonl`);
    const text = found ? await readFile(eventMonthFile(this.dir, month), "utf8") : "";
    if (!text) return { lines: [], separator: "" };
    const lines = text.split("\n");
    const terminated = lines.at(-1) === "";
    if (terminated) lines.pop();
    return { lines, separator: terminated ? "" : "\n" };
  }

  private record(month: string, index: number, line: string): FactoryEvent | null {
    const id = slotId(month, index + 1);
    const event = parseEventLine(line);
    if (event?.id === id && eventFileName(event.at) === month) return event;
    if (!this.diagnosed.has(id)) {
      this.diagnosed.add(id);
      this.lockOptions.log?.(`Invalid factory event record: ${eventMonthFile(this.dir, month)} (slot ${index + 1})`);
    }
    return null;
  }

  async append(input: AppendFactoryEventInput, now: string): Promise<FactoryEvent> {
    if (!isTimestamp(now)) throw new Error("Invalid now timestamp.");
    const fields = normalizeEventInput(input);
    if (!fields.ok) throw new Error(fields.error);
    const month = eventFileName(now);
    const lock = await acquireWorkLock(this.dir, this.lockOptions);
    let event: FactoryEvent;
    try {
      const { stateRoot } = this.lockOptions;
      if (!validateFactoryPaths(stateRoot, this.dir, "events")) {
        await mkdir(join(this.dir, "events"), { recursive: true, mode: 0o700 });
      }
      const { lines, separator } = await this.lines(month);
      if (separator) this.record(month, lines.length - 1, lines[lines.length - 1]);
      event = { id: slotId(month, lines.length + 1), at: now, ...fields.value };
      validateFactoryPaths(stateRoot, this.dir, "events", `${month}.jsonl`);
      const file = await open(eventMonthFile(this.dir, month), "a", 0o600);
      try {
        await file.writeFile(`${separator}${JSON.stringify(event)}\n`, "utf8");
      } finally {
        await file.close();
      }
    } finally {
      await lock.release();
    }
    this.onChange?.();
    return event;
  }

  async list({ limit = 50, before, itemId, runId, kind }: EventsQuery = {}): Promise<FactoryEventPage> {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error("limit must be an integer from 1 to 200.");
    if (before !== undefined && (typeof before !== "string" || !EVENT_ID.test(before))) throw new Error("Invalid before cursor.");
    const events: FactoryEvent[] = [];
    const months = validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "events")
      ? (await readdir(join(this.dir, "events"))).filter((name) => name.endsWith(".jsonl") && isEventMonth(name.slice(0, -6))).sort().reverse()
      : [];
    let pastCursor = before === undefined;
    for (const name of months) {
      const month = name.slice(0, -6);
      if (!pastCursor && month > before!.slice(0, 7)) continue;
      if (!pastCursor && month < before!.slice(0, 7)) break;
      const { lines } = await this.lines(month);
      for (let index = lines.length - 1; index >= 0; index -= 1) {
        const event = this.record(month, index, lines[index]);
        if (!event) continue;
        if (!pastCursor) {
          pastCursor = event.id === before;
          continue;
        }
        if (itemId !== undefined && itemId !== event.itemId) continue;
        if (runId !== undefined && runId !== event.runId) continue;
        if (kind !== undefined && !kind.includes(event.kind)) continue;
        if (events.length === limit) return { events, nextBefore: events[events.length - 1].id };
        events.push(event);
      }
    }
    if (!pastCursor) throw new Error(`The before cursor ${before} was not found.`);
    return { events, nextBefore: null };
  }
}
