---
title: "Intake and routing"
description: "How requests enter the factory: manual requests, GitHub labels, sweeps, the Inbox, routing rules and how to test them."
lead: "Work enters as a manual request or a labelled GitHub issue. A sweep picks it up, and routing rules choose the workstream."
order: 6
---

## Two ways in

A request enters the factory either as a manual request that you type, or as an open GitHub issue that carries the factory label. Each source can be switched off per project, see [Settings](/docs/settings/).

### Manual requests

```sh
orca-conductor intake add "<title>" [--details <text|->] [--kind feature|bug|chore] [--goes-to conductor|<workstream>/<block>] [--open-issue] [--project <id|path>]
```

1. The title is up to 200 characters and the details up to 10,000. `--details -` reads the details from standard input.
2. `--kind` is `feature`, `bug` or `chore`. The default is `feature`.
3. `--goes-to` picks the destination yourself. `conductor` lets the rules decide. A workstream and block can be ids or titles, ignoring case, such as `Support/Triage`.
4. `--open-issue` also creates a GitHub issue with the factory label. The request and its fields are saved first. If creating the issue fails or is interrupted, `intake resume <request-id>` finishes the same request in the same project without a second issue and without new fields.
5. The command prints the request id: an I and eight hex characters.

In the Factory Board, open Inbox, choose **This project**, enter a title and details, choose a kind and optionally a destination, and submit. **Also open a GitHub issue** does what `--open-issue` does. Every Board action that changes something opens a review in the Conductor sidebar. Check the project, the checkout and the exact request, then choose **Confirm action** within one minute. **Decline** leaves it undone. Only one review can be pending at a time.

If you close the Board during a submission, reopen Inbox for the same project and check the result before you submit again. **Resume** completes an existing request. If the worker never recorded it, **Return to draft** lets you edit it.

### GitHub label intake

Set a repository, and Conductor treats every open issue with the factory label as work.

1. In `.conductor/factory.json`, set `intake.github.repository` to `owner/repository`. The label is `factory` unless you set `intake.github.label`.
2. Install the GitHub CLI and sign in with `gh auth login`. Conductor finds `gh` through `ORCA_CONDUCTOR_GH`, then your PATH, then `/opt/homebrew/bin` and `/usr/local/bin`.
3. Label an issue on GitHub, or send issues from Conductor:

   ```sh
   orca-conductor intake issues [--filter not-in|in|all] [--search <title>] [--limit <n>]
   orca-conductor intake send <n…>
   ```

   `issues` lists open issues as `not-in-factory`, `next-sweep` or `in-factory` with the item id, status and stage. Counts and title search cover every open issue before `--limit` applies. `send` adds the label to up to 50 issues, creating the label if it does not exist, and reports each as `labelled`, `already`, `not-open`, `not-found` or `error`. It never removes labels or edits or closes issues.

In the Board, select issues and send them to the factory the same way. **Run sweep now** processes eligible intake at once. Without a repository, pending checks and scheduled sweeps still work for manual requests, and commands that need GitHub report `no-repository`.

### Look up an operation

If `intake add` or `intake send` lost its connection, never run it again. Look the original up:

```sh
orca-conductor intake add --outcome <id>
orca-conductor intake send --outcome <id>
```

`intake abandon <request-id> --project <id|path>` permanently stops reconciling a GitHub issue creation that never resolved. It refuses a create that an active worker still owns. It creates, edits and closes nothing on GitHub: the issue may already exist, and the marked issue is not admitted by intake.

## Sweeps

A sweep finds eligible work, creates an item, routes it, and records the route. A claim completes only once the route is acknowledged, so a routing failure leaves the work claimed and it is retried, not lost. The worker sweeps every project by itself every `intake.sweepMinutes` minutes (default 5, from 1 to 60).

```sh
orca-conductor intake sweep
orca-conductor intake pending
orca-conductor factory pending
```

1. `sweep` runs one sweep now. It exits 0 when it completed, even with nothing to do, 1 if it reported an error, and 4 if it was skipped: the factory is paused, quiet hours apply, intake is off, another sweep is running, or routing is not wired.
2. `intake pending` reports what is waiting: counts, the Inbox list, and blocked work separately.
3. `factory pending` gives the counts only. Automations use it as a cheap check.
4. Both pending commands exit 0 when work is waiting and 4 when nothing is. They report what is waiting, not what happened: a request a sweep already claimed is no longer listed.
5. `intake pending` also takes `--all-projects`.

