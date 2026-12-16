import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parsePlan, projectPlan, TEMPLATE_V1, validatePlan } from "../src/shared/plan-template";

const single = `# Ship a checked plan
Template: conductor-plan v1
Status: draft
Review: optional
Mode: team
Rounds: 2
Plan approval: no
Team: \`Plan Build\`

## Goal
G1: An owner can confirm the board.

## Requirements
1. Record the board first.

## Decisions
1. Preserve the lead's existing confirmation.
   (applies to: 1)

## Design
### Store the draft (applies to: 1)
Write the draft before showing it.
\`\`\`markdown
## Goal
G1: A fenced example is not parsed.
\`\`\`

## Constraints
1. Never guess the owner's approval.

## Risks
K1 — orphaned draft — level 2 — guard: check the latest draft — phase 1
K2 — lost history — level 5 — guard: do not clean live history — task 1

## Open Questions
Q1 — Keep the copy? — blocks: none — pick: yes

## Tasks
### 1. Save draft
- Role: builder
- After: none
- Files: \`src/draft.ts\`
- Done when: \`npm test -- tests/draft.test.ts\` passes.
- Detail: Keep the original text.
### 2. Review draft
- Role: reviewer
- After: 1
- Files: none
- Done when: The reviewer finds no blocker.

## Acceptance
1. The owner sees tasks before kickoff.

## Gates
1. \`npm test\` passes. (proves: G1)

## Not in scope
1. Live deployment.
`;

function check(text = single, phase?: number) {
  return validatePlan(parsePlan(text), { phase, roles: ["builder", "reviewer"] });
}

const withPhases = single.replace("Team: `Plan Build`\n", "")
  .replace("## Tasks\n### 1.", "## Phases\n### Phase 1: Build\n- Team: Plan Build\n- Entry: none\n- Exit: Draft tests pass.\n#### 1.")
  .replace("### 2. Review draft", "### Phase 2: Review\n- Team: Review Team\n- Entry: 1\n- Exit: No blocker.\n#### 2. Review draft")
  .replace("- After: 1", "- After: none");

function lineOf(text: string, snippet: string): number {
  return text.split("\n").findIndex((line) => line.includes(snippet)) + 1;
}

