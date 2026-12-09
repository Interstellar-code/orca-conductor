# <Title>
Template: conductor-plan v1
Status: draft
Review: optional
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/<name>.team.json

## Goal
G1: <Checkable outcome for the user>

## Requirements
1. <What must be true when done>

## Decisions
1. <Settled choice> (applies to: 1)

## Design
### <Approach> (applies to: 1)
<Explain the approach or link to a longer design.>

## Constraints
1. <Limits the team must respect>

## Risks
none
<!-- K1 — <what can go wrong> — level 5 — guard: <guard> — task 1 -->
<!-- Use task N or phase K. Level 5 requires explicit risk approval before dispatch and before acting. -->

## Open Questions
none
<!-- Q1 — <question> — blocks: 1 — pick: <recommended answer> -->
<!-- Use blocks: none for an advisory question. -->

## Tasks
### 1. <Task title>
- Role: <Fixed team role or anyone>
- After: none
- Files: <Repository-relative paths, or none for review>
- Done when: <Command or observable check>
<!-- - Screens: <UI states to capture and design canvas board to match> -->
<!-- - Detail: <Context the member needs> -->

<!-- For multiple phases, remove the header Team and replace Tasks with Phases:
## Phases
### Phase 1: <Title>
- Team: .conductor/teams/<name>.team.json
- Entry: none
- Exit: <Checkable evidence>
#### 1. <Task title>
- Role: <Fixed team role or anyone>
- After: none
- Files: <Paths>
- Done when: <Command or observable check>
### Phase 2: <Title>
- Team: .conductor/teams/<name>.team.json
- Entry: 1
- Exit: <Checkable evidence>
#### 2. <Task title>
- Role: <Fixed team role or anyone>
- After: none
- Files: <Paths>
- Done when: <Command or observable check>
-->

## Acceptance
1. <Check, with the command or evidence that proves it>

## Gates
1. <Owner or lead gate and its evidence> (proves: G1)

## Not in scope
1. <What this plan does not do>

## Writer rules

1. A task is one member's work in one turn or a few: if it needs two roles, split it.
2. Every task names a role, or says "anyone" on purpose.
3. Two tasks that change the same file either wait for each other or go to the same role.
4. Every acceptance item says how it is checked.
5. At most 30 tasks (the `brief` tool's limit); a bigger plan is split into phases, each its own run.
6. A task that builds or changes a screen has a Screens line: the states to capture and the design canvas board to match. The UI build team's ui-verifier checks against it, and its lead asks the owner for one before kickoff if it is missing.
