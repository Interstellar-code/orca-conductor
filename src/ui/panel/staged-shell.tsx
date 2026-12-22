import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { AppState } from "../../shared/views";
import type { StopReview } from "../../worker/board-owner";
import { t } from "../i18n";
import { Banner, Button, Icon, Spinner, TabBar } from "../kit";
import { call, onPanelScope, orca } from "../orca";
import { BulkFactoryReviewPanel } from "./bulk-factory-review";
import { onSidebarChanged } from "./changed";
import { GrantBadge } from "./grant-badge";
import { GrantRequestContext, GrantRequestList, useGrantRequests } from "./grant-card";
import { HeaderBanner } from "./header-banner";
import { useFactoryHeader } from "./header-state";
import { InboxReviewPanel } from "./inbox-review";
import { WorkstreamReviewPanel } from "./workstream-review";
import { SettingsReviewPanel } from "./settings-review";
import { CommandReviewPanel } from "./command-review";
import { SidebarJevSetup } from "./jev-sheet";
import { OpenFactory } from "./open-factory";
import { inWorkspace } from "./runs";
import { StopAvailability, StopReviewCard } from "./stop-run";
import { DEFAULT_TAB, TAB_IDS, TABS, type GoToHint, type PanelScope, type TabBadge, type TabId } from "./tabs";
import { reloadTeamFiles } from "./team-files";
import { RefreshEpoch, ScopeLease } from "./use-polled";

const message = (reason: unknown) => reason instanceof Error ? reason.message : String(reason);
const focusId = (state: AppState) => state.focused?.workspaceId ?? state.focused?.path ?? null;

