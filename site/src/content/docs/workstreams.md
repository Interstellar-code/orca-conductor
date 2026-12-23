---
title: "Workstreams"
description: "How a workstream file is built: blocks, links, gates, rework limits, commands and how their results are read, and how to check and edit a flow."
lead: "A workstream is a flow of blocks joined by links. This page covers every kind of block, how an item moves, and how to check and edit a flow."
order: 3
---

A workstream is one JSON file, `.conductor/workstreams/<id>.flow.json`. Conductor always reads it from the project's root checkout, never from a stage worktree. The id is lower case letters, digits and hyphens, up to 40 characters. The short introduction is [Workstreams](/workstreams/); gates and limits are in [Gates and limits](/gates/).

## Blocks

Every block has an `id`, a `title` (up to 80 characters), and a position `x` and `y` on the canvas. Block ids start with a letter and use lower case letters, digits and hyphens, up to 32 characters. A flow has exactly one Start block, at least one End block, up to 60 blocks and up to 200 links, and the file stays under 256 KB.

| Kind | What it does | Own fields |
| --- | --- | --- |
| `start` | Where an item enters. | `sub` |
| `team` | Runs a team on the item. | `team`, `skills`, `exit`, `reworkMax` |
| `decision` | Answers yes or no. | `question`, `by`, `rule`, `point` |
| `gate` | Waits for you. | `who` (always `owner`), `timeoutHours`, `purpose` |
| `command` | Runs a project command. | `mode`, `command` or `oneOff`, `onFail` |
| `end` | Ends the flow; the item counts as shipped. | `sub` |

### Team blocks

A team block runs the named team as one stage. The item gets one worktree, created at its first stage and reused by later stages. `team` is a team file name or a preset slug, see [Teams](/docs/teams/). `skills` lists skills the stage expects. Conductor checks them before the stage starts, see [Limits and alerts](/docs/limits-and-alerts/).

`exit.by` says how Conductor judges a finished stage:

| Value | The stage passes when |
| --- | --- |
| `checks`, `checks-then-jev` | The lead closed with outcome `done` and every task that was not dropped is `done`. |
| `lead` | The lead's close outcome says so. |
| `command` | The command named in `exit.command` passes. |
| `pr-checks` | The CI checks on the branch's pull request pass. With no pull request or no checks yet, it waits up to two minutes after the stage closes, then uses the fallback. |

When the check fails, the same stage runs again as the next round. An unclear result uses the `exit` fallback, or `cmdcheck` when `exit.by` is `command`. The included flows use `checks-then-jev`, which behaves as `checks` unless Jev, the optional decision model, is connected and on for the exit decision; then it can settle an unclear result. A team block can also set `reworkMax`, a rework limit from 1 to 5. Conductor writes a `stage` number such as `1` or `2a` itself.

### Decision blocks

A decision block asks a yes or no question. `by` is `rules-then-jev` or `lead`. A decision with `by: "lead"` is sent to you. A rule looks like this:

```json
{
  "when": [{ "labels": ["ui"] }, { "filesUnder": ["src/ui/"] }],
  "answer": "no",
  "otherwise": "yes"
}
```

Each entry in `when` can hold `labels`, `kinds` (`feature`, `bug` or `chore`) and `filesUnder`, with the matching rules from [Intake and routing](/docs/intake-and-routing/). When a condition matches, the answer is `answer`; otherwise it is `otherwise`, which can also be `undecided`. In the included Support flow, a `ui` label or a file under `src/ui/` answers no, which leads to the UI fix stage.

An undecided rule, and a block without a rule, uses the fallback of its decision point (`point` in the block, for example `route` or `plancheck`). `point` is required unless `by` is `lead`. The fallback is `send-to-owner`, which parks a decision card for you, `escalate`, or `hold`. Prefer `send-to-owner`: the other two leave you no answer buttons. The `plancheck` point does not use a rule: it runs the plan importer on the plan the stage wrote, see [Plans](/docs/plans/). [Settings](/docs/settings/) lists every decision point and its default.

### Gate blocks

A gate parks the item until you decide. `timeoutHours` is 1 to 168 and defaults to 24. `purpose` is `plan`, `release` or `review`. A gate has two ways out: `approved` and `changes`.

| State | Meaning |
| --- | --- |
| `waiting` | The item waits at the gate. |
| `approved` | You approved. The item follows the approved link. |
| `sent-back` | You sent it back. The item follows the changes link. |
| `escalated` | The gate timed out. It never approves itself, and you can still decide. |
| `skipped` | Plan approval is off, so a `plan` gate passed on its own. |

Approving a `release` gate means you merged or released the work yourself. The factory does neither.

### Command blocks

A command block runs a named command from `factory.json` (`command`) or a single inline line (`oneOff`, up to 2,000 characters), never both. It runs in the item's worktree in a new Orca terminal. `mode` is `check` or `run`.

1. In `check` mode, a pass follows the `yes` link and a failure follows `no`.
2. In `run` mode, a pass continues on `next`. A failure follows `onFail`: `stop` (the default) escalates the item as `command-stopped` so you can retry, and `warn` records `command/warned` and continues.
3. A run that exceeds its time limit counts as unclear. An inline command has 10 minutes. In `check` mode the Command check fallback decides; in `run` mode `onFail` decides.

### How a command result is read

