import { createHash } from "node:crypto";
import { z } from "zod";
import type {
  ApprovalAction, ApprovalCard, ApprovalCounts, ApprovalFilter, ApprovalLink, ApprovalsQuery, EscalationReason, MemberPlanRun,
} from "./views";
import type { FactoryEventAction } from "./work-items";

const id = z.string().min(1);
const timestamp = z.iso.datetime({ offset: true });
const digest = z.string().regex(/^sha256:[0-9a-f]{64}$/);
const visit = { itemId: id, blockId: id, visitAt: timestamp };
/**
 * `entry` picks the base commit of a later phase. Records written before 0.9.4 have none and match only a plan without one.
 * `workspaceId` is the workspace of the lead that asked. A record without one (no lead named, or a factory gate) starts from any workspace of the project.
 */
const planScopeSchema = z.strictObject({
  repo: id, planPath: id, phase: z.number().int().positive().nullable(), entry: id.nullable().optional(), workspaceId: id.optional(),
});
const gateScopeSchema = z.strictObject({ repo: id, ...visit });
const briefScopeSchema = z.strictObject({ repo: id, itemId: id.optional() });
const principalSchema = z.strictObject({ type: z.literal("owner"), via: z.enum(["panel", "cli"]), osUser: id });
const kickoffReceiptSchema = z.strictObject({ kind: z.literal("kickoff"), runId: id, at: timestamp });
const gateReceiptSchema = z.strictObject({ kind: z.literal("gate"), operationId: id, ...visit, at: timestamp });

export const APPROVAL_EVENT_ACTIONS = {
  you: ["approval-requested", "approval-granted", "approval-undone", "approval-revoked"],
  conductor: ["approval-used", "approval-refused", "approval-expired"],
} as const satisfies { you: readonly FactoryEventAction<"you">[]; conductor: readonly FactoryEventAction<"conductor">[] };

const common = {
  version: z.literal(1),
  id: z.string().regex(/^APR-[0-9a-f]{8}$/),
  principal: principalSchema,
  grantedAt: timestamp,
  status: z.enum(["granted", "used", "revoked"]),
  history: z.array(z.strictObject({
    at: timestamp,
    action: z.enum(["approval-granted", "approval-used", "approval-undone", "approval-revoked"]),
    by: z.enum(["owner", "conductor"]),
    note: z.string(),
  })).min(1),
  mac: z.string().regex(/^[0-9a-f]{64}$/),
};

export const ApprovalRecordSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common,
    kind: z.literal("plan"),
    authority: z.strictObject({ policy: z.literal("owner-v1"), allows: z.tuple([z.literal("start-plan")]) }),
    scope: planScopeSchema,
    planDigest: digest,
    expiresAt: timestamp,
    usedBy: kickoffReceiptSchema.nullable(),
    factoryGrant: z.strictObject(visit).optional(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("gate"),
    authority: z.strictObject({ policy: z.literal("owner-v1"), allows: z.tuple([z.literal("pass-gate")]) }),
    scope: gateScopeSchema,
    expiresAt: z.null(),
    usedBy: gateReceiptSchema.nullable(),
  }),
  z.strictObject({
    ...common,
    kind: z.literal("brief"),
    authority: z.strictObject({ policy: z.literal("owner-v1"), allows: z.tuple([z.literal("confirm-brief")]) }),
    scope: briefScopeSchema,
    briefDigest: digest,
    expiresAt: timestamp,
    usedBy: kickoffReceiptSchema.nullable(),
  }),
]).refine((record) => (record.status === "used") === (record.usedBy !== null), { path: ["usedBy"] });

export type ApprovalRecord = z.infer<typeof ApprovalRecordSchema>;
export type ApprovalKind = ApprovalRecord["kind"];
export type ApprovalPrincipal = z.infer<typeof principalSchema>;
export type PlanApprovalScope = z.infer<typeof planScopeSchema>;
export type GateApprovalScope = z.infer<typeof gateScopeSchema>;
export type BriefApprovalScope = z.infer<typeof briefScopeSchema>;
export type ApprovalState = ApprovalRecord["status"] | "expired" | "stale";

export const DIRECT_APPROVAL_TTL_MS = 24 * 60 * 60 * 1000;
export const MAX_APPROVAL_TTL_MS = 7 * DIRECT_APPROVAL_TTL_MS;

