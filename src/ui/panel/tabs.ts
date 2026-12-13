import type { AppState } from "../../shared/views";
import { ApprovalsTab, useApprovalsBadge } from "./approvals";
import { InboxTab, useInboxBadge } from "./inbox";
import { OverviewTab, useOverviewBadge } from "./overview";
import { RunsTab, useRunsBadge } from "./runs";

export type TabId = "overview" | "inbox" | "approvals" | "runs";
export type MoreId = "teams" | "history";
export interface PanelScope { ready: boolean; allProjects: boolean; projectId: string | null; workspacePath: string | null }
export interface TabBadge { count: number; tone: "muted" | "warn" | "primary" }
export type GoToHint = "start-run" | "add-request" | { card: string };
export interface TabProps {
  scope: PanelScope;
  state: AppState;
  refresh(): void;
  goTo(target: TabId | MoreId, hint?: GoToHint): void;
  hint: GoToHint | null;
  hintId: number | null;
  consumeHint(id: number): void;
}
export type UseTabBadge = (scope: PanelScope) => TabBadge | null;
export const DEFAULT_TAB: TabId = "overview";
export const TAB_IDS = ["overview", "inbox", "approvals", "runs"] as const;
export const TABS = {
  overview: { component: OverviewTab, useBadge: useOverviewBadge },
  inbox: { component: InboxTab, useBadge: useInboxBadge },
  approvals: { component: ApprovalsTab, useBadge: useApprovalsBadge },
  runs: { component: RunsTab, useBadge: useRunsBadge },
} satisfies Record<TabId, { component: (props: TabProps) => React.ReactNode; useBadge: UseTabBadge }>;

export function selectorOf(scope: PanelScope): { allProjects: true } | { projectId: string } | null {
  if (!scope.ready) return null;
  if (scope.allProjects) return { allProjects: true };
  return scope.projectId === null ? null : { projectId: scope.projectId };
}
