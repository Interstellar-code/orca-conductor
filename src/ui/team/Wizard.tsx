// Team setup, including the conditional UI testing step. It also serves the
// `.team.json` editor tab (`back={false}`, no file name, saved set). The host owns persistence and the leave guard; this
// component never writes a file.
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { uiRoles } from "../../shared/uitest";
import { surfaceOf } from "../../shared/agents";
import type { CapabilityFacts } from "../../shared/capabilities";
import { TEAM_MODES, type TeamMode } from "../../shared/modes";
import type { SkillsScan } from "../../shared/skills";
import { candidateHandle, runtimeLabel, type Preset } from "../../shared/team";
import { t } from "../i18n";
import { AgentAvatar, Button, Chip, Field, Icon } from "../kit";
import { RuntimeEditor } from "./controls";
import { cleanRuntime, newCandidate, newRole, takenNames, uniqueName, type CandidateDraft, type RoleDraft, type TeamDraft } from "./draft";
import { RolePanel, type PanelState } from "./Panel";
import { UiChips, UiContext, uiText, type CommandRoute } from "./RoleFields";
import { TeamBlocks, modeLabel, runtimeMono } from "./TeamBlocks";
import { roleScanIssues, skillAgentName } from "./validate";
import { blankDraft, changedSteps, fileStem, fileNameProblem, fromPreset, problemsOf, startCards, stepProblem, stepsFor, teamForSave, type WizardStep } from "./wizard-model";

const labels: Record<WizardStep, string> = { start: "Start", goal: "Goal", collab: "Collaboration", lead: "Lead", roles: "Fixed roles", cands: "Candidates", uitest: uiText("title"), review: "Review" };

function UiPicker({ role, onChange }: { role: RoleDraft; onChange(testers: string[]): void }) {
  const view = useContext(UiContext);
  const picks = role.ui!.testers;
  const offered = view?.testers.filter(row => row.offered) ?? [];
  const remove = (id: string) => onChange(picks.filter(item => item !== id));
  return <>
    <UiChips role={role} />
    {view && <>
      {picks.filter(id => !offered.some(t => t.id === id)).map(id => <Button key={id} size="sm" onClick={() => remove(id)}>{uiText("remove", { tester: id })}</Button>)}
      {(["orca", "skill", "mcp", "command"] as const).map(kind => {
        const rows = offered.filter(row => row.kind === kind);
        if (!rows.length) return null;
        return <div key={kind} className="tz-row"><strong>{t(`board.settings.uitest.${kind}`)}</strong>
          {rows.map(row => {
            const picked = picks.includes(row.id);
            const unavailable = row.unavailableFor.includes(role.agent);
            const full = picks.length >= 3;
            return <Chip key={row.id} pressed={picked} on={picked} disabled={!picked && (unavailable || full)}
              title={unavailable ? uiText("unavailable", { agent: skillAgentName(role.agent) }) : full && !picked ? uiText("limit") : row.name}
              onClick={() => picked ? remove(row.id) : onChange([...picks, row.id])}>
              <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "22ch" }}>{row.name}</span>
              {row.id === "orca-browser" && <small>{uiText("recommended")}</small>}
            </Chip>;
          })}
        </div>;
      })}
      <p className="tz-hint">{uiText("limit")}</p>
    </>}
  </>;
}

/** Each mode's card: the icon, the line under the name, and its two chips. The words come from the board's mock. */
const MODE_CARDS: Record<TeamMode, { icon: string; text: string; chips: readonly string[] }> = {
  auto: { icon: "sparkles", text: "The lead picks team or delegation mode for each request.", chips: ["Picked per request", "Then kept for the session"] },
  team: { icon: "users", text: "The lead first works out the request with you. Once you confirm the brief, members share a board, claim files and review each other's work.", chips: ["Brief agreed first", "Shared board"] },
  delegation: { icon: "split", text: "The lead splits each request; members work alone and report only to the lead.", chips: ["Members work alone", "Report to the lead"] },
  none: { icon: "bot", text: "No collaboration. The lead works alone and starts no members.", chips: ["No members"] },
};

type StartCard = ReturnType<typeof startCards>[number];

