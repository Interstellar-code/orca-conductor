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

export const THRESHOLD_MIN = 0;
export const THRESHOLD_MAX = 1;
export const THRESHOLD_STEP = 0.05;

const decisionsSchema = z.partialRecord(z.enum(DECISION_POINT_IDS), z.strictObject({
  fallback: fallbackSchema.optional(),
  mode: z.enum(["off", "advise", "decide"]).optional(),
  threshold: z.number().min(THRESHOLD_MIN).max(THRESHOLD_MAX).optional(),
}))
  .superRefine((overrides, ctx) => {
    for (const id of DECISION_POINT_IDS) {
      const override = overrides[id];
      if (!override) continue;
      if (id === "inject" || id === "order") {
        for (const key of ["mode", "threshold"] as const) {
          if (key in override) ctx.addIssue({ code: "custom", path: [id, key], message: "Not available for this decision point." });
        }
      }
      const { fallback } = override;
      if (fallback === undefined) continue;
      if (decisionPoints[id].fallback === null || (id === "rolestart" && fallback !== "team-lead" && fallback !== "hold")
        || (fallback === "team-lead" && id !== "exit" && id !== "rolestart")) {
        ctx.addIssue({ code: "custom", path: [id, "fallback"], message: "Fallback is not available for this decision point." });
      }
    }
  });

export const commandLineSchema = z.string().max(2000).refine((value) => value.trim().length > 0, "Command must not be blank.");
export const commandSchema = z.strictObject({
  id: slug,
  name: z.string().trim().min(1).max(60),
  line: commandLineSchema,
  timeoutMinutes: z.int().min(1).max(120).default(10),
  scope: workstreamIdSchema.nullable().default(null),
  judge: z.enum(["exit", "exit-then-jev", "jev"]).optional(),
  resultFile: z.boolean().optional(),
});
export type FactoryCommand = z.infer<typeof commandSchema>;

export function resolveCommandOptions(command: FactoryCommand) {
  return { judge: command.judge ?? "exit", resultFile: command.resultFile ?? false } as const;
}

const tester = z.strictObject({
  id: z.string().regex(/\S/),
  kind: z.enum(["orca", "skill", "mcp", "command"]),
  on: z.boolean(),
}).refine(({ kind, id }) => kind !== "command" || slug.safeParse(id).success,
  { path: ["id"], message: "Expected a command id." });

const uitest = z.strictObject({
  app: z.strictObject({
    address: z.string().max(200).refine(value =>
      value === "" || (/^https?:\/\/[^/\\\s?#][^\s\\]*$/i.test(value) && URL.canParse(value)),
    "Expected an HTTP or HTTPS address.").optional(),
    start: z.union([z.literal(""), slug]).optional(),
    waitSeconds: z.int().min(10).max(300).optional(),
  }).optional(),
  testers: z.array(tester).max(8).optional(),
  evidence: z.strictObject({
    screenshots: z.enum(["steps", "failures", "end"]).optional(),
    recording: z.boolean().optional(),
    onApproval: z.boolean().optional(),
    jevReads: z.literal(false).optional(),
  }).optional(),
});

const jev = z.strictObject({
  enabled: z.boolean().optional(),
  model: z.string().refine(value => value.trim() !== "" && value.trim() !== "typesafe",
    "Expected a model name.").optional(),
}).refine(({ enabled, model }) => !enabled || model !== undefined,
  { path: ["model"], message: "Select a model before enabling decisions." });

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
    evidence: z.enum(["30", "90", "keep"]).optional(),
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
  uitest: uitest.optional(),
  jev: jev.optional(),
});
export type FactorySettings = z.infer<typeof FactorySettingsSchema>;

/** Read projection only: the document keeps absent and explicit defaults distinct. */
export function resolveM6Settings(settings: FactorySettings) {
  const { app, testers, evidence } = settings.uitest ?? {};
  const { enabled, model } = settings.jev ?? {};
  return {
    uitest: {
      app: { address: app?.address ?? "", start: app?.start ?? "", waitSeconds: app?.waitSeconds ?? 60 },
      testers: testers ?? [],
      evidence: {
        screenshots: evidence?.screenshots ?? "steps",
        recording: evidence?.recording ?? false,
        onApproval: evidence?.onApproval ?? true,
        jevReads: false,
      },
    },
    jev: { enabled: enabled === true && model?.trim() !== "rules", model },
    archive: { evidence: settings.archive.evidence ?? "keep" },
  } as const;
}

type FactoryRefIssue = { code: "unknown_command" | "out_of_scope"; path: string[]; id: string };

export function checkFactoryRefs(settings: FactorySettings): FactoryRefIssue[] {
  const issues: FactoryRefIssue[] = [];
  function check(id: string, path: string[]) {
    const command = settings.commands.find(command => command.id === id);
    if (command?.scope !== null) issues.push({ code: command ? "out_of_scope" : "unknown_command", path, id });
  }
  const start = settings.uitest?.app?.start;
  if (start) check(start, ["uitest", "app", "start"]);
  settings.uitest?.testers?.forEach(({ kind, id }, index) => {
    if (kind === "command") check(id, ["uitest", "testers", String(index), "id"]);
  });
  return issues;
}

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
