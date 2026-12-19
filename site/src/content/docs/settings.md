---
title: "Settings"
description: "Every project file Conductor reads, and every key of factory.json with its type, allowed values and default."
lead: "Conductor keeps four kinds of file in your project, under one folder. This page lists them and every key of the settings file."
order: 9
---

## Project files

Conductor keeps a project's own files in `.conductor/`. There is one layout, and Conductor never falls back to `.agents/`. A checkout is either moved or not: a build that expects the new layout finds no teams in an unmoved checkout. The README has the [move steps](https://github.com/Interstellar-code/orca-conductor/blob/main/README.md#project-files-conductor). The short introduction is [Your repo](/repo/).

| Path | What it holds | Shared |
| --- | --- | --- |
| `.conductor/teams/<name>.team.json` | Team definitions, see [Teams](/docs/teams/). | Committed |
| `.conductor/factory.json` | Factory settings, below. | Committed |
| `.conductor/workstreams/<id>.flow.json` | Workstream definitions, see [Workstreams](/docs/workstreams/). | Committed |
| `.conductor/runs/<run>.team-run.json` | Local links to run reports. They are not run records. | Ignored |

`.conductor/.gitignore` holds `runs/` and nothing else. Factory settings and workstreams are read from the Orca project's root checkout, never from a stage worktree. Plans are ordinary Markdown files, usually in `docs/plans/`, see [Plans](/docs/plans/).

Everything else is machine state in `~/.orca-conductor/`, outside your repository: runs and their archive, work items and the event log, the pause state of each project (`factory-state.json`, not a key of `factory.json`), model limits, the skills scan, approval records, command results, and notification and digest data. Do not edit it by hand.

## factory.json

1. `version` is required and must be `1`.
2. Every section is optional. A missing section uses its defaults, and a missing file is never created on read. Settings shows the defaults when no file exists.
3. Unknown keys are refused. A file that is invalid JSON or breaks a rule below counts as damaged: Settings shows the error, and the factory starts nothing in that project until it is fixed.
4. Gate settings and routing rules apply at the next check, with no restart.
5. In the Factory Board, **Open factory.json** opens the file in the project-root workspace, even when its contents are invalid. A Settings change is proposed there and confirmed in the Conductor sidebar. Sections at their defaults are left out when settings are saved.
6. Older Conductor builds refuse a file that contains the capacity, limit, quiet hours, stall watch, digest, notification and skills sections.

A small file:

```json
{
  "version": 1,
  "intake": { "github": { "repository": "acme/web", "label": "factory" }, "sweepMinutes": 5 },
  "gates": { "planApproval": true, "reworkLimit": 2, "escalateAfterHours": 4 },
  "capacity": { "itemsInFlight": 4, "perWorkstream": { "development": 2 } },
  "quietHours": { "enabled": true, "from": "22:00", "to": "07:00" },
  "commands": [
    { "id": "unit", "name": "Unit tests", "line": "npm test", "timeoutMinutes": 30, "scope": null }
  ]
}
```

The repository name is made up.

### intake

| Key | Type | Allowed | Default |
| --- | --- | --- | --- |
| `intake.manual.enabled` | boolean | true or false | true |
| `intake.github.enabled` | boolean | true or false | true |
| `intake.github.label` | text | 1 to 50 characters | `"factory"` |
| `intake.github.repository` | text or null | `owner/repository` | null |
| `intake.sweepMinutes` | integer | 1 to 60 | 5 |

### routing

| Key | Type | Allowed | Default |
| --- | --- | --- | --- |
| `routing.rules` | list | Rule objects with unique ids | Five rules, below |

A rule is `{ "id", "when", "goesTo" }`. `id` is lower case letters, digits and hyphens. `when` needs one or more of `labels` (1 to 10 texts), `kinds` (`feature`, `bug`, `chore`; 1 to 3) and `filesUnder` (1 to 10 relative directory prefixes without `..` or backslashes). `goesTo` is `{ "workstream": "<id>", "block": "<id>" or null }`. The default rules send label `bug` and kind `bug` to `support`, labels `feature` and `enhancement` and kind `feature` to `development`, and label `documentation` to `docs`. How rules match is in [Intake and routing](/docs/intake-and-routing/).

### gates

| Key | Type | Allowed | Default |
| --- | --- | --- | --- |
| `gates.planApproval` | boolean | true or false | true |
| `gates.reworkLimit` | integer | 1 to 5 | 2 |
| `gates.escalateAfterHours` | integer | 1 to 168 | 4 |
| `gates.runReleaseStage` | boolean | true or false | false |

Merge and release, and one item per worktree, are always on. See [Limits and alerts](/docs/limits-and-alerts/).

### decisions

`decisions.<point>` holds `fallback` for one decision point. Without it the default applies.

| Key | Type | Allowed | Default |
| --- | --- | --- | --- |
| `decisions.<point>.fallback` | text | `send-to-owner`, `team-lead`, `escalate`, `hold` | per point |

1. `send-to-owner` parks a decision card for you. `escalate` escalates the item. `hold` holds it for you. `team-lead` lets the team lead decide, and only `exit` and `rolestart` accept it.
2. `rolestart` accepts only `team-lead` and `hold`.
3. The points `plan`, `review` and `order` have no fallback to set.

