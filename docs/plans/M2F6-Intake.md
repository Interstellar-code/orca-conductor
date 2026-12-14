# M2 F6: Intake, manual and GitHub label
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: `orca-conductor intake add` queues a manual request with the Inbox form's fields (title, details, kind, "Goes to"), and with `--open-issue` also opens a GitHub issue carrying the factory label that the request keeps as its history.
G2: `orca-conductor intake issues` lists the repository's open issues with the Inbox filters (Not in factory, In factory, All open) and search, and `intake send <n…>` adds the factory label to the chosen issues.
G3: F6 prepares durable source-keyed claims and an injectable receipt port with autonomous claims disabled; F7 wires and gates recurring sweep before F8's real engine proof and pilot. Eligible work creates one item and audit; paused or disabled sources obey the shared eligibility table.
G4: Both public pending commands provide complete deduplicated counts, Inbox lists where applicable, blocked-work visibility and the automation exit contract.
G5: The Intake sweep and GitHub label trigger automations come from one specification that the worker either creates through Orca or prints as commands for the owner, whichever the S0 spike allows.
G6: The worker exposes named `api.intake*` and `api.factoryPending` handlers, typed in `src/shared/views.ts`, that the M3/M4 Inbox UI can call without further worker work.

## Overview

Roadmap context: F6, milestone M2. Umbrella: [M2-FirstItemShips.md](./M2-FirstItemShips.md) section 4 F6, owning the section 3.2 Inbox rows and the section 3.8 Intake and Automations rows that name F6. Depends on F5.6 (the single source of truth for shared names: `projectId`, `workspaceId`, `labels` and `goesTo` on `WorkItem`, the `factory.json` v1 `intake` section with `sweepMinutes`, the paused state in `~/.orca-conductor/factory-state.json`, the Event actions table, the project selector, `FactoryWriter` behind `work.lock`; this plan uses only those names) and on the S0 spike (can the worker create Orca automations, can an automation call `orca-conductor`). Unblocks F7 (routing consumes the items this sweep creates), F8 (the engine starts from routed items) and the Inbox UI in M3/M4 (sidebar Inbox in F11, board Inbox tab in F12). Source of record is the F5 store: items in `~/.orca-conductor/items/` (`src/worker/work-items.ts`), events in `events/` (`src/worker/event-log.ts`).

Owns rows (umbrella section 3.2): "Add a request: title, details, kind, Goes to"; "Also open a GitHub issue"; "GitHub issues list ... filters Not in factory / In factory / All open, search, multi-select, Send N to factory"; "Waiting for the next sweep list, Run sweep now, Intake sweep in 4 min, paused reason"; "Issue state In factory · Triage" (linking only; the stage name comes from F8). Section 3.8 Intake: the GitHub on/off, label, repository and Manual on/off worker behaviour (the settings page UI is not here); Automations: the Intake sweep and GitHub label trigger rows and the `orca-conductor factory pending` precheck. Approvals: intake starts nothing and accepts no approval, so [shared-approval-contract.md](./shared-approval-contract.md) is cited and none of its records is read or written here; a work item this sweep creates is only queued, and any start comes from F8 under the contract's rules (stage starts from worker-held briefs, F7.5 records at the gates). Not owned: kind values mismatch (decided in the umbrella: Feature, Bug, Chore; the sidebar design update is F11), duplicate check and "Routed by Jev" chips (F22), routing rules and the "Conductor decides" fallback (F7), Stage hand-off automation (F8), Stall watch and Daily digest (F17, F18).

Today nothing writes items. `WorkItems.create` (`src/worker/work-items.ts`) and `EventLog.append` (`src/worker/event-log.ts`) exist but no command or API calls them; `orca-conductor items` and `events` (`src/worker/client.ts`, cases `items` and `events`) are read-only. No code in `src` shells out to `gh`; the worker reaches Orca through `OrcaAdapter.runCli` (`src/worker/adapter.ts:228`) and `agent-team` can run Orca in the caller's shell through `ShimExec` (`src/shared/ipc.ts`). The name "sweep" is already used by `startSweep` in `src/worker/collab.ts` (the liveness pass); this plan always says "intake sweep".

F6 adds three things. A GitHub client (`gh`, argument arrays, no shell). An intake service that owns the pending manual queue, the issue list, the label write and the intake sweep. A command and API surface over it, with an exit-code contract for the automation precheck. It has no UI task: the Inbox screens are M3/M4. The worker contract below is shaped so those screens can be drawn without more worker changes.

Screens (read from `docs/designs/project/Factory.dc.html`, Inbox tab, and `SidebarInbox.dc.html`):

1. Header strip: chip "Intake sweep in 4 min" or "Swept just now · next in 5 min" or "Intake sweep paused"; beside it, when paused, "The factory is paused, so the sweep waits."; button "Run sweep now" (disabled at half opacity while paused). Served by `api.intakeStatus` (`nextSweepAt`, `lastSweepAt`, `paused`, `pausedReason`) and `api.intakeSweep`.
2. "Add a request" card, "Manual intake: an idea, a feature or a bug you noticed": Title, Details, Kind segmented Feature / Bug / Chore, "Goes to" select ("Conductor decides (Jev)", "Development › Planning", "Support › Triage", "Docs › Write"), toggle "Also open a GitHub issue" with help "Opens as issue #N with the factory label, so it keeps its history" or "Stays a manual item with no issue number", button "Add to factory". Served by `api.intakeAdd`; the select options come from F5.6 flows (stages whose block is a start target), not from F6.
3. "Waiting for the next sweep · N" list under the card, each row `#62 Title` plus meta "Manual · feature · issue opened · goes to Support › Triage · added just now" or "GitHub · labeled just now"; empty text "Nothing waiting. New requests and labeled issues show up here." Served by `api.intakePending`.
4. "GitHub issues" card with repository chip (`Interstellar-code/orca-conductor`), filter chips "Not in factory N", "In factory N", "All open N", "Search issues", checkbox rows with number, title, label chips (bug, enhancement, documentation), "opened 2 days ago by you" or "factory label Dec 8", state "In factory · Triage" or "In factory · next sweep" (not selectable), footer "N selected · the intake sweep picks them up within 5 min" / "Select issues to send them to the factory" and button "Send N to factory" ("Send to factory" at zero), after sending "N sent. They wait for the next sweep." Empty texts: open "Every open issue is in the factory or closed. New issues show up here."; in "No issues are in the factory yet. Select some under Not in factory."; all "No open issues on this repository." Served by `api.intakeIssues` and `api.intakeSend`.
5. Sidebar Inbox (`SidebarInbox.dc.html`): the same card compressed (Title, Details, Kind with Feature / Bug / Docs / Support, "Workstream: Auto · intake rules decide", "Send to factory"), "Import GitHub issues" with "Sending adds the factory label; the next sweep picks them up.", rows `#153 Settings: remember the last tab` with labels and "2 selected" / "Send 2 to factory", and "Waiting for the next sweep · 2" with "Run sweep now", rows "GitHub · 15 min ago" and "you · 1 h ago", and "Next sweep in 6 min · every 15 min". Same API.
6. Settings, Intake (`Factory.dc.html`, Settings): "GitHub issues: An issue with the label joins the factory. Repository ...; the Orca GitHub app is connected." with `label: factory` and on/off; "Manual: You add a request from the conductor chat or with New work item."; Automations table rows "Intake sweep" (Every 5 min, Claude · Sonnet 5.5 · low) and "GitHub label trigger" (`github.labeled label=factory`, Orca bot · no agent); the sweep's precheck is `orca-conductor factory pending`. F6 serves the status and the automation specification; the settings editor UI is F13/M4.
7. Activity (read only here): "#44 labeled factory — by you, from the Inbox · the next sweep routes it" (kind `github`), "Intake sweep ran — Nothing new to route; checked open issues for repeats" (kind `automation`), and a `you` event when a request is added. F6 writes these.

