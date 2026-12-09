# M2 F9: Gates, rework limit, escalation, pause
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: A gate block holds an item until the owner decides; Approve grants an F7.5 record (a `plan` record at Plan approval, a `gate` record at the Release gate); a gate timeout escalates the item and never approves it; Plan approval can be switched off, and a gate with no `purpose` or `purpose: release` cannot.
G2: Rework follows F5.6's single rule (tries of the target block, `WorkItem.flow.tries`); past the limit the item escalates, and Retry adds exactly one round and says so ("Round 3, one past the limit").
G3: The engine tick escalates an item that sits too long in one stage, once, without stopping the team.
G4: Pausing the factory starts nothing new (stages, decisions, commands and the intake sweep wait), lets running teams finish their stage, and resuming releases what was held, oldest first; `factory pause` works from the CLI and Resume does not.
G5: Every gate, escalation, retry, hold and pause change writes an F5.6 event with item id and project id, and the worker serves the data the Factory screens read for these states.
G6: Approve at the Release gate means the owner shipped it themselves: it ends the item as `shipped`, and Development's Release stage runs only when `gates.runReleaseStage` is true.

## Overview

Roadmap context: F9, milestone M2 (Dec 14 to 15). Umbrella: [M2-FirstItemShips.md](./M2-FirstItemShips.md), section 4 "F9" and section 3 rows 3.1 (Pause factory), 3.3 (approval gate and its timeout), 3.5 (Retry past the limit) and 3.8 (Gates and guardrails). Depends on F8 (workstream engine; F9 hooks into its single tick), F5.6 ([M2F5.6-FactoryContracts.md](./M2F5.6-FactoryContracts.md): the single source of truth for every shared name used here: `WorkItem.flow`, the Event actions table, the rework rule, the project selector, the paused state, the gate `purpose`) and F7.5 ([shared approval contract](./shared-approval-contract.md), as amended with the `gate` and `brief` kinds and worker-held stage briefs: who may approve). Unblocks F10 (Approvals queue: its cards, "why" text and actions call what F9 builds). Related: [M2F5.5-PlanTemplate.md](./M2F5.5-PlanTemplate.md) for the plan format.

Owns rows: 3.1 "Running / Paused badge, Pause factory / Resume ... The intake sweep waits too"; 3.3 "Approval gate: who and a timeout, with approved and changes links" and rework counting on loop links; 3.5 "Retry past the limit" and the "why text" half of the card row; 3.8 "Gates and guardrails" (stall-watch limit waits for F17).

