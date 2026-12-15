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
import { StartModal } from "../../team/StartModal";
import type { WizardStep } from "../../team/wizard-model";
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
function TeamDetail({ entry, files, usage, source, onBack, onOpen, onCopy, onStage, onPick, onEdit, onPreset, onStart, onDelete }: {
  entry: TeamFile; files: TeamFile[]; usage: TeamUsage[] | null; source: string | null;
  onBack(): void; onOpen(): void; onCopy(): void; onStage?: (ref: TeamUsage) => void;
  onPick(file: string): void; onEdit(step: WizardStep): void; onPreset(): void; onStart(): void; onDelete(): void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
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
      <select className="select tm-picker" aria-label="Team" value={entry.file} onChange={(event) => onPick(event.target.value)}>{files.some((file) => file.file === entry.file) ? null : <option value={entry.file}>{entry.title} · {stem(entry.file)}</option>}{files.map((file) => <option key={file.file} value={file.file}>{file.title} · {stem(file.file)}</option>)}</select>
      {usage !== null && <span className={`tm-used${usage.length ? "" : " tm-unused"}`}>{usedText(usage)}</span>}
      <span className="tm-bar-spacer" />
      {validity}
      {team ? <><Button onClick={() => onEdit("start")}>Edit team</Button><Button onClick={onPreset}>Save as preset</Button><Button variant="primary" disabled={!!check?.errors} onClick={onStart}>Start a session</Button></> : !entry.unreadable &&
        <button className="btn" type="button" onClick={onOpen} aria-expanded={source !== null}>{source === null ? "View source" : "Hide source"}</button>}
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
      {check?.errors ? <p className="tm-invalid">{t("board.teams.startInvalid")}</p> : null}
      <TeamBlocks team={toDraft(team as unknown as Record<string, unknown>).team} name={entry.title} file={entry.file} onEdit={onEdit} />
      <div className="row"><Button onClick={onCopy}>Copy as new team</Button><Button disabled={usage === null || usage.length > 0} onClick={() => setConfirmDelete(true)}>Delete team</Button></div>
      {usage === null ? <p>{t("board.teams.deleteUsageUnavailable")}</p> : usage.length ? <p>{t("board.teams.deleteUsed")} {usage.map((ref) => onStage ? <button className="tm-link" type="button" key={ref.blockId} onClick={() => onStage(ref)}>{ref.label}</button> : <span key={ref.blockId}>{ref.label}</span>)} {t("board.teams.deleteUsedEnd")}</p> : null}
      {confirmDelete ? <div role="alert"><span>{t("board.teams.deleteConfirm", { file: entry.file })}</span> <Button onClick={() => setConfirmDelete(false)}>Keep it</Button> <Button onClick={onDelete}>Delete</Button></div> : null}
      <p className="tm-preset-origin">{t("board.teams.runsKeepTeam")}</p>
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
  const [wizard, setWizard] = useState<{ projectId: string; initial: TeamDraft; fileName: string; presetId?: string; copy?: { stem: string; team: TeamDraft }; file?: string; digest?: string; step?: WizardStep } | null>(null);
  const [conflict, setConflict] = useState<string | null>(null);
  const pendingSave = useRef<{ team: TeamDraft; fileName: string } | null>(null);
  const [wizardKey, setWizardKey] = useState(0);
  const [wizardDirty, setWizardDirty] = useState(false);
  const [notice, setNotice] = useState("");
  const [startedRun, setStartedRun] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [presetName, setPresetName] = useState<string | null>(null);
  const [deletePreset, setDeletePreset] = useState<string | null>(null);
  const [destination, setDestination] = useState<string | null>(null);
  const [created, setCreated] = useState<{ projectId: string; entry: TeamFile; revision: number } | null>(null);
  const [facts, setFacts] = useState<CapabilityFacts>({ skills: null, mcp: null });
  const selected = route.tab === "teams" ? route.team : undefined;
  const allProjects = "allProjects" in scope;
  const operation = useRef(0);
  const closeWizard = () => { ++operation.current; setWizard(null); setWizardDirty(false); setConflict(null); };
  useLeaveGuard(!!wizard && wizardDirty, "Discard your changes to this team?", closeWizard);
  // A committed save starts a new poll so a read started before the write cannot replace the receipt.
  const key = projectId ? JSON.stringify([projectId, created?.projectId === projectId ? created.revision : 0]) : null;
  const { value, error, retry } = usePolled(key, (signal) => read(projectId!, signal), 10_000);
  useLayoutEffect(() => {
    setOpenError(null);
    setSource(null);
    setWizard(null);
    setDestination(null);
    setStarting(false);
    setStartedRun(null);
    setPresetName(null);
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
  useEffect(() => { if (previousRefresh.current !== refreshKey) { previousRefresh.current = refreshKey; retry(); } }, [refreshKey, retry]);
  const entry = created && created.projectId === projectId && created.entry.file === selected ? created.entry
    : value?.files.find((file) => file.file === selected);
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
  const startEdit = (file: string, step: WizardStep) => {
    if (!projectId) return;
    runAction(async (isCurrent) => {
      const result = await call("boardTeamRead", { projectId, file });
      if (!result.ok) throw new Error(result.error);
      const decoded = decodeTeam({ kind: "text", text: result.text });
      if (decoded.kind !== "team") throw new Error("The team file cannot be edited without losing fields.");
      if (isCurrent()) { setConflict(null); setWizardKey((key) => key + 1); setWizard({ projectId, initial: decoded.team, fileName: stem(file), file, digest: result.digest, step }); }
    });
  };
  const removeTeam = (file: string) => {
    if (!projectId) return;
    runAction(async (isCurrent) => {
      const read = await call("boardTeamRead", { projectId, file });
      if (!read.ok) throw new Error(read.error);
      const result = await call("boardTeamDelete", { projectId, file, baseDigest: read.digest });
      if (!result.ok) throw new Error(result.error === "team-in-use" ? t("board.teams.deleteUsedRefusal") : result.error === "usage-unavailable" ? t("board.teams.deleteUsageUnavailable") : result.error);
      if (isCurrent()) { setNotice(t("board.teams.deleted")); retry(); go({ tab: "teams", projectId }); }
    });
  };
  const save = async (team: TeamDraft, fileName: string, acknowledgedDigest?: string) => {
    if (!wizard || projectId !== wizard.projectId) throw new Error("The project changed. Open the wizard again.");
    const revision = ++operation.current;
    const file = wizard.file ?? `.conductor/teams/${fileName}${TEAM_SUFFIX}`;
    const result = await call("boardTeamSave", { projectId, file, text: encodeTeam({ kind: "team", team }).text, ...(wizard.file ? { baseDigest: acknowledgedDigest ?? wizard.digest } : { create: true }) });
    if (!result.ok) {
      if (result.error === "changed-outside" && result.digest) { pendingSave.current = { team, fileName }; setConflict(result.digest); return; }
      throw new Error(result.error === "exists" ? "A team with this name exists." : result.error === "invalid" && result.errors?.length ? result.errors.join("; ") : result.error);
    }
    if (operation.current === revision) {
      setCreated({ projectId, entry: result.entry, revision });
      setNotice(wizard.file ? t("board.teams.saved", { file }) : "");
      if (!wizard.file) setDestination(result.file);
      setConflict(null);
      setWizard(null);
      setWizardDirty(false);
      retry();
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
      {notice && <p role="status">{notice} {startedRun && <button type="button" className="tm-link" onClick={() => go({ tab: "runs", run: startedRun }, { from: "teams" })}>{t("board.teams.openSession")}</button>}</p>}
      {presetName !== null && entry?.team && value ? <div className="row"><label>{t("board.teams.presetName")} <input className="input" value={presetName} onChange={(event) => setPresetName(event.target.value)} /></label><Button onClick={() => setPresetName(null)}>Cancel</Button><Button onClick={() => runAction(async (isCurrent) => {
        if (!presetName.trim()) throw new Error(t("board.teams.presetNameRequired"));
        if (value.presets.some((preset) => preset.team.name.trim().toLowerCase() === presetName.trim().toLowerCase())) throw new Error("A preset with this name exists.");
        const { preset: _preset, ...team } = entry.team!;
        const result = await call("savePreset", { preset: { team: { ...team, name: presetName.trim() } } });
        if (!result.ok) throw new Error(result.errors.join("; "));
        if (isCurrent()) { setNotice(t("board.teams.presetSaved", { name: presetName.trim() })); setPresetName(null); retry(); }
      })}>Save preset</Button></div> : null}
      {starting && entry?.team && projectId ? <StartModal team={toDraft(entry.team as unknown as Record<string, unknown>).team} check={problemsOf(toDraft(entry.team as unknown as Record<string, unknown>).team)} boardProjectId={projectId} onClose={() => setStarting(false)} onStarted={(_path, terminalId) => { setStarting(false); setStartedRun(null); setNotice(t("board.teams.sessionStarted", { name: entry.title })); runAction(async (isCurrent) => { const rows = await call("boardRuns", { projectId }); if (isCurrent()) setStartedRun(rows.find((row) => row.leadId === terminalId)?.id ?? null); }); }} /> : null}
      {!value && !entry && !error && <div role="status" className="row"><Spinner /> Loading teams…</div>}
      {!wizard && value?.usage === null && <p className="tm-usage-note" role="status">Workstream usage is unavailable. <Button size="sm" onClick={retry}>Retry usage</Button></p>}
      {value && wizard && wizard.projectId === projectId ? <Wizard key={wizardKey} initial={wizard.initial} saved={wizard.file ? wizard.initial : undefined} initialStep={wizard.step} fileName={wizard.fileName} presets={value.presets}
        copy={wizard.copy} presetId={wizard.presetId} taken={value.files.map((file) => stem(file.file))} facts={facts} outside={!!conflict} onReload={() => wizard.file && startEdit(wizard.file, wizard.step ?? "start")} onOverwrite={() => { if (conflict && pendingSave.current) void save(pendingSave.current.team, pendingSave.current.fileName, conflict).catch((error: unknown) => setOpenError(String(error))); }} onDirtyChange={setWizardDirty} onCancel={closeWizard} onSave={save} />
        : selected ? entry ? <TeamDetail key={entry.file} entry={entry} files={value?.files ?? [entry]} usage={!value?.usage ? null : value.usage[entry.file] ?? []}
          source={source} onBack={() => go({ tab: "teams", projectId })} onOpen={() => open(entry)} onCopy={() => startCopy(entry.file)} onPick={(file) => { setCreated(null); go({ tab: "teams", projectId, team: file }); }}
          onEdit={(step) => startEdit(entry.file, step)} onPreset={() => setPresetName(entry.title)} onStart={() => setStarting(true)} onDelete={() => removeTeam(entry.file)}
          onStage={hasWorkstreams ? (ref) => go({ tab: "workstreams", projectId, workstream: ref.workstreamId, block: ref.blockId }, { from: "teams" }) : undefined} />
          : value && <p>Team not found. <button type="button" className="tm-link" onClick={() => go({ tab: "teams", projectId })}>Back to Teams</button></p>
        : value && <>
        <header className="tm-head">
          <span className="tm-head-icon"><Icon name="users" size={18} /></span>
          <span className="tm-head-t"><h2>Teams</h2><small>{t("board.teams.listIntro")}</small></span>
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
          {!PRESET_TEAMS.some(({ id }) => id === preset.id) ? deletePreset === preset.id ? <><Button onClick={() => setDeletePreset(null)}>Keep it</Button><Button onClick={() => runAction(async (isCurrent) => { const result = await call("deletePreset", { id: preset.id }); if (!result.ok) throw new Error("Could not delete the preset."); if (isCurrent()) { setDeletePreset(null); retry(); } })}>Confirm delete</Button></> : <Button onClick={() => setDeletePreset(preset.id)}>Delete</Button> : null}
        </div>)}</div> : <p>No presets available.</p>}
      </>}
    </>}
  </div>;
}
