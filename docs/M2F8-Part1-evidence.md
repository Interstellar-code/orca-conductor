# M2 F8 Part 1 acceptance evidence

Conductor run `RE45BF99B`; implementation and final review through `18368a3845`. Scope: [plan](plans/M2F8-WorkstreamEngine.md) Tasks 1–8 and 23 only. Tasks 9–22 and 24–26 were not run.

## Task results

Each implementation task below reported `npm run typecheck` → `tsc --noEmit`, exit 0. Test counts are the output of the task-specific commands on the commits shown, not additive.

| Task | Commit | Result | Focused command and output |
| --- | --- | --- | --- |
| 1 | `df4f3d9910`, `18368a3845` | Published factory run/view contracts and fixed-clock M3 fixtures, including a closed stage awaiting checks. Kickoff passes through the worker-held link. Linked runs survive reload; one-offs expose null in memory/API and omit the key on disk; legacy optional metadata stays absent. | `npm test -- tests/factory-run.test.ts tests/archive.test.ts`: 2 files, 20 passed initially. `npm test -- tests/worker.test.ts tests/factory-run.test.ts tests/archive.test.ts`: 3 files, 93 passed after the compatibility fix. |
| 2 | `f642257a73` | Locked run attachment and Inbox return preserve visit history and the item worktree. Damaged records refuse writes; legacy records load. Revision-fenced state/visit/outbox commit and stable-ID replay handle both crash windows. | `npm test -- tests/work-items-engine.test.ts tests/work-items.test.ts`: 2 files, 34 passed. |
| 3 | `33601cb351` | Pure engine walks all block kinds; exact effect/visit fencing rejects stale results. Worker gate approved, changes and skipped survive pause/reload. Both Release settings covered. | `npm test -- tests/engine-walk.test.ts`: 1 file, 6 passed. |
| 4 | `51d2f3b31b` | Checks, lead outcome and replacement-chain evaluators; fallback only on unclear. An unfinished imported Build task fails checks despite a lead `done` and reworks without starting unit. | `npm test -- tests/exit-checks.test.ts`: 1 file, 8 passed. |
| 5 | `dcde2141ee` | Reused F5.6 defaults and F7 Support routing. Owner answers apply; unsupported lead-driven decision blocks park for the owner. | `npm test -- tests/decision-fallbacks.test.ts`: 1 file, 6 passed. |
| 6 | `acf8ee1b48` | Qualified limits, one-start Retry across pause/reload, replay fencing and owner send-back counting. Capacity cycles escalate deterministically; Take over releases capacity and destination visit/event wait for admission. Command retry preserves team counters. | `npm test -- tests/engine-rework.test.ts tests/engine-walk.test.ts tests/exit-checks.test.ts`: 3 files, 23 passed. |
| 7 | `db2b1cb35b` | Both command modes and failure policies, inclusive timeout, verbatim isolated shell, separate token-scoped marker. Tests execute inline comments, compound commands and nonzero exits, and cover split marker output. | `npm test -- tests/command-block.test.ts`: 1 file, 13 passed. |
| 8 | `14a6d1e803` | Deterministic brief and digest with first-stage, Build, no-skills and rework cases. Real importer rejection supplies Planning diagnostics; resolved Build team identity and role/time context survive. Worker issuance and importer integration remain in Tasks 11 and 14. | `npm test -- tests/stage-brief.test.ts`: 1 file, 5 passed. |
| 23 | Review only, through `18368a3845` | Independent final review: 0 blockers, 0 majors, 1 non-blocking minor note about the common `flow-problems` code. | `rg -n "(from\|import\|require)\s*\(?['\"][^'\"]*worker" src/shared/`: no matches. Broader `rg -n "worker/" src/shared/`: 3 non-import references (prompt, comment, path literal). `git diff main...HEAD -- tests/worker.test.ts`: empty. |

## Lead gates

Before kickoff work: `npm ci` → exit 0, 60 packages installed, 0 vulnerabilities. The first full run failed `tests/worker.test.ts:415`: the new constructor wrote an explicit null link where the existing on-disk contract omits the key. Test-only attempt `e310ecfc1c` was rejected as outside the allowlist. `18368a3845` restores that test and fixes serialization in scope; the reviewer confirmed the net test diff is empty. All gates below were rerun after that correction.

| Command | Output |
| --- | --- |
| `npm test -- tests/engine-walk.test.ts tests/engine-rework.test.ts tests/exit-checks.test.ts tests/decision-fallbacks.test.ts tests/command-block.test.ts tests/stage-brief.test.ts` | Exit 0; 6 files, 47 passed. |
| `npm run typecheck` | Exit 0; `tsc --noEmit`. |
| `npm test` | Exit 0; 77 files, 1,228 passed, 3 skipped. |
| `npm run build` | Exit 0; worker and all three frame bundles built. esbuild reported its size warning for `dist/worker.mjs` (1.4 MB). Generated worker bundle left as a local build output, not included in the branch commits. |

## Tabs

| Tab | Model | Work | Usage |
| --- | --- | --- | --- |
| Lead | `openai-codex/gpt-6.2-sol` | Coordination, acceptance gates, and branch evidence. | Token/cost totals not exposed. |
| `builder-core` | omp / `openai-codex/gpt-6.2-sol`, high | Tasks 1–8 and Task 1 compatibility repair. | Token/cost totals not exposed. |
| `reviewer` | Antigravity / Gemini 4 Neon, medium | Task 23 and compatibility rechecks. | Token/cost totals not exposed. |

No push, PR, GitHub write, plugin load, or other live action was performed.
