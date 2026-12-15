import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BoardProjectView } from "../../../shared/board-views";
import type { CapabilityFacts } from "../../../shared/capabilities";
import { PRESET_TEAMS } from "../../../shared/preset-teams";
import { TEAM_SUFFIX, type Preset, type Team } from "../../../shared/team";
import type { TeamFile } from "../../../worker/teams";
import { t } from "../../i18n";
import { AgentAvatar, Button, Icon, Spinner } from "../../kit";
import { call } from "../../orca";
import { decodeTeam, encodeTeam, toDraft, type TeamDraft } from "../../team/draft";
import { TeamBlocks, modeLabel, runtimeMono } from "../../team/TeamBlocks";
import { Wizard } from "../../team/Wizard";
import { blankDraft, fromPreset, problemsOf, usedLine, usedText } from "../../team/wizard-model";
import { useLeaveGuard } from "../leave-guard";
import { usePolled } from "../../panel/use-polled";
import type { BoardTabProps } from "../tabs";
import "./teams.css";

export interface TeamUsage { workstreamId: string; blockId: string; label: string }
export interface TeamsView {
  files: TeamFile[];
  presets: Preset[];
  /** Null means usage is unavailable, not that the team is unused. */
  usage: Record<string, TeamUsage[]> | null;
}

export interface TeamsTabProps extends BoardTabProps {
  projects: readonly BoardProjectView[];
  read(projectId: string, signal: AbortSignal): Promise<TeamsView>;
  openTeam(projectId: string, file: string): Promise<{ ok: boolean; error?: string }>;
  hasWorkstreams: boolean;
}

function stem(file: string): string {
  const name = file.split(/[\\/]/).pop() ?? file;
  return name.endsWith(TEAM_SUFFIX) ? name.slice(0, -TEAM_SUFFIX.length) : name;
}

async function loadFacts() {
  const { skills, mcp } = await call("capabilityCatalog");
  return { skills, mcp };
}

/** The read-only team page: a top bar, then the same cards the wizard's Review step draws. */
function TeamDetail({ entry, usage, source, onBack, onOpen, onCopy, onStage }: {
  entry: TeamFile; usage: TeamUsage[] | null; source: string | null;
  onBack(): void; onOpen(): void; onCopy?(): void; onStage?: (ref: TeamUsage) => void;
}) {
  const team = entry.team;
  const check = team ? problemsOf(toDraft(team as unknown as Record<string, unknown>).team) : null;
  const validity = check && <span className={`tm-valid${check.errors ? " tm-valid-bad" : check.warnings ? " tm-valid-warn" : ""}`}>{check.errors ? `${check.errors} ${check.errors === 1 ? "problem" : "problems"}` : `${t("board.teams.valid")}${check.warnings ? ` · ${check.warnings} ${check.warnings === 1 ? "warning" : "warnings"}` : ""}`}</span>;
  const usedBy = usage !== null && <div className="tm-usedby">
    <span className="tm-usedby-label">{t("board.teams.usedBy")}</span>
    {usage.length
      ? <span className="tm-usedby-links">{usage.map((ref) => onStage ? <button type="button" className="tm-link" key={`${ref.workstreamId}:${ref.blockId}`} onClick={() => onStage(ref)}>{ref.label}</button> : <span key={`${ref.workstreamId}:${ref.blockId}`}>{ref.label}</span>)}</span>
      : <span className="tm-none">{t("board.teams.notUsed")}</span>}
  </div>;
  return <div className="tm-page">
    <header className="tm-bar">
      <button type="button" className="tm-back" onClick={onBack}>← Teams</button>
      <span className="tm-crumb" aria-hidden>›</span>
      <h2 className="tm-bar-title">{entry.title}</h2>
      <span className="tm-bar-stem mono">{stem(entry.file)}</span>
      {usage !== null && <span className={`tm-used${usage.length ? "" : " tm-unused"}`}>{usedText(usage)}</span>}
      <span className="tm-bar-spacer" />
      {validity}
      {team ? <Button onClick={onOpen}>Open team editor</Button> : !entry.unreadable &&
        <button className="btn" type="button" onClick={onOpen} aria-expanded={source !== null}>{source === null ? "View source" : "Hide source"}</button>}
      {team && onCopy && <Button onClick={onCopy}>Copy as new team</Button>}
    </header>
    {!team ? <div className="tm-body">
      <section className="tm-section">
        <h3>{entry.unreadable ? "Could not read team file" : "Invalid team file"}</h3>
        <code>{entry.file}</code>
        <ul className="tm-errors">{entry.errors.map((error, index) => <li key={index}>{error}</li>)}</ul>
        {usedBy}
        {source !== null && <pre className="tm-pre tm-source" tabIndex={0} aria-label="Team file source">{source}</pre>}
      </section>
    </div> : <div className="tm-body">
      {usedBy}
      {team.preset ? <p className="tm-preset-origin">{t("board.teams.presetOrigin", { name: team.preset.name })}</p> : null}
      {check?.issues.map((issue, index) => <p className={issue.level === "error" ? "tm-invalid" : "tm-warning"} key={index}>{issue.message}</p>)}
      <TeamBlocks team={toDraft(team as unknown as Record<string, unknown>).team} name={entry.title} file={entry.file} />
    </div>}
  </div>;
}

