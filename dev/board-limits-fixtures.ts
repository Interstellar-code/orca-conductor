import { FactorySettingsSchema, type FactorySettings } from "../src/shared/factory-settings";
import type { ActivityPage, ActivityQuery, BoardOverviewView } from "../src/shared/board-views";
import type { LimitAgent } from "../src/shared/limits";
import type { ApprovalCard, LimitView, LimitsView } from "../src/shared/views";
import type { ModelChoices } from "../src/worker/model-choices";

export const boardLimitsScenarios = [
  "limits-chip", "limits-chips-many", "limits-reset-tomorrow", "limits-reset-unknown", "limits-none", "limits-error",
  "out-of-credits", "agent-off", "held-for-you",
  "agents", "agents-no-chains", "agents-all-clear", "agents-limits-unknown", "agents-chain-edit", "agents-chain-full",
  "agents-agent-off", "agents-save-fails", "agents-invalid", "agents-phrases", "agents-phrases-add", "agents-models-unlisted", "agents-long-text",
  "team-waiting-reset", "team-out-of-credits", "decisions-stuck", "decisions-stuck-hidden", "moved-row", "moved-row-wait",
] as const;

const now = "2026-12-08T17:00:00Z";
const since = "2026-12-08T16:55:00Z";
const reset = "2026-12-08T18:00:00Z";
const longModel = `anthropic/${"very-long-model-name-".repeat(4)}v5.5-coder`;
const haikuModel = "claude:claude-haiku-5-5";
const sonnetModel = "claude:claude-sonnet-5-5";
const opusModel = "claude:claude-opus-5-5";
const codexModel = "codex:gpt-5.5-codex";
const limitEscalationId = "escalation:limits-52";
const rows: Record<LimitAgent, readonly (readonly [string, string])[]> = {
  claude: [["claude-fable-5-2", "Fable 5.2"], ["claude-opus-5-5", "Opus 5.5"], ["claude-sonnet-5-5", "Sonnet 5.5"], ["claude-haiku-5-5", "Haiku 5.5"]],
  codex: [["gpt-5.5-codex", "gpt-5.5-codex"], ["gpt-5.5", "gpt-5.5"]],
  gemini: [["gemini-2.5-pro", "gemini-2.5-pro"]],
  opencode: [["zai/glm-5.3", "GLM 5.3"]],
  omp: [["kimi/k3", "Kimi K3"]],
};

export function boardAgentModels(scenario: string, agent: string): ModelChoices {
  const suggested = rows[agent as LimitAgent] ?? [];
  if (scenario === "agents-models-unlisted" && agent === "opencode") return { source: "builtin", models: [], listing: true };
  const names = scenario === "agents-long-text" && agent === "omp" ? [...suggested, [longModel, longModel] as const] : suggested;
  const efforts = agent === "claude" || agent === "codex" ? ["low", "medium", "high", "xhigh", "max"] : [];
  return { source: "orca", models: names.map(([id, label], index) => ({ id, label, isDefault: index === 0, efforts })), listing: false };
}

export function boardAgentSettings(scenario: string, base: FactorySettings): FactorySettings {
  if (!scenario.startsWith("agents") || scenario === "agents-no-chains") return base;
  return FactorySettingsSchema.parse({
    ...base,
    agents: {
      claude: { defaultEffort: "medium", limitPhrases: ["Usage limit reached; try again later"] },
      codex: { on: scenario !== "agents-agent-off", defaultEffort: "medium" },
      ...(scenario === "agents-models-unlisted" ? { opencode: { models: ["zai/glm-5.3"] } } : {}),
    },
    fallbacks: {
      [haikuModel]: scenario === "agents-chain-full" ? [sonnetModel, opusModel] : [sonnetModel],
      [sonnetModel]: [opusModel, "gemini:gemini-2.5-pro"],
      [codexModel]: [haikuModel],
      ...(scenario === "agents-long-text" ? { [`omp:${longModel}`]: [opusModel] } : {}),
    },
    onLimit: { ...base.onLimit, ...(scenario === "agents" ? { waitMaxMinutes: 45 } : {}) },
  });
}

