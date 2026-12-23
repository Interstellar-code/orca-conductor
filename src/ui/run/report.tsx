import { Fragment, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { addressedTo } from "../../shared/collab";
import { BOARD_RUN_STATUS_MARKS, BOARD_RUN_STATUS_WORDS, type BoardRunStatus } from "../../shared/board-runs";
import { componentsOf } from "../../shared/flow";
import type { RunDetail } from "../../shared/views";
import type { BoardRoute } from "../../shared/board-views";
import type { BoardScope } from "../board/tabs";
import { ReportEvidence } from "../evidence/strip";
import { t } from "../i18n";
import { AgentAvatar, Badge, Button, Chip, Empty, Icon, Spinner, TONE, useNow } from "../kit";
import { memberCounter, memberLegend, memberLimitState } from "../limits/model";
import { call } from "../orca";
import { agoText, componentColor, durationText, EventRow, leadIdOf, liveText, memberTone, overviewOf, pageIcon, pageName, PartyTag, SectionTitle, timeText, tint, useWidth, type ComponentPage } from "./common";
import { useRunDetail } from "./data";
import { endReasonText } from "./end-reason";
import { FactoryFacts, FactoryBadges } from "./factory-line";
import { factoryParts } from "./factory-text";
import { FlowDiagram } from "./diagram";
import { ComponentBody } from "./pages";
import { PlanSignalsPanel } from "./plan-signals";
import { RunEndTime, RunOutcomeBadge, RunOverride } from "./run-end";

// Board posts have no reply IDs; only a later answer addressed to the question's author counts.
function pendingQuestion(run: RunDetail) {
  if (run.mode !== "team" || run.status !== "active" || run.archived) return;
  const answers: RunDetail["posts"] = [];
  for (let index = run.posts.length - 1; index >= 0; index--) {
    const post = run.posts[index]!;
    if (post.kind === "answer") answers.push(post);
    if (post.kind !== "question") continue;
    const member = run.members.find(({ agentId, retired }) => agentId === post.agentId && !retired);
    if (member && !answers.some((answer) => answer.agentId !== member.agentId && addressedTo(answer, member))) {
      return { title: member.title, seq: post.seq };
    }
  }
}

export function RunReport({ runId, scope, embedded, team, boardHref, onBoardNavigate, status, actions, title }: {
  runId: string;
  scope?: BoardScope;
  embedded?: boolean;
  status?: BoardRunStatus;
  actions?: ReactNode | ((run: RunDetail) => ReactNode);
  title?: string;
  team?: string | null;
  boardHref?: (to: "where" | "team", run: RunDetail) => BoardRoute | null;
  onBoardNavigate?: (route: BoardRoute, run: RunDetail) => void;
}) {
  const { run, loading, error, refresh, loadedAt } = useRunDetail(runId, scope);
  const now = useNow(2000);
  const box = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const jump = useRef(false);
  const width = useWidth(box);
  const [page, setPage] = useState<ComponentPage | null>(null);
  const [questionJump, setQuestionJump] = useState<{ seq: number; visit: number }>();
  const [refreshing, setRefreshing] = useState(false);
  const [focusError, setFocusError] = useState<{ runId: string; reason: string } | null>(null);
  const focusAttempt = useRef(0);
  // Only the latest click may report: an older, slower failure must not replace what the last click did.
  const focusAgent = (terminalId: string) => {
    const attempt = ++focusAttempt.current;
    setFocusError(null);
    call("focus", { terminalId }).catch((reason: unknown) => {
      if (attempt === focusAttempt.current) setFocusError({ runId, reason: reason instanceof Error ? reason.message : String(reason) });
    });
  };
  // Another run's failure must not be waiting here when this one is opened again.
  useLayoutEffect(() => {
    focusAttempt.current++;
    setFocusError(null);
  }, [runId]);
  const view = useMemo(() => (run ? overviewOf(run) : null), [run]);
  const live = useMemo(() => Object.fromEntries((run?.members ?? []).map((member) => [member.agentId, member.live])), [run]);
  const question = useMemo(() => run && pendingQuestion(run), [run]);
  // The tab bar is sticky: after a picked part renders, its first lines must sit below the bar, not behind it.
  useLayoutEffect(() => {
    if (!jump.current) return;
    jump.current = false;
    const page = content.current?.querySelector<HTMLElement>(".r-page");
    (page ?? tabs.current)?.scrollIntoView({ block: "start" });
  });

  const failure = error && (embedded
    ? <div role="alert" className="board-runs-error">{t("report.error", { error })} <Button size="sm" onClick={() => void refresh()}>{t("app.retry")}</Button></div>
    : <div role="alert" className="r-callout" style={{ "--tone": "var(--bad)", maxWidth: 520 } as CSSProperties}>
      <Icon name="alert" size={15} />
      <div className="grow">{t("report.error", { error })}</div>
      <Button size="sm" icon="refresh" onClick={() => void refresh()}>{t("app.retry")}</Button>
    </div>);
  if (!run || !view) {
    return (
      <div ref={box} className={`r-root${embedded ? " board-run-embedded" : ""}`}>
        {loading ? <div role="status" className="r-center full"><Spinner /> <span className="muted">{t("report.loading")}</span></div> : null}
        {!loading && failure ? (embedded ? failure : <div className="r-center full">{failure}</div>) : null}
        {!loading && !error ? <div className="r-center full"><Empty icon="alert">{embedded ? t("board.runs.notFound") : t("report.notFound", { id: runId })}</Empty></div> : null}
      </div>
    );
  }

  const pages: ComponentPage[] = embedded ? ["flow", ...componentsOf(run.mode)] : [...componentsOf(run.mode), "flow"];
  const current = page && pages.includes(page) ? page : pages[0]!;
  const leadId = leadIdOf(run);
  const selectPage = (next: ComponentPage) => {
    setPage(next);
    setQuestionJump(undefined);
  };
  const reveal = () => {
    if (embedded) {
      jump.current = true;
      return;
    }
    const node = tabs.current;
    if (node && node.getBoundingClientRect().top > window.innerHeight - 160) node.scrollIntoView({ behavior: "smooth", block: "start" });
  };
  const openHistory = () => {
    if (!embedded) return open("flow");
    box.current?.querySelector<HTMLElement>(".r-page > .stack > .r-panel:last-child")?.scrollIntoView({ block: "start" });
  };
  const open = (next: ComponentPage) => {
    selectPage(next);
    reveal();
  };
  const doRefresh = async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  };
  const latest = [...run.events].reverse().slice(0, 12);
  const countOf = (entry: ComponentPage) => (entry === "flow" ? run.events.length : run.events.filter((event) => event.component === entry).length);
  const where = boardHref?.("where", run);
  const teamRoute = boardHref?.("team", run);
  const answer = question && <Chip on color="var(--warn)" onClick={() => {
    setPage("board");
    setQuestionJump((previous) => ({ seq: question.seq, visit: (previous?.visit ?? 0) + 1 }));
  }}>{t("report.answerMember", { member: question.title })}</Chip>;

  return (
    <div ref={box} className={`r-root${width < 640 ? " narrow" : ""}${embedded ? " board-run-embedded" : ""}`}>
      {failure}
      {focusError?.runId === runId ? <div role="alert" className="r-callout" style={{ "--tone": "var(--bad)", position: "fixed", insetInline: 12, bottom: 12, marginInline: "auto", maxWidth: 520, zIndex: 60 } as CSSProperties}>
        <Icon name="alert" size={15} />
        <div className="grow">{t("report.focusFailed", { reason: focusError.reason })}</div>
        <Button icon="x" variant="ghost" size="sm" title={t("report.focusDismiss")} onClick={() => setFocusError(null)} />
      </div> : null}
      <RunHeader run={run} now={now} leadId={leadId} refreshing={refreshing} loadedAt={loadedAt} onRefresh={doRefresh} embedded={embedded} status={status} title={title} team={team ?? run.boardLocator?.team?.title} answer={answer} onFocusAgent={focusAgent} onWhere={where && onBoardNavigate ? () => onBoardNavigate(where, run) : undefined} onTeam={teamRoute && onBoardNavigate ? () => onBoardNavigate(teamRoute, run) : undefined} />
      {run.archived ? <div className="r-callout" style={{ "--tone": "var(--info)" } as CSSProperties}><Icon name="lock" size={14} />{t("report.archivedReadOnly")}</div> : null}
      <ReportEvidence runId={run.id} />
      {typeof actions === "function" ? actions(run) : actions}
      {embedded && <nav ref={tabs} className="r-tabs" role="tablist" aria-label={t("board.runs.reportParts")} onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const next = pages[(pages.indexOf(current) + (event.key === "ArrowRight" ? 1 : -1) + pages.length) % pages.length]!;
        if (next !== current) open(next);
        (event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[pages.indexOf(next)])?.focus();
      }}>{pages.map((entry) => <button key={entry} type="button" role="tab" aria-selected={entry === current} tabIndex={entry === current ? 0 : -1} className={entry === current ? "on" : ""} style={tint(entry === "flow" ? "var(--flow)" : componentColor(entry))} onClick={() => { if (entry === current) return; selectPage(entry); reveal(); }}><Icon name={entry === "flow" ? "data-flow" : pageIcon(entry)} size={14} /><span>{entry === "flow" ? t("flow.title") : pageName(entry, run.mode)}</span>{entry !== "flow" && <span className="r-tab-count">{countOf(entry)}</span>}</button>)}</nav>}
      {(!embedded || current === "flow") && <>
      {!embedded && <Members run={run} onFocusAgent={focusAgent} />}
      <PlanSignalsPanel run={run} />
      <section className="r-panel r-diagram-panel">
        <FlowDiagram
          run={view}
          pending={null}
          now={now}
          live={live}
          leadId={leadId}
          selected={current}
          onOpen={open}
          onFocusAgent={focusAgent}
          window={24}
          asideBelow={embedded}
          aside={
            <div className="r-aside-flows">
              <SectionTitle icon="activity">{t("flow.recent")}</SectionTitle>
              <div className="r-events">
                {latest.map((event) => <EventRow key={event.seq} event={event} members={run.members} mode={run.mode} now={now} onOpen={() => open(event.component)} />)}
              </div>
              {!latest.length ? <div className="r-empty-line">{t("flow.none")}</div> : null}
              {run.events.length > latest.length ? <button type="button" className="r-link" onClick={openHistory}>{t("flow.viewAll", { count: run.events.length })} <Icon name="arrow-right" size={12} /></button> : null}
            </div>
          }
        />
      </section>
      {embedded && <Members run={run} onFocusAgent={focusAgent} />}
      </>}
      {!embedded && <nav ref={tabs} className="r-tabs" role="tablist">
        {pages.map((entry) => (
          <button key={entry} type="button" role="tab" aria-selected={entry === current} className={entry === current ? "on" : ""} style={tint(entry === "flow" ? "var(--flow)" : componentColor(entry))} onClick={() => selectPage(entry)}>
            <Icon name={pageIcon(entry)} size={14} />
            <span>{pageName(entry, run.mode)}</span>
            <span className="r-tab-count">{countOf(entry)}</span>
          </button>
        ))}
      </nav>}
      {embedded ? <div ref={content}><ComponentBody run={run} page={current} now={now} wide={width >= 760} onFocusAgent={focusAgent} questionJump={questionJump} /></div>
        : <ComponentBody run={run} page={current} now={now} wide={width >= 760} onFocusAgent={focusAgent} questionJump={questionJump} />}
    </div>
  );
}

