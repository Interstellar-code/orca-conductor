# Board Settings polish (PR 1 of 2)

Goal: bring the Factory Board Settings tab in line with `docs/designs/project/Factory.dc.html` and split it into one file per section, so M5 can add its sections. Saving is not part of this PR.

## Decisions (agreed with Rohit, 2026-12-16)

1. The tab stays read-only here. PR 2 adds editing: the board proposes a change and the verified sidebar confirms it. The board never saves directly. The controls get a mockup first.
2. Kept on purpose although the design differs: the "Open factory.json" button, the Stage hand-off row, dashed inactive rules, section icon tiles, uppercase group headings, code chips, the green "Installed" badge.
3. Routing rules stay read-only. M5 sections (Agents, Capacity, Notifications, Skills) are not built or drawn here.

## Task 1: one file per section

1. Create `src/ui/board/settings/sections/` with `automations.tsx`, `intake.tsx`, `archive.tsx`, `gates.tsx`, `decisions.tsx` and `index.ts`. Move the code out of `settings-tab.tsx`, `gates-settings.tsx` and `decisions-settings.tsx`; delete the last two.
2. `index.ts` is the only section list: id, title, group (`factory`, `agents-tools`, `safety`) and component, with one shared props type. The shell names no section, draws groups in that order and skips empty groups. An unknown section id opens the first section.
3. Adding a section must take one new file plus one entry in `index.ts`. Shared pieces (`useSettingsRead`, `ReadError`) go in their own file so sections do not import the shell.
4. Remove `archive`, `gates` and `decisions` from `HIDDEN_SECTIONS` in `src/shared/board-settings.ts` (they are shown). Its test checks that every design section is in exactly one of the registry and `HIDDEN_SECTIONS`.

## Task 2: match the design

1. Intake: workstream name in its colour inside the badge, without the dot (neutral when unknown; readable in light and dark). Full hand-off sentence from the design in muted text, its link at the right.
2. Decisions: one dashed note with the design's "Decisions are off. ..." sentence instead of the titled box; "Asked when" text smaller and muted. Keep the fuller "Asked when" wording.
3. Archive: purple icon tile; secondary lines smaller and muted; the kept-by-minimum warning stays amber.
4. Automations: a successful last run reads "1 min ago" plus its reason or detail when the worker supplies one (for example "1 min ago · 3 routed"), without the word "ran". "skipped" and "error" keep their word. Never invent a count.
5. All: the section card fills the available height at 1400 and 1100 px without clipping long content; Automations and Decisions rows have the design's 10 px spacing.

## Buttons and what the user sees (behaviour unchanged)

| Button | Result |
| --- | --- |
| Section name | That section opens |
| Intake → | Intake section opens |
| Settings › Decisions → | Decisions section opens |
| Open the Workstreams canvas → | Workstreams tab, with Back to Settings |
| Open factory.json | File opens in Orca |
| Retry | The failed read runs again |

## Checks

1. Update `tests/board-settings*.test.ts*`, `tests/ui/board-settings.pw.ts` and the Settings cases in `tests/ui/board-polish.pw.ts`. Add a look test for each of the five sections at 1400 px dark, plus Intake at 1400 px light and 800 px dark. Every button above keeps or gets a click test; Open factory.json is also tested through its real worker handler.
2. `npm run typecheck`, `VITEST_MAX_WORKERS=4 npm test`, `npm run build`, `npm run test:ui`. Known earlier failure: the Inbox screenshot test in `tests/ui/board-polish.pw.ts`.
3. Refresh only Settings screenshots. A separate read-only review, then the old/new demo for Rohit, then merge on Rohit's OK.

## Not touched

`docs/designs/project/Factory.dc.html`, `docs/designs/src/wsflow/app.tsx`, `docs/designs/project/canvas.json` (owned by M5's design pass).
