import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { isWorkItemId } from "../shared/factory-ids";
import { normalizeItemFlow, type ItemFlow } from "../shared/item-flow";
import { validateFactoryPaths, workItemFile } from "../shared/paths";
import { compareTimestamps, currentVisit, isTimestamp, newWorkItemId, normalizeCreateInput, normalizeStageInput, normalizeWorkItem, WORK_ITEM_STATUSES, type CreateWorkItemInput, type SetWorkItemStageInput, type WorkItem, type WorkItemStatus } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";
import { acquireWorkLock, type WorkLockOptions } from "./work-lock";

const itemRecordSchema = z.looseObject({
  recordVersion: z.literal(1),
  item: z.unknown(),
  revision: z.int().nonnegative(),
  receipts: z.record(z.string().min(1), z.looseObject({
    visitOrdinal: z.int().nonnegative().nullable(),
    acknowledged: z.boolean(),
  })),
});

type ItemRecord = { item: WorkItem; privateRecord?: z.infer<typeof itemRecordSchema> };

export class WorkItems {
  private readonly lockOptions: WorkLockOptions;
  private readonly diagnosed = new Set<string>();
  onChange?: () => void;

  constructor(private readonly dir: string, options: Pick<WorkLockOptions, "stateRoot" | "log"> = {}) {
    this.lockOptions = { ...options, loggedBusy: new Set() };
  }

  async all(): Promise<WorkItem[]> {
    const items: WorkItem[] = [];
    for await (const record of this.records()) items.push(record.item);
    items.sort((a, b) => compareTimestamps(b.updatedAt, a.updatedAt) || b.id.localeCompare(a.id));
    return items;
  }

