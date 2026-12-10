# M2 F8: Workstream engine and exit checks
Template: conductor-plan v1
Status: draft
Review: egm-required
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/plan-build.team.json

## Goal

G1: One pure transition function walks any flow file from Start to End by block type (never by workstream name) and returns the same next state, effects and events for the same input.
G2: A team stage starts its lead in one worktree per item from a worker-held brief carrying the factory mark (item, block, brief digest), built from the item and previous stage result; Build kickoff verifies the approved plan bytes and consumes the exact `plan` grant, carrying imported tasks and provenance into the run; the run records item, workstream, block, rework round and project.
G3: Exit checks (`checks`, `lead`, `checks-then-jev` with its fallback, `command`, `pr-checks`) turn a closed stage run into pass, fail or unclear, and a fail or a machine-driven `no` past the one rework limit escalates instead of looping.
G4: Decision blocks decide by their configured rule first (F7's evaluator) and by the point's fallback second; the owner can answer a decision; cross-workstream links, block removal (items go back to the Inbox), one item per workstream at a time (the oldest queued routed item starts first) and the Release gate's Approve ending the item as shipped all work.
G5: The command block runs a Settings-style command in the item's worktree in both modes and both failure modes, with a time limit that counts as unclear, records exit code and duration, and a run-mode "Stop and tell me" becomes an escalation the owner can Retry.
G6: `api.workstreams` and `orca-conductor workstreams show [<id>]` serve every flow with live counts per block, the flow problem list, "Running now" and which stages use which team; the run view and the runs list carry the factory link ("Where: Support › QA →"), the rework round and limit, and "waiting on checks".
G7: The Support and Development preset flows each walk a fixture item to the Release gate and, on Approve there, to shipped, with the events, statuses and run links the design shows, all on one engine tick; runs linked to an open item are never archived away.

## Overview

Roadmap context: F8 plus the F20 commands slice, milestone M2 (umbrella [M2-FirstItemShips.md](./M2-FirstItemShips.md), sections 3.3, 3.4, 3.6, 3.7 and 4 "F8" and "F20 slice"). Depends on F5.6 (flow schema, validator, `factory.json` sections, item `projectId`/`workspaceId`, writers), F5.7 (preset teams), F6/F7 (items, intake, routing), F7.5 (the `plan` and `gate` record kinds) and S0 (which automation events exist). Builds on [M2F5.5-PlanTemplate.md](./M2F5.5-PlanTemplate.md) for the plan check and the Build brief. Unblocks F9 (gates, pause, escalation policy), F10 (approvals queue) and the M3/M4 Workstreams screens, which only draw what this plan serves.

Owns rows (umbrella section 3): 3.1 "6 in flight" count and the item-state icons set by the engine; 3.3 Team stage, Exit check options, Decision (with the fallback table), Command block (both modes), Links and rework loops, cross-workstream hand-off, flow checks (served, not drawn), removing a block, display-mode live counts and "Running now", stage numbers on runs and the run view's factory line (X15); 3.4 "must run in M2"; 3.6 run linked to item and stage, one-offs told apart, "waiting on checks", runs of open items never archived away; 3.7 the F8 events. F8 alone applies accepted Retry state mutation; F9 owns Retry authorization, gate timeouts, Pause and the escalate-after clock; F10 owns the queue and its actions; F13, M3 and M4 own flow editing and screens.

Today the pieces exist but nothing joins them. A lead starts only through `api.start` (`src/worker/api.ts:322`) and asks the owner to confirm the brief, then calls `kickoff` (`kickoffTool`, `src/worker/collab.ts:1472`) which creates the run through `Store.create`. A run already carries `itemId` (`src/shared/collab.ts:197`) but nothing sets it. `WorkItems.setStage` (`src/worker/work-items.ts`) and `EventLog` have no caller. The 30-second sweep (`startSweep`, `src/worker/collab.ts:954`) reconciles members only. F8 adds the layer that moves an item through a flow: a pure `step` function in `src/shared/engine.ts` and a worker driver in `src/worker/engine.ts` that applies its effects through the existing Store, adapter and item/event writers.

Screens this plan serves (Factory.dc.html, Workstreams tab; `WorkstreamFlow.js`): workstream tabs (Development, Support, Docs) and their summary line "4 stages · 1 decision · 1 command · 2 gates · 3 items in flight"; blocks with a stage number, team, skills, exit line ("checks pass", "team lead decides", "checks, then Jev", "▷ release") and "2 reworks max" (`reworkMax`); live glow with "needs you", "working", "waiting", "escalated", "idle"; the "Running now" list (item, title, meta such as "working · EGM round 2 · 40 min", link to the run or the approval); the problem list ("nothing leads here", "it leads nowhere", "pick a team", "pick a decision point", "pick a command", "needs a yes and a no branch", "No path from Intake to an End block"); the Remove-block warning "It holds 2 items (#46, #51); they go back to the Inbox. Its links go too."; the Command panel ("What it does": "Run it, then go on" or "Check: yes or no"; "If it fails": "Stop and tell me" or "Warn and go on"; "Past this the run stops and counts as unclear."; "Last run"). The Decisions fallback column ("You pick in the Inbox", "Sent to you", "Team lead decides", "Escalate to you") comes from the same file.

## Requirements

1. A flow is read from the project root checkout (`.conductor/workstreams/<id>.flow.json`, `.conductor/factory.json`, through F5.6's flow store and project selector `{ projectId?, workspacePath? }`), never from a stage worktree. A missing or invalid flow, or a real flow problem, refuses to start the item and escalates it (`awaiting.kind: "escalation"`) with the validator's text. A real flow problem is any F5.6 validator problem on the block the item is about to enter (for example "pick a team", "pick a command", `exit command "release" is not defined`) or the flow-level "No path from Intake to an End block"; problems on blocks the item never reaches (Docs' `links` command while Development runs) never escalate it.
2. `step(flows, state, input)` in `src/shared/engine.ts` is pure (no Orca, no clock, no disk): it takes the loaded flows, an item's `ItemFlow` (F5.6) and one input, and returns the new `ItemFlow`, the effects to apply, the events to write and the item status. It treats block kinds `start`, `team`, `decision`, `gate`, `command` and `end` generically.
3. A team-stage effect starts one stage: one worktree per item (created at the first stage, reused later), a brief built from the item and previous stage result with the stage's skills named, held by the worker and marked `factory: { itemId, blockId, briefDigest }` on `PendingLaunch`, and the stage's team file as the lead's team. For Build after a Plan gate, the worker-held pending launch durably carries the imported tasks, repo, canonical plan path, phase, digest and exact approvalId. StageRunner does not consume the grant; worker kickoff verifies current bytes and consumes that exact F7.5 grant before creating the run and its imported task board. Missing, changed or replayed authorization fails closed. A same-visit retry may instead use the prior successful Build's durable authorization only for identical provenance and bytes.
   A skipped Plan gate carries a durable worker-only skipped outcome with the same validated imported board and provenance into kickoff, without a grant. A signed worker-held factory discriminator is checked before agent arguments; an approved visit always requires its exact approvalId. Existing non-factory one-off confirmation remains unchanged.
   The registered kickoff input permits omitted confirmation text for authenticated worker-issued factory authority or a valid matching ordinary plan grant. Ordinary no-grant starts require a real matching owner quote; factory gate grants cannot authorize ordinary kickoff. Invalid factory authority fails closed, never falls through, and agent arguments cannot replace the persisted board or authority. Non-Plan team stages use the ordinary worker-held factory binding without Plan provenance.
4. The run created at kickoff records `itemId`, `workstream`, `block`, `reworkRound` (the qualified workstream/block try) and `projectId`; a run without `itemId` is a one-off and is not counted as in flight.
5. When a stage run closes, evaluate `exit.by`: `checks`, `lead`, `checks-then-jev`, `command` or `pr-checks`. For `checks-then-jev`, definite checks fail means bounded same-stage rework, checks pass means progress, and only unclear consults the configured Stage exit fallback while Jev is off. A lead's done cannot override a definite failure. Other unclear results use the applicable Stage exit or Command check fallback.
6. `pr-checks` ("PR open and checks pass") shows the item as `waiting` ("waiting on checks") until the checks settle; where S0 says `ci_passed` and `pr_merged` events fire the hand-off follows them, otherwise the engine tick polls.
7. A decision block with a `rule` (F5.6) is answered by F7's `evaluateDecisionRule`; the answer `undecided`, or a block with no `rule`, goes to the point's fallback from `decisions.<point>.fallback` (F5.6 keys `send-to-owner`, `team-lead`, `escalate`, `hold`; defaults in F5.6): `send-to-owner` parks the item as a decision card (`awaiting.kind: "decision"`, code `decision-sent-to-you`); `escalate` escalates; `hold` parks it quietly. Only Plan check stays in code (`validatePlan`). The owner answers a parked decision with the engine input `decision` (`by: "owner"`, yes or no); F10 adds the card. `team-lead` applies to the Stage exit check only. M2 does not support lead-decided decision blocks (`by: "lead"`, or a `team-lead` fallback on a decision point): the engine treats them as `send-to-owner` and says so in the reason; neither preset uses one. Jev stays off in M2.
8. One rework rule: counters and extra rounds are keyed by workstream and block. The limit is the entering link's `max`, else the block's `reworkMax`, else `gates.reworkLimit` (default 2); Retry never raises it (extra rounds are a count for display, served as `extra`). A machine loop past the limit escalates with its persisted qualified source and target edge, or explicit same-stage retry target, and writes one `escalated` event. F9 authorizes Retry; F8 alone applies the accepted mutation and authorizes exactly one start bypassing the machine check, including a held start; later failures check again. The owner's gate `changes` is counted and never blocked.
9. A cross-workstream link persists source, edge, destination and capacity wait while holding the source. It creates no destination visit or `conductor/handed-off` event until destination admission and move commit. Order competing work by entry-visit time then item ID; use handoff enqueue time when the target becomes free.
10. A block removed from a flow file sends each item it holds back to the Inbox (status `open`, `flow` set to null, the visit closed with a note, an event); the item keeps its worktree and its runs.
11. At most one item per workstream is in flight at a time in M2. A routed item with `flow: null` is queued by entry-visit time, then item ID; waiting handoffs compete using their enqueue time. Skip items with `flow.takenOver`. While paused no stage starts; Resume remains starting-blocked until held states and time floors are durably reconciled.
   F7's current entry receipt binds its stable route operation ID to the exact qualified entry visit, whose block is `target.block ??` the resolved flow's canonical Start ID, never a timestamp-only identity or null stage. Replay and acknowledge its audit before queue or engine admission. Gate, engine, command and intake reserve durable admission under F5.6's shared namespace work lock: Pause before reservation blocks it; Pause after permits that operation only. Recover open intents first; no host effect runs under the lock, and new admissions remain blocked throughout durable Resume.
   Persist handoff wait-for dependencies and detect capacity cycles deterministically. Escalate the oldest waiting item, breaking ties by item ID, with explicit owner Take over recovery; do not create a destination visit or release the source prematurely. A taken-over item no longer holds engine capacity.
12. The command block resolves its command by id from `factory.json` `commands` (F5.6: `id`, `name`, `line`, `timeoutMinutes`) or from the block's `oneOff` line, runs it in the item's worktree in a new Orca terminal and reads the exit code. Check mode: exit 0 follows `yes`, any other exit follows `no` (a try of the target block, under R8), a time-out is unclear (Command check fallback). Run mode: exit 0 goes on; a failure or time-out follows `onFail`, `stop` ("Stop and tell me": the item escalates with `code: "command-stopped"`; F10 shows it as an escalation card with Retry, which re-runs the command) or `warn` ("Warn and go on": a `command/warned` event and the next block). Events are `command/started`, `command/finished`, `command/timed-out`, `command/warned`.
13. `api.workstreams` (project selector, `allProjects` on reads) returns, per flow, F5.6's names: `id`, `name`, `color`, blocks with stage number, kind, `title`, team, skills, `exit: { by, command }`, `reworkMax` and live state (`working`, `waiting`, `needs`, `escalated`, `idle`) with item counts; the summary counts; the flow problem list; "Running now" rows; and, for every team file, the stages that use it. `orca-conductor workstreams show [<id>]` (`--json`, `--project <id|path>`, `--all-projects`) prints the same; F5.6 owns `list|check|presets|install`.
14. `Store.archiveEnded` never archives a closed run whose `itemId` belongs to an item that is not `shipped` or `ended`.
15. Every transition the engine causes writes the events in the ledger in Design (actions exactly as F5.6's table), each with `itemId`, `projectId`, `runId` when one exists and an `actor`; a refused or repeated effect writes nothing twice.
   Each engine state transition atomically persists its event outbox with stable cause IDs and original event timestamps. After releasing the item lock, replay mirrors entries through F5.6 `EventLog.appendOnce(operationId, event, at)` and acknowledges them; startup recovery drains pending mirrors before actionable ticks or grants. Host launch receipts do not substitute for this outbox.
16. Fixture Support and Development items reach Release and exercise approved shipping. For the Mac live exit, task 26 proves the running worker artifact comes from the intended main revision on that Mac, whose committed `unit`, `e2e` and verification-only `release` commands are resolved against the same project root; both flows check there and effective Plan approval is enabled. A real factory-labelled GitHub issue is swept and routed to Support; a real manual request is routed to Development. Both progress autonomously, with Development waiting at Plan for an authenticated owner decision and Build consuming that exact visit's grant, then visibly wait at Release. A skipped Plan visit is not live acceptance. Forced failures and shipping remain fixture checks.
   Select the live Support issue without a `ui` label or `src/ui/` file signal, and record Route=yes, Triage, Fix, successful e2e command, QA and the waiting Release visit. UI routing remains fixture coverage.
17. `RunView` and the runs list row carry the factory link for a run with `itemId`: the item id and title, the workstream name and block title ("Where: Support › QA →", linking to the Factory), the item label ("#142"), `reworkRound`, the base limit and the extra-round count, and `waiting on checks` while the item awaits `pr-checks`; a one-off run carries none of these.
18. The engine has one timer. Its tick rides the existing 30-second sweep; F9's liveness pass (`main.ts`) and every other periodic engine duty register on the engine tick (`engine.onTick`) and add no second interval.
19. Approve at the Release gate means the owner merged or released it themselves and marks the item `shipped`. Development's Release team stage (`rel`) runs only if `factory.json` `gates.runReleaseStage` is true (default false); with false, the gate's `approved` link ends the item as shipped (`conductor/shipped`) and `rel` is not entered. Support's gate `approved` leads to its End block, also shipped by the owner; the factory merges nothing.

## Decisions

1. Paths are `.conductor/`: flows in `.conductor/workstreams/<id>.flow.json`, settings in `.conductor/factory.json`, as README "Project files: `.conductor/`" and `AGENTS.md` set. The umbrella plan's `.agents/...` paths are superseded by `main` 0.9.0.
2. The run field for "round" is optional, 1-based `Run.reworkRound`, equal to the qualified workstream/block try, not `round`, which already means the team's review rounds. `workstream`, `block`, `reworkRound` and `projectId` are optional so legacy runs and archives load unchanged.
3. Engine state lives durably on the item, not the run, using F5.6's `ItemFlow` and its work-lock writers. The planned shared contract must retain qualified counters, retry target and one-start authorization, durable effects and Build import provenance through restart; extend that contract as needed rather than keeping these only in memory. Old items load with `flow` null.
4. The engine is pure plus a driver. `step` decides; the per-item driver persists state and effects before applying them through ports. Each effect has durable `effectId = <itemId>:<seq>:<n>`; identity alone does not prove host acceptance. Before replay, reconcile the identity against a durable host-correlatable launch receipt or host lookup for both stages and commands. If acceptance is established, adopt the original launch and persist its receipt; if non-acceptance is established, start once; if neither can be established, stop safely and escalate for owner resolution, never blindly relaunch. This is a required adapter/host contract, not a claim that today's host supports lookup.
5. Stage starts are worker-issued. Only worker code sets the factory mark and holds the brief. For an approved Plan visit, the pending Build launch durably carries imported tasks and exact `{ repo, canonicalPath, phase, digest, approvalId, visit }` provenance. StageRunner never consumes the grant. Worker kickoff verifies the brief and current plan bytes, then consumes the exact F7.5 plan grant and creates the run with imported tasks under a recoverable, idempotent kickoff transition. A same-visit retry is authorized only by a prior successfully started Build with identical provenance and current bytes; it does not consume again and changed bytes require a new approval. Other pending launches retain their existing confirmation path. F9 consumes non-plan gate grants as part of passage; F8 receives only its worker-only resolved transition.
6. The rework rule is F5.6's rule applied by F8: counters and extra rounds are keyed by qualified workstream/block; limit = entering link's `max`, else block `reworkMax`, else `gates.reworkLimit` (the base limit; extra rounds are counted for display only). F9 authorizes Retry but F8 alone mutates state, recording the qualified source/target edge or same-stage retry and a single start bypass, preserved across pause. The bypass is spent on that start; subsequent failures re-check. Owner gate `changes` is counted and never blocked.
7. Decision blocks use F7's configured rule. Support Route sends `ui` or `src/ui/` signals to UI and no signal to Triage. Plan check requires `validatePlan` and an `importPlan` result with required-passed review for Development; optional, missing or failed review cannot pass. It durably retains imported tasks and exact provenance for approval and kickoff. Undecided or a missing rule takes the fallback.
   Plan check outcomes: one selected candidate that fails template validation or required exact-byte review evidence takes `no` along the bounded rework edge, with importer diagnostics in the next Planning brief and no owner turn. Zero or multiple candidates are undecided and use the configured fallback. F5.7's Build team resolution is included in the Planning brief.
   Select candidate identity before validation among tracked changes plus nonignored untracked files under `docs/plans/`, excluding review and resolve files, relative to the durable item worktree's starting HEAD. Persist the unique selected path by Planning visit through retries and restart, including review-only repair. Import only Tasks-form plans with phase and entry omitted; phased plans take bounded rework with diagnostics. The imported canonical team source must equal the effective Build team's canonical source, not merely share its roles. Verify the same selected bytes before grant and kickoff.
   A rejected Build continuation is invalidated by the worker under lock. Obtain current exact reviewed provenance; if invalid, take bounded rework. Otherwise open a fresh waiting Plan visit. F9 and F10 act only on that current visit and its fresh approval, and kickoff happens once.
8. Exit-check semantics: `checks` is deterministic from the closed run (outcome `done`, every non-dropped board task `done`, ended by the lead, not `lead-gone`/`replaced`); `lead` reads the lead's close (`outcomeBy: "lead"`, outcome `done` passes, `partial`/`failed`/`cancelled` fails). For `checks-then-jev`, checks fail routes to bounded rework, pass progresses, and unclear alone invokes the configured `exit` fallback while Jev is off. Follow `supersededBy` to the last stage run. The `team-lead` fallback exists for stage exit only.
9. Commands are read from the project root checkout only, never from the item's worktree, so a PR cannot change what the factory runs. Execute the exact multiline text verbatim in an isolated shell invocation; an outer wrapper captures its exit status and separately prints `[conductor:cmd:<token>] exit <n>`. The driver reads it from the terminal on the tick. No marker by the time limit is unclear. A `oneOff` line in a block is allowed because F5.6's schema allows it, and is logged in `command/started`. A run-mode "Stop and tell me" is an escalation (`command-stopped`) the owner can Retry, not a silent `needs` (X8).
10. One engine tick (F8-b). The tick is called from the existing 30-second sweep (`startSweep`, optional `onTick`); it polls commands and PR checks, notices closed runs the status listener missed, detects a lead that ended before kickoff, reconciles removed blocks and starts the oldest queued item per workstream (F7-b). F9's liveness pass and gate clocks register on `engine.onTick(name, fn)` (a handler may skip ticks to keep its own 120-second cadence); no second timer is created. The `ci_passed`/`pr_merged` hand-off is added only for the events S0 confirms.
11. Block removal and flow edits are reconciled by the driver (on each tick and when F5.6's reader reports a changed flow file): items on a removed block go back to the Inbox; their runs are not stopped. F7's "already routed" guard reads `flow` (F5.6 handshake), so a returned item can be routed again.
12. The F20 slice stays minimal: no "Run command" button, no "Jev reads the output", no result-file protocol, no Settings screen.
13. Release gate semantics (F10-a): Approve means "I merged or released it myself". The engine reads `gates.runReleaseStage` (default false); with false, a release-purpose gate's `approved` link to a team stage ends the item `shipped` and skips that stage; with true, the Release team stage runs and its `command` exit (`release`) applies. Support's gate leads to its End block and ends the item shipped. Nothing the factory does merges or releases.
   The shortcut applies only when the approved target is a team stage; a custom Release gate targeting another block follows its configured edge. When enabled Release resolves to F5.7's delegation preset, the worker starts delegation and durably registers its first run and item/visit link, observes its natural close, then evaluates the committed `release` command. The factory-issued brief overrides the preset: verify and report the owner's release, never bump, tag, push or publish. The committed release exit command verifies rather than performs release. It never uses team kickoff for delegation.
14. The run view's factory line and "waiting on checks" are served by F8 (X15): fields on `RunView` and the runs list row. The panel drawing is M3/M4 and the design canvas is unchanged; this plan has no UI task.
## Design

### Engine shape (applies to: 3, 6, 10)

```ts
// src/shared/engine.ts  (ItemFlow, ItemAwaiting, StageResult come from F5.6)
export type EngineInput =
  | { type: "enter"; workstream: string; block: string; receiptId: string; at: string } // exact F7 entry identity
  | { type: "stage-closed"; effectId: string; visit: string; runId: string; outcome: RunOutcome | null; by: "lead" | "plugin" | null; endReason: EndReason | null; tasks: TaskFacts; note: string; at: string }
  | { type: "exit-result"; effectId: string; visit: string; result: "pass" | "fail" | "unclear"; detail: string }
  | { type: "decision"; answer: "yes" | "no" | null; by: "rule" | "fallback" | "owner"; detail: string }
  | { type: "command-result"; effectId: string; visit: string; exitCode: number | null; timedOut: boolean; durationMs: number }
  | { type: "checks-result"; effectId: string; visit: string; result: "pass" | "fail" | "pending"; detail: string }
  | { type: "gate-resolved"; decision: "approved" | "changes" | "skipped"; note: string; endHere?: boolean } // worker-only F9 transition, persisted across pause/recovery
  | { type: "retry"; authorizationId: string } // accepted F9 authorization; F8 applies once
  | { type: "block-removed"; block: string }  // a taken-over item keeps `flow.takenOver`, goes to the Inbox like any other and is not restarted
  | { type: "returned"; at: string };  // M4 F12.6 Return to factory: clears `flow.takenOver`, re-enters the current block without spending a try
export type Effect =
  | { id: string; type: "start-stage"; workstream: string; block: string; round: number; note: string }
  | { id: string; type: "evaluate-exit"; runId: string; how: ExitBy }
  | { id: string; type: "decide"; point: string | null; question: string; rule: DecisionRule | null }
  | { id: string; type: "run-command"; command: string; mode: "check" | "run"; timeoutMin: number }
  | { id: string; type: "park"; awaiting: Omit<ItemAwaiting, "at"> };
/** True when another item than `exceptItemId` is in flight in the workstream; a taken-over item is not in flight. */
export function workstreamBusy(workstream: string, items: readonly WorkItem[], exceptItemId?: string): boolean;
// Return to factory passes the locked project item snapshot and the returning item ID as exceptItemId.
export function step(flows: FlowSet, state: ItemFlow | null, input: EngineInput): { state: ItemFlow | null; effects: Effect[]; events: FactoryEventDraft[]; status: WorkItemStatus; visit: VisitChange | null };
```

`FlowSet` is the loaded, validated flows by id, so a `<workstream>/<block>` target resolves inside `step`. Timestamps come from the input or driver. Start follows `next`; team starts a stage and evaluates its closed run; decision and command follow their resolved links; gate parks and follows F9's worker-only `gate-resolved` transition. F9 persists whether the visit was approved, changed or skipped across pause and recovery; skipped follows the configured passage without pretending approval or inventing a grant. End ships. A release-purpose approved link to a team stage ends shipped when `gates.runReleaseStage` is false. Invalid or repeated inputs return the original state without effects. Gate cards use F9 `decideGate` with expected visit and action-specific input: approve supplies the exact F7.5 grant ID and, for Plan, canonical path, phase and digest; Send back supplies an authenticated owner action and note, not a grant. F7.5/F9 own the visit/approval-keyed recoverable transition, one work-lock owner and stable-ID durable audit outbox; F8 does not nest an EventLog lock. Terminal shipping is final; optional Release Undo reopens a fresh visit and cancels held continuation without changing used audit records, while Plan Undo revokes only an unconsumed grant and reopen/start are serialized.
For handoffs, persist the source, edge, destination and capacity wait; the source remains occupied until destination admission commits the move. Only that commit creates the destination visit and handed-off event. Resolve contention by entry-visit time and item ID, using handoff enqueue time for a waiting handoff.
Under the item lock accept an asynchronous stage, exit, command or PR-check result only if its originating effect ID and qualified visit both match the current pending effect; ignore stale results without transition or event, including after restart. Persist consumed Retry authorization IDs across restart. A qualified `command-stopped` Retry continues the same command once without altering team rework counters; pause holds its admission.

Tests must distinguish approved, changes and skipped worker resolutions, including pause and restart, and reject agent-originated gate resolutions. F9's owner grant and gate-transition contracts are prerequisites, not existing runtime capabilities.

### Rework, escalation, cross-flow, removal (applies to: 6)

`step` applies F5.6's rework rule using qualified workstream/block counters. A refused machine loop persists its qualified source and target edge, or an explicit same-stage target for a failed exit, with `rework-limit` escalation. F9 authenticates and authorizes Retry; F8 alone applies each accepted authorization once, increases the target's extra rounds and persists a one-start bypass. A held start retains that bypass until started; it never waives later failure checks. Gate `changes` increments the target counter without blocking. Reworked briefs carry the last failure and importer diagnostics. Cross-workstream moves obey the admission protocol above; `block-removed` returns the item to the Inbox with its runs and worktree intact.

### Exit checks (applies to: 4)

`src/shared/exit-checks.ts` holds pure evaluators (`checksPass`, `leadDecides`, `chainRuns`) returning pass, fail or unclear with detail. Unclear includes `lead-gone`, `replaced` without successor or an empty board. For `checks-then-jev`, definite pass progresses and definite fail reworks; only unclear consults the configured fallback. Command and PR checks use their worker ports; pending PR checks show waiting. F5.6's persisted `StageResult` carries nullable existing `RunOutcome`, note, nullable repo-relative planPath, files and nullable failure/diagnostic description; imported board and provenance remain worker-private.

### Decisions and fallbacks (applies to: 5, 14)

`src/shared/decision-fallbacks.ts` exports `effectiveFallback(point, settings)` on its own (M4 F13.5's role start reads it; nobody copies F5.6's defaults) and `resolveDecision(block, answer, settings)`: the effective fallback of a point is `decisions.<point>.fallback`, else F5.6's default for the point (`route`, `plancheck`, `docscheck`, `cmdcheck`, `uicheck` use `send-to-owner`; `exit` and `rolestart` use `team-lead`, `stuck` uses `escalate`, `inject` uses `hold`). Resolution uses F7's rule, the Plan check code rule, or fallback. `send-to-owner` parks a decision card; `escalate` parks escalation; `hold` parks quietly. Unsupported `team-lead` or `by: "lead"` on a decision block resolves to `send-to-owner` with that reason; Stage exit honors the lead's close. Every resolution writes `decision/decided` or `decision/sent-to-you`. The driver's `Decider` selects by Decision 7's path-based candidate set before validation, then invokes the real `validatePlan` and `importPlan` (`src/worker/plan-import.ts`). Rule decisions use F7 item facts.

For Development the import result must explicitly be required-passed, not optional or merely present. Persist its tasks and `{ repo, canonicalPath, phase, digest }` from the exact imported bytes alongside the Plan visit; the approved pending Build launch adds the exact approvalId. A restart must recover these values without re-importing changed bytes as though they were approved.
Use the real importer for this decision: a unique candidate rejected by template validation or required review takes `no` to bounded Planning rework with its diagnostics; optional, missing, failed or stale review is rejection, not undecided. No candidate or multiple candidates is undecided and invokes the configured fallback. Planning's brief includes the F5.7-resolved Build team.
The candidate baseline and retained visit selection are Decision 7's durable item-worktree starting HEAD comparison, not an attempt-local diff or validity filter. Pass no phase or entry to the genuine importer for Tasks form; reject Phases and mismatched canonical Build team identity to bounded rework even if roles match.

### Stage start, worktree and run link (applies to: 8, 11, 12)

The first stage creates and records an item worktree; later stages reuse it. `StageRunner` extracts the start logic of `api.start`, launches the resolved team lead with a worker-held marked brief and linked item metadata, and never consumes a plan grant. For an approved Plan visit its durable pending launch also holds the imported task board and exact repo, canonical path, phase, digest, visit and approvalId. Only worker kickoff verifies the brief and current plan bytes, consumes that exact grant through F7.5, and creates the run and imported board through a recoverable idempotent transition. Missing, revoked, replayed or mismatched grants refuse and escalate. A prior successful Build for the same visit and identical provenance authorizes a retry without a second consumption, but never changed bytes. The worker-only mark cannot be set by an agent or socket. The brief includes item details, previous result, skills, exit acceptance and the no-merge constraint; the factory prompt directs kickoff immediately despite the preset team's confirmation instruction. A lead that never kicks off escalates `lead-never-started`.
Before agent-supplied arguments, kickoff verifies the signed worker-held factory discriminator. For approved Plan, persist an intent containing exact approvalId, visit, provenance and reserved run ID before consumption. F7.5 binds terminal approval authority to that intent. On recovery, if the reserved run exists and matches the intent, adopt it without another consume or create even if plan bytes later changed. If absent, reread the exact bytes before creation; mismatch leaves the grant terminal and invokes rejected-continuation recovery. `Store.create` durably writes the full imported board and approval provenance in its first save, publishing to memory and watchers only after success; a failed save must not poison reserved-ID retry. An unrelated replay is refused. A skipped visit carries the same validated board and digest; verify current bytes and create that board without a grant. An approved outcome missing its grant cannot take the skip path.
For an ordinary factory team stage with no Plan visit, bind the worker-issued factory discriminator, brief and item/visit metadata without inventing Plan provenance. For enabled delegation Release, use the worker-owned delegation start and run registration path instead of kickoff, observe its natural close and evaluate the configured committed release command.

If Build continuation is rejected, invalidate it under the work lock, obtain current exact reviewed provenance and open a fresh waiting Plan visit, or take bounded rework if provenance is invalid. F9/F10 authorize only the current visit and its fresh approval; stale continuations cannot kick off.

### Commands, F20 slice (applies to: 7, 9)

`src/shared/command-block.ts` holds `commandOutcome(mode, onFail, exit)`, `wrapLine(line, token)`, the marker parser and time-limit rule. The wrapper passes the original text verbatim to an isolated shell and captures its status in the outer shell before printing the marker separately, including for comments, compound commands and nonzero exits. `src/worker/commands.ts` is independent of the engine and of work items: `CommandRunner.start({ path, commandId, projectRoot })` returns a handle and `poll` returns `{ exitCode, timedOut, durationMs }`, so M4 F13.5 can run a role-start check in a plain session. It invokes `adapter.runInTerminal(path, wrapped, title)`, reads the marker each tick, closes the terminal on every outcome (pass, fail, time limit, error) and returns `{ exitCode, timedOut, durationMs }`. Resolve commands from project-root `factory.json`; missing marker at the limit is unclear. Events are `command/started`, `command/finished`, `command/timed-out` and `command/warned`; stop escalates `command-stopped`, and Retry re-runs it.

### Events written (applies to: 10, 13, 15, 21)

Actions are exactly F5.6's "Event actions" table; this plan writes the rows below and no other. Each row is `kind/action`, written once per cause. F9 writes gate waiting, skipped, approved, sent back and held; F6/F7 write intake and routed events; F7.5 writes approval events.
The F8 state mutation and its outbox entries commit together under the one work lock owner. Each entry stores a stable cause operation ID, original event and timestamp; release the item lock before `FactoryWriter` mirrors it with F5.6's `EventLog.appendOnce`, whose persisted operation key is deduplicated under the log lock while preserving original month, positional IDs and cursors. Acknowledge only after append succeeds. Recovery replays unacknowledged entries before actionable ticks or grants, including a crash before append or after append before acknowledgement; neither loses nor duplicates an event.
Use F5.6's lock-protected `WorkItems.setFlowState` for state transitions and its `EventLog.appendOnce` for the mirror; F8 owns only `attachRun` and `returnToInbox` additions.

| Event | When | actor | data |
| --- | --- | --- | --- |
| `conductor/stage-started` | a stage's lead is launched ("Stage Fix started with team bug-fix") | conductor | team, round |
| `conductor/stage-moved` | an exit check passed or a link was followed | conductor | from, to, link |
| `conductor/handed-off` | a cross-workstream link was followed | conductor | from workstream, to workstream |
| `conductor/shipped` | an End block was reached, or the Release gate's Approve ended the item (Decision 13) | conductor | End title, team, blockId |
| `conductor/escalated` | `rework-limit`, `invalid-flow`, `flow-problems`, `lead-never-started`, `command-stopped`, a refused `plan` record | conductor | code, reason, round, limit, team, blockId |
| `conductor/returned-to-inbox` | block removed | conductor | removed block |
| `team/finished` | a stage run closed | lead role or "plugin" | outcome, endReason, team, blockId |
| `decision/decided` | a rule, the owner or a fallback answered | rule, you or conductor | point, answer |
| `decision/sent-to-you` | a fallback parked the item | conductor | point, reason |
| `command/started`, `command/finished`, `command/timed-out`, `command/warned` | command block or `command` exit check | conductor | command id, exit code, duration |
| `automation/handoff-fired` | a `ci_passed` or `pr_merged` event moved a stage (only if S0 confirms them) | automation | event, PR |

### Stage hand-off automation
The Stage hand-off needs an Orca automation only if S0 confirms `ci_passed` and `pr_merged` fire for the factory's PRs; then F8 installs one named "Stage hand-off" and Settings shows its row. Otherwise the engine tick's `pr-checks` poll moves the stage, no automation exists, and Settings shows no Stage hand-off row.
F8 owns the project-scoped registration-status projection for this automation and the `handoff-fired` event source. A project is supported only when S0 confirms both relevant events for its factory PRs; unsupported projects expose no Stage hand-off row or count. For a supported installed automation, last run is the newest project-qualified `automation/handoff-fired` event, not `sweep-ran`; no event means no last run. Surface installation errors or unknown status without claiming installation.

### Engine tick (applies to: 10, 13, 15)

`startSweep` (`src/worker/collab.ts:954`) already reconciles members every 30 s; the engine tick is called from the same interval (the sweep gets an optional `onTick`), and `engine.onTick(name, fn)` lets F9 register its liveness pass (today a separate 120-second timer in `main.ts`) so there is one timer (F8-b). The engine's own tick: re-evaluates closed stage runs whose `team/finished` event is not yet written (a missed status event or a worker restart); polls running commands and PR checks; escalates leads that ended before kickoff; starts the oldest queued routed item per workstream (an item with an entry visit and `flow: null`, not `takenOver`, one in flight per workstream, factory not paused) (F7-b); and reconciles removed blocks. `Store.onChange` (`src/worker/main.ts:144`) also feeds the driver so a run that closes is seen at once.

### Archive rule (applies to: 16)

`Store.archiveEnded` (`src/worker/store.ts:290`) keeps the newest 80 closed runs in memory and archives older ones. It takes a predicate `keep(run)`, supplied by `main.ts` from the item cache, and skips runs for which it is true: `run.itemId` is set and the item is not `shipped` or `ended`. The count of 80 is over the remaining closed runs. A shipped or ended item's runs age out normally.

### `api.workstreams` and the run view (applies to: 17, 18, 19)

`WorkstreamsView` in `src/shared/views.ts`, built by `src/worker/workstreams.ts` on top of F5.6's `api.flows` and the items and runs, for the project selector (`allProjects` on reads):

1. `workstreams[]`: `id`, `name`, `color`, `summary` (`stages`, `decisions`, `commands`, `gates`, `inFlight`; Development reads 4 stages, 1 decision, 1 command, 2 gates), `blocks[]`, `problems[]` (F5.6 validator output), `running[]`.
2. `blocks[]`: `id`, `kind`, `stage` (number such as 3 or 3a), `title`, `team`, `lead` (agent/model shown), `roles` (count), `skills`, `exit: { by, command }`, `reworkMax`, `live: { items, state }` where `state` is the most urgent of `escalated`, `needs`, `waiting`, `working`, else `idle`.
3. `running[]`: `itemId`, `label` ("#142"), `title`, `blockId`, `stageTitle`, `team`, `state`, `awaiting` (the awaiting kind, such as `checks`, or null), `since`, `round`, `rounds`, `go: { to: "run" | "approvals", id }`; `go.id` is a run id when `go.to` is `"run"` and an approval card id when it is `"approvals"`. The UI builds "working · EGM round 2 · 40 min" from these fields; the worker does not format it.
4. `teams`: entries keyed by the pair `(projectId, teamKey)`, where `teamKey` is the project-relative `.conductor/teams/<name>.team.json` or `preset:<id>`. Each entry carries `projectId`, `teamKey` and `[{ projectId, workstreamId, workstream, blockId, stageTitle }]`; use a structured representation, not an ambiguous concatenated key. Built-in presets resolve per project and remain separate project-qualified entries even when the preset id is identical. A team is Shared only across distinct workstreams within its project; this supports usage and M4's delete check without merging projects.
5. Every call reads the flows from the project root checkout; a flow that fails validation is returned with `problems` and no live counts. Each workstream carries `projectId`, `projectName` and `digest` (F5.6's flow digest). Join flows, blocks, items, runs and team usage by project plus their local IDs, and qualify `running[]` and navigation context by project; identical flow IDs, block IDs and paths in different projects never join. A command block in `blocks[]` carries `last: { ok, text, at } | null` from its latest `command/finished` event. `api.workstreams` wraps `api.flows` for live state only; positions, links and gate hours still come from `api.flows`. The current-visit checked-run `RunFactory.waitingOn` projection below remains unchanged.

`orca-conductor workstreams show [<id>] [--json] [--project <id|path>] [--all-projects]` prints a table per flow (stage, kind, team, exit, items, state) and the problems; `list|check|presets|install` stay F5.6's.

`RunView`, `RunDetail` and the runs list row gain an optional `factory` object for runs with an `itemId`: `RunFactory = { itemId, itemLabel, itemTitle, itemStatus, workstreamId, workstreamName, workstreamColor, blockId, blockTitle, stageNumber, round, limit, extra, waitingOn: "checks" | null }`. `itemLabel` is `itemLabel(item)`, `stageNumber` is a number such as `"3a"` (never the title), `round` is `run.reworkRound`, `limit` is the F5.6 base limit and `extra` is the accepted Retry count for that block. Snapshot `workstreamName` and `blockTitle` with the run's initial link; legacy runs resolve names from the stored ids where possible. `waitingOn` is `"checks"` only on the closed run id attached to the item's current visit while its `awaiting.kind` is `checks`. Other runs for the same item, including earlier tries, do not inherit that status; settlement clears it. `api.runs` accepts `RunListQuery.waitingOn?: "checks"`, evaluated before total and cursor pagination, so M3 can request `scope: "live", status: "closed", waitingOn: "checks"` separately from active runs. Here `live` means non-archived. Export `describeRun(run, deps): RunFactory | null` from `src/worker/run-factory.ts` so M4 can snapshot its output into the archive index. Keep `Store.archiveEnded(now, keep?)` unchanged.
If the linked item cannot be joined, omit `factory` on all three views, including detail and list; likewise omit it for one-off runs. Do not synthesize labels from an item ID.

### Task write allowlist

Paths in each task's `Files` remain repo-relative; unlisted paths are read-only.

| Task | Create | Modify |
| --- | --- | --- |
| 1 | `tests/factory-run.test.ts`, `tests/fixtures/factory-run-view.ts` | `src/shared/collab.ts`, `src/shared/views.ts`, `src/worker/store.ts` |
| 2 | `tests/work-items-engine.test.ts` | `src/worker/work-items.ts` |
| 3 | `src/shared/engine.ts`, `tests/engine-walk.test.ts` | none |
| 4 | `src/shared/exit-checks.ts`, `tests/exit-checks.test.ts` | none |
| 5 | `src/shared/decision-fallbacks.ts`, `tests/decision-fallbacks.test.ts` | none |
| 6 | `tests/engine-rework.test.ts` | `src/shared/engine.ts` |
| 7 | `src/shared/command-block.ts`, `tests/command-block.test.ts` | none |
| 8 | `src/shared/stage-brief.ts`, `tests/stage-brief.test.ts` | none |
| 9 | `src/worker/commands.ts`, `tests/commands.test.ts` | `src/worker/adapter.ts` |
| 10 | `src/worker/engine.ts`, `tests/engine-driver.test.ts` | none |
| 11 | `src/worker/stage-runner.ts`, `tests/stage-runner.test.ts` | `src/worker/api.ts`, `src/worker/hooks.ts` |
| 12 | `tests/stage-kickoff.test.ts` | `src/worker/collab.ts`, `src/worker/store.ts`, `src/shared/prompt.ts` |
| 13 | `tests/engine-liveness.test.ts` | `src/worker/engine.ts`, `src/worker/collab.ts`, `src/worker/main.ts` |
| 14 | `src/worker/decisions.ts`, `src/worker/pr-checks.ts`, `tests/decisions-driver.test.ts` | none |
| 15 | `src/worker/flow-sync.ts`, `tests/flow-sync.test.ts` | none |
| 16 | none | `src/worker/store.ts`, `src/worker/main.ts`, `tests/archive.test.ts` |
| 17 | `src/worker/workstreams.ts`, `tests/workstreams-api.test.ts` | `src/shared/views.ts`, `src/worker/api.ts` |
| 18 | none | `src/worker/client.ts`, `tests/client.test.ts` |
| 19 | `src/worker/run-factory.ts`, `tests/run-factory-view.test.ts`, `tests/run-factory-publisher.test.ts` | `src/shared/views.ts`, `src/worker/api.ts`, `src/worker/main.ts`, `src/worker/runs-list.ts`, `tests/runs-list.test.ts` |
| 20 | `tests/engine-support.test.ts` | none |
| 21 | `tests/engine-development.test.ts` | none |
| 22 | `tests/engine-events.test.ts` | none |
| 23, 25, 26 | none | none |
| 24 | none | `README.md` |

Task 26 reads the owner-committed `.conductor/factory.json` as a prerequisite, never as an F8 write path.

### Added for M5/M6 (additive; M2 ships the defaults)

- M6: `resolveDecision` calls one `askDecision(request)` between the rule and the fallback. M2's version returns the fallback and writes nothing; the caller records after its own still-current check.
- M6: `CommandRunner.start` also takes optional `context { trigger, actor, runId, from }` and `keepTerminal`, fires `onFinished(result)` on a final `poll` result, and `poll` may return `outputTail`. M2 passes none and ignores them.
- M5: start failures are recorded per member and model, not only for the lead.
- M5: `StageRunner.start(effect, { model?, cause?, successorRunId? })`; a pending replacement intent is persisted before launch (see the M5 handoff in task 13). A run ended `replaced` with `supersededBy` is not a stage close (no exit check, no `team/finished`). M2 passes no options.
- M5: a restart caused by a limit (`cause: "limit"`) does not count as a try in `step`'s rework counters.
- M5: admission goes through one `canAdmit(projectId, workstream)` that wraps `workstreamBusy` and returns "one per workstream" in M2; capacity-cycle detection reads its cap.

## Constraints

1. Follow `AGENTS.md`: two-space indentation, double quotes, named exports; shared domain logic stays free of Orca calls (`src/shared/engine.ts`, `exit-checks.ts`, `decision-fallbacks.ts`, `command-block.ts`, `stage-brief.ts` import nothing from `src/worker/`).
2. Run changes go through `Store.mutate`; item changes through `WorkItems` under `work.lock`; events through `EventLog`. Return the original run for a no-op; never mutate in place.
   F7 route receipt replay and its audit acknowledgment precede engine queue admission. Command IDs are unique project-wide and resolved through F5.6's scope-aware resolver against the current workstream. A corrupt pause setting is distinct from paused, and neither permits starts.
3. New Run, LeadSession, PendingLaunch and WorkItem fields are optional; legacy run files, archives and item files load unchanged.
4. Validate flows and settings with the F5.6 Zod schemas; do not add a second parser. No new dependencies. Use F5.6's names only (`color`, `name`, `exit: { by, command }`, `reworkMax`, `ItemFlow`, the event action table); where a name is missing, use the closest F5.6 name and list it in Open Questions.
5. Preserve distinct transport, worker and host failures: a command that cannot start, a stage that cannot launch and a `plan` record that does not verify are different escalation reasons, never a silent pass.
6. Settings, flows and commands are read from the project root checkout only. Nothing here merges, pushes or releases. Factory gate actions use F9's typed `decideGate` and F7.5's authenticated owner-grant contract; all CLI owner mutations, including undo and revoke, require code enforced by the worker, and any unproven owner grant channel is disabled. The existing unauthenticated one-off confirm is not a factory gate.
7. Prompts live in `src/shared/prompt.ts`; no UI copy is added (no UI task).
8. Do not hand-edit `dist/`. Keep tests in the suites named in the tasks; clean temporary storage and sockets.

## Risks

K1 — restart after host acceptance but before an applied receipt duplicates a stage or command — level 4 — guard: durable effect identity plus host-correlatable receipt or lookup, adoption when accepted, and safe escalation when acceptance is indeterminate; test both effects at that boundary and before apply — task 10
K2 — `factory.json` commands run arbitrary lines in the item's worktree, so a changed file could execute attacker text — level 4 — guard: read commands only from the project root checkout, log the line in `command/started`, and refuse a block whose command id is unknown instead of falling back to a typed line — task 9
K3 — a forged brief or changed plan starts Build — level 4 — guard: worker-held mark and pending provenance, kickoff-only verification and exact grant consumption, and same-visit retry only for identical bytes after successful Build — task 12
K4 — engine and F9 both count Retry — level 3 — guard: F9 authorizes, F8 alone applies each accepted Retry once to qualified counters and preserves its single-start bypass across holds — task 6
K5 — editing a flow while items are in flight orphans them or double-starts a stage — level 3 — guard: reconcile removed blocks on every tick and test removal of the awaited block, of an unrelated block, and of a link — task 15
K6 — runs linked to an open item pile up in memory and the runs list — level 2 — guard: the keep rule only covers items not shipped or ended, and the test archives past 80 closed runs with one open item — task 16
K7 — the tick and the status listener evaluate the same closed run twice — level 3 — guard: `step` ignores a second `stage-closed` for the same run id and the ledger test asserts one `team/finished` per run — task 13
K8 — the M2 exit run escalates because `unit`, `e2e` or `release` are undefined, or Approve at the Release gate triggers an untested Release stage — level 3 — guard: the owner commits the commands before the live walk (task 26, F5.6 task 10), `gates.runReleaseStage` defaults to false so Approve ends the item as shipped, and tests cover both settings — task 10
K9 — a second timer for F9 or a held start makes stage starts race with the pause switch — level 2 — guard: one interval, F9 registers on `engine.onTick`, and the start guard is checked immediately before every start — task 13
K10 — F7.5, F8 tasks 12 and 13, F9's pause guard on `staff` and F10 all edit `src/worker/collab.ts` and `src/shared/prompt.ts`; M4 F13.5 waits for all of them — level 2 — guard: merge in the order F7.5, F8, F9, F10, rebase rather than resolve by hand — task 12

## Open Questions

Q1 — Does `gates.runReleaseStage` exist in F5.6's `gates` section? — blocks: none — pick: F5.6 must declare `gates.runReleaseStage` (boolean, default false; the lead adds it to F5.6); F8 reads it with default false until then, and the Release gate's Approve ends the item as shipped
Q2 — How does the worker read PR checks: the Orca CLI, `gh pr checks`, or `ci_passed` events? — blocks: none — pick: `gh pr checks` polled on the tick behind the `PrChecks` port, replaced by events where S0 confirms them; neither preset needs it to reach the Release gate
Q3 — Should removing a block also stop a live stage run on it? — blocks: none — pick: no; the item returns to the Inbox with its worktree and the run keeps going, and the owner uses Take over (F10) to stop it
Q4 — Which `awaiting.code` should a refused or missing `plan` record use at Build's start? — blocks: none — pick: F5.6 must declare `approval-missing`; until then F8 uses `flow-problems` with the reason text and one `conductor/escalated` event
Q5 — Does F10 add the `decision` card (Answer yes, Answer no) and the `route` card, and an API that calls the engine's `decision` input with `by: "owner"`? — blocks: none — pick: yes (X8); F8 exposes `engine.handle(itemId, { type: "decision", ... })` and the owner's Retry of a `command-stopped` escalation is F9's `retry` input; this plan builds no card
Q6 — Should the F5.6 validator flag a decision block with `by: "lead"` or a `team-lead` fallback, since M2 treats it as `send-to-owner`? — blocks: none — pick: no in M2; the engine's reason text says it, and neither preset uses one

## Tasks

### 1. Add the run and lead link fields
- Role: `builder-core`
- After: none
- Files: `src/shared/collab.ts`, `src/shared/views.ts`, `src/worker/store.ts`, `tests/factory-run.test.ts`, `tests/fixtures/factory-run-view.ts`
- Done when: first commit publishes the `RunFactory`, `RunListQuery.waitingOn` and `WorkstreamsView` types and fixed-clock typed M3 fixtures (including a closed stage awaiting checks). `Run` has optional `workstream`, `block`, `reworkRound`, `projectId`, `workstreamName`, `blockTitle` alongside `itemId`; the run link on `PendingLaunch.lead` and `LeadSession` carries the same fields, and `PendingLaunch` keeps its optional `{ itemId, blockId, briefDigest }` discriminator. Kickoff passes names from the launched flow and block through that link. `normalizeRun` keeps legacy fields absent; a linked run round-trips through the Store and a one-off has `itemId: null`. `npm test -- tests/factory-run.test.ts tests/archive.test.ts` and `npm run typecheck` pass.
  The first commit explicitly adds `factory?: RunFactory` to `RunDetail`, `RunView` and `RunListEntry`; task 19 owns the live projection.
- Detail: umbrella 3.6 says "round"; `Run.round` already exists, so the new field is `reworkRound` (Decision 2).

### 2. Add the flow writers
- Role: `builder-core`
- After: none
- Files: `src/worker/work-items.ts`, `tests/work-items-engine.test.ts`
- Done when: reuse F5.6's lock-protected `WorkItems.setFlowState`; add `attachRun(id, runId, now)` (sets the current visit's `runId`) and `returnToInbox(id, note, now)` (status `open`, `flow` null, closes the visit with the note) under the same work-lock protocol and call `onChange`. Tests cover lock use, a damaged record refusing the write, and legacy items. `npm test -- tests/work-items-engine.test.ts tests/work-items.test.ts` and `npm run typecheck` pass.
- Detail: F5.6 owns the shared schema; coordinate durable extensions for qualified retries, effect receipts and Build provenance, preserving legacy item loading. Persist each transition and stable-ID event outbox atomically under one work lock; release it before the F5.6 `FactoryWriter` audit mirror. Recover original events and timestamps with `appendOnce` before actionable ticks or grants.

### 3. Write the pure transition function
- Role: `builder-core`
- After: 2
- Files: `src/shared/engine.ts`, `tests/engine-walk.test.ts`
- Done when: `step`, `EngineInput` and `Effect` implement the engine shape using the shared flow contract. Tests cover every block kind, deterministic and repeated inputs, worker-only approved/changes/skipped resolutions across pause and recovery, and both Release stage settings; `engine.ts` imports nothing from `src/worker/`.

### 4. Write the exit-check evaluators
- Role: `builder-core`
- After: 3
- Files: `src/shared/exit-checks.ts`, `tests/exit-checks.test.ts`
- Done when: `checksPass`, `leadDecides` and `chainRuns` return pass, fail or unclear per Decision 8, and `checks-then-jev` resolves to `checks` plus the `exit` fallback. Fixed run fixtures cover: all tasks done, a dropped task, an open task, lead outcome done/partial/failed/cancelled, `lead-gone`, `replaced` with and without `supersededBy`, an empty board. `npm test -- tests/exit-checks.test.ts` and `npm run typecheck` pass.
- Detail: Test an unfinished imported Build task with lead close `done`: checks fail, bounded rework occurs and unit does not start. Test pass and unclear fallback independently.

### 5. Write decision fallbacks
- Role: `builder-core`
- After: 3
- Files: `src/shared/decision-fallbacks.ts`, `tests/decision-fallbacks.test.ts`
- Done when: `resolveDecision(block, answer, settings)` takes the answer of F7's `evaluateDecisionRule` (yes, no or undecided; a block without `rule` is undecided) and returns `{ answer, by, detail }` or the effective fallback (`decisions.<point>.fallback`, else F5.6's default for the point) as `send-to-owner`, `escalate`, `hold` or, for the Stage exit check only, `team-lead`; `team-lead` and `by: "lead"` on a decision block resolve to `send-to-owner` with the M2 reason. Tests cover every default, a settings override, an undecided rule, the Support Route rule (label `ui` and a file under `src/ui/` answer no; no signal answers yes), and an owner answer. `npm test -- tests/decision-fallbacks.test.ts` and `npm run typecheck` pass.
- Detail: the evaluator itself is F7's (`src/shared/routing.ts`); this task does not reimplement it.

### 6. Add rework counting, escalation, cross-flow and block removal to the engine
- Role: `builder-core`
- After: 4, 5
- Files: `src/shared/engine.ts`, `tests/engine-rework.test.ts`
- Done when: `step` uses workstream/block-qualified counters and persists the qualified source/target edge or same-stage target on escalation. F9 authorizes Retry and F8 alone applies it once, adds a target round and grants exactly one start bypass, including a held start; subsequent failures re-check. Gate `changes` is counted without blocking, cross-flow handoffs and removal work. Tests cover equal block IDs in different workstreams, link limits, same-stage and cross-flow retries, duplicate authorization, held retry and failure after the bypass, plus removal.
- Detail: Persist consumed authorization IDs across restart; command-stop continuation retries the qualified same command without changing team counters. Persist handoff wait dependencies, deterministically escalate oldest then item ID on capacity cycles, and verify Take over releases engine capacity without premature visit or handoff event.

### 7. Write the pure command-block logic
- Role: `builder-core`
- After: 3
- Files: `src/shared/command-block.ts`, `tests/command-block.test.ts`
- Done when: `commandOutcome(mode, onFail, result)` returns the prescribed check or run outcome and timeout is unclear; `wrapLine` preserves multiline shell text verbatim in an isolated invocation, with the outer wrapper capturing status and printing the marker separately. `parseMarker` reads `[conductor:cmd:<token>] exit <n>` and ignores other tokens. Tests execute inline comment followed by another line, compound command and nonzero exit, plus both modes, failure modes, timeout and split marker.

### 8. Write the stage-brief builder
- Role: `builder-core`
- After: 3
- Files: `src/shared/stage-brief.ts`, `tests/stage-brief.test.ts`
- Done when: `buildStageBrief(item, flow, block, previous, round)` returns a `Brief` plus its digest: item title and details and source reference in the goal, the previous stage's note, plan path and files, skills as a constraint, the exit check as acceptance, the no-merge out-of-scope line, and for a reworked round the last failure. The same inputs give the same digest. Tests cover a first stage, a Build stage with a plan path, a reworked round, and no skills. `npm test -- tests/stage-brief.test.ts` and `npm run typecheck` pass.
- Detail: Implement actual factory Planning brief composition using the effective F5.7-resolved Build team's canonical source, alongside real importer diagnostics on bounded Plan-check rework. Test the worker-issued Planning brief, not merely the pure helper, and preserve existing task-only import and time/role context.

### 9. Run commands in an Orca terminal
- Role: `builder-core`
- After: 7
- Files: `src/worker/adapter.ts`, `src/worker/commands.ts`, `tests/commands.test.ts`
- Done when: `OrcaAdapter.runInTerminal(path, line, title)` creates a terminal in a worktree (as `mail` does at `src/worker/adapter.ts:539`); `CommandRunner.start/poll` resolves a command id from the project root's `factory.json` `commands` (an unknown id is a typed refusal), runs the wrapped line, reads the marker through `adapter.readTerminal`, applies the time limit, closes the terminal and returns `{ exitCode, timedOut, durationMs }`. Tests use a fake adapter: pass, non-zero, time-out, unknown id, a worktree-local `factory.json` ignored, and a terminal that dies. `npm test -- tests/commands.test.ts` and `npm run typecheck` pass.

### 10. Build the engine driver core
- Role: `builder-core`
- After: 6, 8
- Files: `src/worker/engine.ts`, `tests/engine-driver.test.ts`
- Done when: `createEngine(deps)` serializes per item, atomically persists state, durable effect identities and event outbox before application, and recovers by reconciling host acceptance before replay. Mirror outbox entries after releasing the item lock with F5.6 `appendOnce`, preserving cause ID and original timestamp; recover before actionable ticks or grants. For stage and command effects, adopt a correlated accepted launch, start only when non-acceptance is established, and escalate without relaunch when acceptance is indeterminate. Tests cover both host crash boundaries for both kinds, plus crashes before append and after append before acknowledgment for `team/finished` and rework escalation, queue ordering, pause, takeover and flow validation. The adapter/host correlation capability is a prerequisite to automatic replay.
- Detail: Reserve admissions with F5.6's namespace lock and durable Resume protocol; recover open intents before new admissions, execute host effects outside the lock, and test Pause on both sides of reservation and during Resume. Consume F7's current receipt only after its audit is acknowledged, matching stable route operation ID to its exact qualified entry visit and resolved Start identity. Reject stale asynchronous effect/visit results under lock, including an old command result after replacement and restart, without transition or duplicate event.

### 11. Start a stage in the item's worktree
- Role: `builder-core`
- After: 1, 10
- Files: `src/worker/stage-runner.ts`, `src/worker/api.ts`, `src/worker/hooks.ts`, `tests/stage-runner.test.ts`
- Done when: `StageRunner.start(effect)` creates or reuses the item's worktree and launches the resolved lead with the signed worker-held factory discriminator, brief and link. For Build it durably carries the imported board, repo, canonical path, phase, digest and visit, plus either the exact approvalId or a worker-only skipped-Plan outcome; it never consumes the grant. Tests cover both paths through pause and restart and unchanged ordinary `api.start`.
- Detail: Compose the actual Planning brief with the effective Build team's canonical source and importer diagnostics, and test the worker-issued result. Non-Plan team stages use the ordinary worker-held factory binding. Enabled delegation Release uses worker-owned delegation launch and first-run registration, not team kickoff; test the actual preset's worker-issued brief overrides publishing instructions with verify and report only, its natural close and verification-only committed release command.
- M5 handoff (not M2 scope): F19 snapshots `block.skills` on the worker-held stage launch. Initial lead registration consumes that structured snapshot alongside role skills; the brief remains guidance, not the source of the member record.

### 12. Accept the marked brief at kickoff
- Role: `builder-core`
- After: 11
- Files: `src/worker/collab.ts`, `src/worker/store.ts`, `src/shared/prompt.ts`, `tests/stage-kickoff.test.ts`
- Done when: kickoff verifies worker-held authority and reserves an ID and durable intent before exact F7.5 grant consumption. First durable `Store.create` contains the complete imported board and approval provenance; only then publish memory/watchers, and failed saves permit reserved-ID retry. Recovery adopts an existing matching run even if bytes changed; if absent it rechecks exact bytes and on mismatch keeps the grant terminal and invokes rejected-continuation recovery. Neither branch consumes again or creates another run. Tests change bytes at each crash boundary, exercise failed save retry, unrelated replay, skip, missing grant, board contents and forged marks.
- Detail: Exercise registered-tool kickoff for factory paths and ordinary valid matching grant without a quote; ordinary no-grant kickoff needs a matching owner quote and factory gate grants cannot authorize ordinary kickoff. Invalid factory authority never falls through, and tool arguments cannot replace persisted board or authority. Same-visit retry requires prior successful Build and unchanged digest.

### 13. Observe closed runs and run the single engine tick
- Role: `builder-core`
- After: 9, 12
- Files: `src/worker/engine.ts`, `src/worker/collab.ts`, `src/worker/main.ts`, `tests/engine-liveness.test.ts`
- Done when: `main.ts` composes the engine, wires `Store.onChange` and the sweep (`startSweep` gets an optional `onTick`) to it and creates no second interval: the existing 120-second liveness pass registers on `engine.onTick`; closure of the final active run for an item stage produces one `stage-closed` input and one `team/finished` event even when both the listener and the tick see it. An already superseded predecessor does not produce either event. A lead that ended before kickoff escalates the item (`lead-never-started`); `recover()` runs at activation. Tests cover duplicate observation, restart recovery, a linked predecessor followed by its final successor, a lead that never kicked off, and a count of one interval with a registered handler running on it. `npm test -- tests/engine-liveness.test.ts tests/engine-driver.test.ts` and `npm run typecheck` pass.
- M5 handoff (not M2 scope): F16.2 extends this observer for a same-try limit restart. Reserve the successor ID and persist the replacement intent before launch. Reconcile indeterminate acceptance before retrying. After acceptance, durably link and close the predecessor and select the active successor under the item lock before publishing the handoff. Pending or failed replacement produces neither normal closure event; on definite launch failure preserve the predecessor and record a recoverable escalation without advancing the stage.

### 14. Add the decision driver and the PR checks port
- Role: `builder-core`
- After: 10
- Files: `src/worker/decisions.ts`, `src/worker/pr-checks.ts`, `tests/decisions-driver.test.ts`
- Done when: `Decider` selects a unique new or changed path under `docs/plans/`, excluding review and resolve artifacts, before any header or validity check. The real importer rejects a unique malformed or unreviewed candidate to bounded Planning rework with diagnostics; zero or multiple paths use fallback. It persists imported tasks and exact provenance for the Plan visit. Integration tests cover missing and misspelled headers, review outcomes, changed bytes, restart, rules, fallbacks and PR checks.
- Detail: Compare tracked changes and nonignored untracked files against durable item-worktree starting HEAD; retain selected path by visit through rework and restart. Test review-only repair after restart. Implement canonical Build-team comparison in the actual decision/import integration: reject a reviewed wrong canonical source even when roles match. Pass omitted phase and entry for Tasks form; reject Phases with diagnostics. Verify exact selected bytes before grant and kickoff. Tasks 4, 10 and 13 own exit checks, event ledger and engine tick.

### 15. Reconcile flow edits and removed blocks
- Role: `builder-core`
- After: 10
- Files: `src/worker/flow-sync.ts`, `tests/flow-sync.test.ts`
- Done when: F8 exports `reconcileFlows(projectId)` as the single writer for a successful flow-save transition; F13.2 calls it once after the atomic save while holding the existing project `work.lock`, and never independently mutates affected items. The export includes re-evaluation and uses the caller's held lock without acquiring it again or calling lock-owning setters; tick callers likewise acquire the lock before invoking it. It reloads project flows and re-reads affected items before the `block-removed` transition, emitting its event once. Re-evaluation is project-scoped: recheck each `flow-problems` item against its own current flow, resume only when that flow is clean, and preserve escalations for other invalid flows. An invalid new file keeps the last valid flow in memory and reports problems; removed blocks return items to Inbox with closed visits, retaining worktrees and runs, and unchanged blocks remain alone. Tests cover a clean save alongside a different invalid flow, concurrent tick/save without duplicate transitions or events, lock ownership without reacquisition, and project isolation. `npm test -- tests/flow-sync.test.ts` and `npm run typecheck` pass.

### 16. Keep runs of open items out of the archive
- Role: `builder-core`
- After: 1, 13
- Files: `src/worker/store.ts`, `src/worker/main.ts`, `tests/archive.test.ts`
- Done when: `Store.archiveEnded(now, keep?)` skips closed runs for which `keep(run)` is true and counts the 80 over the rest; `main.ts` passes a predicate from the item cache (item not `shipped` or `ended`). The test creates more than 80 closed runs, one linked to an open item, and shows it stays and moves out only after the item ships. Existing archive tests pass unchanged. `npm test -- tests/archive.test.ts tests/runs-list.test.ts` and `npm run typecheck` pass.

### 17. Serve `api.workstreams`
- Role: `builder-core`
- After: 11, 14, 15
- Files: `src/shared/views.ts`, `src/worker/workstreams.ts`, `src/worker/api.ts`, `tests/workstreams-api.test.ts`
- Done when: `api.workstreams` returns `WorkstreamsView` as in Design for the project selector `{ projectId?, workspacePath? }` and `allProjects`, using F5.6's names (`name`, `color`, `title`, `exit: { by, command }`, `reworkMax`), with block live state and counts, summary counts, `problems`, `running` rows and `teams` usage. Tests use the preset flows and fixture items: a block with an escalated and a working item shows `escalated`; the Development summary reads 4 stages, 1 decision, 1 command, 2 gates; an unused team lists no stages; an invalid flow returns problems and no counts. `npm test -- tests/workstreams-api.test.ts` and `npm run typecheck` pass.
- Detail: Include two projects each with the same relative team path, flow ID and block ID, distinct items and run/approval destinations, plus identical built-in preset IDs. Assert project-qualified usage, live counts and exact row targets independently, including focused and aggregate reads; neither team nor preset is shared across projects. Publish these fields in task 1's typed fixture contract before M3 consumes it.

### 18. Add `workstreams show` to the CLI
- Role: `builder-core`
- After: 17
- Files: `src/worker/client.ts`, `tests/client.test.ts`
- Done when: `orca-conductor workstreams show [<id>] [--json] [--project <id|path>] [--all-projects]` prints the view as a table and the problem list, with help text in `CLIENT_HELP` beside F5.6's `list|check|presets|install`; `--json` prints the exact `WorkstreamsView`; an unknown id fails with a clear message. `npm test -- tests/client.test.ts` and `npm run typecheck` pass.

### 19. Serve the factory line on the run view and the runs list
- Role: `builder-core`
- After: 17
- Files: `src/shared/views.ts`, `src/worker/api.ts`, `src/worker/main.ts`, `src/worker/run-factory.ts`, `src/worker/runs-list.ts`, `tests/run-factory-view.test.ts`, `tests/run-factory-publisher.test.ts`, `tests/runs-list.test.ts`
- Done when: the three run views use Task 1's `RunFactory`; the resolver uses the stored names when available, with legacy id lookup as fallback. Verify a Support QA label, base limit versus accepted Retry count, a renamed flow, a one-off, and the real stage lifecycle: active then closed awaiting checks, settled afterward. Only the current visit's run matches the waiting query; test a previous try and more than a page of unrelated closed rows. Total and cursors reflect that filter. `npm test -- tests/run-factory-view.test.ts tests/runs-list.test.ts` and `npm run typecheck` pass.
  Omit `factory` for a missing joined item on detail, view and list. On settlement invalidate the affected run ID or globally. If global, preserve the global marker through coalescing with unrelated run-specific changes rather than letting an ID narrow it. The focused publisher regression exercises the actual change batch and delivery to an open closed-run report and its refreshed projection.

### 20. Walk the Support preset
- Role: `builder-tests-docs`
- After: 13, 14, 15
- Files: `tests/engine-support.test.ts`
- Done when: with fake adapter, clock, team runs and commands, a GitHub-sourced bug item walks Intake, Route (rule: label `ui` or a file under `src/ui/` gives UI, no signal gives Triage with no owner wait), Triage, Fix, `e2e passes?` (first run fails: the `no` link returns to Fix as round 2; second passes), QA, and stops at the Release gate `needs`; a `gate-resolved: approved` ends it `shipped`; the events, statuses, run links, `reworkRound` and worker-marked starts without owner records are as in Acceptance 1. `npm test -- tests/engine-support.test.ts` passes.

### 21. Walk the Development preset
- Role: `builder-tests-docs`
- After: 13, 14, 15
- Files: `tests/engine-development.test.ts`
- Done when: a fixture manual item runs Planning and Plan check with the real importer, rejects unique invalid or stale-reviewed plans to bounded rework with diagnostics, and passes only required-passed review. After owner Plan approval, kickoff consumes the exact grant and creates Build with the imported tasks and matching provenance. A skipped Plan gate preserves the same board and digest across pause and restart without a grant; an approved visit missing its grant refuses. A simulated unit failure retries Build with identical bytes without reconsuming; changed bytes refuse. Rejected continuation is invalidated under lock and either opens a fresh waiting Plan visit with current reviewed provenance or takes bounded rework; stale approval cannot kick off. QA reaches Release; separate fixture approval tests shipping and the optional Release stage.
- Detail: Include definite checks failure with an unfinished imported task and lead `done`, proving unit never starts. Exercise enabled Release using the actual delegation preset, its worker-created linked run, natural close and release command; never simulate team kickoff for that path.

### 22. Assert the event ledger and idempotence
- Role: `builder-tests-docs`
- After: 20, 21
- Files: `tests/engine-events.test.ts`
- Done when: one table-driven test per row of the Design events table triggers the cause and asserts exactly one event with the stated F5.6 kind, action, actor and `itemId`/`projectId`/`runId`; replayed input, duplicate close and restart write nothing twice. Crash tests for `team/finished` and rework escalation cover both state commit before append and append before outbox acknowledgement, retaining original timestamps and exactly one event. A gate park writes no gate event (F9's).

### 23. Review the pure engine
- Role: `reviewer`
- After: 6, 7, 8
- Files: none
- Done when: the reviewer reports no blocker or major after checking `src/shared/engine.ts`, `exit-checks.ts`, `decision-fallbacks.ts`, `command-block.ts` and `stage-brief.ts` against Design, Requirements 2, 5, 7, 8, 12 and 19 and the unit tests; the check also covers that nothing in `src/shared/` imports `src/worker/`. This task runs no full gates.

### 24. Document the engine and commands
- Role: `builder-tests-docs`
- After: 18
- Files: `README.md`
- Done when: README describes how a flow runs (block kinds, exit checks, decisions and their fallbacks, the one rework limit, one item per workstream and the queue, pause, the Release gate's Approve meaning shipped), the commands slice (modes, failure modes, time limit, where commands are read from), `orca-conductor workstreams show`, the `.conductor/workstreams/` location, and that runs of open items are not archived. Examples match `CLIENT_HELP` in `src/worker/client.ts`; checked by reading both. No live CLI needed.

### 25. Review the worker driver and the whole feature
- Role: `reviewer`
- After: 16, 19, 20, 21, 22, 24
- Files: none
- Done when: the reviewer reports no blocker or major after checking the diff against this plan: replay safety, the worker-held mark and the `plan` record consumption (fail closed), command source, the one tick, archive rule, event ledger, the two preset walk-throughs, the run view fields and the README. The lead alone runs the Gates commands; this task runs no full gates.

### 26. Preflight the pilot Mac before the live walk (owner)
- Role: `reviewer`
- After: none
- Files: none
- Done when: the owner proves the running worker artifact on the intended Mac was built from the intended main revision, records that revision and project root, and verifies its committed `unit`, `e2e` and verification-only `release` entries (F5.6 task 10). Resolve effective Plan approval as enabled in the worker against the same root; run both workstream checks there with no missing or undefined commands. Record artifact-to-revision evidence, effective setting and check outputs. `.conductor/factory.json` is an owner-committed read-only prerequisite; no builder edits it or loads the plugin. This preflight blocks the live walk, not build tasks.

## Acceptance

1. Support walk-through (`npm test -- tests/engine-support.test.ts`): a GitHub bug item `W…` routed to Support starts at Intake and Route; Route answers by its `rule` through F7's evaluator (label `ui` or a file under `src/ui/` answers no and takes UI fix then QA; no signal answers yes and takes Triage, without waiting for the owner); Triage starts a run with `itemId`, `workstream: "support"`, `block: "tri"`, `reworkRound: 1` in a new worktree from a marked worker-held brief and no owner record; its closed run passes `checks`; Fix reuses the same worktree; `e2e passes?` runs the `e2e` command in the worktree, exit 1 follows `no` back to Fix as `reworkRound: 2` with the failure in its brief, exit 0 follows `yes` to QA; QA closes with the lead deciding done; the item stops at the Release gate with status `needs`; a `gate-resolved: approved` ends it `shipped` (`conductor/shipped`) with nothing merged. Events appear in order: `conductor/stage-started` (Triage), `team/finished`, `conductor/stage-moved`, `decision/decided` (Route, by rule), `command/started` and `command/finished` (exit 1, then exit 0), `conductor/stage-started` for Fix round 2 and QA. The item's visits list each stage (block id) with its `runId`.
2. Development fixture (`npm test -- tests/engine-development.test.ts tests/decisions-driver.test.ts tests/stage-kickoff.test.ts`): real importer validation sends a unique invalid or stale-reviewed plan to bounded Planning rework with diagnostics and no owner turn; zero or multiple candidates use fallback. Approved kickoff reserves and recovers one run with exact approval and imported board; skip carries the same validated board and digest without a grant across pause and restart. Missing approved grant or changed bytes refuse. A prior successful Build permits only same-provenance retry. A rejected continuation requires current reviewed provenance and fresh Plan visit and approval, or bounded rework. QA reaches Release; fixture approval exercises shipping and optional Release stage.
3. Both presets reach the Release gate without F8 writing any gate event, and neither merges or releases (`npm test -- tests/engine-support.test.ts tests/engine-development.test.ts tests/engine-events.test.ts`).
4. Exit checks: each of `checks`, `lead`, `checks-then-jev`, `command` and `pr-checks` yields pass, fail and unclear in the cases of tasks 4, 13 and 14, a failed exit check counts as a try of its block, and a PR check in progress sets `waiting` (`npm test -- tests/exit-checks.test.ts tests/decisions-driver.test.ts tests/engine-liveness.test.ts tests/engine-rework.test.ts`).
5. Rework limit: qualified workstream/block counters isolate identically named blocks; F9 authorizes and F8 alone applies Retry once to the persisted qualified edge or same-stage target. Exactly one start bypasses the limit even when held; subsequent failures re-check. Gate `changes` is counted and not blocked (`npm test -- tests/engine-rework.test.ts`).
6. Decisions: a rule that cannot decide, or a block without a rule, parks the item with the fallback (`send-to-owner` as a decision card state, `escalate`, `hold`), writing `decision/sent-to-you`; an owner `decision` input follows the matching link; a `by: "lead"` block is treated as `send-to-owner`; Stage exit `team-lead` uses the lead's close (`npm test -- tests/decision-fallbacks.test.ts tests/decisions-driver.test.ts tests/engine-walk.test.ts`).
7. Cross-workstream and removal: a handoff persists source, edge, destination and capacity wait, holding the source until destination admission commits; no destination visit or `conductor/handed-off` precedes commit. Removal returns items to Inbox with runs and worktree intact (`npm test -- tests/engine-rework.test.ts tests/flow-sync.test.ts`).
8. One item per workstream, queue and pause: order routed entries by entry-visit time then item ID, and handoffs by enqueue time when destination capacity frees. No starts while paused or until Resume durably reconciles held states and time floors; taken-over items never restart. Exactly one interval is created (`npm test -- tests/engine-driver.test.ts tests/engine-liveness.test.ts`).
   Capacity cycles escalate stable oldest/tie-ID for owner Take over, which releases engine capacity. Entry admission requires acknowledgment of the current F7 receipt audit and matches its route operation ID to the exact qualified entry visit, explicit target or resolved canonical Start ID. Pause and Resume use durable lock-protected admission; prior admitted operations alone may finish.
9. Commands: both modes and failure modes behave as in Requirement 12; verbatim multiline execution and separate outer marker correctly report inline comments, compound commands and nonzero exits. Stop escalates, timeout is unclear, worktree-local settings are ignored, and `command/finished` carries exit code and duration (`npm test -- tests/command-block.test.ts tests/commands.test.ts`).
10. Replay and restart: host acceptance tests cover stage and command crash boundaries, adopting correlated launches, starting only on proven non-acceptance and escalating indeterminate acceptance. Atomic state/outbox tests crash before append and after append before acknowledgment for `team/finished` and rework escalation; replay preserves original event time and writes exactly once before actionable ticks or grants.
   A result from a replaced command or other obsolete effect/visit is ignored under lock even across restart, with no transition or duplicate event. Duplicate Retry authorization remains consumed after restart; command-stop Retry preserves team counters.
11. Stage start and kickoff: the first durable run save includes imported board and approval provenance before publication. Matching recovery adopts an existing run even after bytes change; if absent it rechecks bytes and on mismatch keeps the grant terminal and refreshes the gate or reworks. Failed saves do not poison ID retry. Factory authority fails closed; ordinary kickoff accepts a matching ordinary grant or, without one, a matching owner quote. Factory gate grants cannot authorize ordinary kickoff. Enabled Release delegation registers a linked run without team kickoff, with a verify-only worker brief and verification-only exit command.
12. Archive: with more than 80 closed runs, a run of an open item stays active in memory and moves out only after its item ships (`npm test -- tests/archive.test.ts`).
13. `api.workstreams` and `orca-conductor workstreams show` return the fields in Design (F5.6 names, Development at 4 stages) for the preset flows, with live counts, problems, running rows and team usage; `RunView` and the runs list row carry the factory link, round, limit and `waitingOn` for an item run and nothing for a one-off (`npm test -- tests/workstreams-api.test.ts tests/client.test.ts tests/run-factory-view.test.ts`).
14. `npm test`, `npm run typecheck` and `npm run build` pass on the branch.
15. Owner live M2 exit on Mac: prove the running worker artifact matches the intended main revision and project root, committed commands and effective enabled Plan approval. Sweep and route a non-UI factory-labelled GitHub issue to Support and a manual request to Development. Record Support Route=yes, Triage, Fix, successful e2e, QA and waiting Release. Record Development required-reviewed Planning, the waiting Plan visit, authenticated owner decision and Build consumption of that exact grant, then unit, QA and waiting Release; a skipped Plan visit does not qualify. Review real run reports, history and events; do not force failures or approve Release.

## Gates

1. Before build: F5.6, F5.7, F7 and F7.5 fix the named contracts; F9 fixes worker-only gate resolutions, typed expected-visit decisions and Retry authorization; S0 has answered which automation events exist. The host/adapter must provide effect correlation or the safe indeterminate-stop path. The owner approves this plan for a build run. (proves: G2)
2. After task 22: the lead reads the reviewer's report on the pure engine and runs `npm test -- tests/engine-walk.test.ts tests/engine-rework.test.ts tests/exit-checks.test.ts tests/decision-fallbacks.test.ts tests/command-block.test.ts tests/stage-brief.test.ts`. (proves: G1, G3, G4, G5)
3. After task 24: the lead alone runs `npm test`, `npm run typecheck`, `npm run build` and, when indexed, `codegraph cycles`, and records the output. (proves: G2, G3, G5, G6)
4. Preset acceptance: the lead runs `npm test -- tests/engine-support.test.ts tests/engine-development.test.ts tests/engine-events.test.ts tests/archive.test.ts tests/workstreams-api.test.ts tests/run-factory-view.test.ts` and records that both fixture items stop at the Release gate with the Acceptance 1 and 2 events and end `shipped` on Approve. (proves: G4, G6, G7)
5. Before the live walk: task 26 proves the running worker artifact matches the intended Mac/main revision, committed commands and same project root, with effective Plan approval enabled and both flow checks clear. (proves: G7)
6. Owner live M2 exit: collect evidence of Support Route=yes, Triage, Fix, successful e2e, QA and waiting Release for the non-UI issue, and Development's waiting Plan visit, authenticated owner decision and consumption of that exact grant by Build, followed by unit, QA and waiting Release. A skipped Plan visit does not qualify. Review real run reports, history and events. No push, PR, merge or `orca plugin dev load` by the team. (proves: G2, G7)

## Not in scope

1. Any screen or UI task: Workstreams, Approvals, Inbox and sidebars (F11 to F13), the Command panel, "Last run" display, flow editing, drawing the run view's factory line.
2. Gate timeouts, the Release and Plan approval gate behavior beyond what Decision 13 says, Retry copy, the escalate-after clock, Pause and Resume (F9); the approvals queue, its cards and every grant (F10, F7.5).
3. Jev modes, thresholds, "Jev reads the output", "script writes a result file", the Run command button and the Settings Commands screen (F22, F20 in M6); lead-decided decision blocks (`agent-team decide`).
4. Per-workstream caps and items-in-flight limits beyond one per workstream, remote hosts, fallback chains and Retry on another model (F16, F17).
5. Skill enforcement per stage (skills are named in the brief only; F19), UI-check evidence (F21).
6. Intake, routing rules, automations and the `factory pending` precheck (F6, F7); approval record storage and grants (F7.5); flow schema, validator and preset files (F5.6).
7. Merging, pushing or releasing anything; the Docs preset running live.
