import { describe, expect, it } from "vitest";
import spike from "../scripts/spike-limits/phrases.json";
import { BUILTIN_LIMIT_MATCHERS } from "../src/shared/limits-phrases.js";
import { detectLimit, LIMIT_AGENTS, limitMatcherSchema } from "../src/shared/limits.js";

const now = new Date("2026-06-15T12:00:00Z");
const counts = [["claude", 4], ["codex", 1], ["gemini", 1], ["opencode", 2], ["omp", 1]] as const;
const accountMatchers = ["claude-session-limit", "claude-weekly-limit", "codex-usage-limit", "omp-account-limit-reset"];

describe("S2 limit samples", () => {
  it.each(counts)("copies %s's %i sources without rephrasing", (agent, count) => {
    const entries = BUILTIN_LIMIT_MATCHERS.filter((entry) => entry.agent === agent);
    expect(entries).toHaveLength(count);
    expect(entries.map((entry) => limitMatcherSchema.parse(entry))).toEqual(spike[agent].map(({ pattern, reset, cliVersions, sourceDate: _, ...entry }) => ({
      ...entry, agent, source: "builtin", match: { pattern }, cliVersions: cliVersions.join(", "),
      scope: accountMatchers.includes(entry.id) ? "account" : "model",
      reset: reset === "clock-time" ? "clock" : reset === "duration" ? "relative" : reset,
    })));
  });

  it.each(BUILTIN_LIMIT_MATCHERS)("$id detects only for $agent", ({ id, agent, sample }) => {
    const lines = [sample];
    expect(detectLimit({ agent, lines, now }, BUILTIN_LIMIT_MATCHERS)).toEqual({
      matcherId: id, source: "builtin", quote: sample, scope: accountMatchers.includes(id) ? "account" : "model",
      resetsAt: id === "omp-account-limit-reset" ? "2026-06-15T14:30:00.000Z" : null,
    });
    for (const other of LIMIT_AGENTS) {
      if (other !== agent) expect(detectLimit({ agent: other, lines, now }, BUILTIN_LIMIT_MATCHERS)).toBeNull();
    }
  });

  it("treats a Codex message naming the model as model-scoped", () => {
    const lines = ["You've hit your usage limit for gpt-5.4. Try again at 14:00 UTC."];
    expect(detectLimit({ agent: "codex", lines, now }, BUILTIN_LIMIT_MATCHERS)).toMatchObject({
      matcherId: "codex-usage-limit", scope: "model", resetsAt: "2026-06-15T14:00:00.000Z",
    });
  });

  it("does not confuse OMP's bare retry banner with a limit", () => {
    expect(detectLimit({ agent: "omp", lines: ["Account usage limit reached"], now }, BUILTIN_LIMIT_MATCHERS)).toBeNull();
  });
});
