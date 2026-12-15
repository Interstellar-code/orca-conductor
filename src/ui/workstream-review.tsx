import type { WorkstreamImpact } from "../shared/workstream-impact";
import type { createWorkstreamEditApi } from "../worker/workstream-edit";
import { t } from "./i18n";

export const workstreamEditText = (key: string, vars?: Record<string, string | number>) => t(`board.workstreams.edit.${key}`, vars);
type Writer = ReturnType<typeof createWorkstreamEditApi>;
export type WorkstreamResult = Awaited<ReturnType<Writer["saveWorkstream"] | Writer["deleteWorkstream"]>>;
export type WorkstreamApplied = Extract<WorkstreamResult, { ok: true }>;

export function workstreamRefusal(result: Extract<WorkstreamResult, { ok: false }>, file: string): string {
  const text = workstreamEditText;
  if ("code" in result) {
    if (result.code === "stale") return text("previewStale");
    if (result.code === "busy") return text("busy");
    if (result.code === "damaged") return text("damaged", { file });
    if (result.code === "impact-changed") return text("impactChanged");
  }
  if ("problems" in result && result.problems) return result.problems.map(({ text }) => text).join(" ");
  return "message" in result ? result.message : "error" in result ? result.error.message : text("previewFailed");
}

export function ImpactDetails({ impact, kind, name }: { impact: WorkstreamImpact; kind: "save" | "delete"; name: string }) {
  const text = workstreamEditText;
  const count = impact.items.filter(row => row.effect === "returns-to-inbox").length;
  return <>
    {count > 0 && <p>{text(kind === "save" ? "saveImpact" : "previewDeleteCount", { name, count })}</p>}
    {!impact.items.length && <p>{text("previewNoItems")}</p>}
    {impact.items.length > 0 && <ul>{impact.items.map(row => <li key={row.itemId}>
      {row.blockTitle ? text("wasIn", { label: row.label, title: row.title, block: row.blockTitle }) : `${row.label} ${row.title}`}
      {" · "}{text(row.effect === "returns-to-inbox" ? row.takenOver ? "takenOverReturns" : "returnsToInbox"
        : row.effect === "goes-to-resets" ? "goesToResets" : row.effect === "taken-over" ? "takenOver" : "editedBlock")}
    </li>)}</ul>}
    {count > 0 && <p>{text("previewKeepRuns")}</p>}
    {impact.rules.length > 0 && <p>{text("deleteRules", { rules: impact.rules.map(rule => rule.ruleId).join(", ") })}</p>}
    {impact.crossLinks.map(row => <p key={`${row.workstream}/${row.linkId}`}>{text("deleteCrossLink", { workstream: row.workstreamName, block: row.blockTitle })}</p>)}
    {kind === "delete" && <p>{text("deleteKeepCopy")}</p>}
  </>;
}
