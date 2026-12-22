# M7: work the agent team can take
Template: conductor-plan v1
Status: draft
Review: optional
Mode: team
Rounds: 2
Plan approval: no
Team: .conductor/teams/m7-build.team.json

## Goal
G1: `orca-conductor status` and `wait` no longer say that a factory team's brief waits for a person.
G2: Worker failures go through one logger that tests can read.
G3: One command proves `dist/` matches the source, one proves the Markdown links work, and one proves an upgrade kept the saved state.
G4: This repo's own factory setup is complete in `.conductor/`: working commands, the Docs workstream, capacity, quiet hours and the app address for UI testing.
G5: The untested Overview states have browser tests, and README, AGENTS.md and the 1.0.0 release notes describe 0.15.1 as it is.

## Requirements
1. For a session started by the factory, no `orca-conductor` command says that a brief waits for confirmation, and `wait` never ends with the outcome `brief`. Sessions started by a person behave as today. (applies to: 1)
2. No code in `src/worker/` calls `console.log`, `console.warn` or `console.error` directly. A `console.warn` used only as the default value of an injected log parameter may stay. (applies to: 2)
3. The three new scripts use Node built-ins, except that the `dist/` check runs the existing build. None writes to `dist/`, to `~/.orca-conductor` or to GitHub. (applies to: 3, 4, 5)
4. Every command in `.conductor/factory.json` that needs packages works in a new worktree without `node_modules`. (applies to: 6)
5. Documents claim only what the code does. A feature nobody has checked in the installed app is listed as not yet checked live. (applies to: 8)

## Decisions
1. Issue 160 is mostly fixed: PR 161 made factory leads close their runs. Only the misleading `status` and `wait` text is left. The live check stays with the owner. (applies to: 1)
2. No new release or version script: `scripts/publish-install.mjs` already checks that versions agree, that tags are free and that `dist/` is fresh. This plan replaces Tasks 1 to 5 of `docs/plans/M7F23.5-PackagingRelease.md` with the upgrade check in Task 4. (applies to: 4)
3. Capacity is 4 items in flight (Development 2, Support 1, Docs 1) and quiet hours are 22:00 to 07:00, as the owner approved in `docs/plans/M7-V1Release.md`. (applies to: 6)
4. The app for UI testing is the existing clickable demo, `npm run demo` at `http://127.0.0.1:47831/`. The owner picks the testers. (applies to: 6)
5. The upgrade starts from 0.15.1, the version installed today, not from 0.9.1 as the older M7 plans say. (applies to: 4, 8)

## Design
### Small separate changes (applies to: 1, 2, 3, 4, 5, 6, 7, 8)
No new architecture: each task changes existing code or adds one small script. No plugin screen changes.

## Constraints
1. Work on the session branch only. Stop and report before any push, pull request, GitHub write, live plugin load, release or tag.
2. Only the lead commits `dist/`: one rebuild after Tasks 1 to 7, before Task 9. Members may build for their tests but leave `dist/` out of their commits. Never run two builds, UI test runs or demos at the same time: a member asks the lead for a turn first.
3. No new dependency, no version bump, and no edit to `docs/plans/`.
4. Before any build task the lead writes acceptance tests for Tasks 1 to 8 with the `orca-checklist` skill, the reviewer reviews them, and they are locked in Git. For this the lead may add `tests/acceptance/m7/` and `.orca-checklist/`. The builders start only after the lock. No member edits a locked file afterwards.
5. Run `codegraph impact` before changing `src/shared/views.ts` or `initCollaboration`.

## Risks
K1 — The new factory settings (quiet hours, capacity) take effect on this repo's live factory as soon as the branch is merged — level 2 — guard: the lead's report says so before the owner merges — task 6
K2 — Replacing the console calls hides a failure that was visible before — level 3 — guard: keep each message text and assert two of them through a fake logger — task 2

## Open Questions
none

## Tasks
### 1. Correct the brief wording for factory teams
- Role: builder-core
- After: none
- Files: src/shared/views.ts, src/shared/client-help.ts, src/worker/api.ts, src/worker/client.ts, tests/client.test.ts
- Done when: `npm test -- tests/client.test.ts` and `npm run typecheck` exit 0, with one factory session and one ordinary session asserted for both `status` and `wait`
- Detail: Rest of issue 160. Add `factory?: true` to `PendingBriefView` and set it in `pendingView` (`api.ts`) when `lead.factory` is set. In `client.ts`, `sessionLines` prints "a factory brief is recorded; the factory starts the team itself: {title}" for it, `briefLines` prints "(started by the factory)" instead of the confirm hint, and `briefWaits` in `wait` is false for it. Say in the `wait` help that this means a brief waiting for a person. `confirm` and the ordinary wording stay as they are.

