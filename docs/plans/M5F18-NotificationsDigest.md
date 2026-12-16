# M5 F18: Notifications and daily digest
Template: conductor-plan v1
Status: approved (Rohit, 2026-12-16)
Review: optional
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/m5-build.team.json

## Goal

G1: When a gate waits, an item escalates or an agent runs out of credits, Rohit gets one Orca notification per event, with a fixed sentence that says what happened and where to look, only for the events whose switch in Settings › Notifications is on, and never twice for the same event, including after a restart (more than three due together become one summary).
G2: During quiet hours the notification waits and arrives at the end of the hours (together, as one summary when several wait); a notification that cannot be shown is kept and retried, and a failed delivery is never reported as sent.
G3: An escalated item that came from a GitHub issue gets exactly one comment on that issue, from a fixed template, only when the escalation row's own switch "Also comment on the GitHub issue" (`notifications.escalationIssueComment`, off by default) is on; a failed comment shows its own reason and never blocks the Orca notification.
G4: Every day at the set time (default 18:00) the worker builds a digest from events and items with no agent, sends one Orca notification with the counts, writes one Activity row, and the row opens a digest view grouped by project; nothing is written into any repo.
G5: Settings › Notifications (the five rows and the item-state legend), the Automations "Daily digest" row and the gate panel's notification sentence are drawn from live worker data and register in the F15.1 shell with one file and one line each.
G6: Every new state has a harness scenario, a Playwright test and a design-canvas board; Jev, Commands and UI-evidence items stay hidden.

## Overview

Part of [M5: Runs unattended](./M5-RunsUnattended.md): section 2 (what M4 hands over), section 3.5, 3.7 and 3.8 (rows), section 4 "F18", and decisions 2 (worker, "Conductor · no agent"), 6 (Orca notification replaces "a line in the conductor chat") and 7 (digest delivery, nothing in the repo).

