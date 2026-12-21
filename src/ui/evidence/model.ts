import type { CardEvidence, CheckSummary, Deletion, Media, ThumbResult } from "./data";
import { t } from "../i18n";

export function screenshots(count: number) {
  return t("board.evidence.shots", { count });
}

export function evidenceLine(evidence: CardEvidence | null) {
  if (!evidence) return t("board.evidence.empty");
  const { total, recording, source } = evidence;
  const clip = recording ? t("board.evidence.clip", { seconds: recording.seconds }) : "";
  return t("board.evidence.line", { shots: screenshots(total), clip, source });
}

export function visibleShots({ items, total }: Media) {
  const shots = items.slice(0, 3);
  return { shots, more: Math.max(0, total - shots.length) };
}

export function thumbState(result: ThumbResult | null) {
  if (!result) return "loading";
  if (!result.ok) return result.reason === "missing" ? "missing" : "retry";
  return result.dataUrl ? "ready" : "retry";
}

export function checkRowParts({ check, historicalCount, retired, verdict, by }: CheckSummary) {
  return {
    title: t("board.evidence.try", { check }),
    count: historicalCount === null ? t("board.evidence.unknown") : screenshots(historicalCount),
    state: verdict ? t(verdict === "passed" ? "board.evidence.passed" : "board.evidence.sentBack")
      : retired ? t("board.evidence.retired") : t("board.evidence.waiting"),
    actor: verdict && by === "user" ? t("board.evidence.user") : verdict && by === "exit-code" ? t("board.evidence.exitCode") : "",
    history: retired && verdict ? t("board.evidence.retired") : "",
  };
}

export function checkRowText(check: CheckSummary) {
  const { title, count, state, actor, history } = checkRowParts(check);
  return [title, count, state + actor, history].filter(Boolean).join(" · ");
}

export function deletedNote({ deletedOn, deletedPeriod }: Deletion) {
  if (!deletedOn) return null;
  return deletedPeriod ? t("board.evidence.deleted", { date: deletedOn, days: deletedPeriod }) : t("board.evidence.deletedDate", { date: deletedOn });
}