| Point | Name | Default fallback |
| --- | --- | --- |
| `inject` | Injection screen | `hold` |
| `route` | Inbox routing | `send-to-owner` |
| `dupe` | Duplicate check | `send-to-owner` |
| `plancheck` | Plan check | `send-to-owner` |
| `exit` | Stage exit | `team-lead` |
| `cmdcheck` | Command check | `send-to-owner` |
| `uicheck` | UI check | `send-to-owner` |
| `docscheck` | Docs check | `send-to-owner` |
| `rolestart` | Role start | `team-lead` |
| `stuck` | Stuck or out of credits | `escalate` |
| `plan`, `review`, `order` | Plan advice, Review verdict, Approvals order | none |

The file also accepts `mode` (`off`, `advise` or `decide`) and `threshold` (0 to 1) on a point, except `inject` and `order`. They only prepare the file format and do nothing yet.

### commands

A list of named commands. Ids are unique. See [Workstreams](/docs/workstreams/) for how results are read.

| Key | Type | Allowed | Default |
| --- | --- | --- | --- |
| `id` | text | Lower case letters, digits, hyphens | required |
| `name` | text | 1 to 60 characters | required |
| `line` | text | Up to 2,000 characters, not blank | required |
| `timeoutMinutes` | integer | 1 to 120 | 10 |
| `scope` | text or null | A workstream id, or null for the whole factory | null |
| `resultFile` | boolean | true or false | false |
| `judge` | text | `exit`, `exit-then-jev`, `jev` | `exit` |

The script runs as typed in a new POSIX `sh` terminal on this Mac. A failing line does not necessarily stop the next. `judge` is reserved: only `exit` has an effect. `resultFile` works only on a host that can verify result files, which installed Orca versions cannot today. A command cannot be removed while a workstream step, exit check or role start still uses it, and narrowing its scope is refused if a use would fall outside it.

### agents, fallbacks and onLimit

| Key | Type | Allowed | Default |
| --- | --- | --- | --- |
| `agents.<agent>.on` | boolean | true or false | true |
| `agents.<agent>.models` | list | Up to 50 model ids | empty |
| `agents.<agent>.defaultEffort` | text or null | `low`, `medium`, `high`, `xhigh`, `max` | null |
| `agents.<agent>.atOnce` | integer or null | 0 to 6 | null |
| `agents.<agent>.limitPhrases` | list | Up to 20 texts of 6 to 120 characters, unique ignoring case | empty |
| `fallbacks` | object | Keys `agent:model`, each a list of up to 2 other model keys, up to 50 chains | empty |
| `onLimit.policy` | text | `switch`, `wait-or-switch`, `ask` | `wait-or-switch` |
| `onLimit.waitMaxMinutes` | integer | 1 to 240 | 30 |

An agent id is lower case letters, digits, dots, hyphens and underscores. A chain cannot repeat a model or include its own key.

### capacity

| Key | Type | Allowed | Default |
| --- | --- | --- | --- |
| `capacity.itemsInFlight` | integer | 1 to 12 | 6 |
| `capacity.perWorkstream.<id>` | integer | 0 to 6 | 1 per workstream |

### quietHours, stallWatch and digest

| Key | Type | Allowed | Default |
| --- | --- | --- | --- |
| `quietHours.enabled` | boolean | true or false | false |
| `quietHours.from` | text | `HH:MM`, 24 hours, local | `"22:00"` |
| `quietHours.to` | text | `HH:MM`, different from `from` | `"07:00"` |
| `stallWatch.enabled` | boolean | true or false | true |
| `stallWatch.silentMinutes` | integer | 5 to 240 | 15 |
| `stallWatch.maxNudges` | integer | 1 to 5 | 2 |
| `digest.enabled` | boolean | true or false | true |
| `digest.at` | text | `HH:MM`, 24 hours, local | `"18:00"` |

### notifications and skills

| Key | Type | Allowed | Default |
| --- | --- | --- | --- |
| `notifications.gateWaits` | boolean | true or false | true |
| `notifications.escalations` | boolean | true or false | true |
| `notifications.limits` | boolean | true or false | true |
| `notifications.escalationIssueComment` | boolean | true or false | false |
| `notifications.duringQuietHours` | text | `hold` or `send` | `hold` |
| `skills.stageCheck` | text | `warn` or `escalate` | `escalate` |

### archive

| Key | Type | Allowed | Default |
| --- | --- | --- | --- |
| `archive.keepDays` | integer or null | 7 to 3650 | null |
| `archive.keepAtLeast` | integer | 50 to 2000 | 200 |
| `archive.evidence` | text | `"30"`, `"90"`, `"keep"` | `"keep"` when absent |

When `keepDays` is set, archived runs older than that many days can be removed, never below `keepAtLeast` runs, and never the archived runs of an open item. A null `keepDays` removes nothing. `evidence` is reserved and has no effect yet.

### Reserved: uitest and jev

The file accepts a `uitest` section (app address and start command, readiness wait of 10 to 300 seconds with 60 as the default, up to 8 testers, screenshot and recording choices) and a `jev` section (`enabled` and a `model`). Both are stored as written and do nothing in this version. Do not set them yet.