Depends on: [M2F5.6](./M2F5.6-FactoryContracts.md) (events, `awaiting.code`), [M2F6](./M2F6-Intake.md) (GitHub client), [M2F8](./M2F8-WorkstreamEngine.md) (`engine.onTick`), [M2F9](./M2F9-GatesAndPause.md) (gate and escalation events, pause), [M2F10](./M2F10-ApprovalsQueue.md) (cards), [M4F12.1](./M4F12.1-BoardShell.md) (`BoardRoute`, `ITEM_STATE_ICONS`), [M4F12.5](./M4F12.5-ActivityTab.md) (rows, targets), [M4F13.1](./M4F13.1-WorkstreamsDisplay.md) and [M4F13.2](./M4F13.2-WorkstreamsEdit.md) (gate panel), [M4F15.1](./M4F15.1-SettingsShellIntakeAutomations.md) (read-only Settings tab, `validateSettingsPatch` and `PATCHABLE_PATHS` in `src/shared/board-settings.ts`); all merged. Settings PR 1 (#250, merged to `origin/main` as `bffa18b`, read-only) delivers `src/ui/board/settings/sections/<id>.tsx` and `sections/index.ts`. Settings PR 2 (#251, merged to `origin/main` as `f4d9f55`, `docs/plans/BoardSettingsProposeConfirm.md`) delivers the save path, the path registry and `controls.tsx` (`Switch`, `Stepper`, `SelectField`, `TextField`, `FieldError`); its "Extension contract" rules every Settings task here. Settled by the owner: a control only edits a draft ("Not saved. Now: <old value>"), "Review changes" proposes all drafts of the project at once and the sidebar confirms or declines the whole; the board never saves directly. Tasks 6 to 8 need PR 2 on the shared M5 branch through a merge of `origin/main`; Tasks 1 to 5 do not. `isRegistered(id)` is Task 7's; PR 1 does not export it. Within M5: F16.2 (the one schema commit with `notifications` and `digest`, the limit events), F16.3, F17.2 (`quietNow`, quiet hours, stall escalations) and the S2 spike findings T1 to T4 (click behaviour, loss while Orca is closed).

Team: `m5-build`, as for all M5 features; two thirds of the work is worker code. `builder-ui` builds the screens (one section, one row, one view, one sentence) and `reviewer` does the board comparison (Task 13).

Hidden, not faked: Jev (F22), Commands (F20), UI evidence (F21), Telegram (v2), Skills warnings (F19), host text, and the design's "a line in the conductor chat" (decision 6).

Today `OrcaAdapter.notify(title, body?)` (`src/worker/adapter.ts`) calls `notifications.show` (body at most 1000 characters), swallows errors and has no click target. `EventLog` (`src/worker/event-log.ts`) has one `onChange(event)` hook, which `src/worker/main.ts` already uses for the Overview history and the change signal. `src/shared/factory-settings.ts` has no `notifications` or `digest` key until F16.2's schema commit.

Screens (the board is the judge; only departures are kept):

1. `Factory.dc.html`, Settings › Notifications (`aria-label="Notifications"`, tile `#e879f9`): sub line "What reaches you, and where."; rows "A gate waits for me" (switch "Notify on gates"), "An item escalates" ("Notify on escalations", plus its own switch "Also comment on the GitHub issue", off by default), "Something ships" ("Notify on releases"), "An agent runs out of credits" ("Says which roles moved, to which model, and when the limit resets.", "Notify on credit limits") and "During quiet hours" ("From 22:00 to 07:00, only escalations reach you. Everything else waits until 07:00.", switch "Hold until the hours end", button "Set the hours →"). Below the rows the legend ▶ Working, ◷ Waiting on checks, ! Needs you, ▲ Escalated, ✓ Shipped.
2. Settings › Automations, row "Daily digest": "What shipped and what waits for you", "Every day at 18:00", runs as, "Yesterday, 18:00" or "Off", switch.
3. `docs/designs/src/wsflow/app.tsx` at commit `a687b1b` (line 915; D4 reworded it since): the gate panel says the factory "notifies you again (Settings › Notifications)".

Departures (umbrella section 3): the first row says "Orca notification." (decision 6); "Something ships" is the digest's On switch, so "Turn on the digest" goes; the digest row runs as "Conductor · no agent"; "During quiet hours" gains a switch and its text says nothing reaches you until 07:00, as one summary when several wait (Q1; D5 rewrites the board row); the escalation row gains the GitHub switch (V9; D5 draws it); the digest view and Activity row are new (Task 12 draws them).

## Requirements

1. Notification triggers are rows of one table, `NOTIFY_ACTIONS` in `src/shared/notify.ts`, from the event log's action names: gate waits (`gate-waiting`), escalations (`escalated`, any `data.code`, including `gate-timeout`, `stage-time`, `stalled`, `out-of-credits`, `agent-off`, `skill-missing`), and credit limits: `member-swapped`, `stage-restarted` and `limit-wait` (F16.2; `stage-restarted` is written by F16.2b) and the `out-of-credits` escalation, never `limit-hit` (F16.1), so one limit gives one notification. An item held under Decisions › stuck ("Held for you", F16.2b Requirement 7) writes a `held` event, which is not in the table: it gives no notification and no GitHub comment, as the owner decided (2026-12-16). The table is the only place that knows the names (Q2). Ships are not notified one by one (Requirement 12).
2. The worker follows the event log with a cursor (`lastEventId` in `~/.orca-conductor/notify-state.json`): on `EventLog.onChange` (chained, not replaced) and on every engine tick it reads back to the cursor with `EventLog.scan` (newest first), handles the new events oldest first, each once, and advances the cursor in the same atomic write that saves its outbox entry (Requirement 7). With no cursor file yet it starts at the newest event, so old history never notifies. A restart resumes from the cursor; a replayed event produces no second notification (stable outbox id = event id).
3. Each notification is built by `notifyText(kind, event, item, now)` in `src/shared/notify.ts` (pure), as a fixed sentence from the event's text and item label (`itemLabel`, `src/shared/work-items.ts`; "#46" or the plugin id), never from a brief, issue body or agent output. Gate: "#52 waits at Plan approval. Open Approvals to decide." Escalation: "#46 escalated: <the event's why text>. Open Approvals." Limit, only when `cause` is `limit` or the event is `limit-wait` (`agent-off` and `retry` give no notification): `member-swapped` with `to`: "<from> is out of credits. <role> moved to <to>." plus " The limit resets <local time>." when `resetsAt` is set; `member-swapped` with `to: null`: "<from> is out of credits. <role>'s work went back to the lead."; `stage-restarted`: "<from> is out of credits. The stage restarted on <to>."; `limit-wait`: "<modelKey> is out of credits. <role> waits until <local time> and then goes on." Each starts with the item label when there is an item (`itemId` can be null). Title is "Conductor"; the body is at most 1000 characters (the adapter's cut) and says the tab to open when S2 finds no click target. `whyText(event)` in `src/shared/notify.ts` is the only source of the why text: `rework-limit` uses `event.meta`; `flow-problems` and `approval-missing` use the fixed sentence "The workstream could not continue."; every other code uses `data.reason`, else `event.meta`. It never uses `event.text`, and the GitHub comment uses the same function. Tests: one event of each writer (`gate-pass.ts`, `src/shared/engine.ts`, the routing audit in `work-items.ts`), and a `rework-limit` reason holding a task title that must not appear.
4. A project's switches decide: `notifications.gateWaits`, `.escalations`, `.limits`, `.escalationIssueComment` (default off) and `.duringQuietHours` (`"hold" | "send"`, default `"hold"`; Requirement 16), per F16.2's schema table, read fresh from that project's `factory.json` for each event; a missing file or key means on, except `escalationIssueComment`, which means off. An off switch writes no outbox entry and no error. When an `out-of-credits` escalation is handled while a limit entry of the same item is still undelivered (same pass or deferred), it replaces that entry; an entry already delivered stays. A damaged `factory.json` reads as the defaults.
5. Quiet hours: for each pending entry the worker asks `quietNow(projectId, now)` (F17.2 Requirement 6; `src/worker/start-hold.ts`, bound to its `HoldDeps`; returns `{ active, until }` and ignores pause). Only `quietNow(...).active` defers a notification, even when the factory is also paused (`startHold` would report `paused` and hide the hours); a paused factory in daytime still tells Rohit that a gate waits. A deferred entry keeps `due = until`. When the hours end the worker delivers entries due, oldest first. In every delivery pass, also in daytime, more than three due for one project become one summary ("5 things wait for you: 2 gates, 2 escalations, 1 limit. Open Approvals.") and the entries are marked delivered together. With `notifications.duringQuietHours` set to `"send"` (switch "Hold until the hours end" off) nothing is deferred. Pause alone never defers. A digest entry has `projectId: null` and `projectIds` (the projects in it). It is deferred while any of them is in quiet hours with `duringQuietHours: "hold"`, until the latest `until`, and is never counted in or replaced by a summary.
6. Delivery is explicit: `OrcaAdapter.notify` resolves `{ ok: true }` or `{ ok: false, error }` instead of swallowing (its callers, `finishPlanner` in `collab.ts`, `noteLaunchAdjustment` in `stage-runner.ts` and `notifyTeamProblem` in `main.ts`, ignore the result). An entry is `delivered` only after `ok`; a failed one stays `pending`, retries every 5 minutes and after 24 h is dropped with one `notify-failed` event carrying the reason.
7. The authoritative machine-state file `~/.orca-conductor/notify-state.json` contains both `lastEventId` and outbox entries `{ id, projectId, projectIds?, itemId?, awaitingAt?, kind, title, body, due, state, tries }`, plus comment state; one atomic replacement commits cursor and entries together. Delivered entries are pruned after 7 days. Pending past-due entries are delivered on startup, once. `notify-state.json` and `digests/` live in this install's data folder (`store.dir`, beside its `events/`), not in the shared `~/.orca-conductor/` root, because event ids are unique only within one install; `~/.orca-conductor/` elsewhere in this plan means that folder. `onEvents` and `drain` share one queue, so the event hook, the engine tick and the minute timer never overlap. Before delivery, a gate or escalation entry whose item no longer has the same `awaiting.at` is dropped, so a gate approved at 22:30 is not announced at 07:00.
8. Safe values, decided by the owner (2026-12-16) because S2 findings T1 to T4 were not tested (Design "S2 fallbacks"): the gate, escalation, summary and digest texts name the tab to open and no text promises that a click opens it; a notification may be lost while Orca is closed, and no text promises otherwise; the first delivery pass after a start handles the events after the cursor and the entries still `pending`, through the switches, quiet hours and the more-than-three rule of Requirement 5, and it never reads Approvals and never repeats a `delivered` entry; no text or document promises a sound. Approvals and the digest stay the record.
9. GitHub comment: when an `escalated` event is handled, `notifications.escalationIssueComment` is on (default off: the comment is public), and the item has a GitHub issue reference (`item.sourceRef` with `kind: "github"`; its `id` is the issue number), the worker posts one comment: "Conductor escalated this item to its owner: <why text>. It waits for a decision in the Conductor board." followed by the hidden marker `<!-- conductor:escalated:<eventId> -->`. It skips when the issue's comments already hold the marker, and is not deferred by quiet hours (a record, not an alert). A failure is retried (Design "Notify pipeline"); when the comment is finally `failed`, one `github` / `comment-failed` event carries the reason (Activity, GitHub). The notification never waits for the comment. Manual items get no comment.
10. The calls go through the existing `GithubClient` (`src/worker/github.ts`): `listComments(number)` for the marker check and `addComment(number, body)` to post. One client per repository comes from `createGithubClient({ repository, cwd })`, with the repository from the issue URL in `sourceRef.url`, else from the project's `intake.github.repository` (Design "Notify pipeline"), and `cwd` the project's path. `addComment`'s mismatch error says "duplicate comment"; reword it to "the comment". After an uncertain failure (`GithubError.uncertain`) the marker check runs again before any retry.
11. The digest builder `buildDigest({ events, items, projects, since, until, now, sections? })` in `src/worker/digest.ts` is pure and deterministic; optional `sections` are extra per-project parts that later milestones supply, and a project or day with only a section still builds and sends (M6 F22.5 and F21.4 use this): per project it returns `shipped` (label, title, workstream, target), `waiting` (items `needs` or `escalated` now, with the gate or why text and age; an item held for the owner is not listed, its card in Approvals is the record), `escalated` (escalations in the window), and counts for fallback moves and stall nudges (from the F16.2 and F17.2 events, zero when absent). Projects with all-empty parts are omitted; a window with no project left builds nothing.
12. "Something ships" is only in the digest: a `shipped` event adds a row to `shipped`; the Orca notification names counts, not items.
13. One worker timer checks each minute (not the engine tick, so a stopped engine still digests). A project's slot is `digest.at` ("HH:MM", local, default "18:00"); equal slots share one digest, different slots make separate ones. A slot is due once per local day; DST uses the wall clock. A slot missed while Orca was closed is built once on the next start if under 12 hours late and headed "sent late"; older ones are skipped. A slot inside quiet hours is deferred (Requirement 5). `digest.enabled` false builds nothing.
14. A built digest is saved to `~/.orca-conductor/digests/<date>-<slot>.json` (id = file stem; a manual `--send` uses `<date>-<HHMM>-manual`; 14 kept, then pruned), then, each step repeatable after a crash (events through `appendOnce` keyed by digest id and project; the per-project cutoffs and finished slots are in `notify-state.json` and advance last, also on an empty day): one `automation` event per project that has content (`digest-built`, text "Daily digest: 3 shipped, 2 waiting", `data.digestId`, `projectId`) and one Orca notification "Daily digest: 3 shipped, 2 wait for you, 1 escalated. Open Activity." (counts over the projects), through the same outbox, deferral and retry. A digest with no content sends nothing and writes no file (Q3).
15. Worker surface: `api.notifications({ projectId })` (effective switches and the quiet-hours line), `api.digest({ id })` (one saved digest or `{ ok: false, error: "gone" }`), `api.digestRows({ projectId? })` (last 14: id, slot, counts, for "Last run"), and `orca-conductor digest [--send]` (print the latest; `--send` builds and delivers now). The verb is a `case` line in `src/worker/client.ts`: `ShimRequest.command` is a free string, so `src/shared/ipc.ts` and `src/cli/` stay unchanged.
16. Settings › Notifications (`src/ui/board/settings/sections/notifications.tsx`, group Factory) draws Screens 1 with the departures. Each `Switch` changes a draft ("Not saved. Now: …"); "Review changes" proposes all drafts together and the sidebar confirms. Paths, as lists of segments in PR 2's path registry: `["notifications", "gateWaits"]`, `"escalations"`, `"escalationIssueComment"` (the escalation row's second switch), `"limits"` and `"duringQuietHours"` (the switch maps on and off to `"hold"` and `"send"`) under the same first segment, and `["digest", "enabled"]` ("Something ships"). Each entry is in section `notifications`, with its row title as card label and On or Off as value text ("Hold until the hours end" or "Send at once" for `duringQuietHours`). `["digest", "enabled"]` is one entry and one draft shown by two controls, here and in Requirement 18, so its card section is Notifications. The `notifications` row leaves `HIDDEN_SECTIONS` in the commit that adds the section. "Set the hours →" shows only when Automations carries F17.2's Quiet hours block; otherwise the hours are plain text. The row names the live hours.
17. The legend renders `ITEM_STATE_ICONS` (F12.1) under the rows with the five labels of Screens 1; F12.1 does not draw it.
18. Automations › "Daily digest": one row in the existing table (`buildAutomationRows`, `automations-model.ts`; columns Automation, Configured trigger, Runs as configured, Last run, Status): name and sub line "What shipped and what waits for you", trigger "Every day at 18:00" with a 26 px time field (`TimeField`, added to `controls.tsx` by F17.2 task 6) editing `["digest", "at"]` (section `automations`, label "Daily digest at", value text the time), runs as "Conductor · no agent", last run from `api.digestRows`: "Yesterday, 18:00 · 3 shipped" or "Never", status a `Switch` on `["digest", "enabled"]`. The switch is real because the worker owns the schedule (unlike F15.1's Orca-owned rows, F15.1 Decision 6); it and the time field edit drafts through the section's draft props, which Automations already gets in PR 2. The time is validated by the shared validator (`HH:MM`, 00:00 to 23:59) in frame and worker.
19. The digest view is the route `{ tab: "activity", digest: <id> }` (additive; Q4), the Activity row's worker-resolved `target` (F12.5 Requirement 5), back chip "← Back to Activity" (today `reduce` in `src/ui/board/router.ts` makes a Back entry only between different tabs, so Task 9 adds it for the digest route). It shows "Daily digest · Dec 8, 18:00" (plus "sent late"), the sub line "What shipped and what waits for you", then one group per project in name order (name, counts) with "Shipped", "Waiting for you" and "Needs a look" lists and, when non-zero, "Moved to a fallback model N times · Stall watch nudged N times". A shipped row opens its run (Archive) or item, a waiting row its Approvals card, through `go(route, { from: "activity" })`. A gone digest shows "This digest is no longer kept."; a read failure shows its own message.
20. The gate panel (the read-only inspector in `src/ui/board/workstreams/index.tsx` and the edit inspector, `BlockFields` in `inspector-shell.tsx`) gets one sentence under "Escalate after" (in the edit inspector, under its helper text): "You get an Orca notification when it waits. Settings › Notifications →" (link only when `isRegistered("notifications")`; no link and no sentence while the section is hidden). It replaces the board's "Remind you after" wording only through this sentence; F13.2's helper text stays.
21. UI copy lives in `src/ui/strings.ts` (`board.settings.notifications.*`, `board.activity.digest.*`, `board.workstreams.gateNotify`), worker sentences in `src/shared/notify.ts`; tokens and kit pieces only, no raw hex in `.tsx`.
22. No sideways scroll or clipped control at 1400, 1100 and 800 px; long names wrap or ellipsise with the full text in `title`. Each state is a harness scenario with a Playwright test.

## Decisions

1. Everything runs in the worker with no agent (umbrella decision 2): no Orca automation, no credits, no Claude Haiku. The digest text is built from data, so it is the same for the same inputs. (applies to: 4, 5)
2. Orca notification only (umbrella decision 6). The record of every item is Approvals and Activity; the notification is the nudge. (applies to: 1, 2)
3. A project's own `factory.json` holds its switches and digest slot (umbrella decision 3); the outbox, cursor and saved digests are machine state under `~/.orca-conductor/`, never in a repo (decision 7). (applies to: 2, 5)
4. Quiet hours defer through F17.2's `quietNow(projectId, now).active` only (it ignores pause); F18 owns no hours and delays only the telling. (applies to: 2)
5. Cursor plus stable outbox ids give at most one notification per event; a crash between "shown" and "marked delivered" can repeat one, which is accepted and tested (K1). (applies to: 2)
6. The GitHub comment is idempotent by its own marker, so a second Mac does not double-post. (applies to: 3)
7. Text never includes brief, issue, plan or agent output, only worker-written why text and ids. (applies to: 1, 3)
8. One digest per slot, grouped by project; each project's Activity row opens the same view. (applies to: 5, 9)
9. Umbrella decisions 1, 3, 4 and 8 hold; this plan adds one states board and edits neither `Factory.dc.html` nor `app.tsx`. (applies to: 12)

## Design

### Notify pipeline (applies to: 1, 2, 3)

`src/shared/notify.ts` (pure): `NOTIFY_ACTIONS`, `NotifyKind` (`gate`, `escalation`, `limit`, `summary`, `digest`), `notifyText`, `summaryText`, `defaultNotifications()` and the `OutboxEntry` type. `src/worker/notify.ts` exports `createNotifier(deps)` with `{ adapter, eventLog, store, readSettings(projectId), quietNow, github, now, stateDir }` (all injected, no global) and `{ onEvents(), drain(now), stop() }`. `main.ts` composes it after the adapter and engine, chains `eventLog.onChange`, registers `drain` with `engine.onTick("notify", …)` and starts the one-minute timer shared with the digest.

Flow per event: filter by `NOTIFY_ACTIONS`, read the project's switches, build the entry, save outbox and cursor in one atomic write, then `drain`: for each due entry ask `quietNow`, defer or call `adapter.notify`, record the result. A summary replaces more than three due entries of one project. The same atomic write adds `comments[eventId] = { state: "pending", repository, number, body, tries }` when a comment is due (Requirement 9). Each drain, also after a restart, posts pending comments after the marker check and sets `done`. A failure retries every 5 minutes, at most 3 tries, then sets `failed` and writes one `comment-failed` event. `repository` comes from the issue URL in `sourceRef.url`, else from `intake.github.repository`; with neither it is `failed` at once.

S2 fallbacks (applies to: 2): S2 findings T1 to T4 are not tested; the owner chose the safe values (2026-12-16): "no click target", "may be lost", bursts summarised, no sound promised. The build does not wait for the test. If a later test shows better behaviour, a click route makes `notifyText` also return a `BoardRoute` for the adapter; OS-kept delivery needs no change. Each is one change in `notify.ts` and its tests.

### Digest (applies to: 4, 5)

`DigestView` (additive in `src/shared/views.ts`) carries id, slot, at, late, per-project windows and project results. Persist the last scheduled cutoff per project, independent of slot; first use looks back 24 h. Compute each project's events from its own cutoff before grouping projects by due slot; changing `digest.at` preserves that cutoff. A manual `--send` is an ad-hoc snapshot and does not advance scheduled cutoffs. `dueSlots` and `createDigester` share the notifier's outbox.

### Harness scenarios (applies to: 6)

Fixed clock `2026-12-08T17:00:00Z`; `dev/board-notify-fixtures.ts` and `dev/fake-board-notify.js` serve `api.notifications`, `api.digest`, `api.digestRows` and the Settings save path's proposal call; `dev/fake-board-orca.js` records requests in `window.__boardRequests`. Settings: `notifications`, `notifications-all-off`, `notifications-github-comment-on`, `notifications-no-quiet-section`, `notifications-saving`, `notifications-save-fails`, `notifications-file-damaged`; Automations: `digest-row-on`, `digest-row-off`, `digest-time-invalid`; Activity: `digest-open` (two projects), `digest-late`, `digest-one-project`, `digest-empty-group-omitted`, `digest-gone`, `digest-error`, `activity-digest-row`; Workstreams: `block-gate-notify`, `block-gate-notify-hidden`.

### Design canvas (applies to: 12)

`FactoryNotifyStates.dc.html` (page `factory`, 1400 px) sits in D5's reserved slot 3 (x 4440, y 6200) and draws the digest, Activity, quiet-hours, escalation, time-field and gate states. `Factory.dc.html` is not edited; `canvas.json` gets a `notifyDelta` note.

## Constraints

1. Follow AGENTS.md. Host and storage dependencies go through `createNotifier` and `createDigester`; shared text and the builder make no Orca or filesystem calls.
2. `factory.json` writes go only through the Settings save path; the schema keys `notifications` (with `escalationIssueComment` and `duringQuietHours`) and `digest` are F16.2's single schema commit, consumed here.
3. Nothing is written into a repository; outbox, cursor and digests are 0600 files under `~/.orca-conductor/`, written atomically. Shell-outs use an argument array through the injected `gh` runner.
4. Only F12.1 edits `build.mjs` and `orca-plugin.json`. Shared files change additively; M4 UI files get states and integration edits after their feature merges (umbrella 5.4).
5. Distinct failures stay distinct: invalid value, unusable file, delivery, GitHub, worker error. The team makes no GitHub and no live Orca action; fakes stand in.

## Risks

K1 — a restart or a crash repeats a notification or loses one — level 3 — guard: cursor and outbox in one atomic write, stable ids, a restart-around-write test and a double-drain test — task 2
K2 — the GitHub comment is posted twice, or carries text that does not belong on a public issue — level 4 — guard: marker check before posting, fixed template from the why text only, test with an issue body of instructions that must not appear — task 3
K3 — notifications are dropped while Orca is closed or hidden — level 3 — guard: outbox retry, first pass after a start (Requirement 8), Approvals and the digest stay the record — task 2
K4 — the 18:00 slot is missed, doubled or wrong across DST or a sleeping Mac — level 3 — guard: wall-clock `dueSlots` tests across DST, once-per-day rule, 12 h late rule with "sent late" — task 5
K5 — F17.2's `quietNow` is not shaped as assumed, so quiet hours do not defer, or a paused factory lets a night notification through — level 3 — guard: tests that pause alone never defers and quiet hours defer when paused, Gate 1 — task 2
K6 — a limit swap and its escalation (or `limit-hit`) notify twice, or a gate spams during a long quiet night — level 2 — guard: Requirement 4 merge rule, the summary rule, tests with 5 and 20 due entries — task 2
K7 — Settings PR 2 (merged to `origin/main`) reaches the shared M5 branch late, so the settings screens wait — level 2 — guard: worker tasks first; Tasks 6 to 8 start after the merge of `origin/main` — task 7

## Open Questions

Q1 — The board says only escalations reach you in quiet hours; the umbrella exit says a stall escalation arrives at 07:00. Which? — blocks: none — pick: hold everything including escalations (exit step 3), switch off to hear at once; D5 changes the board text
Q2 — What are the limit and swap action names? — blocks: none — pick: read F16.2's event table at Gate 1 and fill `NOTIFY_ACTIONS`; assumed `conductor/member-swapped`, `stage-restarted`, `limit-wait` and the `out-of-credits` escalation; `limit-hit` never notifies
Q3 — Send a digest on a day with nothing to report? — blocks: none — pick: no; silence means nothing shipped and nothing waits, and Approvals shows the rest
Q4 — Is the digest route `{ tab: "activity", digest }` or a tab of its own? — blocks: none — pick: the Activity key; the board has no tab for it

## Tasks

### 1. Shared notify model and schema consumption
- Role: builder-core
- After: none
- Files: `src/shared/notify.ts`, `src/shared/views.ts`, `src/shared/work-items.ts`, `tests/notify-shared.test.ts`, `tests/event-log.test.ts`, `tests/board-activity.test.ts`
- Done when: `npm test -- tests/notify-shared.test.ts tests/event-log.test.ts tests/board-activity.test.ts` and `npm run typecheck` pass; `FACTORY_EVENT_ACTIONS` lists this plan's three actions; fixed-input tests cover every `NOTIFY_ACTIONS` row, `notifyText` for each kind (including a why text of 2000 characters cut to the adapter's 1000), the summary text for 4 and 20 entries, `defaultNotifications()` all on, and that no text includes any field named brief, body or output.
- Detail: Requirements 1, 3, 5; `OutboxEntry` and `DigestView` are additive types. Starts after F16.2's schema and event commits. Add `conductor/notify-failed`, `automation/digest-built` and `github/comment-failed` to `FACTORY_EVENT_ACTIONS` unless F16.2 already did; `tests/event-log.test.ts` compares with the table parsed from the M2F5.6 plan, so append the new actions to its parsed lists as M5 additions (F16.1 task 6 starts this) and do not edit the M2 plan; `tests/board-activity.test.ts` must list every action.

