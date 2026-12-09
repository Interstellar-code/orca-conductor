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
G2: A team stage starts its lead in one worktree per item, with a pre-approved brief built from the item and the previous stage's result, and the run it creates records item, workstream, block, rework round and project.
G3: Exit checks (checks pass, team lead decides, checks then Jev with its fallback, a command, PR open and checks pass) turn a closed stage run into pass, fail or unclear, and a fail past the rework limit escalates instead of looping.
G4: Decision blocks decide by rule first and by the point's fallback second; cross-workstream links, block removal (items go back to the Inbox) and one item per workstream per time all work.
G5: The command block runs a Settings-style command in the item's worktree in both modes and both failure modes, with a time limit that counts as unclear, and records exit code and duration.
G6: `api.workstreams` and `orca-conductor workstreams` serve every flow with live counts per block, the flow problem list, "Running now" and which stages use which team.
G7: The Support and Development preset flows each walk a fixture item to the Release gate with the events, statuses and run links the design shows, and runs linked to an open item are never archived away.

## Overview

Roadmap context: F8 plus the F20 commands slice, milestone M2 (umbrella [M2-FirstItemShips.md](./M2-FirstItemShips.md), sections 3.3, 3.4, 3.6, 3.7 and 4 "F8" and "F20 slice"). Depends on F5.6 (flow schema, validator, `factory.json` sections, item `projectId`/`workspaceId`, writers), F5.7 (preset teams), F6/F7 (items, intake, routing), F7.5 (approval records) and S0 (which automation events exist). Builds on [M2F5.5-PlanTemplate.md](./M2F5.5-PlanTemplate.md) for the plan check and the Build brief. Unblocks F9 (gates, pause, escalation policy), F10 (approvals queue) and the M3/M4 Workstreams screens, which only draw what this plan serves.

Owns rows (umbrella section 3): 3.1 "6 in flight" count and the item-state icons set by the engine; 3.3 Team stage, Exit check options, Decision (with the fallback table), Command block (both modes), Links and rework loops, cross-workstream hand-off, flow checks (served, not drawn), removing a block, display-mode live counts and "Running now", stage numbers on runs; 3.4 "must run in M2"; 3.6 run linked to item and stage, one-offs told apart, "waiting on checks", runs of open items never archived away; 3.7 the F8 events. Not owned: gate timeouts, Retry, Pause and the escalate-after clock (F9); the queue and its actions (F10); flow editing and every screen (F13, M3, M4).

Today the pieces exist but nothing joins them. A lead starts only through `api.start` (`src/worker/api.ts:322`) and asks the owner to confirm the brief, then calls `kickoff` (`kickoffTool`, `src/worker/collab.ts:1472`) which creates the run through `Store.create`. A run already carries `itemId` (`src/shared/collab.ts:197`) but nothing sets it. `WorkItems.setStage` (`src/worker/work-items.ts`) and `EventLog` have no caller. The 30-second sweep (`startSweep`, `src/worker/collab.ts:954`) reconciles members only. F8 adds the layer that moves an item through a flow: a pure `step` function in `src/shared/engine.ts` and a worker driver in `src/worker/engine.ts` that applies its effects through the existing Store, adapter and item/event writers.

Screens this plan serves (Factory.dc.html, Workstreams tab; `WorkstreamFlow.js`): workstream tabs (Development, Support, Docs) and their summary line "4 stages · 1 decision · 1 command · 2 gates · 3 items in flight"; blocks with a stage number, team, skills, exit line ("checks pass", "team lead decides", "checks, then Jev", "▷ release") and "2 reworks max"; live glow with "needs you", "working", "waiting", "escalated", "idle"; the "Running now" list (item, title, meta such as "working · EGM round 2 · 40 min", link to the run or the approval); the problem list ("nothing leads here", "it leads nowhere", "pick a team", "pick a decision point", "pick a command", "needs a yes and a no branch", "No path from Intake to an End block"); the Remove-block warning "It holds 2 items (#46, #51); they go back to the Inbox. Its links go too."; the Command panel ("What it does": "Run it, then go on" or "Check: yes or no"; "If it fails": "Stop and tell me" or "Warn and go on"; "Past this the run stops and counts as unclear."; "Last run"). The Decisions fallback column ("You pick in the Inbox", "Sent to you", "Team lead decides", "Escalate to you") comes from the same file.

## Requirements

