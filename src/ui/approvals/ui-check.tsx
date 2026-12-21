import { useEffect, useState } from "react";
import type { ApprovalCard } from "../../shared/views";
import type { Media } from "../evidence/data";
import { evidenceLine, screenshots, thumbState, visibleShots } from "../evidence/model";
import { createThumbLoader, useThumb } from "../evidence/use-thumb";
import { t } from "../i18n";
import { Button } from "../kit";
import { call } from "../orca";

const loadThumb = createThumbLoader(input => call("evidenceImage", input));

function Thumb({ runId, item, disabled, open }: {
  runId: string; item: Media["items"][number]; disabled: boolean; open(id: string): void;
}) {
  const { ref, result, retry, decodeFailed } = useThumb(loadThumb, runId, item.id);
  const state = thumbState(result);
  return <div ref={ref} className="ev-thumb tiny" data-failed={item.failed}>
    {state === "ready" && result?.ok ? <button type="button" disabled={disabled} onClick={() => open(item.id)}
      aria-label={t("board.evidence.open", { label: item.label })}>
      <img alt={item.label} src={result.dataUrl} onError={decodeFailed} />
    </button> : <div role="status" className="muted">
      {state === "missing" ? t("board.evidence.missing") : state === "retry" ? <>
        {t("board.evidence.loadFailed")}<button className="btn inline-link" type="button" onClick={retry}>{t("app.retry")}</button>
      </> : t("board.evidence.loading")}
    </div>}
    <span>{item.label}{item.failed && <strong> · {t("board.evidence.failed")}</strong>}</span>
  </div>;
}

export function EvidenceMedia({ runId, media, canOpen, compact }: {
  runId: string; media: Media; canOpen: boolean | undefined; compact?: boolean;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const { shots, more } = visibleShots(media);
  const { recording } = media;
  const clip = recording && canOpen ? t("board.evidence.play", { seconds: recording.seconds }) : null;
  async function open(id: string) {
    if (!canOpen || pending) return;
    setPending(true);
    setError(undefined);
    try {
      const result = await call("evidenceOpen", { runId, id });
      if (!result.ok) setError(t("board.evidence.openFailed", { error: result.error }));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setPending(false); }
  }
  if (!shots.length && !more && !recording) return null;
  return <div className="stack">
    <div className="ev-strip" data-compact={!!compact}>
      {shots.map(item => <Thumb key={`${runId}:${item.id}`} runId={runId} item={item} open={open} disabled={!canOpen || pending} />)}
      {more > 0 && <span className="ev-more muted tiny">+ {screenshots(more)}</span>}
      {recording && clip && (compact
        ? <button type="button" className="btn inline-link" disabled={pending} onClick={() => void open(recording.id)}>{clip}</button>
        : <Button size="sm" disabled={pending} onClick={() => void open(recording.id)}>{clip}</Button>)}
    </div>
    {canOpen === false && (shots.length > 0 || recording) && <span className="tiny muted">{t("board.evidence.unavailable")}</span>}
    {pending && <span className="tiny muted" role="status">{t("board.evidence.opening")}</span>}
    {error && <span className="small" role="alert">{error}</span>}
  </div>;
}

export function UiCheckCard({ card, compact }: { card: ApprovalCard; compact: boolean }) {
  const [canOpen, setCanOpen] = useState<boolean>();
  const [problem, setProblem] = useState<string>();
  const { evidence, run } = card;
  const hasMedia = !!(evidence?.items.length || evidence?.recording);
  useEffect(() => {
    if (!hasMedia) return;
    let active = true;
    void call("evidenceCapabilities").then(result => {
      if (active) setCanOpen(result.canOpen === true);
    }, reason => {
      if (active) { setCanOpen(false); setProblem(reason instanceof Error ? reason.message : String(reason)); }
    });
    return () => { active = false; };
  }, [hasMedia]);
  return <>
    {card.summary && <span className="small">{card.summary}</span>}
    <span className="small muted">{evidenceLine(evidence)}</span>
    {evidence && run && <EvidenceMedia runId={run.id} media={evidence} canOpen={canOpen} compact={compact} />}
    {problem && <span role="alert" className="small">{problem}</span>}
  </>;
}
