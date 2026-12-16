# Draft: Conductor Plan Template

Status: concept, not a plan. Written 2026-12-08. Nothing here is approved for building; a plan in `docs/plans/` picks parts of it up later. Roadmap item F5.5 (milestone M2) points here.

## 1. Why

A team lead turns work into a brief and a task board. Today it does that from whatever it is given: a five-line request from the conductor, a full plan in `docs/plans/`, or only a conversation with the owner. The same work can come out as different tasks from run to run, and nothing records whether the split was good.

The Conductor Plan Template is one plan layout that maps field for field onto what the lead records, so that:

1. A plan someone wrote turns into tasks the same way every time.
2. A lead that has to make the plan itself writes it in the same layout, and the owner approves a file rather than a chat message.
3. Each run records how well its plan held up, so the template and the lead's prompt can be improved from evidence.

## 2. What the lead records today

Checked in the source on 2026-12-08.

1. `agent-team brief` (`briefTool` in `src/worker/collab.ts`) takes:
   1. `brief`: `title`, `goal`, `requirements[]`, `acceptance[]`, `constraints[]`, `outOfScope[]` (`Brief` in `src/shared/collab.ts`).
   2. `tasks` (at most 30): `title`, `detail`, `role` (or `candidate` for a new job name), `after` (tasks it waits for, by id or 1-based position), `files`.
   3. `roles`, `rounds` (1 = work only, 2 adds a review round, at most 3), `planApproval` (members submit a plan per task), `reason` (auto mode).
2. The brief and tasks are stored as a pending brief under `~/.orca-conductor/`, not as a file in the repo.
3. `agent-team kickoff` starts the run only when its `userConfirmation` quotes words the owner sent after the brief was recorded (`userConfirmed`), or the owner pressed Confirm in the panel.
4. `addTasks` numbers the tasks `T1`, `T2`, … and turns `after` into dependencies; a task may only wait for an earlier one, so the board has no cycles. With no tasks, kickoff makes one generic task per role ("its part of the brief").
5. The plugin hands ready tasks to idle members of the matching role (`dispatchPlan`), starts members for roles with work (`unstaffedRoles`), and runs a review round in which members send back tasks that miss the brief.
6. The lead's planning instructions are hard-coded in `teamRules()` in `src/shared/prompt.ts`.

## 3. How today's plans map onto it

| # | Plan section | Brief field | Fit |
|---|---|---|---|
| 1 | Goal | `goal` | Direct |
| 2 | Steps, Dart phases | `tasks` | No role per task |
| 3 | Dart `depends:` | `after` | Direct |
| 4 | Files | task `files` | Per plan, not per task |
| 5 | Verification | `acceptance` | Direct |
| 6 | Not in scope | `outOfScope` | Direct |
| 7 | Decisions, Design | none | Squeezed into `constraints` |
| 8 | Gates, Evidence | none | Only `planApproval`, prose |

Rows 2, 4, 7 and 8 are where meaning is lost or re-invented by the lead.

## 4. The template (version 1)

Every section has one target in the brief. Sections the brief has no field for (Decisions, Design) are carried into the task details that need them, so members still see them.

```markdown
# <Title>                                  -> brief.title
Template: conductor-plan v1
Status: draft | approved (<who>, <date>)
Team: .conductor/teams/<name>.team.json · Mode: team · Rounds: 2 · Plan approval: no

## Goal                                    -> brief.goal
<one paragraph: what changes for the user, and why>

## Requirements                            -> brief.requirements[]
1. <what must be true when done>

## Decisions                               -> brief.constraints[] (and task details)
1. <settled choice, so no member re-decides it>

## Design                                  -> task details that need it
<the approach; short; link to longer notes>

## Constraints                             -> brief.constraints[]
1. <limits: no new dependencies, keep API X, stop before push>

## Tasks                                   -> tasks[]
### 1. <task title>
- Role: <role from the team file, or anyone>
- After: <earlier task numbers, or none>
- Files: <paths this task changes>
- Done when: <what done means for this task>  -> detail
- Screens: <UI tasks only: states to capture (empty, loaded, long text, error, narrow) and the design canvas board to match>  -> detail
- Detail: <context the member needs>          -> detail

## Acceptance                              -> brief.acceptance[]
1. <check, with the command or evidence that proves it>

## Gates                                   -> brief.acceptance[] + conductor stop points
1. <where the owner approves: plan, merge, release>

## Not in scope                            -> brief.outOfScope[]
1. <what this plan does not do>
```

