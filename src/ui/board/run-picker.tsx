import { useEffect, useRef, useState } from "react";
import type { RunListEntry } from "../../shared/views";
import { t } from "../i18n";

export function RunPicker({ runs, picked, onPick, onMore, hasMore, onOpenPicked, canOpen = true }: {
  runs: RunListEntry[]; picked: RunListEntry | null; onPick(run: RunListEntry): void; onMore?(): void; hasMore: boolean; onOpenPicked(): void; canOpen?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);
  return <div className="activity-picker" ref={root}>
    {picked && (canOpen ? <button type="button" className="activity-run-link" onClick={onOpenPicked}>{picked.factory?.itemLabel ? `${picked.factory.itemLabel} · ` : ""}{picked.team ?? ""} · {picked.title} →</button> : <span className="activity-run-link">{picked.factory?.itemLabel ? `${picked.factory.itemLabel} · ` : ""}{picked.team ?? ""} · {picked.title}</span>)}
    <button ref={trigger} type="button" className="btn sm" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>{t("board.activity.pickRun")} ▾</button>
    {open && <div className="activity-run-menu" role="menu" aria-label={t("board.activity.pickRun")} onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); setOpen(false); trigger.current?.focus(); return; }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(index + (event.key === "ArrowDown" ? 1 : items.length - 1) + items.length) % items.length]?.focus();
    }}>
      {runs.map((run) => <button type="button" role="menuitem" className={run.id === picked?.id ? "selected" : ""} key={run.id} onClick={() => { onPick(run); setOpen(false); trigger.current?.focus(); }}><span className="mono">{run.team}</span><span>{run.factory?.itemLabel ? `${run.factory.itemLabel} · ` : ""}{run.title}</span>{run.status === "closed" && <span className="badge">{t("board.activity.ended")}</span>}</button>)}
      {hasMore && <button type="button" role="menuitem" onClick={onMore}>{t("board.activity.loadMore")}</button>}
    </div>}
  </div>;
}
