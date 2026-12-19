import { useEffect, useRef, useState } from "react";
import type { CommandFailure, CommandRunPreview } from "../../shared/board-views";
import { t } from "../i18n";
import { Banner, Button, useNow } from "../kit";
import { callOwner, orca } from "../orca";
import type { PanelScope } from "./tabs";
import { usePolled } from "./use-polled";

const text = (key: string, vars?: Record<string, string | number>) => t(`board.settings.commands.${key}`, vars);

export function CommandReviewPanel({ scope }: { scope: PanelScope }) {
  const projectId = scope.ready && !scope.allProjects ? scope.projectId ?? null : null;
  const { value, error, retry } = usePolled(projectId, async signal => {
    for (let attempt = 0; ; attempt++) {
      const result = await orca().plugin.request<CommandRunPreview | CommandFailure | null>("api.pendingCommandRun", {});
      if (!result || !("error" in result)) return result;
      if (result.error.code !== "busy" || attempt === 3) throw new Error(result.error.message);
      await new Promise<void>(resolve => {
        if (signal.aborted) { resolve(); return; }
        const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, 250);
        const abort = () => { clearTimeout(timer); resolve(); };
        signal.addEventListener("abort", abort, { once: true });
      });
      if (signal.aborted) throw new Error("Cancelled");
    }
  }, 15000);
  const [notice, setNotice] = useState<{ id: string; message: string; failed: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const answering = useRef(false);
  useEffect(() => {
    window.addEventListener("focus", retry);
    return () => window.removeEventListener("focus", retry);
  }, [retry]);
  const review = value && value.projectId === projectId ? value : null;
  async function answer(approve: boolean) {
    if (!review || answering.current) return;
    answering.current = true;
    setBusy(true);
    const { projectId, requestId, token } = review;
    try {
      const result = await callOwner("commandRunNow", { projectId, requestId, token, approve });
      setNotice({ id: requestId, failed: !result.ok, message: result.ok ? text("declined" in result ? "declined" : "accepted") : result.code === "busy" ? `${result.error} Request approval again.` : result.error });
    } catch (reason) {
      setNotice({ id: requestId, failed: true, message: text("reviewError", { message: String(reason) }) });
    } finally {
      answering.current = false;
      setBusy(false);
      retry();
    }
  }
  if (!projectId) return null;
  if (error) return <><Banner tone="error" action={<Button size="sm" onClick={retry}>{text("retry")}</Button>}>{text("reviewError", { message: error })}</Banner>{review && <Preview key={review.requestId} review={review} busy={busy} answer={answer} />}</>;
  if (notice && (!review || notice.id === review.requestId)) return <Banner tone={notice.failed ? "error" : "info"}>{notice.message}</Banner>;
  return review && <Preview key={review.requestId} review={review} busy={busy} answer={answer} />;
}

function Preview({ review, busy, answer }: { review: CommandRunPreview; busy: boolean; answer(approve: boolean): void }) {
  const card = useRef<HTMLElement>(null);
  useEffect(() => { card.current?.scrollIntoView({ block: "nearest" }); }, []);
  const seconds = Math.ceil((review.expiresAt - useNow(1000)) / 1000);
  if (seconds <= 0) return <Banner tone="warn">{text("expired")}</Banner>;
  return <section ref={card} className="card stack inbox-review" aria-label={text("review")}>
    <header className="row wrap between"><strong>{text("review")}</strong><span className="tiny muted">{text("expires", { count: seconds })}</span></header>
    <strong>{review.name}</strong>
    <div>{text("reviewProject")}: {review.projectId}</div>
    <div>{text("scope")}: {review.scope ?? text("factory")} · {text("minutes", { count: review.timeoutMinutes })}</div>
    <div>{text("line")}<pre className="mono" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", margin: 0 }}>{review.line}</pre></div>
    <div>{text("cwd")}<div className="mono" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{review.cwd}</div></div>
    <div>{text(review.resultPath ? "file" : "exit")}</div>
    {review.resultPath && <div>{text("path")}<div className="mono" style={{ whiteSpace: "pre-wrap" }}>{review.resultPath}</div></div>}
    <div className="row wrap">
      <Button disabled={busy} onClick={() => answer(false)}>{text("decline")}</Button>
      <Button variant="primary" disabled={busy} onClick={() => answer(true)}>{text("approve")}</Button>
    </div>
  </section>;
}
