import { createHash } from "node:crypto";
import { z } from "zod";
import { isChatHandle } from "../shared/agents";
import type { Run, StopBinding, StopEndpoint } from "../shared/collab";
import type { Advice, DecisionActivity, DecisionsPage, DecisionsQuery, DecisionView, FactoryEventPage } from "../shared/views";
import { compareTimestamps, itemLabel, type FactoryEvent, type WorkItem } from "../shared/work-items";
import { mkdir, readFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  appliedReceiptSchema, countsFor, decisionRecordSchema, decisionText, downstreamReleaseVerdict, undoVerdict, UNDO_WINDOW_MS,
  type AppliedReceipt, type DecisionRecord, type UndoFacts,
} from "../shared/decision-log";
import { cardDecisionKey, routingVisitMatches } from "./decision-effects";
import { buildJevRequest } from "../shared/jev";
import { validateFactoryPaths, validateStateFile } from "../shared/paths";
import type { AppendFactoryEventInput } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";
import type { Store } from "./store";
import type { FlowLease, FlowSave } from "./work-items";
import { WorkLockBusyError } from "./work-lock";
import type { FactoryWriter } from "./factory-writer";
import type { createUiCheck } from "./evidence";

const actions = {
  decided: "jev-decided", advice: "jev-advised", "sent-to-you": "jev-below-threshold", "no-answer": "jev-unavailable",
} as const;

export interface DecisionEvent extends AppendFactoryEventInput {
  kind: "decision";
  actor: "jev";
  action: typeof actions[AppliedReceipt["outcome"]];
  data: Pick<AppliedReceipt, "decisionId" | "point" | "question" | "answer" | "score" | "outcome" | "pointLabel" | "answerText" | "revision">
    & Partial<Pick<Required<AppliedReceipt>, "mode" | "threshold" | "fallback" | "reason">>;
}

function decisionEvent(receipt: AppliedReceipt): DecisionEvent {
  const { projectId, itemId, runId, decisionId, point, question, answer, score, outcome, pointLabel, answerText, revision } = receipt;
  return {
    projectId, itemId, runId, kind: "decision", actor: "jev", action: actions[outcome], text: `${pointLabel}: ${answerText}`,
    data: {
      decisionId, point, question, answer, score, outcome, pointLabel, answerText, revision,
      ...(receipt.mode && { mode: receipt.mode }),
      ...(receipt.threshold !== undefined && { threshold: receipt.threshold }),
      ...(receipt.fallback !== undefined && { fallback: receipt.fallback }),
      ...(receipt.reason && { reason: receipt.reason }),
    },
  };
}

type Point = DecisionRecord["point"];
type Target = { itemId: string } | { runId: string; taskId: string; check: number; itemId?: string };
export interface DecisionReads {
  read(projectId: string): Promise<readonly DecisionRecord[]>;
  list(query: DecisionsQuery): Promise<DecisionsPage>;
  projectActivity(page: FactoryEventPage, projectId?: string): Promise<FactoryEventPage>;
  adviceFor(projectId: string, target: Target, point: Point): Promise<Advice | null>;
}

const querySchema = z.strictObject({
  scope: z.union([z.strictObject({ projectId: z.string().min(1) }), z.strictObject({ allProjects: z.literal(true) })]),
  limit: z.int().positive().max(100).default(20), since: z.iso.datetime({ offset: true }).optional(),
  before: z.string().min(1).optional(), outcome: z.enum(["advice", "decided", "sent-to-you", "no-answer"]).optional(),
});

function compare(a: DecisionRecord, b: DecisionRecord) {
  return Date.parse(b.at) - Date.parse(a.at) || b.commitSequence - a.commitSequence
    || a.projectId.localeCompare(b.projectId) || a.id.localeCompare(b.id);
}

function cursor(row: DecisionRecord) {
  return createHash("sha256").update(JSON.stringify([row.projectId, row.id])).digest("base64url");
}

export function jevDigestSection(log: { read(projectId: string): Promise<readonly DecisionRecord[]> }) {
  return {
    id: "jev", title: "Jev",
    async build({ since, until }: { since: string; until: string }, projectId: string) {
      const included = (at: string) => compareTimestamps(at, since) > 0 && compareTimestamps(at, until) <= 0;
      let decided = 0, undone = 0;
      for (const row of await log.read(projectId)) {
        if (row.outcome !== "decided") continue;
        if (included(row.at)) decided++;
        if (row.undo?.undoneAt && included(row.undo.undoneAt)) undone++;
      }
      return decided || undone ? { text: `Jev decided ${decided}, you undid ${undone}`, counts: { decided, undone } } : null;
    },
  };
}

export interface UndoInput {
  decisionId: string;
  expectedRevision: number;
  operationId: string;
}

type TerminalTarget = Extract<StopEndpoint, { kind: "terminal" }>;

function stopBinding(store: Store, run: Run): StopBinding | undefined {
  const lead = store.lead(run.leadAgentId);
  if (!lead || lead.endedAt || !run.projectId || !lead.launchId || !isAbsolute(lead.path)
    || lead.projectId !== run.projectId || lead.workspaceId !== run.workspaceId || lead.createdAt !== run.leadCreatedAt
    || store.leadRun(lead.terminalId, false) !== run || (lead.factory?.itemId ?? null) !== (run.itemId ?? null)) return;
  return { runId: run.id, runCreatedAt: run.createdAt, projectId: run.projectId, workspaceId: run.workspaceId,
    leadId: lead.terminalId, leadSessionId: lead.agentSessionId, leadCreatedAt: lead.createdAt, worktreePath: lead.path };
}

