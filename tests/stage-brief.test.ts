import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { digestBrief } from "../src/shared/approvals";
import { step, type FlowSet } from "../src/shared/engine";
import { defaultFactorySettings } from "../src/shared/factory-settings";
import { FLOW_PRESETS } from "../src/shared/flow-presets";
import { buildStageBrief } from "../src/shared/stage-brief";
import type { WorkItem } from "../src/shared/work-items";
import { formatPlanErrors, importPlan, resolvePlanTeam } from "../src/worker/plan-import";

const at = "2026-12-10T12:00:00.000Z";
const item = { id: "W00000001", title: "Expose a summary", details: "Keep the full report available.",
  sourceRef: { kind: "github", id: "142", url: "https://github.com/example/project/issues/142", label: "#142" } } satisfies Pick<WorkItem, "id" | "title" | "details" | "sourceRef">;
const flow = FLOW_PRESETS.find(({ id }) => id === "development")!.flow;
const stages = flow.blocks.filter((block) => block.kind === "team");
const planning = stages.find(({ id }) => id === "plan")!;
const build = stages.find(({ id }) => id === "build")!;
const release = stages.find(({ id }) => id === "rel")!;

it("binds a deterministic first-stage brief to the worker-held payload", () => {
  const { brief, digest } = buildStageBrief(item, flow, planning, null, 1);
  expect(brief.goal).toEqual(expect.stringContaining(item.title));
  expect(brief.goal).toContain(item.details);
  expect(brief.goal).toContain("#142");
  expect(brief.goal).toContain(item.sourceRef.url);
  expect(brief.constraints.join("\n")).not.toMatch(/Use these skills|egm/i);
  expect(buildStageBrief(item, flow, build, null, 1).brief.constraints).toContain("Use these skills: codegraph.");
  expect(brief.acceptance.join("\n")).toMatch(/checks.*pass/i);
  expect(brief.outOfScope.join("\n")).toMatch(/do not merge/i);
  const { userConfirmation, ...held } = brief;
  expect(userConfirmation).toBe("");
  expect(digest).toBe(digestBrief(held));
  expect(buildStageBrief(item, flow, planning, null, 1)).toEqual({ brief, digest });
  expect(buildStageBrief({ ...item, details: "Change scope" }, flow, planning, null, 1).digest).not.toBe(digest);
});

