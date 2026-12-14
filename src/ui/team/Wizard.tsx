import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { CapabilityFacts } from "../../shared/capabilities";
import { TEAM_MODES } from "../../shared/modes";
import { candidateHandle, runtimeLabel, type Preset } from "../../shared/team";
import { t } from "../i18n";
import { Button } from "../kit";
import { FolderChips, RuntimeEditor } from "./controls";
import { cleanRuntime, newCandidate, newRole, takenNames, uniqueName, type CandidateDraft, type RoleDraft, type TeamDraft } from "./draft";
import { agentChangeNote, RoleCapabilities, StartsWhenField } from "./RoleFields";
import { blankDraft, changedSteps, fileStem, fromPreset, problemsOf, startCards, stepProblem, stepsFor, type WizardStep } from "./wizard-model";

const labels: Record<WizardStep, string> = { start: "Start", goal: "Goal", collab: "Collaboration", lead: "Lead", roles: "Fixed roles", cands: "Candidates", review: "Review" };

type Panel = { kind: "role"; index: number; draft: RoleDraft } | { kind: "cand"; index: number; draft: CandidateDraft };
type StartCard = { kind: "blank"; title: string }
  | { kind: "preset"; title: string; preset: Pick<Preset, "id" | "team"> }
  | { kind: "copy"; title: string; fileName: string; team: TeamDraft };

/** The host owns persistence, navigation and its leave guard; this component never writes a file. */
export interface WizardProps {
  initial: TeamDraft;
  fileName: string;
  saved?: TeamDraft;
  taken?: readonly string[];
  presets?: readonly Pick<Preset, "id" | "team">[];
  copy?: { stem: string; team: TeamDraft };
  presetId?: string;
  initialStep?: WizardStep;
  facts: CapabilityFacts;
  outside?: boolean;
  onReload?(): void;
  onDirtyChange?(dirty: boolean): void;
  onCancel(): void;
  onSave(team: TeamDraft, fileName: string): Promise<void>;
}

