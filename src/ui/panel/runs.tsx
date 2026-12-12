import { t } from "../i18n";
import { Empty } from "../kit";
import type { TabProps, UseTabBadge } from "./tabs";

export const useRunsBadge: UseTabBadge = () => null;

export function RunsTab({ scope }: TabProps) {
  if (!scope.ready) return null;
  if (!scope.allProjects && scope.projectId === null) return <Empty icon="folder">{t("app.noFocusedProject")}</Empty>;
  return null;
}
