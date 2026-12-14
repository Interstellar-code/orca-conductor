import { createContext, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { z } from "zod";
import {
  INTAKE_SEND_MAX, intakeAddFieldsSchema, intakeSendNumbersSchema,
  type IntakeAddFields, type IntakeAddOutcome, type IntakeAddResult, type IntakeIssueFilters,
  type IntakeSendOutcomeRow, type IntakeSendRow, type IntakeSweepResult,
} from "../../shared/intake";
import type { FactorySettingsView, IntakeApi, IntakePendingView, IntakeStatus, ProjectIntakeStatus, RouteTargetsView } from "../../shared/views";
import { t } from "../i18n";
import { useNow } from "../kit";
import { call } from "../orca";
import { onSidebarChanged } from "./changed";
import { selectorOf, type PanelScope } from "./tabs";
import { RefreshEpoch, ScopeLease } from "./use-polled";

export interface InboxProject { projectId: string }
export type InboxSelector = InboxProject | { allProjects: true };
export interface InboxTarget { repository: string; label: string }
export type InboxWriteApi = Pick<IntakeApi, "intakeAdd" | "intakeAddOutcome" | "intakeResume" | "intakeSend" | "intakeSendOutcome" | "intakeSweep" | "intakeStatus">
  & { factorySettings(selector: InboxProject): Promise<FactorySettingsView> };

export const readInboxStatus = (selector: InboxSelector) => call("intakeStatus", selector);
export const readInboxPending = (selector: InboxSelector) => call("intakePending", selector);
export const readInboxIssues = (selector: InboxProject, filters: IntakeIssueFilters) => call("intakeIssues", { ...selector, ...filters });
export const readInboxTargets = (selector: InboxProject): Promise<RouteTargetsView> => call("routeTargets", selector);
export const readInboxSettings = (selector: InboxProject) => call("factorySettings", selector);

export function inboxError(reason: unknown): string {
  if (typeof reason === "string" && reason.trim()) return reason;
  if (reason && typeof reason === "object" && "message" in reason && typeof reason.message === "string" && reason.message.trim()) return reason.message;
  return t("inbox.workerDidNotAnswer") === "inbox.workerDidNotAnswer" ? "The worker did not answer" : t("inbox.workerDidNotAnswer");
}

export function sameInboxTarget(a: InboxTarget | null, b: InboxTarget | null): boolean {
  return a === b || (a !== null && b !== null && a.repository === b.repository && a.label === b.label);
}

export function inboxTarget(settings: FactorySettingsView, selector: InboxProject): InboxTarget | null {
  if (!settings.ok || settings.projectId !== selector.projectId) return null;
  const { repository, label, enabled } = settings.settings.intake.github;
  return enabled && repository ? { repository, label } : null;
}

const selectorSchema = z.strictObject({ projectId: z.string().min(1) });
const targetSchema = z.strictObject({ repository: z.string().regex(/^[a-z0-9-]+\/[a-z0-9_.-]+$/i), label: z.string().min(1).max(50) });
const addSchema = z.strictObject({
  version: z.literal(1), kind: z.literal("add"), selector: selectorSchema, attemptId: z.uuid(),
  // Require all fields on disk; defaults apply only to new input.
  fields: intakeAddFieldsSchema.required(), target: targetSchema.nullable(),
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
};
export interface InboxSendSummary {
  target: InboxTarget;
  confirmed: IntakeSendRow[];
  unresolved: number[];
  unsent: number[];
  failed: number[];
  error: string | null;
}
export interface InboxActions {
  readonly enabled: boolean;
  storageReady(): boolean;
  add(selector: InboxProject, input: IntakeAddFields, target: InboxTarget | null): Promise<InboxAddState>;
  checkAdd(selector: InboxProject): Promise<InboxAddState | null>;
  resume(selector: InboxProject, requestId: string): Promise<InboxAddState>;
  send(selector: InboxProject, target: InboxTarget, numbers: readonly number[]): Promise<InboxSendSummary>;
  checkSend(selector: InboxProject): Promise<InboxSendSummary | null>;
  acknowledgeSend(selector: InboxProject): Promise<InboxSendSummary>;
  sweep(selector: InboxProject): Promise<IntakeSweepResult>;
}

export const LIVE_INBOX_DENIED = "Live Inbox actions aren’t enabled yet.";
const deny = async (): Promise<never> => { throw new Error(LIVE_INBOX_DENIED); };
export const productionInboxActions: InboxActions = {
  enabled: false, storageReady: () => false, add: deny, resume: deny, send: deny, acknowledgeSend: deny, sweep: deny,
  checkAdd: async () => null, checkSend: async () => null,
};
export const InboxActionsContext = createContext(productionInboxActions);

const storageError = () => new Error("Inbox recovery storage is unavailable or invalid.");
const prefix = "conductor.inbox.v1/";
const journalKey = (selector: InboxProject, kind: Journal["kind"]) => `${prefix}${encodeURIComponent(selector.projectId)}/${kind}`;
const recordSchema = { add: addSchema, send: sendSchema };

function terminalSendRow(row: IntakeSendOutcomeRow | undefined): row is IntakeSendRow {
  return row !== undefined && row.result !== "uncertain" && row.result !== "unattempted";
}

/** This port is assembled only by the offline harness; production has no mutation or storage adapter. */
export function createInboxActions(api: InboxWriteApi, storage: JournalStorage): InboxActions {
  const known = new Map<string, string>();
  const active = new Set<string>();
  const addStates = new Map<string, InboxAddState>();
  const sendStates = new Map<string, InboxSendSummary>();

  function load<K extends Journal["kind"]>(selector: InboxProject, kind: K): z.output<(typeof recordSchema)[K]> | null {
    const key = journalKey(selector, kind);
    try {
      const raw = storage.getItem(key);
      if (known.has(key) && raw !== known.get(key)) throw storageError();
      if (raw === null) return null;
      const record = recordSchema[kind].parse(JSON.parse(raw)) as z.output<(typeof recordSchema)[K]>;
      if (record.selector.projectId !== selector.projectId || JSON.stringify(record) !== JSON.stringify(JSON.parse(raw))) throw storageError();
      known.set(key, raw);
      return record;
    } catch { throw storageError(); }
  }
  function persist(record: Journal) {
    const key = journalKey(record.selector, record.kind);
    try {
      if (storage.getItem(key) !== (known.get(key) ?? null)) throw storageError();
      const raw = JSON.stringify(record);
      storage.setItem(key, raw);
      // Record the intent even if confirmation fails; do not let an uncertain local write reopen the slot.
      known.set(key, raw);
      if (storage.getItem(key) !== raw) throw storageError();
    } catch { throw storageError(); }
  }
  function clear(record: Journal) {
    const key = journalKey(record.selector, record.kind);
    try {
      if (storage.getItem(key) !== known.get(key)) throw storageError();
      storage.removeItem(key);
      if (storage.getItem(key) !== null) throw storageError();
      known.delete(key);
    } catch { throw storageError(); }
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
  function finishAdd(record: AddRecord, outcome: IntakeAddOutcome | { state: "unknown"; error: string }, replyError?: string): InboxAddState {
    const result = { ...outcome, fields: record.fields, target: record.target, replyError };
    if (outcome.state === "committed" || outcome.state === "abandoned") {
      clear(record);
      addStates.delete(record.selector.projectId);
    } else addStates.set(record.selector.projectId, result);
    return result;
  }
  async function reconcileAdd(record: AddRecord, replyError?: string) {
    let outcome: IntakeAddOutcome | { state: "unknown"; error: string };
    try { outcome = await api.intakeAddOutcome({ ...record.selector, attemptId: record.attemptId }); }
    catch (reason) { outcome = { state: "unknown", error: inboxError(reason) }; }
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
    const report: InboxSendSummary = { target: record.target, confirmed: [], unresolved: [], unsent: [], failed: [], error };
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
      if (load(selector, "add")) throw new Error("Check the existing Add before sending another request.");
      await preflight(selector, true, target);
      const record = addSchema.parse({ version: 1, kind: "add", selector, attemptId: crypto.randomUUID(), fields, target });
      persist(record);
      return writeAdd(record, () => api.intakeAdd({ ...record.selector, ...record.fields, attemptId: record.attemptId }));
    }),
    checkAdd: (selector) => exclusive(selector, "add", async () => {
      const record = load(selector, "add");
      return record && reconcileAdd(record);
    }),
    resume: (selector, requestId) => exclusive(selector, "add", async () => {
      const record = load(selector, "add");
      const state = addStates.get(selector.projectId);
      if (!record || state?.state !== "incomplete" || state.requestId !== requestId) throw new Error("Check the original request before resuming it.");
      await preflight(record.selector, true, record.target);
      persist(record);
      return writeAdd(record, () => api.intakeResume({ ...record.selector, requestId }));
    }),
    send: (selector, target, numbers) => exclusive(selector, "send", async () => {
      if (load(selector, "send")) throw new Error("Acknowledge the existing Send before starting another batch.");
      const record = sendSchema.parse({ version: 1, kind: "send", selector, target, chunks: Array.from(
        { length: Math.ceil(numbers.length / INTAKE_SEND_MAX) }, (_, index) => ({
          sendId: crypto.randomUUID(), numbers: numbers.slice(index * INTAKE_SEND_MAX, (index + 1) * INTAKE_SEND_MAX), dispatchIntent: false,
        })) });
      await preflight(record.selector, false, record.target);
      persist(record);
      const rows = new Map<number, IntakeSendOutcomeRow>();
      let error: string | null = null;
      for (const chunk of record.chunks) {
        try {
          if (chunk !== record.chunks[0]) await preflight(record.selector, false, record.target);
          chunk.dispatchIntent = true;
          persist(record);
        } catch (reason) { error = inboxError(reason); break; }
        let lost = false;
        try {
          const reply = await api.intakeSend({ ...record.selector, sendId: chunk.sendId, numbers: chunk.numbers });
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
    acknowledgeSend: (selector) => exclusive(selector, "send", async () => {
      const record = load(selector, "send");
      const report = sendStates.get(selector.projectId);
      if (!record || !report || report.unresolved.length) throw new Error("The Send outcome is not confirmed yet.");
      clear(record);
      sendStates.delete(selector.projectId);
      return report;
    }),
    sweep: (selector) => exclusive(selector, "sweep", () => api.intakeSweep(selector)),
  };
}

export const INBOX_UNWIRED = "Intake is not available in this worker.";
export const INBOX_PASSIVE_MS = 60_000;
export const INBOX_BACKOFF_MS = 300_000;
export interface InboxPendingSnapshot {
  pending: IntakePendingView | null;
  status: IntakeStatus | ProjectIntakeStatus[] | null;
  error: string | null;
  stale: boolean;
  loading: boolean;
  unwired: boolean;
}
const initialPending: InboxPendingSnapshot = { pending: null, status: null, error: null, stale: false, loading: true, unwired: false };

// One external store per shell lease; the badge owns polling and the tab only subscribes.
function pendingReader(selector: InboxSelector, lease: AbortSignal | null) {
  let snapshot = initialPending;
  let busy = false;
  let next = 0;
  const listeners = new Set<() => void>();
  const publish = (next: InboxPendingSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  async function refresh(explicit = false) {
    if (lease?.aborted || busy || (!explicit && Date.now() < next)) return;
    busy = true;
    try {
      const [pending, status] = await Promise.allSettled([readInboxPending(selector), readInboxStatus(selector)]);
      if (lease?.aborted) return;
      const pendingError = pending.status === "rejected" ? inboxError(pending.reason) : null;
      const statusError = status.status === "rejected" ? inboxError(status.reason) : null;
      const error = pendingError ?? statusError;
      const unwired = !snapshot.pending && pendingError === INBOX_UNWIRED;
      next = Date.now() + (error || (pending.status === "fulfilled" && pending.value.githubError) ? INBOX_BACKOFF_MS : INBOX_PASSIVE_MS);
      publish({
        pending: pending.status === "fulfilled" ? pending.value : snapshot.pending,
        status: status.status === "fulfilled" ? status.value : null,
        error: unwired ? null : error, unwired,
        loading: false, stale: pending.status === "rejected" && snapshot.pending !== null,
      });
    } finally { busy = false; }
  }
  return {
    snapshot: () => snapshot, refresh,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
  };
}

type PendingReader = ReturnType<typeof pendingReader>;
const readers = new WeakMap<AbortSignal, Map<string, PendingReader>>();
const noLeaseReaders = new Map<string, PendingReader>();
const noSubscribe = () => () => {};
const emptySnapshot = () => initialPending;

export function useInboxPending(scope: PanelScope) {
  const lease = useContext(ScopeLease);
  const selector = selectorOf(scope);
  const key = selector && ("projectId" in selector ? `project:${selector.projectId}` : "all");
  const reader = useMemo(() => {
    if (key === null || !selector) return null;
    let cache = lease ? readers.get(lease) : noLeaseReaders;
    if (!cache && lease) { cache = new Map(); readers.set(lease, cache); }
    if (!cache) return null;
    let value = cache.get(key);
    if (!value) { value = pendingReader(selector, lease); cache.set(key, value); }
    return value;
  }, [key, lease]);
  const snapshot = useSyncExternalStore(reader?.subscribe ?? noSubscribe, reader?.snapshot ?? emptySnapshot);
  return { snapshot: lease?.aborted ? initialPending : snapshot, reader };
}

export function useInboxPendingOwner(scope: PanelScope) {
  const data = useInboxPending(scope);
  const { reader } = data;
  const epoch = useContext(RefreshEpoch);
  const now = useNow();
  useEffect(() => { void reader?.refresh(); }, [reader, epoch, now]);
  useEffect(() => reader ? onSidebarChanged(() => { void reader.refresh(); }) : undefined, [reader]);
  return data.snapshot;
}
