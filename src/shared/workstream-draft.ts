import { z } from "zod";
import { workstreamIdSchema } from "./factory-settings";
import { DraftFlowSchema } from "./workstream-flow";

const sessionId = z.uuid();
const projectId = z.string().min(1);
export const workstreamDraftSchema = z.strictObject({
  sessionId, id: workstreamIdSchema, baseDigest: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  originalName: z.string().max(80), flow: DraftFlowSchema,
});
export const workstreamDraftRequest = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("read"), projectId }),
  z.strictObject({ action: z.literal("store"), projectId, draft: workstreamDraftSchema }),
  z.strictObject({ action: z.literal("discard"), projectId, sessionId }),
]);
export type WorkstreamDraft = z.infer<typeof workstreamDraftSchema>;
export type WorkstreamDraftRequest = z.infer<typeof workstreamDraftRequest>;
