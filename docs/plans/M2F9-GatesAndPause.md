# M2 F9: Gates, rework limit, escalation, pause
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: A gate block holds an item until the owner decides; Approve grants an F7.5 record bound to the authenticated operation and exact visit (a `plan` record at Plan approval, a `gate` record otherwise); a gate timeout escalates the item and never approves it; Plan approval can be switched off, and a gate with no `purpose` or `purpose: release` cannot.
G2: Rework follows F5.6's single rule (tries of the target block, `WorkItem.flow.tries`); past the limit the item escalates, and Retry adds exactly one round and says so ("Round 3, one past the limit").
G3: The engine tick escalates an item that sits too long in one stage, once, without stopping the team.
G4: Pausing the factory starts nothing new (stages, decisions, commands and the intake sweep wait), lets running teams finish their stage, and resuming releases what was held, oldest first; `factory pause` works from the CLI and Resume does not.
G5: Every gate, escalation, retry, hold and pause change writes an F5.6 event with project id and, for item-scoped changes, item id; the worker serves the data the Factory screens read for these states.
G6: Release approval follows its approved target: only a release-purpose gate's approved edge to a team stage may end as `shipped` when `gates.runReleaseStage` is false; other targets follow their edge, and F8 alone emits `shipped`.

## Overview

Roadmap context: F9, milestone M2 (Dec 14 to 15). Umbrella: [M2-FirstItemShips.md](./M2-FirstItemShips.md), section 4 "F9" and section 3 rows 3.1 (Pause factory), 3.3 (approval gate and its timeout), 3.5 (Retry past the limit) and 3.8 (Gates and guardrails). Depends on F8 (workstream engine; F9 hooks into its single tick), F5.6 ([M2F5.6-FactoryContracts.md](./M2F5.6-FactoryContracts.md): the single source of truth for every shared name used here: `WorkItem.flow`, the Event actions table, the rework rule, the project selector, the paused state, the gate `purpose`) and F7.5 ([shared approval contract](./shared-approval-contract.md), as amended with the `gate` and `brief` kinds and worker-held stage briefs: who may approve). Unblocks F10 (Approvals queue: its cards, "why" text and actions call what F9 builds). Related: [M2F5.5-PlanTemplate.md](./M2F5.5-PlanTemplate.md) for the plan format.

Owns rows: 3.1 "Running / Paused badge, Pause factory / Resume ... The intake sweep waits too"; 3.3 "Approval gate: who and a timeout, with approved and changes links" and rework counting on loop links; 3.5 "Retry past the limit" and the "why text" half of the card row; 3.8 "Gates and guardrails" (stall-watch limit waits for F17).

Code reality (checked against `main` at 0.9.0): `WorkItems` (`src/worker/work-items.ts`) can only `create` and `setStage`; `FactoryEvent` has `itemId`/`runId` but no project id; `FactorySettingsSchema` (`src/shared/factory-settings.ts`) is still `{ version: 1 }`. F5.6 adds the item fields (`flow`, `labels`, `goesTo`, `projectId`, `workspaceId`), the event `projectId`, the action table, the `gates` settings keys and the paused-state module; F9 adds none of those. Nothing counts rounds yet (`Run.round` and `MAX_NUDGES = 3` in `src/shared/collab.ts` are the team-internal round and nudge limits, a different thing). The worker already runs a 30 s run sweep (`startSweep`, `src/worker/collab.ts:953`); F8 hooks its engine tick onto it (`onTick`), and F9's timer pass is part of that tick, not a second timer. The project folder is `.conductor/`: settings are `.conductor/factory.json`, flows `.conductor/workstreams/<name>.flow.json`; the paused switch is `~/.orca-conductor/factory-state.json` (F5.6 Decision 15), not `factory.json`.

No UI task: the screens (Factory board, Approvals, Settings, header) are M3 and M4. F9 serves everything they read and carries out every action through the worker and `orca-conductor`. Nothing under `src/ui/` or `docs/designs/` changes.

Screens this plan makes drawable (all in `docs/designs/project/Factory.dc.html`):

- Header on every tab: "Factory paused." banner with "Nothing new starts; running teams finish their stage." and a Resume button; the toggle label "Pause factory" / "Resume factory".
- Inbox tab: sweep line "Intake sweep in 4 min" becomes "Intake sweep paused", with the reason "The factory is paused, so the sweep waits." beside the "Run sweep now" button. List "Waiting for the next sweep".
- Approvals tab: Plan gate card ("Development › Plan approval", "waiting 2 h"); Release gate card; Escalation card ("▲ Escalated", "2 failed rounds · escalated 3 h ago", "Retry limit: 2 rounds, both used. Retry on Opus adds a third round. Take over stops the run and gives you its worktree."), the counts "Waiting on you".
- Run report header for a retried run: "Round 3, one past the limit" versus "Round 2 of 2".
- Activity tab: "Escalated #46 to you", "qa-live failed 2 rounds, the retry limit".
- Settings › Gates and guardrails: Plan approval switch, Merge and release (always on), Rework limit per stage stepper (1 to 5, default 2), Escalate after (4 h, "Time an item may sit in one stage."), One item per worktree (always on).
- Flow editor gate block: "who" ("You") and timeout ("1 day"); links approved, changes, rework "up to 2 rounds".

