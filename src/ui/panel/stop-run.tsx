import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { RunView } from "../../shared/views";
import type { StopReview } from "../../worker/board-owner";
import { t } from "../i18n";
import { Banner, Button } from "../kit";
import { call, callOwner, orca } from "../orca";
import { useRunDetail } from "../run/data";
import { ScopeLease, usePolled } from "./use-polled";

const CONFIRM_MS = 6_000;
type RunStatus = Pick<RunView, "id" | "status" | "endReason" | "stopCleanup">;

export const StopAvailability = createContext<boolean | null>(null);

export function useStopEligibility(runId: string | null) {
  const available = useContext(StopAvailability);
  const { value, error } = usePolled(available === true ? runId : null,
    () => orca().plugin.request<true | string>("api.stopEligibility", { runId }),
    10_000, { catchUp: false });
  return { eligible: value === true && !error, reason: error ? t("runs.stop.unavailable") : typeof value === "string" ? value : null };
}

export function StopRunControl({ run, enabled, cleanupEnabled, onSubmitted, refresh, actions }: {
  run: RunStatus; enabled: boolean; cleanupEnabled: boolean; onSubmitted?(): void; refresh(): void; actions?: ReactNode;
}) {
  const lease = useContext(ScopeLease);
  const available = useContext(StopAvailability);
  const [armed, setArmed] = useState(false);
  const deadline = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [readback, setReadback] = useState<RunStatus | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const current = readback?.stopCleanup && !run.stopCleanup ? readback : run.stopCleanup ? run : readback ?? run;
  const unresolvedActive = current.status === "active" && !current.stopCleanup && !uncertain;
  const canStop = available === true && enabled && unresolvedActive;
  const unavailable = available === false && unresolvedActive;
  const summary = current.stopCleanup;
  const stopped = current.status === "closed" && current.endReason === "stopped";
  const canConfirmCleanup = available === true && cleanupEnabled && stopped && summary?.canConfirmCleanup === true;
  const confirmationTargets = canConfirmCleanup ? JSON.stringify(summary.failed) : "";

  function disarm() {
    clearTimeout(timer.current);
    deadline.current = 0;
    setArmed(false);
  }
  useEffect(() => {
    disarm();
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") disarm(); };
    window.addEventListener("keydown", escape);
    window.addEventListener("blur", disarm);
    lease?.addEventListener("abort", disarm);
    return () => {
      clearTimeout(timer.current);
      deadline.current = 0;
      window.removeEventListener("keydown", escape);
      window.removeEventListener("blur", disarm);
      lease?.removeEventListener("abort", disarm);
    };
  }, [lease, canStop, confirmationTargets, run.id]);

  async function check(denied: string | null, ambiguous: boolean) {
    try {
      const detail = await call("runDetail", { runId: run.id });
      if (detail?.id !== run.id) throw new Error("Exact run readback unavailable.");
      setReadback(detail);
      setRefusal(denied);
      setUncertain(!detail.stopCleanup && (ambiguous || detail.endReason === "stopped"));
    } catch {
      setRefusal(denied);
      setUncertain(true);
    } finally {
      locked.current = false;
      setBusy(false);
      refresh();
    }
  }

  async function activate(confirmCleanup: boolean) {
    if (!(confirmCleanup ? canConfirmCleanup : canStop) || lease?.aborted || locked.current) return;
    if (Date.now() >= deadline.current) {
      clearTimeout(timer.current);
      deadline.current = Date.now() + CONFIRM_MS;
      timer.current = setTimeout(disarm, CONFIRM_MS);
      setRefusal(null);
      setArmed(true);
      return;
    }
    locked.current = true;
    disarm();
    setBusy(true);
    if (!confirmCleanup) onSubmitted?.();
    let denied: string | null = null;
    try {
      const result = await callOwner(confirmCleanup ? "confirmStopCleanup" : "stopRun", { runId: run.id });
      if (!result.ok && result.code === "refused") {
        denied = t(confirmCleanup ? "runs.stop.cleanupRefused" : "runs.stop.refused", { error: result.error });
      }
    } catch { /* A lost reply says nothing about the durable operation. */ }
    await check(denied, denied === null);
  }

  const confirmation = (cleanup: boolean) => <div className="row wrap" onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) disarm();
      }} onKeyDown={(event) => {
        if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
      }}><Button variant="danger" size="sm" disabled={busy} onClick={() => void activate(cleanup)}>
        {t(cleanup ? (armed ? "runs.stop.confirmCleanup" : "runs.stop.confirmCleanupButton") : (armed ? "runs.stop.confirm" : "runs.stop.button"))}
      </Button>{armed ? <span className="tiny muted" role="status">{t(cleanup ? "runs.stop.confirmCleanupHint" : "runs.stop.worktreeStays")}</span> : null}</div>;
  return <>
    {actions || canStop || unavailable ? <div className="row wrap">{actions}
      {canStop ? confirmation(false) : null}
      {unavailable ? <><Button variant="danger" size="sm" disabled>{t("runs.stop.button")}</Button>
        <span className="tiny muted">{t("runs.stop.unavailable")}</span></> : null}
    </div> : null}
    {busy ? <span className="small muted" role="status">{t("runs.stop.checking")}</span> : summary ? (
      stopped && !summary.failed.length ? <span className="small ok" role="status">{t("runs.stop.stopped")}</span>
        : <Banner tone="warn"><strong>{t(stopped ? "runs.stop.incomplete" : "runs.stop.pending")}</strong>
          {stopped ? <div>{t("runs.stop.worktreeStays")}</div> : null}
          {summary.failed.length ? <ul>{summary.failed.map(({ kind, name, reason }, index) => <li key={`${kind}:${index}`}>{name}: {reason}</li>)}</ul> : null}
          {canConfirmCleanup ? confirmation(true) : null}
        </Banner>
    ) : uncertain ? <Banner tone="warn" action={<Button size="sm" onClick={() => {
      if (locked.current) return;
      locked.current = true;
      setBusy(true);
      void check(refusal, refusal === null);
    }}>{t("runs.stop.readAgain")}</Button>}>{t("runs.stop.unknown")}</Banner> : null}
    {!busy && refusal ? <Banner tone="error">{refusal}</Banner> : null}
  </>;
}

