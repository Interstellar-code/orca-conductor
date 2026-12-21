import type { ApprovalCard } from "../../../shared/views";
import { t } from "../../i18n";
import { Badge, Button } from "../../kit";
import { scoreText } from "../jev/model";
import { useJev } from "../jev/use-jev";

export function JevAdvice({ advice, projectId }: { advice: NonNullable<ApprovalCard["advice"]>; projectId: string }) {
  const { live, error, retry } = useJev(projectId);
  if (error) return <div role="alert" className="row wrap small">{t("board.jev.error")}
    <Button size="sm" onClick={retry}>{t("board.jev.retry")}</Button></div>;
  if (!live) return null;
  const { answer, point, text, score, note } = advice;
  const ui = point === "uicheck";
  const below = text.startsWith("Jev leans ");
  const choice = answer.startsWith("retry:") ? t("board.jev.round", { model: answer.slice(6) }) : answer;
  return <aside className="stack small jev-advice" aria-label={t("board.jev.only")} style={{ padding: 10, borderRadius: 8,
    overflowWrap: "anywhere", background: "color-mix(in srgb, var(--c-brief) 9%, transparent)" }}>
    <div className="row wrap" style={{ color: "var(--jev-ink)" }}>
      <strong>{ui && below ? t("board.jev.below", { text }) : t("board.jev.advises", { answer: choice })}</strong>
      {score !== null && <Badge tone="var(--jev-ink)">{scoreText(score)}</Badge>}
    </div>
    {ui && <span>{t("board.jev.uiPoint")}</span>}
    {below && !ui && <span>{t("board.jev.below", { text })}</span>}
    {point === "stuck" && !below && <span>{answer}</span>}
    <div className="row wrap tiny muted">
      {t(point === "plan" ? "board.jev.planOnly" : "board.jev.only")}
      {note && <span className="badge" style={{ height: "auto", minHeight: 20, whiteSpace: "normal" }}>{t("board.jev.note", { note })}</span>}
    </div>
  </aside>;
}