## Requirements

1. A gate has these states: `waiting` (item status `needs`, `flow.awaiting` kind `gate`, code `gate-waiting`), `approved`, `sent-back`, `escalated` (item status `escalated`, `flow.awaiting` kind `escalation`, code `gate-timeout`, still at the gate), and `skipped` (Plan approval switched off). A waiting gate records when it started waiting (`awaiting.at`, which is also the visit's `at` used as `visitAt`).
2. Gate timeout escalates only the exact current open visit still `needs`, awaiting kind `gate`, code `gate-waiting`, with no committed resolution, rechecked with project admission under the shared work lock. Pause committed first blocks it; an admitted timeout may finish if Pause follows.
3. Plan approval can be switched off with `gates.planApproval: false`; then a gate whose `purpose` is `plan` is skipped with a `gate-skipped` event naming the setting. Flow validation treats that traversal as automatic using effective gate settings. A gate with `purpose` `release` or `review`, or with no `purpose`, ignores that switch.
4. Approve and Send back require F7.5 verified owner authority before mutation. Before issuance, bind the authenticated decision operation ID to the exact grant and visit; Approve carries that exact `approvalId`: a digest-bound `plan` record for Plan, or a visit-scoped `gate` record for every other purpose. Send back requires a note but no grant; omit its action and refuse it before any state change if the gate has no `changes` edge. Unproven channels remain disabled; existing non-factory one-off brief confirmation is unchanged.
5. Rework counts tries by qualified workstream/block. The limit is link `max`, then block `reworkMax`, then `gates.reworkLimit`. A machine-driven loop at its limit escalates with its exact qualified edge or same-stage continuation. Owner gate `changes` is counted and never blocked.
6. Retry on `rework-limit` or `command-stopped` requires F7.5 verified authority and goes to F8, sole owner of accepted Retry state. F8 persists a unique authorization ID and exact qualified refused edge, same-stage retry, or stopped command and visit; it consumes that ID once at the corresponding admission, including across restart. Later failures check normally.
7. Escalate after (`gates.escalateAfterHours`, default 4, integer 1 to 168): on the engine tick an item in a non-gate stage whose clock exceeds the limit becomes `escalated` once (`code` `stage-time`). The team is not stopped. The stall-watch limit ("after 2 nudges") is F17's; an escalated item is skipped by every later check.
8. While the project is paused or resuming, no new stage, automatic gate entry or skip, decision block, command, queue start, timeout or intake sweep begins. Under the shared lock an authenticated owner may decide an already-open gate, committing its continuation as held. Running teams finish and routing remains allowed. Resume serializes decisions with held-work reconciliation, oldest by entry-visit time then item ID; a decision racing Resume either joins that reconciliation before clearance or proceeds under the resulting Running state. A true pause and an unreadable or corrupt state are distinct; corruption fails closed with a typed error.
9. The intake sweep and the `intake pending` precheck read the pause: a paused sweep returns "The factory is paused, so the sweep waits." and claims no issue or request; the precheck exits non-zero (no work), so the automation does not run an agent. F6 owns this skip in the sweep; F9 supplies `startAllowed` and a test. Labelled issues and manual requests stay as they are and are taken by the first sweep after resume.
10. While paused or resuming, ticks raise no new timeout. F5.6's durable resume intent stores operation ID and start timestamp; its locked beginResume/finishResume fence admission until every unfinished item's `flow.clockFrom` has that timestamp as floor and F8 durably preserves or requeues held continuations in order, without starting them or waiting for capacity. Finish atomically clears the barrier and commits the resumed event outbox; startup recovers open intents first and drains the outbox idempotently.
   M5 handoff (not M2 scope): F17.2 reconciles any missed quiet-window expiry on restart before F9 evaluates timeouts or the worker admits held work. Under the shared admission lock it applies the actual quiet-end timestamp as an idempotent floor to unfinished item clocks; it does not replace the Pause/Resume barrier.
11. Events always carry project id; item-scoped events carry item id. Each actual Pause atomically commits its flag and stable-ID `paused` outbox entry under the shared lock; drain after unlocking and on recovery. `paused` and `resumed` are each one project-scoped event per actual state change, including an empty project, with no item id. Repeated calls are no-ops.
12. The worker serves: per item the gate or escalation record with a `why` text; per rework link a `RetryStateView` (`{ limit, extra, used, nextRound, pastLimit }`, Design); per project a `FactoryStatusView` (`{ projectId, paused, pausedSince, heldCount, sweep }`, Design) and resolved gate settings. Both types are in `src/shared/views.ts` from task 8's first commit, because M3 and M4 build against them. `orca-conductor factory pause | status [--project <id|path>]` and the matching read and pause `api` calls exist; `resume` exists only as a panel-only handler (and through F7.5's code flow for the CLI).
13. Escalation reasons (the `awaiting.code` values `rework-limit`, `gate-timeout`, `stage-time`) are F9's names and F5.6's; F10's `retry-limit` becomes `rework-limit`.
14. Approve at a release-purpose gate passes the exact approved resolution to F8. Only when the approved target is a team stage and `gates.runReleaseStage` is false does `endHere` ship without starting it; with true the team runs. A custom approved edge to a command follows that edge regardless of the switch; Support follows its normal End traversal and ships. F8 alone emits `shipped`.
15. No lead-decided decision blocks in M2: a decision block's "Team lead decides" fallback applies to stage exit checks only. A run-mode command that hits "Stop and tell me" escalates as `command-stopped`; authenticated Retry authorizes exactly one continuation of that qualified command at its originating visit, not a team restart.

