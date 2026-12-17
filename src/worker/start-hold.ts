import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { FactorySettings } from "../shared/factory-settings";
import { validateFactoryPaths, validateStateFile } from "../shared/paths";
import { quietEnd, quietWindow, resolveQuietHours } from "../shared/quiet-hours";
import { compareTimestamps, isTimestamp } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";
import type { EventLog } from "./event-log";
import { factoryHeldCount, type FactoryState } from "./factory-state";
import type { FactorySettingsError, readFactorySettings } from "./factory-settings";
import type { FlowLease, FlowSave, WorkItems } from "./work-items";

export type QuietHours = FactorySettings["quietHours"];
export type HoldDeps = {
  state?: Pick<FactoryState, "isPaused">;
  quietHours?: QuietHours | ((projectId: string) => Promise<QuietHours>);
};
export type StartHold = { held: false } | { held: true; reason: "paused"; until: null } | { held: true; reason: "quiet-hours"; until: string };
export type StartHoldReason = "paused" | "quiet-hours";

export class StartHoldError extends Error {
  readonly code = "state_unreadable";
  constructor(readonly path: string, message: string) {
    super(message);
    this.name = "StartHoldError";
  }
}

export async function readPause(state: Pick<FactoryState, "isPaused"> | undefined, projectId: string) {
  if (!state) return { ok: true as const, paused: false, since: null, resume: null };
  const result = await state.isPaused(projectId);
  if (!result.ok) throw new StartHoldError(result.error.path, result.error.message);
  return result;
}

export async function quietNow(deps: HoldDeps, projectId: string, now: Date): Promise<{ active: boolean; until: string | null }> {
  const hours = typeof deps.quietHours === "function" ? await deps.quietHours(projectId) : deps.quietHours;
  const end = quietEnd(resolveQuietHours(hours), now);
  return { active: end !== null, until: end?.toISOString() ?? null };
}

/**
 * Quiet-hours exemptions: active teams (including staffing and swaps), active commands,
 * exit and PR-check observations, owner decisions, recorded manual requests, and stall nudges
 * do not use this admission seam. Automatic limit restarts use it but pass the cause;
 * an owner Retry always counts as a new start, regardless of its recorded cause.
 */
export async function startHold(deps: HoldDeps, projectId: string, now: Date, opts?: { cause?: "limit" }): Promise<StartHold> {
  const pause = await readPause(deps.state, projectId);
  if (pause.paused || pause.resume) return { held: true, reason: "paused", until: null };
  if (opts?.cause !== "limit") {
    const quiet = await quietNow(deps, projectId, now);
    if (quiet.until) return { held: true, reason: "quiet-hours", until: quiet.until };
  }
  return { held: false };
}

export async function startAllowed(deps: HoldDeps, projectId: string, now: Date, opts?: { cause?: "limit" }): Promise<boolean> {
  return !(await startHold(deps, projectId, now, opts)).held;
}

export function createQuietHoursReader({ readSettings, note }: {
  readSettings: typeof readFactorySettings;
  note?: (projectId: string, error: FactorySettingsError) => void;
}) {
  const noted = new Set<string>();
  return async (projectId: string, root: string): Promise<QuietHours> => {
    const result = await readSettings(root);
    if (result.ok) {
      noted.delete(projectId);
      return resolveQuietHours(result.settings.quietHours);
    }
    if (!noted.has(projectId)) {
      noted.add(projectId);
      note?.(projectId, result.error);
    }
    return resolveQuietHours();
  };
}

const timestamp = z.string().refine(isTimestamp);
const hoursSchema = z.strictObject({ enabled: z.boolean(), from: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/), to: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/) });
const checkpointSchema = z.strictObject({
  version: z.literal(1),
  projects: z.record(z.string().min(1), hoursSchema.extend({
    openSince: timestamp.nullable(), checkedAt: timestamp,
    pendingEdit: z.strictObject({ at: timestamp, hours: hoursSchema }).optional(),
  })),
});
type Checkpoint = z.infer<typeof checkpointSchema>;

export type ReconcileQuiet = {
  (projectId: string, now: Date, hours: QuietHours, save: FlowSave, lease: FlowLease, tick?: boolean): Promise<boolean>;
  hasCheckpoint(): boolean;
};

