import { randomUUID } from "node:crypto";
import { z } from "zod";
import { SETTINGS_TITLES, settingsPathEntry, validateSettingsPatches, type SettingsPathEntry } from "../shared/board-settings";
import { settingsProposal, type SettingsProposal, type SettingsReview } from "../shared/settings-review";
import { toJson } from "../shared/json";
import type { OrcaWorker } from "./adapter";
import { fromPanel } from "./approval-grants";

export function settingsReviewChanges<T>(current: unknown, command: SettingsProposal, registry: readonly SettingsPathEntry[], schema: z.ZodType<T>) {
  const validated = validateSettingsPatches(current, command.patches, registry, schema);
  if (!validated.ok) throw new Error("The settings changes are invalid. Check the fields and try again.");
  const valueAt = (value: unknown, path: readonly string[]) => path.reduce<unknown>((object, key) =>
    object && typeof object === "object" ? (object as Record<string, unknown>)[key] : undefined, value);
  return command.patches.map(({ path }) => {
    const entry = settingsPathEntry(path, registry)!;
    return { section: SETTINGS_TITLES[entry.section] ?? entry.section, label: entry.label(path),
      oldValue: entry.valueText(valueAt(current, path), path),
      newValue: entry.valueText(valueAt(validated.settings, path), path) };
  });
}

type Snapshot = Omit<SettingsReview, "token" | "expiresAt"> & { command: SettingsProposal };
type Pending = { snapshot: Snapshot; board: string; expiresAt: number; tokens: Map<string, string>; signal?: AbortSignal; resolve(value: unknown): void; reject(reason: unknown): void; clear(): void };
const stale = "This settings review expired or changed. Review the settings again.";
const answerSchema = z.strictObject({ token: z.uuid(), projectId: z.string().min(1), approve: z.boolean() });
const cancelSchema = z.strictObject({ projectId: z.string().min(1) });

export function registerSettingsReview(panels: OrcaWorker["panels"], fromBoard: (panel: unknown) => boolean,
  inspect: (command: SettingsProposal) => Promise<Snapshot>, inScope: (snapshot: Snapshot) => Promise<boolean>,
  execute: (snapshot: Snapshot, recheck: () => Promise<void>) => Promise<unknown>) {
  let pending: Pending | undefined;
  let active = false;
  let stopped = false;
  const notify = () => { try { panels.post("settings-review-changed", null); } catch { /* Read on mount. */ } };
  const cancel = (entry: Pending, reason: string) => {
    if (pending !== entry) return;
    entry.clear();
    entry.reject(new Error(reason));
  };
  const dashboard = (context: unknown) => {
    const panel = (context as { panel?: { id?: unknown } } | undefined)?.panel;
    if (!fromPanel(context) || typeof panel?.id !== "string" || !panel.id) throw new Error("Open the Conductor sidebar to review settings changes.");
    return panel.id;
  };
  const read = panels.handle("api.settingsReview", async (input, context): Promise<unknown> => {
    if (fromBoard(context?.panel)) {
      const command = settingsProposal.parse(input);
      const board = (context.panel as { id?: unknown }).id;
      if (typeof board !== "string" || !board) throw new Error("Board identity unavailable.");
      if (active) throw new Error("Review the pending settings change in the Conductor sidebar first.");
      active = true;
      try {
        const snapshot = await inspect(command);
        const signal = context.signal;
        if (stopped || signal?.aborted) throw new Error(stale);
        const { promise, resolve, reject } = (() => {
          let resolve!: (value: unknown) => void;
          let reject!: (reason: unknown) => void;
          const promise = new Promise<unknown>((yes, no) => { resolve = yes; reject = no; });
          return { promise, resolve, reject };
        })();
        const abort = () => cancel(entry, "The settings review expired or was cancelled. Nothing was saved.");
        const timer = setTimeout(abort, 60_000);
        timer.unref?.();
        const entry: Pending = { snapshot, board, expiresAt: Date.now() + 60_000, tokens: new Map(), signal, resolve, reject,
          clear() { pending = undefined; clearTimeout(timer); signal?.removeEventListener("abort", abort); notify(); } };
        pending = entry;
        signal?.addEventListener("abort", abort, { once: true });
        notify();
        return await promise;
      } finally { active = false; }
    }
    const id = dashboard(context);
    z.strictObject({}).parse(input);
    const entry = pending;
    if (!entry || entry.expiresAt <= Date.now() || !await inScope(entry.snapshot) || pending !== entry || entry.expiresAt <= Date.now()) return false;
    const token = entry.tokens.get(id) ?? randomUUID();
    entry.tokens.set(id, token);
    const { command: _command, ...view } = entry.snapshot;
    panels.post("settings-review", toJson({ ...view, token, expiresAt: entry.expiresAt }), { panel: id });
    return true;
  });
  const cancelHandler = panels.handle("api.cancelSettingsReview", (input, context) => {
    if (!fromBoard(context?.panel)) throw new Error("Only the requesting Board can cancel this review.");
    const { projectId } = cancelSchema.parse(input);
    const entry = pending;
    if (!entry || entry.board !== (context.panel as { id?: unknown }).id || entry.snapshot.command.projectId !== projectId) throw new Error(stale);
    cancel(entry, "Review cancelled. Nothing was saved.");
    return null;
  });
  const answer = panels.handle("api.answerSettingsReview", async (input, context) => {
    const id = dashboard(context);
    const { token, projectId, approve } = answerSchema.parse(input);
    const entry = pending;
    if (!entry || entry.expiresAt <= Date.now() || entry.tokens.get(id) !== token || entry.snapshot.command.projectId !== projectId) throw new Error(stale);
    entry.clear();
    if (!approve) { entry.reject(new Error("You declined in the sidebar. Nothing was saved.")); return null; }
    const recheck = async () => {
      if (stopped || entry.signal?.aborted || context.signal?.aborted || entry.expiresAt <= Date.now()) throw new Error(stale);
      if (!await inScope(entry.snapshot)) throw new Error(stale);
      if (stopped || entry.signal?.aborted || context.signal?.aborted || entry.expiresAt <= Date.now()) throw new Error(stale);
    };
    try { await recheck(); const result = await execute(entry.snapshot, recheck); entry.resolve(result); return result; }
    catch (error) { entry.reject(error); throw error; }
  });
  return { stop() { stopped = true; if (pending) cancel(pending, stale); read.dispose(); cancelHandler.dispose(); answer.dispose(); } };
}
