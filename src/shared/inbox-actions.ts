import { z } from "zod";
import { INTAKE_SEND_MAX, intakeAddFieldsSchema, intakeIssueLinkSchema, intakeRequestIdSchema, intakeSendNumbersSchema, type IntakeAddFields, type IntakeAddOutcome, type IntakeAddResult, type IntakeSendOutcomeRow, type IntakeSendRow, type IntakeSweepResult } from "./intake";
import type { FactorySettingsView, IntakeApi } from "./views";

export interface InboxProject { projectId: string }
export type InboxSelector = InboxProject | { allProjects: true };
export interface InboxTarget { repository: string; label: string }
export interface InboxSweepBinding {
  root: string;
  revision: string;
  paused?: boolean;
  repository: string | null;
  label: string;
}
export type InboxWriteApi = Pick<IntakeApi, "intakeAddOutcome" | "intakeSendOutcome" | "intakeStatus">
  & { factorySettings(selector: InboxProject): Promise<FactorySettingsView>;
    intakeAdd(input: Parameters<IntakeApi["intakeAdd"]>[0], expectedTarget?: InboxTarget | null, guard?: () => void): ReturnType<IntakeApi["intakeAdd"]>;
    intakeResume(input: Parameters<IntakeApi["intakeResume"]>[0], expectedTarget?: InboxTarget | null): ReturnType<IntakeApi["intakeResume"]>;
    intakeSend(input: Parameters<IntakeApi["intakeSend"]>[0], expectedTarget?: InboxTarget | null, guard?: () => void): ReturnType<IntakeApi["intakeSend"]>;
    intakeSweep(input?: Parameters<IntakeApi["intakeSweep"]>[0], binding?: InboxSweepBinding): ReturnType<IntakeApi["intakeSweep"]>;
  };
export function sameInboxTarget(a: InboxTarget | null, b: InboxTarget | null): boolean {
  return a === b || (a !== null && b !== null && a.repository === b.repository && a.label === b.label);
}

export function inboxTarget(settings: FactorySettingsView, selector: InboxProject): InboxTarget | null {
  if (!settings.ok || settings.projectId !== selector.projectId) return null;
  const { repository, label, enabled } = settings.settings.intake.github;
  return enabled && repository ? { repository, label } : null;
}

const selectorSchema = z.strictObject({ projectId: z.string().min(1) });
export const targetSchema = z.strictObject({ repository: z.string().regex(/^[a-z0-9-]+\/[a-z0-9_.-]+$/i), label: z.string().min(1).max(50) });
const addSchema = z.strictObject({
  version: z.literal(1), kind: z.literal("add"), selector: selectorSchema, attemptId: z.uuid(),
  // Require all fields on disk; defaults apply only to new input.
  fields: intakeAddFieldsSchema.required(), target: targetSchema.nullable(),
  committed: z.strictObject({
    id: intakeRequestIdSchema, title: z.string(), kind: intakeAddFieldsSchema.shape.kind,
    goesTo: intakeAddFieldsSchema.shape.goesTo, issue: intakeIssueLinkSchema.nullable(), createdAt: z.string(),
  }).optional(),
}).refine(({ fields, target }) => fields.openIssue === (target !== null));
const sendSchema = z.strictObject({
  version: z.literal(1), kind: z.literal("send"), selector: selectorSchema, target: targetSchema,
  chunks: z.array(z.strictObject({ sendId: z.uuid(), numbers: intakeSendNumbersSchema, dispatchIntent: z.boolean() })).min(1),
}).refine(({ chunks }) => {
  const ids = new Set<string>();
  const numbers = new Set<number>();
  let tail = false;
  for (const chunk of chunks) {
    if (ids.has(chunk.sendId) || (tail && chunk.dispatchIntent)) return false;
    ids.add(chunk.sendId);
    tail ||= !chunk.dispatchIntent;
    for (const number of chunk.numbers) {
      if (numbers.has(number)) return false;
      numbers.add(number);
    }
  }
  return true;
});
type AddRecord = z.output<typeof addSchema>;
type SendRecord = z.output<typeof sendSchema>;
type Journal = AddRecord | SendRecord;
type JournalStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export type InboxAddState = (IntakeAddOutcome | { state: "unknown"; error: string }) & {
  fields: IntakeAddFields;
  target: InboxTarget | null;
  replyError?: string;
  attemptId?: string;
};
export interface InboxSendSummary {
  target: InboxTarget;
  confirmed: IntakeSendRow[];
  unresolved: number[];
  unsent: number[];
  failed: number[];
  error: string | null;
  batchId?: string;
}
export interface InboxActions {
  readonly enabled: boolean;
  readonly resetIssueChoice?: boolean;
  storageReady(): boolean;
  add(selector: InboxProject, input: IntakeAddFields, target: InboxTarget | null): Promise<InboxAddState>;
  discardAdd?(selector: InboxProject, attemptId: string): Promise<void>;
  checkAdd(selector: InboxProject): Promise<InboxAddState | null>;
  resume(selector: InboxProject, requestId: string): Promise<InboxAddState>;
  send(selector: InboxProject, target: InboxTarget, numbers: readonly number[]): Promise<InboxSendSummary>;
  checkSend(selector: InboxProject): Promise<InboxSendSummary | null>;
  setAsideSend?(selector: InboxProject, batchId: string): Promise<void>;
  acknowledgeSend(selector: InboxProject, expectedBatchId?: string): Promise<InboxSendSummary>;
  sweep(selector: InboxProject, binding?: InboxSweepBinding): Promise<IntakeSweepResult>;
}

