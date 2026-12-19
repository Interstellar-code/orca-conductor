# Spec-driven workstream
Template: conductor-plan v1
Status: draft
Review: required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: This repository has a new workstream, `spec-driven`, beside Development and Support, that takes one large feature from request to Release gate through a written spec the owner approves before planning.
G2: The method text lives in two skills, `spec-driven` and `spec-review`, adapted from BMAD with its licence notice, and no BMAD tool, script or package is installed.
G3: A malformed spec or review report returns to the team that wrote it, and an unmet requirement or an open finding cannot reach QA, because a script decides and not an agent.
G4: Two real features have gone through the workstream, and their rework rounds and owner review time are recorded beside two comparable Development items, so the owner can decide whether it becomes a built-in preset.

## Overview

Timing: after v1.0 (M7). Nothing here starts before the v1.0.0 release is tagged.

Sources read on 2026-12-19: BMAD-METHOD commit `466d382` (`skills/method/bmad-agent-po`, `bmad-build-auto`, `bmod-method/doc-templates`) and spec-kit commit `ef49c03` (`templates/commands/converge.md`, for the idea of checking code against every requirement).

What goes where:

| Element | From BMAD | In Conductor |
|---|---|---|
| Method text | Requirement rules, review prompts | Two skills |
| Agent personas | PM, architect, UX | Roles in team files |
| Order of work | Its step files | Workstream file |
| Pass or fail checks | Triage rules | One script, four commands |
| Approvals | Chat confirmations | Owner gates |
| Not taken | Ticket tree, build skills, installer | Task board, Build team |

What main looks like today, with the facts this plan rests on:

- A team block has `skills` and an `exit`; `exit.by: "command"` names a project command (`src/shared/workstream-flow.ts`, `blockSchema`). A failed exit re-enters the same stage (`finishExit` in `src/shared/engine.ts`).
- A `check` command block follows `yes` on exit 0 and `no` on any other exit code (`commandOutcome` in `src/shared/command-block.ts`). Only the exit code travels on, not the output.
- A stage brief carries the previous stage's note, plan path, files and failure (`buildStageBrief` in `src/shared/stage-brief.ts`). A command block does not replace that result, so Build re-entered from a check after Review sees Review's note and files.
- A rework limit counts every visit to the target block, the first one and owner send-backs included, and all links into that block share the count (`openBlock` in `src/shared/engine.ts`, `reworkState` in `src/shared/gates.ts`). The default is 2 and the highest allowed is 5. Past the limit the item escalates to the owner.
- A decision block with `by: "lead"` is refused, and rules see only labels, kind and files (`decide` in `src/worker/decisions.ts`). That is why the checks are command blocks.
- The plan check accepts one new or changed plan under `docs/plans/`, so specs live in `docs/specs/`.
- Build starts only behind a Plan gate whose approval matches the imported plan (`src/worker/stage-runner.ts`).
- Commands run in the item's checkout, but the command list, workstreams and teams are read from the root checkout.
- A role takes at most three skills (`RoleSchema` in `src/shared/team.ts`).

## Requirements

