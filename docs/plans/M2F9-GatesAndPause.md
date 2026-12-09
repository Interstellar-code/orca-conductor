# M2 F9: Gates, rework limit, escalation, pause
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: A gate block holds an item until the owner decides; a gate timeout escalates the item and never approves it, and Plan approval can be switched off while the Release gate cannot.
G2: Rework is counted per link; past the limit the item escalates, and Retry adds exactly one round and says so ("Round 3, one past the limit").
G3: The liveness pass escalates an item that sits too long in one stage, once, without stopping the team.
G4: Pausing the factory starts nothing new (stages and the intake sweep wait), lets running teams finish their stage, and resuming releases what was held, oldest first.
G5: Every gate, escalation, retry, hold and pause change writes an event with item id and project id, and the worker serves the data the Factory screens read for these states.

## Overview

Roadmap context: F9, milestone M2 (Dec 14 to 15). Umbrella: [M2-FirstItemShips.md](./M2-FirstItemShips.md), section 4 "F9" and section 3 rows 3.1 (Pause factory), 3.3 (approval gate and its timeout), 3.5 (Retry past the limit) and 3.8 (Gates and guardrails). Depends on F8 (workstream engine, which F9 hooks into), F5.6 (item, event and `factory.json` contracts) and F7.5 ([shared approval contract](./shared-approval-contract.md): who may approve). Unblocks F10 (Approvals queue: its cards, "why" text and actions call what F9 builds). Related: [M2F5.5-PlanTemplate.md](./M2F5.5-PlanTemplate.md) for the plan format.

Owns rows: 3.1 "Running / Paused badge, Pause factory / Resume ... The intake sweep waits too"; 3.3 "Approval gate: who and a timeout, with approved and changes links" and "Links: ... rework loops 'up to 2 rounds' ... counting"; 3.5 "Retry past the limit" and the "why text" half of the card row; 3.8 "Gates and guardrails" (stall-watch limit waits for F17).

Code reality (checked against `/tmp/main-ref`, 0.9.0): `src/shared/work-items.ts` has the statuses `open | working | waiting | needs | escalated | shipped | ended` and `WorkItemVisit` (`workstream`, `stage`, `at`, `leftAt`, `runId`, `note`); `WorkItems` (`src/worker/work-items.ts`) can only `create` and `setStage`; `FactoryEvent` has `itemId`/`runId` but no project id; `FactorySettingsSchema` (`src/shared/factory-settings.ts`) is still `{ version: 1 }`. Nothing counts rounds yet (`Run.round` and `MAX_NUDGES = 3` in `src/shared/collab.ts` are the team-internal round and nudge limits, a different thing). The worker has two timers: a 30 s run sweep (`startSweep`, `src/worker/collab.ts:953`) and a 120 s liveness pass in `src/worker/main.ts:237` that ends orphaned runs and archives. F9 adds the item-level pass to the second. The project folder is `.conductor/` (the umbrella text says `.agents/`; main moved): settings are `.conductor/factory.json`, flows `.conductor/workstreams/<name>.flow.json`.

No UI task: the screens (Factory board, Approvals, Settings, header) are M3 and M4. F9 serves everything they read and carries out every action they call through the worker API and `orca-conductor`. Nothing under `src/ui/` or `docs/designs/` changes.

Screens this plan makes drawable (all in `docs/designs/project/Factory.dc.html`):

