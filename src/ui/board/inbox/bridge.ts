import type { BoardInboxCommand } from "../../../shared/board-inbox";
import type { InboxActions } from "../../../shared/inbox-actions";
import { orca } from "../../orca";

export function request<T>(command: BoardInboxCommand): Promise<T> {
  return orca().plugin.request<T>("api.boardInbox", command, { timeoutMs: 120_000 });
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
