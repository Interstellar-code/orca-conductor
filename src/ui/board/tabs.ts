import type { ComponentType } from "react";
import { BOARD_TABS, type BoardRoute, type BoardTab } from "../../shared/board-views";
import { t } from "../i18n";

export type BoardScope = { projectId: string } | { allProjects: true };
export type BoardGo = (route: BoardRoute, options?: { from: BoardTab; resetView?: true }) => void;

export interface BoardTabProps {
  scope: BoardScope;
  route: BoardRoute;
  go: BoardGo;
  refreshKey: number;
  viewState: unknown;
  setViewState(value: unknown): void;
}

export type BoardTabs = Partial<Record<BoardTab, { Component: ComponentType<BoardTabProps>; label?: string }>>;

export function readyTabs(registry: BoardTabs) {
  return BOARD_TABS.flatMap(({ id }) => {
    const entry = registry[id];
    return entry ? [{ id, label: entry.label ?? t(`board.tabs.${id}`) }] : [];
  });
}
