import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { normalizeBoardRoute, type BoardRoute, type BoardTab } from "../../shared/board-views";
import { t } from "../i18n";
import { Button, Empty } from "../kit";
import { LeaveGuardContext, requestMove, type LeaveChoice, type LeaveGuard } from "./leave-guard";
import { reduce, type BoardAction, type BoardState } from "./router";
import { BoardTabBar } from "./tab-bar";
import { isTeamReturn, readyTabs, type BoardGo, type BoardScope, type BoardTabs } from "./tabs";
import { BoardLimitsContext, useBoardLimits } from "./use-limits";

function LeaveDialog({ message, choose }: { message: string; choose(choice: LeaveChoice): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} className="fb-dialog" aria-labelledby="fb-leave-message" onCancel={(event) => {
    event.preventDefault();
    choose("keep-editing");
  }}>
    <p id="fb-leave-message" className="fb-leave-message">{message}</p>
    <div className="row wrap">
      <Button onClick={() => choose("keep-editing")}>{t("board.leave.keepEditing")}</Button>
      <Button variant="danger" onClick={() => choose("discard")}>{t("board.leave.discard")}</Button>
    </div>
  </dialog>;
}

type ShellNavigation = { go: BoardGo; hasTab(tab: BoardTab): boolean; changeScope(change: () => void, projectId?: string): void };

export function BoardShell({ registry, initialRoute, subscribeNavigation, subscribeScope, scope, refreshKey = 0, renderHeader, renderOverview }: {
  registry: BoardTabs;
  initialRoute?: BoardRoute;
  subscribeNavigation?: (go: (route: BoardRoute) => void) => () => void;
  subscribeScope?: (changeScope: ShellNavigation["changeScope"]) => () => void;
  scope: BoardScope;
  refreshKey?: number;
  renderHeader(navigation: ShellNavigation & { tab: BoardTab }): ReactNode;
  renderOverview?(navigation: ShellNavigation): ReactNode;
}) {
  const tabs = readyTabs(registry);
  const limits = useBoardLimits();
  const [navigation, setNavigation] = useState<BoardState>(() => ({
    route: initialRoute && registry[initialRoute.tab] ? normalizeBoardRoute(initialRoute) : { tab: tabs[0]?.id ?? "overview" },
    back: null,
  }));
  const [views, setViews] = useState<Partial<Record<BoardTab, unknown>>>({});
  const [prompt, setPrompt] = useState<string | null>(null);
  const guard = useRef<LeaveGuard | null>(null);
  const moving = useRef(false);
  const resolveChoice = useRef<((choice: LeaveChoice) => void) | null>(null);
  const register = useCallback((value: LeaveGuard) => {
    guard.current = value;
    return () => { if (guard.current === value) guard.current = null; };
  }, []);
  const choose = (choice: LeaveChoice) => {
    const resolve = resolveChoice.current;
    resolveChoice.current = null;
    setPrompt(null);
    resolve?.(choice);
  };
  useEffect(() => () => { resolveChoice.current?.("keep-editing"); }, []);

  const { route, back } = navigation;
  const suspended = back?.from === "teams" && isTeamReturn(back.snapshot) ? back.snapshot : null;
  const guarded = (action: () => void, restoring = false) => {
    if (moving.current) return;
    let active = guard.current;
    if (!restoring && suspended && (suspended.resume.dirty || suspended.resume.panelDirty)) {
      const team = t("board.settings.commands.discardTeam");
      active = { ...active, dirty: true, message: active?.dirty ? `${active.message} ${team}` : team };
    }
    if (!active?.dirty) { action(); return; }
    moving.current = true;
    void requestMove(active, (message) => new Promise<LeaveChoice>((resolve) => {
      resolveChoice.current = resolve;
      setPrompt(message);
    }), action).finally(() => { moving.current = false; });
  };
  const changeScope = (change: () => void, projectId?: string) => guarded(() => {
    if (suspended || (projectId && "projectId" in route && route.projectId && route.projectId !== projectId)) {
      setNavigation({ route: { tab: route.tab }, back: null });
      setViews((previous) => ({ ...previous, [route.tab]: undefined }));
    }
    change();
  });
  const move = (action: BoardAction, resetView = false) => {
    const destination = action.type === "go" ? action.route.tab : action.type === "tab" ? action.tab : back?.from;
    if (!destination || !registry[destination]) return;
    const navigate = () => {
      const { state, restore } = reduce(navigation, action);
      setNavigation(state);
      if (restore) setViews((previous) => ({ ...previous, [restore.tab]: restore.snapshot }));
      else if (action.type === "go") {
        const target = action.route;
        if (resetView
          || (target.tab === "archive" && target.run)
          || (target.tab === "activity" && !target.digest && (target.item || target.run || target.kind))
          || (target.tab === "workstreams" && (target.projectId || target.workstream || target.block || target.edit || target.problems))
          || (target.tab === "teams" && (target.projectId || target.team || target.step !== undefined))) {
          setViews((previous) => ({ ...previous, [target.tab]: undefined }));
        }
      }
    };
    if (action.type === "go" && action.from === "teams" && route.tab === "teams"
      && action.route.tab === "settings" && (action.route.section === "commands" || action.route.section === "uitest") && isTeamReturn(action.snapshot)) {
      if (!moving.current && "projectId" in scope && scope.projectId === action.snapshot.wizard.projectId) navigate();
      return;
    }
    // Ordinary settings share a patch draft. Commands use a separate, revision-bound proposal.
    if (action.type === "go" && route.tab === "settings" && action.route.tab === "settings"
      && route.section !== "commands" && action.route.section !== "commands") navigate();
    else guarded(navigate, action.type === "back");
  };
  const go: BoardGo = (target, options) => move(options
    ? { type: "go", route: target, from: options.from, snapshot: options.snapshot ?? views[options.from] }
    : { type: "go", route: target }, options?.resetView);
  const inbound = useRef({ go, changeScope });
  useLayoutEffect(() => { inbound.current = { go, changeScope }; });
  useEffect(() => subscribeNavigation?.((target) => inbound.current.go(target)), [subscribeNavigation]);
  useEffect(() => subscribeScope?.((change, projectId) => inbound.current.changeScope(change, projectId)), [subscribeScope]);
  const active = tabs.find(({ id }) => id === route.tab);
  const Component = registry[route.tab]?.Component;
  const controls: ShellNavigation = { go, hasTab: (id) => Boolean(registry[id]), changeScope };
  return <BoardLimitsContext.Provider value={limits}><main className="fb-shell">
    {renderHeader({ ...controls, tab: route.tab })}
    {active && <BoardTabBar tabs={tabs} active={route.tab} back={back?.from ?? (route.tab === "activity" && route.digest ? "activity" : undefined)}
      onSelect={(tab) => move({ type: "tab", tab })} onBack={() => move(back ? { type: "back" } : { type: "tab", tab: "activity" })} />}
    {active && route.tab === "overview" && renderOverview?.(controls)}
    {active && Component ? <section key={active.id} aria-label={active.label}>
      <LeaveGuardContext.Provider value={register}>
        <Component scope={scope} route={route} go={go} refreshKey={refreshKey} viewState={views[route.tab]}
          setViewState={(value) => setViews((previous) => ({ ...previous, [route.tab]: value }))} />
      </LeaveGuardContext.Provider>
    </section> : <Empty>{t("board.noTabs")}</Empty>}
    {prompt !== null && <LeaveDialog message={prompt} choose={choose} />}
  </main></BoardLimitsContext.Provider>;
}
