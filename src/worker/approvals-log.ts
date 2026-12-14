import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { validateFactoryPaths, validateStateFile } from "../shared/paths";
import type { ApprovalLast } from "../shared/views";
import { writeAtomic } from "./atomic-write";

const REPLAY_WINDOW = 200;
const issuedOperation = /^owner:(\d+):[0-9a-f-]{36}$/;
const id = z.string().min(1);
const at = z.iso.datetime({ offset: true });
const last = z.strictObject({
  actionId: id, cardId: id, message: z.string(), at, undoable: z.boolean(), undoUntil: z.literal("next-block-start").nullable(),
  worktreePath: z.string().optional(), workspaceId: id.optional(),
}) satisfies z.ZodType<ApprovalLast>;
const recordSchema = z.strictObject({
  projectId: id.nullable(), last,
  gate: z.strictObject({ itemId: id, workstream: id, block: id, visit: id, visitAt: at }).optional(),
});
const entrySchema = z.strictObject({ sequence: z.int().positive(), operationId: id, record: recordSchema.nullable() });
const payloadSchema = z.json();
const pendingSchema = z.strictObject({ operationId: id, payload: payloadSchema });
const stateSchema = z.strictObject({
  version: z.literal(1),
  pending: pendingSchema.nullable(),
  committed: z.array(z.strictObject({ entry: entrySchema, payload: payloadSchema })),
});

type State = z.infer<typeof stateSchema>;
export type ApprovalJournalRecord = z.infer<typeof recordSchema>;
export type ApprovalJournalEntry = z.infer<typeof entrySchema>;

interface JournalTransaction {
  current(): ApprovalJournalEntry | null;
  pending(): State["pending"];
  committed(operationId: string): ApprovalJournalEntry | null;
  prepare(operationId: string, payload: z.infer<typeof payloadSchema>): Promise<void>;
  abort(operationId: string): Promise<void>;
  commit(operationId: string, record: ApprovalJournalRecord | null): Promise<ApprovalJournalEntry>;
}

// A namespace has one serving worker. Queue commit and mirror work across all its projects and callers.
const queues = new Map<string, Promise<unknown>>();

export class ApprovalJournal {
  private readonly authority: string;
  private readonly materialized: string;

  constructor(private readonly dir: string, private readonly stateRoot?: string) {
    this.authority = resolve(dir, "approval-journal.json");
    this.materialized = join(dir, "last.json");
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = (queues.get(this.authority) ?? Promise.resolve()).then(work, work);
    queues.set(this.authority, next);
    const remove = () => { if (queues.get(this.authority) === next) queues.delete(this.authority); };
    void next.then(remove, remove);
    return next;
  }

  private async read(file: string): Promise<string | null> {
    if (!validateFactoryPaths(this.stateRoot, this.dir) || !validateStateFile(file)) return null;
    return readFile(file, "utf8");
  }

  private async save(file: string, value: unknown): Promise<void> {
    if (!validateFactoryPaths(this.stateRoot, this.dir)) throw new Error("Approval journal namespace is missing.");
    validateStateFile(file);
    await writeAtomic(file, `${JSON.stringify(value)}\n`);
  }

  private async state(persistTrim = false): Promise<State> {
    const text = await this.read(this.authority);
    const state = text === null ? { version: 1 as const, pending: null, committed: [] } : stateSchema.parse(JSON.parse(text));
    const ids = new Set<string>();
    const first = state.committed[0]?.entry.sequence ?? 1;
    for (const [index, { entry }] of state.committed.entries()) {
      if (entry.sequence !== first + index || ids.has(entry.operationId)) throw new Error("Invalid committed approval journal order.");
      ids.add(entry.operationId);
    }
    if (state.pending && ids.has(state.pending.operationId)) throw new Error("Committed operation is also pending.");
    if (state.committed.length > REPLAY_WINDOW) {
      state.committed = state.committed.slice(-REPLAY_WINDOW);
      if (persistTrim) await this.save(this.authority, state);
    }
    return state;
  }

  async current(): Promise<ApprovalJournalEntry | null> {
    return (await this.state()).committed.at(-1)?.entry ?? null;
  }

  async operationId(): Promise<string> {
    return `owner:${(await this.current())?.sequence ?? 0}:${randomUUID()}`;
  }

  /** Keep owner operations serialized; an Undo must validate current() here, not from a snapshot read earlier. */
  transact<T>(work: (tx: JournalTransaction) => Promise<T>): Promise<T> {
    return this.exclusive(async () => {
      let state = await this.state();
      const save = async (updated: State) => {
        await this.save(this.authority, updated);
        state = updated;
      };
      const lookup = (operationId: string) => state.committed.find(({ entry }) => entry.operationId === operationId);
      return work({
        current: () => state.committed.at(-1)?.entry ?? null,
        pending: () => state.pending,
        committed: (operationId) => lookup(operationId)?.entry ?? null,
        prepare: async (operationId, payload) => {
          const parsed = pendingSchema.parse({ operationId, payload });
          const replay = lookup(operationId);
          if (replay || state.pending?.operationId === operationId) {
            if (!isDeepStrictEqual(replay ? replay.payload : state.pending?.payload, parsed.payload)) throw new Error("Approval operation payload does not match.");
            return;
          }
          if (state.pending) throw new Error("Another approval operation is pending recovery.");
          const oldest = state.committed[0]?.entry.sequence ?? 1;
          const issued = issuedOperation.exec(operationId);
          if (oldest > 1 && (!issued || Number(issued[1]) < oldest)) throw new Error("This approval operation is no longer replayable.");
          await save({ ...state, pending: parsed });
        },
        abort: async (operationId) => {
          if (state.pending?.operationId !== operationId) return;
          await save({ ...state, pending: null });
        },
        commit: async (operationId, record) => {
          const replay = lookup(operationId);
          if (replay) {
            if (!isDeepStrictEqual(replay.entry.record, record)) throw new Error("Committed approval record does not match.");
            return replay.entry;
          }
          if (state.pending?.operationId !== operationId) throw new Error("Approval operation was not prepared.");
          const entry = entrySchema.parse({ sequence: (state.committed.at(-1)?.entry.sequence ?? 0) + 1, operationId, record });
          await save({ version: 1, pending: null, committed: [...state.committed.slice(1 - REPLAY_WINDOW), { entry, payload: state.pending.payload }] });
          return entry;
        },
      });
    });
  }

  /** Publish only after committing an intent. An old post-lock writer cannot publish over new authority. */
  mirror(entry: ApprovalJournalEntry): Promise<boolean> {
    return this.exclusive(async () => {
      const current = await this.current();
      if (current?.sequence !== entry.sequence || current.operationId !== entry.operationId) return false;
      return this.replaceMirror(current);
    });
  }

  recoverMirror(): Promise<void> {
    return this.exclusive(async () => {
      const current = (await this.state(true)).committed.at(-1)?.entry;
      if (current) await this.replaceMirror(current);
    });
  }

  private async replaceMirror(current: ApprovalJournalEntry): Promise<boolean> {
    const text = await this.read(this.materialized);
    if (text !== null) {
      let value: unknown;
      try { value = JSON.parse(text); } catch { /* an invalid derived view is replaced from authority */ }
      const previous = entrySchema.safeParse(value);
      if (previous.success && (previous.data.sequence > current.sequence || isDeepStrictEqual(previous.data, current))) return false;
    }
    await this.save(this.materialized, current);
    return true;
  }
}
