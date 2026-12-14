import { useEffect, useRef, useState } from "react";
import type { BoardProjectView } from "../../../shared/board-views";
import type { CapabilityFacts } from "../../../shared/capabilities";
import { PRESET_TEAMS } from "../../../shared/preset-teams";
import { runtimeLabel, TEAM_SUFFIX, type Preset, type Team } from "../../../shared/team";
import type { TeamFile } from "../../../worker/teams";
import { Button, Spinner } from "../../kit";
import { call } from "../../orca";
import { decodeTeam, encodeTeam, toDraft, type TeamDraft } from "../../team/draft";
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

function Summary({ team }: { team: Team }) {
  return <span className="tm-meta">{team.mode} · {runtimeLabel(team.lead)} · {team.roles.length} {team.roles.length === 1 ? "role" : "roles"} · {team.candidates.length} {team.candidates.length === 1 ? "candidate" : "candidates"}</span>;
}

function TeamDetail({ entry, usage, onBack, onOpen, onCopy, onStage }: {
  entry: TeamFile; usage: TeamUsage[] | null; onBack(): void; onOpen(): void; onCopy(): void; onStage?: (ref: TeamUsage) => void;
}) {
  const team = entry.team;
  const check = team ? problemsOf(toDraft(team as unknown as Record<string, unknown>).team) : null;
  return <div className="tm-page">
    <header className="tm-toolbar"><Button onClick={onBack}>← Teams</Button><strong>{entry.title}</strong>
      {check && <span className={check.errors ? "tm-invalid" : "tm-valid"}>{check.errors ? `${check.errors} ${check.errors === 1 ? "problem" : "problems"}` : `✓ Valid${check.warnings ? ` · ${check.warnings} ${check.warnings === 1 ? "warning" : "warnings"}` : ""}`}</span>}
      <Button onClick={onOpen}>{team ? "Open team editor" : "Open source"}</Button>
      {team && <Button onClick={onCopy}>Copy as new team</Button>}
    </header>
    <p className="muted">Read-only overview · <code>{entry.file}</code></p>
    {usage !== null && <section className="tm-section"><h3>Used by</h3>{usage.length ? <ul>{usage.map((ref) => <li key={`${ref.workstreamId}:${ref.blockId}`}>{onStage ? <button className="tm-link" onClick={() => onStage(ref)}>{ref.label}</button> : ref.label}</li>)}</ul> : <p>Not used by any stage</p>}</section>}
    {!team ? <section className="tm-section"><h3>Invalid team file</h3>{entry.errors.map((error, index) => <p role="alert" key={index}>{error}</p>)}</section> : <>
      {team.preset && <p>Made from the preset {team.preset.name}</p>}
      {check?.issues.map((issue, index) => <p className={issue.level === "error" ? "tm-invalid" : "tm-warning"} key={index}>{issue.message}</p>)}
      <section className="tm-section"><h3>Name</h3><p>{entry.title}</p></section>
      <section className="tm-section"><h3>Goal</h3><p className="tm-pre">{team.goal || "(empty)"}</p></section>
      <section className="tm-section"><h3>Collaboration</h3><p>{team.mode}</p></section>
      <section className="tm-section"><h3>Lead</h3><p>{runtimeLabel(team.lead)}</p></section>
      <section className="tm-section"><h3>Fixed roles · {team.roles.length}</h3>{team.roles.length ? team.roles.map((role, index) => <div className="tm-member" key={index}><strong>{role.name}</strong> · {runtimeLabel(role)}{role.folders.length > 0 && <p>Folders: {role.folders.join(", ")}</p>}{role.instructions && <p className="tm-pre">{role.instructions}</p>}</div>) : <p>None.</p>}</section>
      <section className="tm-section"><h3>Candidates · {team.candidates.length}</h3>{team.candidates.length ? team.candidates.map((candidate, index) => <div className="tm-member" key={index}><strong>{candidate.name}</strong> · {runtimeLabel(candidate)}{candidate.notes && <p className="tm-pre">{candidate.notes}</p>}</div>) : <p>None.</p>}</section>
    </>}
  </div>;
}

