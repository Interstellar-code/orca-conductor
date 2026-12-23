import { useEffect, useRef, useState } from "react";
import type { LeadView, RunListEntry, RunListQuery } from "../../shared/views";
import { t } from "../i18n";
import { Badge, Banner, Button, Empty, Field, Icon, ListRow, SectionHeader, Spinner, useNow } from "../kit";
import { call } from "../orca";
import { FactoryRowMeta } from "../run/factory-line";
import { factoryParts } from "../run/factory-text";
import { RunEndTime, RunOutcomeBadge } from "../run/run-end";
import { OpenFactory } from "./open-factory";
import { PinnedRun } from "./pinned-run";
import { age, collectActiveRuns, collectFactoryRuns, defaultRunsView, otherActiveRuns, rowState, RUNS_PAGE_SIZE, splitRuns, startOfToday, type RunsView } from "./runs-model";
import { StartCard, type LaunchIdentity } from "./start-card";
import { selectorOf, type TabProps, type UseTabBadge } from "./tabs";
import { usePolled } from "./use-polled";

const RUNS_POLL_MS = 15_000;
const UNSEEN_PIN_TIMEOUT_MS = 30_000;
const MINUTE_MS = 60_000;
const readRuns = (query: RunListQuery) => call("runs", query);

export function useRunsBadge(scope: Parameters<UseTabBadge>[0]): ReturnType<UseTabBadge> {
  const selector = selectorOf(scope);
  const projectId = selector && "projectId" in selector ? selector.projectId : undefined;
  const { value } = usePolled(selector ? projectId ?? "" : null, async () => {
    const page = await readRuns({ scope: "live", status: "active", limit: 1, ...(projectId ? { projectId } : {}) });
    return page.total;
  }, RUNS_POLL_MS);
  return value === null ? null : { count: value, tone: "primary" };
}

type Workspace = { workspaceId: string | null; path: string | null };
export const inWorkspace = (a: Workspace | null, b: Workspace | null) => {
  if (!a || !b) return a === b;
  if (a.workspaceId !== null && b.workspaceId !== null) return a.workspaceId === b.workspaceId;
  return a.path !== null && a.path === b.path;
};

interface RunPin {
  launch: LaunchIdentity;
  /** The source workspace, while waiting for focus to follow New worktree. */
  source: Workspace | null;
  seen: boolean;
}

