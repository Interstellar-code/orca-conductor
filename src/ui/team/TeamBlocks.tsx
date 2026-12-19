// The stacked team cards: Name, Goal, Collaboration, Lead, Fixed roles and Candidates. The read-only team page and the
// wizard's Review step draw the same cards; only Review passes an Edit link per card.
import { useContext } from "react";
import { uiRoles } from "../../shared/uitest";
import { EditorProject, UiChips, UiContext, uiText } from "./RoleFields";
import { surfaceOf, type Surface } from "../../shared/agents";
import { claudeModelLabel } from "../../shared/limit-model-label";
import { runtimeLabel } from "../../shared/team";
import { t } from "../i18n";
import { AgentAvatar } from "../kit";
import type { RoleDraft, TeamDraft } from "./draft";
import type { WizardStep } from "./wizard-model";

export function UiSummary({ team, onEdit, changed = [], review = false }: {
  team: TeamDraft; onEdit?(step: WizardStep): void; changed?: readonly WizardStep[]; review?: boolean;
}) {
  const view = useContext(UiContext);
  const projectId = useContext(EditorProject);
  const roles = uiRoles(team);
  if (!roles.length) return null;
  const address = view?.settings.app.address;
  return <Card label={`${uiText("title")} · ${roles.length}`} step="uitest" onEdit={onEdit} changed={changed} review={review}>
    {roles.map((role, index) => <div key={index} className="tz-row">
      <AgentAvatar agent={role.agent} model={role.model} size={26} />
      <strong className="tz-row-name" title={role.name}>{role.name}</strong>
      <UiChips role={role} />
    </div>)}
    <p className={view === null ? "tz-hint tz-hint-warn" : "tz-hint"} role={view === null ? "alert" : undefined}>{view === null ? uiText("failed")
      : projectId === null ? uiText("chooseFirst") : !view ? t("board.settings.uitest.loading") : address ? uiText(view.settings.evidence.onApproval ? "address" : "reportOnly", { address }) : uiText("noAddress")}</p>
  </Card>;
}

/** The collaboration mode with its first letter capitalised, e.g. "Team". */
export const modeLabel = (mode: string): string => {
  const label = t(`mode.${mode}`);
  return label.charAt(0).toUpperCase() + label.slice(1);
};

/** Just what a row draws of an agent: its agent, model, effort and surface. */
export type RuntimeView = { agent: string; model?: string; effort?: string; surface?: Surface };

/** `agent/model`, without the effort. */
export const runtimeMono = (runtime: RuntimeView): string => `${runtime.agent}${runtime.model ? `/${runtime.model}` : ""}`;

/** `agent/model` in bold monospace with the effort after it in the normal weight. */
export function RuntimeMono({ runtime }: { runtime: RuntimeView }) {
  return <><b className="tz-mono">{runtimeMono(runtime)}</b>{runtime.effort ? ` · ${runtime.effort}` : ""}</>;
}

/** A member's assigned skills, MCP servers and folders, as chips. */
function MemberChips({ skills, mcp, folders }: { skills?: readonly string[]; mcp?: readonly string[]; folders?: readonly string[] }) {
  return <>
    {skills?.map((name) => <span className="tz-chip tz-chip-skill" key={`s-${name}`}>{name}</span>)}
    {mcp?.map((name) => <span className="tz-chip tz-chip-mcp" key={`m-${name}`}>{`⧉ ${name}`}</span>)}
    {folders?.map((folder, index) => <span className="tz-chip tz-chip-folder mono" key={`f-${folder}-${index}`}>{folder}</span>)}
  </>;
}

