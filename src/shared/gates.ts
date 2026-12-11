import { FactorySettingsSchema, type FactorySettings } from "./factory-settings";
import { qualifiedBlockKey, resolveReworkLimit, type ItemAwaiting, type ItemFlow, type QualifiedBlock, type ReworkContinuation } from "./item-flow";
import type { FlowBlock } from "./workstream-flow";

type GateBlock = Extract<FlowBlock, { kind: "gate" }>;
type GatePurpose = GateBlock["purpose"];
type GateSettings = FactorySettings["gates"];
type ReworkCounts = Pick<ItemFlow, "tries" | "extraRounds">;

export function resolveGateSettings(gates?: Partial<GateSettings>): GateSettings {
  return FactorySettingsSchema.shape.gates.parse(gates);
}

export function gatePurpose(block: FlowBlock): GatePurpose {
  return block.kind === "gate" ? block.purpose : undefined;
}

export function approvalKindFor(purpose: GatePurpose): "plan" | "gate" {
  return purpose === "plan" ? "plan" : "gate";
}

export function gateRequiresApproval(block: GateBlock, settings: GateSettings): boolean {
  return gatePurpose(block) !== "plan" || settings.planApproval;
}

export function reworkState(flow: ReworkCounts | null, target: QualifiedBlock, settings: GateSettings, blockMax?: number, linkMax?: number) {
  const key = qualifiedBlockKey(target);
  const limit = resolveReworkLimit(linkMax, blockMax, settings.reworkLimit);
  const used = flow?.tries[key] ?? 0;
  const extra = flow?.extraRounds[key] ?? 0;
  return { limit, extra, used, nextRound: used + 1, pastLimit: used >= limit };
}

function sameBlock(a: QualifiedBlock, b: QualifiedBlock): boolean {
  return a.workstream === b.workstream && a.block === b.block;
}

export function canFollow(flow: (ReworkCounts & Pick<ItemFlow, "retry">) | null, attempt: ReworkContinuation,
  settings: GateSettings, blockMax?: number, linkMax?: number, by: "owner" | "machine" = "machine"): boolean {
  if (by === "owner") return true;
  const retry = flow?.retry;
  if (retry?.authorized && retry.startBypass) {
    const granted = retry.continuation;
    if (sameBlock(granted.target, attempt.target) && granted.kind === attempt.kind
      && (granted.kind !== "edge" || (attempt.kind === "edge" && granted.linkId === attempt.linkId
        && sameBlock(granted.source, attempt.source)))) return true;
  }
  return !reworkState(flow, attempt.target, settings, blockMax, linkMax).pastLimit;
}

const HOUR_MS = 3_600_000;

function elapsed(at: string, clockFrom: string | null, now: number): number {
  const start = Date.parse(at);
  return now - (clockFrom === null ? start : Math.max(start, Date.parse(clockFrom)));
}

export function gateTimedOut(block: GateBlock, visitAt: string, clockFrom: string | null, now: number): boolean {
  return elapsed(visitAt, clockFrom, now) >= block.timeoutHours * HOUR_MS;
}

export function stageTimedOut(settings: GateSettings, visitAt: string, clockFrom: string | null, now: number): boolean {
  return elapsed(visitAt, clockFrom, now) > settings.escalateAfterHours * HOUR_MS;
}

export function escalationWhy(awaiting: ItemAwaiting, blockLabel?: string): string {
  if (awaiting.code !== "rework-limit" || awaiting.round === undefined || !blockLabel) return awaiting.reason;
  const { round } = awaiting;
  return `${blockLabel} failed ${round} ${round === 1 ? "round" : "rounds"}, the retry limit`;
}

export function roundLabel(round: number, limit: number): string {
  if (round <= limit) return `Round ${round} of ${limit}`;
  const past = round - limit;
  return `Round ${round}, ${past === 1 ? "one" : past === 2 ? "two" : past} past the limit`;
}
