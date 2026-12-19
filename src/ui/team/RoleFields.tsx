import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { UiTestView } from "../../shared/board-views";
import { BUILTIN_TESTERS, COMPUTER_USE_NOTE, suggestUi } from "../../shared/uitest";
import { Switch } from "../kit";
import { usePolled } from "../panel/use-polled";
import type { BoardRoute, CommandsView } from "../../shared/board-views";
import { resultChipText } from "../../shared/command-result";
import { isRegistered } from "../board/settings/sections";
import { t } from "../i18n";
import { call, onChanged } from "../orca";
import { agentChangeNote, capabilityPlan, type CapabilityFacts } from "../../shared/capabilities";
import type { Start } from "../../shared/team";
import { FieldIssues, Slot } from "./controls";
import type { RoleDraft } from "./draft";

export const uiText = (key: string, values?: Record<string, string>) => t(`board.teams.ui.${key}`, values);
export const UiContext = createContext<UiTestView | null | undefined>(undefined);

export function useUiTesting(projectId?: string | null) {
  const { value, error, retry } = usePolled(projectId === undefined ? "editor" : projectId, () => call("uitest", { projectId: projectId ?? undefined }), 15_000);
  useEffect(() => {
    window.addEventListener("focus", retry);
    return () => window.removeEventListener("focus", retry);
  }, [retry]);
  return error ? null : value ?? undefined;
}

export function UiChips({ role }: { role: RoleDraft }) {
  const view = useContext(UiContext);
  const picks = role.ui?.testers ?? [];
  return <>
    <div className="te-chips">{picks.length ? picks.map(id => {
      const row = view?.testers.find(t => t.id === id);
      const name = row?.name ?? BUILTIN_TESTERS.find(t => t.id === id)?.name ?? id;
      return <span key={id} className="te-chip" style={{ maxWidth: "100%" }} title={name}><span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{name}</span></span>;
    }) : <span style={{ color: "var(--bad)" }}>{uiText("empty")}</span>}</div>
    {picks.includes("orca-computer") && <p className="tz-hint">{COMPUTER_USE_NOTE}</p>}
  </>;
}

export function UiTestingField({ role, onChange }: { role: RoleDraft; onChange(role: RoleDraft): void }) {
  const view = useContext(UiContext);
  const enabled = !!role.ui?.on;
  return <div className="tz-field">
    <div className="row" style={{ fontSize: 12 }}>
      <span className="tz-label">{uiText("title")}</span>
      <Switch label={uiText("title")} checked={enabled} onChange={on => onChange({ ...role, ui: { on, testers: role.ui?.testers ?? [] } })} />
      {uiText(enabled ? "on" : "off")}
    </div>
    {enabled ? <>
      <UiChips role={role} />
      {view === null && <p role="alert" className="tz-hint tz-hint-warn">{uiText("failed")}</p>}
      <p className="tz-hint">{uiText("next")}</p>
    </> : suggestUi(role) && <p className="tz-hint">{uiText("suggestion", { role: role.name })}</p>}
  </div>;
}

type Kind = "skills" | "mcp";
type Setting = NonNullable<RoleDraft[Kind]>;

