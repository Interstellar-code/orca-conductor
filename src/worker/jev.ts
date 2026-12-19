import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { FactorySettings } from "../shared/factory-settings";
import { buildJevRequest, isJevPoint, type DecisionModel, type JevReason, type JevRequest, type JevResult } from "../shared/jev";
import { createJevLeases } from "./jev-lease";
import type { KeyStore } from "./keychain";

export const none = (reason: JevReason) => ({ kind: "none", reason } as const);
export type Reply = JevResult & { retryAfter?: number; rejected?: boolean };
export type Admission = { model: string; generation: string; connected: boolean; cooldown: number };
export interface RequestPath {
  now(): number;
  timer?: typeof setTimeout;
  clearTimer?: typeof clearTimeout;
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
        const request = buildJevRequest(question, path.username);
        const ticket = await path.admit(project);
        if (!ticket) return none("not-connected");
        if (!ticket.model.trim() || ticket.model.trim() === "rules") return none("off");
        if (!ticket.connected) return none("not-connected");
        if (ticket.cooldown > path.now()) return none("rate-limited");
        if (!request) return none("no-input");
        if (signal?.aborted) return none("timeout");
        const controller = new AbortController();
        const abort = () => controller.abort();
        signal?.addEventListener("abort", abort, { once: true });
        const timeout = (path.timer ?? setTimeout)(abort, 20_000);
        let reply: Reply;
        try {
          const cancelled = new Promise<Reply>(resolve => controller.signal.addEventListener("abort", () => resolve(none("timeout")), { once: true }));
          reply = await Promise.race([cancelled, path.dispatch(project, ticket, request, controller.signal)]);
        } catch {
          reply = none("unreachable");
        } finally {
          (path.clearTimer ?? clearTimeout)(timeout);
          signal?.removeEventListener("abort", abort);
        }
        if (reply.kind === "answer") reply = bounded(request, reply);
        const cooldown = reply.kind === "answer" ? 0 : reply.reason === "timeout" || reply.reason === "unreachable"
          ? path.now() + 30_000 : reply.reason === "rate-limited" ? path.now() + (reply.retryAfter ?? 30_000) : undefined;
        return await path.finish(project, ticket, reply, cooldown) ? (reply.kind === "none" ? none(reply.reason) : reply) : none("not-connected");
      } catch { return none("not-connected"); }
    },
  };
}

const DAY = 86_400_000;
const MIN_REFRESH_WAIT = 900_000;
const leaseSchema = z.strictObject({ token: z.uuid(), dev: z.string().regex(/^\d+$/), ino: z.string().regex(/^\d+$/) });
const testSchema = z.strictObject({ at: z.number(), result: z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("answer"), choice: z.enum(["blue", "green"]), score: z.number().min(0).max(1) }),
  z.strictObject({ kind: z.literal("none"), reason: z.enum([
    "not-askable", "off", "not-connected", "no-key", "no-input", "keychain", "timeout", "unreachable", "refused", "rate-limited", "invalid-answer",
  ]) }),
]) });
const stateSchema = z.strictObject({
  generation: z.uuid(),
  key: z.enum(["absent", "ready", "uncertain"]),
  rejected: z.boolean(),
  cooldown: z.number(),
  retryAt: z.number(),
  catalog: z.strictObject({ at: z.number(), names: z.array(z.string()) }).optional(),
  tests: z.record(z.string(), testSchema),
  flight: z.strictObject({ lease: leaseSchema, generation: z.uuid(), project: z.string(), kind: z.enum(["test", "refresh", "auto"]), model: z.string() }).optional(),
});
type State = z.infer<typeof stateSchema>;
type Flight = NonNullable<State["flight"]>;
type LockIssue = "busy" | "state-unreadable";
type LifeError = LockIssue | "stopping" | "bad-key" | "denied" | "unavailable";
type LifeResult<T> = T | { kind: LifeError };
interface JevDeps {
  root: string;
  keychain: KeyStore;
  fetch: typeof globalThis.fetch;
  settings(project: string): FactorySettings | undefined;
  projects(): readonly string[];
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

const emptyState = (): State => ({ generation: randomUUID(), key: "absent", rejected: false, cooldown: 0, retryAt: 0, tests: {} });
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
  const transports = new Map<AbortController, Promise<unknown>>();
  let cache: { generation: string; key: string } | undefined;
  let stopped = false;
  let scheduled = false;
  let tick: ReturnType<typeof setTimeout> | undefined;
  let refreshing = false;