1. `.conductor/workstreams/spec-driven.flow.json` defines, in order: Intake, Spec (team `spec-write`), Spec gate (purpose `review`), Planning (team `plan-review`), Plan check (point `plancheck`), Plan approval (purpose `plan`), Build (team `plan-build`), Tests pass? (command `unit`), Review (team `spec-review`), Request still right? (command `owner-check`), Nothing left to fix? (command `fix-check`), QA (team `qa-live`), Release gate (purpose `release`), Release (team `release`), Shipped.
2. Links back: Spec gate `changes` to Spec; Plan check `no` and Plan approval `changes` to Planning; Tests pass? `no` to Build, max 4; Request still right? `no` to Spec, max 5; Nothing left to fix? `no` to Build, max 4; Release gate `changes` to QA. The team blocks set `reworkMax`: Spec 5, Planning 4, Build 4, Review 4. These are total visits, so Build gets its first visit and three more. Build's only `approved` link comes from Plan approval.
3. Spec exits by command `spec-check` and Review exits by command `report-check`. The other team stages keep the exits they have in `development.flow.json`.
4. Spec, Planning and Build carry the skill `spec-driven`; Build keeps `codegraph`; Review carries `spec-review`; QA keeps `orca-cli`.
5. A spec is one file, `docs/specs/<slug>.md`, with these sections: Outcome, Requirements, Invariants, Edge cases, Boundaries, Open questions, Decisions. Each requirement is one line, `- **REQ-01 — <handle>:** WHEN <trigger>, the system shall <response>.`, and a failure rule uses `IF <condition>, THEN the system shall <response>.` Invariants use `INV-01` and the same form.
6. Open questions hold at most five entries, each with a recommended answer. The Spec team never answers a product question itself. The owner answers at the Spec gate with Send back and a note; the team moves each answer to Decisions with its date. Approving with questions open accepts the recommended answers, and Planning records them as pending decisions.
7. The `spec-driven` skill tells Planning to link the spec from the plan's Overview and to name the REQ and INV ids each task covers in that task's Detail. It tells Planning to edit the item's existing plan on a second pass, never to add another plan file. It tells Build, when the previous stage's files or note name a review report, to read that report and fix only the findings with route `fix` and the requirements that are not `met`.
8. The `spec-write` team has a lead and the roles `product`, `architect`, `ux` and `skeptic`. `ux` gets work only when the request changes a screen. `skeptic` runs on a different model family from `product`, never edits the spec, and has its own tab.
9. The `spec-review` team has a lead and four read-only roles, each with its own tab: `faults`, `edge-cases`, `test-gaps` and `intent`. `faults` sees only the diff. `intent` sees the original request and the diff, not the plan. No role runs on the model that built the code where another is available.
10. The Review lead verifies every finding at its cited line before giving a verdict, records every finding including rejected ones, and changes no product code. The lead writes `docs/specs/<slug>.review.json`, commits it, lists it in the task's Files, and names it with the open finding ids in the closing note. The report, with a new `reviewed` hash, is rewritten in every Review visit.
11. The review report has `version` (1), `spec`, `reviewed` (full commit hash), `coverage[]` (`id`, `status`: `met`, `partial`, `missing` or `contradicts`, `evidence`) and `findings[]` (`id`, `reviewer`, `claim`, `file`, `line`, `verdict`: `high`, `medium`, `low`, `false` or `unverified`, `route`: `fix`, `owner`, `later` or `reject`, `evidence`).
12. Routes: `fix` is a defect Build can repair within the approved plan; `owner` needs a changed requirement or plan; `later` was there before this change or could not be settled; `reject` was disproved, or is a `low` not worth fixing.
13. `scripts/spec-check.mjs` is plain Node with no dependency and reads only. It takes one mode: `spec`, `report`, `owner` or `fixes`. It finds the one spec, a file matching `docs/specs/*.md` other than `README.md`, added or changed since the merge base with `origin/main` (`main` when there is no remote), untracked files included. Zero or several is a failure that lists what it found.
14. Mode `spec` fails on a missing section, no requirement, a duplicate or malformed id, a requirement line without exactly one `shall`, a placeholder (`TBD`, `TODO`, `<...>`), more than five open questions, or a question without a recommended answer.
15. Mode `report` fails when the report is missing or breaks Requirement 11, when coverage does not list every REQ and INV id of the spec exactly once, when any evidence is empty, when a `high` or `medium` finding has route `reject`, or when files other than the report changed after `reviewed`, committed or not. It does not fail because work is left to do.
16. Mode `owner` fails when any finding has route `owner`. Mode `fixes` fails when any coverage status is not `met` or any finding has route `fix`. Both also fail when mode `report` would.
17. Every failure prints one line per problem with the file and the id, and exits 1.
18. `.conductor/factory.json` gains the commands `spec-check`, `report-check`, `owner-check` and `fix-check`, each `node scripts/spec-check.mjs <mode>` with a 5 minute timeout and scope `spec-driven`. Nothing else in the file changes, and no routing rule is added: the owner sends items to this workstream from the Inbox during the pilot.
19. Each skill folder carries BMAD's MIT licence text and names the commit it was adapted from. "BMAD" appears only in that credit, never in a skill, role or workstream name, because the name is a trademark.

## Decisions

1. Method text is adapted into our own skills. BMAD is not installed, because its build skill writes its own plan, starts its own subagents and commits, and its ticket tree would be a second task board. (applies to: 1, 2)
2. Skills hold how to do the work, team files hold who does it, the workstream holds the order, and the script holds pass or fail. No rule is written in two of them. (applies to: 1, 2, 3, 4, 5)
3. One script with four modes, not four scripts, so finding the spec and reading the report exist once. (applies to: 3)
4. The four reviewers become separate roles on different models, and a lead who did not build the change judges the findings. In BMAD the building session judges them. (applies to: 2, 4)
5. The report is JSON, following the rule for review files in AGENTS.md. (applies to: 2, 3)
6. A wrong or incomplete request goes back through Spec and its gate, so Build never guesses at a requirement. (applies to: 2, 5)
7. One work item is one feature. Splitting a large item into several is left out because the engine has no such step. (applies to: 1)
8. BMAD's size-based routing becomes the owner's choice for the pilot: large or unclear features go here, small ones go to Development. (applies to: 6)