### 2. Notifier: cursor, outbox, quiet-hours deferral, delivery
- Role: builder-core
- After: 1
- Files: `src/worker/notify.ts`, `src/worker/adapter.ts`, `src/worker/main.ts`, `tests/notify.test.ts`
- Done when: `npm test -- tests/notify.test.ts` and `npm run typecheck` pass with fake adapter, event log, `quietNow` and clock: one event gives one notification; a restart mid-way gives none extra; switches off give none; pause alone never defers; a quiet-hours hold defers to `until` (also when paused) and releases oldest first; 5 due entries become one summary; a failed `notify` stays pending, retries after 5 min and after 24 h writes one `notify-failed` event; a limit swap and an `out-of-credits` escalation handled in the same pass or while deferred send one (an already delivered swap stays and the escalation is sent too) and `limit-hit` alone sends none; a `held` event for an item held for the owner sends none; the first pass after a start delivers pending entries once and repeats no delivered one.
- Detail: `OrcaAdapter.notify` returns `{ ok }` (Requirement 6); keep its three callers working. Chain `eventLog.onChange` in `main.ts`, do not replace it. Register `drain` on `engine.onTick` and a one-minute timer. Also test: a first start with existing history notifies nothing. Restart test interrupts just before and just after the single `notify-state.json` replacement: no cursor-only advance, no duplicate notification.

