import { t } from "../i18n";
import { Empty } from "../kit";
import type { TabProps, UseTabBadge } from "./tabs";

export const useInboxBadge: UseTabBadge = () => null;

export function InboxTab(_props: TabProps) {
  return <Empty icon="inbox">{t("sidebar.unavailable", { tab: t("sidebar.tabs.inbox") })}</Empty>;
}
