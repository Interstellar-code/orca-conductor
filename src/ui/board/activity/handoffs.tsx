import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { BoardTab } from "../../../shared/board-views";
import type { RunDetail, RunListEntry } from "../../../shared/views";
import { t } from "../../i18n";
import { Button, Icon, Spinner, useNow } from "../../kit";
import { call, onChanged } from "../../orca";
import { FlowPage } from "../../run/pages";
import { RunPicker } from "../run-picker";
import type { BoardGo, BoardScope } from "../tabs";

export function Handoffs({ scope, runId, onRun, go, tabs }: { scope: BoardScope; runId?: string; onRun(id: string): void; go: BoardGo; tabs: BoardTab[] }) {
  const [runs, setRuns] = useState<RunListEntry[]>([]);
  const [runsScope, setRunsScope] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const busy = useRef(false);
  const scopeKey = JSON.stringify(scope);
  const load = async (before?: string, gen = generation.current) => {
    if (busy.current) return;
    busy.current = true;
    try {
      const selector = JSON.parse(scopeKey) as BoardScope;
      const page = await call("runs", { scope: "all", limit: 50, cursor: before, ...("projectId" in selector ? { projectId: selector.projectId } : {}) });
      if (gen !== generation.current) return;
      setRuns((previous) => before ? [...previous, ...page.entries.filter((run) => !previous.some((entry) => entry.id === run.id))] : page.entries);
      setRunsScope(scopeKey); setCursor(page.nextCursor); setError(null); setLoading(false);
    } catch (reason) {
      if (gen === generation.current) { setError(reason instanceof Error ? reason.message : String(reason)); setLoading(false); }
    } finally { if (gen === generation.current) busy.current = false; }
  };
  useEffect(() => {
    const gen = ++generation.current; busy.current = false; setRuns([]); setCursor(null); setLoading(true); setError(null);
    void load(undefined, gen);
    return () => { ++generation.current; };
  }, [scopeKey]);
  const ordered = (runsScope === scopeKey ? [...runs] : []).sort((a, b) => Number(a.status === "closed") - Number(b.status === "closed") || b.updatedAt.localeCompare(a.updatedAt));
  const pickedId = runId ?? ordered[0]?.id;
  const picked = ordered.find((run) => run.id === pickedId) ?? null;
  const destination = picked?.status === "active" ? "runs" : "archive";
  return <section className="activity-handoffs"><h3>{t("board.activity.handoffs")}</h3>
    <RunPicker runs={ordered} picked={picked} onPick={(run) => onRun(run.id)} onMore={() => { if (cursor) void load(cursor); }} hasMore={!!cursor} canOpen={!!picked && tabs.includes(destination)} onOpenPicked={() => { if (picked) go({ tab: destination, run: picked.id }, { from: "activity" }); }} />
    {loading && <div role="status" className="row"><Spinner />{t("report.loading")}</div>}
    {error && <div role="alert">{t("board.activity.runsError", { error })} <Button size="sm" onClick={() => void load()}>{t("board.activity.retry")}</Button></div>}
    {!runId && !loading && !error && !pickedId && <div className="activity-empty">{t("board.activity.noRun")}</div>}
    {pickedId && <RunFlow key={`${scopeKey}:${pickedId}`} runId={pickedId} scope={scope} />}
  </section>;
}

function RunFlow({ runId, scope }: { runId: string; scope: BoardScope }) {
  const [state, setState] = useState<{ run: RunDetail | null; loading: boolean; error: string | null }>({ run: null, loading: true, error: null });
  const [retry, setRetry] = useState(0);
  const scopeKey = JSON.stringify(scope);
  useEffect(() => {
    let active = true;
    let busy = false;
    let pending = false;
    let activeRun = false;
    const load = async () => {
      if (busy) { pending = true; return; }
      busy = true;
      try {
        const run = await call("boardRunDetail", { runId, ...JSON.parse(scopeKey) as BoardScope });
        if (active) { activeRun = run?.status === "active"; setState({ run, loading: false, error: null }); }
      } catch (reason) {
        if (active) setState({ run: null, loading: false, error: reason instanceof Error ? reason.message : String(reason) });
      } finally {
        busy = false;
        if (active && pending) { pending = false; void load(); }
      }
    };
    void load();
    const unsubscribe = onChanged((runs) => { if (!runs.length || runs.includes(runId)) void load(); });
    const timer = setInterval(() => { if (activeRun) void load(); }, 3000);
    return () => { active = false; clearInterval(timer); unsubscribe(); };
  }, [runId, scopeKey, retry]);
  const { run, loading, error } = state;
  const now = useNow();
  if (loading) return <div role="status" className="row"><Spinner />{t("report.loading")}</div>;
  if (error) return <div role="alert">{t("report.error", { error })} <Button size="sm" onClick={() => { setState({ run: null, loading: true, error: null }); setRetry((value) => value + 1); }}>{t("board.activity.retry")}</Button></div>;
  if (!run) return <div className="activity-empty">{t("board.activity.runGone")}</div>;
  return <div className="r-page wide" style={{ "--c": "var(--flow)" } as CSSProperties}>
    <div className="r-about"><Icon name="info" size={14} /><span>{t("board.activity.about")}</span></div>
    <FlowPage run={run} now={now} wide usageTitle={t("board.activity.usage")} historyTitle={t("board.activity.allDataFlow")} />
  </div>;
}
