import { z } from "zod";
import { targetSchema } from "./inbox-actions";
import { INTAKE_ISSUES_MAX, intakeAddFieldsSchema, intakeIssueNumberSchema, intakeRequestIdSchema } from "./intake";

const project = z.strictObject({ projectId: z.string().trim().min(1) });
export const boardInboxCommand = z.discriminatedUnion("action", [
  project.extend({ action: z.literal("add"), fields: intakeAddFieldsSchema, target: targetSchema.nullable() }),
  project.extend({ action: z.literal("resume"), requestId: intakeRequestIdSchema }),
  project.extend({ action: z.literal("send"), target: targetSchema, numbers: z.array(intakeIssueNumberSchema).min(1).max(INTAKE_ISSUES_MAX) }),
  project.extend({ action: z.literal("reviewDuplicate"), target: targetSchema, number: intakeIssueNumberSchema, original: intakeIssueNumberSchema, decision: z.enum(["dismiss", "close"]) }),
  project.extend({ action: z.literal("discardAdd"), attemptId: z.uuid() }),
  project.extend({ action: z.literal("setAsideSend"), batchId: z.uuid() }),
  project.extend({ action: z.literal("acknowledgeSend"), batchId: z.uuid() }),
  project.extend({ action: z.literal("checkAdd") }),
  project.extend({ action: z.literal("checkSend") }),
  project.extend({ action: z.literal("sweep") }),
]);
export type BoardInboxCommand = z.output<typeof boardInboxCommand>;

export type InboxMutation = Exclude<BoardInboxCommand, { action: "checkAdd" | "checkSend" }>;
export interface InboxReview {
  token: string;
  expiresAt: number;
  command: InboxMutation;
  root: string;
  revision: string;
  paused: boolean;
  repository: string | null;
  label: string;
  recovery: import("./inbox-actions").InboxAddState | import("./inbox-actions").InboxSendSummary | null;
}