export interface WizardResume {
  team: TeamDraft;
  fileName: string;
  fileEdited: boolean;
  step: WizardStep;
  visited: WizardStep[];
  panel: PanelState | null;
  source: string;
  dirty: boolean;
  panelDirty: boolean;
  focus?: "new" | "manage";
}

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
  scan: SkillsScan | null;
  projectId?: string;
  outside?: boolean;
  /** False in the `.team.json` editor tab, which has no list to go back to. */
  back?: boolean;
  onReload?(): void;
  onOverwrite?(team: TeamDraft, fileName: string): Promise<void>;
  onDirtyChange?(dirty: boolean): void;
  resume?: WizardResume;
  openCommands(route: CommandRoute, projectId: string, snapshot: WizardResume): void | Promise<void>;
  onCancel(): void;
  onSave(team: TeamDraft, fileName: string): Promise<void>;
}

function StartDescription({ card }: { card: StartCard }) {
  if (card.kind === "blank") return <>A lead and nothing else. You add the rest step by step.</>;
  if (card.kind === "preset") {
    const team = card.preset.team;
    const counts = [team.roles.length ? `${team.roles.length} ${team.roles.length === 1 ? "role" : "roles"}` : "", team.candidates.length ? `${team.candidates.length} ${team.candidates.length === 1 ? "candidate" : "candidates"}` : ""].filter(Boolean).join(" · ");
    return <>Preset · {modeLabel(team.mode)} · {runtimeMono(team.lead)}{counts ? ` · ${counts}` : ""}</>;
  }
  return <>Everything from that team; the original stays as it is.</>;
}

