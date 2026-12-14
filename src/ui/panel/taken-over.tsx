import { useContext, useRef, useState } from "react";
import type { TakenOverRow } from "../../shared/board-views";
import { t } from "../i18n";
import { Banner, Button } from "../kit";
import { call, callOwner } from "../orca";
import { selectorOf, type PanelScope } from "./tabs";
import { ScopeLease, usePolled } from "./use-polled";

export function TakenOver({ scope, owner, refresh }: { scope: PanelScope; owner: boolean; refresh?: () => void }) {
  const selector = selectorOf(scope);
  const lease = useContext(ScopeLease);
  const [confirm, setConfirm] = useState<string>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [notice, setNotice] = useState<{ error: boolean; text: string }>();
  const { value, error, retry } = usePolled(selector ? JSON.stringify(selector) : null, async () => {
    const current = selector!;
    const view = await call("boardTakenOver", current);
    if (view.scope.allProjects !== ("allProjects" in current) || view.scope.projectId !== ("projectId" in current ? current.projectId : null)) {
      throw new Error(t("approvals.incomplete"));
    }
    return view;
  }, 15_000);

  const returnWork = async (row: TakenOverRow) => {
    if (inFlight.current || lease?.aborted) return;
    inFlight.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      const result = await callOwner("returnToFactory", { projectId: row.projectId, itemId: row.itemId, seq: row.seq });
      if (lease?.aborted) return;
      setNotice(result.ok ? { error: false, text: t(result.lands === "block" ? "approvals.parked.returnedBlock" : "approvals.parked.returnedInbox") }
        : { error: true, text: result.error });
    } catch {
      if (!lease?.aborted) setNotice({ error: true, text: t("approvals.unknownOutcome") });
    } finally {
      inFlight.current = false;
      setBusy(false);
      if (!lease?.aborted) { setConfirm(undefined); retry(); refresh?.(); }
    }
  };

  if (!value?.rows.length && !notice && !error) return null;
  const openWorktree = async (path: string, workspaceId: string | null) => {
    if (lease?.aborted) return;
    try {
      const result = await call("openWorktree", { path, workspaceId: workspaceId ?? undefined });
      if (!result.ok && !lease?.aborted) setNotice({ error: true, text: t("approvals.takeOver.openFailed", { error: result.error }) });
    } catch (error) {
      if (!lease?.aborted) setNotice({ error: true, text: t("approvals.takeOver.openFailed", { error: error instanceof Error ? error.message : String(error) }) });
    }
  };

  return <section className="stack" aria-label={t("approvals.parked.heading")}>
    <h3>{t("approvals.parked.heading")}</h3>
    {notice && <Banner tone={notice.error ? "error" : "info"}>{notice.text}</Banner>}
    {error && <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{error}</Banner>}
    {value && !value.rows.length && !error && <p className="small muted">{t("approvals.parked.empty")}</p>}
    {value?.rows.map((row) => {
      const title = `${row.label} ${row.title}`;
      const key = `${row.projectId}:${row.itemId}:${row.seq}`;
      return <article className="card stack" key={key} aria-label={title}>
        <strong>{title}</strong>
        <span className="small muted">{row.workstream}{row.block ? ` · ${row.block}` : ""} · {row.parkedBy === "stopped" ? t("approvals.parked.stopped") : t("approvals.parked.takenOver")}</span>
        {row.worktreePath && <code className="small muted" title={row.worktreePath}>{row.worktreePath}</code>}
        {!row.canReturn && row.why && <span className="small muted">{row.why}</span>}
        {!owner ? <span className="small muted">{t("approvals.parked.sidebarOnly")}</span> : <>
          <div className="row wrap">
            {row.worktreePath && <Button size="sm" onClick={() => void openWorktree(row.worktreePath!, row.workspaceId)}>{t("approvals.takeOver.openEditor")}</Button>}
            <Button size="sm" disabled={!row.canReturn || busy || confirm === key} onClick={() => setConfirm(key)}>{t("approvals.parked.return")}</Button>
          </div>
          {confirm === key && <div role="group" aria-label={t("approvals.parked.confirm", { title })}>
            <Banner tone="warn"><div className="stack"><span>{t("approvals.parked.confirm", { title })}</span>
              <span>{t(row.lands === "block" ? "approvals.parked.willReturnBlock" : "approvals.parked.willReturnInbox")}</span>
              <div className="row wrap"><Button size="sm" variant="danger" disabled={busy || !row.canReturn} onClick={() => void returnWork(row)}>{t("approvals.parked.confirmButton")}</Button>
                <Button size="sm" disabled={busy} onClick={() => setConfirm(undefined)}>{t("approvals.actions.cancel")}</Button></div>
            </div></Banner>
          </div>}
        </>}
      </article>;
    })}
  </section>;
}
