# M2 F10 acceptance evidence

Conductor run `R1BCF30D8`, session branch `Interstellar-code/m2-f10`. Gates 1–8 passed offline on implementation revision `c9bcf0fa198df95a4fc955571e661b0b4f9cb20a` (Gate 8 required a retry; initial failure recorded below). Baseline: `ce7238423320d6058d10d991bb3e5b021f7d56cb`, clean Git archive, same Node 24.22.2 and npm 11.19.1 installation. Lead ran `npm ci` once, exit 0. No push, pull request, GitHub write, plugin load, or live validation. Gate 9 is owner-only and not run.

## Task results

Each row reports the task owner's focused verification at completion unless stated otherwise. The lead also ran Gates 2–8 on the integrated revision.

| Task | Result and commit | Done when evidence |
| --- | --- | --- |
| 1 — Types, counts, filters, order | Passed · `ff7ebccb0b`, `5875f7b0a2` | `npm test -- tests/approvals-core.test.ts` → 6 passed; `npm run typecheck` → 0. Ordering and tie-break, visible/actionable breakdowns, Open-only exclusion, pre-limit filtering, scoped off-page ID, four fixture continuations. Indexed-main CodeGraph impact on `WorkItemSummary` and `RunListQuery` in `src/shared/views.ts`, plus session LSP `ProjectSelector` references: additive declarations, no existing selector change. |
| 2 — Durable votes and end reason | Passed · `b42d32152f` | `npm test -- tests/task-board.test.ts tests/archive.test.ts tests/worker.test.ts` → 151 passed; typecheck → 0. Actual tasks-tool accepted vote and stable intent in one mutation; recovery after closure, replacement and interrupted acknowledgement; rejection excluded, local day/projects and legacy/taken-over archive covered. |
| 3 — Coming up | Passed · `a1bf8e2c14` | `npm test -- tests/coming-up.test.ts` → 7 passed; typecheck → 0. Presets, Support `no`, back-edge skip, nearest gate/after/hops/uncertainty, exclusions, QA 4/11 sample, cap and total. |
| 4 — Last-action journal | Passed · `6d458c8c17` | `npm test -- tests/approvals-log.test.ts` → 5 passed; typecheck → 0. Late older mirrors cannot override committed action or invalidation, including restart before replacement. |
| 5 — Queue builder | Passed · `635dc38ada` | `npm test -- tests/approval-queue.test.ts tests/gates-service.test.ts` → 23 passed; typecheck → 0. Real F9/shared continuation, scope and purpose/timeout mapping. Changed plan bytes and restart invalidate the exact rejected Build effect, require a fresh waiting Plan visit and a fresh approval. |
| 6 — Gate actions and Undo | Passed · `e1ea4bef1d` | `npm test -- tests/approval-actions.test.ts tests/approval-queue.test.ts tests/gates-service.test.ts tests/approvals-log.test.ts` → 39 passed; typecheck → 0. Exact provenance and grant binding, stale timed-out card and challenge, absent/present/unreadable probe, crash and replay, grantless Send back, Release outcomes, both Undo/start orderings and partial failure. Lock order: journal → flow → approval store. |
| 7 — Retry, Take over, Answer, Route | Passed · `81db93c82c` | `npm test -- tests/approval-owner-actions.test.ts tests/approval-actions.test.ts tests/approval-queue.test.ts` → 23 passed; typecheck → 0. Exact route/answer revision, substituted destination refusal, stage-time Retry refusal, stop marker visible before closure, cleanup restart and explicit failures, workspace/path retained and worktree untouched. No git or live terminals. |
| 8 — Panel-only registration and read API | Passed · `df277e7953` | `npm test -- tests/worker.test.ts tests/approval-boundary.test.ts` → 96 passed; typecheck → 0. Verified callers only, locked stale/factory brief refusal, saved/notified/started reported independently. Scoped links check current revision and derive targets; distinct stale/gone/unsupported/host failures. M2 returns resolved run/item targets without claiming host navigation. |
| 9 — CLI | Passed · `9896f38925` | `npm test -- tests/client.test.ts tests/approval-boundary.test.ts tests/factory-summary.test.ts tests/approval-owner-actions.test.ts tests/approval-queue.test.ts tests/routing-worker.test.ts` → 101 passed. Bundled CLI no-TTY refusal, wrong code, immutable redemption, legacy confirm, stale same-time route, verified F7 force-rules changed-target refusal, and F6 initial routing. Interim typecheck failed on parallel T13 stubs; integration typecheck passed after T13. |
| 10 — Fail-closed tests | Passed · `9e8da97270` | `npm test -- tests/approvals-owner.test.ts tests/approval-actions.test.ts` → 14 passed. Real worker with fake host/private socket: registry-derived registration exclusions, foreign/socket/agent denial and audit, payload substitution refusal, F7 locked staleness and plain `--auto` refusal, F6 routing and legacy confirmation. Same interim T13 typing failure as T9; integration passed. |
| 11 — Project scope | Passed · `d1489ca0ae`, `7ea9ed8d04` | `npm test -- tests/approvals-scope.test.ts` → 1 passed; typecheck → 0. Focused, All projects, explicit ID, workspace, path-only item, unknown lead, saved switch, no focus and scoped counts. |
| 12 — Factory summary | Passed · `3a66ea7aad` | `npm test -- tests/factory-summary.test.ts` → 2 passed. Equality with actionable queue, Open-only visible escalations, project-qualified sweep and hand-off history, a newer sweep and another project's event cannot override. F8 has no verified hand-off installation provider on this branch: no production row; supported/installed projects are exercised by the offline seam. |
| 13 — M3 fixtures | Passed · `5cad2f6929`, `a8d66f4dbc` | `npm test -- tests/approvals-fixtures.test.ts` → 15 passed; `npm test -- tests/approvals-core.test.ts tests/client.test.ts` → 63 passed; typecheck → 0. Independent fixed-clock sources reproduce all named M2 fixtures exactly, including all four continuations, timeout, recovered Plan revision/proof, member plans, Coming up and summary. UI-check evidence is typed design-only. |
| 14 — Documentation | Passed · `c9bcf0fa19` | README checked against `CLIENT_HELP`, registered flags and owner CLI prompt flow; `npm test -- tests/client.test.ts` → 57 passed. Covers commands, scope and filters, panel code, Undo boundary, conditional Release, Take over and summary. |
| 15 — Independent review | Passed · read-only, no commit | Antigravity / **Gemini 4 Neon Medium**, board post #100: **0 blockers, 0 majors**, two non-blocking minor notes. Reviewed tasks, Decisions 1–17, Acceptance 1–16 and constraints, both design boards, amended shared approval contract, and focused evidence. No full/live gates by reviewer. |
| 16 — Gate 8 failure investigation | Pre-existing timing race · no source edits or commit | `npm test -- tests/t16-startup-probe.test.ts` in temporary archives → 1/1 on both baseline and implementation. Same startup sweep approval recovery held the lock across both namespace snapshots; zero intake lock acquisitions, cleanup on release. Temporary probe was not shipped. |

