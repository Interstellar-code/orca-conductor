---
title: "Limits and alerts"
description: "Rework and time limits, caps on work at once, model limits and fallbacks, quiet hours, stall watch, notifications and the daily digest."
lead: "The rules that keep an unattended factory from running away, and the alerts that bring you back when it needs you."
order: 7
---

The plugin applies these rules, not the agents, so an agent that forgets its instructions still cannot start the next stage. The short version is [Gates and limits](/gates/). Every key named here is listed with its default in [Settings](/docs/settings/). In the Factory Board, change them under Settings. Changes stay drafts until you choose **Review changes** and confirm in the Conductor sidebar.

## Rework and time limits

1. **Rework limit.** A machine-driven loop, such as a failed check sending the item back to Build, may run a limited number of rounds. The first run counts as round 1, so a limit of 2 allows one rework. The limit is the link's `max`, else the block's `reworkMax`, else `gates.reworkLimit` (default 2, from 1 to 5). Past it the item escalates as `rework-limit`. **Retry** adds exactly one extra round on top of the base limit. Your own send-back at a gate is never blocked, but it uses up a round too.
2. **Escalate after.** `gates.escalateAfterHours` (default 4, from 1 to 168) is how long an item may sit in one stage. Then the engine escalates it once as `stage-time`. The team is not stopped, and the escalation waits for you.
3. **Gate timeout.** A gate has its own `timeoutHours` (default 24). A gate past it escalates as `gate-timeout`. It never approves on its own, and you can still approve or send it back.
4. **Plan approval switch.** With `gates.planApproval` set to `false`, gates whose purpose is `plan` are skipped and a `gate-skipped` event records why. Release and review gates ignore the switch.
5. **Release stage.** With `gates.runReleaseStage` set to `false` (the default), an approved release gate whose target is a team stage ships directly. Set it to `true` to run that stage first.

Escalation never kills work: the item stays where it is and the team keeps running. Stall watch, below, is a separate limit for a silent team.

## Work at once

Three caps limit how much runs at the same time. The lowest wins.

| Cap | Key | Range | Default |
| --- | --- | --- | --- |
| Items in flight, whole project | `capacity.itemsInFlight` | 1 to 12 | 6 |
| Items in flight, one workstream | `capacity.perWorkstream.<id>` | 0 to 6 | 1 |
| Sessions of one agent at once | `agents.<agent>.atOnce` | 0 to 6 | no cap |

Item caps do not count one-off runs. Agent sessions are counted across this Mac, and `atOnce` is checked when a stage starts. If no session of that agent is running, one team may start even when it needs more sessions than the cap, unless the cap is 0. A cap of 0 on a workstream or an agent prevents new starts. The header and Overview show use as **N of M slots**. Lowering a cap stops nothing already running: new starts wait. Items held by a cap show under **Waiting to start** in Workstreams, with the reason. If `factory.json` cannot be read, the factory starts nothing in that project, and Settings shows the read error without changing the file.

## Model limits

Conductor watches the visible terminal screen or the latest assistant message when a lead or member stops working. It matches phrases built in for Claude, Codex, Gemini, OpenCode and OMP, taken from captured or documented CLI messages. For Claude and Codex, only a failed turn counts, never a successful one. Two failed member starts on the same model within 30 minutes also flag a limit. That is a guess, not proof that credits ran out.

1. A model limit affects that model. An account limit affects every model of the account.
2. A limit ends at the reset time the CLI reported. If none is known, Conductor assumes the model is free 60 minutes after the last hit. For Claude and Codex, a later successful turn on that model also clears it.
3. Limits are shared by every project on this Mac and survive restarts.
4. Add your own phrases in `agents.<agent>.limitPhrases`. Each is 6 to 120 characters, with up to 20 per agent. Settings, Agents has a **Limit messages** list for this.

```sh
orca-conductor limits
orca-conductor limits --json
orca-conductor limits clear <model|key>
```

`limits` lists the active ones, earliest expiry first. `--json` adds details such as the built-in phrases. `clear` takes the exact model name from launch, or the key `<agent>:<model>` (`<agent>:default` when no model was named). If a name matches several keys, use the key. Clearing a record does not reset the provider's quota.

The board header shows chips for up to three limited models, earliest reset first. **+N more** counts the rest, and a chip opens Settings, Agents. If limits cannot be read it shows **Limits unknown** and a Retry.

### What happens when a model runs out

`onLimit.policy` decides.

| Policy | What it does |
| --- | --- |
| `switch` | Switches at once. |
| `wait-or-switch` | Waits if the reset is known and within `waitMaxMinutes` (default 30, up to 240), else switches. This is the default. |
| `ask` | Leaves the decision to the lead, or for a factory lead, to the stuck decision. |

