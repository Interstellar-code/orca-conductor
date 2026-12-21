import { useEffect, useMemo, useRef, useState } from "react";
import type { ApprovalCard as Card, ApprovalLink, MemberPlanRun } from "../../../shared/views";
import { t } from "../../i18n";
import { Banner, Button, Empty, Spinner, useNow } from "../../kit";
import { call, orca } from "../../orca";
import { agoText } from "../../run/common";
import { lastShown, lastText } from "../../panel/approval-last";
import { ApprovalActions } from "../../panel/approval-actions";
import { ApprovalCard, type ApprovalPolicy } from "../../panel/approval-card";
import { readApprovals, useApprovals } from "../../panel/approvals-data";
import { ComingUpList } from "../../panel/approvals";
import { TakenOver } from "../../panel/taken-over";
import type { PanelScope } from "../../panel/tabs";
import { RefreshEpoch, usePolled } from "../../panel/use-polled";
import type { BoardTabProps } from "../tabs";
import { defaultPlanRun, planRunLabel, sortPlanRuns, sortPlans, statTiles } from "./approvals-model";
import { JevAdvice } from "./jev-advice";
import { DecidedByJev } from "./decided-by-jev";
import "./approvals.css";

const policy: ApprovalPolicy = () => ({ kind: "disabled", reason: t("board.approvals.unavailable") });

export function BoardApprovalsTab(props: BoardTabProps) {
  const scope = useMemo<PanelScope>(() => ({ ready: true, allProjects: "allProjects" in props.scope,
    projectId: "projectId" in props.scope ? props.scope.projectId : null, workspacePath: null }), [props.scope]);
  const state = props.viewState && typeof props.viewState === "object" ? props.viewState as { pickedRun?: string } : {};
  const route = props.route.tab === "approvals" ? props.route : null;
  if (route?.run && route.projectId && scope.projectId && route.projectId !== scope.projectId) {
    return <section className="stack board-approvals">
      <header className="board-approval-header"><h2>{t("board.runs.approvalsHeading")}</h2></header>
      <p role="status">{t("board.approvals.runOutsideScope")}</p>
    </section>;
  }
  return <RefreshEpoch.Provider value={props.refreshKey}><Approvals key={JSON.stringify([props.scope, route?.run])} scope={scope} selector={props.scope}
    cardId={route?.card} targetProject={route?.projectId} runId={route?.run} go={props.go}
    pickedId={route?.run ?? state.pickedRun ?? null} onPick={(pickedRun) => { if (!route?.run) props.setViewState({ ...state, pickedRun }); }} /></RefreshEpoch.Provider>;
}