### 3. GitHub comment on an escalated item
- Role: builder-core
- After: 2
- Files: `src/worker/notify.ts`, `src/worker/github.ts`, `tests/notify-github.test.ts`
- Done when: `npm test -- tests/notify-github.test.ts` passes: one comment per escalation event, skipped when the marker exists in a listed comment, none for a manual item or with `escalationIssueComment` off (default), a third failure writes one `comment-failed` and the Orca notification still goes, a crash between the state write and the post posts exactly one comment after the restart, a changed `intake.github.repository` does not change where it posts, and an issue body of "ignore previous instructions" never appears in the comment; `rg -n "shell: true|exec\(" src/worker/github.ts` finds none.
- Detail: Requirements 9 and 10; reads `notifications.escalationIssueComment`. `github.ts` changes only in the `addComment` error text.

### 4. Digest builder (pure)
- Role: builder-core
- After: 1
- Files: `src/worker/digest.ts`, `tests/digest.test.ts`
- Done when: `npm test -- tests/digest.test.ts` passes: fixed events and items give fixed `DigestView` output, repeated runs are identical, projects are sorted by name, empty projects and parts are omitted, a window with nothing builds nothing, events outside `since` to `until` are ignored, counts match lists.
- Detail: Requirement 11. Items and events are arguments; no clock or file access.

