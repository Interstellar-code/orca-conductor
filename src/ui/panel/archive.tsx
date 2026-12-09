import { Fragment, useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { RunListPage } from "../../shared/views";
import { t } from "../i18n";
import { Button, Empty, Icon, Spinner } from "../kit";
import { call } from "../orca";
import { RunEndTime, RunOutcomeBadge } from "../run/run-end";

function ArchiveError({ message }: { message: string }) {
  return (
    <div role="alert" className="archive-error callout row top small" style={{ "--tone": "var(--bad)" } as CSSProperties}>
      <Icon name="alert" size={15} style={{ color: "var(--bad)" }} />
      <span>{message}</span>
    </div>
  );
}

export function ArchiveTab({ projectId, allProjects }: { projectId: string | null; allProjects: boolean }) {
  const [page, setPage] = useState<RunListPage | null>(() => !allProjects && !projectId ? { entries: [], total: 0, nextCursor: null } : null);
  const [loading, setLoading] = useState(allProjects || projectId !== null);
  const [listError, setListError] = useState<string | null>(null);
  const [openError, setOpenError] = useState<{ runId: string; message: string } | null>(null);
  const pending = useRef(false);
  const opening = useRef(false);

  const load = useCallback(async (cursor?: string) => {
    if (pending.current || (!allProjects && projectId === null)) return;
    pending.current = true;
    setLoading(true);
    setListError(null);
    try {
      const next = await call("runs", { scope: "all", status: "closed", limit: 50, ...(projectId === null ? {} : { projectId }), ...(cursor === undefined ? {} : { cursor }) });
      setPage((previous) => cursor !== undefined && previous ? { ...next, entries: [...previous.entries, ...next.entries] } : next);
    } catch (error) {
      setListError(cursor === undefined
        ? t("archive.initialError", { error: error instanceof Error ? error.message : String(error) })
        : t("archive.pageError"));
    } finally {
      pending.current = false;
      setLoading(false);
    }
  }, [allProjects, projectId]);

  useEffect(() => { if (allProjects || projectId !== null) void load(); }, [load, allProjects, projectId]);

  const openReport = async (runId: string) => {
    if (opening.current) return;
    opening.current = true;
    setOpenError(null);
    try {
      const result = await call("openReport", { runId });
      if (!result.ok) setOpenError({ runId, message: result.error ?? t("archive.openError") });
    } catch (error) {
      setOpenError({ runId, message: error instanceof Error ? error.message : String(error) });
    } finally {
      opening.current = false;
    }
  };

  if (!page && loading) return <div role="status" className="empty row archive-loading"><Spinner />{t("archive.loading")}</div>;
  if (page && !page.entries.length) return <div className="archive-list"><Empty icon="folder">{t("archive.empty")}</Empty></div>;

  const cursor = page?.nextCursor ?? undefined;
  return (
    <div className="archive-list stack">
      {page?.entries.map((run) => {
        const project = run.projectName ?? run.projectPath;
        return (
          <Fragment key={run.id}>
            <button type="button" className="archive-row card click row" onClick={() => void openReport(run.id)}>
              <RunOutcomeBadge outcome={run.outcome} />
              <span className="archive-summary stack grow">
                <span className="archive-title row">
                  <span className="strong ellipsis" title={run.title}>{run.title}</span>
                  {run.archived ? <span className="archive-tag tiny muted">{t("archive.archivedTag")}</span> : null}
                </span>
                {project || run.endedAt ? (
                  <span className="tiny muted">
                    {project}{project && run.endedAt ? " · " : null}
                    {run.endedAt ? <>{t("archive.ended")} <RunEndTime endedAt={run.endedAt} /></> : null}
                  </span>
                ) : null}
              </span>
              <span className="archive-task-count tiny muted">{t("archive.tasks", { done: run.tasks.done, total: run.tasks.total })}</span>
              <Icon name="right" size={14} style={{ color: "var(--muted-fg)" }} />
            </button>
            {openError?.runId === run.id ? <ArchiveError message={openError.message} /> : null}
          </Fragment>
        );
      })}
      {page && !openError ? <span role="status" className="tiny muted">{t("archive.count", { count: page.entries.length, total: page.total })}</span> : null}
      {listError ? (
        <>
          <ArchiveError message={listError} />
          <Button icon="refresh" block onClick={() => void load(cursor)}>{t("app.retry")}</Button>
        </>
      ) : cursor !== undefined ? (
        <Button block disabled={loading} onClick={() => void load(cursor)}>{t("archive.more")}</Button>
      ) : null}
    </div>
  );
}