export function Wizard({
  initial, fileName: initialFile, saved, taken = [], presets = [], copy, presetId, initialStep = "start", facts, scan, projectId, outside,
  back = true, onReload, onOverwrite, onDirtyChange, onCancel, onSave, resume, openCommands,
}: WizardProps) {
  const [team, setTeam] = useState(resume?.team ?? initial);
  const [fileName, setFileName] = useState(resume?.fileName ?? initialFile);
  const [fileEdited, setFileEdited] = useState(resume?.fileEdited ?? !!initialFile);
  const [fileLeft, setFileLeft] = useState(false);
  const [step, setStep] = useState<WizardStep>(resume?.step ?? initialStep);
  const [visited, setVisited] = useState<WizardStep[]>(resume?.visited ?? [initialStep]);
  const [panel, setPanel] = useState<PanelState | null>(resume?.panel ?? null);
  const focusPicker = useRef(resume?.focus);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [confirmReload, setConfirmReload] = useState(false);
  const [confirmPanel, setConfirmPanel] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const addMember = useRef<HTMLButtonElement>(null);
  const keepPanel = useRef<HTMLButtonElement>(null);
  const stepHeading = useRef<HTMLHeadingElement>(null);
  const focusStep = useRef(false);
  const goalId = useId();
  const fileErrorId = useId();
  const [swap, setSwap] = useState<StartCard | null>(null);
  const [source, setSource] = useState(resume?.source ?? (copy ? "copy" : presetId ? `preset:${presetId}` : "blank"));
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const steps = stepsFor(team);
  const ui = useContext(UiContext);
  const roles = uiRoles(team);
  const app = ui?.settings.app;
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 2600);
    return () => clearTimeout(timer);
  }, [notice]);
  const index = Math.max(0, steps.indexOf(step));
  const dirty = JSON.stringify(team) !== JSON.stringify(saved ?? initial) || fileName !== initialFile;
  const changed = saved ? changedSteps(saved, team) : [];
  const problem = stepProblem(step, team, { fileName, taken, saved });
  // A new team's file name problem shows under its field, once the team or file has a name, or the file field was edited or left.
  const fileProblem = saved ? "" : fileNameProblem(fileName, taken, false);
  const fileError = fileName || fileEdited || fileLeft || team.name.trim() ? fileProblem : "";
  const footProblem = step === "start" && problem === fileProblem ? "" : problem;
  const solo = team.mode === "none" && !team.roles.length && !team.candidates.length;
  const panelOriginal = panel && (panel.kind === "role" ? team.roles[panel.index] : panel.kind === "cand" ? team.candidates[panel.index] : team.lead);
  const panelDirty = !!panel && JSON.stringify(panel.draft) !== JSON.stringify(panelOriginal);
  useLayoutEffect(() => { onDirtyChange?.(dirty || panelDirty); }, [dirty, panelDirty, onDirtyChange]);
  const update = (next: TeamDraft, file = fileName) => {
    const hasUi = uiRoles(next).length > 0;
    if (next.mode !== team.mode) setNotice("");
    else if (hasUi !== !!roles.length) {
      setNotice(uiText(hasUi ? "added" : "gone"));
      if (!hasUi && step === "uitest") {
        focusStep.current = true;
        navigate("review");
      }
    }
    setTeam(next);
    setFileName(file);
  };
  const navigate = (next: WizardStep) => { setStep(next); setVisited((old) => old.includes(next) ? old : [...old, next]); };
  const dismissPanel = () => { focusPicker.current = undefined; setConfirmPanel(false); setPanel(null); };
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
  const save = async (overwrite = false) => {
    if (saving.current || (outside && !overwrite) || panel || stepProblem("review", team, { fileName, taken, saved })) return;
    saving.current = true;
    setBusy(true); setError(null);
    try { await (overwrite && onOverwrite ? onOverwrite(teamForSave(team), fileName) : onSave(teamForSave(team), fileName)); } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { saving.current = false; setBusy(false); }
  };
  const cancel = () => { if (dirty || panelDirty) setConfirmLeave(true); else onCancel(); };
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
    const name = node.querySelector<HTMLInputElement>('input:not([role="combobox"])');
    if (name) name.focus();
    else node.focus();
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

  const openPanel = (next: PanelState, from: HTMLButtonElement) => { opener.current = from; setPanel(next); };
  const openRole = (kind: "role" | "cand", at: number, from: HTMLButtonElement) => openPanel(kind === "role"
    ? { kind, index: at, draft: { ...team.roles[at]! } }
    : { kind, index: at, draft: { ...team.candidates[at]! } }, from);
  const applyPanel = () => {
    if (!panel) return;
    if (panel.kind === "lead") update({ ...team, lead: cleanRuntime(panel.draft) });
    else if (panel.kind === "role") {
      const draft = cleanRuntime(panel.draft);
      const previous = team.roles[panel.index]!;
      const roles = team.roles.map((item, at) => {
        const role = at === panel.index ? draft : item;
        if (!previous.name.trim() || !draft.name.trim() || previous.name === draft.name || role.start?.kind !== "after") return role;
        return { ...role, start: { ...role.start, roles: role.start.roles.map((name) => name.toLowerCase() === previous.name.toLowerCase() ? draft.name : name) } };
      });
      update({ ...team, version: draft.start ? 2 : team.version, roles });
    } else update({ ...team, candidates: team.candidates.map((item, at) => at === panel.index ? cleanRuntime(panel.draft) : item) });
    dismissPanel();
  };
  const duplicatePanel = () => {
    if (!panel) return;
    if (panel.kind === "role") {
      const name = uniqueName(panel.draft.name.trim() || "role", takenNames(team));
      update({ ...team, roles: [...team.roles, { ...structuredClone(panel.draft), name }] });
    } else if (panel.kind === "cand") {
      const name = uniqueName(panel.draft.name.trim() || "candidate", takenNames(team));
      update({ ...team, candidates: [...team.candidates, { ...structuredClone(panel.draft), name }] });
    }
    dismissPanel();
  };
  const removePanel = () => {
    if (!panel || panel.kind === "lead") return;
    if (panel.kind === "role") update({ ...team, roles: team.roles.filter((_, at) => at !== panel.index) });
    else update({ ...team, candidates: team.candidates.filter((_, at) => at !== panel.index) });
    dismissPanel();
  };
  const add = (kind: "role" | "cand") => {
    const from = addMember.current;
    if (!from) return;
    if (kind === "role") {
      const next = newRole(team);
      update({ ...team, roles: [...team.roles, next] });
      opener.current = from;
      setPanel({ kind: "role", index: team.roles.length, draft: { ...next } });
    } else {
      const next = newCandidate(team);
      update({ ...team, candidates: [...team.candidates, next] });
      opener.current = from;
      setPanel({ kind: "cand", index: team.candidates.length, draft: { ...next } });
    }
  };
  const next = () => { if (problem || panel) return; if (index < steps.length - 1) navigate(steps[index + 1]!); };
  const previous = () => { if (index > 0) navigate(steps[index - 1]!); };
  const title = saved ? "Edit team" : "New team";
  const file = fileName ? `.conductor/teams/${fileName}.team.json` : null;
  const stepTitle = step === "start" && saved ? "Name" : labels[step];
  const startFrom = startCards(presets, copy);
  const words = team.goal.trim() ? team.goal.trim().split(/\s+/).length : 0;
  return <div className="tz-wizard">
    <fieldset className="tz-wizard-fields" disabled={busy}>
    <header className="tz-bar">
      {back ? <><button type="button" className="tz-back" onClick={cancel}>← Teams</button><span className="tz-crumb" aria-hidden>›</span></> : null}
      <h2 className="tz-bar-title">{title}</h2>
      {file ? <code className="tz-file">{file}</code> : null}
      {saved ? dirty ? <span className="tz-pill-amber">unsaved changes</span> : <span className="tz-of">No changes</span> : <span className="tz-pill-amber">not created yet</span>}
      <span className="tz-bar-spacer" />
      <Button onClick={cancel}>Cancel</Button>
    </header>
    {outside ? <div className="tz-leave" role="alert"><span>This file changed outside the editor. Your draft has not been saved.</span><span className="tz-bar-spacer" /><Button onClick={() => onOverwrite && (dirty || panelDirty) ? setConfirmReload(true) : onReload?.()}>Load the new file</Button>{onOverwrite ? <Button disabled={busy || !!panel || !!stepProblem("review", team, { fileName, taken, saved })} onClick={() => void save(true)}>Overwrite</Button> : null}</div> : null}
    {confirmReload ? <div className="tz-leave" role="alert"><span>{t("board.teams.reloadConfirm")}</span><Button onClick={() => setConfirmReload(false)}>{t("board.teams.keepEditing")}</Button><Button onClick={onReload}>{t("board.teams.loadFile")}</Button></div> : null}
    {confirmLeave ? <div className="tz-leave" role="alert"><span>Discard your changes to {team.name || fileName || "this team"}?</span><span className="tz-bar-spacer" /><Button onClick={() => setConfirmLeave(false)}>Keep editing</Button><Button onClick={onCancel}>Discard</Button></div> : null}
    {swap ? <div className="tz-leave" role="alert"><span>Start from {swap.title}? It replaces what you set up so far.</span><span className="tz-bar-spacer" /><Button onClick={() => setSwap(null)}>Keep mine</Button><Button variant="primary" onClick={() => choose(swap)}>Replace</Button></div> : null}
    {notice && <p className="tz-leave" role="status">{notice}</p>}
    <ol className="tz-steps" aria-label="Team setup steps">
      {steps.map((id, at) => {
        const reached = !!saved || visited.includes(id);
        const done = id !== step && visited.includes(id);
        return <li key={id}>
          <button type="button" className={`tz-step${id === step ? " on" : ""}${done ? " done" : ""}`}
            aria-current={id === step ? "step" : undefined}
            disabled={!!panel || !reached}
            onClick={() => navigate(id)}>
            <span className="tz-num">{done ? <Icon name="check" size={12} /> : at + 1}</span>
            <span className="tz-step-label">{id === "start" && saved ? "Name" : labels[id]}</span>
            {id === "cands" ? <small>optional</small> : null}
            {id === "uitest" && <span className={notice ? "tz-pill-amber" : "tz-chip"}>{roles.length}</span>}
            {changed.includes(id) ? <><span className="tz-dot" title="Changed" aria-hidden /><span className="sr-only">changed</span></> : null}
          </button>
        </li>;
      })}
    </ol>
    <div className="tz-body">
      {step === "start" ? <section className="tz-sec">
        <h3 className="tz-step-title" ref={stepHeading} tabIndex={-1}>{saved ? "Name" : "Start"}</h3>
        <p className="tz-sec-hint">{saved ? "The team's display name and file name. Copy as new team makes another file." : "Name the team and pick where it starts from. You can change everything in the next steps."}</p>
        <div className="tz-two">
          <Field label="Team name"><input className="tz-input" value={team.name} placeholder="Docs review team" onChange={(event) => { const name = event.target.value; update({ ...team, name }, !saved && !fileEdited ? fileStem(name) : fileName); }} /></Field>
          <div className="field">
            <Field label="File name" hint={saved ? "The file name stays; Copy as new team makes another file." : undefined}>
              <input className="tz-input mono" value={fileName} readOnly={!!saved} aria-invalid={fileError ? true : undefined} aria-describedby={fileError ? fileErrorId : undefined} onChange={(event) => { setFileEdited(true); update(team, event.target.value); }} onBlur={() => setFileLeft(true)} />
              {saved || fileError ? null : <span className="tz-hint">Saved as .conductor/teams/{fileName || "<name>"}.team.json</span>}
            </Field>
            {fileError ? <span className="tz-err" id={fileErrorId}>{fileError}</span> : null}
          </div>
        </div>
        {saved ? null : <div className="tz-field">
          <span className="tz-label">Start from</span>
          <div className="tz-from" role="group" aria-label="Start from">
            {startFrom.map((card) => {
              const key = card.kind === "preset" ? `preset:${card.preset.id}` : card.kind;
              return <button className="tz-card" type="button" key={key} aria-pressed={source === key} onClick={() => {
                if (source !== key) { if (dirty) setSwap(card); else choose(card); }
              }}>
                <b>{card.title}</b>
                <small><StartDescription card={card} /></small>
              </button>;
            })}
          </div>
          <p className="tz-hint">Presets are the same list as under Presets on the Teams page.</p>
        </div>}
      </section> : null}
      {step === "goal" ? <section className="tz-sec">
        <h3 className="tz-step-title" ref={stepHeading} tabIndex={-1}>Goal</h3>
        <p className="tz-sec-hint">The brief the lead works from on every request: what the team is for, what is settled, and where it must stop.</p>
        <textarea id={goalId} className="tz-textarea tz-goal" aria-label="Goal" value={team.goal} placeholder="For example: Write or update the docs the request names, matched to the code as it is now. Never change code." onChange={(event) => update({ ...team, goal: event.target.value })} />
        <p className="tz-hint">{words} {words === 1 ? "word" : "words"}</p>
      </section> : null}
      {step === "collab" ? <section className="tz-sec">
        <h3 className="tz-step-title" ref={stepHeading} tabIndex={-1}>Collaboration</h3>
        <p className="tz-sec-hint">How the lead runs a request. A session can pick another mode when it starts.</p>
        <div className="tz-modes" role="radiogroup" aria-label="Collaboration mode">
          {TEAM_MODES.map((mode) => <label className="tz-mode" key={mode}>
            <span className="tz-mode-top"><span className="tz-mode-icon"><Icon name={MODE_CARDS[mode].icon} size={14} /></span><b>{t(`mode.${mode}`)}</b><input type="radio" name="wizard-mode" className="tz-radio" checked={team.mode === mode} onChange={() => update({ ...team, mode })} /></span>
            <span className="tz-mode-text">{MODE_CARDS[mode].text}</span>
            <span className="tz-mode-chips">{MODE_CARDS[mode].chips.map((chip) => <span key={chip}>{chip}</span>)}</span>
          </label>)}
        </div>
        {team.mode === "none" ? <div className="tz-warn">None starts no members, so Fixed roles and Candidates are skipped in this mode.</div> : null}
      </section> : null}
      {step === "lead" ? <section className="tz-sec">
        <h3 className="tz-step-title" ref={stepHeading} tabIndex={-1}>{t("board.teams.wizard.lead")}</h3>
        <p className="tz-sec-hint">{t("board.teams.wizard.leadHint")}</p>
        <button type="button" className="tz-row tz-row-click" aria-label="Edit the lead" onClick={(event) => openPanel({ kind: "lead", draft: { ...team.lead } }, event.currentTarget)}>
          <AgentAvatar agent={team.lead.agent} model={team.lead.model} size={26} title={runtimeLabel(team.lead)} />
          <strong className="tz-row-name">lead</strong>
          <span className="tz-row-runtime mono"><b className="tz-mono">{runtimeMono(team.lead)}</b>{team.lead.effort ? ` · ${team.lead.effort}` : ""}</span>
          <span className="tz-chip tz-chip-surface">{surfaceOf(team.lead) === "chat" ? "Chat" : "Terminal"}</span>
          <span className="tz-chev" aria-hidden>›</span>
        </button>
        <p className="tz-hint">{t("board.teams.wizard.leadPanelHint")}</p>
      </section> : null}
      {step === "roles" ? <section className="tz-sec">
        <div className="tz-sec-h">
          <span>
            <h3 className="tz-step-title" ref={stepHeading} tabIndex={-1} aria-label="Fixed roles">Fixed roles <span className="tz-count" aria-hidden>{team.roles.length}</span></h3>
            <p className="tz-sec-hint">{t("board.teams.wizard.rolesHint")}</p>
          </span>
          <button type="button" className="btn" ref={addMember} onClick={() => add("role")}>{t("board.teams.wizard.addRole")}</button>
        </div>
        {team.roles.length ? <div className="tz-rows">{team.roles.map((role, at) => <button type="button" className="tz-row tz-row-click" key={at} aria-label={`Edit ${role.name || `role ${at + 1}`}`} onClick={(event) => openRole("role", at, event.currentTarget)}>
          <AgentAvatar agent={role.agent} model={role.model} size={26} title={runtimeLabel(role)} />
          <strong className="tz-row-name">{role.name || "(no name)"}</strong>
          <span className="tz-row-runtime mono"><b className="tz-mono">{runtimeMono(role)}</b>{role.effort ? ` · ${role.effort}` : ""}</span>
          {role.skills?.names.map((name) => <span className="tz-chip tz-chip-skill" key={`s-${name}`}>{name}</span>)}
          {role.mcp?.names.map((name) => <span className="tz-chip tz-chip-mcp" key={`m-${name}`}>{`⧉ ${name}`}</span>)}
          {role.folders.map((folder) => <span className="tz-chip tz-chip-folder mono" key={`f-${folder}`}>{folder}</span>)}
          <span className="tz-chev" aria-hidden>›</span>
        </button>)}</div> : <div className="tz-empty">{t("board.teams.wizard.noRoles")}</div>}
      </section> : null}
      {step === "cands" ? <section className="tz-sec">
        <div className="tz-sec-h">
          <span>
            <h3 className="tz-step-title" ref={stepHeading} tabIndex={-1} aria-label="Candidates">Candidates <span className="tz-count" aria-hidden>{team.candidates.length}</span></h3>
            <p className="tz-sec-hint">{t("board.teams.wizard.candsHint")}</p>
          </span>
          <button type="button" className="btn" ref={addMember} onClick={() => add("cand")}>{t("board.teams.wizard.addCand")}</button>
        </div>
        {team.candidates.length ? <div className="tz-rows">{team.candidates.map((candidate, at) => <button type="button" className="tz-row tz-row-click" key={at} aria-label={`Edit ${candidate.name || candidateHandle(candidate)}`} onClick={(event) => openRole("cand", at, event.currentTarget)}>
          <AgentAvatar agent={candidate.agent} model={candidate.model} size={26} title={runtimeLabel(candidate)} />
          <strong className="tz-row-name">{candidate.name || candidateHandle(candidate)}</strong>
          <span className="tz-row-runtime mono"><b className="tz-mono">{runtimeMono(candidate)}</b>{candidate.effort ? ` · ${candidate.effort}` : ""}</span>
          {candidate.notes ? <span className="tz-row-note">{candidate.notes}</span> : null}
          <span className="tz-chev" aria-hidden>›</span>
        </button>)}</div> : <div className="tz-empty">{t(team.roles.length ? "board.teams.wizard.noCands" : "board.teams.wizard.noMembers")}</div>}
      </section> : null}
      {step === "uitest" && <section className="tz-sec">
        <h3 className="tz-step-title" ref={stepHeading} tabIndex={-1}>{uiText("title")}</h3>
        <div className="tz-sum">
          <strong>{t("board.settings.uitest.app")}</strong>
          {ui && app ? <>
            <p style={{ overflowWrap: "anywhere" }}>{app.address || uiText("noAddress")} · {app.start
              ? uiText("start", { command: ui.commands?.find(c => c.id === app.start)?.name ?? app.start })
              : uiText("noStart")} · {t(`board.settings.uitest.${ui.settings.evidence.screenshots}`)}</p>
            <p className="tz-hint">{uiText("same")}</p>
          </> : <p className={ui === null ? "tz-hint tz-hint-warn" : undefined} role={ui === null ? "alert" : "status"}>
            {!projectId ? uiText("chooseFirst") : ui === null ? uiText("failed") : t("board.settings.uitest.loading")}
          </p>}
          {!back && projectId && <p className="tz-hint">{uiText("editor")}</p>}
          {projectId ? <button className="tz-edit" type="button" autoFocus={resume?.step === "uitest"} onClick={async () => {
            try {
              await openCommands({ tab: "settings", section: "uitest" }, projectId, { team, fileName, fileEdited, step, visited, panel, source, dirty, panelDirty });
            } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
          }}>{uiText("settings")}</button> : null}
        </div>
        {roles.map((role, at) => {
          const change = (on: boolean, testers: string[]) => update({ ...team, roles: team.roles.map(item => item === role ? { ...role, ui: { on, testers } } : item) });
          return <section className="tz-sum" key={at}>
            <div className="tz-sum-h"><AgentAvatar agent={role.agent} model={role.model} size={26} /><strong className="tz-row-name" title={role.name}>{role.name}</strong>
              <Button size="sm" onClick={() => change(false, role.ui.testers)}>{uiText("offAction")}</Button></div>
            <div className="tz-sum-body"><UiPicker role={role} onChange={testers => change(true, testers)} /></div>
          </section>;
        })}
      </section>}
      {step === "review" ? <section className="tz-sec">
        <h3 className="tz-step-title" ref={stepHeading} tabIndex={-1}>Review</h3>
        <p className="tz-sec-hint">{saved ? "Check your changes, then save." : "Check the team, then create it. It shows as unused until a workstream stage picks it."}</p>
        {solo ? <p className="tz-hint">{t("board.teams.wizard.soloCandidate", { name: candidateHandle(team.lead) })}</p> : null}
        {[...problemsOf(team, ui?.settings).issues, ...roleScanIssues(team, scan)].filter((issue) => !(solo && issue.field === "roles" && issue.level === "error")).map((issue, at) => <p className={issue.level === "error" ? "tz-bad" : "tz-warn"} key={at}>{problemPlace(team, issue.field)}{issue.message}</p>)}
        <TeamBlocks team={team} name={team.name} file={saved ? undefined : file ?? undefined} changed={changed} review onEdit={(id) => {
          focusStep.current = true;
          navigate(id);
        }} />
      </section> : null}
    </div>
    {panel ? <dialog ref={dialog} className="tz-drawer" tabIndex={-1} aria-label={panel.kind === "role" ? "Edit role" : panel.kind === "cand" ? "Edit candidate" : "Edit lead"}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        if (!event.repeat) escapePanel();
      }}
      onCancel={(event) => { event.preventDefault(); escapePanel(); }}
      onClose={(event) => { if (!event.currentTarget.open) dismissPanel(); }}>
      <RolePanel panel={panel} facts={facts} scan={scan} projectId={projectId} others={team.roles.filter((_, at) => !(panel.kind === "role" && at === panel.index))} dirty={panelDirty}
        focusPicker={focusPicker.current}
        openCommands={(route, id) => openCommands(route, id, { team, fileName, fileEdited, step, visited, panel, source, dirty, panelDirty, focus: route.new ? "new" : "manage" })}
        onChange={(draft) => setPanel({ ...panel, draft } as PanelState)} onClose={closePanel} onApply={applyPanel} onDuplicate={duplicatePanel} onRemove={removePanel} />
      {confirmPanel ? <div className="tz-leave tz-leave-panel" role="alert"><span>Discard panel changes?</span><span className="tz-bar-spacer" /><button className="btn" type="button" ref={keepPanel} onClick={() => setConfirmPanel(false)}>Keep editing</button><Button onClick={dismissPanel}>Discard draft</Button></div> : null}
    </dialog> : null}
    {error ? <p className="tz-bad" role="alert">{error}</p> : null}
    <footer className="tz-foot">
      {footProblem ? <span className="tz-bad">{footProblem}</span> : null}
      <span className="tz-bar-spacer" />
      <span className="tz-of">Step {index + 1} of {steps.length}</span>
      <Button disabled={index === 0 || !!panel} onClick={previous}>← Back</Button>
      {step === "cands" && !team.candidates.length ? <Button disabled={!!panel || !!problem} onClick={next}>Skip</Button> : null}
      {step === "review"
        ? <Button variant="primary" disabled={busy || !!outside || !!problem || !!panel} onClick={() => void save()}>{busy ? "Saving…" : saved ? "Save changes" : "Create team"}</Button>
        : <Button variant="primary" disabled={!!problem || !!panel} onClick={next}>Next →</Button>}
    </footer>
    </fieldset>
  </div>;
}

/** "Role 2 · frontend: " before a problem that is about a role, so the line says whose it is. */
function problemPlace(team: TeamDraft, field: string): string {
  const [head, index] = field.split(".");
  const at = Number(index);
  if (head === "roles" && Number.isInteger(at)) return `${team.roles[at]?.name.trim() || `Role ${at + 1}`}: `;
  if (head === "candidates" && Number.isInteger(at)) return `${team.candidates[at]?.name.trim() || `Candidate ${at + 1}`}: `;
  if (head === "lead") return "Lead: ";
  return "";
}


