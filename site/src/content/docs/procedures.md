---
title: "Procedures"
description: "Step-by-step daily work: add work, answer a brief, approve or send back, pause and resume, take over a stuck item, read a run report and release."
lead: "The jobs you repeat most, each with when to use it, the steps, and how to know it worked."
order: 2
---

Owner actions, such as approving a gate, need proof that you are the one asking. In the terminal that means an interactive shell outside an Orca agent session, and a one-time code from the Conductor sidebar. The first procedure that needs it explains the steps once. The sidebar needs no code. **Approve**, **Confirm and start**, **Retry**, an answer of yes or no and a picked route act on the first click, so read the card first. **Send back** asks for a note, and **Take over** asks you to confirm. You can undo a gate approval or send-back until the next block starts.

## Add work

Use this when you have a request, or an issue that should enter the factory. [Intake and routing](/docs/intake-and-routing/) explains where each kind of request goes.

1. Queue a request from the shell. Add `--kind` (`feature`, `bug` or `chore`; `feature` is the default) and `--details` if the title is not enough.

   ```sh
   orca-conductor intake add "Export reports to CSV" --kind feature --details "CSV, one row per report"
   ```

   In the Factory Board you can do the same under Inbox: pick **This project**, enter a title and details, then submit. The Board proposes the change and you confirm it in the sidebar.
2. For GitHub issues, list the open ones, then label the ones you want in the factory.

   ```sh
   orca-conductor intake issues --filter not-in
   orca-conductor intake send 41 42
   ```

3. Wait for the next sweep, or run it now with `orca-conductor intake sweep`.

How to know it worked: `intake add` printed a request id. `orca-conductor intake pending` lists the request until a sweep claims it. After the sweep, `orca-conductor items` shows a work item with a stage. If the command ended with exit code 3, do not run it again: see [Troubleshooting](/docs/troubleshooting/).

## Answer a brief

Use this when a team in team mode has restated your request and recorded a brief. The brief and its task plan wait for you before any member starts.

1. Find the lead. `orca-conductor sessions` lists sessions, or use the id that `start` printed.
2. Read what it asks. `orca-conductor status <lead>` shows the mode, the run, the members, the pending brief and the lead's last reply.
3. Answer questions in your own words.

   ```sh
   orca-conductor say <lead> "Keep the toggle in Appearance"
   ```

4. Confirm the brief when it is right. In the sidebar, use **Confirm and start** on the brief. From the shell, `orca-conductor confirm <lead>` confirms a team-mode brief of an ad hoc session.

How to know it worked: members start, and `status <lead>` no longer shows a pending brief. `wait <lead>` waits up to 540 seconds by default for the lead to reply, a brief to wait, or a permission to be needed. `--timeout` changes that, from 5 to 3600 seconds. When the time runs out it prints `Still working after <n> s (the lead or its members): wait again.` and still exits 0.

## Approve or send back

Use this when an item waits at a gate or a card is open in Approvals. The queue lists briefs, gates, decisions, routes and escalations, oldest first.

1. List what waits for you.

   ```sh
   orca-conductor approvals
   orca-conductor approvals show <card-id>
   ```

   `show` prints the card's revision and the actions that are available.
2. Request the action.

   ```sh
   orca-conductor approvals approve <card-id>
   orca-conductor approvals send-back <card-id> --note "The migration is missing a rollback"
   ```

   `--note -` prompts for the note instead. A send-back needs a note, and only a gate that has a changes link accepts it. Add `--revision <r>` to approve only the revision you read.
3. The command stops and asks for a code. Open the Conductor sidebar, check the details of the request and read the six-digit code. Type it at the prompt within 120 seconds. You have three attempts.

While a terminal request is open, the sidebar shows a **Terminal request** badge on every tab. Click it to see what the terminal asks to do, the code and the seconds left. Requests appear above the Approvals queue whatever project you selected, and they do not count as waiting cards. If you did not start the request, choose **Deny**.

How to know it worked: the command prints the result, and the item moves on. An approval follows the gate's approved link, and a send-back follows its changes link, which in the included flows leads back to an earlier stage for another round. In the sidebar you can click **Undo** until the next block starts.

To undo from the shell, run `orca-conductor approvals undo`. It applies to the last eligible approval or send-back. Shipping is final.

Other card actions use the same code: `approvals answer <card-id> yes|no` for a decision, `approvals route <card-id> <workstream>[/<block>]` for an item that needs a route, `approvals retry` and `approvals take-over` for stuck items.

## Pause and resume

Use this to stop new work from starting, for example before you change settings or while you investigate. Running teams finish their current stage, and no request is lost: the first sweep after you resume takes it.

1. Pause. In the sidebar header, use Pause. From the shell:

   ```sh
   orca-conductor factory pause
   orca-conductor factory status
   ```

   A plain `factory pause` is recorded as an unverified request. For a verified pause, run `orca-conductor factory pause --owner` in an owner terminal and enter the code.
