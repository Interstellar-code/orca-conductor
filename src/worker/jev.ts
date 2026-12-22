import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { FactorySettings } from "../shared/factory-settings";
import { buildJevRequest, isJevPoint, type DecisionModel, type JevReason, type JevRequest, type JevResult } from "../shared/jev";
import { createJevLeases } from "./jev-lease";
import { JevResponseTooLarge, TYPESAFE_ORIGIN } from "./jev-https";
import { validJevKey, type KeyStore } from "./keychain";

export const none = (reason: JevReason) => ({ kind: "none", reason } as const);
export type Reply = JevResult & { retryAfter?: number; rejected?: boolean };
export type Admission = { model: string; generation: string; connected: boolean; cooldown: number };
export interface RequestPath {
  now(): number;
  timer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  username?: string;
  admit(project: string): Promise<Admission | undefined>;
  dispatch(project: string, ticket: Admission, request: JevRequest, signal: AbortSignal, containsCredential: (key: string) => boolean): Promise<Reply>;
  finish(project: string, ticket: Admission, result: Reply, cooldown?: number): Promise<boolean>;
  test: DecisionModel["test"];
}

function bounded(request: JevRequest, result: Reply): JevResult {
  if (result.kind === "none") return none(result.reason);
  const { choice, score } = result;
  return request.choices.includes(choice) && Number.isFinite(score) && score >= 0 && score <= 1
    ? { kind: "answer", choice, score } : none("invalid-answer");
}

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

