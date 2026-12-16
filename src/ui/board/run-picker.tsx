import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RunListEntry } from "../../shared/views";
import { t } from "../i18n";

function runTitle(run: Pick<RunListEntry, "title" | "factory">) {
  const label = run.factory?.itemLabel;
  if (!label || run.title === label || (run.title.startsWith(label) && /^\s/.test(run.title.slice(label.length)))) return run.title;
  return `${label} · ${run.title}`;
}

export function RunPicker({ runs, picked, onPick, onMore, hasMore, onOpenPicked, canOpen = true }: {
  runs: RunListEntry[]; picked: Pick<RunListEntry, "id" | "title" | "team" | "factory" | "status"> | null;
  onPick(run: RunListEntry): void; onMore(): void; hasMore: boolean; onOpenPicked(): void; canOpen?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const edge = useRef<"first" | "last">("first");
  const items = runs.length + Number(hasMore);
  useLayoutEffect(() => {
    if (!open || !items) return;
    const target = menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    target?.[edge.current === "last" ? items - 1 : 0]?.focus();
  }, [open]);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  const title = picked ? runTitle(picked) : null;
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", outside);
    return () => document.removeEventListener("mousedown", outside);
  }, [open]);
  return <div className="activity-picker" ref={root}>
    {title && <div className="activity-picked-run">{picked?.team && <><span className="mono">{picked.team}</span><span aria-hidden="true">·</span></>}{canOpen ? <button type="button" className="activity-run-link" title={title} onClick={onOpenPicked}>{title} →</button> : <span className="activity-run-link" title={title}>{title}</span>}</div>}
    <button ref={trigger} type="button" className="btn sm" aria-haspopup="menu" aria-expanded={open} disabled={!items && !open}
      onClick={() => { edge.current = "first"; setOpen(!open); }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) { event.preventDefault(); close(); }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          edge.current = event.key === "ArrowUp" ? "last" : "first";
          if (!open) setOpen(true);
          else menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')[edge.current === "last" ? items - 1 : 0]?.focus();
        }
      }}>{t("board.activity.pickRun")} ▾</button>
    {open && <div ref={menu} className="activity-run-menu" role="menu" aria-label={t("board.activity.pickRun")} onBlur={(event) => {
      if (!root.current?.contains(event.relatedTarget)) setOpen(false);
    }} onKeyDown={(event) => {
      if (event.key === "Escape") { event.preventDefault(); close(); return; }
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      event.preventDefault();
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'));
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      items[(index + (event.key === "ArrowDown" ? 1 : items.length - 1) + items.length) % items.length]?.focus();
    }}>
      {runs.map((run) => <button type="button" role="menuitem" tabIndex={-1} className={run.id === picked?.id ? "selected" : ""} key={run.id} onClick={() => { onPick(run); close(); }}><span className="mono">{run.team}</span><span>{runTitle(run)}</span>{run.status === "closed" && <span className="badge">{t("board.activity.ended")}</span>}</button>)}
      {hasMore && <button type="button" role="menuitem" tabIndex={-1} onClick={(event) => {
        // The paging button can disappear; keep focus on a run next to the newly loaded page.
        (event.currentTarget.previousElementSibling as HTMLButtonElement | null)?.focus();
        onMore();
      }}>{t("board.activity.loadMore")}</button>}
    </div>}
  </div>;
}
