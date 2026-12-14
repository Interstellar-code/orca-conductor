// The run report: an Orca editor tab for `*.team-run.json` files (`{ "agentTeamRun": "<run id>" }`). It reads the run
// from the plugin's worker and shows it full width: the header, the members, the data-flow diagram and a page per
// component. It never edits the file.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { t } from "./i18n";
import { Empty, Spinner } from "./kit";
import { orca } from "./orca";
import { RunReport } from "./run/report";

/** The run id a report file names; null when the file names none. */
function runIdOf(text: string): string | null {
  try {
    const value = (JSON.parse(text) as { agentTeamRun?: unknown }).agentTeamRun;
    return typeof value === "string" && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}


function App() {
  const [runId, setRunId] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const doc = orca()?.document;
    if (!doc) {
      setRunId(null);
      return;
    }
    let alive = true;
    doc.get().then((value) => { if (alive) setRunId(runIdOf(value.content.text)); }).catch(() => { if (alive) setRunId(null); });
    const subscription = doc.onDidChange((value) => setRunId(runIdOf(value.content.text)));
    return () => {
      alive = false;
      subscription.dispose();
    };
  }, []);
  if (runId === undefined) return <div className="r-center full"><Spinner /> <span className="muted">{t("report.loading")}</span></div>;
  if (runId === null) return <div className="r-center full"><Empty icon="alert">{t("report.badFile")}</Empty></div>;
  return <RunReport key={runId} runId={runId} />;
}


createRoot(document.getElementById("root")!).render(<App />);
