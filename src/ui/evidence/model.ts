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

export function checkRowText({ check, historicalCount, retired, verdict, by }: CheckSummary) {
  const parts = [t("board.evidence.try", { check })];
  parts.push(historicalCount === null ? t("board.evidence.unknown") : screenshots(historicalCount));
  if (verdict) {
    const actor = by === "user" ? t("board.evidence.user") : by === "exit-code" ? t("board.evidence.exitCode") : "";
    parts.push(t(verdict === "passed" ? "board.evidence.passed" : "board.evidence.sentBack") + actor);
  } else if (!retired) parts.push(t("board.evidence.waiting"));
  if (retired) parts.push(t("board.evidence.retired"));
  return parts.join(" · ");
}

export function deletedNote({ deletedOn, deletedPeriod }: Deletion) {
  if (!deletedOn) return null;
  return deletedPeriod ? t("board.evidence.deleted", { date: deletedOn, days: deletedPeriod }) : t("board.evidence.deletedDate", { date: deletedOn });
}
