import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import type { TeamMode } from "../../shared/modes";
import { teamTitle, type Preset } from "../../shared/team";
import type { AppState, StartInput } from "../../shared/views";
import { t } from "../i18n";
import { AutoText, Banner, Button, Empty, Field, Icon, Segmented, Spinner } from "../kit";
import { call } from "../orca";
import { useTeamFiles } from "./team-files";

export interface LaunchIdentity { terminalId: string; workspaceId: string | null; path: string }
type StartMode = Exclude<TeamMode, "none"> | "team-default";
type Destination = "here" | "new";

export function StartCard({ focused, presets, onLaunched, hintId, consumeHint }: {
  focused: AppState["focused"]; presets: Preset[];
  onLaunched(launch: LaunchIdentity): void;
  hintId: number | null; consumeHint(id: number): void;
}) {
  const heading = useId();
  const requestField = useRef<HTMLDivElement>(null);
  const handled = useRef<number | null>(null);
  const path = focused?.path ?? null;
  const { files, error: inventoryError, reload } = useTeamFiles(path);
  const [picked, setPicked] = useState("");
  const [where, setWhere] = useState<Destination>("here");
  const [name, setName] = useState("");
  const [mode, setMode] = useState<StartMode>("team-default");
  const [request, setRequest] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adopting, setAdopting] = useState(false);

  useEffect(() => {
    if (hintId === null || hintId === handled.current || !requestField.current) return;
    handled.current = hintId;
    requestField.current.querySelector("textarea")?.focus();
    consumeHint(hintId);
  }, [hintId, consumeHint, path]);

  const fileChoices = (files ?? []).flatMap((file) => file.team && path ? [{
    key: `file:${file.file}`, label: `${file.title} · ${file.file}`, mode: file.team.mode,
    source: { kind: "file" as const, file: file.file, root: path },
  }] : []);
  const presetChoices = files === null ? [] : presets.map((preset) => ({
    key: `preset:${preset.id}`, label: teamTitle(preset.team), mode: preset.team.mode,
    source: { kind: "preset" as const, presetId: preset.id },
  }));
  const choice = fileChoices.find((entry) => entry.key === picked) ?? presetChoices.find((entry) => entry.key === picked) ?? fileChoices[0] ?? presetChoices[0];
  const canNew = focused?.projectKind === "git" && !!focused.projectPath;
  const newWorktree = where === "new" && canNew;
  const suggestedName = (request.trim().split("\n")[0] ?? "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 36).toLowerCase() || "team-task";
  const loose = focused?.agents.filter((agent) => agent.role === null) ?? [];
  const act = async (agentId?: string) => {
    if (!choice || !focused || !path || busy !== null) return;
    const modeInput = mode === "team-default" ? {} : { mode };
    setBusy(agentId ?? "start");
    setError(null);
    try {
      let launch: LaunchIdentity;
      if (agentId) {
        await call("adopt", { terminalId: agentId, workspaceId: focused.workspaceId, path, team: choice.source, ...modeInput });
        launch = { terminalId: agentId, workspaceId: focused.workspaceId, path };
      } else {
        const input: StartInput = {
          team: choice.source, request, ...modeInput,
          ...(newWorktree ? { projectPath: focused.projectPath!, newWorkspace: { name: name.trim() || suggestedName } } : { workspacePath: path }),
        };
        launch = await call("start", input, 200_000);
        setRequest("");
      }
      onLaunched(launch);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(null); }
  };

  return (
    <section className="card stack sidebar-start" aria-labelledby={heading}>
      <div className="row between">
        <div className="row"><span className="tile" style={{ "--tone": "var(--primary)" } as CSSProperties}><Icon name="play" /></span><h2 className="h3" id={heading}>{t("runs.start.title")}</h2></div>
        <span className="tiny muted">{t("runs.start.adHoc")}</span>
      </div>
      {!focused || !path ? <Empty icon="folder">{t("runs.start.noWorkspace")}</Empty> : <>
        {inventoryError !== null ? <Banner tone="error" action={<Button size="sm" onClick={reload}>{t("app.retry")}</Button>}>{inventoryError}</Banner> : <Field label={t("app.start.team")}>
          {files === null ? <Spinner /> : choice ? <select className="select" value={choice.key} onChange={(event) => setPicked(event.target.value)}>
            {fileChoices.length ? <optgroup label={t("runs.start.projectTeams")}>{fileChoices.map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}</optgroup> : null}
            {presetChoices.length ? <optgroup label={t("app.teams.presets")}>{presetChoices.map((entry) => <option key={entry.key} value={entry.key}>{entry.label}</option>)}</optgroup> : null}
          </select> : <span className="small muted">{t("app.start.noTeams")}</span>}
        </Field>}
        <div ref={requestField}><Field label={t("runs.start.request")}><AutoText value={request} onChange={setRequest} rows={2} /></Field></div>
        <div className="sidebar-start-options">
          <div className="stack" role="group" aria-label={t("app.start.mode")}>
            <span className="label">{t("app.start.mode")}</span>
            <Segmented<StartMode> stretch value={mode} onChange={setMode} options={[
              { value: "team-default", label: t("runs.start.teamDefault"), title: t("mode.fromFile") },
              { value: "auto", label: t("mode.auto") }, { value: "team", label: t("mode.team") }, { value: "delegation", label: t("runs.start.delegation") },
            ]} />
          </div>
          <div className="stack" role="group" aria-label={t("app.start.where")}>
            <span className="label">{t("app.start.where")}</span>
            <Segmented<Destination> stretch value={newWorktree ? "new" : "here"} onChange={setWhere} options={[
              { value: "here", label: t("runs.start.here") }, ...(canNew ? [{ value: "new" as const, label: t("app.start.newWorktree") }] : []),
            ]} />
          </div>
        </div>
        <span className="tiny muted">{t(`mode.${mode === "team-default" ? choice?.mode ?? "auto" : mode}Hint`)}</span>
        {newWorktree ? <Field label={t("app.start.worktreeName")}><input className="input" value={name} placeholder={suggestedName} onChange={(event) => setName(event.target.value)} /></Field> : null}
        {error ? <Banner tone="error">{error}</Banner> : null}
        <div className="row wrap">
          <Button variant="primary" icon="play" disabled={files === null || !choice || busy !== null} onClick={() => void act()}>{busy === "start" ? t("app.start.starting") : t("runs.start.launch")}</Button>
          <button type="button" className="btn" aria-expanded={adopting} onClick={() => setAdopting(!adopting)}>{t("runs.start.adopt")}</button>
        </div>
        {adopting ? <div className="stack" aria-label={t("runs.start.adopt")}>
          <div className="tiny muted">{t("app.start.adoptHint")}</div>
          {loose.length ? loose.map((agent) => <div key={agent.terminalId} className="card row">
            <span className="grow stack"><span className="small strong ellipsis">{agent.title ?? agent.agent ?? agent.terminalId}</span><span className="tiny muted">{agent.agent} · {t(`app.state.${agent.state === "working" ? "working" : agent.state === "blocked" ? "blocked" : "done"}`)}</span></span>
            <Button size="sm" disabled={files === null || !choice || busy !== null} onClick={() => void act(agent.terminalId)}>{t("app.start.adopt")}</Button>
          </div>) : <span className="small muted">{t("runs.start.noAgents")}</span>}
          <span className="tiny muted">{t("app.start.nativeTitle")}</span>
          <pre className="card inset mono small">{t("app.start.nativeExample")}</pre>
        </div> : null}
      </>}
    </section>
  );
}