function terminalProof(store: Store, binding: StopBinding, id: string): TerminalTarget | undefined {
  if (isChatHandle(id)) return;
  if (id === binding.leadId) {
    const lead = store.lead(id);
    if (!lead?.launchId || !lead.incarnationId || lead.agentSessionId !== binding.leadSessionId) return;
    return { kind: "terminal", id, name: "Team lead", launchId: lead.launchId, createdAt: lead.createdAt,
      incarnationId: lead.incarnationId, sessionId: lead.agentSessionId };
  }
  const member = store.member(id);
  const origin = member?.launchedFor;
  if (!member?.acceptedLaunch || member.surface === "chat" || member.leadTerminalId !== binding.leadId
    || !origin?.launchId || origin.runId !== binding.runId || origin.runCreatedAt !== binding.runCreatedAt
    || origin.leadCreatedAt !== binding.leadCreatedAt || !member.incarnationId
    || (member.dispatchedFor && member.dispatchedFor !== binding.runId)
    || store.activeRuns().some(run => run.id !== binding.runId && run.members.some(m => m.agentId === id))) return;
  return { kind: "terminal", id, name: member.title, launchId: origin.launchId, createdAt: member.createdAt,
    incarnationId: member.incarnationId, sessionId: member.agentSessionId ?? null };
}

export function ownsDecisionTerminal(store: Store, binding: StopBinding, target: TerminalTarget) {
  const run = store.leadRun(binding.leadId, false);
  return run?.id === binding.runId && run.createdAt === binding.runCreatedAt
    && isDeepStrictEqual(terminalProof(store, binding, target.id), target);
}

type Journal = Extract<DecisionRecord["undo"], { state: "doing" }>;
const CLEANUP_DELAY_MS = 60_000;
const CLEANUP_ATTEMPTS = 3;

function cleanupDue(intent: Journal, now: number) {
  return intent.step === "cleanup" && (!intent.nextCleanupAt || Date.parse(intent.nextCleanupAt) <= now);
}

function cleanupWarnings(row: DecisionRecord, failures: string[]) {
  return failures.map(failure => {
    let warning = "Cleanup could not be verified.";
    buildJevRequest({ projectId: row.projectId, point: row.point, repoRoot: "", choices: [row.point], fields: {}, text: failure },
      undefined, inspected => { warning = inspected.slice(0, 300); });
    return warning;
  });
}
type Cleanup = { workspaceId: string | null; worktreePath: string | null; failures: string[] };
export type UndoResult =
  | { kind: "ok" | "pending-not-reopened" | "expired" | "done" | "stale" | "not-undoable" | "unreadable" | "busy" | "worker-error"; message: string }
  | { kind: "final"; reason: NonNullable<DecisionActivity["reason"]>; message: string }
  | ({ kind: "ok-with-cleanup-pending"; message: string } & Cleanup);

interface ReopenContext {
  operationId: string;
  visitAt: string;
  record: DecisionRecord;
  save?: FlowSave;
  lease?: FlowLease;
  run?: Run;
}

export interface DecisionActions extends DecisionReads {
  attachUi(ui: NonNullable<DecisionLogDeps["ui"]>): void;
  resume(projectId?: string): Promise<void>;
  target(decisionId: string): Promise<Pick<DecisionRecord, "projectId" | "revision" | "pointLabel"> | null>;
  undo(input: UndoInput, projectId?: string): Promise<UndoResult>;
  undoFor(decisionId: string): Promise<DecisionActivity | null>;
}

export interface DecisionLogDeps {
  projects?: () => Promise<readonly string[]>;
  transition?: <T>(work: (save?: FlowSave, lease?: FlowLease) => Promise<T>) => Promise<T>;
  current?: (record: DecisionRecord, ctx: Pick<ReopenContext, "save" | "lease" | "run">) => Promise<boolean>;
  runStore?: Store;
  ui?: Pick<ReturnType<typeof createUiCheck>, "beginUiUndo" | "reconcileUiUndo" | "finishUiUndo">;
  audit?: Pick<FactoryWriter, "recordOnce">;
  endRun?: (id: string, input: { reason: "jev-undone"; operationId: string }) => Promise<Cleanup & { confirmed: boolean }>;
  /** Persist the reopen time with the subject mutation. Replay by decision and operation returns that same receipt. */
  reopenAtPoint?: (effect: Exclude<DecisionRecord["effect"], { kind: "none" }>, context: ReopenContext) => Promise<{ reopenedAt: string }>;
  log?: (message: string) => void;
  readSettings?: (projectId: string, point?: Point) => Promise<{ enabled: boolean; model: string; threshold?: number } | undefined>;
  items?: { get(id: string): Promise<WorkItem | null | undefined> };
  store?: { get(id: string): Run | undefined };
  events?: (projectId: string, since: string) => Promise<FactoryEvent[]>;
  stateRoot: string;
  clock: () => number;
  receipts?: {
    /** Only committed, not yet acknowledged publications. Never raw model inputs or context. */
    pending(projectId: string): Promise<readonly AppliedReceipt[]>;
    complete(projectId: string, decisionId: string): Promise<void>;
  };
  writer: { recordOnce(decisionId: string, event: DecisionEvent, at: string): Promise<{ id: string }> };
  onChange: () => void;
}

const queues = new Map<string, Promise<unknown>>();
const publishers = new Map<string, Promise<unknown>>();

async function serialized<T>(queue: Map<string, Promise<unknown>>, file: string, work: () => Promise<T>) {
  const next = (queue.get(file) ?? Promise.resolve()).then(work, work);
  queue.set(file, next);
  try {
    return await next;
  } finally {
    if (queue.get(file) === next) queue.delete(file);
  }
}
const recordsSchema = decisionRecordSchema.array();

// The subject must supply the actual sent text. Reject any strings (including snapshots and labels)
// that the same privacy filter would change. No repository path is allowed as an absolute path here.
function safeReceipt(value: AppliedReceipt, projectId: string): AppliedReceipt {
  const bounded = { ...value, ...decisionText(value), answerText: value.answerText.slice(0, 300) };
  const parsed = appliedReceiptSchema.safeParse(bounded);
  if (!parsed.success || parsed.data.projectId !== projectId) throw new Error("invalid receipt");
  const strings: string[] = [];
  function collect(part: unknown) {
    if (typeof part === "string") strings.push(part);
    else if (part && typeof part === "object") Object.values(part).forEach(collect);
  }
  collect(parsed.data);
  const text = strings.join("\n");
  const { point } = parsed.data;
  // inspect sees the unbounded text and, only if different, its scrubbed form. Never dispatch a request.
  buildJevRequest({ projectId, point, text, repoRoot: "", choices: [point], fields: {} }, undefined, inspected => {
    if (inspected !== text) throw new Error("invalid receipt");
  });
  return parsed.data;
}

