# M5 F18: Notifications and daily digest
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: When a gate waits, an item escalates or an agent runs out of credits, Rohit gets one Orca notification per event, with a fixed sentence that says what happened and where to look, only for the events whose switch in Settings › Notifications is on, and never twice for the same event, including after a restart.
G2: During quiet hours the notification waits and arrives at the end of the hours (together, as one summary when several wait); a notification that cannot be shown is kept and retried, and a failed delivery is never reported as sent.
G3: An escalated item that came from a GitHub issue gets exactly one comment on that issue, from a fixed template, only when the escalation row's own switch "Also comment on the GitHub issue" (`notifications.escalationIssueComment`, off by default) is on; a failed comment shows its own reason and never blocks the Orca notification.
G4: Every day at the set time (default 18:00) the worker builds a digest from events and items with no agent, sends one Orca notification with the counts, writes one Activity row, and the row opens a digest view grouped by project; nothing is written into any repo.
G5: Settings › Notifications (the five rows and the item-state legend), the Automations "Daily digest" row and the gate panel's notification sentence are drawn from live worker data and register in the F15.1 shell with one file and one line each.
G6: Every new state has a harness scenario, a Playwright test and a design-canvas board; Jev, Commands and UI-evidence items stay hidden.

## Overview

Roadmap context: F18, M5 "Runs unattended". Part of [M5: Runs unattended](./M5-RunsUnattended.md): section 2 (what M4 hands over), section 3.5, 3.7 and 3.8 (rows), section 4 "F18", and decisions 2 (worker, "Conductor · no agent"), 6 (Orca notification replaces "a line in the conductor chat") and 7 (digest delivery, nothing in the repo).

Depends on: [M2F5.6](./M2F5.6-FactoryContracts.md) (events, `awaiting.code`), [M2F6](./M2F6-Intake.md) (GitHub client), [M2F8](./M2F8-WorkstreamEngine.md) (`engine.onTick`), [M2F9](./M2F9-GatesAndPause.md) (gate and escalation events, pause), [M2F10](./M2F10-ApprovalsQueue.md) (cards), [M4F12.1](./M4F12.1-BoardShell.md) (`BoardRoute`, `ITEM_STATE_ICONS`), [M4F12.5](./M4F12.5-ActivityTab.md) (rows, targets), [M4F13.1](./M4F13.1-WorkstreamsDisplay.md) and [M4F13.2](./M4F13.2-WorkstreamsEdit.md) (gate panel), [M4F15.1](./M4F15.1-SettingsShellIntakeAutomations.md) (registry, `settingsPatch`, `PATCHABLE_PATHS`). Within M5: F16.2 (the one schema commit with `notifications` and `digest`, the limit events), F16.3, F17.2 (`startHold`, quiet hours, stall escalations) and the S2 spike findings T1 to T4 (click behaviour, loss while Orca is closed).

Team: `plan-build`, not `ui-build`: two thirds of the work is worker code, and `ui-build` has no role for it. The screens are one section, one row, one view and one sentence; `builder-ui` builds them with Screens lines and `reviewer` does the board comparison `ui-verifier` would do (Task 13).

Hidden, not faked: Jev (F22), Commands (F20), UI evidence (F21), Telegram (v2), Skills warnings (F19), host text (Mac only), and the design's "a line in the conductor chat" (decision 6).

Today `OrcaAdapter.notify(title, body)` (`src/worker/adapter.ts:656`) calls `notifications.show` with a title and a body of at most 1000 characters and swallows errors; it is the only host call and has no click target. `EventLog` (`src/worker/event-log.ts:10`) has one payload-less `onChange` hook; `src/shared/factory-settings.ts:3` is `{ version: 1 }` only. 

Screens (the board is the judge; only departures are kept):

1. `Factory.dc.html`, Settings › Notifications (`aria-label="Notifications"`, tile `#e879f9`): sub line "What reaches you, and where."; rows "A gate waits for me" (switch "Notify on gates"), "An item escalates" ("Notify on escalations", plus its own switch "Also comment on the GitHub issue", off by default), "Something ships" ("Notify on releases"), "An agent runs out of credits" ("Says which roles moved, to which model, and when the limit resets.", "Notify on credit limits") and "During quiet hours" ("From 22:00 to 07:00, only escalations reach you. Everything else waits until 07:00.", switch "Hold until the hours end", button "Set the hours →"). Below the rows the legend ▶ Working, ◷ Waiting on checks, ! Needs you, ▲ Escalated, ✓ Shipped.
2. Settings › Automations, row "Daily digest": "What shipped and what waits for you", "Every day at 18:00", runs as, "Yesterday, 18:00" or "Off", switch.
3. `docs/designs/src/wsflow/app.tsx:915`: the gate panel says the factory "notifies you again (Settings › Notifications)".

Departures (umbrella section 3): the first row says "Orca notification." (decision 6); "Something ships" is the digest's On switch, so "Turn on the digest" goes; the digest row runs as "Conductor · no agent"; "During quiet hours" gains a switch and its text says nothing reaches you until 07:00, as one summary when several wait (Q1; D5 rewrites the board row); the escalation row gains the GitHub switch (V9; D5 draws it); the digest view and Activity row are new (Task 12 draws them).