A model is waited on at most once per run.

1. **A member.** The current safe strategy waits until the member is idle, leaves its tasks open and asks the lead to reassign them. It does not start a replacement by itself.
2. **A factory lead.** The policy can wait for a near reset, or restart the stage on the next free model without spending a rework try. A restart waits for the old lead and its working members to stop first. With `ask`, or when no model in the chain is free, the `stuck` decision point (`decisions.stuck.fallback`) either raises `out-of-credits` or holds the item for you. Members may finish their current tasks, but the team takes no new ones until you choose **Retry** or **Take over** in Approvals. A held item sends no notification.
3. **An ad hoc lead** is not restarted. Restart it by hand.

A fallback chain lists up to two other models for a model, such as `claude:opus` falling back to `claude:sonnet`, set in `fallbacks` or under Settings, Agents. **Retry on** on a card names a model only when one was supplied. In a team file, a role can name its own `fallback`, see [Teams](/docs/teams/).

Before a stage starts, Conductor checks the agents of the team's lead and roles. If one is off in the project settings, the stage does not start and the item escalates as `agent-off`. An unreadable settings file also stops a start.

## Skills check

Conductor keeps a machine-wide scan of installed skills and Orca-registered MCP server names. Before a stage with skills starts, it refreshes a scan that is missing or older than 30 minutes, waiting up to 15 seconds. With `skills.stageCheck` at `escalate` (the default), a stage skill that is missing for every agent in the team stops the item with a `skill-missing` card. Install the skill, choose **Rescan** in Settings, Skills, then **Retry** on the card. Rescan alone does not restart the item. Set `warn` to start anyway and warn. A partly missing skill, a stale scan or a replacement launch warns and does not stop.

## Quiet hours

Quiet hours are off by default, with 22:00 to 07:00 prefilled. Times are local to the Mac, as `HH:MM`. A window can cross midnight, and the start and end must differ.

1. While the window is open, new stages, rework, retries, decision blocks, commands, queued starts and sweep claims wait. Manual requests and your routing decisions are still recorded. A sweep that was already admitted finishes its claim.
2. Held work starts by itself after the window, in queue order. You do not resume anything. Pause wins if both apply.
3. Running teams and commands continue, and so do PR checks, staffing and limit recovery. Gates still wait for you: your decision is recorded, and its continuation waits.
4. The gate timeout and escalate-after clocks do not run in quiet hours. Afterwards, unfinished items get a fresh clock from the end of the window.
5. `intake pending` and `factory pending` exit 4 during quiet hours, and `factory status` shows the hold and its end. A banner shows in the Board and sidebar, and Activity records each window.

## Stall watch

Stall watch is on by default for factory teams, not for ad hoc runs. It acts as **Conductor · no agent**. With the defaults, a team with no progress for 15 minutes gets a nudge, another at 30 minutes, and at 45 minutes the item escalates as `stalled`. `stallWatch.silentMinutes` (5 to 240) and `stallWatch.maxNudges` (1 to 5) change this. The escalation comes after (`maxNudges` + 1) times the silent window.

1. Progress means board posts, task and member changes, file claims, and meaningful screen or chat changes. A spinner or timer alone does not count. Progress resets the silence.
2. A busy lead is not interrupted, and a nudge that was not sent is retried.
3. Time paused, waiting for you or a model reset, or with the worker stopped, does not count as silence. Stall watch keeps running in quiet hours.
4. A stalled escalation leaves the team running and offers **Take over**, not Retry. Each delivered nudge appears in Activity. Stall watch never restarts or reassigns the team.

## Notifications

Under Settings, Notifications, choose whether gate waits, escalations and credit limits send Orca notifications. All three are on by default.

1. By default, notifications wait until quiet hours end. Turn off **Hold until the hours end** (`notifications.duringQuietHours` set to `send`) to send them during quiet hours. A paused factory outside quiet hours still notifies.
2. Several due notifications can be combined into one summary.
3. **Also comment on the GitHub issue** is off by default, because the comment is public. When on, an escalated GitHub item gets a fixed comment saying why it needs a decision. Manual items get none. A failed comment does not block the Orca notification.

Notifications are nudges. Approvals and Activity are the record. A notification can be lost while Orca is closed.

## Daily digest

The digest lists shipped work and items waiting for you, grouped by project. It is on by default at 18:00 local time. Set the time and the switch in Settings, Automations. `digest.enabled` and the **Something ships** switch in Notifications control the same thing.

```sh
orca-conductor digest
orca-conductor digest --send
```

`digest` prints the latest digest. `--send` builds one now and queues it. The latest 14 digests are kept in Conductor's own data folder, not in your repository.
