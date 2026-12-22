import { useLayoutEffect, useRef } from "react";
import type { BoardOverviewView } from "../../../shared/board-views";
import { t } from "../../i18n";
import { Button, Icon } from "../../kit";
import type { BoardGo } from "../tabs";

export type JevPopoverProps = { data: NonNullable<BoardOverviewView["jev"]>; retry(): void; go: BoardGo };

export function JevPopover({ anchor, onClose, data, go, retry }: JevPopoverProps & { anchor: HTMLButtonElement; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const panel = dialog.current!;
    if (!panel.open) panel.showModal();
    const place = () => {
      const node = anchor.getBoundingClientRect();
      const above = node.top - 16;
      const below = window.innerHeight - node.bottom - 16;
      const flip = below < panel.scrollHeight + 2 && above > below;
      panel.style.maxHeight = `${flip ? above : below}px`;
      panel.style.top = `${Math.round(flip ? node.top - panel.offsetHeight - 8 : node.bottom + 8)}px`;
      panel.style.left = `${Math.round(Math.max(8, Math.min(node.left, window.innerWidth - panel.offsetWidth - 8)))}px`;
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }); // The diagram also rescales after its container observer updates the layout.
  return <dialog ref={dialog} onClose={onClose} className="modal" aria-label={t("board.jev.trips")}
    style={{ margin: 0, inset: "auto", color: "var(--fg)", width: "min(470px, 94vw)", borderColor: "var(--jev-ink)" }}>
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