export function RunHeader({ run, now, leadId, refreshing, loadedAt, onRefresh, embedded, status, title, team, answer, onFocusAgent, onWhere, onTeam }: { run: RunDetail; now: number; leadId: string | null; refreshing: boolean; loadedAt: number; onRefresh(): void; embedded?: boolean; status?: BoardRunStatus; title?: string; team?: string | null; answer?: ReactNode; onFocusAgent?(terminalId: string): void; onWhere?: () => void; onTeam?: () => void }) {
  const active = run.status === "active";
  const end = active ? now : Date.parse(run.endedAt ?? run.updatedAt);
  const factory = run.factory && (!run.archived || embedded) ? factoryParts(run.factory) : null;
  return <RunOverride run={run} labelNote>{(trigger, details) => (
    <header className="r-head">
      <div className="r-head-main">
        <span className="r-head-icon" style={tint(run.mode === "team" ? "var(--c-tasks)" : "var(--c-split)")}><Icon name={run.mode === "team" ? "users" : "split"} size={20} /></span>
        <div className="grow" style={{ minWidth: 0 }}>
          <h1 className="r-title" title={title ?? run.title}>{title ?? run.title}</h1>
          <div className="r-head-badges">
            <Badge tone={run.mode === "team" ? "var(--c-tasks)" : "var(--c-split)"}>{embedded ? t(`board.runs.mode.${run.mode}`) : t(`report.modeTag.${run.mode}`)}</Badge>
            {embedded ? (status ? <span className={`board-runs-status ${status}`}><span aria-hidden="true">{BOARD_RUN_STATUS_MARKS[status]}</span> {BOARD_RUN_STATUS_WORDS[status].toLowerCase()}</span> : null) : <span className={`r-status${active ? " active" : ""}`}>
              <span className={`dot${active ? " live" : ""}`} style={{ "--tone": active ? TONE.working : TONE.idle } as CSSProperties} />
              {active ? t("report.active") : t("report.closed")}
            </span>}
            {embedded ? answer : null}
            {factory ? <FactoryBadges {...factory} /> : <Badge>{run.mode === "team" ? t("session.round", { round: run.round, rounds: run.rounds }) : t("session.batch", { round: run.round })}</Badge>}
            {run.planApproval ? <Badge tone="var(--c-plans)"><Icon name="clipboard" size={11} />{t("session.planApprovalOn")}</Badge> : null}
            {active || (embedded && !run.outcome) ? null : <RunOutcomeBadge outcome={run.outcome} />}
            {run.archived ? <Badge tone="var(--muted-fg)">{t(embedded ? "board.runs.archivedBadge" : "report.archivedBadge")}</Badge> : null}
            {embedded ? null : answer}
            {trigger}
          </div>
        </div>
        <div className="r-head-actions">
          {loadedAt ? <span className="tiny muted" title={new Date(loadedAt).toLocaleTimeString()}>{t("report.refreshed", { ago: agoText(new Date(loadedAt).toISOString(), now) })}</span> : null}
          <Button icon="refresh" size="sm" onClick={onRefresh} disabled={refreshing}>{t("report.refresh")}</Button>
        </div>
      </div>
      <dl className="r-head-facts">
        <div><dt>{t("report.runId")}</dt><dd className="mono">{run.id}</dd></div>
        {factory ? factory.where && onWhere ? <>
          <FactoryFacts item={embedded ? (factory.item ? t("board.runs.item", { item: factory.item }) : t("board.runs.noItem")) : factory.item} where={null} />
          <div className="r-head-factory-fact"><dt>{t("factory.where")}</dt><dd><button type="button" className="r-link" onClick={onWhere}>{factory.where} →</button></dd></div>
        </> : <FactoryFacts item={embedded ? (factory.item ? t("board.runs.item", { item: factory.item }) : t("board.runs.noItem")) : factory.item} where={factory.where ?? (embedded ? t("board.runs.oneOffWhere") : null)} /> : embedded ? <FactoryFacts item={run.itemId ? t("board.runs.item", { item: run.itemId }) : t("board.runs.noItem")} where={t("board.runs.oneOffWhere")} /> : null}
        {(embedded || run.boardLocator) && <div><dt>{t("board.runs.team")}</dt><dd className="mono">{team && onTeam ? <button type="button" className="r-link" onClick={onTeam}>{team} →</button> : team || t("board.runs.noTeam")}</dd></div>}
        {embedded && !leadId ? null : <div><dt>{embedded ? t("board.runs.teamLead") : t("report.lead")}</dt><dd><PartyTag name={t("flow.lead")} tone="var(--lead)" onClick={onFocusAgent && leadId && !(embedded && run.archived) ? () => onFocusAgent(leadId) : undefined} /></dd></div>}
        <div><dt>{t("report.created")}</dt><dd>{timeText(run.createdAt)}</dd></div>
        {!active && run.endedAt ? (
          <div><dt>{t("runEnd.ended")}</dt><dd><RunEndTime endedAt={run.endedAt} /></dd></div>
        ) : !embedded ? (
          <div><dt>{t("report.updated")}</dt><dd title={new Date(run.updatedAt).toLocaleString()}>{agoText(run.updatedAt, now)}</dd></div>
        ) : null}
        {!active && run.endReason ? <div><dt>{t("runEnd.reasonLabel")}</dt><dd>{endReasonText(run.endReason)}</dd></div> : null}
        <div><dt>{active ? t("report.runningFor") : t("report.lasted")}</dt><dd>{durationText(end - Date.parse(run.createdAt))}</dd></div>
      </dl>
      {details}
      {run.reason ? <div className="r-reason"><span className="r-field-label">{t("report.reason")}</span> <span>{run.reason}</span></div> : null}
    </header>
  )}</RunOverride>;
}

