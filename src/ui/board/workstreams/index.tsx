import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ITEM_STATE_ICONS, type BoardProjectView, type BoardTab } from "../../../shared/board-views";
import type { WorkstreamDraft } from "../../../shared/workstream-draft";
import { t } from "../../i18n";
import { call } from "../../orca";
import type { BoardTabProps } from "../tabs";
import { WorkstreamCanvas, readWorkstreamDraft } from "./edit-canvas";
import { newDraft, type Draft } from "./edit-model";
import { GateNotify, StageSkillWarnings } from "./inspector-shell";
import { buildFlowModel, waitingRows, type WaitingRow } from "./model";
import { useWorkstreams } from "./use-workstreams";
import { useJev } from "../jev/use-jev";

type Props = BoardTabProps & {
  projects: readonly BoardProjectView[]; defaultProjectId?: string; hasTab(tab: BoardTab): boolean; headerActions?: ReactNode; panelFooter?: ReactNode;
};
type ViewState = { projectId?: string; workstream?: string; block?: string; showRuns?: boolean; reopen?: boolean };
type OpenDraft = WorkstreamDraft & { recovered?: boolean; initialProblems?: boolean; initialDirty?: boolean };
const text = (key: string, vars?: Record<string, string | number>) => t(`board.workstreams.${key}`, vars);
const glowStates = ["working", "waiting", "needs", "escalated"] as const;

/** A value the view-mode panel shows but cannot change: plain text, not an input. */
function Fact({ label, value }: { label: string; value: string }) {
  return <dl className="wf-fact"><dt>{label}</dt><dd>{value}</dd></dl>;
}

function WaitingRail({ title, rows, error = false }: { title: string; rows: readonly WaitingRow[]; error?: boolean }) {
  if (!error && !rows.length) return null;
  return <section className="wf-waiting" aria-label={title}>
    <h4 className="wf-cap">{title}</h4>
    {error ? <small className="wf-note">{t("board.waiting.unavailable")}</small> : <>
      <ol className="wf-waiting-list" role="list">
        {rows.slice(0, 5).map((item) => <li className="wf-running" key={item.itemId}>
          <span aria-hidden="true">{ITEM_STATE_ICONS.waiting}</span>
          <span className="wf-run-copy"><strong>{item.label} {item.title}</strong><small>{item.workstream}</small><small>{item.text}</small></span>
        </li>)}
      </ol>
      {rows.length > 5 && <small className="wf-note">{t("board.waiting.more", { count: rows.length - 5 })}</small>}
    </>}
  </section>;
}

export function WorkstreamsTab(props: Props) {
  const state = (props.viewState && typeof props.viewState === "object" ? props.viewState : {}) as ViewState;
  const route = props.route.tab === "workstreams" ? props.route : null;
  const targetProject = route?.projectId;
  const projectId = "projectId" in props.scope
    ? targetProject && targetProject !== props.scope.projectId ? null : props.scope.projectId
    : props.projects.find((project) => project.projectId === (route?.edit ? targetProject ?? state.projectId : state.projectId ?? targetProject))?.projectId
      ?? (targetProject ? null : props.projects.find((project) => project.projectId === props.defaultProjectId)?.projectId ?? props.projects[0]?.projectId ?? null);
  if (!projectId) return <p>{t("app.noFocusedProject")}</p>;
  return <WorkstreamsProject key={projectId} {...props} projectId={projectId} state={state} route={targetProject && targetProject !== projectId ? null : route} />;
}