  async function locked<T>(fn: (state: State, fd: number) => T | Promise<T>): Promise<{ value: T } | { issue: LockIssue }> {
    const previous = queues.get(root);
    const operation = (async (): Promise<{ value: T } | { issue: LockIssue }> => {
      if (previous) await previous;
      for (let attempt = 0; attempt < 5; attempt++) {
        const held = leases.global();
        if (held.kind === "busy") {
          if (attempt === 4) {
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
          if (!record(readPrivate(receiptFile))) break;
          const state = stateSchema.parse(readPrivate(stateFile));
          if (cache?.generation !== state.generation || state.key !== "ready" || state.rejected) cache = undefined;
          return { value: await fn(state, held.lock.fd) };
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
  function saveState(state: State) {
    write(root, stateFile, state);
  }
  const selected = (project: string) => settings(project)?.jev?.model?.trim() ?? "";
  const fresh = (state: State) => !!state.catalog && now() >= state.catalog.at && now() - state.catalog.at < DAY;
  const tested = (state: State, model: string) => Object.hasOwn(state.tests, model) && state.tests[model].result.kind === "answer";
  const member = (state: State, model: string) => fresh(state) && state.catalog!.names.includes(model);
  const connected = (state: State, model: string) => state.key === "ready" && !state.rejected && member(state, model) && tested(state, model);
  const autoEligible = (state: State, project: string, model: string) => !!model && model !== "rules" && selected(project) === model
    && settings(project)?.jev?.enabled === true && state.key === "ready" && !state.rejected && tested(state, model);

  async function credential(state: State) {
    if (cache?.generation === state.generation) return { kind: "key", value: cache.key } as const;
    try {
      const result = await keychain.get();
      if (!result.ok) return none(result.reason === "not-found" ? "no-key" : "keychain");
      cache = { generation: state.generation, key: result.value };
      return { kind: "key", value: result.value } as const;
    } catch { return none("keychain"); }
  }

  function begin<T>(controller: AbortController, send: () => Promise<T>): Timed<T> {
    const active = deps.startTransport ? deps.startTransport(send) : { started: Promise.resolve(), result: send() };
    transports.set(controller, active.result);
    void active.result.then(() => transports.delete(controller), () => transports.delete(controller));
    return active;
  }

  async function startFlight(kind: Flight["kind"], project: string, name: string | undefined, admittedGeneration?: string)
    : Promise<LifeResult<Reply | CatalogReply>> {
    if (stopped) return { kind: "stopping" };
    const controller = new AbortController();
    const timeout = timer(() => controller.abort(), 20_000);
    try {
      let generation = admittedGeneration;
      if (!generation) {
        const admitted = await locked(state => state.generation);
        if ("issue" in admitted) return { kind: admitted.issue };
        generation = admitted.value;
      }
      await deps.beforeDispatch?.(kind);
      const started = await locked(async state => {
        if (stopped || controller.signal.aborted) return none("timeout");
        const model = selected(project);
        if (state.key !== "ready" || state.generation !== generation) return none("not-connected");
        if (kind === "test" && (model !== name || !member(state, model))) return none("not-connected");
        if (kind === "auto" && (model !== name || !autoEligible(state, project, model) || fresh(state) || now() < state.retryAt)) return none("not-connected");
        if (state.flight) return { kind: "busy" } as const;
        const held = leases.reserve();
        if (held.kind !== "held") return { kind: "state-unreadable" } as const;
        const { token, dev, ino, release } = held.lock;
        const lease = { token, dev, ino };
        try {
          const flight: Flight = { lease, project, model, generation: state.generation, kind };
          state.flight = flight;
          saveState(state);
          const key = await credential(state);
          let send: Timed<Reply | CatalogReply>;
          if (key.kind !== "key") send = { started: Promise.resolve(), result: Promise.resolve(key) };
          else if (stopped || controller.signal.aborted || (kind === "test" && (selected(project) !== model || !member(state, model)))
            || (kind === "auto" && !autoEligible(state, project, model))) {
            send = { started: Promise.resolve(), result: Promise.resolve(none(controller.signal.aborted ? "timeout" : "not-connected")) };
          } else {
            send = begin<Reply | CatalogReply>(controller, () => kind === "test"
              ? provider.test(key.value, model, controller.signal) : provider.list(key.value, controller.signal));
          }
          await send.started.catch(() => controller.abort());
          return { kind: "pending", flight, release, result: send.result } as const;
        } catch {
          release();
          // The write may have reached rename. Keep the lease file for owner recovery.
          throw new Error("Jev flight admission failed");
        }
      });
      if ("issue" in started) return { kind: started.issue };
      const pending = started.value;
      if (pending.kind !== "pending") return pending;
      const { flight } = pending;
      try {
        let reply = await pending.result.catch(() => none("unreachable"));
        if (controller.signal.aborted) reply = none("timeout");
        const final = await locked(state => {
          if (state.flight?.lease.token !== flight.lease.token) return none("not-connected");
          state.flight = undefined;
          const current = state.generation === flight.generation && (kind === "refresh" || selected(project) === flight.model)
            && (kind !== "test" || member(state, flight.model)) && (kind !== "auto" || autoEligible(state, project, flight.model));
          if (current) {
            if (reply.kind === "models") {
              state.catalog = { at: now(), names: reply.names };
              state.retryAt = 0;
            } else if (reply.kind === "answer" && (reply.choice === "blue" || reply.choice === "green")) {
              state.tests[flight.model] = { at: now(), result: { kind: "answer", choice: reply.choice, score: reply.score } };
              state.rejected = false;
              state.cooldown = 0;
              state.retryAt = 0;
            } else if (reply.kind === "none") {
              if (kind === "test") state.tests[flight.model] = { at: now(), result: none(reply.reason) };
              if ("rejected" in reply && reply.rejected) state.rejected = true;
              if (kind !== "test") state.retryAt = now() + Math.max(MIN_REFRESH_WAIT, "retryAfter" in reply ? reply.retryAfter ?? 0 : 0);
            }
          }
          saveState(state);
          return current ? (reply.kind === "none" ? none(reply.reason) : reply) : none("not-connected");
        });
        return "value" in final ? final.value : { kind: final.issue };
      } finally {
        pending.release();
        await locked(state => { if (state.flight?.lease.token !== flight.lease.token) leases.remove(flight.lease); });
        schedule();
      }
    } finally { clearTimer(timeout); }
  }

  const model = decisionModel({
    now, timer, clearTimer, username: deps.username,
    async admit(project) {
      const name = selected(project);
      if (!name || name === "rules") return { model: name, generation: "", cooldown: 0, connected: false };
      if (stopped) return undefined;
      const result = await locked(state => ({ model: name, generation: state.generation, connected: connected(state, name), cooldown: state.cooldown }));
      return "value" in result ? result.value : undefined;
    },
    async dispatch(project, ticket, request, signal) {
      const controller = new AbortController();
      const abort = () => controller.abort();
      if (signal.aborted) abort();
      signal.addEventListener("abort", abort, { once: true });
      try {
        await deps.beforeDispatch?.("ask");
        const dispatch = await locked(async state => {
          if (stopped || state.generation !== ticket.generation || selected(project) !== ticket.model || !connected(state, ticket.model)) return none("not-connected");
          if (state.cooldown > now()) return none("rate-limited");
          if (controller.signal.aborted) return none("timeout");
          const key = await credential(state);
          if (key.kind !== "key") return key;
          if (controller.signal.aborted || stopped) return none("timeout");
          if (selected(project) !== ticket.model || !connected(state, ticket.model)) return none("not-connected");
          const send = begin(controller, () => provider.ask(key.value, ticket.model, request, controller.signal));
          await send.started.catch(() => controller.abort());
          return { send: send.result };
        });
        if ("issue" in dispatch) return none("not-connected");
        return "send" in dispatch.value ? await dispatch.value.send : dispatch.value;
      } finally { signal.removeEventListener("abort", abort); }
    },
    async finish(project, ticket, reply, cooldown) {
      const result = await locked(state => {
        if (state.generation !== ticket.generation || selected(project) !== ticket.model || !connected(state, ticket.model)) return false;
        if (reply.rejected || cooldown !== undefined) {
          if (reply.rejected) state.rejected = true;
          if (cooldown !== undefined) state.cooldown = cooldown;
          saveState(state);
        }
        return true;
      });
      return "value" in result && result.value;
    },
    async test() { return none("not-connected"); },
  });

  function schedule(delay = 0) {
    if (!scheduled || stopped || refreshing) return;
    if (tick !== undefined) clearTimer(tick);
    tick = timer(() => { tick = undefined; void runScheduler(); }, delay);
  }

  async function runScheduler(): Promise<void> {
    if (refreshing || stopped || !scheduled) return;
    refreshing = true;
    let delay: number | undefined;
    try {
      const result = await locked(state => {
        for (const project of deps.projects()) {
          const model = selected(project);
          if (!autoEligible(state, project, model)) continue;
          if (fresh(state)) return { delay: state.catalog!.at + DAY - now() };
          if (state.flight || state.retryAt > now()) return { delay: state.flight ? 100 : state.retryAt - now() };
          return { project, model, generation: state.generation };
        }
        return {};
      });
      if ("issue" in result) delay = 100;
      else if (result.value.project !== undefined) {
        const reply = await startFlight("auto", result.value.project, result.value.model, result.value.generation);
        delay = reply.kind === "busy" || reply.kind === "state-unreadable" ? 100 : 0;
      } else delay = result.value.delay;
    } finally {
      refreshing = false;
      if (delay !== undefined) schedule(delay);
    }
  }

  async function mutate(action: "set" | "disconnect", key?: string): Promise<LifeResult<{ kind: "saved" | "disconnected" }>> {
    if (stopped) return { kind: "stopping" };
    const result = await locked(async (state, fd) => {
      if (stopped) return { kind: "stopping" } as const;
      const invalidated: State = { ...emptyState(), key: "uncertain", flight: state.flight };
      cache = undefined;
      saveState(invalidated);
      const changed = action === "set" ? await keychain.set(key!, fd) : await keychain.remove(fd);
      if (changed.ok || (action === "disconnect" && changed.reason === "not-found")) {
        invalidated.key = action === "set" ? "ready" : "absent";
        saveState(invalidated);
        return { kind: action === "set" ? "saved" : "disconnected" } as const;
      }
      return { kind: changed.reason === "not-found" ? "unavailable" : changed.reason } as const;
    });
    schedule();
    return "value" in result ? result.value : { kind: result.issue };
  }

  return {
    model,
    async models() {
      const result = await locked(state => ({ names: state.catalog?.names ?? [], freshness: fresh(state) ? "fresh" : state.catalog ? "expired" : "missing" } as const));
      return "value" in result ? { kind: "models" as const, ...result.value } : { kind: result.issue, names: [], freshness: "missing" as const };
    },
    async status(projectId: string) {
      const enabled = settings(projectId)?.jev?.enabled === true;
      const name = selected(projectId);
      const off = !enabled || !name || name === "rules";
      const result = await locked(async state => {
        const has = await keychain.has().catch(() => undefined);
        const live = connected(state, name);
        const mode = off ? "off" : state.rejected ? "key-rejected" : live ? "on" : "not-connected";
        return { keySaved: has?.ok === true, connected: live, enabled, mode, model: name || undefined,
          freshness: fresh(state) ? "fresh" : state.catalog ? "expired" : "missing", generation: state.generation,
          lastTest: Object.hasOwn(state.tests, name) ? state.tests[name] : undefined,
          blocked: state.key === "uncertain" ? "mutation" : state.flight ? "flight" : undefined } as const;
      });
      return "value" in result ? result.value : { keySaved: false, connected: false, enabled, mode: off ? "off" : "not-connected",
        model: name || undefined, freshness: "missing", generation: undefined, lastTest: undefined, blocked: "state" } as const;
    },
    async live(projectId: string) {
      if (stopped || settings(projectId)?.jev?.enabled !== true) return false;
      const result = await locked(state => connected(state, selected(projectId)));
      return "value" in result && result.value;
    },
    setKey: (key: string) => mutate("set", key),
    refreshModels: (projectId: string) => startFlight("refresh", projectId, undefined),
    test: (projectId: string, name: string) => startFlight("test", projectId, name),
    disconnect: () => mutate("disconnect"),
    start() { scheduled = true; schedule(); },
    settingsChanged() { schedule(); },
    async stop() {
      stopped = true;
      if (tick !== undefined) clearTimer(tick);
      for (const controller of transports.keys()) controller.abort();
      await Promise.allSettled(transports.values());
    },
  };
}
