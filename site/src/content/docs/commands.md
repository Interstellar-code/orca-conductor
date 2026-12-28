---
title: "Commands"
description: "Every orca-conductor command and option, grouped by what you do, with exit codes."
lead: "The orca-conductor command works from any shell on the same host as Orca. This page lists every command and option in its help."
order: 8
---

The short introduction is [Commands](/commands/). The commands talk to the Conductor plugin, so Orca must be running with the plugin enabled. Install the command from Orca's command palette, see [Getting started](/docs/getting-started/).

1. Add `--json` to any command for JSON. It works for `help` and `version` too.
2. `<path>` is a project or workspace folder that Orca knows. `orca-conductor projects` lists them.
3. `<lead>` is the id that `start` printed. A prefix is enough.
4. `--project <id|path>` picks a project by id or folder. Without it, most project commands use the project that holds the current directory. `runs`, `items` and `events` cover all projects, and `--project` on `runs` and `items` takes a path only.
5. `orca-conductor help`, `--help`, `-h` or no arguments print the help. `orca-conductor version` or `--version` prints the version of this command. Both work without Orca running.

Commands marked owner need an interactive terminal outside an Orca agent session, and the one-time code from the Conductor sidebar. See [Procedures](/docs/procedures/).

## Run a team

```sh
orca-conductor projects
orca-conductor presets
orca-conductor start <path> [options] <request>
orca-conductor sessions
orca-conductor runs [--scope live|archived|all] [--status active|closed] [--outcome a,b] [--lead <id>] [--project <path>] [--limit n] [--cursor c]
orca-conductor status <lead>
orca-conductor wait <lead> [--timeout seconds]
orca-conductor say <lead> <message>
orca-conductor confirm <lead>
orca-conductor mode <lead> <auto|team|delegation|none>
orca-conductor report <lead|run> [--open]
orca-conductor end <lead>
```

| Command | What it does |
| --- | --- |
| `projects` | Lists Orca's projects, their team files and the presets. |
| `presets` | Lists the preset teams: lead, roles, candidates, mode. |
| `start` | Starts a team session on the request and prints the lead's id. |
| `sessions` | Lists team sessions and their state. |
| `runs` | Lists runs of every lead, newest first, live and archived. |
| `status` | Shows a session: mode, run, members, pending brief, the lead's last reply. |
| `wait` | Waits until the lead replies, a brief waits for confirmation, or it needs a permission. |
| `say` | Sends the lead a message, as the person it works for. |
| `confirm` | Confirms the brief and task plan waiting in team mode, like the panel's Confirm. |
| `mode` | Switches the session's mode, until `auto` has chosen. |
| `report` | Prints the run: brief, tasks, members and results. `--open` shows it in Orca. |
| `end` | Ends the session. Its agents keep running in Orca. |

### Options of `start`

| Option | Meaning |
| --- | --- |
| `--preset <name\|id>` | A preset team, by name, id or a unique start of its name. Works in any project. |
| `--team <name\|file>` | A team file of the project, by name or `.conductor/teams/` path. A preset name works if no file has it. |
| `--mode auto\|team\|delegation\|none` | This session's mode. Default: the team's. |
| `--worktree <name>` | Run in a new worktree of the project instead of the folder itself. |
| `--wait [seconds]` | Then wait as `wait` does. |

Without `--preset` or `--team`, `start` uses the project's only team, else the Default team setting. Give one of them, not both.

To start from a plan:

```sh
orca-conductor start <workspace> --plan <file> [--phase <k>] [--entry <ref>] [<request>]
```

| Option | Meaning |
| --- | --- |
| `--plan <file>` | Validates a plan relative to an existing workspace. No `--worktree`, `--team` or `--preset`. |
| `--phase <k>` | Selects a phase of a multi-phase plan. |
| `--entry <ref>` | A commit already in the workspace's history that proves the earlier phase. |

### Options of `wait` and `runs`