- Header on every tab: "Factory paused." banner with "Nothing new starts; running teams finish their stage." and a Resume button; the toggle label "Pause factory" / "Resume factory".
- Inbox tab: sweep line "Intake sweep in 4 min" becomes "Intake sweep paused", with the reason "The factory is paused, so the sweep waits." beside the "Run sweep now" button. List "Waiting for the next sweep".
- Approvals tab: Plan gate card ("Development › Plan approval", "waiting 2 h"); Escalation card ("▲ Escalated", "2 failed rounds · escalated 3 h ago", "Retry limit: 2 rounds, both used. Retry on Opus adds a third round. Take over stops the run and gives you its worktree."), the counts "Waiting on you".
- Run report header for a retried run: "Round 3, one past the limit" versus "Round 2 of 2".
- Activity tab: "Escalated #46 to you", "qa-live failed 2 rounds, the retry limit".
- Settings › Gates and guardrails: Plan approval switch, Merge and release (always on), Rework limit per stage stepper (1 to 5, default 2, "Rounds a stage may be sent back before it escalates to you"), Escalate after (4 h, "Time an item may sit in one stage."), One item per worktree (always on).
- Flow editor gate block: "who" ("You") and timeout ("1 day"); links approved, changes, rework "up to 2 rounds".

## Requirements

