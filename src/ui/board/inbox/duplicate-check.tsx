import { useRef, useState } from "react";
import { hasJevRouteLabel, type BoardInboxItem } from "../../../shared/board-views";
import type { DecisionsQuery } from "../../../shared/views";
import { t } from "../../i18n";
import { Banner, Button } from "../../kit";
import { orca } from "../../orca";
import { usePolled } from "../../panel/use-polled";
import { boardInboxItems, duplicateAnswer } from "../jev/data";
import { BOARD_SETUP_AUTHORIZED } from "../jev/model";
import { JevChips } from "./jev-chips";

function DuplicateCheck({ item, sidebar, refresh }: { item: BoardInboxItem; sidebar: boolean; refresh(): void }) {
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [answered, setAnswered] = useState<number>();
  const { duplicate, revision, itemId } = item;
  if (!duplicate || revision === null) return null;
  const phase = duplicate.review?.phase;
  const direct = sidebar || BOARD_SETUP_AUTHORIZED;
  const answer = async (ofRef?: string) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError(undefined);
    try {
      if (!direct) {
        await orca().plugin.request("api.openConductorPanel", {});
        return;
      }
      const reply = await duplicateAnswer({ itemId, expectedRevision: revision,
        ...(ofRef ? { answer: "duplicate", ofRef } : { answer: "not-a-duplicate" }) });
      if (reply.ok) setAnswered(revision);
      else setError(t("board.jev.ownerRefused", { error: reply.error }));
    } catch {
      setError(t(direct ? "board.jev.transport" : "board.jev.openError"));
    } finally {
      if (direct) refresh();
      lock.current = false;
      setBusy(false);
    }
  };
  if (answered === revision) return null;
  return <div className="inbox-duplicate stack small">
    {!duplicate.candidates.length && <span>{t("board.jev.duplicate")}</span>}
    {duplicate.candidates.map(ref => <div key={ref} className="row wrap">
      <span>{t("board.jev.same", { ref })}</span>
      {direct && item.issueNumber !== null && <Button size="sm" disabled={busy} onClick={() => answer(ref)}>{t("board.jev.close", { ref })}</Button>}
    </div>)}
    {phase === "failed" && <Banner tone="error">{t("board.jev.closeFailed")}</Banner>}
    {phase === "reserved" && <span role="status">{t("board.jev.closing")}</span>}
    {error && <span role="alert">{error}</span>}
    {!direct && <span>{t("board.jev.duplicateSidebar")}</span>}
    <div><Button size="sm" disabled={busy} onClick={() => answer()}>{t(direct ? "board.jev.release" : "board.jev.open")}</Button></div>
  </div>;
}

export function InboxReviews({ scope, sidebar = false }: { scope: DecisionsQuery["scope"]; sidebar?: boolean }) {
  const { value, error, retry } = usePolled(JSON.stringify(scope), () => boardInboxItems(scope), 15000);
  if (error) return <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{t("board.jev.inboxError")}</Banner>;
  const rows = value?.rows.filter(row => row.flow?.awaiting.code === "duplicate-suspected" || (!sidebar && hasJevRouteLabel(row.route)));
  if (!rows?.length) return null;
  return <ul className="stack inbox-issues">{rows.map(item => <li className="stack inbox-issue" key={`${item.projectId}:${item.itemId}`} style={{ minWidth: 0, overflowWrap: "anywhere" }}>
    <strong className="ellipsis" title={item.title}>{item.label} · {item.title}</strong>
    {item.flow?.awaiting.code === "duplicate-suspected"
      ? <DuplicateCheck item={item} sidebar={sidebar} refresh={retry} />
      : !sidebar && item.route && <JevChips route={item.route} />}
  </li>)}</ul>;
}
