# M2 F9 acceptance evidence

Conductor run `RD7247713`: Tasks 1–10 complete, Task 11 re-review passed, and lead Gates 1–7 passed on `63645dda33d8c5e1c4949eca0f5e911bfc848dc7`. Gate 8 remains owner-only. Task results below are member-reported; gate results are from the lead's own runs.

| Task | Result | Session-branch commits | Done-when evidence |
| --- | --- | --- | --- |
| 1. Pure rules | Done | `9ee659d2f4` | `npm test -- tests/gates.test.ts`: 11 passed. Covers limit precedence, qualified counts, one-start Retry, missing flow, settings and purposes, timer boundaries and labels. `npm run typecheck`: exit 0. |
| 2. Item flow and event scope | Done | `6ab8509953` | `npm test -- tests/work-items.test.ts`: 30 passed. Covers legacy null-flow round trip, concurrent same-revision transitions and durable project/item audit scope. Typecheck: exit 0. `codegraph impact WorkItem`: exit 1, no index in this worktree. Textual callers recorded below. |
| 3. Settings and pause access | Done | `a028ab1060` | `npm test -- tests/gates-settings.test.ts`: 6 passed. Covers defaults, invalid ranges, corrupt versus paused state, the Resume fence and root-checkout settings. `npm run typecheck`: exit 0. |
| 4. Gate service | Done | `a0b43766fb`, `43d24f31a6`, `8306b308e6`, `d78412ae02` | Initial `npm test -- tests/gates-service.test.ts`: 15 passed. Final `npm test -- tests/gates-service.test.ts tests/approval-stage.test.ts tests/approvals.test.ts tests/factory-gates.test.ts tests/approval-boundary.test.ts`: 56 passed. `npm run typecheck`: exit 0. Covers exact grants and visits, grantless timed-out Send back, partial audit replay, rejected Build recovery, skipped/approved outcomes, Undo/reopen crash and start races, exact capacity cancellation, unused-only revocation, and terminal/consumed-grant refusal. |
| 5. Engine guards | Done | `d0ee74afac`, `b5ffac4237`, `8d5b54d95f` | Original guard/driver/Development run: 29 passed. Final `npm test -- tests/engine-rework.test.ts tests/engine-guards.test.ts tests/engine-driver.test.ts tests/engine-development.test.ts tests/factory-gates.test.ts`: 47 passed. `npm run typecheck`: exit 0. Covers Pause on both sides of admission, held gate decisions and Retry, Resume races and capacity, stale/direct stage-time Retry refusal, and recovery fencing. Retains the causal Retry detail separately from the owner-facing reason. |
| 6. Engine tick | Done | `639e609d40`, `5810c75dd9` | `npm test -- tests/liveness-gates.test.ts`: 8 passed; `npm run typecheck`: exit 0. Covers one production registration, startup and post-Resume, idempotent timeouts, concurrent decisions, held approvals, interrupted Resume, Pause ordering around timeout admission, and continuing after one item's error. |
| 7. Intake pause | Done | `91b77a2d1c`, `071bd46f1e` | On `43d24f31a6`, `npm test -- tests/intake-pause.test.ts`: 1 file, 1 test, exit 0. Final test edit typecheck: exit 0. The real worker/CLI path leaves both sources unclaimed, returns exit 4 during Pause, and claims both in the first sweep after Resume. |
| 8. API, CLI and views | Done | `1d7cfa2116`, `2a4fc0357c`, `63c526f5ae` | Views-only first commit typechecked. `npm test -- tests/factory-api.test.ts tests/factory-state.test.ts tests/client.test.ts tests/approval-boundary.test.ts tests/liveness-gates.test.ts tests/engine-guards.test.ts`: 99 passed. Final race supplement `npm test -- tests/factory-api.test.ts`: 7 passed; `npm run typecheck`: exit 0. Covers owner boundary, corruption, occupied capacity, interrupted stamping, concurrent tick/start, ordered held reconciliation, stable audit replay after Pause/Resume commit, and exactly one project-only event per transition. |
| 9. Preset integration tests | Done | `61006920c1`, `63645dda33` | `npm test -- tests/factory-gates.test.ts`: 9 passed. Final `npm test -- tests/factory-gates.test.ts tests/engine-events.test.ts tests/engine-support.test.ts`: 30 passed; `npm run typecheck`: exit 0. Tests both presets, both Release switch values, a custom command target, ten-day timeout, stopped-command Retry through restart, and event scope. Lead `npm test`: 1,408 passed, 3 skipped, no failures. |
| 10. README | Done | `7b712f0e5c` | `rg -n "factory pause" README.md`: lines 124, 164, 382; `rg -n "never approves" README.md`: line 156. Documents gate, Retry, timer and Pause/Resume behavior. |
| 11. Independent review | Pass | Reviewed `63645dda33` | `antigravity` (model not reported by Conductor), board post #78. G1–G6 met; no open blocker or major finding. Reviewer reported 7 focused files, 60 tests passed; read-only, no review commit. |

