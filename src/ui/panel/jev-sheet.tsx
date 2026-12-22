import { createContext, useContext, useState, type ComponentType } from "react";
import type { SettingsPatch } from "../../shared/board-settings";
import { toJson } from "../../shared/json";
import { useJev } from "../board/jev/use-jev";
import { DashboardSetup } from "../board/settings/sections/decisions/api-sheet";
import { t } from "../i18n";
import { Banner, Button } from "../kit";
import { orca } from "../orca";

// Test harnesses can inject a fixture setup component; installed panels mount SidebarJevSetup.
export const VerifiedSetup = createContext<ComponentType<{ close(): void }> | null>(null);

export function SidebarJevSetup({ projectId, close }: { projectId: string; close(): void }) {
  async function propose(patches: SettingsPatch[]): Promise<boolean> {
    const reply = await orca().plugin.request<{ ok?: boolean }>("api.jevSaveSettings", toJson({ projectId, patches }));
    return reply?.ok === true;
  }
  return <DashboardSetup projectId={projectId} propose={propose} close={close} />;
}

export function JevSheet({ projectId, history }: { projectId: string; history: boolean }) {
  const Setup = useContext(VerifiedSetup);
  const { status, error, retry } = useJev(projectId);
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  if (error && !open) return <Banner tone="error" action={<Button size="sm" onClick={retry}>{t("app.retry")}</Button>}>{t("board.jev.error")}</Banner>;
  if (!open && !Setup && !history && !status?.blocked && !status?.keySaved && (!status?.model || status.model === "rules")) return null;
  return <div className="panel-jev">
    <Button size="sm" onClick={() => setOpen(true)}>{t("panel.jev.setup")}</Button>
    {open && (Setup ? <Setup close={close} /> : <SidebarJevSetup projectId={projectId} close={close} />)}
  </div>;
}