Two mismatches the design leaves open and this plan records: the board says the sweep runs every 5 min and the sidebar says "every 15 min" (Decision 9), and the sidebar Kind has Docs and Support where the board has Chore (umbrella decision 7: Feature, Bug, Chore).

## Requirements

1. `orca-conductor intake add "<title>" [--details <text|->] [--kind feature|bug|chore] [--goes-to conductor|<workstream>/<block>] [--open-issue] [--project <id|path>]` validates input and stores a pending manual request. With `--open-issue`, it persists a stable request identity and original fields before remote creation, reconciles that identity on retry, and prints the request id and issue number and URL.
2. Without `--open-issue` the request has no issue number. With it, a failed remote create remains recoverable rather than becoming claimable; retry resumes the same identity and original routing hint, never creates a second issue or queue entry. The CLI exposes the request id and a resume operation across restarts.
3. `orca-conductor intake issues [--filter not-in|in|all] [--search <text>] [--limit <n>] [--project <id|path>]` lists open issues of the project's repository, each with number, title, labels, author, created time, label time when known, and a state of `not-in-factory`, `next-sweep` (labelled, unclaimed) or `in-factory` with the item id, status and current stage name when the item has one. It also returns the three filter counts.
4. `orca-conductor intake send <n…>` adds the factory label to each open issue, creating the label when absent, and reports per-issue results. Emit a user `labeled` event only on durable confirmed success or an authoritative matching event; current label state alone cannot establish attribution after interruption.
5. Both pending commands exhaust discovery pagination and count eligible incomplete local claims, manual requests and labelled unclaimed issues deduplicated by source key. Expose blocked work separately; exit 0 means actionable work, 4 means none or valid pause, and 1 means error.
6. Pending and sweep use the same source eligibility table below. Pause blocks all admission; corrupt state fails closed. Source-off blocks fresh discovery and incomplete claim or route advancement for that source, but permits evidence-backed audit-only reconciliation of already committed work.
7. Claims are source-keyed and durable through item creation, idempotent audit and F7 route receipt handoff. Repeated or concurrent sweeps and crashes never duplicate an item or event; `needs` and `escalated` are valid completed handoffs.
   Land F6 preparation with autonomous claims fail-closed and disabled; F7 owns real receipt and sweep integration and atomically enables recurring sweep only after its explicit wired gate and tests pass. F8 then proves the real engine path and pilot; F7 has no F8 build dependency.
   Before fresh issue routing, reconcile any durable manual issue marker to its in-flight request and original fields; if binding cannot be verified, leave it pending.
   Both pending commands expose unresolved Send intents deduplicated by source key; only actionable reconciliation counts as work. Direct lookup includes closed issues, but ambiguous attribution remains visible without automatic retry spin.
8. Settings come from the project root's `.conductor/factory.json`; pause state comes from F5.6's worker state. A valid pause stops claims and background audit replay with exit 4. Explicit Add and Send still work and can record their own effects. Corrupt or unreadable state fails closed with exit 1; a precheck's operational error event does not authorize intake audit replay.
9. The worker gives the Inbox UI `api.intakeStatus`, `api.intakeAdd`, `api.intakeIssues`, `api.intakeSend`, `api.intakePending`, `api.intakeSweep`, `api.intakeAutomations` and `api.factoryPending`, with request and result types in `src/shared/views.ts`; every state change fires the existing `changed` event. Every handler and command takes F5.6's project selector (`{ projectId?, workspacePath? }`, CLI `--project <id|path>`); F6 defines no `projectPath` input.
10. One automation specification is produced by `orca-conductor intake automations [--create]`: worker creation is used only when supported; otherwise it provides S0-verified owner installation commands or exact Orca UI steps with absolute executable, project, repository and cadence, or explicitly reports that setup is unverified.
11. Failures stay distinct: `gh` missing, `gh` not authenticated, no repository, network or rate limit, a rejected label, a damaged queue file, a busy state lock. None is reported as "no work".
12. Tests use fake Orca, a fake `gh` runner and temporary storage; no test calls real GitHub or real Orca.

## Decisions

1. `.conductor/`, not `.agents/`: the umbrella text says `.agents/factory.json`; main (0.9.0) moved project files to `.conductor/` (`PROJECT_DIR` in `src/shared/team.ts`, README "Project files: .conductor/"). F6 reads `.conductor/factory.json` only, with no fallback, as AGENTS.md says.
   (applies to: 5)
2. GitHub access is the `gh` CLI called with `execFile` and an argument array (no shell), through an injectable runner, in `src/worker/github.ts`. The binary is found from `ORCA_CONDUCTOR_GH`, else `PATH`, else `/opt/homebrew/bin` and `/usr/local/bin` (a GUI-started Orca often lacks them). Nothing in the repo does this today. Orca's own GitHub integration is not used until Q1 says it exposes list, label and create.
   (applies to: 2, 4)
3. Manual requests wait in a queue, not as items: the umbrella says the sweep creates items, so `add` writes `~/.orca-conductor/intake/<id>.json` (id `I` and eight hex characters), validated by a Zod schema and written under `work.lock` through `writeAtomic`. The managed-folder list in `src/shared/paths.ts` (`FactoryManagedDir`, `validateFactoryPaths`) gains `intake`.
   (applies to: 3, 5)
4. The claim key is the project-qualified source link. Manual requests use their request id, or the GitHub issue identity when opened; labelled issues use that same GitHub identity. Persist claim progress by source key until item creation, stable-ID idempotent audit and F7 route handoff all succeed. Existing items resume missing steps, not cleanup; `needs` and `escalated` are completed handoffs. Queue cleanup happens only after completion, with no duplicate events on replay.
   (applies to: 5)
