import { useEffect, useRef, useState } from "react";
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
  initialStep?: WizardStep;
  facts: CapabilityFacts;
  outside?: boolean;
  onReload?(): void;
  onDirtyChange?(dirty: boolean): void;
  onCancel(): void;
  onSave(team: TeamDraft, fileName: string): Promise<void>;
}

export function Wizard({ initial, fileName: initialFile, saved, taken = [], presets = [], copy, initialStep = "start", facts, outside, onReload, onDirtyChange, onCancel, onSave }: WizardProps) {
  const [team, setTeam] = useState(initial);
  const [fileName, setFileName] = useState(initialFile);
  const [fileEdited, setFileEdited] = useState(!!initialFile);
  const [step, setStep] = useState<WizardStep>(initialStep);
  const [visited, setVisited] = useState<WizardStep[]>([initialStep]);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmPanel, setConfirmPanel] = useState(false);
  const [swap, setSwap] = useState<StartCard | null>(null);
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
  const closePanel = () => { if (panelDirty) setConfirmPanel(true); else setPanel(null); };
  const choose = (card: StartCard) => {
    if (card.kind === "blank") { update(blankDraft(), ""); setFileEdited(false); }
    else if (card.kind === "preset") { const next = fromPreset(card.preset); update(next.team, next.fileName); setFileEdited(false); }
    else { update(card.team, card.fileName); setFileEdited(false); }
    setSwap(null);
  };
  const save = async () => {
    if (saving.current || outside || panel || stepProblem("review", team, { fileName, taken, saved })) return;
    saving.current = true;
    setBusy(true); setError(null);
    try { await onSave(team, fileName); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { saving.current = false; setBusy(false); }
  };
  useEffect(() => {
    if (!panel) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); closePanel(); }
    };
    window.addEventListener("keydown", onEscape);
    return () => window.removeEventListener("keydown", onEscape);
  });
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
  return <div className="tz-wizard">
    <fieldset className="tz-wizard-fields" disabled={busy}>
    {outside && <div role="alert">This file changed outside the editor. Your draft has not been saved. <Button onClick={onReload}>Load the new file</Button></div>}
    <header><h2>{saved ? "Edit team" : "New team"}</h2><span>{saved ? dirty ? "unsaved changes" : "No changes" : "not created yet"}</span></header>
    <nav aria-label="Team setup steps">{steps.map((id, i) => <button type="button" key={id} aria-current={step === id ? "step" : undefined} disabled={!!panel || !visited.includes(id)} onClick={() => navigate(id)}>{i + 1}. {id === "start" && saved ? "Name" : labels[id]}{changed.includes(id) ? " · changed" : ""}</button>)}</nav>
    {step === "start" && <section><h3>{saved ? "Name" : "Start"}</h3>
      {!saved && <div>{startCards(presets, copy).map((card, i) => <Button key={i} onClick={() => dirty ? setSwap(card) : choose(card)}>{card.title}</Button>)}</div>}
      {swap && <div role="alert">Start from {swap.title}? It replaces what you set up so far. <Button onClick={() => choose(swap)}>Replace</Button><Button onClick={() => setSwap(null)}>Keep editing</Button></div>}
      <label>Team name <input value={team.name} onChange={(event) => { const name = event.target.value; update({ ...team, name }, !saved && !fileEdited ? fileStem(name) : fileName); }} /></label>
      {!saved && <label>File name <input value={fileName} onChange={(event) => { setFileEdited(true); update(team, event.target.value); }} />.team.json</label>}
    </section>}
    {step === "goal" && <section><h3>Goal</h3><label>Goal <textarea value={team.goal} onChange={(event) => update({ ...team, goal: event.target.value })} /></label></section>}
    {step === "collab" && <section><h3>Collaboration</h3><label>Mode <select value={team.mode} onChange={(event) => update({ ...team, mode: event.target.value as TeamDraft["mode"] })}>{TEAM_MODES.map((mode) => <option key={mode} value={mode}>{mode}</option>)}</select></label></section>}
    {step === "lead" && <section><h3>Lead</h3><RuntimeEditor runtime={team.lead} field="lead" onChange={(lead) => update({ ...team, lead: { ...team.lead, ...cleanRuntime(lead) } })} /></section>}
    {(step === "roles" || step === "cands") && <section><h3>{labels[step]}</h3>
      {(step === "roles" ? team.roles : team.candidates).map((member, i) => <div key={i}><strong>{member.name || "Unnamed"}</strong> · {runtimeLabel(member)} <Button onClick={() => setPanel(step === "roles" ? { kind: "role", index: i, draft: { ...team.roles[i]! } } : { kind: "cand", index: i, draft: { ...team.candidates[i]! } })}>Edit</Button></div>)}
      <Button onClick={() => step === "roles" ? update({ ...team, roles: [...team.roles, newRole(team)] }) : update({ ...team, candidates: [...team.candidates, newCandidate(team)] })}>Add {step === "roles" ? "role" : "candidate"}</Button>
    </section>}
    {panel && <section role="dialog" aria-modal="true" aria-label={panel.kind === "role" ? "Edit role" : "Edit candidate"}>
      <h3>{panel.kind === "role" ? "Role" : "Candidate"}</h3><label>{panel.kind === "role" ? "Name" : t("editor.candidate.handle")} <input value={panel.draft.name} placeholder={panel.kind === "cand" ? candidateHandle(panel.draft) : undefined} onChange={(event) => setPanel({ ...panel, draft: { ...panel.draft, name: event.target.value } } as Panel)} /></label>
      {panel.kind === "cand" && <p>{t("editor.candidate.handleHint", { handle: candidateHandle(panel.draft) })}</p>}
      <RuntimeEditor runtime={panel.draft} field={`${panel.kind === "role" ? "roles" : "candidates"}.${panel.index}`} onChange={(runtime) => {
        if (panel.kind === "role" && runtime.agent !== panel.draft.agent) setAgentNote(agentChangeNote(panel.draft, runtime.agent, facts));
        setPanel({ ...panel, draft: { ...panel.draft, ...cleanRuntime(runtime) } } as Panel);
      }} />
      {agentNote && <p role="status">{agentNote}</p>}
      {panel.kind === "role" ? <><RoleCapabilities role={panel.draft} facts={facts} field={`roles.${panel.index}`} onChange={(role) => setPanel({ ...panel, draft: role })} /><label>Folders <FolderChips folders={panel.draft.folders} onChange={(folders) => setPanel({ ...panel, draft: { ...panel.draft, folders } })} /></label><StartsWhenField role={panel.draft} roles={team.roles.filter((_, i) => i !== panel.index)} field={`roles.${panel.index}.start`} onChange={(start) => setPanel({ ...panel, draft: { ...panel.draft, start } })} /><label>Instructions <textarea value={panel.draft.instructions} placeholder={t("editor.role.instructionsPlaceholder")} onChange={(event) => setPanel({ ...panel, draft: { ...panel.draft, instructions: event.target.value } })} /></label><p>{t("editor.role.foldersHint")}</p></> : <><label>{t("editor.candidate.notes")} <textarea value={panel.draft.notes} placeholder={t("editor.candidate.template")} onChange={(event) => setPanel({ ...panel, draft: { ...panel.draft, notes: event.target.value } })} /></label>{!panel.draft.notes.trim() && <Button onClick={() => setPanel({ ...panel, draft: { ...panel.draft, notes: t("editor.candidate.template") } })}>{t("editor.candidate.useTemplate")}</Button>}</>}
      <Button onClick={() => { if (panel.kind === "role") {
        const draft = panel.draft;
        const previous = team.roles[panel.index]!;
        const roles = team.roles.map((item, i) => {
          const role = i === panel.index ? draft : item;
          if (!previous.name.trim() || !draft.name.trim() || previous.name === draft.name || role.start?.kind !== "after") return role;
          return { ...role, start: { ...role.start, roles: role.start.roles.map((name) => name.toLowerCase() === previous.name.toLowerCase() ? draft.name : name) } };
        });
        update({ ...team, version: draft.start ? 2 : team.version, roles });
      } else update({ ...team, candidates: team.candidates.map((item, i) => i === panel.index ? panel.draft : item) }); setPanel(null); setAgentNote(null); }}>Apply</Button>
      <Button onClick={closePanel}>Discard</Button><Button onClick={() => { const name = uniqueName(panel.draft.name.trim() || (panel.kind === "role" ? "role" : "candidate"), takenNames(team)); if (panel.kind === "role") update({ ...team, roles: [...team.roles, { ...structuredClone(panel.draft), name }] }); else update({ ...team, candidates: [...team.candidates, { ...structuredClone(panel.draft), name }] }); setPanel(null); }}>Duplicate</Button><Button onClick={() => { if (panel.kind === "role") update({ ...team, roles: team.roles.filter((_, i) => i !== panel.index) }); else update({ ...team, candidates: team.candidates.filter((_, i) => i !== panel.index) }); setPanel(null); }}>Remove</Button>
      {confirmPanel && <div role="alert">Discard panel changes? <Button onClick={() => { setConfirmPanel(false); setPanel(null); }}>Discard</Button><Button onClick={() => setConfirmPanel(false)}>Keep editing</Button></div>}
    </section>}
    {step === "review" && <section><h3>Review</h3><p>{team.name || fileName}</p><p>{team.goal || "(empty goal)"}</p><p>{team.mode} · {runtimeLabel(team.lead)}</p><p>{team.roles.length} roles · {team.candidates.length} candidates</p>{problemsOf(team).issues.map((issue, i) => <p key={i}>{issue.message}</p>)}</section>}
    {error && <p role="alert">{error}</p>}{problem && <p role="status">{problem}</p>}
    <footer><span>Step {index + 1} of {steps.length}</span> <Button disabled={!!panel} onClick={() => dirty ? setConfirmLeave(true) : onCancel()}>Cancel</Button> {index > 0 && <Button disabled={!!panel} onClick={() => navigate(steps[index - 1]!)}>Back</Button>} {step === "review" ? <Button disabled={busy || outside || !!problem || !!panel} onClick={() => void save()}>{busy ? "Saving…" : saved ? "Save changes" : "Create team"}</Button> : <><Button disabled={!!problem || !!panel} onClick={() => navigate(steps[index + 1]!)}>Next →</Button>{saved && <Button disabled={busy || outside || !!panel || !dirty || !!stepProblem("review", team, { fileName, taken, saved })} onClick={() => void save()}>Save changes</Button>}</>}</footer>
    {confirmLeave && <div role="alert">Discard your changes to {team.name || fileName}? <Button onClick={onCancel}>Discard</Button><Button onClick={() => setConfirmLeave(false)}>Keep editing</Button></div>}
    </fieldset>
  </div>;
}
