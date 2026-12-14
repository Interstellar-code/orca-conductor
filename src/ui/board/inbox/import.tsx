import { useState, type ReactNode } from "react";
import type { IntakeStatus } from "../../../shared/views";
import { sameInboxTarget, type InboxTarget } from "../../../shared/inbox-actions";
import { t } from "../../i18n";
import { Banner, Badge, Button, Empty, Field, FilterPills, Icon, Spinner, useNow } from "../../kit";
import { agoText } from "../../run/common";
import { useInboxImport } from "../../panel/inbox-import";
import { request } from "./bridge";

const filters = ["not-in", "in", "all"] as const;
const filterCopy = { "not-in": "notIn", in: "in", all: "all" } as const;
const emptyCopy = { "not-in": "emptyNotIn", in: "emptyIn", all: "emptyAll" } as const;
type Selection = { target: InboxTarget; numbers: readonly number[] };
type Group = "selected" | "unsent" | "failed";
const labelTones = new Map([
  ["bug", "var(--bad)"], ["enhancement", "var(--c-tasks)"], ["documentation", "var(--c-brief)"],
  ["chore", "var(--c-split)"], ["cleanup", "var(--warn)"], ["factory", "var(--ok)"],
]);
function retrySelection(groups: readonly Selection[], target: InboxTarget | null) {
  return groups.find((group) => sameInboxTarget(group.target, target)) ?? null;
}

interface ImportProps {
  projectId: string;
  status: IntakeStatus | null;
  target: InboxTarget | null;
  settingsError: string | null;
  onStatus(status: IntakeStatus | null): void;
  refresh(): void;
  footerExtra?: ReactNode;
}

