import { z } from "zod";
import { DEFAULT_REWORK_LIMIT, reworkLimitSchema } from "./item-flow";
import { KEEP_AT_LEAST_DEFAULT, KEEP_AT_LEAST_MAX, KEEP_AT_LEAST_MIN, KEEP_DAYS_MAX, KEEP_DAYS_MIN } from "./retention";
import { WORK_ITEM_KINDS } from "./work-items";

export const workstreamIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
export const blockIdSchema = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const slug = z.string().regex(/^[a-z0-9][a-z0-9-]*$/);
const directoryPrefix = z.string().min(1).refine((value) =>
  !/^[a-z]:|[\\\0]/i.test(value) && value.replace(/\/$/, "").split("/").every((part) => part !== "" && part !== "." && part !== ".."),
  "Expected a repository-relative directory prefix.",
);

export const RoutingConditionSchema = z.strictObject({
  labels: z.array(z.string().trim().min(1)).min(1).max(10).optional(),
  kinds: z.array(z.enum(WORK_ITEM_KINDS)).min(1).max(3).optional(),
  filesUnder: z.array(directoryPrefix).min(1).max(10).optional(),
}).refine(({ labels, kinds, filesUnder }) => labels !== undefined || kinds !== undefined || filesUnder !== undefined, "At least one condition is required.");
export type RoutingCondition = z.infer<typeof RoutingConditionSchema>;

export const RoutingRuleSchema = z.strictObject({
  id: slug,
  when: RoutingConditionSchema,
  goesTo: z.strictObject({ workstream: workstreamIdSchema, block: blockIdSchema.nullable() }),
});
export type RoutingRule = z.infer<typeof RoutingRuleSchema>;

export function routingConditionKey({ labels, kinds, filesUnder }: RoutingCondition): string {
  const sorted = (values: string[] | undefined) => values && [...new Set(values)].sort();
  return JSON.stringify([
    sorted(labels?.map((label) => label.trim().toLowerCase())),
    sorted(kinds),
    sorted(filesUnder?.map((prefix) => prefix.replace(/\/$/, ""))),
  ]);
}

const defaultRules: RoutingRule[] = [
  { id: "bug-label", when: { labels: ["bug"] }, goesTo: { workstream: "support", block: null } },
  { id: "feature-label", when: { labels: ["feature", "enhancement"] }, goesTo: { workstream: "development", block: null } },
  { id: "docs-label", when: { labels: ["documentation"] }, goesTo: { workstream: "docs", block: null } },
  { id: "bug-kind", when: { kinds: ["bug"] }, goesTo: { workstream: "support", block: null } },
  { id: "feature-kind", when: { kinds: ["feature"] }, goesTo: { workstream: "development", block: null } },
];

const decisionPoints = {
  inject: { name: "Injection screen", fallback: "hold" },
  route: { name: "Inbox routing", fallback: "send-to-owner" },
  dupe: { name: "Duplicate check", fallback: "send-to-owner" },
  plancheck: { name: "Plan check", fallback: "send-to-owner" },
  exit: { name: "Stage exit", fallback: "team-lead" },
  cmdcheck: { name: "Command check", fallback: "send-to-owner" },
  uicheck: { name: "UI check", fallback: "send-to-owner" },
  docscheck: { name: "Docs check", fallback: "send-to-owner" },
  rolestart: { name: "Role start", fallback: "team-lead" },
  stuck: { name: "Stuck or out of credits", fallback: "escalate" },
  plan: { name: "Plan advice", fallback: null },
  review: { name: "Review verdict", fallback: null },
  order: { name: "Approvals order", fallback: null },
} as const;
export type DecisionPointId = keyof typeof decisionPoints;
export const DECISION_POINT_IDS = Object.keys(decisionPoints) as DecisionPointId[];
const fallbackSchema = z.enum(["send-to-owner", "team-lead", "escalate", "hold"]);
export type DecisionFallback = z.infer<typeof fallbackSchema>;
export interface ResolvedDecisionPoint { id: DecisionPointId; name: string; fallback: DecisionFallback | null }

const decisionsSchema = z.partialRecord(z.enum(DECISION_POINT_IDS), z.strictObject({ fallback: fallbackSchema.optional() }))
  .superRefine((overrides, ctx) => {
    for (const id of DECISION_POINT_IDS) {
      const fallback = overrides[id]?.fallback;
      if (fallback === undefined) continue;
      if (decisionPoints[id].fallback === null || (id === "rolestart" && fallback !== "team-lead" && fallback !== "hold")
        || (fallback === "team-lead" && id !== "exit" && id !== "rolestart")) {
        ctx.addIssue({ code: "custom", path: [id, "fallback"], message: "Fallback is not available for this decision point." });
      }
    }
  });

export const commandLineSchema = z.string().max(2000).refine((value) => value.trim().length > 0, "Command must not be blank.");
const commandSchema = z.strictObject({
  id: slug,
  name: z.string().trim().min(1).max(60),
  line: commandLineSchema,
  timeoutMinutes: z.int().min(1).max(120).default(10),
  scope: workstreamIdSchema.nullable().default(null),
});
export type FactoryCommand = z.infer<typeof commandSchema>;

function uniqueIds(rows: readonly { id: string }[]): boolean {
  const seen = new Set<string>();
  for (const { id } of rows) {
    if (seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

export const FactorySettingsSchema = z.strictObject({
  version: z.literal(1),
  intake: z.strictObject({
    github: z.strictObject({
      enabled: z.boolean().default(true),
      label: z.string().min(1).max(50).default("factory"),
      repository: z.string().regex(/^[a-z0-9-]+\/[a-z0-9_.-]+$/i).nullable().default(null),
    }).prefault({}),
    sweepMinutes: z.int().min(1).max(60).default(5),
    manual: z.strictObject({ enabled: z.boolean().default(true) }).prefault({}),
  }).prefault({}),
  routing: z.strictObject({
    rules: z.array(RoutingRuleSchema).refine(uniqueIds, "Routing rule ids must be unique.").prefault(defaultRules),
  }).prefault({}),
  gates: z.strictObject({
    planApproval: z.boolean().default(true),
    reworkLimit: reworkLimitSchema.default(DEFAULT_REWORK_LIMIT),
    escalateAfterHours: z.int().min(1).max(168).default(4),
    runReleaseStage: z.boolean().default(false),
  }).prefault({}),
  archive: z.strictObject({
    keepDays: z.int().min(KEEP_DAYS_MIN).max(KEEP_DAYS_MAX).nullable().default(null),
    keepAtLeast: z.int().min(KEEP_AT_LEAST_MIN).max(KEEP_AT_LEAST_MAX).default(KEEP_AT_LEAST_DEFAULT),
  }).prefault({}),
  decisions: decisionsSchema.default(() => ({})),
  commands: z.array(commandSchema).refine(uniqueIds, "Command ids must be unique.").default(() => []),
});
export type FactorySettings = z.infer<typeof FactorySettingsSchema>;

export function defaultFactorySettings(): FactorySettings {
  return FactorySettingsSchema.parse({ version: 1 });
}

export function resolveDecisionPoints(settings: FactorySettings): ResolvedDecisionPoint[] {
  return DECISION_POINT_IDS.map((id) => ({
    id,
    name: decisionPoints[id].name,
    fallback: settings.decisions[id]?.fallback ?? decisionPoints[id].fallback,
  }));
}

export function resolveCommand(commands: readonly FactoryCommand[], id: string | undefined, workstream: string): FactoryCommand | undefined {
  return id ? commands.find((command) => command.id === id && (command.scope === null || command.scope === workstream)) : undefined;
}
