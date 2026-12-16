# Board Archive polish

Goal: bring the Factory Board Archive tab in line with its design and show run notes as readable text. UI only: no worker, API or stored-data change.

Design: `ArchiveApp` in `docs/designs/src/wsflow/app.tsx` (from line 1102) with the `.ar-*` rules in `app.css`, and `docs/designs/project/FactoryArchiveStates.dc.html` for the states. Where the two differ, `ArchiveApp` wins, except the filter row, which follows the states sheet. Code: `src/ui/board/archive/`.

## Task 1: match the design

1. Header: "Retention →" sits inside the sentence "Ended runs. The newest also show in Runs for a day. Retention →"; the search box is at the right.
2. Filters on one line at 1400 px, with the label inside each control ("Workstream: All", "Team: All", "Ended: Last 30 days", "Sort: Newest first"), then the outcome chips, each lit in its own outcome colour when on. "Group by work item" is a switch at the right. Every control keeps its accessible name. Below the filters, one muted line: "Partly done: a task did not finish."
3. The list and the detail start at the same height and fill the space left below the filters at 1400 and 1100 px; each scrolls on its own. Below 960 px the list and detail take turns, as now.
4. Detail header: outcome, item, stage link, and the run id in monospace at the far right; the title; a line "team X · team lead Y · Team mode"; a line with dates, duration and review rounds.
5. Actions in this order: Open full report, Follow-up run, Reopen item, Export, Draft follow-up. Follow-up run is a normal button, not the bright primary one. One muted line below explains what is off and why, with "Open its live run →" at its end. Do not repeat the same reason twice.
6. "What happened" is a quote block with its source line.
7. The journey is one row of small steps joined by arrows, wrapping when needed, ending in the dashed "Now: …" step. "Activity for this item →" sits at the right of the section heading.
8. "Brief against result": the verdict text ("lead verified" evidence or "No verdict recorded") is on the same line at the right and moves below the text when there is no room.
9. Tab rows as in the design: Members with the agent mark, role, agent and model in monospace, a state chip and the result below; Tasks with the id, title, state chip, then owner, result and "sent back"; Decisions with an icon, text, a coloured result chip and who decided; Changes as a monospace path list; Timeline as time and text in two columns. Show the date in the timeline when a run spans more than one day.
10. Empty list and empty tabs use the dashed box of the Activity tab: a short bold line and one muted line. "No ended runs yet" / "A run moves here when it ends." and "No run matches" with a "Clear filters" button.
11. Reuse existing tokens and components (agent marks, `kit.tsx`). No new colours.
12. Keep, although the design lacks it: Draft follow-up, "Original run", the "Opened run" row, "Load more runs", the Unknown outcome, error and Retry rows, the export and draft text boxes.
13. Leave out, because the worker does not supply it: the second summary paragraph, PR chips, lines added and removed.

## Task 2: notes as readable text

Notes written by agents hold Markdown, and the tab shows it raw (`**bold**`, `# heading`, backticks).

1. A small renderer, used for the closing note, the reopen quote, criteria text and evidence, member and task results: bold, italic, inline code, headings (as bold lines), bullet and numbered lists, paragraphs and line breaks. In one-line places (criteria, results, titles) only the inline marks apply.
2. It builds React elements. No HTML from the note is ever used, links show as plain text, and unmatched marks (`2 ** 3`, `a_b_c`) stay as written.
3. When the closing note starts with a line that only repeats the run's or item's title, with or without `#`, do not show that line again. (This is how we read the stray "Batch D" line: "Batch D — preset store fixes" is the title of a real archived run, not text in the code.)
4. A long note shows about 12 lines, then "Show all" / "Show less".
5. Exports, the follow-up draft and stored runs keep the original text.

## Task 3: the Inbox screenshot test

"Board Inbox waits for the dashboard across remount…" in `tests/ui/board-polish.pw.ts` fails in every full run. The picture is right but sits one pixel lower than `inbox-dashboard-review-darwin.png`. Find out whether the position is stable: run the test alone 5 times and once in the full run. Stable: refresh that one reference. Not stable: fix the cause in the test. Do not raise the tolerance.

Also find why "unanswered review expires without saving" in `tests/ui/board-settings-review.pw.ts` sometimes times out in a full run. Fix it if the cause is in the test; if it is in the product, report it and leave it.

## Task 4: demo data

The demo's Archive must show, however the tab is reached: a note with bold text, a list and a repeated title, a journey with two runs, all four outcomes, and a run whose item is live again.

## Buttons and what the user sees

| Button | Result |
| --- | --- |
| Run row | Its detail at the right |
| Outcome chip, filters, search | The list narrows; the count follows |
| Clear filters | All filters and the search reset |
| Group by work item | Runs grouped under their item |
| Retention → | Settings, Archive section, with Back to Archive |
| Stage link / team link | Workstreams with that block / Teams with that team, with Back to Archive |
| Open full report | The run report |
| Follow-up run, Reopen item | Their confirmation, as now |
| Export, then a format | The export box, as now |
| Draft follow-up | The draft box, as now |
| Journey step | That run's detail |
| Activity for this item → | Activity for the item, with Back to Archive |
| Open its live run → | Runs with that run, with Back to Archive |
| Show all / Show less | The whole note / the short one |

## Checks

1. Unit tests for the renderer, including HTML in a note, unmatched marks, nested lists, an empty note and the repeated title.
2. Playwright: every button above keeps or gets a click test; each empty and error state; look tests at 1400 dark and light, 1100 and 800.
3. `npm run typecheck`, `VITEST_MAX_WORKERS=4 npm test`, `npm run build`, `npm run test:ui`. After task 3 the browser run should have no known failures. `tests/approval-start.test.ts` (#122) sometimes fails removing its temporary folder and passes alone; report it, do not change it.
4. Refresh only Archive screenshots and the one Inbox reference, with `--update-snapshots=all` for those tests, and look at each changed PNG.

## Not touched

`docs/designs/project/Factory.dc.html`, `docs/designs/src/wsflow/app.tsx`, `docs/designs/project/canvas.json`, `src/worker/`, the sidebar's History tab, and any M5 work.
