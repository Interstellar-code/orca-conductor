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

export function FactoryRowMeta({ project, team, where, round, roundTitle }: {
  project: string | null; team: string | null; where: string | null; round: string | null; roundTitle: string | null;
}) {
  return <span className="factory-row-meta">
    {project ? <span className="factory-row-label"><span className="ellipsis" title={project}>{project}</span></span> : null}
    {team ? <span className="factory-row-label"><span className="ellipsis" title={team}>{team}</span></span> : null}
    {where ? <span className="factory-row-label"><span className="ellipsis" title={where}>{where}</span></span> : null}
    {round ? <span className="factory-row-label"><span className="factory-row-round" title={roundTitle ?? undefined}>{round}</span></span> : null}
  </span>;
}
