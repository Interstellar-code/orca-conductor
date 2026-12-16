import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLimits, readLimitsFile, type LimitHit, type LimitSession, type Limits } from "../src/worker/limits.js";
import { acquireWorkLock } from "../src/worker/work-lock.js";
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
        quote: line,
        resetsAt: null,
      });
    }
  });

  it("uses the lowest matching line and its reset", () => {
    const result = detect(["You've reached your limit; resets 13:00 UTC", "You've reached your limit; resets 15:00 UTC"]);
    expect(result).toEqual({ matcherId: phrase.id, source: "builtin", quote: "You've reached your limit; resets 15:00 UTC", resetsAt: "2026-06-15T15:00:00.000Z" });
  });

  it("prioritizes owner matchers over builtins on the same line", () => {
    const owner: LimitMatcher = { ...phrase, id: "owner:claude:0", source: "owner" };
    expect(detect([phrase.sample], [phrase, owner])?.matcherId).toBe(owner.id);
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

async function fixture(dir?: string) {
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
  const reads: string[] = [];
  const limits = createLimits({
    dir, now: () => new Date(time),
    sessionOf: (id) => sessions.get(id),
    ownerSettings: () => ({}),
    readScreen: async (id) => { reads.push(`screen:${id}`); if (failed.has(id)) throw new Error("read failed"); return screens.get(id) ?? []; },
    readConversation: async (id) => { reads.push(`chat:${id}`); if (failed.has(id)) throw new Error("read failed"); return conversations.get(id) ?? []; },
    appendEvent: (event) => { events.push(event); }, log: (message) => { logs.push(message); },
  });
  instances.push(limits);
  limits.onLimitHit((hit) => { hits.push(hit); });
  const add = (id: string, agent: LimitSession["agent"] = "claude", model = "model", surface: LimitSession["surface"] = "terminal") => {
    sessions.set(id, { agent, model, surface, role: "member", projectId: "project", runId: "run", memberRole: "builder", createdAt: new Date(time - 1000).toISOString() });
  };
  const status = (id: string, state = "done", outcome?: string) => limits.observeStatus({ terminalId: id, state, mainAgent: { outcome } });
  return { dir, limits, sessions, screens, conversations, events, hits, logs, reads, failed, add, status,
    advance: (ms: number) => { time += ms; } };
}

async function recheck(limits: Limits) {
  await vi.advanceTimersByTimeAsync(3000);
  await limits.list(); // Join any filesystem transaction started by the delayed read.
}

describe("worker limit state", () => {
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
      ownerSettings: () => ({}), readScreen: () => pending, readConversation: () => pending,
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
