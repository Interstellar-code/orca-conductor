import { useRef, useState } from "react";
import { UNDO_WINDOW_MS } from "../../shared/decision-log";
import { DecisionRow } from "../board/approvals/decided-by-jev";
import { BOARD_SETUP_AUTHORIZED, undoVisible } from "../board/jev/model";
import { JevSheet } from "./jev-sheet";
import type { DecisionsQuery } from "../../shared/views";
import { decisions } from "../board/jev/data";
import { t } from "../i18n";
import { Banner, Button } from "../kit";
import { call } from "../orca";
import { usePolled } from "./use-polled";

export function JevLine({ scope, now }: { scope: DecisionsQuery["scope"]; now: number }) {
  const shown = useRef(new Set<string>());
  const { value, error, retry } = usePolled(JSON.stringify(scope), async signal => {
    const query = { scope, outcome: "decided", limit: 100, since: new Date(Date.now() - UNDO_WINDOW_MS).toISOString() } as const;
    const first = await decisions(query);
    let partial = !!first.unreadableProjects?.length;
    let before = first.nextBefore;
    let interrupted = false;
    while (before && !signal.aborted && !BOARD_SETUP_AUTHORIZED) {
      try {
        const page = await decisions({ ...query, before });
        first.rows.push(...page.rows);
        partial ||= !!page.unreadableProjects?.length;
        before = page.nextBefore;
      } catch {
        interrupted = true;
        break;
      }
    }
    const rows = first.rows.filter(row => {
      if (!signal.aborted && (undoVisible(row.undo) || row.undo.state === "pending-not-reopened")) shown.current.add(row.id);
      return shown.current.has(row.id);
    });
    return { ...first, rows, partial, interrupted, projectId: first.rows[0]?.projectId };
  }, 15000);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  if (error) return <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{t("board.jev.unknown")}</Banner>;
  if (!value) return null;
  const projectId = "projectId" in scope ? scope.projectId : value.projectId;
  async function open() {
    if (!projectId) return;
    setOpening(true);
    setFailed(false);
    try {
      const reply = await call("openBoard", { projectId, route: { tab: "approvals" } });
      setFailed(!reply.ok);
    } catch { setFailed(true); }
    finally { setOpening(false); }
  }
  return <>
    {value.partial && <Banner tone="warn" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{t("board.jev.partial")}</Banner>}
    {value.interrupted && <Banner tone="warn" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{t("board.jev.moreError")}</Banner>}
    {value.total > 0 && <button className="card click small" type="button" disabled={opening || !projectId} onClick={open}
      style={{ textAlign: "start", color: "var(--c-brief)" }}>{t("panel.jev.today", { count: value.counts.decided })}</button>}
    {failed && <Banner tone="error">{t("panel.jev.openError")}</Banner>}
    {!BOARD_SETUP_AUTHORIZED && value.rows.map(row => <DecisionRow key={row.id} row={row} now={now} refresh={retry} />)}
    {"projectId" in scope && <JevSheet projectId={scope.projectId} history={value.total > 0} />}
  </>;
}
