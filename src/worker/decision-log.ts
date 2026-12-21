import { createHash } from "node:crypto";
import { z } from "zod";
import type { Run } from "../shared/collab";
import type { Advice, DecisionActivity, DecisionsPage, DecisionsQuery, DecisionView, FactoryEventPage } from "../shared/views";
import { itemLabel, type FactoryEvent, type WorkItem } from "../shared/work-items";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  appliedReceiptSchema, countsFor, decisionRecordSchema, decisionText, undoVerdict, UNDO_WINDOW_MS,
  type AppliedReceipt, type DecisionRecord, type UndoFacts,
} from "../shared/decision-log";
import { buildJevRequest } from "../shared/jev";
import { validateFactoryPaths, validateStateFile } from "../shared/paths";
import type { AppendFactoryEventInput } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";

const actions = {
  decided: "jev-decided", advice: "jev-advised", "sent-to-you": "jev-below-threshold", "no-answer": "jev-unavailable",
} as const;

export interface DecisionEvent extends AppendFactoryEventInput {
  kind: "decision";
  actor: "jev";
  action: typeof actions[AppliedReceipt["outcome"]];
  data: Pick<AppliedReceipt, "decisionId" | "point" | "question" | "answer" | "score" | "outcome" | "pointLabel" | "answerText" | "revision">;
}

function decisionEvent(receipt: AppliedReceipt): DecisionEvent {
  const { projectId, itemId, runId, decisionId, point, question, answer, score, outcome, pointLabel, answerText, revision } = receipt;
  return {
    projectId, itemId, runId, kind: "decision", actor: "jev", action: actions[outcome], text: `${pointLabel}: ${answerText}`,
    data: { decisionId, point, question, answer, score, outcome, pointLabel, answerText, revision },
  };
}

type Point = DecisionRecord["point"];
type Target = { itemId: string } | { runId: string; taskId: string; check: number; itemId?: string };
export interface DecisionReads {
  list(query: DecisionsQuery): Promise<DecisionsPage>;
  projectActivity(page: FactoryEventPage): Promise<FactoryEventPage>;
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

export interface DecisionLogDeps {
  projects?: () => Promise<readonly string[]>;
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

export function createDecisionLog(deps: DecisionLogDeps) {
  const { stateRoot, clock, receipts, writer, onChange } = deps;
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
    const pending = await receipts?.pending(projectId) ?? [];
    const record = (await load(projectId, file)).find(row => row.id === decisionId);
    if (record) return record;
    const receipt = pending.find(row => row.decisionId === decisionId);
    return receipt ? safeReceipt(receipt, projectId) : null;
  }

  async function publish(projectId: string, decisionId?: string): Promise<DecisionRecord | null> {
    const file = path(projectId);
    const work = async () => {
      if (!receipts) throw new Error("Decision publication unavailable.");
      const records = await load(projectId, file);
      const pending = await receipts.pending(projectId);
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
            const { id: _, eventId, undo, ...stored } = prior;
            if (!isDeepStrictEqual(stored, payload)) throw new Error("conflicting receipt");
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
      if (existing.size !== initialSize) {
        const kept = retain(records, new Set(pending.map(row => row.decisionId)), clock());
        await mkdir(dir, { recursive: true, mode: 0o700 });
        if (!validateFactoryPaths(stateRoot, dir)) throw new Error("unreadable");
        validateStateFile(file);
        await writeAtomic(file, `${JSON.stringify(kept)}\n`, undefined, true);
        onChange();
      }
      // Acknowledge only durable rows. A failed acknowledgement must not strand unrelated subjects.
      for (const id of accepted) {
        try {
          await receipts.complete(projectId, id);
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "Multiple decision publications failed");
      return decisionId === undefined ? null : existing.get(decisionId) ?? null;
    };
    const next = (queues.get(file) ?? Promise.resolve()).then(work, work);
    queues.set(file, next);
    try {
      return await next;
    } finally {
      if (queues.get(file) === next) queues.delete(file);
    }
  }

  async function projectIds() {
    if (!deps.projects) throw new Error("Project scope unavailable.");
    return [...new Set(await deps.projects())];
  }

  async function settings(projectId: string, point?: Point) {
    const value = await deps.readSettings?.(projectId, point);
    return value?.enabled && value.model && value.model !== "rules" ? value : null;
  }

  async function snapshot(projectId: string) {
    const pending = await receipts?.pending(projectId) ?? [];
    const records = await load(projectId, path(projectId));
    const facts = new Map<DecisionRecord, UndoFacts>();
    const labels = new Map<DecisionRecord, string>();
    const items = new Map<string, WorkItem>();
    const standing: UndoFacts["decisions"][number][] = [];
    const byId = new Set(records.map(row => row.id));
    const linked = records.filter(row => row.itemId && row.outcome === "decided");
    const events = linked.length && deps.events ? await deps.events(projectId, linked[linked.length - 1].at) : [];
    for (const id of new Set(records.map(row => row.itemId))) {
      if (!id) continue;
      const item = await deps.items?.get(id);
      if (item?.projectId === projectId) items.set(id, item);
    }
    for (const row of records) {
      const item = row.itemId ? items.get(row.itemId) : undefined;
      const run = row.runId ? deps.store?.get(row.runId) : undefined;
      labels.set(row, item ? itemLabel(item) : row.itemId ?? run?.title ?? row.runId ?? "");
      const ledger = row.point === "uicheck" && run?.projectId === projectId ? run.uiLedger : undefined;
      const resolution = ledger?.resolutions.find(r => r.actor === "jev" && r.decisionId === row.id
        && r.taskId === row.taskId && r.check === row.check && r.resolutionGeneration === row.resolutionGeneration);
      const retired = !!ledger?.attempts.some(a => a.taskId === row.taskId && a.check === row.check && a.retired)
        || !!ledger?.resolutions.some(r => r.taskId === row.taskId && r.check === row.check
          && r.resolutionGeneration > row.resolutionGeneration!);
      const reopenedAt = resolution?.undone ? run!.updatedAt : null;
      const since = Date.parse(row.at);
      const after = (event: FactoryEvent) => event.itemId === row.itemId && event.projectId === projectId && Date.parse(event.at) > since;
      facts.set(row, {
        gone: (!!row.itemId && !item) || (row.point === "uicheck" && (!resolution || !run?.tasks.some(t => t.id === row.taskId))),
        passedGate: !!item && events.some(e => after(e) && e.action === "gate-approved" && e.actor === "user"),
        shipped: item?.status === "shipped" || item?.status === "ended" || (!!item && events.some(e => after(e) && e.action === "shipped")),
        pending: ledger?.undo?.decisionId === row.id, retired, reopenedAt, decisions: standing,
        releases: ledger?.resolutions.filter(r => r.release).map(r => ({ source: { runId: run!.id, taskId: r.taskId, check: r.check } })) ?? [],
      });
      if (!retired && !reopenedAt && row.outcome === "decided" && row.undo?.state !== "done") standing.push(row);
    }
    for (const receipt of pending) if (!byId.has(receipt.decisionId)) standing.push(receipt);
    return { records, facts, labels };
  }

  async function list(query: DecisionsQuery): Promise<DecisionsPage> {
    const { scope, outcome, limit, before, since } = querySchema.parse(query);
    const ids = "projectId" in scope ? [scope.projectId] : await projectIds();
    const projects = await Promise.all(ids.map(async id => ({ ...await snapshot(id), enabled: !!await settings(id) })));
    const byProject = new Map(ids.map((id, i) => [id, projects[i]]));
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
      nextBefore: offset + limit < matches.length ? cursor(page[page.length - 1]) : null };
  }