1. `wait --timeout` is in seconds. The default is 540 and the range is 5 to 3600. When the time runs out, it prints `Still working after <n> s (the lead or its members): wait again.` and still exits 0.
2. `runs --scope` is `live` (the default), `archived` or `all`. `--status` is `active` or `closed`. `--outcome` takes a comma list. `--limit` is 1 to 200 and the default is 50. `--cursor` continues from the cursor the last line printed.

## Plan approval records

```sh
orca-conductor approve <plan> [--phase <k>] [--entry <ref>] [--ttl 4h] [--project <id|path>]
orca-conductor approve --list [--project <id|path>]
orca-conductor revoke <id> [--project <id|path>]
orca-conductor undo <id> [--project <id|path>]
```

`approve`, `revoke` and `undo` are owner commands. `--ttl` sets how long a direct plan grant lasts, from the 24-hour default up to 7 days. `--list` shows the record ids of the project. See [Plans](/docs/plans/).

## Approvals queue

```sh
orca-conductor approvals [--filter all|plans|ui|escalations] [--project <id|path> | --all-projects] [--limit n]
orca-conductor approvals show <card-id>
orca-conductor approvals approve <card-id> [--revision <r>]
orca-conductor approvals send-back <card-id> --note <text|->
orca-conductor approvals retry <card-id> [--model <agent:model>]
orca-conductor approvals take-over <card-id>
orca-conductor approvals answer <card-id> yes|no
orca-conductor approvals route <card-id> <workstream>[/<block>]
orca-conductor approvals undo
```

1. `approvals` and `approvals show` only read. All the others are owner commands.
2. `--filter` changes which cards are shown, not the counts. `plans` includes briefs, gates, decisions and routes. `escalations` includes escalation cards. `ui` shows UI check cards: a finished testing task that waits for your check. UI checks have not been checked in an installed Orca. `--limit` is 1 to 200.
3. Without `--project` or `--all-projects`, the command uses the project of the current directory, or all projects if it cannot find one. Do not give both.
4. `--revision` works on every card action except `undo` and requires the revision that `show` printed. Put all options after the action word.
5. `send-back` needs a note, and works only on a gate with a changes link. `--note -` prompts for it.
6. `retry --model` takes an eligible model. A model that is not allowed, is switched off or is limited is refused.
7. `take-over` stops factory work on the item and returns its worktree path.
8. `undo` reverses the last eligible gate approval or send-back, until the next block starts.

## Jev decisions

```sh
orca-conductor decisions list [--outcome decided|advice|sent-to-you|no-answer] [--limit n] [--all] [--json]
orca-conductor decisions undo <id>
```

`decisions list` lists Jev decisions. `decisions undo` undoes a Jev decision with the sidebar code in an owner terminal.

## Factory state and records

```sh
orca-conductor factory settings [--project <id|path>]
orca-conductor factory status|pause [--project <id|path>]
orca-conductor factory summary [--project <id|path> | --all-projects]
orca-conductor factory pause --owner [--project <id|path>]
orca-conductor factory resume [--project <id|path>]
orca-conductor factory pending [--project <id|path>]
orca-conductor items [--status <status>] [--kind <kind>] [--project <path>] [--limit <n>]
orca-conductor events [--limit <n>] [--item <id>] [--run <id>] [--kind <kind>] [--before <id>]
orca-conductor digest [--send] [--json]
orca-conductor commands list [--project <id|path>] [--json]
orca-conductor limits [--json]
orca-conductor limits clear <model|key>
orca-conductor skills [--project <id|path>] [--json]
orca-conductor skills rescan [--project <id|path>] [--json]
```

