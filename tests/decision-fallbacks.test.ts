import { expect, it } from "vitest";
import { effectiveFallback, resolveDecision } from "../src/shared/decision-fallbacks";
import { DECISION_POINT_IDS, defaultFactorySettings, FactorySettingsSchema } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { evaluateDecisionRule } from "../src/shared/routing";

const defaults = defaultFactorySettings();
const route = FLOW_PRESETS.find(({ id }) => id === "support")?.flow.blocks.find((block) => block.kind === "decision" && block.point === "route");
if (route?.kind !== "decision") throw new Error("Missing Support Route fixture");

it("uses every F5.6 point's default without inventing fallbacks for advice points", () => {
  expect(Object.fromEntries(DECISION_POINT_IDS.map((point) => [point, effectiveFallback(point, defaults)]))).toEqual({
    inject: "hold", route: "send-to-owner", dupe: "send-to-owner", plancheck: "send-to-owner", exit: "team-lead",
    cmdcheck: "send-to-owner", uicheck: "send-to-owner", docscheck: "send-to-owner", rolestart: "team-lead", stuck: "escalate",
    plan: null, review: null, order: null,
  });
});

it.each([
  { labels: ["ui"], files: [], answer: "no" },
  { labels: [], files: ["src/ui/panel.tsx"], answer: "no" },
  { labels: [], files: ["src/ui-tools/panel.tsx"], answer: "yes" },
])("routes Support using F7 facts: $labels / $files", ({ labels, files, answer }) => {
  const resolved = evaluateDecisionRule(route.rule!, { kind: "bug", labels, files });
  expect(resolveDecision(route, resolved, defaults)).toMatchObject({ answer, by: "rule" });
});

it("honors configured fallbacks for a missing or undecided rule and preserves owner answers", () => {
  const settings = FactorySettingsSchema.parse({ version: 1, decisions: { route: { fallback: "hold" } } });
  expect(resolveDecision(route, "undecided", settings)).toMatchObject({ answer: null, fallback: "hold" });
  expect(resolveDecision({ ...route, rule: undefined }, "yes", settings)).toMatchObject({ answer: null, fallback: "hold" });
  expect(resolveDecision(route, "undecided", defaults)).toMatchObject({ answer: null, fallback: "send-to-owner" });
  expect(resolveDecision({ ...route, point: "stuck" }, "undecided", defaults)).toMatchObject({ answer: null, fallback: "escalate" });
  expect(resolveDecision({ ...route, by: "lead" }, { answer: "no", by: "owner", detail: "Use UI" }, settings))
    .toEqual({ answer: "no", by: "owner", detail: "Use UI" });
});

it("permits a lead fallback for Stage exit, never for a decision block", () => {
  expect(resolveDecision({ kind: "stage-exit" }, "undecided", defaults)).toMatchObject({ answer: null, fallback: "team-lead" });
  expect(resolveDecision({ ...route, point: "exit" }, "undecided", defaults)).toMatchObject({ fallback: "send-to-owner", detail: expect.stringContaining("M2") });
  expect(resolveDecision({ ...route, by: "lead" }, "yes", defaults)).toMatchObject({ fallback: "send-to-owner", detail: expect.stringContaining("M2") });
  expect(resolveDecision(route, { answer: "yes", by: "lead" }, defaults)).toMatchObject({ fallback: "send-to-owner", detail: expect.stringContaining("M2") });
});
