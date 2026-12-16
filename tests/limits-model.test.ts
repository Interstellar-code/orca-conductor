import { describe, expect, it } from "vitest";
import { boardLimitsView } from "../dev/board-limits-fixtures";
import type { SwapRecord } from "../src/shared/collab";
import type { LimitView } from "../src/shared/views";
import { readLimits, type LimitMember } from "../src/ui/limits/data";
import { chainRows, limitChips, memberCounter, memberLegend, memberLimitState, modelLabel, resetText, teamLimitState } from "../src/ui/limits/model";

const now = new Date(2026, 11, 8, 14).getTime();
const later = new Date(2026, 11, 8, 15).toISOString();
const tomorrow = new Date(2026, 11, 9, 2).toISOString();
const since = new Date(now - 60_000).toISOString();
const haiku = "claude:claude-haiku-5-5";
const opus = "claude:claude-opus-5-5";
const codex = "codex:gpt-5.5-codex";
const [sample] = boardLimitsView("limits-chip").limits;
const limit = (key = haiku, resetsAt: string | null = later, active = true): LimitView => ({ ...sample, key, resetsAt, active });

const old: LimitMember = { agent: "claude", model: "claude-haiku-5-5", agentId: "before", role: "ui", title: "ui", retired: true };
const next: LimitMember = { ...old, agentId: "after", title: "ui 2", model: "claude-opus-5-5", retired: false, replaces: old.agentId };
const swap: SwapRecord = {
  id: "swap-1", at: since, scope: "member", role: "ui", cause: "limit", source: "screen",
  from: { agent: "claude", model: "claude-haiku-5-5", effort: null }, to: { agent: "claude", model: "claude-opus-5-5", effort: null },
  fromAgentId: old.agentId, toAgentId: next.agentId, resetsAt: later, taskIds: ["T2"], strategy: "replace", outcome: "swapped",
};

const limitsView = boardLimitsView("limits-chip");

describe("limits data", () => {
  it("keeps a successful empty read distinct from an unavailable read", async () => {
    const view = boardLimitsView("limits-none");
    expect(await readLimits(async () => view)).toEqual({ kind: "ready", limits: [], builtin: view.builtin });
    const failure = boardLimitsView("limits-error");
    expect(await readLimits(async () => failure)).toEqual({ kind: "unknown", builtin: failure.builtin });
  });

  it("does not present cached rows as current after a failed read, but keeps built-in phrases", async () => {
    expect(await readLimits(async () => ({ ...limitsView, problem: "Permission denied" }))).toEqual({ kind: "unknown", builtin: limitsView.builtin });
    expect(await readLimits(async () => { throw new Error("Worker unavailable"); })).toEqual({ kind: "unknown" });
  });
});

describe("model limits display", () => {
  it("sorts by recorded reset, leaves unknown last, then caps at three", () => {
    const caps = [limit(codex, null), limit("gemini:flash", tomorrow), limit(haiku), limit(opus, "later-time-unknown")];
    expect(limitChips(caps, now)).toEqual({ chips: [
      { key: haiku, model: "Haiku 5.5", status: "limited · resets 15:00 →" },
      { key: "gemini:flash", model: "Gemini · flash", status: "limited · resets tomorrow 02:00 →" },
      { key: codex, model: "Codex · gpt-5.5-codex", status: "limited · reset unknown →" },
    ], more: "+1 more" });
    expect(limitChips([], now)).toEqual({ chips: [], more: null });
  });

  it("does not clear a recorded reset locally after it passes, or show an inactive unknown reset", () => {
    expect(limitChips([limit(haiku, since, false), limit(codex, null, false)], now).chips).toEqual([
      { key: haiku, model: "Haiku 5.5", status: "limited · reset passed, checking →" },
    ]);
    expect(resetText(later, now)).toBe("resets 15:00");
    expect(resetText(tomorrow, now)).toBe("resets tomorrow 02:00");
    expect(resetText(null, now)).toBe("reset unknown");
    expect(resetText(later, Date.parse(later))).toBe("reset passed, checking");
  });

  it("names the agent on a default model limit even when its reset is unknown", () => {
    expect(limitChips([
      { ...limit("claude:default", null), agent: "claude", model: null },
      { ...limit("codex:default"), agent: "codex", model: null },
    ], now).chips).toEqual([
      { key: "codex:default", model: "Codex · default model", status: "limited · resets 15:00 →" },
      { key: "claude:default", model: "Claude · default model", status: "limited · reset unknown →" },
    ]);
  });

  it("formats qualified models and F10's bare model ids without losing provider names", () => {
    expect(modelLabel(haiku)).toBe("Haiku 5.5");
    expect(modelLabel("claude:haiku-5.5")).toBe("Haiku 5.5");
    expect(modelLabel("opus")).toBe("Opus");
    expect(modelLabel(codex)).toBe("Codex · gpt-5.5-codex");
    expect(modelLabel("omp:anthropic/a:b")).toBe("OMP · anthropic/a:b");
  });

  it("shows the latest applicable blocker for a fallback, not the first record", () => {
    const sixteen = new Date(2026, 11, 8, 16).toISOString();
    const settings = { agents: {}, fallbacks: { [codex]: [opus] } };
    const exact = { ...limit(opus), expiresAt: later };
    const account = { ...limit(haiku, sixteen), scope: "account" as const, expiresAt: sixteen };
    const expired = { ...limit(opus, since, false), expiresAt: since };
    const fallbackStatus = (limits: LimitView[]) => chainRows(settings, limits, new Map(), now)[0].chain[0].now.text;

    expect(fallbackStatus([exact, account])).toBe("limited until 16:00");
    expect(fallbackStatus([account, exact])).toBe("limited until 16:00");
    expect(fallbackStatus([expired, account])).toBe("limited until 16:00");
    expect(fallbackStatus([exact, { ...account, resetsAt: null }])).toBe("limited, reset unknown");
    expect(fallbackStatus([expired])).toBe("limited, reset passed, checking");
    expect(fallbackStatus([])).toBe("available");
  });

  it("keeps chain usage and displays limits, disabled models and unknown state independently", () => {
    const settings = { agents: { codex: { on: false, models: [], defaultEffort: null, atOnce: null, limitPhrases: [] } }, fallbacks: { [haiku]: [codex, opus] } };
    const usedBy = [{ file: "build.team.json", team: "Build", roles: ["ui"] }];
    const usage = new Map([[haiku, usedBy]]);
    const [row] = chainRows(settings, [limit(haiku, null)], usage, now);
    expect(row).toMatchObject({ label: "Haiku 5.5", usedBy, now: { limited: true, text: "limited, reset unknown" }, chain: [
      { key: codex, now: { limited: false, text: "off in Agents" } }, { key: opus, now: { limited: false, text: "available" } },
    ] });
    expect(chainRows(settings, null, usage, now)[0].now).toEqual({ limited: false, text: "Limits unknown" });
    expect(chainRows(settings, [limit()], usage, now)[0].now.text).toBe("limited until 15:00");
    expect(chainRows(settings, [limit(haiku, since, false)], usage, now)[0].now.text).toBe("limited, reset passed, checking");
  });
});