/** The caller owns the flow lease for the complete read, replay and checkpoint. */
export function createQuietReconciler({ dir, items, events, changed }: {
  dir: string;
  items: Pick<WorkItems, "all" | "routeSnapshot">;
  events: Pick<EventLog, "appendOnce">;
  changed?: () => void;
}): ReconcileQuiet {
  const path = join(dir, "quiet-hours.json");
  const hasCheckpoint = () => validateStateFile(path);
  const reconcile = async (projectId: string, now: Date, input: QuietHours, save: FlowSave, lease: FlowLease, tick = true): Promise<boolean> => {
    validateFactoryPaths(undefined, dir);
    const state: Checkpoint = validateStateFile(path)
      ? checkpointSchema.parse(JSON.parse(await readFile(path, "utf8"))) : { version: 1, projects: {} };
    let previous = Object.hasOwn(state.projects, projectId) ? state.projects[projectId] : undefined;
    let stamped = false;
    const persist = async () => {
      validateStateFile(path);
      await writeAtomic(path, JSON.stringify(state), async (staged) => { validateStateFile(staged); }, true);
    };

    async function advance(now: Date, hours: QuietHours, tick: boolean) {
      if (!previous && !hours.enabled) return;
      const at = now.toISOString();
      if (previous && compareTimestamps(at, previous.checkedAt) < 0) return;
      const changedSettings = !previous || previous.enabled !== hours.enabled || previous.from !== hours.from || previous.to !== hours.to;
      if (!changedSettings && (!hours.enabled || previous?.checkedAt === at)) return;
      const edges: { action: "quiet-started" | "quiet-ended"; start: string; at: string; until: string | null; schedule: QuietHours }[] = [];
      let open = previous?.openSince ?? null;
      let floor: string | null = null;
      const start = (edge: Date, end: Date, schedule: QuietHours) => {
        open = edge.toISOString();
        edges.push({ action: "quiet-started", start: open, at: open, until: end.toISOString(), schedule });
      };
      const end = (edge: Date, schedule: QuietHours) => {
        if (!open) return;
        const ended = edge.toISOString();
        edges.push({ action: "quiet-ended", start: open, at: ended, until: null, schedule });
        floor = ended;
        open = null;
      };
      if (previous) {
        const checked = new Date(previous.checkedAt);
        const old = previous;
        if (old.enabled && old.from !== old.to) {
          for (let offset = -1; ; offset++) {
            const window = quietWindow(old, checked, offset);
            if (+window.start > +now) break;
            if (+window.start >= +window.end) continue;
            if (+window.start > +checked) start(window.start, window.end, old);
            if (+window.end > +checked && +window.end <= +now) end(window.end, old);
          }
        }
        if (changedSettings) end(now, old);
      }
      const currentEnd = quietEnd(hours, now);
      if (currentEnd && !open) {
        const today = quietWindow(hours, now);
        const window = today.start > now ? quietWindow(hours, now, -1) : today;
        start(previous && changedSettings ? now : window.start, currentEnd, hours);
      }
      if (!tick && !changedSettings && !edges.length) return;
      // Preserve the actual observed edit boundary before writing floors or edge events.
      if (previous && changedSettings && edges.length && !previous.pendingEdit) {
        state.projects[projectId] = { ...previous, pendingEdit: { at, hours } };
        await persist();
      }

      const affected = edges.length ? await items.all() : [];
      if (floor) {
        for (const item of affected) {
          if (item.projectId !== projectId || !item.flow || item.flow.takenOver || item.status === "ended" || item.status === "shipped") continue;
          if (item.flow.clockFrom && compareTimestamps(item.flow.clockFrom, floor) >= 0) continue;
          const snapshot = await items.routeSnapshot(item.id);
          if (!snapshot?.item.flow) continue;
          const current = snapshot.item;
          if (current.flow!.clockFrom && compareTimestamps(current.flow!.clockFrom, floor) >= 0) continue;
          await save(current.id, { ...current.flow!, clockFrom: floor }, current.status, at, { expectedRevision: snapshot.revision });
          stamped = true;
        }
      }
      const heldCount = factoryHeldCount(affected, projectId);
      for (const edge of edges) {
        const endTime = edge.until && new Date(edge.until);
        const time = endTime && `${String(endTime.getHours()).padStart(2, "0")}:${String(endTime.getMinutes()).padStart(2, "0")}`;
        await events.appendOnce(JSON.stringify(["quiet-hours", projectId, edge.start, edge.schedule.from, edge.schedule.to, edge.action]), {
          kind: "conductor", action: edge.action, actor: "conductor", projectId,
          text: edge.action === "quiet-started" ? `Quiet hours began: nothing new starts until ${time}` : "Quiet hours ended: held work starts",
          data: edge.until ? { heldCount, until: edge.until } : { heldCount },
        }, edge.at, lease);
      }
      previous = state.projects[projectId] = { ...hours, openSince: open, checkedAt: at };
      await persist();
      if (edges.length) changed?.();
    }

    const pending = previous?.pendingEdit;
    if (pending) await advance(new Date(pending.at), pending.hours, true);
    await advance(now, resolveQuietHours(input), tick);
    return stamped;
  };
  return Object.assign(reconcile, { hasCheckpoint });
}