export function TeamsTab({ scope, route, go, refreshKey, projects, read, openTeam, hasWorkstreams }: TeamsTabProps) {
  const targetProject = route.tab === "teams" ? route.projectId : undefined;
  const projectId = "projectId" in scope
    ? targetProject && targetProject !== scope.projectId ? null : scope.projectId
    : targetProject ? projects.find((project) => project.projectId === targetProject)?.projectId ?? null : projects[0]?.projectId ?? null;
  const previousRefresh = useRef(refreshKey);
  const [openError, setOpenError] = useState<string | null>(null);
  const [source, setSource] = useState<string | null>(null);
  const [wizard, setWizard] = useState<{ projectId: string; initial: TeamDraft; fileName: string; presetId?: string; copy?: { stem: string; team: TeamDraft } } | null>(null);
  const [destination, setDestination] = useState<string | null>(null);
  const [created, setCreated] = useState<{ projectId: string; entry: TeamFile; revision: number } | null>(null);
  const [facts, setFacts] = useState<CapabilityFacts>({ skills: null, mcp: null });
  const selected = route.tab === "teams" ? route.team : undefined;
  const allProjects = "allProjects" in scope;
  const operation = useRef(0);
  const closeWizard = () => { ++operation.current; setWizard(null); };
  useLeaveGuard(!!wizard, "Discard your changes to this team?", closeWizard);
  // A committed save starts a new poll so a read started before the write cannot replace the receipt.
  const key = projectId ? JSON.stringify([projectId, created?.projectId === projectId ? created.revision : 0]) : null;
  const { value, error, retry } = usePolled(key, (signal) => read(projectId!, signal), 10_000);
  useLayoutEffect(() => {
    setOpenError(null);
    setSource(null);
    setWizard(null);
    setDestination(null);
    return () => { ++operation.current; };
  }, [projectId, selected, allProjects]);
  useEffect(() => {
    let current = true;
    void loadFacts().then((result) => { if (current) setFacts(result); }, () => { if (current) setFacts({ skills: null, mcp: null }); });
    return () => { current = false; };
  }, []);
  useEffect(() => {
    if (destination && !wizard && projectId) {
      setDestination(null);
      go({ tab: "teams", projectId, team: destination });
    }
  }, [destination, wizard, projectId, go]);
  useEffect(() => {
    if (!wizard) return;
    const preventSaveShortcut = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    window.addEventListener("keydown", preventSaveShortcut, true);
    return () => window.removeEventListener("keydown", preventSaveShortcut, true);
  }, [wizard]);
  useEffect(() => { if (previousRefresh.current !== refreshKey) { previousRefresh.current = refreshKey; retry(); } }, [refreshKey, retry]);
  const entry = value ? value.files.find((file) => file.file === selected)
    : created && created.projectId === projectId && created.entry.file === selected ? created.entry : undefined;
  const runAction = (action: (isCurrent: () => boolean) => Promise<void>) => {
    const revision = ++operation.current;
    const isCurrent = () => operation.current === revision;
    setOpenError(null);
    void action(isCurrent).catch((reason: unknown) => {
      if (isCurrent()) setOpenError(reason instanceof Error ? reason.message : String(reason));
    });
  };
  const readSource = async (id: string, file: string) => {
    const result = await call("boardTeamRead", { projectId: id, file });
    if (!result.ok) throw new Error(result.error === "missing" ? "The team file no longer exists." : "Could not read the team file.");
    return result.text;
  };
  const startCopy = (file: string) => {
    if (!projectId) return;
    runAction(async (isCurrent) => {
      const text = await readSource(projectId, file);
      if (!isCurrent()) return;
      const decoded = decodeTeam({ kind: "text", text });
      if (decoded.kind !== "team") throw new Error("This team cannot be copied without losing fields.");
      const raw: unknown = JSON.parse(text);
      if (raw && typeof raw === "object" && "preset" in raw && JSON.stringify(raw.preset) !== JSON.stringify(decoded.team.preset)) {
        throw new Error("This team cannot be copied without losing preset fields.");
      }
      const copy = { stem: stem(file), team: decoded.team };
      setWizard({ projectId, copy, initial: { ...decoded.team, name: `${decoded.team.name.trim() || copy.stem} copy` }, fileName: `${copy.stem}-copy` });
    });
  };
  const save = async (team: TeamDraft, fileName: string) => {
    if (!wizard || projectId !== wizard.projectId) throw new Error("The project changed. Open the wizard again.");
    const revision = ++operation.current;
    const file = `.conductor/teams/${fileName}${TEAM_SUFFIX}`;
    const result = await call("boardTeamSave", { projectId, file, text: encodeTeam({ kind: "team", team }).text, create: true });
    if (!result.ok) throw new Error(result.error === "exists" ? "A team with this name exists." : result.error === "invalid" && result.errors?.length ? result.errors.join("; ") : result.error);
    if (operation.current === revision) {
      setCreated({ projectId, entry: result.entry, revision });
      setDestination(result.file);
      setWizard(null);
    }
  };
  const open = (file: TeamFile) => {
    if (!projectId) return;
    runAction(async (isCurrent) => {
      if (file.team) {
        const result = await openTeam(projectId, file.file);
        if (!result.ok) throw new Error(result.error || "Could not open the team file.");
      } else {
        const text = source === null ? await readSource(projectId, file.file) : null;
        if (isCurrent()) setSource(text);
      }
    });
  };
  /** A team's mode, agent and model, with the model in bold monospace; the list and its presets share it. */
  const metaLine = (team: Team) => <>{modeLabel(team.mode)} · <b className="tm-mono">{runtimeMono(team.lead)}</b>{team.lead.effort ? ` · ${team.lead.effort}` : ""}</>;
  /** The card line, always both counts: "2 roles · 0 candidates". */
  const counts = (team: Team): string => `${team.roles.length} ${team.roles.length === 1 ? "role" : "roles"} · ${team.candidates.length} ${team.candidates.length === 1 ? "candidate" : "candidates"}`;
  /** A preset row leaves a zero count out: "2 roles", not "2 roles · 0 candidates". */
  const presetCounts = (team: Team): string => [team.roles.length ? `${team.roles.length} ${team.roles.length === 1 ? "role" : "roles"}` : "", team.candidates.length ? `${team.candidates.length} ${team.candidates.length === 1 ? "candidate" : "candidates"}` : ""].filter(Boolean).join(" · ");
  return <div className="tm-root">
    {"allProjects" in scope && projects.length > 0 && <label className="row tm-project">Project <select className="select" value={projectId ?? ""} onChange={(event) => go({ tab: "teams", projectId: event.target.value })}>
      {!projectId && <option value="" disabled>Select a project</option>}
      {projects.map(({ projectId, name }) => <option key={projectId} value={projectId}>{name}</option>)}
    </select></label>}
    {!projectId ? <p>Select a project to see its teams.</p> : <>
      {error && <div role="alert" className="fb-error">Could not load teams: {error} <Button size="sm" onClick={retry}>Retry</Button></div>}
      {openError && <p role="alert" className="fb-error">{openError}</p>}
      {!value && !entry && !error && <div role="status" className="row"><Spinner /> Loading teams…</div>}
      {!wizard && value?.usage === null && <p className="tm-usage-note" role="status">Workstream usage is unavailable. <Button size="sm" onClick={retry}>Retry usage</Button></p>}
      {value && wizard && wizard.projectId === projectId ? <Wizard initial={wizard.initial} fileName={wizard.fileName} presets={value.presets}
        copy={wizard.copy} presetId={wizard.presetId} taken={value.files.map((file) => stem(file.file))} facts={facts} onCancel={closeWizard} onSave={save} />
        : selected ? entry ? <TeamDetail entry={entry} usage={!value?.usage ? null : value.usage[entry.file] ?? []}
          source={source} onBack={() => go({ tab: "teams", projectId })} onOpen={() => open(entry)} onCopy={value ? () => startCopy(entry.file) : undefined}
          onStage={hasWorkstreams ? (ref) => go({ tab: "workstreams", projectId, workstream: ref.workstreamId, block: ref.blockId }, { from: "teams" }) : undefined} />
          : value && <p>Team not found. <button type="button" className="tm-link" onClick={() => go({ tab: "teams", projectId })}>Back to Teams</button></p>
        : value && <>
        <header className="tm-head">
          <span className="tm-head-icon"><Icon name="users" size={18} /></span>
          <span className="tm-head-t"><h2>Teams</h2><small>The Conductor teams in <code>.conductor/teams/</code>. Workstream stages pick from these. Open one to see it.</small></span>
          <span className="tm-head-spacer" />
          <Button onClick={() => setWizard({ projectId, initial: blankDraft(), fileName: "" })}>+ New team</Button>
        </header>
        {value.files.length ? <div className="tm-grid">{value.files.map((file) => {
          const usage = value.usage === null ? null : value.usage[file.file] ?? [];
          return <button type="button" className="tm-card" key={file.file} onClick={() => go({ tab: "teams", projectId, team: file.file })}>
            <span className="tm-card-top">
              <b className="tm-stem">{stem(file.file)}</b>
              <span className="tm-card-spacer" />
              {!file.team && <span className="tm-invalid-pill">invalid</span>}
              {usage !== null && <span className={`tm-used${usage.length ? "" : " tm-unused"}`}>{usedText(usage)}</span>}
            </span>
            <span className="tm-disp">{file.team?.name || file.title}</span>
            {file.team ? <>
              <span className="tm-meta">{metaLine(file.team)}</span>
              {counts(file.team) ? <span className="tm-meta">{counts(file.team)}</span> : null}
            </> : <span className="tm-invalid">{file.unreadable ? "Unreadable" : file.errors[0]}</span>}
            {usage !== null && <span className="tm-where">{usedLine(usage)}</span>}
          </button>;
        })}</div> : <p>No teams in <code>.conductor/teams/</code> yet.</p>}
        <h3 className="tm-presets-heading">Presets <small>{t("board.teams.presetsHint")}</small></h3>
        {value.presets.length ? <div className="tm-presets">{value.presets.map((preset) => <div className="tm-preset" key={preset.id}>
          <AgentAvatar agent={preset.team.lead.agent} model={preset.team.lead.model} size={30} />
          <span className="tm-preset-text">
            <b>{preset.team.name || preset.id}</b>
            <small>{metaLine(preset.team)}{presetCounts(preset.team) ? ` · ${presetCounts(preset.team)}` : ""} · {PRESET_TEAMS.some(({ id }) => id === preset.id) ? t("board.teams.builtIn") : t("board.teams.savedByYou")}</small>
          </span>
          <span className="tm-preset-spacer" />
          <Button onClick={() => { const initial = fromPreset(preset); setWizard({ projectId, initial: initial.team, fileName: initial.fileName, presetId: preset.id }); }}>Copy to project</Button>
        </div>)}</div> : <p>No presets available.</p>}
      </>}
    </>}
  </div>;
}
