import { closeSync, openSync, readSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";

const NEWLINE = 10;
const ANCHOR_BYTES = 256;

type ParseRow<Row> = (month: string, index: number, line: string) => Row | null;

export interface MonthIndex<Row> {
  /** Finished lines, including malformed and blank ones: each uses an event slot. */
  lines: number;
  /** An unfinished last line, or "". */
  tail: string;
  /** The finished lines, parsed once; null for one that is not an event. Shared between readers: copy a row before changing or returning it. */
  readonly rows: readonly (Row | null)[];
  has(operationId: string): boolean;
}

/** Parses lines and collects operation ids, reading only what was added since the last look. */
class IndexedMonth<Row> implements MonthIndex<Row> {
  readonly rows: (Row | null)[] = [];
  tail = "";
  private readonly keys = new Set<string>();
  private offset = 0;
  private anchor = Buffer.alloc(0);
  private seen = "";
  private size = 0;

  constructor(private readonly month: string, private readonly parse: ParseRow<Row>) {}

  get lines(): number {
    return this.rows.length;
  }

  static stamp(path: string) {
    const { dev, ino, size, mtimeNs } = statSync(path, { bigint: true });
    return { file: `${dev}:${ino}`, size: Number(size), seen: `${dev}:${ino}:${size}:${mtimeNs}` };
  }

  has(operationId: string): boolean {
    return this.keys.has(operationId) || this.tail.includes(`"dedupKey":${JSON.stringify(operationId)}`);
  }

  /** False when the file is not the indexed one with rows added at its end. Synchronous, so no append can interleave. */
  catchUp(path: string): boolean {
    const { file, size, seen } = IndexedMonth.stamp(path);
    if (seen === this.seen) return true;
    // The same size with a new time is an edit in place, not an append.
    if (!this.seen.startsWith(`${file}:`) || size <= this.size) return false;
    const start = this.offset - this.anchor.length;
    const added = Buffer.alloc(size - start);
    const fd = openSync(path, "r");
    try {
      let read = 0;
      while (read < added.length) {
        const count = readSync(fd, added, read, added.length - read, start + read);
        if (count === 0) return false;
        read += count;
      }
    } finally { closeSync(fd); }
    if (!added.subarray(0, this.anchor.length).equals(this.anchor)) return false;
    this.add(added.subarray(this.anchor.length), seen);
    return true;
  }

  add(bytes: Buffer, seen: string): void {
    const end = bytes.lastIndexOf(NEWLINE) + 1;
    const finished = bytes.subarray(0, end);
    const text = finished.toString("utf8");
    const lines = text.split("\n");
    lines.pop();
    for (const line of lines) this.rows.push(this.parse(this.month, this.rows.length, line));
    for (const [, key] of text.matchAll(/"dedupKey":("(?:[^"\\]|\\.)*")/g)) {
      // JSON.parse also copies the key; a slice would keep the whole month's text in memory.
      try { this.keys.add(JSON.parse(key!) as string); } catch { /* A malformed row holds no operation. */ }
    }
    this.tail = bytes.subarray(end).toString("utf8");
    this.offset += end;
    this.size = this.offset + bytes.length - end;
    this.anchor = Buffer.from(Buffer.concat([this.anchor, finished.subarray(-ANCHOR_BYTES)]).subarray(-ANCHOR_BYTES));
    this.seen = seen;
  }
}

/** Spares each append and each read a pass over the whole month. The files stay the only record; this is rebuilt whenever one is replaced. */
export class EventIndex<Row> {
  private readonly months = new Map<string, IndexedMonth<Row>>();
  private readonly loading = new Map<string, Promise<unknown>>();

  constructor(private readonly parse: ParseRow<Row>) {}

  has(month: string): boolean {
    return this.months.has(month);
  }

  async read(month: string, path: string): Promise<MonthIndex<Row>> {
    for (;;) {
      const known = this.months.get(month);
      if (known?.catchUp(path)) return known;
      const active = this.loading.get(month);
      if (!active) break;
      // Share one full read, then look again: rows may have been added since it began.
      await active.catch(() => undefined);
    }
    const load = this.load(month, path);
    this.loading.set(month, load);
    try {
      return await load;
    } finally {
      this.loading.delete(month);
    }
  }

  private async load(month: string, path: string): Promise<IndexedMonth<Row>> {
    const { seen } = IndexedMonth.stamp(path);
    const fresh = new IndexedMonth<Row>(month, this.parse);
    fresh.add(await readFile(path), seen);
    this.months.set(month, fresh);
    return fresh;
  }
}
