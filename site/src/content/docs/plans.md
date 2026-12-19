---
title: "Plans"
description: "The plan file format, how to import and start a plan, how phases work, and the approval records that let a plan start without a chat confirmation."
lead: "A plan is one Markdown file that becomes a brief and a task board. This page covers the format, importing, phases, review and approval records."
order: 5
---

A team can start from a written plan instead of a brief the lead writes itself. The plan is a Markdown file in the conductor-plan v1 format, kept in `docs/plans/`. Both ways of importing a plan check it the same way, so the same file always becomes the same brief and the same task board. The blank template is [conductor-plan-template.md](https://github.com/Interstellar-code/orca-conductor/blob/main/docs/plans/conductor-plan-template.md) in the repository.

## The plan format

The file starts with a title and a header block, then the sections in a fixed set.

| Header | Value |
| --- | --- |
| `Template` | `conductor-plan v1` |
| `Status` | `draft`, or `approved` with an optional note in brackets. Informational only. |
| `Review` | `required` or `optional` |
| `Mode` | `team` |
| `Rounds` | A whole number from 1 to 3. The template uses 2. |
| `Plan approval` | `yes` or `no` |
| `Team` | The team file, for a plan with one task list. Not allowed in a plan with phases. |

The sections are `Goal`, `Requirements`, `Decisions`, `Design`, `Constraints`, `Risks`, `Open Questions`, `Tasks` (or `Phases`), `Acceptance`, `Gates` and `Not in scope`. Each must be present.

1. `Goal` lists goals as `G1:`, `G2:` and so on, each a checkable outcome.
2. `Requirements`, `Constraints`, `Acceptance` and `Not in scope` are numbered lists.
3. `Decisions` is a numbered list. An item can end with `(applies to: 1, 2)` to name the tasks it covers.
4. `Gates` is a numbered list. Each gate ends with `(proves: G1)`, and every goal must be proved by some gate.
5. `Risks` and `Open Questions` hold `none` or one line per entry, in these shapes. A level 5 risk makes the lead stop and ask you before it starts that task.

   ```text
   K1 — The migration can lose rows — level 5 — guard: dry run first — task 2
   Q1 — Which locale files? — blocks: 3 — pick: only en and de
   ```

   A question that blocks a task of the selected phase refuses the start and names the question. A question with `blocks: none` is advisory.
6. `Tasks` holds numbered task headings and fields. A task list, or each phase, has at most 30 tasks.

### Tasks

```text
### 1. Add the toggle
- Role: frontend
- After: none
- Files: web/src/settings.tsx
- Done when: npm test -- settings passes
```

1. `Role` names a fixed role of the team, or `anyone`.
2. `After` lists earlier tasks of the same phase, or `none`.
3. `Files` lists repository-relative paths, or `none` for a review task. Two tasks that change the same file must wait for each other or share a role.
4. `Done when` names a command or something you can observe. A bare "done" or "works" is refused.
5. `Screens` and `Detail` are optional, with one exception: `Screens` is required when the role is `builder-ui` or `ui-verifier`, or a file is under `src/ui` or `docs/designs`. It must name the states to capture and a board of Conductor's own design canvas.

Task numbers run through the whole plan in order, starting at 1.

### A complete plan

```text
# Dark mode toggle
Template: conductor-plan v1
Status: draft
Review: required
Mode: team
Rounds: 2
Plan approval: yes
Team: .conductor/teams/web.team.json

## Goal
G1: The settings page has a dark mode toggle that survives a reload.

## Requirements
1. The toggle sits in the Appearance section.

## Decisions
1. Store the choice in local storage. (applies to: 1)

## Design
### Approach
One toggle, read at startup.

## Constraints
1. No new dependencies.

## Risks
none

## Open Questions
none

## Tasks
### 1. Add the toggle
- Role: frontend
- After: none
- Files: web/src/settings.tsx
- Done when: npm test -- settings passes

## Acceptance
1. The settings tests pass.

## Gates
1. You open the settings page and switch the theme. (proves: G1)

## Not in scope
1. A system theme option.
```

The example is made up. A plan over 262,144 bytes is refused.

## Import and start a plan

```sh
orca-conductor start ~/code/app --plan docs/plans/dark-mode.md
orca-conductor start ~/code/app --plan docs/plans/dark-mode.md --phase 2 --entry <commit>
```

`--plan` runs against an existing named workspace and refuses `--worktree`, `--team` and `--preset`: the plan names its team. It runs in team mode. A request after the plan is optional, and the default is "Run the imported plan." A multi-phase plan needs `--phase <k>`, and a later phase also needs `--entry <ref>`: a commit already in the workspace's history that proves the earlier phase is done.

A lead that has to write the plan itself can print the template with `agent-team plan '{"action":"template"}'`, fill it in, and import the saved file with `agent-team plan '{"path":"docs/plans/dark-mode.md"}'`. The import records the brief and the task plan. You confirm, and the run starts at kickoff.

What you should see: the lead shows the brief and the tasks from the plan. Nothing starts until you confirm. `Status:` in the header is informational: a plan that says `approved` is not approved until you confirm.

## Phases

A plan has one `## Tasks` list or one `## Phases` list. With phases, each phase is one run with one team:

```text
## Phases
### Phase 1: Build the toggle
- Team: .conductor/teams/web.team.json
- Entry: none
- Exit: The settings tests pass.
#### 1. Add the toggle
- Role: frontend
- After: none
- Files: web/src/settings.tsx
- Done when: npm test -- settings passes
### Phase 2: Polish
- Team: .conductor/teams/web.team.json
- Entry: 1
- Exit: The harness shows both themes.
#### 2. Verify both themes
- Role: anyone
- After: none
- Files: none
- Done when: both themes render in the harness
```

1. In a plan with phases, `Team` moves into each phase and out of the header.
2. `Entry` names earlier-phase tasks, or `none`. `Exit` is the checkable evidence.
3. Task numbers are global. Each phase brings only its own tasks to the board, renumbered from 1, with the global number in each task's detail.
4. Nothing moves to the next phase by itself. You start it with `--phase` and an `--entry` that names the finished work.

## The review gate

A plan marked `Review: required` imports only after one passing review by someone who did not write it. Review is forced on when the plan has more than one phase, or when a path contains `approval`, even if the header says `optional`.

In a factory flow the plan must use `Tasks`, not `Phases`, say `Review: required`, have a passing verdict for its exact bytes, and name the Build stage's team in `Team`. If not, the plan check answers no. The stage must add or change exactly one plan under `docs/plans/`. With none or several, the result is unclear and the fallback applies.

The verdict is one line in `<plan>.review.jsonl`, next to the plan:

```json
{"type":"verdict","reviewer":"review","result":"pass","digest":"sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}
```

The digest is the SHA-256 of the exact plan bytes, as 64 lowercase hex characters. The one above is made up. A verdict for older bytes does not count, a failed verdict blocks, and a blocker or major finding must be resolved first. Conductor checks the recorded verdict, not who wrote it.
## Approval records

You can approve a plan ahead of time with a signed record that works once, instead of confirming in chat. The primary way is the Conductor sidebar: click **Approve plan** on a pending plan brief. The record is bound to the project, the plan path, the phase and the SHA-256 digest of the plan.

From a terminal, in an owner terminal as described in [Procedures](/docs/procedures/):

```sh
orca-conductor approve docs/plans/dark-mode.md --phase 1 --ttl 4h --project <id|path>
orca-conductor approve --list
orca-conductor undo <id>
orca-conductor revoke <id>
```

1. The command opens a request and asks for the six-digit code shown in the sidebar. The code lasts 120 seconds and allows three attempts.
2. Five wrong codes in a row lock owner requests for 30 seconds, and the lock doubles up to 15 minutes. At most four requests can be open at once, and ten can be opened in five minutes.
3. A plan record is used once, at kickoff, and cannot be replayed. A direct plan grant expires after 24 hours by default, and `--ttl` can raise that to 7 days. A grant from a gate lasts 7 days. A gate record has no clock expiry and stays valid while its gate visit stays open.
4. Changing the plan by one byte, changing the path or phase, revoking the record or letting it expire makes it fail. It never falls back to a chat confirmation, and an `approval-refused` event is recorded.
5. `undo` and `revoke` withdraw a record that was not used. A used record stays.

Granting starts nothing. For an ordinary launch, give the approval id to the lead, which passes it to `agent-team kickoff` as `approvalId`. A start that fails after the record is spent shows on the approval card, and you approve again. Errors are listed in [Troubleshooting](/docs/troubleshooting/).

Records are kept in Conductor's own folder under `~/.orca-conductor/`, not in your project.
