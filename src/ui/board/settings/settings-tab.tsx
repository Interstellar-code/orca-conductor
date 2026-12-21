import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { settingsMessage, settingsPathEntry, validateSettingsPatches, type SettingsPatch, type SettingsPath } from "../../../shared/board-settings";
import { toJson } from "../../../shared/json";
import type { SettingsDraft } from "../../../shared/settings-review";
import type { BoardTab, CommandsView } from "../../../shared/board-views";
import { t } from "../../i18n";
import { call, orca } from "../../orca";
import { RefreshEpoch } from "../../panel/use-polled";
import { useLeaveGuard } from "../leave-guard";
import type { BoardGo, BoardTabProps } from "../tabs";
import { ReadError, useSettingsRead } from "./read";
import { SETTINGS_GROUPS, SETTINGS_SECTIONS } from "./sections";
import "./settings.css";

const repairable = ["invalid_json", "invalid_settings", "unsupported_version", "read_failed"];
const key = (path: SettingsPath) => JSON.stringify(path);
function get(object: unknown, path: SettingsPath): unknown { return path.reduce<unknown>((value, part) => value && typeof value === "object" ? (value as Record<string, unknown>)[part] : undefined, object); }
function SettingsHeader({ children }: { children?: ReactNode }) {
  return <header className="bs-head"><div><h2>Factory settings</h2><p className="muted">What runs on a schedule, where work comes from, and where it stops for you. Saved in <code>.conductor/factory.json</code> in this project. You confirm every change in the Conductor sidebar.</p></div>{children}</header>;
}
export function SettingsTab({ scope, route, go, refreshKey, hasTab }: BoardTabProps & { hasTab: (id: BoardTab) => boolean }) {
  const projectId = "projectId" in scope ? scope.projectId : null;
  const requested = route.tab === "settings" ? route.section : undefined;
  const section = SETTINGS_SECTIONS.find(({ id }) => id === requested)?.id ?? SETTINGS_SECTIONS[0]!.id;
  return <section className="stack bs-settings">{!projectId ? <><SettingsHeader /><p>Settings belong to one project. Pick a project in the header.</p></> : <RefreshEpoch.Provider value={refreshKey}><ProjectSettings key={projectId} projectId={projectId} route={route} section={section} go={go} hasWorkstreams={hasTab("workstreams")} /></RefreshEpoch.Provider>}</section>;
}
function ProjectSettings({ projectId, route, section, go, hasWorkstreams }: { projectId: string; route: BoardTabProps["route"]; section: string; go: BoardGo; hasWorkstreams: boolean }) {
  const { value, error, retry } = useSettingsRead(projectId, () => call("factorySettings", { projectId }));
  const [lastGood, setLastGood] = useState<Extract<NonNullable<typeof value>, { ok: true }> | null>(null);
  useEffect(() => { if (value?.ok) setLastGood(value); }, [value]);
  const commands = section === "commands";
  const commandCache = useRef<Extract<CommandsView, { ok: true }> | null>(null);
  const display = value?.ok ? value : lastGood;
  const storageKey = `board-settings-draft:${projectId}`;
  const [patches, setPatches] = useState<SettingsPatch[]>(() => { try { const stored = sessionStorage.getItem(storageKey); return stored ? JSON.parse(stored) as SettingsPatch[] : []; } catch { return []; } });
  const [waiting, setWaiting] = useState(false);
  const [message, setMessage] = useState("");
  const [openError, setOpenError] = useState<string | null>(null);
  useEffect(() => { try { if (patches.length) sessionStorage.setItem(storageKey, JSON.stringify(patches)); else sessionStorage.removeItem(storageKey); } catch { /* Storage may be unavailable. */ } }, [patches, storageKey]);
  const discard = useCallback(async () => { if (waiting) { try { await orca().plugin.request("api.cancelSettingsReview", { projectId }); } catch { return false; } } try { sessionStorage.removeItem(storageKey); } catch { /* Storage may be unavailable. */ } setPatches([]); setMessage("Changes discarded."); }, [waiting, projectId, storageKey]);
  useLeaveGuard(patches.length > 0, "Discard your unsaved settings changes?", discard);
  const settings = value?.ok ? value.settings : null;
  const validation = useMemo(() => settings ? validateSettingsPatches(settings, patches) : null, [settings, patches]);
  const draft: SettingsDraft = {
    read(path) { const patch = patches.find(item => key(item.path) === key(path)); return patch ? ("remove" in patch ? undefined : patch.value) : get(settings, path); },
    change(path, next) { setMessage(""); setPatches(current => { const rest = current.filter(item => key(item.path) !== key(path)); const saved = get(settings, path); return Object.is(next, saved) || (saved === null && next === "" && path[0] === "intake" && path[2] === "repository") ? rest : [...rest, { path: [...path], value: next }]; }); },
    remove(path) { setMessage(""); setPatches(current => { const rest = current.filter(item => key(item.path) !== key(path)); return get(settings, path) === undefined ? rest : [...rest, { path: [...path], remove: true }]; }); },
    error(path) {
      const issue = validation && !validation.ok
        ? validation.issues.find(item => item.path.length >= path.length && path.every((part, index) => item.path[index] === part))
        : undefined;
      if (!issue) {
        if (message && (path[0] === "jev" || path[0] === "decisions")
          && patches.some(item => key(item.path) === key(path))) return t("board.settings.decisions.patchFailed");
        return undefined;
      }
      if (path[1] === "github" && path[2] === "repository") return "Use owner/name, for example Interstellar-code/orca-conductor.";
      if (path[1] === "github" && path[2] === "label") return "Use 1 to 50 characters without a comma.";
      const { key: issueKey, params } = settingsMessage(issue);
      return t(issueKey, params);
    },
  };
  const failure = value && !value.ok ? value.error : null;
  const canOpen = value?.ok ? value.source === "file" : failure && repairable.includes(failure.code);
  async function propose() {
    if (!value?.ok || !patches.length || !validation?.ok || waiting) return;
    setWaiting(true); setMessage("");
    try {
      const result = await orca().plugin.request<{ ok: boolean; error?: { message: string } }>("api.settingsReview", toJson({ projectId, revision: value.revision, patches }), { timeoutMs: 120_000 });
      if (result.ok) { setPatches([]); setMessage("Saved."); retry(); }
      else throw new Error(result.error?.message ?? "Settings could not be saved.");
    } catch (reason) {
      if (patches.some(patch => patch.path[0] === "uitest")) setPatches(current => current.filter(patch => patch.path[0] !== "uitest"));
      setMessage(reason instanceof Error ? reason.message : String(reason));
      retry();
    }
    finally { setWaiting(false); }
  }
  return <><SettingsHeader>{canOpen && <button type="button" className="btn sm" onClick={() => { setOpenError(null); void call("settingsOpenFile", { projectId }).then(result => { if (!result.ok) setOpenError(result.error ?? "Could not open factory.json."); }, (reason: unknown) => setOpenError(reason instanceof Error ? reason.message : String(reason))); }}>Open factory.json</button>}</SettingsHeader>
    {openError && <p className="bs-alert" role="alert">{openError}</p>}{failure && <ReadError retry={retry}>{failure.message}{failure.path && <div><code>{failure.path}</code></div>}</ReadError>}{error && <ReadError retry={retry}>Could not load settings: {error}</ReadError>}{!value && !error && <p className="small muted" role="status">Loading settings…</p>}
    {display && <>{display.source === "defaults" && <p className="bs-note">No factory.json yet. These are the defaults.</p>}
      <div className="bs-layout">
        <nav className="bs-nav" aria-label="Settings sections">{SETTINGS_GROUPS.map(group => {
          const items = SETTINGS_SECTIONS.filter(item => item.group === group.id);
          return items.length > 0 && <div className="bs-nav-group" key={group.id}><h3>{group.title}</h3>
            {items.map(item => <button key={item.id} type="button" className="bs-nav-item" aria-current={section === item.id ? "page" : undefined}
              onClick={() => go({ tab: "settings", section: item.id })}>{item.title}
              {patches.some(patch => settingsPathEntry(patch.path)?.section === item.id) && <span className="bs-dot" aria-label="Unsaved changes" />}
            </button>)}
          </div>;
        })}</nav>
        <div className="bs-panel">
          <div className="bs-panel-content">{(commands || value?.ok) && SETTINGS_SECTIONS.map(({ id, Component }) => id === section &&
            <Component key={id} projectId={projectId} settings={display.settings} decisions={display.decisions} go={go}
              hasWorkstreams={hasWorkstreams} draft={draft} disabled={waiting || commands && !!patches.length}
              route={route} commandCache={commandCache} readOnly={!!failure || !!error} refreshSettings={retry} />)}
          </div>
          {(!commands || patches.length > 0) && <div className="bs-bar">
            <span role="status">{waiting ? "Waiting for your confirmation in the Conductor sidebar." : `${patches.length ? `${patches.length} ${patches.length === 1 ? "change" : "changes"} not saved. ` : ""}${message || (!patches.length ? "No changes." : "")}`}</span>
            {waiting ? <>
              <button className="btn sm" type="button" onClick={() => void orca().plugin.request("api.openConductorPanel", {}).catch(() => setMessage("Could not open the Conductor sidebar."))}>Open Conductor sidebar</button>
              <button className="btn sm" type="button" onClick={() => void orca().plugin.request("api.cancelSettingsReview", { projectId }).catch((reason: unknown) => setMessage(String(reason)))}>Cancel</button>
            </> : <>
              <button className="btn sm" type="button" disabled={!patches.length} onClick={() => void discard()}>Discard</button>
              <button className="btn sm primary" type="button" disabled={!patches.length || !validation?.ok} onClick={() => void propose()}>Review changes</button>
            </>}
          </div>}
        </div>
      </div>
    </>}
  </>;
}
