import type { BoardInboxItem } from "../../../shared/board-views";
import { t } from "../../i18n";
import { scoreText, thresholdText } from "../jev/model";

export function JevChips({ route }: { route: NonNullable<BoardInboxItem["route"]> }) {
  const { source, jev, score } = route;
  const owner = source === "owner" && jev && jev.score < jev.threshold;
  if (!owner && source !== "jev") return null;
  return <div className="row wrap small" style={{ color: "var(--c-brief)" }}>
    {source === "jev" && score !== null && <span>{t("board.jev.routed", { score: scoreText(score) })}</span>}
    {jev && <span className="badge" style={{ whiteSpace: "normal", height: "auto", minHeight: 20, color: "inherit" }}>
      {t(owner ? "board.jev.ownerRoute" : "board.jev.route", {
        answer: jev.answer, score: scoreText(jev.score), threshold: thresholdText(jev.threshold),
      })}
    </span>}
  </div>;
}
