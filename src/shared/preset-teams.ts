import type { Role, Runtime, Team } from "./team";

const opus = { agent: "claude", model: "claude-opus-5-5", surface: "chat" } as const;
const sonnet = { agent: "claude", model: "claude-sonnet-5-5", surface: "chat" } as const;
const haiku = { agent: "claude", model: "claude-haiku-5-5", effort: "low", surface: "chat" } as const;
const fable = { agent: "claude", model: "claude-fable-5-2", effort: "max", surface: "chat" } as const;
const codex = { agent: "codex", model: "gpt-5.5-codex", effort: "medium", surface: "chat" } as const;
const gemini = { agent: "gemini", model: "gemini-2.5-pro", effort: undefined, surface: "terminal" } as const;

const safeGit = "Never use git checkout or git stash to undo work, never push, never touch main.";
const receipt = (reviewer: "egm" | "readiness") =>
  `Return type="verdict", reviewer="${reviewer}", result="pass" only if the review passes, and digest="sha256:<64 lowercase hex characters>" computed over the raw frozen plan bytes. Report a failed result if the review does not pass. Do not write the review file.`;

function role(name: string, runtime: Runtime, instructions: string, folders: string[] = []): Role {
  return { name, ...runtime, folders, instructions };
}

export const PRESET_TEAMS: readonly { id: string; team: Team }[] = [
  {
    // Three roles pass one plan between them: the planner writes, the reviewer finds problems, the checker confirms each is settled.
    id: "plan-review",
    team: {
      version: 1,
      name: "Plan review team",
      mode: "team",
      lead: { ...opus, effort: "high" },
      goal: [
        "Use the orchestration skill. For manual Planning, draft with egm-draft. For factory Planning, use the plan template without egm-draft's interactive section gates; record proposed decisions as pending owner review and draft tasks against the exact Build roles and canonical team reference in the worker-held brief. The Plan gate is the owner decision point. Use Tasks only, without phase or entry tasks, and retain one unique candidate.",
        "Set Review: egm-required. Resolve findings, freeze final bytes and obtain the reviewer EGM verdict and egm-check readiness verdict for those bytes before completing Planning. Use egm-review for both reviews.",
        'Each Blocker or Major finding must have outcome:"fixed", or outcome:"rejected" or "deferred" with a nonblank reason; verdicts or resolution notes alone are not dispositions.',
        'Dispatch both literal receipt instructions: type="verdict", reviewer="egm" for reviewer or reviewer="readiness" for egm-check, result="pass" on success, and digest="sha256:<64 lowercase hex characters>" computed over the raw frozen plan bytes. Have each reviewer return its result and digest separately.',
        "The Planning lead alone writes the sibling .review.jsonl. Serially upsert both verdicts in one replacement regardless of arrival order, preserving finding history. Replace an existing verdict for the same reviewer and digest on re-review; do not append a duplicate.",
        "Any edit after freezing invalidates both verdicts: freeze again and repeat both reviews. Failed reviews or unresolved findings block completion and Plan check. Never write code; stop before any push or PR.",
      ].join(" "),
      roles: [
        role("planner", { ...opus, effort: "high" },
          "For manual Planning use egm-draft; for factory Planning use the plan template without its interactive approval gates, recording proposed decisions as pending owner review. Use the exact Build role names and canonical team reference from the worker-held brief. Check every file and symbol named with CodeGraph before citing it.", ["docs/plans/"]),
        role("reviewer", fable,
          `Use egm-review. Review the draft as a skeptic; return findings and, after resolution, the EGM result and digest of the frozen final bytes to the lead. ${receipt("egm")}`, ["docs/plans/"]),
        role("egm-check", { ...sonnet, effort: "medium" },
          `Use egm-review. Check dispositions and implementation readiness against the same frozen final bytes; return the readiness result and digest to the lead. ${receipt("readiness")}`, ["docs/plans/"]),
      ],
      candidates: [],
    },
  },
  {
    // Several roles build at once across worker, shared and UI files; they need a shared board, file claims and review.
    id: "plan-build",
    team: {
      version: 1,
      name: "Plan build team",
      mode: "team",
      lead: { ...opus, effort: "medium" },
      goal: `Implement an accepted plan from docs/plans/ in this repo (the request names the plan file). Lead: read the plan in full; its Decisions and Design sections are settled, do not reopen them. Turn its Steps and Files tables into the brief and board tasks, one task per step or file group. Members run only their own focused tests; the lead alone runs the checkpoint gates. ${safeGit} Use the orchestration skill.`,
      roles: [
        role("builder", codex,
          `Build the worker and shared steps. Commit small, on the session branch only. Use CodeGraph. ${safeGit}`, ["src/worker/", "src/shared/"]),
        role("builder-2", codex,
          `Build the UI steps; follow the design system in src/ui/styles.css. Use CodeGraph. ${safeGit}`, ["src/ui/"]),
        role("reviewer", fable,
          "Review each finished task against the plan and its tests. Use CodeGraph and test-driven-development."),
        role("tester", gemini,
          "Write and run the focused tests for each task. Use orca-cli.", ["tests/"]),
      ],
      candidates: [],
    },
  },
  {
    // Tester, evidence and reviewer check the same change, and each needs the others' results.
    id: "qa-live",
    team: {
      version: 1,
      name: "Live QA team",
      mode: "team",
      lead: { ...sonnet, effort: "medium" },
      goal: "Check the change live in Orca and in the dev harnesses. Record evidence (screenshots, command output) for every check in the run report.",
      roles: [
        role("tester", gemini, "Drive the harnesses and Orca; report what you saw. Use orca-cli.", ["dev/"]),
        role("evidence", { ...sonnet, effort: "medium" }, "Collect and label the evidence for each check. Use orca-cli."),
        role("reviewer", { ...opus, effort: "high" }, "Decide pass or fail per check from the evidence. Use CodeGraph."),
      ],
      candidates: [],
    },
  },
  {
    // One role runs fixed steps in order. Nothing to share, so the lead sends it one work packet.
    id: "release",
    team: {
      version: 1,
      name: "Release team",
      mode: "delegation",
      lead: { ...opus, effort: "medium" },
      goal: "Prepare the release and report the result; do not autonomously tag, publish or push.",
      roles: [
        role("releaser", { ...opus, effort: "medium" },
          "Run the release steps in order and stop on any failure. Report the files changed and the check output, including any failed step. Do not autonomously tag, publish or push. Never use git checkout or git stash to undo work."),
      ],
      candidates: [],
    },
  },
  {
    // A tracer and a sizer work on the same bug and compare notes on a shared board.
    id: "bug-triage",
    team: {
      version: 1,
      name: "Bug triage team",
      mode: "team",
      lead: { ...sonnet, effort: "medium" },
      goal: "Find the cause and the size of the reported bug. Do not fix it.",
      roles: [
        role("tracer", { ...sonnet, effort: "medium" }, "Trace the bug to its cause with CodeGraph and the logs."),
        role("sizer", haiku, "Estimate the size of the fix."),
      ],
      candidates: [
        { name: "debugger", ...opus, effort: "high", notes: "Add when a trace needs a second look at a crash or a race." },
      ],
    },
  },
  {
    // The fix, its review and its tests depend on each other, so they share a board.
    id: "bug-fix",
    team: {
      version: 1,
      name: "Bug fix team",
      mode: "team",
      lead: codex,
      goal: "Fix the bug the triage found, with a test that fails before the fix. Use CodeGraph.",
      roles: [
        role("fixer", codex, `Write the failing test, then the fix. Use CodeGraph. ${safeGit}`),
        role("reviewer", fable, "Review the fix and its test."),
        role("tester", gemini, "Run the suites the fix touches.", ["tests/"]),
      ],
      candidates: [],
    },
  },
  {
    // A designer lists what is off, a builder changes it and a checker confirms; they share a board.
    id: "ui-polish",
    team: {
      version: 1,
      name: "UI polish team",
      mode: "team",
      lead: { ...sonnet, effort: "medium" },
      goal: "Fix UI bugs and polish against the design canvas. Use impeccable.",
      roles: [
        role("designer", { ...sonnet, effort: "medium" }, "Compare with the design canvas and list what is off. Use impeccable.", ["src/ui/"]),
        role("builder", codex, `Make the changes the designer listed. ${safeGit}`, ["src/ui/"]),
        role("checker", haiku, "Check the result in the harness.", ["dev/"]),
      ],
      candidates: [],
    },
  },
  {
    // A writer and a reviewer work on the same pages, so they share a board.
    id: "docs-write",
    team: {
      version: 1,
      name: "Docs team",
      mode: "team",
      lead: { ...sonnet, effort: "low" },
      goal: "Write or update the docs the request names, matched to the code as it is now.",
      roles: [
        role("writer", { ...sonnet, effort: "low" }, "Write the docs; check each claim against the code. Use CodeGraph.", ["docs/", "README.md"]),
        role("reviewer", haiku, "Check the docs read clearly and match the code.", ["docs/"]),
      ],
      candidates: [],
    },
  },
];

export const PRESET_TEAM_IDS: readonly string[] = PRESET_TEAMS.map(({ id }) => id);
