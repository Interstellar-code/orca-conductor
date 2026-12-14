import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { InboxMutation, InboxReview } from "../shared/board-inbox";
import { toJson } from "../shared/json";
import type { OrcaWorker } from "./adapter";
import { fromPanel } from "./approval-grants";

const decision = z.strictObject({ token: z.uuid(), projectId: z.string().min(1), approve: z.boolean() });
const stale = "This Inbox review expired or changed. Review the action again.";
const lifetime = 60_000;

export type InboxReviewSnapshot = Omit<InboxReview, "token" | "expiresAt">;
type Snapshot = InboxReviewSnapshot;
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
  if (!fromPanel(context) || typeof panel?.id !== "string" || !panel.id) throw new Error("Open the Conductor sidebar to review Inbox actions.");
  return panel.id;
}

/** The Board waits for the result. Only the addressed dashboard receives a capability.
 * One pending operation across frames prevents a second request replacing an active review. */
export function registerInboxReview(panels: OrcaWorker["panels"],
  inspect: (command: InboxMutation) => Promise<Snapshot>, execute: (command: InboxMutation, snapshot: Snapshot) => Promise<unknown>) {
  let pending: Pending | undefined;
  let active = false;
  let stopped = false;
  const notify = () => {
    try { panels.post("inbox-review-changed", null); } catch { /* The dashboard fetches on mount too. */ }
  };
  const cancel = (entry: Pending, message: string) => {
    if (pending !== entry) return;
    entry.clear();
    entry.reject(new Error(message));
  };
  const read = panels.handle("api.inboxReview", async (input, context) => {
    const id = dashboard(context);
    z.strictObject({}).parse(input);
    const entry = pending;
    if (!entry || entry.expiresAt <= Date.now()) return false;
    // A request alone (including a dev CLI request) cannot read the token.
    const token = entry.tokens.get(id) ?? randomUUID();
    entry.tokens.set(id, token);
    panels.post("inbox-review", toJson({ ...entry.snapshot, token, expiresAt: entry.expiresAt }), { panel: id });
    return true;
  });
  const answer = panels.handle("api.answerInbox", async (input, context) => {
    const id = dashboard(context);
    const { token, projectId, approve } = decision.parse(input);
    const entry = pending;
    if (!entry || entry.tokens.get(id) !== token || entry.snapshot.command.projectId !== projectId) throw new Error(stale);
    // Consume every dashboard token before any asynchronous validation or side effect.
    entry.clear();
    if (!approve) {
      entry.reject(new Error("Inbox action declined in the sidebar."));
      return null;
    }
    try {
      const current = () => !stopped && !entry.signal?.aborted && Date.now() < entry.expiresAt;
      if (!current() || JSON.stringify(await inspect(entry.snapshot.command)) !== JSON.stringify(entry.snapshot) || !current()) throw new Error(stale);
      entry.resolve(await execute(entry.snapshot.command, entry.snapshot));
      return null;
    } catch (error) {
      entry.reject(error);
      throw error;
    }
  });
  return {
    async propose(command: InboxMutation, signal?: AbortSignal) {
      if (active) throw new Error("Review the pending Inbox action in the Conductor sidebar first.");
      active = true;
      try {
        const snapshot = toJson(await inspect(command));
        if (stopped || signal?.aborted) throw new Error(stale);
        return await new Promise<unknown>((resolve, reject) => {
          const abort = () => cancel(entry, stale);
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
    },
    stop() {
      stopped = true;
      if (pending) cancel(pending, stale);
      read.dispose();
      answer.dispose();
    },
  };
}