export function boardLimitTeams(scenario: string, view: BoardOverviewView) {
  if (scenario !== "team-waiting-reset" && scenario !== "team-out-of-credits") return view.groups;
  const waiting = scenario === "team-waiting-reset";
  return view.groups.map(group => group.id !== "development" ? group : {
    ...group, teams: group.teams.map(team => team.name !== "plan-build" || !team.item ? team : {
      ...team, state: waiting ? "limited" as const : "escalated" as const,
      item: { ...team.item, label: "#52", title: "Dark mode for the settings page", ...(waiting ? {
        resetsAt: reset, go: { to: "run" as const, id: "first" },
      } : { reason: "out-of-credits" as const, go: { to: "approvals" as const, id: limitEscalationId } }) },
    }),
  });
}

export function boardLimitActivity(scenario: string, input: ActivityQuery): ActivityPage | undefined {
  if (scenario !== "moved-row" && scenario !== "moved-row-wait") return undefined;
  const waiting = scenario === "moved-row-wait";
  const item = { id: "W000052", label: "#52", title: "Dark mode for the settings page" };
  const inScope = (!input.itemId || input.itemId === item.id) && (!input.filter || input.filter === "all" || input.filter === "conductor");
  return {
    rows: !inScope || input.limit === 0 || input.before ? [] : [{
      id: "2026-12-000099", kind: "conductor", filter: "conductor", actor: "conductor", at: since,
      text: waiting ? "ui is waiting for Claude · Haiku 5.5 to reset" : "Moved ui from Claude · Haiku 5.5 to Claude · Sonnet 5.5",
      meta: waiting ? "#52 · waiting, resets 18:00" : "#52 · usage limit, resets 18:00 · fallback chain",
      itemId: item.id, itemLabel: item.label, runId: "first", target: { tab: "runs", run: "first" },
    }],
    count: input.itemId ? Number(inScope) : null, item: input.itemId === item.id ? item : null, nextBefore: null,
  };
}

export function boardChainRows(settings: FactorySettings) {
  return Object.entries(settings.fallbacks).map(([key, chain]) => ({
    key, chain, state: { kind: "ok" } as const, usedBy: key === haikuModel
      ? [{ file: ".conductor/teams/ui-polish.team.json", team: "ui-polish", roles: ["designer"] }] : [],
  }));
}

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
    case "limits-chip":
    case "agents":
    case "agents-chain-edit":
    case "agents-chain-full":
    case "agents-long-text":
      limits = [haiku(reset)];
      break;
    case "limits-chips-many": limits = [
      limited("omp", "anthropic/claude-opus-5-5", null),
      limited("codex", "gpt-5.5-codex", "2026-12-08T19:00:00Z"),
      haiku(reset), limited("gemini", "gemini-3.1-pro-preview", "2026-12-08T20:00:00Z"),
    ]; break;
    case "limits-reset-tomorrow": limits = [haiku("2026-12-09T02:00:00Z")]; break;
    case "limits-reset-unknown": limits = [haiku(null)]; break;
    case "limits-error":
    case "agents-limits-unknown":
      return { ok: false, now, limits: [], builtin, problem: "Could not read the limits file." };
    default: limits = [];
  }
  return { ok: true, now, limits, builtin, problem: null };
}

export function limitsApproval(scenario: string): ApprovalCard | null {
  if (scenario !== "out-of-credits" && scenario !== "team-out-of-credits" && scenario !== "agent-off" && scenario !== "held-for-you") return null;
  const off = scenario === "agent-off";
  const held = scenario === "held-for-you";
  return {
    id: held ? "held:limits-52" : limitEscalationId, kind: held ? "held" : "escalation", revision: since,
    project: { id: "web", name: "web", path: "/fixtures/web" }, where: { workstream: "Development", stage: "Build", text: "Development › Build" },
    item: { id: "I00000052", label: "#52", title: "Keep the factory running overnight" }, title: "#52 Keep the factory running overnight",
    since, waitingSeconds: 300, summary: off ? "Codex is turned off in Settings › Agents, and this stage's team uses it."
      : `Claude · Haiku 5.5 hit its usage limit (resets 18:00). ${held ? "Your rule is Ask me." : "No model in the chain is free. Earliest reset 18:00."}`,
    brief: null, plan: null, continuation: null, escalation: held ? null : { reason: off ? "agent-off" : "out-of-credits", round: 1, retry: null, lastFinding: null },
    decision: null, route: null, evidence: null, advice: null, run: null, worktreePath: null, links: [],
    retryModel: held ? "claude:claude-opus-5-5" : null,
    actions: [
      ...(off || held ? [{ name: "retry" as const, label: "Retry", enabled: true, why: null, needsNote: false }] : []),
      { name: "take-over", label: "Take over", enabled: true, why: null, needsNote: false },
    ],
  };
}
