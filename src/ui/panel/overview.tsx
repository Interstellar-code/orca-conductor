import { t } from "../i18n";
import { Empty } from "../kit";
import type { TabProps, UseTabBadge } from "./tabs";

export const useOverviewBadge: UseTabBadge = () => null;

export function OverviewTab(_props: TabProps) {
  return <Empty icon="activity">{t("sidebar.unavailable", { tab: t("sidebar.tabs.overview") })}</Empty>;
}
