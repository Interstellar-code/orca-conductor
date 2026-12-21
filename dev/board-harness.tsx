import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { BOARD_TABS, parseBoardLink, type BoardProjectView, type BoardRoute } from "../src/shared/board-views";
import { ApiSheet, DashboardSetup } from "../src/ui/board/settings/sections/decisions/api-sheet";
import { useJev } from "../src/ui/board/jev/use-jev";
import type { SettingsPatch } from "../src/shared/board-settings";
import { BoardHeader } from "../src/ui/board/header";
import { LimitChips } from "../src/ui/board/limit-chips";
import { OverviewTab } from "../src/ui/board/overview/OverviewTab";
import { boardRegistry } from "../src/ui/board/registry";
import { useLeaveGuard } from "../src/ui/board/leave-guard";
import { BoardShell } from "../src/ui/board/shell";
import { BoardStrip } from "../src/ui/board/strip";
import type { BoardScope, BoardTabProps, BoardTabs } from "../src/ui/board/tabs";
import { useBoardData, type BoardReads } from "../src/ui/board/use-board-data";
import { useBulkFactory } from "../src/ui/board/use-bulk-factory";
import { t } from "../src/ui/i18n";
import { Button, Empty, Spinner, useNow } from "../src/ui/kit";
import { call, orca } from "../src/ui/orca";
import type { BoardScenario, OverviewScenario } from "./board-fixtures";

declare global {
  interface Window {
    __jevPropose?: (patches: SettingsPatch[]) => Promise<boolean>;
    __boardFixture: {
      notifyRoute: BoardRoute | null;
      scenario: BoardScenario | OverviewScenario;
      projects: BoardProjectView[];
      navigate(route: BoardRoute): void;
      switchProject(projectId: string): void;
      routeTo(route: BoardRoute): void;
      releaseArchiveSearch(): void;
      completeStarting(): void;
      failRunDetail(): void;
      restoreRunDetail(): void;
    };
  }
}

function projectOf(text: string): string | null {
  const link = parseBoardLink(text);
  return "projectId" in link ? link.projectId : null;
}

function BoardHarness({ children }: { children: (projectId: string) => ReactNode }) {
  const [projectId, setProjectId] = useState<string | null>();
  useEffect(() => {
    const doc = orca()?.document;
    if (!doc) {
      setProjectId(null);
      return;
    }
    let reading = true;
    const subscription = doc.onDidChange(({ content }) => {
      reading = false;
      setProjectId(projectOf(content.text));
    });
    doc.get().then(
      ({ content }) => { if (reading) setProjectId(projectOf(content.text)); },
      () => { if (reading) setProjectId(null); },
    );
    return () => {
      reading = false;
      subscription.dispose();
    };
  }, []);
  if (projectId === undefined) return <div className="fb-shell"><div className="row" role="status"><Spinner /> {t("board.loading")}</div></div>;
  if (projectId === null) return <div className="fb-shell"><Empty icon="alert">{t("board.badFile")}</Empty></div>;
  return children(projectId);
}

const { scenario, projects } = window.__boardFixture;
const reads: BoardReads = {
  summary: (selector) => call("factorySummary", selector),
  capacity: (selector) => call("capacity", selector),
  settings: (selector) => call("factorySettings", selector),
  status: (selector) => call("factoryStatus", selector),
};

function Placeholder({ route, go, viewState, setViewState }: BoardTabProps) {
  const [dirty, setDirty] = useState(false);
  useLeaveGuard(dirty, t("board.leave.confirm"), () => setDirty(false));
  return <div className="stack">
    <h2>{t(`board.tabs.${route.tab}`)}</h2>
    {scenario === "leave-guard" && <div className="row wrap">
      <label><input type="checkbox" checked={dirty} onChange={(event) => setDirty(event.target.checked)} /> Unsaved changes</label>
      <Button onClick={() => go({ tab: "runs", run: "example" }, { from: route.tab })}>Open example run</Button>
      <Button onClick={() => window.__boardFixture.navigate({ tab: "settings" })}>Simulate navigation to Settings</Button>
    </div>}
    {scenario === "tabs-all" && route.tab === "activity" && <div className="row wrap">
      <label>Activity filter <input value={typeof viewState === "string" ? viewState : ""} onChange={(event) => setViewState(event.target.value)} /></label>
      <Button onClick={() => go({ tab: "runs", run: "example" }, { from: "activity" })}>Open example run</Button>
    </div>}
    {route.tab === "runs" && route.run && <p>Run: {route.run}</p>}
  </div>;
}