2. Resume. Resume is an owner action: use the sidebar header, or run `orca-conductor factory resume` in an owner terminal and enter the code.
3. To act on all projects at once, select **All projects** on the Factory Board and choose **Pause all projects** or **Resume all projects**, then confirm in the sidebar.

How to know it worked: `factory status` shows whether the project is running or paused, since when, and how many items are held. A paused banner shows on every tab. While paused, `intake pending` and `intake sweep` exit with code 4.

## Take over or recover a stuck item

Use this when an item shows an escalation card or does not move. An escalation never stops the team on its own: the item stays where it is until you choose.

1. Open the card and read its reason. The codes you meet are `rework-limit`, `gate-timeout`, `stage-time`, `lead-never-started`, `command-stopped`, `out-of-credits`, `agent-off`, `skill-missing`, `stalled` and `flow-problems`. [Troubleshooting](/docs/troubleshooting/) says what each means.
2. Fix the cause when there is one: install the missing skill and press **Rescan**, switch an agent back on in settings, repair the flow, or wait for a model limit to reset.
3. Choose **Retry** to run the same step again, or **Take over** to do the work yourself. Which of the two a card offers depends on its code.

   ```sh
   orca-conductor approvals retry <card-id>
   orca-conductor approvals retry <card-id> --model <agent:model>
   orca-conductor approvals take-over <card-id>
   ```

   A retry after `rework-limit` adds exactly one extra round. A stalled team gets Take over, not Retry.
4. After Take over, use **Open in editor** or **Copy path** on the card. Take over stops factory work on the item and hands you its worktree path. It does not change or delete files there. It also ends the run and closes the team's terminals. Agents that run as chats are normally not closed: stop them yourself before you edit the worktree.
5. To hand the item back to the factory, use **Return to factory** in sidebar Approvals.

How to know it worked: after Retry the item shows its stage running again, and the item is no longer parked. After Take over the card shows the worktree path, and the item no longer runs on its own. To look deeper, `orca-conductor events --item <id>` lists what happened to one item, newest first.

If a model limit is blocking the item, `orca-conductor limits` lists the active limits. See [Limits and alerts](/docs/limits-and-alerts/).

## Stop a run

Use this when a run should not go on, for example because the request was wrong.

1. In the sidebar, open Runs. **Stop** appears when Conductor can verify the run's own agent terminals.
2. Click **Stop**, then click again to confirm. Conductor closes those terminals, keeps the worktree and parks a linked factory item.
3. If a terminal could not be confirmed closed, close the listed agents yourself. Then use **I closed these agents**, and click again to confirm.

Other runs show **End**. It forgets the session while its agents keep running, as `orca-conductor end <lead>` does.

How to know it worked: the sidebar shows `Stopped. Its worktree stays.` To continue a parked item, use **Return to factory** in Approvals.

## Read a run report

Use this to see what a team did: the brief, the task board, each member's result, the plan and the data flow.

1. Find the run. In the sidebar, open Runs or History and open a row. From the shell, `orca-conductor runs` lists runs of every lead, newest first. Narrow it with `--status`, `--outcome`, `--lead` or `--project`.
2. Open the report.

   ```sh
   orca-conductor report <lead|run> --open
   ```

   Without `--open` it prints the report as text.

How to know it worked: an Orca tab opens with the report. A run records why it ended (`lead-closed`, `replaced` or `lead-gone`) and an outcome: `done`, `partial`, `failed` or `cancelled`, derived from the task board. Runs past the newest 80 closed ones move to the archive, where reports are read-only.

The Factory Board's **Archive** tab lists ended runs. Open a run there for these actions:

1. **Open full report** opens the run report.
2. **Export** gives a Markdown summary or the whole run as JSON.
3. **Reopen item** sends the item back to the Inbox with the run's closing note. It asks you to confirm.
4. **Draft follow-up** writes a text you can copy into a new run. It starts nothing.
5. **Follow-up run** opens a new lead from the same team. It asks you to confirm, and members wait until you confirm the brief.

**Reopen item** and **Follow-up run** are off when they do not apply, for example when the item already shipped. The page says why.

## Release

Use this when the work passed QA and sits at the Release gate. The factory never merges, pushes or releases for you. Approving the gate tells Conductor that you merged or released the work yourself.

1. Open the item's run report and check the evidence: the check results and what QA found.
2. Merge the pull request yourself, in GitHub or your own tools. Release it the way you normally do.
3. Approve the Release gate, in the sidebar or with `orca-conductor approvals approve <card-id>`.
4. Check what happens next. By default an approved Release gate whose target is a team stage ships the item directly. With `gates.runReleaseStage` set to `true`, the Release team stage runs first. In the Support flow, the gate leads to End.

How to know it worked: the item shows as shipped, and it counts under Shipped this week in `orca-conductor factory summary`. Only the engine marks an item shipped, and only after the gate's path completes. If the work needs changes, send the gate back instead: in the included flows the item returns to QA.
