# M2 F8 Part 2 acceptance evidence

Conductor run `RD0267FC3`; implementation and final review through `a7f44b18bf942f85a874f725ab79dfebdcababb8`. Scope: [plan](plans/M2F8-WorkstreamEngine.md) Tasks 9–22, 24 and 25. Baseline: `d5669951c2cd47fe0fa51cbd53fe31fd85804163` (Part 1 merge; [Part 1 evidence](M2F8-Part1-evidence.md)). Task 26 and live validation remain owner-only.

## Task results

For Tasks 9–22, builders reported `npm run typecheck` → `tsc --noEmit`, exit 0. Focused test counts are not additive. Commands and results below are builder reports unless marked lead.

| Task | Local commit(s) | Result | Focused command and output |
| --- | --- | --- | --- |
| 9 | `d20abcdd46` | Project-root commands, marker/timeout/death handling, terminal cleanup. | `npm test -- tests/commands.test.ts`: 1 file, 9 passed. |
| 10 | `7bace0b0d7` | Durable driver, exact admission, Pause/revision fencing and idempotent outbox; indeterminate host acceptance fails closed. | `npm test -- tests/engine-driver.test.ts`: 1 file, 15 passed. |
| 11 | `df1ae518a6` | Signed stage launch in the item worktree, exact Build provenance and verify-only Release. | `npm test -- tests/stage-runner.test.ts tests/launch.test.ts`: 2 files, 17 passed. |
| 12 | `5e604a2805`, `6429e162a0` | Fail-closed kickoff, single-grant reservation and restart adoption; migrated unsigned fixture, no production bypass. | `npm test -- tests/stage-kickoff.test.ts`: 1 file, 10 passed. `npm test -- tests/approval-start.test.ts tests/stage-kickoff.test.ts`: 2 files, 18 passed. |
| 13 | `4db02a5d88`, `ed83cb1e55`, `5bbfcd09ff`, `a7f44b18bf` | Single sweep, stable close, scoped Plan grant; reconcile before admission with host metadata outside the lock and raw current validation fencing new launches. Existing liveness integration now drives the shared sweep. | `npm test -- tests/engine-liveness.test.ts tests/engine-driver.test.ts tests/approval-start.test.ts`: 3 files, 29 passed initially. `npm test -- tests/engine-liveness.test.ts tests/engine-driver.test.ts`: 2 files, 24 passed finally. `npm test -- tests/worker.test.ts -t 'ends orphaned runs through'`: 1 file, 1 passed, 72 skipped. |
| 14 | `6b0ecbd6c8`, `b46ad74db9` | Durable candidate, genuine Plan import, bounded rework and scoped PR checks; preserve JSON for gh exits 1/8. | `npm test -- tests/decisions-driver.test.ts`: 1 file, 12 passed initially, 13 after follow-up. |
| 15 | `092a0bf98e`, `b07e9aa040`, `f761fd5572`, `ae9cf74455`, `b009a64b42` | Last valid interpretation, removed-block return to Inbox, atomic typed recovery without event-ledger inference. Production restart resumes the exact continuation; unrelated/legacy escalations stay parked; queue order and no duplicate launch verified. | `npm test -- tests/flow-sync.test.ts`: 1 file, 11 passed finally. `npm test -- tests/engine-rework.test.ts tests/engine-walk.test.ts tests/engine-driver.test.ts tests/engine-liveness.test.ts tests/engine-events.test.ts tests/engine-support.test.ts tests/engine-development.test.ts`: 7 files, 65 passed. `npm test -- tests/work-items-engine.test.ts`: 1 file, 5 passed. |
| 16 | `842fdc4373` | Open-item runs excluded from archive; closure makes them eligible again. | `npm test -- tests/archive.test.ts tests/runs-list.test.ts`: 2 files, 43 passed. |
| 17 | `aa1a0b1c85`, `f6a9ab3d03` | Project-qualified Workstreams and exact command joins; unapproved gate/card navigation and explicit presets that cannot be shadowed by local teams. | `npm test -- tests/workstreams-api.test.ts tests/engine-liveness.test.ts tests/engine-driver.test.ts`: 3 files, 25 passed initially. `npm test -- tests/workstreams-api.test.ts tests/client.test.ts tests/run-factory-view.test.ts`: 3 files, 60 passed finally. |
| 18 | `5f7d57ef97` | Workstreams CLI table, problem list, JSON and project selectors. | `npm test -- tests/client.test.ts`: 1 file, 53 passed. |
| 19 | `346a86dbdc` | Factory context on run/list views, exact current-visit check join and refresh of closed reports. | `npm test -- tests/run-factory-view.test.ts tests/runs-list.test.ts tests/run-factory-publisher.test.ts tests/client.test.ts`: 4 files, 81 passed. |
| 20 | `df0ea6427d` | Support route, single worktree, failed then passing e2e, QA, Release wait and approved shipping. | `npm test -- tests/engine-support.test.ts`: 1 file, 3 passed. |
| 21 | `76d8d8df56` | Development Plan review and exact grant, Build checks before unit, rework, QA, Release wait and approved shipping; separate skip and verify-only Release cases. | `npm test -- tests/engine-development.test.ts`: 1 file, 5 passed. |
| 22 | `7a9a5e329d` | Exact event ledger, no gate-parking event, idempotent replay at both crash boundaries. | `npm test -- tests/engine-events.test.ts`: 1 file, 18 passed. |
| 24 | `7972a2929f` | README explains engine, command settings, queue and archive behavior; CLI examples matched `CLIENT_HELP`. | Static read of `README.md` and `src/worker/client.ts`. |
| 25 | Review only | Antigravity / Gemini 4 Neon (Medium): PASS at `b009a64b42` and re-review PASS at `a7f44b18bf`; 0 blockers, 0 majors, 0 minors in each. | First review: clean `git status --short`, allowlist audit via `git log --name-status --oneline main...HEAD` and `git diff --stat main...HEAD`; shared-to-worker import search found none; interval search found the one 30s engine sweep plus pre-existing intake sweep. Re-review: `git log --name-status --oneline b009a64..HEAD` and `git diff b009a64..HEAD` found only the approved orphan-run test change. No full gates by reviewer. |

