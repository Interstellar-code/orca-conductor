import { useLayoutEffect, useRef, useState } from "react";
import type { DecisionActivity, DecisionsQuery, DecisionView } from "../../../shared/views";
import type { UndoResult } from "../../../worker/decision-log";
import { t } from "../../i18n";
import { Badge, Banner, Button } from "../../kit";
import { usePolled } from "../../panel/use-polled";
import { agoText } from "../../run/common";
import { decisions, undoJevDecision } from "../jev/data";
import { BOARD_SETUP_AUTHORIZED, scoreText, undoVisible } from "../jev/model";
import { useJev } from "../jev/use-jev";

export function DecisionRow({ row, now, refresh, openPanel, opening }: {
  row: DecisionView; now: number; refresh(): void; openPanel?: () => void; opening?: boolean;
}) {
  return <article className="card stack small" style={{ minWidth: 0, overflowWrap: "anywhere" }}>
    <div className="row wrap">
      <strong className="ellipsis grow" title={row.itemLabel} style={{ minWidth: 0 }}>{row.itemLabel}</strong>
      <span className="tiny muted">{agoText(row.at, now)}</span>
    </div>
    <div className="row wrap"><span>{row.pointLabel} · {row.answerText}</span>
      {row.score !== null && <Badge tone="var(--jev-ink)">{scoreText(row.score)}</Badge>}
    </div>
    <DecisionUndo row={row} refresh={refresh} openPanel={openPanel} opening={opening} />
  </article>;
}

export function DecisionUndo({ row, refresh, openPanel, opening, stale }: {
  row: { id: string; revision: number; undo: Pick<DecisionActivity, "state" | "message"> };
  refresh(): void; openPanel?: () => void; opening?: boolean; stale?: boolean;
}) {
  const busy = useRef(false);
  const controls = useRef<HTMLDivElement>(null);
  const status = useRef<HTMLSpanElement>(null);
  const restoreFocus = useRef(false);
  const [sending, setSending] = useState(false);
  const [answer, setResult] = useState<UndoResult | { kind: "refusal" | "transport"; message: string }>();
  const confirmed = answer?.kind === "ok" || answer?.kind === "ok-with-cleanup-pending";
  const message = answer?.message;
  const undo = async () => {
    if (busy.current) return;
    busy.current = true;
    restoreFocus.current = !!controls.current?.contains(document.activeElement);
    setSending(true);
    try {
      const reply = await undoJevDecision({ decisionId: row.id, expectedRevision: row.revision });
      setResult("kind" in reply ? reply : { kind: "refusal", message: t("board.jev.ownerRefused", { error: reply.error }) });
    } catch {
      setResult({ kind: "transport", message: t("board.jev.transport") });
    } finally {
      busy.current = false;
      setSending(false);
      refresh();
    }
  };
  const waiting = row.undo.state === "pending-not-reopened" || (answer?.kind === "pending-not-reopened" && row.undo.state === "available");
  const showUndo = undoVisible(row.undo) && !stale && !waiting && !confirmed && answer?.kind !== "final";
  useLayoutEffect(() => {
    if (!answer || showUndo || sending) return;
    if (restoreFocus.current && document.activeElement === document.body) status.current?.focus();
    restoreFocus.current = false;
  }, [answer, showUndo, sending]);
  return <>
    {message && <span ref={status} role="status" tabIndex={-1}>{message}</span>}
    {answer?.kind === "ok-with-cleanup-pending" && <Banner tone="warn">
      {[answer.workspaceId, answer.worktreePath, ...answer.failures].filter(Boolean).join(" · ")}
    </Banner>}
    {row.undo.message && !message?.startsWith(row.undo.message) && <span className="muted">{row.undo.message}</span>}
    {showUndo && <div className="row wrap" ref={controls}>
      {openPanel && !BOARD_SETUP_AUTHORIZED ? <><span>{t("board.jev.undoSidebar")}</span>
        <Button size="sm" disabled={opening} onClick={openPanel}>{t("board.jev.open")}</Button></>
        : <Button size="sm" disabled={sending} onClick={undo}>{t(sending ? "board.jev.undoing" : "board.jev.undo")}</Button>}
    </div>}
    {waiting && <div><Button size="sm" onClick={refresh}>{t("board.jev.refreshDecision")}</Button></div>}
  </>;
}

export function DecidedByJev({ scope, now, openPanel, opening }: {
  scope: DecisionsQuery["scope"]; now: number; openPanel(): void; opening: boolean;
}) {
  const { live } = useJev("projectId" in scope ? scope.projectId : undefined);
  const { value, error, retry } = usePolled(JSON.stringify(scope), () => decisions({ scope, outcome: "decided", limit: 2 }), 15000);
  if (error) return <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{t("board.jev.unknown")}</Banner>;
  if (!value) return null;
  const { rows, total, unreadableProjects } = value;
  if (!rows.length && !unreadableProjects?.length && !live) return null;
  return <section className="stack">
    {!!unreadableProjects?.length && <Banner tone="warn" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{t("board.jev.partial")}</Banner>}
    {rows.length ? <h3>{t("board.jev.list", { shown: rows.length, total })}</h3>
      : !unreadableProjects?.length && <span className="small muted">{t("board.jev.empty")}</span>}
    {rows.map(row => <DecisionRow key={row.id} row={row} now={now} refresh={retry} openPanel={openPanel} opening={opening} />)}
  </section>;
}
