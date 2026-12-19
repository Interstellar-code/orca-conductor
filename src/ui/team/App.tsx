// Opens the document Orca hands the editor, then shows the editor (or why it can't).
import { useEffect, useState } from "react";
import { t } from "../i18n";
import { Button, Icon, Spinner } from "../kit";
import type { BoardProjectView } from "../../shared/board-views";
import { call } from "../orca";
import type { CapabilityFacts } from "../../shared/capabilities";
import type { SkillsScan } from "../../shared/skills";
import { openDocument, type DocSession } from "./doc";
import { Editor } from "./Editor";
import { EditorProject, UiContext, uiText, useUiTesting } from "./RoleFields";

export function App() {
  // The document session has no project identity. Never substitute the focused workspace.
  const [projectId, setProjectId] = useState<string | null>(null);
  const [projects, setProjects] = useState<BoardProjectView[] | null>();
  const [attempt, retry] = useState(0);
  const ui = useUiTesting(projectId);
  useEffect(() => {
    let active = true;
    void call("boardProjects").then(rows => {
      if (!active) return;
      const unique = new Map<string, BoardProjectView | null>();
      for (const row of rows) {
        if (row.projectId) unique.set(row.projectId, unique.has(row.projectId) ? null : row);
      }
      setProjects([...unique.values()].filter(row => row !== null));
    }, () => { if (active) setProjects(null); });
    return () => { active = false; };
  }, [attempt]);
  const [session, setSession] = useState<DocSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [capabilityFacts, setCapabilityFacts] = useState<CapabilityFacts>();
  const [scan, setScan] = useState<SkillsScan | null>(null);
  useEffect(() => {
    openDocument().then(setSession, (reason: Error) => setError(reason?.message === "no-document" ? t("editor.noDocument") : t("editor.loadFailed", { error: reason?.message ?? String(reason) })));
  }, []);
  useEffect(() => {
    let active = true;
    void call("capabilityCatalog").then(({ skills, mcp, unknownAgents }) => {
      if (active) setCapabilityFacts({ skills, mcp, unknownAgents });
    }, () => { if (active) setCapabilityFacts(undefined); });
    void call("skills", {}).then(({ scan }) => { if (active) setScan(scan); }, () => { if (active) setScan(null); });
    return () => { active = false; };
  }, []);
  if (error) {
    return (
      <div className="te-center">
        <Icon name="alert" size={20} />
        <span>{error}</span>
      </div>
    );
  }
  if (!session) {
    return (
      <div className="te-center muted">
        <Spinner />
        <span>{t("editor.loading")}</span>
      </div>
    );
  }
  return <EditorProject.Provider value={projectId}><UiContext.Provider value={ui}>
    <div className="te-bar-in" role="group" aria-label={uiText("project")}>
      <strong>{uiText("project")}</strong>
      {projects?.length ? <select className="te-select" style={{ maxWidth: "20rem" }} aria-label={uiText("project")}
        value={projectId ?? ""} onChange={event => setProjectId(event.target.value)}>
        <option value="" disabled>{uiText("choose")}</option>
        {projects.map(row => <option key={row.projectId} value={row.projectId}>{row.name} · {row.projectId}</option>)}
      </select> : <>
        <span role={projects === null ? "alert" : "status"}>{uiText(projects === undefined ? "loadingProjects" : projects === null ? "projectsFailed" : "noProjects")}</span>
        {projects !== undefined && <Button onClick={() => { setProjects(undefined); retry(n => n + 1); }}>{uiText("retry")}</Button>}
      </>}
      <span className="muted small">{uiText("scope")}</span>
    </div>
    <Editor session={session} capabilityFacts={capabilityFacts} scan={scan} />
  </UiContext.Provider></EditorProject.Provider>;
}