const notifyRoute = window.__boardFixture.notifyRoute;
const registry: BoardTabs = notifyRoute ? boardRegistry(projects) : {};
if (!notifyRoute) for (const { id } of BOARD_TABS) {
  if (scenario === "no-tabs" || (scenario === "approvals-only" && id !== "approvals")) continue;
  registry[id] = { Component: Placeholder };
}
if (scenario === "long-text") {
  registry.workstreams = { Component: Placeholder, label: "Workstreams and automation configuration history across all environments" };
}

const params = new URLSearchParams(location.search);
const tab = notifyRoute?.tab ?? BOARD_TABS.find(({ id }) => id === params.get("tab"))?.id;
const initialRoute = notifyRoute ?? (tab ? { tab } : undefined);
const feature = params.get("feature");
if (!notifyRoute && tab && tab !== "overview" && (feature === tab || (tab === "workstreams" && scenario.startsWith("edit-"))
    || (tab === "activity" && (scenario === "board" || scenario === "older" || scenario.startsWith("activity-"))))) {
  registry[tab] = boardRegistry(projects)[tab];
}
if (tab === "overview" && params.get("feature") === "overview" && registry.overview) {
  if (params.get("scenario") === "workstreams-off") delete registry.workstreams;
  if (params.get("runs") === "off") delete registry.runs;
  registry.overview = { Component: (props) => <OverviewTab {...props} projects={projects}
    hasTab={(id) => registry[id] !== undefined}
    read={(selector) => orca().plugin.request("api.boardOverview", selector)} /> };
}
function subscribeNavigation(go: (route: BoardRoute) => void) {
  const sub = orca().plugin.on("board-navigate", go);
  return () => sub.dispose();
}

function FixtureBoard({ projectId }: { projectId: string }) {
  const [selection, setSelection] = useState<"project" | "all" | null>(null);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const project = projects.find((entry) => entry.projectId === projectId);
  useEffect(() => {
    let active = true;
    call("panelScope").then(
      (all) => { if (active) setSelection(all ? "all" : "project"); },
      (reason: unknown) => { if (active) setScopeError(reason instanceof Error ? reason.message : String(reason)); },
    );
    return () => { active = false; };
  }, []);
  const scope = useMemo<BoardScope | null>(() =>
    selection === "all" ? { allProjects: true } : selection === "project" && project ? { projectId } : null,
  [selection, project, projectId]);
  const board = useBoardData(reads, scope, projects);
  const { loading, refresh, refreshKey } = board;
  const bulk = useBulkFactory(scope, projects, board, loading, refresh);
  const now = useNow();
  return <BoardShell registry={registry} initialRoute={initialRoute} subscribeNavigation={subscribeNavigation}
    scope={scope ?? { projectId }} refreshKey={refreshKey}
    renderHeader={({ go, hasTab, tab, changeScope }) => <>
      <BoardHeader projectName={project?.name} projectMissing={selection === "project" && !project}
        scope={selection} selectScope={choice => {
          if (choice !== selection) changeScope(() => setSelection(choice), choice === "project" ? projectId : undefined);
        }} data={bulk.data} now={now}
        loading={loading || (selection === null && scopeError === null)} refresh={refresh} bulkAction={bulk.action} bulkBusy={bulk.busy}
        openApprovals={hasTab("approvals") ? () => go({ tab: "approvals" }) : undefined}
        openAutomation={hasTab("activity") ? () => go({ tab: "activity", kind: "automations" }) : undefined}
        openSettings={hasTab("settings") ? () => go({ tab: "settings", section: "automations" }) : undefined}
        extraChips={hasTab("settings") && <LimitChips go={go} from={tab} now={now} />} />
      {bulk.notice}
      {scopeError && <p role="alert">{scopeError}</p>}
    </>}
    renderOverview={({ go, hasTab }) => <BoardStrip data={bulk.data} allProjects={selection === "all"} now={now} go={hasTab("settings") ? go : undefined} />}
  />;
}

function DashboardFixture() {
  const [open, setOpen] = useState(false);
  const propose = window.__jevPropose;
  const { status } = useJev(propose ? undefined : "web");
  const close = () => setOpen(false);
  return <main className="stack">
    <h2>Conductor sidebar</h2>
    <div><Button onClick={() => setOpen(true)}>{t("board.jev.setup")}</Button></div>
    {open && (propose ? <DashboardSetup projectId="web" propose={propose} close={close} /> : <ApiSheet status={status} close={close} />)}
  </main>;
}

createRoot(document.getElementById("root")!).render(
  new URLSearchParams(location.search).has("jevDashboard") ? <DashboardFixture />
    : <BoardHarness>{(projectId) => <FixtureBoard key={projectId} projectId={projectId} />}</BoardHarness>,
);