/** A lead or member row: agent mark, name, agent/model · effort in monospace, then its chips. */
export function MemberRow({ runtime, name, surface, skills, mcp, folders, fallback }: {
  runtime: RuntimeView; name: string; surface?: boolean; skills?: readonly string[]; mcp?: readonly string[]; folders?: readonly string[]; fallback?: RoleDraft["fallback"];
}) {
  return <div className="tz-row">
    <AgentAvatar agent={runtime.agent} model={runtime.model} size={26} title={runtimeLabel(runtime)} />
    <strong className="tz-row-name">{name}</strong>
    <span className="tz-row-runtime mono"><RuntimeMono runtime={runtime} /></span>
    {surface ? <span className="tz-chip tz-chip-surface">{surfaceOf(runtime) === "chat" ? t("board.teams.chat") : t("board.teams.terminal")}</span> : null}
    {fallback ? <span className="tz-chip" title={runtimeMono(fallback)}>{t("editor.role.fallback.summary", { model: fallback.agent === "claude" ? claudeModelLabel(fallback.model) : fallback.model })}</span> : null}
    <MemberChips skills={skills} mcp={mcp} folders={folders} />
  </div>;
}

function Card({ label, step, changed, onEdit, review, children }: {
  label: string; step: WizardStep; changed: readonly WizardStep[]; onEdit?(step: WizardStep): void; review: boolean; children: React.ReactNode;
}) {
  return <section className="tz-sum">
    <div className="tz-sum-h">
      {review ? <h4 className="tz-sum-title">{label}</h4> : <h3 className="tz-sum-title">{label}</h3>}
      {changed.includes(step) ? <span className="tz-chg">changed</span> : null}
      {onEdit ? <button type="button" className="tz-edit" onClick={() => onEdit(step)} aria-label={`Edit ${label}`}>Edit</button> : null}
    </div>
    <div className="tz-sum-body">{children}</div>
  </section>;
}

/**
 * The team as stacked cards. `file` shows the path chip in the Name card when known; `changed` marks edited steps and
 * `onEdit` adds each card's Edit link (the wizard's Review step; the read-only page passes neither).
 */
export function TeamBlocks({ team, name, file, changed = [], onEdit, review = false }: {
  team: TeamDraft; name: string; file?: string; changed?: readonly WizardStep[]; onEdit?(step: WizardStep): void; review?: boolean;
}) {
  return <div className="tz-sums">
    <Card label="Name" step="start" changed={changed} onEdit={onEdit} review={review}>
      <p className="tz-name-line"><strong>{name || "(no name)"}</strong>{file ? <> · <code className="tz-path">{file}</code></> : null}</p>
    </Card>
    <Card label="Goal" step="goal" changed={changed} onEdit={onEdit} review={review}>
      {team.goal.trim() ? <p className="tz-goal-text">{team.goal}</p> : <p className="tz-none">(empty)</p>}
    </Card>
    <Card label="Collaboration" step="collab" changed={changed} onEdit={onEdit} review={review}>
      <p>{modeLabel(team.mode)}</p>
    </Card>
    <Card label="Lead" step="lead" changed={changed} onEdit={onEdit} review={review}>
      <MemberRow runtime={team.lead} name="lead" surface />
    </Card>
    {team.mode === "none" ? null : <Card label={`Fixed roles · ${team.roles.length}`} step="roles" changed={changed} onEdit={onEdit} review={review}>
      {team.roles.length ? <div className="tz-members">{team.roles.map((role, index) => <div className="tz-member" key={index}>
        <MemberRow runtime={role} name={role.name} skills={role.skills?.names} mcp={role.mcp?.names} folders={role.folders} fallback={role.fallback} />
        {role.instructions ? <p className="tz-member-note">{role.instructions}</p> : null}
      </div>)}</div> : <p className="tz-none">{t("board.teams.none")}</p>}
    </Card>}
    {team.mode === "none" ? null : <Card label={`Candidates · ${team.candidates.length}`} step="cands" changed={changed} onEdit={onEdit} review={review}>
      {team.candidates.length ? <div className="tz-members">{team.candidates.map((candidate, index) => <div className="tz-member" key={index}>
        <MemberRow runtime={candidate} name={candidate.name} />
        {candidate.notes ? <p className="tz-member-note">{candidate.notes}</p> : null}
      </div>)}</div> : <p className="tz-none">{t("board.teams.none")}</p>}
    </Card>}
    <UiSummary team={team} onEdit={onEdit} changed={changed} review={review} />
  </div>;
}