## Decisions

1. Round counting uses tries and allowances keyed by workstream and block. F8 alone mutates accepted Retry state and durably consumes each authorization ID once. The persisted continuation distinguishes qualified graph edge, same-stage retry and exact stopped command visit.
   (applies to: 1, 5)
2. All F9 state sits in F5.6's `WorkItem.flow`: `awaiting` (the escalation or gate record: `kind`, `code`, `reason`, `at`, `linkId`, `round`, `limit`), `held`, `extraRounds` (a count of accepted Retries, shown as `extra`; the limit check ignores it, F5.6 rework rule 3), `clockFrom`, and `takenOver` (F10's; F9 never restarts a taken-over item). Item `status` stays the owner-facing source of state. F9 adds no item field. Old items load with `flow: null`.
   (applies to: 2, 4)
3. Gate waiting is the exact open visit at the gate with status `needs`, awaiting kind `gate` and code `gate-waiting`, and no committed resolution. Timeout starts at the later of visit `at` and `flow.clockFrom`; all conditions are rechecked under the transition lock. A timed-out gate stays the current visit.
   (applies to: 4, 6)
4. Escalation never kills work. For `stage-time`, Take over is the only owner resolution; stale or direct Retry is refused without changing state or starting another run.
   (applies to: 4, 5)
5. Pause and F5.6's durable resume intent live in per-project `factory-state.json`. Pause, resume begin/finish, owner decisions on open gates, timeout commits and admission of engine, command, gate and intake work serialize under the same namespace work-lock protocol, recovering open intents first. Paused and Resuming permit authenticated decisions on existing gate visits only, with continuations held; automatic gate entry or skip, timeouts, decision blocks and new starts remain fenced. Resume reconciliation serializes with decisions. No external host effect occurs under lock: an operation admitted before Pause may complete; Pause first blocks admission. `factory pause` is allowed from `orca-conductor`; resume remains panel-only or F7.5 code-gated.
   (applies to: 3, 8)
6. A held item keeps status `open` with `flow.held`; it does not appear in the Approvals count. Alternative `waiting` rejected: it means "waiting on checks".
   (applies to: 8)
7. One engine tick (F8 task 13): the 30 s `startSweep` interval calls F8's `engine.tick()`; `main.ts` registers F9's `gatePass(now)` once through F8's named `onTick` hook, replacing the placeholder callback. Do not call it directly from `engine.ts`. Startup recovery and immediate post-resume invoke that same registered pass once each, without another timer. The pass is idempotent and each change is a compare-and-set under `work.lock`.
   (applies to: 6)
8. `.conductor/` paths throughout; settings and flows are read from the project root checkout. Timeout, limits and the "always on" facts come from the item's project; the stage worktree's copy is never read.
   (applies to: 3, 5)
9. A release-purpose gate's approved resolution ends here only when its approved target is a team stage and `gates.runReleaseStage` is false. F8 owns the branch and is the sole `shipped` emitter; other approved targets, including Support's End and custom commands, follow their edges.
   (applies to: 4, 9)
10. The gate service (`decideGate`, `retry`, `reopen`) is a plain worker module with no transport. F7.5's `approval-grants.ts` authenticates and binds the decision operation ID to the exact grant before issuance, then invokes it through panel-only handlers; Send back has no grant. No gate action is exposed on the socket. Read calls and `pause` are on `createApi`.
   (applies to: 4, 8)

## Design

### Gate states (applies to: 4, 5)

```mermaid
stateDiagram-v2
  [*] --> waiting: item enters gate block
  [*] --> skipped: purpose plan, planApproval off
  waiting --> approved: owner approves
  waiting --> sent_back: owner sends back (changes link)
  waiting --> escalated: timeout passes
  escalated --> approved: owner approves
  escalated --> sent_back: owner sends back
  approved --> [*]: approved link (held if paused; F8 ships only when target reaches shipping)
  sent_back --> [*]: changes link (counted, never blocked)
  skipped --> [*]: approved link
```

On gate entry, `openGate` parks the visit or skips a disabled Plan gate with a distinct `skipped` outcome. F7.5 binds the authenticated operation ID to the exact grant and visit before issuance; `decideGate` rechecks authority, exact visit and, for approval, exact `approvalId` and Plan provenance under the single transition lock owner. Non-Plan grants are consumed in passage; Plan remains for kickoff. Send back needs a note and authenticated owner decision operation ID, but no grant; reject a missing `changes` edge before mutation. Its durable intent is keyed by project, item, block, expected visit and owner decision operation ID, with optional approvalId for approval. Commit transition, continuation, last-action journal authority or invalidation, and audit outbox together. Persist a distinct appendOnce key per row from operation ID plus ordinal and each row's original timestamp; retain operation ID as causal ID. Release the item/approval lock before appending each row. Recovery replays each original key and timestamp before actionable ticks or grants, including a crash after only the first append.

