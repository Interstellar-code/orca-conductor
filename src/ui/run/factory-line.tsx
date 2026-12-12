import { t } from "../i18n";
import { Badge, Icon } from "../kit";

export function FactoryFacts({ item, where }: { item: string | null; where: string | null }) {
  return <>
    {item ? <div className="r-head-factory-fact"><dt>{t("factory.workItem")}</dt><dd className="ellipsis" title={item}>{item}</dd></div> : null}
    {where ? <div className="r-head-factory-fact"><dt>{t("factory.where")}</dt><dd className="ellipsis" title={where}>{where}</dd></div> : null}
  </>;
}

export function FactoryBadges({ round, roundKind, roundTitle, checks }: {
  round: string | null; roundKind: "of" | "past" | null; roundTitle: string | null; checks: string | null;
}) {
  return <>
    {round ? <Badge tone={roundKind === "past" ? "var(--warn)" : undefined}><span title={roundTitle ?? undefined}>{round}</span></Badge> : null}
    {checks ? <Badge tone="var(--info)"><Icon name="clock" size={11} />{checks}</Badge> : null}
  </>;
}
