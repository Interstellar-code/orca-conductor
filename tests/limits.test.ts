import { describe, expect, it } from "vitest";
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
