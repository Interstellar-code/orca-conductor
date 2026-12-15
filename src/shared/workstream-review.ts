import { z } from "zod";
import { workstreamIdSchema } from "./factory-settings";
import type { WorkstreamImpact } from "./workstream-impact";
import { FlowSchema } from "./workstream-flow";

const common = {
  projectId: z.string().min(1), id: workstreamIdSchema, operationId: z.uuid(),
  expect: z.string().regex(/^sha256:[a-f0-9]{64}$/),
};
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const workstreamProposal = z.discriminatedUnion("kind", [
  z.strictObject({ ...common, kind: z.literal("save"), baseDigest: digest.nullable(), flow: FlowSchema }),
  z.strictObject({ ...common, kind: z.literal("delete"), baseDigest: digest }),
]);
export type WorkstreamProposal = z.infer<typeof workstreamProposal>;
export type WorkstreamReview = {
  command: WorkstreamProposal;
  root: string;
  name: string;
  file: string;
  impact: WorkstreamImpact;
  token: string;
  expiresAt: number;
};
