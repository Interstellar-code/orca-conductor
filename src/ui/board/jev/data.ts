import type { DecisionsQuery } from "../../../shared/views";
import type { Api } from "../../../worker/api";
import type { OwnerApi } from "../../../worker/approval-grants";
import type { JevOwnerReply } from "../../../worker/jev";
import { call, callOwner } from "../../orca";

export const jevStatus = (projectId: string) => call("jevStatus", { projectId });
export const jevModels = () => call("jevModels");
export const decisions = (query: DecisionsQuery) => call("decisions", query);
export const boardInboxItems = (scope: DecisionsQuery["scope"]) => call("boardInboxItems", scope);
type ReadReply<K extends keyof Api> = Awaited<ReturnType<Api[K]>>;
export type JevStatus = Exclude<ReadReply<"jevStatus">, { kind: "unavailable" }>;
export type JevModels = ReadReply<"jevModels">;

type ActionInput<K extends keyof OwnerApi> = Omit<Parameters<OwnerApi[K]>[0], "operationId">;

export const undoJevDecision = (input: ActionInput<"undoJevDecision">) =>
  callOwner("undoJevDecision", { ...input, operationId: crypto.randomUUID() });
export const duplicateAnswer = (input: ActionInput<"duplicateAnswer">) =>
  callOwner("duplicateAnswer", { ...input, operationId: crypto.randomUUID() });

export type SetupReply = JevOwnerReply | { refusal: "GRANT_FORBIDDEN" | "GRANT_WRONG_SURFACE" | "refused" | "transport" };

// Neither transport diagnostics nor raw refusal text may reach the key form.
async function setup(request: ReturnType<OwnerApi["jevSetKey"]>): Promise<SetupReply> {
  try {
    const reply = await request;
    if ("result" in reply) return reply;
    if (!reply.ok && (reply.code === "GRANT_FORBIDDEN" || reply.code === "GRANT_WRONG_SURFACE")) {
      return { refusal: reply.code };
    }
    return { refusal: "refused" };
  } catch {
    return { refusal: "transport" };
  }
}

const operation = (projectId: string) => ({ projectId, operationId: crypto.randomUUID() });
export const jevSetKey = (projectId: string, key: string) => setup(callOwner("jevSetKey", { ...operation(projectId), key }));
export const jevRefreshModels = (projectId: string) => setup(callOwner("jevRefreshModels", operation(projectId)));
export const jevTest = (projectId: string, model: string) => setup(callOwner("jevTest", { ...operation(projectId), model }));
export const jevDisconnect = (projectId: string) => setup(callOwner("jevDisconnect", operation(projectId)));
export const jevRecover = (projectId: string, generation: string) => setup(callOwner("jevRecover", { ...operation(projectId), generation }));
