import { createHash, randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { isWorkItemId } from "../shared/factory-ids";
import {
  intakeAddFieldsSchema, intakeAttemptIdSchema, intakeIssueLinkSchema, intakeIssueNumberSchema, intakeRequestIdSchema,
  intakeRequestSchema, intakeSendNumbersSchema, intakeSweepStateSchema, sourceKeyOf,
  type IntakeAbandonedOutcome, type IntakeAddFields, type IntakeAddOutcome, type IntakeIssueLink, type IntakeRequest,
  type IntakeRequestResult, type IntakeSendOutcome, type IntakeSendRow, type IntakeSweepState,
} from "../shared/intake";
import { validateFactoryPaths } from "../shared/paths";
import { syncDirectory, writeAtomic } from "./atomic-write";
import { acquireWorkLock, SHARED_SAVE_WAIT_MS, WORK_LOCK_ATTEMPTS, type WorkLockOptions } from "./work-lock";

const nonempty = z.string().min(1);
const timestamp = z.iso.datetime();
const repositoryName = z.string().regex(/^[a-z0-9-]+\/[a-z0-9_.-]+$/i);
const createOwnerSchema = z.strictObject({ pid: z.number().int().positive(), token: z.uuid() });
type CreateOwner = z.output<typeof createOwnerSchema>;
const createRegistry = Symbol.for("orca-conductor.active-intake-creates");
const processScope = globalThis as typeof globalThis & { [createRegistry]?: Set<string> };
const localCreateTokens = processScope[createRegistry] ??= new Set<string>();

export function trackIntakeOperation() {
  const owner = { pid: process.pid, token: randomUUID() };
  localCreateTokens.add(owner.token);
  return { owner, release: () => { localCreateTokens.delete(owner.token); } };
}

function isActiveOperation(owner: CreateOwner): boolean {
  if (owner.pid === process.pid) return localCreateTokens.has(owner.token);
  try {
    process.kill(owner.pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

const requestEntrySchema = intakeRequestSchema.safeExtend({
  attemptId: intakeAttemptIdSchema,
  createOwner: createOwnerSchema.optional(),
  createFailure: z.strictObject({ code: nonempty, message: nonempty }).nullable(),
}).refine((entry) => entry.outbox.event.projectId === entry.projectId && entry.outbox.at === entry.createdAt);
type RequestEntry = z.output<typeof requestEntrySchema>;

const sendIntentSchema = z.strictObject({
  operationId: nonempty, at: timestamp, priorLabel: z.literal(false), actor: z.literal("user"), acknowledged: z.boolean(),
});
const sendResultSchema = z.union([
  z.strictObject({ number: intakeIssueNumberSchema, result: z.enum(["labelled", "already", "not-open", "not-found", "uncertain", "unattempted"]) }),
  z.strictObject({ number: intakeIssueNumberSchema, result: z.literal("error"), error: nonempty }),
]);
const sendChunkSchema = z.strictObject({
  version: z.literal(1), projectId: nonempty, sendId: intakeAttemptIdSchema, repository: repositoryName, label: nonempty,
  rows: z.array(z.strictObject({ outcome: sendResultSchema, intent: sendIntentSchema.nullable() })).min(1),
}).refine(({ rows }) => {
  const numbers = new Set<number>();
  for (const { outcome, intent } of rows) {
    if (numbers.has(outcome.number)) return false;
    numbers.add(outcome.number);
    if ((outcome.result === "labelled" || outcome.result === "uncertain") && !intent) return false;
    if (intent?.acknowledged && outcome.result !== "labelled") return false;
  }
  return true;
});
export type IntakeSendChunk = z.output<typeof sendChunkSchema>;
export type IntakeSendIntent = z.output<typeof sendIntentSchema>;

const claimSchema = z.strictObject({
  key: nonempty, projectId: nonempty, source: z.enum(["manual", "github"]), requestId: intakeRequestIdSchema.nullable(),
  repository: repositoryName.nullable(), issue: intakeIssueLinkSchema.nullable(), title: nonempty, details: z.string(),
  kind: intakeAddFieldsSchema.shape.kind, goesTo: intakeRequestSchema.shape.goesTo, labels: z.array(z.string()),
  at: timestamp, itemId: z.string().refine(isWorkItemId).nullable(), auditAcknowledged: z.boolean(), routeAcknowledged: z.boolean(),
}).refine((claim) => {
  const { issue, repository, requestId, source } = claim;
  if ((source === "manual") !== (requestId !== null) || (issue !== null) !== (repository !== null)) return false;
  if (claim.itemId === null && (claim.auditAcknowledged || claim.routeAcknowledged)) return false;
  if (issue && repository) return claim.key === sourceKeyOf(claim.projectId, { kind: "github", repository, number: issue.number });
  return requestId !== null && claim.key === sourceKeyOf(claim.projectId, { kind: "manual", requestId });
});
export type IntakeClaim = z.output<typeof claimSchema>;
export type IntakeProject = Pick<IntakeRequest, "projectId" | "projectPath" | "projectName">;

export class IntakeStoreError extends Error {
  constructor(public readonly code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "IntakeStoreError";
  }
}

const digest = (key: string) => createHash("sha256").update(key).digest("hex");
const sendFile = (projectId: string, sendId: string) => `send-${digest(JSON.stringify([projectId, sendId]))}.json`;
const claimFile = (key: string) => `claim-${digest(key)}.json`;
const attemptFile = (projectId: string, attemptId: string) => `attempt-${digest(JSON.stringify([projectId, attemptId]))}.json`;
const requestFile = (id: string) => `${intakeRequestIdSchema.parse(id)}.json`;
const receiptFile = (id: string) => `receipt-${requestFile(id)}`;
const sweepFile = "sweep.json";
const queueName = /^I[\dA-Fa-f]{8}\.json$/;
const historicalName = /^receipt-I[\dA-Fa-f]{8}\.json$/;
const sendName = /^send-[\da-f]{64}\.json$/;
const claimName = /^claim-[\da-f]{64}\.json$/;
const attemptName = /^attempt-[\da-f]{64}\.json$/;
// Older bindRequest implementations reject this unknown record before scanning for an attempt.
const inventoryFile = "active-revision.json";
const revisionSchema = z.uuid();
const isActiveName = (name: string) => queueName.test(name) || sendName.test(name) || claimName.test(name);
const folderFor = (name?: string) => name && (attemptName.test(name) || name.startsWith("duplicate-")) ? "intake-attempts" : "intake";
const duplicateFile = (projectId: string, repository: string, number: number, original: number) =>
  `duplicate-${digest(JSON.stringify([projectId, repository.toLowerCase(), number, original]))}.json`;
const duplicateCloseFile = (repository: string, number: number) =>
  `duplicate-close-${digest(JSON.stringify([repository.toLowerCase(), number]))}.json`;
const duplicateCloseName = /^duplicate-close-[\da-f]{64}\.json$/;
const duplicateSchema = z.enum(["dismissed", "closing", "dispatching", "closed"]);
const duplicateCloseSchema = z.strictObject({
  version: z.literal(1),
  repository: z.string().min(1),
  number: z.number().int().positive(),
  original: z.number().int().positive(),
  projectId: z.string().min(1),
  heldOperation: z.string().min(1).optional(),
  phase: z.enum(["closing", "dispatching", "closed"]),
});
export type DuplicateCloseRecord = z.output<typeof duplicateCloseSchema>;

interface Transaction {
  put(name: string, data: unknown): Promise<void>;
  move(from: string, to: string): Promise<void>;
  remove(name: string): Promise<void>;
}

export function requestResult({ id, title, kind, goesTo, issue, createdAt }: IntakeRequest): IntakeRequestResult {
  return { id, title, kind, goesTo, issue, createdAt };
}

function incompleteCreate(entry: RequestEntry) {
  return { requestId: entry.id, ...entry.createFailure ?? { code: "uncertain-create", message: "The GitHub issue create is not confirmed." } };
}

function requireNotAbandoned(entry: IntakeRequest): void {
  if (entry.openIssue?.state === "abandoned") {
    throw new IntakeStoreError("request-abandoned", `Request ${entry.id} was abandoned. Its GitHub issue may still exist.`);
  }
}

export class IntakeStore {
  private readonly folder: string;
  private readonly lockOptions: WorkLockOptions;
  onChange?: () => void;

  constructor(private readonly dir: string, options: WorkLockOptions = {}) {
    this.folder = join(dir, "intake");
    this.lockOptions = { ...options, loggedBusy: options.loggedBusy ?? new Set() };
  }

  private exists(name?: string): boolean {
    return validateFactoryPaths(this.lockOptions.stateRoot, this.dir, folderFor(name), name);
  }

  private async files(): Promise<string[]> {
    if (!this.exists()) return [];
    const names = await readdir(this.folder);
    for (const name of names) {
      if (name.endsWith(".json") && name !== sweepFile && name !== inventoryFile && !isActiveName(name)
        && !historicalName.test(name)) throw this.damaged(name);
    }
    return names;
  }

  private damaged(name: string, cause?: unknown): IntakeStoreError {
    return new IntakeStoreError("intake-state-damaged", `Damaged intake state: ${join(this.dir, folderFor(name), name)}.`, { cause });
  }

  private async read<T>(name: string, schema: z.ZodType<T>): Promise<T | null> {
    if (!this.exists(name)) return null;
    try {
      return schema.parse(JSON.parse(await readFile(join(this.dir, folderFor(name), name), "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw this.damaged(name, error);
    }
  }

  private async transaction<T>(callback: (tx: Transaction) => Promise<T>, waitMs?: number): Promise<T> {
    const lock = await acquireWorkLock(this.dir, { ...this.lockOptions, ...(waitMs !== undefined && { waitMs }) });
    let changed = false;
    let revised = false;
    const reviseInventory = async () => {
      if (revised) return;
      await writeAtomic(join(this.folder, inventoryFile), JSON.stringify(randomUUID()), async () => { this.exists(inventoryFile); }, !this.exists(inventoryFile));
      revised = true;
    };
    try {
      return await callback({
        put: async (name, data) => {
          const folder = folderFor(name);
          const path = join(this.dir, folder);
          if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, folder)) {
            await mkdir(path, { mode: 0o700 });
            await syncDirectory(this.dir);
          }
          if (!this.exists(name) && isActiveName(name)) await reviseInventory();
          await writeAtomic(join(path, name), `${JSON.stringify(data)}\n`, async () => { this.exists(name); }, true);
          changed = true;
        },
        move: async (from, to) => {
          if (!this.exists(from) || this.exists(to)) throw this.damaged(from);
          if (isActiveName(from) || isActiveName(to)) await reviseInventory();
          await rename(join(this.folder, from), join(this.folder, to));
          await syncDirectory(this.folder);
          changed = true;
        },
        remove: async (name) => {
          if (!this.exists(name)) return;
          if (isActiveName(name)) await reviseInventory();
          const folder = join(this.dir, folderFor(name));
          await unlink(join(folder, name));
          await syncDirectory(folder);
          changed = true;
        },
      });
    } finally {
      await lock.release();
      if (changed) this.onChange?.();
    }
  }

  // One owner per GitHub issue, even if another project or candidate names
  // the same issue. Keep only the claim on disk while the owner contacts GitHub.
  async withDuplicateClaim<T>(repository: string, number: number, run: () => Promise<T>): Promise<T> {
    const name = `duplicate-claim-${digest(JSON.stringify([repository.toLowerCase(), number]))}.json`;
    const claim = trackIntakeOperation();
    try {
      await this.transaction(async (tx) => {
        const owner = await this.read(name, createOwnerSchema);
        if (owner && isActiveOperation(owner)) {
          throw new IntakeStoreError("duplicate-busy", "Another review of this issue is in progress. Refresh the Inbox.");
        }
        // A dead worker leaves its review phase intact for reconciliation.
        await tx.put(name, claim.owner);
      });
      try {
        return await run();
      } finally {
        await this.transaction(async (tx) => {
          const owner = await this.read(name, createOwnerSchema);
          if (owner?.token === claim.owner.token && owner.pid === claim.owner.pid) await tx.remove(name);
        });
      }
    } finally {
      claim.release();
    }
  }

  async duplicateCloseState(repository: string, number: number): Promise<DuplicateCloseRecord | null> {
    return this.read(duplicateCloseFile(repository, number), duplicateCloseSchema);
  }

  async listUnresolvedDuplicateCloses(repository: string): Promise<DuplicateCloseRecord[]> {
    if (!validateFactoryPaths(this.lockOptions.stateRoot, this.dir, "intake-attempts")) return [];
    const repo = repository.toLowerCase();
    let names: string[];
    try {
      names = await readdir(join(this.dir, "intake-attempts"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    const records: DuplicateCloseRecord[] = [];
    for (const name of names) {
      if (!duplicateCloseName.test(name)) continue;
      const record = await this.read(name, duplicateCloseSchema);
      if (record && record.repository === repo && record.phase !== "closed") records.push(record);
    }
    return records;
  }

  async duplicateState(projectId: string, repository: string, number: number, original: number) {
    const close = await this.duplicateCloseState(repository, number);
    if (close && close.original === original) return close.phase;
    return this.read(duplicateFile(projectId, repository, number, original), duplicateSchema);
  }

  async transitionDuplicateClose(
    repository: string,
    number: number,
    expected: { phase: "closing" | "dispatching"; original: number } | null,
    next: Omit<DuplicateCloseRecord, "version" | "repository" | "number"> | null,
  ): Promise<void> {
    const repo = repository.toLowerCase();
    const name = duplicateCloseFile(repo, number);
    await this.transaction(async (tx) => {
      const current = await this.read(name, duplicateCloseSchema);
      if (current?.phase === "closed" && next?.phase === "closed" && current.original === next.original) return;
      const matches = expected === null
        ? current === null
        : current !== null && current.phase === expected.phase && current.original === expected.original;
      if (!matches) throw new IntakeStoreError("duplicate-stale", "Duplicate review changed. Refresh the Inbox.");
      if (next === null) await tx.remove(name);
      else await tx.put(name, { version: 1, repository: repo, number, ...next });
    });
  }

  async dismissDuplicate(
    projectId: string,
    repository: string,
    number: number,
    original: number,
    expectedClose: { phase: "closing" | "dispatching"; original: number } | null = null,
  ): Promise<void> {
    const repo = repository.toLowerCase();
    const closeName = duplicateCloseFile(repo, number);
    const pairName = duplicateFile(projectId, repo, number, original);
    await this.transaction(async (tx) => {
      const currentClose = await this.read(closeName, duplicateCloseSchema);
      if (expectedClose === null) {
        if (currentClose !== null) throw new IntakeStoreError("duplicate-stale", "Duplicate review changed. Refresh the Inbox.");
      } else if (!currentClose || currentClose.phase !== expectedClose.phase || currentClose.original !== expectedClose.original) {
        throw new IntakeStoreError("duplicate-stale", "Duplicate review changed. Refresh the Inbox.");
      }
      if (currentClose) await tx.remove(closeName);
      await tx.put(pairName, "dismissed");
    });
  }

  private async readRequest(name: string): Promise<RequestEntry | null> {
    const entry = await this.read(name, requestEntrySchema);
    if (entry && name !== requestFile(entry.id) && name !== receiptFile(entry.id)) throw this.damaged(name);
    return entry;
  }

  private async *requests(history: boolean): AsyncGenerator<RequestEntry> {
    for (const name of await this.files()) {
      if (!queueName.test(name) && !(history && historicalName.test(name))) continue;
      const entry = await this.readRequest(name)
        ?? (history && queueName.test(name) ? await this.readRequest(`receipt-${name}`) : null);
      if (entry) yield entry;
    }
  }

  private async inventoryVersion(): Promise<string | null> {
    if (!this.exists()) return null;
    const revision = await this.read(inventoryFile, revisionSchema);
    // A pre-upgrade worker can still finish a previously dispatched membership write.
    const { dev, ino, mtimeNs, ctimeNs } = await lstat(this.folder, { bigint: true });
    return `${revision}:${dev}:${ino}:${mtimeNs}:${ctimeNs}`;
  }

  async snapshot(projectId: string): Promise<{ requests: IntakeRequest[]; claims: IntakeClaim[]; sends: IntakeSendChunk[]; sweep: IntakeSweepState["projects"][string] | null }> {
    // Capture the membership revision under the lock on both sides of directory enumeration.
    // Once it matches, only active names and sweep state are read under the second acquisition.
    for (let attempt = 0; attempt < WORK_LOCK_ATTEMPTS; attempt++) {
      const revision = await this.transaction(() => this.inventoryVersion(), SHARED_SAVE_WAIT_MS);
      const names = (await this.files()).filter(isActiveName);
      const result = await this.transaction(async () => {
        if (revision !== await this.inventoryVersion()) return null;
        const requests: IntakeRequest[] = [];
        const claims: IntakeClaim[] = [];
        const sends: IntakeSendChunk[] = [];
        for (const name of names) {
          if (queueName.test(name)) {
            const request = await this.readRequest(name);
            if (request?.projectId === projectId) requests.push(request);
          } else if (claimName.test(name)) {
            const claim = await this.readClaim(name);
            if (claim?.projectId === projectId) claims.push(claim);
          } else {
            const send = await this.readSend(name);
            if (send?.projectId === projectId) sends.push(send);
          }
        }
        return { requests, claims, sends, sweep: await this.sweepState(projectId) };
      }, SHARED_SAVE_WAIT_MS);
      if (result) return result;
    }
    throw new IntakeStoreError("state-lock-busy", "The intake inventory changed during each snapshot attempt.");
  }

  async listRequests(projectId: string): Promise<IntakeRequest[]> {
    const requests: IntakeRequest[] = [];
    for await (const entry of this.requests(false)) if (entry.projectId === projectId) requests.push(entry);
    return requests;
  }

  async getRequest(projectId: string, id: string): Promise<IntakeRequest | null> {
    return this.requestById(projectId, id);
  }

  private async requestById(projectId: string, id: string): Promise<RequestEntry | null> {
    const entry = await this.readRequest(requestFile(id)) ?? await this.readRequest(receiptFile(id));
    return entry?.projectId === projectId ? entry : null;
  }

  private async legacyAttempt(projectId: string, attemptId: string): Promise<RequestEntry | null> {
    for await (const entry of this.requests(true)) if (entry.projectId === projectId && entry.attemptId === attemptId) return entry;
    return null;
  }

  private async requestByAttempt(projectId: string, attemptId: string, legacy: RequestEntry | null, tx?: Transaction): Promise<RequestEntry | null> {
    const name = attemptFile(projectId, attemptId);
    const indexed = await this.read(name, requestEntrySchema);
    if (indexed && (indexed.projectId !== projectId || indexed.attemptId !== attemptId)) throw this.damaged(name);
    if (indexed) {
      const current = await this.requestById(projectId, indexed.id);
      if (current) {
        if (current.attemptId !== attemptId) throw this.damaged(name);
        return current;
      }
      throw this.damaged(name);
    }
    if (legacy) {
      const current = await this.requestById(projectId, legacy.id);
      if (current) {
        if (tx) await tx.put(name, current);
        return current;
      }
    }
    return null;
  }

  private async withAttempt<T>(projectId: string, attemptId: string, use: (tx: Transaction, legacy: RequestEntry | null) => Promise<T>, bind = false): Promise<T> {
    const name = attemptFile(projectId, attemptId);
    for (let attempt = 0; attempt < WORK_LOCK_ATTEMPTS; attempt++) {
      const first = await this.transaction(async (tx) => {
        if (this.exists(name)) return { found: true as const, value: await use(tx, null) };
        // Fence legacy Add binding under its own work lock before releasing it for the scan.
        if (bind && !this.exists(inventoryFile)) await tx.put(inventoryFile, randomUUID());
        return { found: false as const, revision: await this.inventoryVersion() };
      });
      if (first.found) return first.value;
      const legacy = await this.legacyAttempt(projectId, attemptId);
      const next = await this.transaction(async (tx) => {
        // Queue creation can survive a crash before its attempt index is installed.
        if (this.exists(name) || first.revision === await this.inventoryVersion()) {
          return { value: await use(tx, legacy) };
        }
        return null;
      });
      if (next) return next.value;
    }
    throw new IntakeStoreError("state-lock-busy", "The intake inventory changed during each Add lookup attempt.");
  }

  async addOutcome(projectId: string, attemptId: string, onMissing?: () => void): Promise<IntakeAddOutcome> {
    const attempt = intakeAttemptIdSchema.parse(attemptId);
    return this.withAttempt(projectId, attempt, async (_tx, legacy) => {
      const entry = await this.requestByAttempt(projectId, attempt, legacy);
      if (!entry) {
        onMissing?.();
        return { state: "not-seen" };
      }
      if (entry.openIssue?.state === "abandoned") return { state: "abandoned", ...incompleteCreate(entry) };
      if (entry.openIssue && entry.openIssue.state !== "committed") return { state: "incomplete", ...incompleteCreate(entry) };
      return { state: "committed", request: requestResult(entry) };
    });
  }

  async bindRequest(project: IntakeProject, attemptId: string, fields: IntakeAddFields, repository: string | null, at: string, guard?: () => void): Promise<IntakeRequest> {
    const input = intakeAddFieldsSchema.parse(fields);
    const attempt = intakeAttemptIdSchema.parse(attemptId);
    return this.withAttempt(project.projectId, attempt, async (tx, legacy) => {
      guard?.();
      const existing = await this.requestByAttempt(project.projectId, attempt, legacy, tx);
      if (existing) {
        const { title, details, kind, goesTo, openIssue } = existing;
        const bound = { title, details, kind, goesTo, openIssue: openIssue !== null };
        if (JSON.stringify(bound) !== JSON.stringify(input)) throw new IntakeStoreError("attempt-conflict", "This Add attempt already has different fields.");
        return existing;
      }
      if (input.openIssue && repository === null) throw new IntakeStoreError("no-repository", "No GitHub repository is configured for this project.");
      let id: string;
      do { id = `I${randomBytes(4).toString("hex").toUpperCase()}`; } while (this.exists(requestFile(id)) || this.exists(receiptFile(id)));
      const { title, details, kind, goesTo } = input;
      const entry = requestEntrySchema.parse({
        ...project, version: 1, id, attemptId: attempt, title, details, kind, goesTo, issue: null, createFailure: null,
        openIssue: input.openIssue ? {
          repository: repository!.toLowerCase(), marker: `<!-- conductor-intake:${id}:${randomUUID()} -->`, state: "unattempted",
        } : null,
        createdAt: at, actor: "user",
        outbox: {
          at, operationId: `request-added:${id}`, acknowledged: false,
          event: { kind: "you", action: "request-added", text: `Request added: ${title}`, projectId: project.projectId, actor: "user" },
        },
      });
      await tx.put(requestFile(id), entry);
      await tx.put(attemptFile(project.projectId, attempt), entry);
      return entry;
    }, true);
  }

  private updateRequest<T>(projectId: string, id: string, update: (entry: RequestEntry) => { value: T; next?: RequestEntry }): Promise<T> {
    return this.transaction(async (tx) => {
      const entry = await this.requestById(projectId, id);
      if (!entry) throw new IntakeStoreError("request-not-found", `Request ${id} was not found in this project.`);
      const { value, next } = update(entry);
      if (next) {
        if (!this.exists(requestFile(id))) throw new IntakeStoreError("request-completed", `Request ${id} was already completed.`);
        await tx.put(requestFile(id), requestEntrySchema.parse(next));
        if (next.openIssue?.state === "abandoned" && next.outbox.acknowledged) await tx.move(requestFile(id), receiptFile(id));
      } else if (entry.openIssue?.state === "abandoned" && entry.outbox.acknowledged && this.exists(requestFile(id))) {
        await tx.move(requestFile(id), receiptFile(id));
      }
      return value;
    });
  }

  abandon(projectId: string, id: string): Promise<IntakeAbandonedOutcome> {
    return this.updateRequest<IntakeAbandonedOutcome>(projectId, id, (entry) => {
      const value = { state: "abandoned" as const, ...incompleteCreate(entry) };
      if (entry.openIssue?.state === "abandoned") return { value };
      if (entry.createOwner && isActiveOperation(entry.createOwner)) {
        throw new IntakeStoreError("create-active", `A create for ${id} is still active.`);
      }
      if (entry.openIssue?.state !== "in-flight") {
        throw new IntakeStoreError("request-not-in-flight", `Request ${id} has no unresolved in-flight GitHub create.`);
      }
      return { value, next: { ...entry, createOwner: undefined, openIssue: { ...entry.openIssue, state: "abandoned" } } };
    });
  }

  reserveCreate(projectId: string, id: string, createOwner?: CreateOwner): Promise<{ granted: boolean; request: IntakeRequest }> {
    return this.updateRequest<{ granted: boolean; request: IntakeRequest }>(projectId, id, (entry) => {
      requireNotAbandoned(entry);
      if (entry.openIssue?.state !== "unattempted") return { value: { granted: false, request: entry } };
      const next = { ...entry, openIssue: { ...entry.openIssue, state: "in-flight" as const }, createOwner, createFailure: null };
      return { value: { granted: true, request: next }, next };
    });
  }

  recordCreateFailure(projectId: string, id: string, code: string, message: string, definitive: boolean): Promise<IntakeRequest> {
    return this.updateRequest(projectId, id, (entry) => {
      requireNotAbandoned(entry);
      if (entry.openIssue?.state !== "in-flight") return { value: entry };
      const next = {
        ...entry, createOwner: undefined, createFailure: { code, message },
        openIssue: { ...entry.openIssue, state: definitive ? "unattempted" as const : "in-flight" as const },
      };
      return { value: next, next };
    });
  }

  confirmCreate(projectId: string, id: string, issue: IntakeIssueLink, issueLabels?: string[]): Promise<IntakeRequest> {
    return this.updateRequest(projectId, id, (entry) => {
      requireNotAbandoned(entry);
      if (entry.openIssue?.state === "committed" && entry.issue?.number === issue.number) return { value: entry };
      if (entry.openIssue?.state !== "in-flight") throw new IntakeStoreError("unverified-claim", `No in-flight create for ${id}.`);
      const next = { ...entry, issue, issueLabels, createOwner: undefined, createFailure: null, openIssue: { ...entry.openIssue, state: "committed" as const } };
      return { value: next, next };
    });
  }

  acknowledgeRequest(projectId: string, id: string, operationId: string): Promise<void> {
    return this.updateRequest(projectId, id, (entry) => {
      if (entry.outbox.operationId !== operationId) throw this.damaged(requestFile(id));
      return entry.outbox.acknowledged ? { value: undefined } : {
        value: undefined, next: { ...entry, outbox: { ...entry.outbox, acknowledged: true } },
      };
    });
  }

  private async readSend(name: string): Promise<IntakeSendChunk | null> {
    const chunk = await this.read(name, sendChunkSchema);
    if (chunk && name !== sendFile(chunk.projectId, chunk.sendId)) throw this.damaged(name);
    return chunk;
  }

  async listSends(projectId: string): Promise<IntakeSendChunk[]> {
    const chunks: IntakeSendChunk[] = [];
    for (const name of await this.files()) {
      if (!sendName.test(name)) continue;
      const chunk = await this.readSend(name);
      if (chunk?.projectId === projectId) chunks.push(chunk);
    }
    return chunks;
  }

  bindSend(projectId: string, sendId: string, repository: string, label: string, numbers: number[]): Promise<IntakeSendChunk> {
    const id = intakeAttemptIdSchema.parse(sendId);
    const ordered = intakeSendNumbersSchema.parse(numbers);
    if (new Set(ordered).size !== ordered.length) throw new IntakeStoreError("invalid-input", "Send issue numbers must be unique.");
    return this.transaction(async (tx) => {
      const name = sendFile(projectId, id);
      const entry = await this.readSend(name);
      if (entry) {
        if (entry.rows.length !== ordered.length || entry.rows.some(({ outcome }, i) => outcome.number !== ordered[i])) {
          throw new IntakeStoreError("send-conflict", "This Send ID already has a different issue list.");
        }
        return entry;
      }
      const chunk = sendChunkSchema.parse({
        version: 1, projectId, sendId: id, repository: repository.toLowerCase(), label,
        rows: ordered.map((number) => ({ outcome: { number, result: "unattempted" }, intent: null })),
      });
      await tx.put(name, chunk);
      return chunk;
    });
  }

  sendOutcome(projectId: string, sendId: string): Promise<IntakeSendOutcome> {
    return this.transaction(async () => {
      const chunk = await this.readSend(sendFile(projectId, intakeAttemptIdSchema.parse(sendId)));
      if (!chunk) return { state: "not-seen" };
      const results = chunk.rows.map(({ outcome }) => outcome);
      return results.every(isSendFinal) ? { state: "committed", results } : { state: "incomplete", results };
    });
  }

  private updateSend<T>(chunk: IntakeSendChunk, number: number, patch: (entry: IntakeSendChunk, row: IntakeSendChunk["rows"][number]) => Promise<T> | T): Promise<T> {
    return this.transaction(async (tx) => {
      const name = sendFile(chunk.projectId, chunk.sendId);
      const entry = await this.readSend(name);
      const index = entry?.rows.findIndex(({ outcome }) => outcome.number === number) ?? -1;
      if (!entry || index === -1) throw new IntakeStoreError("send-not-found", `Issue #${number} was not bound to this Send.`);
      const row = entry.rows[index];
      const outcome = row.outcome;
      const intent = row.intent;
      const result = await patch(entry, row);
      if (outcome !== row.outcome || intent !== row.intent) await tx.put(name, sendChunkSchema.parse(entry));
      return result;
    });
  }

  private async sendSourceState(chunk: IntakeSendChunk, number: number): Promise<{ generation: number; uncertain: boolean }> {
    let generation = 0;
    let uncertain = false;
    const label = chunk.label.toLowerCase();
    for (const other of await this.listSends(chunk.projectId)) {
      if (other.repository !== chunk.repository || other.label.toLowerCase() !== label) continue;
      const row = other.rows.find(({ outcome }) => outcome.number === number);
      if (row?.outcome.result === "labelled") generation++;
      if (row?.outcome.result === "uncertain") uncertain = true;
    }
    return { generation, uncertain };
  }

  /** Snapshot before GitHub I/O: each newly confirmed durable write invalidates an older observation. */
  sendGeneration(chunk: IntakeSendChunk, number: number): Promise<number> {
    return this.transaction(async () => (await this.sendSourceState(chunk, number)).generation);
  }

  reserveSend(chunk: IntakeSendChunk, number: number, priorLabel: boolean, at: string, observedGeneration: number, guard?: () => void): Promise<IntakeSendIntent | null> {
    return this.updateSend(chunk, number, async (entry, row) => {
      guard?.();
      if (row.outcome.result !== "unattempted") return null;
      const { generation, uncertain } = await this.sendSourceState(entry, number);
      if (uncertain) return null;
      if (generation !== observedGeneration) {
        throw new IntakeStoreError("send-observation-stale", `The factory label changed while checking issue #${number}.`);
      }
      if (priorLabel) {
        row.outcome = { number, result: "already" };
        return null;
      }
      row.intent = { operationId: `send:${digest(JSON.stringify([entry.projectId, entry.sendId, number]))}`, at, priorLabel: false, actor: "user", acknowledged: false };
      row.outcome = { number, result: "uncertain" };
      return row.intent;
    });
  }

  recordSendResult(chunk: IntakeSendChunk, result: IntakeSendRow, operationId?: string): Promise<void> {
    return this.updateSend(chunk, result.number, (_, row) => {
      if (isSendFinal(row.outcome)) return;
      if (row.intent && row.intent.operationId !== operationId) return;
      if (result.result === "labelled" && !row.intent) throw new IntakeStoreError("unverified-send", "No durable Send intent to confirm.");
      row.outcome = result;
    });
  }

  acknowledgeSend(chunk: IntakeSendChunk, number: number, operationId: string): Promise<void> {
    return this.updateSend(chunk, number, (_, row) => {
      if (row.outcome.result !== "labelled" || row.intent?.operationId !== operationId) {
        throw new IntakeStoreError("unverified-send", "No matching confirmed Send intent to acknowledge.");
      }
      if (!row.intent.acknowledged) row.intent = { ...row.intent, acknowledged: true };
    });
  }

  private async readClaim(name: string): Promise<IntakeClaim | null> {
    const claim = await this.read(name, claimSchema);
    if (claim && name !== claimFile(claim.key)) throw this.damaged(name);
    return claim;
  }

  async listClaims(projectId: string): Promise<IntakeClaim[]> {
    const claims: IntakeClaim[] = [];
    for (const name of await this.files()) {
      if (!claimName.test(name)) continue;
      const claim = await this.readClaim(name);
      if (claim?.projectId === projectId) claims.push(claim);
    }
    return claims;
  }

  bindClaim(claim: IntakeClaim, admit?: () => Promise<void>): Promise<IntakeClaim> {
    return this.transaction(async (tx) => {
      const name = claimFile(claim.key);
      const existing = await this.readClaim(name);
      await admit?.();
      if (existing) return existing;
      await tx.put(name, claimSchema.parse(claim));
      return claim;
    });
  }

  private updateClaim(key: string, patch: (claim: IntakeClaim) => IntakeClaim): Promise<void> {
    return this.transaction(async (tx) => {
      const name = claimFile(key);
      const claim = await this.readClaim(name);
      if (!claim) return;
      const next = patch(claim);
      if (next !== claim) await tx.put(name, claimSchema.parse(next));
    });
  }

  recordClaimItem(key: string, itemId: string): Promise<void> {
    return this.updateClaim(key, (claim) => {
      if (claim.itemId && claim.itemId !== itemId) throw new IntakeStoreError("claim-conflict", `Claim already belongs to ${claim.itemId}.`);
      return claim.itemId === itemId ? claim : { ...claim, itemId };
    });
  }

  acknowledgeClaim(key: string, phase: "auditAcknowledged" | "routeAcknowledged"): Promise<void> {
    return this.updateClaim(key, (claim) => claim[phase] ? claim : { ...claim, [phase]: true });
  }

  completeClaim(key: string): Promise<void> {
    return this.transaction(async (tx) => {
      const name = claimFile(key);
      const claim = await this.readClaim(name);
      if (!claim) return;
      if (!claim.itemId || !claim.auditAcknowledged || !claim.routeAcknowledged) {
        throw new IntakeStoreError("claim-incomplete", "Cannot remove an incomplete intake claim.");
      }
      if (claim.requestId) {
        const receipt = receiptFile(claim.requestId);
        const queued = await this.readRequest(requestFile(claim.requestId));
        const entry = queued ?? await this.readRequest(receipt);
        if (entry?.projectId !== claim.projectId || !entry.outbox.acknowledged || (entry.openIssue && !entry.issue)) {
          throw new IntakeStoreError("claim-incomplete", "Cannot remove a claim before its request and audit are committed.");
        }
        if (queued) await tx.move(requestFile(claim.requestId), receipt);
      }
      await tx.remove(name);
    });
  }

  async sweepState(projectId: string): Promise<IntakeSweepState["projects"][string] | null> {
    const projects = await this.sweepStates();
    return Object.hasOwn(projects, projectId) ? projects[projectId] : null;
  }

  async sweepStates(): Promise<IntakeSweepState["projects"]> {
    return (await this.read(sweepFile, intakeSweepStateSchema))?.projects ?? {};
  }

  recordSweep(projectId: string, sweep: IntakeSweepState["projects"][string]): Promise<void> {
    return this.transaction(async (tx) => {
      const state = await this.read(sweepFile, intakeSweepStateSchema);
      const next = intakeSweepStateSchema.parse({ version: 1, projects: { ...state?.projects, [projectId]: sweep } });
      await tx.put(sweepFile, next);
    });
  }
}

function isSendFinal(outcome: z.output<typeof sendResultSchema>): outcome is IntakeSendRow {
  return outcome.result !== "uncertain" && outcome.result !== "unattempted";
}
