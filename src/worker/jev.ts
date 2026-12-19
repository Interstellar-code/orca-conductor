import { buildJevRequest, isJevPoint, type DecisionModel, type JevReason, type JevRequest, type JevResult } from "../shared/jev";

export const none = (reason: JevReason) => ({ kind: "none", reason } as const);
export type Reply = JevResult & { retryAfter?: number; rejected?: boolean };
export type Admission = { model: string; generation: string; connected: boolean; cooldown: number };
export interface RequestPath {
  now(): number;
  username?: string;
  admit(project: string): Promise<Admission | undefined>;
  dispatch(project: string, ticket: Admission, request: JevRequest, signal: AbortSignal): Promise<Reply>;
  finish(project: string, ticket: Admission, result: Reply, cooldown?: number): Promise<boolean>;
  test: DecisionModel["test"];
}

function bounded(request: JevRequest, result: Reply): JevResult {
  if (result.kind === "none") return none(result.reason);
  const { choice, score } = result;
  return request.choices.includes(choice) && Number.isFinite(score) && score >= 0 && score <= 1
    ? { kind: "answer", choice, score } : none("invalid-answer");
}

export function decisionModel(path: RequestPath): DecisionModel {
  return {
    async test(model) {
      try { return await path.test(model); } catch { return none("unreachable"); }
    },
    async ask(question, { signal } = {}) {
      try {
        if (!isJevPoint(question.point)) return none("not-askable");
        const project = question.projectId;
        const ticket = await path.admit(project);
        if (!ticket) return none("not-connected");
        if (!ticket.model.trim() || ticket.model.trim() === "rules") return none("off");
        if (!ticket.connected) return none("not-connected");
        if (ticket.cooldown > path.now()) return none("rate-limited");
        const request = buildJevRequest(question, path.username);
        if (!request) return none("no-input");
        if (signal?.aborted) return none("timeout");
        const controller = new AbortController();
        const abort = () => controller.abort();
        signal?.addEventListener("abort", abort, { once: true });
        const timeout = setTimeout(abort, 20_000);
        let reply: Reply;
        try {
          const cancelled = new Promise<Reply>(resolve => controller.signal.addEventListener("abort", () => resolve(none("timeout")), { once: true }));
          reply = await Promise.race([cancelled, path.dispatch(project, ticket, request, controller.signal)]);
        } catch {
          reply = none("unreachable");
        } finally {
          clearTimeout(timeout);
          signal?.removeEventListener("abort", abort);
        }
        const cooldown = reply.kind === "answer" ? 0 : reply.reason === "timeout" || reply.reason === "unreachable"
          ? path.now() + 30_000 : reply.reason === "rate-limited" ? path.now() + (reply.retryAfter ?? 30_000) : undefined;
        return await path.finish(project, ticket, reply, cooldown) ? bounded(request, reply) : none("not-connected");
      } catch { return none("not-connected"); }
    },
  };
}
