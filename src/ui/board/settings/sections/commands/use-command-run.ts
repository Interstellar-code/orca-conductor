import { useEffect, useState } from "react";
import type { CommandFailure, CommandRunStatus } from "../../../../../shared/board-views";
import { orca } from "../../../../orca";
import { usePolled } from "../../../../panel/use-polled";
import { t } from "../../../../i18n";

export function useCommandRun(projectId: string, refresh: () => void) {
  const [request, setRequest] = useState<{ id: string; requestId: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [completion, setCompletion] = useState<{ id: string; status: CommandRunStatus } | null>(null);
  const { value, retry, error: transport } = usePolled(request?.requestId ?? null, () =>
    orca().plugin.request<CommandRunStatus | CommandFailure>("api.commandRunStatus", { projectId, requestId: request!.requestId }), 2000);
  useEffect(() => {
    if (!request) return;
    window.addEventListener("focus", retry);
    return () => window.removeEventListener("focus", retry);
  }, [request, retry]);
  useEffect(() => {
    if (!request || !value) return;
    if ("error" in value && value.error.code === "busy") { setError(value.error.message); return; }
    if ("error" in value) setError(t("board.settings.commands.lost"));
    else if (value.state === "finished" || value.state === "refused") { setError(""); setCompletion({ id: request.id, status: value }); }
    else { setError(""); return; }
    setRequest(null);
    refresh();
  }, [request, value, refresh]);
  async function propose(id: string, revision: string) {
    if (sending || request) return;
    setSending(true);
    setError("");
    setCompletion(null);
    try {
      const answer = await orca().plugin.request<{ requestId: string } | CommandFailure>("api.requestCommandRun", { projectId, id, revision });
      if ("error" in answer) { setError(answer.error.message); refresh(); }
      else setRequest({ id, requestId: answer.requestId });
    } catch (reason) { setError(String(reason)); refresh(); }
    finally { setSending(false); }
  }
  async function cancel() {
    if (!request) return;
    try {
      const answer = await orca().plugin.request<{ ok: true } | CommandFailure>("api.cancelCommandRun", { projectId, requestId: request.requestId });
      if (!answer.ok) setError(answer.error.message);
    } catch (reason) { setError(String(reason)); }
    retry();
  }
  const running = value && "state" in value && value.state === "running";
  return { propose, cancel, busy: sending || !!request, pending: !!request && !running, running: running ? request?.id : null,
    completion, error: transport || error };
}