5. One sweep at a time per project: an in-process single-flight guard plus the `work.lock` around each write. A second call while one runs returns `skipped: busy` (exit 4), not an error and not a second run.
   (applies to: 5)
6. Public `orca-conductor` exit codes remain 0 ok, 1 error, 2 plugin not running, 3 plugin stopped answering, with 4 for no work, valid pause, off or busy. `ShimResponse` gains an optional `exitCode`; JSON retains `{ "ok": !isError, ...data }`. Precheck errors append a `sweep-ran` error event once per distinct reason per hour. If S0 finds Orca treats errors as skips, only the installed precheck wrapper may translate exit 1 to 0 so the sweep reports the error; the public CLI always returns 1.
   (applies to: 1, 8)
7. Kind from a GitHub issue at claim: label `bug` gives `bug`; `chore` gives `chore`; `documentation` gives `chore` (the Docs kind was dropped; the workstream choice covers Docs, umbrella decision 7); anything else `feature`. F7 owns the workstream; F6 only sets the item kind. A manual request keeps the kind and "Goes to" the user gave. F6 stores "Goes to" as the F5.6 item field `goesTo: { workstream, block } | null` (ids, never titles; `conductor` means `null`, "Conductor decides"), and adds no visit: F7 reads `goesTo` and writes the first visit, so F7 does not refuse the item as already routed. `--goes-to` takes ids (`support/tri`); titles (`Support/Triage`) are accepted case-insensitively as CLI input only and resolved to ids before storing. The block is not validated against flows unless F5.6's flow reader is present (then unknown values are refused at add). A labelled issue gets `goesTo: null` and `labels` set to the issue's full label list (names only, as `gh` returns them), which F7's `labels` rules match.
   (applies to: 5)
8. The sweep calls F7 `route(item, use-stored-target)` with a stable handoff ID. Its durable receipt links the operation to the exact qualified entry visit, not a timestamp alone. F7 checks replay before the open-visit guard, refuses terminal items under locked read before fresh routing, and acknowledges the current-entry receipt audit before completion, admission or engine queueing. After appendOnce, acknowledgement reacquires the work lock, rereads the latest record and merges only the matching receipt. Failures remain pending even if rules change.
   (applies to: 5)
9. The sweep interval is 5 minutes, as the board and the Automations table say; the sidebar's "every 15 min" is a design inconsistency to fix in F11. `intake.sweepMinutes` (default 5, 1 to 60) is declared in F5.6's `factory.json` v1; `src/worker/intake.ts` exports `sweepIntervalMinutes(settings)` so F10's summary can compute `nextAt`, and it is read from it; `nextSweepAt` is `lastSweepAt` plus the interval, advisory only, since the Orca automation owns the real schedule.
   (applies to: 5, 7)
10. Paused reason strings are codes in the worker (`paused`, `intake-off`, `busy`); the sentence "The factory is paused, so the sweep waits." lives in `src/ui/strings.ts` for the UI (task owner M3/M4) and in the CLI text for F6.
   (applies to: 5, 7, 8)
11. `intake send` never deletes a label and never closes or edits an issue. `--open-issue` creates the issue with the label, the title, and the details as body; it never edits an existing issue. The only GitHub writes in F6 are label add, label create (when absent) and issue create.
   (applies to: 2, 4)
12. Automations use one pure specification for the scheduled sweep and label trigger. Worker creation and owner setup are distinct: only S0-verified installation commands or exact Orca UI steps constitute a fallback, with absolute CLI path, project, repository, configured cadence, runner and owner-observed firing. Otherwise report setup unverified, not a working fallback. A tested scheduled sweep can provide liveness when the label trigger is unavailable.
   The M2 live exit uses an owner-triggered sweep (`orca-conductor intake sweep` or the panel) that claims and routes a real labelled issue, plus one observed recurring firing of the installed automation if S0 shows the automation works on the pilot Mac. Proof that the installed precheck and sweep process a real issue unattended over repeated firings is a verification item after M2, recorded when it happens; it is not an M2 gate.
   (applies to: 6)
13. Events written (kinds from `FACTORY_EVENT_KINDS`, `src/shared/work-items.ts`): `you` / `request-added` ("Request added: <title>", actor `user`); `github` / `labeled` ("#44 labeled factory", meta "by you, from the Inbox · the next sweep routes it", actor `user`; "by GitHub" actor `github` when the sweep finds a label it did not set); `automation` / `sweep-ran` ("Intake sweep ran", meta "N new · M routed" or "Nothing new to route", actor `automation`) once per `intake sweep` call: `data: { result: "ran" | "skipped" | "error", reason, claimed, automation }` as F5.6's Event actions table defines it (a skip by `paused`, `intake-off` or `busy` has `result: "skipped"`; a precheck or sweep error has `"error"`). The action names come only from that table (X6); F6 invents none. Each other event carries `itemId` once the item exists.
   (applies to: 5)
14. The `orca-conductor` client sends `terminalId: null` (`src/cli/orca-conductor.ts`), so intake actions are attributed to the user, not to an agent. An agent that runs `orca-conductor intake add` from its shell is attributed to the user too; this is accepted for v1 and is called out in K6.
   (applies to: 8)

## Design

### Contracts and data shapes (applies to: 1)

`src/shared/intake.ts` holds the pure parts: types, Zod schemas, limits, kind-from-labels, source-key helpers, the exit-code constants and the command JSON shapes. Nothing in it touches a file, `gh`, Orca or the clock. Limits: title 1 to 200 characters after trimming, details up to 10 000, `--limit` 1 to 200 (default 50), `intake send` at most 50 numbers per call.

### Durable intake records (applies to: 3)

Queue record (`intake/<id>.json`) includes `{ version: 1, id, title, details, kind, goesTo, projectPath, projectId, projectName, issue, createdAt, actor }`, durable open-issue identity and progress, and a request-added outbox containing operation key, original timestamp, payload and acknowledgement. Commit the outbox atomically with the queued request; after releasing `work.lock`, appendOnce and acknowledge it. Startup and sweep replay unacknowledged queue audit before final claim cleanup, including crashes before append or between append and acknowledgement. Before remote create, persist original fields and unique identity; put an unambiguous identity marker in the new issue body alongside unchanged details, and reconcile by that marker in the same repository on retry, including an ambiguous create result. Resume by request id; never infer identity from title. Persist source-key claim progress and stable event IDs separately until audit and route handoff complete. Sweep state stores per-project last time and result.

Open-issue creation has one durable attempt owner per stable request: under `work.lock`, transition an unattempted request to in-flight and grant exactly one caller permission to send; overlapping resumes cannot send. After a crash or ambiguous result, reconcile the marker completely, including closed issues, and do not send again unless the previous outcome definitively proves no create occurred. No lock is held during remote I/O.