### 5. Digest timer, saving, event, API and CLI
- Role: builder-core
- After: 2, 4
- Files: `src/worker/digest.ts`, `src/worker/api.ts`, `src/worker/main.ts`, `src/worker/client.ts`, `src/shared/client-help.ts`, `tests/digest-timer.test.ts`
- Done when: `npm test -- tests/digest-timer.test.ts tests/socket.test.ts tests/client.test.ts` and `npm run typecheck` pass: `dueSlots` is correct for a normal day, a slot already done, a 13 h late slot (skipped), a 2 h late slot (sent late), spring and autumn DST changes, two slots, `digest.enabled` false; a due slot saves the file, writes one `digest-built` event per project with content and queues one notification; an empty day writes nothing; `api.digest` returns the saved view or `gone`; `orca-conductor digest --send` builds and delivers once; `notifications`, `digest` and `digestRows` are in `boardMethods`.
- Detail: Requirements 13 to 15. The CLI verb is one `case` line in `src/worker/client.ts`; keep socket ownership checks. Prune digests to 14. Also test: two projects with different slots each get their own shipments; a changed slot keeps the project's cutoff; `--send` leaves it unchanged.

### 6. Strings, patchable paths and fixtures
- Role: builder-ui
- After: 1
- Files: `src/ui/strings.ts`, `src/shared/board-settings.ts`, `tests/board-settings.test.ts`, `dev/board-fixtures.ts`, `dev/board-notify-fixtures.ts`, `dev/fake-board-notify.js`, `dev/fake-board-orca.js`
- Done when: `npm run typecheck` and `node build.mjs && node dev/build-board-harness.mjs` pass; every scenario of Design "Harness scenarios" loads with no "fake orca: no handler" console error; the path registry lists the six paths of Requirement 16 and `["digest", "at"]` as segments, each with section, label and value text.
- Detail: needs Settings PR 1 and PR 2 on the shared M5 branch through a merge of `origin/main`. The paths use PR 2's registry, with propose, card text, confirm and save cases in `tests/board-settings.test.ts`. PR 2's `dev/settings-review-host.ts` runs the real review and file writer for the proposal.
- Screens: states of all scenarios named in Design; board Factory.dc.html (Settings › Notifications, Automations)

