import { createHash } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  appliedReceiptSchema, decisionRecordSchema, decisionText, UNDO_WINDOW_MS, type AppliedReceipt, type DecisionRecord,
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

export interface DecisionLogDeps {
  stateRoot: string;
  clock: () => number;
  receipts: {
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
  records.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.commitSequence - a.commitSequence);
  return records.filter((row, index) => {
    const age = now - Date.parse(row.at);
    return age < UNDO_WINDOW_MS || row.undo?.state === "doing" || pending.has(row.id)
      || (index < 2000 && age <= 90 * UNDO_WINDOW_MS);
  });
}

export function createDecisionLog({ stateRoot, clock, receipts, writer, onChange }: DecisionLogDeps) {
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
    const pending = await receipts.pending(projectId);
    const record = (await load(projectId, file)).find(row => row.id === decisionId);
    if (record) return record;
    const receipt = pending.find(row => row.decisionId === decisionId);
    return receipt ? safeReceipt(receipt, projectId) : null;
  }

  async function publish(projectId: string, decisionId?: string): Promise<DecisionRecord | null> {
    const file = path(projectId);
    const work = async () => {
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

  return {
    async read(projectId: string) { return load(projectId, path(projectId)); },
    byDecisionId,
    async record({ projectId, decisionId }: AppliedReceipt) {
      if (!decisionId) throw new Error("invalid receipt");
      return publish(projectId, decisionId);
    },
    async resume(projectId: string) { await publish(projectId); },
  };
}
