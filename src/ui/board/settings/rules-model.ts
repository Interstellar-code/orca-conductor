import type { SettingsIssue } from "../../../shared/board-settings";
import { RoutingRuleSchema, type RoutingCondition, type RoutingRule } from "../../../shared/factory-settings";
import type { RouteTargetsView, RoutingRuleView, RoutingView, WorkstreamsView } from "../../../shared/views";

// M2F7 projects route details and an independent, read-only manual row.
type RoutingDetails = {
  rules: readonly Pick<RoutingRuleView, "id" | "workstreamId" | "workstream" | "firstStage" | "active" | "problem">[];
  manual: Extract<RoutingView, { ok: true }>["manual"];
};
type WorkstreamColor = Pick<WorkstreamsView["workstreams"][number], "id" | "color">;
type RuleTarget = Extract<RouteTargetsView, { ok: true }>["options"][number];
type ConditionField = "label" | "kind" | "files-under";

type ConditionChip = { field: ConditionField; value: string; join: "and" | "or" | null };

export interface RoutingRow {
  id: string;
  whenChips: ConditionChip[];
  workstreamName: string;
  color: string | null;
  firstStage: string | null;
  active: boolean | null;
  problem: string | null;
  canUp: boolean;
  canDown: boolean;
}

function whenChips(when: RoutingCondition): ConditionChip[] {
  const chips: ConditionChip[] = [];
  function add(field: ConditionField, values: readonly string[] | undefined) {
    values?.forEach((value, index) => {
      chips.push({ field, value, join: index > 0 ? "or" : chips.length > 0 ? "and" : null });
    });
  }
  add("label", when.labels);
  add("kind", when.kinds);
  add("files-under", when.filesUnder);
  return chips;
}

export function buildRoutingRows(
  rules: readonly RoutingRule[],
  routing: RoutingDetails | undefined,
  workstreams: readonly WorkstreamColor[],
): { rows: RoutingRow[]; manual: RoutingDetails["manual"] | null } {
  const details = new Map(routing?.rules.map((rule) => [rule.id, rule]));
  const colors = new Map(workstreams.map(({ id, color }) => [id, color]));
  const rows = rules.map(({ id, when, goesTo }, index): RoutingRow => {
    const view = details.get(id);
    return {
      id, whenChips: whenChips(when), workstreamName: view?.workstream ?? goesTo.workstream,
      color: colors.get(view?.workstreamId ?? goesTo.workstream) ?? null,
      firstStage: view?.firstStage ?? null, active: view?.active ?? null, problem: view?.problem ?? null,
      canUp: index > 0, canDown: index < rules.length - 1,
    };
  });
  return { rows, manual: routing?.manual ?? null };
}

export type RuleDraft = { target: RuleTarget | null } & (
  { field: "label" | "files-under"; values: string } | { field: "kind"; values: readonly string[] }
);

type RuleValidation = { ok: true; rule: RoutingRule } | { ok: false; issues: SettingsIssue[] };

function uniqueId(field: ConditionField, value: string, existingIds: readonly string[]): string {
  const slug = value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const base = slug ? `${field}-${slug}` : field;
  const used = new Set(existingIds);
  let id = base;
  for (let suffix = 2; used.has(id); suffix++) id = `${base}-${suffix}`;
  return id;
}

export function buildRoutingRule(draft: RuleDraft, existingIds: readonly string[]): RuleValidation {
  if (!draft.target) return { ok: false, issues: [{ path: ["goesTo"], code: "required" }] };
  const { field, target: { workstream, block } } = draft;
  const values = draft.field === "kind" ? draft.values : draft.values.trim() ? draft.values.split(",").map((value) => value.trim()) : [];
  const when = field === "label" ? { labels: values } : field === "kind" ? { kinds: values } : { filesUnder: values };
  // RoutingRuleSchema embeds M2F7's RoutingConditionSchema.
  const parsed = RoutingRuleSchema.safeParse({ id: uniqueId(field, values[0] ?? "", existingIds), when, goesTo: { workstream, block } });
  if (parsed.success) return { ok: true, rule: parsed.data };
  return { ok: false, issues: parsed.error.issues.map((issue) => ({
    path: issue.path.map(String),
    code: issue.code === "too_small" ? "required" : issue.code === "too_big" ? "too_long" : "bad_format",
  })) };
}