export function Wizard({ initial, fileName: initialFile, saved, taken = [], presets = [], copy, presetId, initialStep = "start", facts, outside, onReload, onDirtyChange, onCancel, onSave }: WizardProps) {
  const [team, setTeam] = useState(initial);
  const [fileName, setFileName] = useState(initialFile);
  const [fileEdited, setFileEdited] = useState(!!initialFile);
  const [step, setStep] = useState<WizardStep>(initialStep);
  const [visited, setVisited] = useState<WizardStep[]>([initialStep]);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmPanel, setConfirmPanel] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const addMember = useRef<HTMLButtonElement>(null);
  const keepPanel = useRef<HTMLButtonElement>(null);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const focusStep = useRef(false);
  const goalId = useId();
  const [swap, setSwap] = useState<StartCard | null>(null);
  const [source, setSource] = useState(copy ? "copy" : presetId ? `preset:${presetId}` : "blank");
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [agentNote, setAgentNote] = useState<string | null>(null);
  const steps = stepsFor(team);
  const index = Math.max(0, steps.indexOf(step));
  const dirty = JSON.stringify(team) !== JSON.stringify(saved ?? initial) || fileName !== initialFile;
  const changed = saved ? changedSteps(saved, team) : [];
  const problem = stepProblem(step, team, { fileName, taken, saved });
  const panelOriginal = panel && (panel.kind === "role" ? team.roles[panel.index] : team.candidates[panel.index]);
  const panelDirty = panel && JSON.stringify(panel.draft) !== JSON.stringify(panelOriginal);
  const update = (next: TeamDraft, file = fileName) => {
    setTeam(next);
    setFileName(file);
    onDirtyChange?.(JSON.stringify(next) !== JSON.stringify(saved ?? initial) || file !== initialFile);
  };
  const navigate = (next: WizardStep) => { setStep(next); setVisited((old) => old.includes(next) ? old : [...old, next]); };
  const dismissPanel = () => { setConfirmPanel(false); setAgentNote(null); setPanel(null); };
  const closePanel = () => { if (panelDirty) setConfirmPanel(true); else dismissPanel(); };
  const escapePanel = () => { if (confirmPanel) setConfirmPanel(false); else closePanel(); };
  const choose = (card: StartCard) => {
    if (card.kind === "blank") update(blankDraft(), "");
    else if (card.kind === "preset") { const next = fromPreset(card.preset); update(next.team, next.fileName); }
    else update(card.team, card.fileName);
    setSource(card.kind === "preset" ? `preset:${card.preset.id}` : card.kind);
    setFileEdited(false);
    setSwap(null);
  };
  const save = async () => {
    if (saving.current || outside || panel || stepProblem("review", team, { fileName, taken, saved })) return;
    saving.current = true;
    setBusy(true); setError(null);
    try { await onSave(team, fileName); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { saving.current = false; setBusy(false); }
  };
  useLayoutEffect(() => {
    if (focusStep.current) {
      focusStep.current = false;
      stepHeading.current?.focus();
    }
  }, [step]);
  const panelOpen = panel !== null;
  useLayoutEffect(() => {
    const node = dialog.current;
    if (!panelOpen || !node) return;
    node.showModal();
    node.querySelector("input")?.focus();
    return () => {
      node.close();
      (opener.current?.isConnected ? opener.current : addMember.current)?.focus();
    };
  }, [panelOpen]);
  useLayoutEffect(() => {
    if (!confirmPanel) return;
    const previous = document.activeElement;
    keepPanel.current?.focus();
    return () => { if (previous instanceof HTMLElement && dialog.current?.open) previous.focus(); };
  }, [confirmPanel]);
  useEffect(() => {
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty || panelDirty) event.preventDefault();
    };
    window.addEventListener("beforeunload", beforeUnload);
    return () => window.removeEventListener("beforeunload", beforeUnload);
  }, [dirty, panelDirty]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.isComposing && (event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        if (dirty && !busy) void save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  const review: Partial<Record<WizardStep, ReactNode>> = step === "review" ? {
    start: <>{team.name || "(no name)"} {!saved && <>· <code>.conductor/teams/{fileName}.team.json</code></>}</>,
    goal: <span className="tz-review-goal">{team.goal || "(empty goal)"}</span>,
    collab: t(`mode.${team.mode}`),
    lead: runtimeLabel(team.lead),
    roles: team.roles.length ? <ul>{team.roles.map((role, i) => <li key={i}>{role.name} · {runtimeLabel(role)}</li>)}</ul> : "None.",
    cands: team.candidates.length ? <ul>{team.candidates.map((candidate, i) => <li key={i}>{candidate.name || candidateHandle(candidate)} · {runtimeLabel(candidate)}</li>)}</ul> : "None.",
  } : {};
  return <div className="tz-wizard">
    <fieldset className="tz-wizard-fields" disabled={busy}>
    {outside && <div role="alert">This file changed outside the editor. Your draft has not been saved. <Button onClick={onReload}>Load the new file</Button></div>}
    <header><h2>{saved ? "Edit team" : "New team"}</h2><span>{saved ? dirty ? "unsaved changes" : "No changes" : "not created yet"}</span></header>
    <nav aria-label="Team setup steps">{steps.map((id, i) => <button type="button" key={id} aria-current={step === id ? "step" : undefined} disabled={!!panel || !visited.includes(id)} onClick={() => navigate(id)}>{i + 1}. {id === "start" && saved ? "Name" : labels[id]}{changed.includes(id) ? " · changed" : ""}</button>)}</nav>
    {step === "start" && <section><h3 ref={stepHeading} tabIndex={-1}>{saved ? "Name" : "Start"}</h3>
      {!saved && <div className="tz-choices" role="group" aria-label="Start from">{startCards(presets, copy).map((card) => {
        const key = card.kind === "preset" ? `preset:${card.preset.id}` : card.kind;
        return <button className="tz-choice" type="button" key={key} aria-pressed={source === key} onClick={() => {
          if (source !== key) { if (dirty) setSwap(card); else choose(card); }
        }}>
          <strong>{card.title}</strong>
          <small>{card.kind === "blank" ? "Set up the team from scratch." : card.kind === "preset" ? `${t(`mode.${card.preset.team.mode}`)} · ${runtimeLabel(card.preset.team.lead)}` : "Copy this team's setup without changing the original."}</small>
        </button>;
      })}</div>}
      {swap && <div role="alert">Start from {swap.title}? It replaces what you set up so far. <Button onClick={() => choose(swap)}>Replace</Button><Button onClick={() => setSwap(null)}>Keep editing</Button></div>}
      <label>Team name <input value={team.name} onChange={(event) => { const name = event.target.value; update({ ...team, name }, !saved && !fileEdited ? fileStem(name) : fileName); }} /></label>
      {!saved && <label>File name <input value={fileName} onChange={(event) => { setFileEdited(true); update(team, event.target.value); }} />.team.json</label>}
    </section>}
    {step === "goal" && <section><h3 ref={stepHeading} tabIndex={-1}>Goal</h3><label htmlFor={goalId}>Goal</label>
      <textarea id={goalId} value={team.goal} onChange={(event) => update({ ...team, goal: event.target.value })} /></section>}
    {step === "collab" && <section><h3 ref={stepHeading} tabIndex={-1}>Collaboration</h3><p className="muted">How the lead runs a request.</p>
      <div className="tz-choices" role="radiogroup" aria-label="Collaboration mode">
        {TEAM_MODES.map((mode) => <label className="tz-choice" key={mode}>
          <span><input type="radio" name="wizard-mode" checked={team.mode === mode} onChange={() => update({ ...team, mode })} /> <strong>{t(`mode.${mode}`)}</strong></span>
          <small>{t(`mode.${mode}Hint`)}</small>
        </label>)}
      </div>
      {team.mode === "none" && <p className="muted">Fixed roles and Candidates are skipped in this mode.</p>}
    </section>}
    {step === "lead" && <section><h3 ref={stepHeading} tabIndex={-1}>Lead</h3><RuntimeEditor runtime={team.lead} field="lead" onChange={(lead) => update({ ...team, lead: { ...team.lead, ...cleanRuntime(lead) } })} /></section>}
    {(step === "roles" || step === "cands") && <section><h3 ref={stepHeading} tabIndex={-1}>{labels[step]}</h3>
      {(step === "roles" ? team.roles : team.candidates).map((member, i) => <div className="tz-member" key={i}><strong>{member.name || "Unnamed"}</strong> · {runtimeLabel(member)}
        <button className="btn" type="button" onClick={(event) => {
          opener.current = event.currentTarget;
          setPanel(step === "roles" ? { kind: "role", index: i, draft: { ...team.roles[i]! } } : { kind: "cand", index: i, draft: { ...team.candidates[i]! } });
        }}>Edit</button></div>)}
      <button className="btn" type="button" ref={addMember} onClick={() => step === "roles" ? update({ ...team, roles: [...team.roles, newRole(team)] }) : update({ ...team, candidates: [...team.candidates, newCandidate(team)] })}>Add {step === "roles" ? "role" : "candidate"}</button>
    </section>}
    {panel && <dialog ref={dialog} className="tz-drawer" aria-label={panel.kind === "role" ? "Edit role" : "Edit candidate"}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) escapePanel();
      }}
      onCancel={(event) => { event.preventDefault(); escapePanel(); }}
      onClose={(event) => { if (!event.currentTarget.open) dismissPanel(); }}>
      <h3>{panel.kind === "role" ? "Role" : "Candidate"}</h3><label>{panel.kind === "role" ? "Name" : t("editor.candidate.handle")} <input value={panel.draft.name} placeholder={panel.kind === "cand" ? candidateHandle(panel.draft) : undefined} onChange={(event) => setPanel({ ...panel, draft: { ...panel.draft, name: event.target.value } } as Panel)} /></label>
      {panel.kind === "cand" && <p>{t("editor.candidate.handleHint", { handle: candidateHandle(panel.draft) })}</p>}
      <RuntimeEditor runtime={panel.draft} field={`${panel.kind === "role" ? "roles" : "candidates"}.${panel.index}`} onChange={(runtime) => {
        if (panel.kind === "role" && runtime.agent !== panel.draft.agent) setAgentNote(agentChangeNote(panel.draft, runtime.agent, facts));
        setPanel({ ...panel, draft: { ...panel.draft, ...cleanRuntime(runtime) } } as Panel);
      }} />
      {agentNote && <p role="status">{agentNote}</p>}
      {panel.kind === "role" ? <><RoleCapabilities role={panel.draft} facts={facts} field={`roles.${panel.index}`} onChange={(role) => setPanel({ ...panel, draft: role })} /><label>Folders <FolderChips folders={panel.draft.folders} onChange={(folders) => setPanel({ ...panel, draft: { ...panel.draft, folders } })} /></label><StartsWhenField role={panel.draft} roles={team.roles.filter((_, i) => i !== panel.index)} field={`roles.${panel.index}.start`} onChange={(start) => setPanel({ ...panel, draft: { ...panel.draft, start } })} /><label>Instructions <textarea value={panel.draft.instructions} placeholder={t("editor.role.instructionsPlaceholder")} onChange={(event) => setPanel({ ...panel, draft: { ...panel.draft, instructions: event.target.value } })} /></label><p>{t("editor.role.foldersHint")}</p></> : <><label>{t("editor.candidate.notes")} <textarea value={panel.draft.notes} placeholder={t("editor.candidate.template")} onChange={(event) => setPanel({ ...panel, draft: { ...panel.draft, notes: event.target.value } })} /></label>{!panel.draft.notes.trim() && <Button onClick={() => setPanel({ ...panel, draft: { ...panel.draft, notes: t("editor.candidate.template") } })}>{t("editor.candidate.useTemplate")}</Button>}</>}
      <footer><Button variant="primary" onClick={() => { if (panel.kind === "role") {
        const draft = panel.draft;
        const previous = team.roles[panel.index]!;
        const roles = team.roles.map((item, i) => {
          const role = i === panel.index ? draft : item;
          if (!previous.name.trim() || !draft.name.trim() || previous.name === draft.name || role.start?.kind !== "after") return role;
          return { ...role, start: { ...role.start, roles: role.start.roles.map((name) => name.toLowerCase() === previous.name.toLowerCase() ? draft.name : name) } };
        });
        update({ ...team, version: draft.start ? 2 : team.version, roles });
      } else update({ ...team, candidates: team.candidates.map((item, i) => i === panel.index ? panel.draft : item) }); dismissPanel(); }}>Apply</Button>
      <Button onClick={closePanel}>Discard</Button><Button onClick={() => { const name = uniqueName(panel.draft.name.trim() || (panel.kind === "role" ? "role" : "candidate"), takenNames(team)); if (panel.kind === "role") update({ ...team, roles: [...team.roles, { ...structuredClone(panel.draft), name }] }); else update({ ...team, candidates: [...team.candidates, { ...structuredClone(panel.draft), name }] }); dismissPanel(); }}>Duplicate</Button><Button onClick={() => { if (panel.kind === "role") update({ ...team, roles: team.roles.filter((_, i) => i !== panel.index) }); else update({ ...team, candidates: team.candidates.filter((_, i) => i !== panel.index) }); dismissPanel(); }}>Remove</Button>
      </footer>
      {confirmPanel && <div role="alert"><p>Discard panel changes?</p><footer><Button onClick={dismissPanel}>Discard draft</Button><button className="btn" type="button" ref={keepPanel} onClick={() => setConfirmPanel(false)}>Keep editing</button></footer></div>}
    </dialog>}
    {step === "review" && <section><h3>Review</h3>
      <p className="muted">{saved ? "Check your changes before saving." : "Check the team before creating the project file."}</p>
      <div className="tz-review">{steps.slice(0, -1).map((id) => {
        const label = id === "start" ? "Name" : labels[id];
        return <div key={id}><header><h4>{label}</h4><Button size="sm" title={`Edit ${label}`} onClick={() => {
          focusStep.current = true;
          navigate(id);
        }}>Edit</Button></header>{review[id]}</div>;
      })}</div>
      {problemsOf(team).issues.map((issue, i) => <p key={i}>{issue.message}</p>)}
    </section>}
    {error && <p role="alert">{error}</p>}{problem && <p role="status">{problem}</p>}
    <footer><span>Step {index + 1} of {steps.length}</span> <Button disabled={!!panel} onClick={() => dirty ? setConfirmLeave(true) : onCancel()}>Cancel</Button> {index > 0 && <Button disabled={!!panel} onClick={() => navigate(steps[index - 1]!)}>Back</Button>} {step === "review" ? <Button disabled={busy || outside || !!problem || !!panel} onClick={() => void save()}>{busy ? "Saving…" : saved ? "Save changes" : "Create team"}</Button> : <><Button disabled={!!problem || !!panel} onClick={() => navigate(steps[index + 1]!)}>Next →</Button>{saved && <Button disabled={busy || outside || !!panel || !dirty || !!stepProblem("review", team, { fileName, taken, saved })} onClick={() => void save()}>Save changes</Button>}</>}</footer>
    {confirmLeave && <div role="alert">Discard your changes to {team.name || fileName}? <Button onClick={onCancel}>Discard</Button><Button onClick={() => setConfirmLeave(false)}>Keep editing</Button></div>}
    </fieldset>
  </div>;
}
