import { expect, it } from "vitest";
import type { RoutingCondition, RoutingRule } from "../src/shared/factory-settings";
import {
  defaultRoutingRules, describeRule, evaluateDecisionRule, extractFiles, normalizeRepoPath, resolveTarget, routeFacts,
  routeItem, type FlowIndex, type RouteFacts, type RouteOutcome, type RouteTarget,
} from "../src/shared/routing";
import type { DecisionRule } from "../src/shared/workstream-flow";
import { routeTargetsByProject } from "./fixtures/route-targets";

const support = { workstream: "support", block: null };
const triage = { ...support, block: "tri" };
const development = { workstream: "development", block: null };
const flows: FlowIndex = new Map([
  ["support", { state: "valid", title: "Support", blocks: new Set(["in", "route", "tri"]), start: "in", firstTeamStage: () => "Triage" }],
  ["development", { state: "valid", title: "Development", blocks: new Set(["in", "plan"]), start: "in", firstTeamStage: () => "Planning" }],
  ["docs", { state: "valid", title: "Docs", blocks: new Set(["in", "write"]), start: "in", firstTeamStage: () => "Write" }],
]);
const missingDocs = new Map(flows);
missingDocs.delete("docs");
const invalidSupport: FlowIndex = new Map(flows).set("support", { state: "invalid", reason: "Missing Start." });
const rules = defaultRoutingRules();
const facts = (overrides: Partial<RouteFacts> = {}): RouteFacts => ({
  kind: "chore", labels: [], files: [], projectKnown: true, request: { mode: "force-rules" }, fallback: "send-to-owner", ...overrides,
});
const pick = (target: RouteTarget): RouteFacts["request"] => ({ mode: "pick-target", target });
const stored = (storedTarget: RouteTarget | null): RouteFacts["request"] => ({ mode: "use-stored-target", storedTarget });
const rule = (when: RoutingCondition, goesTo: RouteTarget = support): RoutingRule => ({ id: "custom", when, goesTo });
const match = rule({ labels: ["bug"] });
const byRule = (ruleIndex: number, target: RouteTarget): Partial<RouteOutcome> => ({ outcome: "routed", via: "rule", target, ruleIndex });
const explicit = (target: RouteTarget): Partial<RouteOutcome> => ({ outcome: "routed", via: "explicit", target });
const needs: RouteOutcome = { outcome: "needs", code: "no-rule", reason: "No routing rule matched" };
const escalated = (code: Extract<RouteOutcome, { outcome: "escalated" }>["code"]): Partial<RouteOutcome> => ({ outcome: "escalated", code });
const supportDecision: DecisionRule = { when: [{ labels: ["ui"] }, { filesUnder: ["src/ui/"] }], answer: "no", otherwise: "yes" };

