// Opens the document Orca hands the editor, then shows the editor (or why it can't).
import { useEffect, useState } from "react";
import { t } from "../i18n";
import { Icon, Spinner } from "../kit";
import { call } from "../orca";
import type { CapabilityFacts } from "../../shared/capabilities";
import type { SkillsScan } from "../../shared/skills";
import { openDocument, type DocSession } from "./doc";
import { Editor } from "./Editor";
import { UiContext, useUiTesting } from "./RoleFields";

export function App() {
  const ui = useUiTesting();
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
  return <UiContext.Provider value={ui}><Editor session={session} capabilityFacts={capabilityFacts} scan={scan} /></UiContext.Provider>;
}