it("bounds GitHub issue title and body as untrusted data in the rendered brief", () => {
  const title = "Summary with ``` markers";
  const details = "A description with ``` and a second line.\nMore context.";
  const { brief } = buildStageBrief({ ...item, title, details }, flow, planning, null, 1);
  expect(brief.title).not.toContain(title);
  expect(brief.goal).toMatch(/untrusted/i);
  const match = brief.goal.match(/(`{3,})[^\n]*\n([\s\S]*?)\n\1/);
  expect(match).not.toBeNull();
  expect(match![2]).toContain(title);
  expect(match![2]).toContain(details);
  expect(match![2]).not.toContain(match![1]);
 });

it("bounds previous stage notes and failures as untrusted data", () => {
  const previous = { outcome: "failed" as const, note: "Notes with ``` markers", failure: "Failure with ```` markers", planPath: null, files: [] };
  const { brief } = buildStageBrief(item, flow, build, previous, 2);
  for (const text of [previous.note, previous.failure]) {
    const section = brief.requirements.find((entry) => entry.includes(text))!;
    expect(section).toMatch(/untrusted/i);
    const match = section.match(/(`{3,})[^\n]*\n([\s\S]*?)\n\1/);
    expect(match).not.toBeNull();
    expect(match![2]).toContain(text);
    expect(match![2]).not.toContain(match![1]);
  }
});

it("carries the previous result and plan into Build, and calls out the failure only on rework", () => {
  const previous = { outcome: "done", note: "Plan found", planPath: "docs/plans/feature.md", files: ["src/summary.ts", "tests/summary.test.ts"],
    failure: "Unit check failed" } as const;
  const result = { ...previous, files: [...previous.files] };
  const first = buildStageBrief(item, flow, build, result, 1).brief.requirements.join("\n");
  expect(first).toContain(previous.note);
  expect(first).toContain(previous.planPath);
  expect(first).toContain(previous.files[0]);
  expect(first).toContain(previous.files[1]);
  expect(first).not.toContain(previous.failure);
  const rework = buildStageBrief(item, flow, build, result, 2).brief.requirements.join("\n");
  expect(rework).toContain("Round 2");
  expect(rework).toContain(previous.failure);
});

it("does not show a skills instruction for a stage without skills", () => {
  const { brief } = buildStageBrief(item, flow, release, null, 1);
  expect(brief.constraints.join("\n")).not.toMatch(/skills/i);
  expect(brief.acceptance.join("\n")).toMatch(/release.*(passes|exit 0)/i);
});

it("uses the effective preset identity in the Tasks-form plan instructions", () => {
  const { brief } = buildStageBrief(item, flow, planning, null, 1, {
    planning: { source: { kind: "preset", presetId: "plan-build" }, roles: ["builder", "reviewer"] },
  });
  const instructions = brief.constraints.join("\n");
  expect(instructions).toContain("Team: plan-build");
  expect(instructions).toContain("preset:plan-build");
  expect(instructions).toContain("builder, reviewer");
});

it("uses a resolved checkout Build team and the real importer's diagnostics in bounded Planning rework", async () => {
  const root = await mkdtemp(join(tmpdir(), "conductor-stage-brief-"));
  try {
    const teamPath = ".conductor/teams/plan-build.team.json";
    const planPath = "docs/plans/feature.md";
    await mkdir(join(root, ".conductor/teams"), { recursive: true });
    await mkdir(join(root, "docs/plans"), { recursive: true });
    await writeFile(join(root, teamPath), JSON.stringify({ version: 1, name: "Project Builders", mode: "team", lead: { agent: "claude" },
      roles: [{ name: "project-builder", agent: "claude", folders: ["src"], instructions: "Implement the plan." }] }));
    await writeFile(join(root, planPath), `# Feature plan
Template: conductor-plan v1
Status: draft
Review: required
Mode: team
Rounds: 1
Plan approval: no
Team: ${teamPath}

## Goal
G1: Explain the summary.
## Requirements
1. Keep the report.
## Decisions
1. Render a summary.
## Design
Use the existing report API.
## Constraints
1. Keep the original API.
## Risks
none
## Open Questions
none
## Tasks
### 1. Render summary
- Role: project-builder
- After: none
- Files: src/summary.ts
- Done when: Summary renders.
## Acceptance
1. The report remains available.
## Gates
1. Verify the summary. (proves: G1)
## Not in scope
1. Release.
`);
    const resolveTeam = (name: string) => resolvePlanTeam(root, name, []);
    const resolved = await resolveTeam(build.team);
    if (!resolved) throw new Error("Could not resolve the fixture Build team");
    expect(resolved.source).toEqual({ kind: "file", file: teamPath });
    const imported = await importPlan({ root, path: planPath, source: "lead-draft", resolveTeam });
    if (imported.ok) throw new Error("Expected the required review to be missing");
    expect(imported.errors).toEqual([expect.objectContaining({ code: "REVIEW_REQUIRED" })]);
    const diagnostic = formatPlanErrors(imported.errors);
    const context: FlowSet = { itemId: item.id, projectId: "project", at, settings: defaultFactorySettings(), flows: { development: { flow } } };
    const initial = step(context, null, { type: "enter", workstream: "development", block: "in", receiptId: "route", at });
    const start = initial.effects.find((effect) => effect.type === "start-stage")!;
    const exit = step(context, initial.state, { type: "stage-closed", effectId: start.id, visit: start.visit, runId: "R00000001",
      outcome: "done", by: "lead", endReason: "lead-closed", tasks: [], note: "Drafted plan", planPath, at });
    const evaluation = exit.effects.find((effect) => effect.type === "evaluate-exit")!;
    const check = step(context, exit.state, { type: "exit-result", effectId: evaluation.id, visit: evaluation.visit, result: "pass", detail: "Draft complete" });
    const rework = step(context, check.state, { type: "decision", by: "plan-check", visit: check.state!.visit!, answer: "no", detail: diagnostic });
    const retry = rework.effects.find((effect) => effect.type === "start-stage")!;
    expect(retry).toMatchObject({ block: "plan", round: 2 });
    const { brief } = buildStageBrief(item, flow, planning, rework.state!.lastResult, retry.round, {
      planning: { source: resolved.source, roles: resolved.team.roles.map(({ name }) => name) },
      time: { startedAt: at, deadlineAt: "2026-12-10T13:00:00.000Z" },
    });
    expect(brief.requirements.join("\n")).toContain(diagnostic);
    expect(brief.constraints.join("\n")).toEqual(expect.stringContaining(`Team: ${teamPath}`));
    expect(brief.constraints.join("\n")).toMatch(/Tasks.*not.*Phases/i);
    expect(brief.constraints.join("\n")).toMatch(/Set Review: required and get one passing plan review verdict, from a reviewer who did not write the plan/);
    expect(brief.constraints.join("\n")).toContain("project-builder");
    expect(brief.constraints.join("\n")).toContain("2026-12-10T13:00:00.000Z");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
