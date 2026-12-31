import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLimits, PAIR_WINDOW_MINUTES, readLimitsFile, START_WINDOW_SECONDS, type LimitHit, type LimitSession, type Limits, type StartFailureSource } from "../src/worker/limits.js";
import { acquireWorkLock } from "../src/worker/work-lock.js";
import { resolveFallback } from "../src/worker/fallback.js";
import type { AppendFactoryEventInput } from "../src/shared/work-items.js";
import {
  detectLimit,
  limitKey,
  limitMatcherSchema,
  outcomeVerdict,
  ownerLimitMatchers,
  parseReset,
  type LimitMatcher,
} from "../src/shared/limits.js";
import { BUILTIN_LIMIT_MATCHERS } from "../src/shared/limits-phrases.js";
import { holdWorkLock } from "./held-lock";

const now = new Date("2026-06-15T12:00:00.000Z");
const phrase: LimitMatcher = {
  id: "builtin-phrase",
  agent: "claude",
  source: "builtin",
  match: { phrase: "You've reached your limit" },
  reset: "clock",
  verified: false,
  ref: "test reference",
  sample: "You've reached your limit",
};
const pattern: LimitMatcher = {
  ...phrase,
  id: "builtin-pattern",
  match: { pattern: "you've\\s+reached\\s+your\\s+limit" },
};

function detect(lines: string[], matchers: readonly LimitMatcher[] = [phrase]) {
  return detectLimit({ agent: "claude", lines, now }, matchers);
}

describe("limit matching", () => {
  it("normalizes case, ANSI, box drawing and whitespace for phrases and patterns", () => {
    const line = "\u001b[31m│ YOU’VE   reached\tYOUR limit │\u001b[0m";
    for (const matcher of [phrase, pattern]) {
      expect(detect([line], [matcher])).toEqual({
        matcherId: matcher.id,
        source: "builtin",
        scope: "model",
        quote: line,
        resetsAt: null,
      });
    }
  });

  it("uses the lowest matching line and its reset", () => {
    const result = detect(["You've reached your limit; resets 13:00 UTC", "You've reached your limit; resets 15:00 UTC"]);
    expect(result).toEqual({ matcherId: phrase.id, source: "builtin", scope: "model", quote: "You've reached your limit; resets 15:00 UTC", resetsAt: "2026-06-15T15:00:00.000Z" });
  });

  it("prioritizes owner matchers over builtins on the same line", () => {
    const owner: LimitMatcher = { ...phrase, id: "owner:claude:0", source: "owner", scope: "account" };
    expect(detect([phrase.sample], [phrase, owner])).toMatchObject({ matcherId: owner.id, scope: "model" });
  });

  it("matches apostrophes in either direction, including patterns", () => {
    const curlyPhrase: LimitMatcher = { ...phrase, match: { phrase: "You’ve reached your limit" } };
    const curlyPattern: LimitMatcher = { ...pattern, match: { pattern: "you’ve reached your limit" } };
    expect(detect(["You've reached your limit"], [curlyPhrase])).not.toBeNull();
    expect(detect(["You've reached your limit"], [curlyPattern])).not.toBeNull();
    expect(detect(["You’ve reached your limit"], [pattern])).not.toBeNull();
  });

  it("skips typed prompts but not ordinary quoted output", () => {
    expect(detect(["> You've reached your limit", "$ You've reached your limit"])).toBeNull();
    expect(detect(["The message said: You've reached your limit"])?.matcherId).toBe(phrase.id);
  });

  it("ignores other agents and limits quotes to 200 characters", () => {
    expect(detectLimit({ agent: "codex", lines: [phrase.sample], now }, [phrase])).toBeNull();
    const line = `${phrase.sample} ${"x".repeat(250)}`;
    expect(detect([line])?.quote).toBe(line.slice(0, 200));
  });

  it("drops catastrophic and overlong patterns while accepting the 300-character boundary", () => {
    const withPattern = (value: string): LimitMatcher => ({ ...pattern, match: { pattern: value } });
    expect(detect(["aaaa"], [withPattern("(a+)+")])).toBeNull();
    expect(detect(["a".repeat(301)], [withPattern("a".repeat(301))])).toBeNull();
    expect(detect(["a".repeat(300)], [withPattern("a".repeat(300))])?.matcherId).toBe(pattern.id);
  });
});