Every frame Add supplies a client-generated `attemptId`, unique within the selected project, persisted by the frame with the original project and immutable input before dispatch. Under `work.lock`, atomically bind `(projectId, attemptId)` to the complete normalized input and one durable request ID before any external effect. Concurrent or later same-ID calls with identical input return the existing outcome; different input is rejected without effects. A committed outcome remains queryable after queue cleanup, sweep and restart; retain the durable binding and outcome independently of the pending list. CLI Add generates an attempt ID before dispatch too.

Expose `intakeAddOutcome` as a read-only, project-scoped lookup by attempt ID: `{ state: "not-seen" }`, `{ state: "incomplete", requestId, code, message }`, or `{ state: "committed", request }`. `not-seen` is authoritative only after a locked read, not a transport failure; callers must not automatically resend or allocate a new ID while an outcome is uncertain. Resume accepts the original durable request ID and original project only, with no replacement payload. Lookup failure remains unknown.
Before a discovered issue can be claimed or routed as ordinary GitHub intake, inspect its durable body marker. Reconcile a matching in-flight manual request to that issue and retain its original kind and target; an unverifiable marker or binding stays pending, never falls through to ordinary routing.

Before Send applies a label, persist a source-keyed intent with observed pre-existing label state, user attribution, original event timestamp and stable operation key. Persist confirmed successful response durably or obtain an authoritative matching label event identifying this operation/actor before emitting the original user event with appendOnce. A current label alone cannot distinguish a crash before the call followed by another actor's label from a lost success response; retain and expose ambiguity, including after issue closure, without fabricating audit or repeatedly scheduling non-actionable lookup. A label established as present before Send produces `already` without a new event.
Unresolved Send intents are exposed by both pending commands, deduplicated with claims and discovery by source key. Audit-only reconciliation is actionable only when durable success or authoritative matching evidence exists; otherwise expose blocked uncertainty without `work: true` solely for it. Direct lookup includes closed issues.

For transport recovery, each Send chunk has a client-generated project-scoped `sendId` and immutable issue-number list, recorded by the frame before dispatch. Bind the ID and list under `work.lock` before label effects; same-ID replay cannot change the list or duplicate effects. Retain per-number outcomes independently of pending and issue labels through sweep and restart. `intakeSendOutcome({ sendId, projectId?, workspacePath? })` returns typed `not-seen`, `incomplete` with per-number confirmed results or `uncertain`/`unattempted`, or `committed` with per-number results. A lookup failure is unknown; only durable confirmed success or authoritative matching evidence resolves uncertainty. This lookup never asserts a label alone proves the Send.

Audit uses F5.6 `FactoryWriter` and `EventLog.appendOnce(operationId, event, at)`: the log lock protects a separately persisted operation key and positional append together, retaining the original timestamp and month and preserving positional IDs and cursors. Release the item or claim lock before mirroring audit. Startup recovery runs before actionable ticks or grants.

### Command JSON shapes (applies to: 1)

Command JSON (all under the wrapper `{ ok, ... }`):

| Command | Success data | Exit |
| --- | --- | --- |
| `intake add` / `intake resume <request-id>` | `{ request: { id, title, kind, goesTo, issue: { number, url } or null, createdAt } }` | 0; 1 on invalid input or remote failure, returning the durable request id when created |
| `intake abandon <request-id> --project <id\|path>` | `{ state: "abandoned", requestId, code, message }` retaining the last known create outcome | 0 for an unresolved create or its existing tombstone; 1 otherwise |
| `intake issues` | `{ repository, label, counts: { notIn, in, all }, issues: [{ number, title, labels[], author, createdAt, labeledAt or null, state: "not-in-factory", "next-sweep" or "in-factory", item: { id, status, stage or null } or null, url }] }` | 0; 1 on `gh` failure |
| `intake send` | `{ results: [{ number, result: "labelled", "already", "not-open", "not-found" or "error", error? }], labelled: n }` | 0 when none is `error`; 1 otherwise (partial results still printed) |
| `intake pending` | `IntakePendingView` = `{ work: boolean, count, paused, pausedReason, manual: ManualPendingRow[], github: GithubPendingRow[], blocked: BlockedIntakeRow[], githubError: string or null }` | 0 work; 4 none; 1 error |
| `factory pending` | `{ work, count, paused, pausedReason, blocked, githubError }` (counts only, no lists) | 0 work; 4 none; 1 error |
| `intake sweep` | `{ ran: boolean, skipped: "paused", "intake-off", "busy" or null, claimed: [{ itemId, source, issue or null, title }], routed, errors: [{ source, code, message }], at, nextAt }` | 0 ran without errors; 4 skipped; 1 for any processing error, including partial success |
| `intake automations` | `{ automations: [{ name: "Intake sweep" or "GitHub label trigger", trigger, precheck, command, runs, status }], reason? }`; `status` is `exists`, `missing`, `unknown`, `created`, or `unconfigured`. The GitHub trigger has `precheck: null`, `command: null` and `status: "unconfigured"` without a repository; it is neither probed nor created. Without `--create` the call is read-only. | 0; 1 when a configured automation could not be created |

On an ambiguous create outcome, one complete marker scan per bound repository per discovery operation must establish a unique issue, including closed issues. Confirmation retains the observed labels and the original manual kind and target. Uncertainty retains the request without another create. Explicit abandonment records a terminal tombstone, refuses creates still owned by an active worker, and fences late confirmations and failures under the work lock. It does not mutate GitHub; an issue may already exist or a previously sent create may still finish. The marked issue cannot become ordinary intake work.

Both pending commands first read pause state: valid pause returns exit 4; typed state-read failure returns exit 1 and records the error, failing closed. Apply the shared eligibility table, deduplicate by source key and exhaust all label pages before returning either public count or Inbox list; never return a first-page partial count. Eligible local work returns exit 0 even when discovery fails, with `githubError`; without eligible local work a discovery failure exits 1. Blocked work remains visible separately and alone never returns work. Errors append a deduplicated `sweep-ran` error event per reason per hour. Any S0-specific exit translation belongs only in the installed precheck wrapper, not the public CLI.

Text output (no `--json`) mirrors the existing style (`items` prints `label status title · stage · project`): one line per request or issue, a trailing summary line, errors on stderr. The no-work text is "Nothing waiting."; the paused text is "The factory is paused, so the sweep waits."

### GitHub client (applies to: 2)

`src/worker/github.ts` uses an injectable argument-array `gh` runner and typed errors. Added for M5/M6: the client also exposes issue comments (M2 never calls it), and intake calls an optional `beforeRoute(item)` (go on or hold; a hold counts as a finished hand-off) before routing; M2 always goes on. `pausedReason` adds `"quiet-hours"` (M5; M2 never emits it). Exhaust the label-filtered open-issue endpoint for claims and both public pending responses. Separately page all open issues for browser counts and title search before filtering and applying the display limit; unlabelled issues count too. Look up each Send number directly and verify open state. Fetch issue body into item `details`; reconcile durable open-issue markers repository-wide, including ambiguous outcomes.

