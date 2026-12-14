import type { BoardTab } from "../../shared/board-views";
import { t } from "../i18n";
import { Button } from "../kit";

export function BoardTabBar({ tabs, active, back, onSelect, onBack }: {
  tabs: readonly { id: BoardTab; label: string }[];
  active: BoardTab;
  back: BoardTab | undefined;
  onSelect(tab: BoardTab): void;
  onBack(): void;
}) {
  return <nav className="fb-tabs" aria-label={t("board.tabsLabel")}>
    {tabs.map(({ id, label }) => <button key={id} type="button" className="fb-tab"
      aria-current={active === id ? "page" : undefined} onClick={() => onSelect(id)}>{label}</button>)}
    {back && <span className="fb-back"><Button size="sm" onClick={onBack}>
      <span aria-hidden="true">←</span> {t("board.back", { tab: tabs.find(({ id }) => id === back)?.label ?? t(`board.tabs.${back}`) })}
    </Button></span>}
  </nav>;
}
