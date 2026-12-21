import { useState } from "react";
import type { DecisionsQuery } from "../../shared/views";
import { decisions } from "../board/jev/data";
import { t } from "../i18n";
import { Banner, Button } from "../kit";
import { call } from "../orca";
import { usePolled } from "./use-polled";

export function JevLine({ scope }: { scope: DecisionsQuery["scope"] }) {
  const { value, error, retry } = usePolled(JSON.stringify(scope), () => decisions({ scope, outcome: "decided", limit: 1 }), 15000);
  const [opening, setOpening] = useState(false);
  const [failed, setFailed] = useState(false);
  if (error) return <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{t("board.jev.unknown")}</Banner>;
  if (!value) return null;
  const projectId = "projectId" in scope ? scope.projectId : value.rows[0]?.projectId;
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
    {!!value.unreadableProjects?.length && <Banner tone="warn" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{t("board.jev.partial")}</Banner>}
    {value.total > 0 && <button className="card click small" type="button" disabled={opening || !projectId} onClick={open}
      style={{ textAlign: "start", color: "var(--c-brief)" }}>{t("panel.jev.today", { count: value.counts.decided })}</button>}
    {failed && <Banner tone="error">{t("panel.jev.openError")}</Banner>}
  </>;
}