### Intake service (applies to: 3, 4)

`src/worker/intake-store.ts` owns queue, request-added outbox, durable request, Send intent and claim progress, and sweep state with atomic writes under `work.lock`. `add` commits the queue and outbox together, then mirrors audit outside the lock; resume reconciles uncertain attempts without issuing a second create. `send` persists its intent before labelling and applies the evidence rule above to user audit.

### Sweep (applies to: 5)

The same eligibility decision drives pending and sweep:

| State | Fresh discovery | Incomplete claim and route handoff | Evidence-backed audit-only reconciliation |
| --- | --- | --- | --- |
| Valid pause | blocked for all sources | blocked for all sources | blocked until unpaused |
| Corrupt or unreadable pause/settings | error, fail closed | error, fail closed | error, fail closed |
| Unpaused, source on | allowed for that source | allowed for that source | allowed |
| Unpaused, source off | blocked for that source | blocked for that source | allowed for already committed local or remote work only |

Manual and GitHub toggles apply independently to the originating source, including manually opened issues. Expose blocked claims and ambiguous Send intents without counting them as actionable; both sources off is a skip only when no eligible audit reconciliation remains. Never create an item or advance a route for an off source. Reconcile already committed evidence-backed audit before discovery; look up incomplete local claims even if their issue has closed or lost its label, subject to the same eligibility. Remove queue and claim progress only after request audit, claim audit and F7 handoff succeed; `needs` or `escalated` is successful.

Continue independent claims after failures, retaining each failed claim and typed per-source error alongside successful records. Any error makes the sweep result and `sweep-ran` event `error` and the CLI exit 1; replay does not repeat successful claims.

F6 lands discovery and durable claims with an injectable receipt port and autonomous claims fail-closed and disabled. F7 owns the real receipt port, sweep integration and explicit wired restart/changed-rules receipt gate; only passing that gate atomically enables recurring sweep. F8 independently proves the end-to-end real engine path and pilot. A fake port cannot prove F7 recovery.

### Automations (applies to: 6)

`automationSpecs(settings)` supplies the two entries. `ensureAutomations` distinguishes supported, unsupported and error responses; an unsupported worker operation does not prove installation. S0 verifies read-only host reachability and records supported interface evidence, including correlation of the observed endpoint to the intended worker listener, not merely socket ownership or intended configuration. Print only S0-verified complete owner CLI installation commands or exact UI steps, with absolute executable, project, repository, cadence and runner; otherwise report unverified.
The M2 live exit uses an owner-triggered sweep (`orca-conductor intake sweep` or the panel) that claims and routes a real labelled issue, plus one observed recurring firing of the installed automation if S0 shows the automation works on the pilot Mac. Proof that the installed precheck and sweep process a real issue unattended over repeated firings is a verification item after M2, recorded when it happens; it is not an M2 gate. S0 reachability alone is not processing proof. Do not claim owner proof.

### Worker API (applies to: 7)

Added in `src/worker/api.ts` beside `items`, `item` and `events` (lines 521 to 549), typed in `src/shared/views.ts`. Every handler takes F5.6's project selector (`{ projectId?, workspacePath? }`, defaulting to the focused project); `intakeStatus`, `intakePending` and `intakeIssues` also accept `allProjects` as F5.6 allows on reads.

`IntakeStatus` is a typed per-project result: `{ manual: { enabled: boolean }, github: { enabled: boolean, readiness: "unknown" | "ready" | "failed", error: { code: string, message: string } | null }, paused: boolean, pausedReason: string | null, sweepMinutes: number, lastSweepAt: string | null, nextSweepAt: string | null, sweepResult: "ran" | "skipped" | "error" | null, sweepReason: string | null }`. Enablement is independent of readiness: disabled GitHub is not a readiness failure or proof of readiness; unknown and failed remain distinct. `nextSweepAt` is advisory. Aggregate reads return project-qualified statuses, never merge source states.

Use the command JSON shapes above when typing handler results. Add and Resume share `IntakeAddResult`: `{ ok: true, request }` or `{ ok: false, code, message, requestId }` when a request was durably stored but is not yet complete. Invalid input or a failure before a request exists rejects the call. A lost response is unknown until the independent durable attempt lookup answers; pending rows are not an outcome lookup. Resume resolves the original durable request ID in the original project and accepts no replacement fields.

| Handler | Input | Returns |
| --- | --- | --- |
| `api.intakeStatus` | `{ projectId?, workspacePath?, allProjects? }` | typed `IntakeStatus` above, project-qualified for aggregate reads |
| `api.intakeAdd` | `{ attemptId, title, details?, kind, goesTo?, openIssue?, projectId?, workspacePath? }` | `IntakeAddResult`; throws on invalid input or conflicting attempt binding |
| `api.intakeResume` | `{ requestId, projectId?, workspacePath? }` | `IntakeAddResult`; retries only the persisted request and original fields |
| `api.intakeAbandon` | `{ requestId, projectId?, workspacePath? }` | terminal `abandoned` outcome; the CLI requires explicit `--project` |
| `api.intakeAddOutcome` | `{ attemptId, projectId?, workspacePath? }` | `not-seen`; `incomplete` or `abandoned` with `requestId`, `code` and `message`; or `committed` with `request` |
| `api.intakeIssues` | `{ filter?, search?, limit?, projectId?, workspacePath? }` | issues, counts, repository |
| `api.intakeSend` | `{ sendId, numbers: number[], projectId?, workspacePath? }` | per-issue results; rejects a conflicting ID binding |
| `api.intakeSendOutcome` | `{ sendId, projectId?, workspacePath? }` | typed durable chunk and per-number outcomes, independent of pending |
| `api.intakePending` | `{ projectId?, workspacePath?, allProjects? }` | `IntakePendingView` with actionable count and blocked work |
| `api.intakeSweep` | `{ projectId?, workspacePath? }` | the sweep result (a skip is a result, not a throw) |
| `api.intakeAutomations` | `{ projectId?, workspacePath?, create? }` | the automation list with statuses |
| `api.factoryPending` | `{ projectId?, workspacePath? }` | the counts-only form used by the CLI |

The frames call these through `window.orca` (`src/ui/orca.ts`); the UI tasks (M3/M4) add the fake `window.orca` entries in `dev/fake-orca.js` and harness states. `main.ts` passes `intake` into `createApi` and wires `intakeStore.onChange` and the sweep result to the same change notification `workItems.onChange` uses.

### Inbox row types