Waiting is `needs`; timed-out is `escalated`. The worker-only `gate-resolved` outcome is explicitly `approved`, `changes`, or `skipped` and persists with the exact approved resolution across pause and recovery. Held approvals remain owner decisions; skipped transitions require no record. At a release-purpose gate, pass `endHere` only for an approved team-stage target when the optional Release stage is disabled; otherwise follow the approved edge. Reopen under the admission lock cancels the exact unstarted continuation of that decision, including a capacity-wait handoff and its wait dependency, before creating the fresh gate visit.

### Rework counting and Retry (applies to: 1, 5)

`reworkState` is pure: for a qualified workstream/block it returns `RetryStateView { limit, extra, used, nextRound, pastLimit }`, where `limit` is the base limit of F5.6's rule (link `max`, else `reworkMax`, else `gates.reworkLimit`), never raised by Retry, and `extra` is the accepted Retry count. `roundLabel(round, limit)` gives "Round 2 of 2" while `round <= limit`, else counts `round - limit` past it: "Round 3, one past the limit", "Round 4, two past the limit" (plural keys `_one` and `_other`). The engine checks machine-driven loops against the limit, except for one start authorized by an accepted Retry. That authorization is consumed at start, not a permanent allowance. Owner gate `changes` skips the machine check but is counted.

F9 authenticates Retry and hands the intact escalation, unique operation/authorization ID and exact continuation to F8. F8 alone records the allowance, clears escalation and persists its continuation and consumed ID across restart. For `command-stopped`, retain the failed attempt's qualified command and originating visit; consume the ID at admission of that same command, never a prior team. A subsequent stop creates a fresh escalation requiring a fresh authorization. The run header uses `{ round, limit }` with `roundLabel`; F8 serves the same base `limit` and `extra` on the run view.

### Engine tick pass (applies to: 6)

`main.ts` registers `gatePass(now)` once on F8's named `engine.onTick` hook; startup recovery and immediately after resume invoke that same registered pass once. No direct engine call or second timer is added. Under the shared project work lock the pass recovers open intents, checks admission against pause/resume, then rechecks the exact open gate visit, status `needs`, awaiting kind `gate`, code `gate-waiting`, and no committed resolution. Non-gate working or waiting stages use the later of visit time and clock floor. A pre-lock Running read alone never admits a timeout.

### Pause (applies to: 5, 7)

Added for M5: one `startHold(projectId, now)` returns why a start is held; the engine and `factory pending` both read it, and M2 returns the pause reason only. The `pausedReason` unions here and in F6 add `"quiet-hours"` (M5 emits it; M2 never does).

F5.6 owns the persisted pause state, resume operation ID and start timestamp and locked `beginResume`/`finishResume` in its factory-state module. Pause atomically commits the flag and stable-ID `paused` outbox entry under that same lock; append after unlocking and replay on recovery. Resume remains admission-blocked while it stamps unfinished clock floors and asks F8 to durably preserve or requeue held continuations in entry-visit-time and item-ID order, including capacity-blocked destinations; it neither starts them nor waits for capacity. Authenticated decisions on existing gates commit held continuations under the same lock while Paused or Resuming; reconciliation serializes with those decisions through barrier clearance. Finish atomically clears the barrier and commits the project `resumed` event outbox; `appendOnce` drains it after unlocking. Recovery repeats incomplete steps with the original IDs and timestamps before actionable ticks or grants. Pause permits running teams and exit checks to finish, owner gate decisions, routing and recorded manual intake, but no automatic admission.

### Events (applies to: 2, 4)

Use F5.6 `FactoryWriter` and `EventLog.appendOnce` for durable outboxes, always with `projectId` and with `itemId` only for item-scoped actions. Pause and resume events are project-only. `actor` is `conductor` for tick and engine events, `user` for owner actions.

| action | kind | text example | meta and data |
| --- | --- | --- | --- |
| `gate-waiting` | conductor | "#52 waits at Plan approval" | "Development › Plan approval" |
| `gate-approved` | you | "You approved #52 at Plan approval" | note |
| `gate-sent-back` | you | "You sent #52 back to Planning" | note, round |
| `gate-skipped` | conductor | "Plan approval is off, #52 went on" | "factory.json gates.planApproval" |
| `escalated` | conductor | "Escalated #46 to you" | "qa-live failed 2 rounds, the retry limit"; `data.code` |
| `retried` | you | "Retry: #46 runs round 3, one past the limit of 2" | link |
| `held` | conductor | "#47 is held: the factory is paused" | stage it would start |
| `paused`, `resumed` | you | "Factory paused" / "Factory resumed" | held count |

### API and CLI (applies to: 8)

