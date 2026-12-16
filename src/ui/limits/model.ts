import type { FactorySettings } from "../../shared/factory-settings";
import type { LimitView } from "../../shared/views";
import { t } from "../i18n";
import { memberLimitRecord, modelParts, type ChainUsage, type LimitMember, type LimitRun } from "./data";

const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

export function resetText(resetsAt: string | null | undefined, now: number): string {
  const at = resetsAt ? Date.parse(resetsAt) : NaN;
  if (!Number.isFinite(at)) return t("board.limits.resetUnknown");
  if (at <= now) return t("board.limits.resetPassed");
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  return t(new Date(at).toDateString() === tomorrow.toDateString() ? "board.limits.resetTomorrow" : "board.limits.resets", { time: clock.format(at) });
}

export function modelLabel(key: string): string {
  const { agent, model } = modelParts(key);
  if (agent === "claude" || agent === null) {
    const named = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d+)[.-](\d+)(?:-\d{8})?)?$/i.exec(model);
    if (named) return `${named[1][0].toUpperCase()}${named[1].slice(1).toLowerCase()}${named[2] ? ` ${named[2]}.${named[3]}` : ""}`;
  }
  if (agent === null || agent === "claude") return model;
  const known = t(`skills.agents.${agent}`);
  return `${known === `skills.agents.${agent}` ? agent : known} · ${model}`;
}

const stillShown = (limit: LimitView, now: number) => limit.active || (limit.resetsAt !== null && Date.parse(limit.resetsAt) <= now);
function resetOrder(limit: LimitView): number {
  const at = limit.resetsAt === null ? NaN : Date.parse(limit.resetsAt);
  return Number.isNaN(at) ? Infinity : at;
}

export function limitChips(limits: readonly LimitView[], now: number) {
  const sorted = limits.filter((limit) => stillShown(limit, now)).sort((a, b) => resetOrder(a) - resetOrder(b));
  return {
    chips: sorted.slice(0, 3).map(({ key, resetsAt }) => ({ key, text: t("board.limits.chip", { model: modelLabel(key), reset: resetText(resetsAt, now) }) })),
    more: sorted.length > 3 ? t("board.limits.more", { count: sorted.length - 3 }) : null,
  };
}

export function modelNow(key: string, agents: FactorySettings["agents"], limits: readonly LimitView[] | null, now: number) {
  const { agent, model } = modelParts(key);
  if (agent && agents[agent]?.on === false) return { text: t("board.limits.off"), limited: false };
  if (!limits) return { text: t("board.limits.unknown"), limited: false };
  // Claude, Codex and Gemini share usage by agent account; OMP and OpenCode share it by provider prefix.
  const slash = model.indexOf("/");
  const accountWide = agent === "claude" || agent === "codex" || agent === "gemini";
  const prefix = slash > 0 ? model.slice(0, slash + 1) : null;
  const limit = limits.find((entry) => stillShown(entry, now) && (entry.key === key ||
    (entry.scope === "account" && entry.agent === agent && (accountWide || (prefix && entry.model?.startsWith(prefix))))));
  if (!limit) return { text: t("board.limits.available"), limited: false };
  const reset = limit.resetsAt && Date.parse(limit.resetsAt);
  const text = reset && reset > now ? t("board.limits.limitedUntil", { time: clock.format(reset) })
    : t("board.limits.limitedStatus", { reset: resetText(limit.resetsAt, now) });
  return { text, limited: true };
}

export function chainRows(
  settings: Pick<FactorySettings, "agents" | "fallbacks">,
  limits: readonly LimitView[] | null,
  usedBy: ReadonlyMap<string, ChainUsage>,
  now: number,
) {
  return Object.entries(settings.fallbacks).map(([key, chain]) => ({
    key, label: modelLabel(key), usedBy: usedBy.get(key), now: modelNow(key, settings.agents, limits, now),
    chain: chain.map((fallback) => ({ key: fallback, label: modelLabel(fallback), now: modelNow(fallback, settings.agents, limits, now) })),
  }));
}

