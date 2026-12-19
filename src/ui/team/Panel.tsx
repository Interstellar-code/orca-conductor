// The side panel that edits one member: the lead, a fixed role or a candidate. Its draft is kept apart from the team
// until Apply; Discard, ✕ and Escape leave the team as it was. Storage is unchanged: the same fields the panel always
// edited, including a role's skills, MCP servers and start condition.
import { useState } from "react";
import { CHAT_OFFERED, surfaceOf, type Surface } from "../../shared/agents";
import { agentChangeNote, type CapabilityFacts } from "../../shared/capabilities";
import type { SkillsScan } from "../../shared/skills";
import { candidateHandle, type Start } from "../../shared/team";
import { t } from "../i18n";
import { AgentAvatar, Button, Chip, Field, Icon, Segmented, Switch } from "../kit";
import { FolderChips, GrowText, RuntimeEditor } from "./controls";
import { cleanRuntime, withRoleFallback, withRoleRuntime, type CandidateDraft, type RoleDraft, type RuntimeDraft } from "./draft";
import { RoleFallback } from "./role/fallback";
import { RoleCommands, UiTestingField, useRolePlan, type OpenCommands } from "./RoleFields";
import { roleWarningLines, skillAgentName } from "./validate";

export type PanelState =
  | { kind: "lead"; draft: RuntimeDraft }
  | { kind: "role"; index: number; draft: RoleDraft }
  | { kind: "cand"; index: number; draft: CandidateDraft };

export interface PanelProps {
  panel: PanelState;
  facts: CapabilityFacts;
  scan: SkillsScan | null;
  projectId?: string;
  openCommands: OpenCommands;
  focusPicker?: "new" | "manage";
  /** The team's other roles, for "Starts when". */
  others: readonly RoleDraft[];
  /** The draft differs from the member as it is in the team. */
  dirty: boolean;
  onChange(draft: PanelState["draft"]): void;
  /** ✕ and Escape: the same as Discard, but asks first when the draft is dirty. */
  onClose(): void;
  onApply(): void;
  onDuplicate(): void;
  onRemove(): void;
}

const KIND_LABEL = { lead: "Lead", role: "Fixed role", cand: "Candidate" } as const;

