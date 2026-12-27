import { useEffect, useRef, useState } from "react";
import type { BoardProjectView } from "../../shared/board-views";
import type { BulkFactoryResult } from "../../shared/bulk-factory";
import { BulkFactoryProblems } from "../bulk-factory-problems";
import { t } from "../i18n";
import { Banner, Button, Icon } from "../kit";
import { orca } from "../orca";
import type { BoardScope } from "./tabs";
import type { useBoardData } from "./use-board-data";

export function useBulkFactory(scope: BoardScope | null, projects: readonly BoardProjectView[],
  { data, refreshKey, completedRead, latestStartedRead, reread }: Pick<ReturnType<typeof useBoardData>, "data" | "refreshKey" | "completedRead" | "latestStartedRead" | "reread">,
  loading: boolean, refresh: () => void) {
  const enabled = scope !== null;
  const projectId = scope && "projectId" in scope ? scope.projectId : null;
  const all = enabled && projectId === null;
  const [remoteBusy, setRemoteBusy] = useState<boolean | null>(null);
  const [localBusy, setLocalBusy] = useState(false);
  const running = useRef(false);
  const [readback, setReadback] = useState<{
    projectId: string | null; refreshKey: number; startedThrough: number; result?: BulkFactoryResult;
  }>();
  const [outcome, setOutcome] = useState<{
    projectId: string | null; refreshKey: number; result?: BulkFactoryResult; resume?: boolean; error?: string; unknown?: boolean; declined?: boolean;
  }>();
  useEffect(() => {
    if (!enabled) return;
    let generation = 0;
    const { plugin } = orca();
    const read = () => {
      const attempt = ++generation;
      void plugin.request<boolean>("api.bulkFactoryBusy", {}).then(
        (busy) => { if (attempt === generation) setRemoteBusy(busy); },
        () => { if (attempt === generation) setRemoteBusy(null); },
      );
    };
    const subscription = plugin.on("bulk-factory-review-changed", read);
    read();
    return () => { ++generation; subscription.dispose(); setRemoteBusy(null); };
  }, [enabled]);

  const scopedOutcome = enabled && outcome?.projectId === projectId ? outcome : undefined;
  const current = scopedOutcome?.refreshKey === refreshKey ? scopedOutcome : undefined;
  const targets = all ? projects : projects.filter((row) => row.projectId === projectId);
  const matches = (result: BulkFactoryResult) =>
    result.matchingCatalog && result.projects.length === targets.length && targets.every(({ projectId, name }) =>
      result.projects.some((row) => row.projectId === projectId && row.name === name));
  // A read already in flight when the review settled can still return pre-review state.
  const override = enabled && readback?.projectId === projectId && completedRead <= readback.startedThrough ? readback : undefined;
  const reviewed = override?.refreshKey === refreshKey ? override.result : undefined;
  const view = override ? { ...data, statuses: reviewed && matches(reviewed) ? reviewed.projects.map(({ paused }) => paused) : [] } : data;
  const known = view.statuses.length > 0 && !view.statuses.includes(null);
  const paused = known && view.statuses.every(Boolean);
  const busy = localBusy || remoteBusy === true;
  const activate = async () => {
    if (!enabled || !known || loading || remoteBusy !== false || running.current) return;
    running.current = true;
    setLocalBusy(true);
    setOutcome(undefined);
    let submitted = false;
    try {
      const { plugin } = orca();
      await plugin.request("api.openConductorPanel", {});
      submitted = true;
      const result = await plugin.request<BulkFactoryResult | null>("api.proposeBulkFactory", {
        action: paused ? "resume" : "pause", ...(projectId !== null && { projectId }),
      }, { timeoutMs: 120_000 });
      if (result) {
        setReadback({ projectId, refreshKey, startedThrough: latestStartedRead(), result });
        setOutcome({ projectId, refreshKey, result, resume: paused });
      } else if (!all) setOutcome({ projectId, refreshKey, declined: true });
    } catch (reason) {
      const error = reason instanceof Error ? reason.message : String(reason);
      if (submitted) {
        setReadback({ projectId, refreshKey, startedThrough: latestStartedRead() });
        reread();
      }
      setOutcome({ projectId, refreshKey, error, unknown: submitted });
    } finally {
      running.current = false;
      setLocalBusy(false);
    }
  };
  const retry = <Button size="sm" disabled={busy || loading} onClick={refresh}>{t("board.error.retry")}</Button>;
  const label = all ? (paused ? "board.pause.resumeAll" : "board.pause.pauseAll") : (paused ? "board.pause.resume" : "board.pause.pause");
  return {
    data: view, busy: enabled && busy,
    action: enabled && known ? <button className={all ? "btn" : "btn fb-pause"} type="button"
      disabled={busy || loading || remoteBusy === null} aria-busy={busy} aria-pressed={all ? undefined : paused} onClick={activate}>
      <Icon name={paused ? "play" : "pause"} />{t(label)}
    </button> : null,
    notice: enabled ? <>
      {busy && <p className="fb-note" role="status">{t("board.pause.reviewSidebar")}</p>}
      {!busy && current?.declined && <p className="fb-note" role="status">{t("board.pause.declined")}</p>}
      {current?.error && <Banner tone="error" action={current.unknown ? retry : undefined}>{current.error}</Banner>}
      {current?.result && <BulkFactoryProblems result={current.result} catalogChanged={!matches(current.result)} retry={retry}
        resumeIndividually={all && current.resume && known && view.statuses.includes(true) && view.statuses.includes(false)} />}
    </> : null,
  };
}
