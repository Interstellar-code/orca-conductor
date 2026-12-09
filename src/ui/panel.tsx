// The Conductor panel in Orca's right sidebar: the focused workspace's team session (mode, brief to confirm, members,
// the run's data flow and its components), starting a session, and the project's teams and presets.
import { createRoot } from "react-dom/client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { AppState } from "../shared/views";
import { t } from "./i18n";
import { Button, Icon, Segmented, Spinner } from "./kit";
import { call, onChanged, orca } from "./orca";
import { ArchiveTab } from "./panel/archive";
import { SessionTab } from "./panel/session";
import { StartTab } from "./panel/start";
import { PresetEditor } from "./panel/preset-editor";
import { TeamsTab } from "./panel/teams";
import { reloadTeamFiles } from "./panel/team-files";
import type { Preset } from "../shared/team";

type Tab = "session" | "start" | "teams" | "archive";

/** The app state from the worker, refreshed on its change posts, on focus moves and every few seconds. */
function useAppState(): { state: AppState | null; error: string | null; refresh(): void } {
  const [state, setState] = useState<AppState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const again = useRef(false);
  const refresh = useCallback(() => {
    if (busy.current) {
      again.current = true;
      return;
    }
    busy.current = true;
    call("state", {} as never, 30_000)
      .then((next) => {
        setState(next);
        setError(null);
      })
      .catch((reason: unknown) => setError(reason instanceof Error ? reason.message : String(reason)))
      .finally(() => {
        busy.current = false;
        if (again.current) {
          again.current = false;
          refresh();
        }
      });
  }, []);
  useEffect(() => {
    refresh();
    const off = onChanged(() => refresh());
    const timer = setInterval(refresh, 5000);
    const focus = (() => {
      try {
        return orca().on("workspace.changed", () => refresh());
      } catch {
        return null;
      }
    })();
    return () => {
      off();
      clearInterval(timer);
      focus?.dispose();
    };
  }, [refresh]);
  return { state, error, refresh };
}

