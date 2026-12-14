import { t } from "../i18n";
import { stripOf, type BoardData } from "./board-model";

export function BoardStrip({ data, allProjects, now }: { data: BoardData; allProjects: boolean; now: number }) {
  const view = stripOf(data, allProjects, now);
  const cells = [
    [t("board.strip.intake"), view.intake],
    [t("board.strip.automations"), view.automations],
    [t("board.strip.inFlight"), view.inFlight],
    [t("board.strip.shipped"), view.shipped],
    [t("board.strip.escalations"), view.escalations, view.hasEscalations ? "fb-strip-alert" : "fb-strip-quiet"],
  ] as const;
  if (!cells.some(([, value]) => value !== null)) return null;
  return <section aria-label={t("board.strip.label")}>
    <dl className="fb-strip">
      {cells.map(([label, value, tone]) => value !== null && <div key={label} className="fb-strip-cell">
        <dt className="fb-strip-label">{label}</dt><dd className={tone ?? "fb-strip-value"}>{value}</dd>
      </div>)}
    </dl>
  </section>;
}
