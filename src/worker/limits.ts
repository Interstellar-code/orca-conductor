import { createHash } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { BUILTIN_LIMIT_MATCHERS } from "../shared/limits-phrases";
import { detectLimit, expiresAt, limitAccount, LIMIT_AGENTS, limitKey, outcomeVerdict, OUTCOME_FIRST_AGENTS, ownerLimitMatchers, type LimitAgent, type LimitMatcher, type LimitScope } from "../shared/limits";
import { conductorStateRoot, validateFactoryPaths, validateStateFile } from "../shared/paths";
import type { LimitSessionView, LimitView, LimitsView } from "../shared/views";
import type { AppendFactoryEventInput } from "../shared/work-items";
import { writeAtomic } from "./atomic-write";
import { acquireWorkLock, SHARED_SAVE_WAIT_MS } from "./work-lock";

const RECHECK_MS = 3_000;
const REFRESH_MS = 30_000;
const MINUTE_MS = 60_000;
export const START_WINDOW_SECONDS = 90;
export const PAIR_WINDOW_MINUTES = 30;
const START_WINDOW_MS = START_WINDOW_SECONDS * 1000;
const PAIR_WINDOW_MS = PAIR_WINDOW_MINUTES * MINUTE_MS;
const timestamp = z.iso.datetime();
const timesSchema = z.strictObject({ since: timestamp, lastHitAt: timestamp, resetsAt: timestamp.nullable() });
const entrySchema = z.strictObject({
  key: z.string(), agent: z.enum(LIMIT_AGENTS), model: z.string().nullable(), ...timesSchema.shape,
  source: z.enum(["screen", "conversation", "start-failure", "manual"]),
  matcherId: z.string().nullable(), quote: z.string().max(200).nullable(), hits: z.int().positive(),
  account: timesSchema.refine(({ since, lastHitAt }) => since <= lastHitAt).optional(),
  projectId: z.string().nullable(), runId: z.string().nullable(),
}).refine((entry) => entry.key === limitKey(entry.agent, entry.model ?? undefined)
  && Date.parse(entry.since) <= Date.parse(entry.lastHitAt));
const fileSchema = z.strictObject({ version: z.literal(1), limits: z.array(entrySchema) }).refine(({ limits }) =>
  new Set(limits.map((entry) => entry.key)).size === limits.length);
export type LimitEntry = z.infer<typeof entrySchema>;

type ReadFailure = { ok: false; kind: "read_failed" | "invalid_json" | "invalid_limits" | "unsupported_version"; path: string };
type ReadResult = { ok: true; limits: LimitEntry[] } | ReadFailure;

export async function readLimitsFile(path: string): Promise<ReadResult> {
  let raw: string;
  try {
    if (!validateFactoryPaths(undefined, dirname(path)) || !validateStateFile(path)) return { ok: true, limits: [] };
    raw = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { ok: true, limits: [] };
    return { ok: false, kind: "read_failed", path };
  }
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return { ok: false, kind: "invalid_json", path };
  }
  if (json && typeof json === "object" && "version" in json && json.version !== 1) {
    return { ok: false, kind: "unsupported_version", path };
  }
  const parsed = fileSchema.safeParse(json);
  return parsed.success ? { ok: true, limits: parsed.data.limits } : { ok: false, kind: "invalid_limits", path };
}

export interface LimitHit {
  key: string;
  agent: LimitAgent;
  model: string | null;
  sessionId: string;
  role: "lead" | "member";
  runId: string | null;
  memberRole: string | null;
  projectId: string | null;
  workspaceId: string | null;
  source: "screen" | "conversation" | "start-failure";
  scope: LimitScope;
  matcherId: string | null;
  quote: string | null;
  since: string;
  resetsAt: string | null;
  expiresAt: string;
  firstForKey: boolean;
}

export interface LimitSession {
  agent: LimitAgent;
  model?: string;
  role: LimitHit["role"];
  surface: "terminal" | "chat";
  createdAt?: string;
  runId?: string | null;
  memberRole?: string | null;
  projectId?: string | null;
  workspaceId?: string | null;
  itemId?: string | null;
}