function App() {
  const { state, error, refresh } = useAppState();
  const [tab, setTab] = useState<Tab>("session");
  const [selected, setSelected] = useState<string | null>(null);
  const [allProjects, setAllProjects] = useState<boolean | null>(null);
  const [scopeError, setScopeError] = useState<string | null>(null);
  const [scopeSaving, setScopeSaving] = useState(false);
  const loadScope = useCallback(() => {
    setScopeError(null);
    void call("panelScope").then(setAllProjects, (error: unknown) => setScopeError(String(error)));
  }, []);
  useEffect(() => { loadScope(); }, [loadScope]);
  const projectId = state?.focused?.projectId ?? null;
  const projectLeads = useMemo(() => projectId === null ? [] : state?.leads.filter((lead) => lead.projectId === projectId) ?? [], [state, projectId]);
  const focusKey = `${state?.focused?.workspaceId ?? ""}:${projectId ?? ""}`;
  const [selectionScope, setSelectionScope] = useState({ focusKey, allProjects });
  if (selectionScope.focusKey !== focusKey || selectionScope.allProjects !== allProjects) {
    setSelectionScope({ focusKey, allProjects });
    if ((selectionScope.focusKey !== focusKey || allProjects === false) && selected !== null && !projectLeads.some((lead) => lead.terminalId === selected)) setSelected(null);
  }
  const [editingPreset, setEditingPreset] = useState<Preset | null>(null);
  // A project without a session opens on Start.
  const opened = useRef(false);
  useEffect(() => {
    if (!state || opened.current) return;
    opened.current = true;
    if (!projectLeads.length) setTab("start");
  }, [state, projectLeads]);

  if (!state || allProjects === null) {
    const loadingError = error ?? scopeError;
    return (
      <div className="pad row">
        {loadingError ? (
          <div className="stack">
            <span className="bad">{t("app.error", { error: loadingError })}</span>
            <Button icon="refresh" onClick={() => { refresh(); loadScope(); }}>{t("app.retry")}</Button>
          </div>
        ) : (
          <>
            <Spinner />
            <span className="muted">{t("app.loading")}</span>
          </>
        )}
      </div>
    );
  }

  // A preset fills the panel while it is edited; leaving returns to the Teams tab with the saved list.
  if (editingPreset) {
    return <PresetEditor preset={editingPreset} onClose={() => { setEditingPreset(null); refresh(); }} />;
  }
  const sessionLeads = allProjects ? state.leads : projectLeads;

  return (
    <div className="stack" style={{ "--gap": "0px", minHeight: "100vh" } as React.CSSProperties}>
      <div className="stick pad stack" style={{ "--gap": "10px", paddingBottom: 8, borderBottom: "1px solid var(--border)" } as React.CSSProperties}>
        <div className="row between">
          <div className="row">
            <span className="tile" style={{ "--tone": "var(--primary)" } as React.CSSProperties}><Icon name="users" /></span>
            <div className="stack" style={{ "--gap": "0px" } as React.CSSProperties}>
              <span className="h2">{t("app.title")}</span>
              {state.focused ? <span className="tiny muted ellipsis">{state.focused.projectName ? `${state.focused.projectName} · ` : ""}{state.focused.name}{state.focused.branch ? ` · ${state.focused.branch}` : ""}</span> : null}
            </div>
          </div>
          <Button icon="refresh" variant="ghost" size="sm" title={t("app.retry")} onClick={() => { refresh(); reloadTeamFiles(); }} />
        </div>
        <Segmented<Tab>
          stretch
          value={tab}
          onChange={setTab}
          options={[
            { value: "session", label: <span className="row" style={{ "--gap": "5px", justifyContent: "center" } as React.CSSProperties}>{t("app.tabs.session")}{sessionLeads.some((lead) => lead.pendingBrief && !lead.pendingBrief.confirmed && !lead.ended) ? <span className="dot live" style={{ "--tone": "var(--c-brief)" } as React.CSSProperties} /> : null}</span> },
            { value: "start", label: t("app.tabs.start") },
            { value: "teams", label: t("app.tabs.teams") },
            { value: "archive", label: t("app.tabs.archive") },
          ]}
        />
        {tab === "session" || tab === "archive" ? (
          <label className="row tiny muted" style={{ "--gap": "6px", cursor: "pointer" } as React.CSSProperties}>
            <input type="checkbox" checked={allProjects} disabled={scopeSaving} onChange={(event) => {
              const checked = event.target.checked;
              setScopeSaving(true);
              setScopeError(null);
              void call("panelScope", { allProjects: checked })
                .then(setAllProjects, (error: unknown) => setScopeError(String(error)))
                .finally(() => setScopeSaving(false));
            }} />
            {t("app.allProjects")}
          </label>
        ) : null}
        {scopeError ? <div role="alert" className="bad">{t("app.error", { error: scopeError })}</div> : null}
        {state.pluginReady.problems.length ? (
          <div className="callout small" style={{ "--tone": "var(--bad)" } as React.CSSProperties}>
            <div className="strong">{t("app.problems")}</div>
            {state.pluginReady.problems.map((problem) => <div key={problem}>{problem}</div>)}
          </div>
        ) : null}
      </div>
      <div className="pad">
        {tab === "session" ? <SessionTab leads={sessionLeads} projectNames={allProjects ? new Map(state.projects.map((project) => [project.id, project.name])) : null} focusedPath={state.focused?.path ?? null} noFocusedProject={!allProjects && projectId === null} selected={selected} onSelect={setSelected} onStart={() => setTab("start")} refresh={refresh} /> : null}
        {tab === "start" ? <StartTab state={state} onStarted={(terminalId) => { setSelected(terminalId); setTab("session"); refresh(); }} /> : null}
        {tab === "teams" ? <TeamsTab state={state} refresh={refresh} onEditPreset={setEditingPreset} /> : null}
        {tab === "archive" ? <ArchiveTab key={allProjects ? "all" : `project:${projectId ?? ""}`} projectId={allProjects ? null : projectId} allProjects={allProjects} /> : null}
      </div>
    </div>
  );
}

const theme = () => {
  try {
    orca().on("theme", ({ colorScheme }: { colorScheme: string }) => {
      document.documentElement.classList.toggle("light", colorScheme === "light");
      document.documentElement.classList.toggle("dark", colorScheme !== "light");
    });
  } catch {
    // Older frames set the class themselves.
  }
};
theme();
createRoot(document.getElementById("root")!).render(<App />);
