import { useEffect, useRef, useState } from "react";
import { runCommandRefusalText, type RunCommandMenu as Menu, type RunCommandStatus } from "../../shared/run-command";
import { t } from "../i18n";
import { call, onChanged } from "../orca";
import { RunCommandStatusLine } from "./run-command-status";

export function RunCommandMenu({ runId, ended, manage, onActivity }: { runId: string; ended: boolean; manage?: () => void; onActivity?: () => void }) {
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [readError, setReadError] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<{ message: string; retry?: boolean; untrusted?: boolean } | null>(null);
  const [statusRetry, setStatusRetry] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<RunCommandStatus | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const request = useRef(0);
  const proposal = useRef(0);
  const inFlight = useRef(false);
  const menuTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => { request.current++; proposal.current++; inFlight.current = false; setOpen(false); setMenu(null); setError(null); setStatusError(null); setSubmitting(false); setPending(null); setStatus(null); }, [runId]);
  useEffect(() => {
    let read = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = (attempt = 0) => {
      clearTimeout(timer);
      const id = ++read;
      void call("runCommandStatus", { runId }).then(result => {
        if (id !== read) return;
        if (!result.ok && result.error.code === "busy" && attempt < 3) {
          timer = setTimeout(() => refresh(attempt + 1), 250);
          return;
        }
        setStatusError(result.ok ? null : { message: result.error.message, retry: result.error.code === "busy", untrusted: result.error.code === "disabled-untrusted" });
        if (result.ok) setStatus(result.status);
        else if (result.error.code !== "busy") setStatus(null);
      }, reason => { if (id === read) setStatusError({ message: reason instanceof Error ? reason.message : String(reason) }); });
    };
    refresh();
    const dispose = onChanged(() => refresh());
    return () => { read++; clearTimeout(timer); dispose(); };
  }, [runId, statusRetry]);
  useEffect(() => {
    if (!open) return;
    const outside = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) { setOpen(false); trigger.current?.focus(); } };
    document.addEventListener("click", outside, true);
    return () => document.removeEventListener("click", outside, true);
  }, [open]);
  const load = async (attempt = 0) => {
    clearTimeout(menuTimer.current);
    menuTimer.current = undefined;
    const id = ++request.current;
    setLoading(true); setReadError(null);
    try {
      const result = await call("runCommandMenu", { runId });
      if (id !== request.current) return;
      if (!result.ok && result.error.code === "busy" && attempt < 3) {
        menuTimer.current = setTimeout(() => { void load(attempt + 1); }, 250);
        return;
      }
      if (result.ok) setMenu(result.menu); else setReadError(result.error.message);
    } catch (reason) { if (id === request.current) setReadError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (id === request.current && !menuTimer.current) setLoading(false); }
  };
  useEffect(() => {
    if (!open) return;
    const dispose = onChanged(() => { void load(); });
    return () => { request.current++; clearTimeout(menuTimer.current); dispose(); };
  }, [open, runId]);
  const propose = async (commandId: string) => {
    if (ended || !menu?.revision || inFlight.current) return;
    popup.current?.focus();
    inFlight.current = true; setSubmitting(true); setError(null);
    const id = proposal.current;
    const operationId = crypto.randomUUID();
    try {
      const result = await call("proposeRunCommand", { runId, commandId, expectedRevision: menu.revision, operationId });
      if (id !== proposal.current) return;
      if (result.ok) { setPending(operationId); setOpen(false); trigger.current?.focus(); } else setError(result.error.message);
    } catch (reason) { if (id === proposal.current) setError(reason instanceof Error ? reason.message : String(reason)); }
    finally { if (id === proposal.current) { inFlight.current = false; setSubmitting(false); } }
  };
  useEffect(() => { if (open) popup.current?.focus(); }, [open]);
  const waiting = pending !== null && status?.invocationId !== pending;
  useEffect(() => { if (pending !== null && status?.invocationId === pending) setPending(null); }, [pending, status]);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  return <div className="run-command" ref={root} onKeyDown={(event) => { if (event.key === "Escape" && open) { event.preventDefault(); close(); } }}>
    <button ref={trigger} type="button" className="btn sm" aria-haspopup="menu" aria-expanded={open} aria-disabled={ended || undefined} onClick={() => { if (ended) return; if (open) close(); else { setOpen(true); void load(); } }}><span className="run-command-icon" aria-hidden="true">▷</span> {t("runCommand.action")}</button>
    {ended && <span className="run-command-note">{runCommandRefusalText("ended")}</span>}
    {!ended && statusError && <span role={statusError.untrusted ? "status" : "alert"} className="run-command-note">{statusError.message} {statusError.retry && <button type="button" className="btn sm" onClick={() => setStatusRetry(value => value + 1)}>{t("runCommand.retry")}</button>}</span>}
    {error && <span role="alert" className="run-command-note">{error}</span>}
    <RunCommandStatusLine status={status} waiting={waiting} onActivity={onActivity} />
    {!ended && open && <div ref={popup} tabIndex={-1} className="run-command-menu" role="menu" aria-label={t("runCommand.menuTitle")} onKeyDown={(event) => {
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
      if (!items.length) return;
      event.preventDefault();
      const index = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = index < 0 ? (event.key === "ArrowDown" ? 0 : items.length - 1) : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    }}>
      <strong>{t("runCommand.menuTitle")}</strong><p>{t("runCommand.menuHint")}</p>
      {loading && !menu && <div role="status">{t("runCommand.loading")}</div>}
      {readError && <div role="alert">{readError} <button type="button" className="btn sm" onClick={() => { popup.current?.focus(); void load(); }}>{t("runCommand.retry")}</button></div>}
      {menu && <>
        {menu.state !== "ready" && <div role="status">{runCommandRefusalText(menu.state)}</div>}
        {!menu.commands.length && menu.state === "ready" && <div>{t("runCommand.empty")}</div>}
        {menu.commands.map((command) => <button type="button" role="menuitem" key={command.id} className="run-command-item" disabled={!!readError || menu.state !== "ready" || !menu.revision || !!menu.busy || submitting || waiting || status?.state === "pending-approval"} onClick={() => void propose(command.id)}><strong title={command.name}>{command.name}{menu.busy?.commandId === command.id && status?.state !== "pending-approval" && ` · ${t("runCommand.running")}`}</strong><code title={command.line}>{command.line}</code></button>)}
      </>}
      {manage && <button type="button" role="menuitem" className="run-command-manage" onClick={() => { close(); manage(); }}>{t("runCommand.manage")}</button>}
    </div>}
  </div>;
}
