import type { IntakeSweepResult } from "../../shared/intake";
import type { BlockedIntakeRow, GithubPendingRow, IntakePendingView, IntakeStatus, ManualPendingRow, ProjectIntakeStatus } from "../../shared/views";
import { t } from "../i18n";
import { agoText, holdTime } from "../run/common";
import type { InboxSelector } from "../../shared/inbox-actions";

export function inboxSources(status: IntakeStatus | null) {
  const manual = status?.manual.enabled === true;
  const browse = status?.github.enabled === true;
  const github = browse && status.github.readiness === "ready";
  return {
    manual, browse, github,
    manualReason: manual ? null : t(status ? "inbox.manualOff" : "inbox.sourceUnknown"),
    githubReason: github ? null : status?.github.error?.message || t(!status ? "inbox.sourceUnknown" : browse ? "inbox.githubUnknown" : "inbox.githubOff"),
  };
}

type ProjectTagged = { projectId?: string; projectName?: string };
type Row = (ManualPendingRow | GithubPendingRow) & ProjectTagged;
export type InboxWaitingRow = Row & { key: string; projectId: string; age: string };
export type InboxBlockedRow = BlockedIntakeRow & ProjectTagged & { projectId: string };

export function pendingModel(view: IntakePendingView | null, status: IntakeStatus | ProjectIntakeStatus[] | null, selector: InboxSelector, now: number) {
  const single = "projectId" in selector ? selector.projectId : null;
  const rows: (InboxWaitingRow & { timestamp: number })[] = [];
  const blocked: InboxBlockedRow[] = [];
  const push = (row: Row) => {
    const projectId = single ?? row.projectId;
    if (!projectId) return;
    const at = row.source === "manual" ? row.createdAt : row.labeledAt;
    const timestamp = at ? Date.parse(at) : NaN;
    const identity = row.source === "manual" ? row.requestId : row.number;
    rows.push({ ...row, projectId, key: JSON.stringify([projectId, row.source, identity]),
      age: Number.isFinite(timestamp) && at ? agoText(at, now) : t("inbox.ageUnknown"),
      timestamp: Number.isFinite(timestamp) ? timestamp : -Infinity });
  };
  for (const row of view?.manual ?? []) push(row);
  for (const row of view?.github ?? []) push(row);
  rows.sort((a, b) => b.timestamp - a.timestamp || a.key.localeCompare(b.key));
  for (const row of (view?.blocked ?? []) as (BlockedIntakeRow & ProjectTagged)[]) {
    const projectId = single ?? row.projectId;
    if (projectId) blocked.push({ ...row, projectId, key: JSON.stringify([projectId, row.source, row.key]) });
  }
  const unlisted = (view?.count ?? 0) - rows.length;
  const complete = view !== null && status !== null && !view.githubError;
  return {
    rows, blocked,
    badge: complete && view.count > 0 ? view.count : null,
    partial: view?.githubError ? t("inbox.githubPartial", { error: view.githubError }) : null,
    empty: complete && view.count === 0 && !view.work && rows.length === 0 && blocked.length === 0,
    unlisted: complete && unlisted > 0 ? t("inbox.unlisted", { count: unlisted }) : null,
  };
}

export function sweepReason(code: string): string {
  switch (code) {
    case "paused": case "intake-off": case "busy": return t(`factory.pausedReason.${code}`);
    case "receipt-unwired": return t("inbox.routingNotReady");
    default: return t("inbox.sweepSkipped", { code });
  }
}

export function sweepEstimate(status: IntakeStatus | null, aggregate: boolean, now: number) {
  if (aggregate) return { text: null, reason: null };
  if (!status) return { text: null, reason: t("inbox.timingUnavailable") };
  if (status.paused) return { text: null, reason: sweepReason("paused") };
  if (status.hold?.reason === "quiet-hours") {
    return { text: null, reason: t("factory.pausedReason.quiet-hours", { time: holdTime(status.hold.until) }) };
  }
  if (!status.manual.enabled && !status.github.enabled) return { text: null, reason: sweepReason("intake-off") };
  const interval = status.sweepMinutes;
  if (!status.lastSweepAt) return { text: t("inbox.noLastSweep", { interval }), reason: null };
  const ms = status.nextSweepAt ? Date.parse(status.nextSweepAt) - now : NaN;
  if (!Number.isFinite(ms)) return { text: null, reason: t("inbox.timingUnavailable") };
  if (ms <= 0) return { text: t("inbox.sweepDue", { interval }), reason: null };
  if (ms < 60_000) return { text: t("inbox.sweepUnderMinute", { interval }), reason: null };
  return { text: t("inbox.sweepEstimate", { count: Math.ceil(ms / 60_000), interval }), reason: null };
}

export function sweepMessage(result: IntakeSweepResult) {
  const firstError = result.errors[0];
  return {
    text: result.claimed.length > 0 ? t("inbox.sweepClaimed", { count: result.claimed.length })
      : result.skipped ? sweepReason(result.skipped) : !firstError && result.ran ? t("inbox.sweepNothing") : null,
    error: firstError ? firstError.message || t("inbox.sweepFailed", { code: firstError.code })
      : result.ran || result.skipped || result.claimed.length ? null : t("inbox.sweepUnconfirmed"),
  };
}
