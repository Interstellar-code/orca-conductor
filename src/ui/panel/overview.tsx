import { useContext, useState, type ReactNode } from "react";
import type { EventsQuery, WorkstreamRunningItem } from "../../shared/views";
import type { FactoryEvent } from "../../shared/work-items";
import { t } from "../i18n";
import { Banner, Button, Empty, ListRow, SectionHeader, Spinner, StateChip, StatusStrip } from "../kit";
import { call } from "../orca";
import { ApprovalCardCompact } from "./approval-card";
import { readApprovals } from "./approvals-data";
import { groupLiveByTeam, pickActivity } from "./overview-model";
import { OpenFactory } from "./open-factory";
import { age } from "./runs-model";
import { selectorOf, type TabProps, type UseTabBadge } from "./tabs";
import { ScopeLease, usePolled } from "./use-polled";

export const useOverviewBadge: UseTabBadge = () => null;

const POLL = 15_000;
const OPTIONS = { restartOnRefresh: true };
const ACTIVITY_OPTIONS = { ...OPTIONS, catchUp: false };
const ACTIVITY_LIMIT = 4;
type Selector = NonNullable<EventsQuery["scope"]>;

async function readActivity(scope: Selector, signal: AbortSignal) {
  const rows: FactoryEvent[] = [];
  let before: string | undefined;
  do {
    signal.throwIfAborted();
    const page = await call("events", { scope, ...(before === undefined ? { limit: 20 } : { before, limit: 200 }) });
    if ("projectId" in scope && page.events.some((event) => event.projectId !== scope.projectId)) {
      throw new Error(t("overview.wrongScope"));
    }
    rows.push(...pickActivity(page.events, ACTIVITY_LIMIT - rows.length));
    before = page.nextBefore ?? undefined;
  } while (rows.length < ACTIVITY_LIMIT && before !== undefined);
  return rows;
}

function ReadSection<T>({ label, result, children }: {
  label: string;
  result: { value: T | null; error: string | null; retry(): void };
  children(value: T): ReactNode;
}) {
  if (result.error !== null) return <Banner tone="error"
    action={<Button variant="ghost" size="sm" onClick={result.retry}>{t("overview.retry")}</Button>}>
    {t("overview.readError", { section: label, error: result.error })}
  </Banner>;
  if (result.value === null) return <div className="row muted" role="status"><Spinner />{t("overview.loading", { section: label })}</div>;
  return children(result.value);
}