## Scope and review notes

- The canonical plan import rejected `M5 handoff (not M2 scope)` as an unknown field at lines 340 and 354; the settled plan was left unchanged. The owner confirmed the scoped board brief before kickoff.
- Approved exceptions: Task 10 worker-only lock and persistence seam in `src/worker/work-items.ts`; Task 12 signed fixture migration in `tests/approval-start.test.ts`; Task 15 typed repair transition in `src/shared/engine.ts` and optional recovery payload only in `src/shared/item-flow.ts`; Task 13 one existing orphan-run integration test in `tests/worker.test.ts` (no production change in that follow-up).
- Initial review inspected replay and signed kickoff fencing, command and decision ports, reconciliation/locking/archive, qualified projections, and fixture acceptance. Re-review checked one 30s interval, no separate 120s timer, no early liveness, two misses before closure, workspace removal and live-run survival. Board reports #72 and #79 capture the findings.

## Lead gates

`npm ci` → exit 0, 60 packages installed, install-script warnings for esbuild and fsevents. First Gate 3 run: 89 files passed, 1 failed; 1,338 tests passed, 3 skipped, 1 failed. The orphan-run test expected the removed independent timer. Typecheck and build passed; initial Gate 4 passed all 52 tests. After `a7f44b18bf` and re-review, lead reran both gates:

| Command | Part 1 baseline | Part 2 final |
| --- | --- | --- |
| `npm run typecheck` | Exit 0 | Exit 0 |
| `npm test` | 77 files, 1,228 passed, 3 skipped | Exit 0; 90 files, 1,339 passed (+111), 3 skipped |
| `npm run build` | Exit 0; worker 1.4 MB size warning | Exit 0; worker 1.5 MB size warning. Generated output left local, not committed. |
| `codegraph cycles` | Not recorded | Not run: Gate 3 is conditional and this worktree has no `.codegraph` index. |
| Gate 4 preset command (below) | Not run in Part 1 | Exit 0; 6 files, 52 passed. |

Support and Development fixtures both stop at Release with the expected event ledger and no gate-parking event; worker Approve moves each to `shipped`. This is fixture evidence, not live Orca evidence.

## Tabs

| Tab | Agent / model | Work |
| --- | --- | --- |
| builder-core | omp / openai-codex/gpt-6.2-sol, high | Worker, APIs, CLI, run views and liveness correction. |
| builder-tests-docs | omp / 9router-cloud/auto, medium | Decision and repair drivers, preset walks, event ledger, README. |
| reviewer | Antigravity / Gemini 4 Neon, medium | Independent initial review and test-only re-review. |

Token/cost totals were not exposed. No push, PR, GitHub write, plugin load, or other live action was performed.

## Captured lead gate output

### Initial: typecheck

```text
$ npm run typecheck

> orca-conductor@0.9.4 typecheck
> tsc --noEmit


Exit: 0
```

### Initial: test