export function CapabilityField({ kind, role, facts, field, warnings, onChange }: { kind: Kind; role: RoleDraft; facts: CapabilityFacts; field: string; warnings?: string; onChange(setting: Setting | undefined): void }) {
  const [saved, setSaved] = useState<Setting>({ mode: "add", names: [] });
  const [name, setName] = useState("");
  const setting = role[kind];
  const plan = capabilityPlan(role, facts)[kind];
  const title = kind === "skills" ? "Skills" : "MCP servers";
  const singular = kind === "skills" ? "skill" : "MCP server";
  const limit = kind === "skills" ? 3 : 4;
  const options = facts[kind];
  const add = (value: string) => {
    const trimmed = value.trim();
    if (!setting || !trimmed || setting.names.length >= limit || setting.names.some((entry) => entry.toLowerCase() === trimmed.toLowerCase())) return;
    onChange({ ...setting, names: [...setting.names, trimmed] });
    setName("");
  };
  return <Slot field={field} label={title}>
    <div className="te-capability">
      <button type="button" role="switch" aria-label={`Assign ${kind === "skills" ? "skills" : "MCP servers"}`} aria-checked={!!setting} onClick={() => {
        if (setting) { setSaved(setting); onChange(undefined); } else onChange(saved);
      }}>{setting ? "Assigned" : "Own setup"}</button>
      {!setting ? <><p>Off: {role.agent} loads its own {kind === "skills" ? "skills" : "MCP servers"}. This switch adds nothing and holds nothing back.{options ? ` ${options.length} found by Orca.` : ""}</p>{options === null ? <p>Orca could not list {title.toLowerCase()}; names are not checked.</p> : null}</> : <>
        <div role="radiogroup" aria-label={`${title} mode`}>
          {(["add", "only"] as const).map((mode) => <button key={mode} type="button" role="radio" aria-checked={setting.mode === mode} onClick={() => onChange({ ...setting, mode })}>{mode === "add" ? "Add to its own" : "Only these"}</button>)}
        </div>
        <div className="te-chips">
          {plan.names.map((entry) => <span key={entry.name} className={`te-chip${entry.usable ? "" : " empty"}`} title={entry.reason}>{kind === "mcp" ? "⧉ " : ""}{entry.name} <button type="button" aria-label={`Remove ${singular} ${entry.name}`} onClick={() => onChange({ ...setting, names: setting.names.filter((item) => item !== entry.name) })}>×</button></span>)}
        </div>
        {setting.names.length < limit && (options === null ? <div><label>{kind === "skills" ? "Skill name" : "MCP server name"}<input value={name} onChange={(event) => setName(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); add(name); } }} /></label><button type="button" onClick={() => add(name)}>Add {kind === "skills" ? "skill" : "server"}</button></div> : <label>+ {kind === "skills" ? "skill" : "server"}<select value="" onChange={(event) => add(event.target.value)}><option value="">Choose {singular}</option>{options.filter((entry) => !setting.names.some((item) => item.toLowerCase() === entry.name.toLowerCase())).map((entry) => <option key={entry.name} value={entry.name} disabled={!entry.agents.includes(role.agent)} title={!entry.agents.includes(role.agent) ? `Not available for ${role.agent}` : undefined}>{entry.name}</option>)}</select></label>)}
        {options === null ? <p>Orca could not list {title.toLowerCase()}; names are not checked.</p> : null}
        <p>{plan.mode === "add" ? "The member keeps everything it has and is told to use these." : plan.level === "enforced" ? "Only these are held at launch." : `Told to use only these, but ${role.agent} has no launch setting to hold the others back: not enforced.`} {kind === "mcp" ? "The team file keeps server names only; commands, URLs and sign-ins stay in Orca." : ""}</p>
      </>}
      {warnings ? <p className="tz-hint tz-hint-warn">{warnings}</p> : null}
      <FieldIssues field={`${field}.names`} />
    </div>
  </Slot>;
}

export function RoleCapabilities({ role, facts, field, warnings, onChange }: { role: RoleDraft; facts: CapabilityFacts; field: string; warnings: Partial<Record<Kind, string>>; onChange(role: RoleDraft, group: string): void }) {
  return <>{(["skills", "mcp"] as const).map((kind) => <CapabilityField key={kind} kind={kind} role={role} facts={facts} field={`${field}.${kind}`} warnings={warnings[kind]} onChange={(value) => onChange({ ...role, [kind]: value }, `${field}.${kind}`)} />)}</>;
}

export { agentChangeNote };

export type CommandRoute = Extract<BoardRoute, { tab: "settings" }>;
export type OpenCommands = (route: CommandRoute, projectId: string) => void | Promise<void>;

