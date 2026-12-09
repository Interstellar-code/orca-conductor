import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkTeam } from "../src/shared/team";
import { importPlan } from "../src/worker/plan-import";

const plan = `# Checked plan
Template: conductor-plan v1
Status: draft
Review: optional
Mode: team
Rounds: 2
Plan approval: no
Team: Plan Build

## Goal
G1: The owner confirms the board.
## Requirements
1. Record it before kickoff.
## Decisions
1. Keep confirmation.
## Design
Read the draft as-is.
## Constraints
1. No launch on failure.
## Risks
none
## Open Questions
Q1 — Keep a copy? — blocks: none — pick: yes
## Tasks
### 1. Save draft
- Role: builder
- After: none
- Files: src/draft.ts
- Done when: Draft tests pass.
## Acceptance
1. The owner sees it.
## Gates
1. Draft tests pass. (proves: G1)
## Not in scope
1. Live deployment.
`;
const phased = plan.replace("Team: Plan Build\n", "")
  .replace("## Tasks\n### 1.", "## Phases\n### Phase 1: Build\n- Team: Plan Build\n- Entry: none\n- Exit: Tests pass.\n#### 1.")
  .replace("## Acceptance", "### Phase 2: Review\n- Team: Review Team\n- Entry: 1\n- Exit: No blocker.\n#### 2. Review draft\n- Role: reviewer\n- After: none\n- Files: none\n- Done when: The reviewer finds no blocker.\n## Acceptance");
const required = plan.replace("Review: optional", "Review: egm-required");
const planPath = "docs/plans/build.md";
const reviewPath = "docs/plans/build.review.jsonl";
const digest = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
const summary = (reviewer: string, text: string, verdict = "pass") => ({ type: "verdict", reviewer, result: verdict, digest: digest(text) });

let root: string;
const resolveTeam = vi.fn(async (name: string) => {
  const checked = checkTeam({ version: 1, name, mode: "team", lead: { agent: "claude" }, roles: [
    { name: name === "Review Team" ? "reviewer" : "builder", agent: "claude", folders: [], instructions: "Complete assigned work." },
  ] });
  if (!checked.ok) throw new Error(checked.errors.join("; "));
  return { team: checked.team, source: { kind: "file" as const, file: `.conductor/teams/${name === "Review Team" ? "review" : "build"}.team.json` } };
});

