import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { validateFactoryPaths, workItemFile } from "../shared/paths";
import { compareTimestamps, currentVisit, isTimestamp, isWorkItemId, newWorkItemId, normalizeCreateInput, normalizeStageInput, normalizeWorkItem, type CreateWorkItemInput, type SetWorkItemStageInput, type WorkItem } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";
import { acquireWorkLock, type WorkLockOptions } from "./work-lock";

export class WorkItems {
  private readonly lockOptions: WorkLockOptions;
  private readonly diagnosed = new Set<string>();
  onChange?: () => void;

  constructor(private readonly dir: string, options: Pick<WorkLockOptions, "stateRoot" | "log"> = {}) {
    this.lockOptions = { ...options, loggedBusy: new Set() };
  }

  async all(): Promise<WorkItem[]> {
    const { stateRoot } = this.lockOptions;
    if (!validateFactoryPaths(stateRoot, this.dir, "items")) return [];
    const items: WorkItem[] = [];
    for (const name of await readdir(join(this.dir, "items"))) {
      if (!name.endsWith(".json")) continue;
      const path = join(this.dir, "items", name);
      const item = await this.get(name.slice(0, -5));
      if (item) {
        items.push(item);
      } else if (!isWorkItemId(name.slice(0, -5)) && !this.diagnosed.has(path)) {
        this.diagnosed.add(path);
        this.lockOptions.log?.(`Invalid work item record: ${path}`);
      }
    }
    items.sort((a, b) => compareTimestamps(b.updatedAt, a.updatedAt) || b.id.localeCompare(a.id));
    return items;
  }

  async get(id: string): Promise<WorkItem | undefined> {
    if (!isWorkItemId(id)) return undefined;
    return (await this.read(id)) ?? undefined;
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
        const recordId = typeof parsed === "object" && parsed !== null && "id" in parsed ? parsed.id : undefined;
        if (isWorkItemId(recordId)) claimed.add(recordId);
      } catch (error) {
        // Unparseable bytes cannot name an id; a canonical basename above already holds its filename.
        if (!(error instanceof SyntaxError)) throw error;
      }
    }
    return claimed;
  }

  // undefined means missing; null means the existing record is damaged.
  private async read(id: string): Promise<WorkItem | null | undefined> {
    if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "items", `${id}.json`)) return undefined;
    const path = workItemFile(this.dir, id);
    const raw = await readFile(path, "utf8");
    let item: WorkItem | null = null;
    try {
      item = normalizeWorkItem(JSON.parse(raw));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    if (item?.id === id) return item;
    if (!this.diagnosed.has(path)) {
      this.diagnosed.add(path);
      this.lockOptions.log?.(`Invalid work item record: ${path}`);
    }
    return null;
  }

  async create(input: CreateWorkItemInput, now: string): Promise<WorkItem> {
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
    return item;
  }

  async setStage(id: string, input: SetWorkItemStageInput, now: string): Promise<WorkItem> {
    if (!isWorkItemId(id)) throw new Error(`Work item ${id} was not found.`);
    if (!isTimestamp(now)) throw new Error("Invalid now timestamp.");
    const fields = normalizeStageInput(input);
    if (!fields.ok) throw new Error(fields.error);
    const lock = await acquireWorkLock(this.dir, this.lockOptions);
    let item: WorkItem;
    try {
      const existing = await this.read(id);
      if (existing === undefined) throw new Error(`Work item ${id} was not found.`);
      if (existing === null) throw new Error(`Work item ${id} is damaged.`);
      item = existing;
      const visit = currentVisit(item);
      if (visit) visit.leftAt = now;
      const { status, ...stage } = fields.value;
      item.visits.push({ ...stage, at: now, leftAt: null });
      item.status = status;
      item.updatedAt = now;
      validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "items", `${id}.json`);
      await writeAtomic(workItemFile(this.dir, id), `${JSON.stringify(item, null, 2)}\n`);
    } finally {
      await lock.release();
    }
    this.onChange?.();
    return item;
  }
}
