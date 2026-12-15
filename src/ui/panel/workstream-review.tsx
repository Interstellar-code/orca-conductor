import { useEffect, useRef, useState } from "react";
import type { WorkstreamReview } from "../../shared/workstream-review";
import { t } from "../i18n";
import { Banner, Button, useNow } from "../kit";
import { orca } from "../orca";
import { ImpactDetails, workstreamEditText as text, workstreamRefusal, type WorkstreamResult } from "../workstream-review";
import type { PanelScope } from "./tabs";

function ReviewCard({ review, scope, answer, busy }: {
  review: WorkstreamReview; scope: PanelScope; answer(approve: boolean): void; busy: boolean;
}) {
  const { command, root, name, file, expiresAt, impact } = review;
  const seconds = Math.max(0, Math.ceil((expiresAt - useNow(1000)) / 1000));
  const matches = scope.ready && !scope.allProjects && scope.projectId === command.projectId;
  const card = useRef<HTMLElement>(null);
  useEffect(() => { card.current?.scrollIntoView({ block: "nearest" }); }, []);
  if (!seconds) return null;
  return <section ref={card} className="card stack inbox-review" aria-label={text("reviewTitle")}>
    <header className="row wrap between">
      <strong>{text("reviewTitle")}</strong><span className="tiny muted">{t("board.inbox.expires", { seconds })}</span>
    </header>
    <div className="small muted">{root} · {file}</div>
    <strong>{text(command.kind === "save" ? "reviewSave" : "reviewDelete", { name })}</strong>
    <ImpactDetails impact={impact} kind={command.kind} name={name} />
    {command.kind === "save" && <details><summary>{text("reviewDraft")}</summary>
      <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 180, overflow: "auto" }}>{JSON.stringify(command.flow, null, 2)}</pre>
    </details>}
    {!matches && <Banner tone="warn">{text("reviewScope")}</Banner>}
    <div className="row wrap">
      <Button disabled={busy} onClick={() => answer(false)}>{t("board.inbox.decline")}</Button>
      <Button variant="primary" disabled={busy || !matches} onClick={() => answer(true)}>{text(command.kind === "save" ? "confirmSave" : "confirmDelete")}</Button>
    </div>
  </section>;
}

export function WorkstreamReviewPanel({ scope }: { scope: PanelScope }) {
  const [review, setReview] = useState<WorkstreamReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const answering = useRef(false);
  useEffect(() => {
    const { plugin } = orca();
    let generation = 0;
    const fetchReview = () => {
      const current = ++generation;
      const clear = () => { if (generation === current) setReview(null); };
      void plugin.request<boolean>("api.workstreamReview", {}).then(exists => { if (!exists) clear(); }, clear);
    };
    const delivery = plugin.on("workstream-review", (value: WorkstreamReview) => { setError(null); setReview(value); });
    const wake = plugin.on("workstream-review-changed", fetchReview);
    fetchReview();
    return () => { ++generation; delivery.dispose(); wake.dispose(); };
  }, [scope.ready, scope.allProjects, scope.projectId]);

  const answer = async (approve: boolean) => {
    if (!review || answering.current) return;
    answering.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await orca().plugin.request<WorkstreamResult | null>("api.answerWorkstream", {
        token: review.token, projectId: review.command.projectId, approve,
      }, { timeoutMs: 120_000 });
      if (result && !result.ok) setError(workstreamRefusal(result, review.file));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setReview(current => current?.token === review.token ? null : current);
      answering.current = false;
      setBusy(false);
    }
  };
  return <>
    {review && <ReviewCard key={review.token} review={review} scope={scope} answer={answer} busy={busy} />}
    {error && <Banner tone="error">{text("reviewError", { error })}</Banner>}
  </>;
}
