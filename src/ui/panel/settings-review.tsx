import { useEffect, useRef, useState } from "react";
import type { SettingsReview } from "../../shared/settings-review";
import { Banner, Button, useNow } from "../kit";
import { orca } from "../orca";
import type { PanelScope } from "./tabs";

function ReviewCard({ review, scope, answer, busy }: {
  review: SettingsReview; scope: PanelScope; answer(approve: boolean): void; busy: boolean;
}) {
  const seconds = Math.max(0, Math.ceil((review.expiresAt - useNow(1000)) / 1000));
  const matches = scope.ready && !scope.allProjects && scope.projectId === review.projectId;
  const card = useRef<HTMLElement>(null);
  useEffect(() => { card.current?.scrollIntoView({ block: "nearest" }); }, []);
  if (!seconds) return null;
  return <section ref={card} className="card stack inbox-review" aria-label="Review settings change">
    <header className="row wrap between"><strong>Review settings change</strong><span className="tiny muted">Expires in {seconds} s</span></header>
    <div className="small muted" title={review.root}>{review.projectName} · {review.file}</div>
    {review.changes.map((change, index) => <div key={index} className="stack">
      <span>{change.section} › {change.label}</span>
      {change.section === "Commands" ?
        <div className="mono" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          <div className="muted">{change.oldValue}</div><div>→ <strong>{change.newValue}</strong></div>
        </div> : <span><s className="muted">{change.oldValue}</s> → <strong>{change.newValue}</strong></span>}
    </div>)}
    {!matches && <Banner tone="warn">Select This project to review these changes.</Banner>}
    <div className="row wrap">
      <Button disabled={busy} onClick={() => answer(false)}>Decline</Button>
      <Button variant="primary" disabled={busy || !matches} onClick={() => answer(true)}>Confirm save</Button>
    </div>
  </section>;
}

export function SettingsReviewPanel({ scope }: { scope: PanelScope }) {
  const [review, setReview] = useState<SettingsReview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const answering = useRef(false);
  useEffect(() => {
    const { plugin } = orca();
    let generation = 0;
    const fetchReview = () => {
      const current = ++generation;
      const clear = () => { if (generation === current) setReview(null); };
      void plugin.request<boolean>("api.settingsReview", {}).then(exists => { if (!exists) clear(); }, clear);
    };
    const delivery = plugin.on("settings-review", (value: SettingsReview) => { setError(null); setReview(value); });
    const wake = plugin.on("settings-review-changed", fetchReview);
    fetchReview();
    return () => { ++generation; delivery.dispose(); wake.dispose(); };
  }, [scope.ready, scope.allProjects, scope.projectId]);
  const answer = async (approve: boolean) => {
    if (!review || answering.current) return;
    answering.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await orca().plugin.request<{ ok: true } | { ok: false; error: { message: string } } | null>("api.answerSettingsReview", { token: review.token, projectId: review.projectId, approve }, { timeoutMs: 120_000 });
      if (result && !result.ok) setError(result.error.message);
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
    {error && <Banner tone="error">Could not review settings: {error}</Banner>}
  </>;
}