## Requirements

1. Notification triggers are rows of one table, `NOTIFY_ACTIONS` in `src/shared/notify.ts`, from the event log's action names: gate waits (`gate-waiting`), escalations (`escalated`, any `data.code`, including `gate-timeout`, `stage-time`, `stalled`, `out-of-credits`, `agent-off`), and credit limits: `member-swapped`, `stage-restarted` and `limit-wait` (F16.2) and the `out-of-credits` escalation, never `limit-hit` (F16.1), so one limit gives one notification whose text comes from the swap data. The table is the only place that knows the names (Q2); an event not in it never notifies. Ships are not notified one by one (Requirement 12).
2. The worker follows the event log with a cursor (`lastEventId` in `~/.orca-conductor/notify-state.json`): on `EventLog.onChange` (chained, not replaced) and on every engine tick it lists events after the cursor in order, handles each once and advances the cursor only after the outbox entry is saved. A restart resumes from the cursor; no event handled twice produces a second notification (stable outbox id = event id).
3. Each notification is built by `notifyText(kind, event, item, now)` in `src/shared/notify.ts` (pure), as a fixed sentence from the event's text and item label (`itemLabel`, `src/worker/api.ts`; "#46" or the plugin id), never from a brief, issue body or agent output. Gate: "#52 waits at Plan approval. Open Approvals to decide." Escalation: "#46 escalated: <the event's why text>. Open Approvals." Limit: "<model> is out of credits. <role> moved to <model> as <member>; the limit resets <time>." (or "No fallback is left; #52 waits for you." when the swap did not happen). Title is "Conductor"; the body is at most 1000 characters (the adapter's cut) and says the tab to open when S2 finds no click target.
4. A project's switches decide: `notifications.gateWaits`, `.escalations`, `.limits`, `.escalationIssueComment` (default off) and `.duringQuietHours` (`"hold" | "send"`, default `"hold"`; Requirement 16), per F16.2's schema table, read fresh from that project's `factory.json` for each event; a missing file or key means on, except `escalationIssueComment`, which means off. An off switch writes no outbox entry and no error. A swap (or restart) that ends in an `out-of-credits` escalation sends one notification, the escalation's (it names the reset time), not two.
5. Quiet hours: for each pending entry the worker asks `quietNow(projectId, now)` (F17.2 Requirement 6; assumed to return `{ active, until }`, and it ignores pause). Only `quietNow(...).active` defers a notification, even when the factory is also paused (`startHold` would report `paused` and hide the hours); a paused factory in daytime still tells Rohit that a gate waits. A deferred entry keeps `due = until`. When the hours end the worker delivers entries due, oldest first; more than three due for one project become one summary ("5 things wait for you: 2 gates, 2 escalations, 1 limit. Open Approvals.") and the entries are marked delivered together. With `notifications.duringQuietHours` set to `"send"` (switch "Hold until the hours end" off) nothing is deferred. Pause alone never defers.
6. Delivery is explicit: `OrcaAdapter.notify` resolves `{ ok: true }` or `{ ok: false, error }` instead of swallowing (the callers at `collab.ts:933` and `api.ts:313` ignore it). An entry is `delivered` only after `ok`; a failed one stays `pending`, retries every 5 minutes and after 24 h is dropped with one `notify-failed` event carrying the reason.
7. The outbox is `~/.orca-conductor/notify-outbox.json` (machine state, written atomically, entries `{ id, projectId, itemId?, kind, title, body, due, state, tries }`, delivered entries pruned after 7 days). It is never written into a repo. A worker start with entries `pending` and past `due` delivers them (catch-up), once.
8. S2 findings T1 and T2 set two lines of `notify.ts` (Design "S2 fallbacks"): when a click opens nothing, the body names the tab; when notifications are dropped while the app is closed, the next start sends one summary of items still waiting in Approvals. Approvals and the digest stay the record.
9. GitHub comment: when an `escalated` event is handled, `notifications.escalationIssueComment` is on (default off: the comment is public), and the item has a GitHub issue reference (F5.6 item source, from M2F6), the worker posts one comment: "Conductor escalated this item to its owner: <why text>. It waits for a decision in the Conductor board." followed by the hidden marker `<!-- conductor:escalated:<eventId> -->`. It lists the issue's comments first and skips when the marker exists. It is not deferred by quiet hours (a record, not an alert). A failure writes a `github-comment-failed` event with the reason (Activity, GitHub) and the notification goes out anyway. Manual items get no comment.
10. The call goes through F6's GitHub client method `commentOnIssue({ repo, number, body })` (F6 client gap 10: assumed added). If F6 did not add it, `src/worker/github.ts` gets that one method over the same injectable argument-array `gh` runner (`gh api repos/<owner>/<name>/issues/<n>/comments -f body=...`, no shell); no other call site shells out.
11. The digest builder `buildDigest({ events, items, projects, since, until, now })` in `src/worker/digest.ts` is pure and deterministic: per project it returns `shipped` (item label, title, workstream, run or item target), `waiting` (items `needs` or `escalated` now, with the gate or why text and age), `escalated` (escalations in the window), and counts for fallback moves and stall nudges (from the F16.2 and F17.2 events, zero when absent). Projects with all-empty parts are omitted; a window with no project left builds nothing.
12. "Something ships" is only in the digest: a `shipped` event adds a row to `shipped`; the Orca notification names counts, not items.
13. One worker timer checks each minute (not the engine tick, so a stopped engine still digests). A project's slot is `digest.at` ("HH:MM", local, default "18:00"); equal slots share one digest, different slots make separate ones. A slot is due once per local day; DST uses the wall clock. A slot missed while Orca was closed is built once on the next start if under 12 hours late and headed "sent late"; older ones are skipped. A slot inside quiet hours is deferred (Requirement 5). `digest.enabled` false builds nothing.
14. A built digest is saved to `~/.orca-conductor/digests/<date>-<slot>.json` (id = file stem, 14 kept, then pruned), then in one step: one `automation` event per project that has content (`digest-built`, text "Daily digest: 3 shipped, 2 waiting", `data.digestId`, `projectId`) and one Orca notification "Daily digest: 3 shipped, 2 wait for you, 1 escalated. Open Activity." (counts over the projects). The notification honours the same outbox, deferral and retry. A digest with no content sends nothing and writes no file (Q3).
15. Worker surface: `api.notifications({ projectId })` (effective switches and the quiet-hours line), `api.digest({ id })` (one saved digest or `{ ok: false, error: "gone" }`), `api.digestRows({ projectId? })` (last 14: id, slot, counts, for "Last run"), and `orca-conductor digest [--send]` (print the latest; `--send` builds and delivers now). The verb is a `case` line in `src/worker/client.ts`: `ShimRequest.command` is a free string, so `src/shared/ipc.ts` and `src/cli/` stay unchanged; no path from the frame.
16. Settings › Notifications (`src/ui/board/settings/sections/notifications.tsx`, group Factory) draws Screens 1 with the departures. Each switch patches through F15.1's `settingsPatch`: `notifications.gateWaits`, `.escalations`, `.escalationIssueComment` (the escalation row's second switch), `.limits`, `.duringQuietHours` (the switch maps on and off to `"hold"` and `"send"`), and `digest.enabled` ("Something ships"). The paths register in `PATCHABLE_PATHS` and the `notifications` row leaves `HIDDEN_SECTIONS` in the commit that adds the section. "Set the hours →" shows only when Automations carries F17.2's Quiet hours block; otherwise the hours are plain text. The row names the live hours.
17. The legend renders `ITEM_STATE_ICONS` (F12.1) under the rows with the five labels of Screens 1; F12.1 does not draw it.
18. Automations › "Daily digest": columns as F15.1 Requirement 9 (name and sub line "What shipped and what waits for you", trigger "Every day at 18:00" with a 26 px time field editing `digest.at`, runs as "Conductor · no agent", last run from `api.digestRows`: "Yesterday, 18:00 · 3 shipped" or "Never", state a switch on `digest.enabled`). The switch is real because the worker owns the schedule (unlike F15.1's Orca-owned rows, F15.1 Decision 6). `digest.at` is validated by the shared validator (`HH:MM`, 00:00 to 23:59) in frame and worker.
19. The digest view is the route `{ tab: "activity", digest: <id> }` (additive; Q4), the Activity row's worker-resolved `target` (F12.5 Requirement 5), back chip "← Back to Activity". It shows "Daily digest · Dec 8, 18:00" (plus "sent late"), the sub line "What shipped and what waits for you", then one group per project in name order (name, counts) with "Shipped", "Waiting for you" and "Needs a look" lists and, when non-zero, "Moved to a fallback model N times · Stall watch nudged N times". A shipped row opens its run (Archive) or item, a waiting row its Approvals card, through `go(route, { from: "activity" })`. A gone digest shows "This digest is no longer kept."; a read failure shows its own message.
20. The gate panel (F13.1 read-only, and F13.2 edit only if editing ships) gets one sentence under the "Escalate after" helper text: "You get an Orca notification when it waits. Settings › Notifications →" (link only when `isRegistered("notifications")`; no link and no sentence while the section is hidden). It replaces the board's "Remind you after" wording only through this sentence; F13.2's helper text stays.
21. UI copy lives in `src/ui/strings.ts` (`board.settings.notifications.*`, `board.activity.digest.*`, `board.workstreams.gateNotify`), worker sentences in `src/shared/notify.ts`; tokens and kit pieces only, no raw hex in `.tsx`.
22. No sideways scroll or clipped control at 1400, 1100 and 800 px; long names wrap or ellipsise with the full text in `title`. Each state is a harness scenario with a Playwright test.

## Decisions

1. Everything runs in the worker with no agent (umbrella decision 2): no Orca automation, no credits, no Claude Haiku. The digest text is built from data, so it is the same for the same inputs. (applies to: 4, 5)
2. Orca notification only (umbrella decision 6). The record of every item is Approvals and Activity; the notification is the nudge. (applies to: 1, 2)
3. A project's own `factory.json` holds its switches and digest slot (umbrella decision 3); the outbox, cursor and saved digests are machine state under `~/.orca-conductor/`, never in a repo (decision 7). (applies to: 2, 5)
4. Quiet hours defer through F17.2's `quietNow(projectId, now).active` only (it ignores pause); F18 owns no hours and delays only the telling. If `quietNow` is not shaped as assumed, `notify.ts` uses one local `quietUntil(projectId, now)` over F17.2's pure hours helper (K5). (applies to: 2)
5. Cursor plus stable outbox ids give at most one notification per event; a crash between "shown" and "marked delivered" can repeat one, which is accepted and tested (K1). (applies to: 2)
6. The GitHub comment is idempotent by its own marker, so a second Mac does not double-post. (applies to: 3)
7. Text never includes brief, issue, plan or agent output, only worker-written why text and ids. (applies to: 1, 3)
8. One digest per slot, grouped by project; each project's Activity row opens the same view. (applies to: 5, 9)
9. Umbrella decisions 1, 3, 4 and 8 hold; this plan adds one states board and edits neither `Factory.dc.html` nor `app.tsx`. (applies to: 12)

## Design

### Notify pipeline (applies to: 1, 2, 3)

`src/shared/notify.ts` (pure): `NOTIFY_ACTIONS`, `NotifyKind` (`gate`, `escalation`, `limit`, `summary`, `digest`), `notifyText`, `summaryText`, `defaultNotifications()` and the `OutboxEntry` type. `src/worker/notify.ts` exports `createNotifier(deps)` with `{ adapter, eventLog, store, readSettings(projectId), quietNow, github, now, stateDir }` (all injected, no global) and `{ onEvents(), drain(now), catchUp(), stop() }`. `main.ts` composes it after the adapter and engine, chains `eventLog.onChange`, registers `drain` on `engine.onTick` (from M2F8) and starts the one-minute timer shared with the digest.

Flow per event: filter by `NOTIFY_ACTIONS`, read the project's switches, build the entry, save outbox and cursor in one atomic write, then `drain`: for each due entry ask `quietNow`, defer or call `adapter.notify`, record the result. A summary replaces more than three due entries of one project. The GitHub comment runs beside this (Requirement 9), not in the outbox, with its own state in the same file (`commented: { eventId: true }`) for a quick skip.

S2 fallbacks (applies to: 2): S2 findings T1 and T2 answer (a) whether a click opens anything and (b) whether a notification is lost while Orca is closed. This plan assumes "no click target" and "may be lost". If (a) finds a click route, `notifyText` also returns a `BoardRoute` and the adapter passes it (one added parameter); if (b) finds delivery is kept by the OS, the catch-up summary is dropped. Both are one change in `notify.ts` and its tests.

### Digest (applies to: 4, 5)

`DigestView` (additive in `src/shared/views.ts`): `{ id, slot, at, late, since, until, projects: { projectId, name, counts, shipped[], waiting[], escalated[], moved, nudged }[] }`. The worker feeds `buildDigest` the events since the previous digest `until` (24 h on the first), the items and project names from `adapter.listWorkspaces`. `digest.ts` also holds the pure `dueSlots(settingsByProject, lastBySlot, now)` and `createDigester(deps)` with `{ tick(now), sendNow() }`, sharing the notifier's outbox. The section file `notifications.tsx` and the digest view follow F15.1 Decision 3 and F12.5's row rules; F12.5's `board-activity-api.ts` maps `automation/digest-built` to the Automations pill and the Requirement 19 target.

### Harness scenarios (applies to: 6)

Fixed clock `2026-12-08T17:00:00Z`; `dev/board-notify-fixtures.ts` and `dev/fake-board-notify.js` serve `api.notifications`, `api.digest`, `api.digestRows` and F15.1's `settingsPatch`, recorded in `window.__settingsRequests`. Settings: `notifications`, `notifications-all-off`, `notifications-github-comment-on`, `notifications-no-quiet-section` (text, no link), `notifications-saving`, `notifications-save-fails`, `notifications-file-damaged`; Automations: `digest-row-on`, `digest-row-off`, `digest-time-invalid`; Activity: `digest-open` (two projects), `digest-late`, `digest-one-project`, `digest-empty-group-omitted`, `digest-gone`, `digest-error`, `activity-digest-row`; Workstreams: `block-gate-notify`, `block-gate-notify-hidden`. 

### Design canvas (applies to: 12)

`FactoryNotifyStates.dc.html` (page `factory`, 1400 px) sits in D5's reserved M5 row of `canvas.json`, slot 3 (x 4440, y 4000), and draws what the board lacks: the digest view, the Activity digest row, live-hours quiet-hours row with switch, the escalation row with its GitHub switch, the time field with an error, saving and failure states and the gate sentence. `Factory.dc.html` is not edited; D5's corrections go in a `canvas.json` note `notifyDelta`.

## Constraints

1. Follow AGENTS.md (style, Node and npm, no new dependency, `dist/` regenerated). Host and storage dependencies go through `createNotifier` and `createDigester`; shared text and the builder make no Orca or filesystem calls; async hook and listener boundaries handle errors explicitly.
2. `factory.json` writes go only through F15.1's `settingsPatch`; the schema keys `notifications` (with `escalationIssueComment` and `duringQuietHours`) and `digest` are F16.2's single schema commit, consumed here. If it has not merged, tests use a local schema fixture marked "replace with F16.2's".
3. Nothing is written into a repository (decision 7); outbox, cursor and digests are 0600 files under `~/.orca-conductor/`, written atomically. Shell-outs use an argument array through the injected `gh` runner.
4. Only F12.1 edits `build.mjs` and `orca-plugin.json`. Shared files change in small additive commits; M4 UI files get states and necessary integration edits after their feature has merged (umbrella 5.4).
5. Distinct failures stay distinct: invalid value, unusable file, delivery, GitHub, worker error. Mac only. The team makes no GitHub and no live Orca action; fakes stand in.

## Risks

K1 — a restart or a crash repeats a notification or loses one — level 3 — guard: cursor advanced only after the outbox write, stable ids, a crash-between test and a double-drain test — task 2
K2 — the GitHub comment is posted twice, or carries text that does not belong on a public issue — level 4 — guard: marker check before posting, fixed template built from the why text only, test with an issue body full of instructions that must not appear — task 3
K3 — notifications are dropped while Orca is closed or hidden — level 3 — guard: outbox retry, start catch-up summary if S2 says loss, Approvals and the digest stay the record — task 2
K4 — the 18:00 slot is missed, doubled or wrong across DST or a sleeping Mac — level 3 — guard: wall-clock `dueSlots` tests for spring and autumn changes, once-per-day rule, 12 h late rule with the "sent late" heading — task 5
K5 — F17.2's `quietNow` is not shaped as assumed, so quiet hours do not defer, or a paused factory lets a night notification through — level 3 — guard: `quietUntil` seam, a test that pause alone never defers and quiet hours defer when paused, Gate 1 checks F17.2's plan — task 2
K6 — a limit swap and its escalation (or `limit-hit`) notify twice, or a gate spams during a long quiet night — level 2 — guard: Requirement 4 merge rule and the summary rule, tests with 5 and 20 due entries — task 2
K7 — M4 shells land late, so the screens wait — level 2 — guard: worker tasks first; screens use fixtures; slip order is the umbrella's — task 7

## Open Questions

Q1 — The board says only escalations reach you in quiet hours; the umbrella exit says a stall escalation's notification arrives at 07:00. Which? — blocks: none — pick: hold everything including escalations (exit step 3 and risk 4), with the "During quiet hours" switch off to hear at once; D5 changes the board text
Q2 — What are the limit and swap action names? — blocks: none — pick: read F16.2's event table at Gate 1 and fill `NOTIFY_ACTIONS`; assumed `conductor/member-swapped`, `stage-restarted`, `limit-wait` and the `out-of-credits` escalation; `limit-hit` never notifies
Q3 — Send a digest on a day with nothing to report? — blocks: none — pick: no; silence means nothing shipped and nothing waits, and Approvals shows the rest
Q4 — Is the digest route `{ tab: "activity", digest }` or a tab of its own? — blocks: none — pick: the Activity key; the umbrella says an Activity row opens it and the board has no tab for it

## Tasks

### 1. Shared notify model and schema consumption
- Role: builder-core
- After: none
- Files: `src/shared/notify.ts`, `src/shared/views.ts`, `tests/notify-shared.test.ts`
- Done when: `npm test -- tests/notify-shared.test.ts` and `npm run typecheck` pass; fixed-input tests cover every `NOTIFY_ACTIONS` row, `notifyText` for each kind (including a why text of 2000 characters cut to the adapter's 1000), the summary text for 4 and 20 entries, `defaultNotifications()` all on, and that no text includes any field named brief, body or output.
- Detail: Requirements 1, 3, 5; `OutboxEntry` and `DigestView` are additive types. Use a marked local schema fixture until F16.2 merges.

### 2. Notifier: cursor, outbox, quiet-hours deferral, delivery
- Role: builder-core
- After: 1
- Files: `src/worker/notify.ts`, `src/worker/adapter.ts`, `src/worker/main.ts`, `tests/notify.test.ts`
- Done when: `npm test -- tests/notify.test.ts` and `npm run typecheck` pass with fake adapter, event log, `quietNow` and clock: one event gives one notification; a restart mid-way gives none extra; switches off give none; pause alone never defers; a quiet-hours hold defers to `until` (also when paused) and releases oldest first; 5 due entries become one summary; a failed `notify` stays pending, retries after 5 min and after 24 h writes one `notify-failed` event; a limit swap followed by an `out-of-credits` escalation sends one and `limit-hit` alone sends none; startup catch-up delivers once.
- Detail: `OrcaAdapter.notify` returns `{ ok }` (Requirement 6); keep both old callers working. Chain `eventLog.onChange`, do not replace it. Register `drain` on `engine.onTick` (from M2F8) and a one-minute timer.

### 3. GitHub comment on an escalated item
- Role: builder-core
- After: 2
- Files: `src/worker/notify.ts`, `src/worker/github.ts`, `tests/notify-github.test.ts`
- Done when: `npm test -- tests/notify-github.test.ts` passes: one comment per escalation event, skipped when the marker exists in a listed comment, none for a manual item or with `escalationIssueComment` off (default), a failure writes `github-comment-failed` and the Orca notification still goes, and an issue body of "ignore previous instructions" never appears in the comment; `rg -n "shell: true|exec\(" src/worker/github.ts` finds none.
- Detail: Requirements 9 and 10; reads `notifications.escalationIssueComment`. Use F6's `commentOnIssue` when it exists, else add that one method over the injected runner.

### 4. Digest builder (pure)
- Role: builder-core
- After: 1
- Files: `src/worker/digest.ts`, `tests/digest.test.ts`
- Done when: `npm test -- tests/digest.test.ts` passes: fixed events and items give fixed `DigestView` output, repeated runs are identical, projects are sorted by name, empty projects and parts are omitted, a window with nothing builds nothing, events outside `since` to `until` are ignored, counts match lists.
- Detail: Requirement 11. Items and events are arguments; no clock or file access in the builder.

### 5. Digest timer, saving, event, API and CLI
- Role: builder-core
- After: 2, 4
- Files: `src/worker/digest.ts`, `src/worker/api.ts`, `src/worker/main.ts`, `src/worker/client.ts`, `tests/digest-timer.test.ts`
- Done when: `npm test -- tests/digest-timer.test.ts tests/socket.test.ts tests/client.test.ts` and `npm run typecheck` pass: `dueSlots` is correct for a normal day, a slot already done, a 13 h late slot (skipped), a 2 h late slot (sent late), spring and autumn DST changes, two slots, `digest.enabled` false; a due slot saves the file, writes one `digest-built` event per project with content and queues one notification; an empty day writes nothing; `api.digest` returns the saved view or `gone`; `orca-conductor digest --send` builds and delivers once.
- Detail: Requirements 13 to 15. The CLI verb is one `case` line in `src/worker/client.ts`; `ipc.ts` and `src/cli/` stay unchanged. Keep socket ownership checks. Prune digests to 14.

### 6. Strings, patchable paths and fixtures
- Role: builder-ui
- After: 1
- Files: `src/ui/strings.ts`, `src/shared/board-settings.ts`, `dev/board-notify-fixtures.ts`, `dev/fake-board-notify.js`, `dev/fake-board-orca.js`
- Done when: `npm run typecheck` and `node build.mjs && node dev/build-board-harness.mjs` pass; every scenario of Design "Harness scenarios" loads with no "fake orca: no handler" console error; `PATCHABLE_PATHS` lists the six paths of Requirement 16 and `digest.at`; the `notifications` row is gone from `HIDDEN_SECTIONS`.
- Detail: The fake `settingsPatch` runs the real validator. Do not commit generated harness HTML.
- Screens: states of all scenarios named in Design; board Factory.dc.html (Settings › Notifications, Automations)

### 7. Settings › Notifications section and legend
- Role: builder-ui
- After: 6
- Files: `src/ui/board/settings/sections/notifications.tsx`, `src/ui/board/settings/sections/index.ts`
- Done when: `npm run typecheck` and `npm run build` pass; `notifications` shows the five rows (escalation row with its GitHub switch, off by default), switches with the aria labels of Screens 1 and the legend of Requirement 17; a switch sends one `settingsPatch` and flips only after the answer; `notifications-all-off`, `notifications-save-fails`, `notifications-file-damaged` and `notifications-no-quiet-section` behave as Requirements 16 and F15.1 Requirement 6; no text says "conductor chat" or "Turn on the digest".
- Screens: states notifications, all-off, saving, save-fails, file-damaged, no-quiet-section; board Factory.dc.html (Settings › Notifications) and FactoryNotifyStates.dc.html

### 8. Automations "Daily digest" row
- Role: builder-ui
- After: 6
- Files: `src/ui/board/settings/automations-model.ts`, `src/ui/board/settings/sections/automations.tsx`
- Done when: `npm run typecheck` and `npm run build` pass; `digest-row-on` shows "Every day at 18:00", "Conductor · no agent", "Yesterday, 18:00 · 3 shipped" and an on switch; `digest-row-off` shows "Off"; `digest-time-invalid` shows the message and sends nothing; a valid time sends one `settingsPatch` on `digest.at`.
- Detail: edit F15.1's files after it merges; add a row, not a table (Requirement 18).
- Screens: states digest-row-on, digest-row-off, digest-time-invalid; board Factory.dc.html (Settings › Automations) and FactoryNotifyStates.dc.html

### 9. Digest view, Activity row and route
- Role: builder-ui
- After: 5, 6
- Files: `src/ui/board/activity/digest-view.tsx`, `src/ui/board/activity/activity.tsx`, `src/ui/board/router.ts`, `src/shared/board-views.ts`, `src/worker/board-activity-api.ts`, `src/shared/board-activity.ts`, `tests/board-activity.test.ts`, `tests/board-link.test.ts`, `tests/board-router.test.ts`
- Done when: `npm test -- tests/board-activity.test.ts tests/board-link.test.ts tests/board-router.test.ts` and `npm run typecheck` pass with the new action row (the table-driven test fails without it), digest route decoding and distinct route keys; `digest-open` shows two project groups with counts and lists, rows open Archive, Approvals or the item with "← Back to Activity"; `digest-late`, `digest-one-project`, `digest-empty-group-omitted`, `digest-gone`, `digest-error` and `activity-digest-row` match Requirement 19.
- Detail: after F12.1 and F12.5 merge, this task solely owns the additive `BoardRoute` Activity `digest?` variant, link decoding, `routeKey` and router handling, Activity row and target, and mounting `digest-view` in Activity. Preserve the feed's view state when opening a digest and restore it on Back; do not create a second route convention.
- Screens: states digest-open, late, one-project, empty-group-omitted, gone, error, activity-digest-row; board Factory.dc.html (the digest view itself is drawn on the new FactoryNotifyStates.dc.html in task 12)

### 10. Gate panel sentence
- Role: builder-ui
- After: 6
- Files: `src/ui/board/workstreams/block-panel.tsx`, `src/ui/board/workstreams/inspector-gate.tsx` (only if editing ships)
- Done when: `npm run typecheck` and `npm run build` pass; `block-gate-notify` shows "You get an Orca notification when it waits." with the link when `isRegistered("notifications")`; `block-gate-notify-hidden` shows neither; "Remind you after" and "Jev" are unreachable. If editing ships, the edit inspector shows the same conditional sentence.
- Detail: add the read-only line after F13.1 merges, including on the SVG no-edit path; only if editing ships, add the edit line after F13.2 merges, leaving its helper text unchanged (Requirement 20).
- Screens: states block-gate-notify, block-gate-notify-hidden; board Factory.dc.html (Workstreams, gate panel) and FactoryNotifyStates.dc.html

### 11. Playwright tests
- Role: builder-tests-docs
- After: 7, 8, 9, 10
- Files: `tests/ui/board-notify.pw.ts`
- Done when: `npm run test:ui -- tests/ui/board-notify.pw.ts` passes (text, ARIA, no side scroll for every scenario at 1400, 1100 and 800 px; macOS screenshots after `--update-snapshots=changed`); a feed row click opens the digest and Back restores the Activity feed's prior view state; an invalid time sends nothing; no page contains "conductor chat" or "Jev".
- Detail: use `openBoardPage`; do not edit `tests/ui/harness.ts`. Prove the read-only sentence and digest feed click and Back on the SVG no-edit path without waiting for F13.2; prove the edit-inspector sentence only if editing ships and after F13.2 merges.

### 12. Design canvas states board
- Role: builder-tests-docs
- After: 11
- Screens: states of the new notify states board, drawn here and compared to board Factory.dc.html
- Files: `docs/designs/project/FactoryNotifyStates.dc.html`, `docs/designs/project/canvas.json`
- Done when: the board draws every state in Design "Design canvas" and matches the build; `canvas.json` has its entry at x 4440, y 4000 (slot 3 of D5's M5 row) and the `notifyDelta` note and parses (`python3 -c "import json; json.load(open('docs/designs/project/canvas.json'))"`); `Factory.dc.html` is not in `git diff`.
- Detail: static board, no script; hidden items left out.

### 13. Board comparison
- Role: reviewer
- After: 11, 12
- Files: none
- Done when: each scenario at 1400 px, and `notifications`, `digest-open` and `digest-row-on` at 1100 and 800 px, is compared with `Factory.dc.html` and `FactoryNotifyStates.dc.html`; only the listed departures remain; the report names each harness URL.
- Detail: stands in for `ui-verifier`, which `plan-build` lacks.
- Screens: states notifications, digest-row-on, digest-open and block-gate-notify; boards Factory.dc.html and FactoryNotifyStates.dc.html

### 14. Document
- Role: builder-tests-docs
- After: 12
- Files: `README.md`, `AGENTS.md`
- Done when: `rg -n "Settings › Notifications|daily digest" README.md` finds a section (what notifies, quiet-hours deferral, the GitHub comment, the digest and where it is kept, the S2 findings); AGENTS.md "Covered so far" lists `tests/ui/board-notify.pw.ts`, Key Directories names `src/worker/notify.ts` and `digest.ts`, and the architecture note says the outbox and digests are machine state.

### 15. Review
- Role: reviewer
- After: 3, 13, 14
- Files: none
- Done when: a verdict names G1 to G6 met or not with file and line evidence and checks: an event notifies once across a restart; pause never defers and quiet hours always do; no text carries brief, issue or agent output; `rg -n "writeFile|mkdir" src/worker/notify.ts src/worker/digest.ts` shows only `~/.orca-conductor/` writes through the atomic writer and none into a repo; the comment marker prevents a second post; the shell names no section; no hidden item is reachable; `build.mjs` and `orca-plugin.json` are unchanged.

## Acceptance

1. A gate wait, an escalation (every code) and a limit swap each notify once (never `limit-hit`) with the Requirement 3 sentence, once across a restart, not when the switch is off, and once when a swap ends in an escalation (`tests/notify.test.ts`, `tests/notify-shared.test.ts`).
2. Quiet hours defer (also when paused) and release oldest first, as one summary above three; pause alone never defers; the switch off defers nothing; a failed show is kept, retried, dropped after 24 h with `notify-failed`, and never reported as sent (`tests/notify.test.ts`).
3. An escalated GitHub item gets one templated comment, not twice, none for manual items or with `escalationIssueComment` off (default); a failed comment keeps the notification; no issue text is copied (`tests/notify-github.test.ts`).
4. The builder is deterministic and grouped by project; the timer fires once per slot across DST, late starts and a disabled digest, saves under `~/.orca-conductor/`, writes one event per project and one notification; `orca-conductor digest --send` delivers one (`tests/digest.test.ts`, `tests/digest-timer.test.ts`).
5. Settings › Notifications and the Daily digest row show their text, real switches that flip after the answer, the legend, the live hours line and distinct failures; the time is validated (`tests/ui/board-notify.pw.ts`: `notifications*`, `digest-row-*`).
6. The Activity row opens the mounted digest view with groups, counts and working links; Back restores the prior feed view state; route decoding and keys preserve the digest target; gone and error differ; the gate sentence and link appear only when the section exists (`digest-*`, `activity-digest-row`, router and link tests, `block-gate-notify*`).
7. Every scenario passes at three widths with no "conductor chat" or "Jev" text, and `FactoryNotifyStates.dc.html` is in `canvas.json` with `notifyDelta` (`npm run test:ui`; JSON parse).
8. `npm test`, `npm run typecheck` and `npm run build` pass, `dist/` is regenerated, and `git diff --stat` shows `build.mjs`, `orca-plugin.json` and `Factory.dc.html` unchanged.

## Gates

1. Before Task 2: S2 findings T1 and T2 are recorded (click behaviour and closed-app loss), and the plans of F16.2 (event names, schema keys), F17.2 (`quietNow` shape) and M2F6 (`commentOnIssue`, item issue reference) are read and Q2 is filled; any mismatch is listed in the lead's report. (proves: G1, G2, G3)
2. After Tasks 1 to 5: `npm test -- tests/notify-shared.test.ts tests/notify.test.ts tests/notify-github.test.ts tests/digest.test.ts tests/digest-timer.test.ts` and `npm run typecheck` pass. (proves: G1, G2, G3, G4)
3. Before Tasks 7 to 9: F15.1, F12.1 and F12.5 have merged, and F16.2's schema commit is on `main`. Task 10's read-only sentence waits for F13.1; its edit-inspector sentence and proof wait for F13.2 only if editing ships. The SVG no-edit path does not wait for F13.2. (proves: G5)
4. After Task 11: `npm run test:ui -- tests/ui/board-notify.pw.ts` passes at three widths with no Jev, conductor-chat or Ubuntu text. (proves: G5, G6)
5. After Tasks 12 and 13: the comparison report lists only intended differences and `canvas.json` parses. (proves: G6)
6. Before any PR: the lead runs `npm run typecheck`, `npm test`, `npm run build`, `node dev/build-board-harness.mjs`, `npm run test:ui` and `codegraph cycles` when indexed, and commits the regenerated `dist/`. (proves: G1, G2, G3, G4, G5, G6)
7. Owner live check in Orca on the Mac: make a gate wait and see one Orca notification; let an item escalate and see the notification and the one comment on its GitHub issue; set quiet hours to include now, trigger another and see it arrive when they end; run `orca-conductor digest --send`, see the notification and the Activity row, open the digest and follow a shipped and a waiting row; switch each Notifications row off and on and see the file change; close Orca, let something escalate where possible and see what arrives on reopening. (proves: G1, G2, G3, G4, G5)

## Not in scope

1. Fallback chains, limit detection and the limit events themselves (F16.1, F16.2); the header chip and "Moved ui" rows (F16.3).
2. Quiet hours settings, `startHold`, stall watch and its escalations (F17.2); Capacity (F17.1).
3. Skills warnings (F19).
4. Jev, "Decisions are off" notes and Jev rows (F22, M6); Run command and Settings › Commands (F20, M6); UI testing evidence (F21, M6).
5. Telegram, email, Slack or any channel other than Orca notifications and the one GitHub comment (v2); a conductor chat (none exists, decision 6).
6. A per-release notification (the digest covers it); digests written into a repo or to disk outside `~/.orca-conductor/` (decision 7).
7. Edits to the M2 to M4 plans, `Factory.dc.html` and `app.tsx` (D5 owns the board text), `build.mjs` and `orca-plugin.json` (F12.1).
8. Retargeting existing Ensemble agent sessions; new behaviour applies to new sessions of a separate Conductor install.