export function builtinLimitViews(): LimitsView["builtin"] {
  const result: LimitsView["builtin"] = { claude: [], codex: [], gemini: [], opencode: [], omp: [] };
  for (const { agent, id, text, sample, verified, cliVersions } of BUILTIN_LIMIT_MATCHERS) {
    result[agent].push({ id, text: text ?? sample, verified, cliVersions: cliVersions ?? null });
  }
  return result;
}

type Status = { terminalId?: string; state: string; workspaceId?: string | null; mainAgent?: { outcome?: unknown } | null };
type Listener = (hit: LimitHit) => void | Promise<void>;
type ClearReason = "expired" | "worked" | "manual";
export interface Limits {
  observeStatus(payload: Status): Promise<void>;
  /** F16.2 registers at activation; this sends the observed hit, not a recovery instruction. */
  onLimitHit(listener: Listener): () => void;
  isLimited(agent: string, model: string | undefined): LimitEntry | null;
  list(): Promise<LimitsView>;
  clear(key: string, reason: "manual" | "worked"): Promise<boolean>;
  stop(): void;
}

export interface StartFailureSource {
  since(key: string, sinceIso: string): number;
}

interface LimitsDeps {
  dir?: string;
  now(): Date;
  readScreen(id: string): Promise<readonly string[]>;
  readConversation(id: string): Promise<readonly string[]>;
  alive(id: string): Promise<boolean>;
  endedByWorker(id: string): boolean;
  startFailures?: StartFailureSource;
  sessionOf(id: string): LimitSession | undefined;
  ownerSettings(id: string): Promise<unknown> | unknown;
  appendEvent(input: AppendFactoryEventInput, at: string): Promise<unknown> | unknown;
  log(message: string): void;
}

interface Observation {
  state: string;
  outcome: unknown;
  workspaceId: string | null;
  at: number;
  timer: ReturnType<typeof setTimeout>;
  finished: boolean;
  matchedOrUnreadable?: boolean;
}
interface Turn {
  beganAt: number | undefined;
  observation?: Observation;
  done?: Observation;
  matched: boolean;
  hit: boolean;
  readFailed: boolean;
  logMatcher?: { agent: LimitAgent; id: string };
  lastQuote?: string;
  revived: boolean;
}

interface MemberStart {
  createdAt: number;
  firstDone?: Observation;
  timer?: ReturnType<typeof setTimeout>;
  counted: boolean;
  matched: boolean;
  clean: boolean;
  vanishedAt?: number;
}
type FailureCount = { failureAt?: number; cleanAt?: number };

type PendingHit = { entry: LimitEntry; relative: boolean };
type LimitTimes = z.infer<typeof timesSchema>;

function latestTimes(entry: LimitEntry): LimitTimes {
  return entry.account && expiresAt(entry.account) >= expiresAt(entry) ? entry.account : entry;
}

function mergeTimes<T extends LimitTimes>(previous: T, entry: T, keepReset: boolean): { times: T; overlap: boolean } {
  if (entry.lastHitAt < previous.lastHitAt) {
    if (expiresAt(entry) <= previous.since) return { times: previous, overlap: false };
    return { times: { ...previous, since: entry.since < previous.since ? entry.since : previous.since }, overlap: true };
  }
  if (expiresAt(previous) <= entry.since) return { times: entry, overlap: false };
  return { times: { ...previous, lastHitAt: entry.lastHitAt,
    resetsAt: keepReset ? previous.resetsAt : entry.resetsAt ?? previous.resetsAt }, overlap: true };
}

function mergeHit(previous: LimitEntry | undefined, { entry, relative }: PendingHit): LimitEntry {
  if (!previous) return entry;
  const keepReset = relative && previous.quote === entry.quote;
  const { times, overlap } = mergeTimes(previous, entry, keepReset);
  const account = previous.account && entry.account
    ? mergeTimes(previous.account, entry.account, keepReset).times
    : entry.account ?? previous.account;
  return { ...times, account,
    quote: overlap && entry.lastHitAt >= previous.lastHitAt ? entry.quote : times.quote,
    hits: overlap ? previous.hits + entry.hits : times.hits };
}