describe("reset parsing", () => {
  it("chooses the next local clock occurrence, including across midnight", () => {
    const localNow = new Date(2026, 5, 15, 12, 0);
    expect(parseReset("resets 15:00", "clock", localNow)).toBe(new Date(2026, 5, 15, 15, 0).toISOString());
    expect(parseReset("resets 09:00", "clock", localNow)).toBe(new Date(2026, 5, 16, 9, 0).toISOString());
    expect(parseReset("resets 00:00", "clock", localNow)).toBe(new Date(2026, 5, 16, 0, 0).toISOString());
  });

  it("applies a named zone across daylight-saving transitions", () => {
    expect(parseReset("resets 3:00am [America/New_York]", "clock", new Date("2026-03-08T06:00:00Z"))).toBe("2026-03-08T07:00:00.000Z");
    expect(parseReset("resets 3:00am [America/New_York]", "clock", new Date("2026-11-01T04:00:00Z"))).toBe("2026-11-01T08:00:00.000Z");
  });

  it("parses relative, ISO and no reset formats", () => {
    expect(parseReset("resets in 2h30m", "relative", now)).toBe("2026-06-15T14:30:00.000Z");
    expect(parseReset("resets in 2h", "relative", now)).toBe("2026-06-15T14:00:00.000Z");
    expect(parseReset("resets 2026-06-16T12:00:00Z", "iso", now)).toBe("2026-06-16T12:00:00.000Z");
    expect(parseReset("resets 15:00", "none", now)).toBeNull();
  });

  it("applies readable zones and refuses unreadable zones or weekdays", () => {
    expect(parseReset("resets 3:45pm UTC", "clock", now)).toBe("2026-06-15T15:45:00.000Z");
    expect(parseReset("resets Monday 3:45pm UTC", "clock", now)).toBe("2026-06-15T15:45:00.000Z");
    expect(parseReset("resets 3:45pm XYZ", "clock", now)).toBeNull();
    expect(parseReset("resets Funday 3:45pm UTC", "clock", now)).toBeNull();
  });

  it("rejects absolute times in the past and more than 30 days ahead", () => {
    expect(parseReset("2026-06-15T11:59:00Z", "iso", now)).toBeNull();
    expect(parseReset("2026-07-16T12:00:00Z", "iso", now)).toBeNull();
  });
});

describe("outcome verdict", () => {
  const outcomes = ["success", "failure", "cancellation", "superseded", "interruption", "unconfirmed", undefined] as const;
  for (const agent of ["claude", "codex"] as const) {
    it.each(outcomes)(`${agent}: %s`, (outcome) => {
      expect(outcomeVerdict(agent, outcome)).toBe(outcome === "failure" ? "match" : "log-only");
    });
  }
  for (const agent of ["omp", "gemini", "opencode"] as const) {
    it.each(outcomes)(`${agent}: %s`, (outcome) => {
      expect(outcomeVerdict(agent, outcome)).toBe(outcome === "success" ? "ignore" : "match");
    });
  }
});

describe("matcher configuration", () => {
  it("reads valid owner phrases and ignores short or missing entries", () => {
    expect(ownerLimitMatchers({}, "claude")).toEqual([]);
    const matchers = ownerLimitMatchers({ agents: { claude: { limitPhrases: ["short", "  Account limit reached  ", "x".repeat(121)] } } }, "claude");
    expect(matchers).toHaveLength(1);
    expect(matchers[0]).toMatchObject({ id: "owner:claude:1", agent: "claude", source: "owner", match: { phrase: "Account limit reached" } });
  });

  it("reads only the selected agent's first twenty structurally configured phrases", () => {
    const longest = "x".repeat(120);
    const settings = { agents: {
      claude: { limitPhrases: ["  abcdef  ", ` ${longest} `, ...Array.from({ length: 18 }, (_, i) => `Rate limited ${i}`), "One too many"] },
      omp: { limitPhrases: ["Owner quota exhausted"] },
    } } as const;

    const claude = ownerLimitMatchers(settings, "claude");
    expect(claude).toHaveLength(20);
    expect(claude[0]?.match).toEqual({ phrase: "abcdef" });
    expect(claude[1]?.match).toEqual({ phrase: longest });
    expect(claude[19]).toMatchObject({ id: "owner:claude:19", match: { phrase: "Rate limited 17" } });
    expect(ownerLimitMatchers(settings, "omp")).toMatchObject([
      { id: "owner:omp:0", source: "owner", match: { phrase: "Owner quota exhausted" } },
    ]);
    expect(ownerLimitMatchers(settings, "codex")).toEqual([]);
  });

  it("keeps model keys as launched and uses default when absent", () => {
    expect(limitKey("claude", "haiku")).toBe("claude:haiku");
    expect(limitKey("claude", undefined)).toBe("claude:default");
    expect(limitKey("claude", "claude-haiku-5-5")).not.toBe(limitKey("claude", "haiku"));
  });

  it("requires reference and sample while allowing unverified matchers", () => {
    expect(limitMatcherSchema.safeParse(phrase).success).toBe(true);
    const { sample: _sample, ...withoutSample } = phrase;
    const { ref: _ref, ...withoutRef } = phrase;
    expect(limitMatcherSchema.safeParse(withoutSample).success).toBe(false);
    expect(limitMatcherSchema.safeParse(withoutRef).success).toBe(false);
  });

  it("exports the built-in matcher list", () => {
    expect(Array.isArray(BUILTIN_LIMIT_MATCHERS)).toBe(true);
  });
});

const claudeLine = "You've hit your session limit";
const codexLine = "You've hit your usage limit";
const ompLine = "Anthropic account usage limit reached; resets in 2h30m";
const dirs: string[] = [];
const instances: Limits[] = [];