1. A flow is read from the project root checkout (`.conductor/workstreams/<name>.flow.json`, `.conductor/factory.json`), never from a stage worktree; a missing or invalid flow refuses to start an item and escalates it with the validator's text.
2. `step(flows, state, input)` in `src/shared/engine.ts` is pure (no Orca, no clock, no disk): it takes the loaded flows, an item's flow state and one input, and returns the new state, the effects to apply, the events to write and the item status. It treats block kinds `start`, `team`, `decision`, `gate`, `command` and `end` generically.
3. A team-stage effect starts one stage: one worktree per item (created at the first stage, reused later), a brief built from the item and the previous stage's result with the stage's skills named, a pre-approved start under the F7.5 approval contract, and the stage's team file as the lead's team.
4. The run created at kickoff records `itemId`, `workstream`, `block`, `reworkRound` and `projectId`; a run without `itemId` is a one-off and is not counted as in flight.
5. When a stage run closes, the driver evaluates the stage's exit check: "checks pass" (code, from the run's board), "team lead decides" (the lead's close outcome), "checks, then Jev" (checks pass, then the Stage exit fallback while Jev is off) or a command (exit code). The result is pass, fail or unclear; unclear uses the Stage exit or Command check fallback.
6. A PR-based exit check ("PR open and checks pass") shows the item as `waiting` ("waiting on checks") until the checks settle; where S0 says `ci_passed` and `pr_merged` events fire the hand-off follows them, otherwise the liveness pass polls.
7. A decision block with a decision point asks the point's rule first. A rule that cannot decide, or a block decided by the lead, goes to the point's fallback from `factory.json` `decisions`: Inbox routing means the item waits as `needs`; Plan check and Command check mean the item is sent to the owner (`needs`); Stage exit means the team lead decides; Stuck means escalate. Jev stays off in M2.
8. A rework or changes link carries a counter per item and link. Taking it past its maximum does not walk on: the item becomes `escalated` with the reason, and the F9 Retry (one round past the limit) can resume it. The run records its round, and the report line "Round 2 of 2" can be built from the run and the flow.
9. A link target may be `<workstream>/<block>`; the item moves into the other flow with a visit in the new workstream.
10. A block removed from a flow file sends each item it holds back to the Inbox (status `open`, a visit note with the reason, an event); the item keeps its worktree and its runs.
11. At most one item per workstream is in flight at a time in M2; later items wait in the Inbox in creation order. While `factory.json` says `paused`, no new stage starts (F9 owns the switch and its copy).
12. The command block resolves its command by name from `factory.json` `commands` (F5.6 section; name, terminal line, time limit, pass by exit code) or from the block's one-off line, runs it in the item's worktree in a new Orca terminal and reads the exit code. Check mode: exit 0 follows `yes`, any other exit follows `no` (counted as a rework), a time-out is unclear. Run mode: exit 0 goes on; a failure or time-out follows the failure mode, `stop` ("Stop and tell me": the item is `needs`) or `warn` ("Warn and go on": an event and the next block).
13. `api.workstreams` returns, per flow: blocks with stage number, kind, team, skills, exit label and live state (`working`, `waiting`, `needs`, `escalated`, `idle`) with item counts; the summary counts; the flow problem list; "Running now" rows; and, for every team file, the stages that use it. `orca-conductor workstreams` prints the same as text or JSON.
14. `Store.archiveEnded` never archives a closed run whose `itemId` belongs to an item that is not `shipped` or `ended`.
15. Every transition the engine causes writes the events in the ledger in Design, each with `itemId`, `runId` when one exists and an `actor`; a refused or repeated effect writes nothing twice.
16. The Support and Development preset flows run a fixture item to the Release gate in tests with fake adapter, fake clock and fake team runs; the live run on this repo is the owner's M2 exit check.

## Decisions

1. Paths are `.conductor/`: flows in `.conductor/workstreams/<name>.flow.json`, settings in `.conductor/factory.json`, as README "Project files: `.conductor/`" and `AGENTS.md` set. The umbrella plan's `.agents/...` paths are superseded by `main` 0.9.0.
2. The run field for "round" is `Run.reworkRound` (optional, 1-based), not `round`. `Run.round` and `Run.rounds` already mean the team's review rounds (`src/shared/collab.ts:197` neighbours, `createRun`); reusing the name would corrupt them. `Run.workspaceId` already exists and means the lead's workspace, so only `workstream`, `block`, `reworkRound` and `projectId` are added, all optional so legacy runs and archives load unchanged. The umbrella's "round, projectId, workspaceId" is met this way.
3. Engine state lives on the item, not on the run: `WorkItem.flow?: ItemFlowState` (F5.6 owns `projectId`/`workspaceId` on the item; F8 adds `flow`), written under `work.lock` by `WorkItems.setFlowState`. The run is a worker record of one stage; the item is the authority for where it is. State: `workstream`, `block`, `awaiting`, `seq`, `reworks` (per link), `visitsPerBlock`, `lastResult`, `workspacePath`. Old items load with `flow` absent.
4. The engine is pure plus a driver. `step` decides; the driver (`src/worker/engine.ts`) serializes per item, calls `step`, persists the state and events first, then applies the effects through ports (`StageRunner`, `ExitEvaluator`, `Decider`, `CommandRunner`, `PrChecks`). Effects carry `effectId = <itemId>:<seq>:<n>` so a restart that replays a persisted, unapplied effect cannot start a stage twice.
5. Stage starts use F7.5's pre-approved stage brief (bound to item id plus brief digest). The lead is still a real agent: it receives the brief as a pending brief marked pre-approved and calls `kickoff`; the worker verifies and consumes the approval record and fails closed. `userConfirmation` is not accepted from an agent for factory briefs. The Build stage of Development uses the plan digest the Plan approval gate approved, via the F5.5 `importPlan` path.
6. Rework limit counting is F8's (a flow cannot loop safely without it); the policy around it (setting per stage, Retry, the "one past the limit" copy, escalation clock and timeouts) is F9's. F8 reads the limit from the link's `max`, else `factory.json` `gates.reworkLimit`, else 2. "Rounds" means tries: limit 2 allows two tries of a stage; the rework that would start try 3 escalates, matching the Approvals design "Retry limit: 2 rounds, both used. Retry adds a third round".
7. Decisions are rules in code, listed in `src/shared/decision-rules.ts` by point id, so M2 needs no model. Plan check: the plan found in the item's worktree validates with F5.5 `validatePlan` and its review evidence passes; yes means complete, no means gaps (the errors become the rework note). Inbox routing and the Support Route: F7's rule table (label or kind), then, for Route only, label `ui` or changed files under `src/ui/`. A rule that finds nothing is undecided and takes the fallback. Rules are not user-configurable in M2.
8. Exit-check semantics: "checks pass" is deterministic from the closed run (outcome `done`, every non-dropped board task `done`, ended by the lead, not `lead-gone`/`replaced`); "team lead decides" reads the lead's close (`outcomeBy: "lead"`, outcome `done` passes, `partial`/`failed`/`cancelled` fails); "checks, then Jev" runs "checks pass" and then, Jev being off, the `exit` fallback (default team lead decides). A superseded run (`endReason: "replaced"`) is followed through `supersededBy` to the last run of the stage.
9. Commands are read from the project root checkout only, never from the item's worktree, so a PR cannot change what the factory runs. The terminal line is wrapped to print a marker with the exit code (`[conductor:cmd:<token>] exit <n>`); the driver reads it from the terminal on the liveness pass. No marker by the time limit is unclear. A one-off line in a block is allowed only when F5.6's schema allows it.
10. The liveness pass is the existing 30-second sweep plus an engine tick; it polls commands and PR checks, notices closed runs the status listener missed, and detects a lead that ended before kickoff. The `ci_passed`/`pr_merged` hand-off is added only for the events S0 confirms.
11. Block removal and flow edits are reconciled by the driver (on each tick and when F5.6's reader reports a changed flow file): items on a removed block go back to the Inbox; their runs are not stopped.
12. The F20 slice stays minimal: no "Run command" button, no "Jev reads the output", no result-file protocol, no Settings screen.
13. This plan has no UI task. Every screen it serves is built in M3/M4; the design canvas is unchanged.

## Design

### Engine shape (applies to: 3, 6, 10)

```ts
// src/shared/engine.ts
export type Awaiting =
  | { kind: "stage-run"; runId: string | null }
  | { kind: "exit-check"; runId: string }
  | { kind: "decision"; point: string | null }
  | { kind: "command"; token: string; startedAt: string }
  | { kind: "gate"; since: string }          // F9 resolves
  | { kind: "human"; reason: string }        // needs you / escalated
  | { kind: "checks"; pr: string | null };
export interface ItemFlowState { workstream: string; block: string; awaiting: Awaiting | null; seq: number; reworks: Record<string, number>; visits: Record<string, number>; lastResult: StageResult | null; workspacePath: string | null; }
export type EngineInput =
  | { type: "enter"; workstream: string; block?: string }        // routed, or retry/cross-flow
  | { type: "stage-closed"; runId: string; outcome: RunOutcome | null; by: "lead" | "plugin" | null; endReason: EndReason | null; tasks: TaskFacts; note: string }
  | { type: "exit-result"; result: "pass" | "fail" | "unclear"; detail: string }
  | { type: "decision"; answer: "yes" | "no" | null; by: "rule" | "fallback" | "lead"; detail: string }
  | { type: "command-result"; exitCode: number | null; timedOut: boolean; durationMs: number }
  | { type: "checks-result"; result: "pass" | "fail" | "pending"; detail: string }
  | { type: "gate-resolved"; decision: "approved" | "changes"; note: string }   // F9/F10 call it
  | { type: "retry" }                                                         // F9 adds one round
  | { type: "block-removed"; block: string };
export type Effect =
  | { id: string; type: "start-stage"; workstream: string; block: string; round: number; note: string }
  | { id: string; type: "evaluate-exit"; runId: string; how: ExitBy }
  | { id: string; type: "decide"; point: string | null; question: string }
  | { id: string; type: "run-command"; command: string; mode: "check" | "run"; timeoutMin: number }
  | { id: string; type: "park"; kind: "gate" | "human" | "checks"; reason: string };
export function step(flows: FlowSet, state: ItemFlowState | null, input: EngineInput): { state: ItemFlowState | null; effects: Effect[]; events: FactoryEventDraft[]; status: WorkItemStatus; visit: VisitChange | null };
```

`FlowSet` is the loaded, validated flows by name (F5.6's flow type), so a `<workstream>/<block>` target resolves inside `step`. `step` never reads the clock: timestamps come from the driver (`startedAt` in `Awaiting` is supplied by the input). The walk for each kind: `start` follows its single `next`; `team` emits `start-stage` (and `awaiting: stage-run`), and on `stage-closed` emits `evaluate-exit`; `decision` emits `decide`, and `yes`/`no` follow the matching link; `command` emits `run-command`; `gate` parks (`awaiting: gate`, status `needs`) and follows `approved`/`changes` on `gate-resolved`; `end` ends the walk with status `shipped`. Any state or input that does not fit (an `exit-result` while nothing awaits it, a second `stage-closed` for the same run) returns the original state with no effects, so replays are harmless.

### Rework, escalation, cross-flow, removal (applies to: 6)

A link is a rework link when F5.6's schema marks it `rework` or `changes` (or it is a `no` that points at a block the item has already visited). `step` increments `reworks["<from>-><to>"]`; when the new count would exceed the limit (Decision 6) it returns `awaiting: human`, status `escalated`, event `conductor/escalated` with the link and counts, and does not move. A stage that fails its own exit check re-enters the same stage as the next round, counted against the stage's `retry`. The brief of a reworked round carries the last failure (`StageResult.failure`) so the team does not repeat itself. A cross-workstream link changes `workstream` and writes `conductor/handed-off` ("Triage handed #46 to Development › Planning"). `block-removed` resets an item on that block to the Inbox: status `open`, `flow` cleared, a visit note, `conductor/returned-to-inbox`.

### Exit checks (applies to: 4, 14)

`src/shared/exit-checks.ts` holds the pure evaluators (`checksPass(run)`, `leadDecides(run)`, `chainRuns(run, lookup)`) returning `{ result: "pass" | "fail" | "unclear", detail }`. Unclear means: the run ended `lead-gone`, ended `replaced` with no successor, or the board was empty. "checks, then Jev" is `checksPass` then the `exit` fallback from `factory.json`. A command exit check delegates to the command runner; a PR exit check delegates to `PrChecks` (`src/worker/pr-checks.ts`), which reports `pending` while checks run (item `waiting`, run header "waiting on checks"), `pass`, `fail` or `unclear` after its time limit. The Release stage's `exitBy: "cmd"` with `exitCmd: "release"` reaches the same runner.

### Decisions and fallbacks (applies to: 5, 14)

`DECISION_POINTS` (`src/shared/decision-rules.ts`) maps a point id (`plancheck`, `route`, `docscheck`, `exit`, `cmdcheck`, `uicheck`, `rolestart`, `stuck`) to `{ rule(ctx) → "yes" | "no" | null, fallback }` with fallbacks from the design: `route` "You pick in the Inbox", `plancheck` and `docscheck` and `cmdcheck` and `uicheck` "Sent to you", `exit` and `rolestart` "Team lead decides", `stuck` "Escalate to you". The effective fallback is `factory.json` `decisions.<point>.fallback` (F5.6, default as above). Resolution is: `by: "lead"` block, or a rule that returns null, goes to the fallback; "Sent to you" and "You pick in the Inbox" park the item `needs` with a reason (F10 reads these as cards); "Team lead decides" sends the question to the stage's lead through the existing `send`; "Escalate to you" parks `escalated`. Every resolution writes `decision/decided` or `decision/sent-to-you` with who decided. The driver's `Decider` (`src/worker/decisions.ts`) is the only place with side effects: it finds the Planning plan (the single new or changed `docs/plans/*.md` in the item's worktree since its base; zero or several is undecided), validates it with `validatePlan` and `importPlan` (`src/worker/plan-import.ts`), and for Route reads the item's label and the triage run's board files.

### Stage start, worktree and run link (applies to: 8, 11, 12)

The first stage of an item creates its worktree through the adapter (`createWorkspace`, `src/worker/adapter.ts:502`, branch name from the item id and title) and records `workspacePath` and `workspaceId` on the item; later stages call the same start path with that existing workspace (`StartInput.workspacePath`). `StageRunner` extracts the start logic of `api.start` (`src/worker/api.ts:322`) into a function that takes the stage's team file, brief and a `factory` link `{ itemId, workstream, block, reworkRound, projectId }`; the link is stored on `PendingLaunch.lead` and `LeadSession` (`src/worker/store.ts:85`), then copied into the run by kickoff. The kickoff path for a pre-approved brief verifies and consumes the F7.5 record, uses the brief as recorded (digest-checked), and is otherwise the existing kickoff. `src/shared/stage-brief.ts` builds a `Brief` from the item (title, details, source reference), the flow's goal for the stage (team goal text stays on the team), the previous stage's `StageResult` (outcome note, plan path, files), skills named as a constraint ("Use these skills: egm-draft, egm-review"), the exit check as acceptance ("Done when: checks pass"), and the standing out-of-scope line "Do not merge or release; the factory never does". A lead that has not called kickoff within the launch time limit (default 10 minutes, a constant) or whose terminal ends first escalates the item (`conductor/escalated`, reason "the lead did not start the run").

### Commands, F20 slice (applies to: 7, 9)

`src/shared/command-block.ts` holds the pure parts: `commandOutcome(mode, onFail, exit)` giving `follow: "yes" | "no" | "next" | "stop" | "warn"`, the terminal wrapper `wrapLine(line, token)`, the marker parser, and the time-limit rule (a missing marker at the limit is `unclear`). `src/worker/commands.ts` runs a command: `adapter.runInTerminal(path, wrapped, title)` (a new method on `OrcaAdapter` using `terminal create --worktree path:<worktree> --command`, as `OrcaAdapter.mail` already does at `src/worker/adapter.ts:539`), then reads the marker with `adapter.readTerminal` on each tick, closes the terminal when done, and returns `{ exitCode, timedOut, durationMs }`. Events: `command/started`, `command/finished` (exit code, duration, "passed"/"failed"), `command/timed-out`, `command/warned`. The Settings "Last run" line (`passed · exit 0 · 1m 12s`, "4 min ago") is the latest `command/finished` event for that command name, so no new store is needed.

### Events written (applies to: 10, 13, 14, 15, 21)

Kinds are the seven existing `FactoryEventKind`s (`src/shared/work-items.ts:13`). Each row is `kind/action`, written once per cause. F9 writes gate waiting, approved, sent back and gate escalations; F6/F7 write intake and routed events.

| Event | When | actor | meta |
| --- | --- | --- | --- |
| `conductor/stage-started` | a stage's lead is launched ("Stage Fix started with team bug-fix") | conductor | team, round |
| `conductor/stage-moved` | an exit check passed or a link was followed | conductor | from, to, link |
| `conductor/handed-off` | a cross-workstream link was followed | conductor | from workstream, to workstream |
| `conductor/shipped` | an End block was reached | conductor | End title |
| `conductor/escalated` | rework limit, flow problem, lead never started, run lost its lead | conductor | reason, counts |
| `conductor/returned-to-inbox` | block removed | conductor | removed block |
| `team/finished` | a stage run closed | lead role or "plugin" | outcome, endReason |
| `decision/decided` | a rule, the lead or a fallback answered | rule, lead or conductor | point, answer |
| `decision/sent-to-you` | a fallback parked the item | conductor | point, reason |
| `command/started`, `command/finished`, `command/timed-out`, `command/warned` | command block or command exit check | conductor | name, exit code, duration |
| `automation/handoff-fired` | a `ci_passed` or `pr_merged` event moved a stage (only if S0 confirms them) | automation | event, PR |

### Liveness pass (applies to: 13, 14)

`startSweep` (`src/worker/collab.ts:954`) already reconciles members every 30 s; the engine tick is called from the same interval (the sweep gets an optional `onTick`). The tick: re-evaluates closed stage runs whose `team/finished` event is not yet written (covers a missed status event or a worker restart); polls running commands and PR checks; escalates leads that ended before kickoff; applies the one-item-per-workstream queue; and reconciles removed blocks. `Store.onChange` (`src/worker/main.ts:144`) also feeds the driver so a run that closes is seen at once.

### Archive rule (applies to: 16)

`Store.archiveEnded` (`src/worker/store.ts:290`) keeps the newest 80 closed runs in memory and archives older ones. It takes a predicate `keep(run)`, supplied by `main.ts` from the item cache, and skips runs for which it is true: `run.itemId` is set and the item is not `shipped` or `ended`. The count of 80 is over the remaining closed runs. A shipped or ended item's runs age out normally.

### `api.workstreams` (applies to: 17, 18)

`WorkstreamsView` in `src/shared/views.ts`, built by `src/worker/workstreams.ts` from the flows, the items and the runs:

1. `workstreams[]`: `name`, `title`, `colour`, `summary` (`stages`, `decisions`, `commands`, `gates`, `inFlight`), `blocks[]`, `problems[]` (F5.6 validator output), `running[]`.
2. `blocks[]`: `id`, `kind`, `stage` (number such as 3 or 3a), `title`, `team`, `lead` (agent/model shown), `roles` (count), `skills`, `exit` (`code`, `lead`, `jev`, `cmd` and the command name), `retry`, `live: { items, state }` where `state` is the most urgent of `escalated`, `needs`, `waiting`, `working`, else `idle`.
3. `running[]`: `itemId`, `title`, `blockId`, `state`, `since`, `round`, `rounds`, `go: { to: "run" | "approvals", id }` (the run for working items, the approval for needs). The UI builds "working · EGM round 2 · 40 min" from these fields; the worker does not format it.
4. `teams`: for each team file, `[{ workstream, stage }]`, for "Used by Development › Build" and "Not used by any stage".
5. Every call reads the flows from the project root checkout; a flow that fails validation is returned with `problems` and no live counts.

`orca-conductor workstreams [--json] [--workstream <name>]` prints a table per flow (stage, kind, team, exit, items, state) and the problems.

## Constraints

1. Follow `AGENTS.md`: two-space indentation, double quotes, named exports; shared domain logic stays free of Orca calls (`src/shared/engine.ts`, `exit-checks.ts`, `decision-rules.ts`, `command-block.ts`, `stage-brief.ts` import nothing from `src/worker/`).
2. Run changes go through `Store.mutate`; item changes through `WorkItems` under `work.lock`; events through `EventLog`. Return the original run for a no-op; never mutate in place.
3. New Run, LeadSession and WorkItem fields are optional; legacy run files, archives and item files load unchanged.
4. Validate flows and settings with the F5.6 Zod schemas; do not add a second parser. No new dependencies.
5. Preserve distinct transport, worker and host failures: a command that cannot start, a stage that cannot launch and an approval that does not verify are different escalation reasons, never a silent pass.
6. Settings, flows and commands are read from the project root checkout only (umbrella decision 5). Nothing in this plan merges, pushes or releases.
7. Prompts live in `src/shared/prompt.ts`; no UI copy is added (no UI task).
8. Do not hand-edit `dist/`. Keep tests in the suites named in the tasks; clean temporary storage and sockets.

## Risks

K1 — a worker restart replays an unapplied effect and starts a stage or command twice — level 4 — guard: persist state and events before applying effects, key every effect by `effectId`, and test replay after a crash between persist and apply — task 10
K2 — `factory.json` commands run arbitrary lines in the item's worktree, so a changed file could execute attacker text — level 4 — guard: read commands only from the project root checkout, log the line in `command/started`, and refuse a block whose command name is unknown instead of falling back to a typed line — task 9
K3 — the pre-approved start lets a factory brief skip owner confirmation, so a forged or replayed record could start work — level 4 — guard: verify and consume the F7.5 record bound to item id and brief digest, fail closed with a typed error and an audit entry, never accept agent-supplied confirmation text for a factory brief — task 12
K4 — the engine and F9 both count rework or write escalations and drift apart — level 3 — guard: one counter in `ItemFlowState.reworks`, F9 only adds the Retry input and the limit setting, and the ledger test asserts one `escalated` event per cause — task 6
K5 — editing a flow while items are in flight orphans them or double-starts a stage — level 3 — guard: reconcile removed blocks on every tick and test removal of the awaited block, of an unrelated block, and of a link — task 15
K6 — runs linked to an open item pile up in memory and the runs list — level 2 — guard: the keep rule only covers items not shipped or ended, and the test archives past 80 closed runs with one open item — task 16
K7 — the liveness pass and the status listener evaluate the same closed run twice — level 3 — guard: `step` ignores a second `stage-closed` for the same run id and the ledger test asserts one `team/finished` per run — task 13

## Open Questions

Q1 — Who issues the stage-brief approval record for a factory start, since F7.5 defines grants only from the owner's panel or shell? — blocks: none — pick: the owner grants one standing "factory start" authorization per project (panel or `orca-conductor approve`), and each stage start consumes a per-brief record bound to item id and brief digest; F8 codes against an injected `StageApprovals` port and the F7.5 plan fixes the names
Q2 — Does "rework limit 2" mean two tries (design: "Round 2 of 2", "both used") or two reworks (the block says "2 reworks max")? — blocks: none — pick: two tries; the block label copy in F13 changes to "2 rounds max"
Q3 — How does the worker read PR checks: the Orca CLI, `gh pr checks`, or `ci_passed` events? — blocks: none — pick: `gh pr checks` polled on the tick behind the `PrChecks` port, replaced by events where S0 confirms them; neither preset needs it to reach the Release gate
Q4 — Should removing a block also stop a live stage run on it? — blocks: none — pick: no; the item returns to the Inbox with its worktree and the run keeps going, and the owner uses Take over (F10) to stop it
Q5 — How does Plan check find the plan the Planning team wrote? — blocks: none — pick: the single new or changed `docs/plans/*.md` in the item's worktree since its base; zero or several is undecided and goes to the Plan check fallback (sent to you)
Q6 — Is the ownership boundary with F9 right: F8 counts rework and parks at gates and on the first escalation, F9 owns limits setting, Retry, timeouts and gate events? — blocks: none — pick: yes, as Decision 6; the F9 plan lists Retry as the `retry` input of `step`
Q7 — Which exact names did F5.6 give the flow schema module, the `factory.json` `commands`/`decisions` fields and the item writers? — blocks: none — pick: this plan uses `FlowFile`, `Block`, `Link`, `FactorySettings.commands` and `FactorySettings.decisions`; Task 3 renames to F5.6's names before writing any logic

## Tasks

### 1. Add the run and lead link fields
- Role: `builder-core`
- After: none
- Files: `src/shared/collab.ts`, `src/worker/store.ts`, `tests/factory-run.test.ts`
- Done when: `Run` has optional `workstream`, `block`, `reworkRound`, `projectId` (alongside the existing `itemId`); `PendingLaunch.lead` and `LeadSession` carry an optional `factory` link `{ itemId, workstream, block, reworkRound, projectId }`; `normalizeRun` keeps absent fields absent for legacy runs; `createRun` accepts the link. `tests/factory-run.test.ts` proves a legacy run and a legacy archive load unchanged, a run created with the link round-trips through `Store` save and load, and a one-off run has `itemId: null`. `npm test -- tests/factory-run.test.ts tests/archive.test.ts` and `npm run typecheck` pass.
- Detail: umbrella 3.6 says "round"; `Run.round` already exists, so the new field is `reworkRound` (Decision 2).

### 2. Add item flow state and its writers
- Role: `builder-core`
- After: none
- Files: `src/shared/work-items.ts`, `src/worker/work-items.ts`, `tests/work-items-engine.test.ts`
- Done when: `WorkItem.flow?` holds `ItemFlowState` and `normalizeWorkItem` accepts it and old items without it; `WorkItems.setFlowState(id, flow, status, now)`, `attachRun(id, runId, now)` (sets the current visit's `runId`) and `returnToInbox(id, note, now)` (status `open`, `flow` cleared, closes the visit with the note) run under `acquireWorkLock` and call `onChange`. Tests cover lock use, a damaged record refusing the write, and legacy items. `npm test -- tests/work-items-engine.test.ts tests/work-items.test.ts` and `npm run typecheck` pass.
- Detail: F5.6 also edits these files (projectId, workspaceId, writers); this task rebases onto F5.6's version and adds only `flow` and the three methods.

### 3. Write the pure transition function
- Role: `builder-core`
- After: 2
- Files: `src/shared/engine.ts`, `tests/engine-walk.test.ts`
- Done when: `step`, `EngineInput`, `Effect`, `Awaiting` and `ItemFlowState` exist as in Design "Engine shape", using F5.6's flow types (rename the placeholders per Q7). Tests walk a synthetic flow with every block kind from Start to End, check the same input gives byte-equal output, check a stray or repeated input returns the original state with no effects, and assert `engine.ts` imports nothing from `src/worker/`. `npm test -- tests/engine-walk.test.ts` and `npm run typecheck` pass.

### 4. Write the exit-check evaluators
- Role: `builder-core`
- After: 3
- Files: `src/shared/exit-checks.ts`, `tests/exit-checks.test.ts`
- Done when: `checksPass`, `leadDecides` and `chainRuns` return pass, fail or unclear per Decision 8, and "checks, then Jev" resolves to checks plus the `exit` fallback. Fixed run fixtures cover: all tasks done, a dropped task, an open task, lead outcome done/partial/failed/cancelled, `lead-gone`, `replaced` with and without `supersededBy`, an empty board. `npm test -- tests/exit-checks.test.ts` and `npm run typecheck` pass.

### 5. Write decision rules and fallbacks
- Role: `builder-core`
- After: 3
- Files: `src/shared/decision-rules.ts`, `tests/decision-rules.test.ts`
- Done when: `DECISION_POINTS` holds the eight points with the design's default fallbacks; `resolveDecision(point, ctx, settings)` returns `{ answer, by, detail }` using the rule first and the effective fallback second, and the Route rule (label `ui` or changed files under `src/ui/`) answers `no` ("UI"), else `yes` ("code") when it has any signal and is undecided otherwise. Tests cover every fallback text, a settings override, an undecided rule and a `by: "lead"` block. `npm test -- tests/decision-rules.test.ts` and `npm run typecheck` pass.

### 6. Add rework counting, escalation, cross-flow and block removal to the engine
- Role: `builder-core`
- After: 4, 5
- Files: `src/shared/engine.ts`, `tests/engine-rework.test.ts`
- Done when: `step` counts `reworks` per link, escalates (`awaiting: human`, status `escalated`, one `conductor/escalated`) when a rework would exceed the limit (link `max`, else `gates.reworkLimit`, else 2), re-enters a failed stage as the next round with the failure in `lastResult`, follows `<workstream>/<block>` targets (`conductor/handed-off`), accepts the F9 `retry` input (one round past the limit), and resets an item on a removed block (`block-removed`) to the Inbox. Tests cover limits 1, 2 and 5, a back-edge `no`, retry, a hand-off, and removal of the awaited block. `npm test -- tests/engine-rework.test.ts tests/engine-walk.test.ts` and `npm run typecheck` pass.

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
- Done when: `OrcaAdapter.runInTerminal(path, line, title)` creates a terminal in a worktree (as `mail` does at `src/worker/adapter.ts:539`); `CommandRunner.start/poll` resolves a command name from the project root's `factory.json` `commands` (an unknown name is a typed refusal), runs the wrapped line, reads the marker through `adapter.readTerminal`, applies the time limit, closes the terminal and returns `{ exitCode, timedOut, durationMs }`. Tests use a fake adapter: pass, non-zero, time-out, unknown name, a worktree-local `factory.json` ignored, and a terminal that dies. `npm test -- tests/commands.test.ts` and `npm run typecheck` pass.

### 10. Build the engine driver core
- Role: `builder-core`
- After: 6, 8
- Files: `src/worker/engine.ts`, `tests/engine-driver.test.ts`
- Done when: `createEngine(deps)` exposes `startItem(itemId)`, `handle(itemId, input)`, `tick()` and `recover()`. It serializes per item, calls `step`, persists the new state, status and events (`setFlowState`, `EventLog`) before applying effects through the injected ports, marks effects applied, and replays an unapplied effect once after `recover()`. It enforces one item per workstream and the paused setting before a start. Tests with fakes cover ordering, a crash between persist and apply (no double start), the queue, paused, and an item whose flow fails validation (escalated with the problem text). `npm test -- tests/engine-driver.test.ts` and `npm run typecheck` pass.

### 11. Start a stage in the item's worktree
- Role: `builder-core`
- After: 1, 10
- Files: `src/worker/stage-runner.ts`, `src/worker/api.ts`, `src/worker/hooks.ts`, `tests/stage-runner.test.ts`
- Done when: the start logic of `api.start` is a reusable function; `StageRunner.start(effect)` creates the item's worktree at the first stage (recording `workspacePath` and `workspaceId`) or reuses it later, launches the lead of the stage's team file with the built brief as a pending brief marked pre-approved and the `factory` link on `PendingLaunch.lead`, and returns the lead's terminal. Ordinary `api.start` behavior and its tests are unchanged. `npm test -- tests/stage-runner.test.ts tests/launch.test.ts tests/worker.test.ts` and `npm run typecheck` pass.

### 12. Accept the pre-approved brief at kickoff
- Role: `builder-core`
- After: 11
- Files: `src/worker/collab.ts`, `src/shared/prompt.ts`, `tests/stage-kickoff.test.ts`
- Done when: `kickoffTool` accepts a factory pre-approved pending brief without `userConfirmation`, verifies and consumes the F7.5 record (bound to item id and brief digest; replay, a changed brief and a missing record refuse with a typed error), copies the `factory` link into `createRun`, calls `WorkItems.attachRun`, and keeps the existing owner-confirmation path for every other brief. The lead start prompt for a factory stage says the brief is approved and to run kickoff at once. `npm test -- tests/stage-kickoff.test.ts tests/confirm-chat.test.ts tests/worker.test.ts` and `npm run typecheck` pass.

### 13. Observe closed runs and run the liveness tick
- Role: `builder-core`
- After: 9, 12
- Files: `src/worker/engine.ts`, `src/worker/collab.ts`, `src/worker/main.ts`, `tests/engine-liveness.test.ts`
- Done when: `main.ts` composes the engine, wires `Store.onChange` and the sweep (`startSweep` gets an optional `onTick`) to it; a run with `itemId` that closes (including through `supersededBy`) produces one `stage-closed` input and one `team/finished` event even when both the listener and the tick see it; a lead that ended before kickoff escalates the item; `recover()` runs at activation. Tests cover duplicate observation, restart recovery, a replaced run and a lead that never kicked off. `npm test -- tests/engine-liveness.test.ts tests/engine-driver.test.ts` and `npm run typecheck` pass.

### 14. Add the decision driver and the PR checks port
- Role: `builder-core`
- After: 10
- Files: `src/worker/decisions.ts`, `src/worker/pr-checks.ts`, `tests/decisions-driver.test.ts`
- Done when: `Decider` answers Plan check by finding the single plan in the item's worktree and calling `validatePlan` and `importPlan` (errors become the rework note; zero or several plans is undecided), answers Route from F7's rules plus the Support rule, sends "Team lead decides" questions through the existing `send`, and parks "Sent to you" and "Escalate to you" fallbacks; `PrChecks` reports pending, pass, fail or unclear and sets the item `waiting`. Tests use a temporary git worktree fixture and a fake `gh`. `npm test -- tests/decisions-driver.test.ts` and `npm run typecheck` pass.

### 15. Reconcile flow edits and removed blocks
- Role: `builder-core`
- After: 10
- Files: `src/worker/flow-sync.ts`, `tests/flow-sync.test.ts`
- Done when: `reconcileFlows(deps)` reloads the project root's flows, finds items on blocks that no longer exist, feeds `block-removed` to the engine (item to the Inbox, `conductor/returned-to-inbox`, worktree and runs kept), and leaves items on unchanged blocks alone; an invalid new file keeps the last valid flow in memory and reports its problems. `npm test -- tests/flow-sync.test.ts` and `npm run typecheck` pass.

### 16. Keep runs of open items out of the archive
- Role: `builder-core`
- After: 1, 13
- Files: `src/worker/store.ts`, `src/worker/main.ts`, `tests/archive.test.ts`
- Done when: `Store.archiveEnded(now, keep?)` skips closed runs for which `keep(run)` is true and counts the 80 over the rest; `main.ts` passes a predicate from the item cache (item not `shipped` or `ended`). The test creates more than 80 closed runs, one linked to an open item, and shows it stays and moves out only after the item ships. Existing archive tests pass unchanged. `npm test -- tests/archive.test.ts tests/runs-list.test.ts` and `npm run typecheck` pass.

### 17. Serve `api.workstreams`
- Role: `builder-core`
- After: 11, 14, 15
- Files: `src/shared/views.ts`, `src/worker/workstreams.ts`, `src/worker/api.ts`, `tests/workstreams-api.test.ts`
- Done when: `api.workstreams` returns `WorkstreamsView` as in Design for the focused project (the All-projects switch honoured), with block live state and counts, summary counts, `problems`, `running` rows and `teams` usage. Tests use the preset flows and fixture items: a block with an escalated and a working item shows `escalated`; Development summary reads 3 stages, 1 decision, 1 command, 2 gates for the fixture's flow; an unused team lists no stages; an invalid flow returns problems and no counts. `npm test -- tests/workstreams-api.test.ts` and `npm run typecheck` pass.

### 18. Add the `workstreams` CLI command
- Role: `builder-core`
- After: 17
- Files: `src/worker/client.ts`, `tests/client.test.ts`
- Done when: `orca-conductor workstreams [--json] [--workstream <name>]` prints the view as a table and the problem list, with help text in `CLIENT_HELP`; `--json` prints the exact `WorkstreamsView`; an unknown workstream fails with a clear message. `npm test -- tests/client.test.ts` and `npm run typecheck` pass.

### 19. Walk the Support preset
- Role: `builder-tests-docs`
- After: 13, 14, 15
- Files: `tests/engine-support.test.ts`
- Done when: with fake adapter, clock, team runs and commands, a GitHub-sourced bug item walks Intake, Route (rule `ui` label gives UI, otherwise code), Triage, Fix, `e2e passes?` (first run fails: the `no` link returns to Fix as round 2; second passes), QA, and stops at the Release gate `needs`, with the events, statuses, run links and `reworkRound` listed in Acceptance 1; the UI variant takes UI fix then QA. `npm test -- tests/engine-support.test.ts` passes.

### 20. Walk the Development preset
- Role: `builder-tests-docs`
- After: 13, 14, 15
- Files: `tests/engine-development.test.ts`
- Done when: a manual item walks Intake, Planning (`plan-review`), Plan check (first plan has validation errors, the `no` link reworks Planning; the second validates with passing review evidence), the Plan approval gate (resolved `approved` through `step`), Build started from the approved plan digest, `unit` command check (fail then pass), QA, and the Release gate `needs`, with the events and run links listed in Acceptance 2. `npm test -- tests/engine-development.test.ts` passes.

### 21. Assert the event ledger and idempotence
- Role: `builder-tests-docs`
- After: 19, 20
- Files: `tests/engine-events.test.ts`
- Done when: one table-driven test per row of the Design events table triggers the cause and asserts exactly one event with the stated kind, action, actor and `itemId`/`runId`; a replayed input, a duplicate close observation and a restart replay write nothing twice; a gate park writes no gate event (F9's). `npm test -- tests/engine-events.test.ts` passes.

### 22. Review the pure engine
- Role: `reviewer`
- After: 6, 7, 8
- Files: none
- Done when: the reviewer reports no blocker or major after checking `src/shared/engine.ts`, `exit-checks.ts`, `decision-rules.ts`, `command-block.ts` and `stage-brief.ts` against Design, Requirements 2, 5, 7, 8 and 12 and the unit tests; the check also covers that nothing in `src/shared/` imports `src/worker/`. This task runs no full gates.

### 23. Document the engine and commands
- Role: `builder-tests-docs`
- After: 18
- Files: `README.md`
- Done when: README describes how a flow runs (block kinds, exit checks, decisions and their fallbacks, rework limit meaning, one item per workstream, pause), the commands slice (modes, failure modes, time limit, where commands are read from), `orca-conductor workstreams`, the `.conductor/workstreams/` location, and that runs of open items are not archived. Examples match `CLIENT_HELP` in `src/worker/client.ts`; checked by reading both. No live CLI needed.

### 24. Review the worker driver and the whole feature
- Role: `reviewer`
- After: 16, 17, 18, 19, 20, 21, 23
- Files: none
- Done when: the reviewer reports no blocker or major after checking the diff against this plan: replay safety, approval fail-closed, command source, archive rule, event ledger, the two preset walk-throughs and the README. The lead alone runs the Gates commands; this task runs no full gates.

## Acceptance

1. Support walk-through (`npm test -- tests/engine-support.test.ts`): a GitHub bug item `W…` routed to Support starts at Intake and Route; Route answers by rule (label `ui` takes UI fix then QA, otherwise Triage); Triage starts a run with `itemId`, `workstream: "support"`, `block: "tri"`, `reworkRound: 1` in a new worktree; its closed run passes "checks pass"; Fix reuses the same worktree; `e2e passes?` runs the `e2e` command in the worktree, exit 1 follows `no` back to Fix as `reworkRound: 2` with the failure in its brief, exit 0 follows `yes` to QA; QA closes with the lead deciding done; the item stops at the Release gate with status `needs`. Events appear in order: `conductor/stage-started` (Triage), `team/finished`, `conductor/stage-moved`, `decision/decided` (Route, by rule), `command/started` and `command/finished` (exit 1, then exit 0), `conductor/stage-started` for Fix round 2 and QA. The item's visits list each stage with its `runId`.
2. Development walk-through (`npm test -- tests/engine-development.test.ts`): a manual item routed to Development runs Planning with `plan-review`; Plan check validates the plan found in the worktree, the first plan with errors takes `no` back to Planning as round 2 with the errors in its brief, the second takes `yes`; the item parks at Plan approval (`needs`, no gate events from F8); on `gate-resolved: approved` Build starts from the approved digest with a pre-approved brief; the `unit` check fails once and passes; QA runs; the item stops at the Release gate with status `needs`.
3. Both presets reach the Release gate without F8 writing any gate event, and neither merges or releases (`npm test -- tests/engine-support.test.ts tests/engine-development.test.ts tests/engine-events.test.ts`).
4. Exit checks: each of "checks pass", "team lead decides", "checks, then Jev", a command and a PR check yields pass, fail and unclear in the cases of task 4, 13 and 14, and a PR check in progress sets `waiting` (`npm test -- tests/exit-checks.test.ts tests/decisions-driver.test.ts tests/engine-liveness.test.ts`).
5. Rework limit: a third try of a stage with limit 2 escalates with one `conductor/escalated` event and does not start a run; F9's `retry` input starts exactly one more round (`npm test -- tests/engine-rework.test.ts`).
6. Decisions: a rule that cannot decide parks the item with the fallback text of the table (Inbox routing "You pick in the Inbox", Plan check and Command check "Sent to you", Stage exit "Team lead decides", Stuck "Escalate to you"), writing `decision/sent-to-you` or asking the lead (`npm test -- tests/decision-rules.test.ts tests/decisions-driver.test.ts`).
7. Cross-workstream and removal: a `<workstream>/<block>` link moves the item and writes `conductor/handed-off`; removing a block returns its items to the Inbox with `conductor/returned-to-inbox` and keeps their runs and worktree (`npm test -- tests/engine-rework.test.ts tests/flow-sync.test.ts`).
8. One item per workstream and pause: a second item waits as `open` until the first ships or ends; no stage starts while `paused` is true (`npm test -- tests/engine-driver.test.ts`).
9. Commands: both modes and both failure modes behave as in Requirement 12, a time-out is unclear and takes the Command check fallback in check mode, a worktree-local `factory.json` is ignored, and `command/finished` carries exit code and duration (`npm test -- tests/command-block.test.ts tests/commands.test.ts`).
10. Replay and restart: a crash between persist and apply starts a stage once after `recover()`; a closed run seen by both listener and tick writes one `team/finished` (`npm test -- tests/engine-driver.test.ts tests/engine-liveness.test.ts tests/engine-events.test.ts`).
11. Approval: a factory kickoff with a missing, replayed or digest-mismatched F7.5 record is refused with a typed error and no run; an ordinary kickoff is unchanged (`npm test -- tests/stage-kickoff.test.ts tests/confirm-chat.test.ts`).
12. Archive: with more than 80 closed runs, a run of an open item stays active in memory and moves out only after its item ships (`npm test -- tests/archive.test.ts`).
13. `api.workstreams` and `orca-conductor workstreams` return the fields in Design for the preset flows, with live counts, problems, running rows and team usage (`npm test -- tests/workstreams-api.test.ts tests/client.test.ts`).
14. `npm test`, `npm run typecheck`, `npm run build` and `node scripts/fork-inventory-check.mjs` pass on the branch.
15. Live check, owner only (M2 exit): both presets run for real on this repo in Orca and the run reports, item history and event log show the sequences of Acceptance 1 and 2; harnesses and tests do not prove the live wiring.

## Gates

1. Before build: F5.6 (flow schema, `factory.json` sections, item writers), F5.7 (preset teams), F7.5 (approval records) and S0 (automation answer) are merged or their plans fix the names this plan assumes; the owner answers Q1 and Q7 in this plan or accepts the picks; the owner approves this plan for a build run. (proves: G2)
2. After task 22: the lead reads the reviewer's report on the pure engine and runs `npm test -- tests/engine-walk.test.ts tests/engine-rework.test.ts tests/exit-checks.test.ts tests/decision-rules.test.ts tests/command-block.test.ts tests/stage-brief.test.ts`. (proves: G1, G3, G4, G5)
3. After task 24: the lead alone runs `npm test`, `npm run typecheck`, `npm run build`, `node scripts/fork-inventory-check.mjs` and, when indexed, `codegraph cycles`, records the output, and edits the fork-inventory docs entry only if the repo still requires it. (proves: G2, G3, G5, G6)
4. Preset acceptance: the lead runs `npm test -- tests/engine-support.test.ts tests/engine-development.test.ts tests/engine-events.test.ts tests/archive.test.ts tests/workstreams-api.test.ts` and records that both fixture items stop at the Release gate with the Acceptance 1 and 2 events. (proves: G4, G6, G7)
5. Owner live check at M2 exit: the owner runs both preset items in Orca, reviews run reports, item history and the event log, and decides whether the design's Workstreams screen could be drawn from `api.workstreams` and every action carried out. No push, PR, merge or `orca plugin dev load` by the team. (proves: G2, G7)

## Not in scope

1. Any screen or UI task: Workstreams, Approvals, Inbox and sidebars (F11 to F13), the Command panel, "Last run" display, flow editing.
2. Gate timeouts, the Release and Plan approval gate behavior, Retry copy, the escalate-after clock, Pause and Resume (F9); the approvals queue and its actions (F10).
3. Jev modes, thresholds, "Jev reads the output", "script writes a result file", the Run command button and the Settings Commands screen (F22, F20 in M6).
4. Per-workstream caps and items-in-flight limits beyond one per workstream, remote hosts, fallback chains and Retry on another model (F16, F17).
5. Skill enforcement per stage (skills are named in the brief only; F19), UI-check evidence (F21).
6. Intake, routing rules, automations and the `factory pending` precheck (F6, F7); approval record storage and grants (F7.5); flow schema, validator and preset files (F5.6).
7. Merging, pushing or releasing anything; the Docs preset running live.
