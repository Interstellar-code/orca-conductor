import { BOARD_TABS, type BoardProjectView, type BoardTab } from "../../shared/board-views";
import { call } from "../orca";
import { ActivityTab } from "./activity/activity";
import { BoardApprovalsTab } from "./approvals";
import { ArchiveTab } from "./archive/archive-tab";
import { BoardInboxTab } from "./inbox";
import { OverviewTab } from "./overview/OverviewTab";
import { RunsTab } from "./runs/runs-tab";
import { SettingsTab } from "./settings/settings-tab";
import type { BoardTabs } from "./tabs";
import { TeamsTab } from "./teams";
import { WorkstreamsTab } from "./workstreams";

export function boardRegistry(projects: BoardProjectView[], defaultProjectId?: string): BoardTabs {
  const readyTabs = BOARD_TABS.map(({ id }) => id);
  const hasTab = (tab: BoardTab) => readyTabs.includes(tab);
  return {
    overview: { Component: (props) => <OverviewTab {...props} projects={projects} defaultProjectId={defaultProjectId} hasTab={hasTab} read={(scope) => call("boardOverview", scope)} /> },
    inbox: { Component: BoardInboxTab },
    approvals: { Component: BoardApprovalsTab },
    workstreams: { Component: (props) => <WorkstreamsTab {...props} projects={projects} defaultProjectId={defaultProjectId} hasTab={hasTab} /> },
    teams: { Component: (props) => <TeamsTab {...props} projects={projects} defaultProjectId={defaultProjectId} hasWorkstreams read={(projectId) => call("boardTeams", { projectId })}
      openTeam={(projectId, file) => call("openBoardTeam", { projectId, file })} /> },
    runs: { Component: (props) => <RunsTab {...props} hasTab={hasTab} read={(scope) => call("boardRuns", scope)} /> },
    archive: { Component: (props) => <ArchiveTab {...props} hasTab={hasTab} /> },
    activity: { Component: (props) => <ActivityTab {...props} readyTabs={readyTabs} /> },
    settings: { Component: (props) => <SettingsTab {...props} hasTab={hasTab} /> },
  };
}
