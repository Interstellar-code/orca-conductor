import { useState } from "react";
import { BOARD_TABS } from "../../shared/board-views";
import { t } from "../i18n";
import { Button } from "../kit";
import { call } from "../orca";

const labels = {
  activity: "overview.openActivity",
  teams: "sidebar.board.teams",
  archive: "sidebar.board.archive",
} as const;

export function OpenFactory({ projectId, tab }: { projectId: string | null; tab?: keyof typeof labels }) {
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
  return <><Button disabled={busy || !projectId || !ready} variant={tab ? "ghost" : undefined} size="sm"
    onClick={() => void open()}>{t(tab ? labels[tab] : "sidebar.board.open")}</Button>
    {error && <span className="board-open-error" role="alert">{error}</span>}</>;
}