Task 2 textual caller evidence: shared engine and views; worker API, engine, factory writer, flow sync, intake, intake sweep and routing. No `WorkItem` schema change was made.

## Independent verdict

The initial review blocked G1–G3. Re-review verified the repairs: G1 preserves consumed-grant refusal and exact active-grant binding; G2 preserves causal Retry detail and separately displays the limit reason; G3 isolates and logs a failing item while checking later items. G4 passes held-work fencing, ordered Resume, and its concurrent tick/start test; G5 passes exact event scope and durable audit replay; G6 passes Release approved-target routing with no premature shipping.

The reviewer found no time-based approval, unguarded start, direct socket grant or Resume, or out-of-scope builder change. Board-approved exceptions covered the held approval and item transaction hooks (Task 4), the shared engine, held-lock Resume prerequisite and affected fixtures (Task 5), factory state/wiring, the read-only intake accessor, CLI and boundary fixtures (Task 8), and the gate-wait assertions in `tests/engine-events.test.ts` and `tests/engine-support.test.ts` (Task 9). `tests/intake-api.test.ts` was not edited; the reported transient lock snapshot failure did not recur in the final suite.

## Lead gates and baseline

| Gate | Command | Final output |
| --- | --- | --- |
| 1. Gate rules and authority | `npm test -- tests/gates.test.ts tests/gates-service.test.ts tests/factory-gates.test.ts` | Exit 0; 3 files, 35 tests passed. |
| 2. Rework and Retry | `npm test -- tests/gates.test.ts tests/engine-guards.test.ts tests/factory-gates.test.ts` | Exit 0; 3 files, 29 tests passed. |
| 3. Tick and liveness | `npm test -- tests/liveness-gates.test.ts` | Exit 0; 1 file, 8 tests passed. |
| 4. Pause, Resume, intake and CLI | `npm test -- tests/engine-guards.test.ts tests/intake-pause.test.ts tests/gates-settings.test.ts tests/client.test.ts tests/approval-boundary.test.ts` | Exit 0; 5 files, 87 tests passed. |
| 5. Event scope and API recovery | `npm test -- tests/event-log.test.ts tests/work-items.test.ts tests/gates-service.test.ts tests/factory-api.test.ts` | Exit 0; 4 files, 62 tests passed. |
| 6. Release, audit replay, exact grants and Retry | `npm test -- tests/gates-service.test.ts tests/factory-gates.test.ts tests/engine-guards.test.ts` | Exit 0; 3 files, 33 tests passed. |
| 7. Repository checks | `npm run typecheck`; `npm test`; `npm run build` | All exit 0; 98 test files, 1,408 passed, 3 skipped. Build completed; esbuild reported the worker bundle at 1.6 MB. |
| 8. Live Orca | Owner-only | Not run by the team. |

Pre-F9 baseline `e15d34e2dcc98d8c8ed063c3c237394432a67fff` was run in an isolated source snapshot using the same installed dependencies. F9-specific suites in Gates 1–6 do not exist on that baseline. Full terminal output for both revisions is in the session artifact `M2F9-gates.log`.

| Repository command | Pre-F9 baseline | Final |
| --- | --- | --- |
| `npm run typecheck` | Exit 0 (`tsc --noEmit`) | Exit 0 (`tsc --noEmit`) |
| `npm test` | Exit 0; 90 files, 1,339 passed, 3 skipped | Exit 0; 98 files, 1,408 passed, 3 skipped |
| `npm run build` | Exit 0; worker 1.5 MB | Exit 0; worker 1.6 MB |

No push, PR, GitHub write, plugin load or live check was performed.
