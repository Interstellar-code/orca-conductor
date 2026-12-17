import { useCallback, useEffect, useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { parseBoardLink, type BoardProjectView, type BoardRoute } from "../shared/board-views";
import { BoardHeader } from "./board/header";
import { LimitChips } from "./board/limit-chips";
import { boardRegistry } from "./board/registry";
import { BoardShell } from "./board/shell";
import { BoardStrip } from "./board/strip";
import type { BoardScope } from "./board/tabs";
import { useBoardData, type BoardReads } from "./board/use-board-data";
import { useBulkFactory } from "./board/use-bulk-factory";
import { readWorkstreamDraft } from "./board/workstreams/edit-canvas";
import { t } from "./i18n";
import { Button, Empty, Spinner, useNow } from "./kit";
import { call, onPanelScope, orca, syncTheme } from "./orca";

const reads: BoardReads = {
  summary: (scope) => call("factorySummary", scope),
  capacity: (scope) => call("capacity", scope),
  settings: (scope) => call("factorySettings", scope),
  status: (scope) => call("factoryStatus", scope),
};

function FactoryBoard({ projectId }: { projectId: string }) {
  const [projects, setProjects] = useState<BoardProjectView[]>();
  const [error, setError] = useState<string>();
  const [selection, setSelection] = useState<"project" | "all">();
  const [initialRoute, setInitialRoute] = useState<BoardRoute>();
  const [draftError, setDraftError] = useState<string>();
  const selectScope = (choice: "project" | "all") => {
    setError(undefined);
    void call("panelScope", { allProjects: choice === "all" }).then(
      (all) => setSelection(all ? "all" : "project"),
      (reason) => setError(reason instanceof Error ? reason.message : String(reason)),
    );
  };
  const project = projects?.find((entry) => entry.projectId === projectId);
  const scope = useMemo<BoardScope | null>(() => selection === "all" ? { allProjects: true } : selection && project ? { projectId } : null,
    [selection, project, projectId]);
  const registry = useMemo(() => projects && boardRegistry(projects, projectId), [projects, projectId]);
  const { data, loading, refresh, refreshKey } = useBoardData(reads, scope, projects ?? noProjects);
  const [readingCatalog, setReadingCatalog] = useState(false);
  const refreshScope = async () => {
    if (selection === "all") {
      setReadingCatalog(true);
      try {
        setProjects(await call("boardProjects"));
        setError(undefined);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
        return;
      } finally { setReadingCatalog(false); }
    }
    refresh();
  };
  const bulk = useBulkFactory(selection === "all", projects ?? noProjects, data, loading || readingCatalog, refreshKey, refreshScope);
  const now = useNow();
  useEffect(() => {
    if (projects || error) return;
    let active = true;
    Promise.all([call("boardProjects"), call("panelScope"),
      readWorkstreamDraft(projectId).then(draft => ({ draft }), (reason: unknown) => ({ reason })),
      call("boardRoute", { projectId }).catch(() => null),
    ]).then(
      ([rows, all, recovery, route]) => {
        if (!active) return;
        setInitialRoute("draft" in recovery && recovery.draft ? { tab: "workstreams", projectId } : route ?? undefined);
        if ("reason" in recovery) setDraftError(recovery.reason instanceof Error ? recovery.reason.message : String(recovery.reason));
        setProjects(rows);
        setSelection((current) => current ?? (all ? "all" : "project"));
      },
      (reason) => { if (active) setError(reason instanceof Error ? reason.message : String(reason)); },
    );
    return () => { active = false; };
  }, [projects, error, projectId]);
  const hasShell = Boolean(scope && registry);
  useEffect(() => {
    if (!hasShell) return onPanelScope((all) => setSelection(all ? "all" : "project"));
  }, [hasShell]);
  const subscribeScope = useCallback((changeScope: (change: () => void, projectId?: string) => void) =>
    onPanelScope((all) => {
      const choice = all ? "all" : "project";
      if (choice !== selection) changeScope(() => setSelection(choice), all ? undefined : projectId);
    }), [projectId, selection]);
  const subscribeNavigation = useCallback((go: (route: BoardRoute) => void) => {
    let active = true;
    const read = () => void call("boardRoute", { projectId }).then((route) => {
      if (active && route) go(route);
    }, (reason) => {
      if (active) setError(reason instanceof Error ? reason.message : String(reason));
    });
    const subscription = orca().plugin.on("changed", (event: { boardProjectId?: string }) => {
      if (event?.boardProjectId === projectId) read();
    });
    read();
    return () => { active = false; subscription.dispose(); };
  }, [projectId]);
  if (!scope || !registry) return <div className="fb-shell">{error ? <div role="alert">{error} <Button onClick={() => setError(undefined)}>Retry</Button></div>
    : projects ? <Empty icon="alert">{t("board.projectGone")} <Button onClick={() => selectScope("all")}>{t("board.scope.allProjects")}</Button></Empty>
    : <div role="status"><Spinner /> {t("board.loading")}</div>}</div>;
  return <BoardShell registry={registry} initialRoute={initialRoute} subscribeNavigation={subscribeNavigation} subscribeScope={subscribeScope} scope={scope} refreshKey={refreshKey}
    renderHeader={({ go, changeScope, tab }) => <>
      <BoardHeader projectName={project?.name} projectMissing={!project && selection === "project"}
        scope={selection ?? "project"} selectScope={(choice) => {
          if (choice !== selection) changeScope(() => selectScope(choice), choice === "project" ? projectId : undefined);
        }}
        data={bulk.data} now={now} loading={loading || readingCatalog} refresh={refreshScope} bulkAction={bulk.action} bulkBusy={bulk.busy}
        openApprovals={() => go({ tab: "approvals" })} openAutomation={() => go({ tab: "activity", kind: "automations" })}
        openSettings={() => go({ tab: "settings", section: "automations" })}
        extraChips={<LimitChips go={go} from={tab} now={now} />} />
      {bulk.notice}
      {error && <p role="alert">{error}</p>}
      {draftError && <p role="alert">{t("board.workstreams.edit.recoveryReadFailed", { message: draftError })}</p>}
    </>} renderOverview={({ go, hasTab }) => <BoardStrip data={bulk.data} allProjects={selection === "all"} now={now} go={hasTab("settings") ? go : undefined} />} />;
}

const noProjects: BoardProjectView[] = [];

function BoardDocument() {
  const [projectId, setProjectId] = useState<string | null>();
  useEffect(() => {
    const doc = orca()?.document;
    if (!doc) { setProjectId(null); return; }
    let reading = true;
    const update = (text: string) => {
      const link = parseBoardLink(text);
      setProjectId("projectId" in link ? link.projectId : null);
    };
    const subscription = doc.onDidChange(({ content }) => { reading = false; update(content.text); });
    doc.get().then(({ content }) => { if (reading) update(content.text); }, () => { if (reading) setProjectId(null); });
    return () => { reading = false; subscription.dispose(); };
  }, []);
  if (projectId === undefined) return <div role="status"><Spinner /> {t("board.loading")}</div>;
  if (!projectId) return <Empty icon="alert">{t("board.badFile")}</Empty>;
  return <FactoryBoard key={projectId} projectId={projectId} />;
}

syncTheme();
createRoot(document.getElementById("root")!).render(<BoardDocument />);