function useSidebarState() {
  const [snapshot, setSnapshot] = useState<{ state: AppState; allProjects: boolean; generation: number } | null>(null);
  const [generation, setGeneration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(0);
  const lease = useRef<AbortController | null>(null);
  const resolved = useRef<number | null>(null);
  const stateRef = useRef<AppState | null>(null);
  const scopeWrite = useRef<Promise<boolean> | null>(null);
  const refreshPending = useRef(false);
  const refreshAgain = useRef(false);

  const resolveScope = useCallback((allProjects?: boolean) => {
    const request = ++current.current;
    lease.current?.abort();
    lease.current = new AbortController();
    resolved.current = null;
    setGeneration(request);
    setError(null);
    if (allProjects !== undefined) {
      scopeWrite.current = call("panelScope", { allProjects });
    }
    const write = scopeWrite.current;
    void Promise.all([call("state"), write ?? call("panelScope", {})])
      .then(([state, scoped]) => {
        if (request !== current.current) return;
        resolved.current = request;
        stateRef.current = state;
        setSnapshot({ state, allProjects: scoped, generation: request });
      }, (reason: unknown) => {
        if (request === current.current) setError(message(reason));
      })
      .finally(() => { if (scopeWrite.current === write) scopeWrite.current = null; });
  }, []);

  const refresh = useCallback(() => {
    if (current.current !== resolved.current) return;
    if (refreshPending.current) { refreshAgain.current = true; return; }
    const request = current.current;
    refreshPending.current = true;
    void call("state")
      .then((state) => {
        if (request !== current.current) return;
        const previous = stateRef.current;
        if (previous && (focusId(previous) !== focusId(state) || previous.focused?.projectId !== state.focused?.projectId)) {
          resolveScope();
          return;
        }
        stateRef.current = state;
        setError(null);
        setSnapshot((old) => old?.generation === request ? { ...old, state } : old);
      }, (reason: unknown) => { if (request === current.current) setError(message(reason)); })
      .finally(() => {
        refreshPending.current = false;
        if (refreshAgain.current) { refreshAgain.current = false; refresh(); }
      });
  }, [resolveScope]);

  useEffect(() => {
    resolveScope();
    const off = onSidebarChanged(refresh);
    const timer = setInterval(refresh, 5000);
    const focus = orca().on("workspace.changed", () => resolveScope());
    const scope = onPanelScope(() => { if (!scopeWrite.current) resolveScope(); });
    return () => { ++current.current; lease.current?.abort(); off(); scope(); clearInterval(timer); focus.dispose(); };
  }, [refresh, resolveScope]);

  const ready = snapshot?.generation === generation;
  const focused = ready ? snapshot.state.focused : null;
  const scope: PanelScope = { ready, allProjects: snapshot?.allProjects ?? false, projectId: focused?.projectId ?? null, workspacePath: focused?.path ?? null };
  return { state: snapshot?.state ?? null, focused, scope, error, refresh, resolveScope, lease: lease.current?.signal ?? null };
}

const PANEL_ID = "sidebar-panel";

export function StagedSidebar() {
  const { state, focused, scope, error, refresh: refreshState, resolveScope, lease } = useSidebarState();
  const grants = useGrantRequests();
  const [epoch, setEpoch] = useState(0);
  const [tab, setTab] = useState<TabId>(DEFAULT_TAB);
  const [selected, setSelected] = useState(false);
  const [stopReview, setStopReview] = useState<StopReview | null>(null);
  const [stopReady, setStopReady] = useState<boolean | null>(null);
  const [jevSetupOpen, setJevSetupOpen] = useState(false);
  useEffect(() => {
    const { plugin } = orca();
    const read = () => { void plugin.request("api.readJevSetupHint", {}).catch(() => undefined); };
    const open = plugin.on("jev-setup", () => setJevSetupOpen(true));
    const wake = plugin.on("jev-setup-ready", read);
    read();
    return () => { open.dispose(); wake.dispose(); };
  }, []);
  useEffect(() => {
    let mounted = true;
    void orca().plugin.request<boolean>("api.stopReady", {}).then((ready) => {
      if (mounted) setStopReady(ready === true);
    }, () => { if (mounted) setStopReady(false); });
    return () => { mounted = false; };
  }, []);
  useEffect(() => {
    if (stopReady !== true) return;
    const { plugin } = orca();
    const read = () => { void plugin.request("api.readStopReview", {}).catch(() => undefined); };
    const selection = plugin.on("stop-review", (review: StopReview) => {
      setStopReview(review);
      setSelected(true);
      setTab("runs");
    });
    const wake = plugin.on("stop-review-ready", read);
    read();
    return () => { selection.dispose(); wake.dispose(); };
  }, [stopReady]);
  if (!selected && scope.ready) {
    setSelected(true);
    const lead = focused && state?.leads.find((lead) => !lead.ended && inWorkspace(focused, lead));
    if (lead && lead.pendingBrief && !lead.pendingBrief.confirmed) setTab("runs");
  }
  const hintSequence = useRef(0);
  const [hint, setHint] = useState<{ target: TabId; value: GoToHint; id: number; lease: AbortSignal } | null>(null);
  const goTo = useCallback((target: TabId, value?: GoToHint) => {
    if (value !== undefined && (!scope.ready || !lease || lease.aborted)) return;
    setSelected(true);
    setTab(target);
    setHint(value !== undefined && lease ? { target, value, id: ++hintSequence.current, lease } : null);
  }, [scope.ready, lease]);
  const consumeHint = useCallback((id: number) => setHint((old) => old?.id === id ? null : old), []);
  const header = useFactoryHeader(scope.projectId, scope.ready ? lease : null);
  const refresh = () => {
    grants.refresh();
    if (scope.ready) {
      refreshState();
      reloadTeamFiles();
      header.refresh();
    } else resolveScope();
    setEpoch((value) => value + 1);
  };
  const project = focused && [...new Set([focused.projectName, focused.name, focused.branch].filter(Boolean))].join(" · ");
  const Content = TABS[tab].component;
  const delivered = hint?.target === tab && hint.lease === lease && !hint.lease.aborted ? hint : null;
  const Runs = TABS.runs.component;
  const showingRuns = tab === "runs";
  const [runsMounted, setRunsMounted] = useState(false);
  if (!runsMounted && showingRuns && state) setRunsMounted(true);
  const pending = !scope.ready && !error;

  return (
    <ScopeLease.Provider value={lease}><RefreshEpoch.Provider value={epoch}><StopAvailability.Provider value={stopReady}>
      <SidebarBadges scope={scope}>{(options) => (
        <div className="stack staged-sidebar">
          <header className="stick stack sidebar-header">
            <div className="row between">
              <div className="row grow">
                <span className="tile" style={{ "--tone": "var(--primary)" } as CSSProperties}><Icon name="users" /></span>
                <h1 className="h2">{t("sidebar.title")}</h1>
              </div>
              <GrantBadge visible={grants.requests.length > 0} goTo={goTo} />
              {scope.ready ? header.action : null}
              <Button icon="refresh" title={t("sidebar.refresh")} variant="ghost" size="sm" onClick={refresh} />
            </div>
            <div className="row between">
              {project ? <span className="tiny muted ellipsis sidebar-project" title={project}>{project}{header.projectState}</span> : <span className="grow" />}
              <label className="row tiny muted sidebar-scope">
                <input type="checkbox" checked={scope.allProjects} disabled={!scope.ready} onChange={(event) => resolveScope(event.target.checked)} />
                {t("app.allProjects")}
              </label>
            </div>
            <div className="row wrap">
              <OpenFactory key={scope.projectId} projectId={scope.projectId} />
              <OpenFactory key={`teams:${scope.projectId}`} projectId={scope.projectId} tab="teams" />
              <OpenFactory key={`archive:${scope.projectId}`} projectId={scope.projectId} tab="archive" />
            </div>
            {scope.ready ? <HeaderBanner>{header.banner}</HeaderBanner> : null}
            <TabBar value={tab} options={options} label={t("sidebar.tabs.label")} panelId={PANEL_ID} onChange={goTo} />
            {scope.ready && state?.pluginReady.problems.length ? (
              <Banner tone="error"><strong>{t("app.problems")}</strong>{state.pluginReady.problems.map((problem) => <div key={problem}>{problem}</div>)}</Banner>
            ) : null}
          </header>
          <InboxReviewPanel scope={scope} />
          <WorkstreamReviewPanel scope={scope} />
          <SettingsReviewPanel scope={scope} />
          <CommandReviewPanel key={scope.projectId} scope={scope} />
          <BulkFactoryReviewPanel scope={scope} />
          {jevSetupOpen && scope.ready && scope.projectId ? <SidebarJevSetup projectId={scope.projectId} close={() => setJevSetupOpen(false)} /> : null}
          <main className="stack sidebar-body">
            {error ? <Banner tone="error" action={<Button size="sm" onClick={refresh}>{t("app.retry")}</Button>}>{t("app.error", { error })}</Banner> : null}
            {pending ? <div className="empty row" role="status"><Spinner />{t("app.loading")}</div> : null}
            {state && runsMounted ? <div id={showingRuns ? PANEL_ID : undefined} role="tabpanel" aria-labelledby={`${PANEL_ID}-runs`} hidden={!showingRuns}>
              {stopReview ? <StopReviewCard key={stopReview.runId} review={stopReview} enabled={showingRuns && scope.ready}
                refresh={refresh} dismiss={() => setStopReview(null)} /> : null}
              <div hidden={!!stopReview}><Runs scope={scope} state={state} refresh={refresh} goTo={goTo} visible={showingRuns && !stopReview} hint={showingRuns ? delivered?.value ?? null : null}
                hintId={showingRuns ? delivered?.id ?? null : null} consumeHint={consumeHint} /></div>
            </div> : null}
            {tab !== "runs" && (state || tab === "approvals") ? <div id={PANEL_ID} role="tabpanel" aria-labelledby={`${PANEL_ID}-${tab}`}
              className={tab === "approvals" ? "stack" : undefined}>
              {tab === "approvals" && <GrantRequestContext.Provider value={grants}><GrantRequestList /></GrantRequestContext.Provider>}
              {state && <Content scope={scope} state={state} refresh={refresh} goTo={goTo} hint={delivered?.value ?? null} hintId={delivered?.id ?? null} consumeHint={consumeHint} />}
            </div> : null}
          </main>
        </div>
      )}</SidebarBadges>
    </StopAvailability.Provider></RefreshEpoch.Provider></ScopeLease.Provider>
  );
}

function SidebarBadges({ scope, children }: { scope: PanelScope; children(options: { value: TabId; label: string; badge: TabBadge | null }[]): React.ReactNode }) {
  const badges = {
    overview: TABS.overview.useBadge(scope),
    inbox: TABS.inbox.useBadge(scope),
    approvals: TABS.approvals.useBadge(scope),
    runs: TABS.runs.useBadge(scope),
  };
  return children(TAB_IDS.map((value) => ({ value, label: t(`sidebar.tabs.${value}`), badge: badges[value] })));
}