Reviewer notes: import `CARD_ACTIONS` from `src/shared/approvals.ts` (the Design's alternate filename is not the implementation); CLI actions require the documented verb-first form, with flags after the verb. Both notes were non-blocking.

## Lead gates

Gate 1 was cleared before Task 5 edits (board posts #11–12). F9 owns `GateVisit` and `inspectApprovalGate`; `resolvedGateDestination` is shared with its locked decision path. Plan actions compare the expected awaiting revision and full reviewed proof, then use an exact-operation durable grant binding. Undo guards journal authority inside the F9 flow lock. The engine's rejected-Build callback re-reviews bytes and recovers a fresh waiting visit rather than projecting a card over the invalid launch. The lead cross-checked these paths and their strict F9/WorkItems/ApprovalService tests after review.

Gate 3 source cross-check: panel-only `approval-grants.ts` registers owner handlers; CLI request/redeem are dedicated protocol branches, pinned to the issuing socket with immutable operation payload and requestId/code-only redemption. F7 verifies the frozen auto-route target in the locked mutation. Focused Gate 3 used the real worker with an offline host/private socket in addition to the worker and service tests.

| Gate | Command | Result |
| --- | --- | --- |
| 1 | Inspect F9 seam before T5; final source and service-test cross-check | Passed |
| 2 | `npm test -- tests/approvals-core.test.ts tests/approval-queue.test.ts tests/approvals-scope.test.ts` | 3 files, 15 passed |
| 3 | `npm test -- tests/approvals-owner.test.ts tests/approval-actions.test.ts tests/approval-boundary.test.ts tests/approval-owner-actions.test.ts tests/worker.test.ts tests/routing-worker.test.ts` | 6 files, 127 passed |
| 4 | `npm test -- tests/approvals-log.test.ts tests/approval-actions.test.ts tests/gates-service.test.ts` | 3 files, 31 passed |
| 5 | `npm test -- tests/coming-up.test.ts` | 1 file, 7 passed |
| 6 | `npm test -- tests/client.test.ts tests/approvals-fixtures.test.ts` | 2 files, 72 passed |
| 7 | `npm test -- tests/factory-summary.test.ts` | 1 file, 2 passed |
| 8 | `npm run typecheck`, `npm test`, `npm run build`, `codegraph cycles` when indexed | Passed on test retry; build regenerated tracked bundles; cycles not applicable |

### Gate 8 versus baseline

| Command | Baseline | Implementation |
| --- | --- | --- |
| `npm run typecheck` | Exit 0 | Exit 0 |
| `npm test` | 98 files; 1,408 passed, 3 skipped; exit 0 | 108 files; 1,480 passed, 3 skipped; exit 0 on retry |
| `npm run build` | Exit 0 | Exit 0 |
| `codegraph cycles` | Not applicable: archive not indexed | Not applicable: session checkout has no `.codegraph/` |

Initial integrated run: 107 files passed, 1 failed; 1,479 tests passed, 1 failed, 3 skipped. `tests/intake-api.test.ts:225` observed transient `work.lock`. The lead's isolated named-test probe passed on both revisions. The team's controlled probe reproduced the same race on both revisions: fire-and-forget startup sweep → `engine.recover` → F9 recovery → `ApprovalService.recover` → `ApprovalStore.withLock`. No intake request acquired the lock; the directory returned to its original contents after release. No test or production change was made to hide the failure. The full retry passed on the same revision.

## Gate transcripts

Combined command output below; ANSI escapes removed and local working-directory paths abbreviated. Focused runs exited 0. The first integrated test run exited 1; the isolated baseline and implementation probes and full retry exited 0.

<details>
<summary>Gate 2 — queue and scope</summary>

```text
> orca-conductor@0.9.4 test
> vitest run tests/approvals-core.test.ts tests/approval-queue.test.ts tests/approvals-scope.test.ts


 RUN  v4.1.12 [checkout]

 ✓ tests/approvals-core.test.ts (6 tests) 3ms
 ✓ tests/approvals-scope.test.ts (1 test) 53ms
 ✓ tests/approval-queue.test.ts (8 tests) 297ms

 Test Files  3 passed (3)
      Tests  15 passed (15)
   Start at  08:12:11
   Duration  648ms (transform 478ms, setup 0ms, import 693ms, tests 352ms, environment 0ms)
```

</details>

<details>
<summary>Gate 3 — authorization and links</summary>

```text
> orca-conductor@0.9.4 test
> vitest run tests/approvals-owner.test.ts tests/approval-actions.test.ts tests/approval-boundary.test.ts tests/approval-owner-actions.test.ts tests/worker.test.ts tests/routing-worker.test.ts


 RUN  v4.1.12 [checkout]

 ✓ tests/approval-owner-actions.test.ts (4 tests) 354ms
 ✓ tests/routing-worker.test.ts (13 tests) 892ms
 ✓ tests/approval-actions.test.ts (11 tests) 1626ms
 ✓ tests/approvals-owner.test.ts (3 tests) 1859ms
     ✓ refuses every registry name over the real socket and denies unverified panel callers  1501ms
     ✓ denies F7 socket and automatic rerouting of an owner wait, then rejects stale and substituted challenges  321ms
 ✓ tests/approval-boundary.test.ts (17 tests) 3102ms
     ✓ refuses a forged request on every registered action, and names no code read  390ms
     ✓ submits every CLI owner mutation without, with wrong, with mismatched code and with altered payload  1322ms
     ✓ refuses a caller whose contributionId is not Conductor's panel on every registered handler  510ms
     ✓ refuses every Orca agent marker under a real terminal, without contacting the worker  349ms
stderr | tests/worker.test.ts > team members whose turn ends before their work does > fails a member whose agent is gone when its work can't reach it
[conductor] run run_turns: term_c is gone; its work goes back to the board

 ✓ tests/worker.test.ts (79 tests) 25370ms
     ✓ starts members on their own agents and models, takes their reports, and gives them to the lead  3051ms
     ✓ goes under a job name: the role is formed on the candidate and its member is named after it  3021ms
     ✓ needs a brief and the user's confirmation, then fills the board and starts the roles  3022ms
     ✓ judges a member's end of turn by its dispatch, not by the agent's screen  3014ms
     ✓ finishes a member as completed when the dispatch says it settled  3023ms
     ✓ sends a reporting member's worker_done from its own shell, so Orca settles its dispatch  3014ms
     ✓ gives a busy member the round's prompt once its own turn ends, instead of failing it  6023ms

 Test Files  6 passed (6)
      Tests  127 passed (127)
   Start at  08:12:12
   Duration  25.93s (transform 1.57s, setup 0ms, import 2.57s, tests 33.20s, environment 0ms)
```

</details>

<details>
<summary>Gate 4 — journal, Undo and F9</summary>

```text
> orca-conductor@0.9.4 test
> vitest run tests/approvals-log.test.ts tests/approval-actions.test.ts tests/gates-service.test.ts


 RUN  v4.1.12 [checkout]

 ✓ tests/approvals-log.test.ts (5 tests) 28ms
 ✓ tests/approval-actions.test.ts (11 tests) 636ms
 ✓ tests/gates-service.test.ts (15 tests) 746ms

 Test Files  3 passed (3)
      Tests  31 passed (31)
   Start at  08:12:38
   Duration  1.05s (transform 341ms, setup 0ms, import 562ms, tests 1.41s, environment 0ms)
```

</details>

<details>
<summary>Gate 5 — Coming up</summary>

```text
> orca-conductor@0.9.4 test
> vitest run tests/coming-up.test.ts


 RUN  v4.1.12 [checkout]

 ✓ tests/coming-up.test.ts (7 tests) 6ms

 Test Files  1 passed (1)
      Tests  7 passed (7)
   Start at  08:12:39
   Duration  153ms (transform 50ms, setup 0ms, import 84ms, tests 6ms, environment 0ms)
```

</details>

<details>
<summary>Gate 6 — CLI and fixtures</summary>

```text
> orca-conductor@0.9.4 test
> vitest run tests/client.test.ts tests/approvals-fixtures.test.ts


 RUN  v4.1.12 [checkout]

 ✓ tests/approvals-fixtures.test.ts (15 tests) 7ms
 ✓ tests/client.test.ts (57 tests) 687ms

 Test Files  2 passed (2)
      Tests  72 passed (72)
   Start at  08:12:40
   Duration  1.11s (transform 423ms, setup 0ms, import 607ms, tests 693ms, environment 0ms)
```

</details>

<details>
<summary>Gate 7 — Factory summary</summary>

```text
> orca-conductor@0.9.4 test
> vitest run tests/factory-summary.test.ts


 RUN  v4.1.12 [checkout]

 ✓ tests/factory-summary.test.ts (2 tests) 38ms

 Test Files  1 passed (1)
      Tests  2 passed (2)
   Start at  08:12:41
   Duration  404ms (transform 228ms, setup 0ms, import 310ms, tests 38ms, environment 0ms)
```

</details>

<details>
<summary>Baseline typecheck</summary>

```text
> orca-conductor@0.9.4 typecheck
> tsc --noEmit
```

</details>

<details>
<summary>Baseline full test</summary>

```text
> orca-conductor@0.9.4 test
> vitest run


 RUN  v4.1.12 /private/var/folders/96/_gzksrf13x39vl2r8h694z0w0000gn/T/m2-f10-baseline.6vEg5Z/checkout

 ✓ tests/task-board.test.ts (56 tests) 26ms
 ✓ tests/preset-teams.test.ts (29 tests) 234ms
 ✓ tests/work-items.test.ts (30 tests) 475ms
 ✓ tests/client.test.ts (54 tests) 962ms
     ✓ distinguishes malformed, missing, stale, and explicitly unavailable bootstrap records  382ms
 ✓ tests/factory-settings.test.ts (37 tests) 730ms
 ✓ tests/preset-seed.test.ts (30 tests) 230ms
 ✓ tests/flow-sync.test.ts (11 tests) 2197ms
     ✓ keeps the last valid flow in memory and reports problems when a new flow file is invalid  355ms
     ✓ keeps a waiting handoff behind an occupied workstream and commits only after capacity frees  347ms
 ✓ tests/windows.test.ts (38 tests | 3 skipped) 907ms
     ✓ is waited for while another worker holds it (Orca can start a new worker before the old one lets go)  313ms
 ✓ tests/runs-list.test.ts (25 tests) 12ms
 ✓ tests/gates-service.test.ts (15 tests) 2539ms
   ✓ binds a Plan approval to its exact authenticated operation and visit, then revokes only the unused grant on Undo  342ms
   ✓ does not undo a terminal shipment or an already admitted continuation  302ms
 ✓ tests/approval-start.test.ts (8 tests) 1585ms
     ✓ uses only trusted factory visit authority before considering tool arguments  375ms
 ✓ tests/intake-sweep.test.ts (18 tests) 1939ms
   ✓ completes real routed, needs and escalated handoffs with one receipt event each  305ms
 ✓ tests/archive.test.ts (19 tests) 460ms
 ✓ tests/engine-development.test.ts (5 tests) 5064ms
     ✓ walks Planning rework on stale review, Plan approval grant, Build checks fail (no unit), Build pass, unit fail retry without reconsuming, QA, Release gate, and shipped  1329ms
     ✓ retries Build after unit failure with identical bytes without reconsuming the grant, then walks QA to Release gate and ships  1133ms
     ✓ preserves a skipped Plan gate's board and digest across pause and restart without a grant, and refuses an approved visit missing its grant  972ms
     ✓ refuses changed plan bytes at kickoff, invalidates the continuation under lock, and opens a fresh waiting Plan visit or takes bounded rework  659ms
     ✓ exercises enabled Release stage using the real delegation preset (worker-registered linked run, verify-only brief, natural close, and release exit command)  969ms
 ✓ tests/routing-worker.test.ts (13 tests) 893ms
 ✓ tests/decisions-driver.test.ts (13 tests) 4757ms
     ✓ uses fallback for zero or multiple candidates before any header check, ignoring review artifacts and gitignored files  580ms
     ✓ rejects a unique missing header candidate to bounded Planning rework with diagnostics and no owner turn  349ms
     ✓ rejects a unique misspelled header candidate to bounded Planning rework with diagnostics and no owner turn  331ms
     ✓ rejects a unique Phases form candidate to bounded Planning rework with diagnostics and no owner turn  333ms
     ✓ rejects a unique optional review candidate to bounded Planning rework with diagnostics and no owner turn  349ms
     ✓ rejects failed and stale review verdicts, and rejects a wrong canonical Build team even when roles match  335ms
     ✓ retains the selected plan path across rework and restart for review-only repair, persists provenance, and verifies exact bytes  578ms
     ✓ evaluates Support Route rules for ui label, src/ui/ file, and no signal  516ms
     ✓ polls PR checks through the port: pending stays waiting, pass moves on, fail reworks, unclear uses exit fallback  321ms
     ✓ parses JSON stdout when gh pr checks exits 1 (failed) or 8 (pending) and surfaces missing gh as unclear  386ms
 ✓ tests/approval-boundary.test.ts (17 tests) 5033ms
     ✓ refuses a forged request on every registered action, and names no code read  562ms
     ✓ submits every CLI owner mutation without, with wrong, with mismatched code and with altered payload  1778ms
     ✓ refuses a caller whose contributionId is not Conductor's panel on every registered handler  1181ms
     ✓ refuses every Orca agent marker under a real terminal, without contacting the worker  519ms
 ✓ tests/plan-parity.test.ts (8 tests) 250ms
 ✓ tests/intake-service.test.ts (14 tests) 909ms
 ✓ tests/intake-flow.test.ts (10 tests) 647ms
 ✓ tests/approval-grants.test.ts (13 tests) 2045ms
       ✓ locks every owner request after five wrong codes across requests, drops open requests, and backs off longer each time  430ms
       ✓ caps open requests and the request rate without writing an audit row per refusal  337ms
 ✓ tests/event-log.test.ts (10 tests) 185ms
 ✓ tests/engine-support.test.ts (3 tests) 1708ms
     ✓ walks a non-UI GitHub bug through Intake, Route, Triage, Fix, e2e fail -> Fix round 2 -> e2e pass, QA, Release gate, and approved shipping  904ms
     ✓ routes a GitHub bug with ui label directly to UI fix then QA  438ms
     ✓ routes a GitHub bug with src/ui/ file directly to UI fix then QA  365ms
 ✓ tests/confirm-chat.test.ts (26 tests) 202ms
 ✓ tests/factory-gates.test.ts (9 tests) 1443ms
     ✓ runs the Release team when the switch is on, and ships only after that team's own exit command passes  348ms
 ✓ tests/factory-api.test.ts (7 tests) 703ms
 ✓ tests/engine-events.test.ts (18 tests) 2140ms
 ✓ tests/engine-rework.test.ts (9 tests) 17ms
 ✓ tests/workstreams-api.test.ts (5 tests) 1042ms
   ✓ distinguishes reused commands at the same timestamp and ignores an ambiguous legacy event  529ms
 ✓ tests/approvals.test.ts (11 tests) 2233ms
     ✓ refuses at expiry and handles undo/consume races in either order  319ms
     ✓ requires exact optional brief item and canonical digest, with no sibling fallback  460ms
 ✓ tests/flow.test.ts (12 tests) 13ms
 ✓ tests/engine-liveness.test.ts (9 tests) 2310ms
   ✓ reads metadata before locking and defers new work until a malformed edit is repaired  751ms
   ✓ reads metadata before locking and defers new work until a semantic edit is repaired  518ms
 ✓ tests/stage-kickoff.test.ts (10 tests) 2319ms
   ✓ reuses only a successful Build with the same Plan visit and bytes, and never repeats an archived Retry  400ms
 ✓ tests/engine-guards.test.ts (9 tests) 3092ms
   ✓ defers automatic Plan skip and holds Release shipping while paused, then follows both exact edges after Resume  326ms
   ✓ releases held starts oldest first without waiting for a capacity-blocked destination  1185ms
   ✓ resumes a paused stopped-command Retry exactly once across restart and escalates the next stop  729ms
 ✓ tests/plan-template.test.ts (47 tests) 511ms
 ✓ tests/work-lock.test.ts (13 tests) 80ms
 ✓ tests/engine-driver.test.ts (15 tests) 3779ms
     ✓ preserves cause/time after a crash (already appended: true)  342ms
   ✓ admits only an audited exact receipt and queues by visit time then ID  676ms
   ✓ uses current flow errors without escalating items over unreachable problems  305ms
   ✓ does not start while paused or during Resume and allows only an already admitted launch to finish  344ms
   ✓ reconciles a held Retry and its time floor durably before reserving the next command  563ms
 ✓ tests/workstream-flows.test.ts (6 tests) 372ms
 ✓ tests/routing.test.ts (46 tests) 5ms
 ✓ tests/intake-pause.test.ts (1 test) 260ms
 ✓ tests/launch.test.ts (11 tests) 29ms
 ✓ tests/stage-runner.test.ts (6 tests) 373ms
 ✓ tests/github.test.ts (12 tests) 14ms
 ✓ tests/plan-import.test.ts (20 tests) 431ms
 ✓ tests/intake-api.test.ts (3 tests) 1969ms
   ✓ distinguishes not-seen, incomplete and committed across lost panel replies, restart and queue cleanup  952ms
   ✓ keeps independent Send outcomes after interrupted transport, and accepts only matching evidence  565ms
   ✓ reports source enablement, readiness and sweep fields independently; reads and invalid requests do not create queue state  451ms
 ✓ tests/prompt.test.ts (72 tests) 5ms
 ✓ tests/orchestra.test.ts (22 tests) 27ms
 ✓ tests/intake-store.test.ts (6 tests) 370ms
 ✓ tests/liveness-gates.test.ts (8 tests) 770ms
 ✓ tests/engine-walk.test.ts (6 tests) 8ms
 ✓ tests/plan-tool.test.ts (6 tests) 137ms
 ✓ tests/json.test.ts (4 tests) 67ms
 ✓ tests/stage-brief.test.ts (5 tests) 17ms
 ✓ tests/agents.test.ts (13 tests) 4ms
 ✓ tests/tab-sharing.test.ts (10 tests) 10ms
 ✓ tests/approval-stage.test.ts (4 tests) 647ms
 ✓ tests/plan-signals.test.ts (7 tests) 4ms
 ✓ tests/run-factory-view.test.ts (2 tests) 315ms
 ✓ tests/adopt-state.test.ts (7 tests) 24ms
 ✓ tests/orca-models.test.ts (10 tests) 6ms
 ✓ tests/approval-cli.test.ts (6 tests) 242ms
 ✓ tests/workstream-validate.test.ts (6 tests) 21ms
 ✓ tests/factory-settings-schema.test.ts (40 tests) 19ms
 ✓ tests/i18n.test.ts (9 tests) 10ms
 ✓ tests/automations.test.ts (9 tests) 5ms
 ✓ tests/factory-state.test.ts (6 tests) 320ms
 ✓ tests/adapter-refusals.test.ts (7 tests) 4ms
 ✓ tests/shared-tool-caller.test.ts (8 tests) 1300ms
     ✓ answers help with the problem, not the plugin's env-var message, and still lets check-team through  721ms
 ✓ tests/workstream-flow.test.ts (17 tests) 22ms
 ✓ tests/exit-checks.test.ts (8 tests) 12ms
 ✓ tests/factory-writer.test.ts (5 tests) 286ms
 ✓ tests/agent-marks.test.ts (68 tests) 9ms
 ✓ tests/gates.test.ts (11 tests) 4ms
 ✓ tests/approval-store.test.ts (7 tests) 186ms
 ✓ tests/flow-presets.test.ts (5 tests) 7ms
 ✓ tests/intake.test.ts (10 tests) 11ms
 ✓ tests/commands.test.ts (9 tests) 247ms
 ✓ tests/approval-record.test.ts (4 tests) 10ms
 ✓ tests/preset-session.test.ts (6 tests) 12ms
 ✓ tests/factory-root.test.ts (4 tests) 21ms
 ✓ tests/work-items-engine.test.ts (5 tests) 261ms
 ✓ tests/plan-run.test.ts (2 tests) 42ms
 ✓ tests/item-flow.test.ts (8 tests) 7ms
 ✓ tests/run-factory-publisher.test.ts (1 test) 157ms
 ✓ tests/decision-fallbacks.test.ts (6 tests) 5ms
 ✓ tests/plan-template-doc.test.ts (6 tests) 3ms
 ✓ tests/plan-detail.test.ts (3 tests) 59ms
 ✓ tests/socket.test.ts (17 tests) 13395ms
     ✓ agent-team falls back from an old socket to the plugin's own, and never uses another user's  8187ms
     ✓ agent-team skips unsafe discovery records and an answering Ensemble endpoint unless named explicitly  392ms
     ✓ orca-conductor skips unsafe discovery records and an answering Ensemble endpoint unless named explicitly  447ms
     ✓ recovers a durable open-issue request over a new socket and preserves the public exit contract  1343ms
     ✓ recovers dropped and malformed mutation replies without Pending or a second write  708ms
     ✓ installed orca-conductor honors explicit and bundle-local sockets before discovery  671ms
     ✓ fails safely at discovery replacement 1  348ms
 ✓ tests/gates-settings.test.ts (6 tests) 78ms
 ✓ tests/terminal-alive.test.ts (7 tests) 4ms
 ✓ tests/agent-models.test.ts (4 tests) 274ms
 ✓ tests/json-input.test.ts (3 tests) 2ms
 ✓ tests/store.test.ts (1 test) 10ms
 ✓ tests/factory-run.test.ts (2 tests) 13ms
 ✓ tests/team.test.ts (1 test) 3ms
 ✓ tests/command-block.test.ts (13 tests) 58ms
 ✓ tests/updates.test.ts (45 tests) 22749ms
     ✓ starts empty beside Ensemble, then preserves lead and members across an installed version and bridge handoff  1755ms
     ✓ keeps serving on the same installed endpoint until replacement can load the incumbent's final write  15110ms
     ✓ does not bind, publish or register anything when a waiting replacement is cancelled  792ms
     ✓ posts a fresh changed for an item write and for an event append  956ms
stderr | tests/worker.test.ts > team members whose turn ends before their work does > fails a member whose agent is gone when its work can't reach it
[conductor] run run_turns: term_c is gone; its work goes back to the board

 ✓ tests/worker.test.ts (73 tests) 25688ms
     ✓ starts members on their own agents and models, takes their reports, and gives them to the lead  3043ms
     ✓ goes under a job name: the role is formed on the candidate and its member is named after it  3051ms
     ✓ needs a brief and the user's confirmation, then fills the board and starts the roles  3073ms
     ✓ judges a member's end of turn by its dispatch, not by the agent's screen  3030ms
     ✓ finishes a member as completed when the dispatch says it settled  3025ms
     ✓ sends a reporting member's worker_done from its own shell, so Orca settles its dispatch  3010ms
     ✓ gives a busy member the round's prompt once its own turn ends, instead of failing it  6019ms

 Test Files  98 passed (98)
      Tests  1408 passed | 3 skipped (1411)
   Start at  06:30:41
   Duration  26.62s (transform 4.13s, setup 0ms, import 14.12s, tests 125.09s, environment 6ms)
```

</details>

<details>
<summary>Baseline build</summary>

```text
> orca-conductor@0.9.4 build
> node build.mjs


  dist/orca-conductor.cjs  16.6kb

⚡ Done in 75ms

  dist/agent-team.cjs  13.8kb

⚡ Done in 75ms

  build/frames/run-report.js  360.2kb

⚡ Done in 98ms

  build/frames/team-editor.js  428.5kb

⚡ Done in 112ms

  dist/worker.mjs  1.6mb ⚠️

⚡ Done in 114ms

  build/frames/panel.js  516.7kb

⚡ Done in 115ms
```

</details>

<details>
<summary>Implementation typecheck</summary>

```text
> orca-conductor@0.9.4 typecheck
> tsc --noEmit
```

</details>

<details>
<summary>Implementation full test — first run</summary>

```text
> orca-conductor@0.9.4 test
> vitest run


 RUN  v4.1.12 [checkout]

 ✓ tests/stage-kickoff.test.ts (10 tests) 2260ms
   ✓ recovers the exact consumed intent before save, unchanged  318ms
   ✓ reuses only a successful Build with the same Plan visit and bytes, and never repeats an archived Retry  367ms
 ✓ tests/engine-guards.test.ts (9 tests) 2744ms
   ✓ defers automatic Plan skip and holds Release shipping while paused, then follows both exact edges after Resume  756ms
   ✓ releases held starts oldest first without waiting for a capacity-blocked destination  910ms
   ✓ resumes a paused stopped-command Retry exactly once across restart and escalates the next stop  336ms
 ✓ tests/engine-driver.test.ts (15 tests) 3205ms
     ✓ preserves cause/time after a crash (already appended: true)  362ms
   ✓ admits only an audited exact receipt and queues by visit time then ID  529ms
 ✓ tests/engine-liveness.test.ts (9 tests) 1478ms
 ✓ tests/approvals.test.ts (11 tests) 1765ms
 ✓ tests/flow-sync.test.ts (11 tests) 1795ms
 ✓ tests/decisions-driver.test.ts (13 tests) 5373ms
     ✓ uses fallback for zero or multiple candidates before any header check, ignoring review artifacts and gitignored files  930ms
     ✓ rejects a unique missing header candidate to bounded Planning rework with diagnostics and no owner turn  516ms
     ✓ rejects a unique misspelled header candidate to bounded Planning rework with diagnostics and no owner turn  440ms
     ✓ rejects a unique Phases form candidate to bounded Planning rework with diagnostics and no owner turn  507ms
     ✓ rejects failed and stale review verdicts, and rejects a wrong canonical Build team even when roles match  319ms
     ✓ retains the selected plan path across rework and restart for review-only repair, persists provenance, and verifies exact bytes  539ms
     ✓ evaluates Support Route rules for ui label, src/ui/ file, and no signal  447ms
     ✓ handles fallback modes (send-to-owner, escalate, hold), by: lead, and owner decision answers  358ms
     ✓ parses JSON stdout when gh pr checks exits 1 (failed) or 8 (pending) and surfaces missing gh as unclear  370ms
 ✓ tests/engine-development.test.ts (5 tests) 5477ms
     ✓ walks Planning rework on stale review, Plan approval grant, Build checks fail (no unit), Build pass, unit fail retry without reconsuming, QA, Release gate, and shipped  1661ms
     ✓ retries Build after unit failure with identical bytes without reconsuming the grant, then walks QA to Release gate and ships  1374ms
     ✓ preserves a skipped Plan gate's board and digest across pause and restart without a grant, and refuses an approved visit missing its grant  916ms
     ✓ refuses changed plan bytes at kickoff, invalidates the continuation under lock, and opens a fresh waiting Plan visit or takes bounded rework  665ms
     ✓ exercises enabled Release stage using the real delegation preset (worker-registered linked run, verify-only brief, natural close, and release exit command)  861ms
 ✓ tests/approval-boundary.test.ts (17 tests) 5497ms
     ✓ refuses a forged request on every registered action, and names no code read  690ms
     ✓ submits every CLI owner mutation without, with wrong, with mismatched code and with altered payload  2154ms
     ✓ refuses a caller whose contributionId is not Conductor's panel on every registered handler  1129ms
     ✓ refuses every Orca agent marker under a real terminal, without contacting the worker  402ms
 ❯ tests/intake-api.test.ts (3 tests | 1 failed) 735ms
   ✓ distinguishes not-seen, incomplete and committed across lost panel replies, restart and queue cleanup 291ms
   ✓ keeps independent Send outcomes after interrupted transport, and accepts only matching evidence  394ms
   × reports source enablement, readiness and sweep fields independently; reads and invalid requests do not create queue state 49ms
 ✓ tests/engine-events.test.ts (18 tests) 1959ms
 ✓ tests/approval-grants.test.ts (13 tests) 1980ms
       ✓ locks every owner request after five wrong codes across requests, drops open requests, and backs off longer each time  480ms
 ✓ tests/intake-sweep.test.ts (18 tests) 1857ms
 ✓ tests/engine-support.test.ts (3 tests) 1702ms
     ✓ walks a non-UI GitHub bug through Intake, Route, Triage, Fix, e2e fail -> Fix round 2 -> e2e pass, QA, Release gate, and approved shipping  1033ms
     ✓ routes a GitHub bug with ui label directly to UI fix then QA  379ms
 ✓ tests/factory-gates.test.ts (9 tests) 1365ms
     ✓ runs the Release team when the switch is on, and ships only after that team's own exit command passes  380ms
 ✓ tests/approval-start.test.ts (8 tests) 1410ms
     ✓ uses only trusted factory visit authority before considering tool arguments  378ms
 ✓ tests/approvals-owner.test.ts (3 tests) 2139ms
     ✓ refuses every registry name over the real socket and denies unverified panel callers  1780ms
     ✓ denies F7 socket and automatic rerouting of an owner wait, then rejects stale and substituted challenges  337ms
 ✓ tests/workstreams-api.test.ts (5 tests) 303ms
 ✓ tests/shared-tool-caller.test.ts (8 tests) 1205ms
     ✓ answers help with the problem, not the plugin's env-var message, and still lets check-team through  698ms
 ✓ tests/intake-service.test.ts (14 tests) 480ms
 ✓ tests/routing-worker.test.ts (13 tests) 579ms
 ✓ tests/liveness-gates.test.ts (8 tests) 602ms
 ✓ tests/factory-settings.test.ts (37 tests) 358ms
 ✓ tests/windows.test.ts (38 tests | 3 skipped) 906ms
     ✓ is waited for while another worker holds it (Orca can start a new worker before the old one lets go)  312ms
 ✓ tests/factory-api.test.ts (7 tests) 558ms
 ✓ tests/plan-template.test.ts (47 tests) 16ms
 ✓ tests/intake-flow.test.ts (10 tests) 437ms
 ✓ tests/approval-stage.test.ts (4 tests) 673ms
 ✓ tests/client.test.ts (57 tests) 992ms
     ✓ uses the stored brief and normalized route payload; a valid code cannot redeem a substituted destination  402ms
 ✓ tests/work-items.test.ts (30 tests) 459ms
 ✓ tests/gates-service.test.ts (15 tests) 1648ms
 ✓ tests/plan-import.test.ts (20 tests) 359ms
 ✓ tests/stage-runner.test.ts (6 tests) 257ms
 ✓ tests/workstream-flows.test.ts (6 tests) 128ms
 ✓ tests/approval-owner-actions.test.ts (4 tests) 272ms
 ✓ tests/intake-store.test.ts (6 tests) 346ms
 ✓ tests/factory-state.test.ts (6 tests) 328ms
 ✓ tests/approval-actions.test.ts (11 tests) 1311ms
 ✓ tests/run-factory-view.test.ts (2 tests) 198ms
 ✓ tests/agent-models.test.ts (4 tests) 248ms
 ✓ tests/factory-writer.test.ts (5 tests) 259ms
 ✓ tests/work-items-engine.test.ts (5 tests) 208ms
 ✓ tests/intake-pause.test.ts (1 test) 163ms
 ✓ tests/plan-parity.test.ts (8 tests) 207ms
 ✓ tests/commands.test.ts (9 tests) 134ms
 ✓ tests/approval-queue.test.ts (8 tests) 648ms
 ✓ tests/preset-teams.test.ts (29 tests) 177ms
 ✓ tests/approval-cli.test.ts (6 tests) 177ms
 ✓ tests/preset-seed.test.ts (30 tests) 148ms
 ✓ tests/confirm-chat.test.ts (26 tests) 109ms
 ✓ tests/approval-store.test.ts (7 tests) 119ms
 ✓ tests/event-log.test.ts (10 tests) 113ms
 ✓ tests/work-lock.test.ts (13 tests) 62ms
 ✓ tests/run-factory-publisher.test.ts (1 test) 124ms
 ✓ tests/gates-settings.test.ts (6 tests) 54ms
 ✓ tests/json.test.ts (4 tests) 65ms
 ✓ tests/plan-tool.test.ts (6 tests) 94ms
 ✓ tests/command-block.test.ts (13 tests) 72ms
 ✓ tests/plan-run.test.ts (2 tests) 44ms
 ✓ tests/plan-detail.test.ts (3 tests) 25ms
 ✓ tests/archive.test.ts (20 tests) 302ms
 ✓ tests/socket.test.ts (17 tests) 11313ms
     ✓ agent-team falls back from an old socket to the plugin's own, and never uses another user's  8178ms
     ✓ recovers a durable open-issue request over a new socket and preserves the public exit contract  469ms
     ✓ recovers dropped and malformed mutation replies without Pending or a second write  601ms
     ✓ installed orca-conductor honors explicit and bundle-local sockets before discovery  490ms
     ✓ fails safely at discovery replacement 1  330ms
 ✓ tests/approvals-scope.test.ts (1 test) 74ms
 ✓ tests/adopt-state.test.ts (7 tests) 27ms
 ✓ tests/orchestra.test.ts (22 tests) 18ms
 ✓ tests/factory-summary.test.ts (2 tests) 105ms
 ✓ tests/approvals-log.test.ts (5 tests) 55ms
 ✓ tests/workstream-flow.test.ts (17 tests) 22ms
 ✓ tests/launch.test.ts (11 tests) 30ms
 ✓ tests/factory-root.test.ts (4 tests) 17ms
 ✓ tests/workstream-validate.test.ts (6 tests) 8ms
 ✓ tests/factory-settings-schema.test.ts (40 tests) 13ms
 ✓ tests/github.test.ts (12 tests) 14ms
 ✓ tests/engine-rework.test.ts (9 tests) 19ms
 ✓ tests/stage-brief.test.ts (5 tests) 19ms
 ✓ tests/task-board.test.ts (56 tests) 12ms
 ✓ tests/flow.test.ts (12 tests) 6ms
 ✓ tests/factory-run.test.ts (2 tests) 19ms
 ✓ tests/runs-list.test.ts (25 tests) 11ms
 ✓ tests/exit-checks.test.ts (8 tests) 20ms
 ✓ tests/preset-session.test.ts (6 tests) 7ms
 ✓ tests/intake.test.ts (10 tests) 7ms
 ✓ tests/approval-record.test.ts (4 tests) 10ms
 ✓ tests/tab-sharing.test.ts (10 tests) 6ms
 ✓ tests/i18n.test.ts (9 tests) 9ms
 ✓ tests/agent-marks.test.ts (68 tests) 7ms
 ✓ tests/item-flow.test.ts (8 tests) 6ms
 ✓ tests/engine-walk.test.ts (6 tests) 8ms
 ✓ tests/flow-presets.test.ts (5 tests) 15ms
 ✓ tests/store.test.ts (1 test) 16ms
 ✓ tests/orca-models.test.ts (10 tests) 7ms
 ✓ tests/coming-up.test.ts (7 tests) 6ms
 ✓ tests/automations.test.ts (9 tests) 5ms
 ✓ tests/approvals-fixtures.test.ts (15 tests) 9ms
 ✓ tests/decision-fallbacks.test.ts (6 tests) 3ms
 ✓ tests/routing.test.ts (46 tests) 6ms
 ✓ tests/prompt.test.ts (72 tests) 9ms
 ✓ tests/terminal-alive.test.ts (7 tests) 3ms
 ✓ tests/adapter-refusals.test.ts (7 tests) 5ms
 ✓ tests/agents.test.ts (13 tests) 7ms
 ✓ tests/gates.test.ts (11 tests) 4ms
 ✓ tests/plan-signals.test.ts (7 tests) 6ms
 ✓ tests/plan-template-doc.test.ts (6 tests) 3ms
 ✓ tests/json-input.test.ts (3 tests) 2ms
 ✓ tests/team.test.ts (1 test) 3ms
 ✓ tests/approvals-core.test.ts (6 tests) 3ms
 ✓ tests/updates.test.ts (45 tests) 22498ms
     ✓ starts empty beside Ensemble, then preserves lead and members across an installed version and bridge handoff  1850ms
     ✓ keeps serving on the same installed endpoint until replacement can load the incumbent's final write  15178ms
     ✓ does not bind, publish or register anything when a waiting replacement is cancelled  785ms
     ✓ posts a fresh changed for an item write and for an event append  962ms
stderr | tests/worker.test.ts > team members whose turn ends before their work does > fails a member whose agent is gone when its work can't reach it
[conductor] run run_turns: term_c is gone; its work goes back to the board

 ✓ tests/worker.test.ts (79 tests) 26063ms
     ✓ starts members on their own agents and models, takes their reports, and gives them to the lead  3096ms
     ✓ goes under a job name: the role is formed on the candidate and its member is named after it  3034ms
     ✓ needs a brief and the user's confirmation, then fills the board and starts the roles  3029ms
     ✓ judges a member's end of turn by its dispatch, not by the agent's screen  3019ms
     ✓ finishes a member as completed when the dispatch says it settled  3025ms
     ✓ sends a reporting member's worker_done from its own shell, so Orca settles its dispatch  3019ms
     ✓ gives a busy member the round's prompt once its own turn ends, instead of failing it  6025ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/intake-api.test.ts > reports source enablement, readiness and sweep fields independently; reads and invalid requests do not create queue state
AssertionError: expected [ 'archive', 'runs', 'work.lock' ] to deeply equal [ 'archive', 'runs' ]

- Expected
+ Received

  [
    "archive",
    "runs",
+   "work.lock",
  ]

 ❯ tests/intake-api.test.ts:225:36
    223|   await expect(call("intakeAdd", { ...addInput, title: " " })).rejects…
    224|   await expect(call("intakePending", { projectPath: firstProject } as …
    225|   expect(await readdir(namespace)).toEqual(before);
       |                                    ^
    226|   github.listIssues = async () => { throw new GithubError("gh-unauthen…
    227|   await expect(call("intakeIssues", scope)).rejects.toMatchObject({ co…

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 107 passed (108)
      Tests  1 failed | 1479 passed | 3 skipped (1483)
   Start at  08:13:02
   Duration  26.74s (transform 3.02s, setup 0ms, import 11.14s, tests 119.25s, environment 6ms)
```

</details>

<details>
<summary>Baseline isolated intake probe</summary>

```text
> orca-conductor@0.9.4 test
> vitest run tests/intake-api.test.ts -t reports source enablement


 RUN  v4.1.12 /private/var/folders/96/_gzksrf13x39vl2r8h694z0w0000gn/T/m2-f10-baseline.6vEg5Z/checkout

 ✓ tests/intake-api.test.ts (3 tests | 2 skipped) 469ms
   ✓ reports source enablement, readiness and sweep fields independently; reads and invalid requests do not create queue state  469ms

 Test Files  1 passed (1)
      Tests  1 passed | 2 skipped (3)
   Start at  08:14:12
   Duration  952ms (transform 312ms, setup 0ms, import 407ms, tests 469ms, environment 0ms)
```

</details>

<details>
<summary>Implementation isolated intake probe</summary>

```text
> orca-conductor@0.9.4 test
> vitest run tests/intake-api.test.ts -t reports source enablement


 RUN  v4.1.12 [checkout]

 ✓ tests/intake-api.test.ts (3 tests | 2 skipped) 473ms
   ✓ reports source enablement, readiness and sweep fields independently; reads and invalid requests do not create queue state  472ms

 Test Files  1 passed (1)
      Tests  1 passed | 2 skipped (3)
   Start at  08:14:13
   Duration  889ms (transform 273ms, setup 0ms, import 358ms, tests 473ms, environment 0ms)
```

</details>

<details>
<summary>Implementation full test — retry</summary>

```text
> orca-conductor@0.9.4 test
> vitest run


 RUN  v4.1.12 [checkout]

 ✓ tests/stage-kickoff.test.ts (10 tests) 2353ms
   ✓ binds the signed worker board and exact gate approval before publication  361ms
   ✓ retries the same reserved ID after process restart (grant consumed: true)  307ms
   ✓ reuses only a successful Build with the same Plan visit and bytes, and never repeats an archived Retry  401ms
 ✓ tests/engine-guards.test.ts (9 tests) 2754ms
   ✓ defers automatic Plan skip and holds Release shipping while paused, then follows both exact edges after Resume  528ms
   ✓ releases held starts oldest first without waiting for a capacity-blocked destination  1059ms
   ✓ resumes a paused stopped-command Retry exactly once across restart and escalates the next stop  362ms
 ✓ tests/engine-driver.test.ts (15 tests) 3198ms
   ✓ admits only an audited exact receipt and queues by visit time then ID  478ms
 ✓ tests/approval-grants.test.ts (13 tests) 2336ms
       ✓ locks every owner request after five wrong codes across requests, drops open requests, and backs off longer each time  582ms
 ✓ tests/approvals-owner.test.ts (3 tests) 2579ms
     ✓ refuses every registry name over the real socket and denies unverified panel callers  1991ms
     ✓ denies F7 socket and automatic rerouting of an owner wait, then rejects stale and substituted challenges  547ms
 ✓ tests/decisions-driver.test.ts (13 tests) 5422ms
     ✓ uses fallback for zero or multiple candidates before any header check, ignoring review artifacts and gitignored files  723ms
     ✓ rejects a unique missing header candidate to bounded Planning rework with diagnostics and no owner turn  557ms
     ✓ rejects a unique misspelled header candidate to bounded Planning rework with diagnostics and no owner turn  432ms
     ✓ rejects a unique Phases form candidate to bounded Planning rework with diagnostics and no owner turn  492ms
     ✓ rejects a unique optional review candidate to bounded Planning rework with diagnostics and no owner turn  405ms
     ✓ rejects failed and stale review verdicts, and rejects a wrong canonical Build team even when roles match  321ms
     ✓ retains the selected plan path across rework and restart for review-only repair, persists provenance, and verifies exact bytes  541ms
     ✓ evaluates Support Route rules for ui label, src/ui/ file, and no signal  552ms
     ✓ handles fallback modes (send-to-owner, escalate, hold), by: lead, and owner decision answers  392ms
     ✓ polls PR checks through the port: pending stays waiting, pass moves on, fail reworks, unclear uses exit fallback  390ms
 ✓ tests/engine-events.test.ts (18 tests) 2227ms
 ✓ tests/engine-development.test.ts (5 tests) 5621ms
     ✓ walks Planning rework on stale review, Plan approval grant, Build checks fail (no unit), Build pass, unit fail retry without reconsuming, QA, Release gate, and shipped  1555ms
     ✓ retries Build after unit failure with identical bytes without reconsuming the grant, then walks QA to Release gate and ships  1454ms
     ✓ preserves a skipped Plan gate's board and digest across pause and restart without a grant, and refuses an approved visit missing its grant  972ms
     ✓ refuses changed plan bytes at kickoff, invalidates the continuation under lock, and opens a fresh waiting Plan visit or takes bounded rework  776ms
     ✓ exercises enabled Release stage using the real delegation preset (worker-registered linked run, verify-only brief, natural close, and release exit command)  863ms
 ✓ tests/approval-boundary.test.ts (17 tests) 5816ms
     ✓ refuses a forged request on every registered action, and names no code read  557ms
     ✓ submits every CLI owner mutation without, with wrong, with mismatched code and with altered payload  2365ms
     ✓ refuses a caller whose contributionId is not Conductor's panel on every registered handler  1325ms
     ✓ refuses every Orca agent marker under a real terminal, without contacting the worker  459ms
 ✓ tests/intake-sweep.test.ts (18 tests) 1669ms
 ✓ tests/flow-sync.test.ts (11 tests) 1722ms
 ✓ tests/approvals.test.ts (11 tests) 1643ms
 ✓ tests/engine-support.test.ts (3 tests) 1610ms
     ✓ walks a non-UI GitHub bug through Intake, Route, Triage, Fix, e2e fail -> Fix round 2 -> e2e pass, QA, Release gate, and approved shipping  874ms
     ✓ routes a GitHub bug with ui label directly to UI fix then QA  416ms
     ✓ routes a GitHub bug with src/ui/ file directly to UI fix then QA  319ms
 ✓ tests/engine-liveness.test.ts (9 tests) 1363ms
 ✓ tests/gates-service.test.ts (15 tests) 2133ms
   ✓ binds a Plan approval to its exact authenticated operation and visit, then revokes only the unused grant on Undo  332ms
 ✓ tests/factory-gates.test.ts (9 tests) 1039ms
 ✓ tests/approval-start.test.ts (8 tests) 1098ms
 ✓ tests/shared-tool-caller.test.ts (8 tests) 1206ms
     ✓ answers help with the problem, not the plugin's env-var message, and still lets check-team through  703ms
 ✓ tests/approval-actions.test.ts (11 tests) 1306ms
 ✓ tests/client.test.ts (57 tests) 1004ms
     ✓ uses the stored brief and normalized route payload; a valid code cannot redeem a substituted destination  451ms
 ✓ tests/windows.test.ts (38 tests | 3 skipped) 906ms
     ✓ is waited for while another worker holds it (Orca can start a new worker before the old one lets go)  311ms
 ✓ tests/approval-stage.test.ts (4 tests) 731ms
 ✓ tests/approval-queue.test.ts (8 tests) 968ms
 ✓ tests/liveness-gates.test.ts (8 tests) 894ms
 ✓ tests/routing-worker.test.ts (13 tests) 873ms
 ✓ tests/factory-api.test.ts (7 tests) 704ms
   ✓ recovers interrupted clock stamping without losing an occupied handoff or launching younger work first  363ms
 ✓ tests/intake-service.test.ts (14 tests) 714ms
 ✓ tests/work-items.test.ts (30 tests) 452ms
 ✓ tests/plan-import.test.ts (20 tests) 377ms
 ✓ tests/intake-flow.test.ts (10 tests) 375ms
 ✓ tests/factory-settings.test.ts (37 tests) 303ms
 ✓ tests/intake-store.test.ts (6 tests) 352ms
 ✓ tests/intake-api.test.ts (3 tests) 1073ms
   ✓ keeps independent Send outcomes after interrupted transport, and accepts only matching evidence  344ms
   ✓ reports source enablement, readiness and sweep fields independently; reads and invalid requests do not create queue state  437ms
 ✓ tests/factory-state.test.ts (6 tests) 302ms
 ✓ tests/agent-models.test.ts (4 tests) 163ms
 ✓ tests/factory-writer.test.ts (5 tests) 268ms
 ✓ tests/workstreams-api.test.ts (5 tests) 388ms
 ✓ tests/approval-owner-actions.test.ts (4 tests) 309ms
 ✓ tests/archive.test.ts (20 tests) 381ms
 ✓ tests/stage-runner.test.ts (6 tests) 369ms
 ✓ tests/work-items-engine.test.ts (5 tests) 214ms
 ✓ tests/preset-teams.test.ts (29 tests) 178ms
 ✓ tests/plan-parity.test.ts (8 tests) 192ms
 ✓ tests/approval-cli.test.ts (6 tests) 185ms
 ✓ tests/run-factory-view.test.ts (2 tests) 249ms
 ✓ tests/commands.test.ts (9 tests) 156ms
 ✓ tests/intake-pause.test.ts (1 test) 204ms
 ✓ tests/socket.test.ts (17 tests) 11331ms
     ✓ agent-team falls back from an old socket to the plugin's own, and never uses another user's  8174ms
     ✓ recovers a durable open-issue request over a new socket and preserves the public exit contract  517ms
     ✓ recovers dropped and malformed mutation replies without Pending or a second write  640ms
     ✓ installed orca-conductor honors explicit and bundle-local sockets before discovery  431ms
 ✓ tests/approval-store.test.ts (7 tests) 146ms
 ✓ tests/workstream-flows.test.ts (6 tests) 145ms
 ✓ tests/run-factory-publisher.test.ts (1 test) 134ms
 ✓ tests/preset-seed.test.ts (30 tests) 190ms
 ✓ tests/event-log.test.ts (10 tests) 141ms
 ✓ tests/command-block.test.ts (13 tests) 72ms
 ✓ tests/confirm-chat.test.ts (26 tests) 101ms
 ✓ tests/json.test.ts (4 tests) 80ms
 ✓ tests/factory-summary.test.ts (2 tests) 92ms
 ✓ tests/approvals-scope.test.ts (1 test) 66ms
 ✓ tests/plan-tool.test.ts (6 tests) 95ms
 ✓ tests/adopt-state.test.ts (7 tests) 31ms
 ✓ tests/approvals-log.test.ts (5 tests) 90ms
 ✓ tests/work-lock.test.ts (13 tests) 110ms
 ✓ tests/gates-settings.test.ts (6 tests) 91ms
 ✓ tests/plan-run.test.ts (2 tests) 35ms
 ✓ tests/launch.test.ts (11 tests) 28ms
 ✓ tests/plan-detail.test.ts (3 tests) 30ms
 ✓ tests/exit-checks.test.ts (8 tests) 10ms
 ✓ tests/workstream-flow.test.ts (17 tests) 27ms
 ✓ tests/factory-run.test.ts (2 tests) 29ms
 ✓ tests/engine-rework.test.ts (9 tests) 16ms
 ✓ tests/orchestra.test.ts (22 tests) 17ms
 ✓ tests/stage-brief.test.ts (5 tests) 26ms
 ✓ tests/factory-root.test.ts (4 tests) 23ms
 ✓ tests/plan-template.test.ts (47 tests) 19ms
 ✓ tests/store.test.ts (1 test) 12ms
 ✓ tests/flow-presets.test.ts (5 tests) 9ms
 ✓ tests/github.test.ts (12 tests) 10ms
 ✓ tests/task-board.test.ts (56 tests) 18ms
 ✓ tests/factory-settings-schema.test.ts (40 tests) 15ms
 ✓ tests/approval-record.test.ts (4 tests) 10ms
 ✓ tests/runs-list.test.ts (25 tests) 15ms
 ✓ tests/prompt.test.ts (72 tests) 6ms
 ✓ tests/engine-walk.test.ts (6 tests) 16ms
 ✓ tests/i18n.test.ts (9 tests) 8ms
 ✓ tests/approvals-fixtures.test.ts (15 tests) 14ms
 ✓ tests/workstream-validate.test.ts (6 tests) 11ms
 ✓ tests/agent-marks.test.ts (68 tests) 8ms
 ✓ tests/preset-session.test.ts (6 tests) 7ms
 ✓ tests/orca-models.test.ts (10 tests) 4ms
 ✓ tests/plan-signals.test.ts (7 tests) 4ms
 ✓ tests/intake.test.ts (10 tests) 8ms
 ✓ tests/agents.test.ts (13 tests) 4ms
 ✓ tests/item-flow.test.ts (8 tests) 10ms
 ✓ tests/coming-up.test.ts (7 tests) 7ms
 ✓ tests/flow.test.ts (12 tests) 7ms
 ✓ tests/tab-sharing.test.ts (10 tests) 8ms
 ✓ tests/automations.test.ts (9 tests) 4ms
 ✓ tests/adapter-refusals.test.ts (7 tests) 18ms
 ✓ tests/routing.test.ts (46 tests) 5ms
 ✓ tests/plan-template-doc.test.ts (6 tests) 4ms
 ✓ tests/terminal-alive.test.ts (7 tests) 3ms
 ✓ tests/gates.test.ts (11 tests) 4ms
 ✓ tests/team.test.ts (1 test) 3ms
 ✓ tests/json-input.test.ts (3 tests) 3ms
 ✓ tests/decision-fallbacks.test.ts (6 tests) 3ms
 ✓ tests/approvals-core.test.ts (6 tests) 3ms
 ✓ tests/updates.test.ts (45 tests) 22489ms
     ✓ starts empty beside Ensemble, then preserves lead and members across an installed version and bridge handoff  1735ms
     ✓ keeps serving on the same installed endpoint until replacement can load the incumbent's final write  15184ms
     ✓ does not bind, publish or register anything when a waiting replacement is cancelled  777ms
     ✓ posts a fresh changed for an item write and for an event append  973ms
stderr | tests/worker.test.ts > team members whose turn ends before their work does > fails a member whose agent is gone when its work can't reach it
[conductor] run run_turns: term_c is gone; its work goes back to the board

 ✓ tests/worker.test.ts (79 tests) 25868ms
     ✓ starts members on their own agents and models, takes their reports, and gives them to the lead  3048ms
     ✓ goes under a job name: the role is formed on the candidate and its member is named after it  3046ms
     ✓ needs a brief and the user's confirmation, then fills the board and starts the roles  3051ms
     ✓ judges a member's end of turn by its dispatch, not by the agent's screen  3034ms
     ✓ finishes a member as completed when the dispatch says it settled  3022ms
     ✓ sends a reporting member's worker_done from its own shell, so Orca settles its dispatch  3017ms
     ✓ gives a busy member the round's prompt once its own turn ends, instead of failing it  6026ms

 Test Files  108 passed (108)
      Tests  1480 passed | 3 skipped (1483)
   Start at  08:17:30
   Duration  27.01s (transform 4.30s, setup 0ms, import 13.76s, tests 122.17s, environment 7ms)
```

</details>

<details>
<summary>Implementation build</summary>

```text
> orca-conductor@0.9.4 build
> node build.mjs


  dist/orca-conductor.cjs  18.0kb

⚡ Done in 15ms

  dist/agent-team.cjs  13.8kb

⚡ Done in 30ms

  build/frames/panel.js  516.7kb

⚡ Done in 65ms

  dist/worker.mjs  1.7mb ⚠️

⚡ Done in 66ms

  build/frames/run-report.js  360.2kb

⚡ Done in 66ms

  build/frames/team-editor.js  428.5kb

⚡ Done in 67ms
```

</details>

<details>
<summary>Implementation CodeGraph availability</summary>

```text
N/A: session checkout has no .codegraph/
```

</details>
