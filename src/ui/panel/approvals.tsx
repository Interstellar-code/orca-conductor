import { t } from "../i18n";
import { Empty } from "../kit";
import type { TabProps, UseTabBadge } from "./tabs";

export const useApprovalsBadge: UseTabBadge = () => null;

export function ApprovalsTab(_props: TabProps) {
  return <Empty icon="clipboard">{t("sidebar.unavailable", { tab: t("sidebar.tabs.approvals") })}</Empty>;
}
