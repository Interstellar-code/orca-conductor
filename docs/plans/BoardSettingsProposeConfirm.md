# Board Settings: propose and confirm (PR 2 of 2)

Goal: edit Intake, Archive, Gates and Decisions on the Factory Board. The board only proposes; the verified Conductor sidebar confirms and the worker saves. Rohit approved the mockup on 2026-12-16: `docs/designs/mockups/settings-propose-confirm.html`. Look and tokens stay those of the current Settings tab; the mockup fixes the controls, the bottom bar, the states and the sidebar card.

## Decisions

1. No direct save from the board, socket or CLI. Follow `src/worker/workstream-review.ts` and its wiring in `src/worker/main.ts`.
2. One proposal carries all unsaved changes of one project, across sections. It is confirmed or declined as a whole and lasts 60 seconds.
3. Editable paths: `intake.github.enabled`, `.repository`, `.label`, `intake.manual.enabled`; `archive.keepDays`, `archive.keepAtLeast`; `gates.planApproval`, `.reworkLimit`, `.escalateAfterHours`; `decisions.<point>.fallback` for the seven points shown.
4. Read-only: Automations, routing rules, `intake.sweepMinutes`, `gates.runReleaseStage`, "Always on" rows.
5. Choices: those in the mockup and Requirements 6, 7, 10 and 11 of `M4F15.2-SettingsGatesDecisionsArchive.md`. A saved value outside a list appears as an extra choice. Picking a decision's default removes its override. Forever stores `keepDays: null`.

## Extension contract (for later sections)

Rohit asked on 2026-12-16 that later milestones can add Settings sections without changing this save flow. PR 2 builds only the contract below, and no M5 setting or screen.

1. Adding a section means: its schema keys, one entry per editable path in the path registry in `src/shared/board-settings.ts`, one file in `sections/`, and one line in `sections/index.ts`. The review, token, card, save and leave guard need no change.
2. A path is a list of segments, not a dotted string, in the registry, the proposal and the worker. A registry entry may hold a variable segment, for example `["agents", <agent>, "models"]`, `["capacity", "perWorkstream", <workstream id>]` or `["fallbacks", <model>]`. Model names can contain dots and slashes, so nothing splits or joins a path to find a key. `__proto__`, `constructor` and `prototype` are refused as segments.
3. Each entry gives its section, the label and the value text for the sidebar card. The worker builds both from the registry, also for a variable segment. Values may be a switch, number, text, choice, null, or a list of texts; the card shows a list in order, and an empty list as "None".
4. Removing a saved key has its own JSON form in the proposal (`{ path, remove: true }`). The `REMOVE` symbol stays inside the worker, because frames drop values that are not JSON.
5. The whole result is validated by `FactorySettingsSchema`, so rules across keys live in the schema. Issues carry the same segment paths and return to the matching field.
6. Every section, Automations included, receives the same props for drafts: read a value, change it, remove it, and read its error. Automations stays read-only in PR 2.
7. Shared controls live in `src/ui/board/settings/controls.tsx`: `Switch`, `Stepper`, `SelectField`, `TextField` and `FieldError`.
8. Tests: with a test-only registry and schema, a variable segment holding a dot and a slash, a list value and a removal each go through propose, card text, confirm and save.

## Task 1: contract and worker

1. Extend `PATCHABLE_PATHS` and `validateSettingsPatch` in `src/shared/board-settings.ts` to the paths above, with fixed messages. Add a batch form that applies several patches and validates the whole result.
2. Add a settings review beside the workstream review: the board sends project id, the settings revision it read and the patches; the worker validates, reads the file and builds old and new values itself. The card shows the worker's values, never text from the board.
3. Only the sidebar of the same focused project, with This project selected, gets the token and can answer. Recheck scope, expiry and file revision at confirm, inside the existing per-root settings transaction (`updateFactorySettings`). If the file changed since the board read it, refuse and save nothing.
4. Save once, with one `settings-changed` event, then refresh the views. A missing `factory.json` is created only by a confirmed save. A damaged or unreadable file cannot be edited.

## Task 2: board

1. Controls as in the mockup, with labels, keyboard use and focus rings. Unsaved rows say "Not saved. Now: <old value>"; their section gets a dot in the nav. Invalid text shows its message under the field and blocks Review changes.
2. Drafts survive section switches and refreshes. Leaving the tab or project with unsaved changes uses the board's existing leave guard.
3. Replace the "Read-only" badge with "You confirm every change in the Conductor sidebar." Automations says it is read-only, and so do the routing rules.

## Buttons and what the user sees

| Button | Result |
| --- | --- |
| Discard | Drafts return to the saved values |
| Review changes | Controls lock; board says it waits for the sidebar; the card appears there |
| Open Conductor sidebar (while waiting) | The sidebar opens, as in the workstream dialog |
| Cancel (while waiting) | Card disappears; drafts stay; nothing saved |
| Confirm save (sidebar) | File saved; board shows "Saved." and the new values |
| Decline (sidebar) | Board says it was declined; drafts stay; nothing saved |
| No answer for 60 s | Board says the review expired; drafts stay; nothing saved |
| File changed meanwhile | Board says so and shows the new saved values; drafts stay; nothing saved |

The user stays in the same workspace for every button.

## Checks

1. Vitest: every path with good and bad values; batch validation; stale revision; expired, declined, cancelled and reused token; wrong project; All projects; a board, socket or CLI caller trying to answer; a routing edit at the same time; defaults and damaged file.
2. Playwright: each button above through the real worker handler against a fake host that records the result (pattern: `tests/ui/open-factory.pw.ts` and the workstream review tests), each control, invalid input, drafts across sections, an unknown section id opening the first section, look tests for editing, waiting and the sidebar card, no side scroll at 1400, 1100 and 800 px.
3. Connect the new handlers in `dev/demo.mjs` so the whole flow works in the demo.
4. Gates: `npm run typecheck`, `VITEST_MAX_WORKERS=4 npm test`, `npm run build`, `npm run test:ui`. Known earlier failure: the Inbox screenshot test in `tests/ui/board-polish.pw.ts`.
5. Rohit reviews the demo, then merge on Rohit's OK. Live check after the plugin updates: change one setting, confirm it in the sidebar, and look at `factory.json`.

## Not touched

`docs/designs/project/Factory.dc.html`, `docs/designs/src/wsflow/app.tsx`, `docs/designs/project/canvas.json`.
