import { randomUUID } from "node:crypto";
import { z } from "zod";
import { toJson } from "../shared/json";
import { workstreamProposal, type WorkstreamProposal, type WorkstreamReview } from "../shared/workstream-review";
import type { OrcaWorker } from "./adapter";
import { fromPanel } from "./approval-grants";

const answerSchema = z.strictObject({ token: z.uuid(), projectId: z.string().min(1), approve: z.boolean() });
const readSchema = z.strictObject({});
const stale = "This workstream review expired or changed. Review the action again.";
const busy = "Review the pending workstream change in the Conductor sidebar first.";
const lifetime = 60_000;
type Snapshot = Omit<WorkstreamReview, "token" | "expiresAt">;
type Pending = {
  snapshot: Snapshot;
  expiresAt: number;
  tokens: Map<string, string>;
  signal?: AbortSignal;
  resolve(value: unknown): void;
  reject(error: unknown): void;
  clear(): void;
};

function dashboard(context: unknown): string {
  const panel = (context as { panel?: { id?: unknown } } | undefined)?.panel;
  if (!fromPanel(context) || typeof panel?.id !== "string" || !panel.id) throw new Error("Open the Conductor sidebar to review workstream changes.");
  return panel.id;
}

export function registerWorkstreamReview(panels: OrcaWorker["panels"], fromBoard: (panel: unknown) => boolean,
  inspect: (command: WorkstreamProposal, panel: unknown) => Promise<Snapshot>, inScope: (snapshot: Snapshot) => Promise<boolean>,
  execute: (snapshot: Snapshot, review: { root: string; recheck(): Promise<void>; admit(): void }) => Promise<unknown>) {
  let pending: Pending | undefined;
  let active = false;
  let stopped = false;
  const notify = () => {
    try { panels.post("workstream-review-changed", null); } catch { /* The dashboard also reads on mount. */ }
  };
  const cancel = (entry: Pending) => {
    if (pending !== entry) return;
    entry.clear();
    entry.reject(new Error(stale));
  };
  const read = panels.handle("api.workstreamReview", async (input, context) => {
    if (fromBoard(context?.panel)) {
      const command = workstreamProposal.parse(input);
      if (active) throw new Error(busy);
      active = true;
      try {
        const snapshot = toJson(await inspect(command, context.panel));
        const signal = context.signal;
        if (stopped || signal?.aborted) throw new Error(stale);
        return await new Promise<unknown>((resolve, reject) => {
          const abort = () => cancel(entry);
          const timer = setTimeout(abort, lifetime);
          timer.unref?.();
          const entry: Pending = {
            snapshot, expiresAt: Date.now() + lifetime, tokens: new Map(), signal, resolve, reject,
            clear() {
              pending = undefined;
              clearTimeout(timer);
              signal?.removeEventListener("abort", abort);
              notify();
            },
          };
          pending = entry;
          signal?.addEventListener("abort", abort, { once: true });
          notify();
        });
      } finally { active = false; }
    }
    const id = dashboard(context);
    readSchema.parse(input);
    const entry = pending;
    if (!entry || entry.expiresAt <= Date.now() || !await inScope(entry.snapshot) || pending !== entry || entry.expiresAt <= Date.now()) return false;
    const token = entry.tokens.get(id) ?? randomUUID();
    entry.tokens.set(id, token);
    panels.post("workstream-review", toJson({ ...entry.snapshot, token, expiresAt: entry.expiresAt }), { panel: id });
    return true;
  });
  const answer = panels.handle("api.answerWorkstream", async (input, context) => {
    const id = dashboard(context);
    const { token, projectId, approve } = answerSchema.parse(input);
    const entry = pending;
    if (!entry || entry.expiresAt <= Date.now() || entry.tokens.get(id) !== token || entry.snapshot.command.projectId !== projectId) throw new Error(stale);
    // Consume every dashboard token before awaiting scope or touching state.
    entry.clear();
    if (!approve) {
      entry.reject(new Error("Workstream change declined in the sidebar."));
      return null;
    }
    const admit = () => {
      if (stopped || entry.signal?.aborted || context.signal?.aborted || entry.expiresAt <= Date.now()) throw new Error(stale);
    };
    const recheck = async () => {
      admit();
      if (!await inScope(entry.snapshot)) throw new Error(stale);
      admit();
    };
    try {
      await recheck();
      const applied = await execute(entry.snapshot, { root: entry.snapshot.root, recheck, admit });
      entry.resolve(applied);
      return applied;
    } catch (error) {
      entry.reject(error);
      throw error;
    }
  });
  return {
    stop() {
      stopped = true;
      if (pending) cancel(pending);
      read.dispose();
      answer.dispose();
    },
  };
}
