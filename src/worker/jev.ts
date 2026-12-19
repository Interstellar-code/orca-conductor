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

const apiBase = "https://api.typesafe.ai";
const aliases: Readonly<Record<string, string>> = { "jev-latest": "jev-1.14.0", "jev-preview": "jev-1.16.0" };
const fixedQuestion: JevRequest = {
  text: "What color is the sky in this statement?",
  choices: ["blue", "green"],
  fields: { statement: "The sky is blue on a clear day." },
};
type CatalogReply = { kind: "models"; names: string[] } | (Extract<JevResult, { kind: "none" }> & Pick<Reply, "retryAfter" | "rejected">);

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function encodeRequest(model: string, request: JevRequest): string {
  return JSON.stringify({
    model, state: request.fields,
    questions: { choice: { type: "choice", instructions: request.text, criteria: Object.fromEntries(request.choices.map(c => [c, c])) } },
  });
}

function decodeResponse(body: unknown, model: string, request: JevRequest): Reply {
  const response = record(body);
  if (!response || (response.model !== model && (!Object.hasOwn(aliases, model) || response.model !== aliases[model]))) return none("invalid-answer");
  const answer = record(record(response.answers)?.choice);
  const choice = answer?.choice;
  if (answer?.type !== "choice" || typeof choice !== "string" || !request.choices.includes(choice)) return none("invalid-answer");
  const probabilities = record(answer.probabilities);
  const score = probabilities && Object.hasOwn(probabilities, choice) ? probabilities[choice] : undefined;
  return typeof score === "number" && Number.isFinite(score) && score >= 0 && score <= 1
    ? { kind: "answer", choice, score } : none("invalid-answer");
}

export function createTypeSafe(fetch: typeof globalThis.fetch, now: () => number, baseUrl = apiBase) {
  async function send<T>(key: string, signal: AbortSignal, path: string, decode: (body: unknown) => T, body?: string) {
    if (signal.aborted) return none("timeout");
    let response: Response;
    try {
      response = await fetch(new URL(path, baseUrl), {
        method: body === undefined ? "GET" : "POST", redirect: "error", signal,
        headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body,
      });
    } catch { return none(signal.aborted ? "timeout" : "unreachable"); }
    if (!response.ok) {
      try { await response.body?.cancel(); } catch { /* The body transport already failed. */ }
      if (response.status === 401 || response.status === 403) return { ...none("refused"), rejected: true };
      if (response.status === 429) {
        const hint = response.headers.get("retry-after");
        const ms = hint && /^\d+$/.test(hint) ? Number(hint) * 1000 : hint ? Date.parse(hint) - now() : NaN;
        return { ...none("rate-limited"), ...(Number.isFinite(ms) && ms > 0 ? { retryAfter: ms } : {}) };
      }
      return none(response.status >= 500 ? "unreachable" : "invalid-answer");
    }
    try { return decode(await response.json()); } catch { return none(signal.aborted ? "timeout" : "invalid-answer"); }
  }
  return {
    ask(key: string, model: string, request: JevRequest, signal: AbortSignal): Promise<Reply> {
      // If the actual credential was pasted in an allowlisted field, never put it in the body.
      if (JSON.stringify(request).includes(key)) return Promise.resolve(none("no-input"));
      return send(key, signal, "/v1/systemone", body => decodeResponse(body, model, request), encodeRequest(model, request));
    },
    test(key: string, model: string, signal: AbortSignal): Promise<Reply> {
      return send(key, signal, "/v1/systemone", body => decodeResponse(body, model, fixedQuestion), encodeRequest(model, fixedQuestion));
    },
    list(key: string, signal: AbortSignal): Promise<CatalogReply> {
      return send(key, signal, "/v1/models", body => {
        const rows = record(body)?.models;
        if (!Array.isArray(rows)) return none("invalid-answer");
        const names = new Set<string>();
        for (const row of rows) {
          const name = record(row)?.name;
          if (typeof name !== "string" || !/^[a-z0-9][a-z0-9._-]{0,79}$/i.test(name) || name.includes(key)
            || name === "typesafe" || name === "rules" || names.has(name)) return none("invalid-answer");
          names.add(name);
        }
        return { kind: "models", names: [...names] } as const;
      });
    },
  };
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