export function OverviewTab({ scope, goTo }: TabProps) {
  const lease = useContext(ScopeLease);
  const selector = lease && !lease.aborted ? selectorOf(scope) : null;
  const projectId = selector && "projectId" in selector ? selector.projectId : null;
  const key = selector ? projectId === null ? "all" : `project:${projectId}` : null;
  const summary = usePolled(key, async () => {
    const view = await call("factorySummary", selector!);
    if (view.scope.projectId !== projectId || view.scope.allProjects !== scope.allProjects) throw new Error(t("overview.wrongScope"));
    return view;
  }, POLL, OPTIONS);
  const approvals = usePolled(key, async () => {
    const view = await readApprovals(selector!, { filter: "all", actionableOnly: true, limit: 3 });
    if (view.problems.length) throw new Error(t("overview.incomplete"));
    return view;
  }, POLL, OPTIONS);
  const live = usePolled(key, async () => {
    const view = await call("workstreams", selector!);
    if (projectId !== null && (view.workstreams.some((row) => row.projectId !== projectId) ||
      view.teams.some((team) => team.projectId !== projectId))) throw new Error(t("overview.wrongScope"));
    return { groups: groupLiveByTeam(view), problems: view.projectProblems };
  }, POLL, OPTIONS);
  const activity = usePolled(key, (signal) => readActivity(selector!, signal), POLL, ACTIVITY_OPTIONS);
  const [reportError, setReportError] = useState<{ lease: AbortSignal; error: string } | null>(null);
  if (!scope.ready || !lease || lease.aborted) return null;
  const now = Date.now();

  const navigate: TabProps["goTo"] = (target, hint) => {
    if (!lease.aborted) goTo(target, hint);
  };
  const open = async (target: NonNullable<WorkstreamRunningItem["go"]>) => {
    if (lease.aborted) return;
    if (target.to === "approvals") {
      navigate("approvals", { card: target.id });
      return;
    }
    setReportError(null);
    try {
      const result = await call("openReport", { runId: target.id });
      if (!result.ok) throw new Error(result.error ?? target.id);
    } catch (reason) {
      if (!lease.aborted) setReportError({ lease, error: reason instanceof Error ? reason.message : String(reason) });
    }
  };

  return <div className="stack sidebar-runs sidebar-overview">
    <div className="row wrap">
      {scope.workspacePath ? <Button icon="play" size="sm" onClick={() => navigate("runs", "start-run")}>{t("overview.start")}</Button> : null}
      {scope.projectId !== null ? <OpenFactory key={scope.projectId} projectId={scope.projectId} tab="inbox" label={t("overview.add")} /> : null}
    </div>
    {!selector ? <Empty icon="folder">{t("app.noFocusedProject")}</Empty> : <>
      <ReadSection label={t("overview.summary")} result={summary}>{(view) => <StatusStrip figures={[
        { label: t("overview.intake"), value: view.intake },
        { label: t("overview.inFlight"), value: view.inFlight },
        { label: t("overview.shipped"), value: view.shippedThisWeek },
        { label: t("overview.escalations"), value: view.escalations > 0 ? <span style={{ color: "var(--bad)" }}>{view.escalations}</span> : view.escalations },
      ]} />}</ReadSection>
      <section className="stack">
        <SectionHeader label={t("overview.waiting")} count={approvals.error === null ? approvals.value?.counts.waitingOnYou : undefined}
          action={<Button variant="ghost" size="sm" onClick={() => navigate("approvals")}>{t("overview.approvals")}</Button>} />
        <ReadSection label={t("overview.waiting")} result={approvals}>{({ cards, counts }) => <>
          {counts.oldestSince ? <span className="tiny muted">{t("overview.oldest", { age: age(counts.oldestSince, now) })}</span> : null}
          {counts.waitingOnYou === 0 ? <Empty>{t("approvals.empty")}</Empty> : cards.map((card) =>
            <ApprovalCardCompact key={card.id} card={card} now={now} onOpen={() => navigate("approvals", { card: card.id })} />)}
        </>}</ReadSection>
      </section>
      <section className="stack">
        <SectionHeader label={t("overview.live")} />
        {reportError?.lease === lease ? <Banner tone="error">{t("overview.reportError", { error: reportError.error })}</Banner> : null}
        <ReadSection label={t("overview.live")} result={live}>{({ groups, problems }) => <>
          {problems?.map(({ projectId, projectName, message }) => <Banner key={projectId} tone="error"
            action={<Button variant="ghost" size="sm" onClick={live.retry}>{t("overview.retry")}</Button>}>{projectName}: {message}</Banner>)}
          {groups.length ? groups.map((group) => {
            const label = group.workstreamName ?? t("overview.shared");
            return <div className="stack" key={JSON.stringify([group.projectId, group.workstreamId])}>
              <h3 className="label ellipsis">{scope.allProjects ? t("overview.group", { project: group.projectName, name: label }) : label}</h3>
              {group.rows.map(({ teamKey, teamLabel, stageTitle, item, others }) => {
                const meta = `${item ? `${item.label} ${item.title}` : t("overview.noItem")} · ${stageTitle}`;
                const state = item?.state ?? "idle";
                const badge = <span className="row">{others > 0 ? <span className="tiny muted">{t("overview.others", { count: others })}</span> : null}<StateChip state={state} /></span>;
                return item?.go ? <ListRow key={teamKey} title={teamLabel} meta={<span title={meta}>{meta}</span>} state={state} badge={badge}
                  onOpen={() => { void open(item.go!); }} /> :
                  <div key={teamKey} className="card row kit-list-row">
                    <span className="grow"><strong className="ellipsis">{teamLabel}</strong><span className="mono tiny muted ellipsis" title={meta}>{meta}</span></span>
                    {badge}
                  </div>;
              })}
            </div>;
          }) : !problems?.length && <Empty>{t("overview.noTeams")}</Empty>}
        </>}</ReadSection>
      </section>
      <section className="stack">
        <SectionHeader label={t("overview.activity")} action={scope.projectId ? <OpenFactory key={scope.projectId} projectId={scope.projectId} tab="activity" /> : null} />
        <ReadSection label={t("overview.activity")} result={activity}>{(events) => events.length ?
          <div className="stack">{events.map((event) => <div key={event.id} className="row between">
            <span className="grow ellipsis" title={event.text}>{event.text}</span>
            <span className="tiny muted nowrap">{age(event.at, now)}</span>
          </div>)}</div> : <Empty>{t("overview.noActivity")}</Empty>}</ReadSection>
      </section>
    </>}
  </div>;
}