Row types in `src/shared/views.ts`: `ManualPendingRow = { source: "manual"; requestId, title, kind: "feature" | "bug" | "chore", goesTo: { workstream, block } | null, issue: { number, url } | null, createdAt }`; `GithubPendingRow = { source: "github"; number, title, labels: string[], labeledAt: string | null, url }`; `BlockedIntakeRow = { source: "manual" | "github"; key, title, reason: "source-off" | "paused" | "uncertain-send" | "unverified-claim" | "uncertain-create", since, resumeRequestId? }`. Only a persisted incomplete manual open-issue request that can be resumed exposes `resumeRequestId`; report it in `blocked` even when the Add response was lost. All-projects pending reads tag every row with `projectId` and `projectName`; callers use that row's project on Resume. `IntakeSweepResult` types the sweep result above. M3 merges manual and GitHub rows by `createdAt` or `labeledAt` and draws blocked work separately as "Needs a look"; blocked rows alone do not add to `count`.

### CLI client (applies to: 8)

`src/worker/client.ts` gains `intake add|resume|issues|send|pending|sweep|automations` and `factory pending`. `intake resume <request-id> [--project <id|path>]` resumes the persisted original open-issue request without accepting replacement fields. An interrupted or uncertain add reports the request id and resume command. Project selection, `--details -`, JSON output and exit codes follow the existing client conventions; help documents the resume contract.

## Constraints

1. Follow AGENTS.md: two-space indentation, double quotes, semicolons, named exports, Zod for persisted files and settings, UI copy in `src/ui/strings.ts` (none changes here), tests beside the matching suite, no new dependencies, `dist/` never hand-edited.
2. Item and event writes go through `WorkItems` and `EventLog` behind `work.lock`; run records are untouched (`Store.mutate` is not used because no run changes).
3. Read-only commands (`intake issues`, `intake pending`, `factory pending`, `intake automations` without `--create`) write nothing: no queue file, no item and no `sweep.json` change; the one exception is the deduplicated `sweep-ran` error event of Decision 6 when a precheck cannot tell.
4. Existing exit codes 0 to 3 and `--json` wrapper keep their meaning; commands other than the new ones keep their current output.
5. No test or gate calls real GitHub or real Orca. A live check on the owner's Mac (a real `gh` login, a throwaway issue, a real automation) is the owner's, not the team's.
6. Authoritative `intake` settings come from the project root checkout, not a stage worktree (umbrella decision 5); `paused` comes from F5.6's worker state file.
7. Preserve distinct transport, `gh`, worker and host failures (AGENTS.md); a rejected command is never turned into success.

## Risks

K1 — `gh` is missing from the worker's PATH or not logged in, so intake silently does nothing — level 3 — guard: typed `gh-missing` and `gh-unauthenticated` errors surfaced in `intakeStatus.github.error`, `factory pending` exits 1 when GitHub fails and nothing else waits — task 2
K2 — a crash or a race creates two items for one request or issue — level 4 — guard: source-key lookup before create, items written before queue files are removed, single-flight per project, a test that interrupts a sweep between steps and reruns — task 5
K3 — a remote issue is created before local completion — level 3 — guard: persist request identity and original fields first, reconcile the repository marker and resume by id after restart; test one remote issue and preserved routing hint — task 4
K4 — tests or a gate write to a real GitHub repository or real Orca automations — level 4 — guard: the runner and Orca are injected; the default runner is not used in tests; the live check is the owner's — task 4
K5 — automation installation or firing is unproven — level 3 — guard: distinguish worker failure from S0-verified owner CLI/UI installation and owner-observed firing; otherwise report unverified — task 6
K6 — an agent in a shell can queue requests and open issues, flooding the factory — level 2 — guard: per-call limits (title, details, `send` batch), no automatic repetition, attribution recorded as the user; a stricter rule waits for F7.5's approval records — task 8
K7 — the new exit code 4 is read by existing scripts as failure — level 2 — guard: only the new commands use it; help and README state the contract; `--json` carries `work` and `skipped` explicitly — task 8
K8 — large labelled-issue scans are slow or rate limited — level 2 — guard: paginate to exhaustion and surface errors; cap display rows only — task 2
K9 — a precheck error is logged by Orca like a skip, so a broken `gh` login makes the sweep look idle — level 3 — guard: the worker writes a `sweep-ran` error event on every distinct precheck failure and, when S0 finds the two indistinguishable, the printed precheck exits 0 on error so the sweep runs and reports it — task 4

## Open Questions