  private async *records(): AsyncGenerator<ItemRecord> {
    if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "items")) return;
    for (const name of await readdir(join(this.dir, "items"))) {
      if (!name.endsWith(".json")) continue;
      const path = join(this.dir, "items", name);
      const id = name.slice(0, -5);
      const record = isWorkItemId(id) ? await this.read(id) : undefined;
      if (record) {
        yield record;
      } else if (!isWorkItemId(id) && !this.diagnosed.has(path)) {
        this.diagnosed.add(path);
        this.lockOptions.log?.(`Invalid work item record: ${path}`);
      }
    }
  }

  async get(id: string): Promise<WorkItem | undefined> {
    if (!isWorkItemId(id)) return undefined;
    return (await this.read(id))?.item;
  }

  async queuedItems(projectId: string): Promise<WorkItem[]> {
    const queued: WorkItem[] = [];
    for await (const { item, privateRecord } of this.records()) {
      if (!privateRecord || item.projectId !== projectId || item.flow !== null || item.status === "shipped" || item.status === "ended") continue;
      const ordinal = item.visits.length - 1;
      const visit = item.visits[ordinal];
      if (!visit || visit.leftAt !== null) continue;
      if (Object.values(privateRecord.receipts).some(({ visitOrdinal, acknowledged }) => visitOrdinal === ordinal && acknowledged)) {
        queued.push(item);
      }
    }
    return queued.sort((a, b) => compareTimestamps(a.visits.at(-1)!.at, b.visits.at(-1)!.at) || a.id.localeCompare(b.id));
  }

  /**
   * The item ids the files on disk already claim: each file's canonical basename, plus the record id that parses out of
   * it, so a file named for one id but recording another reserves both. Unparseable bytes claim only their basename.
   * A damaged record therefore also holds its own filename (see create).
   */
  private async claimed(): Promise<Set<string>> {
    const claimed = new Set<string>();
    let names: string[];
    try {
      names = await readdir(join(this.dir, "items"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return claimed;
      throw error;
    }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      // The chain is checked down to the file before its bytes are read, as every read does (plan §3.4).
      if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "items", name)) continue;
      const basename = name.slice(0, -5);
      if (isWorkItemId(basename)) claimed.add(basename);
      // A read failure rejects (plan §3.4): an unreadable record may hold an id, so creating past it could reuse one.
      const raw = await readFile(join(this.dir, "items", name), "utf8");
      try {
        const parsed: unknown = JSON.parse(raw);
        const saved = typeof parsed === "object" && parsed !== null && "recordVersion" in parsed && "item" in parsed ? parsed.item : parsed;
        const recordId = typeof saved === "object" && saved !== null && "id" in saved ? saved.id : undefined;
        if (isWorkItemId(recordId)) claimed.add(recordId);
      } catch (error) {
        // Unparseable bytes cannot name an id; a canonical basename above already holds its filename.
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    return claimed;
  }

  // undefined means missing; null means the existing record is damaged.
  private async read(id: string): Promise<ItemRecord | null | undefined> {
    if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "items", `${id}.json`)) return undefined;
    const path = workItemFile(this.dir, id);
    const raw = await readFile(path, "utf8");
    let record: ItemRecord | null = null;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === "object" && parsed !== null && "recordVersion" in parsed) {
        const privateRecord = itemRecordSchema.safeParse(parsed);
        if (privateRecord.success) {
          const item = normalizeWorkItem(privateRecord.data.item);
          if (item) record = { item, privateRecord: privateRecord.data };
        }
      } else {
        const item = normalizeWorkItem(parsed);
        if (item) record = { item };
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (record?.item.id === id) return record;
    if (!this.diagnosed.has(path)) {
      this.diagnosed.add(path);
      this.lockOptions.log?.(`Invalid work item record: ${path}`);
    }
    return null;
  }

  async create(input: CreateWorkItemInput, now: string): Promise<WorkItem> {
    return (await this.createInternal(input, now)).item;
  }

  /** The synchronous predicate must only check the item's identity. */
  async createOnce(input: CreateWorkItemInput, now: string, matches: (item: WorkItem) => boolean): Promise<{ item: WorkItem; created: boolean }> {
    return this.createInternal(input, now, matches);
  }

  private async createInternal(input: CreateWorkItemInput, now: string, matches?: (item: WorkItem) => boolean): Promise<{ item: WorkItem; created: boolean }> {
    if (!isTimestamp(now)) throw new Error("Invalid now timestamp.");
    const fields = normalizeCreateInput(input);
    if (!fields.ok) throw new Error(fields.error);
    const lock = await acquireWorkLock(this.dir, this.lockOptions);
    let item: WorkItem;
    try {
      const { stateRoot } = this.lockOptions;
      if (!validateFactoryPaths(stateRoot, this.dir, "items")) {
        await mkdir(join(this.dir, "items"), { recursive: true, mode: 0o700 });
      }
      if (matches) {
        for await (const record of this.records()) {
          if (matches(record.item)) return { item: record.item, created: false };
        }
      }
      const claimed = await this.claimed();
      let id: string;
      do {
        id = newWorkItemId();
      } while (claimed.has(id) || validateFactoryPaths(stateRoot, this.dir, "items", `${id}.json`));
      item = { version: 1, id, ...fields.value, status: "open", visits: [], createdAt: now, updatedAt: now };
      await writeAtomic(workItemFile(this.dir, id), `${JSON.stringify(item, null, 2)}\n`);
    } finally {
      await lock.release();
    }
    this.onChange?.();
    return { item, created: true };
  }

  async setStage(id: string, input: SetWorkItemStageInput, now: string): Promise<WorkItem> {
    const fields = normalizeStageInput(input);
    if (!fields.ok) throw new Error(fields.error);
    return this.update(id, now, (item) => {
      const visit = currentVisit(item);
      if (visit) visit.leftAt = now;
      const { status, ...stage } = fields.value;
      item.visits.push({ ...stage, at: now, leftAt: null });
      item.status = status;
      return true;
    });
  }

  async setFlowState(id: string, flow: ItemFlow | null, status: WorkItemStatus, now: string): Promise<WorkItem> {
    if (!WORK_ITEM_STATUSES.includes(status)) throw new Error("Invalid work item status.");
    const normalized = normalizeItemFlow(flow);
    return this.update(id, now, (item) => {
      item.flow = normalized;
      item.status = status;
      return true;
    });
  }

  async setStatus(id: string, status: WorkItemStatus, now: string, note?: string): Promise<WorkItem> {
    if (!WORK_ITEM_STATUSES.includes(status)) throw new Error("Invalid work item status.");
    if (note !== undefined && typeof note !== "string") throw new Error("note must be a string.");
    return this.update(id, now, (item) => {
      const visit = note === undefined ? null : currentVisit(item);
      const noteChanged = visit !== null && note !== undefined && visit.note !== note;
      if (item.status === status && !noteChanged) return false;
      if (noteChanged) visit.note = note;
      item.status = status;
      return true;
    });
  }

  private async update(id: string, now: string, patch: (item: WorkItem) => boolean): Promise<WorkItem> {
    if (!isWorkItemId(id)) throw new Error(`Work item ${id} was not found.`);
    if (!isTimestamp(now)) throw new Error("Invalid now timestamp.");
    const lock = await acquireWorkLock(this.dir, this.lockOptions);
    let item: WorkItem;
    try {
      const existing = await this.read(id);
      if (existing === undefined) throw new Error(`Work item ${id} was not found.`);
      if (existing === null) throw new Error(`Work item ${id} is damaged.`);
      const { privateRecord } = existing;
      item = existing.item;
      if (!patch(item)) return item;
      item.updatedAt = now;
      const saved = privateRecord ? { ...privateRecord, item, revision: privateRecord.revision + 1 } : item;
      validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "items", `${id}.json`);
      await writeAtomic(workItemFile(this.dir, id), `${JSON.stringify(saved, null, 2)}\n`);
    } finally {
      await lock.release();
    }
    this.onChange?.();
    return item;
  }
}