function Approvals({ scope, selector, cardId, targetProject, runId, pickedId, onPick, go }: { scope: PanelScope; selector: BoardTabProps["scope"]; cardId?: string; targetProject?: string; runId?: string; pickedId: string | null; onPick(id: string): void; go: BoardTabProps["go"] }) {
  const outsideScope = !!targetProject && "projectId" in selector && selector.projectId !== targetProject;
  const targetSelector = targetProject ? { projectId: targetProject } : selector;
  const runScope = runId && targetProject ? { ...scope, allProjects: false, projectId: targetProject } : scope;
  const { value: view, error, retry } = useApprovals(runScope, "all", runId);
  const target = usePolled(cardId && !outsideScope ? JSON.stringify([targetSelector, cardId]) : null,
    () => readApprovals(targetSelector, { filter: "all", cardId }), 15_000);
  const targetCard = target.value?.cards.find((card) => card.id === cardId);
  const targetRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (targetCard) {
      targetRef.current?.focus();
      targetRef.current?.scrollIntoView({ block: "nearest" });
    }
  }, [cardId, targetCard?.id]);
  const [comingUp, setComingUp] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);
  const [openingPanel, setOpeningPanel] = useState(false);
  const [endedTitle, setEndedTitle] = useState<string | null>(null);
  const previousRuns = useRef(new Map<string, string>());
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const now = useNow();
  const picked = defaultPlanRun(view?.memberPlans ?? [], pickedId);
  useEffect(() => {
    if (!view) return;
    if (pickedId && !view.memberPlans.some((run) => run.runId === pickedId)) {
      const title = previousRuns.current.get(pickedId);
      if (title) setEndedTitle(title);
      onPick(picked?.runId ?? "");
    } else if (!pickedId && picked) {
      onPick(picked.runId);
    }
    previousRuns.current = new Map(view.memberPlans.map((run) => [run.runId, run.title]));
  }, [view, pickedId, picked?.runId, onPick]);
  const fullComingUp = usePolled(showAll ? JSON.stringify(selector) : null, async () => {
    const result = await call("boardComingUp", selector);
    if (result.scope.allProjects !== ("allProjects" in selector)
      || result.scope.projectId !== ("projectId" in selector ? selector.projectId : null)) throw new Error(t("approvals.incomplete"));
    return result;
  }, 15_000);
  const open = async (card: Card, link: ApprovalLink) => {
    setOpenError(null);
    try {
      const result = await call("openApprovalLink", { ...selector, cardId: card.id, revision: card.revision, kind: link.kind });
      if (!active.current) return;
      if (!result.ok) throw new Error(result.message);
      if (result.target?.kind === "run") {
        const report = await call("openReport", { runId: result.target.runId });
        if (!report.ok) throw new Error(report.error);
      }
    } catch (reason) { if (active.current) setOpenError(t("approvals.openFailed", { error: reason instanceof Error ? reason.message : String(reason) })); }
  };
  const openPanel = async () => {
    setOpenError(null);
    setOpeningPanel(true);
    try {
      await orca().plugin.request("api.openConductorPanel", {});
    } catch (reason) {
      if (active.current) setOpenError(t("board.approvals.openPanelFailed", { error: reason instanceof Error ? reason.message : String(reason) }));
    } finally {
      if (active.current) setOpeningPanel(false);
    }
  };
  const tiles = view && !error && !view.problems.length ? statTiles(view.counts) : null;
  const labels = [t("board.approvals.waitingOnYou"), t("board.approvals.waitingOnLead"), t("board.approvals.escalated"), t("board.approvals.approvedToday", { byYou: "–", byLeads: "–" })];
  return <section className="stack board-approvals">
    <header className="board-approval-header"><h2>{t(runId ? "board.runs.approvalsHeading" : "board.tabs.approvals")}</h2>{!runId && <p className="small muted">{t("board.approvals.description")}</p>}</header>
    {!runId && <div className="board-approval-stats">{labels.map((label, index) => <div className={`card board-approval-stat tone-${tiles?.[index]?.tone ?? "muted"}`} key={index}>
      <strong>{tiles?.[index]?.value ?? "–"}</strong><span className="small muted">{tiles?.[index]?.label ?? label}</span>
    </div>)}</div>}
    <div className="board-approval-columns">
      <section className="stack board-approval-queue"><div className="board-approval-section-head"><h3>{t("board.approvals.waitingOnYou")}</h3>{view && <span className="board-approval-count">{view.counts.waitingOnYou}</span>}</div>
        {error && <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{t(view ? "approvals.staleView" : "approvals.readFailed", { error })}</Banner>}
        {view?.problems.length ? <Banner tone="warn">{t("approvals.incomplete")}<ul>{view.problems.map((problem, i) => <li key={i}>{problem}</li>)}</ul></Banner> : null}
        {openError && <Banner tone="error">{openError}</Banner>}
        {!view && !error && <Spinner />}
        {view?.last && lastShown(view.last, now) && <Banner tone="info">{lastText(view.last, now)}</Banner>}
        {view?.last && lastShown(view.last, now) && view.last.undoable && <p className="tiny muted">{t("board.approvals.unavailable")}</p>}
        {cardId && target.error && <Banner tone="error" action={<Button size="sm" onClick={target.retry}>{t("app.retry")}</Button>}>{target.error}</Banner>}
        {cardId && target.value?.problems.length ? <Banner tone="warn">{t("approvals.incomplete")}</Banner> : null}
        {cardId && (outsideScope || target.value && !target.error && !target.value.problems.length && !targetCard) && <p role="status">Approval not found in this scope.</p>}
        {view && !view.cards.length && !targetCard && !error && !view.problems.length && <div className="board-approval-empty small muted">{t("approvals.emptyHint")}</div>}
        {(targetCard ? [targetCard, ...(view?.cards ?? []).filter((card) => card.id !== targetCard.id)] : view?.cards ?? []).map((card) => <ApprovalCard key={`${card.id}:${card.revision}`} card={card} now={now} policy={policy} onOpen={(link) => void open(card, link)} targetRef={card.id === targetCard?.id ? targetRef : undefined}
          compact={false} openAgents={() => go({ tab: "settings", section: "agents" }, { from: "approvals" })}
          renderActions={(_, links) => <>
            {card.advice && card.project.id && !(card === targetCard ? target.error : error) &&
              <JevAdvice advice={card.advice} projectId={card.project.id} />}
            {card.kind === "ui-check" ? <>
            <span className="tiny muted">{t("board.evidence.handoff")}</span>
            <div className="row wrap">
              {links}
              {card.actions.slice().sort((a, b) => Number(a.name === "approve") - Number(b.name === "approve")).map(action => <span className="stack" key={action.name}>
                <Button size="sm" variant={action.name === "approve" ? "primary" : undefined}
                  disabled={openingPanel || !action.enabled} onClick={() => void openPanel()}>{action.label}</Button>
                {!action.enabled && action.why && <span className="tiny muted">{action.why}</span>}
              </span>)}
            </div>
          </> : <>
            {card.escalation?.reason === "flow-problems" && card.escalation.workstreamId && card.project.id &&
              <Button size="sm" onClick={() => go({ tab: "workstreams", projectId: card.project.id!, workstream: card.escalation!.workstreamId, edit: true, problems: true }, { from: "approvals" })}>{t("board.workstreams.edit.openFromEscalation")}</Button>}
            <ApprovalActions ownerControls="view" openPanel={() => void openPanel()} opening={openingPanel} open={links} takeOver={card.escalation?.reason === "stalled"} />
          </>}</>} />)}
        {!runId && <DecidedByJev scope={selector} now={now} openPanel={openPanel} opening={openingPanel} />}
        {!runId && <TakenOver scope={scope} owner={false} />}
        {!runId && view && <ComingUpList {...(showAll && fullComingUp.value ? fullComingUp.value : view.comingUp)} open={comingUp} limit={showAll ? 200 : 5} onToggle={() => setComingUp(!comingUp)} />}
        {comingUp && view && view.comingUp.total > 5 && !showAll && <Button size="sm" onClick={() => setShowAll(true)}>{t("board.approvals.seeAll")}</Button>}
        {showAll && fullComingUp.error && <Banner tone="error" action={<Button size="sm" onClick={fullComingUp.retry}>{t("app.retry")}</Button>}>{fullComingUp.error}</Banner>}
      </section>
      <section className="stack board-approval-plans"><div className="board-approval-section-head"><h3>{t("board.approvals.plansHeading")}</h3></div>
        {endedTitle && <p className="small muted" role="status">{t("board.approvals.runEnded", { title: endedTitle })}</p>}
        {error && <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{t(view ? "approvals.staleView" : "approvals.readFailed", { error })}</Banner>}
        {view && <MemberPlans runs={view.memberPlans} picked={picked} onPick={(id) => { setEndedTitle(null); onPick(id); }} now={now} />}
      </section>
    </div>
  </section>;
}