Rules for writers (owner, conductor or lead):

1. A task is one member's work in one turn or a few: if it needs two roles, split it.
2. Every task names a role, or says "anyone" on purpose.
3. Two tasks that change the same file either wait for each other or go to the same role.
4. Every acceptance item says how it is checked.
5. At most 30 tasks (the `brief` tool's limit); a bigger plan is split into phases, each its own run.
6. A task that builds or changes a screen has a Screens line: the states to capture and the design canvas board to match. The UI build team's ui-verifier checks against it, and its lead asks the owner for one before kickoff if it is missing.

## 5. Path A: a plan already exists

1. Now (prompt only): the conductor's request names the plan file, and the lead copies its sections into `agent-team brief` field for field, inventing nothing. The owner's approval of the plan is quoted as the confirmation.
2. Later (code): `orca-conductor start --plan docs/plans/<name>.md` parses the file into the pending brief, like `dart.py plan import` does for Dart (`stellar-dart` skill, `references/plan-import.md`). It refuses placeholders, unknown roles and bad `After` references before anything starts. The lead only checks the plan against the code and reports gaps.
3. A plan marked `Status: approved` can start without a chat confirmation: the pre-approved brief path from `draft-software-factory-concept.md` §6.1.

## 6. Path B: no plan, so the lead makes one

What exists: intake (the lead asks up to five questions at a time), then the brief and tasks, then the owner's confirmation, which the plugin enforces.

Gaps:

1. The plan lives only in the run state, so it cannot be reviewed, compared or reused.
2. There is no design step and no review before the owner sees it.
3. Its shape depends on the lead's model and mood, since only `teamRules()` guides it.

Proposal:

1. During intake the lead writes `docs/plans/<name>.md` from this template (in its worktree), with `Status: draft`.
2. Optional review: a reviewer role, or a separate plan review, checks the draft against the template rules in §4.
3. The owner approves the file (`Status: approved`); that approval is the confirmation.
4. The lead records the brief from the file exactly as in Path A, so both paths end in the same place.

## 7. Improving the template and the prompt

The run already records the signals of a weak plan; nothing collects them yet:

1. Tasks members added during the run (`createdBy` is a role): work the plan missed.
2. Tasks sent back in the review round or by the lead, with their feedback: unclear done-when.
3. Member plans the lead rejected; tasks dropped or reassigned: wrong split or wrong role.
4. Stalled tasks (`stalledTasks`): tasks too big or blocked by something the plan did not say.
5. Rounds used against rounds planned.

Loop:

1. The plan header carries `Template: conductor-plan v<n>`; the run records it.
2. The run report shows the signals above per run.
3. Every few runs, the owner (or a review agent) reads the trend and changes the template, the writer rules in §4 or `teamRules()`, and bumps the version.
4. One change at a time, so a change in the numbers can be traced to it.

Caveat: `teamRules()` is compiled into the plugin, so prompt changes need a build and release. Loading the template and its rules from the repo (for example `docs/plans/conductor-plan-template.md`) would let the owner change them without a release. Inferred, not checked: whether a team file can carry lead instructions today.

## 8. Changes the fork would need

1. Template file in the repo, and the writer rules (§4).
2. `teamRules()`: fill the brief from the template; in Path B write the plan file first.
3. Run state: record the template version and the signals in §7; show them in the run report.
4. `orca-conductor start --plan`: parse and validate a plan into the pending brief.
5. Pre-approved start for plans marked approved (shared with the factory, F8 and F9).

## 9. Open questions

1. Should the Decisions and Design sections become brief fields, instead of being copied into task details?
2. Where does a Path B plan file live when the run is in a worktree: committed on the run's branch, or copied to the main checkout?
3. Is a separate plan review worth its cost for every lead-made plan, or only above a size?
4. Should the Dart plan template and this one merge into one file, with the Dart import reading the same sections?
