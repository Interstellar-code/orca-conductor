import { useState, type ReactNode } from "react";
import type { BoardTab } from "../../../shared/board-views";
import { call } from "../../orca";
import { RefreshEpoch } from "../../panel/use-polled";
import type { BoardGo, BoardTabProps } from "../tabs";
import { ReadError, useSettingsRead } from "./read";
import { SETTINGS_GROUPS, SETTINGS_SECTIONS } from "./sections";
import "./settings.css";

const repairable = ["invalid_json", "invalid_settings", "unsupported_version", "read_failed"];

function SettingsHeader({ children }: { children?: ReactNode }) {
  return <header className="bs-head"><div><h2>Factory settings</h2><p className="muted">What runs on a schedule, where work comes from, and where it stops for you. Saved in <code>.conductor/factory.json</code> in this project.</p></div><p className="bs-readonly">Read-only</p>{children}</header>;
}

export function SettingsTab({ scope, route, go, refreshKey, hasTab }: BoardTabProps & { hasTab: (id: BoardTab) => boolean }) {
  const projectId = "projectId" in scope ? scope.projectId : null;
  const requested = route.tab === "settings" ? route.section : undefined;
  const section = SETTINGS_SECTIONS.find(({ id }) => id === requested)?.id ?? SETTINGS_SECTIONS[0]!.id;
  return <section className="stack bs-settings">
    {!projectId ? <><SettingsHeader /><p>Settings belong to one project. Pick a project in the header.</p></> : <RefreshEpoch.Provider value={refreshKey}>
      <ProjectSettings key={projectId} projectId={projectId} section={section} go={go} hasWorkstreams={hasTab("workstreams")} />
    </RefreshEpoch.Provider>}
  </section>;
}

function ProjectSettings({ projectId, section, go, hasWorkstreams }: { projectId: string; section: string; go: BoardGo; hasWorkstreams: boolean }) {
  const { value, error, retry } = useSettingsRead(projectId, () => call("factorySettings", { projectId }));
  const [openError, setOpenError] = useState<string | null>(null);
  const failure = value && !value.ok ? value.error : null;
  const canOpen = value?.ok ? value.source === "file" : failure && repairable.includes(failure.code);
  return <>
    <SettingsHeader>{canOpen && <button type="button" className="btn sm" onClick={() => {
      setOpenError(null);
      void call("settingsOpenFile", { projectId }).then((result) => {
        if (!result.ok) setOpenError(result.error ?? "Could not open factory.json.");
      }, (reason: unknown) => setOpenError(reason instanceof Error ? reason.message : String(reason)));
    }}>Open factory.json</button>}</SettingsHeader>
    {openError && <p className="bs-alert" role="alert">{openError}</p>}
    {failure && <ReadError retry={retry}>{failure.message}{failure.path && <div><code>{failure.path}</code></div>}</ReadError>}
    {error && <ReadError retry={retry}>Could not load settings: {error}</ReadError>}
    {!value && !error && <p className="small muted" role="status">Loading settings…</p>}
    {value?.ok && <>
      {value.source === "defaults" && <p className="bs-note">No factory.json yet. These are the defaults.</p>}
      <div className="bs-layout">
        <nav className="bs-nav" aria-label="Settings sections">
          {SETTINGS_GROUPS.map((group) => {
            const items = SETTINGS_SECTIONS.filter((item) => item.group === group.id);
            return items.length > 0 && <div className="bs-nav-group" key={group.id}><h3>{group.title}</h3>{items.map((item) => <button key={item.id} type="button" className="bs-nav-item" aria-current={section === item.id ? "page" : undefined} onClick={() => go({ tab: "settings", section: item.id })}>{item.title}</button>)}</div>;
          })}
        </nav>
        <div className="bs-panel">
          {SETTINGS_SECTIONS.map(({ id, Component }) => id === section && <Component key={id} projectId={projectId} settings={value.settings} decisions={value.decisions} go={go} hasWorkstreams={hasWorkstreams} />)}
        </div>
      </div>
    </>}
  </>;
}