interface Case {
  row: string;
  input: Partial<RouteFacts>;
  expected: Partial<RouteOutcome>;
  table?: RoutingRule[];
  index?: FlowIndex;
}
const cases: Case[] = [
  { row: "1: the bug label beats feature kind", input: { labels: ["bug"], kind: "feature" }, expected: byRule(0, support) },
  { row: "2: enhancement", input: { labels: ["enhancement"] }, expected: byRule(1, development) },
  { row: "3: labels trim and ignore case", input: { labels: ["Feature "] }, expected: byRule(1, development) },
  { row: "4: labels are whole words", input: { labels: ["debug"] }, expected: needs },
  { row: "5: first rule beats second", input: { labels: ["bug", "feature"] }, expected: byRule(0, support) },
  { row: "6: label order is irrelevant", input: { labels: ["feature", "bug"] }, expected: byRule(0, support) },
  { row: "7: unlabelled bug", input: { kind: "bug" }, expected: byRule(3, support) },
  { row: "8: unlabelled feature", input: { kind: "feature" }, expected: byRule(4, development) },
  { row: "9: unlabelled chore", input: {}, expected: needs },
  { row: "10a: missing docs falls through to kind", input: { labels: ["documentation"], kind: "feature" }, index: missingDocs, expected: byRule(4, development) },
  { row: "10b: missing docs without a later match", input: { labels: ["documentation"] }, index: missingDocs, expected: needs },
  { row: "11: explicit stage beats label", input: { labels: ["feature"], request: pick(triage) }, expected: explicit(triage) },
  { row: "12: explicit workstream can enter Start", input: { request: pick(support) }, expected: explicit(support) },
  { row: "13: missing explicit flow", input: { request: pick({ workstream: "nope", block: null }) }, expected: escalated("unknown-workstream") },
  { row: "14: missing explicit block", input: { request: pick({ ...support, block: "zzz" }) }, expected: escalated("unknown-block") },
  { row: "15: invalid explicit flow", input: { request: pick(support) }, index: invalidSupport, expected: escalated("invalid-flow") },
  { row: "16: no project beats a target", input: { projectKnown: false, request: pick(support) }, expected: escalated("no-project") },
  { row: "17: AND across fields", input: { kind: "bug" }, table: [rule({ kinds: ["bug"], labels: ["ui"] })], expected: needs },
  { row: "18: OR inside a field", input: { labels: ["b"] }, table: [rule({ labels: ["a", "B "] })], expected: byRule(0, support) },
  { row: "19: nested path", input: { files: ["src/ui/panel/a.tsx"] }, table: [rule({ filesUnder: ["src/ui/"] })], expected: byRule(0, support) },
  { row: "20: sibling path", input: { files: ["src/uix/a.ts"] }, table: [rule({ filesUnder: ["src/ui/"] })], expected: needs },
  { row: "21: path must be rooted at the prefix", input: { files: ["docs/src/ui/a.ts"] }, table: [rule({ filesUnder: ["src/ui/"] })], expected: needs },
  { row: "22: exact directory", input: { files: ["src/ui"] }, table: [rule({ filesUnder: ["src/ui/"] })], expected: byRule(0, support) },
  { row: "23a: send to owner", input: { kind: "feature" }, table: [], expected: needs },
  { row: "23b: escalate", input: { fallback: "escalate" }, table: [], expected: escalated("no-rule") },
  { row: "23c: hold", input: { fallback: "hold" }, table: [], expected: needs },
  { row: "23d: team lead falls back to owner", input: { fallback: "team-lead" }, table: [], expected: needs },
  { row: "24: missing flow cannot shadow a later rule", input: { labels: ["bug"] }, table: [{ ...match, goesTo: { workstream: "ghost", block: null } }, match], expected: byRule(1, support) },
  { row: "25: missing block in an otherwise active flow", input: { labels: ["bug"] }, table: [{ ...match, goesTo: { ...support, block: "zzz" } }, match], expected: escalated("unknown-block") },
  { row: "33: force rules discards the stored choice", input: routeFacts({ kind: "feature", labels: [], title: "Title", details: "", projectId: "demo", goesTo: support }, { mode: "force-rules" }, "send-to-owner"), expected: byRule(4, development) },
  { row: "34a: use the stored choice", input: { labels: ["feature"], request: stored(support) }, expected: explicit(support) },
  { row: "34b: use rules without a stored choice", input: { labels: ["feature"], request: stored(null) }, expected: byRule(1, development) },
  { row: "35: pick overrides both stored choice and rules", input: routeFacts({ kind: "bug", labels: ["bug"], title: "Title", details: "", projectId: "demo", goesTo: support }, pick(development), "send-to-owner"), expected: explicit(development) },
  { row: "36: invalid flow does not shadow a later rule", input: { labels: ["bug"] }, table: [match, { ...match, goesTo: development }], index: invalidSupport, expected: byRule(1, development) },
];
it.each(cases)("$row", ({ input, expected, table = rules, index = flows }) => {
  const result = routeItem(facts(input), table, index);
  expect(result).toMatchObject(expected);
  expect(result.reason.trim()).not.toBe("");
});

it.each([
  { row: "26: UI label", input: { labels: ["ui"] }, expected: "no" },
  { row: "27: uppercase UI label", input: { labels: ["UI"] }, expected: "no" },
  { row: "28: UI file", input: { files: ["src/ui/x.tsx"] }, expected: "no" },
  { row: "29a: other label and file", input: { labels: ["bug"], files: ["src/worker/x.ts"] }, expected: "yes" },
  { row: "29b: no signal", input: {}, expected: "yes" },
  { row: "30a: undecided fallback", input: {}, other: "undecided", expected: "undecided" },
  { row: "30b: the second condition matches", input: { files: ["src/ui/two.tsx"] }, other: "undecided", expected: "no" },
] as const)("$row", ({ input, expected, other }) => {
  expect(evaluateDecisionRule({ ...supportDecision, otherwise: other ?? supportDecision.otherwise }, {
    kind: "chore", labels: [], files: [], ...input,
  })).toBe(expected);
});