function Members({ run, onFocusAgent }: { run: RunDetail; onFocusAgent(terminalId: string): void }) {
  const count = memberCounter(run.members, run);
  const legend = memberLegend(run.members, run);
  const limited = legend.some(({ tone }) => tone === "limit");
  const skillsLabel = t("report.memberSkills");
  return (
    <section className="r-members">
      <SectionTitle icon="users" right={<span className="tiny muted">{count.active}{count.replaced > 0 ? ` · ${t("board.limits.replacedCount", { count: count.replaced })}` : null}</span>}>{t("app.members")}</SectionTitle>
      {!run.members.length ? <div className="r-empty-line">{t("app.noMembers")}</div> : null}
      <div className="r-members-row">
        {run.members.map((member) => {
          const state = memberLimitState(member, run, run.members);
          const { tone, pulse } = memberTone(member, member.live, state.tone);
          const runtime = member.agent ? (member.model ? `${member.agent} · ${member.model}` : member.agent) : null;
          const skills = member.skills?.length ? member.skills.map((name) => {
            const missing = member.skillsMissing?.includes(name);
            return { missing, text: missing ? t("report.memberSkillMissing", { name }) : name };
          }) : null;
          const focusTitle = t("report.focus");
          return (
            <button key={member.agentId} type="button" className={`r-member${member.retired ? " retired" : ""}${state.tone === "limit" ? " r-member-limit" : ""}${state.replaced ? " r-member-replaced" : ""}`} onClick={() => onFocusAgent(member.agentId)} title={skills ? `${focusTitle}\n${skillsLabel} ${skills.map(({ text }) => text).join(", ")}` : focusTitle}>
              <span className="r-member-avatar">
                <AgentAvatar agent={member.agent ?? "unknown"} model={member.model} size={32} title={runtime ?? member.role} />
                <span className={`r-member-dot${pulse ? " live" : ""}`} style={{ "--tone": tone } as CSSProperties} />
              </span>
              <span className="r-member-text">
                <span className="r-member-line">
                  <span className="r-member-name ellipsis">{member.title}</span>
                  <span className="r-member-state" style={{ "--tone": tone } as CSSProperties} title={member.live && state.tone !== "limit" ? `${t("report.liveState")}: ${liveText(member.live)} · ${t(`session.state.${member.state}`)}` : undefined}>
                    {state.text ?? (member.live ? liveText(member.live) : t(`session.state.${member.state}`))}
                  </span>
                  <Icon name="terminal" size={12} style={{ color: "var(--muted-fg)" }} />
                </span>
                <span className="r-member-sub ellipsis" title={runtime ?? undefined}>{member.role}{runtime ? <> · <span className="mono">{runtime}</span></> : null}</span>
                {state.replaces && <span className="r-member-sub">{state.replaces}</span>}
                {state.note && <span className="r-member-note">{state.note}</span>}
                {skills && <span className="r-member-skills">
                  {skillsLabel} {skills.map(({ text, missing }, index) => <Fragment key={index}>
                    {index > 0 ? ", " : null}{missing ? <span className="warn">{text}</span> : text}
                  </Fragment>)}
                </span>}
              </span>
            </button>
          );
        })}
      </div>
      {(limited || count.replaced > 0) && (
        <div className="r-legend" aria-label={t("board.limits.memberLegend")}>
          {legend.map(({ tone, text }) => <span className={`r-legend-${tone}`} key={tone}><span className="dot" />{text}</span>)}
        </div>
      )}
    </section>
  );
}
