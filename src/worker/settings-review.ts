import { randomUUID } from "node:crypto";
import { z } from "zod";
import { PATCHABLE_PATHS, SETTINGS_TITLES, settingsPathEntry, validateSettingsPatches, type SettingsPathEntry } from "../shared/board-settings";
import { FactorySettingsSchema, type FactorySettings } from "../shared/factory-settings";
import { settingsProposal, type CommandProposal, type PatchProposal, type SettingsProposal, type SettingsReview } from "../shared/settings-review";
import { toJson } from "../shared/json";
import type { OrcaWorker } from "./adapter";
import { fromPanel, panelId } from "./approval-grants";
import { selectedJevModel, type JevModelSelection } from "./factory-settings";

function prepareReview<T>(current: unknown, command: PatchProposal, registry: readonly SettingsPathEntry[], schema: z.ZodType<T>) {
  const validated = validateSettingsPatches(current, command.patches, registry, schema);
  if (!validated.ok) throw new Error("The settings changes are invalid. Check the fields and try again.");
  const valueAt = (value: unknown, path: readonly string[]) => path.reduce<unknown>((object, key) =>
    object && typeof object === "object" ? (object as Record<string, unknown>)[key] : undefined, value);
  const changes = command.patches.map(({ path }) => {
    const entry = settingsPathEntry(path, registry)!;
    return { section: SETTINGS_TITLES[entry.section] ?? entry.section, label: entry.label(path),
      oldValue: entry.valueText(valueAt(current, path), path),
      newValue: entry.valueText(valueAt(validated.settings, path), path) };
  });
  return { changes, settings: validated.settings };
}

export function settingsReviewChanges<T>(current: unknown, command: PatchProposal, registry: readonly SettingsPathEntry[], schema: z.ZodType<T>) {
  return prepareReview(current, command, registry, schema).changes;
}

export async function reviewFactorySettings(current: FactorySettings, command: PatchProposal, withModelSelection: JevModelSelection) {
  const { changes, settings } = prepareReview(current, command, PATCHABLE_PATHS, FactorySettingsSchema);
  const model = selectedJevModel(current, settings);
  if (!model) return changes;
  const enabled = settings.jev?.enabled === true;
  if (!await withModelSelection(model, enabled, async current => current())) {
    throw new ReviewError("jev_model_unavailable", enabled
      ? "Test the selected model successfully before enabling Jev."
      : "Refresh the Jev model list before choosing a model.");
  }
  return changes;
}

type Snapshot<P = SettingsProposal> = Omit<SettingsReview, "token" | "expiresAt"> & { command: P };
type Commit<P> = (snapshot: Snapshot<P>, recheck: () => Promise<void>) => Promise<unknown>;
export class ReviewError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
  failure() { return { ok: false as const, error: { code: this.code, message: this.message } }; }
}
type Pending = { snapshot: Snapshot; board: string; expiresAt: number; tokens: Map<string, string>; signal?: AbortSignal; resolve(value: unknown): void; reject(reason: unknown): void; clear(): void };
const stale = "This settings review expired or changed. Review the settings again.";
const answerSchema = z.strictObject({ token: z.uuid(), projectId: z.string().min(1), approve: z.boolean() });
const cancelSchema = z.strictObject({ projectId: z.string().min(1) });

