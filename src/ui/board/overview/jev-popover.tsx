import type { RefObject } from "react";
import type { BoardOverviewView } from "../../../shared/board-views";
import { t } from "../../i18n";
import { Button, Icon } from "../../kit";
import type { BoardGo } from "../tabs";

export type JevPopoverProps = { data: NonNullable<BoardOverviewView["jev"]>; retry(): void; go: BoardGo };

export function JevPopover({ dialog, data, go, retry }: JevPopoverProps & { dialog: RefObject<HTMLDialogElement | null> }) {
  return <dialog ref={dialog} className="modal" aria-label={t("board.jev.trips")}
    style={{ color: "var(--fg)", width: "min(470px, 94vw)", borderColor: "var(--jev-ink)" }}>
    <div className="stack">
      <header className="row"><strong className="grow">{t("board.jev.trips")}</strong>
        <button type="button" className="btn sm ghost icon" aria-label={t("board.workstreams.close")} onClick={() => dialog.current?.close()}><Icon name="x" /></button>
      </header>
      {"error" in data ? <div className="row wrap" role="alert">{t("board.jev.unknown")} · {data.error}
        <Button size="sm" onClick={retry}>{t("board.overview.retry")}</Button>
      </div> : <>
        {!data.roundTrips.length && <p className="muted">{t("board.jev.empty")}</p>}
        {data.roundTrips.map(trip => <div key={trip.id} className="card stack">
          <div className="row"><strong>{t("board.overview.conductor")}</strong><span className="ellipsis" title={trip.question}>{trip.question}</span></div>
          <div className="row"><strong style={{ color: "var(--jev-ink)" }}>{t("board.jev.name")}</strong>
            <span className="grow ellipsis" title={trip.answer ?? undefined}>{trip.answer}</span>
            {trip.score !== null && <span>{trip.score.toFixed(2)}</span>}<span>{trip.outcome.replaceAll("-", " ")}</span>
          </div>
        </div>)}
        <p className="muted">{t("board.jev.today", { ...data.counts })}</p>
      </>}
      <footer className="row wrap">
        <Button size="sm" onClick={() => go({ tab: "settings", section: "decisions" }, { from: "overview" })}>{t("board.jev.settingsLink")}</Button>
        <Button size="sm" onClick={() => go({ tab: "activity", kind: "decision" }, { from: "overview", resetView: true })}>{t("board.jev.activityLink")}</Button>
      </footer>
    </div>
  </dialog>;
}
