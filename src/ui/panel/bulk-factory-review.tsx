import { useEffect, useRef, useState } from "react";
import type { BulkFactoryResult, BulkFactoryReview } from "../../shared/bulk-factory";
import { BulkFactoryProblems } from "../bulk-factory-problems";
import { t } from "../i18n";
import { Banner, Button, useNow } from "../kit";
import { orca } from "../orca";
import type { PanelScope } from "./tabs";

function ReviewCard({ review, canApprove, busy, answer }: { review: BulkFactoryReview; canApprove: boolean; busy: boolean; answer(approve: boolean): void }) {
  const card = useRef<HTMLElement>(null);
  const seconds = Math.max(0, Math.ceil((review.expiresAt - useNow(1000)) / 1000));
  useEffect(() => { card.current?.scrollIntoView({ block: "nearest" }); }, []);
  if (!busy && !seconds) return null;
  const heading = review.projectId === undefined
    ? (review.action === "pause" ? "board.pause.pauseAll" : "board.pause.resumeAll")
    : (review.action === "pause" ? "board.pause.pause" : "board.pause.resume");
  return <section ref={card} className="card stack bulk-factory-review" aria-label={t("board.pause.review")} aria-busy={busy}>
    <header className="row wrap between">
      <strong>{t(heading)}</strong>
      {!busy && <span className="tiny muted">{t("board.inbox.expires", { seconds })}</span>}
    </header>
    <ul className="stack bulk-factory-projects">
      {review.projects.map(({ projectId, name, root, paused }) => <li key={projectId}>
        <div className="row wrap between"><strong>{name}</strong><span>{t(paused ? "board.header.paused" : "board.header.running")}</span></div>
        <div className="small muted">{root}</div>
      </li>)}
    </ul>
    {!busy && !canApprove && review.projectId !== undefined && <p className="small muted">{t("board.pause.focusProject")}</p>}
    {busy ? <div role="status">{t("board.pause.applying")}</div> : <div className="row wrap">
      <Button onClick={() => answer(false)}>{t("board.pause.decline")}</Button>
      <Button variant="primary" disabled={!canApprove} onClick={() => answer(true)}>{t("board.pause.approve")}</Button>
    </div>}
  </section>;
}

export function BulkFactoryReviewPanel({ scope }: { scope: PanelScope }) {
  const [review, setReview] = useState<BulkFactoryReview | null>(null);
  const [busy, setBusy] = useState(false);
  const answering = useRef(false);
  const [error, setError] = useState<string>();
  const [result, setResult] = useState<BulkFactoryResult | null>(null);
  useEffect(() => {
    const { plugin } = orca();
    let generation = 0;
    const fetchReview = () => {
      const attempt = ++generation;
      const clear = () => { if (attempt === generation && !answering.current) setReview(null); };
      void plugin.request<boolean>("api.bulkFactoryReview", {}).then((exists) => { if (!exists) clear(); }, clear);
    };
    const delivery = plugin.on("bulk-factory-review", (value: BulkFactoryReview) => {
      setResult(null);
      setError(undefined);
      setReview(value);
    });
    const wake = plugin.on("bulk-factory-review-changed", fetchReview);
    fetchReview();
    const timer = setInterval(fetchReview, 10_000);
    return () => { ++generation; delivery.dispose(); wake.dispose(); clearInterval(timer); };
  }, []);

  const canApprove = scope.ready && (scope.allProjects || (review?.projectId !== undefined && review.projectId === scope.projectId));
  const answer = async (approve: boolean) => {
    if (!review || answering.current || (approve && !canApprove)) return;
    answering.current = true;
    setBusy(true);
    try {
      setResult(await orca().plugin.request<BulkFactoryResult | null>("api.answerBulkFactory", { token: review.token, approve }, { timeoutMs: 120_000 }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setReview((current) => current?.token === review.token ? null : current);
      answering.current = false;
      setBusy(false);
    }
  };
  return <>
    {review && <ReviewCard key={review.token} review={review} canApprove={canApprove} busy={busy} answer={answer} />}
    {error && <Banner tone="error">{error}</Banner>}
    {result && <BulkFactoryProblems result={result} catalogChanged={!result.matchingCatalog} />}
  </>;
}
