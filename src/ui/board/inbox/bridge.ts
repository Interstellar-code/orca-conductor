import { useSyncExternalStore } from "react";
import type { BoardInboxCommand } from "../../../shared/board-inbox";
import type { InboxActions } from "../../../shared/inbox-actions";
import { orca } from "../../orca";

let waiting = 0;
const listeners = new Set<() => void>();
function signal(change: number) {
  waiting += change;
  for (const listener of listeners) listener();
}
export function useAwaitingReview() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }, () => waiting > 0);
}

export async function request<T>(command: BoardInboxCommand): Promise<T> {
  if (command.action === "checkAdd" || command.action === "checkSend") {
    return orca().plugin.request<T>("api.boardInbox", command);
  }
  signal(1);
  try {
    const result = orca().plugin.request<T>("api.boardInbox", command, { timeoutMs: 120_000 });
    // The dashboard also fetches on mount. A failed navigation never implies consent.
    void orca().plugin.request("api.openConductorPanel", {}).catch(() => undefined);
    return await result;
  } finally { signal(-1); }
}

export const boardInboxActions: InboxActions = {
  enabled: true,
  resetIssueChoice: true,
  // The worker verifies its durable storage before dispatch; no frame storage is required.
  storageReady: () => true,
  add: ({ projectId }, fields, target) => request({ action: "add", projectId, fields, target }),
  discardAdd: ({ projectId }, attemptId) => request({ action: "discardAdd", projectId, attemptId }),
  setAsideSend: ({ projectId }, batchId) => request({ action: "setAsideSend", projectId, batchId }),
  checkAdd: ({ projectId }) => request({ action: "checkAdd", projectId }),
  resume: ({ projectId }, requestId) => request({ action: "resume", projectId, requestId }),
  send: ({ projectId }, target, numbers) => request({ action: "send", projectId, target, numbers: [...numbers] }),
  checkSend: ({ projectId }) => request({ action: "checkSend", projectId }),
  acknowledgeSend: async ({ projectId }, batchId) => {
    if (!batchId) throw new Error("Check the current Send results before acknowledging them.");
    return request({ action: "acknowledgeSend", projectId, batchId });
  },
  sweep: ({ projectId }) => request({ action: "sweep", projectId }),
};