Read and safe calls on `createApi` (`src/worker/api.ts`) with views in `src/shared/views.ts`: `factoryStatus(selector)` returning `FactoryStatusView { projectId: string; paused: boolean; pausedSince: string | null; heldCount: number; sweep: { state: "waiting" | "running" | "off"; pausedReason: "paused" | "intake-off" | "busy" | null } }` and `pause(selector)`, where the selector is F5.6's `{ projectId?, workspacePath? }`. A caller that needs every project (M4's pause-all) calls it once per project; there is no all-projects form. Pause and Resume append `you/paused` and `you/resumed` through `EventLog`, whose existing `onChange` posts the worker `changed` message (`src/worker/main.ts:146`), so the panel header refreshes without polling. Panel-only handlers (registered with F7.5's `approval-grants.ts`, never in `createApi`, `handleClient` or `ClientDeps`): `resume`, `gateDecide`, `retry`, `reopen`. `orca-conductor factory pause|status [--project <id|path>]` in `src/worker/client.ts`; the CLI `resume` goes through F7.5's TTY and panel-code flow. Items served by the existing item endpoints carry `flow` projected as `{ gate, escalation, held, rework }`. Run `codegraph impact` on `src/shared/views.ts` before changing it.

## Constraints

1. Update items only through `WorkItems` methods under `work.lock`; update runs through `Store.mutate`. Keep shared logic (`src/shared/gates.ts`) free of Orca, files and the clock (inject `now`).
2. F5.6 owns every schema and name: the `gates` keys (`planApproval`, `reworkLimit`, `escalateAfterHours`; `runReleaseStage` once F5.6 declares it), the gate `purpose`, `WorkItem.flow`, the event table and the paused state. F9 adds none; where one is missing, F9 uses the closest F5.6 name and records an Open Question.
3. Old items, events and settings files load unchanged (`flow: null`, `paused` false).
4. Preserve distinct failures: a failed approval check, a lock timeout, a settings read error and an unreadable state file are different typed errors, none turned into success. The pass logs and goes on after one item's failure.
5. Agent-facing text lives in `src/shared/prompt.ts`; F9 adds no UI copy. Do not hand-edit `dist/`. Tests beside suites, injected fake Orca and a fake clock. No gate in this plan depends on `scripts/fork-inventory-check.mjs`.
6. No grant, resume, retry, send-back, undo or take-over is reachable from the socket, `createApi` or `ClientDeps`.

## Risks

K1 — a timer or a default path approves a gate by accident (the owner decision "nothing is approved by time") — level 4 — guard: no code path calls the approve transition without a verified F7.5 record; a test advances the clock 10 days past the timeout and asserts the item is still `escalated` at the same gate — task 4
K2 — the tick escalates the same item every 30 seconds or races a human decision — level 3 — guard: compare-and-set under `work.lock`, skip `escalated` and gate-decided items, one event per state change; a double-pass test — task 6
K3 — rework counting breaks across a restart or on items written before F9 — level 3 — guard: counts live in F5.6's `flow.tries`, a missing `flow` loads as null and counts as zero, normalization test with an old item file — task 2
K4 — pause leaves a half-started item or lost hand-off — level 3 — guard: reserve durable admission under the shared work lock before external effects, recover open intents first, and test Pause on both sides of admission — task 5
K5 — F8 and F6 modules change shape before this plan builds, so the hook points (stage start, link follow, gate entry, tick, sweep) move — level 2 — guard: tasks 5, 6 and 7 re-read the merged F8 and F6 code first and keep the hook points as small named calls — task 6
K6 — resume floods the machine with held starts — level 2 — guard: release oldest first through F8's one-item-per-workstream rule — task 5
K7 — a grant function leaks onto the socket and an agent approves a gate or resumes the factory — level 4 — guard: handlers registered only through F7.5's `approval-grants.ts`; a test lists the `createApi` and `ClientDeps` names and finds none — task 8
K8 — F9's pause guard edits `src/worker/collab.ts` (the `staff` path), which F7.5, F8 tasks 12 and 13 and F10 also edit; M4 F13.5 waits for all of them — level 2 — guard: land F9's guard after F8 and F7.5 merge, rebase rather than resolve by hand, and keep the guard one named call — task 5

## Open Questions

Q1 — Is the owner's own "send back" at a gate limited like machine loops? — blocks: none — pick: no, count it (`tries` rises) and show it but never block it; an escalation to the owner about the owner is circular. Later machine loops into the same block then escalate at once, which is intended.
Q2 — What owns gate resolution and Retry? — blocks: none — pick: F8 receives worker-only `gate-resolved` with distinct `approved`, `changes` or `skipped` outcomes and optional `endHere`, persisted through pause and restart. F8 also owns the accepted Retry mutation using the persisted continuation.
Q3 — Does a paused factory also stop F8's 30 s run reconciliation? — blocks: none — pick: no; running teams finish their stage, only item-level starts and intake wait.
Q4 — Who owns the Release approved-target branch? — blocks: none — pick: F8 owns `endHere`; F9 passes the exact resolution and requests it only for an approved team target with the switch false.
Q5 — F5.6 must declare `gates.runReleaseStage` (boolean, default false) and its Settings row. — blocks: none — pick: the lead adds it to F5.6 later; until then F9's `resolveGateSettings` reads it with default false and task 3 adds nothing to the schema.
Q6 — F7 R10 says a paused factory routes nothing; F9 decides routing stays allowed because it starts nothing. — blocks: none — pick: F7 drops R10; if F7 keeps it, only the pause list in Design changes.
Q7 — Is the gate timeout per block only, or also a `factory.json` default? — blocks: none — pick: per block, F5.6's default 24 h when absent.

## Tasks

### 1. Pure gate, rework and timer rules
- Role: `builder-core`
- After: none
- Files: `src/shared/gates.ts`, `tests/gates.test.ts`
- Detail: Create `src/shared/gates.ts` and `tests/gates.test.ts`. Exports `resolveGateSettings` (defaults and ranges: `planApproval` true, `reworkLimit` 2 in 1..5, `escalateAfterHours` 4 in 1..168, `runReleaseStage` false), `gatePurpose`, `approvalKindFor(purpose)` (`plan` for `plan`, `gate` otherwise), `reworkState`, `canFollow`, `gateTimedOut`, `stageTimedOut`, `escalationWhy`, `roundLabel`. All take `now` and records as arguments. Use the formulas in Design.
- Done when: pure rule tests cover limit precedence, independent workstream/block counts, a one-start Retry bypass followed by a fresh check, missing flow, purpose settings, timer boundaries and round labels; typecheck passes.

### 2. Item `flow` state use and event project id check
- Role: `builder-core`
- After: none
- Files: `src/worker/work-items.ts`, `tests/work-items.test.ts`
- Detail: Modify `src/worker/work-items.ts` and `tests/work-items.test.ts`. Reuse F5.6's lock-protected `WorkItems.setFlowState` and event `projectId`; do not add a competing patch method. Run `codegraph impact` on `WorkItem` and report callers.
- Done when: focused work-item tests cover old `flow: null` round-trip and serialized concurrent transitions.

### 3. Gate settings and paused-state access
- Role: `builder-core`
- After: 1
- Files: `src/worker/gates-settings.ts`, `tests/gates-settings.test.ts`
- Detail: Create `src/worker/gates-settings.ts` and `tests/gates-settings.test.ts`. Read project-root settings and use F5.6's pause/resume barrier in `startAllowed`; distinguish true pause from unreadable or corrupt state, which fails closed with a typed error. F5.6 owns the durable resume intent and begin/finish operations in `src/worker/factory-state.ts`; do not implement a competing state store.
- Done when: focused settings tests cover defaults, invalid ranges, corrupt versus paused state, the resume fence and project-root settings.

### 4. Gate service
- Role: `builder-core`
- After: 1, 2, 3
- Files: `src/worker/gates.ts`, `tests/gates-service.test.ts`
- Detail: Create `src/worker/gates.ts` and `tests/gates-service.test.ts`. Implement typed `decideGate`, recovery, Retry handoff and worker-owned `reopen` for F10. Bind authenticated operation IDs to exact grants before issuance through F7.5; persist per-row operation-plus-ordinal outbox keys and original timestamps. Reopen rechecks the authenticated last-action operation ID and expected qualified visit under the admission lock, cancels the exact unstarted continuation including capacity handoff and wait dependency, and creates a fresh gate visit. Revoke only an unused Plan grant in that transaction; consumed grants remain immutable. Reject terminal shipping. Replay idempotently across crashes. For F8's rejected Build continuation, invalidate that exact pending launch under lock, obtain current reviewed provenance or take bounded rework if invalid, and open a fresh waiting Plan visit.
- Done when: focused tests cover grantless timed-out Send back across crashes, missing changes edge, exact grant and visit refusal, crash after the first audit append with every row recovered exactly once, Build recovery after changed bytes, skipped versus approved outcomes, reopen replay before and after commit, paused Plan Approve with exact cancellation and unused grant revocation, consumed grant immutability, a start race, stale action/visit refusal, terminal shipping refusal, and Undo while running with occupied destination followed by freed capacity leaving the fresh gate waiting.

### 5. Engine hooks: loop counting, gates, held starts
- Role: `builder-core`
- After: 4
- Files: `src/worker/engine.ts`, `tests/engine-guards.test.ts`
- Detail: Modify `src/worker/engine.ts`; create `tests/engine-guards.test.ts`. Wire gate entry, loop counting and every durable admission to F8's shared work-lock protocol. Reconcile held starts by entry-visit time then item ID through the resume barrier without launching or waiting for capacity; retain blocked continuations. Serialize authenticated existing-gate decisions with reconciliation, holding their continuations while paused or resuming; block new automatic work. Refuse stage-time Retry.
- Done when: focused engine tests cover Pause before and after admission with the start suspended after its initial state read, paused gate approval and Retry, a gate decision racing Resume, ordering and occupied capacity, stage-time stale and direct Retry refusal, and resume crash recovery with concurrent starts fenced.

### 6. Engine tick: gate timeout and stage time
- Role: `builder-core`
- After: 4
- Files: `src/worker/gate-pass.ts`, `src/worker/main.ts`, `tests/liveness-gates.test.ts`
- Detail: Create `src/worker/gate-pass.ts` and `tests/liveness-gates.test.ts`; modify `src/worker/main.ts`. Replace F8's placeholder with one `engine.onTick` registration; startup and immediate post-resume invoke the same registered pass once, with no direct call in `engine.ts` and no other timer. Admit timeout under the shared project work lock and recheck the complete unresolved-visit predicate there.
- Done when: focused tests exercise the production registration path and cover one pass per tick, startup and post-resume, single escalation, concurrent owner decision, an approved held continuation past timeout, interrupted resume, and Pause before and after timeout admission with the tick suspended after its initial state read.

### 7. Intake sweep and prechecks wait while paused (test only)
- Role: `builder-tests-docs`
- After: 3
- Files: `tests/intake-pause.test.ts`
- Detail: Create `tests/intake-pause.test.ts`. F6 owns the paused-sweep skip and the `intake pending` exit code; this task adds only the test that proves them against F9's `startAllowed` and F5.6's state. Use F6's real module paths. Add no production code; if the skip is missing in F6, report it back to F6.
- Done when: `npm test -- tests/intake-pause.test.ts` and `npm run typecheck` pass; with the project paused a labelled issue and a manual request stay unclaimed after a sweep, `intake pending` exits non-zero, and the first sweep after resume claims them.

### 8. Pause and gate API, CLI and views
- Role: `builder-core`
- After: 4, 5, 6
- Files: `src/worker/api.ts`, `src/shared/views.ts`, `src/worker/client.ts`, `src/worker/approval-grants.ts`, `tests/client.test.ts`, `tests/factory-api.test.ts`
- Detail: Modify `src/worker/api.ts`, `src/shared/views.ts`, `src/worker/client.ts`, `src/worker/approval-grants.ts`, and `tests/client.test.ts`; create `tests/factory-api.test.ts`. Add status, pause and projections; add `FactoryStatusView` and `RetryStateView` to `src/shared/views.ts` as the first commit; register owner actions only through F7.5's registry (its Decision 3 panel channel), binding operation IDs to exact grants before issuance. Use F5.6's state writer to atomically commit the Pause flag and stable-ID paused outbox; drain after unlock and on recovery. Use its persisted resume intent and locked begin/finish operations; reconcile clocks and held work before clearing it, committing the resumed outbox with clearance and draining after unlock.
- Done when: owner-boundary and resume tests cover corrupt state, restart mid-stamping with an occupied destination, crash after Pause commit before audit append and recovery, crash after Resume clearance before audit append, concurrent tick and start, ordered held reconciliation, and one project-scoped event per actual change including an empty project.

### 9. Flow test: both presets' gate paths with a fake Orca
- Role: `builder-tests-docs`
- After: 5, 6, 7, 8
- Files: `tests/factory-gates.test.ts`
- Detail: Create `tests/factory-gates.test.ts`. Fake Orca and clock cover both presets, gate decisions, timeout, Retry, pause and resume. Cover Development Release with both switch values, Support's End, and a custom Release approved edge to a command with the switch false; assert no `shipped` event on approval of a command or enabled team target before actual shipping. Stop a command, authenticate Retry while paused, restart, resume to exactly one same-command launch, and assert another stop escalates afresh. Assert event project and item scope and idempotent project pause/resume events.
- Done when: `npm test -- tests/factory-gates.test.ts` passes and `npm test` shows no new failures.

### 10. Document gates, limits and pause
- Role: `builder-tests-docs`
- After: 8
- Files: `README.md`
- Detail: Modify `README.md`. Add a short section under the factory docs: the gate states, that a timeout escalates and never approves, that Release approval ships immediately only for an approved team target with the Release stage disabled and otherwise follows the graph, the rework limit meaning (rounds in all) and Retry, Escalate after, pause and resume (`orca-conductor factory pause|status`, Resume from the panel), and the `gates` keys in `.conductor/factory.json`. Say stall watch waits for F17.
- Done when: `rg -n "factory pause" README.md` and `rg -n "never approves" README.md` each find the new text.

### 11. Review
- Role: `reviewer`
- After: 9, 10
- Files: none
- Done when: a written verdict names each goal G1 to G6 as met or not with evidence, and checks that no code path approves by time, that every start point checks pause, that no grant or resume is reachable from the socket, and that builder changes stay within the classified task Files. The lead-generated `dist/` outputs at the final build gate are a separate exception, not builder write scope.

## Acceptance

1. Settings › Gates and guardrails can be drawn and saved: `planApproval` (default on), `reworkLimit` (1 to 5, default 2), `escalateAfterHours` (default 4); Merge and release and One item per worktree are served as always on; a change applies on the next check with no restart.
2. A Development item reaching the Plan approval gate is `needs`, shows "Development › Plan approval" and its wait time, and one `gate-waiting` event exists; its Approve grants a `plan` record that Build's start consumes; with Plan approval off the same item goes on with a `gate-skipped` event; the Release gate waits either way.
3. After `timeoutHours` the gate item is `escalated` at the same gate with an `escalated` event (`data.code` `gate-timeout`); the owner can still approve or send back; no approval event exists unless the owner granted one.
4. A command or exit check failing a stage twice with limit 2 escalates the item at the second failure; the card data reads "2 failed rounds", `why` "qa-live failed 2 rounds, the retry limit", `retry: { limit: 2, extra: 0, used: 2, nextRound: 3, pastLimit: true }` (the next round is past the limit, so `pastLimit` is true), and the text "Retry limit: 2 rounds, both used. Retry adds a third round" is derivable from `{ limit, used, nextRound }`.
5. Retry runs round 3 with the past-limit header and `retried` event; a second failure escalates again. A stopped command Retry persists its qualified same-command continuation and authorization across pause and restart, launches it exactly once after Resume, and escalates afresh on another stop.
6. A stage-time escalation leaves the team running; Take over is available and stale or direct Retry is refused without changing state or starting another run.
7. Pause serializes with admission and atomically commits its flag and audit outbox; recovery drains it after a crash. Authenticated decisions on existing gates commit held continuations while paused or resuming, serialized with resume reconciliation; automatic work remains blocked. Resume stays blocked until durable clock floors and ordered held continuations are reconciled without waiting for capacity, including after a crash. Its clearance and resumed outbox commit atomically.
8. Development's release-purpose gate approved edge to a team ships immediately with the switch false and runs the team with true. Support follows End; a custom Release approved edge to a command follows that command even with the switch false. F8 alone emits `shipped`, never prematurely at approval.
9. All Activity events carry project id; item-scoped events carry item id, while `paused` and `resumed` are single project-only events per change. Each outbox row has its own persisted operation-plus-ordinal key and original timestamp and survives partial append.
11. Send back requires authenticated action and note but no grant, and is omitted and refused without a changes edge. Approval binds the authenticated operation ID to the exact grant before issuance. Its stable operation intent replays exactly once. An approved held gate never times out; reopening cancels its exact unstarted continuation including capacity handoff and wait dependency under the admission lock.
10. Old items and settings load; `npm run typecheck` and `npm test` pass.

## Gates

1. `npm test -- tests/gates.test.ts tests/gates-service.test.ts tests/factory-gates.test.ts` passes, including the 10-day clock test showing a timed-out gate is escalated and never approved, the plan-approval-off case, the always-on no-`purpose` and release cases, and the `plan` and `gate` record grants. (proves: G1)
2. `npm test -- tests/gates.test.ts tests/engine-guards.test.ts tests/factory-gates.test.ts` passes, covering `flow.tries` counts, escalation at the limit with `pastLimit` true, Retry round 3 with `roundLabel` "Round 3, one past the limit", a second Retry giving "Round 4, two past the limit", and `reworkState` returning the base `limit` with `extra` counting the Retries. (proves: G2)
3. `npm test -- tests/liveness-gates.test.ts` passes: one registered pass per tick, startup and post-resume, one escalation per item, idempotent second tick, nothing automatic while paused, no interval added. (proves: G3)
4. Focused engine, intake, settings and client tests cover held starts, a paused owner decision racing Resume, sweep pause, resume order, and CLI resume refusal without worker-verified code. (proves: G4)
5. Focused event and API tests cover project IDs on all events, item IDs on item-scoped events, crash recovery after Pause commit, distinct persisted outbox row keys, and exactly one project-only pause/resume event even for an empty project. (proves: G5)
6. `npm test -- tests/gates-service.test.ts tests/factory-gates.test.ts tests/engine-guards.test.ts` passes Release with both settings and no premature shipped event, partial audit append recovery, exact grant binding, capacity-handoff cancellation on reopen, skipped versus approved recovery, timed-out Send back, and paused one-start Retry. (proves: G1, G2, G4, G5, G6)
7. `npm run typecheck`, `npm test` and `npm run build` all pass, run once by the lead after the review task. The lead may regenerate tracked `dist/` outputs with that build; this generated-output exception is separate from task builder allowlists. (proves: G1, G2, G3, G4, G5, G6)
8. Owner live check in Orca, not run by the team: pause the factory with a labelled issue waiting, see the sweep wait, resume from the panel and see it claimed. (proves: G4)

## Not in scope

1. Any UI: Factory header banner, Approvals cards, Settings screen, flow editor gate block, run header text (F11 to F13, M3 and M4). F9 serves their data.
2. Stall watch and its "after 2 nudges" limit, quiet hours, and per-workstream capacity (F17, M5).
3. Take over, Undo presentation and the Approvals queue itself (F10); F9 owns the worker reopen transaction used by Undo. Retry on another model and fallback chains (F16, M5).
4. Jev (the automatic decider, F22) never approves gates: a gate Approve and Send back stay owner actions (F7.5); notifications for gate waits and escalations, including the GitHub comment (F18).
5. UI check gates and evidence (F21). The approval-record store and grant channel (F7.5) and F5.6's schemas, event table and paused-state module.
6. Lead-decided decision blocks (no `agent-team decide`) and the Release team stage itself beyond the `runReleaseStage` switch.