export function TeamsTab({ scope, route, go, refreshKey, projects, read, openTeam, hasWorkstreams }: TeamsTabProps) {
  const targetProject = route.tab === "teams" ? route.projectId : undefined;
  const projectId = "projectId" in scope
    ? targetProject && targetProject !== scope.projectId ? null : scope.projectId
    : targetProject ? projects.find((project) => project.projectId === targetProject)?.projectId ?? null : projects[0]?.projectId ?? null;
  const { value, error, retry } = usePolled(projectId, (signal) => read(projectId!, signal), 10_000);
  const previousRefresh = useRef(refreshKey);
  const [openError, setOpenError] = useState<string | null>(null);
  const [wizard, setWizard] = useState<{ projectId: string; initial: TeamDraft; fileName: string; copy?: { stem: string; team: TeamDraft } } | null>(null);
  const [destination, setDestination] = useState<{ projectId: string; file: string } | null>(null);
  const [facts, setFacts] = useState<CapabilityFacts>({ skills: null, mcp: null });
  const selected = route.tab === "teams" ? route.team : undefined;
  const active = useRef({ projectId, selected });
  active.current = { projectId, selected };
  useLeaveGuard(!!wizard, "Discard your changes to this team?", () => setWizard(null));
  useEffect(() => {
    let current = true;
    void loadFacts().then((result) => { if (current) setFacts(result); }, () => { if (current) setFacts({ skills: null, mcp: null }); });
    return () => { current = false; };
  }, []);
  useEffect(() => {
    if (destination && !wizard) {
      setDestination(null);
      if (projectId === destination.projectId) {
        retry();
        go({ tab: "teams", projectId, team: destination.file });
      }
    }
  }, [destination, wizard, projectId, retry, go]);
  useEffect(() => { setWizard(null); }, [projectId, selected]);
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
  useEffect(() => { setOpenError(null); }, [projectId, route]);
  const entry = value?.files.find((file) => file.file === selected);
  const startCopy = async (file: string) => {
    if (!projectId) return;
    const startingTeam = selected;
    setOpenError(null);
    try {
      const result = await call("boardTeamRead", { projectId, file });
      if (active.current.projectId !== projectId || active.current.selected !== startingTeam) return;
      if (!result.ok) throw new Error(result.error);
      const decoded = decodeTeam({ kind: "text", text: result.text });
      if (decoded.kind !== "team") throw new Error("This team cannot be copied without losing fields.");
      const raw: unknown = JSON.parse(result.text);
      if (raw && typeof raw === "object" && "preset" in raw && JSON.stringify(raw.preset) !== JSON.stringify(decoded.team.preset)) {
        throw new Error("This team cannot be copied without losing preset fields.");
      }
      const source = { stem: stem(file), team: decoded.team };
      setWizard({ projectId, copy: source, initial: { ...decoded.team, name: `${decoded.team.name.trim() || source.stem} copy` }, fileName: `${source.stem}-copy` });
    } catch (reason) {
      if (active.current.projectId === projectId && active.current.selected === startingTeam) setOpenError(reason instanceof Error ? reason.message : String(reason));
    }
  };
  const save = async (team: TeamDraft, fileName: string) => {
    if (!wizard || projectId !== wizard.projectId) throw new Error("The project changed. Open the wizard again.");
    const file = `.conductor/teams/${fileName}${TEAM_SUFFIX}`;
    const result = await call("boardTeamSave", { projectId, file, text: encodeTeam({ kind: "team", team }).text, create: true });
    if (!result.ok) throw new Error(result.error === "exists" ? "A team with this name exists." : result.error === "invalid" && result.errors?.length ? result.errors.join("; ") : result.error);
    if (active.current.projectId === projectId) {
      setDestination({ projectId, file: result.file });
      setWizard(null);
    }
  };
  const open = (file: string) => {
    if (!projectId) return;
    setOpenError(null);
    void openTeam(projectId, file).then((result) => {
      if (!result.ok) setOpenError(result.error || "Could not open the team file.");
    }, (reason: unknown) => setOpenError(reason instanceof Error ? reason.message : String(reason)));
  };
  return <div className="tm-root">
    {"allProjects" in scope && projects.length > 0 && <label className="row tm-project">Project <select className="select" value={projectId ?? ""} onChange={(event) => go({ tab: "teams", projectId: event.target.value })}>
      {!projectId && <option value="" disabled>Select a project</option>}
      {projects.map(({ projectId, name }) => <option key={projectId} value={projectId}>{name}</option>)}
    </select></label>}
    {!projectId ? <p>Select a project to see its teams.</p> : <>
      {error && <div role="alert" className="fb-error">Could not load teams: {error} <Button size="sm" onClick={retry}>Retry</Button></div>}
      {openError && <p role="alert" className="fb-error">{openError}</p>}
      {!value && !error && <div role="status" className="row"><Spinner /> Loading teams…</div>}
      {value && (wizard && wizard.projectId === projectId ? <Wizard initial={wizard.initial} fileName={wizard.fileName} presets={value.presets} copy={wizard.copy} taken={value.files.map((file) => stem(file.file))} facts={facts} onCancel={() => setWizard(null)} onSave={save} /> : selected ? entry ? <TeamDetail entry={entry} usage={value.usage === null ? null : value.usage[entry.file] ?? []} onBack={() => go({ tab: "teams", projectId })} onOpen={() => open(entry.file)} onCopy={() => void startCopy(entry.file)} onStage={hasWorkstreams ? (ref) => go({ tab: "workstreams", projectId, workstream: ref.workstreamId, block: ref.blockId }, { from: "teams" }) : undefined} /> : <p>Team not found. <button className="tm-link" onClick={() => go({ tab: "teams", projectId })}>Back to Teams</button></p> : <>
        <header className="tm-head"><h2>Teams</h2><p className="muted">The Conductor teams in <code>.conductor/teams/</code>. Workstream stages pick from these.</p><Button onClick={() => setWizard({ projectId, initial: blankDraft(), fileName: "" })}>+ New team</Button></header>
        {value.files.length ? <div className="tm-grid">{value.files.map((file) => {
          const usage = value.usage === null ? null : value.usage[file.file] ?? [];
          return <button className="tm-card" key={file.file} onClick={() => go({ tab: "teams", projectId, team: file.file })}>
            <span className="tm-card-top"><strong>{stem(file.file)}</strong>{usage !== null && <span className="tm-used">{usedText(usage)}</span>}</span>
            <span>{file.title}</span>{file.team ? <Summary team={file.team} /> : <span className="tm-invalid">Invalid · {file.errors[0]}</span>}
            {usage !== null && <span className="tm-meta">{usedLine(usage)}</span>}
          </button>;
        })}</div> : <p>No teams in <code>.conductor/teams/</code> yet.</p>}
        <h3>Presets</h3><p className="muted">Available across projects.</p>
        {value.presets.length ? <div className="tm-presets">{value.presets.map((preset) => <div className="tm-preset" key={preset.id}><strong>{preset.team.name || preset.id}</strong><span className="tm-meta">{PRESET_TEAMS.some(({ id }) => id === preset.id) ? "Built in" : "Saved by you"}</span><Summary team={preset.team} /><Button onClick={() => { const initial = fromPreset(preset); setWizard({ projectId, initial: initial.team, fileName: initial.fileName }); }}>Copy to project</Button></div>)}</div> : <p>No presets available.</p>}
      </>)}
    </>}
  </div>;
}
