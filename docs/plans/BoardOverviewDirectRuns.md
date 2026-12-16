# Board Overview: direct runs

Problem: the Overview diagram draws only teams used by a workstream and takes their state only from factory items (`groupsOf` in `src/worker/board-overview.ts`). A team started directly has no factory item, so a team outside every workstream never appears, and a team that is in a workstream shows "idle" while its direct run is live.

Decision (Rohit, 2026-12-16): add a "Direct runs" group on the right, under Shared, with one card per live direct run. It is hidden when there are none.

## Behaviour

1. A direct run is a live run in the shown project without a factory item, including a team that is still starting. Use the same source and status rules as the Runs tab (`boardRuns` in `src/worker/board-runs-api.ts`). Among live rows, exclude those with a factory item and those the factory started before a run record exists. Do not copy the Runs status rules.
2. Return them in their own field of `BoardOverviewView` (for example `directRuns`), not as another entry in `groups`: two direct runs can use the same team, and a direct run can use a team that also has a workstream card. Key cards by run id. The workstream card, its state and its arrows do not change.
3. Group heading: "Direct runs" with "2 running" or "1 running" in the count pill, in the neutral Shared colour. Add "Direct runs" to the legend only while the group shows.
4. Card: same size and style as a team card. Team name and state chip on the first line (working, waiting, needs you); run title and task progress ("3 of 8 tasks", when there are tasks) on the second. Long text shortens with an ellipsis and a tooltip.
5. An arrow from Conductor to each card, like a team card's (changed by Rohit on 2026-12-16; first built without). A moving dot shows for 30 seconds after the run started. Idle Shared teams also get their arrow.
6. Order: needs you first, then newest first. Show at most 4 cards, then one line "3 more in Runs →".
7. The diagram grows in height to fit. With no direct runs it must look exactly as it does today.
8. With no workstream teams, the "no teams" message stays and the direct runs show below it.
9. If reading the direct runs fails, the rest of Overview still shows and the group says "Could not load direct runs" with the reason.
10. Refresh follows the existing rule: on changes and every 15 s. The "In flight" number keeps counting factory items only.
11. The screen-reader list gets one line per direct run.

## Buttons and what the user sees

| Button | Result |
| --- | --- |
| Direct run card | Runs tab with that run selected, with Back to Overview |
| Card of a run that is still starting | Runs tab with that starting row selected |
| 3 more in Runs → | Runs tab, all runs, with Back to Overview |

## Checks

1. Worker tests with fake dependencies: a team outside every workstream; a workstream team run directly (its own card stays idle); two runs of one team; a starting team; a factory run is never listed; ended runs and other projects are left out; a failed read.
2. Layout tests: height and positions with 0, 1, 4 and 7 runs; no change with 0.
3. Playwright in `tests/ui/board-overview.pw.ts`: each button above, the failed read, no workstream teams, and look tests at 1400 dark and light and at 800. The existing Overview screenshots must not change.
4. Add two direct runs to the demo's sample data: one team outside the workstreams, and one that also has a workstream card. Keep them in a scenario of their own if the default one would change existing screenshots, but the demo must show them without a special link.
5. `npm run typecheck`, `VITEST_MAX_WORKERS=4 npm test`, `npm run build`, `npm run test:ui`. Known earlier failure: the Inbox screenshot test in `tests/ui/board-polish.pw.ts`.

## Not touched

The workstream groups, the sidebar, `docs/designs/project/Factory.dc.html`, `docs/designs/src/wsflow/app.tsx`, `docs/designs/project/canvas.json`, and any M5 work.