describe("live team and report states", () => {
  it("uses the recorded successor, counts replacements and shows the limit legend", () => {
    const retired = { ...old, replacedBy: next.agentId };
    const active: LimitMember[] = [next, ...["api", "qa", "docs"].map((role) => ({ ...next, agentId: role, role, replaces: undefined }))];
    const members = [retired, ...active];
    const run = { swaps: [swap] };
    expect(memberLimitState(retired, run, members)).toMatchObject({ tone: "limit", text: "out of credits", replaced: true,
      note: "Hit the Haiku 5.5 usage limit (resets 15:00). The fallback chain moved the role to Opus 5.5 as ui 2; its open tasks went with it.",
    });
    expect(memberLimitState(next, run, members)).toMatchObject({ tone: null, replaces: "replaces ui" });
    expect(memberCounter(members, run).text).toBe("Members 4 · 1 replaced");
    expect(memberLegend(members, run).map(({ text }) => text)).toEqual(["working", "idle", "needs you", "replaced", "out of credits"]);
  });

  it("uses the worker's wait record and does not infer a replacement", () => {
    const waiting = { ...old, retired: false };
    const run = { limitWait: [{ agentId: waiting.agentId, modelKey: haiku, until: later }] };
    expect(memberLimitState(waiting, run, [waiting])).toMatchObject({ tone: "limit", note: "Waiting for Haiku 5.5 to reset at 15:00.", replaced: false });
    expect(memberCounter([waiting], run).text).toBe("Members 1");
  });

  it("distinguishes stopping, a return to the lead and retirement with no limit", () => {
    const run = { swaps: [{ ...swap, to: null, toAgentId: null, resetsAt: null, strategy: "lead-reassign", outcome: "lead-reassign" } satisfies SwapRecord] };
    expect(memberLimitState(old, run, [old])).toMatchObject({ note: "Hit the Haiku 5.5 usage limit (reset time unknown). Tasks returned to the lead for reassignment.", replaced: false });
    expect(memberCounter([old], run).replaced).toBe(0);
    const stopping: LimitMember = { ...old, limit: { at: since, resetsAt: later, modelKey: haiku, outcome: "stopping" } };
    expect(memberLimitState(stopping, {}, [stopping]).text).toBe("Out of credits · stopping");
    expect(memberLimitState(old, {}, [old])).toMatchObject({ tone: "replaced", text: "replaced", note: null, replaced: false });
    expect(memberLegend([old], {}).map(({ text }) => text)).not.toContain("out of credits");
  });

  it("only overrides the existing Overview label for limited or credit escalation rows", () => {
    expect(teamLimitState({ state: "limited", item: { resetsAt: later } }, now)).toEqual({ text: "waiting for a reset", reset: "resets 15:00" });
    expect(teamLimitState({ state: "escalated", item: { reason: "out-of-credits" } }, now)).toEqual({ text: "out of credits", reset: null });
    expect(teamLimitState({ state: "escalated", item: { reason: "other" } }, now)).toBeNull();
    expect(teamLimitState({ state: "working", item: { resetsAt: later } }, now)).toBeNull();
  });
});