  function activity(row: DecisionRecord, facts: UndoFacts, now: number): DecisionActivity {
    const { state, reason, message } = undoVerdict(row, facts, now);
    return { decisionId: row.id, revision: row.revision, state, reason, message };
  }

  async function undoFor(decisionId: string) {
    for (const id of await projectIds()) {
      const { records, facts } = await snapshot(id);
      const row = records.find(r => r.id === decisionId);
      if (row) return activity(row, facts.get(row)!, clock());
    }
    return null;
  }

  async function projectActivity(page: FactoryEventPage): Promise<FactoryEventPage> {
    const now = clock();
    const projects = new Map<string, Map<string, DecisionActivity>>();
    for (const event of page.events) {
      if (event.actor !== "jev" || event.kind !== "decision" || !event.projectId || !event.data?.decisionId) continue;
      let index = projects.get(event.projectId);
      if (!index) {
        const { records, facts } = await snapshot(event.projectId);
        index = new Map(records.map(row => [row.eventId, activity(row, facts.get(row)!, now)]));
        projects.set(event.projectId, index);
      }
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
    if ("runId" in target) {
      const run = deps.store?.get(target.runId);
      const task = run?.tasks.find(t => t.id === target.taskId);
      const hold = task?.uiCheck;
      if (!run || run.projectId !== projectId || run.status !== "active" || run.stop || task?.uiRetiring
        || !hold || hold.state !== "waiting" || hold.check !== target.check || hold.undoneResolution
        || (target.itemId && target.itemId !== run.itemId)) return null;
      since = hold.since;
      generation = hold.resolutionGeneration;
    } else {
      const item = await deps.items?.get(target.itemId);
      const waiting = item?.flow?.awaiting;
      if (!item || item.projectId !== projectId || item.status === "shipped" || item.status === "ended"
        || item.flow?.takenOver || !waiting || (waiting.point && waiting.point !== point)) return null;
      since = waiting.at;
    }
    const row = (await load(projectId, path(projectId))).find(r => r.point === point && r.answer !== null && r.score !== null
      && (r.outcome === "advice" || r.outcome === "sent-to-you") && Date.parse(r.at) >= Date.parse(since)
      && ("runId" in target ? r.runId === target.runId && r.taskId === target.taskId && r.check === target.check
        && r.resolutionGeneration === generation : r.itemId === target.itemId));
    if (!row || row.answer === null || row.score === null) return null;
    const { answer, score, note, eventId } = row;
    const text = row.outcome === "advice" ? row.answerText
      : `Jev leans ${answer} (${score.toFixed(2)}) but needs ${(config.threshold ?? 0.85).toFixed(2)}`;
    return { point, answer, score, note, eventId, text };
  }

  return {
    async read(projectId: string) { return load(projectId, path(projectId)); },
    byDecisionId, list, adviceFor, undoFor, projectActivity,
    async record({ projectId, decisionId }: AppliedReceipt) {
      if (!decisionId) throw new Error("invalid receipt");
      return publish(projectId, decisionId);
    },
    async resume(projectId: string) { await publish(projectId); },
  };
}
