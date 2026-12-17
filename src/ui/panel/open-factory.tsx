import { useState } from "react";
import { BOARD_TABS } from "../../shared/board-views";
import { t } from "../i18n";
import { Button } from "../kit";
import { call } from "../orca";

const labels = {
  activity: "overview.openActivity",
  teams: "sidebar.board.teams",
  archive: "sidebar.board.archive",
  inbox: "inbox.openBoard",
} as const;

export function OpenFactory({ projectId, tab, label }: { projectId: string | null; tab?: keyof typeof labels; label?: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const ready = tab ? BOARD_TABS.some(({ id }) => id === tab) : BOARD_TABS.length > 0;
  if (!ready && !tab) return null;
  const open = async () => {
    if (!projectId) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await call("openBoard", { projectId, ...(tab ? { route: { tab } } : {}) });
      if (!result.ok) setError(result.error.message);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally { setBusy(false); }
  };
  return <><Button disabled={busy || !projectId || !ready} variant={tab && tab !== "inbox" ? "ghost" : undefined}
    icon={tab === "inbox" ? "plus" : undefined} size="sm" onClick={() => void open()}>{label ?? t(tab ? labels[tab] : "sidebar.board.open")}</Button>
    {error && <span className="board-open-error" role="alert">{error}</span>}</>;
}