/** Skills or MCP servers: one switch row and its help, then the mode pills and name chips when assigned. */
function CapabilityRow({ kind, role, facts, warnings, onChange }: {
  kind: "skills" | "mcp"; role: RoleDraft; facts: CapabilityFacts; warnings?: string; onChange(role: RoleDraft): void;
}) {
  const [saved, setSaved] = useState(() => role[kind] ?? { mode: "add" as const, names: [] });
  const [text, setText] = useState("");
  const setting = role[kind];
  const { plan, own, tools } = useRolePlan(role, facts, kind);
  const title = kind === "skills" ? "Skills" : "MCP servers";
  const singular = kind === "skills" ? "skill" : "MCP server";
  const limit = kind === "skills" ? 3 : 4;
  const options = facts[kind];
  const add = (value: string) => {
    const trimmed = value.trim();
    if (!setting || !trimmed || setting.names.length >= limit || setting.names.some((entry) => entry.toLowerCase() === trimmed.toLowerCase())) return;
    onChange({ ...role, [kind]: { ...setting, names: [...setting.names, trimmed] } });
    setText("");
  };
  return <div className="tz-field">
    <div className="tz-cap-top">
      <span className="tz-label">{title}</span>
      <span className="tz-cap-state">{setting ? "Assigned" : "Own setup"}</span>
      <Switch label={`Assign ${kind === "skills" ? "skills" : "MCP servers"}`} checked={!!setting} onChange={(on) => { if (!on && setting) setSaved(setting); onChange({ ...role, [kind]: on ? saved : undefined }); }} />
    </div>
    {setting ? <>
      <Segmented<"add" | "only">
        value={setting.mode}
        onChange={(mode) => onChange({ ...role, [kind]: { ...setting, mode } })}
        options={[{ value: "add", label: "Add to its own" }, { value: "only", label: "Only these" }]}
      />
      <div className="tz-chips">
        {own.map((entry) => <span key={entry.name} className={`tz-chip${entry.usable ? "" : " tz-chip-bad"}`} title={entry.reason}>
          {kind === "mcp" ? `⧉ ${entry.name}` : entry.name}
          <button type="button" aria-label={`Remove ${singular} ${entry.name}`} onClick={() => onChange({ ...role, [kind]: { ...setting, names: setting.names.filter((item) => item !== entry.name) } })}>×</button>
        </span>)}
        {setting.names.length < limit ? options === null
          ? <>
            <input className="tz-chip-input mono" value={text} placeholder={`+ ${singular}`} aria-label={`${singular} name`} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(text); } }} />
            <button type="button" className="btn sm" aria-label={`Add ${singular}`} onClick={() => add(text)}>Add</button>
          </>
          : <select className="tz-select" value="" aria-label={`+ ${singular}`} onChange={(event) => add(event.target.value)}>
            <option value="">+ {singular}</option>
            {options.filter((entry) => !setting.names.some((item) => item.toLowerCase() === entry.name.toLowerCase())).map((entry) => <option key={entry.name} value={entry.name} disabled={!entry.agents.includes(role.agent)}>{entry.name}</option>)}
          </select> : null}
      </div>
      <p className="tz-hint">{plan.mode === "add" ? "The member keeps everything it has and is told to use these." : plan.level === "enforced" ? "Only these are held at launch." : `Told to use only these, but ${role.agent} has no launch setting to hold the others back: not enforced.`}{kind === "mcp" ? " The team file keeps server names only; commands, URLs and sign-ins stay in Orca." : ""}</p>
    </> : <p className="tz-hint">Off: {role.agent} loads its own {kind === "skills" ? "skills" : "MCP servers"}. This switch adds nothing and holds nothing back.{options ? ` ${options.length} found by Orca.` : options === null ? ` Orca could not list ${kind === "skills" ? "skills" : "MCP servers"}; names are not checked.` : ""}</p>}
    {tools}
    {warnings ? <p className="tz-hint tz-hint-warn">{warnings}</p> : null}
  </div>;
}

