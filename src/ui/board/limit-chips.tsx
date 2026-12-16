import { useContext } from "react";
import type { BoardTab } from "../../shared/board-views";
import { t } from "../i18n";
import { Button, Chip } from "../kit";
import { limitChips } from "../limits/model";
import type { BoardGo } from "./tabs";
import { BoardLimitsContext } from "./use-limits";

export function LimitChips({ go, from, now }: { go: BoardGo; from: BoardTab; now: number }) {
  const read = useContext(BoardLimitsContext);
  if (!read?.value) return null;
  if (read.value.kind === "unknown") return <span className="row wrap">
    <span className="small muted" role="status">{t("board.limits.unknown")}</span>
    <Button size="sm" onClick={read.retry}>{t("app.retry")}</Button>
  </span>;
  const { chips, more } = limitChips(read.value.limits, now);
  const open = () => go({ tab: "settings", section: "agents" }, { from });
  const title = t("board.limits.openAgents");
  return <>
    {chips.map(({ key, model, status }) => <Chip key={key} on color="var(--c-brief)" onClick={open} title={title}>
      <span className="fb-limit-chip" title={`${model} ${status}`}><span className="ellipsis">{model}</span><span>{` ${status}`}</span></span>
    </Chip>)}
    {more && <Chip on color="var(--c-brief)" onClick={open} title={title}>{more}</Chip>}
  </>;
}