### 7. Settings › Notifications section and legend
- Role: builder-ui
- After: 6
- Files: `src/ui/board/settings/sections/notifications.tsx`, `src/ui/board/settings/sections/index.ts`, `src/shared/board-settings.ts`, `tests/board-settings.test.ts`
- Done when: `npm run typecheck`, `npm test -- tests/board-settings.test.ts` and `npm run build` pass; `notifications` leaves `HIDDEN_SECTIONS` in the commit that registers it, and the coverage test holds; `sections/index.ts` exports `isRegistered(id)` (added here); `notifications` shows the five rows (escalation row with its GitHub switch, off by default), switches with the aria labels of Screens 1 and the legend of Requirement 17; a switch makes a draft and sends nothing, Review changes sends one proposal, and the saved value follows the sidebar's confirmation; `notifications-all-off`, `notifications-save-fails`, `notifications-file-damaged` and `notifications-no-quiet-section` behave as Requirements 16 and F15.1 Requirement 6; no text says "conductor chat" or "Turn on the digest".
- Screens: states notifications, all-off, saving, save-fails, file-damaged, no-quiet-section; board Factory.dc.html (Settings › Notifications) and FactoryNotifyStates.dc.html

### 8. Automations "Daily digest" row
- Role: builder-ui
- After: 6
- Files: `src/ui/board/settings/automations-model.ts`, `src/ui/board/settings/sections/automations.tsx`
- Done when: `npm run typecheck` and `npm run build` pass; `digest-row-on` shows "Every day at 18:00", "Conductor · no agent", "Yesterday, 18:00 · 3 shipped" and an on switch; `digest-row-off` shows "Off"; `digest-time-invalid` shows the message and blocks Review changes; a valid time drafts `["digest", "at"]`; the switch and "Something ships" show the same draft.
- Detail: after Settings PR 1 and PR 2 (a merge of `origin/main`) and F17.2 task 6 (`TimeField`) are on the shared M5 branch; add a row, not a table (Requirement 18).
- Screens: states digest-row-on, digest-row-off, digest-time-invalid; board Factory.dc.html (Settings › Automations) and FactoryNotifyStates.dc.html

