import { useEffect, useRef, useState } from "react";
import { TEAM_MODES, type TeamMode } from "../../shared/modes";
import { runtimeLabel } from "../../shared/team";
import type { LeadView, PendingBriefView } from "../../shared/views";
import { t } from "../i18n";
import { Badge, Banner, Button, Dot, Icon, SectionHeader, Segmented, StateChip, useNow } from "../kit";
import { call } from "../orca";
import { agoText } from "../run/common";
import { RunEndTime, RunOutcomeBadge, RunOverride } from "../run/run-end";
import { PlanApproval } from "./grant-card";
import { StopRunControl, useStopEligibility } from "./stop-run";

function chipState(state: string): "working" | "needs" | "idle" {
  return state === "working" ? "working" : state === "blocked" || state === "attention" || state === "failed" ? "needs" : "idle";
}

function Brief({ lead, pending, refresh }: { lead: LeadView; pending: PendingBriefView; refresh(): void }) {
  const now = useNow(1000);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      const result = await call("confirmBrief", { terminalId: lead.terminalId });
      if (!result.ok) throw new Error(t("runs.pinned.confirmFailed"));
      refresh();
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  return (
    <div className="callout stack sidebar-pinned-brief">
      <div className="strong">{t(pending.confirmed ? "runs.pinned.briefConfirmed" : "flow.brief.pendingTitle")}</div>
      {!pending.confirmed ? <span className="tiny muted">{t("runs.pinned.briefHint")} · {agoText(pending.at, now)}</span> : null}
      <h3 className="h3">{pending.brief.title}</h3>
      <div className="stack sidebar-brief-list"><span className="label">{t("flow.brief.goal")}</span><p>{pending.brief.goal}</p></div>
      {(["requirements", "acceptance", "constraints", "outOfScope"] as const).map((field) => pending.brief[field].length ? (
        <div key={field} className="stack sidebar-brief-list">
          <span className="label">{t(`flow.brief.${field}`)} · {pending.brief[field].length}</span>
          <ul>{pending.brief[field].map((line, index) => <li key={index}>{line}</li>)}</ul>
        </div>
      ) : null)}
      {pending.tasks.length ? <div className="stack sidebar-brief-list">
        <span className="label">{t("flow.brief.plannedTasks")} · {pending.tasks.length}</span>
        <ol>{pending.tasks.map((task, index) => <li key={index}>{task.title}{task.role ? ` · ${task.role}` : ""}</li>)}</ol>
      </div> : null}
      <span className="tiny muted">{t("flow.brief.roles")}: {pending.roles.join(", ")} · {t("flow.brief.rounds")}: {pending.rounds}</span>
      {pending.confirmed ? <span className="small ok row"><Icon name="check" />{t("app.confirmed")}</span> : <>
        <Button variant="primary" icon="play" disabled={busy} onClick={() => void confirm()}>{t("app.confirm")}</Button>
        <span className="tiny muted">{t("app.confirmHint")}</span>
      </>}
      {error ? <Banner tone="error">{error}</Banner> : null}
      {pending.plan ? <PlanApproval key={JSON.stringify([pending.plan.path, pending.plan.phase, pending.plan.digest])}
        lead={lead} plan={pending.plan} canApprove={!pending.confirmed} ownerControls="owner" /> : null}
    </div>
  );
}

