import { AsyncLocalStorage } from "node:async_hooks";
import { request, type RequestOptions } from "node:https";
import type { ClientRequest, IncomingMessage } from "node:http";
import { TLSSocket } from "node:tls";

export const TYPESAFE_ORIGIN = "https://api.typesafe.ai";
const MAX_RESPONSE = 1_048_576;
export class JevResponseTooLarge extends Error {}

/** A single-use connection per request: no redirects, retries, pool, or proxy policy from fetch. */
export function createJevHttps(open: (url: URL, options: RequestOptions, receive: (response: IncomingMessage) => void) => ClientRequest = request) {
  const dispatch = new AsyncLocalStorage<{ started(): void; requested: boolean }>();
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const flight = dispatch.getStore();
    const url = input instanceof URL ? input : undefined;
    const signal = init?.signal;
    const list = url?.pathname === "/v1/models" && init?.method === "GET" && init.body === undefined;
    const question = url?.pathname === "/v1/systemone" && init?.method === "POST" && typeof init.body === "string";
    if (!flight || flight.requested || url?.origin !== TYPESAFE_ORIGIN || url.username || url.password || url.search || url.hash
      || !(list || question) || !signal || signal.aborted) throw new Error("Unavailable Jev request");
    const authorization = new Headers(init.headers).get("authorization");
    if (!authorization) throw new Error("Unavailable Jev authorization");
    const body = typeof init.body === "string" ? init.body : undefined;
    return new Promise<Response>((resolve, reject) => {
      let reply: Response | undefined;
      let failure: Error | undefined;
      const outbound = open(url, {
        method: init.method, agent: false, rejectUnauthorized: true,
        headers: {
          Authorization: authorization, "Accept-Encoding": "identity",
          ...(body !== undefined ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) } : {}),
        },
      }, incoming => {
        incoming.on("error", () => { failure ??= new Error("Jev response interrupted"); });
        const status = incoming.statusCode ?? 0;
        const headers = new Headers();
        if (typeof incoming.headers["retry-after"] === "string") headers.set("retry-after", incoming.headers["retry-after"]);
        if (status < 200 || status >= 300 || status === 204 || status === 205) {
          if (status >= 200 && status <= 599) reply = new Response(null, { status, headers });
          incoming.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        incoming.on("data", (chunk: Buffer) => {
          bytes += chunk.length;
          if (bytes > MAX_RESPONSE) {
            failure = new JevResponseTooLarge();
            incoming.destroy();
          } else chunks.push(chunk);
        });
        incoming.once("end", () => {
          if (!failure) reply = new Response(Buffer.concat(chunks, bytes).toString("utf8"), { status, headers });
        });
      });
      flight.requested = true;
      const abort = () => outbound.destroy();
      outbound.once("socket", (socket) => {
        if (!(socket instanceof TLSSocket)) { outbound.destroy(); return; }
        socket.once("secureConnect", () => {
          if (!socket.authorized || signal.aborted || outbound.destroyed) { outbound.destroy(); return; }
          outbound.end(body);
        });
      });
      // finish means the last request bytes were handed off for transmission. We don't queue
      // HTTP bytes before verified TLS, and error/abort alone is not definitive cancellation.
      outbound.once("finish", flight.started);
      outbound.on("error", () => { failure ??= new Error("Jev transport unavailable"); });
      outbound.once("close", () => {
        signal.removeEventListener("abort", abort);
        flight.started(); // Closed: nothing can write later, even without finish.
        if (signal.aborted || failure || !reply) reject(failure ?? new Error("Jev transport closed"));
        else resolve(reply);
      });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  };
  return {
    fetch,
    startTransport<T>(send: () => Promise<T>) {
      let started!: () => void;
      const ready = new Promise<void>(resolve => { started = resolve; });
      const scope = { started, requested: false };
      const result = dispatch.run(scope, async () => {
        try { return await send(); } finally { if (!scope.requested) started(); }
      });
      return { started: ready, result };
    },
  };
}