it("31: identical facts route identically without mutating input", () => {
  const input = facts({ labels: [" BuG "] });
  const table = defaultRoutingRules();
  const snapshot = structuredClone({ input, table });
  const first = routeItem(input, table, flows);
  expect(routeItem(input, table, flows)).toEqual(first);
  expect({ input, table }).toEqual(snapshot);
  if (first.outcome !== "routed") throw new Error("Expected a route");
  first.target.block = "changed";
  expect(routeItem(input, table, flows)).toMatchObject(byRule(0, support));
});

it("32: extracts relative mentions without matching pieces of unsafe paths", () => {
  expect(extractFiles("fix `src/ui/a.tsx` and ../x, /etc/passwd, https://a/b/c")).toEqual(["src/ui/a.tsx"]);
  expect(extractFiles("(./src/ui/b.tsx), src/ui/c.tsx. src//ui/b.tsx C:/src/ui/a.tsx C:\\src/ui/a.tsx")).toEqual(["src/ui/b.tsx", "src/ui/c.tsx"]);
  expect(normalizeRepoPath("src/./ui//")).toBe("src/ui");
});

it("describes entries using flow titles and flags stale rules", () => {
  expect(describeRule(rules[1], flows)).toMatchObject({ when: "label: feature or enhancement", workstreamId: "development", workstream: "Development", firstStage: "Planning", active: true });
  expect(describeRule(rules[2], flows)).toMatchObject({ workstream: "Docs", firstStage: "Write", active: true });
  expect(describeRule(rules[2], missingDocs)).toMatchObject({ workstreamId: "docs", firstStage: null, active: false, problem: expect.any(String) });
  expect(describeRule({ ...match, goesTo: { ...support, block: "zzz" } }, flows)).toMatchObject({ firstStage: null, active: false, problem: expect.any(String) });
});

it("resolves scoped Start and explicit-stage options by ID or title", () => {
  const options = routeTargetsByProject["factory-demo"];
  expect(resolveTarget("SUPPORT", options)).toEqual(support);
  expect(resolveTarget("Support/Triage", options)).toEqual(triage);
  expect(resolveTarget("support/tri", options)).toEqual(triage);
  expect(resolveTarget("Support/missing", options)).toBeNull();
  expect(resolveTarget("Docs/Write", options)).toBeNull();
  expect(resolveTarget("Docs/Write", routeTargetsByProject["docs-demo"])).toEqual({ workstream: "docs", block: "write" });
});

it.each([
  "https://github.com/example/project/blob/main/src/ui/panel.tsx",
  "https://github.com/example/project/tree/main/src/ui",
  "src\\ui\\panel.tsx",
])("routes repository mentions from %s", (mention) => {
  const input = routeFacts({ kind: "chore", title: "Update interface", details: mention, labels: [], goesTo: null, projectId: "demo" },
   { mode: "force-rules" }, "send-to-owner", "example/project");
  expect(routeItem(input, [rule({ filesUnder: ["src/ui"] })], flows)).toMatchObject(byRule(0, support));
 });

it("ignores GitHub links to other repositories or without a configured repository", () => {
  const item = { kind: "chore", title: "Update interface", details: "https://github.com/other/project/blob/main/src/ui/panel.tsx",
    labels: [] as string[], goesTo: null, projectId: "demo" } as const;
  const table = [rule({ filesUnder: ["src/ui"] })];
  expect(routeItem(routeFacts(item, { mode: "force-rules" }, "send-to-owner", "example/project"), table, flows)).toEqual(needs);
  expect(routeItem(routeFacts(item, { mode: "force-rules" }, "send-to-owner"), table, flows)).toEqual(needs);
});

it("does not route absolute or traversing Windows paths as repository files", () => {
  expect(extractFiles("C:\\src\\ui\\panel.tsx \\\\server\\src\\ui\\panel.tsx ..\\src\\ui\\panel.tsx")).toEqual([]);
});

it("collects route facts from an item's title and details", () => {
  expect(routeFacts({ kind: "bug", title: "Fix src/ui/a.tsx", details: "See `src/worker/b.ts`", labels: ["UI"], goesTo: support, projectId: "factory-demo" }, { mode: "use-stored-target" }, "hold")).toEqual({
    kind: "bug", labels: ["UI"], files: ["src/ui/a.tsx", "src/worker/b.ts"], projectKnown: true, request: stored(support), fallback: "hold",
  });
});