/** Stop tracking asks first: the run is forgotten only after the owner confirms. */
function StopTrackingConfirm({ onCancel, onConfirm }: { onCancel(): void; onConfirm(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current!;
    const card = node.closest<HTMLElement>(".sidebar-pinned");
    const section = node.closest("section");
    const panel = node.closest<HTMLElement>('[role="tabpanel"]');
    node.showModal();
    // Taken away while still open (Stop became available, the lead ended, or a review covered the card): keep focus near.
    return () => {
      if (!node.open || node.isConnected) return;
      if (card?.closest("[hidden]")) panel?.querySelector<HTMLButtonElement>(`section[aria-label="${t("runs.stop.review")}"] button`)?.focus();
      else if (card?.isConnected) card.querySelector<HTMLButtonElement>(`button[aria-label="${t("runs.pinned.focusLead")}"]`)?.focus();
      else if (section) { section.tabIndex = -1; section.focus(); }
    };
  }, []);
  // close() hands focus back to the Stop tracking button before the dialog is removed.
  return <dialog ref={dialog} className="fb-dialog" aria-labelledby="stop-tracking-title" aria-describedby="stop-tracking-text" onClose={onCancel}>
    <div className="stack"><h3 id="stop-tracking-title" className="h3">{t("runs.pinned.endConfirmTitle")}</h3>
    <p id="stop-tracking-text" className="small muted">{t("runs.pinned.endConfirmText")}</p>
    <div className="row wrap">
      <Button onClick={() => dialog.current?.close()}>{t("runs.pinned.endCancel")}</Button>
      <Button variant="danger" onClick={() => { dialog.current?.close(); onConfirm(); }}>{t("runs.pinned.end")}</Button>
    </div></div>
  </dialog>;
}

