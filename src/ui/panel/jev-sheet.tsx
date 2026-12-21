import { createContext, useContext, useState, type ComponentType } from "react";
import { useJev } from "../board/jev/use-jev";
import { ApiSheet } from "../board/settings/sections/decisions/api-sheet";
import { t } from "../i18n";
import { Banner, Button } from "../kit";

// Only the verified dashboard harness supplies a setup surface. Installed panels cannot verify setup.
export const VerifiedSetup = createContext<ComponentType<{ close(): void }> | null>(null);

export function JevSheet({ projectId, history }: { projectId: string; history: boolean }) {
  const Setup = useContext(VerifiedSetup);
  const { status, error, retry } = useJev(projectId);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  if (error && !open) return <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{t("board.jev.error")}</Banner>;
  if (!open && !Setup && !history && !status?.blocked && !status?.keySaved && (!status?.model || status.model === "rules")) return null;
  return <div className="panel-jev">
    <Button size="sm" onClick={() => setOpen(true)}>{t("panel.jev.setup")}</Button>
    {open && (Setup ? <Setup close={close} /> : <ApiSheet status={status} close={close}>
      <p>{t("board.jev.unavailable")}</p>
    </ApiSheet>)}
  </div>;
}