export function StopReviewCard({ review, enabled, dismiss, refresh }: {
  review: StopReview; enabled: boolean; dismiss(): void; refresh(): void;
}) {
  const detail = useRunDetail(review.runId);
  const run = detail.run?.id === review.runId ? detail.run : null;
  const { eligible, reason } = useStopEligibility(run?.status === "active" ? run.id : null);
  return <section className="card stack" aria-label={t("runs.stop.review")}>
    <div className="row between"><h3 className="h3">{review.title}</h3><Button size="sm" onClick={dismiss}>{t("runs.stop.dismiss")}</Button></div>
    <span className="small muted">{t("runs.stop.reviewTarget", { runId: review.runId, project: review.project })}</span>
    <span className="small mono" style={{ overflowWrap: "anywhere" }}>{review.worktreePath}</span>
    {run ? <StopRunControl run={run} enabled={enabled && eligible && !detail.error && !run.archived}
      cleanupEnabled={enabled && !detail.error && !run.archived} refresh={refresh} /> : null}
    {reason && !run?.stopCleanup ? <span className="small muted">{reason}</span> : null}
    {detail.error ? <Banner tone="error" action={<Button size="sm" onClick={() => void detail.refresh()}>{t("app.retry")}</Button>}>{detail.error}</Banner>
      : detail.loading ? <span role="status">{t("report.loading")}</span>
        : !run || run.status === "closed" && !run.stopCleanup ? <span className="small muted">{t("runs.stop.notAvailable")}</span> : null}
  </section>;
}