### 2. Send worker failures through one logger
- Role: builder-core
- After: none
- Files: src/worker/collab.ts, src/worker/adapter.ts, src/worker/commands.ts, src/worker/command-results.ts, src/worker/main.ts, tests/worker.test.ts, tests/adapter-refusals.test.ts
- Done when: `rg -n "console\.(log|warn|error)\(" src/worker` prints nothing, and `npm test -- tests/worker.test.ts tests/adapter-refusals.test.ts tests/commands.test.ts tests/command-results.test.ts` and `npm run typecheck` exit 0 with at least two failures asserted through a fake logger
- Detail: Issue 81. Type `(message: string) => void`; in `main.ts` pass the existing `log` (`orca.log`). `collab.ts` and `adapter.ts` already reach `orca.log` through the adapter, so use that there. `CommandRunner` and the journal in `command-results.ts` have no such access: give each a last constructor parameter `log = console.warn`, or an option of that name where it takes an options object, and pass `log` in `main.ts`; `tests/command-results.test.ts` then passes unchanged. Move the `console.error` spies in `tests/adapter-refusals.test.ts` and in the superseded-run test of `tests/worker.test.ts` to the fake logger. Keep every message and its `[conductor]` prefix, and append the error's message where the error object was a second argument. Assert the failed staffing message and the failed mail message. Change no behaviour besides where the text goes.

### 3. Add the `dist/` check
- Role: builder-tests-docs
- After: none
- Files: build.mjs, scripts/check-dist.mjs, package.json, tests/check-dist.test.ts
- Done when: `npm test -- tests/check-dist.test.ts` exits 0 with cases for equal, changed, missing and extra files; `npm run check:dist` leaves `git status --short` as it was, and its output is in the report
- Detail: Issue 82. `build.mjs` gets `--out <dir>` (default `dist`); with it, the frame scripts go to `<dir>/.frames` instead of `build/frames`. `check:dist` builds into a temporary folder, compares it with `dist/` byte for byte without `.frames`, prints one line per differing file, exits 1 on any difference and always removes the folder. Export the compare function so that the test uses small folders instead of a full build. The check compares the working tree, so it may report differences until the lead's rebuild; the lead proves exit 0 in Acceptance 1. No CI change.

### 4. Add the upgrade check
- Role: builder-tests-docs
- After: none
- Files: scripts/upgrade-check.mjs, tests/upgrade-check.test.ts
- Done when: `npm test -- tests/upgrade-check.test.ts` exits 0 with cases for unchanged, changed, missing and added files, a lost `index.json` key and an unreadable folder
- Detail: `snapshot <stateDir> <out.json>` records the relative path, size and SHA-256 of every file, skipping `*.tmp`, `*.lock` and `work.lock/`. It only reads `stateDir` and refuses an output path inside it. `compare <before.json> <after.json>` exits 1 when a file is missing or changed and lists added files without failing. For `index.json`, record its top-level keys and fail only when one is gone. It prints paths, never file contents. The owner runs it for the 0.15.1 to 1.0.0 upgrade on a copy of the state.

