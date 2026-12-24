---
title: "Troubleshooting"
description: "Messages and situations you may meet, with what each means and what to do. Messages are quoted exactly."
lead: "Each entry says what you see, why it happens and what to do. Messages are quoted as Conductor prints them."
order: 10
---

## The command line

### Orca is not running

You see, with exit code 2:

```text
orca-conductor: Orca with the Conductor plugin is not running (open Orca and enable the plugin in Settings → Plugins).
```

Why: `orca-conductor` talks to the plugin over a local socket, and nothing answered.

Do: open Orca, enable Conductor in Settings, Plugins, and run the command again. `help` and `version` work without Orca.

### The plugin stopped answering

You see, with exit code 3:

```text
orca-conductor: the plugin stopped answering during "<command>" (Orca may have reloaded it).
```

Why: the plugin restarted or crashed while the command ran, so you do not know whether it took effect.

Do: for most commands, it adds ``Check with `orca-conductor sessions` before trying again.`` For `intake add` and `intake send` it prints `The outcome is unknown (attemptId: …). Do not resubmit. Look it up:` and the exact command. Run that command. A second `add` would create a second issue. For approvals it says `The outcome is unknown. Refresh the approvals queue before trying again.`

### Orca has no project at that path

You see:

```text
Orca has no project at <path>. Add the folder to Orca first; `orca-conductor projects` lists them.
```

Why: `start` takes a project or workspace folder that Orca already knows.

Do: add the folder in Orca, then run `orca-conductor projects` to confirm it is listed.

### No team or preset with that name

You see:

```text
No team or preset "<name>" for <project>. Teams: <list>; presets: <list>.
```

Why: the name matches no team file in the project and no preset.

Do: use a name from the lists in the message, or from `orca-conductor projects`. With `--preset`, the message is `No preset "<name>". Presets: <list>.` If several presets share a title, the message lists their titles and ids: use an id.

### Conflicting start options

You see one of:

```text
Give --team or --preset, not both.
--plan cannot be used with --worktree, --team or --preset.
--phase and --entry require --plan.
--plan requires an existing Orca workspace at <where>.
```

Why: a plan names its own team and runs in an existing workspace.

Do: drop the extra option, or pass `--plan` with a workspace Orca knows.

### Session commands

1. `No brief waits for confirmation in that session.` means `confirm` found nothing to confirm. Check `orca-conductor status <lead>`.
2. `That session has ended.` means you ended it or its lead closed. Start a new one.
3. `Orca did not take the message: the lead's terminal may be gone.` means `say` could not deliver. Check `status`, and start again if the lead is gone.
4. `No such limit.` from `limits clear` means no recorded limit has that name. Run `orca-conductor limits` and copy the key. `Model "<name>" matches multiple limits: <keys>. Use a key.` asks for the `<agent>:<model>` key.

## Intake and sweeps

### The sweep waits

`intake pending`, `factory pending` and `intake sweep` exit with code 4 and one of these messages:

| You see | Why | Do |
| --- | --- | --- |
| `The factory is paused, so the sweep waits.` | The project is paused. | Resume it, see [Procedures](/docs/procedures/). |
| `Nothing waiting.` | No request is queued. | Nothing to do. |
| `The factory is in quiet hours.` | A quiet hours window is open. | Wait for it to end, or change it in Settings. |
| `Intake is off for this project.` | Both intake sources are off. | Switch one on in `intake` settings. |
| `An intake sweep is already running.` | Another sweep holds the project. | Run it again in a moment. |
| `The intake sweep is not enabled yet: routing is not wired, so waiting work stays queued.` | Intake is on but routing is not ready. This should not appear in a released version. | Check the plugin version and restart it. |

Code 4 means no work or skipped, never a GitHub failure. If `gh` is missing or signed out, or there is no repository, the command exits 1 and names the cause. Install `gh` and run `gh auth login`. Set `intake.github.repository` if it is missing.

### An item waits in the Inbox with "No routing rule matched"

Why: no rule matched, and `decisions.route.fallback` is `send-to-owner`, the default.

Do: pick a route for it in sidebar Approvals, or add a rule. Test the rule first with `orca-conductor routing test --label <label> --kind <kind>`. See [Intake and routing](/docs/intake-and-routing/).

### An item is escalated at routing

Why: the item has no project, or names an unknown workstream, a flow that fails validation, or a block that is not in the flow. The reason is on the item, for example `Unknown workstream: <id>` or `No project for this item`.