afterEach(async () => {
  for (const instance of instances.splice(0)) instance.stop();
  vi.useRealTimers();
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function fixture(dir?: string, startFailures?: StartFailureSource, afterAppend?: () => Promise<void>) {
  dir ??= await mkdtemp(join(tmpdir(), "conductor-limits-"));
  if (!dirs.includes(dir)) dirs.push(dir);
  let time = Date.parse("2026-06-15T12:00:00.000Z");
  const sessions = new Map<string, LimitSession>();
  const screens = new Map<string, string[]>();
  const conversations = new Map<string, string[]>();
  const events: AppendFactoryEventInput[] = [];
  const hits: LimitHit[] = [];
  const logs: string[] = [];
  const failed = new Set<string>();
  const gone = new Set<string>();
  const ended = new Set<string>();
  const probes: string[] = [];
  const reads: string[] = [];
  const limits = createLimits({
    dir, now: () => new Date(time), startFailures,
    alive: async (id) => { probes.push(id); return !gone.has(id); }, endedByWorker: (id) => ended.has(id),
    sessionOf: (id) => sessions.get(id),
    ownerSettings: () => ({}),
    readScreen: async (id) => { reads.push(`screen:${id}`); if (failed.has(id)) throw new Error("read failed"); return screens.get(id) ?? []; },
    readConversation: async (id) => { reads.push(`chat:${id}`); if (failed.has(id)) throw new Error("read failed"); return conversations.get(id) ?? []; },
    appendEvent: (event) => { events.push(event); return afterAppend?.(); }, log: (message) => { logs.push(message); },
  });
  instances.push(limits);
  limits.onLimitHit((hit) => { hits.push(hit); });
  const add = (id: string, agent: LimitSession["agent"] = "claude", model = "model", surface: LimitSession["surface"] = "terminal", role: LimitSession["role"] = "member") => {
    sessions.set(id, { agent, model, surface, role, projectId: "project", runId: "run", memberRole: role === "member" ? "builder" : null, createdAt: new Date(time - 1000).toISOString() });
  };
  const status = (id: string, state = "done", outcome?: string) => limits.observeStatus({ terminalId: id, state, mainAgent: { outcome } });
  return { dir, limits, sessions, screens, conversations, events, hits, logs, reads, failed, gone, ended, probes, add, status,
    advance: (ms: number) => { time += ms; } };
}

async function recheck(limits: Limits) {
  await vi.advanceTimersByTimeAsync(3000);
  await limits.list(); // Join any filesystem transaction started by the delayed read.
}

describe("worker limit state", () => {
  it.each([false, true])("isolates account timing from a model hit (account first: %s)", async (accountFirst) => {
    const f = await fixture();
    f.add("session", "claude", "opus");
    f.add("opus", "claude", "opus");
    f.screens.set("session", [`${claudeLine}; resets 13:00 UTC`]);
    f.screens.set("opus", ["You've hit your Opus limit; resets 14:00 UTC"]);
    await f.status(accountFirst ? "session" : "opus", "done", "failure");
    f.advance(60_000);
    await f.status(accountFirst ? "opus" : "session", "done", "failure");
    expect(f.hits.map(({ scope }) => scope)).toEqual(accountFirst ? ["account", "model"] : ["model", "account"]);
    const state = await readLimitsFile(join(f.dir, "limits.json"));
    const since = `2026-06-15T12:0${accountFirst ? "0" : "1"}:00.000Z`;
    expect(state).toMatchObject({ ok: true, limits: [{ account: { since, lastHitAt: since, resetsAt: "2026-06-15T13:00:00.000Z" } }] });
    expect(f.limits.isLimited("claude", "sonnet")).toMatchObject({ since, resetsAt: "2026-06-15T13:00:00.000Z" });
    if (accountFirst) {
      f.advance(59 * 60_000);
      expect(f.limits.isLimited("claude", "sonnet")).toBeNull();
      expect(f.limits.isLimited("claude", "opus")).toMatchObject({ resetsAt: "2026-06-15T14:00:00.000Z" });
      expect((await f.limits.list()).limits[0]).toMatchObject({ scope: "model", resetsAt: "2026-06-15T14:00:00.000Z" });
    }
  });

  it.each([[claudeLine, "codex"], ["You've hit your Opus limit", "claude"]])(
    "chooses the next eligible model after %s", async (line, agent) => {
      const f = await fixture();
      f.add("a", "claude", "opus");
      f.screens.set("a", [line]);
      await f.status("a", "done", "failure");
      expect(resolveFallback({
        from: { agent: "claude", model: "opus", effort: null },
        settings: { agents: {}, fallbacks: { "claude:opus": ["claude:sonnet", "codex:default"] } },
        isLimited: f.limits.isLimited,
      })).toMatchObject({ ok: true, next: { agent } });
    },
  );

  it("uses the last-expiring applicable account or model limit and clears only the named key", async () => {
    const f = await fixture();
    f.add("a", "claude", "opus");
    f.add("b", "claude", "sonnet");
    f.add("c", "claude", "haiku");
    f.screens.set("a", ["You've hit your Opus limit; resets 13:00 UTC"]);
    f.screens.set("b", [`${claudeLine}; resets 14:00 UTC`]);
    f.screens.set("c", [`${claudeLine}; resets 15:00 UTC`]);
    await f.status("a", "done", "failure");
    expect(f.limits.isLimited("claude", "sonnet")).toBeNull();
    await f.status("b", "done", "failure");
    f.advance(60_000);
    await f.status("c", "done", "failure");
    expect(f.limits.isLimited("claude", "opus")).toMatchObject({ since: "2026-06-15T12:01:00.000Z", resetsAt: "2026-06-15T15:00:00.000Z" });
    expect(await f.limits.clear("claude:opus", "worked")).toBe(true);
    expect(f.limits.isLimited("claude", "opus")?.resetsAt).toBe("2026-06-15T15:00:00.000Z");
    expect(await f.limits.clear("claude:haiku", "manual")).toBe(true);
    expect(f.limits.isLimited("claude", "opus")?.resetsAt).toBe("2026-06-15T14:00:00.000Z");
    expect(await f.limits.clear("claude:sonnet", "manual")).toBe(true);
    expect(f.limits.isLimited("claude", "opus")).toBeNull();
  });

  it("shares only a known OMP provider and reads pre-scope entries as model limits", async () => {
    const f = await fixture();
    f.add("known", "omp", "anthropic/opus");
    f.add("unknown", "omp", "unqualified");
    f.screens.set("known", [ompLine]);
    f.screens.set("unknown", [ompLine]);
    await f.status("known");
    await f.status("unknown");
    expect(f.limits.isLimited("omp", "anthropic/sonnet")?.resetsAt).toBe("2026-06-15T14:30:00.000Z");
    expect(f.limits.isLimited("omp", "openai/gpt")).toBeNull();
    expect(f.limits.isLimited("claude", "opus")).toBeNull();
    expect(f.limits.isLimited("omp", "unqualified")).not.toBeNull();
    expect(f.limits.isLimited("omp", undefined)).toBeNull();

    const path = join(f.dir, "limits.json");
    const file = JSON.parse(await readFile(path, "utf8"));
    for (const entry of file.limits) delete entry.account;
    await writeFile(path, JSON.stringify(file));
    expect((await f.limits.list()).limits.every((entry) => entry.scope === "model")).toBe(true);
    expect(f.limits.isLimited("omp", "anthropic/opus")).not.toBeNull();
    expect(f.limits.isLimited("omp", "anthropic/sonnet")).toBeNull();
  });

  it("writes a private strict record, caps quotes and reports separate sessions without event storms", async () => {
    const f = await fixture();
    f.add("one"); f.add("two");
    f.screens.set("one", [claudeLine + " " + "x".repeat(300)]);
    f.screens.set("two", [claudeLine]);
    let called = 0;
    f.limits.onLimitHit(() => { throw new Error("listener broke"); });
    const unsubscribe = f.limits.onLimitHit(() => { called++; });
    await f.status("one", "done", "failure");
    await f.status("one", "done", "failure");
    await f.status("two", "done", "failure");
    unsubscribe();
    expect(f.hits.map((hit) => hit.firstForKey)).toEqual([true, false]);
    expect(called).toBe(2);
    expect(f.logs.some((line) => line.includes("listener broke"))).toBe(true);
    expect(f.events.filter((event) => event.action === "limit-hit")).toHaveLength(1);
    const file = join(f.dir, "limits.json");
    const data = JSON.parse(await readFile(file, "utf8"));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(data).toEqual({ version: 1, limits: [expect.objectContaining({ key: "claude:model", agent: "claude", model: "model", since: "2026-06-15T12:00:00.000Z", lastHitAt: "2026-06-15T12:00:00.000Z", resetsAt: null, source: "screen", matcherId: "claude-session-limit", hits: 2, projectId: "project", runId: "run" })] });
    expect(f.hits[0].quote).toHaveLength(200);
    expect((f.events[0].data?.quote as string)).toHaveLength(200);
    expect((await readLimitsFile(file)).ok).toBe(true);
  });

  it("updates repeats, expires unknown resets and clears expired entries on a write", async () => {
    const f = await fixture(); f.add("a");
    f.screens.set("a", [claudeLine]);
    await f.status("a", "done", "failure");
    f.advance(61_000);
    await f.status("a", "working");
    f.screens.set("a", [claudeLine + " resets 15:00 UTC"]);
    await f.status("a", "done", "failure");
    expect(f.limits.isLimited("claude", "model")).toMatchObject({ hits: 2, resetsAt: "2026-06-15T15:00:00.000Z", lastHitAt: "2026-06-15T12:01:01.000Z" });
    expect(f.events.filter((e) => e.action === "limit-hit")).toHaveLength(2);
    expect(await f.limits.clear("claude:model", "manual")).toBe(true);
    expect(f.events.at(-1)).toMatchObject({ action: "limit-cleared", data: { key: "claude:model", reason: "manual" } });
    f.add("b", "codex", "other"); f.screens.set("b", [codexLine]);
    await f.status("b", "done", "failure");
    f.advance(60 * 60_000);
    expect(f.limits.isLimited("codex", "other")).toBeNull();
    f.add("c", "claude", "third"); f.screens.set("c", [claudeLine]);
    await f.status("c", "done", "failure");
    expect(f.events.filter((e) => e.action === "limit-cleared" && e.data?.reason === "expired")).toHaveLength(1);
    expect((await readLimitsFile(join(f.dir, "limits.json")))).toMatchObject({ ok: true, limits: [{ key: "claude:third" }] });
  });

  it.each([["claude", claudeLine], ["codex", codexLine]] as const)("gates %s phrases on outcome", async (agent, line) => {
    vi.useFakeTimers();
    const f = await fixture();
    for (const outcome of [undefined, "cancellation", "success", "failure"] as const) {
      const id = String(outcome); f.add(id, agent); f.screens.set(id, [line]);
      await f.status(id, "done", outcome); await recheck(f.limits);
    }
    expect(f.hits).toHaveLength(1);
    expect(f.logs.filter((line) => line.includes("matched"))).toHaveLength(3);
  });

  it("checks late-bound chat on the second read and stop cancels or ignores pending reads", async () => {
    vi.useFakeTimers();
    const f = await fixture();
    await f.status("late", "done", "failure");
    f.add("late", "claude", "model", "chat"); f.conversations.set("late", [claudeLine]);
    await recheck(f.limits);
    expect(f.hits).toMatchObject([{ source: "conversation", sessionId: "late" }]);
    expect(f.reads).toEqual(["chat:late"]);
    f.add("stopped"); await f.status("stopped", "done", "failure");
    f.screens.set("stopped", [claudeLine]); f.limits.stop();
    await recheck(f.limits);
    expect(f.hits).toHaveLength(1);
  });

  it("waits for the second read before clearing and detects a late phrase instead", async () => {
    vi.useFakeTimers();
    const f = await fixture(); f.add("hit"); f.screens.set("hit", [claudeLine]);
    await f.status("hit", "done", "failure"); f.advance(1000);
    f.add("late"); await f.status("late", "working"); await f.status("late", "done", "success");
    expect(f.limits.isLimited("claude", "model")).not.toBeNull();
    await recheck(f.limits);
    expect(f.limits.isLimited("claude", "model")).toBeNull();
    expect(f.events.at(-1)).toMatchObject({ action: "limit-cleared", data: { reason: "worked" } });
    f.add("second", "claude", "second"); await f.status("second", "done", "failure");
    f.screens.set("second", [claudeLine]); await recheck(f.limits);
    expect(f.hits.filter((h) => h.sessionId === "second")).toHaveLength(1);
    expect(f.limits.isLimited("claude", "second")).not.toBeNull();
  });

  it.each([
    ["omp", "waiting", undefined, ompLine],
    ["omp", "blocked", undefined, ompLine],
    ["claude", "waiting", "failure", claudeLine],
    ["claude", "blocked", "failure", claudeLine],
  ] as const)("detects a %s limit on %s after both done reads", async (agent, state, outcome, line) => {
    vi.useFakeTimers();
    const f = await fixture(); f.add("late", agent);
    await f.status("late", "working");
    await f.status("late", "done");
    await recheck(f.limits);
    expect(f.reads).toEqual(["screen:late", "screen:late"]);
    expect(f.hits).toEqual([]);
    if (state === "waiting") f.screens.set("late", [line]);
    await f.status("late", state, outcome);
    f.screens.set("late", [line]);
    await recheck(f.limits);
    expect(f.hits).toMatchObject([{ key: `${agent}:model`, quote: line, source: "screen" }]);
  });

  it("settles a pending done once despite attention status and ignores duplicate done after it", async () => {
    vi.useFakeTimers();
    const f = await fixture(); f.add("hit"); f.screens.set("hit", [claudeLine]);
    await f.status("hit", "done", "failure");
    f.advance(1000);
    f.add("done"); await f.status("done", "working");
    await f.status("done", "done", "success");
    await f.status("done", "waiting", "failure");
    expect(f.limits.isLimited("claude", "model")).not.toBeNull();
    await recheck(f.limits);
    expect(f.events.filter((event) => event.action === "limit-cleared")).toMatchObject([{ data: { reason: "worked" } }]);
    expect(f.reads.filter((read) => read === "screen:done")).toHaveLength(2);

    await f.status("done", "blocked");
    await recheck(f.limits);
    f.screens.set("done", [claudeLine]);
    await f.status("done", "done", "success");
    await recheck(f.limits);
    expect(f.reads.filter((read) => read === "screen:done")).toHaveLength(4);
    expect(f.logs.filter((log) => log.includes("matched"))).toEqual([]);
  });

  it.each(["working", "blocked"])("preserves the hit but fences session delivery when %s arrives during the event write", async (state) => {
    vi.useFakeTimers();
    let entered!: () => void;
    let release!: () => void;
    const appending = new Promise<void>((resolve) => { entered = resolve; });
    const resume = new Promise<void>((resolve) => { release = resolve; });
    const f = await fixture(undefined, undefined, () => { entered(); return resume; });
    f.add("hit", "omp"); f.screens.set("hit", [ompLine]);
    const reading = f.status("hit", "waiting");
    await appending;
    try {
      await f.status("hit", state);
    } finally {
      release();
    }
    await reading;

    const stillStuck = state === "blocked";
    expect(await readLimitsFile(join(f.dir, "limits.json"))).toMatchObject({
      ok: true, limits: [{ key: "omp:model", hits: 1, quote: ompLine }],
    });
    expect(f.events).toMatchObject([{ action: "limit-hit", data: { key: "omp:model", sessionId: "hit" } }]);
    expect((await f.limits.list()).limits[0]?.sessions.map(({ sessionId }) => sessionId)).toEqual(stillStuck ? ["hit"] : []);
    expect(f.hits.map(({ sessionId }) => sessionId)).toEqual(stillStuck ? ["hit"] : []);
  });

  it("quiets a done hit through later waiting and blocked states", async () => {
    vi.useFakeTimers();
    const f = await fixture(); f.add("hit", "omp"); f.screens.set("hit", [ompLine]);
    await f.status("hit", "done");
    await recheck(f.limits);
    f.screens.set("hit", [ompLine + " changed"]);
    await f.status("hit", "waiting");
    await f.status("hit", "blocked");
    await recheck(f.limits);
    expect(f.hits).toMatchObject([{ quote: ompLine }]);
    expect(f.limits.isLimited("omp", "model")?.hits).toBe(1);
  });

  it.each(["working", "failure", "cancellation", "unreadable", "old turn"])("does not clear on %s", async (condition) => {
    vi.useFakeTimers();
    const f = await fixture(); f.add("candidate");
    if (condition === "old turn") await f.status("candidate", "working");
    f.advance(1000); f.add("hit"); f.screens.set("hit", [claudeLine]);
    await f.status("hit", "done", "failure"); f.advance(1000);
    if (condition !== "old turn") await f.status("candidate", "working");
    if (condition === "unreadable") f.failed.add("candidate");
    await f.status("candidate", "done", condition === "failure" || condition === "cancellation" ? condition : "success");
    if (condition === "working") await f.status("candidate", "working");
    await recheck(f.limits);
    expect(f.limits.isLimited("claude", "model")).not.toBeNull();
    expect(f.events.some((e) => e.action === "limit-cleared")).toBe(false);
  });

  it.each([
    { between: "blank", outcome: undefined, returns: true },
    { between: "blank after waiting", outcome: undefined, returns: true },
    { between: "blank failure", outcome: "failure", returns: true },
    { between: "blank cancellation", outcome: "cancellation", returns: false },
    { between: "blank interruption", outcome: "interruption", returns: false },
    { between: "unreadable", outcome: undefined, returns: false },
    { between: "interrupted", outcome: undefined, returns: false },
  ])("handles the same OMP quote after a $between turn", async ({ between, outcome, returns }) => {
    vi.useFakeTimers();
    const f = await fixture(); f.add("omp", "omp"); f.screens.set("omp", [ompLine]);
    await f.status("omp", "done");
    await recheck(f.limits);
    await f.status("omp", "working");
    if (between === "blank after waiting") await f.status("omp", "waiting");
    f.screens.set("omp", []);
    if (between === "unreadable") f.failed.add("omp");
    await f.status("omp", "done", outcome);
    f.failed.delete("omp"); // The recheck can succeed, but it does not prove both reads were blank.
    if (between === "interrupted") await f.status("omp", "working");
    await recheck(f.limits);

    f.advance(3 * 60 * 60_000);
    expect(f.limits.isLimited("omp", "model")).toBeNull();
    await f.status("omp", "working");
    f.screens.set("omp", [ompLine]);
    await f.status("omp", "done");
    await recheck(f.limits);
    expect(f.hits.map((hit) => hit.quote)).toEqual(returns ? [ompLine, ompLine] : [ompLine]);
    expect(f.limits.isLimited("omp", "model") !== null).toBe(returns);
  });

  it("deduplicates text-only old screens, accepts changed messages and preserves relative resets across restart", async () => {
    vi.useFakeTimers();
    const f = await fixture(); f.add("omp", "omp"); f.screens.set("omp", [ompLine]);
    await f.status("omp");
    f.advance(60_000); await f.status("omp", "working"); await f.status("omp"); await recheck(f.limits);
    expect(f.hits).toHaveLength(1);
    await f.status("omp", "working"); f.screens.set("omp", [ompLine, ompLine + " new"]); await f.status("omp");
    expect(f.hits).toHaveLength(2);
    const reset = f.limits.isLimited("omp", "model")?.resetsAt;
    await f.status("omp", "working"); f.screens.set("omp", ["Account usage limit reached"]); await f.status("omp"); await recheck(f.limits);
    expect(f.limits.isLimited("omp", "model")).not.toBeNull();
    f.limits.stop();
    const restarted = await fixture(f.dir); restarted.advance(120_000); restarted.add("omp", "omp");
    restarted.screens.set("omp", [ompLine + " new"]); await restarted.status("omp");
    expect(restarted.hits).toHaveLength(1);
    expect(restarted.limits.isLimited("omp", "model")?.resetsAt).toBe(reset);
  });

  it.each([["{", "invalid_json"], ['{"version":1,"limits":[{}]}', "invalid_limits"], ['{"version":2,"limits":[]}', "unsupported_version"]] as const)("reports and handles %s state", async (contents, kind) => {
    const f = await fixture(); const file = join(f.dir, "limits.json");
    await writeFile(file, contents);
    expect(await readLimitsFile(file)).toEqual({ ok: false, kind, path: file });
    f.add("a"); f.screens.set("a", [claudeLine]); await f.status("a", "done", "failure");
    expect(f.limits.isLimited("claude", "model")).not.toBeNull();
    if (kind === "unsupported_version") {
      expect(await readFile(file, "utf8")).toBe(contents);
      expect((await f.limits.list()).problem).toContain(kind);
    } else {
      expect(await readFile(`${file}.bad`, "utf8")).toBe(contents);
      expect(await readLimitsFile(file)).toMatchObject({ ok: true });
    }
  });

  it("rejects duplicate keys, invalid timestamps and unknown fields in the persisted schema", async () => {
    const f = await fixture(); f.add("a"); f.screens.set("a", [claudeLine]);
    await f.status("a", "done", "failure");
    const file = join(f.dir, "limits.json");
    const original = JSON.parse(await readFile(file, "utf8"));
    for (const limits of [
      [original.limits[0], original.limits[0]],
      [{ ...original.limits[0], since: "yesterday" }],
      [{ ...original.limits[0], extra: true }],
    ]) {
      await writeFile(file, JSON.stringify({ version: 1, limits }));
      expect(await readLimitsFile(file)).toMatchObject({ ok: false, kind: "invalid_limits" });
    }
  });

  it("does not write when a screen read resolves after stop", async () => {
    const dir = await mkdtemp(join(tmpdir(), "conductor-limits-")); dirs.push(dir);
    let resolve!: (lines: string[]) => void;
    const pending = new Promise<string[]>((done) => { resolve = done; });
    const events: AppendFactoryEventInput[] = [];
    const limits = createLimits({ dir, now: () => now, sessionOf: () => ({ agent: "claude", model: "model", role: "member", surface: "terminal" }),
      ownerSettings: () => ({}), readScreen: () => pending, readConversation: () => pending, alive: async () => true, endedByWorker: () => false,
      appendEvent: (event) => { events.push(event); }, log: () => {} });
    instances.push(limits);
    const observing = limits.observeStatus({ terminalId: "a", state: "done", mainAgent: { outcome: "failure" } });
    limits.stop(); resolve([claudeLine]); await observing;
    expect(await readLimitsFile(join(dir, "limits.json"))).toEqual({ ok: true, limits: [] });
    expect(events).toEqual([]);
  });

  it("reports unreadable state and retains in-memory hits without overwriting it", async () => {
    const f = await fixture(); const file = join(f.dir, "limits.json");
    await mkdir(file);
    expect(await readLimitsFile(file)).toEqual({ ok: false, kind: "read_failed", path: file });
    f.add("a"); f.screens.set("a", [claudeLine]); await f.status("a", "done", "failure");
    expect(f.limits.isLimited("claude", "model")).not.toBeNull();
    expect((await f.limits.list()).problem).toContain("read_failed");
    expect((await stat(file)).isDirectory()).toBe(true);
    expect((await readdir(f.dir)).filter((name) => name.includes(".tmp"))).toEqual([]);
  });

  it("leaves no staged file if quarantining damaged state fails", async () => {
    const f = await fixture();
    const file = join(f.dir, "limits.json");
    await writeFile(file, "{");
    await mkdir(`${file}.bad`);
    f.add("a"); f.screens.set("a", [claudeLine]); await f.status("a", "done", "failure");
    expect(await readFile(file, "utf8")).toBe("{");
    expect((await readdir(f.dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    expect(f.limits.isLimited("claude", "model")).not.toBeNull();
    expect(f.logs.some((line) => line.includes("not saved"))).toBe(true);
  });

  it("merges concurrent writers and refuses a held lock without writing", async () => {
    const a = await fixture(); const b = await fixture(a.dir);
    a.add("a", "claude", "one"); a.screens.set("a", [claudeLine]);
    b.add("b", "codex", "two"); b.screens.set("b", [codexLine]);
    await Promise.all([a.status("a", "done", "failure"), b.status("b", "done", "failure")]);
    const result = await readLimitsFile(join(a.dir, "limits.json"));
    expect(result.ok && result.limits.map((entry) => entry.key).sort()).toEqual(["claude:one", "codex:two"]);
    const lock = await acquireWorkLock(join(a.dir, "limits-lock"), { stateRoot: a.dir });
    try {
      a.add("c", "claude", "three"); a.screens.set("c", [claudeLine]); await a.status("c", "done", "failure");
      expect(a.limits.isLimited("claude", "three")).not.toBeNull();
      expect((await a.limits.list()).problem).toContain("not saved");
      expect(await readLimitsFile(join(a.dir, "limits.json"))).toEqual(result);
      expect((await readdir(a.dir)).filter((name) => name.includes(".tmp"))).toEqual([]);
    } finally {
      await lock.release();
    }
    a.add("d", "claude", "four"); a.screens.set("d", [claudeLine]); await a.status("d", "done", "failure");
    const retried = await readLimitsFile(join(a.dir, "limits.json"));
    expect(retried.ok && retried.limits.map((entry) => entry.key).sort()).toEqual(["claude:four", "claude:one", "claude:three", "codex:two"]);
  });
});

it("saves a limit after waiting for another save (#326)", async () => {
  const f = await fixture();
  const held = await holdWorkLock(join(f.dir, "limits-lock"), f.dir);
  f.add("a", "claude", "one"); f.screens.set("a", [claudeLine]); await f.status("a", "done", "failure");
  await held.released;
  const saved = await readLimitsFile(join(f.dir, "limits.json"));
  expect(saved.ok && saved.limits.map((entry) => entry.key)).toEqual(["claude:one"]);
});

describe("member start failures", () => {
  const minute = 60_000;
  const startWindow = START_WINDOW_SECONDS * 1000;

  async function failedStart(f: Awaited<ReturnType<typeof fixture>>, id: string, model = "model") {
    f.add(id, "claude", model);
    await f.status(id, "working");
    f.advance(1000);
    await f.status(id, "done", "failure");
    await recheck(f.limits);
  }

  it.each([
    { apart: PAIR_WINDOW_MINUTES - 10, other: "model", limit: true },
    { apart: PAIR_WINDOW_MINUTES + 10, other: "model", limit: false },
    { apart: PAIR_WINDOW_MINUTES - 10, other: "other", limit: false },
  ])("counts a pair $apart minutes apart on separate members ($other)", async ({ apart, other, limit }) => {
    vi.useFakeTimers();
    const f = await fixture();
    await failedStart(f, "first");
    expect(f.hits).toEqual([]);
    f.advance(apart * minute - 1000);
    await failedStart(f, "second", other);
    expect(f.hits).toEqual(limit ? [expect.objectContaining({ sessionId: "second", key: "claude:model", source: "start-failure", resetsAt: null })] : []);
    expect(f.limits.isLimited("claude", "model")?.source ?? null).toBe(limit ? "start-failure" : null);
  });

  it.each(["clean", "working"])("treats a %s report correctly between two failures", async (report) => {
    vi.useFakeTimers();
    const f = await fixture();
    await failedStart(f, "first");
    f.advance(minute);
    f.add("between");
    await f.status("between", "working");
    if (report === "clean") {
      await f.status("between", "done", "success");
      await recheck(f.limits);
    }
    await failedStart(f, "second");
    expect(f.hits.map((hit) => hit.source)).toEqual(report === "clean" ? [] : ["start-failure"]);
  });

  it.each(["immediate", "delayed"])("a phrase on the %s read does not double-count the start", async (timing) => {
    vi.useFakeTimers();
    const f = await fixture();
    f.add("matched");
    await f.status("matched", "working");
    if (timing === "immediate") f.screens.set("matched", [claudeLine]);
    await f.status("matched", "done", "failure");
    f.screens.set("matched", [claudeLine]);
    await recheck(f.limits);
    await failedStart(f, "unmatched");
    expect(f.hits.map((hit) => hit.source)).toEqual(["screen"]);
  });

  it("counts failed outcomes when a screen cannot be read, but not late or superseded first turns", async () => {
    vi.useFakeTimers();
    const f = await fixture();
    f.add("late"); await f.status("late", "working"); f.advance(5 * minute);
    await f.status("late", "done", "failure"); await recheck(f.limits);
    f.add("superseded"); await f.status("superseded", "done", "failure"); await f.status("superseded", "working");
    await recheck(f.limits);
    f.failed.add("unreadable");
    await failedStart(f, "unreadable");
    expect(f.hits).toEqual([]);
    await failedStart(f, "second");
    expect(f.hits.map((hit) => hit.source)).toEqual(["start-failure"]);
  });

  it("counts failed first turns even if the run closes before the second reads", async () => {
    vi.useFakeTimers();
    const f = await fixture();
    for (const id of ["one", "two"]) {
      f.add(id);
      await f.status(id, "working");
      await f.status(id, "done", "failure");
      f.ended.add(id);
      await recheck(f.limits);
    }
    expect(f.hits).toMatchObject([{ sessionId: "two", source: "start-failure" }]);
    f.screens.set("two", [claudeLine]);
    await f.status("two", "waiting", "failure");
    await recheck(f.limits);
    expect(f.hits).toHaveLength(1);
  });

  it("does not count a deferred vanished start if the worker has since ended it", async () => {
    vi.useFakeTimers();
    const f = await fixture();
    for (const id of ["one", "two"]) {
      f.add(id, "omp");
      await f.status(id, "working");
      f.gone.add(id);
    }
    f.advance(startWindow - 2000);
    await vi.advanceTimersByTimeAsync(startWindow - 2000);
    await f.status("two", "done");
    f.advance(1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.probes).toEqual(["one", "two"]);
    f.ended.add("two");
    await recheck(f.limits);
    expect(f.hits).toEqual([]);
  });

  it.each(["gone", "closed", "retired", "run stopped", "run ended"])("treats an early %s OMP member and its no-outcome turn correctly", async (end) => {
    vi.useFakeTimers();
    const f = await fixture();
    f.add("one", "omp"); f.add("two", "omp");
    for (const id of ["one", "two"]) {
      await f.status(id, "working");
      await f.status(id, "done");
      f.gone.add(id);
    }
    if (end !== "gone") f.ended.add("two");
    await recheck(f.limits);
    expect(f.hits).toEqual([]);
    f.advance(startWindow);
    await vi.advanceTimersByTimeAsync(startWindow);
    await f.limits.list();
    expect(f.probes).toEqual(end === "gone" ? ["one", "two"] : ["one"]);
    expect(f.hits.map((hit) => hit.source)).toEqual(end === "gone" ? ["start-failure"] : []);
  });

  it("uses only the supplied count when F8 has records", async () => {
    vi.useFakeTimers();
    const since = vi.fn().mockReturnValue(1);
    const f = await fixture(undefined, { since });
    await failedStart(f, "one");
    await failedStart(f, "two");
    expect(f.hits).toEqual([]);
    expect(since).toHaveBeenNthCalledWith(1, "claude:model", "2026-06-15T11:30:01.000Z");
    since.mockReturnValue(2);
    await failedStart(f, "three", "another");
    f.add("lead", "claude", "lead-model", "terminal", "lead");
    await f.status("lead", "done", "failure"); await recheck(f.limits);
    expect(f.hits).toMatchObject([{ key: "claude:another", source: "start-failure" }, { key: "claude:lead-model", role: "lead", source: "start-failure" }]);
  });
});