beforeEach(async () => {
  resolveTeam.mockClear();
  root = await mkdtemp(join(tmpdir(), "conductor-plan-import-"));
  await mkdir(join(root, "docs/plans"), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function reviews(...rows: object[]) {
  await writeFile(join(root, reviewPath), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}

async function run(input: { path?: string; phase?: number; entry?: string } = {}) {
  return importPlan({ root, path: planPath, resolveTeam, source: "lead-draft", ...input });
}

function git(...args: string[]) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

describe("importPlan", () => {
  it("returns exact-byte provenance and a normalized pending brief while treating approved as informational", async () => {
    const text = plan.replace("Status: draft", "Status: approved (Owner, 2026-12-09)").replaceAll("\n", "\r\n");
    await writeFile(join(root, planPath), text);
    expect(await run()).toMatchObject({ ok: true, team: { source: { file: ".conductor/teams/build.team.json" } },
      warnings: [expect.stringMatching(/approved.*(informational|not approval|not authorization)/i)],
      pending: { roles: ["builder"], plan: { path: planPath, digest: digest(text), phase: null, phases: null, labels: [1], source: "lead-draft", entry: null, review: "not-required" } },
    });
    expect(resolveTeam).toHaveBeenCalledWith("Plan Build");
  });

  it("accepts independent verdict summaries and resolved findings only for the exact bytes", async () => {
    await writeFile(join(root, planPath), required);
    await reviews(
      { type: "finding", severity: "Blocker", outcome: "fixed" },
      { type: "finding", severity: "major", outcome: "rejected", reason: "Not applicable." },
      { type: "finding", severity: "Major", outcome: "deferred", reason: "Separate phase." },
      { type: "finding", severity: "minor" },
      summary("egm", required), summary("readiness", required),
    );
    expect(await run()).toMatchObject({ ok: true, pending: { plan: { review: "required-passed", digest: digest(required) } } });
    await writeFile(join(root, planPath), `${required}\n`);
    expect(await run()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_REQUIRED", path: reviewPath })] });
  });

  it.each([
    ["duplicate verdict", [summary("egm", required), summary("egm", required), summary("readiness", required)], "REVIEW_DUPLICATE", 2],
    ["a fail", [summary("egm", required, "fail"), summary("readiness", required)], "REVIEW_FAILED", 1],
    ["additional verdict keys", [{ ...summary("egm", required), extra: true }, summary("readiness", required)], "REVIEW_FORMAT", 1],
    ["an unknown reviewer", [summary("assistant", required), summary("readiness", required)], "REVIEW_FORMAT", 1],
    ["a bad digest", [{ ...summary("egm", required), digest: "sha256:nope" }, summary("readiness", required)], "REVIEW_FORMAT", 1],
    ["open Major", [summary("egm", required), summary("readiness", required), { severity: "mAjOr" }], "REVIEW_FINDING", 3],
    ["deferred Blocker without reason", [summary("egm", required), summary("readiness", required), { severity: "Blocker", outcome: "deferred", reason: " " }], "REVIEW_FINDING", 3],
    ["metadata that mimics a verdict", [{ ...summary("egm", required), type: "note" }, summary("readiness", required)], "REVIEW_REQUIRED", null],
  ] as const)("refuses review evidence with %s on its source line", async (_label, rows, code, line) => {
    await writeFile(join(root, planPath), required);
    await reviews(...rows);
    const result = await run();
    expect(result).toMatchObject({ ok: false, errors: expect.arrayContaining([expect.objectContaining({ path: reviewPath, code, line })]) });
  });

  it("rejects malformed JSON and does not use a .review-state.json sibling", async () => {
    await writeFile(join(root, planPath), required);
    await writeFile(join(root, "docs/plans/build.review-state.json"), JSON.stringify(summary("egm", required)));
    expect(await run()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_REQUIRED", path: reviewPath })] });
    await writeFile(join(root, reviewPath), "\nnot json");
    expect(await run()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_FORMAT", path: reviewPath, line: 2 })] });
    expect((await readdir(join(root, "docs/plans"))).sort()).toEqual(["build.md", "build.review-state.json", "build.review.jsonl"]);
  });

  it.each(["src/shared/ipc.ts", "src/shared/collab.ts", "src/shared/team.ts", "src/worker/store.ts", "src/custom/approval-gate.ts"])("forces review for %s despite the optional header", async (file) => {
    const text = plan.replace("src/draft.ts", file);
    await writeFile(join(root, planPath), text);
    expect(await run()).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_REQUIRED" })] });
    await reviews(summary("egm", text), summary("readiness", text));
    expect(await run()).toMatchObject({ ok: true, pending: { plan: { review: "required-passed" } } });
  });

  it("forces review for phased plans, then scopes question blocking and team roles to the selected phase", async () => {
    const text = phased.replace("blocks: none", "blocks: 2");
    await writeFile(join(root, planPath), text);
    expect(await run({ phase: 1 })).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "REVIEW_REQUIRED" })] });
    await reviews(summary("egm", text), summary("readiness", text));
    expect(await run({ phase: 1 })).toMatchObject({ ok: true, pending: { roles: ["builder"] } });
    expect(await run({ phase: 2 })).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "PHASE_BLOCKED", message: expect.stringMatching(/Q1 blocks tasks 2/) })] });
  });

  it("requires a commit already in the selected workspace's HEAD history for a later phase", async () => {
    await writeFile(join(root, planPath), phased);
    await reviews(summary("egm", phased), summary("readiness", phased));
    git("init", "-b", "test");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "entry");
    const entry = git("rev-parse", "HEAD");
    const tree = git("rev-parse", "HEAD^{tree}");
    const unrelated = git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit-tree", tree, "-m", "other root");
    git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "head");
    for (const bad of [undefined, unrelated, "missing-ref", "--help"]) {
      expect(await run({ phase: 2, entry: bad })).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "ENTRY_REF" })] });
    }
    expect(await run({ phase: 2, entry })).toMatchObject({ ok: true, pending: { roles: ["reviewer"], plan: { phase: 2, entry, labels: [2] } } });
    expect(resolveTeam).toHaveBeenCalledWith("Review Team");
  });

  it("refuses symlink components, outside or absolute paths, non-Markdown files, directories and oversized bytes", async () => {
    const path = join(root, planPath);
    await writeFile(path, plan);
    await symlink(path, join(root, "linked.md"));
    await symlink(join(root, "docs/plans"), join(root, "linked-dir"));
    await writeFile(join(root, "notes.txt"), plan);
    await mkdir(join(root, "directory.md"));
    await writeFile(join(root, "huge.md"), "é".repeat(131073));
    for (const candidate of [path, "../escape.md", "linked.md", "linked-dir/build.md", "notes.txt", "directory.md", "huge.md"]) {
      expect(await run({ path: candidate })).toMatchObject({ ok: false });
    }
    expect(resolveTeam).not.toHaveBeenCalled();
    expect((await readdir(join(root, "docs/plans"))).sort()).toEqual(["build.md"]);
  });

  it("refuses roles not fixed on the resolved team", async () => {
    await writeFile(join(root, planPath), plan.replace("Role: builder", "Role: not-a-role"));
    const result = await run();
    expect(result).toMatchObject({ ok: false, errors: [expect.objectContaining({ code: "ROLE_UNKNOWN", path: planPath, message: expect.stringContaining("not-a-role") })] });
  });
});