Do: run `orca-conductor workstreams check`, and repair the flow or the rule. If the card offers **Pick a route**, choose one.

### The Board says an Inbox action is running

You see `An Inbox action is already running for this project.` Only one review can be pending at a time. Confirm or decline the pending one in the Conductor sidebar first. If the Board was closed during a submission, reopen Inbox and check the result before submitting again.

## Owner codes and approvals

### Use an interactive owner terminal

You see:

```text
GRANT_FORBIDDEN: Use an interactive owner terminal outside an Orca agent session.
```

If you see `Use an interactive owner terminal to run orca-conductor approvals approve.` in an ordinary terminal, put the options after the action: `approvals approve <card-id> --project <id|path>`.

Why: owner actions need proof that a person is asking. A script, a pipe, or an agent session cannot give it.

Do: open an ordinary terminal that is not inside an Orca agent session, run the command, and type the six-digit code from the Conductor sidebar.

### The code is refused

In the terminal, most of these messages start with a code such as `GRANT_CODE_INVALID: `.

| You see | Why | Do |
| --- | --- | --- |
| `The code was not accepted. Check the code in the Conductor panel.` | A wrong code. | Read it again. You have three attempts. |
| `The approval request ended. Open a new request and check the Conductor panel.` | The 120 seconds passed. | Run the command again. |
| `GRANT_REQUEST_EXPIRED: No code was entered. Open a new request if needed.` | No code within 120 seconds. | Run the command again. |
| `Too many owner requests or wrong codes. Wait a few minutes, then open a new request.` | Five wrong codes lock requests for 30 seconds, doubling up to 15 minutes. | Wait, then start again. |
| `Owner actions work in the Conductor sidebar panel. Open it from the Conductor icon in Orca's sidebar.` | The action came from somewhere else. | Open the sidebar and act there. |
| `Only the owner can do this.` | The caller is not the owner. | Use the sidebar or an owner terminal. |

### An approval is refused

An approval fails closed and records an `approval-refused` event. It never falls back to a chat confirmation.

| You see | Do |
| --- | --- |
| `The approval was not found. Open Conductor and approve again.` | Approve again. |
| `The approval could not be verified. Check the Conductor approval store before approving again.` | Check Conductor's data folder, then approve again. |
| `Another Conductor action holds the approval lock. Try again in a moment.` | Try again. |
| `The approval expired. Approve again.` | Approve again, with a longer `--ttl` if needed. |
| `The approval was withdrawn. Approve again.` | Approve again. |
| `The approval was already used. Request a new approval for a new start.` | Request a new one. |
| `The approval is for a different target. Review the current target and approve again.` | Check the path and phase. |
| `The plan changed after you approved it. Review it and approve again.` | Review the plan, then approve again. |
| `The plan could not be read. Restore it in the workspace and approve again.` | Restore the file. |
| `The plan cannot be approved. Fix the plan issues and try again.` | See the plan errors below. |
| `The plan changed. Review the current plan and approve again.` | Review and approve again. |

If a start fails after the record was spent, the plan approval card says so and lets you approve again.

## Items that need you

An escalation shows a code on the item's card. Nothing is lost: the item stays where it is.

| Code | Why | Do |
| --- | --- | --- |
| `rework-limit` | A loop failed past its round limit. | **Retry** adds one round, or **Take over**. |
| `gate-timeout` | A gate waited past its time. | Approve or send back. The gate is still open. |
| `stage-time` | The item sat in one stage past `escalateAfterHours`. | **Take over**. The team keeps running meanwhile. |
| `lead-never-started` | The stage's lead did not start. | **Take over**. |
| `command-stopped` | A command block failed with `onFail` at `stop`. | Fix the cause, then **Retry**, or **Take over**. |
| `flow-problems` | The flow has problems. | No action on the card. Run `workstreams check` and fix the flow or `factory.json`. The item then resumes by itself, unless an `escalate` fallback caused the card. |
| `out-of-credits` | A model hit its limit and no fallback was free. | **Retry** when the card offers it, or **Take over**. With no free model there is no Retry: wait for a reset or add a fallback. |
| `agent-off` | An agent of the team is off in settings. | Switch it on, then **Retry**. |
| `skill-missing` | A stage skill is missing for every agent. | Install it, **Rescan**, then **Retry**. |
| `stalled` | No progress for the full silence window. | **Take over**. Retry is not offered. |

**Held for you** is a stuck item held by the `stuck` decision. It sends no notification, so check Approvals. The team finishes its current tasks and takes no new ones until you choose **Retry** or **Take over**.

