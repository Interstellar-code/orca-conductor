import { useEffect, useRef, useState } from "react";
import type { InboxReview } from "../../shared/board-inbox";
import { t } from "../i18n";
import { Banner, Button, useNow } from "../kit";
import { orca } from "../orca";
import type { PanelScope } from "./tabs";

function description({ command: c }: InboxReview) {
  switch (c.action) {
    case "add": return t(c.fields.openIssue ? "board.inbox.reviewPublish" : "board.inbox.reviewAdd");
    case "resume": return t("board.inbox.reviewResume");
    case "send": return t("board.inbox.reviewSend", { issues: c.numbers.map((n) => "#" + n).join(", ") });
    case "sweep": return t("board.inbox.reviewSweep");
    case "reviewDuplicate": return t(c.decision === "close" ? "board.inbox.reviewClose" : "board.inbox.reviewDismiss",
      { number: c.number, original: c.original });
    case "discardAdd": return t("board.inbox.reviewRelease");
    case "setAsideSend": return t("board.inbox.reviewAside");
    case "acknowledgeSend": return t("board.inbox.reviewAcknowledge");
  }
}

function ReviewCard({ review, scope, answer, busy }: {
  review: InboxReview; scope: PanelScope; answer(approve: boolean): void; busy: boolean;
}) {
  const { command, recovery, expiresAt, root, repository, label } = review;
  const seconds = Math.max(0, Math.ceil((expiresAt - useNow(1000)) / 1000));
  const matches = scope.ready && !scope.allProjects && scope.projectId === command.projectId;
  const fields = command.action === "add" ? command.fields : recovery && "fields" in recovery ? recovery.fields : null;
  const card = useRef<HTMLElement>(null);
  useEffect(() => { card.current?.scrollIntoView({ block: "nearest" }); }, []);
  if (!seconds) return null;
  return <section ref={card} className="card stack inbox-review" aria-label={t("board.inbox.review")}>
    <header className="row wrap between">
      <strong>{t("board.inbox.review")}</strong><span className="tiny muted">{t("board.inbox.expires", { seconds })}</span>
    </header>
    <div className="small muted">{command.projectId} · {root}</div>
    <strong>{description(review)}</strong>
    {repository && <div className="small">{t("board.inbox.reviewTarget", { repository, label })}</div>}
    {fields && <div className="stack">
      <strong>{fields.title}</strong>
      <div style={{ whiteSpace: "pre-wrap", maxHeight: 160, overflow: "auto" }}>{fields.details}</div>
      <div className="small">{fields.kind} · {fields.goesTo ? fields.goesTo.workstream + " / " + fields.goesTo.block : t("inbox.auto")}</div>
    </div>}
    {recovery && "confirmed" in recovery && <div className="small">{[...recovery.confirmed.map((r) => "#" + r.number + " · " + r.result),
      ...recovery.unresolved.map((n) => "#" + n + " · " + t("inbox.sendUnresolved")),
      ...recovery.unsent.map((n) => "#" + n + " · " + t("inbox.sendUnsent"))].join(", ")}</div>}
    <details><summary>{t("board.inbox.reviewData")}</summary>
      <pre style={{ whiteSpace: "pre-wrap", maxHeight: 180, overflow: "auto" }}>{JSON.stringify({ command, recovery }, null, 2)}</pre>
    </details>
    {!matches && <Banner tone="warn">{t("board.inbox.wrongProject")}</Banner>}
    <div className="row wrap">
      <Button disabled={busy} onClick={() => answer(false)}>{t("board.inbox.decline")}</Button>
      <Button variant="primary" disabled={busy || !matches} onClick={() => answer(true)}>{t("board.inbox.confirm")}</Button>
    </div>
  </section>;
}

export function InboxReviewPanel({ scope }: { scope: PanelScope }) {
  const [review, setReview] = useState<InboxReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const answering = useRef(false);
  useEffect(() => {
    const { plugin } = orca();
    let generation = 0;
    const fetchReview = () => {
      const current = ++generation;
      void plugin.request<boolean>("api.inboxReview", {}).then((exists) => {
        if (!exists && generation === current) setReview(null);
      }).catch(() => { if (generation === current) setReview(null); });
    };
    const delivery = plugin.on("inbox-review", (value: InboxReview) => {
      setError(null);
      setReview(value);
    });
    const wake = plugin.on("inbox-review-changed", fetchReview);
    fetchReview();
    const timer = setInterval(fetchReview, 10_000);
    return () => { ++generation; delivery.dispose(); wake.dispose(); clearInterval(timer); };
  }, []);
  const answer = async (approve: boolean) => {
    if (!review || answering.current) return;
    answering.current = true;
    setBusy(true);
    setError(null);
    try {
      await orca().plugin.request("api.answerInbox", { token: review.token, projectId: review.command.projectId, approve }, { timeoutMs: 120_000 });
    } catch (reason) {
      setError(t("board.inbox.reviewError", { error: reason instanceof Error ? reason.message : String(reason) }));
    } finally {
      setReview((current) => current?.token === review.token ? null : current);
      answering.current = false;
      setBusy(false);
    }
  };
  return <>
    {review && <ReviewCard key={review.token} review={review} scope={scope} answer={answer} busy={busy} />}
    {error && <Banner tone="error">{error}</Banner>}
  </>;
}