Q1 — Does Orca's own GitHub integration (the "Orca GitHub app is connected" in the design) expose issue list, label and create to the worker, so `gh` is unnecessary? — blocks: none — pick: use `gh` now behind the `GhRunner` interface and swap to Orca's integration if S0 or the Orca CLI shows it; check `orca github --help` in S0
Q3 — Does Orca distinguish precheck errors from skips? — blocks: none — pick: S0 records the outcome; if needed translate exit 1 only in the installed wrapper, while the public CLI retains 0 = work, 4 = nothing and 1 = error with an error event
Q4 — Can the worker create automations, and can a bot run the sweep directly? — blocks: none — pick: task 6 accepts only an S0-verified worker or owner CLI/UI installation path and tested runner; otherwise report unverified.
Q5 — Is "factory label Dec 8" (when the label was set) required in the issues list? It needs the issue timeline, one extra `gh api` call per displayed issue. — blocks: none — pick: return `labeledAt: null` in v1 and show "labeled" without a date; add the timeline lookup only if the design review insists
Q6 — Should a manual request become an item immediately? — blocks: none — pick: retain the queue and count it alongside incomplete local claims and fresh labelled issues
Q7 — Are several projects swept by one automation run, or one automation per project? The worker serves all projects; `factory.json` is per project root. — blocks: none — pick: one project per call (`--project` or the cwd's), one automation per project, and a later "all projects" loop if the owner runs several factories

## Tasks

### 1. Intake contracts, limits and exit-code plumbing
- Role: `builder-core`
- After: none
- Files: `src/shared/intake.ts`, `src/shared/ipc.ts`, `src/shared/views.ts`, `tests/fixtures/intake-view.ts`, `tests/intake.test.ts`
- Done when: `src/shared/intake.ts` exports queue-record and sweep-state schemas, limits, `kindFromLabels`, `sourceKeyOf`, exit-code constants 0, 1 and 4 and command result types; `ShimResponse` gains optional `exitCode`. Run `codegraph impact ShimResponse` first and report callers outside the task. Tests cover schema acceptance and rejection, label-to-kind and manual and GitHub source keys.
- Detail: First commit (M3 §7) publishes the Design intake API types and fixed-clock typed fixtures, including an aggregate pending response, an uncertain create with its original request ID and a partial sweep. No live handlers in the first commit; task 7 wires them.
  The fixture includes independent Manual/GitHub enablement, unknown, ready and failed GitHub readiness and sweep fields; Task 7 exercises the same typed contract through the live handler.

### 2. GitHub client over `gh`
- Role: `builder-core`
- After: none
- Files: `src/worker/github.ts`, `tests/github.test.ts`
- Detail: argument arrays only, never a shell string; the runner is injected. Locate `gh` from `ORCA_CONDUCTOR_GH`, `PATH`, then `/opt/homebrew/bin` and `/usr/local/bin`.
- Done when: fake-runner tests cover a first-page eligible issue and another on page two for each pending command, complete pagination, complete all-open counts and title search including an unlabelled match beyond the display limit, direct Send lookup, body retrieval, marker reconciliation and typed errors.

### 3. Pending-request store
- Role: `builder-core`
- After: 1
- Files: `src/shared/paths.ts`, `src/worker/intake-store.ts`, `tests/intake-store.test.ts`
- Done when: the store persists stable open-issue identities, exclusive in-flight create ownership, original fields, Send intents, source-key claim progress and request-added outbox key, original time, payload and acknowledgement atomically with the queue under `work.lock`; damaged files are reported, not deleted. Tests cover restart, concurrent access and unsafe paths.
- Detail: Persist project-scoped attempt bindings and typed outcomes independently of queue lifecycle before external effects. Test concurrent identical IDs, conflicting payload rejection, authoritative not-seen, incomplete and committed lookup across restart and sweep cleanup, and isolation between projects.

### 4. Intake service: add, issues, send, pending, status
- Role: `builder-core`
- After: 1, 2, 3
- Files: `src/worker/intake.ts`, `tests/intake-service.test.ts`
- Detail: requires the F5.6 item fields (`projectId`, `workspaceId`, `labels`, `goesTo`), the factory settings reader, the paused state module (`isPaused`) and `FactoryWriter`, using F5.6's names only; if F5.6 has not merged, stub the reader behind the dependency interface and say so in the report. Never use the real `gh` runner in a test.
- Done when: tests overlap two resumes before the first create is visible and prove one remote create; restart and ambiguous outcomes reconcile without another create and preserve the original target. Test both indistinguishable histories: crash before Send followed by another actor's label, and accepted Send with lost response; current label alone preserves uncertainty and emits no user audit, including after closure. Durable confirmed success or authoritative matching event emits exactly one original user audit in retry-first and sweep-first orders; pre-existing label emits none.
  Test request-added recovery after queue commit before append and after append before acknowledgement; each yields one event with original time before claim cleanup. Test a sweep between remote issue creation and local acknowledgement, then restart and resume: exactly one item retains original manual kind and target. Both pending commands exhaust pagination and apply the shared pause and source eligibility table, expose blocked work without work solely for it, and fail closed on corrupt state.
  Exercise lost responses before binding, after binding and after commit; lookup distinguishes each without consulting pending. Same-ID concurrent replay cannot duplicate a request or remote issue, changed payload is rejected, and Resume uses the original project and durable request ID. Test lookup transport failure remains unknown.
  Test durable Send chunk binding and service-level outcome lookup after a lost response and restart, including conflicting payload, independently confirmed, uncertain and unattempted numbers, and authoritative reconciliation without label-only inference. Task 7 owns the API and transport proof.

### 5. Intake sweep
- Role: `builder-core`
- After: 4
- Files: `src/worker/intake-sweep.ts`, `tests/intake-sweep.test.ts`
- Done when: F6 lands durable discovery and claims with an injectable receipt port and autonomous claims fail-closed and disabled. Preparation tests cover local replay, appendOnce crash and month-boundary recovery, settings failure, concurrent sweeps and double appearance; switch each source off after remote acceptance and after item creation and prove audit-only reconciliation versus blocked advancement. A mixed sweep retains successes and typed errors, exits 1 and records error; replay finishes the failed claim without repeating the successful one. F7 owns real receipt wiring, restart replay after closure and changed rules, successful `needs`/`escalated` handoffs, and atomic enablement only after its explicit integration gate; F8 owns subsequent real engine proof and pilot.

### 6. Automation specification and creation
- Role: `builder-core`
- After: 1
- Files: `src/worker/automations.ts`, `tests/automations.test.ts`
- Detail: distinguish worker support, unsupported and errors; use only the S0-verified owner installation procedure, not guessed payloads. S0 evidence must correlate endpoint to the intended worker listener, not just socket ownership or configuration.
- Done when: fake tests cover each result, exact verified setup with absolute path/project/repo/cadence, and explicit unverified status when S0 has no working fallback. For the M2 exit, an owner-triggered sweep processes a real labelled issue, and one recurring firing is observed if S0 shows the automation works; unattended repeated-firing proof is a post-M2 verification item, not a gate.

### 7. Worker API and wiring
- Role: `builder-core`
- After: 4, 5, 6
- Files: `src/worker/api.ts`, `src/shared/views.ts`, `src/worker/main.ts`, `tests/intake-api.test.ts`, `tests/json.test.ts`, `tests/launch.test.ts`, `tests/plan-detail.test.ts`, `tests/plan-parity.test.ts`, `tests/windows.test.ts`, `tests/worker.test.ts`
- Detail: Create `tests/intake-api.test.ts`; Modify `src/worker/api.ts`, `src/shared/views.ts`, `src/worker/main.ts`, `tests/json.test.ts`, `tests/launch.test.ts`, `tests/plan-detail.test.ts`, `tests/plan-parity.test.ts`, `tests/windows.test.ts`, `tests/worker.test.ts`. Each of the six existing caller test files supplies a minimal fake intake dependency satisfying `ApiDeps`; use a shared existing fixture only if already available within these allowances. Do not modify unrelated callers or `dev/` fixtures that do not construct `createApi`.
- Done when: all Design handlers including `intakeAddOutcome` exist in `createApi`, use the task 1 types, receive `intake` through `ApiDeps`, and notify existing change listeners on state changes; `main.ts` builds the store and service next to `WorkItems` and `EventLog`. Run `codegraph impact createApi` and `codegraph impact ApiDeps` first; migrate the listed callers. Tests exercise lookup across the actual typed API and transport after lost responses, restart and sweep, all three outcomes, project isolation, payload conflicts, scoped Resume and only one issue, plus paused sweep, invalid input and read-only behavior. `npm test -- tests/intake-api.test.ts tests/worker.test.ts` and `npm run typecheck` pass.
  Explicitly exercise `intakeSendOutcome` through the actual typed API and transport after lost response and restart, including conflicting payload, confirmed, uncertain and unattempted numbers and authoritative reconciliation without label-only inference. Cover `intakeStatus` independent source enablement, readiness failures and sweep fields through the live handler.

### 8. CLI commands and exit codes
- Role: `builder-core`
- After: 1, 7
- Files: `src/worker/client.ts`, `src/cli/orca-conductor.ts`, `tests/client.test.ts`, `tests/socket.test.ts`
- Done when: all Design commands including `intake resume <request-id>` work with the project selector and exit-code contract. Socket tests cover recovery after restart, original fields retained, text and JSON, invalid flags, stdin, exit codes 0, 1 and 4, and unchanged 2 and 3.

### 9. End-to-end flow test with fake Orca and fake `gh`
- Role: `builder-tests-docs`
- After: 8
- Files: `tests/intake-flow.test.ts`
- Done when: the fake flow exercises add, issue browsing, Send, pending, pause and failure paths through the real client handler, API and service with temporary storage. F6 preparation uses the injectable receipt port without enabling autonomous claims; the integrated F7 flow proves real receipt replay and recurring processing before either pilot.

### 10. README: intake commands and automation setup
- Role: `builder-tests-docs`
- After: 8
- Files: `README.md`
- Done when: README documents the six `intake` subcommands, `factory pending`, the exit codes 0, 1, 2, 3 and 4, the `gh` requirement, the `.conductor/factory.json` settings that apply, and the two ways to get the automations (created by the worker, or the printed commands the owner runs once), without claiming the Inbox UI exists. `rg -n "intake sweep|factory pending" README.md` finds each, and `npm run typecheck` still passes.

### 11. Review
- Role: `reviewer`
- After: 9, 10
- Files: none
- Done when: the reviewer reports, per Requirement 1 to 12, whether the diff satisfies it, with file and line evidence; specifically checks that no read-only command writes, that every GitHub write is label add, label create or issue create, that no `gh` call goes through a shell, and that no test uses a real runner. Findings are sent back to the owning task; no files are edited.

## Acceptance

1. `orca-conductor intake add "Export the run report as Markdown" --kind feature --goes-to conductor` prints a request id and exits 0; `intake pending` lists it with "Manual · feature" and `factory pending` exits 0.
2. With `--open-issue`, a persisted request identity survives restart after remote creation; resuming it reconciles one issue and one queued request with the original routing hint, and the sweep creates one item.
3. Browser counts and title search cover every open issue, including unlabelled matches beyond the display limit; display limiting follows complete pagination.
4. Send emits a user audit only on durable confirmed success or an authoritative matching event; current label alone after interruption remains visibly uncertain, even after closure, without retry spin. A label already present before Send reports `already` and emits none. Request-added outbox recovery emits exactly once after either append crash boundary.
   A sweep discovering a marked manual issue before local acknowledgement reconciles the original request, kind and target; unverifiable binding stays pending.
5. F6 preparation lands durable source-keyed claims and an injectable receipt port with autonomous claims disabled. F7 proves its wired receipt gate and atomically enables recurring sweep; F8 then proves the real engine path and pilot. Mixed sweeps exit 1 with successful records retained and replay only failed work.
6. Valid pause returns exit 4 and blocks all admission; corrupt or unreadable state fails closed with exit 1 and an error event. Source-off blocks discovery and incomplete claim/route advancement, but allows evidence-backed audit-only reconciliation; blocked work remains visible without falsely signalling work. Both public pending counts exhaust pagination.
7. When `gh` is missing or not logged in, `intake issues`, `send` and `add --open-issue` exit 1 with a message naming the cause; `factory pending` with nothing queued exits 1, not 4, and a `sweep-ran` event with `result: "error"` and the reason is appended once.
8. The M2 live exit needs an owner-triggered sweep that processes a real eligible labelled issue, plus one observed recurring firing if S0 shows the installed automation works. Unattended processing over repeated firings is recorded after M2 and does not block the M2 exit; no owner proof is claimed.
9. Every `api.intake*` handler and `api.factoryPending` exists with typed inputs and results, and a state change fires the `changed` event.
11. Project-scoped client attempt identity is bound before effects; the independent typed outcome lookup survives restart and sweep, distinguishes not-seen, incomplete and committed, and same-ID replay cannot duplicate or change the request.
10. Existing commands, exit codes 0 to 3 and the `--json` wrapper behave as before.

## Gates

1. `npm test -- tests/intake.test.ts tests/github.test.ts tests/intake-store.test.ts tests/intake-service.test.ts` passes, including complete public pagination, Send attribution ambiguity and request-added outbox crash recovery. (proves: G1, G2, G4)
2. Focused F6 preparation tests cover the eligibility table, source-off recovery, mixed-error replay and injected receipt port; F7's explicit wired gate proves real receipt replay across restart, closed issues and changed rules before atomic autonomous enablement. F8 proves the subsequent real engine path and pilot. (proves: G3)
3. `npm test -- tests/client.test.ts tests/socket.test.ts` passes exit-code cases 0, 1, 4 including valid pause versus corrupt state and unchanged 2 and 3. (proves: G4)
4. `npm test -- tests/automations.test.ts` passes for the supported, unsupported and error probes (proves: G5)
5. `npm test -- tests/intake-api.test.ts tests/worker.test.ts` passes. The live F6 attempt binding, durable outcome lookup and scoped Resume hardening above, including real API/transport tests, are an M3 prerequisite even if delivered in M2.5; typed fixtures alone do not satisfy it. (proves: G6)
6. `npm run typecheck`, `npm test` and `npm run build` pass, run once by the lead after the review task (proves: G1, G2, G3, G4, G5, G6)
7. `rg -n "execFile|spawn|exec\(" src/worker/github.ts src/worker/intake.ts src/worker/intake-sweep.ts` shows `execFile` with an argument array only (no `shell: true`, no template-string command), and `rg -n "gh " tests/intake-*.test.ts tests/github.test.ts` shows no default runner in a test (proves: G2, G5)
8. The owner records an owner-triggered sweep claiming and routing a real eligible labelled issue, and one recurring firing of the installed automation if S0 shows it works; unattended repeated-firing proof is a post-M2 verification item. (proves: G1, G2, G3, G4, G5)

## Not in scope

1. Any UI: the Inbox tab, sidebar Inbox, Settings Intake and Automations sections, harness states and Playwright tests are M3/M4 (F11, F12, F13). F6 has no UI task; the screen rows above are served as API contracts only.
2. Routing rules and the "Conductor decides" fallback (F7); the `conductor` routed event.
3. The duplicate check, "Routed by Jev" chips and any Jev mode (F22).
4. Stall watch, quiet hours, Daily digest (F17, F18); the Stage hand-off automation (F8).
5. Closing, editing, commenting on or unlabelling GitHub issues (M5 and M6 add later: the client exposes issue comments, and F22 may close an issue with a comment as an owner action only); removing the label when an item ships; reading pull requests.
6. Telegram and other intake sources; Dart items; remote hosts.
7. Approvals for intake actions (F7.5); intake from `agent-team`.
