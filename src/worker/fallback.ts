import type { ModelRef, SwapRecord } from "../shared/collab";
import type { FactorySettings } from "../shared/factory-settings";
import { limitKey, type LimitAgent } from "../shared/limits";
import type { ModelChoice } from "./model-choices";

export const SWAP_STRATEGY: SwapRecord["strategy"] = "lead-reassign";

type Settings = Pick<FactorySettings, "agents" | "fallbacks">;
type Runtime = { agent: string; model?: string | null };
export type LimitLookup = (agent: string, model: string | undefined) => { since: string; resetsAt: string | null } | null;
export type FallbackReason = { key: string; why: "off" | "not-allowed" | "limited" | "tried" | "no-chain" };

export function modelKey(runtime: Runtime): string {
  return limitKey(runtime.agent, runtime.model ?? undefined);
}

export function leadRuntime(lead: { runtime?: ModelRef; team: { lead: Runtime & { effort?: string } } }): ModelRef {
  const { agent, model, effort } = lead.runtime ?? lead.team.lead;
  return { agent, model: model ?? null, effort: effort ?? null };
}

const CLIENT_NAME: Record<LimitAgent, string> = { claude: "Claude", codex: "Codex", gemini: "Gemini", opencode: "OpenCode", omp: "OMP" };

export const NO_FREE_MODEL = "No other model in its chain is free.";

export function limitReason(hit: { agent: LimitAgent; model: string | null; resetsAt: string | null }, label: string | undefined, ask: boolean): string {
  const reset = hit.resetsAt ? `resets ${new Date(hit.resetsAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`
    : "reset time unknown";
  return `${CLIENT_NAME[hit.agent]} · ${label ?? hit.model ?? "default"} hit its usage limit (${reset}). ${ask ? "Your rule is Ask me." : NO_FREE_MODEL}`;
}

export function parseModelKey(key: string): ModelRef {
  const colon = key.indexOf(":");
  const model = key.slice(colon + 1);
  return { agent: key.slice(0, colon), model: model === "default" ? null : model, effort: null };
}

function unavailable(settings: Settings, isLimited: LimitLookup, { agent, model }: ModelRef): "off" | "not-allowed" | "limited" | null {
  const policy = settings.agents[agent];
  if (policy?.on === false) return "off";
  if (policy?.models?.length && !policy.models.includes(model ?? "default")) return "not-allowed";
  return isLimited(agent, model ?? undefined) ? "limited" : null;
}

export function resolveFallback(input: {
  from: SwapRecord["from"];
  settings: Settings;
  isLimited: LimitLookup;
  roleFallback?: { agent: string; model: string };
  tried?: readonly string[];
  choices?: Readonly<Record<string, readonly ModelChoice[]>>;
}): { ok: true; next: ModelRef; tried: string[] } | { ok: false; reasons: FallbackReason[] } {
  const current = modelKey(input.from);
  const chain = input.settings.fallbacks[current] ?? [];
  const combined = input.roleFallback ? [modelKey(input.roleFallback), ...chain] : chain;
  // A queued Jev swap must still be eligible at idle; never substitute a different choice.
  const selected = input.from.selectedFallback;
  const candidates = selected ? combined.filter(key => key === selected) : combined;
  if (!candidates.length) return { ok: false, reasons: [{ key: current, why: "no-chain" }] };

  const tried = [...input.tried ?? []];
  const reasons: FallbackReason[] = [];
  for (const key of candidates) {
    const next = parseModelKey(key);
    const why = key === current || tried.includes(key) ? "tried" : unavailable(input.settings, input.isLimited, next);
    if (!why) {
      const model = input.choices?.[next.agent]?.find((choice) => next.model === null ? choice.isDefault : choice.id === next.model);
      next.effort = input.from.effort && model?.efforts?.includes(input.from.effort)
        ? input.from.effort : input.settings.agents[next.agent]?.defaultEffort ?? null;
      tried.push(key);
      return { ok: true, next, tried };
    }
    reasons.push({ key, why });
    if (!tried.includes(key)) tried.push(key);
  }
  return { ok: false, reasons };
}

export function eligibleModels(settings: Settings, isLimited: LimitLookup): ModelRef[] {
  const keys = new Set<string>();
  for (const [agent, policy] of Object.entries(settings.agents)) {
    for (const model of policy.models) keys.add(modelKey({ agent, model }));
  }
  for (const [key, chain] of Object.entries(settings.fallbacks)) {
    keys.add(key);
    for (const candidate of chain) keys.add(candidate);
  }
  return [...keys].map(parseModelKey).filter((model) => !unavailable(settings, isLimited, model));
}

export function decideOnLimit(policy: FactorySettings["onLimit"], resetsAt: string | null, now: Date,
  key: string, waitedOn: readonly string[]): { kind: "switch" | "ask" } | { kind: "wait"; until: string } {
  if (policy.policy === "ask") return { kind: "ask" };
  if (policy.policy === "wait-or-switch" && resetsAt && !waitedOn.includes(key)) {
    const delay = Date.parse(resetsAt) - now.getTime();
    if (delay > 0 && delay <= policy.waitMaxMinutes * 60_000) return { kind: "wait", until: resetsAt };
  }
  return { kind: "switch" };
}

export function checkAgents(settings: Pick<FactorySettings, "agents">, team: { lead?: Runtime; roles: readonly Runtime[] }): string[] {
  const off = new Set<string>();
  if (team.lead && settings.agents[team.lead.agent]?.on === false) off.add(team.lead.agent);
  for (const { agent } of team.roles) if (settings.agents[agent]?.on === false) off.add(agent);
  return [...off];
}

export type FallbackChainRow = {
  key: string;
  chain: readonly string[];
  usedBy: { file: string; team: string; roles: string[] }[];
  state: { kind: "ok" | "off" } | { kind: "limited"; resetsAt: string | null };
};

type TeamUsage = { file: string; team: string; lead: Runtime; roles: readonly (Runtime & { name: string })[] };

export function chainView(settings: Settings, isLimited: LimitLookup, teams: readonly TeamUsage[]): FallbackChainRow[] {
  return Object.entries(settings.fallbacks).map(([key, chain]) => {
    const { agent, model } = parseModelKey(key);
    const off = settings.agents[agent]?.on === false;
    const limited = off ? null : isLimited(agent, model ?? undefined);
    const usedBy = teams.flatMap((team) => {
      const roles = team.roles.filter((role) => modelKey(role) === key).map((role) => role.name);
      if (modelKey(team.lead) === key) roles.unshift("lead");
      return roles.length ? [{ file: team.file, team: team.team, roles }] : [];
    });
    const state: FallbackChainRow["state"] = off ? { kind: "off" }
      : limited ? { kind: "limited", resetsAt: limited.resetsAt } : { kind: "ok" };
    return { key, chain, usedBy, state };
  });
}

const reasonText: Record<FallbackReason["why"], string> = {
  off: "its agent is turned off", "not-allowed": "the model is not allowed", limited: "it is limited now",
  tried: "it was already tried", "no-chain": "no fallback chain is configured",
};

export function fallbackReasonSentence(reasons: readonly FallbackReason[]): string {
  return reasons.length ? `No fallback model is free: ${reasons.map(({ key, why }) => `${key} (${reasonText[why]})`).join("; ")}.` : "No fallback model is free.";
}