export function registerSettingsReview(panels: OrcaWorker["panels"], fromBoard: (panel: unknown) => boolean,
  inspect: (command: PatchProposal) => Promise<Snapshot<PatchProposal>>, inScope: (snapshot: Snapshot) => Promise<boolean>,
  execute: Commit<PatchProposal>, commands?: {
    reserved: Set<string>;
    inspect(command: CommandProposal): Promise<Snapshot<CommandProposal>>;
    execute: Commit<CommandProposal>;
  }) {
  let pending: Pending | undefined;
  let active: { board: string; projectId: string; cancel?(reason: string): void } | undefined;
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
      const parsed = settingsProposal.safeParse(input);
      if (!parsed.success) return new ReviewError("invalid", "The settings changes are invalid. Check the fields and try again.").failure();
      const command = parsed.data;
      const board = panelId(context.panel);
      if (typeof board !== "string" || !board) throw new Error("Board identity unavailable.");
      if (active || commands?.reserved.has(command.projectId)) {
        return new ReviewError("already-pending", "Review the pending change in the Conductor sidebar first.").failure();
      }
      const signal = context.signal;
      if (stopped || signal?.aborted) throw new Error(stale);
      const expiresAt = Date.now() + 60_000;
      commands?.reserved.add(command.projectId);
      try {
        return await new Promise<unknown>((resolve, reject) => {
          const abort = () => active?.cancel?.("The settings review expired or was cancelled. Nothing was saved.");
          const timer = setTimeout(abort, 60_000);
          timer.unref?.();
          let closed = false;
          const clear = () => {
            closed = true;
            clearTimeout(timer);
            signal?.removeEventListener("abort", abort);
            if (pending) { pending = undefined; notify(); }
          };
          const reservation = { board, projectId: command.projectId, cancel(reason: string) {
            if (pending) cancel(pending, reason);
            else { clear(); reject(new Error(reason)); }
          } };
          active = reservation;
          signal?.addEventListener("abort", abort, { once: true });
          const prepare = async () => {
            if ("patches" in command) return inspect(command);
            if (!commands) throw new ReviewError("invalid", "Command review is unavailable.");
            return commands.inspect(command);
          };
          void prepare().then(snapshot => {
            if (closed) return;
            pending = { snapshot, board, expiresAt, tokens: new Map(), signal, resolve, reject, clear };
            notify();
          }, error => {
            if (closed) return;
            clear();
            reject(error);
          });
        });
      } catch (error) {
        if (error instanceof ReviewError) return error.failure();
        throw error;
      } finally {
        commands?.reserved.delete(command.projectId);
        active = undefined;
      }
    }
    const id = dashboard(context);
    z.strictObject({}).parse(input);
    const entry = pending;
    if (!entry || entry.expiresAt <= Date.now() || !await inScope(entry.snapshot) || pending !== entry || entry.expiresAt <= Date.now()) return false;
    const token = entry.tokens.get(id) ?? randomUUID();
    entry.tokens.set(id, token);
    const { projectId, projectName, root, file, changes } = entry.snapshot;
    panels.post("settings-review", toJson({ projectId, projectName, root, file, changes, token, expiresAt: entry.expiresAt }), { panel: id });
    return true;
  });
  const cancelHandler = panels.handle("api.cancelSettingsReview", (input, context) => {
    if (!fromBoard(context?.panel)) throw new Error("Only the requesting Board can cancel this review.");
    const { projectId } = cancelSchema.parse(input);
    if (!active?.cancel || active.board !== panelId(context.panel) || active.projectId !== projectId) throw new Error(stale);
    active.cancel("Review cancelled. Nothing was saved.");
    return null;
  });
  const answer = panels.handle("api.answerSettingsReview", async (input, context) => {
    const id = dashboard(context);
    const { token, projectId, approve } = answerSchema.parse(input);
    const entry = pending;
    if (!entry || entry.expiresAt <= Date.now() || entry.tokens.get(id) !== token || entry.snapshot.command.projectId !== projectId) throw new Error(stale);
    entry.clear();
    if (active) delete active.cancel;
    if (!approve) { entry.reject(new Error("You declined in the sidebar. Nothing was saved.")); return null; }
    const recheck = async () => {
      if (stopped || entry.signal?.aborted || context.signal?.aborted || entry.expiresAt <= Date.now()) throw new Error(stale);
      if (!await inScope(entry.snapshot)) throw new Error(stale);
      if (stopped || entry.signal?.aborted || context.signal?.aborted || entry.expiresAt <= Date.now()) throw new Error(stale);
    };
    try {
      await recheck();
      const { command } = entry.snapshot;
      const result = "patches" in command
        ? await execute({ ...entry.snapshot, command }, recheck)
        : await commands!.execute({ ...entry.snapshot, command }, recheck);
      entry.resolve(result);
      return result;
    } catch (error) {
      entry.reject(error);
      if (error instanceof ReviewError) return error.failure();
      throw error;
    }
  });
  return { stop() { stopped = true; active?.cancel?.(stale); read.dispose(); cancelHandler.dispose(); answer.dispose(); } };
}
