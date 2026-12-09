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
G2: A team stage starts its lead in one worktree per item from a worker-held brief carrying the factory mark (item, block, brief digest) and needing no owner record, built from the item and the previous stage's result; Build's start consumes the `plan` record granted at Plan approval; the run it creates records item, workstream, block, rework round and project.
G3: Exit checks (`checks`, `lead`, `checks-then-jev` with its fallback, `command`, `pr-checks`) turn a closed stage run into pass, fail or unclear, and a fail or a machine-driven `no` past the one rework limit escalates instead of looping.
G4: Decision blocks decide by their configured rule first (F7's evaluator) and by the point's fallback second; the owner can answer a decision; cross-workstream links, block removal (items go back to the Inbox), one item per workstream at a time (the oldest queued routed item starts first) and the Release gate's Approve ending the item as shipped all work.
G5: The command block runs a Settings-style command in the item's worktree in both modes and both failure modes, with a time limit that counts as unclear, records exit code and duration, and a run-mode "Stop and tell me" becomes an escalation the owner can Retry.
G6: `api.workstreams` and `orca-conductor workstreams show [<id>]` serve every flow with live counts per block, the flow problem list, "Running now" and which stages use which team; the run view and the runs list carry the factory link ("Where: Support › QA →"), the rework round and limit, and "waiting on checks".
G7: The Support and Development preset flows each walk a fixture item to the Release gate and, on Approve there, to shipped, with the events, statuses and run links the design shows, all on one engine tick; runs linked to an open item are never archived away.

## Overview

Roadmap context: F8 plus the F20 commands slice, milestone M2 (umbrella [M2-FirstItemShips.md](./M2-FirstItemShips.md), sections 3.3, 3.4, 3.6, 3.7 and 4 "F8" and "F20 slice"). Depends on F5.6 (flow schema, validator, `factory.json` sections, item `projectId`/`workspaceId`, writers), F5.7 (preset teams), F6/F7 (items, intake, routing), F7.5 (the `plan` and `gate` record kinds) and S0 (which automation events exist). Builds on [M2F5.5-PlanTemplate.md](./M2F5.5-PlanTemplate.md) for the plan check and the Build brief. Unblocks F9 (gates, pause, escalation policy), F10 (approvals queue) and the M3/M4 Workstreams screens, which only draw what this plan serves.

Owns rows (umbrella section 3): 3.1 "6 in flight" count and the item-state icons set by the engine; 3.3 Team stage, Exit check options, Decision (with the fallback table), Command block (both modes), Links and rework loops, cross-workstream hand-off, flow checks (served, not drawn), removing a block, display-mode live counts and "Running now", stage numbers on runs and the run view's factory line (X15); 3.4 "must run in M2"; 3.6 run linked to item and stage, one-offs told apart, "waiting on checks", runs of open items never archived away; 3.7 the F8 events. Not owned: gate timeouts, Retry, Pause and the escalate-after clock (F9); the queue and its actions (F10); flow editing and every screen (F13, M3, M4).

Today the pieces exist but nothing joins them. A lead starts only through `api.start` (`src/worker/api.ts:322`) and asks the owner to confirm the brief, then calls `kickoff` (`kickoffTool`, `src/worker/collab.ts:1472`) which creates the run through `Store.create`. A run already carries `itemId` (`src/shared/collab.ts:197`) but nothing sets it. `WorkItems.setStage` (`src/worker/work-items.ts`) and `EventLog` have no caller. The 30-second sweep (`startSweep`, `src/worker/collab.ts:954`) reconciles members only. F8 adds the layer that moves an item through a flow: a pure `step` function in `src/shared/engine.ts` and a worker driver in `src/worker/engine.ts` that applies its effects through the existing Store, adapter and item/event writers.

Screens this plan serves (Factory.dc.html, Workstreams tab; `WorkstreamFlow.js`): workstream tabs (Development, Support, Docs) and their summary line "4 stages · 1 decision · 1 command · 2 gates · 3 items in flight"; blocks with a stage number, team, skills, exit line ("checks pass", "team lead decides", "checks, then Jev", "▷ release") and "2 reworks max" (`reworkMax`); live glow with "needs you", "working", "waiting", "escalated", "idle"; the "Running now" list (item, title, meta such as "working · EGM round 2 · 40 min", link to the run or the approval); the problem list ("nothing leads here", "it leads nowhere", "pick a team", "pick a decision point", "pick a command", "needs a yes and a no branch", "No path from Intake to an End block"); the Remove-block warning "It holds 2 items (#46, #51); they go back to the Inbox. Its links go too."; the Command panel ("What it does": "Run it, then go on" or "Check: yes or no"; "If it fails": "Stop and tell me" or "Warn and go on"; "Past this the run stops and counts as unclear."; "Last run"). The Decisions fallback column ("You pick in the Inbox", "Sent to you", "Team lead decides", "Escalate to you") comes from the same file.

## Requirements

1. A flow is read from the project root checkout (`.conductor/workstreams/<id>.flow.json`, `.conductor/factory.json`, through F5.6's flow store and project selector `{ projectId?, workspacePath? }`), never from a stage worktree. A missing or invalid flow, or a real flow problem, refuses to start the item and escalates it (`awaiting.kind: "escalation"`) with the validator's text. A real flow problem is any F5.6 validator problem on the block the item is about to enter (for example "pick a team", "pick a command", `exit command "release" is not defined`) or the flow-level "No path from Intake to an End block"; problems on blocks the item never reaches (Docs' `links` command while Development runs) never escalate it.
2. `step(flows, state, input)` in `src/shared/engine.ts` is pure (no Orca, no clock, no disk): it takes the loaded flows, an item's `ItemFlow` (F5.6) and one input, and returns the new `ItemFlow`, the effects to apply, the events to write and the item status. It treats block kinds `start`, `team`, `decision`, `gate`, `command` and `end` generically.
3. A team-stage effect starts one stage: one worktree per item (created at the first stage, reused later), a brief built from the item and the previous stage's result with the stage's skills named, held in worker memory and marked `factory: { itemId, blockId, briefDigest }` on the `PendingLaunch`, and the stage's team file (resolved by F5.6's `resolveNamedTeam`) as the lead's team. No owner record is needed to start a stage. A Build stage entered from a `plan` gate additionally consumes the F7.5 `plan` record granted at Plan approval and fails closed without it.
4. The run created at kickoff records `itemId`, `workstream`, `block`, `reworkRound` (`flow.tries[block]`) and `projectId`; a run without `itemId` is a one-off and is not counted as in flight.
5. When a stage run closes, the driver evaluates the stage's `exit.by`: `checks` (code, from the run's board), `lead` (the lead's close outcome), `checks-then-jev` (checks pass, then the Stage exit fallback while Jev is off), `command` (exit code) or `pr-checks`. The result is pass, fail or unclear; unclear uses the Stage exit or Command check fallback. A fail re-enters the same stage under the rework rule (R8): it counts as a try of that block.
6. `pr-checks` ("PR open and checks pass") shows the item as `waiting` ("waiting on checks") until the checks settle; where S0 says `ci_passed` and `pr_merged` events fire the hand-off follows them, otherwise the engine tick polls.
7. A decision block with a `rule` (F5.6) is answered by F7's `evaluateDecisionRule`; the answer `undecided`, or a block with no `rule`, goes to the point's fallback from `decisions.<point>.fallback` (F5.6 keys `send-to-owner`, `team-lead`, `escalate`, `hold`; defaults in F5.6): `send-to-owner` parks the item as a decision card (`awaiting.kind: "decision"`, code `decision-sent-to-you`); `escalate` escalates; `hold` parks it quietly. Only Plan check stays in code (`validatePlan`). The owner answers a parked decision with the engine input `decision` (`by: "owner"`, yes or no); F10 adds the card. `team-lead` applies to the Stage exit check only. M2 does not support lead-decided decision blocks (`by: "lead"`, or a `team-lead` fallback on a decision point): the engine treats them as `send-to-owner` and says so in the reason; neither preset uses one. Jev stays off in M2.
8. One rework rule (F5.6, "The rework rule"): the counter is `flow.tries[blockId]`, the limit is the entering link's `max`, else the block's `reworkMax`, else `gates.reworkLimit` (default 2), plus `flow.extraRounds[blockId]`. A machine loop (decision or command `no`, exit-check failure) that would start try `tries + 1` past the limit does not walk on: the item escalates (`code: "rework-limit"`, `linkId`, `round`, `limit`), stays at the failed stage and writes one `escalated` event; F9's Retry adds one round. The owner's gate `changes` is counted and never blocked. The run view builds "Round 2 of 2" from the run and the flow.
9. A link target may be `<workstream>/<block>`; the item moves into the other flow with a visit in the new workstream (visit `stage` is the block id).
10. A block removed from a flow file sends each item it holds back to the Inbox (status `open`, `flow` set to null, the visit closed with a note, an event); the item keeps its worktree and its runs.
11. At most one item per workstream is in flight at a time in M2. An item that is routed (entry visit) with `flow: null` is queued; the engine tick starts the oldest queued item per workstream (by creation time) and skips items with `flow.takenOver`. While the factory is paused (F5.6 `isPaused`, read through the start guard F9 supplies) no stage starts.
12. The command block resolves its command by id from `factory.json` `commands` (F5.6: `id`, `name`, `line`, `timeoutMinutes`) or from the block's `oneOff` line, runs it in the item's worktree in a new Orca terminal and reads the exit code. Check mode: exit 0 follows `yes`, any other exit follows `no` (a try of the target block, under R8), a time-out is unclear (Command check fallback). Run mode: exit 0 goes on; a failure or time-out follows `onFail`, `stop` ("Stop and tell me": the item escalates with `code: "command-stopped"`; F10 shows it as an escalation card with Retry, which re-runs the command) or `warn` ("Warn and go on": a `command/warned` event and the next block). Events are `command/started`, `command/finished`, `command/timed-out`, `command/warned`.
13. `api.workstreams` (project selector, `allProjects` on reads) returns, per flow, F5.6's names: `id`, `name`, `color`, blocks with stage number, kind, `title`, team, skills, `exit: { by, command }`, `reworkMax` and live state (`working`, `waiting`, `needs`, `escalated`, `idle`) with item counts; the summary counts; the flow problem list; "Running now" rows; and, for every team file, the stages that use it. `orca-conductor workstreams show [<id>]` (`--json`, `--project <id|path>`, `--all-projects`) prints the same; F5.6 owns `list|check|presets|install`.
14. `Store.archiveEnded` never archives a closed run whose `itemId` belongs to an item that is not `shipped` or `ended`.
15. Every transition the engine causes writes the events in the ledger in Design (actions exactly as F5.6's table), each with `itemId`, `projectId`, `runId` when one exists and an `actor`; a refused or repeated effect writes nothing twice.
16. The Support and Development preset flows run a fixture item to the Release gate in tests with fake adapter, fake clock and fake team runs, and an Approve there ends it as shipped; the live run on this repo is the owner's M2 exit check, after the owner has committed the `unit`, `e2e` and `release` commands (F5.6 task 10).
17. `RunView` and the runs list row carry the factory link for a run with `itemId`: the item id and title, the workstream name and block title ("Where: Support › QA →", linking to the Factory), `reworkRound` and its limit, and `waiting on checks` while the item awaits `pr-checks`; a one-off run carries none of these.
18. The engine has one timer. Its tick rides the existing 30-second sweep; F9's liveness pass (`main.ts`) and every other periodic engine duty register on the engine tick (`engine.onTick`) and add no second interval.
19. Approve at the Release gate means the owner merged or released it themselves and marks the item `shipped`. Development's Release team stage (`rel`) runs only if `factory.json` `gates.runReleaseStage` is true (default false); with false, the gate's `approved` link ends the item as shipped (`conductor/shipped`) and `rel` is not entered. Support's gate `approved` leads to its End block, also shipped by the owner; the factory merges nothing.

## Decisions

1. Paths are `.conductor/`: flows in `.conductor/workstreams/<id>.flow.json`, settings in `.conductor/factory.json`, as README "Project files: `.conductor/`" and `AGENTS.md` set. The umbrella plan's `.agents/...` paths are superseded by `main` 0.9.0.
2. The run field for "round" is `Run.reworkRound` (optional, 1-based, equal to `flow.tries[block]`), not `round`. `Run.round` and `Run.rounds` already mean the team's review rounds (`src/shared/collab.ts:199-201`); reusing the name would corrupt them. `Run.workspaceId` already exists and means the lead's workspace, so only `workstream`, `block`, `reworkRound` and `projectId` are added, all optional so legacy runs and archives load unchanged.
3. Engine state lives on the item, not on the run, in F5.6's `WorkItem.flow` (`ItemFlow`: `workstream`, `block`, `seq`, `tries`, `extraRounds`, `awaiting`, `held`, `takenOver`, `clockFrom`, `lastResult`, `workspacePath`). F8 adds no item field and no private state type: there is no `ItemFlowState`, no `reworks` map and no `visitsPerBlock`. F8 adds the writers `WorkItems.setFlowState`, `attachRun` and `returnToInbox` (F5.6 "WorkItem.flow"), written under `work.lock`. Old items load with `flow` null.
4. The engine is pure plus a driver. `step` decides; the driver (`src/worker/engine.ts`) serializes per item, calls `step`, persists the state and events first, then applies the effects through ports (`StageRunner`, `ExitEvaluator`, `Decider`, `CommandRunner`, `PrChecks`). Effects carry `effectId = <itemId>:<seq>:<n>` so a restart that replays a persisted, unapplied effect cannot start a stage twice.
5. Stage starts are worker-issued (X1, F5.6 Decision 17). The driver builds the stage brief in worker memory and puts it on a `PendingLaunch` marked `factory: { itemId, blockId, briefDigest }`; an agent cannot set the mark. The lead is still a real agent: it receives the brief and calls `kickoff`; kickoff checks that the brief's digest equals `briefDigest` and starts without `userConfirmation` and without an owner record. Any other pending launch keeps the existing owner-confirmation path. The owner records sit at the gates only: Plan approval's Approve grants the `plan` record on the plan digest and Build's start consumes it through the F7.5 port (`PlanApprovals.consume(itemId, planDigest)`; missing, replayed or changed refuses and escalates); the Release gate's Approve grants the F7.5 `gate` record (scope `{ repo, itemId, blockId, visitAt }`), which F9 and F10 grant and F8 does not consume, because the Release gate ends the item (Requirement 19). F8 registers no grant on the socket (X2).
6. The rework rule is F5.6's one rule, applied by `step`: counter `flow.tries[blockId]`, limit = entering link's `max`, else block `reworkMax`, else `gates.reworkLimit` (default 2, range 1 to 5), plus `extraRounds`; "limit 2" means two tries; the Approvals design "Retry limit: 2 rounds, both used. Retry adds a third round" matches. An exit-check failure counts as a try of the target block (the stage re-enters itself, limit = `reworkMax`, else `gates.reworkLimit`). Machine loops escalate; the owner's own gate `changes` is counted and never blocked. The field is `reworkMax`, not `retry`. F9 owns the policy copy, Retry and the escalate-after clock.
7. Decision blocks use the configured `rule` (F5.6 "Decision rules"): F7's `evaluateDecisionRule` (`src/shared/routing.ts`) returns yes, no or undecided from the item's facts (labels, kind, files). Support's Route ships `{ when: [labels ui, filesUnder src/ui/], answer: "no", otherwise: "yes" }`: yes is code (Triage), no is UI, and an item with no signal goes to Triage, not to the owner. Only Plan check stays in code: the plan found in the item's worktree validates with F5.5 `validatePlan` and its review evidence passes; yes means complete, no means gaps (the errors become the rework note). Undecided or a missing rule takes the fallback.
8. Exit-check semantics: `checks` is deterministic from the closed run (outcome `done`, every non-dropped board task `done`, ended by the lead, not `lead-gone`/`replaced`); `lead` reads the lead's close (`outcomeBy: "lead"`, outcome `done` passes, `partial`/`failed`/`cancelled` fails); `checks-then-jev` runs `checks` and then, Jev being off, the `exit` fallback (default `team-lead`, i.e. the `lead` check). A superseded run (`endReason: "replaced"`) is followed through `supersededBy` to the last run of the stage. The `team-lead` fallback exists for stage exit only (X8); a lead never answers a decision block in M2.
9. Commands are read from the project root checkout only, never from the item's worktree, so a PR cannot change what the factory runs. The terminal line is wrapped to print a marker with the exit code (`[conductor:cmd:<token>] exit <n>`); the driver reads it from the terminal on the tick. No marker by the time limit is unclear. A `oneOff` line in a block is allowed because F5.6's schema allows it, and is logged in `command/started`. A run-mode "Stop and tell me" is an escalation (`command-stopped`) the owner can Retry, not a silent `needs` (X8).
10. One engine tick (F8-b). The tick is called from the existing 30-second sweep (`startSweep`, optional `onTick`); it polls commands and PR checks, notices closed runs the status listener missed, detects a lead that ended before kickoff, reconciles removed blocks and starts the oldest queued item per workstream (F7-b). F9's liveness pass and gate clocks register on `engine.onTick(name, fn)` (a handler may skip ticks to keep its own 120-second cadence); no second timer is created. The `ci_passed`/`pr_merged` hand-off is added only for the events S0 confirms.
11. Block removal and flow edits are reconciled by the driver (on each tick and when F5.6's reader reports a changed flow file): items on a removed block go back to the Inbox; their runs are not stopped. F7's "already routed" guard reads `flow` (F5.6 handshake), so a returned item can be routed again.
12. The F20 slice stays minimal: no "Run command" button, no "Jev reads the output", no result-file protocol, no Settings screen.
13. Release gate semantics (F10-a): Approve means "I merged or released it myself". The engine reads `gates.runReleaseStage` (default false); with false, a release-purpose gate's `approved` link to a team stage ends the item `shipped` and skips that stage; with true, the Release team stage runs and its `command` exit (`release`) applies. Support's gate leads to its End block and ends the item shipped. Nothing the factory does merges or releases.
14. The run view's factory line and "waiting on checks" are served by F8 (X15): fields on `RunView` and the runs list row. The panel drawing is M3/M4 and the design canvas is unchanged; this plan has no UI task.
## Design

### Engine shape (applies to: 3, 6, 10)

```ts
// src/shared/engine.ts  (ItemFlow, ItemAwaiting, StageResult come from F5.6)
export type EngineInput =
  | { type: "enter"; workstream: string; block?: string; at: string }   // routed, or cross-flow
  | { type: "stage-closed"; runId: string; outcome: RunOutcome | null; by: "lead" | "plugin" | null; endReason: EndReason | null; tasks: TaskFacts; note: string; at: string }
  | { type: "exit-result"; result: "pass" | "fail" | "unclear"; detail: string }
  | { type: "decision"; answer: "yes" | "no" | null; by: "rule" | "fallback" | "owner"; detail: string }
  | { type: "command-result"; exitCode: number | null; timedOut: boolean; durationMs: number }
  | { type: "checks-result"; result: "pass" | "fail" | "pending"; detail: string }
  | { type: "gate-resolved"; decision: "approved" | "changes"; note: string; endHere?: boolean }   // F9/F10 call it
  | { type: "retry" }                       // F9: extraRounds[block] += 1, then follow the link
  | { type: "block-removed"; block: string };
export type Effect =
  | { id: string; type: "start-stage"; workstream: string; block: string; round: number; consumePlan: boolean; note: string }
  | { id: string; type: "evaluate-exit"; runId: string; how: ExitBy }
  | { id: string; type: "decide"; point: string | null; question: string; rule: DecisionRule | null }
  | { id: string; type: "run-command"; command: string; mode: "check" | "run"; timeoutMin: number }
  | { id: string; type: "park"; awaiting: Omit<ItemAwaiting, "at"> };
export function step(flows: FlowSet, state: ItemFlow | null, input: EngineInput): { state: ItemFlow | null; effects: Effect[]; events: FactoryEventDraft[]; status: WorkItemStatus; visit: VisitChange | null };
```

`FlowSet` is the loaded, validated flows by id (F5.6's flow type), so a `<workstream>/<block>` target resolves inside `step`. `step` never reads the clock: timestamps come in on the input (`at`) and the driver. The walk for each kind: `start` follows its single `next`; `team` emits `start-stage` (`awaiting.kind: "stage-run"`), and on `stage-closed` emits `evaluate-exit`; `decision` emits `decide` (rule first), and `yes`/`no` follow the matching link; `command` emits `run-command`; `gate` parks (`awaiting.kind: "gate"`, status `needs`) and follows `approved`/`changes` on `gate-resolved`; `end` ends the walk with status `shipped`. A release-purpose gate whose `approved` link leads to a team stage and `gates.runReleaseStage` is false ends the walk as `shipped` instead (Decision 13). Any state or input that does not fit (an `exit-result` while nothing awaits it, a second `stage-closed` for the same run) returns the original state with no effects, so replays are harmless.

### Rework, escalation, cross-flow, removal (applies to: 6)

`step` applies F5.6's rework rule. Entering team block B (by a link or by its own failed exit check) starts try `tries[B] + 1`. Machine loops (decision or command `no`, exit-check failure) are refused when `tries[B] >= limit + extraRounds[B]`, with limit = link `max`, else B's `reworkMax`, else `gates.reworkLimit`: the result is `awaiting: { kind: "escalation", code: "rework-limit", linkId, round, limit }`, status `escalated`, one `conductor/escalated` event, and no move. A gate `changes` link increments `tries[B]` and is never refused. `retry` raises `extraRounds[B]` by one and follows the link at once. The brief of a reworked round carries the last failure (`lastResult.failure`) so the team does not repeat itself. A cross-workstream link changes `flow.workstream`, adds a visit in the new workstream and writes `conductor/handed-off` ("Triage handed #46 to Development › Planning"). `block-removed` resets an item on that block to the Inbox: status `open`, `flow` null, the visit closed with a note, `conductor/returned-to-inbox`.

### Exit checks (applies to: 4, 14)

`src/shared/exit-checks.ts` holds the pure evaluators (`checksPass(run)`, `leadDecides(run)`, `chainRuns(run, lookup)`) returning `{ result: "pass" | "fail" | "unclear", detail }`. Unclear means: the run ended `lead-gone`, ended `replaced` with no successor, or the board was empty. `checks-then-jev` is `checksPass` then the `exit` fallback from `factory.json`. `exit.by: "command"` delegates to the command runner (`exit.command` is a command id); `pr-checks` delegates to `PrChecks` (`src/worker/pr-checks.ts`), which reports `pending` while checks run (item `waiting`, run header "waiting on checks"), `pass`, `fail` or `unclear` after its time limit. The Release stage (`exit: { by: "command", command: "release" }`) reaches the same runner when `gates.runReleaseStage` is true.

### Decisions and fallbacks (applies to: 5, 14)

`src/shared/decision-fallbacks.ts` holds `resolveDecision(block, answer, settings)`: the effective fallback of a point is `decisions.<point>.fallback`, else F5.6's default for the point (`route` `send-to-owner`, `plancheck`, `docscheck`, `cmdcheck`, `uicheck` `send-to-owner`, `exit` and `rolestart` `team-lead`, `stuck` `escalate`, `inject` `hold`). Resolution for a decision block: its `rule` through F7's `evaluateDecisionRule` (yes or no is final); Plan check by the code rule; otherwise the fallback. `send-to-owner` parks the item (`awaiting: { kind: "decision", code: "decision-sent-to-you", point }`, status `needs`) and F10 shows a decision card whose Answer yes or Answer no calls the engine input `decision` (`by: "owner"`); `escalate` parks `escalation`; `hold` parks quietly; `team-lead` on a decision block (and `by: "lead"`) is not supported in M2 and is treated as `send-to-owner` with that reason. `team-lead` is honoured for the Stage exit check, where the lead's own close (`leadDecides`) is the answer; nothing sends a question to a lead. Every resolution writes `decision/decided` or `decision/sent-to-you` with who decided. The driver's `Decider` (`src/worker/decisions.ts`) finds the Planning plan in the item's worktree: among the files under `docs/plans/` that are new or changed since the worktree's base it takes the one whose header is `Template: conductor-plan v1` and ignores `*.review.md` and `*.resolve.md` (F8-a); zero or several such files is undecided and takes the Plan check fallback. It validates the plan with `validatePlan` and `importPlan` (`src/worker/plan-import.ts`). For rule-based decisions it builds the item facts for F7 (labels, kind, files from the item text and the triage run's board files).

### Stage start, worktree and run link (applies to: 8, 11, 12)

The first stage of an item creates its worktree through the adapter (`createWorkspace`, `src/worker/adapter.ts:502`, branch name from the item id and title) and records `workspacePath` and `workspaceId`; later stages call the same start path with that existing workspace (`StartInput.workspacePath`). `StageRunner` extracts the start logic of `api.start` (`src/worker/api.ts:322`) into a function that takes the stage's team file, the built brief and the mark `factory: { itemId, blockId, briefDigest }` plus the link `{ itemId, workstream, block, reworkRound, projectId }`; the mark and link are stored on `PendingLaunch.lead` and `LeadSession` (`src/worker/store.ts:85`), then copied into the run by kickoff. Only the worker code path can set the mark; the `agent-team` tools and the socket do not accept it. Kickoff for a marked launch recomputes the brief digest and starts without `userConfirmation`; a mismatch refuses. For the stage entered from a `plan` gate, `StageRunner` first consumes the F7.5 `plan` record (`PlanApprovals.consume`); no record is a typed refusal and an escalation. `src/shared/stage-brief.ts` builds a `Brief` from the item (title, details, source reference), the flow's goal for the stage (team goal text stays on the team), the previous stage's `StageResult` (outcome note, plan path, files), skills named as a constraint ("Use these skills: egm-draft, egm-review"), the exit check as acceptance ("Done when: checks pass"), the standing out-of-scope line "Do not merge or release; the factory never does". The factory start prompt in `src/shared/prompt.ts` says that the brief is approved and kickoff runs at once, and that it overrides any "show the brief to the user and wait for confirmation before kickoff" line in the preset team's goal (the `plan-build` goal says exactly that; F5.7-a). A lead that has not called kickoff within the launch time limit (default 10 minutes, a constant) or whose terminal ends first escalates the item (`conductor/escalated`, code `lead-never-started`).

### Commands, F20 slice (applies to: 7, 9)

`src/shared/command-block.ts` holds the pure parts: `commandOutcome(mode, onFail, exit)` giving `follow: "yes" | "no" | "next" | "stop" | "warn"`, the terminal wrapper `wrapLine(line, token)`, the marker parser, and the time-limit rule (a missing marker at the limit is `unclear`). `src/worker/commands.ts` runs a command: `adapter.runInTerminal(path, wrapped, title)` (a new method on `OrcaAdapter` using `terminal create --worktree path:<worktree> --command`, as `OrcaAdapter.mail` already does at `src/worker/adapter.ts:539`), then reads the marker with `adapter.readTerminal` on each tick, closes the terminal when done, and returns `{ exitCode, timedOut, durationMs }`. The command is resolved by id from `factory.json` `commands`. Events: `command/started`, `command/finished` (exit code, duration in `data`), `command/timed-out`, `command/warned`. A `stop` failure writes `conductor/escalated` with `data.code: "command-stopped"`; Retry (F9/F10) re-runs the command. The Settings "Last run" line is the latest `command/finished` event for that command id, so no new store is needed.

### Events written (applies to: 10, 13, 14, 15, 21)

Actions are exactly F5.6's "Event actions" table; this plan writes the rows below and no other. Each row is `kind/action`, written once per cause. F9 writes gate waiting, skipped, approved, sent back and held; F6/F7 write intake and routed events; F7.5 writes approval events.

| Event | When | actor | data |
| --- | --- | --- | --- |
| `conductor/stage-started` | a stage's lead is launched ("Stage Fix started with team bug-fix") | conductor | team, round |
| `conductor/stage-moved` | an exit check passed or a link was followed | conductor | from, to, link |
| `conductor/handed-off` | a cross-workstream link was followed | conductor | from workstream, to workstream |
| `conductor/shipped` | an End block was reached, or the Release gate's Approve ended the item (Decision 13) | conductor | End title |
| `conductor/escalated` | `rework-limit`, `invalid-flow`, `flow-problems`, `lead-never-started`, `command-stopped`, a refused `plan` record | conductor | code, reason, round, limit |
| `conductor/returned-to-inbox` | block removed | conductor | removed block |
| `team/finished` | a stage run closed | lead role or "plugin" | outcome, endReason |
| `decision/decided` | a rule, the owner or a fallback answered | rule, you or conductor | point, answer |
| `decision/sent-to-you` | a fallback parked the item | conductor | point, reason |
| `command/started`, `command/finished`, `command/timed-out`, `command/warned` | command block or `command` exit check | conductor | command id, exit code, duration |
| `automation/handoff-fired` | a `ci_passed` or `pr_merged` event moved a stage (only if S0 confirms them) | automation | event, PR |

### Engine tick (applies to: 10, 13, 14, 15)

`startSweep` (`src/worker/collab.ts:954`) already reconciles members every 30 s; the engine tick is called from the same interval (the sweep gets an optional `onTick`), and `engine.onTick(name, fn)` lets F9 register its liveness pass (today a separate 120-second timer in `main.ts`) so there is one timer (F8-b). The engine's own tick: re-evaluates closed stage runs whose `team/finished` event is not yet written (a missed status event or a worker restart); polls running commands and PR checks; escalates leads that ended before kickoff; starts the oldest queued routed item per workstream (an item with an entry visit and `flow: null`, not `takenOver`, one in flight per workstream, factory not paused) (F7-b); and reconciles removed blocks. `Store.onChange` (`src/worker/main.ts:144`) also feeds the driver so a run that closes is seen at once.

### Archive rule (applies to: 16)

`Store.archiveEnded` (`src/worker/store.ts:290`) keeps the newest 80 closed runs in memory and archives older ones. It takes a predicate `keep(run)`, supplied by `main.ts` from the item cache, and skips runs for which it is true: `run.itemId` is set and the item is not `shipped` or `ended`. The count of 80 is over the remaining closed runs. A shipped or ended item's runs age out normally.

### `api.workstreams` and the run view (applies to: 17, 18, 19)

`WorkstreamsView` in `src/shared/views.ts`, built by `src/worker/workstreams.ts` on top of F5.6's `api.flows` and the items and runs, for the project selector (`allProjects` on reads):

1. `workstreams[]`: `id`, `name`, `color`, `summary` (`stages`, `decisions`, `commands`, `gates`, `inFlight`; Development reads 4 stages, 1 decision, 1 command, 2 gates), `blocks[]`, `problems[]` (F5.6 validator output), `running[]`.
2. `blocks[]`: `id`, `kind`, `stage` (number such as 3 or 3a), `title`, `team`, `lead` (agent/model shown), `roles` (count), `skills`, `exit: { by, command }`, `reworkMax`, `live: { items, state }` where `state` is the most urgent of `escalated`, `needs`, `waiting`, `working`, else `idle`.
3. `running[]`: `itemId`, `title`, `blockId`, `state`, `since`, `round`, `rounds`, `go: { to: "run" | "approvals", id }` (the run for working items, the approval for needs). The UI builds "working · EGM round 2 · 40 min" from these fields; the worker does not format it.
4. `teams`: for each team file, `[{ workstream, stage }]`, for "Used by Development › Build" and "Not used by any stage".
5. Every call reads the flows from the project root checkout; a flow that fails validation is returned with `problems` and no live counts.

`orca-conductor workstreams show [<id>] [--json] [--project <id|path>] [--all-projects]` prints a table per flow (stage, kind, team, exit, items, state) and the problems; `list|check|presets|install` stay F5.6's.

`RunView` (`src/shared/views.ts`) and the runs list row gain an optional `factory` object, present only when the run has `itemId`: `{ itemId, itemTitle, workstreamId, workstreamName, blockId, blockTitle, stage, round, limit, waitingOn: "checks" | null }`. `round` is `run.reworkRound`; `limit` is resolved by the F5.6 rule (link `max`, else `reworkMax`, else `gates.reworkLimit`, plus `extraRounds`); `waitingOn` is `"checks"` while the item's `awaiting.kind` is `checks`. The view carries data only: the UI builds "Where: Support › QA →" (a link to the Factory item), "Round 2 of 2" and "waiting on checks" in M3/M4.

## Constraints

1. Follow `AGENTS.md`: two-space indentation, double quotes, named exports; shared domain logic stays free of Orca calls (`src/shared/engine.ts`, `exit-checks.ts`, `decision-fallbacks.ts`, `command-block.ts`, `stage-brief.ts` import nothing from `src/worker/`).
2. Run changes go through `Store.mutate`; item changes through `WorkItems` under `work.lock`; events through `EventLog`. Return the original run for a no-op; never mutate in place.
3. New Run, LeadSession, PendingLaunch and WorkItem fields are optional; legacy run files, archives and item files load unchanged.
4. Validate flows and settings with the F5.6 Zod schemas; do not add a second parser. No new dependencies. Use F5.6's names only (`color`, `name`, `exit: { by, command }`, `reworkMax`, `ItemFlow`, the event action table); where a name is missing, use the closest F5.6 name and list it in Open Questions.
5. Preserve distinct transport, worker and host failures: a command that cannot start, a stage that cannot launch and a `plan` record that does not verify are different escalation reasons, never a silent pass.
6. Settings, flows and commands are read from the project root checkout only (umbrella decision 5). Nothing in this plan merges, pushes or releases. No grant (approve, send back, undo, retry, take over) is added to the socket, `createApi` or `ClientDeps`; grants go through F7.5's panel-only `approval-grants.ts`.
7. Prompts live in `src/shared/prompt.ts`; no UI copy is added (no UI task).
8. Do not hand-edit `dist/`. Keep tests in the suites named in the tasks; clean temporary storage and sockets.

## Risks

K1 — a worker restart replays an unapplied effect and starts a stage or command twice — level 4 — guard: persist state and events before applying effects, key every effect by `effectId`, and test replay after a crash between persist and apply — task 10
K2 — `factory.json` commands run arbitrary lines in the item's worktree, so a changed file could execute attacker text — level 4 — guard: read commands only from the project root checkout, log the line in `command/started`, and refuse a block whose command id is unknown instead of falling back to a typed line — task 9
K3 — a worker-held stage start skips owner confirmation, so a forged mark or a changed brief could start work, and a Build could start without the owner's plan approval — level 4 — guard: the `factory` mark exists only on worker-built `PendingLaunch` objects (no socket or `agent-team` path sets it), kickoff recomputes the digest and fails closed on a mismatch, and Build's start consumes the F7.5 `plan` record bound to the plan digest and refuses without it — task 12
K4 — the engine and F9 both count rework or write escalations and drift apart — level 3 — guard: one counter `flow.tries` and one limit rule (F5.6), F9 only adds `extraRounds` through Retry and the setting, and the ledger test asserts one `escalated` event per cause — task 6
K5 — editing a flow while items are in flight orphans them or double-starts a stage — level 3 — guard: reconcile removed blocks on every tick and test removal of the awaited block, of an unrelated block, and of a link — task 15
K6 — runs linked to an open item pile up in memory and the runs list — level 2 — guard: the keep rule only covers items not shipped or ended, and the test archives past 80 closed runs with one open item — task 16
K7 — the tick and the status listener evaluate the same closed run twice — level 3 — guard: `step` ignores a second `stage-closed` for the same run id and the ledger test asserts one `team/finished` per run — task 13
K8 — the M2 exit run escalates because `unit`, `e2e` or `release` are undefined, or Approve at the Release gate triggers an untested Release stage — level 3 — guard: the owner commits the commands before the live walk (task 26, F5.6 task 10), `gates.runReleaseStage` defaults to false so Approve ends the item as shipped, and tests cover both settings — task 10
K9 — a second timer for F9 or a held start makes stage starts race with the pause switch — level 2 — guard: one interval, F9 registers on `engine.onTick`, and the start guard is checked immediately before every start — task 13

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
- Files: `src/shared/collab.ts`, `src/worker/store.ts`, `tests/factory-run.test.ts`
- Done when: `Run` has optional `workstream`, `block`, `reworkRound`, `projectId` (alongside the existing `itemId`); `PendingLaunch` carries an optional `factory` mark `{ itemId, blockId, briefDigest }` and `PendingLaunch.lead` and `LeadSession` carry the link `{ itemId, workstream, block, reworkRound, projectId }`; `normalizeRun` keeps absent fields absent for legacy runs; `createRun` accepts the link. `tests/factory-run.test.ts` proves a legacy run and a legacy archive load unchanged, a run created with the link round-trips through `Store` save and load, and a one-off run has `itemId: null`. `npm test -- tests/factory-run.test.ts tests/archive.test.ts` and `npm run typecheck` pass.
- Detail: umbrella 3.6 says "round"; `Run.round` already exists, so the new field is `reworkRound` (Decision 2).

### 2. Add the flow writers
- Role: `builder-core`
- After: none
- Files: `src/worker/work-items.ts`, `tests/work-items-engine.test.ts`
- Done when: on F5.6's `WorkItem.flow` (`ItemFlow`, already declared with `normalizeWorkItem`), `WorkItems.setFlowState(id, flow, status, now)`, `attachRun(id, runId, now)` (sets the current visit's `runId`) and `returnToInbox(id, note, now)` (status `open`, `flow` null, closes the visit with the note) run under `acquireWorkLock` and call `onChange`. Tests cover lock use, a damaged record refusing the write, and legacy items. `npm test -- tests/work-items-engine.test.ts tests/work-items.test.ts` and `npm run typecheck` pass.
- Detail: F5.6 owns the type, schema and the other item fields; this task adds no field and no private state type (Decision 3).

### 3. Write the pure transition function
- Role: `builder-core`
- After: 2
- Files: `src/shared/engine.ts`, `tests/engine-walk.test.ts`
- Done when: `step`, `EngineInput` and `Effect` exist as in Design "Engine shape", using F5.6's flow types, `ItemFlow` and `ItemAwaiting`. Tests walk a synthetic flow with every block kind from Start to End, check the same input gives byte-equal output, check a stray or repeated input returns the original state with no effects, check a release-purpose gate with `gates.runReleaseStage` false ends `shipped` and with true enters the Release stage, and assert `engine.ts` imports nothing from `src/worker/`. `npm test -- tests/engine-walk.test.ts` and `npm run typecheck` pass.

### 4. Write the exit-check evaluators
- Role: `builder-core`
- After: 3
- Files: `src/shared/exit-checks.ts`, `tests/exit-checks.test.ts`
- Done when: `checksPass`, `leadDecides` and `chainRuns` return pass, fail or unclear per Decision 8, and `checks-then-jev` resolves to `checks` plus the `exit` fallback. Fixed run fixtures cover: all tasks done, a dropped task, an open task, lead outcome done/partial/failed/cancelled, `lead-gone`, `replaced` with and without `supersededBy`, an empty board. `npm test -- tests/exit-checks.test.ts` and `npm run typecheck` pass.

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
- Done when: `step` applies F5.6's rework rule: it increments `flow.tries[block]` on each entry, escalates (`awaiting.kind: "escalation"`, `code: "rework-limit"`, status `escalated`, one `conductor/escalated`) when a machine loop (decision or command `no`, exit-check failure) would pass the limit (link `max`, else `reworkMax`, else `gates.reworkLimit`, plus `extraRounds`), counts a gate `changes` without ever blocking it, re-enters a failed stage as the next round with the failure in `lastResult`, follows `<workstream>/<block>` targets (`conductor/handed-off`), accepts the F9 `retry` input (`extraRounds` plus one, then follows the link), and resets an item on a removed block (`block-removed`) to the Inbox. Tests cover limits 1, 2 and 5, a link `max` overriding `reworkMax`, an exit-check failure past the limit, a back-edge `no`, retry, a hand-off, and removal of the awaited block. `npm test -- tests/engine-rework.test.ts tests/engine-walk.test.ts` and `npm run typecheck` pass.

### 7. Write the pure command-block logic
- Role: `builder-core`
- After: 3
- Files: `src/shared/command-block.ts`, `tests/command-block.test.ts`
- Done when: `commandOutcome(mode, onFail, result)` returns `yes`/`no` (check mode), `next`/`stop`/`warn` (run mode) and `unclear` for a time-out in either mode; `wrapLine` joins multi-line commands with `; ` and appends the marker print; `parseMarker` reads `[conductor:cmd:<token>] exit <n>` and ignores look-alike text from other tokens. Tests cover both modes and both failure modes, time-outs, a non-zero exit, multi-line commands and a marker split across terminal lines. `npm test -- tests/command-block.test.ts` and `npm run typecheck` pass.

### 8. Write the stage-brief builder
- Role: `builder-core`
- After: 3
- Files: `src/shared/stage-brief.ts`, `tests/stage-brief.test.ts`
- Done when: `buildStageBrief(item, flow, block, previous, round)` returns a `Brief` plus its digest: item title and details and source reference in the goal, the previous stage's note, plan path and files, skills as a constraint, the exit check as acceptance, the no-merge out-of-scope line, and for a reworked round the last failure. The same inputs give the same digest. Tests cover a first stage, a Build stage with a plan path, a reworked round, and no skills. `npm test -- tests/stage-brief.test.ts` and `npm run typecheck` pass.

### 9. Run commands in an Orca terminal
- Role: `builder-core`
- After: 7
- Files: `src/worker/adapter.ts`, `src/worker/commands.ts`, `tests/commands.test.ts`
- Done when: `OrcaAdapter.runInTerminal(path, line, title)` creates a terminal in a worktree (as `mail` does at `src/worker/adapter.ts:539`); `CommandRunner.start/poll` resolves a command id from the project root's `factory.json` `commands` (an unknown id is a typed refusal), runs the wrapped line, reads the marker through `adapter.readTerminal`, applies the time limit, closes the terminal and returns `{ exitCode, timedOut, durationMs }`. Tests use a fake adapter: pass, non-zero, time-out, unknown id, a worktree-local `factory.json` ignored, and a terminal that dies. `npm test -- tests/commands.test.ts` and `npm run typecheck` pass.

### 10. Build the engine driver core
- Role: `builder-core`
- After: 6, 8
- Files: `src/worker/engine.ts`, `tests/engine-driver.test.ts`
- Done when: `createEngine(deps)` exposes `startItem(itemId)`, `handle(itemId, input)`, `tick()`, `onTick(name, fn)` and `recover()`. It serializes per item, calls `step`, persists the new state, status and events (`setFlowState`, `EventLog`) before applying effects through the injected ports, marks effects applied, and replays an unapplied effect once after `recover()`. Before a start it enforces one item per workstream, the start guard (paused, supplied by F9, default F5.6 `isPaused`) and the flow check (a real flow problem on the block to enter, or an invalid flow, escalates with the validator's text; problems on blocks the item never reaches do not). `tick()` starts the oldest queued routed item (entry visit, `flow` null, not `takenOver`) per workstream. Tests with fakes cover ordering, a crash between persist and apply (no double start), the queue order, paused, a taken-over item, an item whose flow has a real problem (escalated) and one whose problem is on an unreached block (not escalated). `npm test -- tests/engine-driver.test.ts` and `npm run typecheck` pass.

### 11. Start a stage in the item's worktree
- Role: `builder-core`
- After: 1, 10
- Files: `src/worker/stage-runner.ts`, `src/worker/api.ts`, `src/worker/hooks.ts`, `tests/stage-runner.test.ts`
- Done when: the start logic of `api.start` is a reusable function; `StageRunner.start(effect)` creates the item's worktree at the first stage (recording `workspacePath` and `workspaceId`) or reuses it later, launches the lead of the stage's team file (resolved by `resolveNamedTeam`) with the built brief as a worker-held pending brief marked `factory: { itemId, blockId, briefDigest }` and the link on `PendingLaunch.lead`, and returns the lead's terminal; for a stage entered from a `plan` gate it first consumes the F7.5 `plan` record through the `PlanApprovals` port (a missing, replayed or changed record refuses with a typed error and escalates). No owner record is needed otherwise. Ordinary `api.start` behavior and its tests are unchanged. `npm test -- tests/stage-runner.test.ts tests/launch.test.ts tests/worker.test.ts` and `npm run typecheck` pass.

### 12. Accept the marked brief at kickoff
- Role: `builder-core`
- After: 11
- Files: `src/worker/collab.ts`, `src/shared/prompt.ts`, `tests/stage-kickoff.test.ts`
- Done when: `kickoffTool` accepts a pending brief that carries the worker-set `factory` mark without `userConfirmation` after recomputing the brief digest (a changed brief refuses with a typed error and no run); neither the socket nor any `agent-team` tool can set the mark; kickoff copies the link into `createRun`, calls `WorkItems.attachRun`, and keeps the existing owner-confirmation path for every other brief. The lead start prompt for a factory stage says the brief is approved, to run kickoff at once, and that this overrides any "show the brief to the user and wait for confirmation before kickoff" line in the team's goal (the `plan-build` preset goal, F5.7-a). `tests/stage-kickoff.test.ts` also asserts no grant name (approve, send back, undo, retry, take over) is in `createApi` or `ClientDeps`. `npm test -- tests/stage-kickoff.test.ts tests/confirm-chat.test.ts tests/worker.test.ts` and `npm run typecheck` pass.

### 13. Observe closed runs and run the single engine tick
- Role: `builder-core`
- After: 9, 12
- Files: `src/worker/engine.ts`, `src/worker/collab.ts`, `src/worker/main.ts`, `tests/engine-liveness.test.ts`
- Done when: `main.ts` composes the engine, wires `Store.onChange` and the sweep (`startSweep` gets an optional `onTick`) to it and creates no second interval: the existing 120-second liveness pass registers on `engine.onTick`; a run with `itemId` that closes (including through `supersededBy`) produces one `stage-closed` input and one `team/finished` event even when both the listener and the tick see it; a lead that ended before kickoff escalates the item (`lead-never-started`); `recover()` runs at activation. Tests cover duplicate observation, restart recovery, a replaced run, a lead that never kicked off, and a count of one interval with a registered handler running on it. `npm test -- tests/engine-liveness.test.ts tests/engine-driver.test.ts` and `npm run typecheck` pass.

### 14. Add the decision driver and the PR checks port
- Role: `builder-core`
- After: 10
- Files: `src/worker/decisions.ts`, `src/worker/pr-checks.ts`, `tests/decisions-driver.test.ts`
- Done when: `Decider` answers Plan check by taking, among the new or changed files under `docs/plans/` in the item's worktree, the one whose header is `Template: conductor-plan v1` (ignoring `*.review.md` and `*.resolve.md`) and calling `validatePlan` and `importPlan` (errors become the rework note; zero or several candidates is undecided); answers rule-based decisions by calling F7's `evaluateDecisionRule` with the item's facts; parks `send-to-owner`, `escalate` and `hold` fallbacks as the `awaiting` states of Design, and accepts the owner's `decision` input; sends nothing to a lead; `PrChecks` reports pending, pass, fail or unclear and sets the item `waiting`. Tests use a temporary git worktree fixture (a plan beside its `.review.md` and `.resolve.md`) and a fake `gh`. `npm test -- tests/decisions-driver.test.ts` and `npm run typecheck` pass.

### 15. Reconcile flow edits and removed blocks
- Role: `builder-core`
- After: 10
- Files: `src/worker/flow-sync.ts`, `tests/flow-sync.test.ts`
- Done when: `reconcileFlows(deps)` reloads the project root's flows, finds items on blocks that no longer exist, feeds `block-removed` to the engine (item to the Inbox, `conductor/returned-to-inbox`, worktree and runs kept), and leaves items on unchanged blocks alone; an invalid new file keeps the last valid flow in memory and reports its problems; a returned item has `flow` null and a closed visit so F7 can route it again. `npm test -- tests/flow-sync.test.ts` and `npm run typecheck` pass.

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

### 18. Add `workstreams show` to the CLI
- Role: `builder-core`
- After: 17
- Files: `src/worker/client.ts`, `tests/client.test.ts`
- Done when: `orca-conductor workstreams show [<id>] [--json] [--project <id|path>] [--all-projects]` prints the view as a table and the problem list, with help text in `CLIENT_HELP` beside F5.6's `list|check|presets|install`; `--json` prints the exact `WorkstreamsView`; an unknown id fails with a clear message. `npm test -- tests/client.test.ts` and `npm run typecheck` pass.

### 19. Serve the factory line on the run view and the runs list
- Role: `builder-core`
- After: 17
- Files: `src/shared/views.ts`, `src/worker/api.ts`, `tests/run-factory-view.test.ts`
- Done when: `RunView` and the runs list row carry the optional `factory` object of Design (`itemId`, `itemTitle`, `workstreamId`, `workstreamName`, `blockId`, `blockTitle`, `stage`, `round`, `limit`, `waitingOn`) for a run with `itemId`, resolved from the flow and `ItemFlow`; `limit` follows F5.6's rule including `extraRounds`; `waitingOn` is `"checks"` while the item awaits `pr-checks`; a one-off run has none of them. Tests cover a Support QA run, a Build round 2 of 2, a round past the limit after Retry, a run waiting on checks and a one-off. `npm test -- tests/run-factory-view.test.ts tests/runs-list.test.ts` and `npm run typecheck` pass.

### 20. Walk the Support preset
- Role: `builder-tests-docs`
- After: 13, 14, 15
- Files: `tests/engine-support.test.ts`
- Done when: with fake adapter, clock, team runs and commands, a GitHub-sourced bug item walks Intake, Route (rule: label `ui` or a file under `src/ui/` gives UI, no signal gives Triage with no owner wait), Triage, Fix, `e2e passes?` (first run fails: the `no` link returns to Fix as round 2; second passes), QA, and stops at the Release gate `needs`; a `gate-resolved: approved` ends it `shipped`; the events, statuses, run links, `reworkRound` and worker-marked starts without owner records are as in Acceptance 1. `npm test -- tests/engine-support.test.ts` passes.

### 21. Walk the Development preset
- Role: `builder-tests-docs`
- After: 13, 14, 15
- Files: `tests/engine-development.test.ts`
- Done when: a manual item walks Intake, Planning (`plan-review`), Plan check (a plan beside `.review.md` and `.resolve.md` files; the first plan has validation errors, the `no` link reworks Planning; the second validates with passing review evidence), the Plan approval gate (resolved `approved` through `step`), Build started only after consuming the `plan` record (a missing record refuses), `unit` command check (fail then pass), QA, and the Release gate `needs`; Approve ends it `shipped` with `gates.runReleaseStage` false, and with true the Release stage starts, with the events and run links listed in Acceptance 2. `npm test -- tests/engine-development.test.ts` passes.

### 22. Assert the event ledger and idempotence
- Role: `builder-tests-docs`
- After: 20, 21
- Files: `tests/engine-events.test.ts`
- Done when: one table-driven test per row of the Design events table triggers the cause and asserts exactly one event with the stated F5.6 kind, action, actor and `itemId`/`projectId`/`runId`; a replayed input, a duplicate close observation and a restart replay write nothing twice; a gate park writes no gate event (F9's). `npm test -- tests/engine-events.test.ts` passes.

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

### 26. Commit the preset commands before the live walk (owner)
- Role: anyone
- After: none
- Files: `.conductor/factory.json`
- Done when: the owner has committed the `unit`, `e2e` and `release` entries in `commands` (F5.6 task 10) and `orca-conductor workstreams check development` and `check support` report no "pick a command" and no `exit command ... is not defined`, so the M2 exit run does not escalate on flow problems. No builder writes these lines. This task blocks the live walk (Gate 5), not any build task.

## Acceptance

1. Support walk-through (`npm test -- tests/engine-support.test.ts`): a GitHub bug item `W…` routed to Support starts at Intake and Route; Route answers by its `rule` through F7's evaluator (label `ui` or a file under `src/ui/` answers no and takes UI fix then QA; no signal answers yes and takes Triage, without waiting for the owner); Triage starts a run with `itemId`, `workstream: "support"`, `block: "tri"`, `reworkRound: 1` in a new worktree from a marked worker-held brief and no owner record; its closed run passes `checks`; Fix reuses the same worktree; `e2e passes?` runs the `e2e` command in the worktree, exit 1 follows `no` back to Fix as `reworkRound: 2` with the failure in its brief, exit 0 follows `yes` to QA; QA closes with the lead deciding done; the item stops at the Release gate with status `needs`; a `gate-resolved: approved` ends it `shipped` (`conductor/shipped`) with nothing merged. Events appear in order: `conductor/stage-started` (Triage), `team/finished`, `conductor/stage-moved`, `decision/decided` (Route, by rule), `command/started` and `command/finished` (exit 1, then exit 0), `conductor/stage-started` for Fix round 2 and QA. The item's visits list each stage (block id) with its `runId`.
2. Development walk-through (`npm test -- tests/engine-development.test.ts`): a manual item routed to Development runs Planning with `plan-review`; Plan check picks the one file headed `Template: conductor-plan v1` (ignoring `*.review.md` and `*.resolve.md` beside it) and validates it, the first plan with errors takes `no` back to Planning as round 2 with the errors in its brief, the second takes `yes`; the item parks at Plan approval (`needs`, no gate events from F8); on `gate-resolved: approved` Build starts only after consuming the F7.5 `plan` record (a missing or changed record refuses and escalates); the `unit` check fails once and passes; QA runs; the item stops at the Release gate with status `needs`; with `gates.runReleaseStage` false (default) Approve ends it `shipped` and Release is not started, with true the Release stage starts and its `release` command exit decides.
3. Both presets reach the Release gate without F8 writing any gate event, and neither merges or releases (`npm test -- tests/engine-support.test.ts tests/engine-development.test.ts tests/engine-events.test.ts`).
4. Exit checks: each of `checks`, `lead`, `checks-then-jev`, `command` and `pr-checks` yields pass, fail and unclear in the cases of tasks 4, 13 and 14, a failed exit check counts as a try of its block, and a PR check in progress sets `waiting` (`npm test -- tests/exit-checks.test.ts tests/decisions-driver.test.ts tests/engine-liveness.test.ts tests/engine-rework.test.ts`).
5. Rework limit: with limit 2 a third try of a block by a machine loop or an exit-check failure escalates with one `conductor/escalated` event (`code: "rework-limit"`, `pastLimit` true) and does not start a run; the limit is link `max`, else `reworkMax`, else `gates.reworkLimit`; F9's `retry` input starts exactly one more round; a gate `changes` past the limit is counted and not blocked (`npm test -- tests/engine-rework.test.ts`).
6. Decisions: a rule that cannot decide, or a block without a rule, parks the item with the fallback (`send-to-owner` as a decision card state, `escalate`, `hold`), writing `decision/sent-to-you`; an owner `decision` input follows the matching link; a `by: "lead"` block is treated as `send-to-owner`; Stage exit `team-lead` uses the lead's close (`npm test -- tests/decision-fallbacks.test.ts tests/decisions-driver.test.ts tests/engine-walk.test.ts`).
7. Cross-workstream and removal: a `<workstream>/<block>` link moves the item and writes `conductor/handed-off`; removing a block returns its items to the Inbox with `conductor/returned-to-inbox` and keeps their runs and worktree; a returned item can be routed again (`npm test -- tests/engine-rework.test.ts tests/flow-sync.test.ts`).
8. One item per workstream, queue and pause: the tick starts the oldest queued routed item per workstream, a second item waits until the first ships or ends, no stage starts while paused, a taken-over item is never restarted, and exactly one interval is created with F9's pass registered on it (`npm test -- tests/engine-driver.test.ts tests/engine-liveness.test.ts`).
9. Commands: both modes and both failure modes behave as in Requirement 12, a run-mode stop escalates with `command-stopped`, a time-out is unclear and takes the Command check fallback in check mode, a worktree-local `factory.json` is ignored, and `command/finished` carries exit code and duration (`npm test -- tests/command-block.test.ts tests/commands.test.ts`).
10. Replay and restart: a crash between persist and apply starts a stage once after `recover()`; a closed run seen by both listener and tick writes one `team/finished` (`npm test -- tests/engine-driver.test.ts tests/engine-liveness.test.ts tests/engine-events.test.ts`).
11. Stage start and kickoff: a marked launch starts without `userConfirmation` and without an owner record; a changed brief or a mark set by an agent is refused with a typed error and no run; the factory start prompt says it overrides the preset goal's "wait for confirmation"; an ordinary kickoff is unchanged; no grant name appears in `createApi` or `ClientDeps` (`npm test -- tests/stage-kickoff.test.ts tests/stage-runner.test.ts tests/confirm-chat.test.ts`).
12. Archive: with more than 80 closed runs, a run of an open item stays active in memory and moves out only after its item ships (`npm test -- tests/archive.test.ts`).
13. `api.workstreams` and `orca-conductor workstreams show` return the fields in Design (F5.6 names, Development at 4 stages) for the preset flows, with live counts, problems, running rows and team usage; `RunView` and the runs list row carry the factory link, round, limit and `waitingOn` for an item run and nothing for a one-off (`npm test -- tests/workstreams-api.test.ts tests/client.test.ts tests/run-factory-view.test.ts`).
14. `npm test`, `npm run typecheck` and `npm run build` pass on the branch.
15. Live check, owner only (M2 exit): after the owner has committed the `unit`, `e2e` and `release` commands, both presets run for real on this repo in Orca and the run reports, item history and event log show the sequences of Acceptance 1 and 2; harnesses and tests do not prove the live wiring.

## Gates

1. Before build: F5.6 (flow schema, `ItemFlow`, event table, `factory.json` sections, item writers), F5.7 (preset teams), F7 (`evaluateDecisionRule`, routing) and F7.5 (the `plan` record kind, as amended in this PR's approval contract) are merged or their plans fix the names this plan uses; S0 has answered which automation events exist; the owner approves this plan for a build run. (proves: G2)
2. After task 22: the lead reads the reviewer's report on the pure engine and runs `npm test -- tests/engine-walk.test.ts tests/engine-rework.test.ts tests/exit-checks.test.ts tests/decision-fallbacks.test.ts tests/command-block.test.ts tests/stage-brief.test.ts`. (proves: G1, G3, G4, G5)
3. After task 24: the lead alone runs `npm test`, `npm run typecheck`, `npm run build` and, when indexed, `codegraph cycles`, and records the output. (proves: G2, G3, G5, G6)
4. Preset acceptance: the lead runs `npm test -- tests/engine-support.test.ts tests/engine-development.test.ts tests/engine-events.test.ts tests/archive.test.ts tests/workstreams-api.test.ts tests/run-factory-view.test.ts` and records that both fixture items stop at the Release gate with the Acceptance 1 and 2 events and end `shipped` on Approve. (proves: G4, G6, G7)
5. Before the live walk: the owner has landed task 26 (the `unit`, `e2e` and `release` commands committed) and `orca-conductor workstreams check development` and `check support` report no "pick a command" and no undefined exit command. (proves: G7)
6. Owner live check at M2 exit: the owner runs both preset items in Orca, reviews run reports, item history and the event log, and decides whether the design's Workstreams screen could be drawn from `api.workstreams` and every action carried out. No push, PR, merge or `orca plugin dev load` by the team. (proves: G2, G7)

## Not in scope

1. Any screen or UI task: Workstreams, Approvals, Inbox and sidebars (F11 to F13), the Command panel, "Last run" display, flow editing, drawing the run view's factory line.
2. Gate timeouts, the Release and Plan approval gate behavior beyond what Decision 13 says, Retry copy, the escalate-after clock, Pause and Resume (F9); the approvals queue, its cards and every grant (F10, F7.5).
3. Jev modes, thresholds, "Jev reads the output", "script writes a result file", the Run command button and the Settings Commands screen (F22, F20 in M6); lead-decided decision blocks (`agent-team decide`).
4. Per-workstream caps and items-in-flight limits beyond one per workstream, remote hosts, fallback chains and Retry on another model (F16, F17).
5. Skill enforcement per stage (skills are named in the brief only; F19), UI-check evidence (F21).
6. Intake, routing rules, automations and the `factory pending` precheck (F6, F7); approval record storage and grants (F7.5); flow schema, validator and preset files (F5.6).
7. Merging, pushing or releasing anything; the Docs preset running live.