export const LIVE_INBOX_DENIED = "Live Inbox actions aren’t enabled yet.";
const deny = async (): Promise<never> => { throw new Error(LIVE_INBOX_DENIED); };
export const productionInboxActions: InboxActions = {
  enabled: false, storageReady: () => false, add: deny, resume: deny, send: deny, acknowledgeSend: deny, sweep: deny,
  checkAdd: async () => null, checkSend: async () => null,
};

const storageError = () => new Error("Inbox recovery storage is unavailable or invalid.");
const prefix = "conductor.inbox.v1/";
const journalKey = (selector: InboxProject, kind: Journal["kind"]) => `${prefix}${encodeURIComponent(selector.projectId)}/${kind}`;
const recordSchema = { add: addSchema, send: sendSchema };

function inboxError(reason: unknown): string {
  if (typeof reason === "string" && reason.trim()) return reason;
  if (reason && typeof reason === "object" && "message" in reason && typeof reason.message === "string" && reason.message.trim()) return reason.message;
  return "The worker did not answer";
}

function terminalSendRow(row: IntakeSendOutcomeRow | undefined): row is IntakeSendRow {
  return row !== undefined && row.result !== "uncertain" && row.result !== "unattempted";
}

export function createInboxActions(api: InboxWriteApi, storage: JournalStorage, options?: {
  retainCommitted?: boolean;
  withJournalLock?: (change: () => void) => Promise<void>;
  releaseMissing?: (projectId: string, attemptId: string, clear: () => void) => Promise<void>;
}): InboxActions {
  const known = new Map<string, string>();
  const active = new Set<string>();
  const addStates = new Map<string, InboxAddState>();
  const sendStates = new Map<string, InboxSendSummary>();

  function load<K extends Journal["kind"]>(selector: InboxProject, kind: K): z.output<(typeof recordSchema)[K]> | null {
    const key = journalKey(selector, kind);
    try {
      const raw = storage.getItem(key);
      // Only a new operation may adopt another worker's snapshot. In-flight writes
      // still compare with the exact bytes they read before dispatch.
      if (known.has(key) && raw !== known.get(key)) {
        if (!options?.withJournalLock) throw storageError();
        known.delete(key);
        if (kind === "add") addStates.delete(selector.projectId);
        else sendStates.delete(selector.projectId);
      }
      if (raw === null) return null;
      const record = recordSchema[kind].parse(JSON.parse(raw)) as z.output<(typeof recordSchema)[K]>;
      if (record.selector.projectId !== selector.projectId || JSON.stringify(record) !== JSON.stringify(JSON.parse(raw))) throw storageError();
      known.set(key, raw);
      return record;
    } catch { throw storageError(); }
  }
  // Serialize only the compare-and-replace. No host or GitHub call runs in this section.
  const changeJournal = options?.withJournalLock ?? (async (change: () => void) => change());
  const persist = (record: Journal) => changeJournal(() => {
    const key = journalKey(record.selector, record.kind);
    try {
      if (storage.getItem(key) !== (known.get(key) ?? null)) throw storageError();
      const raw = JSON.stringify(record);
      storage.setItem(key, raw);
      // Record the intent even if confirmation fails; do not let an uncertain local write reopen the slot.
      known.set(key, raw);
      if (storage.getItem(key) !== raw) throw storageError();
    } catch { throw storageError(); }
  });
  function clearLocked(record: Journal) {
    const key = journalKey(record.selector, record.kind);
    try {
      if (storage.getItem(key) !== known.get(key)) throw storageError();
      storage.removeItem(key);
      if (storage.getItem(key) !== null) throw storageError();
      known.delete(key);
    } catch { throw storageError(); }
  }
  const clear = (record: Journal) => changeJournal(() => clearLocked(record));
  // The intake store calls this under its existing lock, immediately before
  // binding an Add or reserving a label write. A released intent cannot run late.
  function admission(record: Journal): [] | [() => void] {
    if (!options?.withJournalLock) return [];
    const key = journalKey(record.selector, record.kind);
    const expected = JSON.stringify(record);
    return [() => { if (storage.getItem(key) !== expected) throw storageError(); }];
  }
  async function exclusive<T>(selector: InboxProject, kind: Journal["kind"] | "sweep", run: () => Promise<T>): Promise<T> {
    const key = `${kind}:${selector.projectId}`;
    if (active.has(key)) throw new Error("An Inbox action is already running for this project.");
    active.add(key);
    try { return await run(); }
    finally { active.delete(key); }
  }
  async function preflight(selector: InboxProject, manual: boolean, target: InboxTarget | null) {
    const status = await api.intakeStatus(selector);
    if (Array.isArray(status) || !status) throw new Error("Inbox source status is unavailable.");
    if (manual && !status.manual.enabled) throw new Error("Manual intake is off for this project.");
    if (target) {
      if (!status.github.enabled) throw new Error("GitHub intake is off for this project.");
      if (status.github.readiness !== "ready") throw new Error(status.github.error?.message || "GitHub readiness is not confirmed.");
      const settings = await api.factorySettings(selector);
      if (!settings.ok) throw new Error(settings.error.message);
      if (!sameInboxTarget(target, inboxTarget(settings, selector))) throw new Error("The GitHub target changed. Review the current repository and label.");
    }
  }
  async function finishAdd(record: AddRecord, outcome: IntakeAddOutcome | { state: "unknown"; error: string }, replyError?: string): Promise<InboxAddState> {
    const result = { ...outcome, ...(options?.releaseMissing && outcome.state === "not-seen" && { attemptId: record.attemptId }), fields: record.fields, target: record.target, replyError };
    if (outcome.state === "committed" && options?.retainCommitted && !record.committed) {
      record.committed = outcome.request;
      await persist(record);
    }
    if ((outcome.state === "committed" && !options?.retainCommitted) || outcome.state === "abandoned") {
      await clear(record);
      addStates.delete(record.selector.projectId);
    } else addStates.set(record.selector.projectId, result);
    return result;
  }
  async function reconcileAdd(record: AddRecord, replyError?: string, readOnly = false) {
    if (record.committed) return finishAdd(record, { state: "committed", request: record.committed }, replyError);
    let outcome: IntakeAddOutcome | { state: "unknown"; error: string };
    try { outcome = await api.intakeAddOutcome({ ...record.selector, attemptId: record.attemptId }); }
    catch (reason) { outcome = { state: "unknown", error: inboxError(reason) }; }
    if (readOnly) {
      const result = { ...outcome, fields: record.fields, target: record.target, replyError,
        ...(outcome.state === "not-seen" && { attemptId: record.attemptId }) };
      addStates.set(record.selector.projectId, result);
      return result;
    }
    return finishAdd(record, outcome, replyError);
  }
  async function writeAdd(record: AddRecord, write: () => Promise<IntakeAddResult>) {
    // Once a call is in flight, its previous incomplete indication no longer authorizes Resume.
    addStates.delete(record.selector.projectId);
    let result: IntakeAddResult;
    try { result = await write(); }
    catch (reason) { return reconcileAdd(record, inboxError(reason)); }
    if (!result.ok && result.code === "request-abandoned") return reconcileAdd(record);
    return result.ok ? finishAdd(record, { state: "committed", request: result.request })
      : finishAdd(record, { state: "incomplete", ...result });
  }
  function sendSummary(record: SendRecord, rows: Map<number, IntakeSendOutcomeRow>, error: string | null) {
    const report: InboxSendSummary = { target: record.target, confirmed: [], unresolved: [], unsent: [], failed: [], error, batchId: record.chunks[0].sendId };
    for (const chunk of record.chunks) for (const number of chunk.numbers) {
      if (!chunk.dispatchIntent) { report.unsent.push(number); continue; }
      const row = rows.get(number);
      if (!terminalSendRow(row)) { report.unresolved.push(number); continue; }
      report.confirmed.push(row);
      if (row.result === "error") report.failed.push(number);
    }
    sendStates.set(record.selector.projectId, report);
    return report;
  }
  async function reconcileChunk(record: SendRecord, chunk: SendRecord["chunks"][number], rows: Map<number, IntakeSendOutcomeRow>) {
    const result = await api.intakeSendOutcome({ ...record.selector, sendId: chunk.sendId });
    if (result.state !== "not-seen") for (const row of result.results) if (chunk.numbers.includes(row.number)) rows.set(row.number, row);
    return chunk.numbers.every((number) => terminalSendRow(rows.get(number)));
  }

  return {
    enabled: true,
    storageReady() {
      const key = `${prefix}probe`;
      try {
        const candidate = crypto.randomUUID();
        storage.setItem(key, candidate);
        const valid = storage.getItem(key) === candidate;
        storage.removeItem(key);
        return valid && storage.getItem(key) === null;
      } catch { return false; }
    },
    add: (selector, input, target) => exclusive(selector, "add", async () => {
      const fields = intakeAddFieldsSchema.parse(input);
      if (fields.openIssue !== (target !== null)) throw new Error("The original GitHub target is unavailable.");
      const previous = load(selector, "add");
      if (previous && (!options?.retainCommitted || !["committed", "abandoned"].includes((await reconcileAdd(previous)).state))) {
        throw new Error("Check the existing Add before sending another request.");
      }
      await preflight(selector, true, target);
      const record = addSchema.parse({ version: 1, kind: "add", selector, attemptId: crypto.randomUUID(), fields, target });
      await persist(record);
      return writeAdd(record, () => api.intakeAdd({ ...record.selector, ...record.fields, attemptId: record.attemptId }, record.target, ...admission(record)));
    }),
    discardAdd: (selector, attemptId) => exclusive(selector, "add", async () => {
      const record = load(selector, "add");
      if (!options?.releaseMissing || !record || record.committed || record.attemptId !== attemptId) throw storageError();
      await options.releaseMissing(selector.projectId, attemptId, () => clearLocked(record));
      addStates.delete(selector.projectId);
    }),
    checkAdd: (selector) => exclusive(selector, "add", async () => {
      const record = load(selector, "add");
      return record && reconcileAdd(record, undefined, !!options?.withJournalLock);
    }),
    resume: (selector, requestId) => exclusive(selector, "add", async () => {
      const record = load(selector, "add");
      const state = addStates.get(selector.projectId);
      if (!record || state?.state !== "incomplete" || state.requestId !== requestId) throw new Error("Check the original request before resuming it.");
      await preflight(record.selector, true, record.target);
      await persist(record);
      return writeAdd(record, () => api.intakeResume({ ...record.selector, requestId }, record.target));
    }),
    send: (selector, target, numbers) => exclusive(selector, "send", async () => {
      if (load(selector, "send")) throw new Error("Acknowledge the existing Send before starting another batch.");
      const record = sendSchema.parse({ version: 1, kind: "send", selector, target, chunks: Array.from(
        { length: Math.ceil(numbers.length / INTAKE_SEND_MAX) }, (_, index) => ({
          sendId: crypto.randomUUID(), numbers: numbers.slice(index * INTAKE_SEND_MAX, (index + 1) * INTAKE_SEND_MAX), dispatchIntent: false,
        })) });
      await preflight(record.selector, false, record.target);
      await persist(record);
      const rows = new Map<number, IntakeSendOutcomeRow>();
      let error: string | null = null;
      for (const chunk of record.chunks) {
        try {
          if (chunk !== record.chunks[0]) await preflight(record.selector, false, record.target);
          const chunks = record.chunks.map((part) => part === chunk ? { ...part, dispatchIntent: true } : part);
          await persist({ ...record, chunks });
          chunk.dispatchIntent = true;
        } catch (reason) { error = inboxError(reason); break; }
        let lost = false;
        try {
          const reply = await api.intakeSend({ ...record.selector, sendId: chunk.sendId, numbers: chunk.numbers }, record.target, ...admission(record));
          if (reply.results.length === chunk.numbers.length && chunk.numbers.every((number) =>
            reply.results.some((row) => row.number === number && row.result !== "error"))) {
            for (const row of reply.results) rows.set(row.number, row);
            continue;
          }
        } catch (reason) { lost = true; error = inboxError(reason); }
        try { if (!await reconcileChunk(record, chunk, rows) || lost) break; }
        catch (reason) { error = inboxError(reason); break; }
      }
      return sendSummary(record, rows, error);
    }),
    checkSend: (selector) => exclusive(selector, "send", async () => {
      const record = load(selector, "send");
      if (!record) return null;
      const rows = new Map<number, IntakeSendOutcomeRow>();
      let error: string | null = null;
      for (const chunk of record.chunks) if (chunk.dispatchIntent) {
        try { await reconcileChunk(record, chunk, rows); }
        catch (reason) { error ??= inboxError(reason); }
      }
      return sendSummary(record, rows, error);
    }),
    setAsideSend: (selector, batchId) => exclusive(selector, "send", async () => {
      const record = load(selector, "send");
      const report = sendStates.get(selector.projectId);
      if (!options?.withJournalLock || !record || report?.batchId !== batchId || !report.unresolved.length
        || record.chunks[0].sendId !== batchId) throw new Error("Check the current Send before setting it aside.");
      // Clear only the Board slot. Uncertain reservations in IntakeStore still
      // prevent any worker or CLI caller from re-labelling these issues.
      await clear(record);
      sendStates.delete(selector.projectId);
    }),
    acknowledgeSend: (selector, expectedBatchId) => exclusive(selector, "send", async () => {
      const record = load(selector, "send");
      const report = sendStates.get(selector.projectId);
      if (!record || !report || report.unresolved.length || (expectedBatchId !== undefined && expectedBatchId !== record.chunks[0].sendId)) throw new Error("The Send outcome is not confirmed yet.");
      await clear(record);
      sendStates.delete(selector.projectId);
      return report;
    }),
    sweep: (selector, binding) => exclusive(selector, "sweep", () => api.intakeSweep(selector, binding)),
  };
}
