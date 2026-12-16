import { z } from "zod";
import { DEFAULT_REWORK_LIMIT, reworkLimitSchema } from "./item-flow";
import { KEEP_AT_LEAST_DEFAULT, KEEP_AT_LEAST_MAX, KEEP_AT_LEAST_MIN, KEEP_DAYS_MAX, KEEP_DAYS_MIN } from "./retention";
import { EFFORTS } from "./team";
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

export const M5_SETTINGS_KEYS = [
  "agents", "fallbacks", "onLimit", "capacity", "quietHours", "stallWatch", "digest", "notifications", "skills",
] as const;

const agentId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/);
const modelId = z.string().regex(/^\S{1,120}$/);
const modelKey = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}:\S{1,120}$/);
const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const smallCapacity = z.int().min(0).max(6);

const agentSettings = z.strictObject({
  on: z.boolean().default(true),
  models: z.array(modelId).max(50).default(() => []),
  defaultEffort: z.enum(EFFORTS).nullable().default(null),
  atOnce: smallCapacity.nullable().default(null),
  limitPhrases: z.array(z.string().min(6).max(120)).max(20).superRefine((phrases, ctx) => {
    const seen = new Set<string>();
    for (const [index, phrase] of phrases.entries()) {
      const key = phrase.toLowerCase();
      if (seen.has(key)) ctx.addIssue({ code: "custom", path: [index], message: "Limit phrases must be unique." });
      seen.add(key);
    }
  }).default(() => []),
});

const fallbacks = z.record(modelKey, z.array(modelKey).max(2)).superRefine((chains, ctx) => {
  const keys = Object.keys(chains);
  if (keys.length > 50) ctx.addIssue({ code: "custom", message: "At most 50 fallback chains are allowed." });
  for (const key of keys) {
    const seen = new Set([key]);
    for (const [index, candidate] of chains[key].entries()) {
      if (seen.has(candidate)) ctx.addIssue({ code: "custom", path: [key, index], message: "A fallback chain cannot repeat a model or include its own model." });
      seen.add(candidate);
    }
  }
});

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
  agents: z.record(agentId, agentSettings).default(() => ({})),
  fallbacks: fallbacks.default(() => ({})),
  onLimit: z.strictObject({
    policy: z.enum(["switch", "wait-or-switch", "ask"]).default("wait-or-switch"),
    waitMaxMinutes: z.int().min(1).max(240).default(30),
  }).prefault({}),
  capacity: z.strictObject({
    itemsInFlight: z.int().min(1).max(12).default(6),
    perWorkstream: z.record(workstreamIdSchema, smallCapacity).default(() => ({})),
  }).prefault({}),
  quietHours: z.strictObject({
    enabled: z.boolean().default(false),
    from: localTime.default("22:00"),
    to: localTime.default("07:00"),
  }).refine(({ from, to }) => from !== to, { path: ["to"], message: "Quiet hours must end at a different time from their start." }).prefault({}),
  stallWatch: z.strictObject({
    enabled: z.boolean().default(true),
    silentMinutes: z.int().min(5).max(240).default(15),
    maxNudges: z.int().min(1).max(5).default(2),
  }).prefault({}),
  digest: z.strictObject({
    enabled: z.boolean().default(true),
    at: localTime.default("18:00"),
  }).prefault({}),
  notifications: z.strictObject({
    gateWaits: z.boolean().default(true),
    escalations: z.boolean().default(true),
    limits: z.boolean().default(true),
    escalationIssueComment: z.boolean().default(false),
    duringQuietHours: z.enum(["hold", "send"]).default("hold"),
  }).prefault({}),
  skills: z.strictObject({
    stageCheck: z.enum(["warn", "escalate"]).default("escalate"),
  }).prefault({}),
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