export function PinnedRun({ lead, visible, refresh, onEnd, stopEnabled, stopRetained, onStop }: {
  lead: LeadView; visible: boolean; refresh(): void; onEnd(): void; stopEnabled: boolean; stopRetained: boolean; onStop(): void;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmingEnd, setConfirmingEnd] = useState(false);
  const run = lead.run;
  const active = run?.status === "active";
  const { eligible: stopAvailable, reason: stopReason } = useStopEligibility(active && stopEnabled ? run.id : null);
  const stopReplacesEnd = Boolean(run && (run.stopCleanup || stopRetained || (active && stopAvailable)));
  // A dialog whose button or card went away is gone for good: it must not come back with them.
  useEffect(() => { if (stopReplacesEnd || lead.ended || !visible) setConfirmingEnd(false); }, [stopReplacesEnd, lead.ended, visible]);
  const endTrigger = useRef<HTMLSpanElement>(null);
  const endFailed = useRef(false);
  // The button is disabled while the request runs, which drops focus: give it back after a failure.
  useEffect(() => {
    if (busy || !endFailed.current) return;
    endFailed.current = false;
    endTrigger.current?.querySelector("button")?.focus();
  }, [busy]);
  const state = chipState(lead.state);
  let done = 0;
  let doing = 0;
  let todo = 0;
  for (const task of run?.tasks ?? []) {
    if (task.state === "done") done++;
    if (task.state === "doing") doing++;
    if (task.state === "todo") todo++;
  }
  const total = done + doing + todo;
  const focus = (terminalId: string) => {
    setError(null);
    void call("focus", { terminalId }).catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)));
  };
  const setMode = async (mode: TeamMode) => {
    if (busy || lead.locked) return;
    setBusy(true);
    setError(null);
    try {
      const result = await call("setMode", { terminalId: lead.terminalId, mode });
      if (!result.ok) throw new Error(result.error);
      refresh();
    } catch (reason) { setError(t("app.modeSwitchFailed", { error: reason instanceof Error ? reason.message : String(reason) })); }
    finally { setBusy(false); }
  };
  const end = async () => {
    setBusy(true);
    setError(null);
    try {
      await call("endSession", { terminalId: lead.terminalId });
      onEnd();
      refresh();
    } catch (reason) { endFailed.current = true; setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  const openReport = (runId: string) => {
    setError(null);
    void call("openReport", { runId }).then((result) => {
      if (!result.ok) setError(result.error ?? t("runs.pinned.reportFailed"));
    }, (reason: unknown) => setError(String(reason)));
  };

  const report = run ? <Button icon="external" size="sm" onClick={() => openReport(run.id)}>{t("app.openReport")}</Button> : null;
  return (
    <div className="card stack sidebar-pinned">
      <div className="row between">
        <div className="row grow">
          <Dot tone={state === "working" ? "var(--ok)" : state === "needs" ? "var(--warn)" : undefined} />
          <div className="stack grow sidebar-pinned-title">
            <h3 className="h3 ellipsis" title={run?.title ?? lead.teamTitle}>{run?.title ?? lead.teamTitle}</h3>
            <span className="mono tiny muted ellipsis">{lead.teamTitle} · {t("runs.pinned.lead")} {runtimeLabel(lead.team.lead)} · {run?.factory ? run.factory.itemLabel : t("runs.pinned.adHoc")}</span>
          </div>
        </div>
        {active || !run ? <StateChip state={state} /> : null}
        <Button icon="terminal" variant="ghost" size="sm" title={t("runs.pinned.focusLead")} onClick={() => focus(lead.terminalId)} />
      </div>
      {run?.status === "closed" ? <RunOverride key={run.id} run={run}>{(trigger, details) => <div className="stack">
        <div className="row wrap run-end-meta">
          <RunOutcomeBadge outcome={run.outcome} />
          {run.endedAt ? <span className="small muted">{t("runEnd.ended")} <RunEndTime endedAt={run.endedAt} /></span> : null}
          {trigger}
        </div>{details}
      </div>}</RunOverride> : null}
      {lead.pendingBrief ? <Brief key={lead.pendingBrief.revision ?? lead.pendingBrief.at} lead={lead} pending={lead.pendingBrief} refresh={refresh} /> : null}
      <div className="stack" role="group" aria-label={t("mode.label")}>
        <div className="row between">
          <span className="label">{t("mode.label")}</span>
          {lead.locked ? <Badge tone="var(--warn)"><Icon name="lock" size={11} />{t("app.lockedBadge")}</Badge> : null}
        </div>
        <Segmented<TeamMode> stretch value={lead.effective} disabled={busy || lead.locked !== null} onChange={(mode) => void setMode(mode)}
          options={TEAM_MODES.map((mode) => ({ value: mode, label: t(`mode.${mode}`), title: t(`mode.${mode}Hint`) }))} />
        <span className="tiny muted">{lead.locked ? t("app.modeLocked", { mode: t(`mode.${lead.locked}`) }) : t(`mode.${lead.effective}Hint`)}</span>
      </div>
      <div className="stack sidebar-pinned-members">
        <SectionHeader label={t("app.members")} count={lead.members.length} />
        {lead.members.length ? lead.members.map((member) => {
          const detail = run?.members.find((entry) => entry.agentId === member.terminalId);
          const memberState = chipState(detail?.state === "attention" || detail?.state === "failed" ? detail.state : member.state);
          return <div key={member.terminalId} className="row sidebar-member">
            <Dot tone={memberState === "working" ? "var(--ok)" : memberState === "needs" ? "var(--warn)" : undefined} />
            <span className="mono tiny ellipsis grow" title={member.title}>{member.title}</span>
            <StateChip state={memberState} />
            <Button icon="terminal" variant="ghost" size="sm" title={t("runs.pinned.focusMember", { name: member.title })} onClick={() => focus(member.terminalId)} />
          </div>;
        }) : <span className="tiny muted">{t("app.noMembers")}</span>}
      </div>
      {run ? <div className="stack sidebar-pinned-tasks">
        <div className="row between"><span className="label">{t("runs.pinned.tasks")}</span><span className="tiny muted">{t("runs.pinned.taskCounts", { doing, todo, done })}</span></div>
        {total ? <div className="progress" role="progressbar" aria-label={t("runs.pinned.tasks")} aria-valuenow={done} aria-valuemax={total}><div style={{ width: `${done / total * 100}%` }} /></div> : null}
      </div> : null}
      {error ? <Banner tone="error">{error}</Banner> : null}
      {run && stopReplacesEnd ? <StopRunControl key={run.id} run={run} enabled={stopEnabled && !busy && !lead.ended}
        cleanupEnabled={stopEnabled && !busy}
        onSubmitted={onStop} refresh={refresh} actions={report} /> : <div className="row wrap">
        {report}
        {!lead.ended ? <>
          <span ref={endTrigger} style={{ display: "contents" }}><Button variant="danger" size="sm" disabled={busy} onClick={() => setConfirmingEnd(true)}>{t("runs.pinned.end")}</Button></span>
          {confirmingEnd ? <StopTrackingConfirm onCancel={() => setConfirmingEnd(false)} onConfirm={() => void end()} /> : null}
          <span className="tiny muted">{t("runs.pinned.endHint")}</span>
          {active && stopReason ? <span className="tiny muted">{stopReason}</span> : null}
        </> : null}
      </div>}
    </div>
  );
}