/** Starts when: three pill choices, then the fields of the chosen kind. Stores the same Start the select used to. */
function StartsWhen({ role, others, onChange, projectId, openCommands, focusPicker }: Pick<PanelProps, "projectId" | "openCommands" | "others" | "focusPicker"> & { role: RoleDraft; onChange(start: Start | undefined): void }) {
  const start = role.start ?? { kind: "lead" as const };
  const peers = others.filter((entry) => entry !== role);
  const pick = (kind: Start["kind"]) => onChange(kind === "after" ? { kind: "after", roles: [], result: "done" } : kind === "condition" ? { kind: "condition", text: "", check: "command", command: undefined } : undefined);
  return <div className="tz-field">
    <span className="tz-label">Starts when</span>
    <div className="tz-pills" role="radiogroup" aria-label="Starts when">
      {([["lead", "The lead needs it"], ["after", "After another role"], ["condition", "A condition holds"]] as const).map(([kind, label]) => <Chip key={kind} on={start.kind === kind} pressed={start.kind === kind} disabled={kind === "after" && !peers.length} onClick={() => pick(kind)}>{label}</Chip>)}
    </div>
    {start.kind === "after" ? <>
      <div className="tz-chips">{peers.map((peer) => {
        const on = start.roles.some((name) => name.toLowerCase() === peer.name.toLowerCase());
        return <Chip key={peer.name} on={on} pressed={on} onClick={() => onChange({ ...start, roles: on ? start.roles.filter((name) => name.toLowerCase() !== peer.name.toLowerCase()) : [...start.roles, peer.name] })}>{peer.name}</Chip>;
      })}{start.roles.filter((name) => !peers.some((peer) => peer.name.toLowerCase() === name.toLowerCase())).map((name) =>
        <span key={`gone-${name}`} className="tz-chip tz-chip-bad">{name}: {t("board.teams.wizard.notRole")}
          <button type="button" aria-label={`Remove dependency ${name}`} onClick={() => onChange({ ...start, roles: start.roles.filter((entry) => entry.toLowerCase() !== name.toLowerCase()) })}>×</button>
        </span>)}
      </div>
      <Field label="Result"><Segmented<"done" | "passed"> value={start.result} onChange={(result) => onChange({ ...start, result })} options={[{ value: "done", label: "Done" }, { value: "passed", label: "Passed" }]} /></Field>
      <p className="tz-hint">Waits until {start.roles.join(" and ") || "the picked roles"} report {start.result} on the board. Plain board state: no model call.</p>
    </> : start.kind === "condition" ? <>
      <Field label="Condition"><GrowText value={start.text} onChange={(text) => onChange({ ...start, text })} placeholder="For example: the fixer has pushed a change, and the unit tests pass." /></Field>
      <Field label="Checked by"><select className="tz-select" value={start.check} onChange={() => onChange({ ...start, check: "command", command: undefined })}><option value="command">Command</option>{start.check === "jev" ? <option value="jev" disabled>Unavailable check</option> : null}</select></Field>
      {start.check === "command" ? <Field label="Command"><input className="tz-input" value={start.command ?? ""} onChange={(event) => onChange({ ...start, command: event.target.value || undefined })} /></Field> : null}
      {start.check === "command" && <RoleCommands id={start.command} projectId={projectId} open={openCommands} focus={focusPicker} />}
    </> : <p className="tz-hint">{peers.length ? "No prerequisite: the lead starts this role whenever a request needs it." : "After another role needs a second role in the team."}</p>}
  </div>;
}

/** "Opens as" as pills: what the panel has always stored in `surface`. */
function OpensAs({ agent, value, onChange }: { agent: string; value: Surface; onChange(surface: Surface): void }) {
  return <div className="tz-field">
    <span className="tz-label">Opens as</span>
    <div className="tz-pills">
      {(["chat", "terminal"] as const).map((option) => <Chip key={option} on={value === option} pressed={value === option} disabled={option === "chat" && !CHAT_OFFERED.has(agent.trim())} onClick={() => onChange(option)}>{option === "chat" ? "Chat" : "Terminal"}</Chip>)}
    </div>
  </div>;
}

