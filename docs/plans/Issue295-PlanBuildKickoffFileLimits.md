# Issue #295: Check plan file limits before kickoff
Template: conductor-plan v1
Status: draft
Review: required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal
G1: Before recording a brief for an accepted plan, the plan-build lead identifies required files outside the plan's `Files` lists and existing test assertions likely to break, then asks the owner to approve all exceptions together at kickoff.
G2: The updated plan-build team file remains valid under the team schema.

## Requirements
1. Update the lead instructions in `.conductor/teams/plan-build.team.json`: before `agent-team brief`, inspect the plan's allowed file lists against implementation needs and identify existing test assertions the planned change will invalidate. Ask the owner for all file-list exceptions once, at kickoff, before the brief is recorded; do not defer discovery or ask piecemeal during build.
2. Preserve all unrelated team instructions and the existing roles, models, folders, and team structure.
3. Verify `.conductor/teams/plan-build.team.json` parses through the existing team schema test.

## Decisions
1. Proposed wording and placement in the lead instructions are pending owner review at the Plan gate. Keep the requested behavior; the builder may choose concise wording that clearly covers both checks and a single kickoff request for all exceptions. (applies to: 1)

## Design
### Lead's pre-brief review (applies to: 1)
The lead compares plan task `Files` lists with the files implementation and regression repairs may actually require. The lead also checks existing assertions affected by the planned behavior, rather than relying only on newly planned tests. Before recording the brief, the lead presents all required out-of-list files and any needed scope exceptions together and asks once at kickoff. No exception is silently added to a task's file authority.

## Constraints
1. Keep the change limited to the team instructions and a focused schema assertion if needed; no implementation code or unrelated team changes.
2. Do not push, merge, or release.

## Risks
K1 — Vague check leaves late file discovery unchanged — level 2 — guard: task completion requires explicit coverage of out-of-list files, old assertions, and one all-exceptions kickoff request — task 1

## Open Questions
Q1 — Exact wording and placement — blocks: none — pick: concise lead instruction, subject to owner review at Plan gate

## Tasks
### 1. Update plan-build lead pre-brief instructions
- Role: builder-tests-docs
- After: none
- Files: `.conductor/teams/plan-build.team.json`, `tests/team.test.ts`
- Done when: The lead instructions explicitly require checking needed files outside the plan's allowed `Files` lists and old test assertions the change will break before recording the brief; they say to ask for all exceptions once at kickoff. Existing team instructions and roles remain intact. In `tests/team.test.ts`, update the `plan-build.team.json` entry in `legacyHashes` to the SHA-256 of the new canonical serialized output, keeping the existing schema and round-trip assertions. `npm test -- tests/team.test.ts` passes.
### 2. Review the completed change plan
- Role: reviewer
- After: 1
- Files: none
- Done when: Review the implementation against this plan and the required behavior. Report findings; pass only when task 1's behavior and focused schema check are evidenced.

## Acceptance
1. `.conductor/teams/plan-build.team.json` contains the pre-brief check and single kickoff request for all exceptions, and its schema test passes.

## Gates
1. `.conductor/teams/plan-build.team.json` contains the pre-brief check and single kickoff exception request, and `npm test -- tests/team.test.ts` passes. (proves: G1, G2)

## Not in scope
1. Changing build implementation, other team files, or unrelated tests.
2. Merge, push, or release.