A paused project, or one in quiet hours, does not claim work, but `intake add` and `intake send` still work, and the first sweep afterwards takes what they queued.

To have sweeps run from Orca automations too, `orca-conductor intake automations` checks what exists and prints the setup steps. `--create` asks the worker to create the automations when the host supports it. Where no working path is verified, the command says so as **unverified** and prints no fallback.

## The Inbox

The Inbox lists pending manual requests and GitHub issues. In the Conductor sidebar it is read-only: use **Add in Factory Board** or **Add to inbox** to open the Board's Inbox for the focused project.

1. The Inbox flags similar open issue titles. **Not a duplicate** dismisses a suggestion. **Close as duplicate** shows the issue numbers and closes nothing until you confirm.
2. **Open on GitHub** opens the repository's issue list. **Copy GitHub link** is there if Orca cannot open it.
3. **Set batch aside** frees the Inbox for other issues when a label write is unresolved. It never retries the batch or clears the label reservations. Check GitHub before you select those issues again.
4. An item that routing could not place waits in the Inbox as **needs**, with a reason such as "No routing rule matched", until you pick a route in sidebar Approvals.

## Routing rules

Routing decides where an item enters the factory. Three paths, in this order:

1. A target you picked, or one already stored on the item. The rule table is not consulted.
2. The first rule in the table that matches.
3. The fallback, when no rule matches.

Routing records the entry, which is the workstream and the stage where the item enters. The workstream then runs the item from there. Routing starts nothing itself.

### Rules

Rules live in `routing.rules` in `.conductor/factory.json` and are read from the project root on every routing call, so an edit applies at once. The Board shows them read-only. This is the default table:

| When | Goes to | First stage |
| --- | --- | --- |
| label `bug` | Support | Triage |
| label `feature` or `enhancement` | Development | Planning |
| label `documentation` | Docs | Write |
| kind `bug` | Support | Triage |
| kind `feature` | Development | Planning |

A rule has an `id`, a `when` and a `goesTo`:

```json
{
  "id": "ui-bug",
  "when": { "labels": ["ui"], "kinds": ["bug"] },
  "goesTo": { "workstream": "support", "block": null }
}
```

1. `when` needs at least one of `labels` (1 to 10), `kinds` (`feature`, `bug`, `chore`) and `filesUnder` (1 to 10 directory prefixes).
2. Inside one field the values are alternatives. `labels: ["bug", "crash"]` matches an item with either label.
3. Across fields, all must hold. The example above matches only a bug that carries the `ui` label.
4. Labels match whole and ignoring case, and spaces around a label are ignored. A label typed as Bug matches `bug`, and `debug` does not.
5. `filesUnder` matches a path that the item's text mentions when it sits under that directory. `src/ui/` matches `src/ui/panel/a.tsx` and not `src/uix/a.ts`.
6. `goesTo.block` is `null` to enter at the workstream's Start, or a block id to enter there. A rule sent to Start reaches the flow's first decision, such as Support's Route. A pick of `Support/Triage` enters at Triage and skips it.
7. Rule ids are unique. Rules are tried in the order written. A rule whose workstream has no flow file, or whose flow does not validate, is inactive: it is skipped and never hides a later match.

A manual request carries no labels, so the kind rules decide: a feature goes to Planning and a bug to Triage. A chore matches nothing and waits for you.

### When nothing matches

The `route` decision point's fallback, `decisions.route.fallback`, decides. Its default `send-to-owner` keeps the item in the Inbox as **needs** with the reason "No routing rule matched" until you pick a target. `escalate` escalates it with the same code. An item that cannot be routed at all, because it has no project, an unknown workstream, a flow that fails validation or a block that is not in the flow, is escalated with the reason on the item.

### Test and route

```sh
orca-conductor routing list [--project <id|path> | --all-projects]
orca-conductor routing test [--label <a,b>] [--kind feature|bug|chore] [--files <p,q>] [--project <id|path>]
orca-conductor intake route <id> <workstream>[/<block>] | --auto [--project <id|path>]
```

1. `routing list` prints the rules with their workstream and first stage, the fallback, and marks a rule with no usable flow as inactive.
2. `routing test` evaluates the table against the facts you give and prints the outcome. It changes nothing. Try `routing test --label bug --kind bug` before you trust a new rule.
3. `intake route` routes one item to the target you name, or with `--auto` to whatever the table decides, ignoring a stored target. It needs the owner code, as in [Procedures](/docs/procedures/). The shell cannot add or edit rules: edit the file.