export function InboxImport({ projectId, status, target, settingsError, onStatus, refresh, footerExtra }: ImportProps) {
  const now = useNow();
  const [confirmClose, setConfirmClose] = useState<{ target: InboxTarget; number: number; original: number } | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const { actions, session, view, source, browse, state, staleQuery, loading, retry } = useInboxImport(projectId, status, target, onStatus, true);
  const issues = state?.result;
  const shown = !staleQuery || state?.error ? issues?.issues ?? [] : [];
  const activeConfirm = confirmClose && target && sameInboxTarget(confirmClose.target, target)
    && shown.some((issue) => issue.number === confirmClose.number && issue.duplicate?.number === confirmClose.original) ? confirmClose : null;
  const count = view.selected?.numbers.length ?? 0;
  const summary = view.summary;
  const ready = actions.enabled && view.hydrated && view.storage && !view.busy && !summary && source.github && !!target && !!issues
    && sameInboxTarget(target, issues) && !state?.error && !settingsError && !reviewing && !activeConfirm;
  const canSend = (selection: Selection | null) => ready && selection !== null && sameInboxTarget(selection.target, target);
  const failed = retrySelection(view.failed, target);
  const unsent = retrySelection(view.unsent, target);
  const send = (kind: Group) => {
    const selection = kind === "selected" ? view.selected : kind === "failed" ? failed : unsent;
    if (target && canSend(selection)) void session.send(kind, target).then(refresh);
  };
  const review = async (number: number, original: number, decision: "dismiss" | "close") => {
    if (!target || !issues || !sameInboxTarget(target, issues) || reviewing || view.busy || !!summary || !!discoveryError) return;
    const reviewTarget = target;
    setReviewing(true);
    setReviewError(null);
    try {
      await request<{ ok: true }>({ action: "reviewDuplicate", projectId, target: reviewTarget, number, original, decision });
      const selected = session.snapshot().selected;
      if (decision === "close" && selected && sameInboxTarget(selected.target, reviewTarget) && selected.numbers.includes(number)) {
        session.toggle(reviewTarget, number, false);
      }
      setConfirmClose(null);
      refresh();
    } catch (error) {
      setConfirmClose(null);
      refresh();
      setReviewError(t("board.inbox.duplicateError", { error: error instanceof Error ? error.message : String(error) }));
    } finally {
      setReviewing(false);
    }
  };
  const formatNumbers = (numbers: number[]) => numbers.map((number) => `#${number}`).join(", ");
  const discoveryError = state?.error || settingsError;
  const reason = !actions.enabled ? t("inbox.liveDenied") : !view.storage && view.hydrated ? t("inbox.storageUnavailable")
    : !source.github ? source.githubReason : issues && target && !sameInboxTarget(issues, target) ? t("inbox.targetChanged") : null;
  return (
    <section className="card stack inbox-card" aria-label={t("board.inbox.githubTitle")}>
      <header className="row wrap between board-inbox-github">
        <div className="row"><span className="tile"><Icon name="github" /></span>
          <div><h3>{t("board.inbox.githubTitle")}</h3><p className="tiny muted">{t("board.inbox.githubIntro")}</p></div>
        </div>
        {(issues?.repository ?? target?.repository) && <Badge>{issues?.repository ?? target?.repository}</Badge>}
      </header>
      <div className="row wrap between board-inbox-tools">
        {issues && browse ? <div role="group" aria-label={t("inbox.filters")} className="inbox-filters">
          <FilterPills value={view.filter} options={filters.map((value) => ({ value, label: `${t(`inbox.${filterCopy[value]}`)} (${issues.counts[filterCopy[value]]})` }))}
            onChange={(filter) => session.preferences({ filter })} />
        </div> : null}
        <Field label={t("inbox.search")}><input className="input" type="search" placeholder={t("board.inbox.searchPlaceholder")} value={view.search} disabled={!browse}
          onChange={(event) => session.preferences({ search: event.target.value })} /></Field>
      </div>
      {discoveryError ? <Banner tone="error" action={<Button onClick={() => { refresh(); retry(); }}>{t("inbox.retry")}</Button>}>{discoveryError}</Banner> : null}
      {reviewError ? <Banner tone="error">{reviewError}</Banner> : null}
      {loading ? <p className="row tiny muted" role="status"><Spinner />{t("inbox.loading")}</p> : null}
      {browse && issues && shown.length > 0 ? <ul className="stack inbox-issues">
        {shown.map((issue) => {
          const detail = issue.state === "next-sweep" ? t("inbox.nextSweep") : issue.item?.stage ? t("inbox.inStage", { stage: issue.item.stage }) : t("inbox.in");
          const selected = !!view.selected && sameInboxTarget(view.selected.target, issues) && view.selected.numbers.includes(issue.number);
          const confirming = !!activeConfirm && sameInboxTarget(activeConfirm.target, issues) && activeConfirm.number === issue.number
            && activeConfirm.original === issue.duplicate?.number;
          const label = <><span className="inbox-issue-number">#{issue.number}</span><span className="inbox-issue-copy">
            <strong>{issue.title}</strong><span className="tiny muted">{issue.author ? `${issue.author} · ` : ""}{agoText(issue.createdAt, now)}</span>
          </span></>;
          return <li key={issue.number} className={`inbox-issue${selected ? " selected" : ""}`}>
            <div className="row inbox-issue-row">
              {issue.state === "not-in-factory" ? <label className="row grow">
                <input type="checkbox" checked={selected}
                  disabled={!view.hydrated || !view.storage || view.busy || reviewing || !!activeConfirm || !!summary || !!discoveryError} onChange={(event) => session.toggle(issues, issue.number, event.target.checked)} />
                {label}
              </label> : <><span className="row grow">{label}</span><Badge>{detail}</Badge></>}
              <span className="row wrap inbox-issue-labels">{issue.labels.map((label) => <Badge key={label} tone={labelTones.get(label.toLowerCase())}>{label}</Badge>)}</span>
            </div>
            {issue.duplicate ? <div className="inbox-duplicate">
              <span>{t("board.inbox.duplicate", { number: issue.duplicate.number, title: issue.duplicate.title, score: issue.duplicate.score })}</span>
              {confirming ? <div className="row wrap" role="group" aria-label={t("board.inbox.duplicateConfirm", { number: issue.number, original: issue.duplicate.number })}>
                <span>{t("board.inbox.duplicateConfirm", { number: issue.number, original: issue.duplicate.number })}</span>
                <Button disabled={reviewing} onClick={() => setConfirmClose(null)}>{t("board.inbox.duplicateCancel")}</Button>
                <Button disabled={reviewing} onClick={() => void review(issue.number, issue.duplicate!.number, "close")}>{t("board.inbox.duplicateConfirmClose", { number: issue.number })}</Button>
              </div> : <div className="row wrap">
                <Button disabled={!ready} onClick={() => void review(issue.number, issue.duplicate!.number, "dismiss")}>{t("board.inbox.duplicateDismiss")}</Button>
                <Button disabled={!ready} onClick={() => setConfirmClose({ target: issues, number: issue.number, original: issue.duplicate!.number })}>{t("board.inbox.duplicateClose")}</Button>
              </div>}
            </div> : null}
          </li>;
        })}
      </ul> : !loading && browse && issues && !discoveryError && !staleQuery ? <Empty>{t(view.search.trim() ? "inbox.noMatches" : `inbox.${emptyCopy[view.filter]}`)}</Empty> : null}
      {!discoveryError && !staleQuery && !view.search.trim() && issues && shown.length < issues.counts[filterCopy[view.filter]]
        ? <p className="tiny muted">{t("inbox.showingIssues", { shown: shown.length, count: issues.counts[filterCopy[view.filter]] })}</p> : null}
      {reason ? <p className="tiny muted">{reason}</p> : null}
      {view.error ? <Banner tone="error" action={<Button onClick={() => { refresh(); retry(); void session.check(); }}>{t("inbox.retry")}</Button>}>{view.error}</Banner> : null}
      {summary ? <div className="stack">
        <h3 className="h2">{t("inbox.sendSummary")}</h3>
        {summary.error ? <Banner tone="error">{summary.error}</Banner> : null}
        <ul className="inbox-issues">{summary.confirmed.map((row) => <li key={row.number}>#{row.number} · {t(`inbox.sendResult.${row.result}`, row.result === "error" ? { error: row.error } : {})}</li>)}</ul>
        {summary.unresolved.length ? <p>{t("inbox.sendUnresolved")}: {formatNumbers(summary.unresolved)}</p> : null}
        {summary.unsent.length ? <p>{t("inbox.sendUnsent")}: {formatNumbers(summary.unsent)}</p> : null}
        {summary.unresolved.length > 0 && <p className="small muted">{t("board.inbox.setAsideHelp")}</p>}
        <div className="row wrap">
          {summary.unresolved.length && summary.batchId ? <Button disabled={view.busy} onClick={() => void session.setAside().then(refresh)}>{t("board.inbox.setAside")}</Button> : null}
          {summary.unresolved.length ? <Button disabled={view.busy} onClick={() => void session.check()}>{t("inbox.checkStatus")}</Button> : null}
          <Button disabled={view.busy || summary.unresolved.length > 0} onClick={() => void session.acknowledge()}>{t("inbox.acknowledge")}</Button>
        </div>
      </div> : null}
      {!summary && (view.failed.length > 0 || view.unsent.length > 0) ? <div className="row wrap">
        {view.failed.length ? <Button disabled={!canSend(failed)} onClick={() => send("failed")}>{t("inbox.sendRetry")}</Button> : null}
        {view.unsent.length ? <Button disabled={!canSend(unsent)} onClick={() => send("unsent")}>{t("inbox.sendTail")}</Button> : null}
      </div> : null}
      <footer className="row wrap between">
        <p className="tiny muted">{t("inbox.selected", { count })}</p>
        {footerExtra}
        <Button variant="primary" disabled={!canSend(view.selected)} onClick={() => send("selected")}>{view.busy ? t("inbox.sending") : t("board.inbox.send", { count })}</Button>
      </footer>
    </section>
  );
}