export function RunsTab({ scope, state, refresh, hint, hintId, consumeHint, visible = true }: TabProps & { visible?: boolean }) {
  const focused = scope.ready ? state.focused : null;
  const focus = useRef<{ workspace: Workspace | null; generation: number }>({ workspace: null, generation: 0 });
  if (scope.ready && !inWorkspace(focused, focus.current.workspace)) {
    focus.current = { workspace: focused, generation: focus.current.generation + 1 };
  }
  const origin = focus.current;
  const [pin, setPin] = useState<RunPin | null>(null);
  const [stopPin, setStopPin] = useState<LeadView | null>(null);
  const [viewChoice, setViewChoice] = useState<RunsView | null>(null);
  const [showEnded, setShowEnded] = useState(false);
  const openLeads = state.leads.filter((lead) => !lead.ended);
  const localLeads = focused ? openLeads.filter((lead) => inWorkspace(focused, lead)) : [];
  const pinnedLead = pin ? openLeads.find((lead) => lead.terminalId === pin.launch.terminalId) : undefined;
  // Follow the same launch across focus changes without restarting its wait.
  const waitingLaunch = pin && !pin.seen && !pinnedLead ? pin.launch : null;
  useEffect(() => {
    if (!waitingLaunch) return;
    const timer = setTimeout(() => {
      setPin((current) => current?.launch === waitingLaunch && !current.seen ? null : current);
    }, UNSEEN_PIN_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [waitingLaunch]);
  const atDestination = Boolean(pin && inWorkspace(focused, pin.launch));
  const pinValid = Boolean(pin && (atDestination || (pin.source && inWorkspace(focused, pin.source))) && (!pin.seen || pinnedLead));
  if (scope.ready && pin) {
    if (!pinValid) setPin(null);
    else if ((atDestination && pin.source) || (pinnedLead && !pin.seen)) {
      setPin({ ...pin, source: atDestination ? null : pin.source, seen: pin.seen || !!pinnedLead });
    }
  }
  const stoppedHere = focused && state.leads.find((entry) => entry.run?.stopCleanup && inWorkspace(focused, entry));
  const lead = stopPin ? state.leads.find((entry) => entry.terminalId === stopPin.terminalId && entry.run?.id === stopPin.run?.id) ?? stopPin
    : pinValid ? pinnedLead : localLeads[0] ?? (stoppedHere || undefined);
  if (!scope.ready && !stopPin) return null;
  const selector = selectorOf(scope);

  const onLaunched = (launch: LaunchIdentity) => {
    const latest = focus.current;
    const moved = latest.generation - origin.generation;
    if (moved === 0 || (moved === 1 && inWorkspace(latest.workspace, launch))) {
      setStopPin(null);
      setPin({ launch, source: inWorkspace(latest.workspace, launch) ? null : origin.workspace, seen: false });
    }
    refresh();
  };

  return (
    <div className="stack sidebar-runs">
      <StartCard key={focused?.path ?? focused?.workspaceId ?? "no-workspace"} focused={focused} presets={state.presets} onLaunched={onLaunched}
        hintId={hint === "start-run" ? hintId : null} consumeHint={consumeHint} />
      {!selector && !stopPin ? <Empty icon="folder">{t("app.noFocusedProject")}</Empty> : (
        <section className="stack" aria-label={t("runs.workspace")}>
          <SectionHeader label={t("runs.workspace")} />
          {localLeads.length > 1 || (stopPin && localLeads.some((entry) => entry.terminalId !== stopPin.terminalId)) ? <Field label={t("runs.pinned.picker")}>
            <select className="select" value={lead?.terminalId ?? ""} onChange={(event) => {
              const selected = localLeads.find((entry) => entry.terminalId === event.target.value);
              if (selected) {
                setStopPin(null);
                setPin({ launch: { terminalId: selected.terminalId, workspaceId: selected.workspaceId, path: selected.path }, source: null, seen: true });
              }
            }}>
              {!localLeads.some((entry) => entry.terminalId === lead?.terminalId) ? <option value={lead?.terminalId ?? ""} disabled>{lead?.teamTitle ?? t("runs.locating")}</option> : null}
              {localLeads.map((entry) => <option key={entry.terminalId} value={entry.terminalId}>{entry.run?.title ?? entry.teamTitle}</option>)}
            </select>
          </Field> : null}
          {lead ? <PinnedRun key={lead.terminalId} lead={lead} visible={visible} refresh={refresh} onEnd={() => setPin(null)}
            stopEnabled={visible && scope.ready && inWorkspace(focused, lead)} stopRetained={!!stopPin} onStop={() => setStopPin(lead)} />
            : <Empty icon="users">{t(pinValid ? "runs.locating" : "runs.pinned.empty")}</Empty>}
        </section>
      )}
      {selector && visible ? <RunsLists projectId={"projectId" in selector ? selector.projectId : undefined} boardProjectId={scope.projectId}
        pinnedId={lead?.run?.id ?? null} viewChoice={viewChoice} setViewChoice={setViewChoice}
        showEnded={showEnded} toggleEnded={() => setShowEnded(!showEnded)} /> : null}
    </div>
  );
}

function Loading({ children }: { children: string }) {
  return <div className="row sidebar-runs-loading" role="status"><Spinner />{children}</div>;
}

function RunListError({ message, retry }: { message: string; retry(): void }) {
  return <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{message}</Banner>;
}

function RunRowMeta({ entry, allProjects }: { entry: RunListEntry; allProjects: boolean }) {
  const stage = [entry.factory?.workstreamName, entry.factory?.blockTitle].filter(Boolean).join(" › ");
  return [allProjects && entry.projectName !== entry.team ? entry.projectName : null, entry.team, stage].filter(Boolean).join(" · ");
}

function RunsLists({ projectId, boardProjectId, pinnedId, viewChoice, setViewChoice, showEnded, toggleEnded }: {
  projectId: string | undefined;
  boardProjectId: string | null;
  pinnedId: string | null;
  viewChoice: RunsView | null;
  setViewChoice(view: RunsView): void;
  showEnded: boolean;
  toggleEnded(): void;
}) {
  const now = useNow(MINUTE_MS);
  const key = projectId ?? "";
  const activeOnly = viewChoice === "all";
  const active = usePolled(`${activeOnly ? "all" : "factory"}:${key}`, (signal) => (
    activeOnly ? collectActiveRuns(readRuns, projectId, signal) : collectFactoryRuns(readRuns, projectId, signal)
  ), RUNS_POLL_MS);
  const ended = usePolled(key, () => readRuns({
    scope: "all", status: "closed", limit: RUNS_PAGE_SIZE, endedAfter: startOfToday(Date.now()), ...(projectId ? { projectId } : {}),
  }), MINUTE_MS);
  const [reportError, setReportError] = useState<string | null>(null);
  const view = viewChoice ?? (active.value ? defaultRunsView(active.value) : null);
  const allRuns = view === "all";
  const group = active.value ? splitRuns(active.value, allRuns, pinnedId) : null;
  const hidden = active.value && !allRuns ? otherActiveRuns(active.value, pinnedId) : 0;
  const ids = active.value?.ids;
  const showPin = pinnedId !== null && ids?.has(pinnedId) && (allRuns || ids.get(pinnedId) || ids.size === 1);
  const viewLabel = t(view ? `runs.list.${view}` : "runs.list.active");
  const openReport = (runId: string) => {
    setReportError(null);
    void call("openReport", { runId }).then((result) => {
      if (!result.ok) setReportError(result.error ?? t("runs.pinned.reportFailed"));
    }, (reason: unknown) => setReportError(String(reason)));
  };

  return <>
    {reportError ? <Banner tone="error">{reportError}</Banner> : null}
    <section className="stack" aria-label={viewLabel}>
      <SectionHeader label={viewLabel} count={group?.total} action={view || active.error ?
        <button type="button" className="btn ghost sm sidebar-list-toggle" onClick={() => setViewChoice(allRuns ? "factory" : "all")}>
          {t(allRuns ? "runs.list.factory" : "runs.list.all")}<Icon name="right" />
        </button> : null
      } />
      {active.error ? <RunListError message={t("runs.list.activeError", { error: active.error })} retry={active.retry} /> : null}
      {!group && !active.error ? <Loading>{t("runs.list.activeLoading")}</Loading> : null}
      {group?.total === 0 ? <Empty icon="layers">{t(showPin ? "runs.list.shownAbove" : allRuns ? "runs.list.noActive" : "runs.list.noFactory")}</Empty> : null}
      {group?.entries.map((entry) => {
        const state = rowState(entry);
        const rowAge = age(entry.createdAt, now);
        const onOpen = () => openReport(entry.id);
        if (!allRuns && entry.factory) {
          const parts = factoryParts(entry.factory);
          const title = parts.rowTitle ?? entry.title;
          const project = projectId === undefined && entry.projectName !== entry.team ? entry.projectName : null;
          const status = parts.checks ?? t(state === "needs" ? "app.state.blocked" : state === "idle" ? "app.state.waiting" : "app.state.working");
          const ariaLabel = t("factory.rowLabel", { fields: [title, project, entry.team, parts.where, parts.round, status, rowAge].filter(Boolean).join(", ") });
          return <ListRow key={entry.id} title={title} meta={<FactoryRowMeta project={project} team={entry.team} {...parts} />}
            state={state} badge={parts.checks ? <Badge tone="var(--info)"><span className="factory-row-checks">{parts.checks}</span></Badge> : undefined}
            age={rowAge} ariaLabel={ariaLabel} onOpen={onOpen} />;
        }
        return <ListRow key={entry.id} title={entry.factory ? `${entry.factory.itemLabel} ${entry.factory.itemTitle}` : entry.title}
          meta={<RunRowMeta entry={entry} allProjects={projectId === undefined} />} state={state} age={rowAge} onOpen={onOpen} />;
      })}
      {group && group.total > group.entries.length ? <span className="tiny muted">{t("runs.list.showing", { shown: group.entries.length, total: group.total })}</span> : null}
      {hidden > 0 ? <p className="tiny muted">{t("runs.list.other", { count: hidden })} · <button type="button" className="btn inline-link"
        aria-label={t("runs.list.showOther")} onClick={() => setViewChoice("all")}>{t("runs.list.all")}</button></p> : null}
    </section>
    <section className="stack" aria-label={t("runs.list.ended")}>
      <SectionHeader label={t("runs.list.ended")} count={ended.value?.total} action={
        <button type="button" className="btn ghost sm sidebar-list-toggle" aria-expanded={showEnded} onClick={toggleEnded}>
          {t(showEnded ? "runs.list.hide" : "runs.list.show")}<Icon name={showEnded ? "up" : "right"} />
        </button>
      } />
      {ended.error ? <RunListError message={t("runs.list.endedError", { error: ended.error })} retry={ended.retry} /> : null}
      {!ended.value && !ended.error ? <Loading>{t("runs.list.endedLoading")}</Loading> : null}
      {showEnded && ended.value ? <>
        {ended.value.total === 0 ? <Empty icon="clock">{t("runs.list.noEnded")}</Empty> : null}
        {ended.value.entries.map((entry) => <ListRow key={entry.id} title={entry.title} badge={<RunOutcomeBadge outcome={entry.outcome} />}
          meta={<><RunRowMeta entry={entry} allProjects={projectId === undefined} />{entry.endedAt ? <> · <RunEndTime endedAt={entry.endedAt} /></> : null}
            {entry.archived ? <span className="archive-tag">{t("archive.archivedTag")}</span> : null}
            {entry.id === pinnedId ? <span className="archive-tag">{t("runs.list.pinnedAbove")}</span> : null}</>}
          onOpen={() => openReport(entry.id)} />)}
        {ended.value.total > ended.value.entries.length ? <div className="row wrap">
          <span className="tiny muted">{t("runs.list.showing", { shown: ended.value.entries.length, total: ended.value.total })}</span>
          <OpenFactory key={boardProjectId} projectId={boardProjectId} tab="archive" />
        </div> : null}
      </> : null}
    </section>
  </>;
}