function WorkstreamsProject({ projectId, state, route, ...props }: Omit<Props, "route"> & {
  projectId: string; state: ViewState; route: Extract<BoardTabProps["route"], { tab: "workstreams" }> | null;
}) {
  const { value, error, capacity, capacityError, skills, loading, retry } = useWorkstreams(projectId, props.refreshKey);
  const [teamName, setTeamName] = useState<string | null>(null);
  const [openError, setOpenError] = useState<string | null>(null);
  const [draft, setDraft] = useState<OpenDraft | null>(null);
  const [recovery, setRecovery] = useState<{ draft?: WorkstreamDraft | null; error?: string }>();
  const [recoveryAttempt, setRecoveryAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void readWorkstreamDraft(projectId).then(
      draft => { if (active) setRecovery({ draft }); },
      (reason: unknown) => { if (active) setRecovery({ error: reason instanceof Error ? reason.message : String(reason) }); },
    );
    return () => { active = false; };
  }, [projectId, recoveryAttempt]);
  const [applied, setApplied] = useState<{ projectId: string; routeKey: string; message: string; warning?: string | null } | null>(null);
  const draftTrigger = useRef<HTMLButtonElement>(null);
  const restoreDraftTrigger = useRef(false);
  const closeDraft = useCallback(() => { restoreDraftTrigger.current = true; setDraft(null); }, []);
  useLayoutEffect(() => {
    if (!draft && restoreDraftTrigger.current) {
      restoreDraftTrigger.current = false;
      draftTrigger.current?.focus();
    }
  }, [draft]);
  const modal = useRef<HTMLDialogElement>(null);
  const teamTrigger = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { if (teamName) modal.current?.showModal(); }, [teamName]);
  function closeTeam() {
    modal.current?.close();
    setTeamName(null);
    teamTrigger.current?.focus();
  }
  const update = (patch: Partial<ViewState>) => props.setViewState({ ...state, ...patch });
  const routeKey = route?.edit ? JSON.stringify([projectId, route.workstream]) : "";
  const chosen = routeKey && applied?.routeKey !== routeKey ? route?.workstream : state.workstream ?? route?.workstream;
  const selected = state.block ?? route?.block;
  const entry = chosen ? value?.flows.flows.find((flow) => flow.id === chosen) : value?.flows.flows[0];
  const bad = chosen ? value?.flows.bad.find((flow) => flow.id === chosen) : !entry ? value?.flows.bad[0] : undefined;
  const live = value?.live.workstreams.find((flow) => flow.id === entry?.id);
  const savedFlows = value?.flows;
  const allFlows = useMemo(() => Object.fromEntries((savedFlows?.flows ?? []).map(({ id, flow }) => [id, flow])), [savedFlows]);
  const occupied = useMemo(() => new Set([...Object.keys(allFlows), ...(savedFlows?.bad.map(row => row.id) ?? [])]), [savedFlows, allFlows]);
  function openDraft(id: string, flow: WorkstreamDraft["flow"], baseDigest: string | null, initialProblems?: boolean) {
    setDraft({ sessionId: crypto.randomUUID(), id, baseDigest, originalName: flow.name, flow, initialProblems });
  }
  function startNew({ id, flow, baseDigest }: Draft, initialDirty = false) {
    setDraft({ sessionId: crypto.randomUUID(), id, baseDigest, originalName: flow.name, flow, initialDirty });
  }
  const base = draft ?? (entry && { id: entry.id, flow: entry.flow });
  const canvasLive = draft ? value?.live.workstreams.find(flow => flow.id === draft.id) : live;
  const baseId = base?.id;
  const baseFlow = entry?.id === baseId ? entry?.flow : base?.flow;
  const baseProblems = entry?.id === baseId ? entry?.problems : undefined;
  const baseStages = entry?.id === baseId ? entry?.stageNumbers : undefined;
  const settings = value?.settings;
  const jev = useJev(projectId, error ? null : settings?.settings ?? null);
  const jevSettings = jev.live ? settings?.settings : undefined;
  const teams = value?.stageTeams;
  const view = useMemo(() => baseId && baseFlow ? {
    flow: baseFlow, id: baseId, live: canvasLive, problems: baseProblems, stages: baseStages,
    settings, jevSettings, teams, skills, showRuns: state.showRuns !== false, flows: allFlows, now: Date.now(),
  } : null, [baseId, baseFlow, canvasLive, baseProblems, baseStages, settings, jevSettings, teams, skills, state.showRuns, allFlows]);
  const model = useMemo(() => view && buildFlowModel(view), [view]);
  const waiting = waitingRows(capacity);
  const handoffs = new Map((capacity?.waiting ?? []).filter((row) => row.kind === "handoff").map((row) => [row.itemId, row.text]));
  const block = entry?.flow.blocks.find((item) => item.id === selected);
  const routeDraft = useRef("");
  useEffect(() => {
    if (!recovery || draft) return;
    if (recovery.draft) {
      routeDraft.current = routeKey;
      setDraft({ ...recovery.draft, recovered: true, initialProblems: route?.problems });
      setRecovery({});
      return;
    }
    if (state.reopen && value) {
      update({ reopen: false });
      routeDraft.current = routeKey;
      if (entry) openDraft(entry.id, entry.flow, entry.digest);
      return;
    }
    if (!routeKey) { routeDraft.current = ""; return; }
    if (!entry || entry.id !== route?.workstream || routeDraft.current === routeKey) return;
    routeDraft.current = routeKey;
    openDraft(entry.id, entry.flow, entry.digest, route.problems);
  });
  const team = value?.teams.find((item) => item.title === teamName || item.file.split("/").pop()?.replace(/\.team\.json$/, "") === teamName);
  const usage = value?.live.teams.find((item) => item.teamKey === team?.file || item.teamKey === teamName);
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === "Escape" && !draft && !teamName && selected) update({ block: "" }); };
    window.addEventListener("keydown", close); return () => window.removeEventListener("keydown", close);
  });
  const recoveryError = recovery?.error ? text("edit.recoveryReadFailed", { message: recovery.error }) : null;
  if (!draft && ((loading && !value) || !recovery || recovery.draft)) return <p role="status">{text("loading")}</p>;
  const projectPicker = "allProjects" in props.scope && props.projects.length > 1 &&
    <label>{text("project")} <select className="select" value={projectId} onChange={(event) => update({ projectId: event.target.value, workstream: "", block: "" })}>{props.projects.map((project) => <option key={project.projectId} value={project.projectId}>{project.name}</option>)}</select></label>;
  const waitingRail = <WaitingRail title={t("board.waiting.title")} rows={waiting} error={capacityError} />;
  return <section className="wf-host">
    {applied?.projectId === projectId && <><p role="status">{applied.message}</p>{applied.warning && <p role="alert">{applied.warning}</p>}</>}
    {recoveryError && <p role="alert">{recoveryError} <button className="btn sm" type="button" onClick={() => {
      setRecovery(undefined);
      setRecoveryAttempt(count => count + 1);
    }}>Retry</button></p>}
    {error && <div className="fb-error" role="alert">{text("error", { message: error })} <button className="btn sm" type="button" onClick={retry}>Retry</button></div>}
    {jev.error && <div className="fb-error" role="alert">{t("board.jev.error")} <button className="btn sm" type="button" onClick={jev.retry}>{t("app.retry")}</button></div>}
    {draft && value?.settingsError && <div className="fb-error" role="alert">{value.settingsError} <button className="btn sm" type="button" onClick={retry}>{t("app.retry")}</button></div>}
    {value?.presetsError && <div className="fb-error" role="alert">{text("presetsError", { message: value.presetsError })} <button className="btn sm" type="button" onClick={retry}>{t("board.error.retry")}</button></div>}
    {!value && projectPicker}
    {!model && waitingRail}
    {error && (!value || !model) && <WaitingRail title={t("board.waiting.handoffs")} rows={waitingRows(capacity, "handoff")} />}
    {value && <>
      <header className="wf-header">
        {projectPicker && <div inert={!!draft} className="wf-picker">{projectPicker}</div>}
        <div className="wf-picker">
          <nav className="wf-ws" aria-label="Workstreams" inert={!!draft}>
            {value.flows.flows.map((flow) => <button className={view?.id === flow.id ? "chip on" : "chip"} type="button" aria-pressed={view?.id === flow.id} key={flow.id} onClick={() => update({ workstream: flow.id, block: "" })}><span className="wf-swatch" style={{ backgroundColor: flow.flow.color }} />{flow.flow.name}</button>)}
            {value.flows.bad.map((flow) => <button className={bad?.id === flow.id ? "chip on" : "chip"} type="button" aria-pressed={bad?.id === flow.id} key={flow.id} onClick={() => update({ workstream: flow.id, block: "" })}>⚠ {flow.id}</button>)}
          </nav>
          {entry && <button ref={draftTrigger} className="btn sm" type="button" aria-pressed={!!draft} disabled={!!draft} onClick={() => openDraft(entry.id, entry.flow, entry.digest)}>{text("edit.openDraft")}</button>}
          {value.settings && <button className="btn sm" type="button" disabled={!!draft} onClick={() => startNew(newDraft(occupied))}>{text("edit.new")}</button>}
        </div>
        {(entry || props.headerActions) && <div className="wf-header-actions">
          {entry?.id === view?.id && entry && <>
            <span className="wf-saved muted">{text("savedPath", { path: entry.path })}</span>
            <label className="wf-toggle"><input type="checkbox" checked={state.showRuns !== false} onChange={(event) => update({ showRuns: event.target.checked })} /> {text("showRuns")}</label>
          </>}
          {props.headerActions}
        </div>}
      </header>
      {!draft && !entry && !bad && (chosen ? <p role="status">Workstream not found in this project.</p> : <p>{text("noFiles")} <code>orca-conductor workstreams install development</code></p>)}
      {!draft && bad && <div role="alert">{bad.code}: {bad.message}<p>{bad.path}</p>{bad.issuePath && <p>{bad.issuePath}</p>}</div>}
    </>}
      {view && model && <>
        {model.problems.length > 0 && <div role="alert" className="wf-problems"><p>{text("problems", { name: view.flow.name, count: model.problems.length })}</p>{model.problems.map((problem, i) => <div key={i}>{problem.blockId ? <button type="button" onClick={() => update({ block: problem.blockId! })}>{problem.text}</button> : problem.text}</div>)}</div>}
        {!draft && selected && !block && <p className="muted">{text("missingBlock", { name: view.flow.name })}</p>}
        <WorkstreamCanvas key={view.id} view={view} savedModel={model} draft={draft} projectId={projectId} flows={allFlows} occupied={occupied} running={canvasLive?.running}
          path={value?.flows.flows.find(flow => flow.id === view.id)?.path ?? `.conductor/workstreams/${view.id}.flow.json`}
          selectedId={block?.id ?? null} onSelect={id => update({ block: id ?? "" })}
          onCross={target => update({ workstream: target.workstream, block: target.block })}
          go={(target, options) => {
            if (options?.from === "workstreams" && options.block && target.tab === "settings" && target.section === "commands") {
              props.go(target, { from: "workstreams", snapshot: { ...state, projectId, workstream: entry?.id, block: options.block, reopen: !!entry } });
            } else props.go(target, options);
          }} fork={next => startNew(next, true)} close={closeDraft} applied={(result, warning) => {
            const count = result.returned.length;
            const moved = count ? text("edit.savedMoved", { count }) : "";
            if ("view" in result) {
              const { flow, id } = result.view;
              update({ workstream: id, block: "" });
              setApplied({ projectId, routeKey, message: text("edit.saved", {
                file: `.conductor/workstreams/${id}.flow.json`, blocks: flow.blocks.length, links: flow.links.length,
              }) + moved, warning: [result.eventError, warning].filter(Boolean).join(" ") });
            } else {
              update({ workstream: "", block: "" });
              setApplied({ projectId, routeKey, message: text("edit.deleted", { name: draft?.originalName ?? view.flow.name }) + moved, warning });
            }
            closeDraft();
            retry();
          }} rail={draft?.baseDigest !== null && <aside className="wf-running-rail" aria-label={text("runningNow")}>
            <h3 className="wf-cap">{text("runningNow")}</h3>
            {state.showRuns === false || !model.running.length
              ? <small className="wf-note">{state.showRuns === false ? text("runsHidden") : text("nothingRunning", { name: view.flow.name })}</small>
              : model.running.map((row) => <button className="wf-running" type="button" aria-pressed={block?.id === row.id} key={row.id} disabled={!!draft} onClick={() => update({ block: row.id })}>
                <span className={`wf-live-dot wf-live-${row.live.state}`} aria-hidden="true" />
                <span className="wf-run-copy">
                  <strong>{row.stage && <span className="wf-stchip">{text("stage", { stage: row.stage })}</span>} {row.title}</strong>
                  <small>{row.text}</small>
                  {model.items.filter((item) => item.blockId === row.id && item.state === "waiting" && handoffs.has(item.itemId)).map((item) => <small className="wf-wait-reason" key={item.itemId}><span aria-hidden="true">{ITEM_STATE_ICONS.waiting}</span> {item.title} · {handoffs.get(item.itemId)}</small>)}
                </span>
              </button>)}
            {waitingRail}
            <div className="wf-glow">
              <h4 className="wf-cap">{text("glow")}</h4>
              {glowStates.map((status) => <span className="wf-key" key={status}>
                <span className={`wf-live-dot wf-live-${status}`} aria-hidden="true" />
                {text(status === "needs" ? "needsYou" : status)}
              </span>)}
            </div>
            <div className="wf-legend">
              <span className="wf-cap">{text("now", { name: view.flow.name })}</span>
              <span>{model.summaryLine}</span>
            </div>
          </aside>} inspector={block && <aside className="wf-panel" aria-label={block.title}><button type="button" className="wf-close btn sm icon ghost" aria-label={text("close")} onClick={() => update({ block: "" })}>×</button><small>{block.kind === "team" ? text("teamStage", { stage: model.stageOf[block.id] ?? "" }) : block.kind}</small><h3>{block.title}</h3>
            {block.kind === "team" && <button className="btn sm" ref={teamTrigger} type="button" onClick={() => setTeamName(block.team)}>{text("seeTeam")}</button>}
            {block.kind === "start" && <Fact label="Where items come from" value={block.sub} />}
            {block.kind === "team" && <><Fact label="Team" value={block.team} />
              <StageSkillWarnings warnings={model.nodes.find(node => node.id === block.id)?.skillWarnings} />
              <Fact label={text("doneWhen")} value={model.nodes.find((node) => node.id === block.id)?.lines[1] ?? ""} /></>}
            {block.kind === "decision" && <><Fact label="Question" value={block.question} /><Fact label="Decision point" value={block.point ?? ""} /><p>{model.nodes.find((node) => node.id === block.id)?.lines[1]}</p></>}
            {block.kind === "command" && <Fact label={text("command")} value={model.nodes.find((node) => node.id === block.id)?.lines[0] ?? ""} />}
            {block.kind === "end" && <p>{block.sub}</p>}
            {block.kind === "gate" && <><p>{text("escalateAfter")}: {block.timeoutHours % 24 === 0 ? text("day", { count: block.timeoutHours / 24 }) : text("hours", { count: block.timeoutHours })}</p><GateNotify go={props.go} /></>}
            {block.kind === "command" && <p>{text("whatItDoes")}: {text(block.mode === "run" ? "runThenContinue" : "checkYesNo")}</p>}
            {value?.settingsError && <p role="alert">{text("commandsError", { message: value.settingsError })}</p>}
            <h4>{text("itemsHere")}</h4>{model.items.filter((item) => item.blockId === block.id).map((item) => <div key={item.itemId}><strong>{item.title}</strong><p>{item.meta}{item.go && props.hasTab(item.go.to === "run" ? "runs" : "approvals") && <> · <button type="button" className="btn inline-link" onClick={() => item.go && props.go(item.go.to === "run" ? { tab: "runs", run: item.go.id } : { tab: "approvals", card: item.go.id, projectId }, { from: "workstreams" })}>{text(item.go.to === "run" ? "openRun" : "openApproval")}</button></>}</p>{item.state === "waiting" && handoffs.has(item.itemId) && <p className="wf-wait-reason"><span aria-hidden="true">{ITEM_STATE_ICONS.waiting}</span> {handoffs.get(item.itemId)}</p>}</div>)}{props.panelFooter}</aside>} />
      </>}
    {teamName && <dialog ref={modal} className="wf-modal-backdrop" aria-modal="true" aria-label={teamName}
      onCancel={(event) => { event.preventDefault(); closeTeam(); }}
      onKeyDown={(event) => {
        if (event.key !== "Tab") return;
        const buttons = event.currentTarget.querySelectorAll("button");
        const first = buttons[0], last = buttons[buttons.length - 1];
        if (event.target !== (event.shiftKey ? first : last)) return;
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }}>
      <div className="wf-modal"><h2>{teamName}</h2>{value?.teamsError && <p role="alert">{value.teamsError}</p>}{team?.team ? <><p>{text("mode")}: {team.team.mode}</p><p>{text("lead")}: {[team.team.lead.agent, team.team.lead.model, team.team.lead.effort].filter(Boolean).join(" · ")}</p><p>{text("usedBy")}: {usage?.stages.map((stage) => `${stage.workstream} › ${stage.stageTitle}`).join(", ") || text("noStage")}</p>{(usage?.stages.length ?? 0) > 1 && <p>{text("sharedBy", { count: usage!.stages.length })}</p>}<h3>{text("roles")}</h3>{team.team.roles.map((role) => <p key={role.name}>{role.name} · {[role.agent, role.model, role.effort].filter(Boolean).join(" · ")}</p>)}<p>{team.file}</p></> : <p>Team file not found: {teamName}</p>}
      {openError && <p role="alert">{openError}</p>}<button type="button" onClick={closeTeam}>{text("close")}</button>{props.hasTab("teams") && team ? <button type="button" onClick={() => props.go({ tab: "teams", team: team.file, projectId }, { from: "workstreams" })}>{text("editTeam")}</button> : !props.hasTab("teams") && team && value && <button type="button" onClick={() => { setOpenError(null); void call("openTeamFile", { root: value.flows.root, file: team.file }).then((result) => { if (!result.ok) setOpenError(result.error ?? team.file); }, (reason: unknown) => setOpenError(reason instanceof Error ? reason.message : String(reason))); }}>{text("openTeamFile")}</button>}</div>
    </dialog>}
  </section>;
}
