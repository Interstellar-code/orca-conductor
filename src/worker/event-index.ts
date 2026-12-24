import { closeSync, openSync, readSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";

const NEWLINE = 10;
const ANCHOR_BYTES = 256;

export interface MonthIndex {
  /** Finished lines, including malformed and blank ones: each uses an event slot. */
  lines: number;
  /** An unfinished last line, or "". */
  tail: string;
  has(operationId: string): boolean;
}

/** Counts lines and collects operation ids, reading only what was added since the last look. */
class IndexedMonth implements MonthIndex {
  lines = 0;
  tail = "";
  private readonly keys = new Set<string>();
  private offset = 0;
  private anchor = Buffer.alloc(0);
  private seen = "";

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
    if (!this.seen.startsWith(`${file}:`) || size < this.offset) return false;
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
    for (let at = finished.indexOf(NEWLINE); at !== -1; at = finished.indexOf(NEWLINE, at + 1)) this.lines++;
    for (const [, key] of finished.toString("utf8").matchAll(/"dedupKey":("(?:[^"\\]|\\.)*")/g)) {
      // JSON.parse also copies the key; a slice would keep the whole month's text in memory.
      try { this.keys.add(JSON.parse(key!) as string); } catch { /* A malformed row holds no operation. */ }
    }
    this.tail = bytes.subarray(end).toString("utf8");
    this.offset += end;
    this.anchor = Buffer.from(Buffer.concat([this.anchor, finished.subarray(-ANCHOR_BYTES)]).subarray(-ANCHOR_BYTES));
    this.seen = seen;
  }
}

/** Spares each append a read of the whole month. The files stay the only record; this is rebuilt whenever one is replaced. */
export class EventIndex {
  private readonly months = new Map<string, IndexedMonth>();

  has(month: string): boolean {
    return this.months.has(month);
  }

  async read(month: string, path: string): Promise<MonthIndex> {
    const known = this.months.get(month);
    if (known?.catchUp(path)) return known;
    const { seen } = IndexedMonth.stamp(path);
    const fresh = new IndexedMonth();
    fresh.add(await readFile(path), seen);
    this.months.set(month, fresh);
    return fresh;
  }
}