### 5. Add the link check
- Role: builder-tests-docs
- After: none
- Files: scripts/check-links.mjs, tests/check-links.test.ts
- Done when: `npm test -- tests/check-links.test.ts` exits 0 with cases for a good link, a missing file, a missing heading, an image, a link inside a code block and a web address; `node scripts/check-links.mjs` runs on this repo and its output is in the report
- Detail: Checks relative links, images and `#heading` anchors (GitHub's heading rules, including repeated headings) in `README.md`, `AGENTS.md`, `CHANGELOG.md` and `docs/releases/*.md`. Prints `file:line link` for each broken one and exits 1. Skips web addresses and fenced code, and makes no network call. Task 8 fixes the broken links it finds.

### 6. Finish this repo's factory setup
- Role: builder-tests-docs
- After: 5
- Files: .conductor/factory.json, .conductor/workstreams/docs.flow.json, site/src/data/facts.ts, site/src/content/docs/commands.md, tests/factory-config.test.ts
- Done when: `npm test -- tests/factory-config.test.ts tests/flow-presets.test.ts` and `node --test site/tests/facts.check.mjs` exit 0; the new test parses both files with the real schemas, finds every command a workstream names, and finds every routing target
- Detail: Keep the ids `unit`, `e2e` and `release` and the intake block. Start the line of `unit`, `e2e`, `release` and `demo` with `(test -d node_modules || npm ci --prefer-offline --no-audit --no-fund) && ` and put parentheses around the rest of `release`. Add `links` (name "Link check", `node scripts/check-links.mjs`, 5 minutes) and `demo` (name "Demo app", `npm run demo`, 120 minutes). Add `uitest.app` with address `http://127.0.0.1:47831/`, start `demo` and waitSeconds 300; `capacity` with itemsInFlight 4 and perWorkstream development 2, support 1, docs 1; `quietHours` enabled from 22:00 to 07:00. Leave out `jev`, `fallbacks` and testers: the owner sets those. Write `docs.flow.json` from the Docs entry of `FLOW_PRESETS` as `JSON.stringify(flow, null, 2)` plus a newline; the test compares it with the preset. Make `SETTINGS_SAMPLE` in `site/src/data/facts.ts` equal to the new `factory.json`; the website shows it and its check compares the two. That check already fails on `main` because the website's commands page lacks `decisions list` and `decisions undo` from 0.15.0; add both with the wording of `src/shared/client-help.ts`. Do not run `orca-conductor workstreams install`: it writes to the live root checkout.

### 7. Test the Overview states that have no browser test
- Role: builder-ui
- After: none
- Files: tests/ui/board-overview-fixtures.pw.ts, tests/ui/__snapshots__/
- Screens: states needs you, many teams, teams error, events error, and tip dismissed; board Factory.dc.html (Overview tab)
- Done when: `npm run test:ui -- tests/ui/board-overview-fixtures.pw.ts` exits 0 with one test for each of the scenarios `needs-you`, `many-teams`, `teams-error`, `events-error` and `tip-dismissed`
- Detail: Extend the existing file; create new reference pictures once by adding `--update-snapshots=missing`, look at each, then run again without it; pictures need macOS. The five scenarios exist in `dev/board-fixtures.ts` but no file in `tests/` names them. Check visible text and structure for each, the look for `many-teams` and `needs-you`, and no sideways scroll for `many-teams` at 800 px. If a state looks wrong, report it to the lead instead of saving a wrong reference picture.

### 8. Bring the documents up to 0.15.1
- Role: builder-tests-docs
- After: 1, 2, 3, 4, 5, 6, 7
- Files: README.md, AGENTS.md, CHANGELOG.md, docs/releases/
- Done when: `node scripts/check-links.mjs` exits 0; `rg -n "up to 0.12.0|not a shipped screen" docs/releases/1.0.0.md` prints nothing; `rg -n "check:dist|upgrade-check|check-links" README.md AGENTS.md` finds all three in both files
- Detail: `docs/releases/1.0.0.md` exists as a draft that stops at 0.12.0. Keep it a draft and add 0.12.1 to 0.15.1 from `docs/releases/`: limits and fallbacks, capacity, quiet hours, notifications, commands, UI testing and Jev. In older release notes fix broken links only. Correct the upgrade and rollback text to start from 0.15.1. List as limitations: Run now and Run command refuse in the installed app, full-size open and Reveal in Finder do not work there, the release version is not shown on shipped items (issue 76, moved to v2), and everything in section 2.2 of `docs/plans/M7-V1Release.md`. README: add the three scripts, and correct any statement the code contradicts. AGENTS.md: the three commands and the new tests. CHANGELOG: entries under Unreleased. No screenshots; the owner takes them.

### 9. Review the whole branch
- Role: reviewer
- After: 8
- Files: none
- Done when: one board post lists every task as pass or send back with `file:line` evidence, and every sent-back point has been checked again after its fix
- Detail: Compare `git diff main...HEAD` with this plan. Look hardest at: a wait that now misses a real brief, a lost failure message, a script that writes outside its temporary folder, and a claim in the documents that the code does not support. Compare changed screenshots with the Overview tab of `Factory.dc.html`.

## Acceptance
1. `npm run typecheck`, `VITEST_MAX_WORKERS=4 npm test`, `npm run test:ui`, `npm run check:dist` and `node --test site/tests/facts.check.mjs` exit 0 on the final commit; the lead pastes the last lines of each.
2. `node scripts/check-links.mjs` exits 0 on the final commit.
3. The reviewer's last post has no open point.
4. `checklist.sh gate` with the lock commit and the final commit exits 0 in a clean checkout; the lead reports the receipt path.

## Gates
1. The lead runs Acceptance 1, 2 and 4 after the last fix and reports the output. (proves: G1, G2, G3, G4, G5)
2. The owner reads the lead's report and approves the pull request before it is opened and merged. (proves: G4, G5)

## Not in scope
1. A way around Orca's missing host proof for Run now and Run command.
2. Live checks of Jev and UI testing, the run on real issues, the two unattended nights, screenshots, install and upgrade checks, and the release itself.
3. Issues 118, 121, 129 and 130, and the owner's further ideas.
4. Acceptance checklists, audit tables and scripts that only check them.
5. The release version on shipped items (issue 76): the owner moved it to v2 on 2026-12-22, because items ship before their release version is set.
6. How the panel and the Runs board draw a factory team's brief.