| Command | What it does |
| --- | --- |
| `factory settings` | Shows the effective settings and whether the factory is running or paused. |
| `factory status` | Shows running or paused, since when, and how many items are held. |
| `factory pause` | Pauses one project. Recorded as an unverified request. |
| `factory pause --owner` | Pauses with the one-time code and records a verified pause. |
| `factory resume` | Resumes with the one-time code. |
| `factory summary` | Shows Intake, automation status, In flight, Shipped this week, Escalations and Waiting on you. |
| `factory pending` | Checks actionable intake without listing it. |
| `items` | Lists work items, newest first, with label, status, title, stage, project and run count. |
| `events` | Lists the factory event log, newest first. A page with more ends with the command to run next. |
| `digest` | Prints the latest digest. `--send` builds and queues one now. |
| `commands list` | Lists named commands: id, name, scope, last result and use count. It shows no script text. |
| `limits` | Lists active model limits, earliest expiry first. |
| `limits clear` | Clears one limit by model name or `agent:model` key. Names are not merged across aliases. |
| `skills` | Shows the skills and MCP servers found in the last scan, with project assignments if you select a project. |
| `skills rescan` | Scans this machine again and shows the result. Run it after installing or changing a skill or server. |

There is no command to launch, change or approve a named command. The shell cannot edit the settings file either.

## Intake and routing

```sh
orca-conductor intake add "<title>" [--details <text|->] [--kind feature|bug|chore] [--goes-to conductor|<workstream>/<block>] [--open-issue] [--project <id|path>]
orca-conductor intake resume <request-id> [--project <id|path>]
orca-conductor intake abandon <request-id> --project <id|path>
orca-conductor intake issues [--filter not-in|in|all] [--search <title>] [--limit <n>] [--project <id|path>]
orca-conductor intake send <n…> [--project <id|path>]
orca-conductor intake add|send --outcome <id> [--project <id|path>]
orca-conductor intake pending [--project <id|path> | --all-projects]
orca-conductor intake sweep [--project <id|path>]
orca-conductor intake route <id> <workstream>[/<block>] | --auto [--project <id|path>]
orca-conductor intake automations [--create] [--project <id|path>]
orca-conductor routing list [--project <id|path> | --all-projects]
orca-conductor routing test [--label <a,b>] [--kind feature|bug|chore] [--files <p,q>] [--project <id|path>]
```

[Intake and routing](/docs/intake-and-routing/) explains each one. `intake route` is an owner command.

## Workstreams

```sh
orca-conductor workstreams list|check [<id>]|presets|install <preset> [--as <id>] [--project <id|path>]
orca-conductor workstreams show [<id>] [--project <id|path> | --all-projects] [--json]
```

See [Workstreams](/docs/workstreams/). `install` never overwrites an existing file.

## Skills

The built-in help does not list this command: `orca-conductor skills [rescan] [--project <id|path>] [--json]`. It lists the installed skills and the MCP servers registered in Orca, which agents can use each, and which roles or stages name them. `rescan` scans again first, for example after you install a skill. See [Limits and alerts](/docs/limits-and-alerts/).

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Success. For `intake pending` and `factory pending`: work is waiting. For `intake sweep`: it completed, even with nothing to do. |
| 1 | An error: `gh` missing or signed out, no repository, a network or rate-limit failure, damaged state, a busy lock, invalid input, or a partly failed sweep or send. `workstreams check` also exits 1 when it finds a problem. |
| 2 | Orca with the Conductor plugin is not running. |
| 3 | The plugin stopped answering during the command. |
| 4 | No work, or skipped: nothing waiting, paused, quiet hours, intake off, or another sweep running. |

1. Codes 2 and 3 come from the command itself and can follow any command that needs the plugin. Code 4 comes only from `intake pending`, `factory pending` and `intake sweep`. Every other command ends with 0 or 1.
2. After code 3 from `intake add` or `intake send`, the outcome is unknown. The command prints the original `attemptId` or `sendId` and a read-only `--outcome` command to look it up. Do not resubmit, because a second `add` would create a second issue.
3. A GitHub failure is never reported as code 4. `intake issues`, `intake send` and `intake add --open-issue` exit 1 and name the cause. The two pending commands exit 1 only when the GitHub failure leaves no work of their own. If local work is waiting, they exit 0 and report the GitHub error next to it.
4. Damaged or unreadable pause or settings state exits 1.