describe("plan template", () => {
  it("projects a single phase, tagged prose, and risk instructions without advisory questions", () => {
    const result = check();
    expect(result.errors).toEqual([]);
    const projection = projectPlan(result.selection!);
    expect(projection).toMatchObject({
      team: "Plan Build", phase: null, phases: null, labels: [1, 2], entry: [], review: "optional",
      rounds: 2, planApproval: false, roles: ["builder", "reviewer"],
      brief: {
        title: "Ship a checked plan", goal: "G1: An owner can confirm the board.",
        requirements: ["Record the board first."],
        constraints: ["Never guess the owner's approval.", "Decision: Preserve the lead's existing confirmation."],
        acceptance: ["The owner sees tasks before kickoff.", "Gate: `npm test` passes. (proves: G1)"],
        outOfScope: ["Live deployment."],
      },
    });
    expect(projection.tasks[0]).toMatchObject({ role: "builder", after: [], files: ["src/draft.ts"] });
    expect(projection.tasks[0].detail).toContain("Plan task 1.");
    expect(projection.tasks[0].detail).toContain("Decision: Preserve the lead's existing confirmation.");
    expect(projection.tasks[0].detail).toContain("Store the draft\nWrite the draft before showing it.");
    expect(projection.tasks[0].detail).toContain("K1 — orphaned draft — level 2 — guard: check the latest draft");
    expect(projection.tasks[0].detail).toMatch(/K2.*level 5.*guard: do not clean live history[\s\S]*stop[\s\S]*owner[\s\S]*risk/i);
    expect(projection.tasks[0].detail).not.toMatch(/applies to:|fenced example|Keep the copy/);
    expect(projection.tasks[1]).toMatchObject({ role: "reviewer", after: [1], files: [] });
    expect(projection.tasks[1].detail).toContain("K1");
    expect(projection.tasks[1].detail).not.toMatch(/K2|Store the draft/);
    expect(JSON.stringify(projectPlan(check().selection!))).toBe(JSON.stringify(projection));
  });

  it("validates both actual plan phases and remaps global dependencies to local positions", () => {
    const text = readFileSync(new URL("../docs/plans/M2F5.5-PlanTemplate.md", import.meta.url), "utf8");
    const plan = parsePlan(text);
    const one = validatePlan(plan, { phase: 1, roles: ["builder-core", "builder-tests-docs", "reviewer"] });
    const two = validatePlan(plan, { phase: 2, roles: ["builder-ui", "ui-verifier", "reviewer"] });
    expect(one.errors).toEqual([]);
    expect(two.errors).toEqual([]);
    expect(projectPlan(one.selection!)).toMatchObject({ team: ".agents/teams/plan-build.team.json", labels: Array.from({ length: 13 }, (_, index) => index + 1), phase: 1, phases: 2 });
    const ui = projectPlan(two.selection!);
    expect(ui).toMatchObject({ team: ".agents/teams/ui-build.team.json", labels: [14, 15, 16, 17], phase: 2, phases: 2, entry: [7, 13] });
    expect(ui.tasks[2]).toMatchObject({ after: [2], detail: expect.stringContaining("Plan task 16.") });
  });

  it("blocks only the phase that contains tasks named by an open question", () => {
    const text = withPhases.replace("blocks: none", "blocks: 2");
    expect(check(text, 1).errors).toEqual([]);
    const result = check(text, 2);
    expect(result.selection).toBeNull();
    expect(result.errors).toContainEqual({ code: "PHASE_BLOCKED", line: lineOf(text, "Q1 —"), message: expect.stringMatching(/Q1.*2/) });
  });

  it("allows explicit anyone but does not staff it as a role", () => {
    const result = check(single.replace("Role: builder", "Role: anyone"));
    expect(result.errors).toEqual([]);
    expect(projectPlan(result.selection!)).toMatchObject({ roles: ["reviewer"], tasks: [{ role: null }, { role: "reviewer" }] });
  });

  it.each(["src//shared/./ipc.ts", "src\\shared\\.\\ipc.ts"])("forces review and projects the canonical protected path for %s", (path) => {
    const result = check(single.replace("src/draft.ts", path));
    expect(result.errors).toEqual([]);
    expect(projectPlan(result.selection!)).toMatchObject({
      review: "required",
      tasks: [{ files: ["src/shared/ipc.ts"] }, { files: [] }],
    });
  });

  it.each(["required", "egm-required"])("projects the header Review: %s as required", (value) => {
    const result = check(single.replace("Review: optional", `Review: ${value}`));
    expect(result.errors).toEqual([]);
    expect(projectPlan(result.selection!).review).toBe("required");
  });

  it("forces review for a multi-phase plan whose header says optional", () => {
    expect(withPhases).toContain("Review: optional");
    const result = check(withPhases, 1);
    expect(result.errors).toEqual([]);
    expect(projectPlan(result.selection!).review).toBe("required");
  });

  it("uses canonical paths for overlapping work and UI screen requirements", () => {
    const text = single.replace("After: 1\n- Files: none", "After: none\n- Files: src//./draft.ts");
    expect(check(text).errors).toContainEqual(expect.objectContaining({ code: "FILES_OVERLAP", line: lineOf(text, "- Files: src//./draft.ts") }));
    const ui = single.replace("src/draft.ts", "src//./ui/draft.ts");
    expect(check(ui).errors).toContainEqual(expect.objectContaining({ code: "SCREENS", line: lineOf(ui, "### 1.") }));
  });

  it("allows file overlap when an After path connects the tasks", () => {
    const text = single.replace("- Files: none", "- Files: src");
    expect(check(text).errors).toEqual([]);
  });

  it("ships a writer template whose commented alternate form is not parsed", () => {
    expect(TEMPLATE_V1).toContain("<!--");
    expect(TEMPLATE_V1).toContain("### Phase 1:");
    expect(TEMPLATE_V1).toContain("## Writer rules\n\n1. A task is one member's work in one turn or a few: if it needs two roles, split it.");
    expect(check(TEMPLATE_V1).errors.map((error) => error.code)).not.toContain("PLAN_FORM");
    expect(check(TEMPLATE_V1).errors.map((error) => error.code)).toContain("REQUIRED_VALUE");
  });

  it.each([
    ["TITLE", "Ship a checked plan", "", "# ", undefined],
    ["HEADER_KEY", "Mode: team", "Other: team", "Other:", undefined],
    ["HEADER_DUPLICATE", "Mode: team", "Mode: team\nMode: team", "Mode: team", undefined, 1],
    ["HEADER_VALUE", "Rounds: 2", "Rounds: 9", "Rounds:", undefined],
    ["HEADER_REQUIRED", "Mode: team\n", "", "# Ship", undefined],
    ["SECTION_REQUIRED", "## Goal", "## Goals", "# Ship", undefined],
    ["SECTION_DUPLICATE", "## Design", "## Design\n## Design", "## Design", undefined, 1],
    ["PLAN_FORM", "## Tasks", "## Task rows", "# Ship", undefined],
    ["LIST_ITEM", "1. Record the board first.", "- Record the board first.", "- Record", undefined],
    ["REQUIRED_VALUE", "Record the board first.", "TBD", "1. TBD", undefined],
    ["GOAL_ID", "G1: An owner", "G2: An owner", "G2: An owner", undefined],
    ["GATE_PROOF", " (proves: G1)", "", "1. `npm test`", undefined],
    ["GATE_PROOF", "(proves: G1)", "`(proves: G1)`", "1. `npm test`", undefined],
    ["GATE_PROOF", "(proves: G1)", "(proves: G1, G1)", "1. `npm test`", undefined],
    ["GOAL_UNKNOWN", "(proves: G1)", "(proves: G2)", "1. `npm test`", undefined],
    ["GOAL_UNPROVED", "## Requirements", "G2: The user sees the proof.\n\n## Requirements", "G2: The user", undefined],
    ["TAG_TARGET", "(applies to: 1)", "(applies to: 3)", "(applies to: 3)", undefined],
    ["TAG_TARGET", "(applies to: 1)", "(applies to: 1, 1)", "(applies to: 1, 1)", undefined],
    ["RISK_FORMAT", "K1 — orphaned draft", "K0 — orphaned draft", "K0 —", undefined],
    ["RISK_LEVEL", "level 2", "level 6", "K1 —", undefined],
    ["RISK_TARGET", "— phase 1", "— phase 2", "K1 —", undefined],
    ["QUESTION_FORMAT", "Q1 — Keep", "Q0 — Keep", "Q0 —", undefined],
    ["QUESTION_TARGET", "blocks: none", "blocks: 3", "Q1 —", undefined],
    ["PHASE_SELECTION", "Status: draft", "Status: draft", "## Tasks", 1],
    ["TASK_NUMBER", "### 2. Review", "### 3. Review", "### 3.", undefined],
    ["FIELD_KEY", "- Role: builder", "- Candidate: builder", "- Candidate:", undefined],
    ["FIELD_DUPLICATE", "- Role: builder", "- Role: builder\n- Role: builder", "- Role: builder", undefined, 1],
    ["FIELD_REQUIRED", "- Role: builder\n", "", "### 1.", undefined],
    ["ROLE_UNKNOWN", "Role: builder", "Role: lead", "- Role: lead", undefined],
    ["AFTER_REF", "- After: 1", "- After: 2", "- After: 2", undefined],
    ["FILES", "`src/draft.ts`", "../outside.ts", "- Files: ../outside", undefined],
    ["FILES_OVERLAP", "- After: 1\n- Files: none", "- After: none\n- Files: src", "- Files: src", undefined],
    ["DONE_WHEN", "The reviewer finds no blocker.", "Done", "- Done when: Done", undefined],
    ["SCREENS", "src/draft.ts", "src/ui/draft.ts", "### 1.", undefined],
    ["DETAIL_SIZE", "Keep the original text.", "x".repeat(8001), "### 1.", undefined],
    ["PLAN_SIZE", "## Requirements", `## Ignored\n${"é".repeat(131073)}\n## Requirements`, "# Ship", undefined],
  ] as const)("reports %s on its source line for %j", (code, before, after, snippet, phase, offset: number = 0) => {
    const text = single.replace(before, after);
    expect(check(text, phase).errors).toContainEqual(expect.objectContaining({ code, line: lineOf(text, snippet) + (offset ?? 0) }));
  });

  it("reports phase numbering, selection, Team placement, cross-phase After, and bad Entry on their source lines", () => {
    const rows = [
      [withPhases, "PHASE_SELECTION", "## Phases", undefined],
      [withPhases.replace("### Phase 2:", "### Phase 3:"), "PHASE_NUMBER", "### Phase 3:", 1],
      [withPhases.replace("Status: draft", "Status: draft\nTeam: Invalid"), "HEADER_VALUE", "Team: Invalid", 1],
      [withPhases.replace("- Entry: 1", "- Entry: 2"), "ENTRY_REF", "- Entry: 2", 2],
      [withPhases.replace("#### 2. Review draft\n- Role: reviewer\n- After: none", "#### 2. Review draft\n- Role: reviewer\n- After: 1"), "AFTER_REF", "- After: 1", 2],
    ] as const;
    for (const [text, code, snippet, phase] of rows) {
      expect(check(text, phase).errors).toContainEqual(expect.objectContaining({ code, line: lineOf(text, snippet) }));
    }
  });

  it("reports the first task above the phase limit", () => {
    const additions = Array.from({ length: 29 }, (_, index) => `### ${index + 3}. Follow-up\n- Role: builder\n- After: none\n- Files: src/f${index}.ts\n- Done when: Tests pass.\n`).join("");
    const text = single.replace("## Acceptance", `${additions}\n## Acceptance`);
    expect(check(text).errors).toContainEqual(expect.objectContaining({ code: "TASK_LIMIT", line: lineOf(text, "### 31.") }));
  });
});
