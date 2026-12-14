import type { ApprovalCounts, MemberPlanRow, MemberPlanRun } from "../../../shared/views";
import { t } from "../../i18n";

export function statTiles(counts: ApprovalCounts) {
  return [
    { value: counts.waitingOnYou, label: t("board.approvals.waitingOnYou"), tone: "warn" },
    { value: counts.waitingOnLeads, label: t("board.approvals.waitingOnLead"), tone: "plans" },
    { value: counts.escalated, label: counts.escalated > 0
      ? t("board.approvals.escalatedPart", { count: counts.waitingOnYou }) : t("board.approvals.escalated"), tone: "bad" },
    { value: counts.approvedToday.byYou + counts.approvedToday.byLeads,
      label: t("board.approvals.approvedToday", counts.approvedToday), tone: "ok" },
  ];
}

export function defaultPlanRun(runs: readonly MemberPlanRun[], pickedId: string | null): MemberPlanRun | null {
  const picked = runs.find((run) => run.runId === pickedId);
  if (picked) return picked;
  let waiting: MemberPlanRun | null = null;
  let oldest = Infinity;
  let recent: MemberPlanRun | null = null;
  let latest = -Infinity;
  for (const run of runs) {
    for (const plan of run.plans) {
      const updatedAt = Date.parse(plan.updatedAt);
      if (plan.status === "pending" && updatedAt < oldest) {
        oldest = updatedAt;
        waiting = run;
      }
      if (updatedAt > latest) {
        latest = updatedAt;
        recent = run;
      }
    }
  }
  return waiting ?? recent ?? runs[0] ?? null;
}

export function sortPlanRuns(runs: readonly MemberPlanRun[]): MemberPlanRun[] {
  return [...runs].sort((a, b) => Number(b.counts.waiting > 0) - Number(a.counts.waiting > 0));
}

export function sortPlans(rows: readonly MemberPlanRow[]): MemberPlanRow[] {
  const order = { pending: 0, rejected: 1, approved: 2 };
  return [...rows].sort((a, b) => order[a.status] - order[b.status] || a.taskId.localeCompare(b.taskId, undefined, { numeric: true }));
}

export function planRunLabel(run: MemberPlanRun): string {
  return [run.team, [run.item?.label, run.title].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
}