1. A gate has these states: `waiting` (item status `needs`), `approved`, `sent-back`, `escalated` (item status `escalated`, still at the gate), and `skipped` (Plan approval switched off). A waiting gate records when it started waiting; the item status is `needs` so the Approvals count includes it.
2. A gate timeout (block setting `timeoutHours`, default 24 for "1 day") is checked on the liveness pass. When it passes, the item becomes `escalated` at the same gate with an escalation record and event; the gate is not approved, skipped or left. The owner can still approve or send back later.
3. Plan approval can be switched off in `factory.json`; then a plan gate is skipped with an event naming the setting. The Release gate and every non-plan gate ignore that switch; the worker never approves or skips them by setting or by time.
4. Approve and send back at a gate need an authenticated owner decision under the shared approval contract (grant from the panel or `orca-conductor` in the owner's shell; never `agent-team`). Send back carries a note and follows the gate's `changes` link.
5. Rework counts per link: how often an item has been moved along each loop link (a `rework` or `changes` link, or a yes/no link whose target is an earlier stage). The limit is the link's own `max`, else `gates.reworkLimit` (1 to 5, default 2). A link may be followed while the stage's next round would not pass the limit; at the limit the engine does not follow it but escalates the item with the reason ("qa-live failed 2 rounds, the retry limit"). Machine-driven loops (decision, command or exit-check failures) are limited; the owner's own send-back at a gate is counted and shown but never blocked.
6. Retry on a rework-limit escalation raises that link's allowance by one, follows the link at once (the next round), and records "Round 3, one past the limit". Retry is a worker operation; F10 puts the button on it. It runs on the same model in M2.
7. Escalate after (`gates.escalateAfterHours`, default 4, integer 1 to 168): on the liveness pass an item in a non-gate stage visit whose clock exceeds the limit becomes `escalated` once. The team is not stopped. The stall-watch limit ("after 2 nudges") is F17's; the three limits are first wins because an escalated item is skipped by every later check.
8. Pause: `factory.json` `paused: true`. While paused no team stage run starts, no decision or command block begins, and the intake sweep claims nothing; running teams finish their stage and its exit check; gates already waiting stay open and can be decided; the decision is recorded but the next stage is held. Resume releases held items oldest first. A held item shows a reason, not a failure.
9. The intake sweep and the `factory pending` / `intake pending` prechecks read the pause: a paused sweep returns "The factory is paused, so the sweep waits." and claims no issue or request; the precheck exits non-zero (no work), so the automation does not run an agent. Labelled issues and manual requests stay as they are and are taken by the first sweep after resume.
10. While paused, the liveness pass raises no escalation or gate timeout. On resume every unfinished item of the project starts a fresh clock for these timers.
11. Events (item id and project id on each): `gate-waiting`, `gate-approved`, `gate-sent-back`, `gate-skipped`, `escalated`, `retry`, `held`, `factory-paused`, `factory-resumed`. Duplicate passes and repeated calls write one event per state change.
12. The worker serves: per item the gate or escalation record with a `why` text; per link rounds used, limit, allowance and next round, with `pastLimit`; per project a status (`paused`, `pausedSince`, held item count, sweep line state) and resolved gate settings. `orca-conductor factory pause | resume | status` and matching `api` calls exist.

## Decisions

1. Round counting: a "round" is a run of a stage for an item. A link may be followed `limit - 1` times (limit 2 means two rounds in all: the first, and one rework), plus the Retry allowance. Rationale: the Approvals card reads "Round 2 of 2" after "2 failed rounds", and Retry gives "Round 3, one past the limit". The settings caption "Rounds a stage may be sent back" is loose wording for the same limit and F11 should word it "Rounds a stage may run".
   (applies to: 1, 5)
2. Counting is per link, stored on the visit that follows it: `WorkItemVisit.via` (link id, optional, null for legacy and first entries). Used rounds of a link is the count of visits with that `via`. This survives a restart, needs no extra counter, and a second item has its own count. The extra allowance is `WorkItem.guard.extraRounds[linkId]`.
   (applies to: 2, 5)
3. One new optional record on the item, `guard`, holds the F9 state: `escalation` (`kind` `gate-timeout | rework-limit | stage-time`, `reason`, `at`, `linkId`, `round`, `limit`), `held` (`reason`, `since`, `next`), `extraRounds`, `clockFrom`. Old items load with `guard: null`. Item `status` stays the source of the owner-facing state; `guard` explains it.
   (applies to: 2, 4)
4. Gate waiting is the current item visit at the gate block with status `needs`; timeout start is that visit's `at` or `guard.clockFrom`, whichever is later. A timed-out gate stays the current visit, so the Approvals card keeps its "waiting N h" counter.
   (applies to: 4, 6)
5. Escalation never kills work: it changes the item and writes the event; the engine does not start the next stage or follow a link for an `escalated` item. Owner resolution (F10 actions): approve (continue as if no limit fired), send back, take over (F10) or retry. For `stage-time` escalations, Retry means "keep waiting with a fresh clock" (it sets `clockFrom`).
   (applies to: 4, 5)
6. Pause is a `paused` boolean in `factory.json`, read from the project root checkout on every check (changes apply at once, as Settings says); no in-memory cache past one liveness pass. Pause and resume are written through the existing settings writer (`src/worker/factory-settings.ts`), only from the panel or the control CLI, never `agent-team`. They are not approvals and need no F7.5 record; the event records the actor.
   (applies to: 3, 8)
7. A held item keeps status `open` with `guard.held`; it does not appear in the Approvals count (nobody needs to act except by resuming). Alternative: `waiting`. Rejected because `waiting` means "waiting on checks".
   (applies to: 8)
8. The timer pass is added to the existing 120 s liveness pass (`src/worker/main.ts:237`), is idempotent (an item already `escalated` is skipped; each change is a compare-and-set under `work.lock`), and also runs once at worker start and right after resume. Granularity is about two minutes, which is enough for hours.
   (applies to: 6)
9. `.conductor/` paths throughout; settings and flows are read from the project root checkout (umbrella decision 5). The timeout, limits and "always on" facts are read from the item's project; the plan never reads the stage worktree's copy.
   (applies to: 3, 5)

## Design

### Gate states (applies to: 4, 5)

```mermaid
stateDiagram-v2
  [*] --> waiting: item enters gate block
  [*] --> skipped: plan gate, planApproval off
  waiting --> approved: owner approves
  waiting --> sent_back: owner sends back (changes link)
  waiting --> escalated: timeout passes
  escalated --> approved: owner approves
  escalated --> sent_back: owner sends back
  approved --> [*]: approved link (held if paused)
  sent_back --> [*]: changes link (counted, never blocked)
  skipped --> [*]: approved link
```

On entering a gate block, F8 calls `openGate(item, block)`: resolve the kind (`plan`, `release` or `other`, from the block's `gate` setting; unknown means `other`, always on); if kind is `plan` and `planApproval` is false, write `gate-skipped` and follow `approved`; else set status `needs`, write `gate-waiting` ("Development › Plan approval", item label) and stop. Approve and send back are `decideGate(itemId, decision, note, grant)`; the grant is checked by F7.5's verify (principal, authority, item scope, single use). A failed check changes nothing and returns a typed error with the F7.5 audit entry. Time never produces `approved`.

Item status needs per state: `waiting` is `needs`; `escalated` is `escalated`; `approved`/`sent-back` move the item on (`working`, or `open` plus `held` while paused); `skipped` moves on at once.

### Rework counting and Retry (applies to: 1, 5)

`reworkState(item, link, settings)` is pure and returns `{ used, limit, allowance, nextRound, pastLimit }`. `used` is visits with `via === link.id`; `limit` is `link.max ?? gates.reworkLimit`; `allowance` is `limit + extraRounds[link.id]`; `nextRound` is `used + 2`; `pastLimit` is `nextRound > limit`. The engine asks `canFollow(item, link)` before a machine-driven loop. Refused: `escalate(item, "rework-limit", reason)` with the item left at the stage whose run failed.

Retry on a rework-limit escalation: `retry(itemId)` increments `extraRounds[linkId]`, clears the escalation, follows the link, and the new visit gets `via` and the note "Round 3, one past the limit". The run header text comes from `{ round, limit }` on the item's run view: `round > limit` reads "Round N, one past the limit", else "Round N of L". F8 stores `round` on the run record; F9 adds the limit to the view. Escalation card text is data, not UI copy: `retry: { limit: 2, used: 2, nextRound: 3, pastLimit: true }` plus `why: "qa-live failed 2 rounds, the retry limit"`.

### Liveness pass (applies to: 6)

Each pass, per project that has items: read settings once; if `paused`, return. For each item not in a terminal status: current visit; if its block is a gate and the gate timeout is exceeded, `gate-timeout` escalation; else if the block is not a gate, status is `working` or `waiting`, and `now - max(visit.at, guard.clockFrom) > escalateAfterHours`, `stage-time` escalation. Each applies through one method (`WorkItems.patch`) that re-reads the item under the lock and does nothing if it already changed state. Resume sets `guard.clockFrom = now` for every unfinished item of the project and releases held items.

### Pause (applies to: 5, 7)

Guards at the three start points: F8's stage start (team stage, decision, command begin), F6's sweep, and the pending precheck. `startAllowed(projectPath)` is the one shared function reading `factory.json`. Held items get `guard.held = { reason: "paused", since, next }` and one `held` event. Resume writes `factory-resumed`, then releases held items in order of `since`, calling F8's start once each (F8's one-item-per-workstream rule still applies). The sweep status text is exactly the design's strings: "Intake sweep paused" and "The factory is paused, so the sweep waits."

### Events (applies to: 2, 4)

All use `EventLog.append` (`src/worker/event-log.ts:40`) with `itemId`, and a `projectId` field added to events if F5.6 has not added it (task 2 checks). `actor` is `conductor` for timer and engine events, `user` for owner actions. Kinds: `conductor` for engine and timer events, `you` for owner actions.

| action | kind | text example | meta |
| --- | --- | --- | --- |
| `gate-waiting` | conductor | "#52 waits at Plan approval" | "Development › Plan approval" |
| `gate-approved` | you | "You approved #52 at Plan approval" | note |
| `gate-sent-back` | you | "You sent #52 back to Planning" | note, round |
| `gate-skipped` | conductor | "Plan approval is off, #52 went on" | "factory.json gates.planApproval" |
| `escalated` | conductor | "Escalated #46 to you" | "qa-live failed 2 rounds, the retry limit" |
| `retry` | you | "Retry: #46 runs round 3, one past the limit of 2" | link |
| `held` | conductor | "#47 is held: the factory is paused" | stage it would start |
| `factory-paused`, `factory-resumed` | you | "Factory paused" / "Factory resumed" | held count |

### API and CLI (applies to: 8)

Typed `api.*` handlers in `src/worker/api.ts` with views in `src/shared/views.ts`: `factoryStatus(projectId)`, `setPaused(projectId, paused)`, and gate actions `gateDecide`, `retry` that F10 calls. `orca-conductor factory pause|resume|status [--project <id>]` in `src/worker/client.ts`. Items served by the existing item endpoints carry `guard` projected as `{ gate, escalation, held, rework }`. Run `codegraph impact` on `src/shared/views.ts` before changing it.

## Constraints

1. Update items only through `WorkItems` methods under `work.lock`; update runs through `Store.mutate`. Keep shared logic (`src/shared/gates.ts`) free of Orca, files and the clock (inject `now`).
2. Validate new `factory.json` keys with the Zod schema in `src/shared/factory-settings.ts` (F5.6 owns the schema; F9 adds only what F5.6 lacks and keeps all keys optional with defaults). Reject unknown values with the field named, never fall back silently.
3. Old items, events and settings files load unchanged (`guard: null`, `via` absent, `paused` false).
4. Preserve distinct failures: a failed approval check, a lock timeout and a settings read error are different typed errors, none turned into success. The pass logs and goes on after one item's failure.
5. Agent-facing text lives in `src/shared/prompt.ts`; F9 adds no UI copy. Do not hand-edit `dist/`. Tests beside suites, injected fake Orca and a fake clock.

## Risks

K1 — a timer or a default path approves a gate by accident (the owner decision "nothing is approved by time") — level 4 — guard: no code path calls the approve transition without a verified grant; a test advances the clock 10 days past the timeout and asserts the item is still `escalated` at the same gate — task 4
K2 — the liveness pass escalates the same item every two minutes or races a human decision — level 3 — guard: compare-and-set under `work.lock`, skip `escalated` and gate-decided items, one event per state change; a double-pass test — task 6
K3 — rework counting breaks across a restart or on items written before F9 — level 3 — guard: counts derive from stored `via`, legacy visits count as zero, normalization test with an old item file — task 2
K4 — pause leaves a half-started item (worktree made, no run) or a lost hand-off — level 3 — guard: the guard sits before any side effect in the stage start; resume re-enters the same start function; tested with pause mid-stage — task 5
K5 — F8 and F6 modules change shape before this plan builds, so the hook points (stage start, link follow, gate entry, sweep) move — level 2 — guard: tasks 5 and 7 re-read the merged F8/F6 code first and keep the hook points as small named calls — phase 1
K6 — resume floods the machine with held starts — level 2 — guard: release oldest first through F8's one-item-per-workstream rule — task 5

## Open Questions

Q1 — Is "rework limit 2" two rounds in all (design card: "Round 2 of 2") or two send-backs (Settings caption "Rounds a stage may be sent back")? — blocks: none — pick: two rounds in all, the card's reading; F11 rewords the caption
Q2 — Should the owner's own "send back" at a gate be limited like machine loops? — blocks: none — pick: no, count and show it but never block it; an escalation to the owner about the owner is circular
Q3 — Which field names does F5.6 give the gate block (`kind`, `timeoutHours`, "who") and `factory.json` `gates`? — blocks: none — pick: `gate: "plan" | "release" | "other"` and `timeoutHours` on the block, `planApproval`, `reworkLimit`, `escalateAfterHours` under `gates`; align with F5.6 before task 3 starts
Q4 — What is the exact F7.5 scope for a gate decision (item id, gate block, visit start)? — blocks: none — pick: scope `{ repo: projectId, itemId, block }` with the visit's `at` as the digest input, so a stale grant cannot approve a later visit
Q5 — Should a held item use status `open` plus `guard.held`, or a new `paused` status? — blocks: none — pick: `open` plus `guard.held`, no new status
Q6 — Does a paused factory also stop the 30 s team-run sweep (`startSweep`)? — blocks: none — pick: no; running teams finish their stage, only item-level starts and intake wait
Q7 — Is the gate timeout per block only, or also a `factory.json` default? — blocks: none — pick: per block with a 24 h default when absent

## Tasks

### 1. Pure gate, rework and timer rules
- Role: `builder-core`
- After: none
- Files: `src/shared/gates.ts`, `tests/gates.test.ts`
- Detail: Exports `resolveGateSettings` (defaults and ranges: `planApproval` true, `reworkLimit` 2 in 1..5, `escalateAfterHours` 4 in 1..168), `gateKind`, `reworkState`, `canFollow`, `gateTimedOut`, `stageTimedOut`, `escalationWhy`, `roundLabel`. All take `now` and records as arguments. Use the states and formulas in Design.
- Done when: `npm test -- tests/gates.test.ts` and `npm run typecheck` pass. Tests: limit 2 allows one rework then refuses; allowance +1 allows a third round and `pastLimit` is true; limit 1 refuses the first loop; per link counts independent; legacy visits count as zero; release gate ignores `planApproval: false`; timeouts at the boundary; paused clock floor; `roundLabel` yields "Round 3, one past the limit" and "Round 2 of 2".

### 2. Item `guard`, visit `via`, event project id
- Role: `builder-core`
- After: none
- Files: `src/shared/work-items.ts`, `src/worker/work-items.ts`, `src/worker/event-log.ts`, `tests/work-items.test.ts`, `tests/event-log.test.ts`
- Detail: Add optional `via` to `WorkItemVisit`, optional `guard` to `WorkItem`, and `projectId` to events if F5.6 did not (`parseEventLine`, `normalizeEventInput`). Add `SetWorkItemStageInput.via`. Add `WorkItems.patch(id, fn, now)`: re-read under `work.lock`, apply a pure function, write only when it returns a changed item. Run `codegraph impact` on `WorkItem` and report callers.
- Done when: `npm test -- tests/work-items.test.ts tests/event-log.test.ts` and `npm run typecheck` pass; an item file written before F9 loads with `guard: null` and no `via`, and round-trips unchanged; two concurrent `patch` calls apply once each in order.

### 3. Factory settings: gates and pause
- Role: `builder-core`
- After: 1
- Files: `src/shared/factory-settings.ts`, `src/worker/factory-settings.ts`, `tests/factory-settings.test.ts`
- Detail: Add only the `paused` and `gates` keys F5.6 lacks (see Q3), all optional. Add `setPaused(root, paused)` through the existing atomic writer and `startAllowed(root)` reading from the project root checkout.
- Done when: `npm test -- tests/factory-settings.test.ts` and `npm run typecheck` pass; defaults apply with no file; out-of-range `reworkLimit` 6 and `escalateAfterHours` 0 are refused naming the field; `setPaused` round-trips and leaves other keys intact.

### 4. Gate service
- Role: `builder-core`
- After: 1, 2, 3
- Files: `src/worker/gates.ts`, `tests/gates-service.test.ts`
- Detail: `openGate`, `decideGate` (approve, send back with note; F7.5 grant verified), `escalate`, `retry`, all on `WorkItems.patch` and `EventLog.append`, with the event table in Design. Inject items, event log, settings reader, approvals verifier and clock.
- Done when: `npm test -- tests/gates-service.test.ts` and `npm run typecheck` pass. Tests: waiting sets `needs` and one `gate-waiting`; plan gate skipped when off, release gate never; approve with a refused grant changes nothing; a clock moved 10 days after the timeout leaves the item `escalated` at the same gate and not approved; approving an escalated gate continues; retry raises the allowance once and writes "round 3, one past the limit"; repeated retry on a cleared escalation is refused.

### 5. Engine hooks: link counting, gates, held starts
- Role: `builder-core`
- After: 4
- Files: `src/worker/engine.ts`, `tests/engine-guards.test.ts`
- Detail: `src/worker/engine.ts` stands for F8's engine module; re-read what F8 merged and use its real path and function names. Add: gate block entry calls `openGate`; machine-driven loop links call `canFollow` before following and set `via` on the new visit; an escalated item is not advanced; every stage start checks `startAllowed` first and holds the item with `guard.held` and one `held` event; `releaseHeld(project)` starts held items oldest first.
- Done when: `npm test -- tests/engine-guards.test.ts` and `npm run typecheck` pass. Tests: a command check that fails twice escalates on the second failure and leaves the item at the failing stage; pause before a stage start holds with no worktree created; pause mid-stage lets the stage finish and holds the next; resume releases oldest first one per workstream.

### 6. Liveness pass: gate timeout and stage time
- Role: `builder-core`
- After: 4
- Files: `src/worker/main.ts`, `tests/liveness-gates.test.ts`
- Detail: Call `gatePass(now)` from the 120 s liveness interval (`src/worker/main.ts:237`), once at start and after resume; log a failure per item and go on. Skip a paused project entirely.
- Done when: `npm test -- tests/liveness-gates.test.ts` and `npm run typecheck` pass. Tests: a 5 h stage escalates once with `stage-time`, a second pass writes nothing; a gate past `timeoutHours` escalates and stays; nothing fires while paused; after resume the clock restarts (no escalation on the first pass); an item decided by the owner during the pass is not escalated.

### 7. Intake sweep and prechecks wait while paused
- Role: `builder-core`
- After: 3
- Files: `src/worker/intake.ts`, `tests/intake-pause.test.ts`
- Detail: `src/worker/intake.ts` stands for F6's sweep and pending modules; use their real paths. The sweep returns the reason "The factory is paused, so the sweep waits." and claims nothing; `intake pending` and `factory pending` exit non-zero while paused; manual `intake add` still records a request but nothing routes or starts it.
- Done when: `npm test -- tests/intake-pause.test.ts` and `npm run typecheck` pass; with `paused: true` a labelled issue and a manual request stay unclaimed after a sweep and are claimed by the first sweep after resume.

### 8. Pause and gate API, CLI and views
- Role: `builder-core`
- After: 4, 5, 6, 7
- Files: `src/worker/api.ts`, `src/shared/views.ts`, `src/worker/client.ts`, `tests/client.test.ts`, `tests/factory-api.test.ts`
- Detail: `factoryStatus`, `setPaused`, `gateDecide`, `retry` and the item `guard` projection (Design, API and CLI). Add `orca-conductor factory pause|resume|status` to `VALUED`/help. `setPaused` writes `factory-paused`/`factory-resumed`, then on resume stamps `clockFrom` and calls `releaseHeld`. Run `codegraph impact` on `src/shared/views.ts` first.
- Done when: `npm test -- tests/client.test.ts tests/factory-api.test.ts` and `npm run typecheck` pass; `factoryStatus` returns `paused`, `pausedSince`, held count and the sweep line "Intake sweep paused"; escalated item view carries `retry: { limit, used, nextRound, pastLimit }` and `why`.

### 9. Flow test: both presets' gate paths with a fake Orca
- Role: `builder-tests-docs`
- After: 5, 6, 7, 8
- Files: `tests/factory-gates.test.ts`
- Detail: Fake Orca, fake clock, temp storage cleaned after. Scenarios: Development plan gate waits then approves; Plan approval off skips; Release gate timeout escalates and never approves; Support e2e check fails twice, escalates, Retry runs round 3; pause then resume with a held item and a paused sweep; every scenario asserts the events in the table with `itemId` and `projectId`.
- Done when: `npm test -- tests/factory-gates.test.ts` passes and `npm test` shows no new failures.

### 10. Document gates, limits and pause
- Role: `builder-tests-docs`
- After: 8
- Files: `README.md`
- Detail: A short section under the factory docs: the gate states, that a timeout escalates and never approves, the rework limit meaning (rounds in all) and Retry, Escalate after, pause and resume (`orca-conductor factory pause|resume|status`), and the `gates` keys in `.conductor/factory.json`. Say stall watch waits for F17.
- Done when: `rg -n "factory pause" README.md` and `rg -n "never approves" README.md` each find the new text.

### 11. Review
- Role: `reviewer`
- After: 9, 10
- Files: none
- Done when: a written verdict names each goal G1 to G5 as met or not with evidence, and checks that no code path approves by time, that every start point checks pause, and that nothing outside this plan's Files changed.

## Acceptance

1. Settings › Gates and guardrails can be drawn and saved: `planApproval` (default on), `reworkLimit` (1 to 5, default 2), `escalateAfterHours` (default 4); Merge and release and One item per worktree are served as always on; a change applies on the next check with no restart.
2. A Development item reaching the Plan approval gate is `needs`, shows "Development › Plan approval" and its wait time, and one `gate-waiting` event exists; with Plan approval off the same item goes on with a `gate-skipped` event; the Release gate waits either way.
3. After `timeoutHours` the gate item is `escalated` at the same gate with an `escalated` event; the owner can still approve or send back; no approval event exists unless the owner granted one.
4. A command or exit check failing a stage twice with limit 2 escalates the item; the card data reads "2 failed rounds", `why` "qa-live failed 2 rounds, the retry limit", `retry.pastLimit` false, and the text "Retry limit: 2 rounds, both used. Retry adds a third round" is derivable from `{ limit, used, nextRound }`.
5. Retry runs round 3 with the header "Round 3, one past the limit" and an event saying so; a second loop failure after that escalates again; Take over is untouched (F10).
6. An item over `escalateAfterHours` in one stage is `escalated` once with `stage-time`, the team keeps running, and the next stage does not start until the owner acts.
7. Pause factory: the status shows "Factory paused" data and "Intake sweep paused" with "The factory is paused, so the sweep waits."; running teams finish their stage; no new stage, decision or command starts; labelled issues stay unclaimed; the precheck exits non-zero; Resume releases held items oldest first.
8. The Activity tab can list `gate-waiting`, `gate-approved`, `gate-sent-back`, `gate-skipped`, `escalated`, `retry`, `held`, `factory-paused`, `factory-resumed`, each with item id and project id.
9. Old items and settings load; `npm run typecheck` and `npm test` pass.

## Gates

1. `npm test -- tests/gates.test.ts tests/gates-service.test.ts tests/factory-gates.test.ts` passes, including the 10-day clock test showing a timed-out gate is escalated and never approved, and the plan-approval-off and release-always-on cases. (proves: G1)
2. `npm test -- tests/gates.test.ts tests/engine-guards.test.ts tests/factory-gates.test.ts` passes, covering per-link counts, escalation at the limit, Retry round 3 with `roundLabel` "Round 3, one past the limit". (proves: G2)
3. `npm test -- tests/liveness-gates.test.ts` passes: one escalation per item, idempotent second pass, nothing while paused. (proves: G3)
4. `npm test -- tests/engine-guards.test.ts tests/intake-pause.test.ts tests/factory-settings.test.ts` passes: held starts, waiting sweep, precheck exit, resume order. (proves: G4)
5. `npm test -- tests/event-log.test.ts tests/factory-api.test.ts tests/client.test.ts` passes, plus `rg -n "gate-waiting|gate-sent-back|factory-paused" src/worker` finds each writer and every call passes an item id and project id. (proves: G5)
6. `npm run typecheck`, `npm test`, `npm run build`, `node scripts/fork-inventory-check.mjs` all pass, run once by the lead after the review task, with `dist/` regenerated by the build. (proves: G1, G2, G3, G4, G5)
7. Owner live check in Orca, not run by the team: pause the factory with a labelled issue waiting, see the sweep wait, resume and see it claimed. (proves: G4)

## Not in scope

1. Any UI: Factory header banner, Approvals cards, Settings screen, flow editor gate block, run header text (F11 to F13, M3 and M4). F9 serves their data.
2. Stall watch and its "after 2 nudges" limit, quiet hours, and per-workstream capacity (F17, M5).
3. Take over, Undo of the owner's last action, and the Approvals queue itself (F10); Retry on another model and fallback chains (F16, M5).
4. Jev (the automatic decider) approving gates (F22); notifications for gate waits and escalations, including the GitHub comment (F18).
5. UI check gates and evidence (F21). The authentication mechanism behind approval grants (F7.5).
6. Migrating existing items to carry `via` for past rounds.
