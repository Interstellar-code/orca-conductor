import type { CardEvidence, CheckSummary, Deletion, Media, ThumbResult } from "./data";

export function screenshots(count: number) {
  return `${count} screenshot${count === 1 ? "" : "s"}`;
}

export function evidenceLine(evidence: CardEvidence | null) {
  if (!evidence) return "No screenshots were recorded for this check.";
  const { total, recording, source } = evidence;
  const clip = recording ? ` and a ${recording.seconds} s recording` : "";
  return `Evidence: ${screenshots(total)}${clip} from the ${source}.`;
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
  const parts = ["UI check", `try ${check}`];
  parts.push(historicalCount === null ? "screenshot count unknown" : screenshots(historicalCount));
  if (verdict) {
    const actor = by === "user" ? " by you" : by === "exit-code" ? " by exit code" : "";
    parts.push((verdict === "passed" ? "passed" : "sent back") + actor);
  } else if (!retired) parts.push("waiting for you");
  if (retired) parts.push("Retired");
  return parts.join(" · ");
}

export function deletedNote({ deletedOn, deletedPeriod }: Deletion) {
  if (!deletedOn) return null;
  return deletedPeriod ? `Deleted on ${deletedOn}: Settings › Archive deletes screenshots after ${deletedPeriod} days.` : `Deleted on ${deletedOn}.`;
}
