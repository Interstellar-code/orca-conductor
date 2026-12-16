import type { ReactNode } from "react";
import { t } from "../i18n";
import { Badge, Banner, Button, Icon, Segmented, Spinner } from "../kit";
import { headerOf, type BoardData } from "./board-model";
import { holdTime } from "../run/common";

type ScopeChoice = "project" | "all";
const scopeOptions = [
  { value: "project", label: t("board.scope.thisProject") },
  { value: "all", label: t("board.scope.allProjects") },
] as const;

export function BoardHeader({ projectName, projectMissing, scope, selectScope, data, now, loading, refresh, bulkAction, bulkBusy, openApprovals, openAutomation, openSettings, extraChips }: {
  projectName?: string;
  projectMissing: boolean;
  scope: ScopeChoice | null;
  selectScope(scope: ScopeChoice): void;
  data: BoardData;
  now: number;
  loading: boolean;
  refresh(): void;
  bulkAction?: ReactNode;
  bulkBusy?: boolean;
  openApprovals?: () => void;
  openAutomation?: () => void;
  openSettings?: () => void;
  extraChips?: ReactNode;
}) {
  const view = headerOf(data, now);
  const waiting = view.waiting === null ? null : t("board.header.waitingOnYou", { count: view.waiting });
  const automation = view.failedAutomation ? t("board.error.automation", { name: view.failedAutomation }) : null;
  const paused = data.statuses.filter((state) => state === true).length;
  const quiet = data.holds?.filter((hold, index) => !data.statuses[index] && hold?.reason === "quiet-hours") ?? [];
  const singleQuiet = scope !== "all" && !paused ? quiet[0] : null;
  return <header className="fb-header">
    <span className="fb-header-icon"><Icon name="boxes" size={22} /></span>
    <div className="fb-heading stack">
      <div className="fb-actions row wrap">
        <h1 className="fb-title">{t("board.title")}</h1>
        {(loading || view.note) && <span className="fb-note" role="status">
          {loading ? t("board.header.updating") : view.note}
        </span>}
        {data.summaryError !== null ? <div className="fb-error" role="alert">
          {t("board.error.summary", { error: data.summaryError })} <Button size="sm" disabled={bulkBusy} onClick={refresh}>{t("board.error.retry")}</Button>
        </div> : automation && (openAutomation
          ? <button className="fb-error" type="button" onClick={openAutomation}>{automation} <Icon name="arrow-right" size={12} /></button>
          : <span className="fb-error">{automation}</span>)}
        {data.statusError && <span className="fb-note" role="status">{data.statusError}</span>}
        {data.settingsError && <span className="fb-note" role="status">{data.settingsError}</span>}
        {waiting && (openApprovals
          ? <span className={view.waiting ? "fb-waiting fb-waiting-active" : "fb-waiting"}><Button onClick={openApprovals}>{waiting}</Button></span>
          : <span className={view.waiting ? "fb-waiting-label fb-waiting-active" : "fb-waiting-label"}>{waiting}</span>)}
        {bulkAction}
        {!projectMissing && <button className="btn fb-refresh" type="button" onClick={refresh} disabled={loading || bulkBusy} aria-busy={loading}>
          {loading ? <Spinner /> : <Icon name="refresh" />}{t("board.header.refresh")}
        </button>}
      </div>
      <div className="fb-chips row wrap">
        {(scope === "all" || projectName) && <span className="fb-project"><Badge tone="var(--c-tasks)">{scope === "all" ? t("board.scope.allProjects") : projectName}</Badge></span>}
        {view.status && <span className="fb-status"><Badge tone={data.statuses.some(Boolean) ? "var(--muted-fg)" : "var(--primary)"}><span className="fb-status-dot" aria-hidden="true" />{view.status}</Badge></span>}
        {view.inFlight !== null && <Badge>{view.inFlight}</Badge>}
        {extraChips}
        {scope !== null && <Segmented value={scope} options={scopeOptions} onChange={selectScope} />}
      </div>
      {projectMissing && <p className="fb-project-missing" role="status">{t("board.projectGone")}</p>}
      {scope === "all" && quiet.length > 0 && <Banner tone="warn">{t("board.banner.quietAll", { count: quiet.length, total: data.statuses.length })}</Banner>}
      {singleQuiet?.reason === "quiet-hours" && <Banner tone="warn" action={openSettings &&
        <button type="button" className="fb-strip-link" onClick={openSettings}>{t("board.banner.quietSettings")}</button>}>
        {t("board.banner.quiet", { time: holdTime(singleQuiet.until) })}
      </Banner>}
      {view.status && paused > 0 && <p className="fb-note" role="status">
        {view.paused ? t("board.banner.paused") : t("board.banner.mixed", { paused, total: data.statuses.length })}{" "}
        {t("board.banner.note")}
        {scope !== "all" && <> {t("board.pause.resumeUnavailable")}</>}
      </p>}
    </div>
  </header>;
}
