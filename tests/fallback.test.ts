import { describe, expect, it } from "vitest";
import { FactorySettingsSchema } from "../src/shared/factory-settings";
import {
  chainView, checkAgents, decideOnLimit, eligibleModels, fallbackReasonSentence, modelKey, parseModelKey, resolveFallback,
} from "../src/worker/fallback";

const now = new Date("2026-06-15T12:00:00.000Z");
const soon = "2026-06-15T12:20:00.000Z";
const from = { agent: "omp", model: "anthropic/opus:fast", effort: "high" };
const noLimits = () => null;

const settings = FactorySettingsSchema.parse({ version: 1,
  agents: { claude: { defaultEffort: "low", models: ["sonnet"] }, codex: { on: false } },
  fallbacks: { "omp:anthropic/opus:fast": ["claude:sonnet", "gemini:default"] },
});

describe("fallback models", () => {
  it("round-trips model ids with colons and represents the default without pinning a model", () => {
    expect(parseModelKey(modelKey(from))).toEqual({ ...from, effort: null });
    expect(parseModelKey("gemini:default")).toEqual({ agent: "gemini", model: null, effort: null });
  });

  it("tries the role override first and keeps effort only when that model lists it", () => {
    const roleFallback = { agent: "gemini", model: "default" };
    const choices = { gemini: [{ id: "gemini-2.5", label: "Gemini", efforts: ["high"], isDefault: true }] };
    expect(resolveFallback({ from, settings, isLimited: noLimits, roleFallback, choices })).toEqual({ ok: true,
      next: { agent: "gemini", model: null, effort: "high" }, tried: ["gemini:default"],
    });
    expect(resolveFallback({ from, settings, isLimited: noLimits, roleFallback: { agent: "codex", model: "default" } })).toEqual({
      ok: true, next: { agent: "claude", model: "sonnet", effort: "low" }, tried: ["codex:default", "claude:sonnet"],
    });
    expect(resolveFallback({ from, settings, isLimited: noLimits, roleFallback })).toMatchObject({ next: { effort: null } });
  });

  it("explains unsuccessful candidates in order without ever returning a previously used model", () => {
    const blocked = FactorySettingsSchema.parse({ version: 1, agents: settings.agents,
      fallbacks: { [modelKey(from)]: ["claude:opus", "gemini:default"] },
    });
    const isLimited = (agent: string) => agent === "gemini" ? { since: now.toISOString(), resetsAt: null } : null;
    expect(resolveFallback({ from, settings: blocked, isLimited, roleFallback: { agent: "codex", model: "default" } })).toEqual({
      ok: false, reasons: [{ key: "codex:default", why: "off" }, { key: "claude:opus", why: "not-allowed" }, { key: "gemini:default", why: "limited" }],
    });
    expect(resolveFallback({ from, settings: blocked, isLimited: noLimits, tried: ["gemini:default"] })).toEqual({
      ok: false, reasons: [{ key: "claude:opus", why: "not-allowed" }, { key: "gemini:default", why: "tried" }],
    });
    const noChain = resolveFallback({ from, settings: { ...settings, fallbacks: {} }, isLimited: noLimits });
    expect(noChain).toEqual({ ok: false, reasons: [{ key: modelKey(from), why: "no-chain" }] });
    if (!noChain.ok) expect(fallbackReasonSentence(noChain.reasons)).toContain("no fallback chain is configured");
    expect(eligibleModels(blocked, isLimited).map(modelKey)).toEqual(["claude:sonnet", modelKey(from)]);
  });

  it("checks every distinct off agent and projects only teams that actually name each model", () => {
    const toView = { ...settings, fallbacks: { ...settings.fallbacks, "codex:default": [], "gemini:default": [] } };
    const roles = [{ name: "review", agent: "codex" }, { name: "build", ...from }];
    const teams = [{ file: "release.team.json", team: "Release", lead: { agent: "codex" }, roles }];
    expect(checkAgents(toView, teams[0])).toEqual(["codex"]);
    expect(chainView(toView, (agent) => agent === "omp" ? { since: now.toISOString(), resetsAt: soon } : null, teams)).toEqual([
      { key: modelKey(from), chain: ["claude:sonnet", "gemini:default"], usedBy: [{ file: "release.team.json", team: "Release", roles: ["build"] }], state: { kind: "limited", resetsAt: soon } },
      { key: "codex:default", chain: [], usedBy: [{ file: "release.team.json", team: "Release", roles: ["lead", "review"] }], state: { kind: "off" } },
      { key: "gemini:default", chain: [], usedBy: [], state: { kind: "ok" } },
    ]);
  });
});

describe("limit policy", () => {
  it.each([
    [soon, [], { kind: "wait", until: soon }],
    ["2026-06-15T12:30:00.000Z", [], { kind: "wait", until: "2026-06-15T12:30:00.000Z" }],
    ["2026-06-15T14:00:00.000Z", [], { kind: "switch" }],
    [now.toISOString(), [], { kind: "switch" }],
    [null, [], { kind: "switch" }],
    [soon, [modelKey(from)], { kind: "switch" }],
  ] as const)("decides for reset %s and waited keys %j", (reset, waited, expected) => {
    expect(decideOnLimit(settings.onLimit, reset, now, modelKey(from), waited)).toEqual(expected);
  });

  it.each(["ask", "switch"] as const)("honors %s even with a known near reset", (policy) => {
    expect(decideOnLimit({ ...settings.onLimit, policy }, soon, now, modelKey(from), [])).toEqual({ kind: policy });
  });
});
