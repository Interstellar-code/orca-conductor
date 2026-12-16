# Board: small fixes, batch 1

Four small fixes on the Factory Board, built in this order. Decisions by Rohit, 2026-12-16, unless marked as a proposal. (Fit, the block palette and the old approval message are built separately on `board/ui-fixes`.)

## 1. Project switch on the right

"This project / All projects" moves from beside the badges to the right end of the same header row, under "Waiting on you" and "Refresh". Same control, same behaviour. At narrow widths it wraps without sideways scrolling and stays right-aligned where there is room.

## 2. Flow badges filter the diagram

1. In "Factory flow", each group badge (the workstreams, Shared, and Direct runs while it shows) becomes a toggle button. Gate stays a plain label and looks different enough not to seem clickable.
2. One group at a time. Clicking a badge shows only that group's heading and cards on the right, and only its arrows. Clicking it again shows all. Clicking another badge switches to it.
3. Intake, Conductor, You, the automation and their arrows always stay. For Direct runs, no team arrows show.
4. The selected badge is highlighted and the others are dimmed; buttons use `aria-pressed`. The screen-reader list follows the filter.
5. The filtered group moves up to the top of the right side; the diagram does not keep empty gaps. Unfiltered, the diagram looks exactly as it does today.
6. The choice stays while the user visits another tab and comes back. It resets when the project changes or the chosen group no longer exists.
7. Key groups as `groupKey` does: a shared group and a workstream can have the same id.

## 3. Automations count (proposal, shown to Rohit)

The Overview strip counts every automation, also those switched off. Count only enabled ones: "2 automations" when all are on, "1 of 2 automations on" when some are off, "Automations off" when none are. "Last check" uses enabled ones only. When Settings is available, the value is a button to Settings > Automations. Do not probe Orca for the install status, and do not change the shape of the summary (the CLI uses it).

## 4. All projects keeps your project (proposal, shown to Rohit)

With "All projects", Overview and Teams fall back to the first project in Orca's list. Fall back to the project the user was viewing (`defaultProjectId`, as `src/ui/board/workstreams/index.tsx` does), then to the first. A project the user picked still wins.

## Buttons and what the user sees

| Button | Result |
| --- | --- |
| This project / All projects | Same as today, new place |
| Group badge | Only that group on the right |
| Selected badge again | All groups |
| Another badge | That group instead |
| Automations value | Settings, Automations section, with Back to Overview |

## Checks

1. Unit tests: layout with a filter (one workstream, Shared, Direct runs, a missing group); strip text for all, some and no automations on; the project fallback.
2. Playwright: each button above, the filter kept across tabs and reset on project change, keyboard use, header at 1400, 800 and narrow, look tests dark and light for a filtered diagram.
3. Existing screenshots may change only where the header, badges or strip changed. Look at every changed PNG.
4. `npm run typecheck`, `VITEST_MAX_WORKERS=4 npm test`, `npm run build`, `npm run test:ui`.

## Not touched

`src/ui/board/workstreams/`, `src/ui/board/approvals/`, `src/ui/panel/approvals*` (being changed on `board/ui-fixes`), `docs/designs/`, and any M5 work.