export function RoleCommands({ id, projectId, open, focus }: { id?: string; projectId?: string; open: OpenCommands; focus?: "new" | "manage" }) {
  const [view, setView] = useState<Extract<CommandsView, { ok: true }>>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const restore = useRef(focus);
  const registered = isRegistered("commands");
  useEffect(() => {
    if (!registered) return;
    const refresh = () => {
      const current = ++generation.current;
      void call("commands", { projectId }).then(result => {
        if (generation.current !== current) return;
        setView(result.ok ? result : undefined);
        setError(result.ok ? "" : result.error.message);
      }, reason => {
        if (generation.current !== current) return;
        setView(undefined);
        setError(String(reason));
      });
    };
    refresh();
    const off = onChanged(refresh);
    window.addEventListener("focus", refresh);
    return () => { ++generation.current; off(); window.removeEventListener("focus", refresh); };
  }, [registered, projectId]);
  if (!registered) return null;
  if (!view || projectId && projectId !== view.projectId) return <p className="tz-hint" role="status">{error || t("board.settings.commands.loading")}</p>;
  const command = view.commands.find(row => row.id === id);
  const navigate = async (route: CommandRoute) => {
    if (busy) return;
    setError("");
    setBusy(true);
    try {
      if (!projectId) {
        const current = generation.current;
        const fresh = await call("commands", {});
        if (generation.current !== current) return;
        if (!fresh.ok || fresh.projectId !== view.projectId || fresh.root !== view.root) {
          setView(fresh.ok ? fresh : undefined);
          setError(fresh.ok ? t("board.settings.commands.projectChanged") : fresh.error.message);
          return;
        }
      }
      await open(route, view.projectId);
    } catch (reason) { setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { setBusy(false); }
  };
  // Standalone team files put their read-only fields in a disabled fieldset. Navigation remains available.
  const link = (create: boolean) => <a className="btn sm ghost" href="#commands" aria-disabled={busy}
    ref={node => {
      if (node && restore.current === (create ? "new" : "manage")) {
        restore.current = undefined;
        node.focus();
      }
    }}
    onClick={event => {
      event.preventDefault();
      void navigate({ tab: "settings", section: "commands", ...(create ? { new: true } : { command: command?.id }) });
    }}>{t(create ? "board.settings.commands.pickerNew" : "board.settings.commands.manage")}</a>;
  return <div className="tz-field">
    {command?.last && <span className="tz-hint">{t("board.settings.commands.last")}: {resultChipText(command.last)}</span>}
    {!projectId && <span className="tz-hint" title={view.root} style={{ overflowWrap: "anywhere" }}>{t("board.settings.commands.project", { root: view.root })}</span>}
    <div className="row wrap">{link(true)}{link(false)}</div>
    {error && <span className="tz-hint tz-hint-warn" role="alert">{error}</span>}
  </div>;
}

export function StartsWhenField({ role, roles, field, onChange, openCommands }: { role: RoleDraft; roles: RoleDraft[]; field: string; onChange(start: Start | undefined): void; openCommands: OpenCommands }) {
  const start = role.start ?? { kind: "lead" as const };
  const others = roles.filter((entry) => entry !== role);
  return <Slot field={field} label="Starts when">
    <select aria-label="Starts when" value={start.kind} onChange={(event) => {
      const kind = event.target.value;
      onChange(kind === "after" ? { kind: "after", roles: [], result: "done" } : kind === "condition" ? { kind: "condition", text: "", check: "command", command: undefined } : undefined);
    }}><option value="lead">The lead needs it</option><option value="after" disabled={!others.length}>After another role</option><option value="condition">A condition holds</option></select>
    {!others.length ? <p>Add another role to wait for it.</p> : null}
    {start.kind === "after" ? <>
      <div>{start.roles.map((name) => <span key={name}>{name}{!others.some((other) => other.name.toLowerCase() === name.toLowerCase()) ? ": not a role" : ""} <button type="button" aria-label={`Remove dependency ${name}`} onClick={() => onChange({ ...start, roles: start.roles.filter((entry) => entry !== name) })}>×</button> </span>)}</div>
      <select aria-label="Wait for role" value="" onChange={(event) => { if (event.target.value) onChange({ ...start, roles: [...start.roles, event.target.value] }); }}><option value="">Choose a role</option>{others.filter((other) => !start.roles.includes(other.name)).map((other) => <option key={other.name} value={other.name}>{other.name}</option>)}</select>
      <label>Result <select value={start.result} onChange={(event) => onChange({ ...start, result: event.target.value === "passed" ? "passed" : "done" })}><option value="done">Done</option><option value="passed">Passed</option></select></label>
      <p>Waits until {start.roles.join(" and ") || "the selected roles"} report {start.result} on the board. Plain board state: no model call.</p>
    </> : start.kind === "condition" ? <>
      <label>Condition <textarea value={start.text} onChange={(event) => onChange({ ...start, text: event.target.value })} /></label>
      <label>Checked by <select value={start.check} onChange={() => onChange({ ...start, check: "command", command: undefined })}><option value="command">Command</option>{start.check === "jev" ? <option value="jev" disabled>Unavailable check</option> : null}</select></label>
      {start.check === "command" ? <label>Command <input value={start.command ?? ""} onChange={(event) => onChange({ ...start, command: event.target.value || undefined })} /></label> : null}
      {start.check === "command" && <RoleCommands id={start.command} open={openCommands} />}
    </> : null}
  </Slot>;
}