```text
$ npm test

> orca-conductor@0.9.4 test
> vitest run


 RUN  v4.1.12 /Users/rohits/orca/workspaces/orca-conductor/m2-f8-part2

 ❯ tests/worker.test.ts (73 tests | 1 failed) 25331ms
     × ends orphaned runs through main.ts's registered workspace.removed handler and liveness timer 18ms

⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯

 FAIL  tests/worker.test.ts > run outcomes, end paths and archived views > ends orphaned runs through main.ts's registered workspace.removed handler and liveness timer
AssertionError: expected undefined to be type of 'function'

Expected: "function"
Received: "undefined"

 ❯ tests/worker.test.ts:1564:28
    1562|       await activateWorker(fakeHost);
    1563|       expect(events.has("workspace.removed")).toBe(true);
    1564|       expect(livenessTick).toBeTypeOf("function");
       |                            ^
    1565|
    1566|       // 1. Trigger the real workspace.removed handler for lead_ws.

⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯


 Test Files  1 failed | 89 passed (90)
      Tests  1 failed | 1338 passed | 3 skipped (1342)
   Start at  03:45:30
   Duration  26.00s (transform 2.89s, setup 0ms, import 10.79s, tests 108.41s, environment 6ms)


Exit: 1
```

### Initial: build

```text
$ npm run build

> orca-conductor@0.9.4 build
> node build.mjs


  dist/orca-conductor.cjs  16.5kb

⚡ Done in 9ms

  dist/agent-team.cjs  13.8kb

⚡ Done in 13ms

  dist/worker.mjs  1.5mb ⚠️

⚡ Done in 56ms

  build/frames/run-report.js  360.2kb

⚡ Done in 62ms

  build/frames/team-editor.js  428.5kb

⚡ Done in 67ms

  build/frames/panel.js  516.7kb

⚡ Done in 71ms

Exit: 0
```

### Initial: cycles

```text
Not run: no .codegraph index in this worktree (Gate 3 is conditional).
```

### Initial: presets

```text
$ npm test -- tests/engine-support.test.ts tests/engine-development.test.ts tests/engine-events.test.ts tests/archive.test.ts tests/workstreams-api.test.ts tests/run-factory-view.test.ts

> orca-conductor@0.9.4 test
> vitest run tests/engine-support.test.ts tests/engine-development.test.ts tests/engine-events.test.ts tests/archive.test.ts tests/workstreams-api.test.ts tests/run-factory-view.test.ts


 RUN  v4.1.12 /Users/rohits/orca/workspaces/orca-conductor/m2-f8-part2


 Test Files  6 passed (6)
      Tests  52 passed (52)
   Start at  03:45:56
   Duration  2.54s (transform 1.30s, setup 0ms, import 2.14s, tests 5.87s, environment 0ms)


Exit: 0
```

### Final: typecheck

```text
$ npm run typecheck

> orca-conductor@0.9.4 typecheck
> tsc --noEmit


Exit: 0
```

### Final: test

```text
$ npm test

> orca-conductor@0.9.4 test
> vitest run


 RUN  v4.1.12 /Users/rohits/orca/workspaces/orca-conductor/m2-f8-part2


 Test Files  90 passed (90)
      Tests  1339 passed | 3 skipped (1342)
   Start at  03:50:26
   Duration  27.23s (transform 3.75s, setup 0ms, import 11.48s, tests 120.64s, environment 6ms)


Exit: 0
```

### Final: build

```text
$ npm run build

> orca-conductor@0.9.4 build
> node build.mjs


  dist/orca-conductor.cjs  16.5kb

⚡ Done in 10ms

  dist/agent-team.cjs  13.8kb

⚡ Done in 13ms

  build/frames/run-report.js  360.2kb

⚡ Done in 55ms

  build/frames/team-editor.js  428.5kb

⚡ Done in 65ms

  dist/worker.mjs  1.5mb ⚠️

⚡ Done in 70ms

  build/frames/panel.js  516.7kb

⚡ Done in 71ms

Exit: 0
```

### Final: cycles

```text
Not run: no .codegraph index in this worktree (Gate 3 is conditional).
```

### Final: presets

```text
$ npm test -- tests/engine-support.test.ts tests/engine-development.test.ts tests/engine-events.test.ts tests/archive.test.ts tests/workstreams-api.test.ts tests/run-factory-view.test.ts

> orca-conductor@0.9.4 test
> vitest run tests/engine-support.test.ts tests/engine-development.test.ts tests/engine-events.test.ts tests/archive.test.ts tests/workstreams-api.test.ts tests/run-factory-view.test.ts


 RUN  v4.1.12 /Users/rohits/orca/workspaces/orca-conductor/m2-f8-part2


 Test Files  6 passed (6)
      Tests  52 passed (52)
   Start at  03:50:54
   Duration  2.70s (transform 1.30s, setup 0ms, import 2.27s, tests 6.39s, environment 0ms)


Exit: 0
```
