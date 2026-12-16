# Board Activity polish

Goal: bring the Factory Board Activity tab in line with its design, and make every empty state say what is missing and what to do next. UI only: no worker, API or stored-data change.

Design: the Activity block in `docs/designs/project/Factory.dc.html` (the `isActivity` template and the `activity(st)` function) and `docs/designs/project/FactoryActivityStates.dc.html`. Code: `src/ui/board/activity/`, `src/ui/board/run-picker.tsx` (used only by Activity), strings under `board.activity` in `src/ui/strings.ts`.

## Task 1: match the design

1. Hand-offs header on one line: the heading "Hand-offs in a run" at the left; at the right the team name in monospace, "·", the run title as a link with "→", then "Pick a run ▾". Keep the item label (for example #52) in front of the title. Long titles shorten with an ellipsis and keep their full text as a tooltip. When the width is too small the run and the button wrap under the heading.
2. Both columns start at the same height and fill the height left below the tab header, at 1400 and 1100 px; each scrolls on its own. No fixed 340 to 700 px clamp that leaves a large gap below. Below 850 px the columns stack, as now.
3. The hand-offs pane has one border around its scrolling content, as in the design, not a border that scrolls away.
4. Compare the remaining spacing, type sizes, chip and row styles with the design and fix what differs. Use existing tokens, no new colours.
5. Keep, although the design differs: the item link on a row (Show only #52), "Load older events", "Load more" and the "Ended" badge in the run menu, the delegation wording, error and Retry rows.

## Task 2: empty states

Each one is a dashed box with a short bold line and one muted line; in the hand-offs column it fills the pane with the text centred.

| State | Bold line | Muted line or button |
| --- | --- | --- |
| No events at all | No factory activity yet | Events show here when work is routed, an automation runs or you act. |
| Type filter without events | No GitHub events yet (the chosen type; "No events from you yet" for You) | Button: Show all events |
| Item filter without events | No events for #52 | Button: Show every item |
| Type and item filter together | No GitHub events for #52 | Both buttons |
| No match in the loaded page, older events exist | No matches in the newest events | Button: Load older events |
| No runs | No runs yet | Start a run from the Conductor sidebar. Its hand-offs show here. |
| Picked run is gone | This run is no longer stored | Pick another run above. |
| Run without hand-offs | No hand-offs in this run yet | They show here as the team works. For an ended run: This run ended without any. |

In the last state, hide the zero-count chips and the empty table in this tab only. `FlowPage` is shared with the run report: its look and behaviour there must not change.

Delete the unused duplicate strings under `board.activity` after checking that nothing reads them.

## Task 3: demo data

In the demo, opening Activity by clicking its tab shows one event and no runs, because `dev/fake-board-orca.js` serves the Activity sample data only when the page starts on that tab. Serve the same data in the `board` scenario however the tab is reached, so the demo shows all event types, Today and Earlier, and runs with hand-offs. Other tabs' fixtures and screenshots must not change. Also update `FactoryActivityStates.dc.html` to the new empty states.

## Buttons and what the user sees

| Button | Result |
| --- | --- |
| Type chip | Only that type; the chip is lit |
| #52 on a row | Only that item's events; an "Only #52 ✕" chip appears |
| Only #52 ✕ / Show every item | The item filter clears, the type filter stays |
| Show all events | The type filter returns to All, the item filter stays |
| Event row | Opens its target tab, with Back to Activity |
| Load older events | Older events are added below |
| Run title → | Opens Runs for an active run, Archive for an ended one, with Back to Activity |
| Pick a run, then a run | The right column shows that run |
| Retry | The failed read runs again |

## Checks

1. Update `tests/activity-model.test.ts` and `tests/ui/board-activity.pw.ts`. Every button above keeps or gets a click test and every empty state gets a test. Look tests: loaded at 1400 dark, 1400 light, 1100 and 800; no runs at 1400. Test that the demo shows the full data after clicking the Activity tab.
2. `npm run typecheck`, `VITEST_MAX_WORKERS=4 npm test`, `npm run build`, `npm run test:ui`. Known earlier failure: the Inbox screenshot test in `tests/ui/board-polish.pw.ts`.
3. Refresh only Activity screenshots and look at each one. Then the old/new demo for Rohit, then merge on Rohit's OK.

## Not touched

`docs/designs/project/Factory.dc.html`, `docs/designs/src/wsflow/app.tsx`, `docs/designs/project/canvas.json`, and any M5 work.