export function memberLimitState(member: LimitMember, run: LimitRun, members: readonly LimitMember[]) {
  const { limit, swap, wait } = memberLimitRecord(member, run);
  const outcome = limit?.outcome ?? swap?.outcome;
  const replaced = outcome === "swapped" && !!(member.replacedBy ?? swap?.toAgentId);
  const predecessor = member.replaces && members.find(({ agentId }) => agentId === member.replaces);
  const replaces = predecessor ? t("board.limits.replaces", { name: predecessor.role }) : null;
  if (!limit && swap?.cause !== "limit" && !wait) return {
    tone: member.retired ? "replaced" as const : null, text: member.retired ? t("session.retired") : null, note: null, replaced, replaces,
  };
  const model = modelLabel(limit?.modelKey ?? wait?.modelKey ?? (swap ? `${swap.from.agent}:${swap.from.model ?? "default"}` : member.model ?? "default"));
  const reset = limit?.resetsAt ?? swap?.resetsAt;
  const until = wait?.until ?? reset;
  const note = outcome === "waiting" || wait ? t(until ? "board.limits.memberWaiting" : "board.limits.memberWaitingUnknown", { model, time: until ? clock.format(new Date(until)) : "" })
    : t("board.limits.memberHit", { model, reset: reset ? t("board.limits.resets", { time: clock.format(new Date(reset)) }) : t("board.limits.resetTimeUnknown") });
  const replacementId = member.replacedBy ?? swap?.toAgentId;
  const successor = replacementId ? members.find(({ agentId }) => agentId === replacementId) : undefined;
  const successorModel = successor?.agent && successor.model ? `${successor.agent}:${successor.model}`
    : swap?.to ? `${swap.to.agent}:${swap.to.model ?? "default"}` : null;
  const continuation = replaced && successor && successorModel
    ? t("board.limits.memberMoved", { model: modelLabel(successorModel), name: successor.title })
    : outcome === "lead-reassign" ? t("board.limits.memberReassign") : null;
  return { tone: "limit" as const, text: t(outcome === "stopping" ? "board.limits.memberStopping" : "board.limits.outOfCredits"),
    note: continuation ? `${note} ${continuation}` : note, replaced, replaces };
}

export function memberCounter(members: readonly LimitMember[], run: LimitRun) {
  let active = 0;
  let replaced = 0;
  for (const member of members) {
    if (!member.retired) active++;
    const { limit, swap } = memberLimitRecord(member, run);
    if ((limit?.outcome ?? swap?.outcome) === "swapped" && (member.replacedBy ?? swap?.toAgentId)) replaced++;
  }
  return { active, replaced, text: t(replaced ? "board.limits.membersReplaced" : "board.limits.members", { active, replaced }) };
}

export function memberLegend(members: readonly LimitMember[], run: LimitRun) {
  const limited = members.some((member) => {
    const { limit, swap, wait } = memberLimitRecord(member, run);
    return limit || swap?.cause === "limit" || wait;
  });
  return [
    { tone: "working", text: t("board.limits.working") }, { tone: "idle", text: t("board.limits.idle") },
    { tone: "needs", text: t("board.limits.needs") }, { tone: "replaced", text: t("board.limits.replaced") },
    ...(limited ? [{ tone: "limit", text: t("board.limits.outOfCredits") }] : []),
  ];
}

export function teamLimitState(team: { state: string; item: { reason?: string | null; resetsAt?: string | null } | null }, now: number) {
  if (team.state === "escalated" && team.item?.reason === "out-of-credits") return { text: t("board.limits.outOfCredits"), reset: null };
  if (team.state === "limited") return { text: t("board.limits.teamWaiting"), reset: resetText(team.item?.resetsAt, now) };
  return null;
}