function retain(records: DecisionRecord[], pending: ReadonlySet<string>, now: number) {
  records.sort(compare);
  return records.filter((row, index) => {
    const age = now - Date.parse(row.at);
    return age < UNDO_WINDOW_MS || row.undo?.state === "doing" || pending.has(row.id)
      || (index < 2000 && age <= 90 * UNDO_WINDOW_MS);
  });
}

function uiReleases(run: Run) {
  return run.uiLedger?.resolutions.filter(r => r.release).map(r => ({
    source: { runId: run.id, taskId: r.taskId, check: r.check },
  })) ?? [];
}

function samePublication(row: DecisionRecord, receipt: AppliedReceipt) {
  const { id, eventId, undo, ...stored } = row;
  const { decisionId, ...payload } = receipt;
  return id === decisionId && isDeepStrictEqual(stored, payload);
}

export function createDecisionLog(deps: DecisionLogDeps) {
  const { stateRoot, clock, writer, onChange, runStore } = deps;

  async function pendingFor(projectId: string, lookupId?: string) {
    const external = await deps.receipts?.pending(projectId) ?? [];
    if (!runStore) return external;
    const pending = [...external];
    for (const run of runStore.allRuns()) {
      if (run.projectId !== projectId || !run.decisionReceipts) continue;
      for (const receipt of run.decisionReceipts) {
        // Global lookup must detect collisions, not depend on unrelated projects' other receipts.
        // Admission reads the entire selected project's outbox again under its transition lock.
        if (lookupId && receipt.decisionId !== lookupId) continue;
        if (receipt.runId !== run.id || receipt.projectId !== projectId) throw new Error("unreadable");
        pending.push(receipt);
      }
    }
    return pending;
  }
  const dir = resolve(stateRoot, "decisions");
  function path(projectId: string) {
    if (!projectId) throw new Error("invalid project id");
    // Opaque host IDs may contain separators and differ only by case on the same Mac.
    return resolve(dir, `${createHash("sha256").update(projectId).digest("hex")}.json`);
  }

  async function load(projectId: string, file: string): Promise<DecisionRecord[]> {
    try {
      if (!validateFactoryPaths(stateRoot, dir) || !validateStateFile(file)) return [];
      const records = recordsSchema.parse(JSON.parse(await readFile(file, "utf8")));
      if (records.some(row => row.projectId !== projectId) || new Set(records.map(row => row.id)).size !== records.length) {
        throw new Error("invalid records");
      }
      return records;
    } catch {
      throw new Error("unreadable");
    }
  }

  async function byDecisionId(projectId: string, decisionId: string) {
    const file = path(projectId);
    // Read the outbox first: a handoff between reads can yield both copies, never neither.
    const pending = await pendingFor(projectId);
    const record = (await load(projectId, file)).find(row => row.id === decisionId);
    if (record) return record;
    const receipt = pending.find(row => row.decisionId === decisionId);
    return receipt ? safeReceipt(receipt, projectId) : null;
  }

  async function publish(projectId: string, decisionId?: string): Promise<DecisionRecord | null> {
    const file = path(projectId);
    const work = async () => {
      const pending = await pendingFor(projectId);
      const records = await load(projectId, file);
      const selected = decisionId === undefined ? pending : pending.filter(row => row.decisionId === decisionId);
      const existing = new Map(records.map(row => [row.id, row]));
      const initialSize = existing.size;
      const accepted = new Set<string>();
      const errors: unknown[] = [];
      for (const value of selected) {
        try {
          // Only the subject's durable copy authorizes publication, never the caller's answer.
          const receipt = safeReceipt(value, projectId);
          const { decisionId: id, ...payload } = receipt;
          const prior = existing.get(id);
          if (prior) {
            if (!samePublication(prior, receipt)) throw new Error("conflicting receipt");
          } else {
            const event = await writer.recordOnce(id, decisionEvent(receipt), receipt.at);
            if (typeof event?.id !== "string" || !event.id.trim()) throw new Error("missing decision event");
            const row = { ...payload, id, eventId: event.id };
            existing.set(id, row);
            records.push(row);
          }
          accepted.add(id);
        } catch (error) {
          errors.push(error);
        }
      }
      // Publication acquires the engine lease; never wait for it inside the file queue.
      if (existing.size !== initialSize) await serialized(queues, file, async () => {
        const latest = await load(projectId, file);
        latest.push(...records.slice(initialSize));
        const kept = retain(latest, new Set(pending.map(row => row.decisionId)), clock());
        await mkdir(dir, { recursive: true, mode: 0o700 });
        if (!validateFactoryPaths(stateRoot, dir)) throw new Error("unreadable");
        validateStateFile(file);
        await writeAtomic(file, `${JSON.stringify(kept)}\n`, undefined, true);
        onChange();
      });
      // Acknowledge only durable rows. A failed acknowledgement must not strand unrelated subjects.
      for (const id of accepted) {
        try {
          const runId = existing.get(id)?.runId;
          if (runId && runStore?.get(runId)?.decisionReceipts?.some(r => r.decisionId === id)) {
            await runStore.mutate(runId, run => ({ ...run, decisionReceipts: run.decisionReceipts?.filter(r => r.decisionId !== id) }),
              { trace: false, stopOperationId: runStore.get(runId)?.stop?.operationId });
          } else await deps.receipts?.complete(projectId, id);
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "Multiple decision publications failed");
      return decisionId === undefined ? null : existing.get(decisionId) ?? null;
    };
    return serialized(publishers, file, work);
  }

  async function journal(row: DecisionRecord, undo: NonNullable<DecisionRecord["undo"]>) {
    const file = path(row.projectId);
    return serialized(queues, file, async () => {
      const records = await load(row.projectId, file);
      const current = records.find(r => r.id === row.id);
      if (!current || current.revision !== row.revision || !isDeepStrictEqual(current.undo, row.undo)) {
        throw new Error("Decision changed.");
      }
      current.undo = undo;
      await writeAtomic(file, `${JSON.stringify(records)}\n`, undefined, true);
      onChange();
      return current;
    });
  }

  async function projectIds() {
    if (!deps.projects) throw new Error("Project scope unavailable.");
    return [...new Set(await deps.projects())];
  }

  async function settings(projectId: string, point?: Point) {
    const value = await deps.readSettings?.(projectId, point);
    return value?.enabled && value.model && value.model !== "rules" ? value : null;
  }

  async function readable<T>(id: string, work: () => Promise<T>, partial: boolean): Promise<T | undefined> {
    try {
      return await work();
    } catch (error) {
      if (!partial || !(error instanceof Error) || error.message !== "unreadable") throw error;
      deps.log?.(`Decision log unreadable for project ${id}.`);
    }
  }

  async function snapshot(projectId: string, target?: string) {
    const pending = await pendingFor(projectId);
    const records = await load(projectId, path(projectId));
    const facts = new Map<DecisionRecord, UndoFacts>();
    const labels = new Map<DecisionRecord, string>();
    const items = new Map<string, WorkItem>();
    const standing: UndoFacts["decisions"][number][] = [];
    const byId = new Set(records.map(row => row.id));
    const selected = target ? records.filter(row => row.id === target) : records;
    const oldest = selected.findLast(row => row.itemId && row.outcome === "decided" && !row.undo?.undoneAt);
    const events = oldest && deps.events ? await deps.events(projectId, oldest.at) : [];
    const approvals = new Map<string, number>();
    const shipments = new Map<string, number>();
    for (const event of events) {
      if (event.projectId !== projectId || !event.itemId) continue;
      const index = event.action === "shipped" ? shipments
        : event.action === "gate-approved" && event.actor === "user" ? approvals : null;
      if (index) index.set(event.itemId, Math.max(index.get(event.itemId) ?? -Infinity, Date.parse(event.at)));
    }
    for (const id of new Set(selected.map(row => row.itemId))) {
      if (!id) continue;
      const item = await deps.items?.get(id);
      if (item?.projectId === projectId) items.set(id, item);
    }
    const archived = new Map<string, Run | undefined>();
    for (const row of records) {
      const item = row.itemId ? items.get(row.itemId) : undefined;
      let run = row.runId ? (runStore ?? deps.store)?.get(row.runId) : undefined;
      if (!run && row.runId && row.point === "uicheck" && runStore) {
        if (!archived.has(row.runId)) archived.set(row.runId, await runStore.readArchived(row.runId));
        run = archived.get(row.runId);
      }
      labels.set(row, item ? itemLabel(item) : row.itemId ?? run?.title ?? row.runId ?? "");
      const ledger = row.point === "uicheck" && run?.projectId === projectId ? run.uiLedger : undefined;
      const resolution = ledger?.resolutions.find(r => r.actor === "jev" && r.decisionId === row.id
        && r.taskId === row.taskId && r.check === row.check && r.resolutionGeneration === row.resolutionGeneration);
      const retired = !!ledger?.attempts.some(a => a.taskId === row.taskId && a.check === row.check && a.retired)
        || !!ledger?.resolutions.some(r => r.taskId === row.taskId && r.check === row.check
          && r.resolutionGeneration > row.resolutionGeneration!);
      const reopenedAt = resolution?.undoneAt ?? row.undo?.undoneAt ?? null;
      const since = Date.parse(row.at);
      const after = (index: Map<string, number>) => !!item && (index.get(item.id) ?? -Infinity) > since;
      const routing = row.effect.kind === "route" || row.effect.kind === "dupe" ? row.effect : null;
      const started = routing?.startedRunId ? runStore?.get(routing.startedRunId) : undefined;
      const routeChanged = routing && item && !row.undo && (!routingVisitMatches(item, routing, started)
        || started && started.status !== "active"
        || (routing.kind === "route" ? item.route?.decisionId !== row.id : item.duplicate?.decisionId !== row.id || !!item.duplicate.review));
      facts.set(row, {
        gone: !!routeChanged || (!!row.itemId && !item) || (row.point === "uicheck" && (!resolution || !run?.tasks.some(t => t.id === row.taskId))),
        passedGate: !!item && (after(approvals)
          || (item.flow?.gateOutcome?.decision === "approved" && Date.parse(item.flow.gateOutcome.visit) > since)),
        shipped: item?.status === "shipped" || item?.status === "ended" || after(shipments),
        pending: ledger?.undo?.decisionId === row.id, retired, reopenedAt, decisions: standing,
        releases: ledger && run ? uiReleases(run) : [],
      });
      if (!retired && !reopenedAt && row.outcome === "decided" && row.undo?.state !== "done") standing.push(row);
    }
    for (const receipt of pending) if (!byId.has(receipt.decisionId)) standing.push(receipt);
    return { records, facts, labels };
  }

  async function list(query: DecisionsQuery): Promise<DecisionsPage> {
    const { scope, outcome, limit, before, since } = querySchema.parse(query);
    const ids = "projectId" in scope ? [scope.projectId] : await projectIds();
    const results = await Promise.all(ids.map(id => readable(id, async () =>
      ({ id, ...await snapshot(id), enabled: !!await settings(id) }), "allProjects" in scope)));
    const unreadableProjects = ids.filter((_, i) => !results[i]);
    const projects = results.filter(p => p !== undefined);
    const byProject = new Map(projects.map(p => [p.id, p]));
    const records = projects.flatMap(p => p.records).sort(compare);
    const now = clock();
    const factsFor = (row: DecisionRecord) => byProject.get(row.projectId)!.facts.get(row)!;
    const label = (row: DecisionRecord) => byProject.get(row.projectId)!.labels.get(row)!;
    const start = since ? Date.parse(since) : -Infinity;
    const matches = records.filter(row => (!outcome || row.outcome === outcome) && Date.parse(row.at) >= start);
    const offset = before ? matches.findIndex(row => cursor(row) === before) + 1 : 0;
    if (before && !offset) throw new Error("Invalid before cursor.");
    const page = matches.slice(offset, offset + limit);
    const rows = page.map((row): DecisionView => {
      const { id, revision, projectId, itemId, runId, taskId, point, pointLabel, question, answer, answerText, score, note, outcome, at } = row;
      return { id, revision, projectId, itemId, runId, taskId, point, pointLabel, question, answer, answerText, score, note, outcome, at,
        itemLabel: label(row), undo: undoVerdict(row, factsFor(row), now) };
    });
    const roundTrips = records.slice(0, 5).map(row => {
      const { id, at, point, question, answer, score, note, outcome, latencyMs } = row;
      return { id, at, point, question, answer, score, note, outcome, latencyMs, itemLabel: label(row) };
    });
    return { enabled: projects.some(p => p.enabled), rows, total: matches.length, counts: countsFor(records, now, factsFor), roundTrips,
      ...(unreadableProjects.length && { unreadableProjects }),
      nextBefore: offset + limit < matches.length ? cursor(page[page.length - 1]) : null };
  }

  function activity(row: DecisionRecord, facts: UndoFacts, now: number): DecisionActivity {
    const { state, reason, message } = undoVerdict(row, facts, now);
    return { decisionId: row.id, revision: row.revision, state, reason, message };
  }

  async function undoFor(decisionId: string) {
    const target = await uniqueRecord(decisionId);
    if (!target) return null;
    if ("decisionId" in target) {
      const verdict = pendingRelease(target);
      return verdict ? { decisionId, revision: target.revision, state: verdict.state, reason: verdict.reason, message: verdict.message } : null;
    }
    const { records, facts } = await snapshot(target.projectId, decisionId);
    const row = records.find(r => r.id === decisionId);
    return row ? activity(row, facts.get(row)!, clock()) : null;
  }

  async function projectActivity(page: FactoryEventPage, projectId?: string): Promise<FactoryEventPage> {
    const now = clock();
    const projects = new Map<string, Map<string, DecisionActivity>>();
    for (const event of page.events) {
      if (event.actor !== "jev" || event.kind !== "decision" || !event.projectId || !event.data?.decisionId) continue;
      let index = projects.get(event.projectId);
      if (!index) {
        const id = event.projectId;
        const state = await readable(id, () => snapshot(id), !projectId);
        if (!state) (page.unreadableProjects ??= []).push(id);
        index = new Map(state?.records.map(row => [row.eventId, activity(row, state.facts.get(row)!, now)]));
        projects.set(id, index);
      }
      delete event.undo;
      const undo = index.get(event.id);
      if (undo?.decisionId === event.data.decisionId) event.undo = undo;
    }
    return page;
  }

  async function adviceFor(projectId: string, target: Target, point: Point): Promise<Advice | null> {
    const config = await settings(projectId, point);
    if (!config || (point === "uicheck") !== ("runId" in target)) return null;
    let since: string;
    let generation: number | undefined;
    let cardId: string | undefined;
    if ("runId" in target) {
      const run = deps.store?.get(target.runId);
      const task = run?.tasks.find(t => t.id === target.taskId);
      const hold = task?.uiCheck;
      if (!run || run.projectId !== projectId || run.status !== "active" || run.stop || task?.uiRetiring
        || !hold || hold.state !== "waiting" || hold.check !== target.check || hold.undoneResolution
        || (target.itemId && target.itemId !== run.itemId)) return null;
      since = hold.since;
      generation = hold.resolutionGeneration + 1;
      if (run.uiLedger?.undo || run.uiLedger?.attempts.some(row => row.taskId === target.taskId && row.check === target.check && row.retired)
        || run.uiLedger?.resolutions.some(row => row.taskId === target.taskId && (row.check > target.check
          || row.check === target.check && row.resolutionGeneration > hold.resolutionGeneration))) return null;
    } else {
      const item = await deps.items?.get(target.itemId);
      const waiting = item?.flow?.awaiting;
      if (!item || item.projectId !== projectId || item.status === "shipped" || item.status === "ended"
        || item.flow?.takenOver || !waiting || (waiting.point && waiting.point !== point)) return null;
      since = waiting.at;
      if (item.flow?.visit) cardId = `${point}:${cardDecisionKey(item.id, item.flow.visit, since)}`;
    }
    const row = (await load(projectId, path(projectId))).find(r => r.point === point && r.answer !== null && r.score !== null
      && (r.outcome === "advice" || r.outcome === "sent-to-you") && Date.parse(r.at) >= Date.parse(since)
      && ("runId" in target ? r.runId === target.runId && r.taskId === target.taskId && r.check === target.check
          && r.resolutionGeneration === generation : r.itemId === target.itemId && (!r.id.startsWith(`${point}:card:`) || r.id === cardId)));
    if (!row || row.answer === null || row.score === null) return null;
    const { answer, score, note, eventId } = row;
    const text = row.outcome === "advice" ? row.answerText
      : `Jev leans ${answer} (${score.toFixed(2)}) but needs ${(config.threshold ?? 0.85).toFixed(2)}`;
    return { point, answer, score, note, eventId, text };
  }

  let ui = deps.ui;
  if (runStore) runStore.decisionArchiveBlocked = async run => {
    const decisions = run.uiLedger?.resolutions.filter(r => r.actor === "jev");
    if (!decisions?.length) return false;
    if (!run.projectId) return true;
    const { records, facts } = await snapshot(run.projectId);
    return decisions.some(resolution => {
      const row = records.find(r => r.id === resolution.decisionId);
      if (!row || row.undo?.state === "doing") return true;
      const verdict = undoVerdict(row, facts.get(row)!, clock());
      return verdict.state === "available" || verdict.state === "pending-not-reopened"
        || (verdict.reason === "later-decision" && clock() - Date.parse(row.at) < UNDO_WINDOW_MS);
    });
  };

  const ok = { kind: "ok", message: "Decision undone." } as const;
  const pending = { kind: "pending-not-reopened", message: "Undo pending: waiting for the tester to stop. The check has not reopened." } as const;
  const unreadable = { kind: "unreadable", message: "Undo unavailable: decision state could not be read." } as const;
  const gone = { kind: "final", reason: "gone", message: "Undo unavailable: this item, run or check is no longer available." } as const;
  const busy = { kind: "busy", message: "The factory is busy. Try again." } as const;
  const workerError = { kind: "worker-error", message: "Undo could not be completed. Check the worker and retry." } as const;
  const active = new Map<string, { operationId: string; result: Promise<UndoResult> }>();

  // Engine -> run -> decision file. Host calls, publication and acknowledgement are outside both transition locks.
  async function locked<T>(row: DecisionRecord, action: (ctx: {
    save?: FlowSave; lease?: FlowLease; locked?: Pick<Store, "mutate">;
  }) => Promise<T>) {
    if (!deps.transition) throw new Error("Engine transition unavailable.");
    const id = row.effect.kind === "uicheck" ? row.runId : row.effect.kind === "none" ? null : row.effect.startedRunId;
    return deps.transition((save, lease) => id && runStore
      ? runStore.withDecisionRun(id, locked => action({ save, lease, locked }))
      : action({ save, lease }));
  }

  async function claimStop(row: DecisionRecord, locked?: Pick<Store, "mutate">) {
    const intent = row.undo;
    if (intent?.state !== "doing" || !intent.stopRunId || intent.undoneAt) return;
    if (!locked || !runStore) throw new Error("Missing stop serializer.");
    const saved = await locked.mutate(intent.stopRunId, run => {
      if (run.decisionStop) return run;
      if (run.status !== "active" || run.leadAgentId !== intent.leadId || run.workspaceId !== intent.workspaceId
        || !intent.terminals || !isDeepStrictEqual(intent.terminals, [...new Set([run.leadAgentId, ...run.members.map(m => m.agentId)])])) {
        throw new Error("Started run changed.");
      }
      const binding = stopBinding(runStore, run);
      const targets = intent.terminals.map((id): TerminalTarget => (binding && terminalProof(runStore, binding, id))
        ?? { kind: "terminal", id, name: id });
      return { ...run, decisionStop: { phase: "claimed", reason: "jev-undone", operationId: intent.operationId,
        decisionId: row.id, binding, targets, closed: [] } };
    }, { trace: false, decisionOperationId: intent.operationId });
    if (saved.decisionStop?.operationId !== intent.operationId || saved.decisionStop.decisionId !== row.id) {
      throw new Error("Missing stop proof.");
    }
  }

  async function cleanupResult(row: DecisionRecord, path?: string | null): Promise<UndoResult> {
    const warning = row.undo?.cleanupPending;
    if (!warning) return ok;
    const runId = row.effect.kind !== "none" && row.effect.startedRunId;
    if (path === undefined && runId && runStore) {
      const run = runStore.get(runId) ?? await runStore.readArchived(runId);
      const stop = run?.decisionStop;
      if (stop?.decisionId === row.id && stop.operationId === row.undo?.operationId) path = stop.binding?.worktreePath;
    }
    return { kind: "ok-with-cleanup-pending", message: "Decision undone. Run cleanup is pending.",
      ...warning, worktreePath: path ?? null };
  }

  async function releaseStop(row: DecisionRecord, intent: Journal) {
    if (!intent.stopRunId) return;
    if (!runStore) throw new Error("Missing stop store.");
    const id = intent.stopRunId;
    const failures = intent.cleanupPending?.failures;
    const phase = failures ? "residual" : "complete";
    const run = runStore.get(id) ?? await runStore.readArchived(id);
    const stop = run?.decisionStop;
    if (!stop || stop.operationId !== intent.operationId || stop.decisionId !== row.id || run?.status !== "closed") {
      throw new Error("Missing confirmed stop.");
    }
    if (stop.phase === phase) return;
    if (stop.phase !== "closed") throw new Error("Stop not ready for settlement.");
    const saved = await runStore.mutate(id, current => current.decisionStop === stop
      ? { ...current, decisionStop: { ...stop, phase, failures } } : current, { trace: false });
    if (saved.decisionStop?.phase !== phase) throw new Error("Stop settlement changed.");
  }

  async function admit(initial: DecisionRecord, input: UndoInput): Promise<UndoResult | DecisionRecord> {
    return locked(initial, async ctx => {
      const { records, facts } = await snapshot(initial.projectId, initial.id);
      const row = records.find(r => r.id === initial.id);
      if (!row) return gone;
      const { operationId, expectedRevision } = input;
      if (row.undo?.state === "done") return row.undo.operationId === operationId
        ? cleanupResult(row) : { kind: "done", message: "Already undone." };
      if (row.undo) {
        if (row.undo.operationId !== operationId) return busy;
        if (!row.undo.undoneAt && (row.point !== "uicheck" || row.itemId) && !deps.reopenAtPoint) return workerError;
        await claimStop(row, ctx.locked);
        return row;
      }
      const source = row.point === "uicheck" && row.runId ? runStore?.get(row.runId) : undefined;
      const intent = source?.uiLedger?.undo;
      if (intent && (intent.operationId !== operationId || intent.decisionId !== row.id)) return busy;
      const now = clock();
      const visitAt = intent?.visitAt ?? new Date(now).toISOString();
      const verdict = undoVerdict(row, facts.get(row)!, now);
      if (!intent) {
        const message = verdict.message ?? "This decision did not apply an action.";
        switch (verdict.state) {
          case "final": return { kind: "final", reason: verdict.reason!, message };
          case "expired": case "done": return { kind: verdict.state, message };
          case "none": return { kind: "not-undoable", message };
          case "pending-not-reopened": return pending;
        }
        if (row.revision !== expectedRevision || records.some(r => r.undo?.operationId === operationId)) {
          return { kind: "stale", message: "The decision changed. Refresh and try again." };
        }
      }
      if (!deps.audit || row.effect.kind === "none" || ((!source || row.itemId) && !deps.reopenAtPoint)) return workerError;
      const started = row.effect.startedRunId;
      const run = started ? runStore?.get(started) : undefined;
      if (started && (!run || run.projectId !== row.projectId || (run.itemId && run.itemId !== row.itemId))) return gone;
      if (run?.stop || run?.decisionStop) return busy;
      if (!intent && deps.current && !await deps.current(row, { ...ctx, run: source ?? run })) {
        return { kind: "stale", message: "The decision target changed. Refresh and try again." };
      }
      if (run?.status === "active" && !deps.endRun) return workerError;
      if (row.point === "uicheck") {
        if (!source || !ui || !ctx.locked || (source.itemId ?? null) !== row.itemId) return unreadable;
        if (source.uiLedger?.resolutions.some(r => r.undone === operationId && r.decisionId !== row.id)) {
          return { kind: "stale", message: "The operation belongs to a different decision." };
        }
        if (!intent) await ui.beginUiUndo(source.id, row.id, operationId, { locked: ctx.locked, visitAt });
      }
      const saved = await journal(row, { state: "doing", step: "admitted", operationId, visitAt,
        ...(run?.status === "active" && { stopRunId: run.id, workspaceId: run.workspaceId, leadId: run.leadAgentId,
          terminals: [...new Set([run.leadAgentId, ...run.members.map(m => m.agentId)])] }) });
      await claimStop(saved, ctx.locked);
      return saved;
    });
  }

  async function undoDecision(initial: DecisionRecord, input: UndoInput): Promise<UndoResult> {
    const admitted = await admit(initial, input);
    if ("kind" in admitted) return admitted;
    let row = admitted;
    if (row.undo?.state !== "doing" || !row.undo.visitAt || row.effect.kind === "none") return unreadable;
    let intent: Journal = row.undo;
    const effect = row.effect;
    const { operationId } = input;
    const visitAt = row.undo.visitAt;
    let worktreePath: string | null | undefined;
    if (!intent.undoneAt && row.point === "uicheck") {
      if (!ui || !row.runId) return unreadable;
      try {
        await ui.reconcileUiUndo(row.runId, operationId, row.id);
      } catch {
        deps.log?.(`UI tester reconciliation pending for ${row.id}.`);
        return pending;
      }
    }
    if (intent.stopRunId && (intent.step === "admitted" || cleanupDue(intent, clock()))) {
      const run = runStore?.get(intent.stopRunId);
      if (!deps.endRun || !run || run.leadAgentId !== intent.leadId || run.workspaceId !== intent.workspaceId) return unreadable;
      const result = await deps.endRun(run.id, { reason: "jev-undone", operationId });
      const stopped = runStore?.get(run.id)?.decisionStop;
      if (result.confirmed !== true || stopped?.phase !== "closed" || stopped.operationId !== operationId || stopped.decisionId !== row.id) {
        return { kind: "pending-not-reopened", message: "Undo pending: waiting for the run to stop." };
      }
      worktreePath = result.worktreePath;
      if (result.failures.length || intent.step === "cleanup") {
        const { cleanupPending, nextCleanupAt, ...base } = intent;
        const cleanupAttempts = (intent.cleanupAttempts ?? (intent.step === "cleanup" ? 1 : 0)) + 1;
        const retry = result.failures.length > 0 && cleanupAttempts < CLEANUP_ATTEMPTS;
        intent = { ...base, cleanupAttempts, step: retry ? "cleanup" : "audit",
          ...(retry && { nextCleanupAt: new Date(clock() + CLEANUP_DELAY_MS).toISOString() }),
          ...(result.failures.length && { cleanupPending: { workspaceId: result.workspaceId, failures: cleanupWarnings(row, result.failures) } }),
        };
        // A successful retry or exhaustion must be durable before releasing the run for archive.
        row = await journal(row, intent);
      }
    }
    if (!intent.undoneAt) {
      row = await locked(row, async ctx => {
        const { records, facts } = await snapshot(row.projectId, row.id);
        const current = records.find(r => r.id === row.id);
        if (!current || !isDeepStrictEqual(current.undo, intent)) throw new Error("Undo intent changed.");
        const proof = facts.get(current)!;
        const subjectId = effect.kind === "route" || effect.kind === "dupe" ? effect.startedRunId : row.runId;
        const run = subjectId ? runStore?.get(subjectId) : undefined;
        let reopenedAt = proof.reopenedAt;
        if (!reopenedAt) {
          if (proof.gone || proof.shipped || proof.passedGate || proof.retired
            || (deps.current && !await deps.current(current, { ...ctx, run: run ?? (intent.stopRunId ? runStore?.get(intent.stopRunId) : undefined) }))) {
            throw new Error("Decision target changed.");
          }
          if (row.itemId || effect.kind !== "uicheck") {
            if (!deps.reopenAtPoint) throw new Error("Reopen handler unavailable.");
            const receipt = await deps.reopenAtPoint(effect, { record: current, operationId, visitAt, save: ctx.save, lease: ctx.lease, run });
            reopenedAt = receipt.reopenedAt;
          }
          if (effect.kind === "uicheck") {
            if (!ui || !ctx.locked || !run || run.uiLedger?.undo?.operationId !== operationId) throw new Error("UI intent changed.");
            await ui.finishUiUndo(run.id, operationId, ctx.locked, row.id);
          }
        }
        const undoneAt = decisionRecordSchema.shape.at.parse(effect.kind === "uicheck"
          ? runStore?.get(row.runId!)?.uiLedger?.resolutions.find(r => r.decisionId === row.id && r.undone === operationId)?.undoneAt
          : reopenedAt);
        return journal(current, { ...intent, step: intent.cleanupPending ? intent.step : "audit", undoneAt });
      });
    }
    if (row.undo?.state !== "doing" || !row.undo.undoneAt || !deps.audit) return unreadable;
    const { undoneAt } = row.undo;
    intent = row.undo;
    try {
      if (!intent.auditPublished) {
        await deps.audit.recordOnce(`jev-undone:${row.id}`, {
          projectId: row.projectId, itemId: row.itemId, runId: row.runId, kind: "decision", actor: "user", action: "jev-undone",
          text: `You undid ${row.pointLabel}`, data: { decisionId: row.id, operationId },
        }, undoneAt);
        if (intent.step === "cleanup") await journal(row, { ...intent, auditPublished: true });
      }
      if (intent.step === "audit") {
        await releaseStop(row, intent);
        await journal(row, { state: "done", operationId, undoneAt, cleanupPending: intent.cleanupPending });
      }
    } catch {
      deps.log?.(`Undo audit or settlement pending for ${row.id}.`);
    }
    return cleanupResult(row, worktreePath);
  }

  // An unpublished receipt can prove a permanent refusal, never authorize an Undo.
  function pendingRelease(receipt: AppliedReceipt) {
    if (receipt.point !== "uicheck" || !receipt.runId) return null;
    const run = (runStore ?? deps.store)?.get(receipt.runId);
    if (!run || run.projectId !== receipt.projectId || (run.itemId ?? null) !== receipt.itemId) return null;
    return downstreamReleaseVerdict(receipt, uiReleases(run));
  }

  async function uniqueRecord(decisionId: string) {
    let found: DecisionRecord | AppliedReceipt | undefined;
    let incomplete = false;
    for (const projectId of await projectIds()) {
      // Read the outbox first. Publication may leave the same decision in both stores.
      const pending = (await pendingFor(projectId, decisionId)).filter(r => r.decisionId === decisionId);
      const records = await readable(projectId, () => load(projectId, path(projectId)), true);
      if (!records) incomplete = true;
      const row = records?.find(r => r.id === decisionId);
      if (!row && !pending.length) continue;
      if (found || pending.length > 1 || !records) throw new Error("unreadable");
      const receipt = pending.length ? safeReceipt(pending[0], projectId) : undefined;
      if (row && receipt && !samePublication(row, receipt)) throw new Error("unreadable");
      found = row ?? receipt;
    }
    if (!found && incomplete) throw new Error("unreadable");
    return found;
  }

  async function undo(input: UndoInput, known?: DecisionRecord, projectId?: string): Promise<UndoResult> {
    const { decisionId, operationId } = input;
    if (!decisionId || !operationId || !Number.isSafeInteger(input.expectedRevision)) return workerError;
    try {
      const row = known ?? await uniqueRecord(decisionId);
      if (!row || (projectId && row.projectId !== projectId)) return gone;
      if ("decisionId" in row) {
        const verdict = pendingRelease(row);
        return verdict ? { kind: "final", reason: verdict.reason, message: verdict.message } : gone;
      }
      const key = JSON.stringify([row.projectId, decisionId]);
      const running = active.get(key);
      if (running) return running.operationId === operationId ? await running.result : busy;
      const result = undoDecision(row, input);
      active.set(key, { operationId, result });
      try { return await result; } finally { active.delete(key); }
    } catch (error) {
      if (error instanceof WorkLockBusyError) return busy;
      if (error instanceof Error && error.message === "unreadable") return unreadable;
      deps.log?.(`Undo failed for ${decisionId}.`);
      return workerError;
    }
  }

  async function resume(projectId?: string) {
    const errors: unknown[] = [];
    const ids = new Set<string>();
    if (projectId) ids.add(projectId);
    else {
      try {
        for (const id of await projectIds()) ids.add(id);
      } catch (error) { errors.push(error); }
      for (const run of runStore?.allRuns() ?? []) {
        if (run.projectId && (run.decisionReceipts?.length || run.uiLedger?.undo?.managed || run.decisionStop)) ids.add(run.projectId);
      }
    }
    for (const id of ids) {
      try {
        if ((await pendingFor(id)).length) await publish(id);
      } catch (error) {
        deps.log?.(`Decision publication pending for ${id}.`);
        errors.push(error);
      }
      try {
        const records = await load(id, path(id));
        for (const row of records) {
          if (row.undo?.state === "doing" && row.undo.auditPublished && row.undo.step === "cleanup" && !cleanupDue(row.undo, clock())) continue;
          const source = row.runId ? runStore?.get(row.runId)?.uiLedger?.undo : undefined;
          const operationId = row.undo?.state === "doing" ? row.undo.operationId
            : source?.managed && source.decisionId === row.id ? source.operationId : undefined;
          if (!operationId) continue;
          const result = await undo({ decisionId: row.id, expectedRevision: row.revision, operationId }, row);
          if (result.kind !== "ok" && result.kind !== "ok-with-cleanup-pending") deps.log?.(`Decision recovery for ${row.id}: ${result.kind}.`);
        }
      } catch (error) {
        deps.log?.(`Decision recovery failed for ${id}.`);
        errors.push(error);
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, "Decision recovery incomplete: unreadable or unpublished decisions.");
  }

  return {
    async read(projectId: string) { return load(projectId, path(projectId)); },
    byDecisionId, list, adviceFor, undoFor, projectActivity,
    async record({ projectId, decisionId }: AppliedReceipt) {
      if (!decisionId) throw new Error("invalid receipt");
      return publish(projectId, decisionId);
    },
    async target(decisionId: string) {
      const row = await uniqueRecord(decisionId);
      if (!row || ("decisionId" in row && !pendingRelease(row))) return null;
      return { projectId: row.projectId, revision: row.revision, pointLabel: row.pointLabel };
    },
    resume, undo: (input: UndoInput, projectId?: string) => undo(input, undefined, projectId),
    attachUi(port: NonNullable<DecisionLogDeps["ui"]>) { ui = port; },
  };
}
