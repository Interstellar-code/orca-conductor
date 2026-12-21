import { InboxReviews } from "../board/inbox/duplicate-check";
import { BOARD_SETUP_AUTHORIZED } from "../board/jev/model";
import { t } from "../i18n";
import { Empty, Spinner } from "../kit";
import { useInboxPending, useInboxPendingOwner } from "./inbox-data";
import { InboxWaiting } from "./inbox-waiting";
import { OpenFactory } from "./open-factory";
import { selectorOf, type TabProps, type UseTabBadge } from "./tabs";

export const useInboxBadge: UseTabBadge = (scope) => {
  const { pending, status, stale } = useInboxPendingOwner(scope);
  const known = pending && status && !stale && !pending.githubError;
  return known && pending.count > 0 ? { count: pending.count, tone: "muted" } : null;
};

export function InboxTab({ scope }: TabProps) {
  const selector = selectorOf(scope);
  const { snapshot } = useInboxPending(scope);
  if (!scope.ready) return <div className="empty row" role="status"><Spinner />{t("inbox.loading")}</div>;
  return <div className="stack inbox">
    <div className="row wrap">
      <OpenFactory key={scope.allProjects ? "all" : scope.projectId} projectId={scope.allProjects ? null : scope.projectId} tab="inbox" />
      {scope.allProjects ? <span className="tiny muted">{t("inbox.openBoardProject")}</span> : null}
    </div>
    {selector && !BOARD_SETUP_AUTHORIZED && <InboxReviews key={JSON.stringify(selector)} scope={selector} sidebar />}
    {!selector ? <Empty icon="folder">{t("app.noFocusedProject")}</Empty>
      : snapshot.loading ? <div className="empty row" role="status"><Spinner />{t("inbox.loading")}</div>
        : snapshot.unwired ? <Empty icon="inbox">{t("sidebar.unavailable", { tab: t("sidebar.tabs.inbox") })}</Empty>
          : <InboxWaiting scope={scope} selector={selector} />}
  </div>;
}
