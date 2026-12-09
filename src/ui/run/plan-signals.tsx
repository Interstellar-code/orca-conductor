import type { RunDetail } from "../../shared/views";
import { t } from "../i18n";
import { partyName } from "./common";

export function PlanSignalsPanel({ run }: { run: Pick<RunDetail, "plan" | "signals" | "members"> }) {
  const { plan, signals, members } = run;
  return (
    <section className="r-panel r-plan-signals" aria-label={t("report.planSignals.title")}>
      <h2 className="label">{t("report.planSignals.title")}</h2>
      {plan ? (
        <dl className="grid r-plan-grid" aria-label={t("report.planSignals.provenance")}>
          <div className="card flat"><dt className="tiny muted">{t("report.planSignals.path")}</dt><dd className="mono">{plan.path}</dd></div>
          <div className="card flat"><dt className="tiny muted">{t("report.planSignals.digest")}</dt><dd className="mono" title={plan.digest}>{plan.digest.slice(0, 12)}</dd></div>
          <div className="card flat"><dt className="tiny muted">{t("report.planSignals.phase")}</dt><dd>{plan.phase === null || plan.phases === null ? t("report.planSignals.singlePhase") : t("report.planSignals.phaseOf", { phase: plan.phase, total: plan.phases })}</dd></div>
          <div className="card flat"><dt className="tiny muted">{t("report.planSignals.source")}</dt><dd>{t(plan.source === "lead-draft" ? "report.planSignals.leadDraft" : "report.planSignals.startPlan")}</dd></div>
          <div className="card flat"><dt className="tiny muted">{t("report.planSignals.review")}</dt><dd>{t(plan.review === "required-passed" ? "report.planSignals.reviewPassed" : "report.planSignals.reviewNotRequired")}</dd></div>
        </dl>
      ) : signals && <p className="tiny muted">{t("report.planSignals.nonTemplate")}</p>}
      {signals ? (
        <>
          <dl className="grid r-plan-grid" aria-label={t("report.planSignals.signals")}>
            <div className="card flat"><dt className="tiny muted">{t("report.planSignals.seeded")}</dt><dd>{signals.seeded}</dd></div>
            <div className="card flat"><dt className="tiny muted">{t("report.planSignals.added")}</dt><dd>{t("report.planSignals.addedCounts", signals.added)}</dd></div>
            <div className="card flat"><dt className="tiny muted">{t("report.planSignals.sentBack")}</dt><dd>{t("report.planSignals.sentBackCounts", { total: signals.sentBack, count: signals.sentBackTasks.length })}</dd></div>
            <div className="card flat"><dt className="tiny muted">{t("report.planSignals.planReturns")}</dt><dd>{signals.planReturns}</dd></div>
            <div className="card flat"><dt className="tiny muted">{t("report.planSignals.boardChanges")}</dt><dd>{t("report.planSignals.boardCounts", {
              drops: t("report.planSignals.drops", { count: signals.drops }),
              reassignments: t("report.planSignals.reassignments", { count: signals.reassigns }),
              roleChanges: t("report.planSignals.roleChanges", { count: signals.roleChanges }),
            })}</dd></div>
            <div className="card flat"><dt className="tiny muted">{t("report.planSignals.stalled")}</dt><dd>{signals.stalled.length}</dd></div>
            <div className="card flat"><dt className="tiny muted">{t("report.planSignals.rounds")}</dt><dd>{t("report.planSignals.roundCounts", { entered: signals.roundsEntered, planned: signals.roundsPlanned })}</dd></div>
          </dl>
          {signals.feedback.length > 0 && (
            <details className="r-plan-feedback">
              <summary>{t("report.planSignals.feedback", { count: signals.feedback.length })}</summary>
              {signals.feedback.map((entry, index) => (
                <blockquote key={index}>
                  <div className="tiny muted">{t("report.planSignals.feedbackBy", { task: entry.task, round: entry.round, actor: partyName(entry.by, members) })}</div>
                  <p className="r-plan-feedback-text">{entry.text}</p>
                </blockquote>
              ))}
            </details>
          )}
          {signals.feedbackDropped > 0 && <p className="r-plan-feedback-omitted tiny muted">{t("report.planSignals.feedbackDropped", { count: signals.feedbackDropped })}</p>}
        </>
      ) : <p className="tiny muted">{t("report.planSignals.notRecorded")}</p>}
    </section>
  );
}
