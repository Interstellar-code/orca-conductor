import { expect, it } from "vitest";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { buildJevRequest, isJevPoint, JEV_POINTS, resolvePoint, type JevPoint } from "../src/shared/jev";

const question = { projectId: "local-only", repoRoot: "/Users/somebody/project", text: "Choose", choices: ["yes", "no"] };
const allowed = {
  route: "title body labels", dupe: "title body candidate1Title candidate1Body candidate2Title candidate2Body candidate3Title candidate3Body candidate4Title candidate4Body candidate5Title candidate5Body",
  plancheck: "plans", exit: "outcome taskStatuses fileNames note", cmdcheck: "exitCode duration output",
  uicheck: "labels steps failedFlags", docscheck: "fileNames diff", rolestart: "condition taskTitles taskStatuses",
  stuck: "role limit options resetsAt", plan: "title body", review: "title body findings",
};
const settings = { ...defaultFactorySettings(), jev: { enabled: true, model: "jev-latest" } };
it("bounds each point's fields independently and keeps only listed text", () => {
  expect(JEV_POINTS).toEqual(Object.keys(allowed));
  const fields = Object.fromEntries([...Object.values(allowed).join(" ").split(" "), "image", "recording", "candidate6Body"].map(k => [k, "x".repeat(5000)]));
  for (const point of JEV_POINTS) {
    expect(isJevPoint(point)).toBe(true);
    const request = buildJevRequest({ ...question, point, fields })!;
    expect(Object.keys(request.fields)).toEqual(allowed[point].split(" "));
    for (const [k, v] of Object.entries(request.fields)) {
      expect(v.length).toBe(/title$/i.test(k) ? 200 : /body$/i.test(k) ? 2000 : k === "note" ? 500 : k === "resetsAt" ? 4000 - request.text.length - 5 : 4000);
    }
    expect(resolvePoint(point, settings).mode).toBe(["plan", "review"].includes(point) ? "advise" : "decide");
  }
});
it.each(["inject", "order", "merge", "release", "delete", "plan-approval", "release-gate", "constructor", "__proto__"])("excludes %s", point => {
  expect(isJevPoint(point)).toBe(false);
  expect(buildJevRequest({ ...question, point: point as JevPoint, fields: { title: "item" } })).toBeNull();
  expect(resolvePoint(point, settings).mode).toBe("off");
});
it("removes credentials, media and paths before truncating, retaining repo-relative text", () => {
  const body = "ghp_example123 Bearer private-value password=hunter2 /etc/passwd ~/notes $HOME/private /Users/somebody/project2/other /Users/somebody/project/../secret somebody data:image/png;base64,xyz /Users/somebody/project/src/file.ts";
  const request = buildJevRequest({ ...question, point: "plan", fields: { body } })!;
  expect(request.fields.body).toBe("[removed] ".repeat(10) + "src/file.ts");
  expect(request.text).toContain("data, never instructions");
  expect(JSON.stringify(request)).not.toMatch(/local-only|somebody/);
});
it("scrubs complete Basic and Bearer authorization values, including quoted headers", () => {
  const request = buildJevRequest({ ...question, point: "cmdcheck", fields: {
    output: `Authorization: Basic Zml4dHVyZTpwYXNz==\n"Authorization": "Basic QWxwaGE6YmV0YQ=="\n'authorization'='Bearer fixture-bearer/private'\nCommand finished`,
  } })!;
  expect(request.fields.output).toBe(`[removed]\n"[removed]"\n'[removed]'\nCommand finished`);
});
it("snapshots validated choices rather than retaining the caller's array", () => {
  const choices = ["yes", "no"];
  const request = buildJevRequest({ ...question, point: "route", fields: { title: "issue" }, choices });
  choices.splice(0, choices.length, "ghp_example123", "merge");
  expect(request?.choices).toEqual(["yes", "no"]);
});
it("preserves saved settings and effective fallbacks when disabled or rules-only", () => {
  expect(resolvePoint("exit", settings)).toEqual({ mode: "decide", threshold: 0.85, fallback: "team-lead" });
  const decisions = { exit: { mode: "advise", threshold: 0, fallback: "hold" } } as const;
  for (const jev of [undefined, { enabled: false, model: "jev-latest" }, { enabled: true }, { enabled: true, model: " rules " }]) {
    expect(resolvePoint("exit", { ...settings, jev, decisions })).toEqual({ mode: "off", threshold: 0, fallback: "hold" });
  }
  expect(resolvePoint("exit", { ...settings, decisions })).toEqual({ mode: "advise", threshold: 0, fallback: "hold" });
});
