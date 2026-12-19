// The run report: an Orca editor tab for `*.team-run.json` files (`{ "agentTeamRun": "<run id>" }`). It reads the run
// from the plugin's worker and shows it full width: the header, the members, the data-flow diagram and a page per
// component. It never edits the file.
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { t } from "./i18n";
import { Empty, Spinner } from "./kit";
import { call, orca } from "./orca";
import type { BoardRoute } from "../shared/board-views";
import type { RunDetail } from "../shared/views";
import { RunReport } from "./run/report";
import { RunCommandMenu } from "./run/run-command-menu";
import { runCommandRefusalText } from "../shared/run-command";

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
  return <StandaloneReport key={runId} runId={runId} />;
}

function StandaloneReport({ runId }: { runId: string }) {
  const [openError, setOpenError] = useState<string>();
  const open = async (route: BoardRoute, run: RunDetail) => {
    const projectId = run.boardLocator?.projectId;
    if (!projectId) return;
    setOpenError(undefined);
    try {
      const result = await call("openBoard", { route, projectId });
      if (!result.ok) setOpenError(result.error.message);
    } catch (error) {
      setOpenError(error instanceof Error ? error.message : String(error));
    }
  };
  return <RunReport runId={runId} actions={run => {
    const canNavigate = !!run.boardLocator?.projectId;
    return <div className="row wrap">
      {run.archived ? <span className="run-command-note">{runCommandRefusalText("ended")}</span>
        : <RunCommandMenu runId={run.id} ended={run.status !== "active"}
          manage={canNavigate ? () => void open({ tab: "settings", section: "commands" }, run) : undefined}
          onActivity={canNavigate ? () => void open({ tab: "activity", run: run.id, kind: "command" }, run) : undefined} />}
      {openError && <p role="alert">{openError}</p>}
    </div>;
  }} boardHref={(to, run) => {
    // The production board registers both destinations. A worker without the board locator has neither.
    if (!run.boardLocator?.projectId) return null;
    if (to === "where" && !run.archived && run.boardLocator.where) {
      return { tab: "workstreams", ...run.boardLocator.where };
    }
    const file = run.boardLocator?.team?.file;
    return to === "team" && file ? { tab: "teams", team: file } : null;
  }} onBoardNavigate={(route, run) => void open(route, run)} />;
}

createRoot(document.getElementById("root")!).render(<App />);