Code reality (checked against `/tmp/main-ref`, 0.9.0): `WorkItems` (`src/worker/work-items.ts`) can only `create` and `setStage`; `FactoryEvent` has `itemId`/`runId` but no project id; `FactorySettingsSchema` (`src/shared/factory-settings.ts`) is still `{ version: 1 }`. F5.6 adds the item fields (`flow`, `labels`, `goesTo`, `projectId`, `workspaceId`), the event `projectId`, the action table, the `gates` settings keys and the paused-state module; F9 adds none of those. Nothing counts rounds yet (`Run.round` and `MAX_NUDGES = 3` in `src/shared/collab.ts` are the team-internal round and nudge limits, a different thing). The worker already runs a 30 s run sweep (`startSweep`, `src/worker/collab.ts:953`); F8 hooks its engine tick onto it (`onTick`), and F9's timer pass is part of that tick, not a second timer. The project folder is `.conductor/`: settings are `.conductor/factory.json`, flows `.conductor/workstreams/<name>.flow.json`; the paused switch is `~/.orca-conductor/factory-state.json` (F5.6 Decision 15), not `factory.json`.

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
2. A gate timeout (block setting `timeoutHours`, F5.6 default 24 for "1 day") is checked on the engine tick. When it passes, the item becomes `escalated` at the same gate with an `escalated` event (`data.code` `gate-timeout`); the gate is not approved, skipped or left. The owner can still approve or send back later.
3. Plan approval can be switched off with `gates.planApproval: false`; then a gate whose `purpose` is `plan` is skipped with a `gate-skipped` event naming the setting. A gate with `purpose` `release` or `review`, or with no `purpose` (always on, F5.6 Decision 9), ignores that switch; the worker never approves or skips them by setting or by time.
4. Approve and send back at a gate need an authenticated owner decision under the shared approval contract as amended: Approve grants an F7.5 record, a `plan` record on the plan digest when `purpose` is `plan` (Build's start consumes it), and a `gate` record with scope `{ repo, itemId, blockId, visitAt }` for every other gate. The grant is registered only through F7.5's panel-only `approval-grants.ts` (`orca.panels.handle`, or the TTY and panel-code flow for the CLI); no grant, resume, retry or send-back function is on the socket, `createApi` or `ClientDeps`. Stage starts need no owner record (worker-held brief, F5.6 Decision 17). Send back carries a note and follows the gate's `changes` link.
5. Rework follows F5.6's rule, cited and not restated here beyond the formulas: the counter is `flow.tries[blockId]`; the limit entering a team block is the link's `max`, else the block's `reworkMax`, else `gates.reworkLimit` (1 to 5, default 2); a machine-driven loop (decision or command `no` link, exit-check failure) that would start try `tries[B] + 1` when `tries[B] >= limit + extraRounds[B]` is refused: the item escalates (`code` `rework-limit`, with `linkId`, `round`, `limit`), stays at the stage that failed, and one `escalated` event says "qa-live failed 2 rounds, the retry limit". The owner's own gate `changes` is counted (`tries` rises) and never blocked.
6. Retry on a `rework-limit` escalation sets `flow.extraRounds[B] += 1` and follows the link at once (F8 input `retry`), so the next round starts past the limit and is recorded as "Round 3, one past the limit". Retry is a worker operation reached only through F7.5's panel-only channel (F10 puts the button on it). It runs on the same model in M2.
7. Escalate after (`gates.escalateAfterHours`, default 4, integer 1 to 168): on the engine tick an item in a non-gate stage whose clock exceeds the limit becomes `escalated` once (`code` `stage-time`). The team is not stopped. The stall-watch limit ("after 2 nudges") is F17's; an escalated item is skipped by every later check.
8. Pause (`isPaused(projectId)` from F5.6's `factory-state.ts`). While paused: no team stage starts, no decision or command block begins, a queued item is not started, and the intake sweep claims nothing. Running teams finish their stage and its exit check; gates already waiting stay open and can be decided (the decision is recorded, the next stage is held); routing (F7) is allowed because it starts nothing; the owner's grants and Retry are recorded but the start they trigger is held. Resume releases held items oldest first. A held item shows a reason, not a failure. An unreadable state file reads as paused (F5.6, fail closed).
9. The intake sweep and the `intake pending` precheck read the pause: a paused sweep returns "The factory is paused, so the sweep waits." and claims no issue or request; the precheck exits non-zero (no work), so the automation does not run an agent. F6 owns this skip in the sweep; F9 supplies `startAllowed` and a test. Labelled issues and manual requests stay as they are and are taken by the first sweep after resume.
10. While paused, the tick raises no escalation or gate timeout. On resume every unfinished item of the project gets `flow.clockFrom = now`, so the timers start fresh.
11. Events use exactly F5.6's action table, each with item id and project id: `gate-waiting`, `gate-approved`, `gate-sent-back`, `gate-skipped`, `escalated`, `retried`, `held`, `paused`, `resumed` (and `shipped` at the Release gate, requirement 14). Duplicate passes and repeated calls write one event per state change.
12. The worker serves: per item the gate or escalation record with a `why` text; per rework link rounds used, limit, allowance and next round, with `pastLimit`; per project a status (`paused`, `pausedSince`, held item count, sweep line state) and resolved gate settings. `orca-conductor factory pause | status [--project <id|path>]` and the matching read and pause `api` calls exist; `resume` exists only as a panel-only handler (and through F7.5's code flow for the CLI).
13. Escalation reasons (the `awaiting.code` values `rework-limit`, `gate-timeout`, `stage-time`) are F9's names and F5.6's; F10's `retry-limit` becomes `rework-limit`.
14. Approve at the Release gate means "I merged or released it myself": the item becomes `shipped` (event `shipped`, "You shipped #52"). Development's Release team stage after that gate runs only when `factory.json` `gates.runReleaseStage` is true (default false); with false, the gate's approved link ends the item as shipped without starting the Release team. Support's gate Approve likewise means shipped by the owner; the factory merges nothing.
15. No lead-decided decision blocks in M2: a decision block's "Team lead decides" fallback applies to stage exit checks only, and neither preset uses it for a decision. A run-mode command that hits "Stop and tell me" becomes an escalation (`command-stopped`) with Retry (F10 card kind `escalation`); F9 gives that Retry the same one-extra-round semantics (the command block is run again once).

## Decisions

1. Round counting follows F5.6 "The rework rule" and nothing else: tries of the target block in `flow.tries`, the owner's Retry allowance in `flow.extraRounds`. Limit 2 means two tries ("Round 2 of 2", both used); Retry gives "Round 3, one past the limit". F9 stores no counter, no `guard` record and no `via` count (`WorkItemVisit.via` is F5.6's informational field only). The settings caption "Rounds a stage may be sent back" is loose wording; F11 words it "Rounds a stage may run".
   (applies to: 1, 5)
2. All F9 state sits in F5.6's `WorkItem.flow`: `awaiting` (the escalation or gate record: `kind`, `code`, `reason`, `at`, `linkId`, `round`, `limit`), `held`, `extraRounds`, `clockFrom`, and `takenOver` (F10's; F9 never restarts a taken-over item). Item `status` stays the owner-facing source of state. F9 adds no item field. Old items load with `flow: null`.
   (applies to: 2, 4)
3. Gate waiting is the item at the gate block with `awaiting.kind` `gate` and status `needs`; the timeout starts at the later of the gate visit's `at` and `flow.clockFrom`. A timed-out gate stays the current visit, so the Approvals card keeps its "waiting N h" counter.
   (applies to: 4, 6)
4. Escalation never kills work: it changes the item and writes the event; the engine does not start the next stage or follow a link for an `escalated` item. Owner resolution (F10 actions): approve, send back, take over (F10) or retry. For `stage-time` escalations, Retry means "keep waiting with a fresh clock" (it sets `clockFrom`).
   (applies to: 4, 5)
5. Pause is F5.6's per-project worker state in `~/.orca-conductor/factory-state.json` (`isPaused`, `setPaused`), read on every check with no cache. `factory pause` is allowed from `orca-conductor` (pausing is the safe direction); `resume` is panel-only or code-gated through F7.5's flow, because agents run `orca-conductor` too. Neither is an approval and neither needs an F7.5 record; the `paused` / `resumed` event records the actor.
   (applies to: 3, 8)
6. A held item keeps status `open` with `flow.held`; it does not appear in the Approvals count. Alternative `waiting` rejected: it means "waiting on checks".
   (applies to: 8)
7. One engine tick (F8 task 13): the 30 s `startSweep` interval calls F8's `engine.tick()`, and `tick()` calls F9's `gatePass(now)`. F9 adds no 120 s timer and no second interval; granularity is 30 s, plenty for hours. The pass is idempotent (an escalated item is skipped; each change is a compare-and-set under `work.lock`) and also runs once at worker start (F8 `recover()`) and right after resume.
   (applies to: 6)
8. `.conductor/` paths throughout; settings and flows are read from the project root checkout. Timeout, limits and the "always on" facts come from the item's project; the stage worktree's copy is never read.
   (applies to: 3, 5)
9. Approve at the Release gate marks the item shipped by the owner (F10-a) and never starts a merge. Development's Release stage is gated by `gates.runReleaseStage`, default false; F5.6 must declare the key (Q5).
   (applies to: 4, 9)
10. The gate service (`decideGate`, `retry`, `reopen`) is a plain worker module with no transport. It is called from F7.5's `approval-grants.ts` handlers (panel-only) after the grant is made, and by nothing on the socket. Read calls and `pause` are on `createApi`.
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
  approved --> [*]: approved link (held if paused; item shipped at a release gate)
  sent_back --> [*]: changes link (counted, never blocked)
  skipped --> [*]: approved link
```

On entering a gate block, F8's `step` returns a `park` effect and F8's driver calls `openGate(item, block)`: read the block's `purpose` (F5.6: `plan`, `release`, `review`, or missing = always on); if `purpose` is `plan` and `gates.planApproval` is false, write `gate-skipped` and send F8 the input `gate-resolved` approved; else set status `needs`, `awaiting { kind: "gate", code: "gate-waiting", reason, at }`, write `gate-waiting` ("Development › Plan approval", item label) and stop. Approve and send back are `decideGate(itemId, decision, note, grantId)`: the grant is a record F7.5 granted from the panel (`plan` record for `purpose: plan`; `gate` record with scope `{ repo, itemId, blockId, visitAt }` otherwise); `decideGate` calls F7.5's `verify` and, for a `gate` record, `consume`s it in the same step it moves the item (a `plan` record is consumed later by Build's start). A failed check changes nothing and returns the typed F7.5 error with its audit entry. Time never produces `approved`. `reopen(itemId, blockId)` (F10 Undo) returns the item to waiting if the next block has not started.

Item status per state: `waiting` is `needs`; `escalated` is `escalated`; `approved` and `sent-back` move the item on through F8's `gate-resolved` input (`working`, or `open` plus `flow.held` while paused); `skipped` moves on at once. At a `release` gate, `decideGate` approve passes `endHere: true` to F8 unless `gates.runReleaseStage` is true and the approved link leads to a team stage; F8 then ends the item `shipped` (Q4).

### Rework counting and Retry (applies to: 1, 5)

`reworkState(flow, block, link, settings)` is pure and returns `{ used, limit, allowance, nextRound, pastLimit }`. `used` is `flow.tries[B]`; `limit` is `link.max ?? B.reworkMax ?? gates.reworkLimit`; `allowance` is `limit + extraRounds[B]`; `nextRound` is `used + 1`; `pastLimit` is `nextRound > limit`. At the escalation point with limit 2, `used` is 2, `nextRound` is 3 and `pastLimit` is **true** (the next round would be past the limit; the formula and the card agree). `canFollow(flow, block, link, settings)` is `used < allowance`; the engine asks it before a machine-driven loop. Refused: `escalate` with `code` `rework-limit`, the item left at the stage whose run failed. A gate `changes` link skips the check (counted, never blocked).

Retry on a `rework-limit` escalation: `retry(itemId)` increments `extraRounds[B]`, clears the escalation and sends F8 the input `retry`, which follows the link; the run is recorded with the note "Round 3, one past the limit". The run header text comes from `{ round, limit }` on the item's run view: `round > limit` reads "Round N, one past the limit", else "Round N of L". F8 stores `round` (the try number) on the run record and adds the factory link, round and limit to `RunView` (X15); F9 supplies `limit`. Escalation card text is data, not UI copy: `retry: { limit: 2, used: 2, nextRound: 3, pastLimit: true }` plus `why: "qa-live failed 2 rounds, the retry limit"`. A second loop failure after Retry escalates again (`tries` 3 is not below allowance 3).

### Engine tick pass (applies to: 6)

F8's `tick()` calls `gatePass(now)` once per tick: per project with items, read settings once; if `isPaused(projectId)`, skip the project. For each item not in a terminal status and not `takenOver`: take the current block; if it is a gate and the timeout is exceeded, `gate-timeout` escalation; else if the block is not a gate, status is `working` or `waiting`, and `now - max(visit.at, flow.clockFrom) > escalateAfterHours`, `stage-time` escalation. Each applies through `WorkItems.patch`, which re-reads the item under the lock and does nothing if it already changed state. Resume sets `flow.clockFrom = now` for every unfinished item of the project and releases held items.

### Pause (applies to: 5, 7)

Guards sit at the start points: F8's stage start (team stage, decision, command begin) and queue start, F6's sweep, and the pending precheck. `startAllowed(projectId)` is the one shared function, reading `isPaused`. Held items get `flow.held = { reason: "paused", since, next }` and one `held` event. Resume writes `resumed`, then releases held items in order of `since`, calling F8's start once each (F8's one-item-per-workstream rule still applies). Pause stops: stage starts, decisions, commands, queue starts, the sweep, Retry's start and a gate approve's next start. Pause does not stop: running teams, exit checks already running, waiting gates being decided, routing, manual `intake add` (recorded only). The sweep status text is exactly the design's strings: "Intake sweep paused" and "The factory is paused, so the sweep waits."

### Events (applies to: 2, 4)

All use F5.6's `FactoryWriter.record` / `EventLog.append` with `itemId` and `projectId`. `actor` is `conductor` for tick and engine events, `user` for owner actions; kind per F5.6's table.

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
| `shipped` | conductor | "You shipped #52" (Release gate Approve) | gate |

### API and CLI (applies to: 8)

Read and safe calls on `createApi` (`src/worker/api.ts`) with views in `src/shared/views.ts`: `factoryStatus(selector)` and `pause(selector)`, where the selector is F5.6's `{ projectId?, workspacePath? }`. Panel-only handlers (registered with F7.5's `approval-grants.ts`, never in `createApi`, `handleClient` or `ClientDeps`): `resume`, `gateDecide`, `retry`, `reopen`. `orca-conductor factory pause|status [--project <id|path>]` in `src/worker/client.ts`; the CLI `resume` goes through F7.5's TTY and panel-code flow. Items served by the existing item endpoints carry `flow` projected as `{ gate, escalation, held, rework }`. Run `codegraph impact` on `src/shared/views.ts` before changing it.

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
K4 — pause leaves a half-started item (worktree made, no run) or a lost hand-off — level 3 — guard: the guard sits before any side effect in the stage start; resume re-enters the same start function; tested with pause mid-stage — task 5
K5 — F8 and F6 modules change shape before this plan builds, so the hook points (stage start, link follow, gate entry, tick, sweep) move — level 2 — guard: tasks 5, 6 and 7 re-read the merged F8 and F6 code first and keep the hook points as small named calls — phase 1
K6 — resume floods the machine with held starts — level 2 — guard: release oldest first through F8's one-item-per-workstream rule — task 5
K7 — a grant function leaks onto the socket and an agent approves a gate or resumes the factory — level 4 — guard: handlers registered only through F7.5's `approval-grants.ts`; a test lists the `createApi` and `ClientDeps` names and finds none — task 8

## Open Questions

Q1 — Is the owner's own "send back" at a gate limited like machine loops? — blocks: none — pick: no, count it (`tries` rises) and show it but never block it; an escalation to the owner about the owner is circular. Later machine loops into the same block then escalate at once, which is intended.
Q2 — Which exact F8 inputs does F9 call? — blocks: none — pick: `gate-resolved` (approved or changes, with `endHere?: true` added for the Release gate) and `retry`, as in F8's engine shape; F8 must accept `endHere` and end the item `shipped` (task 5 re-reads F8 before using it).
Q3 — Does a paused factory also stop F8's 30 s run reconciliation? — blocks: none — pick: no; running teams finish their stage, only item-level starts and intake wait.
Q4 — F8 must handle the Release gate's Approve as `shipped` without a Release stage when `gates.runReleaseStage` is false; who owns the branch in `step`? — blocks: none — pick: F8 owns it (task 5 of F8 gets the `endHere` flag), F9 only decides and passes it.
Q5 — F5.6 must declare `gates.runReleaseStage` (boolean, default false) and its Settings row. — blocks: none — pick: the lead adds it to F5.6 later; until then F9's `resolveGateSettings` reads it with default false and task 3 adds nothing to the schema.
Q6 — F7 R10 says a paused factory routes nothing; F9 decides routing stays allowed because it starts nothing. — blocks: none — pick: F7 drops R10; if F7 keeps it, only the pause list in Design changes.
Q7 — Is the gate timeout per block only, or also a `factory.json` default? — blocks: none — pick: per block, F5.6's default 24 h when absent.

## Tasks

### 1. Pure gate, rework and timer rules
- Role: `builder-core`
- After: none
- Files: `src/shared/gates.ts`, `tests/gates.test.ts`
- Detail: Exports `resolveGateSettings` (defaults and ranges: `planApproval` true, `reworkLimit` 2 in 1..5, `escalateAfterHours` 4 in 1..168, `runReleaseStage` false), `gatePurpose`, `approvalKindFor(purpose)` (`plan` for `plan`, `gate` otherwise), `reworkState`, `canFollow`, `gateTimedOut`, `stageTimedOut`, `escalationWhy`, `roundLabel`. All take `now` and records as arguments. Use the formulas in Design.
- Done when: `npm test -- tests/gates.test.ts` and `npm run typecheck` pass. Tests: limit 2 allows two tries and refuses the third; at the refusal `nextRound` is 3 and `pastLimit` is true; link `max` beats block `reworkMax` beats `gates.reworkLimit`; `extraRounds` +1 allows a third try and refuses a fourth; limit 1 refuses the first loop; per block counts independent; a missing flow counts as zero; a missing `purpose` and `release` ignore `planApproval: false`; `approvalKindFor` returns `plan` or `gate`; timeouts at the boundary; paused clock floor; `roundLabel` yields "Round 3, one past the limit" and "Round 2 of 2".

### 2. Item `flow` state use and event project id check
- Role: `builder-core`
- After: none
- Files: `src/worker/work-items.ts`, `tests/work-items.test.ts`
- Detail: Use F5.6's `flow` (`tries`, `extraRounds`, `awaiting`, `held`, `clockFrom`) and event `projectId`; add only `WorkItems.patch(id, fn, now)`: re-read under `work.lock`, apply a pure function, write only when it returns a changed item (return the original for a no-op). If F8's `setFlowState` already covers it, reuse it. Run `codegraph impact` on `WorkItem` and report callers.
- Done when: `npm test -- tests/work-items.test.ts` and `npm run typecheck` pass; an item file written before F9 loads with `flow: null` and round-trips unchanged; two concurrent `patch` calls apply once each in order.

### 3. Gate settings and paused-state access
- Role: `builder-core`
- After: 1
- Files: `src/worker/gates-settings.ts`, `tests/gates-settings.test.ts`
- Detail: `readGateSettings(root)` reads F5.6's `gates` keys through `readFactorySettings` from the project root checkout; `startAllowed(projectId)` wraps F5.6's `isPaused` (unreadable state means not allowed). No schema change.
- Done when: `npm test -- tests/gates-settings.test.ts` and `npm run typecheck` pass; defaults apply with no file; out-of-range `reworkLimit` 6 and `escalateAfterHours` 0 are refused naming the field (by F5.6's schema); a damaged state file makes `startAllowed` false; a worktree's own `factory.json` is ignored.

### 4. Gate service
- Role: `builder-core`
- After: 1, 2, 3
- Files: `src/worker/gates.ts`, `tests/gates-service.test.ts`
- Detail: `openGate`, `decideGate` (approve, send back with note; F7.5 record verified, a `gate` record consumed in the same step), `escalate`, `retry`, `reopen`, all on `WorkItems.patch` and `FactoryWriter`, with the event table in Design. Inject items, writer, settings reader, approvals verifier (F7.5 `verify` and `consume`), the F8 `handle` input port and the clock. Release gate Approve passes `endHere` per `runReleaseStage`.
- Done when: `npm test -- tests/gates-service.test.ts` and `npm run typecheck` pass. Tests: waiting sets `needs` and one `gate-waiting`; a `plan` gate is skipped when off, a `release` and a no-`purpose` gate never; Approve at a plan gate needs a `plan` record, at any other gate a `gate` record bound to `visitAt` (a record for an earlier visit is refused); approve with a refused grant changes nothing; a clock moved 10 days after the timeout leaves the item `escalated` at the same gate and not approved; approving an escalated gate continues; Release gate Approve ends the item `shipped` with `runReleaseStage` false and continues to the Release stage with true; retry raises `extraRounds` once and writes "round 3, one past the limit"; repeated retry on a cleared escalation is refused; `reopen` works before the next block starts and is refused after.

### 5. Engine hooks: loop counting, gates, held starts
- Role: `builder-core`
- After: 4
- Files: `src/worker/engine.ts`, `tests/engine-guards.test.ts`
- Detail: `src/worker/engine.ts` stands for F8's engine module; re-read what F8 merged and use its real path and function names. Add: gate block entry calls `openGate`; machine-driven loop links call `canFollow` before following (the counter is F8's `flow.tries`, F9 adds none); an escalated item is not advanced; every stage, decision, command and queue start checks `startAllowed` first and holds the item with `flow.held` and one `held` event; `releaseHeld(project)` starts held items oldest first; the command-stop escalation's Retry runs the command block once more.
- Done when: `npm test -- tests/engine-guards.test.ts` and `npm run typecheck` pass. Tests: a command check that fails twice with limit 2 escalates at the second failure and leaves the item at the failing stage; `retry` starts round 3 and a further failure escalates again; pause before a stage start holds with no worktree created; pause mid-stage lets the stage finish and holds the next; a gate approved while paused is held; resume releases oldest first one per workstream.

### 6. Engine tick: gate timeout and stage time
- Role: `builder-core`
- After: 4
- Files: `src/worker/gate-pass.ts`, `src/worker/engine.ts`, `tests/liveness-gates.test.ts`
- Detail: `gatePass(now)` is called from F8's `tick()` (the 30 s `startSweep` interval); no new timer or interval is added. It runs once at worker start through `recover()` and after resume; a failure per item is logged and the pass goes on. A paused project is skipped entirely.
- Done when: `npm test -- tests/liveness-gates.test.ts` and `npm run typecheck` pass; `rg -n "setInterval" src/worker/gate-pass.ts` finds nothing. Tests: a 5 h stage escalates once with `stage-time`, a second tick writes nothing; a gate past `timeoutHours` escalates and stays; nothing fires while paused; after resume the clock restarts (no escalation on the first tick); an item decided by the owner during the pass is not escalated.

### 7. Intake sweep and prechecks wait while paused (test only)
- Role: `builder-tests-docs`
- After: 3
- Files: `tests/intake-pause.test.ts`
- Detail: F6 owns the paused-sweep skip and the `intake pending` exit code; this task adds only the test that proves them against F9's `startAllowed` and F5.6's state. Use F6's real module paths. Add no production code; if the skip is missing in F6, report it back to F6.
- Done when: `npm test -- tests/intake-pause.test.ts` and `npm run typecheck` pass; with the project paused a labelled issue and a manual request stay unclaimed after a sweep, `intake pending` exits non-zero, and the first sweep after resume claims them.

### 8. Pause and gate API, CLI and views
- Role: `builder-core`
- After: 4, 5, 6
- Files: `src/worker/api.ts`, `src/shared/views.ts`, `src/worker/client.ts`, `src/worker/approval-grants.ts`, `tests/client.test.ts`, `tests/factory-api.test.ts`
- Detail: `factoryStatus` and `pause` on `createApi`, `orca-conductor factory pause|status [--project <id|path>]` (add to `VALUED`/help), and the item `flow` projection. `resume`, `gateDecide`, `retry` and `reopen` are added to F7.5's `approval-grants.ts` as panel-only handlers (F10 calls them) and the CLI `resume` uses F7.5's code flow. `pause` and `resume` call F5.6's `setPaused` and write `paused` / `resumed`; on resume stamp `flow.clockFrom` and call `releaseHeld`. Run `codegraph impact` on `src/shared/views.ts` first.
- Done when: `npm test -- tests/client.test.ts tests/factory-api.test.ts` and `npm run typecheck` pass; `factoryStatus` returns `paused`, `pausedSince`, held count and the sweep line "Intake sweep paused"; an escalated item view carries `retry: { limit, used, nextRound, pastLimit }` and `why`; a test asserts that `resume`, `gateDecide`, `retry` and `reopen` appear in no `createApi` result and no `ClientDeps`, and that `factory pause` works and `factory resume` is refused from the plain CLI.

### 9. Flow test: both presets' gate paths with a fake Orca
- Role: `builder-tests-docs`
- After: 5, 6, 7, 8
- Files: `tests/factory-gates.test.ts`
- Detail: Fake Orca, fake clock, temp storage cleaned after. Scenarios: Development plan gate waits then approves with a `plan` record; Plan approval off skips; Development Release gate Approve ends the item shipped (and starts Release with `runReleaseStage` true); a release gate timeout escalates and never approves; Support e2e check fails twice, escalates, Retry runs round 3; pause then resume with a held item and a paused sweep; every scenario asserts the events in the table with `itemId` and `projectId`.
- Done when: `npm test -- tests/factory-gates.test.ts` passes and `npm test` shows no new failures.

### 10. Document gates, limits and pause
- Role: `builder-tests-docs`
- After: 8
- Files: `README.md`
- Detail: A short section under the factory docs: the gate states, that a timeout escalates and never approves, that Release gate Approve means you shipped it, the rework limit meaning (rounds in all) and Retry, Escalate after, pause and resume (`orca-conductor factory pause|status`, Resume from the panel), and the `gates` keys in `.conductor/factory.json`. Say stall watch waits for F17.
- Done when: `rg -n "factory pause" README.md` and `rg -n "never approves" README.md` each find the new text.

### 11. Review
- Role: `reviewer`
- After: 9, 10
- Files: none
- Done when: a written verdict names each goal G1 to G6 as met or not with evidence, and checks that no code path approves by time, that every start point checks pause, that no grant or resume is reachable from the socket, and that nothing outside this plan's Files changed.

## Acceptance

1. Settings › Gates and guardrails can be drawn and saved: `planApproval` (default on), `reworkLimit` (1 to 5, default 2), `escalateAfterHours` (default 4); Merge and release and One item per worktree are served as always on; a change applies on the next check with no restart.
2. A Development item reaching the Plan approval gate is `needs`, shows "Development › Plan approval" and its wait time, and one `gate-waiting` event exists; its Approve grants a `plan` record that Build's start consumes; with Plan approval off the same item goes on with a `gate-skipped` event; the Release gate waits either way.
3. After `timeoutHours` the gate item is `escalated` at the same gate with an `escalated` event (`data.code` `gate-timeout`); the owner can still approve or send back; no approval event exists unless the owner granted one.
4. A command or exit check failing a stage twice with limit 2 escalates the item at the second failure; the card data reads "2 failed rounds", `why` "qa-live failed 2 rounds, the retry limit", `retry: { limit: 2, used: 2, nextRound: 3, pastLimit: true }` (the next round is past the limit, so `pastLimit` is true), and the text "Retry limit: 2 rounds, both used. Retry adds a third round" is derivable from `{ limit, used, nextRound }`.
5. Retry runs round 3 with the header "Round 3, one past the limit" and a `retried` event saying so; a second loop failure after that escalates again; Take over is untouched (F10).
6. An item over `escalateAfterHours` in one stage is `escalated` once with `stage-time`, the team keeps running, and the next stage does not start until the owner acts.
7. Pause factory: the status shows "Factory paused" data and "Intake sweep paused" with "The factory is paused, so the sweep waits."; running teams finish their stage; no new stage, decision or command starts; routing still works; labelled issues stay unclaimed; the precheck exits non-zero; `orca-conductor factory pause` works and Resume needs the panel or the code flow; Resume releases held items oldest first.
8. Approve at the Release gate ends the item `shipped` (event `shipped`) and, with `gates.runReleaseStage` false, no Release team starts; with it true Development continues to Release.
9. The Activity tab can list `gate-waiting`, `gate-approved`, `gate-sent-back`, `gate-skipped`, `escalated`, `retried`, `held`, `paused`, `resumed`, each with item id and project id.
10. Old items and settings load; `npm run typecheck` and `npm test` pass.

## Gates

1. `npm test -- tests/gates.test.ts tests/gates-service.test.ts tests/factory-gates.test.ts` passes, including the 10-day clock test showing a timed-out gate is escalated and never approved, the plan-approval-off case, the always-on no-`purpose` and release cases, and the `plan` and `gate` record grants. (proves: G1)
2. `npm test -- tests/gates.test.ts tests/engine-guards.test.ts tests/factory-gates.test.ts` passes, covering `flow.tries` counts, escalation at the limit with `pastLimit` true, Retry round 3 with `roundLabel` "Round 3, one past the limit". (proves: G2)
3. `npm test -- tests/liveness-gates.test.ts` passes: one escalation per item, idempotent second tick, nothing while paused, no interval added. (proves: G3)
4. `npm test -- tests/engine-guards.test.ts tests/intake-pause.test.ts tests/gates-settings.test.ts tests/client.test.ts` passes: held starts, waiting sweep, precheck exit, resume order, `factory pause` allowed and `resume` refused from the CLI. (proves: G4)
5. `npm test -- tests/event-log.test.ts tests/factory-api.test.ts tests/client.test.ts` passes, plus `rg -n "gate-waiting|gate-sent-back|escalated|retried" src/worker` finds each writer and every call passes an item id and project id. (proves: G5)
6. `npm test -- tests/gates-service.test.ts tests/factory-gates.test.ts` passes the Release gate cases: Approve ends the item `shipped`, and Development's Release stage runs only with `runReleaseStage` true. (proves: G6)
7. `npm run typecheck`, `npm test` and `npm run build` all pass, run once by the lead after the review task, with `dist/` regenerated by the build. (proves: G1, G2, G3, G4, G5, G6)
8. Owner live check in Orca, not run by the team: pause the factory with a labelled issue waiting, see the sweep wait, resume from the panel and see it claimed. (proves: G4)

## Not in scope

1. Any UI: Factory header banner, Approvals cards, Settings screen, flow editor gate block, run header text (F11 to F13, M3 and M4). F9 serves their data.
2. Stall watch and its "after 2 nudges" limit, quiet hours, and per-workstream capacity (F17, M5).
3. Take over, Undo of the owner's last action, and the Approvals queue itself (F10, including the `decision`, `route` and `escalation` card kinds); Retry on another model and fallback chains (F16, M5).
4. Jev (the automatic decider) approving gates (F22); notifications for gate waits and escalations, including the GitHub comment (F18).
5. UI check gates and evidence (F21). The approval-record store and grant channel (F7.5) and F5.6's schemas, event table and paused-state module.
6. Lead-decided decision blocks (no `agent-team decide`) and the Release team stage itself beyond the `runReleaseStage` switch.