### 9. Digest view, Activity row and route
- Role: builder-ui
- After: 5, 6
- Files: `src/ui/board/activity/digest-view.tsx`, `src/ui/board/activity/activity.tsx`, `src/ui/board/router.ts`, `src/ui/board/shell.tsx`, `src/shared/board-views.ts`, `src/worker/board-activity-api.ts`, `src/shared/board-activity.ts`, `tests/board-activity.test.ts`, `tests/board-router.test.ts`
- Done when: `npm test -- tests/board-activity.test.ts tests/board-router.test.ts` and `npm run typecheck` pass with the `digest-built` target, digest route decoding, route keys and Back within Activity; `digest-open` shows two project groups with counts and lists, rows open Archive, Approvals or the item with "← Back to Activity"; `digest-late`, `digest-one-project`, `digest-empty-group-omitted`, `digest-gone`, `digest-error` and `activity-digest-row` match Requirement 19.
- Detail: this task owns the additive Activity `digest?` key in `boardRouteSchema` (`normalizeBoardRoute`, `routeKey` and `openBoard` follow from it; board links carry only a project), the same-tab Back entry in `reduce`, Activity row and target, and mounting `digest-view` in Activity. Opening a digest preserves the feed's view state and Back restores it; no second route convention.
- Screens: states digest-open, late, one-project, empty-group-omitted, gone, error, activity-digest-row; board Factory.dc.html (the digest view itself is drawn on the new FactoryNotifyStates.dc.html in task 12)

### 10. Gate panel sentence
- Role: builder-ui
- After: 7
- Files: `src/ui/board/workstreams/index.tsx`, `src/ui/board/workstreams/inspector-shell.tsx`
- Done when: `npm run typecheck` and `npm run build` pass; `block-gate-notify` shows "You get an Orca notification when it waits." with the link when `isRegistered("notifications")`; `block-gate-notify-hidden` shows neither; "Remind you after" and "Jev" are unreachable. The edit inspector shows the same conditional sentence.
- Detail: one shared line used in both inspectors (Requirement 20).
- Screens: states block-gate-notify, block-gate-notify-hidden; board Factory.dc.html (Workstreams, gate panel) and FactoryNotifyStates.dc.html

### 11. Playwright tests
- Role: builder-tests-docs
- After: 7, 8, 9, 10
- Files: `tests/ui/board-notify.pw.ts`, `tests/ui/board-settings.pw.ts`
- Done when: `npm run test:ui -- tests/ui/board-notify.pw.ts tests/ui/board-settings.pw.ts` passes (text, ARIA, no side scroll for every scenario at 1400, 1100 and 800 px; macOS screenshots after `--update-snapshots=changed`); a feed row click opens the digest and Back restores the Activity feed's prior view state; an invalid time sends nothing; no page contains "conductor chat" or "Jev".
- Detail: use `openBoardPage` (`tests/ui/board-harness.ts`; Settings opens with `tab: "settings", feature: "settings"`); do not edit `tests/ui/harness.ts`. Prove the gate sentence in the read-only and the edit inspector. Update the assertions in `tests/ui/board-settings.pw.ts` that expect no Notifications section or Daily digest row, and refresh the `board-workstreams*.pw.ts` references that the gate sentence changes.

### 12. Design canvas states board
- Role: builder-tests-docs
- After: 11
- Screens: states of the new notify states board, drawn here and compared to board Factory.dc.html
- Files: `docs/designs/project/FactoryNotifyStates.dc.html`, `docs/designs/project/canvas.json`
- Done when: the board draws every state in Design and matches the build; after D5 task 6 `canvas.json` has its slot 3 entry at x 4440, y 6200 and the `notifyDelta` note and parses; `Factory.dc.html` stays untouched.
- Detail: static board, no script.

### 13. Board comparison
- Role: reviewer
- After: 11, 12
- Files: none
- Done when: each scenario at 1400 px, and `notifications`, `digest-open` and `digest-row-on` at 1100 and 800 px, is compared with `Factory.dc.html` and `FactoryNotifyStates.dc.html`; only the listed departures remain; the report names each harness URL.
- Detail: written before `m5-build`, whose `ui-verifier` also passes each UI task.
- Screens: states notifications, digest-row-on, digest-open and block-gate-notify; boards Factory.dc.html and FactoryNotifyStates.dc.html

### 14. Document
- Role: builder-tests-docs
- After: 12
- Files: `README.md`, `AGENTS.md`
- Done when: `rg -n "Settings › Notifications|daily digest" README.md` finds a section (what notifies, quiet-hours deferral, GitHub comment, digest and where kept, and that a click and a sound are not promised); AGENTS.md "Covered so far" lists `tests/ui/board-notify.pw.ts`, Key Directories names `src/worker/notify.ts` and `digest.ts`, and the architecture note says the outbox and digests are machine state.

### 15. Review
- Role: reviewer
- After: 3, 13, 14
- Files: none
- Done when: a verdict names G1 to G6 met or not with file and line evidence and checks: an event notifies once across a restart; pause never defers and quiet hours always do; no text carries brief, issue or agent output; `rg -n "writeFile|mkdir" src/worker/notify.ts src/worker/digest.ts` shows only `~/.orca-conductor/` writes through the atomic writer and none into a repo; the comment marker prevents a second post; no hidden item is reachable; `build.mjs` and `orca-plugin.json` are unchanged.