## Design

### The loop after Build (applies to: 2, 3, 5)

Review writes the report and `report-check` proves it is complete and describes the current commit; if not, Review runs again. `owner-check` then sends requirement problems to Spec, and `fix-check` sends defects to Build. A later Build commit makes the old report stale, so a second review cannot be skipped. Nothing commits between Review and the two checks, and the checks do not run again after QA. The failure text Build receives only names the failed check, so Build relies on the report. The script proves that the report is complete and consistent. It cannot prove that the evidence is true; that rests on independent reviewers and the owner's Release gate.

### What is adapted from BMAD (applies to: 1, 2)

- From `bmad-agent-po/references/spec.md`, `assets/epic-template.md` and `template-prd-epic.md`: requirement form, stable ids, invariants, and recording open questions instead of inventing answers. Left out: OKRs, programs, initiatives, epics, the memory log and trackers.
- From `bmad-build-auto/step-04-review.md`: verify each finding first, then verdict and route; keep rejected findings on record.
- From `bmad-build-auto/customize.toml` and `review-prompts/`: the four reviewer prompts. The rule that a reviewer must produce a minimum number of findings is left out, because it invites invented ones.

### Installing the skills (applies to: 1, 2, 6)

The sources are in `skills/` in this repository so the report format and the script that reads it change together. Members only see installed skills, so the owner links both folders into `~/.agents/skills` and `~/.claude/skills` and rescans in Conductor. The plugin install does not ship `skills/`; that is decided if the workstream becomes a preset.

## Constraints

1. No change under `src/`, `dist/` or `orca-plugin.json`. If a task turns out to need one, stop and report it to the lead.
2. Do not edit `plan-review`, `plan-build`, `qa-live` or `release` teams, or the Development and Support workstreams.
3. No new dependency. Node and npm only.
4. Each `SKILL.md` stays under 200 lines; longer material goes in its `references/` folder.
5. Start only after v1.0.0 is tagged, from the `.conductor/factory.json` that M7F23.1 leaves behind.

## Risks

K1 — Build re-enters with the plan's original tasks and repeats them instead of fixing the findings — level 4 — guard: the skill's Build section, plus a forced rework round in the owner's first pilot item — task 1
K2 — the workstream costs more tokens and owner time than it saves — level 3 — guard: the pilot compares it with Development, and it stays out of the presets until the owner decides — task 6
K3 — the Review lead marks requirements met without proof — level 4 — guard: evidence is required for every id, four separate reviewers, and the Release gate stays with the owner — task 2
K4 — the check finds the wrong spec when main has moved — level 3 — guard: merge-base lookup and tests with a moved main, zero specs and two specs — task 3
K5 — a member's agent cannot see the skills — level 3 — guard: the stage skill check and the owner's install step — task 6

## Open Questions

Q1 — Where do the skill sources live? — blocks: none — pick: `skills/` in this repository, next to the script that reads their report; the alternative is the orca-skills repository, which syncs hosts but can drift from the script
Q2 — Which models run the new roles? — blocks: none — pick: `product` and both leads on claude opus at high effort, `skeptic`, `faults` and `edge-cases` on omp with gpt-6.2-sol, `architect`, `ux`, `test-gaps` and `intent` on claude sonnet at medium effort; write the full ids the existing team files use, such as `openai-codex/gpt-6.2-sol` and `claude-sonnet-5-5`
Q3 — Should finished specs be merged into one living spec, as OpenSpec does? — blocks: none — pick: not in the pilot; keep one file per feature and decide from the pilot

## Tasks

### 1. Write the spec-driven skill
- Role: builder-core
- After: none
- Files: skills/spec-driven/SKILL.md, skills/spec-driven/references/spec-template.md, skills/spec-driven/references/requirement-rules.md, skills/spec-driven/LICENSE-THIRD-PARTY
- Done when: `wc -l skills/spec-driven/SKILL.md` is under 200, the file has separate Spec, Planning and Build sections covering Requirements 5 to 7, and `rg -i bmad skills/spec-driven` matches only the licence file and one credit line
- Detail: Read the BMAD files named in the Design at commit 466d382. Rewrite for Conductor: no tickets.py, uv, personas, config variables or chat menus. The template file holds one complete short example spec in a fenced block tagged `markdown example-spec`, which Task 3 reads as its valid fixture.