const DISPLAY_AGENT: Readonly<Record<LimitAgent, string>> = { claude: "Claude", codex: "Codex", gemini: "Gemini", opencode: "OpenCode", omp: "OMP" };
const localClock = (time: string) => new Date(time).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function createLimits(deps: LimitsDeps): Limits {
  const root = deps.dir ?? conductorStateRoot();
  const path = join(root, "limits.json");
  const lockPath = join(root, "limits-lock");
  const pending = new Map<string, PendingHit>();
  const turns = new Map<string, Turn>();
  const starts = new Map<string, MemberStart>();
  const failures = new Map<string, FailureCount>();
  const stuck = new Map<string, { key: string; session: LimitSessionView }>();
  const listeners = new Set<Listener>();
  const itemIds = new Map<string, string>();
  const hitEventMinutes = new Map<string, number>();
  let saved: LimitEntry[] = [];
  let cache = new Map<string, LimitEntry>();
  let tail = Promise.resolve();
  let readProblem: string | null = null;
  let writeProblem: string | null = null;
  let stopped = false;

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const result = tail.then(work);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  async function refresh(): Promise<ReadResult> {
    const result = await readLimitsFile(path);
    if (stopped) return result;
    const problem = result.ok ? null : `Limit state ${result.kind}: ${result.path}`;
    if (problem && problem !== readProblem) deps.log(`limits: ${problem}`);
    readProblem = problem;
    if (result.ok) saved = result.limits;
    refreshCache();
    return result;
  }

  function refreshCache() {
    cache = new Map(saved.map((entry) => [entry.key, entry]));
    for (const [key, delta] of pending) cache.set(key, mergeHit(cache.get(key), delta));
  }

  async function append(input: AppendFactoryEventInput, now: string) {
    try {
      await deps.appendEvent(input, now);
    } catch (error) {
      deps.log(`limits: event ${input.action}: ${String(error)}`);
    }
  }

  async function update(hit?: PendingHit, remove?: { key: string; reason: "manual" | "worked"; beganAt?: number }): Promise<{
    entry: LimitEntry | undefined; previous: LimitEntry | undefined; cleared: boolean;
  }> {
    const now = deps.now();
    const nowMs = now.getTime();
    const at = now.toISOString();
    const removed: { entry: LimitEntry; reason: ClearReason }[] = [];
    let previous: LimitEntry | undefined;
    let entry: LimitEntry | undefined;
    let accepted = false;
    let committed = false;
    const accept = (): LimitEntry | undefined => {
      if (!hit || accepted || stopped) return entry;
      accepted = true;
      previous = cache.get(hit.entry.key);
      const earlier = pending.get(hit.entry.key);
      pending.set(hit.entry.key, earlier ? { entry: mergeHit(earlier.entry, hit), relative: hit.relative } : hit);
      entry = mergeHit(previous, hit);
      cache.set(entry.key, entry);
      return entry;
    };
    try {
      const lock = await acquireWorkLock(lockPath, { stateRoot: root, waitMs: SHARED_SAVE_WAIT_MS });
      try {
        if (stopped) return { entry, previous, cleared: false };
        const read = await refresh();
        if (stopped) return { entry, previous, cleared: false };
        const fresh = new Map(cache);
        for (const [key, value] of fresh) {
          if (Date.parse(expiresAt(latestTimes(value))) <= nowMs) {
            fresh.delete(key);
            removed.push({ entry: value, reason: "expired" });
          }
        }
        const hitEntry = accept();
        if (hitEntry) fresh.set(hitEntry.key, hitEntry);
        if (remove && !read.ok) throw new Error(readProblem ?? "Limit state is unsafe to replace.");
        if (remove) {
          const existing = fresh.get(remove.key);
          if (existing && (remove.beganAt === undefined || remove.beganAt > Date.parse(existing.lastHitAt))) {
            fresh.delete(remove.key);
            removed.push({ entry: existing, reason: remove.reason });
          }
        }
        if (pending.size || removed.length) {
          if (!read.ok && (read.kind === "read_failed" || read.kind === "unsupported_version" || !hit)) {
            throw new Error(readProblem ?? "Limit state is unsafe to replace.");
          }
          const next = [...fresh.values()];
          await writeAtomic(path, `${JSON.stringify({ version: 1, limits: next }, null, 2)}\n`, async () => {
            if (stopped) throw new Error("Limit detection stopped.");
            validateFactoryPaths(root, lockPath, "work.lock");
            validateStateFile(path);
            if (!read.ok) {
              const backup = `${path}.bad`;
              validateStateFile(backup);
              await rename(path, backup);
            }
          });
          saved = next;
          pending.clear();
          cache = fresh;
          committed = true;
        }
        writeProblem = null;
      } finally {
        await lock.release();
      }
    } catch (error) {
      if (stopped) return { entry, previous, cleared: false };
      accept();
      writeProblem = `Limit state was not saved: ${String(error)}`;
      deps.log(`limits: ${writeProblem}`);
      if (!hit && !committed) throw error;
    }
    if (committed) {
      for (const { entry: prior, reason } of removed) {
        // If a hit revived this key, its prior stuck sessions are still not part of the new entry.
        for (const [id, value] of stuck) if (value.key === prior.key) stuck.delete(id);
        await append({ kind: "conductor", action: "limit-cleared", actor: "conductor",
          text: `${DISPLAY_AGENT[prior.agent]} · ${prior.model ?? "default"} is available again`,
          projectId: prior.projectId, runId: prior.runId, itemId: prior.runId ? itemIds.get(prior.runId) : null,
          data: { key: prior.key, reason } }, at);
      }
    }
    return { entry, previous, cleared: committed && removed.some(({ reason }) => reason === remove?.reason) };
  }

  async function recordHit(id: string, session: LimitSession, workspaceId: string | null, matcherId: string | null,
    quote: string | null, resetsAt: string | null, relative: boolean, source: LimitHit["source"],
    scope: LimitScope = "model", observedTurn?: Turn) {
    await enqueue(async () => {
      if (stopped) return;
      const at = deps.now().toISOString();
      const key = limitKey(session.agent, session.model);
      const model = session.model ?? null;
      const projectId = session.projectId ?? null;
      const runId = session.runId ?? null;
      if (session.itemId && runId) itemIds.set(runId, session.itemId);
      const account = scope === "account" ? { since: at, lastHitAt: at, resetsAt } : undefined;
      const { entry, previous } = await update({ relative, entry: { key, agent: session.agent, model, since: at, resetsAt,
        source, matcherId, quote, hits: 1, lastHitAt: at, projectId, runId, account } });
      if (stopped || !entry) return;
      const timing = latestTimes(entry);
      const expiry = expiresAt(timing);
      const minute = Math.floor(Date.parse(at) / MINUTE_MS);
      if (hitEventMinutes.get(key) !== minute && (!previous || Math.floor(Date.parse(previous.lastHitAt) / MINUTE_MS) !== minute)) {
        hitEventMinutes.set(key, minute);
        await append({ kind: "conductor", action: "limit-hit", actor: "conductor", projectId, runId, itemId: session.itemId,
          text: `${DISPLAY_AGENT[session.agent]} · ${model ?? "default"} hit its usage limit (${timing.resetsAt ? `resets ${localClock(timing.resetsAt)}` : `reset time unknown, assumed free by ${localClock(expiry)}`})`,
          data: { key, agent: session.agent, model, source, matcherId, resetsAt: timing.resetsAt, sessionId: id, runId, quote } }, at);
      }
      // The hit belongs to the model even if the session resumed during the write or event.
      if (stopped || (observedTurn && turns.get(id) !== observedTurn)) return;
      const details: LimitSessionView = { sessionId: id, role: session.role, runId, projectId,
        memberRole: session.memberRole ?? null, workspaceId: session.workspaceId ?? workspaceId };
      stuck.set(id, { key, session: details });
      const signal: LimitHit = { ...details, key, agent: session.agent, model, source, matcherId, quote, scope,
        since: timing.since, resetsAt: timing.resetsAt, expiresAt: expiry, firstForKey: !previous || expiresAt(latestTimes(previous)) <= at };
      for (const listener of [...listeners]) {
        try {
          void Promise.resolve(listener(signal)).catch((error) => deps.log(`limits: listener: ${String(error)}`));
        } catch (error) {
          deps.log(`limits: listener: ${String(error)}`);
        }
      }
    });
  }

  function rememberStart(id: string, session: LimitSession, at: number, done?: Observation): MemberStart | undefined {
    if (session.role !== "member" && !deps.startFailures) return undefined;
    let start = starts.get(id);
    if (!start) {
      const createdAt = session.createdAt ? Date.parse(session.createdAt) : at;
      start = { createdAt, counted: false, matched: false, clean: false };
      starts.set(id, start);
      if (session.role === "member" && at >= createdAt && at - createdAt <= START_WINDOW_MS) {
        const deadline = createdAt + START_WINDOW_MS;
        const tracked = start;
        start.timer = setTimeout(() => {
          tracked.timer = undefined;
          void checkVanished(id, tracked, deadline).catch((error) => deps.log(`limits: start liveness: ${String(error)}`));
        }, Math.max(0, deadline - deps.now().getTime()));
        start.timer.unref();
      }
    }
    start.firstDone ??= done;
    return start;
  }

  async function checkVanished(id: string, start: MemberStart, at: number) {
    if (stopped || start.counted || start.clean || start.matched || deps.endedByWorker(id) || await deps.alive(id)) return;
    if (stopped || start.counted || start.clean || start.matched || deps.endedByWorker(id)) return;
    const session = deps.sessionOf(id);
    if (!session) return;
    // A done near the deadline still gets both reads before a vanished start counts.
    const observation = turns.get(id)?.observation;
    if (observation?.state === "done" && !observation.finished) start.vanishedAt = at;
    else await recordStartFailure(id, session, start, at, null);
  }

  async function recordStartFailure(id: string, session: LimitSession, start: MemberStart, at: number, workspaceId: string | null) {
    if (stopped || start.counted || start.matched || start.clean) return;
    start.counted = true;
    const key = limitKey(session.agent, session.model);
    let paired: boolean;
    if (deps.startFailures) {
      paired = deps.startFailures.since(key, new Date(at - PAIR_WINDOW_MS).toISOString()) >= 2;
    } else {
      const count = failures.get(key);
      if (count?.cleanAt !== undefined && at <= count.cleanAt) return;
      const previous = count?.failureAt;
      paired = previous !== undefined && Math.abs(at - previous) <= PAIR_WINDOW_MS;
      failures.set(key, { cleanAt: count?.cleanAt, failureAt: Math.max(at, previous ?? at) });
    }
    if (paired) {
      const turn = turns.get(id);
      if (turn) turn.hit = true;
      await recordHit(id, session, workspaceId, null, null, null, false, "start-failure");
    }
  }

  async function inspect(id: string, turn: Turn, observation: Observation, current: () => boolean) {
    if (!current()) return;
    const session = deps.sessionOf(id);
    if (!session) return;
    const start = rememberStart(id, session, observation.at, observation.state === "done" ? observation : undefined);
    const verdict = outcomeVerdict(session.agent, observation.outcome);
    let lines: readonly string[];
    try {
      lines = await (session.surface === "chat" ? deps.readConversation(id) : deps.readScreen(id));
    } catch (error) {
      if (!current()) return;
      turn.readFailed = observation.matchedOrUnreadable = true;
      deps.log(`limits: ${session.surface === "chat" ? "conversation" : "screen"} read: ${String(error)}`);
      lines = [];
    }
    if (!current()) return;
    let owner: LimitMatcher[] = [];
    if (session.projectId && lines.length) {
      try {
        // F16.2 adds this field to the factory schema. The matcher also checks the array at runtime.
        const settings = await deps.ownerSettings(id) as Parameters<typeof ownerLimitMatchers>[0];
        owner = ownerLimitMatchers(settings, session.agent);
      } catch (error) {
        if (current()) deps.log(`limits: settings read: ${String(error)}`);
      }
    }
    if (!current()) return;
    const matchers = owner.length ? [...owner, ...BUILTIN_LIMIT_MATCHERS] : BUILTIN_LIMIT_MATCHERS;
    const match = detectLimit({ agent: session.agent, lines, now: deps.now() }, matchers, deps.log);
    if (match) {
      turn.matched = observation.matchedOrUnreadable = true;
      if (verdict === "match" && start) start.matched = true;
      if (verdict === "log-only") turn.logMatcher ??= { agent: session.agent, id: match.matcherId };
      if (verdict === "match" && !turn.hit && (!turn.lastQuote || turn.revived && (observation.state === "done" || turn.done?.finished))) {
        const fingerprint = `${match.matcherId}:${createHash("sha256").update(match.quote).digest("hex")}`;
        if (fingerprint !== turn.lastQuote || OUTCOME_FIRST_AGENTS.includes(session.agent) && observation.outcome === "failure") {
          turn.hit = true;
          turn.lastQuote = fingerprint;
          const relative = matchers.find((candidate) => candidate.id === match.matcherId)?.reset === "relative";
          await recordHit(id, session, observation.workspaceId, match.matcherId, match.quote, match.resetsAt, relative,
            session.surface === "chat" ? "conversation" : "screen", match.scope, turn);
        }
      }
    }
  }

  async function finishTurn(id: string, turn: Turn, observation: Observation, current: () => boolean) {
    if (!current()) return;
    const session = deps.sessionOf(id);
    if (!session) {
      turns.delete(id);
      return;
    }
    if (observation.state !== "done") return;
    if (turn.logMatcher && outcomeVerdict(turn.logMatcher.agent, observation.outcome) === "log-only") {
      deps.log(`limits: ${turn.logMatcher.agent} outcome ${String(observation.outcome)} matched ${turn.logMatcher.id}`);
    }
    const outcomeFirst = OUTCOME_FIRST_AGENTS.includes(session.agent);
    const start = starts.get(id);
    const age = start ? observation.at - start.createdAt : Infinity;
    const key = limitKey(session.agent, session.model);
    const canBeClean = observation.outcome === "success" || observation.outcome === undefined;
    const clean = canBeClean && !turn.matched && !turn.readFailed;
    // A failed text-only turn can prove the banner is gone without proving the model worked.
    if (!outcomeFirst && !observation.matchedOrUnreadable && (canBeClean || observation.outcome === "failure")) {
      turn.lastQuote = undefined;
    }
    if (clean && (outcomeFirst || age > START_WINDOW_MS)) {
      if (start) start.clean = true;
      if (!deps.startFailures) {
        const count = failures.get(key);
        if (!count?.failureAt || count.failureAt <= observation.at) failures.set(key, { cleanAt: observation.at });
      }
    } else if (!turn.matched && start && start.firstDone === observation && age >= 0 && age <= START_WINDOW_MS
      && outcomeFirst && observation.outcome === "failure") {
      // The outcome still proves a failed start when one of the screens was unreadable.
      await recordStartFailure(id, session, start, observation.at, observation.workspaceId);
    }
    if (start?.vanishedAt !== undefined && !deps.endedByWorker(id)) {
      await recordStartFailure(id, session, start, start.vanishedAt, observation.workspaceId);
    }
    const beganAt = turn.beganAt ?? (session.createdAt ? Date.parse(session.createdAt) : NaN);
    if (clean && outcomeFirst && Number.isFinite(beganAt)) {
      await enqueue(async () => { if (current()) await update(undefined, { key, reason: "worked", beganAt }); });
    }
  }

  let refreshTimer: ReturnType<typeof setTimeout>;
  function scheduleRefresh() {
    refreshTimer = setTimeout(() => void enqueue(async () => {
      if (stopped) return;
      await refresh();
      for (const [id, turn] of turns) {
        if ((!turn.observation || turn.observation.finished) && !deps.sessionOf(id)) {
          turns.delete(id);
          stuck.delete(id);
        }
      }
      const at = deps.now().getTime();
      for (const [key, hitMinute] of hitEventMinutes) if (hitMinute < Math.floor(at / MINUTE_MS)) hitEventMinutes.delete(key);
      for (const [id, start] of starts) if (!start.timer && !deps.sessionOf(id)) starts.delete(id);
      for (const [key, count] of failures) {
        if (Math.max(count.failureAt ?? 0, count.cleanAt ?? 0) < at - PAIR_WINDOW_MS) failures.delete(key);
      }
    }).catch((error) => deps.log(`limits: refresh: ${String(error)}`)).finally(() => {
      if (!stopped) scheduleRefresh();
    }), REFRESH_MS);
    refreshTimer.unref();
  }
  scheduleRefresh();
  void enqueue(async () => { if (!stopped) await refresh(); }).catch((error) => deps.log(`limits: refresh: ${String(error)}`));

  return {
    async observeStatus(payload) {
      const id = payload.terminalId;
      if (!id || stopped) return;
      let turn = turns.get(id);
      const at = deps.now().getTime();
      if (payload.state === "working") {
        const session = deps.sessionOf(id);
        if (session) rememberStart(id, session, at);
        if (turn?.observation) clearTimeout(turn.observation.timer);
        if (turn?.observation || turn?.beganAt === undefined) {
          turn = { beganAt: at, matched: false, hit: false, readFailed: false,
            lastQuote: turn?.lastQuote, revived: true };
          if (!turn.lastQuote && !session) return;
          turns.set(id, turn);
        }
        stuck.delete(id);
        return;
      }
      if (!["done", "blocked", "waiting"].includes(payload.state)) return;
      if (!turn) {
        turn = { beganAt: undefined, matched: false, hit: false, readFailed: false, revived: false };
        turns.set(id, turn);
      }
      const outcome = payload.mainAgent?.outcome ?? undefined;
      // Only done settles the turn; later attention states may still contain new text.
      if (turn.done && (!turn.done.finished || payload.state === "done" || turn.hit)) return;
      if (turn.observation?.state === payload.state && turn.observation.outcome === outcome) return;
      if (turn.observation) clearTimeout(turn.observation.timer);
      const activeTurn = turn;
      const current = () => !stopped && turns.get(id) === activeTurn && activeTurn.observation === observation;
      const observation: Observation = {
        state: payload.state, outcome, workspaceId: payload.workspaceId ?? null, at, finished: false,
        timer: setTimeout(() => {
          void Promise.all([first, inspect(id, activeTurn, observation, current)])
            .then(() => finishTurn(id, activeTurn, observation, current))
            .catch((error) => deps.log(`limits: recheck: ${String(error)}`))
            .finally(() => { observation.finished = true; });
        }, RECHECK_MS),
      };
      observation.timer.unref();
      activeTurn.observation = observation;
      if (payload.state === "done") activeTurn.done = observation;
      const first = inspect(id, activeTurn, observation, current);
      await first;
    },
    onLimitHit(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    isLimited(agent, model) {
      const entry = cache.get(limitKey(agent, model));
      const account = limitAccount(agent, model);
      let expiry = deps.now().toISOString();
      let result: LimitEntry | null = null;
      if (entry) {
        const times = latestTimes(entry);
        const end = expiresAt(times);
        if (end > expiry) {
          expiry = end;
          result = times === entry ? entry : { ...entry, ...times };
        }
      }
      if (account) {
        for (const candidate of cache.values()) {
          if (candidate === entry || !candidate.account || limitAccount(candidate.agent, candidate.model) !== account) continue;
          const end = expiresAt(candidate.account);
          if (end > expiry) {
            expiry = end;
            result = { ...candidate, ...candidate.account };
          }
        }
      }
      return result;
    },
    list() {
      return enqueue(async () => {
        if (!stopped) await refresh();
        const now = deps.now().toISOString();
        const sessions = new Map<string, LimitSessionView[]>();
        for (const [id, value] of stuck) {
          const current = deps.sessionOf(id);
          if (!current || limitKey(current.agent, current.model) !== value.key) continue;
          const group = sessions.get(value.key);
          if (group) group.push(value.session);
          else sessions.set(value.key, [value.session]);
        }
        const limits = [...cache.values()].map((record): LimitView => {
          const { lastHitAt: _, projectId: __, runId: ___, account, ...entry } = record;
          const timing = latestTimes(record);
          const expiry = expiresAt(timing);
          const isActive = expiry > now;
          const scope = account && expiresAt(account) > now ? "account" : "model";
          return { ...entry, since: timing.since, resetsAt: timing.resetsAt, scope, expiresAt: expiry,
            active: isActive, sessions: isActive ? sessions.get(entry.key) ?? [] : [] };
        }).sort((left, right) => left.expiresAt.localeCompare(right.expiresAt));
        return { ok: true, now, limits, builtin: builtinLimitViews(), problem: readProblem ?? writeProblem };
      });
    },
    clear(key, reason) {
      return enqueue(async () => !stopped && (await update(undefined, { key, reason })).cleared);
    },
    stop() {
      stopped = true;
      clearTimeout(refreshTimer);
      for (const turn of turns.values()) if (turn.observation) clearTimeout(turn.observation.timer);
      for (const start of starts.values()) clearTimeout(start.timer);
      turns.clear();
      starts.clear();
      failures.clear();
      stuck.clear();
      listeners.clear();
    },
  };
}
