import { defaultFactorySettings, type DecisionFallback, type RoutingCondition, type RoutingRule } from "./factory-settings";
import type { DecisionRule } from "./workstream-flow";
import type { WorkItem, WorkItemKind } from "./work-items";

export type RouteTarget = RoutingRule["goesTo"];
export type RouteTargetOption = RouteTarget & { title: string };
export type RouteRequest = { mode: "use-stored-target" } | { mode: "force-rules" } | { mode: "pick-target"; target: RouteTarget };

type MatchingFacts = { kind: WorkItemKind; labels: readonly string[]; files: readonly string[] };
export interface RouteFacts extends MatchingFacts {
  projectKnown: boolean;
  request: Exclude<RouteRequest, { mode: "use-stored-target" }> | { mode: "use-stored-target"; storedTarget: RouteTarget | null };
  fallback: DecisionFallback;
}

type FlowEntry =
  | { state: "valid"; blocks: ReadonlySet<string>; start: string; firstTeamStage: (from: string) => string | null; title?: string }
  | { state: "invalid"; reason: string };
export type FlowIndex = ReadonlyMap<string, FlowEntry>;

export type RouteOutcome =
  | { outcome: "routed"; target: RouteTarget; via: "explicit" | "rule"; ruleIndex?: number; reason: string }
  | { outcome: "needs"; code: "no-rule"; reason: string }
  | { outcome: "escalated"; code: "no-rule" | "no-project" | "unknown-workstream" | "invalid-flow" | "unknown-block"; reason: string };

type RouteFailure = Extract<RouteOutcome, { outcome: "escalated" }>;
const fold = (text: string): string => text.trim().toLowerCase();

export function normalizeRepoPath(path: string): string | null {
  const trimmed = path.trim();
  if (/^(?:[\\/]|[a-z][a-z0-9+.-]*:)|[\x00-\x1f]/i.test(trimmed)) return null;
  const segments = trimmed.replace(/\\/g, "/").split("/");
  if (segments.includes("..")) return null;
  return segments.filter((part) => part !== "" && part !== ".").join("/") || null;
}

