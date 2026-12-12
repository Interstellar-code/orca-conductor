import type { RunFactory } from "../../shared/views";
import { t } from "../i18n";

const NUMBER_WORDS = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];

function positiveInteger(value: number | null): value is number {
  return value !== null && Number.isInteger(value) && value > 0;
}

export function factoryParts(factory: RunFactory) {
  const item = factory.itemLabel || factory.itemId || null;
  const rowTitle = [item, factory.itemTitle].filter(Boolean).join(" ") || null;
  const where = factory.workstreamName && factory.blockTitle ? `${factory.workstreamName} › ${factory.blockTitle}` : null;
  const checks = factory.waitingOn === "checks" ? t("factory.waitingOnChecks") : null;
  const { round, limit } = factory;
  if (!positiveInteger(round) || !positiveInteger(limit)) {
    return { rowTitle, item, where, checks, round: null, roundKind: null, roundTitle: null };
  }
  const past = round - limit;
  return past > 0 ? {
    rowTitle, item, where, checks,
    round: t("factory.roundPast", { round, count: past, pastWord: NUMBER_WORDS[past] ?? past }),
    roundKind: "past" as const,
    roundTitle: t("factory.roundPastTitle", { limit }),
  } : {
    rowTitle, item, where, checks,
    round: t("factory.round", { round, limit }),
    roundKind: "of" as const,
    roundTitle: t("factory.roundTitle", { limit }),
  };
}
