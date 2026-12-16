import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { BoardTab } from "../../../shared/board-views";
import type { RunDetail, RunListEntry, RunListPage } from "../../../shared/views";
import { t } from "../../i18n";
import { Button, Icon, Spinner, useNow } from "../../kit";
import { call, onChanged } from "../../orca";
import { FlowPage } from "../../run/pages";
import { RunPicker } from "../run-picker";
import type { BoardGo, BoardScope } from "../tabs";

export function Handoffs({ scope, runId, onRun, go, tabs, refreshKey }: {
  scope: BoardScope; runId?: string; onRun(id: string): void; go: BoardGo; tabs: BoardTab[]; refreshKey: number;
}) {
  const [runs, setRuns] = useState<RunListEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [pages, setPages] = useState(1);
  const [retry, setRetry] = useState(0);
  const projectId = "projectId" in scope ? scope.projectId : undefined;
  useEffect(() => {
    let active = true;
    let busy = false;
    let pending = false;
    const load = async () => {
      if (busy) { pending = true; return; }
      busy = true;
      try {
        const entries = new Map<string, RunListEntry>();
        let cursor: string | null = null;
        for (let i = 0; i < pages; i++) {
          const page: RunListPage = await call("runs", { scope: "all", order: "activity", limit: 50, cursor: cursor ?? undefined, projectId });
          if (!active) return;
          for (const entry of page.entries) entries.set(entry.id, entry);
          cursor = page.nextCursor;
          if (!cursor) break;
        }
        setRuns([...entries.values()]); setHasMore(cursor !== null); setError(null); setLoading(false);
      } catch (reason) {
        if (active) { setError(reason instanceof Error ? reason.message : String(reason)); setLoading(false); }
      } finally {
        busy = false;
        if (active && pending) { pending = false; void load(); }
      }
    };
    void load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = onChanged(() => { clearTimeout(timer); timer = setTimeout(() => void load(), 400); });
    return () => { active = false; clearTimeout(timer); unsubscribe(); };
  }, [projectId, pages, retry, refreshKey]);

  const pickedId = runId ?? runs[0]?.id;
  const detail = useRunDetail(pickedId, scope, refreshKey);
  const run = detail.run;
  const picked = run ? {
    id: run.id, title: run.title, status: run.status, factory: run.factory,
    team: run.boardLocator?.team?.title ?? runs.find((entry) => entry.id === run.id)?.team ?? null,
  } : null;
  const destination = picked?.status === "active" ? "runs" : "archive";
  return <section className="activity-handoffs"><div className="activity-handoff-header"><h3>{t("board.activity.handoffs")}</h3>
    <RunPicker runs={runs} picked={picked} onPick={(entry) => onRun(entry.id)} onMore={() => setPages((value) => value + 1)}
      hasMore={hasMore} canOpen={!!picked && tabs.includes(destination)} onOpenPicked={() => { if (picked) go({ tab: destination, run: picked.id }, { from: "activity" }); }} />
    </div><div className="activity-handoff-content">
      {loading && !pickedId && <div role="status" className="row"><Spinner />{t("report.loading")}</div>}
      {error && <div role="alert">{t("board.activity.runsError", { error })} <Button size="sm" onClick={() => setRetry((value) => value + 1)}>{t("board.activity.retry")}</Button></div>}
      {!loading && !error && !pickedId && <HandoffEmpty title={t("board.activity.noRun")} hint={t("board.activity.noRunHint")} />}
      {pickedId && <RunFlow {...detail} />}
    </div>
  </section>;
}

function useRunDetail(runId: string | undefined, scope: BoardScope, refreshKey: number) {
  const [state, setState] = useState<{ key: string; run: RunDetail | null; error: string | null } | null>(null);
  const [retry, setRetry] = useState(0);
  const scopeKey = JSON.stringify(scope);
  const key = JSON.stringify([scopeKey, runId, retry]);
  useEffect(() => {
    if (!runId) return;
    let active = true;
    let busy = false;
    let pending = false;
    let activeRun = false;
    const load = async () => {
      if (busy) { pending = true; return; }
      busy = true;
      try {
        const run = await call("boardRunDetail", { runId, ...JSON.parse(scopeKey) as BoardScope });
        if (active) { activeRun = run?.status === "active"; setState({ key, run, error: null }); }
      } catch (reason) {
        if (active) setState({ key, run: null, error: reason instanceof Error ? reason.message : String(reason) });
      } finally {
        busy = false;
        if (active && pending) { pending = false; void load(); }
      }
    };
    void load();
    const unsubscribe = onChanged((runs) => { if (!runs.length || runs.includes(runId)) void load(); });
    const timer = setInterval(() => { if (activeRun) void load(); }, 3000);
    return () => { active = false; clearInterval(timer); unsubscribe(); };
  }, [runId, scopeKey, key, refreshKey]);
  const current = state?.key === key ? state : null;
  return { run: current?.run ?? null, loading: current === null, error: current?.error ?? null, retry: () => setRetry((value) => value + 1) };
}

function HandoffEmpty({ title, hint }: { title: string; hint: string }) {
  return <div className="activity-empty activity-handoff-empty"><strong>{title}</strong><span>{hint}</span></div>;
}

function RunFlow({ run, loading, error, retry }: { run: RunDetail | null; loading: boolean; error: string | null; retry(): void }) {
  const now = useNow();
  if (loading) return <div role="status" className="row"><Spinner />{t("report.loading")}</div>;
  if (error) return <div role="alert">{t("report.error", { error })} <Button size="sm" onClick={retry}>{t("board.activity.retry")}</Button></div>;
  if (!run) return <HandoffEmpty title={t("board.activity.runGone")} hint={t("board.activity.runGoneHint")} />;
  if (!run.events.length) return <HandoffEmpty title={t("board.activity.noHandoffs")} hint={t(run.status === "active" ? "board.activity.noHandoffsHint" : "board.activity.noHandoffsEndedHint")} />;
  return <div className="r-page wide" style={{ "--c": "var(--flow)" } as CSSProperties}>
    <div className="r-about"><Icon name="info" size={14} /><span>{t(run.mode === "team" ? "board.activity.about" : "board.activity.aboutDelegation")}</span></div>
    <FlowPage run={run} now={now} wide usageTitle={t("board.activity.usage")} historyTitle={t("board.activity.allDataFlow")} />
  </div>;
}