The exit code decides by default: 0 passes. A named command can switch on `resultFile`, so that a JSON file with a boolean `ok` and an optional text `summary` decides instead. Conductor passes the file's path in `CONDUCTOR_RESULT_FILE`. Installed builds cannot verify result files today: a saved command in file mode refuses to run, and does not fall back to the exit code. See the message in [Troubleshooting](/docs/troubleshooting/).

`Run now` and `Run command` in the Factory Board are not available on installed Orca versions either. Commands used by flows still run.

## Links

A link joins a branch of one block to another block, or to a block of another workstream with `workstream/block`. Each branch of a block can have one link only.

| From | Branches (`on`) |
| --- | --- |
| `start`, `team`, `command` in `run` mode | `next` |
| `decision`, `command` in `check` mode | `yes`, `no` |
| `gate` | `approved`, `changes` |
| `end` | none |

A link can have a `label` (up to 40 characters). A link may not point at a Start block. `max`, a rework limit from 1 to 5, is only allowed on `no` and `changes` links.

## Rework

A loop that goes backwards, such as a failed check returning to Build, is rework. Conductor counts rounds per workstream and block. The first run counts as round 1, so a limit of 2 allows one rework. The limit is the `max` of the link the item entered by, else the block's `reworkMax`, else `gates.reworkLimit` (default 2). A loop that fails past the limit escalates the item instead of looping again. Your own send-back at a gate is never blocked, but it uses up a round too. **Retry** on a `rework-limit` escalation adds one extra round.

## How items move

1. Routed items queue by the time they entered the workstream, then by item id.
2. By default one item per workstream is in flight. Settings can change that, see [Limits and alerts](/docs/limits-and-alerts/).
3. A paused project starts no new stage or command. Held steps resume in order when you resume.

## The included workstreams

Three flows ship with the plugin. Install one with `workstreams install`.

| Flow | Route | Teams it needs | Commands it needs |
| --- | --- | --- | --- |
| `development` | Planning, plan check, Plan approval, Build, tests, QA, Release gate, Release | `plan-review`, `plan-build`, `qa-live`, `release` | `unit`, `release` |
| `support` | Route, Triage, Fix, e2e check, QA, Release gate | `bug-triage`, `bug-fix`, `qa-live`, `ui-polish` | `e2e` |
| `docs` | Write, docs check, Review gate, link check | `docs-write` | `links` |

Preset commands are not created for you. Define them in `factory.json` and the matching problems go away.

These stages name skills. Conductor ships none of them.

| Skill or tool | Stages that name it | When it is missing |
| --- | --- | --- |
| `codegraph` (not shipped with Conductor) | Build (`development`), Triage and Fix (`support`), Write (`docs`) | A warning at most |
| `orca-cli` (Orca's own, not shipped with Conductor) | QA (`development` and `support`) | The item can stop |
| `impeccable` (not shipped with Conductor) | UI fix (`support`) | The item can stop |

Install `orca-cli` and `impeccable` first, or set `skills.stageCheck` to `warn`. Otherwise the item can stop with `skill-missing`.

## A small flow

This flow writes docs, waits for your review, and sends the item back to Write if you ask for changes. It is valid as it stands, because `docs-write` is an included preset.

```json
{
  "version": 1,
  "name": "Docs review",
  "color": "#34d399",
  "blocks": [
    { "id": "in", "kind": "start", "title": "Intake", "x": 0, "y": 60, "sub": "docs requests" },
    { "id": "write", "kind": "team", "title": "Write", "x": 200, "y": 40, "team": "docs-write", "skills": [], "exit": { "by": "checks" } },
    { "id": "review", "kind": "gate", "title": "Review", "x": 460, "y": 40, "who": "owner", "timeoutHours": 24, "purpose": "review" },
    { "id": "done", "kind": "end", "title": "Published", "x": 720, "y": 60, "sub": "merged" }
  ],
  "links": [
    { "id": "e1", "from": "in", "to": "write", "on": "next" },
    { "id": "e2", "from": "write", "to": "review", "on": "next" },
    { "id": "e3", "from": "review", "to": "done", "on": "approved", "label": "approved" },
    { "id": "e4", "from": "review", "to": "write", "on": "changes", "label": "changes", "max": 2 }
  ]
}
```

`color` is a six-digit hex colour. Unknown keys are refused.

## Check and edit a flow

```sh
orca-conductor workstreams list
orca-conductor workstreams check [<id>]
orca-conductor workstreams presets
orca-conductor workstreams install <preset> [--as <id>]
orca-conductor workstreams show [<id>] [--all-projects] [--json]
```

1. `list` shows each flow with its block count and problem total.
2. `check` shows the problems of one flow or all of them: schema errors, missing teams, missing commands.
3. `presets` lists Development, Support and Docs with what each needs.
4. `install` copies a preset into the project. It never overwrites an existing file. `--as` picks another id.
5. `show` prints stages, live item counts, running items, team use and flow problems.

Every command accepts `--project <id|path>`. The shell never edits or overwrites a flow. To edit, open the Factory Board, then Workstreams.

1. Choose **Edit flow** to unlock the canvas, or **New workstream** to start with Intake linked to End. Drag the background or use the pan and zoom buttons to move around a wide flow.
2. Reopening the Board restores your latest draft for the project. **Discard** clears the draft and leaves the saved flow alone.
3. Preview the impact of the save or delete, then request it. In the Conductor sidebar, select **This project** and confirm within 60 seconds. The review lists items that will return to the Inbox. Running teams and their worktrees are kept.
4. Deleting keeps a copy of the file. It does not change routing rules or links from other workstreams.
