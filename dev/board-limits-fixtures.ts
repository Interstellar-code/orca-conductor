import type { ApprovalCard, LimitView, LimitsView } from "../src/shared/views";

export const boardLimitsScenarios = [
  "limits-chip", "limits-chips-many", "limits-reset-tomorrow", "limits-reset-unknown", "limits-none", "limits-error",
  "out-of-credits", "agent-off", "held-for-you",
] as const;

const now = "2026-12-08T17:00:00Z";
const since = "2026-12-08T16:55:00Z";
const reset = "2026-12-08T18:00:00Z";
const builtin: LimitsView["builtin"] = {
  claude: [{ id: "claude-usage", text: "You've hit your limit", verified: true, cliVersions: "2.1.1" }],
  codex: [{ id: "codex-usage", text: "You've hit your usage limit", verified: true, cliVersions: "0.130.0" }],
  gemini: [{ id: "gemini-usage", text: "Quota exhausted", verified: false, cliVersions: null }],
  opencode: [], omp: [],
};

function limited(agent: LimitView["agent"], model: string, resetsAt: string | null): LimitView {
  return { key: `${agent}:${model}`, agent, model, since, resetsAt, expiresAt: resetsAt ?? "2026-12-08T17:55:00Z",
    source: "screen", scope: "model", matcherId: null, quote: null, hits: 1, active: true, sessions: [] };
}

export function boardLimitsView(scenario: string): LimitsView {
  const haiku = (at: string | null) => limited("claude", "claude-haiku-5-5", at);
  let limits: LimitView[];
  switch (scenario) {
    case "limits-chip": limits = [haiku(reset)]; break;
    case "limits-chips-many": limits = [
      limited("omp", "anthropic/claude-opus-5-5", null),
      limited("codex", "gpt-5.5-codex", "2026-12-08T19:00:00Z"),
      haiku(reset), limited("gemini", "gemini-3.1-pro-preview", "2026-12-08T20:00:00Z"),
    ]; break;
    case "limits-reset-tomorrow": limits = [haiku("2026-12-09T02:00:00Z")]; break;
    case "limits-reset-unknown": limits = [haiku(null)]; break;
    case "limits-error": return { ok: false, now, limits: [], builtin, problem: "Could not read the limits file." };
    default: limits = [];
  }
  return { ok: true, now, limits, builtin, problem: null };
}

export function limitsApproval(scenario: string): ApprovalCard | null {
  if (scenario !== "out-of-credits" && scenario !== "agent-off" && scenario !== "held-for-you") return null;
  const off = scenario === "agent-off";
  const held = scenario === "held-for-you";
  return {
    id: `${held ? "held" : "escalation"}:limits-52`, kind: held ? "held" : "escalation", revision: since,
    project: { id: "web", name: "web", path: "/fixtures/web" }, where: { workstream: "Development", stage: "Build", text: "Development › Build" },
    item: { id: "I00000052", label: "#52", title: "Keep the factory running overnight" }, title: "#52 Keep the factory running overnight",
    since, waitingSeconds: 300, summary: off ? "Codex is turned off in Settings › Agents, and this stage's team uses it."
      : `Claude · Haiku 5.5 hit its usage limit (resets 18:00). ${held ? "Your rule is Ask me." : "No other model in its chain is free."}`,
    brief: null, plan: null, continuation: null, escalation: held ? null : { reason: off ? "agent-off" : "out-of-credits", round: 1, retry: null, lastFinding: null },
    decision: null, route: null, evidence: null, advice: null, run: null, worktreePath: null, links: [],
    retryModel: held ? "claude:claude-opus-5-5" : null,
    actions: [
      { name: "retry", label: "Retry", enabled: off || held, why: off || held ? null : "No model is free.", needsNote: false },
      { name: "take-over", label: "Take over", enabled: true, why: null, needsNote: false },
    ],
  };
}