### 2. Write the spec-review skill
- Role: builder-core
- After: 1
- Files: skills/spec-review/SKILL.md, skills/spec-review/references/faults.md, skills/spec-review/references/edge-cases.md, skills/spec-review/references/test-gaps.md, skills/spec-review/references/intent.md, skills/spec-review/references/report-format.md, skills/spec-review/LICENSE-THIRD-PARTY
- Done when: `SKILL.md` is under 200 lines, tells the lead to verify, judge, route and write the report as in Requirements 10 to 12, and `report-format.md` holds one valid example report for the example spec of Task 1
- Detail: Each reference file is the full brief for one reviewer and says what that reviewer must not read. State that finding nothing is a valid result. Put the example report in a fenced block tagged `json example-report`, with `reviewed` set to forty zeros.

### 3. Write the check script and its tests
- Role: builder-core
- After: 1, 2
- Files: scripts/spec-check.mjs, tests/spec-check.test.ts
- Done when: `npm test -- tests/spec-check.test.ts` passes with a failing case for every rule in Requirements 13 to 16, and the example spec and report from Tasks 1 and 2 pass
- Detail: Tests build temporary Git repositories. They read the two tagged example blocks and replace the forty zeros with the temporary repository's commit. Cover a moved main, no remote, zero and two specs, an untracked spec, a stale `reviewed` commit, an uncommitted code change after review, and a report committed after `reviewed`.

### 4. Add the two teams
- Role: builder-core
- After: 1, 2
- Files: .conductor/teams/spec-write.team.json, .conductor/teams/spec-review.team.json
- Done when: both files parse with the team schema in `src/shared/team.ts` and match Requirements 8 and 9, shown by a one-off `npx tsx` or Vitest check quoted in the report
- Detail: Use the models in Q2 unless the owner changed them. Role instructions stay short and point to the skill section or reference file, because the skills hold the method.

### 5. Add the workstream, the commands and a config test
- Role: builder-core
- After: 3, 4
- Files: .conductor/workstreams/spec-driven.flow.json, .conductor/factory.json, tests/spec-driven-config.test.ts
- Done when: `npm test -- tests/spec-driven-config.test.ts` passes: the flow parses, `validateFlow` returns no problem with the real settings and teams, every link of Requirement 2 exists with its limit, the four `reworkMax` values match, and the four commands resolve only for `spec-driven`
- Detail: Copy block and link shapes from `development.flow.json`. Assert links by source, branch and target, not by position or id.

### 6. Document the workstream and the pilot
- Role: builder-tests-docs
- After: 5
- Files: README.md, AGENTS.md, docs/specs/README.md, docs/plans/PostV1-SpecDrivenPilot.md
- Done when: README says when to use Spec-driven and when to use Development, AGENTS.md lists `docs/specs/` and `skills/`, and the pilot file has the install steps, a forced rework step and an empty results table
- Detail: Results table columns: item, workstream, size in changed lines, Spec rounds, Build rounds, owner minutes, defects found after merge. Two rows for this workstream and two for Development.

### 7. Review the change
- Role: reviewer
- After: 6
- Files: none
- Done when: one board post lists findings with file and line evidence against every requirement, or says none, and confirms that nothing under `src/` or `dist/` changed

## Acceptance

1. `npm run typecheck` and `npm test` pass on the final commit.
2. `git diff --name-only main...HEAD` lists only files named in the tasks.
3. Running each mode of `node scripts/spec-check.mjs` on a valid and a broken example gives exit 0 and 1, with the output quoted in the report.
4. In Orca, the owner opens Workstreams and sees Spec-driven with no flow problem.
5. The pilot results table is filled in from two real features and two comparable Development items.

## Gates

1. The owner approves this plan, including the picks for Q1 to Q3, after a separate plan review passes (proves: G2)
2. The owner merges the pull request after Acceptance 1 to 3 (proves: G3)
3. The owner installs the skills, sees Acceptance 4 and sends the first item through, including one forced rework round (proves: G1)
4. The owner reads the pilot results and decides: preset, keep for this project only, or remove (proves: G4)

## Not in scope

1. Engine, worker or board changes, including automatic sizing and splitting one item into several.
2. A built-in preset, or shipping the skills with the plugin.
3. BMAD's ticket tree, installer, customisation layer, trackers and unattended build skill.
4. A living spec merged across features, and the retrospective step; both are candidates after the pilot.