function MemberPlans({ runs, picked, onPick, now }: { runs: MemberPlanRun[]; picked: MemberPlanRun | null; onPick(id: string): void; now: number }) {
  const [error, setError] = useState<string | null>(null);
  if (!picked) return <Empty icon="clipboard"><strong>{t("board.approvals.noRuns")}</strong><p>{t("board.approvals.noRunsHint")}</p></Empty>;
  const statuses = ["pending", "rejected", "approved"] as const;
  const counts = [picked.counts.waiting, picked.counts.sentBack, picked.counts.approved];
  return <>
    <div className="board-plan-toolbar"><Button size="sm" onClick={() => { setError(null); void call("openReport", { runId: picked.runId }).then((result) => { if (!result.ok) setError(result.error ?? ""); }, (reason: unknown) => setError(String(reason))); }}>{picked.title} →</Button>
    <label className="small board-plan-pick">{t("board.approvals.pickRun")}<select className="select" value={picked.runId} onChange={(event) => onPick(event.target.value)}>
      {sortPlanRuns(runs).map((run) => <option key={run.runId} value={run.runId}>{planRunLabel(run)}{run.counts.waiting ? ` · ${run.counts.waiting}` : ""}</option>)}
    </select></label></div>
    {error && <Banner tone="error">{error}</Banner>}
    <p className="small muted">{t("board.approvals.plansAbout")}</p>
    <div className="board-plan-stats">{statuses.map((status, i) => <div className={`card board-plan-stat plan-${status}`} key={status}><strong>{counts[i]}</strong><p className="small muted">{t(`flow.plans.${status}`)}</p></div>)}</div>
    {!picked.plans.length && <Empty icon="clipboard"><strong>{t("board.approvals.noPlans")}</strong><p>{t("board.approvals.noPlansHint")}</p></Empty>}
    {sortPlans(picked.plans).map((plan) => <article className="card stack board-plan" key={plan.taskId}>
      <div className="row wrap board-plan-head"><strong>{plan.taskId} · {plan.title}</strong><span className={`board-plan-status plan-${plan.status}`}>{t(`flow.plans.${plan.status}`)}</span></div>
      <p className="tiny muted">{[plan.member ?? plan.role, plan.status !== "pending" ? t(plan.delivered ? "flow.plans.delivered" : "flow.plans.notDelivered") : null, t("flow.tasks.updated", { ago: agoText(plan.updatedAt, now) })].filter(Boolean).join(" · ")}</p>
      <div className={`board-plan-fields${plan.verdict ? " has-verdict" : ""}`}><div><span className="tiny muted">{t("board.approvals.planLabel")}</span><p className="board-plan-text">{plan.text}</p></div>
      {plan.verdict && <div><span className="tiny muted">{t("board.approvals.leadLabel")}</span><p className="board-plan-verdict">{plan.verdict}</p></div>}</div>
    </article>)}
  </>;
}
