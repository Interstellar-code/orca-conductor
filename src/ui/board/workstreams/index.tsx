import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { BoardProjectView, BoardTab } from "../../../shared/board-views";
import { t } from "../../i18n";
import { call } from "../../orca";
import type { BoardTabProps } from "../tabs";
import { FlowCanvas } from "./canvas";
import { DraftCanvas, type DraftCanvasProps } from "./edit-canvas";
import { newDraft, type Draft } from "./edit-model";
import { buildFlowModel } from "./model";
import { useWorkstreams } from "./use-workstreams";

type Props = BoardTabProps & {
  projects: readonly BoardProjectView[]; hasTab(tab: BoardTab): boolean; headerActions?: ReactNode; panelFooter?: ReactNode;
};
type ViewState = { projectId?: string; workstream?: string; block?: string; showRuns?: boolean };
const text = (key: string, vars?: Record<string, string | number>) => t(`board.workstreams.${key}`, vars);
const glowStates = ["working", "waiting", "needs", "escalated"] as const;

export function WorkstreamsTab(props: Props) {
  const state = (props.viewState && typeof props.viewState === "object" ? props.viewState : {}) as ViewState;
  const route = props.route.tab === "workstreams" ? props.route : null;
  const targetProject = route?.projectId;
  const projectId = "projectId" in props.scope
    ? targetProject && targetProject !== props.scope.projectId ? null : props.scope.projectId
    : props.projects.find((project) => project.projectId === (route?.edit ? targetProject ?? state.projectId : state.projectId ?? targetProject))?.projectId ?? (targetProject ? null : props.projects[0]?.projectId ?? null);
  const { value, error, loading, retry } = useWorkstreams(projectId, props.refreshKey);
  const [teamName, setTeamName] = useState<string | null>(null);
  const [fitKey, setFitKey] = useState(0);
  const [openError, setOpenError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Omit<DraftCanvasProps, "close" | "fork"> | null>(null);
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
  const chosen = route?.edit ? route.workstream : state.workstream ?? route?.workstream;
  const selected = state.block ?? route?.block;
  const entry = chosen ? value?.flows.flows.find((flow) => flow.id === chosen) : value?.flows.flows[0];
  const bad = chosen ? value?.flows.bad.find((flow) => flow.id === chosen) : !entry ? value?.flows.bad[0] : undefined;
  const live = value?.live.workstreams.find((flow) => flow.id === entry?.id);
  const allFlows = Object.fromEntries((value?.flows.flows ?? []).map(({ id, flow }) => [id, flow]));
  const occupied = new Set([...Object.keys(allFlows), ...(value?.flows.bad.map(row => row.id) ?? [])]);
  function startNew({ id, flow, baseDigest }: Draft) {
    if (!projectId) return;
    setDraft({ id, projectId, baseDigest, path: "", source: flow, flows: allFlows, occupied, go: props.go });
  }
  const model = entry ? buildFlowModel({ flow: entry.flow, id: entry.id, live, problems: entry.problems, stages: entry.stageNumbers, settings: value?.settings, showRuns: state.showRuns !== false, flows: allFlows, now: Date.now() }) : null;
  const block = entry?.flow.blocks.find((item) => item.id === selected);
  const routeDraft = useRef("");
  const draftRouteKey = route?.edit && projectId && entry && entry.id === route.workstream ? JSON.stringify([projectId, entry.id]) : "";
  useEffect(() => {
    if (!draftRouteKey) { routeDraft.current = ""; return; }
    if (!projectId || !entry || routeDraft.current === draftRouteKey) return;
    routeDraft.current = draftRouteKey;
    setDraft({ id: entry.id, projectId, baseDigest: entry.digest, path: entry.path, source: entry.flow,
      flows: allFlows, occupied, running: live?.running, go: props.go, initialProblems: route?.problems });
  });
  const team = value?.teams.find((item) => item.title === teamName || item.file.split("/").pop()?.replace(/\.team\.json$/, "") === teamName);
  const usage = value?.live.teams.find((item) => item.teamKey === team?.file || item.teamKey === teamName);
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === "Escape" && !draft && !teamName && selected) update({ block: "" }); };
    window.addEventListener("keydown", close); return () => window.removeEventListener("keydown", close);
  });
  if (draft) return <section className="wf-host"><DraftCanvas key={`${draft.projectId}/${draft.id}`} {...draft} fork={startNew} close={closeDraft} /></section>;
  if (!projectId) return <p>{t("app.noFocusedProject")}</p>;
  if (loading) return <p role="status">{text("loading")}</p>;
  return <section className="wf-host">
    {error && <div className="fb-error" role="alert">{text("error", { message: error })} <button className="btn sm" type="button" onClick={retry}>Retry</button></div>}
    {value && <>
      <header className="wf-header">
        {"allProjects" in props.scope && props.projects.length > 1 && <label>{text("project")} <select className="select" value={projectId} onChange={(event) => update({ projectId: event.target.value, workstream: "", block: "" })}>{props.projects.map((project) => <option key={project.projectId} value={project.projectId}>{project.name}</option>)}</select></label>}
        <nav className="wf-ws" aria-label="Workstreams">
          {value.flows.flows.map((flow) => <button className={entry?.id === flow.id ? "chip on" : "chip"} type="button" aria-pressed={entry?.id === flow.id} key={flow.id} onClick={() => update({ workstream: flow.id, block: "" })}><span className="wf-swatch" style={{ backgroundColor: flow.flow.color }} />{flow.flow.name}</button>)}
          {value.flows.bad.map((flow) => <button className={bad?.id === flow.id ? "chip on" : "chip"} type="button" aria-pressed={bad?.id === flow.id} key={flow.id} onClick={() => update({ workstream: flow.id, block: "" })}>⚠ {flow.id}</button>)}
        </nav>
        <div className="wf-header-actions">
          {entry && <>
            <span className="wf-saved muted">{text("savedPath", { path: entry.path })}</span>
            <label className="wf-toggle"><input type="checkbox" checked={state.showRuns !== false} onChange={(event) => update({ showRuns: event.target.checked })} /> {text("showRuns")}</label>
            <button className="btn sm" type="button" onClick={() => setFitKey((key) => key + 1)}>Fit</button>
            <button ref={draftTrigger} className="btn sm" type="button" onClick={() => setDraft({
              id: entry.id, projectId, baseDigest: entry.digest, path: entry.path, source: entry.flow, flows: allFlows, occupied, running: live?.running, go: props.go,
            })}>{text("edit.openDraft")}</button>
          </>}
          {value.settings && <button className="btn sm" type="button" onClick={() => startNew(newDraft(occupied))}>{text("edit.new")}</button>}
          {props.headerActions}
        </div>
      </header>
      {!entry && !bad && (chosen ? <p role="status">Workstream not found in this project.</p> : <p>{text("noFiles")} <code>orca-conductor workstreams install development</code></p>)}
      {bad && <div role="alert">{bad.code}: {bad.message}<p>{bad.path}</p>{bad.issuePath && <p>{bad.issuePath}</p>}</div>}
      {entry && model && <>
        {model.problems.length > 0 && <div role="alert" className="wf-problems"><p>{text("problems", { name: entry.flow.name, count: model.problems.length })}</p>{model.problems.map((problem, i) => <div key={i}>{problem.blockId ? <button type="button" onClick={() => update({ block: problem.blockId! })}>{problem.text}</button> : problem.text}</div>)}</div>}
        {selected && !block && <p className="muted">{text("missingBlock", { name: entry.flow.name })}</p>}
        <div className="wf-main">
          <aside className="wf-rail" aria-label={text("runningNow")}>
            <h3 className="wf-cap">{text("runningNow")}</h3>
            {state.showRuns === false || !model.running.length
              ? <small className="wf-note">{state.showRuns === false ? text("runsHidden") : text("nothingRunning", { name: entry.flow.name })}</small>
              : model.running.map((row) => <button className="wf-running" type="button" aria-pressed={block?.id === row.id} key={row.id} onClick={() => update({ block: row.id })}>
                <span className={`wf-live-dot wf-live-${row.live.state}`} aria-hidden="true" />
                <span className="wf-run-copy">
                  <strong>{row.stage && <span className="wf-stchip">{text("stage", { stage: row.stage })}</span>} {row.title}</strong>
                  <small>{row.text}</small>
                </span>
              </button>)}
            <div className="wf-glow">
              <h4 className="wf-cap">{text("glow")}</h4>
              {glowStates.map((status) => <span className="wf-key" key={status}>
                <span className={`wf-live-dot wf-live-${status}`} aria-hidden="true" />
                {text(status === "needs" ? "needsYou" : status)}
              </span>)}
            </div>
            <div className="wf-legend">
              <span className="wf-cap">{text("now", { name: entry.flow.name })}</span>
              <span>{model.summaryLine}</span>
            </div>
          </aside>
          <div className="wf-content"><FlowCanvas key={JSON.stringify([projectId, entry.id])} model={model} fitKey={fitKey} selectedId={block?.id ?? null} onSelect={(id) => update({ block: id ?? "" })} onCross={(target) => update({ workstream: target.workstream, block: target.block })} /><p className="muted">{text("canvasCaption")}</p></div>
          {block && <aside className="wf-panel" aria-label={block.title}><button type="button" className="wf-close btn sm icon ghost" aria-label={text("close")} onClick={() => update({ block: "" })}>×</button><small>{block.kind === "team" ? text("teamStage", { stage: model.stageOf[block.id] ?? "" }) : block.kind}</small><h3>{block.title}</h3>
            {block.kind === "team" && <button className="btn sm" ref={teamTrigger} type="button" onClick={() => setTeamName(block.team)}>{text("seeTeam")}</button>}
            {block.kind === "start" && <label>Where items come from<input className="input" readOnly value={block.sub} /></label>}
            {block.kind === "team" && <><label>Team<input className="input" readOnly value={block.team} /></label><label>{text("doneWhen")}<input className="input" readOnly value={model.nodes.find((node) => node.id === block.id)?.lines[1] ?? ""} /></label></>}
            {block.kind === "decision" && <><label>Question<input className="input" readOnly value={block.question} /></label><label>Decision point<input className="input" readOnly value={block.point ?? ""} /></label><p>{model.nodes.find((node) => node.id === block.id)?.lines[1]}</p></>}
            {block.kind === "command" && <label>{text("command")}<input className="input" readOnly value={model.nodes.find((node) => node.id === block.id)?.lines[0] ?? ""} /></label>}
            {block.kind === "end" && <p>{block.sub}</p>}
            {block.kind === "gate" && <p>{text("escalateAfter")}: {block.timeoutHours % 24 === 0 ? text("day", { count: block.timeoutHours / 24 }) : text("hours", { count: block.timeoutHours })}</p>}
            {block.kind === "command" && <p>{text("whatItDoes")}: {text(block.mode === "run" ? "runThenContinue" : "checkYesNo")}</p>}
            {value.settingsError && <p role="alert">{text("commandsError", { message: value.settingsError })}</p>}
            <h4>{text("itemsHere")}</h4>{model.items.filter((item) => item.blockId === block.id).map((item) => <div key={item.itemId}><strong>{item.title}</strong><p>{item.meta}{item.go && props.hasTab(item.go.to === "run" ? "runs" : "approvals") && <> · <button type="button" onClick={() => item.go && props.go(item.go.to === "run" ? { tab: "runs", run: item.go.id } : { tab: "approvals", card: item.go.id, projectId }, { from: "workstreams" })}>{text(item.go.to === "run" ? "openRun" : "openApproval")}</button></>}</p></div>)}{props.panelFooter}</aside>}
        </div>
      </>}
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
