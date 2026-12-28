# Let leads update task file lists
Template: conductor-plan v1
Status: draft
Review: required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal
G1: A lead can update an existing task's file list, and task claims remain consistent with the updated list.

## Requirements
1. `tasks update` accepts a replacement `files` list for an existing task and reports conflicts without partially applying the change.
2. Updating file lists preserves the claim invariant: claims for files no longer in the task are released when safe, and the updated task's required files are claimed consistently when the task is actively held; conflicts with another working member are surfaced.
3. The task-update help and lead-facing agent instructions describe the `files` field.
4. `tests/task-board.test.ts` covers a changed file list, same-member shared claims, and a conflicting claim. `tests/worker.test.ts` covers a conflicting `files` update on a done task through the `tasks update` handler: it returns an error and leaves task state and claims unchanged.
5. Existing task update behavior remains intact when `files` is omitted.

## Decisions
1. Pending owner review: define the update contract as replacement of the task's complete file list, normalized consistently with task creation (applies to: 1, 2).
2. Pending owner review: reject a conflicting file-list update atomically, retaining both the prior task list and claims (applies to: 1, 2).
3. Pending owner review: permit list changes on task states already accepted by `tasks update`; for an actively held task, reconcile claims as part of the same update and do not silently revoke another member's claim (applies to: 1, 2).

## Design
### Update task files and reconcile claims (applies to: 1, 2)
Extend `TaskChange` in `src/shared/collab.ts` with optional `files`, then update `updateTasks` to normalize and reconcile the requested list with existing claims as one atomic transition. Follow the established `claimPaths`/`releaseClaims` rules; preserve unrelated claims, including a claim still required by another held task of the same member, and reject the whole change if a requested path overlaps a claim held by another working member. The per-member path claims are reconciled through the union of files across that member's held tasks. In the `src/worker/collab.ts` `tasks update` handler, propagate every `updateTasks` error and do not call `rejectTask` or otherwise reopen/reassign a task if the file-list update conflicts; the task and its claims must remain unchanged on rejection. Expose the field through the lead's `tasks update` tool schema in `src/worker/collab.ts`; `agent-team help tasks` is generated from that schema. Update the lead-facing instructions in `src/shared/prompt.ts` to explain that `tasks update` can replace `files`. Cover replacement, claim reconciliation, same-member shared claims, conflicting claims, and omission behavior in `tests/task-board.test.ts`.

## Constraints
1. Do not build concurrently with other work that changes `src/worker/collab.ts`; coordinate the Build schedule so this work has exclusive access to that file.
2. Do not change unrelated task lifecycle, claim ownership, or task-add behavior.
3. Do not merge or release.

## Risks
K1 — Updating claims while a task is actively owned can strand obsolete claims or expose in-progress files — level 3 — guard: reconcile claims atomically and retain conflict checks before applying the task change — task 1

## Open Questions
Q1 — Should the owner approve the proposed replacement, atomic-conflict, and active-task claim policies at the Plan gate? — blocks: none — pick: approve the proposed policies unless a different contract is required.

## Tasks
### 1. Add file-list updates and claim reconciliation
- Role: builder-core
- After: none
- Files: src/shared/collab.ts, src/worker/collab.ts
- Done when: `TaskChange` supports optional `files`; `tasks update` accepts replacement lists and `agent-team help tasks` documents the field because help is generated from the tool schema; `updateTasks` applies the task and claim transition atomically, reconciles claims through the union of files in the member's held tasks so a claim shared with another held task is not released, rejects conflicting claims without changing the prior task or claims, and leaves behavior unchanged when `files` is omitted. The `tasks update` handler propagates update errors and does not reopen/reassign a task when a file-list update conflicts; focused typecheck and relevant worker/shared tests pass. Do not start this task concurrently with any other task changing `src/worker/collab.ts`.

### 2. Add file-update tests and agent guidance
- Role: builder-tests-docs
- After: 1
- Files: tests/task-board.test.ts, tests/worker.test.ts, src/shared/prompt.ts
- Done when: `tests/task-board.test.ts` verifies replacement of an existing task's file list, same-member shared claims, and conflicting claims, including no partial task/claim mutation; `tests/worker.test.ts` verifies that a conflicting `files` update on a done task through `tasks update` returns an error and leaves task state and claims unchanged; lead-facing instructions tell leads that `tasks update` can replace `files`; focused tests pass. Keep this task from modifying `src/worker/collab.ts`.

### 3. Review the implementation
- Role: reviewer
- After: 1, 2
- Files: none
- Done when: independently review the implementation and test results against the requirements, including atomic conflict handling and claim preservation; report actionable findings to the lead and verify their resolution.

## Acceptance
1. `npm run typecheck` passes after implementation.
2. `npm test -- tests/task-board.test.ts tests/worker.test.ts` passes with shared-claim, conflicting-claim, and handler-level no-reopen assertions.
3. The task-update help output and lead-facing agent instructions document the updateable `files` list.
4. The reviewer returns one passing verdict and matching SHA-256 digest for the frozen final plan bytes.

## Gates
1. Owner approves or changes the pending file replacement, active-task claim reconciliation, and conflict behavior at the Plan gate before implementation. This owner decision blocks dispatch of tasks 1 and 2 (proves: G1).
2. Reviewer independently returns a passing verdict for the final frozen plan bytes before Planning completes (proves: G1).

## Not in scope
1. Building or changing other work that touches `src/worker/collab.ts` concurrently.
2. Merging or releasing the change.