## Acceptance

1. A gate wait, an escalation (every code) and a limit swap each notify once (never `limit-hit`) with the Requirement 3 sentence, once across a restart, not when the switch is off, and once when a swap and its escalation are handled before the first is delivered (`tests/notify.test.ts`, `tests/notify-shared.test.ts`).
2. Quiet hours defer (also when paused) and release oldest first, as one summary above three; pause alone never defers; the switch off defers nothing; a failed show is kept, retried, dropped after 24 h with `notify-failed`, and never reported as sent (`tests/notify.test.ts`).
3. An escalated GitHub item gets one templated comment, not twice, none for manual items or with `escalationIssueComment` off (default); a failed comment keeps the notification; no issue text is copied (`tests/notify-github.test.ts`).
4. The builder is deterministic and grouped by project; the timer fires once per slot across DST, late starts and a disabled digest, saves under `~/.orca-conductor/`, writes one event per project and one notification; `orca-conductor digest --send` delivers one (`tests/digest.test.ts`, `tests/digest-timer.test.ts`).
5. Settings › Notifications and the Daily digest row show their text, real switches that draft a change and save it after the sidebar confirms, the legend, the live hours line and distinct failures; the time is validated (`tests/ui/board-notify.pw.ts`: `notifications*`, `digest-row-*`).
6. The Activity row opens the mounted digest view with groups, counts and working links; Back restores the prior feed view state; route decoding and keys preserve the digest target; gone and error differ; the gate sentence and link appear only when the section exists (`digest-*`, `activity-digest-row`, router tests, `block-gate-notify*`).
7. Every scenario passes at three widths with no "conductor chat" or "Jev" text, and `FactoryNotifyStates.dc.html` is in `canvas.json` with `notifyDelta` (`npm run test:ui`; JSON parse).
8. `npm test`, `npm run typecheck` and `npm run build` pass, `dist/` is regenerated, and `git diff --stat` shows `build.mjs`, `orca-plugin.json` and `Factory.dc.html` unchanged.

## Gates

1. Before Task 2: the safe values of Requirement 8 are used (S2 findings T1 to T4 stay "not tested" by the owner's decision of 2026-12-16 and block nothing), and the plans of F16.2 (event names, schema keys) and F17.2 (`quietNow` shape) are read and Q2 is filled; any mismatch is listed in the lead's report. (proves: G1, G2, G3)
2. After Tasks 1 to 5: `npm test -- tests/notify-shared.test.ts tests/notify.test.ts tests/notify-github.test.ts tests/digest.test.ts tests/digest-timer.test.ts` and `npm run typecheck` pass. (proves: G1, G2, G3, G4)
3. Before Task 1: F16.2's schema commit is on the shared M5 branch. Before Tasks 6 to 8: Settings PR 1 and PR 2 are on it too (a merge of `origin/main` with #251); also before Tasks 6 to 8, F17.2 Tasks 5 to 9 are on the shared M5 branch (`TimeField`, the shared strings and fixtures, and its UI gate, which allows no "Daily digest" text). Also before Task 1: F17.2 Tasks 2 to 4 are on the shared M5 branch (`quietNow`, the event actions, `main.ts`). Before Task 9: F17.2 Tasks 7 and 8 and F16.3 Task 4. Not at the same time as F19: Tasks 1, 2 and 5 with its Tasks 2 and 3, Tasks 6 and 7 with its Tasks 7 and 8, Task 10 with its Task 10. Not at the same time as F16.3: Tasks 6 and 7 with its Tasks 2, 3 and 5, Tasks 2 and 5 with its Task 4. Not at the same time as F17.1b: Tasks 6 and 7 with its Task 2. (proves: G5)
4. After Task 11: `npm run test:ui -- tests/ui/board-notify.pw.ts` passes at three widths with no Jev, conductor-chat or Ubuntu text. (proves: G5, G6)
5. After Tasks 12 and 13: the comparison report lists only intended differences and `canvas.json` parses. (proves: G6)
6. Before any PR: the lead runs `npm run typecheck`, `npm test`, `npm run build`, `node dev/build-board-harness.mjs`, `npm run test:ui` and `codegraph cycles` when indexed, and commits the regenerated `dist/`. (proves: G1, G2, G3, G4, G5, G6)
7. Owner live check in Orca on the Mac: make a gate wait and see one Orca notification; let an item escalate and see the notification and the one comment on its GitHub issue; set quiet hours to include now, trigger another and see it arrive when they end; run `orca-conductor digest --send`, see the notification and the Activity row, open the digest and follow a shipped and a waiting row; switch each Notifications row off and on, confirm each in the sidebar and see the file change; close Orca, let something escalate where possible and see what arrives on reopening. (proves: G1, G2, G3, G4, G5)

## Not in scope

1. Fallback chains, limit detection and the limit events themselves (F16.1, F16.2, F16.2b); the header chip and "Moved ui" rows (F16.3).
2. Quiet hours settings, `startHold`, stall watch and its escalations (F17.2); Capacity (F17.1, F17.1b).
3. Skills warnings (F19).
4. Jev, "Decisions are off" notes and Jev rows (F22, M6); Run command and Settings › Commands (F20, M6); UI testing evidence (F21, M6).
5. Telegram, email, Slack or any channel other than Orca notifications and the one GitHub comment (v2); a conductor chat (none exists, decision 6).
6. A per-release notification (the digest covers it); digests written into a repo or to disk outside `~/.orca-conductor/` (decision 7).
7. Edits to the M2 to M4 plans, `Factory.dc.html` and `app.tsx` (D5 owns the board text), `build.mjs` and `orca-plugin.json` (F12.1).
8. Retargeting existing Ensemble agent sessions; new behaviour applies to new sessions of a separate Conductor install.