/** A null digest or visit denotes a failed read or closed visit; omit checks not performed. */
export function approvalState(record: ApprovalRecord, now: number, current?: { planDigest?: string | null; openVisitAt?: string | null }): ApprovalState {
  if (record.status !== "granted") return record.status;
  if (record.expiresAt !== null && now >= Date.parse(record.expiresAt)) return "expired";
  if (record.kind === "plan" && current?.planDigest !== undefined && current.planDigest !== record.planDigest) return "stale";
  if (record.kind === "gate" && current?.openVisitAt !== undefined && current.openVisitAt !== record.scope.visitAt) return "stale";
  return "granted";
}

/** Canonical encoding of plain JSON payloads; array order is never changed. */
export function canonicalJson(value: unknown): string {
  const encode = (input: unknown): string | undefined => {
    if (input === null || typeof input !== "object") return JSON.stringify(input);
    if (Array.isArray(input)) return `[${Array.from(input, (item) => encode(item) ?? "null").join(",")}]`;
    const fields = input as Record<string, unknown>;
    const entries: string[] = [];
    for (const key of Object.keys(fields).sort()) {
      const encoded = encode(fields[key]);
      if (encoded !== undefined) entries.push(`${JSON.stringify(key)}:${encoded}`);
    }
    return `{${entries.join(",")}}`;
  };
  const json = encode(value);
  if (json === undefined) throw new TypeError("Expected a JSON value.");
  return json;
}