export function RolePanel(props: PanelProps) {
  const { panel, facts, scan, projectId, others, dirty, onChange, onClose, onApply, onDuplicate, onRemove } = props;
  const draft = panel.draft;
  const warnings = panel.kind === "role" ? roleWarningLines(scan, panel.draft) : null;
  const name = panel.kind === "lead" ? "lead" : panel.draft.name.trim() || (panel.kind === "cand" ? candidateHandle(draft) : "(no name)");
  const [note, setNote] = useState<string | null>(null);
  const setRuntime = (runtime: RuntimeDraft) => {
    if (panel.kind !== "role") return onChange({ ...draft, ...cleanRuntime(runtime) });
    const next = withRoleRuntime(panel.draft, runtime);
    const collision = !!panel.draft.fallback && !next.fallback;
    if (runtime.agent !== panel.draft.agent || collision) {
      const unavailable = runtime.agent !== panel.draft.agent ? agentChangeNote(panel.draft, runtime.agent, facts) : null;
      const cleared = collision ? t("editor.role.fallback.cleared") : null;
      setNote(unavailable && cleared ? `${unavailable} ${cleared}` : unavailable ?? cleared);
    }
    onChange(next);
  };
  const field = panel.kind === "role" ? `roles.${panel.index}` : panel.kind === "cand" ? `candidates.${panel.index}` : "lead";
  const surface = surfaceOf(draft);
  return <>
    <header className="tz-panel-head">
      <AgentAvatar agent={draft.agent} model={draft.model} size={30} title={name} />
      <span className="tz-panel-title"><span className="tz-panel-kind">{KIND_LABEL[panel.kind].toUpperCase()}</span><b>{name}</b></span>
      {dirty ? <span className="tz-chg">not applied</span> : null}
      <span className="tz-panel-spacer" />
      <button type="button" className="tz-x" aria-label="Close" onClick={onClose}><Icon name="x" size={14} /></button>
    </header>
    <div className="tz-panel-body">
      {panel.kind === "role" ? <Field label="Name"><input className="tz-input" value={panel.draft.name} onChange={(event) => onChange({ ...panel.draft, name: event.target.value })} /></Field> : null}
      {panel.kind === "cand" ? <>
        <Field label={t("editor.candidate.handle")} hint={t("editor.candidate.handleHint", { handle: candidateHandle(panel.draft) })}>
          <input className="tz-input" value={panel.draft.name} placeholder={candidateHandle(panel.draft)} onChange={(event) => onChange({ ...panel.draft, name: event.target.value })} />
        </Field>
      </> : null}
      <RuntimeEditor runtime={draft} field={field} hideSurface onChange={(runtime) => setRuntime(runtime)} />
      {note ? <p className="tz-hint tz-hint-warn" role="status">{note}</p> : null}
      {CHAT_OFFERED.has(draft.agent.trim()) ? <OpensAs agent={draft.agent} value={surface} onChange={(next) => onChange({ ...draft, surface: next } as PanelState["draft"])} /> : null}
      {panel.kind === "lead" ? <p className="tz-hint">{t("skills.leadOwn", { agent: skillAgentName(draft.agent) })}</p> : null}
      {panel.kind === "role" ? <>
        <RoleFallback role={panel.draft} projectId={projectId} onChange={(fallback) => onChange(withRoleFallback(panel.draft, fallback))} />
        <CapabilityRow kind="skills" role={panel.draft} facts={facts} warnings={warnings?.skills} onChange={onChange} />
        <CapabilityRow kind="mcp" role={panel.draft} facts={facts} warnings={warnings?.mcp} onChange={onChange} />
        <UiTestingField role={panel.draft} onChange={onChange} />
        <div className="tz-field">
          <span className="tz-label">Folders</span>
          <FolderChips folders={panel.draft.folders} onChange={(folders) => onChange({ ...panel.draft, folders })} />
          <p className="tz-hint">Where it works. Empty: the whole project.</p>
        </div>
        <StartsWhen role={panel.draft} others={others} projectId={projectId} openCommands={props.openCommands} focusPicker={props.focusPicker} onChange={(start) => onChange({ ...panel.draft, start })} />
        <Field label="Instructions"><GrowText value={panel.draft.instructions} onChange={(instructions) => onChange({ ...panel.draft, instructions })} placeholder={t("editor.role.instructionsPlaceholder")} /></Field>
      </> : null}
      {panel.kind === "cand" ? <>
        <Field label="When to add it"><GrowText value={panel.draft.notes} onChange={(notes) => onChange({ ...panel.draft, notes })} placeholder={t("editor.candidate.template")} /></Field>
        {panel.draft.notes.trim() ? null : <Button onClick={() => onChange({ ...panel.draft, notes: t("editor.candidate.template") })}>{t("editor.candidate.useTemplate")}</Button>}
      </> : null}
    </div>
    <footer className="tz-panel-foot">
      {panel.kind === "lead" ? null : <><Button onClick={onDuplicate}>Duplicate</Button><button type="button" className="tz-remove" onClick={onRemove}>Remove</button></>}
      <span className="tz-panel-spacer" />
      <Button onClick={onClose} disabled={!dirty}>Discard</Button>
      <Button variant="primary" onClick={onApply} disabled={!dirty}>Apply</Button>
    </footer>
  </>;
}
