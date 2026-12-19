import { runCommandStatusText, type RunCommandStatus } from "../../shared/run-command";
import { t } from "../i18n";

export function RunCommandStatusLine({ status, waiting, onActivity }: { status: RunCommandStatus | null; waiting: boolean; onActivity?: () => void }) {
  if (!waiting && !status) return null;
  const refusal = !waiting && status && ["refused", "held", "declined", "expired", "stale", "command-state-unavailable"].includes(status.state);
  return <span className="run-command-note run-command-status" role={refusal ? "alert" : "status"}>
    <span>{waiting ? runCommandStatusText({ state: "pending-approval" } as RunCommandStatus) : runCommandStatusText(status!)}</span>
    {!waiting && status?.resultEvent && status.state !== "running" && onActivity && <> <button type="button" className="r-link" onClick={onActivity}>{t("runCommand.activity")}</button></>}
  </span>;
}
