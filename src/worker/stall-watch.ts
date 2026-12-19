import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { isChatHandle } from "../shared/agents";
import type { Run } from "../shared/collab";
import type { FactorySettings } from "../shared/factory-settings";
import { PLUGIN_MESSAGE_PREFIX } from "../shared/modes";
import { validateFactoryPaths, validateStateFile } from "../shared/paths";
import { stallNudgePrompt } from "../shared/prompt";
import { progressSignature, resolveStallWatch, stableRows, stallStep } from "../shared/stall";
import { currentVisit, itemLabel } from "../shared/work-items";
import type { OrcaAdapter } from "./adapter";
import { writeAtomic } from "./atomic-write";
import type { EventLog } from "./event-log";
import type { FactoryState } from "./factory-state";
import { roleWaitTiming } from "./role-start-check";
import { readPause } from "./start-hold";
import type { Store } from "./store";
import type { RouteSnapshot, WorkItems } from "./work-items";

type Settings = FactorySettings["stallWatch"];
interface StallWatchDeps {
  dir: string;
  items: Pick<WorkItems, "routeSnapshot" | "withFlowLock" | "replayFlowEvents">;
  runs: Pick<Store, "allRuns" | "get" | "lead">;
  events: Pick<EventLog, "appendOnce">;
  state: Pick<FactoryState, "isPaused">;
  settings(projectId: string): Promise<Settings | null>;
  adapter: Pick<OrcaAdapter, "readScreen" | "sendIfIdle">;
  readChat(id: string): Promise<string | null>;
  clock(): string;
  log?(message: string): void;
}

const nudgeSchema = z.strictObject({
  at: z.string(), projectId: z.string(), itemId: z.string(), runId: z.string(), team: z.string(), item: z.string(),
  nudge: z.int().positive(), silentMinutes: z.int().positive(), after: z.string().optional(), delivered: z.boolean(),
});
type Nudge = z.infer<typeof nudgeSchema>;
const recordSchema = z.strictObject({
  signature: z.string(), progressAt: z.int(), lastTickAt: z.int(), episodeId: z.string(), nudges: z.int().nonnegative(), watched: z.boolean(),
  lastNudge: z.int().nonnegative(),
  screenHash: z.record(z.string(), z.string()), after: z.string().optional(), unreadable: z.boolean(), escalatedAt: z.string().nullable(),
  pending: nudgeSchema.optional(),
});
type RecordState = z.infer<typeof recordSchema>;
const fileSchema = z.strictObject({ version: z.literal(1), runs: z.record(z.string(), recordSchema) });

const NUDGE_ECHO = stallNudgePrompt(0, 0, 0).replace(/\s/g, "");

function withoutNudgeEcho(lines: readonly string[]): readonly string[] {
  let retained: string[] | undefined;
  let from = 0;
  for (let first = 0; first < lines.length; first++) {
    const start = lines[first]!.indexOf(PLUGIN_MESSAGE_PREFIX);
    if (start < 0) continue;
    let combined = lines[first]!.slice(start).replace(/\s/g, "");
    for (let last = first; last < lines.length; last++) {
      if (last !== first) combined += lines[last]!.replace(/\s/g, "");
      const shape = combined.replace(/\d+/g, "0");
      if (shape === NUDGE_ECHO) {
        retained ??= [];
        for (; from < first; from++) retained.push(lines[from]!);
        from = last + 1;
        first = last;
        break;
      }
      if (!NUDGE_ECHO.startsWith(shape)) break;
    }
  }
  if (!retained) return lines;
  for (; from < lines.length; from++) retained.push(lines[from]!);
  return retained;
}

function teamVisit(run: Run, snapshot: RouteSnapshot | undefined) {
  const item = snapshot?.item;
  const flow = item?.flow;
  if (run.status !== "active" || run.stop || run.restarting || run.limitWait?.length || !item || item.projectId !== run.projectId
    || (item.status !== "working" && item.status !== "waiting") || !flow?.visit || flow.takenOver || flow.held
    || flow.replacement?.state === "pending" || flow.awaiting?.kind !== "stage-run" || flow.pendingEffect?.type !== "start-stage") return;
  const visit = currentVisit(item);
  const receipt = snapshot.launch?.receipt;
  const runId = visit?.runId ?? flow.awaiting.runId ?? (receipt?.kind === "stage" ? receipt.runId : null);
  if (!visit || runId !== run.id || visit.stage !== run.block || visit.workstream !== run.workstream
    || (run.factoryVisit && (run.factoryVisit.visitAt !== visit.at || run.factoryVisit.blockId !== visit.stage))) return;
  return { item, flow, visit };
}

