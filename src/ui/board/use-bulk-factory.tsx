import { useEffect, useRef, useState } from "react";
import type { BoardProjectView } from "../../shared/board-views";
import type { BulkFactoryResult } from "../../shared/bulk-factory";
import { BulkFactoryProblems } from "../bulk-factory-problems";
import { t } from "../i18n";
import { Banner, Button, Icon } from "../kit";
import { orca } from "../orca";
import type { BoardData } from "./board-model";

export function useBulkFactory(all: boolean, projects: readonly BoardProjectView[], data: BoardData, loading: boolean, refreshKey: number, refresh: () => void) {
  const [remoteBusy, setRemoteBusy] = useState<boolean | null>(null);
  const [localBusy, setLocalBusy] = useState(false);
  const running = useRef(false);
  const [outcome, setOutcome] = useState<{ refreshKey: number; result?: BulkFactoryResult; resume?: boolean; error?: string; unknown?: boolean }>();
  useEffect(() => {
    if (!all) return;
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
  }, [all]);

  const current = all && outcome?.refreshKey === refreshKey ? outcome : undefined;
  const resultRows = current?.result?.projects;
  const matching = current?.result?.matchingCatalog && resultRows?.length === projects.length && projects.every(({ projectId, name }) =>
    resultRows.some((row) => row.projectId === projectId && row.name === name));
  const awaitingFreshRead = all && loading && !current && Boolean(outcome?.unknown || outcome?.result);
  const view = current?.unknown || resultRows || awaitingFreshRead
    ? { ...data, statuses: matching && resultRows ? resultRows.map(({ paused }) => paused) : [] }
    : data;
  const known = view.statuses.length > 0 && !view.statuses.includes(null);
  const paused = known && view.statuses.every(Boolean);
  const busy = localBusy || remoteBusy === true;
  const activate = async () => {
    if (!all || !known || loading || remoteBusy !== false || running.current) return;
    running.current = true;
    setLocalBusy(true);
    // Keep the last readback visible until a new result or an explicit Refresh replaces it.
    let submitted = false;
    try {
      const { plugin } = orca();
      await plugin.request("api.openConductorPanel", {});
      submitted = true;
      const result = await plugin.request<BulkFactoryResult | null>("api.proposeBulkFactory", { action: paused ? "resume" : "pause" }, { timeoutMs: 120_000 });
      if (result) setOutcome({ refreshKey, result, resume: paused });
    } catch (reason) {
      const error = reason instanceof Error ? reason.message : String(reason);
      setOutcome((previous) => ({
        refreshKey, error, unknown: submitted,
        ...(!submitted && previous?.refreshKey === refreshKey && { result: previous.result, resume: previous.resume }),
      }));
    } finally {
      running.current = false;
      setLocalBusy(false);
    }
  };
  const retry = <Button size="sm" disabled={busy || loading} onClick={refresh}>{t("board.error.retry")}</Button>;
  return {
    data: view, busy: all && busy,
    action: all && known ? <button className="btn" type="button" disabled={busy || loading || remoteBusy === null} aria-busy={busy} onClick={activate}>
      <Icon name={paused ? "play" : "pause"} />{t(paused ? "board.pause.resumeAll" : "board.pause.pauseAll")}
    </button> : null,
    notice: all ? <>
      {busy && <p className="fb-note" role="status">{t("board.pause.reviewSidebar")}</p>}
      {current?.error && <Banner tone="error" action={current.unknown ? retry : undefined}>{current.error}</Banner>}
      {current?.result && <BulkFactoryProblems result={current.result} catalogChanged={!matching} retry={retry}
        resumeIndividually={current.resume && known && view.statuses.includes(true) && view.statuses.includes(false)} />}
    </> : null,
  };
}
