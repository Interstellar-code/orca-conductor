# Draft: Software factory concept

Status: concept, not a plan. Written 2026-12-08 from a brainstorming session. Nothing here is approved for building; a plan in `docs/plans/` picks parts of it up later.

## 1. Why

The fork started from Ensemble because it already gave Orca a plugin that orchestrates agent teams. Using it on 2026-12-07 cut the hand-holding sharply: work across three projects that used to take one or two days of AI-assisted effort fitted into one evening.

The goal is to grow that into a software factory: issues and ideas go in, and planned, built, reviewed, tested and released code comes out, with the owner stepping in only at deliberate gates.

## 2. How the work ran by hand today

This is the flow the factory automates, as done for the strip-Chinese work:

1. A plan was written in `docs/plans/` (for features, from the Dart plan template).
2. The plan went through the EGM review loop (five rounds) until accepted.
3. Team files were set up for the work (`.agents/teams/plan-build.team.json`, `.agents/teams/release.team.json`).
4. The conductor (the agent in the owner's Orca tab, see the `orca-conductor` skill) read the plan and started a team session with a brief built from it.
5. The Plan build team built, reviewed and opened a PR; after merge, the conductor started the Release team.

Steps 4 and 5 are where the factory takes over: the conductor did them by hand, prompted by the owner.

## 3. Core idea

The factory is a set of Conductor teams, daisy-chained by the conductor inside a loop. Each team does one kind of work. When a team finishes and its exit condition holds (for example, a PR exists and its checks pass), the conductor starts the next team in that workflow. Guardrails from the fork decide what may move forward without the owner.

### 3.1 Terms

1. Work item: one thing the factory works on, such as a GitHub issue or a Dart feature. It carries its source link, its kind (bug, feature, chore), its current stage and its history.
2. Department: a group of teams that handle one kind of work. Two to start with: Development and Support.
3. Team: a Conductor team file (`.agents/teams/*.team.json`) with a lead and roles, as today.
4. Workflow: the ordered stages a work item goes through in a department, each stage run by one team, with an exit condition per stage.
5. Conductor: the orchestrator. It routes work items to departments, starts the team for each stage, checks exit conditions, and moves the item on or escalates to the owner. "Conductor" is also the planned new name of this fork (rebrand from Ensemble).
6. Gate: a point where the owner must approve before the item moves on (for example, approving a plan).

### 3.2 Departments and workflows

Development department, for new features and ideas (usually from Dart):

1. Planning: draft a plan from the Dart plan template, then run the EGM review loop until accepted. Gate: the owner approves the plan.
2. Build: the Plan build team implements the plan, reviews it and opens a PR. Exit: PR open, tests and typecheck pass, reviewer approved.
3. QA: test the change beyond unit tests (live run in Orca, browser checks, harnesses). Exit: evidence recorded.
4. Release: version, changelog, tag, release; deployment where the project has one. Gate: the owner approves merge and release (as today).

Support department, for bugs (usually from GitHub issues):

1. Triage: reproduce, find the cause, decide size. Small bugs go on; large ones become a Development work item.
2. Fix: fix, test, review, open a PR that references the issue. Exit: PR open, checks pass, reviewer approved.
3. Release: as in Development, often a patch release.

The departments can have more than one team each (for example, a UI fix team and a core fix team) once the basic flow works.

## 4. Flow

```mermaid
flowchart LR
  GH[GitHub issue] --> R{Conductor routes}
  DA[Dart feature] --> R
  R -->|bug| ST[Support: triage]
  ST --> SF[Support: fix]
  ST -->|too big| DP
  R -->|feature| DP[Dev: planning]
  DP --> G1{Owner approves plan}
  G1 --> DB[Dev: build]
  DB --> QA[QA]
  SF --> QA
  QA --> REL[Release]
```

## 5. Intake through Orca automations

Checked on 2026-12-08 with `orca automations create --help` and `orca automations trigger-options`:

1. Scheduled automations take a preset, cron or RRULE schedule and launch an agent with a prompt, model, effort, repo and worktree choice.
2. A precheck command runs before each scheduled run: exit 0 starts the agent, anything else skips the run at no cost (logged as `skipped_precheck`). The existing stall-watch automation already uses this.
3. Bot automations can start on events: GitHub (`issue_opened`, `labeled` with `label=`, `assigned`, `pr_merged`, `ci_failed`, `ci_passed`, `pr_conflicted` and more), Linear, Slack, Gmail and Calendar. GitHub events need the Orca GitHub app on the repo. There is no Dart event source.

Mapping:

1. GitHub: a bot automation on `github.labeled label=factory` (or `issue_opened` filtered by repo) hands the issue to the conductor, which routes it (usually to Support).
2. Dart: a scheduled automation every 10 to 15 minutes whose precheck asks Dart for tasks in a status such as "Ready for factory". The run claims each task by moving it to "In factory" so the next run does not take it again.
3. Stage hand-offs: GitHub events can also drive transitions between teams (`pr_opened`, `ci_passed`, `pr_merged`), in addition to the conductor noticing a team session has ended.

## 6. Changes the fork needs

1. Start without chat confirmation. Team mode today waits for the owner to confirm the brief in chat (`userConfirmed` in `src/worker/collab.ts` reads the chat). For factory runs, an approved plan or a routed work item counts as the confirmation: add a pre-approved brief path, for example a flag on `orca-conductor start` that only the factory uses.
2. Factory definition: a file (for example `.agents/factory.json`) listing departments, their workflows, the team file for each stage, exit conditions, gates and routing rules (labels, Dart statuses, issue kinds).
3. Work item state: where each item is, which session runs it, its history and evidence. Stored by the worker like runs are, under `~/.orca-ensemble/` (later the Conductor folder).
4. Chaining: when a session ends, the conductor checks the stage's exit condition and starts the next team with a brief built from the item and the previous stage's result.
5. Guardrails: retry caps per stage, escalation to the owner on repeated failure, never merge or release without the owner's gate, one item per worktree.
6. A factory view: which items are in which stage, waiting on whom.

## 7. Open questions

1. Is the conductor an agent (the `orca-conductor` skill in a chat) or code in the plugin worker? Inferred direction: routing and chaining as code, judgment calls (triage, plan drafting) by agents.
2. Does `orca-conductor start` work when an automation's agent calls it instead of the owner's chat? Not verified.
3. Can a bot run from a project folder with this repo's team files? Not verified.
4. How many items may run at once, and on which host (Mac or the Ubuntu server)?
5. How is a QA stage's evidence recorded, and where does evidence live once `.inbox/` is gone?
6. Which gates may be skipped for small bug fixes?

## 8. Suggested first steps

1. Pilot one GitHub repo: label trigger, a Support fix team, the pre-approved brief path, and the PR as the end point.
2. Add chaining to Release once the pilot holds.
3. Add the Dart planning stage with the EGM review loop and the owner's plan gate.
4. Then parallel items in separate worktrees.