function progressLabel(run: Run, previous: RecordState | undefined, at: number) {
  const post = run.posts.at(-1);
  const task = run.tasks.findLast((entry) => entry.result && Date.parse(entry.updatedAt) >= at);
  const description = post && (!previous || Date.parse(post.at) >= at) ? post.text : task?.result;
  return description?.replace(/\s+/g, " ").trim().slice(0, 100) || undefined;
}

export function createStallWatch({ dir, items, runs, events, state, settings, adapter, readChat, clock, log }: StallWatchDeps): () => Promise<void> {
  const path = join(dir, "stall-watch.json");
  let tick: Promise<void> | undefined;

  async function emitNudge(episode: string, entry: Nudge) {
    const { at, projectId, itemId, runId, team, nudge, silentMinutes, after, item } = entry;
    await events.appendOnce(JSON.stringify(["stall-watch", projectId, runId, episode, nudge]), {
      kind: "automation", action: "stall-nudged", actor: "conductor", projectId, itemId, runId,
      text: `Stall watch nudged ${team}`,
      meta: `${item} · no progress for ${silentMinutes} min${after ? ` after ${after}` : ""}`,
      data: { runId, team, nudge, silentMinutes, ...(after && { after }) },
    }, at);
  }

  async function screenChanges(run: Run, record: RecordState) {
    const targets = [{ id: run.leadAgentId, chat: isChatHandle(run.leadAgentId) }];
    for (const member of run.members) {
      if (!member.retired && !member.closedAt) targets.push({ id: member.agentId, chat: isChatHandle(member.agentId) });
    }
    let changed = false;
    await Promise.all(targets.map(async ({ id, chat }) => {
      try {
        const lines = chat ? null : await adapter.readScreen(id);
        const value = lines ? JSON.stringify(stableRows(withoutNudgeEcho(lines)))
          : await readChat(id);
        if (value === null) return;
        const hash = createHash("sha256").update(value).digest("hex");
        if (Object.hasOwn(record.screenHash, id) && record.screenHash[id] !== hash) changed = true;
        record.screenHash[id] = hash;
      } catch (error) {
        if (!record.unreadable) log?.(`Stall watch ${run.id}: unreadable screen or conversation: ${String(error)}`);
        record.unreadable = true;
      }
    }));
    return changed;
  }

  async function escalate(run: Run, record: RecordState, at: string, config: Settings) {
    return items.withFlowLock(async (save) => {
      const snapshot = await items.routeSnapshot(run.itemId!);
      const pause = await readPause(state, run.projectId!);
      const freshRun = runs.get(run.id);
      if (!snapshot || pause.paused || pause.resume || !freshRun || progressSignature(freshRun) !== record.signature) return false;
      const fresh = teamVisit(freshRun, snapshot);
      const now = Date.parse(clock());
      if (!fresh || roleWaitTiming(freshRun, now, now).waiting) return false;
      const minutes = (config.maxNudges + 1) * config.silentMinutes;
      const reason = record.nudges === config.maxNudges
        ? `No progress for ${minutes} min; ${record.nudges} ${record.nudges === 1 ? "nudge" : "nudges"} got no answer.`
        : `No progress for ${minutes} min; lead remained busy, ${record.nudges} ${record.nudges === 1 ? "nudge" : "nudges"} delivered.`;
      const { item, flow, visit } = fresh;
      await save(item.id, { ...flow, seq: flow.seq + 1, awaiting: { kind: "escalation", code: "stalled", reason, at, runId: run.id } }, "escalated", at,
        { expectedRevision: snapshot.revision, events: [{ operationId: `stall:${flow.visit}:${run.id}:${record.episodeId}`, at, event: {
          kind: "conductor", action: "escalated", actor: "conductor", text: `Escalated ${itemLabel(item)} to you`, meta: reason,
          runId: run.id, data: { code: "stalled", reason, workstream: visit.workstream, blockId: visit.stage },
        } }] });
      return true;
    });
  }

  async function watch() {
    validateFactoryPaths(undefined, dir);
    const disk = validateStateFile(path) ? fileSchema.parse(JSON.parse(await readFile(path, "utf8"))) : { version: 1 as const, runs: {} };
    const records = new Map(Object.entries(disk.runs));
    const at = clock();
    const now = Date.parse(at);
    let writes = Promise.resolve();
    function checkpoint() {
      const write = writes.then(async () => {
        validateStateFile(path);
        await writeAtomic(path, JSON.stringify({ version: 1, runs: Object.fromEntries(records) }), async (staged) => { validateStateFile(staged); }, true);
      });
      writes = write.catch(() => {}); // Other projects may still finish; this caller receives the failure.
      return write;
    }

    const projects = new Map<string, Run[]>();
    const live = new Set<string>();
    for (const run of runs.allRuns()) {
      if (run.status !== "active" || !run.projectId || !run.itemId) continue;
      live.add(`${run.projectId}/${run.id}`);
      const projectRuns = projects.get(run.projectId);
      if (projectRuns) projectRuns.push(run);
      else projects.set(run.projectId, [run]);
    }
    const failures: unknown[] = [];
    for (const [key, record] of records) {
      if (record.pending?.delivered) {
        try {
          await emitNudge(record.episodeId, record.pending);
          delete record.pending;
        } catch (error) {
          failures.push(error);
          continue; // Don't lose a confirmed delivery even if the run has since closed.
        }
      } else if (record.pending) {
        // Acceptance is unknown; fence this ordinal without counting it as delivered.
        record.lastNudge = record.pending.nudge;
        delete record.pending;
      }
      if (!live.has(key)) records.delete(key);
    }
    const hadRecords = Object.keys(disk.runs).length > 0;
    if (!projects.size && !records.size && !hadRecords) return;

    const results = await Promise.allSettled([...projects].map(async ([projectId, projectRuns]) => {
      const config = await settings(projectId);
      const pause = await readPause(state, projectId);
      const enabled = !!config?.enabled && !pause.paused && !pause.resume;
      for (const run of projectRuns) {
        const key = `${projectId}/${run.id}`;
        const previous = records.get(key);
        if (previous?.pending?.delivered || previous?.escalatedAt || (previous && now < previous.lastTickAt)) continue;
        const current = config && enabled ? teamVisit(run, await items.routeSnapshot(run.itemId!)) : undefined;
        if (!current && !previous) continue;
        const signature = current || !previous ? progressSignature(run) : previous.signature;
        const effective = resolveStallWatch(config ?? undefined);
        const input = { signature, now, watched: !!current, settings: effective, episodeId: randomUUID };
        const wait = current ? roleWaitTiming(run, previous?.lastTickAt ?? now, now) : undefined;
        // stallStep already excludes unwatched ticks and worker downtime; don't count the overlap twice.
        const excluded = current && previous?.watched && now - previous.lastTickAt <= 120_000 ? wait?.excludedMs ?? 0 : 0;
        let { state: step, action } = stallStep(previous ? { ...previous, nudges: previous.lastNudge,
          progressAt: previous.progressAt + excluded } : null, input);
        const sameEpisode = previous?.episodeId === step.episodeId;
        let record: RecordState = { ...step, lastNudge: step.nudges, nudges: sameEpisode ? previous!.nudges : 0,
          screenHash: previous?.screenHash ?? {}, unreadable: previous?.unreadable ?? false, escalatedAt: null,
          after: sameEpisode ? previous!.after : progressLabel(run, previous, previous?.progressAt ?? now) };
        records.set(key, record);
        if (!current || !config) continue;
        if (record.watched && (wait?.waiting || now - record.progressAt >= config.silentMinutes * 30_000) && await screenChanges(run, record)) {
          ({ state: step, action } = stallStep(null, input));
          record = { ...record, ...step, lastNudge: 0, after: undefined };
          records.set(key, record);
        }
        if (wait?.waiting) continue;
        if (action?.kind === "escalate") {
          if (await escalate(run, record, at, config)) record.escalatedAt = at;
        } else if (action?.kind === "nudge") {
          const team = runs.lead(run.leadAgentId)?.team.name || run.title;
          const nudge: Nudge = { at, projectId, itemId: current.item.id, runId: run.id, team, item: itemLabel(current.item),
            nudge: action.nudge, silentMinutes: Math.floor((now - record.progressAt) / 60_000), after: record.after, delivered: false };
          record.pending = nudge;
          let lead: string;
          try {
            await checkpoint();
            const snapshot = await items.routeSnapshot(run.itemId!);
            const pause = await readPause(state, projectId);
            const fresh = runs.get(run.id);
            const checkedAt = Date.parse(clock());
            if (!fresh || pause.paused || pause.resume || progressSignature(fresh) !== record.signature || !teamVisit(fresh, snapshot)
              || roleWaitTiming(fresh, checkedAt, checkedAt).waiting) {
              delete record.pending;
              continue;
            }
            lead = fresh.leadAgentId;
          } catch (error) {
            delete record.pending; // The delivery call has not begun.
            throw error;
          }
          if (await adapter.sendIfIdle(lead, stallNudgePrompt(nudge.silentMinutes, nudge.nudge, config.maxNudges))) {
            nudge.delivered = true;
            record.nudges++;
            record.lastNudge = nudge.nudge;
            await checkpoint();
            await emitNudge(record.episodeId, nudge);
          }
          // A false response was definitely unsent. An interrupted, ambiguous send stays fenced.
          delete record.pending;
        }
      }
    }));
    for (const result of results) if (result.status === "rejected") failures.push(result.reason);
    if (records.size || hadRecords) {
      await checkpoint();
      await items.replayFlowEvents((id, event, time) => events.appendOnce(id, event, time));
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, "Stall watch failed for one or more projects.");
  }

  return () => tick ??= watch().finally(() => { tick = undefined; });
}
