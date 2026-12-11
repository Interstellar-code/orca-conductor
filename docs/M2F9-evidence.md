# M2 F9 acceptance evidence — partial

Run `RD7247713` exhausted both rounds with 4 completed tasks and 7 open. This record is not acceptance. Source: Conductor board, task results and member reports. Focused command results below were reported by the members; the lead did not rerun them as acceptance gates.

| Task | Result | Session-branch commits | Done-when evidence |
| --- | --- | --- | --- |
| 1. Pure rules | Done | `9ee659d2f4` | `npm test -- tests/gates.test.ts`: 11 passed. Covers limit precedence, qualified counts, one-start Retry, missing flow, settings and purposes, timer boundaries and labels. `npm run typecheck`: exit 0. |
| 2. Item flow and event scope | Done | `6ab8509953` | `npm test -- tests/work-items.test.ts`: 30 passed. Covers legacy null-flow round trip, concurrent same-revision transitions and durable project/item audit scope. Typecheck: exit 0. `codegraph impact WorkItem`: exit 1, no index in this worktree. Textual callers recorded below. |
| 3. Settings and pause access | Done | `a028ab1060` | `npm test -- tests/gates-settings.test.ts`: 6 passed. Covers defaults, invalid ranges, corrupt versus paused state, the Resume fence and root-checkout settings. `npm run typecheck`: exit 0. |
| 4. Gate service | Partial | `a0b43766fb`, `43d24f31a6` | `npm test -- tests/gates-service.test.ts`: 6 passed. Covers exact timed-out Send back, project/visit/required-edge guards, rejection of Approve at the grantless boundary, held decisions, partial audit replay and F8 Retry handoff. `npm run typecheck`: exit 0. Exact grant/revocation, durable Undo receipt and rejected-Build recovery remain open. |
| 5. Engine guards | Open | — | Not run. Waits for Task 4; paused Release shipping needs a scope decision. |
| 6. Engine tick | Open | — | Not run. Waits for Task 4. |
| 7. Intake pause | Done | `91b77a2d1c`, `071bd46f1e` | On `43d24f31a6`, `npm test -- tests/intake-pause.test.ts`: 1 file, 1 test, exit 0. Final test edit typecheck: exit 0. The real worker/CLI path leaves both sources unclaimed, returns exit 4 during Pause, and claims both in the first sweep after Resume. |
| 8. API, CLI and views | Open | — | Not run. Waits for Tasks 4–6; atomic state/audit outbox support needs a scope decision. |
| 9. Preset integration tests | Open | — | Not run. Waits for Tasks 5, 6 and 8. |
| 10. README | Open | — | Not run. Waits for Task 8. |
| 11. Independent review | Open | — | No verdict. Configured reviewer: `antigravity` (model unspecified), not started. G1–G6 were not reviewed. |

Task 2 textual caller evidence: shared engine and views; worker API, engine, factory writer, flow sync, intake, intake sweep and routing. No `WorkItem` schema change was made.

## Lead gates and baseline

| Gate | Final output | Baseline comparison |
| --- | --- | --- |
| 1. Gate rules, service and both presets | Not run | Not measured |
| 2. Rework rules, engine guards and both presets | Not run | Not measured |
| 3. Tick and liveness | Not run | Not measured |
| 4. Pause, Resume, intake and CLI | Not run | Not measured |
| 5. Event scope and API recovery | Not run | Not measured |
| 6. Release, audit replay, exact grants and Retry | Not run | Not measured |
| 7. `npm run typecheck`, `npm test`, `npm run build` | Not run as a lead gate; awaits Task 11 | No baseline output captured |
| 8. Owner-only live Orca check | Not run; outside team scope | Not applicable |

## Decisions needed to resume

- Task 4: permit the minimum same-lock approval and durable receipt changes in `src/worker/approvals.ts`, `src/worker/approval-store.ts` and `src/worker/work-items.ts`, or supply those prerequisites upstream.
- Task 5: permit `src/shared/engine.ts` for holding Release shipping while paused, preserving ship-on-approve while Running.
- Task 8: permit `src/worker/factory-state.ts` for the atomic state/audit outbox and Resume lock boundary, or supply that prerequisite upstream.

No push, PR, GitHub write, plugin load or live check was performed.