export function digestBrief(brief: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(brief), "utf8").digest("hex")}`;
}

const approvalErrors = {
  APPROVAL_NOT_FOUND: "The approval was not found. Open Conductor and approve again.",
  APPROVAL_UNREADABLE: "The approval could not be verified. Check the Conductor approval store before approving again.",
  APPROVAL_LOCK_BUSY: "Another Conductor action holds the approval lock. Try again in a moment.",
  APPROVAL_EXPIRED: "The approval expired. Approve again.",
  APPROVAL_REVOKED: "The approval was withdrawn. Approve again.",
  APPROVAL_USED: "The approval was already used. Request a new approval for a new start.",
  APPROVAL_SCOPE_MISMATCH: "The approval is for a different target. Review the current target and approve again.",
  APPROVAL_DIGEST_MISMATCH: "The plan changed after you approved it. Review it and approve again.",
  APPROVAL_PLAN_UNREADABLE: "The plan could not be read. Restore it in the workspace and approve again.",
  GRANT_PLAN_INVALID: "The plan cannot be approved. Fix the plan issues and try again.",
  GRANT_DIGEST_STALE: "The plan changed. Review the current plan and approve again.",
  GRANT_CODE_INVALID: "The code was not accepted. Check the code in the Conductor panel.",
  GRANT_REQUEST_EXPIRED: "The approval request ended. Open a new request and check the Conductor panel.",
  GRANT_RATE_LIMITED: "Too many owner requests or wrong codes. Wait a few minutes, then open a new request.",
  GRANT_WRONG_SURFACE: "Owner actions work in the Conductor sidebar panel. Open it from the Conductor icon in Orca's sidebar.",
  GRANT_FORBIDDEN: "Only the owner can do this.",
} as const;

export type ApprovalErrorCode = keyof typeof approvalErrors;

export class ApprovalError extends Error {
  constructor(readonly code: ApprovalErrorCode, message: string = approvalErrors[code]) {
    super(message);
    this.name = "ApprovalError";
  }
}

const KIND_FILTER = {
  brief: "plans",
  "plan-gate": "plans",
  "release-gate": "plans",
  "generic-gate": "plans",
  "ui-check": "ui",
  escalation: "escalations",
  held: "escalations",
  decision: "plans",
  route: "plans",
} as const satisfies Record<ApprovalCard["kind"], Exclude<ApprovalFilter, "all">>;

export function isActionable(card: ApprovalCard): boolean {
  return card.actions.some(({ enabled }) => enabled);
}

function compareAge(a: ApprovalCard, b: ApprovalCard): number {
  return Date.parse(a.since) - Date.parse(b.since) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Callers supply cards from the resolved project scope, before display filtering. */
export function selectApprovalCards(
  cards: readonly ApprovalCard[],
  { filter = "all", limit = 50, actionableOnly = false, cardId }: ApprovalsQuery = {},
): ApprovalCard[] {
  const selected = cards.filter((card) =>
    (cardId === undefined || card.id === cardId) &&
    (filter === "all" || KIND_FILTER[card.kind] === filter) &&
    (!actionableOnly || isActionable(card)));
  return selected.sort(compareAge).slice(0, Math.min(200, Math.max(1, limit)));
}

export function summarize(
  cards: readonly ApprovalCard[],
  memberPlans: readonly MemberPlanRun[],
  approvedToday: ApprovalCounts["approvedToday"],
): ApprovalCounts {
  const byKind: ApprovalCounts["byKind"] = {
    brief: 0, "plan-gate": 0, "release-gate": 0, "generic-gate": 0, "ui-check": 0, escalation: 0, held: 0, decision: 0, route: 0,
  };
  const byFilter = { all: 0, plans: 0, ui: 0, escalations: 0 };
  const actionableByKind = { ...byKind };
  const actionableByFilter = { ...byFilter };
  let oldest: ApprovalCard | undefined;
  for (const card of cards) {
    const filter = KIND_FILTER[card.kind];
    byKind[card.kind]++;
    byFilter[filter]++;
    byFilter.all++;
    if (!isActionable(card)) continue;
    actionableByKind[card.kind]++;
    actionableByFilter[filter]++;
    actionableByFilter.all++;
    if (!oldest || compareAge(card, oldest) < 0) oldest = card;
  }
  return {
    waitingOnYou: actionableByFilter.all, byKind, byFilter, actionableByKind, actionableByFilter,
    escalated: byKind.escalation, oldestSince: oldest?.since ?? null,
    waitingOnLeads: memberPlans.reduce((total, run) => total + run.counts.waiting, 0), approvedToday,
  };
}

const ACTION_LABELS: Record<ApprovalAction["name"], string> = {
  "confirm-brief": "Confirm and start",
  approve: "Approve",
  "send-back": "Send back",
  retry: "Retry",
  "take-over": "Take over",
  "answer-yes": "Answer yes",
  "answer-no": "Answer no",
  route: "Pick a route",
};

const LINK_LABELS: Record<ApprovalLink["kind"], string> = {
  plan: "Open plan", run: "Open run", "run-report": "Open run report", lead: "Open lead", item: "Open item",
};

type CardControls = {
  actions: readonly ApprovalAction["name"][];
  links: readonly ApprovalLink["kind"][];
};
const gate = { actions: ["approve", "send-back"], links: ["plan", "run", "run-report", "item"] } as const;
const retry = { actions: ["retry", "take-over"], links: ["run", "run-report", "item"] } as const;
const takeOver = { actions: ["take-over"], links: retry.links } as const;

export const CARD_ACTIONS: Record<Exclude<ApprovalCard["kind"], "escalation"> | EscalationReason, CardControls> = {
  "ui-check": gate,
  "ui-check-waiting": gate,
  brief: { actions: ["confirm-brief"], links: ["lead"] },
  "plan-gate": gate,
  "release-gate": gate,
  "generic-gate": gate,
  "gate-timeout": gate,
  "rework-limit": retry,
  "command-stopped": retry,
  "stage-time": takeOver,
  "lead-never-started": takeOver,
  "approval-missing": takeOver,
  "handoff-capacity-cycle": takeOver,
  "flow-problems": { actions: [], links: ["item"] },
  "out-of-credits": retry,
  "agent-off": retry,
  stalled: takeOver,
  "skill-missing": retry,
  held: retry,
  decision: { actions: ["answer-yes", "answer-no"], links: ["run", "run-report", "item"] },
  route: { actions: ["route"], links: ["item"] },
};

export function approvalControls(
  kind: ApprovalCard["kind"],
  reason: EscalationReason | null,
  source: { links: readonly ApprovalLink["kind"][]; changes?: boolean },
): Pick<ApprovalCard, "actions" | "links"> {
  const key = kind === "escalation" ? reason : kind;
  const ui = key === "ui-check" || key === "ui-check-waiting";
  const { actions, links } = key ? CARD_ACTIONS[key] : CARD_ACTIONS["flow-problems"];
  return {
    actions: actions.flatMap((name) => {
      const needsNote = name === "send-back";
      const label = ui ? needsNote ? "Send back to the team" : "Pass it" : ACTION_LABELS[name];
      return needsNote && !ui && !source.changes ? [] : [{ name, label, enabled: true, why: null, needsNote }];
    }),
    links: links.flatMap((kind) => source.links.includes(kind) ? [{ kind, label: LINK_LABELS[kind] }] : []),
  };
}