export function extractFiles(text: string, repository?: string | null): string[] {
  const files = new Set<string>();
  for (const [token, quoted] of text.matchAll(/`([^`\r\n]+)`|[^\s`<>()\[\]{}"',;]+/g)) {
    const mention = quoted ?? token.replace(/[.!?]+$/, "");
    if (!/[\\/]/.test(mention)) continue;
    const github = mention.match(/^https:\/\/github\.com\/([^/]+\/[^/]+)\/(?:blob|tree)\/[^/]+\/([^?#]+)(?:[?#].*)?$/i);
    if (github && github[1].toLowerCase() !== repository?.toLowerCase()) continue;
    const normalized = normalizeRepoPath(github ? github[2] : mention);
    if (normalized) files.add(normalized);
  }
  return [...files];
}

export function routeFacts(
  item: Pick<WorkItem, "kind" | "labels" | "title" | "details" | "projectId" | "goesTo">,
  request: RouteRequest,
  fallback: DecisionFallback,
  repository?: string | null,
): RouteFacts {
  return {
    kind: item.kind,
    labels: item.labels,
    files: extractFiles(`${item.title}\n${item.details}`, repository),
    projectKnown: item.projectId !== null,
    request: request.mode === "use-stored-target" ? { ...request, storedTarget: item.goesTo } : request,
    fallback,
  };
}

export function matchesCondition(when: RoutingCondition, facts: MatchingFacts): boolean {
  const { kinds, labels, filesUnder } = when;
  if (!kinds && !labels && !filesUnder) return false;
  if (kinds && !kinds.includes(facts.kind)) return false;
  if (labels && !labels.some((label) => {
    const wanted = fold(label);
    return facts.labels.some((value) => fold(value) === wanted);
  })) return false;
  return !filesUnder || filesUnder.some((prefix) => {
    const directory = normalizeRepoPath(prefix);
    return directory !== null && facts.files.some((file) => {
      const path = normalizeRepoPath(file);
      return path === directory || path?.startsWith(`${directory}/`);
    });
  });
}

export function evaluateDecisionRule(rule: DecisionRule, facts: MatchingFacts): DecisionRule["otherwise"] {
  return rule.when.some((condition) => matchesCondition(condition, facts)) ? rule.answer : rule.otherwise;
}

export function defaultRoutingRules(): RoutingRule[] {
  return defaultFactorySettings().routing.rules;
}

function targetFailure(target: RouteTarget, flow: FlowEntry | undefined): RouteFailure | null {
  if (!flow) return { outcome: "escalated", code: "unknown-workstream", reason: `Unknown workstream: ${target.workstream}` };
  if (flow.state === "invalid") return { outcome: "escalated", code: "invalid-flow", reason: `Invalid flow ${target.workstream}: ${flow.reason}` };
  if (!flow.blocks.has(target.block ?? flow.start)) {
    return { outcome: "escalated", code: "unknown-block", reason: `Unknown block: ${target.workstream}/${target.block ?? flow.start}` };
  }
  return null;
}

export function routeItem(facts: RouteFacts, rules: readonly RoutingRule[], flows: FlowIndex): RouteOutcome {
  const { projectKnown, request, fallback } = facts;
  if (!projectKnown) return { outcome: "escalated", code: "no-project", reason: "No project for this item" };
  const target = request.mode === "pick-target" ? request.target : request.mode === "use-stored-target" ? request.storedTarget : null;
  if (target) {
    return targetFailure(target, flows.get(target.workstream)) ?? { outcome: "routed", target: { ...target }, via: "explicit", reason: "You picked it" };
  }
  for (let ruleIndex = 0; ruleIndex < rules.length; ruleIndex++) {
    const { id, when, goesTo } = rules[ruleIndex];
    const flow = flows.get(goesTo.workstream);
    if (flow?.state !== "valid" || !matchesCondition(when, facts)) continue;
    return targetFailure(goesTo, flow) ?? { outcome: "routed", target: { ...goesTo }, via: "rule", ruleIndex, reason: `Matched routing rule ${id}` };
  }
  return { outcome: fallback === "escalate" ? "escalated" : "needs", code: "no-rule", reason: "No routing rule matched" };
}

export function describeRule(rule: RoutingRule, flows: FlowIndex) {
  const { id, when, goesTo } = rule;
  const { workstream, block } = goesTo;
  const flow = flows.get(workstream);
  const problem = targetFailure(goesTo, flow)?.reason ?? null;
  return {
    id,
    when: [
      when.labels && `label: ${when.labels.join(" or ")}`,
      when.kinds && `kind: ${when.kinds.join(" or ")}`,
      when.filesUnder && `files under: ${when.filesUnder.join(" or ")}`,
    ].filter(Boolean).join(" and "),
    workstreamId: workstream,
    workstream: flow?.state === "valid" ? flow.title ?? workstream : workstream,
    firstStage: !problem && flow?.state === "valid" ? flow.firstTeamStage(block ?? flow.start) : null,
    active: problem === null,
    problem,
  };
}

export function resolveTarget(input: string, options: readonly RouteTargetOption[]): RouteTarget | null {
  const [workstream, block, ...extra] = input.split(/[/›]/).map(fold);
  if (!workstream || block === "" || extra.length) return null;
  let alias: RouteTargetOption | undefined;
  let ambiguous = false;
  for (const option of options) {
    const idMatches = option.workstream === workstream;
    if (idMatches && (option.block ?? undefined) === block) return { workstream: option.workstream, block: option.block };
    const [workstreamTitle, blockTitle] = option.title.split(" › ").map(fold);
    if ((idMatches || workstreamTitle === workstream) && (blockTitle === block || option.block === block)) {
      if (alias) ambiguous = true;
      alias = option;
    }
  }
  return alias && !ambiguous ? { workstream: alias.workstream, block: alias.block } : null;
}