export function createTypeSafe(fetch: typeof globalThis.fetch, now: () => number, baseUrl = TYPESAFE_ORIGIN) {
  async function send<T>(key: string, signal: AbortSignal, path: string, decode: (body: unknown) => T, body?: string) {
    if (signal.aborted) return none("timeout");
    let response: Response;
    try {
      response = await fetch(new URL(path, baseUrl), {
        method: body === undefined ? "GET" : "POST", redirect: "error", signal,
        headers: { Authorization: `Bearer ${key}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        body,
      });
    } catch (error) { return none(signal.aborted ? "timeout" : error instanceof JevResponseTooLarge ? "invalid-answer" : "unreachable"); }
    if (!response.ok) {
      try { await response.body?.cancel(); } catch { /* The body transport already failed. */ }
      if (response.status === 401 || response.status === 403) return { ...none("refused"), rejected: true };
      if (response.status === 429) {
        const hint = response.headers.get("retry-after");
        const ms = hint && /^\d+$/.test(hint) ? Number(hint) * 1000 : hint ? Date.parse(hint) - now() : NaN;
        return { ...none("rate-limited"), retryAfter: Number.isFinite(ms) && ms > 0 ? ms : 30_000 };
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
        // Capture the exact values before sizing, including changes made by the privacy scrubber.
        // Keep them local; the provider sees only the bounded request.
        const uncapped: string[] = [];
        const request = buildJevRequest(question, path.username, value => uncapped.push(value));
        const ticket = await path.admit(project);
        if (!ticket) return none("not-connected");
        if (!ticket.model.trim() || ticket.model.trim() === "rules") return none("off");
        if (!ticket.connected) return none("not-connected");
        if (ticket.cooldown > path.now()) return none("rate-limited");
        if (!request) return none("no-input");
        if (signal?.aborted) return none("timeout");
        const controller = new AbortController();
        let callerCancelled = false;
        const abort = () => {
          if (controller.signal.aborted) return;
          callerCancelled = true;
          controller.abort();
        };
        signal?.addEventListener("abort", abort, { once: true });
        const timeout = (path.timer ?? setTimeout)(() => controller.abort(), 20_000);
        let reply: Reply;
        try {
          const cancelled = new Promise<Reply>(resolve => controller.signal.addEventListener("abort", () => resolve(none("timeout")), { once: true }));
          reply = await Promise.race([cancelled, path.dispatch(project, ticket, request, controller.signal, key => uncapped.some(value => value.includes(key)))]);
        } catch {
          reply = none("unreachable");
        } finally {
          (path.clearTimer ?? clearTimeout)(timeout);
          signal?.removeEventListener("abort", abort);
        }
        if (reply.kind === "answer") reply = bounded(request, reply);
        const cooldown = callerCancelled ? undefined
          : reply.kind === "answer" ? 0
          : reply.reason === "timeout" || reply.reason === "unreachable" ? path.now() + 30_000
          : reply.reason === "rate-limited" && reply.retryAfter !== undefined ? path.now() + reply.retryAfter : undefined;
        return await path.finish(project, ticket, reply, cooldown) ? (reply.kind === "none" ? none(reply.reason) : reply) : none("not-connected");
      } catch { return none("not-connected"); }
    },
  };
}

const DAY = 86_400_000;
const MIN_REFRESH_WAIT = 900_000;
const SCHEDULER_CONTENTION_WAIT = 30_000;
const leaseSchema = z.strictObject({ token: z.uuid(), dev: z.string().regex(/^\d+$/), ino: z.string().regex(/^\d+$/) });
const publishedModel = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/i);
const testReply = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("answer"), choice: z.enum(["blue", "green"]), score: z.number().min(0).max(1) }),
  z.strictObject({ kind: z.literal("none"), reason: z.enum([
    "not-askable", "off", "not-connected", "no-key", "no-input", "keychain", "timeout", "unreachable", "refused", "rate-limited", "invalid-answer",
  ]) }),
]);
const testSchema = z.strictObject({ at: z.number(), result: testReply });
const operationScope = { projectId: z.string().min(1), operationId: z.uuid() };
export const JEV_OWNER_SCHEMAS = {
  jevSetKey: z.strictObject({ ...operationScope, key: z.string().max(1024) }),
  jevRefreshModels: z.strictObject(operationScope),
  jevTest: z.strictObject({ ...operationScope, model: publishedModel }),
  jevDisconnect: z.strictObject(operationScope),
  jevRecover: z.strictObject({ ...operationScope, generation: z.uuid() }),
};
export type JevOwnerName = keyof typeof JEV_OWNER_SCHEMAS;
type OperationScope = z.infer<typeof JEV_OWNER_SCHEMAS.jevRefreshModels>;
export type JevOwnerInput<N extends JevOwnerName> = z.infer<(typeof JEV_OWNER_SCHEMAS)[N]>;
const ownerAction = z.strictObject({
  action: z.enum(["set", "refresh", "test", "disconnect", "recover"]),
  projectId: operationScope.projectId, model: publishedModel.optional(), generation: z.uuid().optional(),
});
type ReceiptAction = z.infer<typeof ownerAction>;
const ownerOutcome = z.union([
  testReply,
  z.strictObject({ kind: z.literal("models"), names: z.array(publishedModel) }),
  z.strictObject({ kind: z.enum(["saved", "disconnected", "bad-key", "denied", "unavailable", "abandoned"]) }),
  z.strictObject({ kind: z.literal("recovered"), generation: z.uuid() }),
]);
const outcomeSchema = z.strictObject({ result: ownerOutcome, eventFailed: z.literal(true).optional() });
type Outcome = z.infer<typeof outcomeSchema>;
const receiptRecord = z.strictObject({ input: ownerAction, lease: leaseSchema, outcome: outcomeSchema.optional() });
const receiptsSchema = z.record(z.uuid(), receiptRecord);
type Receipts = z.infer<typeof receiptsSchema>;
type OwnerError = "busy" | "state-unreadable" | "stopping" | "id-used" | "uncertain" | "stale" | "active" | "nothing-to-recover";
export type JevOwnerReply = Outcome | { result: { kind: OwnerError } };
type OwnerReply = JevOwnerReply;
export type JevEvent = {
  kind: "you"; action: "jev-connected" | "jev-disconnected"; actor: "user";
  projectId: string; operationId: string; data: { model: string }; at: number;
};
const stateSchema = z.strictObject({
  generation: z.uuid(),
  key: z.enum(["absent", "ready", "uncertain"]),
  rejected: z.boolean(),
  cooldown: z.number(),
  retryAt: z.number(),
  catalog: z.strictObject({ at: z.number(), names: z.array(publishedModel) }).optional(),
  tests: z.record(publishedModel, testSchema),
  outcomes: z.record(z.uuid(), outcomeSchema),
  flight: z.strictObject({ lease: leaseSchema, generation: z.uuid(), project: z.string(), kind: z.enum(["test", "refresh", "auto"]), model: z.string(), operationId: z.uuid().optional() }).optional(),
});
type State = z.infer<typeof stateSchema>;
type Flight = NonNullable<State["flight"]>;
function coherent(state: State, rows: Receipts): boolean {
  // Receipts are reserved before state commits. Reservations can lead state, not the reverse.
  for (const id of Object.keys(state.outcomes)) if (!Object.hasOwn(rows, id)) return false;
  const flight = state.flight;
  if (!flight || flight.kind === "auto") return !flight?.operationId;
  const row = flight.operationId && rows[flight.operationId];
  return !!row && !row.outcome && row.input.action === flight.kind && row.input.projectId === flight.project
    && row.input.model === (flight.kind === "test" ? flight.model : undefined)
    && row.lease.token === flight.lease.token && row.lease.dev === flight.lease.dev && row.lease.ino === flight.lease.ino;
}
type LockIssue = "busy" | "state-unreadable";
type Completed = { outcome: Outcome; event?: JevEvent };
type OperationLease = z.infer<typeof leaseSchema> & { release(): void };
export interface JevDeps {
  root: string;
  keychain: KeyStore;
  fetch: typeof globalThis.fetch;
  settings(project: string): FactorySettings | undefined | Promise<FactorySettings | undefined>;
  projects(): readonly string[] | Promise<readonly string[]>;
  event?(event: JevEvent): Promise<unknown>;
  now?: () => number;
  timer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
  wait?(ms: number): Promise<void>;
  username?: string;
  baseUrl?: string;
  leases?: ReturnType<typeof createJevLeases>;
  /** A deferred transport must resolve start only after send or definitive cancellation. */
  startTransport?<T>(send: () => Promise<T>): { started: Promise<void>; result: Promise<T> };
  beforeDispatch?(kind: "ask" | Flight["kind"]): Promise<void>;
  write?: typeof atomicWrite;
}
const queues = new Map<string, Promise<unknown>>();

function syncDir(dir: string): void {
  const fd = openSync(dir, constants.O_RDONLY | constants.O_DIRECTORY);
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function atomicWrite(root: string, file: string, value: unknown): void {
  const tmp = `${file}.${randomUUID()}.tmp`;
  let renamed = false;
  try {
    const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { writeFileSync(fd, JSON.stringify(value)); fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, file);
    renamed = true;
    syncDir(root);
  } finally { if (!renamed && lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp); }
}

function readPrivate(file: string): unknown {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const s = fstatSync(fd);
    if (!s.isFile() || s.nlink !== 1 || s.uid !== process.getuid?.() || (s.mode & 0o777) !== 0o600) throw new Error("unsafe Jev state");
    return JSON.parse(readFileSync(fd, "utf8"));
  } finally { closeSync(fd); }
}

const emptyState = (): State => ({ generation: randomUUID(), key: "absent", rejected: false, cooldown: 0, retryAt: 0, tests: {}, outcomes: {} });
type Timed<T> = { result: Promise<T>; started: Promise<void> };

export function createJev(deps: JevDeps) {
  const { root, keychain, settings } = deps;
  const now = deps.now ?? Date.now;
  const timer = deps.timer ?? setTimeout;
  const clearTimer = deps.clearTimer ?? clearTimeout;
  const wait = deps.wait ?? (ms => new Promise(resolve => timer(resolve, ms)));
  const leases = deps.leases ?? createJevLeases(root);
  const write = deps.write ?? atomicWrite;
  const stateFile = join(root, "jev-state.json");
  const receiptFile = join(root, "jev-operation-receipts.json");
  const provider = createTypeSafe(deps.fetch, now, deps.baseUrl);
  const controllers = new Set<AbortController>();
  const pending = new Set<Promise<unknown>>();
  let shutdown: Promise<void> | undefined;
  let cache: { generation: string; key: string } | undefined;
  let stopped = false;
  let scheduled = false;
  let tick: ReturnType<typeof setTimeout> | undefined;
  let refreshing = false;
  let settingsDirty = false;

  async function locked<T>(fn: (state: State, fd: number, receipts: Receipts) => T | Promise<T>, attempts = 5): Promise<{ value: T } | { issue: LockIssue }> {
    const previous = queues.get(root);
    const operation = (async (): Promise<{ value: T } | { issue: LockIssue }> => {
      if (previous) await previous;
      for (let attempt = 0; attempt < attempts; attempt++) {
        const held = leases.global();
        if (held.kind === "busy") {
          if (attempt === attempts - 1) {
            cache = undefined;
            return { issue: "busy" };
          }
          await wait(20);
          continue;
        }
        if (held.kind !== "held") break;
        try {
          syncDir(root);
          const foundState = lstatSync(stateFile, { throwIfNoEntry: false });
          const foundReceipts = lstatSync(receiptFile, { throwIfNoEntry: false });
          if (!foundState && !foundReceipts) {
            write(root, receiptFile, {});
            write(root, stateFile, emptyState());
          }
          const receipts = receiptsSchema.parse(readPrivate(receiptFile));
          const state = stateSchema.parse(readPrivate(stateFile));
          if (!coherent(state, receipts)) break;
          if (cache?.generation !== state.generation || state.key !== "ready" || state.rejected) cache = undefined;
          return { value: await fn(state, held.lock.fd, receipts) };
        } catch { break; }
        finally { held.lock.release(); }
      }
      cache = undefined;
      // A failure opening or reading state is indistinguishable from invalid durable authority.
      return { issue: "state-unreadable" };
    })();
    queues.set(root, operation);
    try { return await operation; }
    finally { if (queues.get(root) === operation) queues.delete(root); }
  }
  async function settle<T>(fn: (state: State, fd: number, receipts: Receipts) => T | Promise<T>): Promise<T> {
    for (let delay = 100; ; delay = Math.min(delay * 2, 5000)) {
      const result = await locked(fn, 1);
      if ("value" in result) return result.value;
      await wait(delay);
    }
  }

  function track<T>(operation: Promise<T>): Promise<T> {
    pending.add(operation);
    return operation.finally(() => { pending.delete(operation); });
  }

  function saveState(state: State) {
    write(root, stateFile, state);
  }
  const selected = async (project: string) => (await settings(project))?.jev?.model?.trim() ?? "";
  const fresh = (state: State) => !!state.catalog && now() >= state.catalog.at && now() - state.catalog.at < DAY;
  const tested = (state: State, model: string) => Object.hasOwn(state.tests, model) && state.tests[model].result.kind === "answer";
  const member = (state: State, model: string) => fresh(state) && state.catalog!.names.includes(model);
  const connected = (state: State, model: string) => state.key === "ready" && !state.rejected && member(state, model) && tested(state, model);
  async function autoEligible(state: State, project: string, model: string) {
    if (!model || model === "rules" || state.key !== "ready" || state.rejected || !tested(state, model)) return false;
    const config = (await settings(project))?.jev;
    return config?.enabled === true && config.model?.trim() === model;
  }

  async function credential(state: State) {
    if (cache?.generation === state.generation) return { kind: "key", value: cache.key } as const;
    try {
      const result = await keychain.get();
      if (!result.ok) return none(result.reason === "not-found" ? "no-key" : "keychain");
      cache = { generation: state.generation, key: result.value };
      return { kind: "key", value: result.value } as const;
    } catch { return none("keychain"); }
  }

  function begin<T>(send: () => Promise<T>): Timed<T> {
    return deps.startTransport ? deps.startTransport(send) : { started: Promise.resolve(), result: send() };
  }

  function replay(receiptsLeft: Receipts, operationId: string, input: ReceiptAction): OwnerReply | undefined {
    const prior = receiptsLeft[operationId];
    if (!prior) return undefined;
    if (prior.input.action !== input.action || prior.input.projectId !== input.projectId
      || prior.input.model !== input.model || prior.input.generation !== input.generation) return { result: { kind: "id-used" } };
    if (!prior.outcome) return { result: { kind: "uncertain" } };
    return input.action === "set" ? { result: { kind: "id-used" } } : prior.outcome;
  }

  function reserveOperation(rows: Receipts, operationId: string, input: ReceiptAction, lease: z.infer<typeof leaseSchema>) {
    rows[operationId] = { input, lease };
    write(root, receiptFile, rows);
  }

  function recordOutcome(state: State, rows: Receipts, operationId: string | undefined, completed: Completed) {
    if (operationId) state.outcomes[operationId] = completed.event ? { ...completed.outcome, eventFailed: true } : completed.outcome;
    saveState(state);
    if (operationId && !completed.event) {
      rows[operationId].outcome = completed.outcome;
      write(root, receiptFile, rows);
    }
  }

  async function afterEvent(operationId: string | undefined, token: string, { outcome, event }: Completed, flight: boolean): Promise<OwnerReply> {
    if (!event || !operationId) return outcome;
    let settled: Outcome;
    try {
      if (!deps.event) throw new Error("event writer unavailable");
      await deps.event(event);
      settled = outcome;
    } catch { settled = { ...outcome, eventFailed: true }; }
    const finalize = (state: State, _fd: number, rows: Receipts): boolean => {
      const row = rows[operationId];
      if (!row || row.lease.token !== token) return false;
      if (row.outcome) return true;
      state.outcomes[operationId] = settled;
      saveState(state);
      row.outcome = settled;
      write(root, receiptFile, rows);
      return true;
    };
    const final = flight ? await settle(finalize) : await locked(finalize);
    return (typeof final === "boolean" ? final : "value" in final && final.value)
      ? settled : { result: { kind: "uncertain" } };
  }

  const startFlight = (...args: Parameters<typeof fly>) => track(fly(...args));
  async function fly(kind: Flight["kind"], project: string, name: string | undefined, admittedGeneration?: string, operationId?: string)
    : Promise<OwnerReply> {
    if (stopped) return { result: { kind: "stopping" } };
    const input: ReceiptAction | undefined = kind === "auto" ? undefined : { action: kind, projectId: project, ...(name && { model: name }) };
    const controller = new AbortController();
    controllers.add(controller);
    const timeout = timer(() => controller.abort(), 20_000);
    try {
      let generation = admittedGeneration;
      if (!generation) {
        const admitted = await locked(state => state.generation);
        if ("issue" in admitted) return { result: { kind: admitted.issue } };
        generation = admitted.value;
      }
      await deps.beforeDispatch?.(kind);
      const started = await locked(async (state, _fd, rows): Promise<OwnerReply | { flight: Flight; release(): void; transport: Promise<Reply | CatalogReply> }> => {
        if (operationId && input) {
          const prior = replay(rows, operationId, input);
          if (prior) return prior;
        }
        if (stopped) return { result: { kind: "stopping" } };
        if (controller.signal.aborted) return { result: none("timeout") };
        const model = await selected(project);
        if (state.key !== "ready" || state.generation !== generation) return { result: none("not-connected") };
        if (kind === "test" && (model !== name || !member(state, model))) return { result: none("not-connected") };
        if (kind === "auto" && (model !== name || !await autoEligible(state, project, model) || fresh(state) || now() < state.retryAt)) return { result: none("not-connected") };
        if (stopped) return { result: { kind: "stopping" } };
        if (controller.signal.aborted) return { result: none("timeout") };
        if (state.flight) return { result: { kind: "busy" } } as const;
        const held = leases.reserve();
        if (held.kind !== "held") return { result: { kind: "state-unreadable" } } as const;
        const { token, dev, ino, release } = held.lock;
        const lease = { token, dev, ino };
        try {
          if (operationId && input) reserveOperation(rows, operationId, input, lease);
          const flight: Flight = { lease, project, model, generation: state.generation, kind, operationId };
          state.flight = flight;
          saveState(state);
          if (controller.signal.aborted || stopped) return { flight, release, transport: Promise.resolve(none("timeout")) };
          const key = await credential(state);
          let send: Timed<Reply | CatalogReply>;
          if (key.kind !== "key") send = { started: Promise.resolve(), result: Promise.resolve(key) };
          else {
            const eligible = kind === "test" ? await selected(project) === model && member(state, model)
              : kind === "auto" ? await autoEligible(state, project, model) : true;
            if (stopped || controller.signal.aborted || !eligible) {
              return { flight, release, transport: Promise.resolve(none(controller.signal.aborted ? "timeout" : "not-connected")) };
            }
            send = begin<Reply | CatalogReply>(() => kind === "test"
              ? provider.test(key.value, model, controller.signal) : provider.list(key.value, controller.signal));
          }
          // The injected boundary may be deferred. Do not unlock on the timeout signal.
          await send.started;
          return { flight, release, transport: send.result } as const;
        } catch {
          release();
          // The write may have reached rename. Keep the lease file for owner recovery.
          throw new Error("Jev flight admission failed");
        }
      });
      if ("issue" in started) return { result: { kind: started.issue } };
      const pending = started.value;
      if (!("transport" in pending)) return pending;
      const { flight } = pending;
      try {
        let reply = await pending.transport.catch(() => none("unreachable"));
        if (controller.signal.aborted) reply = none("timeout");
        clearTimer(timeout);
        let attempted = false;
        const final = await settle(async (state, _fd, rows): Promise<Completed | undefined> => {
          if (state.flight?.lease.token !== flight.lease.token) {
            if (!attempted || !operationId || rows[operationId]?.lease.token !== flight.lease.token) return undefined;
            // State committed but its receipt did not. Reconcile from state; never repeat an event.
            const outcome = rows[operationId].outcome ?? state.outcomes[operationId];
            if (!outcome) return undefined;
            if (!rows[operationId].outcome) {
              rows[operationId].outcome = outcome;
              write(root, receiptFile, rows);
            }
            return { outcome };
          }
          state.flight = undefined;
          const current = state.generation === flight.generation && (kind === "refresh" || await selected(project) === flight.model)
            && (kind !== "test" || member(state, flight.model)) && (kind !== "auto" || await autoEligible(state, project, flight.model));
          let event: JevEvent | undefined;
          if (current) {
            if (reply.kind === "models") {
              state.catalog = { at: now(), names: reply.names };
              state.retryAt = 0;
            } else if (reply.kind === "answer" && (reply.choice === "blue" || reply.choice === "green")) {
              if (operationId && !connected(state, flight.model)) {
                event = { kind: "you", action: "jev-connected", actor: "user", projectId: project, operationId, data: { model: flight.model }, at: now() };
              }
              state.tests[flight.model] = { at: now(), result: { kind: "answer", choice: reply.choice, score: reply.score } };
              state.rejected = false;
              state.cooldown = 0;
            } else if (reply.kind === "none") {
              if (kind === "test") state.tests[flight.model] = { at: now(), result: none(reply.reason) };
              if ("rejected" in reply && reply.rejected) state.rejected = true;
              if (kind !== "test") {
                const delay = Math.max(MIN_REFRESH_WAIT, "retryAfter" in reply ? reply.retryAfter ?? 0 : 0);
                state.retryAt = Math.max(state.retryAt, now() + delay);
              }
            }
          }
          const result = current ? (reply.kind === "none" ? none(reply.reason) : reply) : none("not-connected");
          const completed: Completed = { outcome: { result: ownerOutcome.parse(result) }, event };
          attempted = true;
          recordOutcome(state, rows, operationId, completed);
          return completed;
        });
        return final ? await afterEvent(operationId, flight.lease.token, final, true) : { result: none("not-connected") };
      } finally {
        pending.release();
        await locked((state, _fd, rows) => {
          if (state.flight?.lease.token !== flight.lease.token && (!operationId || rows[operationId]?.outcome)) leases.remove(flight.lease);
        });
        schedule();
      }
    } finally { clearTimer(timeout); controllers.delete(controller); }
  }

  const model = decisionModel({
    now, timer, clearTimer, username: deps.username,
    async admit(project) {
      const name = await selected(project);
      if (!name || name === "rules") return { model: name, generation: "", cooldown: 0, connected: false };
      if (stopped) return undefined;
      const result = await locked(state => ({ model: name, generation: state.generation, connected: connected(state, name), cooldown: state.cooldown }));
      return "value" in result ? result.value : undefined;
    },
    dispatch(project, ticket, request, signal, containsCredential) {
      return track(dispatchAsk(project, ticket, request, signal, containsCredential));
    },
    async finish(project, ticket, reply, cooldown) {
      const result = await locked(async state => {
        if (state.generation !== ticket.generation || await selected(project) !== ticket.model || !connected(state, ticket.model)) return false;
        const nextCooldown = cooldown === 0 ? 0 : Math.max(state.cooldown, cooldown ?? 0);
        if (reply.rejected || nextCooldown !== state.cooldown) {
          if (reply.rejected) state.rejected = true;
          state.cooldown = nextCooldown;
          saveState(state);
        }
        return true;
      });
      return "value" in result && result.value;
    },
    // A provider handle cannot authorize a fixed test. The owner action binds project, generation and receipt.
    async test() { return none("refused"); },
  });

  async function dispatchAsk(project: string, ticket: Admission, request: JevRequest, signal: AbortSignal, containsCredential: (key: string) => boolean): Promise<Reply> {
    if (stopped) return none("not-connected");
    const controller = new AbortController();
    controllers.add(controller);
    const abort = () => controller.abort();
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort, { once: true });
    try {
      await deps.beforeDispatch?.("ask");
      const dispatch = await locked(async state => {
        if (stopped || state.generation !== ticket.generation || await selected(project) !== ticket.model || !connected(state, ticket.model)) return none("not-connected");
        if (state.cooldown > now()) return none("rate-limited");
        if (controller.signal.aborted) return none("timeout");
        const key = await credential(state);
        if (key.kind !== "key") return key;
        if (await selected(project) !== ticket.model || !connected(state, ticket.model)) return none("not-connected");
        if (controller.signal.aborted || stopped) return none("timeout");
        if (containsCredential(key.value)) return none("no-input");
        const send = begin(() => provider.ask(key.value, ticket.model, request, controller.signal));
        await send.started;
        return { send: send.result };
      });
      if ("issue" in dispatch) return none("not-connected");
      return "send" in dispatch.value ? await dispatch.value.send : dispatch.value;
    } finally { signal.removeEventListener("abort", abort); controllers.delete(controller); }
  }

  function schedule(delay = 0) {
    if (!scheduled || stopped || refreshing) return;
    if (tick !== undefined) clearTimer(tick);
    tick = timer(() => { tick = undefined; void runScheduler(); }, Math.min(delay, 2_147_483_647));
  }

  async function runScheduler(): Promise<void> {
    if (refreshing || stopped || !scheduled) return;
    refreshing = true;
    let delay: number | undefined;
    try {
      const candidates: [project: string, model: string][] = [];
      for (const project of await deps.projects()) {
        const config = (await settings(project))?.jev;
        const model = config?.model?.trim();
        if (config?.enabled && model && model !== "rules") candidates.push([project, model]);
      }
      if (!candidates.length || stopped) return;
      const result = await locked(async state => {
        for (const [project, model] of candidates) {
          if (!await autoEligible(state, project, model)) continue;
          if (fresh(state)) return { delay: state.catalog!.at + DAY - now() };
          if (state.flight || state.retryAt > now()) {
            return { delay: Math.max(state.flight ? SCHEDULER_CONTENTION_WAIT : 0, state.retryAt - now()) };
          }
          return { project, model, generation: state.generation };
        }
        return {};
      });
      if ("issue" in result) delay = result.issue === "busy" ? SCHEDULER_CONTENTION_WAIT : MIN_REFRESH_WAIT;
      else if (result.value.project !== undefined) {
        const reply = await startFlight("auto", result.value.project, result.value.model, result.value.generation);
        delay = reply.result.kind === "busy" ? SCHEDULER_CONTENTION_WAIT : reply.result.kind === "state-unreadable" ? MIN_REFRESH_WAIT : 0;
      } else delay = result.value.delay;
    } catch {
      delay = MIN_REFRESH_WAIT;
    } finally {
      refreshing = false;
      if (settingsDirty) {
        settingsDirty = false;
        schedule();
      } else if (delay !== undefined) schedule(delay);
    }
  }

  async function mutate(input: OperationScope, action: "set" | "disconnect", key?: string): Promise<OwnerReply> {
    if (stopped) return { result: { kind: "stopping" } };
    const { projectId, operationId } = input;
    let lease: OperationLease | undefined;
    try {
      const result = await locked(async (state, fd, rows): Promise<OwnerReply | { completed: Completed }> => {
        if (stopped) return { result: { kind: "stopping" } };
        const identity: ReceiptAction = { action, projectId };
        const prior = replay(rows, operationId, identity);
        if (prior) return prior;
        if (action === "set" && !validJevKey(key!.trim())) return { result: { kind: "bad-key" } };
        const held = leases.reserve();
        if (held.kind !== "held") return { result: { kind: "state-unreadable" } };
        const { token, dev, ino, release } = held.lock;
        lease = { token, dev, ino, release };
        reserveOperation(rows, operationId, identity, { token, dev, ino });
        const invalidated: State = { ...emptyState(), key: "uncertain", flight: state.flight, outcomes: state.outcomes };
        cache = undefined;
        saveState(invalidated);
        const changed = await (action === "set" ? keychain.set(key!, fd) : keychain.remove(fd)).catch(() => ({ ok: false, reason: "unavailable" } as const));
        let outcome: Outcome;
        if (changed.ok || (action === "disconnect" && changed.reason === "not-found")) {
          invalidated.key = action === "set" ? "ready" : "absent";
          outcome = { result: { kind: action === "set" ? "saved" : "disconnected" } };
        } else {
          outcome = { result: { kind: changed.reason === "not-found" ? "unavailable" : changed.reason } };
        }
        const previous = await selected(projectId);
        const previousModel = tested(state, previous) ? previous : Object.keys(state.tests).find(name => tested(state, name));
        const event: JevEvent | undefined = state.key === "ready" && previousModel
          ? { kind: "you", action: "jev-disconnected", actor: "user", operationId, projectId, data: { model: previousModel }, at: now() } : undefined;
        const completed = { outcome, event };
        recordOutcome(invalidated, rows, operationId, completed);
        return { completed };
      });
      if ("issue" in result) return { result: { kind: lease ? "uncertain" : result.issue } };
      return "completed" in result.value ? await afterEvent(operationId, lease!.token, result.value.completed, false) : result.value;
    } finally {
      if (lease) {
        lease.release();
        const identity = lease;
        await locked((_state, _fd, rows) => { if (rows[operationId]?.outcome) leases.remove(identity); });
      }
      schedule();
    }
  }

  async function recover(input: JevOwnerInput<"jevRecover">): Promise<OwnerReply> {
    if (stopped) return { result: { kind: "stopping" } };
    const { projectId, operationId, generation } = input;
    let reserved = false;
    const result = await locked((state, _fd, rows): OwnerReply => {
      if (stopped) return { result: { kind: "stopping" } };
      const identity: ReceiptAction = { action: "recover", projectId, generation };
      const prior = replay(rows, operationId, identity);
      if (prior) return prior;
      if (generation !== state.generation) return { result: { kind: "stale" } };
      const unresolved = Object.entries(rows).filter(([, row]) => !row.outcome);
      if (!state.flight && !unresolved.length) return { result: { kind: "nothing-to-recover" } };

      // Retain every proven lease until state and receipts are committed, under the global lock.
      const proved = new Map<string, { lease: Flight["lease"]; release(): void }>();
      const prove = (lease: Flight["lease"]) => {
        const previous = proved.get(lease.token);
        if (previous) return previous.lease.dev === lease.dev && previous.lease.ino === lease.ino;
        const held = leases.probe(lease);
        if (held.kind !== "held") return false;
        proved.set(lease.token, { lease, release: held.lock.release });
        return true;
      };
      let completed = false;
      try {
        if (state.flight && !prove(state.flight.lease)) return { result: { kind: "active" } };
        const abandoned = unresolved.filter(([, row]) => prove(row.lease));
        if (!proved.size) return { result: { kind: "active" } };
        const held = leases.reserve();
        if (held.kind !== "held") return { result: { kind: "state-unreadable" } };
        const { token, dev, ino, release } = held.lock;
        const lease = { token, dev, ino };
        proved.set(token, { lease, release });
        reserved = true;
        reserveOperation(rows, operationId, identity, lease);
        const next: State = {
          ...emptyState(), key: state.key, rejected: state.rejected, retryAt: state.retryAt, outcomes: state.outcomes,
        };
        const outcome: Outcome = { result: { kind: "recovered", generation: next.generation } };
        next.outcomes[operationId] = outcome;
        saveState(next);
        for (const [id, row] of abandoned) row.outcome = state.outcomes[id] ?? { result: { kind: "abandoned" } };
        rows[operationId].outcome = outcome;
        write(root, receiptFile, rows);
        completed = true;
        return outcome;
      } finally {
        for (const entry of proved.values()) entry.release();
        if (completed) for (const { lease } of proved.values()) leases.remove(lease);
      }
    });
    if ("issue" in result) return { result: { kind: reserved ? "uncertain" : result.issue } };
    schedule();
    return result.value;
  }

  return {
    model,
    async models() {
      const result = await locked(state => ({ names: state.catalog?.names ?? [], freshness: fresh(state) ? "fresh" : state.catalog ? "expired" : "missing" } as const));
      return "value" in result ? { kind: "models" as const, ...result.value } : { kind: result.issue, names: [], freshness: "missing" as const };
    },
    async status(projectId: string) {
      const getConfig = async () => {
        const config = (await settings(projectId))?.jev;
        const model = config?.model?.trim() || undefined;
        const enabled = config?.enabled === true;
        return { model, enabled, off: !enabled || !model || model === "rules" };
      };
      const result = await locked(async state => {
        const { model, enabled, off } = await getConfig();
        const has = await keychain.has().catch(() => undefined);
        const name = model ?? "";
        const live = connected(state, name);
        const mode = off ? "off" : state.rejected ? "key-rejected" : live ? "on" : "not-connected";
        return { keySaved: has?.ok === true, connected: live, enabled, mode, model,
          freshness: fresh(state) ? "fresh" : state.catalog ? "expired" : "missing", generation: state.generation,
          lastTest: Object.hasOwn(state.tests, name) ? state.tests[name] : undefined,
          blocked: state.key === "uncertain" ? "mutation" : state.flight ? "flight" : undefined } as const;
      });
      if ("value" in result) return result.value;
      const { model, enabled, off } = await getConfig();
      return { keySaved: false, connected: false, enabled, mode: off ? "off" : "not-connected",
        model, freshness: "missing", generation: undefined, lastTest: undefined, blocked: "state" } as const;
    },
    async live(projectId: string) {
      if (stopped) return false;
      const result = await locked(async state => {
        const config = (await settings(projectId))?.jev;
        return config?.enabled === true && connected(state, config.model?.trim() ?? "");
      });
      return "value" in result && result.value;
    },
    setKey: (input: JevOwnerInput<"jevSetKey">) => track(mutate(input, "set", input.key)),
    refreshModels: (input: JevOwnerInput<"jevRefreshModels">) => startFlight("refresh", input.projectId, undefined, undefined, input.operationId),
    test: (input: JevOwnerInput<"jevTest">) => startFlight("test", input.projectId, input.model, undefined, input.operationId),
    disconnect: (input: JevOwnerInput<"jevDisconnect">) => track(mutate(input, "disconnect")),
    recover: (input: JevOwnerInput<"jevRecover">) => track(recover(input)),
    async withModelSelection<T>(name: string, requireTest: boolean, commit: (current: () => boolean) => Promise<T>, expectedGeneration?: string): Promise<T | undefined> {
      // Settings owns the enclosing write lock; keep the generation stable through file replacement.
      const result = await locked(async state => {
        const current = () => !stopped && (expectedGeneration === undefined || state.generation === expectedGeneration) && (requireTest
          ? !state.flight && connected(state, name)
          : state.key === "ready" && !state.rejected && member(state, name));
        if (!current() || (requireTest && !(await keychain.has()).ok)) return undefined;
        try { return { value: await commit(current) }; } catch (error) { return { error }; }
      });
      if ("issue" in result || !result.value) return undefined;
      if ("error" in result.value) throw result.value.error;
      return result.value.value;
    },
    start() { scheduled = true; schedule(); },
    settingsChanged() {
      if (refreshing) settingsDirty = true;
      else schedule();
    },
    stop() {
      if (shutdown) return shutdown;
      stopped = true;
      if (tick !== undefined) clearTimer(tick);
      for (const controller of controllers) controller.abort();
      return shutdown = Promise.allSettled(pending).then(() => { cache = undefined; });
    },
  };
}