A stale or direct Retry is refused without changing anything. Open the card again, check its revision and retry from there.

## Files and flows

### A flow does not validate

`orca-conductor workstreams check` shows the first problem of a file. Common ones, quoted exactly:

1. `Flow is not valid JSON.` Check commas and quotes.
2. `Flow exceeds 256 KB.` The file is too large.
3. `A flow needs exactly one Start block.` and `A flow needs at least one End block.`
4. `Block ids must be unique.` and `Link ids must be unique.`
5. `A source can have only one link per branch.` A branch such as `yes` can lead to one place.
6. `This branch is not available on the source block.` A gate uses `approved` and `changes`, for instance. See the table in [Workstreams](/docs/workstreams/).
7. `Link source does not exist.` and `Link target must be an existing non-Start block.`
8. `Only no and changes links can have a rework limit.`
9. `Pick either a named command or an inline command, not both.`

Missing teams and missing commands are listed as problems too. Add the team file, or the command to `factory.json`.

### A plan is refused

An import prints each problem as `<path>:<line> [CODE]: <message>`. The line is left out when none applies. Common ones:

1. `Plan exceeds 262144 bytes.`
2. `Missing Review header.` or another `Missing <name> header.`, and `Missing <name> section.`
3. `Unknown header: <name>.` Only the seven headers in [Plans](/docs/plans/) are allowed.
4. `Provide exactly one Tasks or Phases section.`
5. `Expected task <n> in global order.` Task numbers run through the whole plan.
6. `Unknown fixed role: <role>.` The role is not in the team file. Use `anyone` for any member.
7. `After must name distinct earlier tasks in this phase, or none.`
8. `Files must name repository-relative paths, or none for a review task.`
9. `Done when must identify a command or an observable check.`
10. `No gate proves G<n>.` End a gate with `(proves: G1)`.
11. `Select an existing phase number for a plan with Phases.` and `Do not select a phase for a plan with Tasks.` Use `--phase` only with phases.

A plan that says `Review: required` also needs a passing verdict for its exact bytes. Edit the plan after the verdict and you need a new one.

### Settings look wrong or will not save

Settings shows a read error, and the factory starts nothing in that project. Open `.conductor/factory.json` with **Open factory.json**. Unknown keys, a wrong type or a value out of range make the file invalid, see [Settings](/docs/settings/). If you saved over a file that changed in the meantime, **Reload** and review a fresh proposal. A review that expires or is declined writes nothing.

### The commands refuse to run

1. `This host cannot verify result files. This command cannot run here.` A saved command has `resultFile` set to `true`, and installed Orca versions cannot verify result files. Set it to `false`, so the exit code decides.
2. **Run now** and **Run command** are disabled on current Orca installs. Commands used by flows and exit checks still run.
3. A command shows **interrupted** with the warning `The command may still be running. Its outcome is unknown.` Orca could not confirm how it ended. While the warning shows, Run now, workstream commands, stage exits and role starts cannot run it again, and you cannot remove it. Closing a terminal yourself does not clear the warning. An **interrupted** result without the warning is only history.

### Limits unknown

The Board header shows **Limits unknown** and Retry when the limits file cannot be read. Retry. If it stays, see [Limits and alerts](/docs/limits-and-alerts/); a damaged state file is reported next to the limits Conductor still knows.

## State and installs

### A write fails and names work.lock

You see `The Conductor state lock <path> is held by another worker (pid <n>).`, sometimes without the pid. Try again first: a running worker may hold it for a moment.

Why, if it stays: Conductor could not prove that the lock's owner is gone. After an interrupted write, such as a power loss, the next write normally recovers by itself: it renames the old lock to `work.lock.stale-<id>` when its process no longer exists or the lock is older than the last system start. It never takes a lock whose owner may still be running, or one from another computer.

Do, only when no Conductor worker is running against that data folder:

1. Quit Orca, and check that no process with that pid is running. The message gives the exact path of the lock.
2. Delete only that `work.lock` folder. Keep `command-results.json` and everything else.
3. Restart Conductor and let it reconcile the records.

### Agents cannot find agent-team

Conductor puts `agent-team` on the PATH of agents Orca launches. Agents in WSL workspaces do not get it. On Windows, set Orca's terminal shell to Git Bash. An agent that runs its own commands in PowerShell cannot use it yet. For chats, the first message carries the full path of `agent-team`.

### The plugin does not load

Conductor needs Orca 1.4.259 or later. Older versions cannot load it.
